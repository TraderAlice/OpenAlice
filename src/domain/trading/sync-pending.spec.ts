import { expect, it, vi } from 'vitest'
import { UnifiedTradingAccount } from './UnifiedTradingAccount.js'
import { MockBroker } from './brokers/mock/index.js'

async function placeLimit(account: UnifiedTradingAccount, broker: MockBroker) {
  broker.setMarkPrice('AAPL', 100)
  account.stagePlaceOrder({
    aliceId: broker.id + '|AAPL', action: 'BUY', orderType: 'LMT', totalQuantity: '1', lmtPrice: '90',
  })
  await account.push(account.commit('Limit below market').hash)
  const open = await broker.getOpenOrders()
  expect(open).toHaveLength(1)
  return open[0]
}

it('distinguishes an unchanged limit order from an empty account', async () => {
  const broker = new MockBroker({ cash: 100000 })
  const account = new UnifiedTradingAccount(broker)
  try {
    await account.waitForConnect()
    expect(await account.sync()).toMatchObject({ updatedCount: 0, pendingCount: 0 })
    const order = await placeLimit(account, broker)
    expect(await account.sync()).toMatchObject({ updatedCount: 0, pendingCount: 1 })

    // A missing listing entry still needs confirmation by order ID.
    vi.spyOn(broker, 'getOpenOrders').mockResolvedValueOnce([])
    expect(await account.sync()).toMatchObject({ updatedCount: 0, pendingCount: 1 })

    broker.fillOrder(order.orderId!, { price: 90 })
    expect(await account.sync()).toMatchObject({ updatedCount: 1 })
    expect(await account.sync()).toMatchObject({ updatedCount: 0, pendingCount: 0 })
  } finally {
    await account.close()
  }
})

it('counts pending orders after a cancellation during the listing request', async () => {
  const broker = new MockBroker({ cash: 100000 })
  const account = new UnifiedTradingAccount(broker)
  try {
    await account.waitForConnect()
    const order = await placeLimit(account, broker)
    vi.spyOn(broker, 'getOpenOrders').mockImplementationOnce(async () => {
      account.stageCancelOrder({ orderId: order.orderId! })
      await account.push(account.commit('Cancel while syncing').hash)
      return [order]
    })

    expect(await account.sync()).toMatchObject({ updatedCount: 0, pendingCount: 0 })
    expect(await broker.getOpenOrders()).toEqual([])
  } finally {
    await account.close()
  }
})
