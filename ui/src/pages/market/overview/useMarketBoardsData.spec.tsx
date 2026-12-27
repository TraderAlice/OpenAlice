// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chartMocks = vi.hoisted(() => ({
  createChartOpts: [] as Array<Record<string, unknown>>,
  chartApplyOptions: vi.fn(),
}))

const apiMocks = vi.hoisted(() => ({
  quotes: vi.fn(),
  scan: vi.fn(),
  catalog: vi.fn(),
  sectorRotation: vi.fn(),
  movers: vi.fn(),
  bars: vi.fn(),
  searchSources: vi.fn(),
}))

vi.mock('lightweight-charts', () => {
  const createStubSeries = () => ({
    setData: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
  })
  return {
    CandlestickSeries: 'CandlestickSeries',
    HistogramSeries: 'HistogramSeries',
    LineSeries: 'LineSeries',
    createChart: vi.fn((_el: unknown, opts: Record<string, unknown>) => {
      chartMocks.createChartOpts.push(opts)
      return {
        addSeries: vi.fn(createStubSeries),
        applyOptions: chartMocks.chartApplyOptions,
        subscribeCrosshairMove: vi.fn(),
        timeScale: () => ({ fitContent: vi.fn() }),
        remove: vi.fn(),
      }
    }),
  }
})

vi.mock('../../../api/datafeed', () => ({
  datafeedApi: {
    quotes: apiMocks.quotes,
    scan: apiMocks.scan,
    catalog: apiMocks.catalog,
  },
}))

vi.mock('../../../api/market', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/market')>()
  return {
    ...actual,
    marketApi: {
      ...actual.marketApi,
      sectorRotation: apiMocks.sectorRotation,
    },
    barsApi: {
      ...actual.barsApi,
      bars: apiMocks.bars,
      searchSources: apiMocks.searchSources,
    },
  }
})

vi.mock('../../../api/reference', () => ({
  referenceApi: {
    movers: apiMocks.movers,
    valuation: vi.fn().mockResolvedValue(null),
  },
}))

import '../../../i18n'
import { i18n } from '../../../i18n'
import { useDatafeedCatalogStore } from '../../../live/datafeed-catalog'
import { useWatchlist } from '../../../tabs/watchlist-store'
import { TerminalKlineTile } from './TerminalKlineTile'
import {
  normalizeQuoteLookupKeys,
  parseCnAshareSymbol,
  resolveWatchlistTarget,
  useMarketBoardsData,
} from './useMarketBoardsData'

beforeEach(async () => {
  vi.clearAllMocks()
  chartMocks.createChartOpts.length = 0
  await i18n.changeLanguage('en')

  apiMocks.scan.mockResolvedValue({ ok: true, rows: [] })
  apiMocks.sectorRotation.mockResolvedValue({ sectors: [], benchmark: { symbol: 'SPY', returns: {} } })
  apiMocks.movers.mockResolvedValue({ active: [], gainers: [], losers: [], growthTech: [], smallCaps: [] })
  apiMocks.catalog.mockResolvedValue({
    sources: [
      {
        id: 'eastmoney',
        origin: 'builtin',
        kind: 'vendor',
        displayName: 'Eastmoney',
        enabled: true,
        active: true,
        overridden: false,
        supportedResolutions: ['1D'],
        health: { status: 'healthy', consecutiveFailures: 0 },
        boundAssets: [],
      },
    ],
    bindings: [],
  })
  apiMocks.bars.mockResolvedValue({
    results: [
      { date: '2026-08-14', open: 140, high: 146, low: 139, close: 145, volume: 1_000_000 },
      { date: '2026-08-15', open: 145, high: 148, low: 144, close: 146.85, volume: 1_200_000 },
    ],
    meta: null,
  })
  apiMocks.searchSources.mockResolvedValue({ candidates: [], count: 0 })

  useDatafeedCatalogStore.setState({
    sources: [
      {
        id: 'eastmoney',
        origin: 'builtin',
        kind: 'vendor',
        displayName: 'Eastmoney',
        enabled: true,
        active: true,
        overridden: false,
        supportedResolutions: ['1D'],
        health: { status: 'healthy', consecutiveFailures: 0 },
        boundAssets: [],
      },
    ],
    bindings: [],
    loading: false,
    loaded: true,
    error: null,
    lastFetchedAt: Date.now(),
  })
  useWatchlist.setState({ entries: [], dismissedBoundKeys: [] })
})

afterEach(async () => {
  cleanup()
  useWatchlist.setState({ entries: [], dismissedBoundKeys: [] })
  await i18n.changeLanguage('en')
})

describe('A-share Watchlist routing & lookup normalization', () => {
  it('routes *.SZ, *.SH, *.SS, *.BJ, 0.xxxxxx, and 1.xxxxxx to eastmoney instead of yfinance', () => {
    const emptyBindings = new Map()
    for (const [symbol, expectedQuoteId] of [
      ['000858.SZ', 'eastmoney|0.000858'],
      ['600519.SH', 'eastmoney|1.600519'],
      ['600519.SS', 'eastmoney|1.600519'],
      ['430047.BJ', 'eastmoney|0.430047'],
      ['0.000858', 'eastmoney|0.000858'],
      ['1.600519', 'eastmoney|1.600519'],
    ] as const) {
      expect(parseCnAshareSymbol(symbol)).not.toBeNull()
      const resolved = resolveWatchlistTarget('equity', symbol, emptyBindings, true)
      expect(resolved.quoteId).toBe(expectedQuoteId)
      expect(resolved.sourceId).toBe('eastmoney')
      expect(resolved.tag).toBe('CN-A')
    }

    expect(normalizeQuoteLookupKeys('eastmoney|000858.SZ')).toEqual(
      expect.arrayContaining(['eastmoney|000858.sz', 'eastmoney|0.000858', 'ashare:0.000858']),
    )
    expect(normalizeQuoteLookupKeys('eastmoney|0.000858')).toEqual(
      expect.arrayContaining(['eastmoney|0.000858', 'eastmoney|000858.sz', 'ashare:0.000858']),
    )
  })

  it('populates Watchlist live prices whether /api/datafeed/quotes echoes eastmoney|000858.SZ or eastmoney|0.000858', async () => {
    useWatchlist.setState({
      entries: [
        { assetClass: 'equity', symbol: '000858.SZ', addedAt: 2 },
        { assetClass: 'equity', symbol: '600519.SH', addedAt: 1 },
      ],
      dismissedBoundKeys: [],
    })

    apiMocks.quotes.mockImplementation(async (symbols: string[]) => {
      if (symbols.some((s) => s.startsWith('eastmoney|'))) {
        // Deliberately return mixed ticker (`eastmoney|000858.SZ`) and secid (`eastmoney|1.600519`) keys
        return {
          s: 'ok',
          d: [
            {
              s: 'ok',
              n: 'eastmoney|000858.SZ',
              v: { lp: 146.85, ch: 4.86, chp: 3.42, description: '五粮液' },
            },
            {
              s: 'ok',
              n: 'eastmoney|1.600519',
              v: { lp: 1559.0, ch: 21.0, chp: 1.37, description: '贵州茅台' },
            },
          ],
        }
      }
      return { s: 'ok', d: [] }
    })

    const { result } = renderHook(() => useMarketBoardsData())

    await waitFor(() => {
      const wly = result.current.watchlistRows.find((r) => r.symbol === '000858.SZ')
      const mt = result.current.watchlistRows.find((r) => r.symbol === '600519.SH')
      expect(wly?.price).toBe(146.85)
      expect(wly?.changePct).toBe(3.42)
      expect(wly?.name).toBe('五粮液')
      expect(mt?.price).toBe(1559.0)
      expect(mt?.changePct).toBe(1.37)
      expect(mt?.name).toBe('贵州茅台')
    })

    expect(apiMocks.quotes).toHaveBeenCalledWith(['eastmoney|0.000858', 'eastmoney|1.600519'])
  })
})

describe('TerminalKlineTile lightweight-charts locale sync', () => {
  it('passes i18n.language into createChart and syncs localization via applyOptions on language switch', async () => {
    await i18n.changeLanguage('en')

    render(
      <TerminalKlineTile
        slot={{
          key: 'equity:nvda',
          symbol: 'NVDA',
          assetClass: 'equity',
          barId: 'yfinance|NVDA',
          label: 'NVIDIA',
          tag: 'US',
        }}
        interval="1d"
        onExpand={() => undefined}
      />,
    )

    expect(chartMocks.createChartOpts[0]).toMatchObject({
      localization: { locale: 'en' },
    })

    await act(async () => {
      await i18n.changeLanguage('zh')
    })

    expect(chartMocks.chartApplyOptions).toHaveBeenCalledWith({
      localization: { locale: 'zh' },
    })
  })
})
