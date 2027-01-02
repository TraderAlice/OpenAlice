/**
 * CcxtBroker.closePosition — exact market matching, with a mocked exchange.
 *
 * Two perps on the same underlying (BTC/USDT:USDT and BTC/USDC:USDC) used to
 * be matched by base symbol, so closing one could send a reduce-only order on
 * the other. No orders reach a real exchange.
 */
import { describe, it, expect, vi } from 'vitest'
import Decimal from 'decimal.js'
import { Contract } from '@traderalice/ibkr'

// Mock ccxt BEFORE importing CcxtBroker (mirrors ccxt-tools.spec.ts).
vi.mock('ccxt', () => {
  const MockExchange = vi.fn(function (this: any) {
    this.markets = {}
    this.options = { fetchMarkets: { types: ['spot', 'linear'] } }
    this.setSandboxMode = vi.fn()
    this.loadMarkets = vi.fn().mockResolvedValue({})
    this.fetchMarkets = vi.fn().mockResolvedValue([])
    this.fetchTicker = vi.fn()
    this.fetchTickers = vi.fn().mockResolvedValue({})
    this.fetchBalance = vi.fn().mockResolvedValue({ free: {}, used: {}, total: {} })
    this.fetchPositions = vi.fn().mockResolvedValue([])
    this.fetchOpenOrders = vi.fn()
    this.fetchClosedOrders = vi.fn()
    this.createOrder = vi.fn()
    this.cancelOrder = vi.fn()
    this.editOrder = vi.fn()
    this.fetchOrder = vi.fn()
    this.fetchOpenOrder = vi.fn()
    this.fetchClosedOrder = vi.fn()
    this.fetchFundingRate = vi.fn()
    this.fetchOrderBook = vi.fn()
    this.fetchOHLCV = vi.fn()
    this.timeframes = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h', '1d': '1d', '1w': '1w' }
  })
  return { default: { bybit: MockExchange } }
})

import { CcxtBroker } from '../../../default/brokers/ccxt/CcxtBroker.ts'
import '../../../src/domain/trading/contract-ext.js'

function makeSwapMarket(base: string, quote: string): any {
  return {
    id: `${base}${quote}`,
    symbol: `${base}/${quote}:${quote}`,
    base, quote,
    type: 'swap',
    active: true,
    precision: { price: 0.01 },
    limits: {},
    settle: quote,
  }
}

describe('CcxtBroker — closePosition', () => {
  const usdt = 'BTC/USDT:USDT'
  const usdc = 'BTC/USDC:USDC'
  const long = { symbol: usdt, contracts: 2, side: 'long', entryPrice: 58000, markPrice: 60000 }
  const short = { symbol: usdc, contracts: 0.5, side: 'short', entryPrice: 61000, markPrice: 60000 }

  function accountWith(...positions: typeof long[]) {
    const acc = new CcxtBroker({ exchange: 'bybit', apiKey: 'k', secret: 's', sandbox: false })
    ;(acc as any).initialized = true
    const exchange = (acc as any).exchange
    exchange.markets = {
      [usdt]: makeSwapMarket('BTC', 'USDT'),
      [usdc]: makeSwapMarket('BTC', 'USDC'),
    }
    exchange.id = 'bybit'
    exchange.fetchPositions.mockResolvedValue(positions)
    exchange.createOrder.mockResolvedValue({ id: 'close-1', status: 'closed' })
    return { acc, exchange }
  }

  it('closes the requested perp even when another BTC perp comes first', async () => {
    const { acc, exchange } = accountWith(long, short)
    const result = await acc.closePosition(acc.resolveNativeKey(usdc))

    expect(result.success).toBe(true)
    expect(exchange.createOrder).toHaveBeenCalledExactlyOnceWith(
      usdc, 'market', 'buy', 0.5, undefined, { reduceOnly: true },
    )
  })

  it('does not substitute a different perp after the requested position disappears', async () => {
    const { acc, exchange } = accountWith(long)
    const result = await acc.closePosition(acc.resolveNativeKey(usdc))

    expect(result.success).toBe(false)
    expect(result.error).toContain(usdc)
    expect(exchange.createOrder).not.toHaveBeenCalled()
  })

  it('does not resolve a stale native key to the only remaining BTC market', async () => {
    const { acc, exchange } = accountWith(long)
    delete exchange.markets[usdc]
    const result = await acc.closePosition(acc.resolveNativeKey(usdc))

    expect(result.success).toBe(false)
    expect(exchange.createOrder).not.toHaveBeenCalled()
  })

  it('refuses a base-only request that matches multiple perpetual markets', async () => {
    const { acc, exchange } = accountWith(long, short)
    const contract = new Contract()
    contract.symbol = 'BTC'
    contract.secType = 'CRYPTO_PERP'

    const result = await acc.closePosition(contract)
    expect(result.success).toBe(false)
    expect(exchange.createOrder).not.toHaveBeenCalled()
  })

  it('does not pick a side when both legs use the same market key', async () => {
    const { acc, exchange } = accountWith(long, { ...short, symbol: usdt })
    const result = await acc.closePosition(acc.resolveNativeKey(usdt))

    expect(result.success).toBe(false)
    expect(exchange.createOrder).not.toHaveBeenCalled()
  })

  it('keeps uniquely resolved partial closes working without a native key', async () => {
    const { acc, exchange } = accountWith(long, short)
    const contract = new Contract()
    contract.symbol = 'BTC'
    contract.secType = 'CRYPTO_PERP'
    contract.currency = 'USDC'

    const result = await acc.closePosition(contract, new Decimal('0.2'))
    expect(result.success).toBe(true)
    expect(exchange.createOrder).toHaveBeenCalledExactlyOnceWith(
      usdc, 'market', 'buy', 0.2, undefined, { reduceOnly: true },
    )
  })
})
