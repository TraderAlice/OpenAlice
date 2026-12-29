import { describe, it, expect, vi } from 'vitest'
import Decimal from 'decimal.js'
import { Contract, EClient, Order, OrderState } from '@traderalice/ibkr'
import { UnifiedTradingAccount } from '../../../src/domain/trading/UnifiedTradingAccount.js'
import { MockBroker } from '../../../src/domain/trading/brokers/mock/index.js'
import { RequestBridge } from '../../../default/brokers/ibkr/request-bridge.ts'
import { IbkrBroker } from '../../../default/brokers/ibkr/IbkrBroker.ts'

function stkOrder(): { contract: Contract; order: Order } {
  const contract = new Contract()
  contract.symbol = 'AAPL'
  contract.secType = 'STK'
  contract.exchange = 'SMART'
  contract.currency = 'USD'
  const order = new Order()
  order.action = 'BUY'
  order.orderType = 'LMT'
  order.totalQuantity = new Decimal(1)
  order.lmtPrice = new Decimal(100)
  return { contract, order }
}

// Keep the actual TWS encoder and callback bridge. Replace only the socket and heartbeat.
function offlineIbkr(firstId = 42) {
  const broker = new IbkrBroker({ id: 'ibkr-test' })
  const { bridge, client } = broker as unknown as { bridge: RequestBridge; client: EClient }
  bridge.nextValidId(firstId)
  vi.spyOn(bridge, 'requestCurrentTime').mockResolvedValue(1)
  vi.spyOn(client, 'isConnected').mockReturnValue(true)
  vi.spyOn(client, 'serverVersion').mockReturnValue(222)
  const place = vi.spyOn(client, 'placeOrder')
  const send = vi.spyOn(client, 'sendMsg').mockImplementation(() => {
    const [id, contract, order] = place.mock.calls.at(-1)!
    bridge.openOrder(id, contract, order, Object.assign(new OrderState(), { status: 'PreSubmitted' }))
  })
  return { broker, bridge, client, place, send }
}

describe('IbkrBroker — attached stop loss', () => {
  const stop = { stopLoss: { price: '90.25' } }
  const bracket = { ...stop, takeProfit: { price: '120' } }

  it('stages the entry and transmits only the linked, opposite-side stop on the TWS wire', async () => {
    const { broker, send, place } = offlineIbkr()
    const { contract, order } = stkOrder()
    order.account = 'DU1'
    order.tif = 'GTC'
    order.totalQuantity = new Decimal('2.5')
    const result = await broker.placeOrder(contract, order, stop)

    expect(result).toMatchObject({
      success: true, orderId: '42', orderState: { status: 'PreSubmitted' },
      legs: [{ kind: 'stopLoss', orderId: '43' }],
    })
    const fields = send.mock.calls.map(([, message]) => message.split('\0'))
    // TWS placeOrder fields: id, action through TIF, account, transmit, parentId.
    expect(fields.map(f => [f[0], ...f.slice(15, 21), f[22], f[26], f[27]])).toEqual([
      ['42', 'BUY', '2.5', 'LMT', '100', '', 'GTC', 'DU1', '0', '0'],
      ['43', 'SELL', '2.5', 'STP', '', '90.25', 'GTC', 'DU1', '1', '42'],
    ])
    expect(place.mock.calls[1][1]).toBe(place.mock.calls[0][1])
    expect(order).toMatchObject({ transmit: true, orderId: 0, parentId: 0 })
  })

  it('sends a short entry, take profit and stop limit in order without waiting between sends', async () => {
    const { broker, bridge, send, place } = offlineIbkr(0)
    const { contract, order } = stkOrder()
    order.action = 'SELL'
    send.mockImplementation(() => {})
    const pending = broker.placeOrder(contract, order, {
      takeProfit: { price: '80' }, stopLoss: { price: '110', limitPrice: '111' },
    })
    await vi.waitFor(() => expect(place).toHaveBeenCalledTimes(3))
    expect(place.mock.calls.map(([id, , o]) => [id, o.action, o.orderType, o.parentId, o.transmit])).toEqual([
      [1, 'SELL', 'LMT', 0, false], [2, 'BUY', 'LMT', 1, false], [3, 'BUY', 'STP LMT', 1, true],
    ])
    expect(place.mock.calls[1][2].lmtPrice.toString()).toBe('80')
    expect(place.mock.calls[2][2].auxPrice.toString()).toBe('110')
    expect(place.mock.calls[2][2].lmtPrice.toString()).toBe('111')
    for (const [id, c, o] of place.mock.calls.toReversed()) {
      bridge.openOrder(id, c, o, Object.assign(new OrderState(), { status: 'Submitted' }))
    }
    expect(await pending).toMatchObject({
      success: true, orderId: '1',
      legs: [{ kind: 'takeProfit', orderId: '2' }, { kind: 'stopLoss', orderId: '3' }],
    })
  })

  it('tracks the parent and both exits after UTA stage, commit and push', async () => {
    const { broker, place } = offlineIbkr()
    const mock = new MockBroker()
    vi.spyOn(mock, 'placeOrder').mockImplementation(async (...args) => {
      const { success, orderId, legs, orderState, error } = await broker.placeOrder(...args)
      return { success, orderId, legs, orderState: orderState && Object.assign(new OrderState(), orderState), error }
    })
    const uta = new UnifiedTradingAccount(mock)
    uta.stagePlaceOrder({
      aliceId: 'mock-paper|AAPL', symbol: 'AAPL', action: 'BUY', orderType: 'MKT', totalQuantity: '2', ...bracket,
    })
    uta.commit('entry with exits')
    expect(place).not.toHaveBeenCalled()
    const result = await uta.push(uta.status().pendingHash!)
    expect(result.submitted[0]).toMatchObject({
      orderId: '42', legs: [{ kind: 'takeProfit', orderId: '43' }, { kind: 'stopLoss', orderId: '44' }],
    })
    expect(uta.getPendingOrderIds().map(p => p.orderId).sort()).toEqual(['42', '43', '44'])
    await uta.close()
  })

  it.each([
    { stopLoss: { price: '0' } },
    { stopLoss: { price: 'NaN' } },
    { stopLoss: { price: '100' } },
    { stopLoss: { price: '90', limitPrice: '91' } },
    { stopLoss: { price: '90', limitPrice: '' } },
    { ...stop, takeProfit: { price: '95' } },
    { takeProfit: { price: '120' } },
  ])('does not send any order for invalid or unsupported attachments %j', async (attachments) => {
    const { broker, place } = offlineIbkr()
    const { contract, order } = stkOrder()
    expect((await broker.placeOrder(contract, order, attachments)).success).toBe(false)
    expect(place).not.toHaveBeenCalled()
  })

  it.each([
    { parentId: 17 }, { ocaGroup: 'other' }, { transmit: false }, { tif: 'IOC' },
    { totalQuantity: new Decimal(0) }, { orderType: 'MKT', cashQty: new Decimal(100) },
  ])('does not send an unsafe parent %j', async overrides => {
    const { broker, place } = offlineIbkr()
    const { contract, order } = stkOrder()
    Object.assign(order, overrides)
    expect((await broker.placeOrder(contract, order, stop)).success).toBe(false)
    expect(place).not.toHaveBeenCalled()
  })

  it('keeps simultaneous order and request IDs distinct until acknowledgement', async () => {
    const { broker, bridge, send } = offlineIbkr(10_000)
    const { contract, order } = stkOrder()
    send.mockImplementation(() => {})
    const pending = broker.placeOrder(contract, order, stop)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(bridge.allocReqId()).toBe(10_002)
    const status = (id: number, value: string, parentId: number) =>
      bridge.orderStatus(id, value, new Decimal(0), new Decimal(1), 0, 0, parentId, 0, 0, '', 0)
    status(10_001, 'PendingSubmit', 10_000)
    status(10_000, 'Submitted', 0)
    status(10_001, 'PreSubmitted', 10_000)
    expect(await pending).toMatchObject({ success: true, orderState: { status: 'Submitted' } })
  })

  it('rejects an invalid order ID before writing the entry', async () => {
    const { broker, place } = offlineIbkr(-1)
    const { contract, order } = stkOrder()
    expect((await broker.placeOrder(contract, order, stop)).success).toBe(false)
    expect(place).not.toHaveBeenCalled()
  })

  it('stops before transmission when EClient reports an error during a staged send', async () => {
    const { broker, bridge, send, place } = offlineIbkr()
    const { contract, order } = stkOrder()
    send.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('encode failed') })
    const result = await broker.placeOrder(contract, order, bracket)
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/42, 43, 44.*encode failed.*TWS/)
    expect(place.mock.calls.map(([, , o]) => o.transmit)).toEqual([false, false])
    expect(bridge.getNextOrderId()).toBe(45)
  })

  it.each(['error', 'disconnect', 'Cancelled', 'Inactive', 'wrong parent'])('fails closed on %s after submission', async failure => {
    const { broker, bridge, place, send } = offlineIbkr()
    const { contract, order } = stkOrder()
    send.mockImplementation(() => {})
    const pending = broker.placeOrder(contract, order, stop)
    await vi.waitFor(() => expect(place).toHaveBeenCalledTimes(2))
    const status = (id: number, s: string, parent: number) =>
      bridge.orderStatus(id, s, new Decimal(0), new Decimal(1), 0, 0, parent, 0, 0, '', 0)
    status(42, 'Submitted', 0)
    status(42, 'Submitted', 0)
    status(43, 'PendingSubmit', 42)
    if (failure === 'error') bridge.error(42, 0, 201, 'rejected')
    else if (failure === 'disconnect') bridge.connectionClosed()
    else if (failure === 'wrong parent') status(43, 'Submitted', 0)
    else status(43, failure, 42)
    const result = await pending
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/42, 43.*TWS/)
    expect(result.legs).toBeUndefined()
    expect(place).toHaveBeenCalledTimes(2)
  })

  it('does not claim protection or retry on a missing stop acknowledgement', async () => {
    vi.useFakeTimers()
    try {
      const { broker, send, place, bridge } = offlineIbkr()
      const { contract, order } = stkOrder()
      send.mockImplementation(() => {
        bridge.openOrder(42, contract, order, Object.assign(new OrderState(), { status: 'Filled' }))
      })
      const pending = broker.placeOrder(contract, order, stop)
      await vi.advanceTimersByTimeAsync(10_001)
      const result = await pending
      expect(result.success).toBe(false)
      expect(result.error).toMatch(/42, 43.*Timed out.*TWS/)
      expect(place).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the single-order path for empty attachments', async () => {
    const { broker, place } = offlineIbkr()
    const { contract, order } = stkOrder()
    expect((await broker.placeOrder(contract, order, {})).success).toBe(true)
    expect(place).toHaveBeenCalledExactlyOnceWith(42, expect.objectContaining({ symbol: 'AAPL' }), order)
  })
})
