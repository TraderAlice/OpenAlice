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

  it('prefers yfinance for default scan, stamps federated barId, applies sort/limit, and caches for 45s TTL', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-25T14:30:00Z'))
      const registry = createDatafeedRegistry()

      const emScan = vi.fn(async (req) => ({
        sourceId: 'eastmoney',
        preset: req.preset ?? 'active',
        asOf: new Date().toISOString(),
        totalCount: 2,
        rows: [
          {
            barId: '',
            sourceId: '',
            symbol: '000858.SZ',
            nativeSymbol: '0.000858',
            name: '五粮液',
            assetClass: 'equity' as const,
            exchange: 'SZSE',
            price: 145.2,
            change: 3.1,
            changePct: 2.18,
            volume: 210_000,
            dollarVolume: 3_050_000_000,
            relativeVolume: 1.45,
          },
          {
            barId: '',
            sourceId: '',
            symbol: '600519.SH',
            nativeSymbol: '1.600519',
            name: '贵州茅台',
            assetClass: 'equity' as const,
            exchange: 'SSE',
            price: 1580.0,
            change: 42.0,
            changePct: 2.73,
            volume: 45_000,
            dollarVolume: 7_110_000_000,
            relativeVolume: 1.92,
          },
        ],
      }))

      const yfScan = vi.fn(async (req) => ({
        sourceId: 'yfinance',
        preset: req.preset ?? 'active',
        asOf: new Date().toISOString(),
        totalCount: 3,
        rows: [
          {
            barId: '',
            sourceId: '',
            symbol: 'AAPL',
            nativeSymbol: 'AAPL',
            name: 'Apple Inc.',
            assetClass: 'equity' as const,
            price: 230,
            change: 2.3,
            changePct: 1.01,
            volume: 40_000_000,
            dollarVolume: 9_200_000_000,
            relativeVolume: 0.95,
          },
          {
            barId: '',
            sourceId: '',
            symbol: 'NVDA',
            nativeSymbol: 'NVDA',
            name: 'NVIDIA Corp.',
            assetClass: 'equity' as const,
            price: 142,
            change: 12.5,
            changePct: 9.65,
            volume: 220_000_000,
            dollarVolume: 31_240_000_000,
            relativeVolume: 2.4,
          },
          {
            barId: '',
            sourceId: '',
            symbol: 'TSLA',
            nativeSymbol: 'TSLA',
            name: 'Tesla Inc.',
            assetClass: 'equity' as const,
            price: 350,
            change: -10.5,
            changePct: -2.91,
            volume: 85_000_000,
            dollarVolume: 29_750_000_000,
            relativeVolume: 1.3,
          },
        ],
      }))

      // Register eastmoney BEFORE yfinance to prove yfinance is preferred when sourceId is omitted
      registry.register(mockFeed('eastmoney', {
        getConfig: async () => ({
          supported_resolutions: ['1', '60', '1D'],
          supports_search: true,
          supports_quotes: true,
          supports_scanner: true,
          scanner_presets: ['gainers', 'losers', 'active'],
        }),
        scan: emScan,
      }))
      registry.register(mockFeed('yfinance', {
        getConfig: async () => ({
          supported_resolutions: ['1', '60', '1D'],
          supports_search: true,
          supports_quotes: true,
          supports_scanner: true,
          scanner_presets: ['active', 'gainers', 'losers', 'crypto_top'],
        }),
        scan: yfScan,
      }))

      const cfg = await registry.getConfig()
      expect(cfg.supports_scanner).toBe(true)
      expect(cfg.scanner_presets).toEqual(expect.arrayContaining(['active', 'gainers', 'losers', 'crypto_top']))

      // Default scan routes to yfinance, applies sortBy + limit, and stamps barId
      const defaultRes = await registry.scan({ preset: 'gainers', sortBy: 'change_pct', sortOrder: 'desc', limit: 2 })
      expect(defaultRes.sourceId).toBe('yfinance')
      expect(defaultRes.rows.map((r) => r.barId)).toEqual(['yfinance|NVDA', 'yfinance|AAPL'])
      expect(yfScan).toHaveBeenCalledTimes(1)
      expect(emScan).not.toHaveBeenCalled()
      expect(registry.getHealth('yfinance').status).toBe('healthy')

      // Repeat identical query within 45s -> served from TTL cache without calling feed.scan again
      vi.advanceTimersByTime(20_000)
      const cachedRes = await registry.scan({ preset: 'gainers', sortBy: 'change_pct', sortOrder: 'desc', limit: 2 })
      expect(cachedRes.rows.map((r) => r.symbol)).toEqual(['NVDA', 'AAPL'])
      expect(yfScan).toHaveBeenCalledTimes(1)

      // Advance past 45s TTL -> triggers fresh feed.scan
      vi.advanceTimersByTime(26_000)
      await registry.scan({ preset: 'gainers', sortBy: 'change_pct', sortOrder: 'desc', limit: 2 })
      expect(yfScan).toHaveBeenCalledTimes(2)

      // Explicit sourceId='eastmoney' preserves clean display symbol vs nativeSymbol in barId
      const emRes = await registry.scan({ sourceId: 'eastmoney', preset: 'gainers', sortBy: 'change_pct', sortOrder: 'desc' })
      expect(emRes.sourceId).toBe('eastmoney')
      expect(emRes.rows[0]).toMatchObject({
        barId: 'eastmoney|1.600519',
        sourceId: 'eastmoney',
        symbol: '600519.SH',
        nativeSymbol: '1.600519',
        name: '贵州茅台',
        changePct: 2.73,
      })
      expect(emRes.rows[1]).toMatchObject({
        barId: 'eastmoney|0.000858',
        symbol: '000858.SZ',
        nativeSymbol: '0.000858',
        name: '五粮液',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('records health error when scan fails and rejects feeds without scanner support', async () => {
    const registry = createDatafeedRegistry()
    registry.register(mockFeed('plain'))
    registry.register(mockFeed('broken-scanner', {
      getConfig: async () => ({
        supported_resolutions: ['1D'],
        supports_search: true,
        supports_scanner: true,
      }),
      scan: async () => {
        throw new Error('Upstream 503')
      },
    }))

    await expect(registry.scan({ sourceId: 'plain' })).rejects.toThrow(/does not support scanner/i)
    await expect(registry.scan({ sourceId: 'missing' })).rejects.toThrow(/Unknown datafeed "missing"/i)
    await expect(registry.scan({ sourceId: 'broken-scanner' })).rejects.toThrow(/Upstream 503/)
    expect(registry.getHealth('broken-scanner')).toMatchObject({
      status: 'broken',
      consecutiveFailures: 1,
    })
  })
})
