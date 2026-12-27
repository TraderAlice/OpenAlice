// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KlinePanel } from './KlinePanel'

const mocks = vi.hoisted(() => ({
  bars: vi.fn(),
  searchSources: vi.fn(),
  resolveBinding: vi.fn(),
  unbindAsset: vi.fn(),
  listWorkspaces: vi.fn(),
  openOrFocus: vi.fn(),
}))

vi.mock('lightweight-charts', () => ({
  CandlestickSeries: 'Candlestick',
  HistogramSeries: 'Histogram',
  createChart: () => ({
    addSeries: () => ({
      setData: vi.fn(),
      priceScale: () => ({ applyOptions: vi.fn() }),
    }),
    timeScale: () => ({ applyOptions: vi.fn(), fitContent: vi.fn() }),
    remove: vi.fn(),
  }),
}))

vi.mock('../../api/market', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/market')>()
  return {
    ...actual,
    barsApi: {
      bars: mocks.bars,
      searchSources: mocks.searchSources,
    },
  }
})

vi.mock('../../api/datafeed', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/datafeed')>()
  return {
    ...actual,
    datafeedApi: {
      ...actual.datafeedApi,
      resolveBinding: mocks.resolveBinding,
      unbindAsset: mocks.unbindAsset,
    },
  }
})

vi.mock('../workspace/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace/api')>()
  return {
    ...actual,
    listWorkspaces: mocks.listWorkspaces,
  }
})

vi.mock('../../tabs/store', () => ({
  useWorkspace: (selector: (state: { openOrFocus: typeof mocks.openOrFocus }) => unknown) => (
    selector({ openOrFocus: mocks.openOrFocus })
  ),
}))

vi.mock('./WatchlistButton', () => ({
  WatchlistButton: () => null,
}))

vi.mock('../../theme/useEffectiveTheme', () => ({
  useEffectiveTheme: () => 'dark',
  useEffectivePalette: () => 'default',
}))

vi.mock('../../theme/semanticColors', () => ({
  readSemanticColor: () => '#888888',
}))

describe('KlinePanel custom datafeed connect & self-healing UX', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.searchSources.mockResolvedValue({ candidates: [], count: 0 })
    mocks.listWorkspaces.mockResolvedValue([
      { id: 'ws-a', tag: 'A-Share Desk', template: 'chat' },
      { id: 'ws-quant', tag: 'Quant Lab', template: 'auto-quant-v2' },
    ])
  })

  afterEach(() => {
    cleanup()
  })

  it('renders diagnostic stderr and jumps back to the originating workspace on Repair with AI', async () => {
    mocks.resolveBinding.mockResolvedValue({
      binding: {
        binding: {
          assetKey: 'equity:600519.sh',
          assetClass: 'equity',
          symbol: '600519.SH',
          sourceId: 'eastmoney-a',
          nativeSymbol: '1.600519',
          updatedAt: '2026-12-09T00:00:00Z',
        },
        barId: 'eastmoney-a|1.600519',
        source: {
          id: 'eastmoney-a',
          workspaceId: 'ws-quant',
          entry: 'datafeeds/eastmoney.py',
          enabled: true,
          createdAt: '2026-12-09T00:00:00Z',
          updatedAt: '2026-12-09T00:00:00Z',
        },
        workspaceTag: 'Quant Lab',
        workspaceMissing: false,
      },
    })
    mocks.bars.mockResolvedValue({
      results: null,
      meta: null,
      error: 'HTTP 403: cookie expired',
      diagnostic: {
        sourceId: 'eastmoney-a',
        workspaceId: 'ws-quant',
        entry: 'datafeeds/eastmoney.py',
        method: 'getBars',
        command: ['python3', 'datafeeds/eastmoney.py'],
        exitCode: 1,
        timedOut: false,
        durationMs: 120,
        stderr: 'curl_cffi.HTTPError: 403 Forbidden',
      },
    })

    render(
      <MemoryRouter>
        <KlinePanel selection={{ symbol: '600519.SH', assetClass: 'equity' }} />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByText('HTTP 403: cookie expired')).toBeTruthy()
    })
    expect(screen.getByText(/datafeeds\/eastmoney\.py/)).toBeTruthy()
    expect(screen.getByText(/curl_cffi\.HTTPError: 403 Forbidden/)).toBeTruthy()

    const repairBtn = screen.getByRole('button', { name: /Repair with AI/i })
    // Error overlay must sit above TradingView lightweight-charts canvas layers (z-index 1-2).
    expect(repairBtn.closest('.z-20')).toBeTruthy()
    fireEvent.click(repairBtn)

    expect(mocks.openOrFocus).toHaveBeenCalledWith({
      kind: 'auto-quant-landing',
      params: {
        targetWsId: 'ws-quant',
        initialPrompt: expect.stringContaining('--symbol 1.600519'),
      },
    })
  })

  it('allows picking any workspace and launching AI Scraper connect workflow when unbound', async () => {
    mocks.resolveBinding.mockResolvedValue({ binding: null })
    mocks.bars.mockResolvedValue({
      results: [
        { date: '2026-01-02', open: 10, high: 11, low: 9, close: 10.5, volume: 100 },
      ],
      meta: {
        symbol: 'NVDA',
        from: '2026-01-02',
        to: '2026-01-02',
        bars: 1,
        source: 'vendor',
        sourceId: 'yfinance',
        barId: 'yfinance|NVDA',
        provider: 'yfinance',
      },
    })

    render(
      <MemoryRouter>
        <KlinePanel selection={{ symbol: 'NVDA', assetClass: 'equity' }} />
      </MemoryRouter>,
    )

    const wsSelect = await screen.findByLabelText('Target workspace for custom scraper')
    fireEvent.change(wsSelect, { target: { value: 'ws-quant' } })
    fireEvent.click(screen.getByRole('button', { name: /AI Scraper/i }))

    expect(mocks.openOrFocus).toHaveBeenCalledWith({
      kind: 'auto-quant-landing',
      params: {
        targetWsId: 'ws-quant',
        initialPrompt: expect.stringContaining('alice datafeed bind --asset-class equity --symbol NVDA'),
      },
    })
  })
})
