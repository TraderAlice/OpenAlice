import type { hyperliquid, Market } from 'ccxt'
import { expect, it, vi } from 'vitest'
import { CcxtBroker } from './CcxtBroker.js'

vi.mock(import('./ccxt-types.js'), async importOriginal => ({
  ...await importOriginal(),
  MAX_INIT_RETRIES: 2,
  INIT_RETRY_BASE_MS: 1,
}))

function setup() {
  const broker = new CcxtBroker({ exchange: 'hyperliquid', sandbox: false, keyless: true })
  // Keep CCXT's real loadMarkets and fetchMarkets, including the cached promise.
  const exchange = (broker as unknown as { exchange: hyperliquid }).exchange
  vi.spyOn(exchange, 'fetchCurrencies').mockResolvedValue({})
  vi.spyOn(exchange, 'fetchSpotMarkets').mockResolvedValue([])
  vi.spyOn(exchange, 'fetchSwapMarkets').mockResolvedValue([
    { id: 'BTC', symbol: 'BTC/USDC:USDC', base: 'BTC', quote: 'USDC', type: 'swap' } as Market,
  ])
  const hip3 = vi.spyOn(exchange, 'fetchHip3Markets')
  return { broker, exchange, hip3 }
}

const markets = [
  { id: 'xyz:TEST', symbol: 'TEST/USDC:USDC', base: 'TEST', quote: 'USDC', type: 'swap' } as Market,
]

it('retries HIP-3 discovery on recovery without multiplying the retry budget', async () => {
  const { broker, exchange, hip3 } = setup()
  hip3.mockRejectedValue(new Error('Invalid response body: aborted'))

  await expect(broker.init()).rejects.toThrow('fetchMarkets(hip3) failed after 2 attempts')
  expect(hip3).toHaveBeenCalledTimes(2)
  await expect(broker.searchContracts('BTC')).rejects.toThrow('not initialized')

  await expect(broker.init()).rejects.toThrow('fetchMarkets(hip3) failed after 2 attempts')
  expect(hip3).toHaveBeenCalledTimes(4)

  hip3.mockResolvedValue(markets)
  await broker.init()
  expect(hip3).toHaveBeenCalledTimes(5)
  expect(Object.keys(exchange.markets ?? {})).toEqual(expect.arrayContaining(['BTC/USDC:USDC', 'TEST/USDC:USDC']))

  // A later probe can reuse the successful load.
  await broker.init()
  expect(hip3).toHaveBeenCalledTimes(5)
})

it('recovers after a failed catalog refresh on an already connected broker', async () => {
  const { broker, hip3 } = setup()
  hip3.mockResolvedValue(markets)
  await broker.init()

  hip3.mockRejectedValue(new Error('aborted'))
  await expect(broker.refreshCatalog()).rejects.toThrow('fetchMarkets(hip3)')

  hip3.mockResolvedValue(markets)
  await broker.init()
  expect(hip3).toHaveBeenCalledTimes(4)
})
