/**
 * Federated bar service — deterministic unit tests (mocked Datafeeds & UTA gateway, no network).
 */
import { describe, it, expect, vi } from 'vitest'
import { createBarService, buildDefaultDatafeedRegistry, parseBarId, formatBarId, isDerivativeBarId } from './index.js'
import type { BarServiceDeps, UtaBarGateway } from './types.js'
import type { Datafeed, DatafeedBar, LibrarySymbolInfo, PeriodParams, ResolutionString } from '../datafeed/index.js'
import type { Bar } from '@traderalice/uta-protocol'

const SAMPLE_BARS: DatafeedBar[] = [
  { time: Date.parse('2024-01-03T00:00:00.000Z'), date: '2024-01-03', open: 3, high: 4, low: 2, close: 3.5, volume: 30 },
  { time: Date.parse('2024-01-01T00:00:00.000Z'), date: '2024-01-01', open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
  { time: Date.parse('2024-01-02T00:00:00.000Z'), date: '2024-01-02', open: 2, high: 3, low: 1.5, close: 2.5, volume: 20 },
]

function makeMockVendorFeed(
  id: string,
  opts: {
    bars?: DatafeedBar[]
    onGetBars?: (symbolInfo: LibrarySymbolInfo, resolution: ResolutionString, params: PeriodParams) => void
  } = {},
): Datafeed {
  const getBarsMock = vi.fn(async (symbolInfo: LibrarySymbolInfo, resolution: ResolutionString, params: PeriodParams) => {
    opts.onGetBars?.(symbolInfo, resolution, params)
    const bars = opts.bars ?? SAMPLE_BARS
    return { bars, noData: bars.length === 0 }
  })
  return {
    id,
    kind: 'vendor',
    displayName: id === 'yfinance' ? 'Yahoo Finance' : id,
    barCapability: 'delayed',
    async getConfig() {
      return { supported_resolutions: ['1', '5', '15', '30', '60', '1D', '1W'], supports_search: true }
    },
    async searchSymbols(query: string) {
      if (query.toUpperCase().includes('AAPL')) {
        return [{
          symbol: 'AAPL',
          full_name: `${id}|AAPL`,
          description: 'Apple Inc.',
          exchange: id,
          ticker: `${id}|AAPL`,
          type: 'stock',
          assetClass: 'equity',
          barCapability: 'delayed',
          sourceKind: 'vendor',
        }]
      }
      return []
    },
    async resolveSymbol(nativeSymbol: string, hint) {
      return {
        name: nativeSymbol,
        ticker: `${id}|${nativeSymbol}`,
        full_name: `${id}|${nativeSymbol}`,
        description: `${nativeSymbol} (${id})`,
        type: 'stock',
        exchange: id,
        listed_exchange: id,
        timezone: 'America/New_York',
        session: '0930-1600',
        minmov: 1,
        pricescale: 100,
        has_intraday: true,
        has_daily: true,
        has_weekly_and_monthly: true,
        supported_resolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
        sourceId: id,
        nativeSymbol,
        assetClass: hint?.assetClass ?? 'equity',
        barCapability: 'delayed',
        sourceKind: 'vendor',
      }
    },
    getBars: getBarsMock,
  }
}

function makeDeps(
  over: Partial<BarServiceDeps> & {
    bars?: DatafeedBar[]
    onGetBars?: (symbolInfo: LibrarySymbolInfo, resolution: ResolutionString, params: PeriodParams) => void
    bindingSearch?: (query: string) => ReturnType<Datafeed['searchSymbols']> extends Promise<infer T> ? T : never
  } = {},
): BarServiceDeps & { yfFeed: Datafeed; fmpFeed: Datafeed } {
  const vendorProviders = over.vendorProviders ?? {
    equity: 'yfinance',
    crypto: 'yfinance',
    currency: 'yfinance',
    commodity: 'yfinance',
  }
  const utaManager: UtaBarGateway = over.utaManager ?? {
    has: async () => false,
    get: async () => undefined,
    searchContracts: async () => [],
  }
  const registry = over.datafeedRegistry ?? buildDefaultDatafeedRegistry({
    utaManager,
    vendorProviders,
    ...(over.bindingSearch ? { bindingSearch: over.bindingSearch } : {}),
  })
  const yfFeed = makeMockVendorFeed('yfinance', { bars: over.bars, onGetBars: over.onGetBars })
  const fmpFeed = makeMockVendorFeed('fmp', { bars: over.bars, onGetBars: over.onGetBars })
  if (!over.datafeedRegistry) {
    registry.register(yfFeed)
    registry.register(fmpFeed)
  }
  return {
    utaManager,
    vendorProviders,
    datafeedRegistry: registry,
    ...(over.resolveBinding ? { resolveBinding: over.resolveBinding } : {}),
    yfFeed,
    fmpFeed,
  }
}

describe('barId helpers', () => {
  it('round-trips', () => {
    expect(formatBarId('yfinance', 'AAPL')).toBe('yfinance|AAPL')
    expect(parseBarId('yfinance|AAPL')).toEqual({ sourceId: 'yfinance', nativeSymbol: 'AAPL' })
  })
  it('splits on the FIRST | only (nativeKey may contain |)', () => {
    expect(parseBarId('bybit-main|ETH/USDT:USDT')).toEqual({ sourceId: 'bybit-main', nativeSymbol: 'ETH/USDT:USDT' })
    expect(parseBarId('a|b|c')).toEqual({ sourceId: 'a', nativeSymbol: 'b|c' })
  })
  it('rejects malformed', () => {
    expect(parseBarId('AAPL')).toBeNull()
    expect(parseBarId('|AAPL')).toBeNull()
    expect(parseBarId('yfinance|')).toBeNull()
  })
  it('distinguishes spot/native assets from perpetual and dated derivatives', () => {
    expect(isDerivativeBarId('alpaca|AAPL')).toBe(false)
    expect(isDerivativeBarId('binance|BTC/USDT')).toBe(false)
    expect(isDerivativeBarId('binance|AAPL/USDT:USDT')).toBe(true)
    expect(isDerivativeBarId('okx|BTC/USD:USD-310613')).toBe(true)
  })
})

describe('getBars — script/vendor branch', () => {
  it('sorts ascending, builds meta, and records healthy status in registry', async () => {
    const deps = makeDeps()
    const svc = createBarService(deps)
    const { bars, meta } = await svc.getBars({ symbol: 'AAPL', assetClass: 'equity' }, { interval: '1d' })
    expect(bars.map((b) => b.date)).toEqual(['2024-01-01', '2024-01-02', '2024-01-03'])
    expect(meta).toMatchObject({
      symbol: 'AAPL', from: '2024-01-01', to: '2024-01-03', bars: 3,
      source: 'vendor', sourceId: 'yfinance', barId: 'yfinance|AAPL', provider: 'yfinance', barCapability: 'delayed',
    })
    expect(deps.datafeedRegistry?.getHealth('yfinance').status).toBe('healthy')
  })

  it('routes each asset class to its configured provider', async () => {
    const deps = makeDeps({ vendorProviders: { equity: 'fmp', crypto: 'yfinance', currency: 'yfinance', commodity: 'fmp' } })
    const svc = createBarService(deps)
    const eq = await svc.getBars({ symbol: 'AAPL', assetClass: 'equity' }, { interval: '1d' })
    const cr = await svc.getBars({ symbol: 'BTC', assetClass: 'crypto' }, { interval: '1h' })
    const cm = await svc.getBars({ symbol: 'gold', assetClass: 'commodity' }, { interval: '1d' })
    expect(eq.meta.sourceId).toBe('fmp')
    expect(cr.meta.sourceId).toBe('yfinance')
    expect(cm.meta.sourceId).toBe('fmp')
  })

  it('prefers explicit asset binding over default vendor provider', async () => {
    const deps = makeDeps({
      resolveBinding: (assetClass, symbol) =>
        assetClass === 'equity' && symbol === '600519.SH'
          ? { sourceId: 'fmp', nativeSymbol: '1.600519' }
          : null,
    })
    const svc = createBarService(deps)
    const { meta } = await svc.getBars({ symbol: '600519.SH', assetClass: 'equity' }, { interval: '1d' })
    expect(meta).toMatchObject({
      sourceId: 'fmp',
      symbol: '1.600519',
      barId: 'fmp|1.600519',
      bound: true,
    })
  })

  it('truncates to `count` (keeps most recent)', async () => {
    const svc = createBarService(makeDeps())
    const { bars } = await svc.getBars({ symbol: 'AAPL', assetClass: 'equity' }, { interval: '1d', count: 2 })
    expect(bars.map((b) => b.date)).toEqual(['2024-01-02', '2024-01-03'])
  })

  it('freshness contract: marks data stale when it does not reach the asOf anchor', async () => {
    const svc = createBarService(makeDeps())
    const cur = await svc.getBars({ symbol: 'AAPL', assetClass: 'equity' }, { interval: '1d', end: '2024-01-03' })
    expect(cur.meta).toMatchObject({ asOf: '2024-01-03', isLatestActual: true, staleTradingDays: 0 })
    const stale = await svc.getBars({ symbol: 'AAPL', assetClass: 'equity' }, { interval: '1d', end: '2024-01-08' })
    expect(stale.meta).toMatchObject({ asOf: '2024-01-08', isLatestActual: false, staleTradingDays: 3 })
  })

  it('caps at MAX_BARS', async () => {
    const big: DatafeedBar[] = Array.from({ length: 6000 }, (_, i) => ({
      time: Date.parse('2020-01-01T00:00:00.000Z') + i * 60_000,
      open: 1, high: 1, low: 1, close: 1, volume: 1,
    }))
    const svc = createBarService(makeDeps({ bars: big }))
    const { bars } = await svc.getBars({ symbol: 'X', assetClass: 'equity' }, { interval: '1m' })
    expect(bars.length).toBe(5000)
  })

  it('rejects invalid barId and unknown sourceId', async () => {
    const svc = createBarService(makeDeps())
    await expect(svc.getBars({ barId: 'AAPL', assetClass: 'equity' }, { interval: '1d' })).rejects.toThrow(/Invalid barId/)
    await expect(svc.getBars({ barId: 'unavailable|AAPL' }, { interval: '1d' })).rejects.toThrow(/Unknown datafeed/)
  })
})

describe('getBars — UTA branch', () => {
  const WIRE = [
    { timestamp: '2024-02-02T00:00:00.000Z', open: '2', high: '3', low: '1', close: '2.5', volume: '200' },
    { timestamp: '2024-02-01T00:00:00.000Z', open: '1', high: '2', low: '0.5', close: '1.5', volume: '100' },
  ] as unknown as Bar[]

  it('discriminates uta via gateway, converts string→number, tags realtime, and records UTA health', async () => {
    const getHistorical = vi.fn(async () => WIRE)
    const utaManager: UtaBarGateway = {
      has: async (id) => id === 'alpaca-paper',
      get: async () => ({ getHistorical }),
      searchContracts: async () => [],
    }
    const deps = makeDeps({ utaManager })
    const svc = createBarService(deps)
    const { bars, meta } = await svc.getBars({ barId: 'alpaca-paper|AAPL' }, { interval: '1d' })
    expect(bars).toEqual([
      { date: '2024-02-01', open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 },
      { date: '2024-02-02', open: 2, high: 3, low: 1, close: 2.5, volume: 200 },
    ])
    expect(meta).toMatchObject({ source: 'uta', sourceId: 'alpaca-paper', barId: 'alpaca-paper|AAPL', barCapability: 'realtime' })
    expect(deps.datafeedRegistry?.getHealth('alpaca-paper').status).toBe('healthy')
  })

  it('reports the broker honest bar quality (alpaca free = iex)', async () => {
    const utaManager: UtaBarGateway = {
      has: async (id) => id === 'alpaca-paper',
      get: async () => ({ getHistorical: async () => WIRE }),
      searchContracts: async () => [],
      getBarCapabilities: async () => ({ 'alpaca-paper': 'iex' }),
    }
    const svc = createBarService(makeDeps({ utaManager }))
    const { meta } = await svc.getBars({ barId: 'alpaca-paper|AAPL' }, { interval: '1d' })
    expect(meta.barCapability).toBe('iex')
  })

  it('rejects a UTA source that does not advertise historical-bar support', async () => {
    const getHistorical = vi.fn(async () => WIRE)
    const utaManager: UtaBarGateway = {
      has: async (id) => id === 'ibkr',
      get: async () => ({ getHistorical }),
      searchContracts: async () => [],
      getBarCapabilities: async () => ({}),
    }
    const svc = createBarService(makeDeps({ utaManager }))
    await expect(svc.getBars({ barId: 'ibkr|AAPL' }, { interval: '1d' }))
      .rejects.toThrow(/does not advertise historical-bar support/)
    expect(getHistorical).not.toHaveBeenCalled()
  })

  it('renders a daily broker bar date-only even when stamped at the session open', async () => {
    const dailyWire = [
      { timestamp: '2026-02-17T05:00:00.000Z', open: '1', high: '2', low: '0.5', close: '1.5', volume: '100' },
      { timestamp: '2026-06-25T04:00:00.000Z', open: '2', high: '3', low: '1', close: '2.5', volume: '200' },
    ] as unknown as Bar[]
    const utaManager: UtaBarGateway = {
      has: async (id) => id === 'alpaca-paper',
      get: async () => ({ getHistorical: async () => dailyWire }),
      searchContracts: async () => [],
    }
    const svc = createBarService(makeDeps({ utaManager }))
    const { bars } = await svc.getBars({ barId: 'alpaca-paper|AAPL' }, { interval: '1d' })
    expect(bars.map((b) => b.date)).toEqual(['2026-02-17', '2026-06-25'])
  })

  it('count-only request carries both a bounded window and a tail limit', async () => {
    const getHistorical = vi.fn(async (_ref: unknown, params: { start?: Date; limit?: number }) => {
      void params
      return WIRE
    })
    const utaManager: UtaBarGateway = {
      has: async (id) => id === 'alpaca-paper',
      get: async () => ({ getHistorical }),
      searchContracts: async () => [],
    }
    const svc = createBarService(makeDeps({ utaManager }))
    await svc.getBars({ barId: 'alpaca-paper|AAPL' }, { interval: '1d', count: 60 })
    const params = getHistorical.mock.calls[0][1]
    expect(params.start).toBeInstanceOf(Date)
    expect(params.limit).toBe(60)
  })
})

describe('searchBarSources — federated candidates', () => {
  it('maps vendor results to barId-tagged candidates', async () => {
    const svc = createBarService(makeDeps())
    const out = await svc.searchBarSources('AAPL')
    expect(out[0]).toMatchObject({
      barId: 'yfinance|AAPL', source: 'vendor', sourceId: 'yfinance', symbol: 'AAPL', assetClass: 'equity',
    })
    expect(out[0].label).toContain('AAPL')
    expect(out[0].label).toContain('delayed')
  })

  it('includes bound assets from bindingSearch in federated search results', async () => {
    const svc = createBarService(makeDeps({
      bindingSearch: (q) => q.includes('茅台') ? [{
        symbol: '600519.SH',
        full_name: 'eastmoney-custom|1.600519',
        description: '贵州茅台',
        exchange: 'eastmoney-custom',
        ticker: 'eastmoney-custom|1.600519',
        type: 'stock',
        assetClass: 'equity',
        barCapability: 'free',
        sourceKind: 'custom',
        bound: true,
      }] : [],
    }))
    const out = await svc.searchBarSources('贵州茅台')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      barId: 'eastmoney-custom|1.600519',
      source: 'custom',
      sourceId: 'eastmoney-custom',
      symbol: '600519.SH',
      name: '贵州茅台',
      assetClass: 'equity',
    })
  })

  it('unions UTA broker hits and ranks real assets ahead of derivatives', async () => {
    const utaManager = {
      has: async () => true,
      get: async () => undefined,
      searchContracts: async () => [
        {
          source: 'binance-readonly',
          contract: { aliceId: 'binance-readonly|AAPL/USDT:USDT', symbol: 'AAPL', secType: 'CRYPTO_PERP' },
          derivativeSecTypes: ['CRYPTO_PERP'],
          assetClass: 'crypto',
        },
        {
          source: 'alpaca-paper',
          contract: { aliceId: 'alpaca-paper|AAPL', symbol: 'AAPL', secType: 'STK' },
          derivativeSecTypes: [],
          assetClass: 'equity',
        },
      ],
      getBarCapabilities: async () => ({
        'binance-readonly': 'realtime',
        'alpaca-paper': 'iex',
      }),
    } as never

    const out = await createBarService(makeDeps({ utaManager })).searchBarSources('AAPL')
    expect(out[0]).toMatchObject({ barId: 'alpaca-paper|AAPL', assetClass: 'equity', barCapability: 'iex' })
    expect(out.findIndex((c) => c.barId === 'binance-readonly|AAPL/USDT:USDT'))
      .toBeGreaterThan(out.findIndex((c) => c.barId === 'yfinance|AAPL'))
  })

  it('survives one side failing (vendor still returns if UTA throws)', async () => {
    const utaManager = {
      has: async () => true,
      get: async () => undefined,
      searchContracts: async () => { throw new Error('uta down') },
    } as never
    const svc = createBarService(makeDeps({ utaManager }))
    const out = await svc.searchBarSources('AAPL')
    expect(out.some((c) => c.source === 'vendor')).toBe(true)
    expect(out.some((c) => c.source === 'uta')).toBe(false)
  })
})

describe('raw bar contract', () => {
  it.each([
    { interval: '2h' }, { interval: '1d', count: 0 }, { interval: '1d', count: 5001 },
    { interval: '1d', start: '2024-02-30' }, { interval: '1d', start: '2024-02-01', end: '2024-01-01' },
    { interval: '1d', asOf: '2024-01-01', end: '2024-01-02' },
  ])('rejects invalid windows before contacting providers: %j', async (opts) => {
    const deps = makeDeps()
    await expect(createBarService(deps).getBars({ symbol: 'AAPL', assetClass: 'equity' }, opts)).rejects.toThrow()
    expect(deps.yfFeed.getBars).not.toHaveBeenCalled()
  })

  it('honors asOf and explicit lower bounds even when a feed over-returns', async () => {
    const result = await createBarService(makeDeps()).getBars(
      { symbol: 'AAPL', assetClass: 'equity' },
      { interval: '1d', start: '2024-01-02', asOf: '2024-01-02' },
    )
    expect(result.bars.map((bar) => bar.date)).toEqual(['2024-01-02'])
    expect(result.meta).toMatchObject({ interval: '1d', limit: 5000, truncatedRows: 0, asOf: '2024-01-02' })
  })

  it('does not ask for months of data for twenty five-minute candles', async () => {
    let seenFrom = 0
    const deps = makeDeps({ onGetBars: (_info, _res, params) => { seenFrom = params.from } })
    await createBarService(deps).getBars({ barId: 'yfinance|AAPL', assetClass: 'equity' }, { interval: '5m', count: 20 })
    expect(Date.now() - seenFrom * 1000).toBeLessThan(12 * 86400000)
  })

  it('preserves the full broker end day and filters over-returned intraday bars', async () => {
    const getHistorical = vi.fn(async () =>
      ['2024-01-01T23:00:00Z', '2024-01-02T00:00:00Z', '2024-01-02T23:00:00Z', '2024-01-03T00:00:00Z'].map((timestamp) => ({
        timestamp, open: '1', high: '2', low: '0', close: '1', volume: '10',
      })) as unknown as Bar[],
    )
    const svc = createBarService(makeDeps({
      utaManager: { has: async () => true, get: async () => ({ getHistorical }), searchContracts: async () => [] },
    }))
    const result = await svc.getBars({ barId: 'test|AAPL' }, { interval: '1h', start: '2024-01-02', asOf: '2024-01-02' })
    expect(result.bars.map((b) => b.date)).toEqual(['2024-01-02T00:00:00.000Z', '2024-01-02T23:00:00.000Z'])
    expect(getHistorical.mock.calls[0]).toEqual([{ aliceId: 'test|AAPL' }, expect.objectContaining({ end: new Date('2024-01-02T23:59:59.999Z') })])
  })
})
