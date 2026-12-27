// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('lightweight-charts', () => {
  const createStubSeries = () => ({
    setData: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
  })
  return {
    CandlestickSeries: 'CandlestickSeries',
    HistogramSeries: 'HistogramSeries',
    LineSeries: 'LineSeries',
    createChart: vi.fn(() => ({
      addSeries: vi.fn(createStubSeries),
      subscribeCrosshairMove: vi.fn(),
      timeScale: () => ({ fitContent: vi.fn() }),
      remove: vi.fn(),
    })),
  }
})

import '../i18n'
import { i18n } from '../i18n'
import {
  EXPERIMENTS_CACHE_KEY,
  selectDrawnExperimentValue,
  selectSavedExperimentValue,
  useExperimentsStore,
} from '../experiments'
import { setMarketBoardsFixtureSeed } from './market/overview/useMarketBoardsData'
import { MarketPage } from './MarketPage'

let cleanupSeed: (() => void) | null = null

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  localStorage.removeItem(EXPERIMENTS_CACHE_KEY)
  useExperimentsStore.getState().resetToDefaults()
  // Enable the in-page variant switcher (also visible automatically in DEV or with ?preview.marketOverview=...)
  useExperimentsStore.getState().setSavedValue('showInPageExperimentSwitcher', true)

  cleanupSeed = setMarketBoardsFixtureSeed({
    active: [
      {
        key: 'equity:nvda',
        barId: 'yfinance|NVDA',
        sourceId: 'yfinance',
        symbol: 'NVDA',
        name: 'NVIDIA Corporation',
        assetClass: 'equity',
        tag: 'US',
        price: 142.6,
        change: 6.61,
        changePct: 4.86,
        volume: 269_000_000,
        dollarVolume: 38_400_000_000,
        relativeVolume: 1.94,
        low: 136.4,
        high: 143.5,
      },
      {
        key: 'equity:tsla',
        barId: 'yfinance|TSLA',
        sourceId: 'yfinance',
        symbol: 'TSLA',
        name: 'Tesla, Inc.',
        assetClass: 'equity',
        tag: 'US',
        price: 358.4,
        change: -13.92,
        changePct: -3.74,
        volume: 81_000_000,
        dollarVolume: 29_100_000_000,
        relativeVolume: 2.15,
        low: 354.1,
        high: 371.8,
      },
    ],
    gainers: [
      {
        key: 'equity:rgti',
        barId: 'yfinance|RGTI',
        sourceId: 'yfinance',
        symbol: 'RGTI',
        name: 'Rigetti Computing',
        assetClass: 'equity',
        tag: 'US',
        price: 11.84,
        change: 2.34,
        changePct: 24.63,
        volume: 288_000_000,
        dollarVolume: 3_420_000_000,
        relativeVolume: 4.82,
      },
    ],
    losers: [
      {
        key: 'equity:mrna',
        barId: 'yfinance|MRNA',
        sourceId: 'yfinance',
        symbol: 'MRNA',
        name: 'Moderna, Inc.',
        assetClass: 'equity',
        tag: 'US',
        price: 41.25,
        change: -5.43,
        changePct: -11.64,
        volume: 68_000_000,
        dollarVolume: 2_840_000_000,
        relativeVolume: 3.58,
      },
    ],
    watchlistRows: [
      {
        key: 'equity:000858.sz',
        barId: 'eastmoney|0.000858',
        sourceId: 'eastmoney',
        symbol: '000858.SZ',
        name: '五粮液',
        assetClass: 'equity',
        tag: 'CN-A',
        price: 146.85,
        change: 4.86,
        changePct: 3.42,
        volume: 46_500_000,
        dollarVolume: 6_840_000_000,
        relativeVolume: 2.38,
      },
    ],
    macroFx: [
      {
        key: 'equity:spy',
        barId: 'yfinance|SPY',
        sourceId: 'yfinance',
        symbol: 'SPY',
        name: 'S&P 500 ETF',
        assetClass: 'equity',
        tag: 'US',
        price: 601.45,
        change: 5.48,
        changePct: 0.92,
        volume: 47_500_000,
        dollarVolume: 28_600_000_000,
        relativeVolume: 1.16,
      },
    ],
    crypto: [
      {
        key: 'crypto:btc-usd',
        barId: 'yfinance|BTC-USD',
        sourceId: 'yfinance',
        symbol: 'BTC-USD',
        name: 'Bitcoin USD',
        assetClass: 'crypto',
        tag: 'CRYPTO',
        price: 99_420,
        change: 3_064,
        changePct: 3.18,
        volume: 344_000,
        dollarVolume: 34_200_000_000,
        relativeVolume: 1.62,
      },
    ],
    sectors: [
      {
        symbol: 'XLK',
        sector: 'Technology',
        returns: { '1D': 0.0246, '1W': 0.0482, '1M': 0.072, '3M': 0.124, '6M': 0.186 },
        rel_strength: { '1D': 0.0154, '1W': 0.034, '1M': 0.045, '3M': 0.068, '6M': 0.092 },
        momentum_acceleration: 0.42,
        dollar_volume: 14_800_000_000,
        dv_share: 0.258,
        dv_share_change: 0.012,
        rvol: 1.54,
        rotation_score: 88.4,
        bars: 180,
      },
    ],
    barsBySymbol: {
      NVDA: [
        { date: '2026-12-20', open: 135.2, high: 137.4, low: 134.8, close: 135.99, volume: 210_000_000 },
        { date: '2026-12-21', open: 136.5, high: 143.5, low: 136.4, close: 142.6, volume: 269_000_000 },
      ],
      TSLA: [
        { date: '2026-12-20', open: 368.0, high: 374.5, low: 366.2, close: 372.32, volume: 65_000_000 },
        { date: '2026-12-21', open: 370.4, high: 371.8, low: 354.1, close: 358.4, volume: 81_000_000 },
      ],
    },
  })
})

afterEach(() => {
  cleanup()
  cleanupSeed?.()
  cleanupSeed = null
  localStorage.removeItem(EXPERIMENTS_CACHE_KEY)
  useExperimentsStore.getState().resetToDefaults()
})

describe('MarketPage experiment variants', () => {
  it('opens onto the rolled-out Binance Markets Overview variant in English and previews columns, heatmap, and split ephemerally until committed', async () => {
    await i18n.changeLanguage('en')
    render(<MarketPage />)

    // Default rolled-out variant (`rolloutGeneration: 2`) is `binance`
    expect(await screen.findByTestId('market-variant-binance')).toBeTruthy()
    expect(selectSavedExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('binance')
    expect(screen.getByText('Instrument')).toBeTruthy()

    // Ephemeral click onto `B · Multi-List` (`columns`) switches the live DOM without mutating saved default
    fireEvent.click(screen.getByRole('button', { name: 'B · Multi-List' }))
    expect(await screen.findByTestId('market-variant-columns')).toBeTruthy()
    expect(selectDrawnExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('columns')
    expect(selectSavedExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('binance')

    // Ephemeral click onto `C · Heatmap` (`heatmap`)
    fireEvent.click(screen.getByRole('button', { name: 'C · Heatmap' }))
    expect(await screen.findByTestId('market-variant-heatmap')).toBeTruthy()
    expect(screen.getByText('Technology')).toBeTruthy()

    // Ephemeral click onto `D · Split K-Line` (`split`) + quick-peek K-line row selection
    fireEvent.click(screen.getByRole('button', { name: 'D · Split K-Line' }))
    expect(await screen.findByTestId('market-variant-split')).toBeTruthy()
    expect(screen.getByTestId('kline-tile-NVDA')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Full K-Line →' })).toBeTruthy()

    // Single-clicking TSLA row switches the right-hand Quick-Peek K-Line inspector to TSLA
    fireEvent.click(screen.getByRole('button', { name: /Tesla, Inc\./i }))
    expect(await screen.findByTestId('kline-tile-TSLA')).toBeTruthy()
    expect(selectSavedExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('binance')

    // Clicking `Set default` commits the previewed variant as the persisted default
    fireEvent.click(screen.getByRole('button', { name: /Set default/ }))
    expect(selectSavedExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('split')
    expect(useExperimentsStore.getState().previewOverrides.marketOverview).toBeUndefined()
  })

  it('localizes variant pills, board headers, and sector names cleanly when switched to Chinese', async () => {
    await i18n.changeLanguage('zh')
    try {
      render(<MarketPage />)
      expect(await screen.findByTestId('market-variant-binance')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'A · 币安总览' })).toBeTruthy()
      expect(screen.getByText('标的')).toBeTruthy()
      expect(screen.getByText('最新价')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: 'C · 热力大盘' }))
      expect(await screen.findByTestId('market-variant-heatmap')).toBeTruthy()
      expect(screen.getByText('科技')).toBeTruthy()
      expect(screen.getByRole('button', { name: /设为默认/ })).toBeTruthy()
    } finally {
      await i18n.changeLanguage('en')
    }
  })
})
