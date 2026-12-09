import { describe, expect, it, vi } from 'vitest'
import {
  createDatafeedRegistry,
  type Datafeed,
  type DynamicDatafeedProvider,
  type LibrarySymbolInfo,
} from './index.js'

function mockFeed(id: string, overrides: Partial<Datafeed> = {}): Datafeed {
  return {
    id,
    kind: 'custom',
    displayName: `Feed ${id}`,
    barCapability: 'realtime',
    getConfig: async () => ({
      supported_resolutions: ['1', '60', '1D'],
      supports_search: true,
      supports_quotes: Boolean(overrides.getQuotes),
    }),
    searchSymbols: async (q) => [
      {
        symbol: q.toUpperCase(),
        full_name: `${id}|${q.toUpperCase()}`,
        description: `${q.toUpperCase()} from ${id}`,
        exchange: id,
        ticker: `${id}|${q.toUpperCase()}`,
        type: 'stock',
        assetClass: 'equity',
      },
    ],
    resolveSymbol: async (nativeSymbol): Promise<LibrarySymbolInfo> => ({
      name: nativeSymbol,
      ticker: `${id}|${nativeSymbol}`,
      full_name: `${id}|${nativeSymbol}`,
      description: `${nativeSymbol} on ${id}`,
      type: 'stock',
      exchange: id,
      listed_exchange: id,
      timezone: 'Etc/UTC',
      session: '24x7',
      minmov: 1,
      pricescale: 100,
      has_intraday: true,
      has_daily: true,
      has_weekly_and_monthly: false,
      supported_resolutions: ['1', '60', '1D'],
      sourceId: id,
      nativeSymbol,
      assetClass: 'equity',
      barCapability: 'realtime',
      sourceKind: 'custom',
    }),
    getBars: async () => ({
      bars: [{ time: 1_704_067_200_000, open: 100, high: 110, low: 95, close: 105, volume: 42 }],
      noData: false,
    }),
    ...overrides,
  }
}

describe('DatafeedRegistry', () => {
  it('registers custom feeds dynamically, exposes them in getConfig/listSources, and supports unregister', async () => {
    const registry = createDatafeedRegistry()
    const feed = mockFeed('akshare')
    registry.register(feed)

    const sources = await registry.listSources()
    expect(sources).toEqual([
      expect.objectContaining({
        id: 'akshare',
        kind: 'custom',
        override: false,
        supported_resolutions: ['1', '60', '1D'],
      }),
    ])

    const cfg = await registry.getConfig()
    expect(cfg.exchanges).toEqual([{ value: 'akshare', name: 'Feed akshare', desc: 'Feed akshare (custom)' }])
    expect(cfg.supported_resolutions).toEqual(['1', '60', '1D'])

    expect(registry.unregister('akshare')).toBe(true)
    expect(await registry.resolveFeed('akshare')).toBeUndefined()
  })

  it('lets an override feed supersede a built-in dynamic feed for resolve, getBars, and search', async () => {
    const registry = createDatafeedRegistry()
    const builtinGetBars = vi.fn(async () => ({ bars: [], noData: true }))
    const builtin = mockFeed('eastmoney', { kind: 'vendor', barCapability: 'delayed', getBars: builtinGetBars })
    const provider: DynamicDatafeedProvider = {
      id: 'builtin-vendors',
      listFeeds: async () => [builtin],
      getFeed: async (id) => (id === 'eastmoney' ? builtin : undefined),
      searchAll: async () => [
        {
          symbol: '1.600519',
          full_name: 'eastmoney|1.600519',
          description: 'Builtin Moutai',
          exchange: 'eastmoney',
          ticker: 'eastmoney|1.600519',
          type: 'stock',
          assetClass: 'equity',
          barCapability: 'delayed',
          sourceKind: 'vendor',
        },
      ],
    }
    registry.registerDynamicProvider(provider)

    const hotGetBars = vi.fn(async () => ({
      bars: [{ time: 1_704_067_200_000, open: 1800, high: 1820, low: 1790, close: 1810, volume: 999 }],
      noData: false,
    }))
    const hotPatch = mockFeed('eastmoney', {
      displayName: 'Eastmoney Hot Patch',
      searchSymbols: async () => [
        {
          symbol: '1.600519',
          full_name: 'eastmoney|1.600519',
          description: 'Hot Patched Moutai',
          exchange: 'eastmoney',
          ticker: 'eastmoney|1.600519',
          type: 'stock',
          assetClass: 'equity',
        },
      ],
      getBars: hotGetBars,
    })
    registry.register(hotPatch, { override: true })

    const hits = await registry.searchSymbols('600519')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.description).toBe('Hot Patched Moutai')

    const { result } = await registry.getBars('eastmoney|1.600519', '1D', {
      from: 1_704_000_000,
      to: 1_704_200_000,
    })
    expect(result.bars[0]?.close).toBe(1810)
    expect(hotGetBars).toHaveBeenCalledOnce()
    expect(builtinGetBars).not.toHaveBeenCalled()
  })

  it('scopes searchSymbols when exchange (= sourceId) is provided and routes getQuotes per feed', async () => {
    const registry = createDatafeedRegistry()
    registry.register(mockFeed('feed-a', {
      getQuotes: async (symbols) => symbols.map((n) => ({ s: 'ok', n, v: { lp: 123.45 } })),
    }))
    registry.register(mockFeed('feed-b'))

    const scoped = await registry.searchSymbols('AAPL', { exchange: 'feed-b' })
    expect(scoped.map((item) => item.full_name)).toEqual(['feed-b|AAPL'])

    const quotes = await registry.getQuotes(['feed-a|AAPL', 'feed-b|AAPL', 'missing|AAPL'])
    expect(quotes).toEqual(expect.arrayContaining([
      { s: 'ok', n: 'feed-a|AAPL', v: { lp: 123.45 } },
      { s: 'error', n: 'feed-b|AAPL', v: { errmsg: 'Datafeed "feed-b" does not support quotes' } },
      { s: 'error', n: 'missing|AAPL', v: { errmsg: 'Unknown datafeed "missing"' } },
    ]))
  })
})
