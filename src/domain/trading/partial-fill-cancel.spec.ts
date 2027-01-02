import { describe, expect, it } from 'vitest'
import { UnifiedTradingAccount } from './UnifiedTradingAccount.js'
import { MockBroker } from './brokers/mock/MockBroker.js'

describe('UTA partial fill followed by cancellation', () => {
  it('syncs and projects the executed quantity after the remainder is cancelled', async ({ onTestFinished }) => {
    const broker = new MockBroker({ id: 'mock-paper', cash: 100_000 })
    const uta = new UnifiedTradingAccount(broker)
    onTestFinished(() => uta.close())
    await uta.waitForConnect()

    uta.stagePlaceOrder({
      aliceId: 'mock-paper|AAPL',
      action: 'BUY',
      orderType: 'LMT',
      totalQuantity: '10',
      lmtPrice: '100',
    })
    const prepared = uta.commit('Buy 10 AAPL at 100 if it dips')
    const pushed = await uta.push(prepared.hash)
    const orderId = pushed.submitted[0]!.orderId!

    // Venue fixture: four shares execute, then the unfilled remainder is cancelled.
    broker.fillOrder(orderId, { qty: '4', price: '95' })
    broker.cancelPendingOrder(orderId)

    const synced = await uta.sync()
    expect(synced.updates).toEqual([
      expect.objectContaining({
        orderId,
        currentStatus: 'cancelled',
        filledQty: '4',
        filledPrice: '95',
      }),
    ])
    expect((await broker.getPositions())[0]!.quantity.toString()).toBe('4')
    expect((await uta.orderHistory())[0]).toMatchObject({
      orderId,
      status: 'cancelled',
      filledQty: '4',
      avgFillPrice: '95',
    })
    expect(await uta.tradeHistory()).toEqual([
      expect.objectContaining({
        orderId,
        side: 'BUY',
        quantity: '4',
        price: '95',
        value: '380',
      }),
    ])
  })
})
