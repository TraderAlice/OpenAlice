import { describe, expect, it, vi } from 'vitest'
import { BrokerError, type BrokerHealthInfo } from './brokers/types.js'
import { MockBroker } from './brokers/mock/index.js'
import { UnifiedTradingAccount } from './UnifiedTradingAccount.js'
import './contract-ext.js'

describe('UnifiedTradingAccount lazyConnect health & permanent AUTH error handling', () => {
  it('immediately marks lazyConnect UTA disabled (offline) and fires onHealthChange when an expired API key throws AUTH', async () => {
    const broker = new MockBroker({ id: 'bybit-4d829db3', label: 'Bybit Live' })
    vi.spyOn(broker, 'getPositions').mockRejectedValue(
      new BrokerError('AUTH', 'bybit {"retCode":33004,"retMsg":"Your api key has expired."}'),
    )

    const events: BrokerHealthInfo[] = []
    const uta = new UnifiedTradingAccount(broker, {
      lazyConnect: true,
      onHealthChange: (_id, info) => events.push(info),
    })

    // Optimistic at boot (zero network calls)
    expect(uta.health).toBe('healthy')
    expect(uta.disabled).toBe(false)

    await expect(uta.getPositions()).rejects.toMatchObject({
      code: 'AUTH',
      permanent: true,
    })

    expect(uta.disabled).toBe(true)
    expect(uta.health).toBe('offline')
    expect(uta.getHealthInfo()).toMatchObject({
      status: 'offline',
      disabled: true,
      reach: 'connected',
      consecutiveFailures: 1,
      lastError: 'bybit {"retCode":33004,"retMsg":"Your api key has expired."}',
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      status: 'offline',
      disabled: true,
      reach: 'connected',
    })
  })

  it('demotes optimistic reach from readable to connected (degraded) on first failed private read even for non-permanent errors', async () => {
    const broker = new MockBroker({ id: 'venue-private-fail', label: 'Venue Live' })
    const getAccountSpy = vi
      .spyOn(broker, 'getAccount')
      .mockRejectedValueOnce(new BrokerError('EXCHANGE', 'IP address not whitelisted for account read'))

    const events: BrokerHealthInfo[] = []
    const uta = new UnifiedTradingAccount(broker, {
      lazyConnect: true,
      onHealthChange: (_id, info) => events.push(info),
    })

    // Public search succeeds first — must not falsely lock in 'readable' private verification
    await uta.searchContracts('AAPL')

    await expect(uta.getAccount()).rejects.toThrow(/IP address not whitelisted/)

    expect(uta.disabled).toBe(false)
    expect(uta.health).toBe('degraded')
    expect(uta.getHealthInfo()).toMatchObject({
      status: 'degraded',
      reach: 'connected',
      disabled: false,
      consecutiveFailures: 1,
    })
    expect(events.at(-1)).toMatchObject({
      status: 'degraded',
      reach: 'connected',
    })

    // Subsequent private read recovery restores healthy + readable
    getAccountSpy.mockRestore()
    await uta.getAccount()
    expect(uta.health).toBe('healthy')
    expect(uta.getHealthInfo()).toMatchObject({
      status: 'healthy',
      reach: 'readable',
      consecutiveFailures: 0,
    })
    expect(events.at(-1)).toMatchObject({
      status: 'healthy',
      reach: 'readable',
    })
  })

  it('demotes optimistic reach to down (offline) when lazyConnect broker.init() fails with NETWORK error', async () => {
    const broker = new MockBroker({ id: 'ibkr-down', label: 'IBKR TWS' })
    vi.spyOn(broker, 'init').mockRejectedValueOnce(
      new BrokerError('NETWORK', 'connect ECONNREFUSED 127.0.0.1:7497'),
    )

    const events: BrokerHealthInfo[] = []
    const uta = new UnifiedTradingAccount(broker, {
      lazyConnect: true,
      onHealthChange: (_id, info) => events.push(info),
    })

    await expect(uta.getAccount()).rejects.toMatchObject({ code: 'NETWORK' })

    expect(uta.disabled).toBe(false)
    expect(uta.health).toBe('offline')
    expect(uta.getHealthInfo()).toMatchObject({
      status: 'offline',
      reach: 'down',
      disabled: false,
      consecutiveFailures: 1,
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      status: 'offline',
      reach: 'down',
    })
  })
})
