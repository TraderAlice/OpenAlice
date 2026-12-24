import { describe, it, expect } from 'vitest'
import Decimal from 'decimal.js'
import { Contract, Order } from '@traderalice/ibkr'
import { projectOrderHistory, projectTradeHistory } from './order-history.js'
import type { GitCommit, Operation, OperationResult } from './git/types.js'
import './contract-ext.js'

let n = 0
function commit(ops: Operation[], results: OperationResult[], message = 'test'): GitCommit {
  return {
    hash: `c${++n}`,
    parentHash: null,
    message,
    operations: ops,
    results,
    stateAfter: {
      netLiquidation: '0', totalCashValue: '0', unrealizedPnL: '0', realizedPnL: '0',
      positions: [], pendingOrders: [],
    },
    timestamp: new Date(1_700_000_000_000 + n * 60_000).toISOString(),
  }
}

function contract(over: Partial<Contract> = {}): Contract {
  const c = new Contract()
  c.aliceId = 'okx|ETH/USDT'
  c.symbol = 'ETH'
  c.localSymbol = 'ETH/USDT'
  c.secType = 'CRYPTO'
  Object.assign(c, over)
  return c
}

function limitBuy(qty: string, price: string): Order {
  const o = new Order()
  o.action = 'BUY'
  o.orderType = 'LMT'
  o.totalQuantity = new Decimal(qty)
  o.lmtPrice = new Decimal(price)
  return o
}

describe('projectOrderHistory', () => {
  it('collapses place→sync-fill into one resolved row', () => {
    const commits = [
      commit(
        [{ action: 'placeOrder', contract: contract(), order: limitBuy('0.01', '1650') }],
        [{ action: 'placeOrder', success: true, orderId: 'o1', status: 'submitted' }],
        'buy the dip',
      ),
      commit(
        [{ action: 'syncOrders' }],
        [{ action: 'syncOrders', success: true, orderId: 'o1', status: 'filled', filledQty: '0.01', filledPrice: '1648.5' }],
      ),
    ]
    const rows = projectOrderHistory(commits)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      orderId: 'o1',
      side: 'BUY',
      orderType: 'LMT',
      quantity: '0.01',
      limitPrice: '1650',
      status: 'filled',
      filledQty: '0.01',
      avgFillPrice: '1648.5',
      source: 'alice',
      message: 'buy the dip',
    })
    expect(rows[0].resolvedAt).toBeDefined()
  })

  it('external observed orders are flagged and resolvable by cancel', () => {
    const commits = [
      commit(
        [{ action: 'observeExternalOrder', contract: contract(), order: limitBuy('1', '1500') }],
        [{ action: 'observeExternalOrder', success: true, orderId: 'ext1', status: 'submitted' }],
        '[observed] 1 external order(s)',
      ),
      commit(
        [{ action: 'cancelOrder', orderId: 'ext1' }],
        [{ action: 'cancelOrder', success: true, orderId: 'ext1', status: 'cancelled' }],
      ),
    ]
    const rows = projectOrderHistory(commits)
    expect(rows).toHaveLength(1)
    expect(rows[0].source).toBe('external')
    expect(rows[0].status).toBe('cancelled')
  })

  it('preserves IBKR-superset option fields on the contract', () => {
    const opt = contract({
      aliceId: 'ibkr|AAPL 260717C300', symbol: 'AAPL', secType: 'OPT',
      lastTradeDateOrContractMonth: '20260717', strike: 300, right: 'C', multiplier: '100',
    })
    const commits = [
      commit(
        [{ action: 'placeOrder', contract: opt, order: limitBuy('1', '12.5') }],
        [{ action: 'placeOrder', success: true, orderId: 'opt1', status: 'submitted' }],
      ),
    ]
    const row = projectOrderHistory(commits)[0]
    expect(row.contract).toMatchObject({
      secType: 'OPT', expiry: '20260717', strike: '300', right: 'C', multiplier: '100',
    })
  })

  it('bracket TP/SL leg fills resolve from sync results (issue #1786)', () => {
    const order = new Order()
    order.action = 'BUY'
    order.orderType = 'MKT'
    order.totalQuantity = new Decimal(1)
    const commits = [
      commit(
        [{ action: 'placeOrder', contract: contract(), order }],
        [{
          action: 'placeOrder', success: true, orderId: 'entry', status: 'filled',
          filledQty: '1', filledPrice: '200',
          legs: [
            { orderId: 'tp-leg', kind: 'takeProfit' },
            { orderId: 'sl-leg', kind: 'stopLoss' },
          ],
        }],
      ),
      commit(
        [{ action: 'syncOrders' }],
        [{ action: 'syncOrders', success: true, orderId: 'tp-leg', status: 'filled', filledQty: '1', filledPrice: '210.05' }],
      ),
    ]
    const rows = projectOrderHistory(commits)
    expect(rows).toHaveLength(3)
    const tp = rows.find((r) => r.orderId === 'tp-leg')!
    expect(tp).toMatchObject({
      orderId: 'tp-leg',
      contract: { aliceId: 'okx|ETH/USDT' },
      side: 'SELL',
      status: 'filled',
      filledQty: '1',
      avgFillPrice: '210.05',
      source: 'alice',
    })
    expect(tp.resolvedAt).toBeDefined()
    expect(rows.find((r) => r.orderId === 'sl-leg')!.status).toBe('submitted')
  })

  it('rejected-before-submit rows survive without an orderId', () => {
    const commits = [
      commit(
        [{ action: 'placeOrder', contract: contract(), order: limitBuy('0.01', '99999') }],
        [{ action: 'placeOrder', success: false, status: 'rejected', error: 'price band' }],
      ),
    ]
    const rows = projectOrderHistory(commits)
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('rejected')
    expect(rows[0].error).toBe('price band')
  })
})

describe('projectTradeHistory', () => {
  it('records sync fills once with side/contract joined from the origin', () => {
    const commits = [
      commit(
        [{ action: 'placeOrder', contract: contract(), order: limitBuy('0.01', '1650') }],
        [{ action: 'placeOrder', success: true, orderId: 'o1', status: 'submitted' }],
      ),
      commit(
        [{ action: 'syncOrders' }],
        [{ action: 'syncOrders', success: true, orderId: 'o1', status: 'filled', filledQty: '0.01', filledPrice: '1648.5' }],
      ),
    ]
    const trades = projectTradeHistory(commits)
    expect(trades).toHaveLength(1)
    expect(trades[0]).toMatchObject({
      orderId: 'o1', side: 'BUY', quantity: '0.01', price: '1648.5', value: '16.485', source: 'order',
    })
  })

  it('reconcile foldings are labeled, not disguised as fills', () => {
    const commits = [
      commit(
        [{ action: 'reconcileBalance', aliceId: 'okx|ETH/USDT', quantityDelta: '0.5', markPrice: '1700' }],
        [{ action: 'reconcileBalance', success: true, status: 'filled', filledQty: '0.5', filledPrice: '1700' }],
      ),
    ]
    const trades = projectTradeHistory(commits)
    expect(trades).toHaveLength(1)
    expect(trades[0].source).toBe('reconcile')
    expect(trades[0].side).toBe('BUY')
  })

  it('records bracket TP/SL leg fills with the opposite side (issue #1786)', () => {
    const order = new Order()
    order.action = 'BUY'
    order.orderType = 'MKT'
    order.totalQuantity = new Decimal(1)
    const commits = [
      commit(
        [{ action: 'placeOrder', contract: contract(), order }],
        [{
          action: 'placeOrder', success: true, orderId: 'entry', status: 'filled',
          filledQty: '1', filledPrice: '200',
          legs: [{ orderId: 'tp-leg', kind: 'takeProfit' }],
        }],
      ),
      commit(
        [{ action: 'syncOrders' }],
        [{ action: 'syncOrders', success: true, orderId: 'tp-leg', status: 'filled', filledQty: '1', filledPrice: '210.05' }],
      ),
    ]
    const trades = projectTradeHistory(commits)
    expect(trades).toHaveLength(2)
    const tp = trades.find((t) => t.orderId === 'tp-leg')!
    expect(tp).toMatchObject({
      orderId: 'tp-leg',
      contract: { aliceId: 'okx|ETH/USDT' },
      side: 'SELL',
      quantity: '1',
      price: '210.05',
      value: '210.05',
      source: 'order',
    })
  })

  it('does not double-count an origin fill against a redundant sync', () => {
    const order = limitBuy('1', '100')
    const commits = [
      commit(
        [{ action: 'placeOrder', contract: contract(), order }],
        [{ action: 'placeOrder', success: true, orderId: 'o2', status: 'filled', filledQty: '1', filledPrice: '100' }],
      ),
      commit(
        [{ action: 'syncOrders' }],
        [{ action: 'syncOrders', success: true, orderId: 'o2', status: 'filled', filledQty: '1', filledPrice: '100' }],
      ),
    ]
    expect(projectTradeHistory(commits)).toHaveLength(1)
  })
})
