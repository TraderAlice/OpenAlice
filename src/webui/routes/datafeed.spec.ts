import { describe, expect, it } from 'vitest'
import { createDatafeedRegistry, type Datafeed } from '../../domain/market-data/datafeed/index.js'
import { createDatafeedRoutes } from './datafeed.js'

function makeTestApp() {
  const registry = createDatafeedRegistry()
  const feed: Datafeed = {
    id: 'demo',
    kind: 'custom',
    displayName: 'Demo Feed',
    barCapability: 'realtime',
    getConfig: async () => ({
      supported_resolutions: ['1', '60', '1D'],
      supports_search: true,
      supports_quotes: true,
    }),
    searchSymbols: async (q) => [
      {
        symbol: 'AAPL',
        full_name: 'demo|AAPL',
        description: `Apple (${q})`,
        exchange: 'demo',
        ticker: 'demo|AAPL',
        type: 'stock',
        assetClass: 'equity',
      },
    ],
    resolveSymbol: async (nativeSymbol) => ({
      name: nativeSymbol,
      ticker: `demo|${nativeSymbol}`,
      full_name: `demo|${nativeSymbol}`,
      description: 'Apple Inc.',
      type: 'stock',
      exchange: 'demo',
      listed_exchange: 'demo',
      timezone: 'America/New_York',
      session: '0930-1600',
      minmov: 1,
      pricescale: 100,
      has_intraday: true,
      has_daily: true,
      has_weekly_and_monthly: false,
      supported_resolutions: ['1', '60', '1D'],
      data_status: 'streaming',
      sourceId: 'demo',
      nativeSymbol,
      assetClass: 'equity',
      barCapability: 'realtime',
      sourceKind: 'custom',
    }),
    getBars: async (_info, _res, period) => {
      if (period.to < 1_700_000_000) {
        return { bars: [], noData: true, nextTime: 1_699_000_000 }
      }
      return {
        bars: [
          { time: 1_704_067_200_000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
          { time: 1_704_153_600_000, open: 11, high: 13, low: 10, close: 12, volume: 200 },
        ],
        noData: false,
      }
    },
    getQuotes: async (symbols) => symbols.map((n) => ({ s: 'ok', n, v: { lp: 185.2 } })),
  }
  registry.register(feed)
  return createDatafeedRoutes({ datafeedRegistry: registry })
}

describe('TradingView UDF /api/datafeed routes', () => {
  it('GET /config and GET /time return standard TradingView UDF payloads', async () => {
    const app = makeTestApp()
    const cfgRes = await app.request('/config')
    expect(cfgRes.status).toBe(200)
    expect(await cfgRes.json()).toMatchObject({
      supported_resolutions: ['1', '60', '1D'],
      supports_search: true,
      supports_time: true,
      supports_quotes: true,
    })

    const timeRes = await app.request('/time')
    expect(timeRes.status).toBe(200)
    expect(Number(await timeRes.text())).toBeGreaterThan(1_700_000_000)
  })

  it('GET /sources lists active registered feeds with capabilities', async () => {
    const app = makeTestApp()
    const res = await app.request('/sources')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      count: 1,
      sources: [expect.objectContaining({ id: 'demo', kind: 'custom', supports_quotes: true })],
    })
  })

  it('GET /search and GET /symbols return UDF symbol search & SymbolInfo', async () => {
    const app = makeTestApp()
    const searchRes = await app.request('/search?query=AAPL&exchange=demo')
    expect(searchRes.status).toBe(200)
    expect(await searchRes.json()).toEqual([
      expect.objectContaining({ symbol: 'AAPL', full_name: 'demo|AAPL', exchange: 'demo' }),
    ])

    const symRes = await app.request('/symbols?symbol=demo%7CAAPL')
    expect(symRes.status).toBe(200)
    expect(await symRes.json()).toMatchObject({
      name: 'AAPL',
      ticker: 'demo|AAPL',
      session: '0930-1600',
      pricescale: 100,
    })

    const missing = await app.request('/symbols')
    expect(missing.status).toBe(400)
  })

  it('GET /history encodes columnar UDF ok / no_data and validates params', async () => {
    const app = makeTestApp()
    const okRes = await app.request('/history?symbol=demo%7CAAPL&resolution=1D&from=1704000000&to=1704200000')
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toEqual({
      s: 'ok',
      t: [1_704_067_200, 1_704_153_600],
      o: [10, 11],
      h: [12, 13],
      l: [9, 10],
      c: [11, 12],
      v: [100, 200],
    })

    const noDataRes = await app.request('/history?symbol=demo%7CAAPL&resolution=1D&from=1600000000&to=1690000000')
    expect(noDataRes.status).toBe(200)
    expect(await noDataRes.json()).toEqual({ s: 'no_data', nextTime: 1_699_000_000 })

    const badRes = await app.request('/history?symbol=demo%7CAAPL&resolution=2h&from=1704000000&to=1704200000')
    expect(badRes.status).toBe(400)
    expect(await badRes.json()).toMatchObject({ s: 'error' })
  })

  it('GET /quotes returns UDF quote envelope', async () => {
    const app = makeTestApp()
    const res = await app.request('/quotes?symbols=demo%7CAAPL')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      s: 'ok',
      d: [{ s: 'ok', n: 'demo|AAPL', v: { lp: 185.2 } }],
    })
  })
})
