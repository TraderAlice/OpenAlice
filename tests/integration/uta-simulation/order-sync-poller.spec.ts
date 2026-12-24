import { describe, it, expect, vi } from 'vitest'
import Decimal from 'decimal.js'
import { Order } from '@traderalice/ibkr'
import { UnifiedTradingAccount } from '../../../src/domain/trading/UnifiedTradingAccount.js'
import { MockBroker, makeContract } from '../../../src/domain/trading/brokers/mock/index.js'
import '../../../src/domain/trading/contract-ext.js'

function createUTA() {
  const broker = new MockBroker()
  const uta = new UnifiedTradingAccount(broker, { lazyConnect: true })
  return { uta, broker }
}

async function placePendingLimitBuy(uta: UnifiedTradingAccount): Promise<string> {
  uta.stagePlaceOrder({
    aliceId: 'mock-paper|AAPL', symbol: 'AAPL',
    action: 'BUY', orderType: 'LMT', totalQuantity: '10', lmtPrice: '150',
  })
  uta.commit('limit buy')
  const pushResult = await uta.push(uta.status().pendingHash!)
  const orderId = pushResult.submitted[0]?.orderId
  expect(orderId).toBeDefined()
  return orderId!
}

describe('demand-driven read-through order sync (replaces background order-sync poller)', () => {
  it('full lifecycle: push → pending → price crosses limit → read-through records the fill in git', async () => {
    const { uta, broker } = createUTA()
    const orderId = await placePendingLimitBuy(uta)

    // Order still working — reading getPositions must not invent a transition.
    await uta.getPositions()
    expect(uta.getPendingOrderIds()).toHaveLength(1)

    // Market comes to the order (auto-match fills at the crossed price).
    broker.setMarkPrice('AAPL', '149')

    // Reading account/orderHistory triggers lazy read-through sync automatically!
    await uta.getAccount()

    // Fill recorded as a sync commit, with execution data.
    expect(uta.getPendingOrderIds()).toHaveLength(0)
    const log = uta.log({ limit: 1 })
    expect(log[0]!.message).toContain('[sync]')
    expect(log[0]!.operations[0]!.status).toBe('filled')

    const head = uta.show(log[0]!.hash)!
    expect(head.results[0]!.orderId).toBe(orderId)
    expect(head.results[0]!.filledQty).toBe('10')
    expect(head.results[0]!.filledPrice).toBe('149')
  })

  it('skips sync() when an account has no pending orders', async () => {
    const { uta } = createUTA()
    const syncSpy = vi.spyOn(uta, 'sync')

    await uta.getAccount()
    await uta.getPositions()
    expect(syncSpy).not.toHaveBeenCalled()

    await placePendingLimitBuy(uta)
    await uta.getAccount()
    expect(syncSpy).toHaveBeenCalledTimes(1)
  })

  it('external order: observed via observeExternalOrders() and then lazily reconciled on read', async () => {
    const { uta, broker } = createUTA()

    const order = new Order()
    order.action = 'BUY'
    order.orderType = 'LMT'
    order.totalQuantity = new Decimal(5)
    order.lmtPrice = new Decimal(150)
    const external = await broker.placeOrder(makeContract({ aliceId: 'mock-paper|AAPL' }), order)
    expect(external.success).toBe(true)
    expect(uta.getPendingOrderIds()).toHaveLength(0)

    await uta.observeExternalOrders()
    expect(uta.getPendingOrderIds()).toHaveLength(1)
    const observedCommit = uta.log({ limit: 1 })[0]!
    expect(observedCommit.message).toContain('[observed]')
    expect(observedCommit.operations[0]!.change).toContain('external BUY 5')

    broker.setMarkPrice('AAPL', '149')
    await uta.getPositions()

    expect(uta.getPendingOrderIds()).toHaveLength(0)
    const head = uta.log({ limit: 1 })[0]!
    expect(head.message).toContain('[sync]')
    expect(head.operations[0]!.status).toBe('filled')
  })
})
