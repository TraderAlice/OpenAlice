// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('lightweight-charts', () => {
  const createStubSeries = () => ({
    setData: vi.fn(),
    createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
    removePriceLine: vi.fn(),
    applyOptions: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
  })
  return {
    CandlestickSeries: 'CandlestickSeries',
    HistogramSeries: 'HistogramSeries',
    LineSeries: 'LineSeries',
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3, SparseDotted: 4 },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 },
    createChart: vi.fn(() => ({
      addSeries: vi.fn(createStubSeries),
      applyOptions: vi.fn(),
      resize: vi.fn(),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      timeScale: () => ({ fitContent: vi.fn(), applyOptions: vi.fn() }),
      priceScale: () => ({ applyOptions: vi.fn() }),
      remove: vi.fn(),
    })),
  }
})

import { createChart } from 'lightweight-charts'
import '../../i18n'
import { i18n } from '../../i18n'
import { datafeedApi } from '../../api/datafeed'
import type { HistoricalBar } from '../../api/market'
import { useWatchlist } from '../../tabs/watchlist-store'
import {
  buildCanvasWatchlistQuoteId,
  indexCanvasQuoteResponses,
  lookupCanvasQuoteForSymbol,
} from './CanvasMarketWidgets'
import {
  CANVAS_CACHE_STORAGE_KEY,
  getActiveCanvasPage,
  setCanvasFixtureSeed,
  useTradingCanvasStore,
} from './store'
import TradingCanvasWorkbench from './TradingCanvasWorkbench'
import {
  createStarterCanvasDocument,
  findSceneNodeInList,
  isKlineInstanceNode,
} from './types'

function makeTestBars(base: number, stepPct: number): HistoricalBar[] {
  const bars: HistoricalBar[] = []
  let price = base
  for (let i = 0; i < 30; i += 1) {
    const open = price
    const close = Number((open * (1 + stepPct + (i % 3 === 0 ? -0.004 : 0.006))).toFixed(4))
    const high = Number((Math.max(open, close) * 1.012).toFixed(4))
    const low = Number((Math.min(open, close) * 0.988).toFixed(4))
    const day = String(i + 1).padStart(2, '0')
    bars.push({
      date: `2026-11-${day}`,
      open,
      high,
      low,
      close,
      volume: 3_200_000 + i * 110_000,
    })
    price = close
  }
  return bars
}

let cleanupSeed: (() => void) | null = null

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  localStorage.removeItem(CANVAS_CACHE_STORAGE_KEY)
  useWatchlist.setState({ entries: [], dismissedBoundKeys: [] })

  cleanupSeed = setCanvasFixtureSeed({
    doc: createStarterCanvasDocument(),
    selectedIds: [],
    leftPanelOpen: true,
    rightPanelOpen: true,
    positionsBySymbol: {
      NVDA: [{ symbol: 'NVDA', quantity: 100, averageCost: 135.2, unrealizedPnL: 740 }],
    },
    barsBySymbol: {
      NVDA: makeTestBars(125, 0.005),
      'BTC-USD': makeTestBars(91_000, 0.004),
      SPY: makeTestBars(585, 0.002),
      'GC=F': makeTestBars(2_620, 0.0015),
      RGTI: makeTestBars(8.5, 0.014),
      '000858.SZ': makeTestBars(138, 0.003),
      '600519.SH': makeTestBars(1_550, 0.0025),
    },
    boardsSeed: {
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
        {
          key: 'equity:pltr',
          barId: 'yfinance|PLTR',
          sourceId: 'yfinance',
          symbol: 'PLTR',
          name: 'Palantir Technologies',
          assetClass: 'equity',
          tag: 'US',
          price: 78.35,
          change: 8.03,
          changePct: 11.42,
          volume: 168_000_000,
          dollarVolume: 13_200_000_000,
          relativeVolume: 3.45,
        },
      ],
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
    },
  })
})

afterEach(() => {
  cleanup()
  cleanupSeed?.()
  cleanupSeed = null
  localStorage.removeItem(CANVAS_CACHE_STORAGE_KEY)
})

function renderWorkbench() {
  return render(
    <MemoryRouter initialEntries={['/canvas']}>
      <TradingCanvasWorkbench />
    </MemoryRouter>,
  )
}

describe('TradingCanvasWorkbench (v2 Figma/FigJam SceneGraph)', () => {
  it('renders the default v2 SceneGraph desk with SECTION, Auto-Layout FRAME, nested INSTANCE K-lines & Scanner, STICKY, and CONNECTOR arrows', () => {
    renderWorkbench()

    expect(screen.getByTestId('trading-canvas-workbench')).toBeTruthy()
    expect(screen.getByTestId('canvas-left-panel')).toBeTruthy()
    expect(screen.getByTestId('trading-canvas-stage')).toBeTruthy()
    expect(screen.getByTestId('canvas-floating-toolbar')).toBeTruthy()
    expect(screen.getByTestId('canvas-right-inspector')).toBeTruthy()

    // Starter v2 SceneGraph: SECTION -> Auto-Layout FRAME -> 4 nested K-line INSTANCEs + Scanner + STICKY + CONNECTOR
    expect(screen.getByTestId('canvas-node-section-core-focus')).toBeTruthy()
    expect(screen.getByTestId('canvas-node-frame-core-grid')).toBeTruthy()
    const kline1 = screen.getByTestId('canvas-node-kline-main-1')
    expect(kline1).toBeTruthy()
    expect(kline1.getAttribute('data-canvas-auto-layout-child')).toBe('true')
    expect(screen.getByTestId('canvas-node-kline-main-2')).toBeTruthy()
    expect(screen.getByTestId('canvas-node-kline-main-3')).toBeTruthy()
    expect(screen.getByTestId('canvas-node-kline-main-4')).toBeTruthy()
    expect(screen.getByTestId('canvas-node-widget-scanner-main')).toBeTruthy()
    expect(screen.getByTestId('canvas-node-note-desk-thesis')).toBeTruthy()
    expect(screen.getByTestId('canvas-connector-connector-scanner-focus')).toBeTruthy()
    expect(screen.getByText('Emerald Link')).toBeTruthy()

    // Compact Figma v2 toolbar tools & Undo/Redo buttons
    expect(screen.getByTestId('canvas-tool-connector')).toBeTruthy()
    expect(screen.getByTestId('canvas-tool-text')).toBeTruthy()
    expect(screen.getByTestId('canvas-add-frame')).toBeTruthy()
    expect((screen.getByTestId('canvas-undo-btn') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('canvas-redo-btn') as HTMLButtonElement).disabled).toBe(true)

    // Left panel shows Pages & Assets drawer; Right inspector shows Spatial Trading Desk overview
    expect(screen.getByText('Pages')).toBeTruthy()
    expect(screen.getByText('Market Widgets')).toBeTruthy()
    expect(screen.getByText('Spatial Trading Desk')).toBeTruthy()
  })

  it('broadcasts a clicked ticker from the emerald-linked Scanner into the nested Auto-Layout market.kline INSTANCE', () => {
    renderWorkbench()

    const klineFrame1 = screen.getByTestId('canvas-node-kline-main-1')
    expect(within(klineFrame1).getByText('NVDA')).toBeTruthy()

    // Click RGTI inside the emerald-linked Scanner widget on the stage
    const scannerNode = screen.getByTestId('canvas-node-widget-scanner-main')
    const rgtiText = within(scannerNode).getByText('RGTI')
    const clickableRow = rgtiText.closest('button') ?? rgtiText
    fireEvent.click(clickableRow)

    const updatedPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const hit = findSceneNodeInList(updatedPage.children, 'kline-main-1')
    expect(hit).not.toBeNull()
    expect(hit && isKlineInstanceNode(hit.node)).toBe(true)
    if (hit && isKlineInstanceNode(hit.node)) {
      expect(hit.parentId).toBe('frame-core-grid')
      expect(hit.node.componentProperties.symbol).toBe('RGTI')
    }
    expect(within(screen.getByTestId('canvas-node-kline-main-1')).getByText('RGTI')).toBeTruthy()
  })

  it('switches K-line frames into Bird’s-Eye Semantic Zoom heat tiles when zoomed below 0.55 without destroying or recreating chart canvases', () => {
    vi.mocked(createChart).mockClear()
    renderWorkbench()

    expect(screen.queryByTestId('canvas-kline-birdseye-NVDA')).toBeNull()
    const initialChartCount = vi.mocked(createChart).mock.calls.length
    expect(initialChartCount).toBe(4)

    // Step down via toolbar '-' button across Figma zoom stops: 85% -> 65% -> 50% (< 55% Bird's-Eye)
    fireEvent.click(screen.getByTestId('canvas-zoom-out'))
    expect(getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport.zoom).toBe(0.65)
    fireEvent.click(screen.getByTestId('canvas-zoom-out'))
    expect(getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport.zoom).toBe(0.5)

    expect(screen.getByTestId('canvas-kline-birdseye-NVDA')).toBeTruthy()
    expect(screen.getByTestId('canvas-kline-birdseye-BTC-USD')).toBeTruthy()
    expect(screen.getByTestId('canvas-birdseye-badge')).toBeTruthy()

    // Step back up via toolbar '+' button: 50% -> 65% — charts stay mounted with zero re-creation!
    fireEvent.click(screen.getByTestId('canvas-zoom-in'))
    expect(getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport.zoom).toBe(0.65)
    expect(screen.queryByTestId('canvas-kline-birdseye-NVDA')).toBeNull()
    expect(vi.mocked(createChart)).toHaveBeenCalledTimes(initialChartCount)
  })

  it('supports multi-select Pair Relative Strength, Shift+A Auto-Layout wrapping, magnetic CONNECTOR dragging, and ⌘Z / ⌘⇧Z Undo/Redo', () => {
    renderWorkbench()

    const frameA = screen.getByTestId('canvas-node-kline-main-1')
    const frameB = screen.getByTestId('canvas-node-kline-main-2')

    fireEvent.mouseDown(frameA, { button: 0 })
    fireEvent.mouseUp(window)
    expect(useTradingCanvasStore.getState().selectedIds).toEqual(['kline-main-1'])
    expect(screen.getByText('Quick Trade Ticket')).toBeTruthy()

    // Shift-click second nested K-line frame (BTC-USD) -> multi-select Pair Comparison
    fireEvent.mouseDown(frameB, { button: 0, shiftKey: true })
    fireEvent.mouseUp(window)
    expect(useTradingCanvasStore.getState().selectedIds).toEqual(['kline-main-1', 'kline-main-2'])

    const pairCard = screen.getByTestId('canvas-pair-comparison')
    expect(pairCard).toBeTruthy()
    expect(within(pairCard).getByText('Pair Relative Strength & Ratio')).toBeTruthy()
    expect(within(pairCard).getByText('Price Ratio (NVDA / BTC-USD)')).toBeTruthy()
    expect(within(pairCard).getByText('Return Correlation (r)')).toBeTruthy()

    // Select Scanner + Sticky Note and press Shift+A to wrap in a new Auto-Layout FRAME
    const scannerEl = screen.getByTestId('canvas-node-widget-scanner-main')
    const stickyEl = screen.getByTestId('canvas-node-note-desk-thesis')
    fireEvent.mouseDown(scannerEl, { button: 0 })
    fireEvent.mouseUp(window)
    fireEvent.mouseDown(stickyEl, { button: 0, shiftKey: true })
    fireEvent.mouseUp(window)
    expect(useTradingCanvasStore.getState().selectedIds).toEqual([
      'widget-scanner-main',
      'note-desk-thesis',
    ])

    fireEvent.keyDown(window, { key: 'A', code: 'KeyA', shiftKey: true })

    const wrappedPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const wrappedScannerHit = findSceneNodeInList(wrappedPage.children, 'widget-scanner-main')
    expect(wrappedScannerHit?.parentId).toBeTruthy()
    const newFrameId = wrappedScannerHit!.parentId!
    const newFrameHit = findSceneNodeInList(wrappedPage.children, newFrameId)
    expect(newFrameHit?.node.type).toBe('FRAME')

    // Undo (⌘Z) unwraps back to root; Redo (⌘⇧Z) re-applies the Auto-Layout FRAME
    expect((screen.getByTestId('canvas-undo-btn') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    const afterUndoPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    expect(findSceneNodeInList(afterUndoPage.children, 'widget-scanner-main')?.parentId).toBeNull()

    expect((screen.getByTestId('canvas-redo-btn') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true })
    const afterRedoPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    expect(findSceneNodeInList(afterRedoPage.children, 'widget-scanner-main')?.parentId).toBe(
      newFrameId,
    )

    // Magnetic Connector ('X') port drag between note-desk-thesis and kline-main-2
    fireEvent.keyDown(window, { key: 'x' })
    expect(useTradingCanvasStore.getState().activeTool).toBe('connector')
    const sourcePort = screen.getByTestId('canvas-port-note-desk-thesis-LEFT')
    fireEvent.mouseDown(sourcePort, { button: 0, clientX: 500, clientY: 500 })
    fireEvent.mouseUp(screen.getByTestId('canvas-node-kline-main-2'), {
      button: 0,
      clientX: 300,
      clientY: 200,
    })
    expect(useTradingCanvasStore.getState().activeTool).toBe('select')
    const afterConnPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const connectors = afterConnPage.children.filter((n) => n.type === 'CONNECTOR')
    expect(connectors.length).toBe(2)
  })

  it('exposes only the single Figma UI3 Left Bar Minimize-UI button (⌘\\), agent sync fly-to banner, and clean bilingual en/zh switching', async () => {
    renderWorkbench()

    // Strictly ONE sidebar collapse button on screen: top-right of Left Bar (no duplicate right/bottom icons)
    expect(screen.getByTestId('canvas-collapse-left-btn')).toBeTruthy()
    expect(screen.queryByTestId('canvas-collapse-right-btn')).toBeNull()
    expect(screen.queryByTestId('canvas-toggle-panels')).toBeNull()

    // Clicking the single Left Bar button minimizes BOTH sidebars into full-bleed immersive mode
    fireEvent.click(screen.getByTestId('canvas-collapse-left-btn'))
    expect(screen.queryByTestId('canvas-left-panel')).toBeNull()
    expect(screen.queryByTestId('canvas-right-inspector')).toBeNull()
    expect(screen.getByTestId('canvas-restore-panels-btn')).toBeTruthy()

    // Restore panels via top-left floating pill
    fireEvent.click(screen.getByTestId('canvas-restore-panels-btn'))
    expect(screen.getByTestId('canvas-left-panel')).toBeTruthy()
    expect(screen.getByTestId('canvas-right-inspector')).toBeTruthy()

    // Toggle immersive full-bleed mode via Mod+\ shortcut as well
    fireEvent.keyDown(window, { key: '\\', metaKey: true })
    expect(screen.queryByTestId('canvas-left-panel')).toBeNull()
    expect(screen.queryByTestId('canvas-right-inspector')).toBeNull()
    fireEvent.click(screen.getByTestId('canvas-restore-panels-btn'))
    expect(screen.getByTestId('canvas-left-panel')).toBeTruthy()
    expect(screen.getByTestId('canvas-right-inspector')).toBeTruthy()

    // External Agent document update triggers smooth viewport fly-to consumption & synced banner
    act(() => {
      const currentDoc = useTradingCanvasStore.getState().doc
      useTradingCanvasStore.getState().applyExternalAgentDocument({
        ...currentDoc,
        revision: currentDoc.revision + 1,
        updatedAt: '2026-12-27T12:45:00.000Z',
        lastViewportCommand: {
          id: 'vp-cmd-1',
          type: 'SCROLL_AND_ZOOM_INTO_VIEW',
          pageId: currentDoc.activePageId,
          nodeIds: ['note-desk-thesis'],
          issuedAt: '2026-12-27T12:45:00.000Z',
        },
      })
    })
    expect(useTradingCanvasStore.getState().pendingViewportCommand).toBeNull()
    expect(screen.getByTestId('canvas-agent-synced-banner')).toBeTruthy()

    // Switch to Chinese and verify clean localization across Left Panel, Toolbar, Bird's-Eye & Pair Inspector
    await act(async () => {
      await i18n.changeLanguage('zh')
    })
    try {
      expect(screen.getByText('资产组件库')).toBeTruthy()
      expect(screen.getByText('+ K 线')).toBeTruthy()
      expect(screen.getByText('无限空间交易桌面')).toBeTruthy()

      act(() => {
        useTradingCanvasStore.getState().setViewport({ x: 20, y: 20, zoom: 0.44 })
        useTradingCanvasStore.getState().setSelectedIds(['kline-main-1', 'kline-main-2'])
      })

      expect(screen.getByText('鸟瞰热力')).toBeTruthy()
      expect(screen.getByText('双标的相对强弱与比价')).toBeTruthy()
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    }
  })

  it('prevents hyphenated ticker wrapping, syncs lightweight-charts locale on language switch, renders untruncated Asset pills, and avoids PairComparison collisions', async () => {
    vi.mocked(createChart).mockClear()
    renderWorkbench()

    // 1. Hyphenated ticker (BTC-USD) has shrink-0 + whitespace-nowrap; subtitle has min-w-0 + truncate
    const btcFrame = screen.getByTestId('canvas-kline-frame-BTC-USD')
    const btcTickerSpan = within(btcFrame).getByText('BTC-USD')
    expect(btcTickerSpan.className).toContain('whitespace-nowrap')
    expect(btcTickerSpan.className).toContain('shrink-0')
    const btcSubtitleSpan = within(btcFrame).getByText('Bitcoin / USD')
    expect(btcSubtitleSpan.className).toContain('min-w-0')
    expect(btcSubtitleSpan.className).toContain('truncate')

    // 2. lightweight-charts receives localization.locale on mount and applyOptions on language switch
    expect(vi.mocked(createChart).mock.calls.length).toBeGreaterThan(0)
    const firstCreateOpts = vi.mocked(createChart).mock.calls[0]?.[1] as
      | { localization?: { locale?: string } }
      | undefined
    expect(firstCreateOpts?.localization?.locale).toBe('en')

    const firstChartInstance = vi.mocked(createChart).mock.results[0]?.value as
      | { applyOptions: ReturnType<typeof vi.fn> }
      | undefined
    await act(async () => {
      await i18n.changeLanguage('zh')
    })
    try {
      expect(firstChartInstance?.applyOptions).toHaveBeenCalledWith({
        localization: { locale: 'zh' },
      })
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    }

    // 3. Left Panel Assets widget pills render full-width without ugly mid-word truncation
    const sectionBtn = screen.getByTestId('canvas-asset-section')
    const noteBtn = screen.getByTestId('canvas-asset-note')
    const textBtn = screen.getByTestId('canvas-asset-text')
    expect(sectionBtn.className).toContain('w-full')
    expect(noteBtn.className).toContain('w-full')
    expect(textBtn.className).toContain('w-full')
    expect(within(sectionBtn).getByText('Section Group').className).not.toContain('truncate')
    expect(within(noteBtn).getByText('Thesis Sticky Note').className).not.toContain('truncate')
    expect(within(textBtn).getByText('Canvas Heading / Text').className).not.toContain('truncate')

    // 4. PairComparisonCard keeps full tickers (600519.SH & BTC-USD) legible and separates 0.00% from plotted curve origin
    act(() => {
      useTradingCanvasStore.getState().updateInstanceProps('kline-main-1', {
        symbol: '600519.SH',
        name: '贵州茅台',
        barId: 'eastmoney|1.600519',
        tag: 'CN-A',
      })
      useTradingCanvasStore.getState().setSelectedIds(['kline-main-1', 'kline-main-2'])
    })

    const pillA = screen.getByTestId('canvas-pair-pill-600519.SH')
    const pillB = screen.getByTestId('canvas-pair-pill-BTC-USD')
    expect(within(pillA).getByText('600519.SH').className).toContain('whitespace-nowrap')
    expect(within(pillA).getByText('600519.SH').className).not.toContain('truncate')
    expect(within(pillB).getByText('BTC-USD').className).toContain('whitespace-nowrap')
    expect(within(pillB).getByText('BTC-USD').className).not.toContain('truncate')

    const pairCard = screen.getByTestId('canvas-pair-comparison')
    const zeroLabel = within(pairCard).getByTestId('canvas-pair-zero-label')
    const polylines = pairCard.querySelectorAll('polyline')
    expect(polylines.length).toBe(2)
    const firstCurveX = Number(
      polylines[0]!.getAttribute('points')?.split(' ')[0]?.split(',')[0],
    )
    const zeroLabelRightX = Number(zeroLabel.getAttribute('x'))
    expect(zeroLabel.getAttribute('text-anchor')).toBe('end')
    expect(zeroLabelRightX).toBeLessThan(firstCurveX)
  })

  it('routes A-share watchlist symbols to eastmoney|<symbol> and renders live quotes whether n returns ticker or secid format', async () => {
    expect(buildCanvasWatchlistQuoteId('000858.SZ')).toBe('eastmoney|000858.SZ')
    expect(buildCanvasWatchlistQuoteId('600519.SH')).toBe('eastmoney|600519.SH')
    expect(buildCanvasWatchlistQuoteId('600519.SS')).toBe('eastmoney|600519.SS')
    expect(buildCanvasWatchlistQuoteId('430047.BJ')).toBe('eastmoney|430047.BJ')
    expect(buildCanvasWatchlistQuoteId('0.000858')).toBe('eastmoney|0.000858')
    expect(buildCanvasWatchlistQuoteId('1.600519')).toBe('eastmoney|1.600519')
    expect(buildCanvasWatchlistQuoteId('NVDA')).toBe('yfinance|NVDA')

    const indexed = indexCanvasQuoteResponses([
      {
        s: 'ok',
        n: 'eastmoney|0.000858',
        v: { lp: 148.2, ch: 3.96, chp: 2.75, description: '五粮液' },
      },
      {
        s: 'ok',
        n: 'eastmoney|600519.SH',
        v: { lp: 1566.5, ch: 24.9, chp: 1.62, description: '贵州茅台' },
      },
    ])
    expect(lookupCanvasQuoteForSymbol(indexed, '000858.SZ')?.lp).toBe(148.2)
    expect(lookupCanvasQuoteForSymbol(indexed, '0.000858')?.lp).toBe(148.2)
    expect(lookupCanvasQuoteForSymbol(indexed, '600519.SH')?.lp).toBe(1566.5)
    expect(lookupCanvasQuoteForSymbol(indexed, '600519.SS')?.lp).toBe(1566.5)
    expect(lookupCanvasQuoteForSymbol(indexed, '1.600519')?.lp).toBe(1566.5)

    // Seed unquoted A-share watchlist rows (misrouted to yfinance with null price/changePct)
    cleanupSeed?.()
    cleanupSeed = setCanvasFixtureSeed({
      doc: createStarterCanvasDocument(),
      boardsSeed: {
        watchlistRows: [
          {
            key: 'equity:000858.sz',
            barId: 'yfinance|000858.SZ',
            sourceId: 'yfinance',
            symbol: '000858.SZ',
            name: '000858.SZ',
            assetClass: 'equity',
            tag: 'US',
            price: null,
            change: null,
            changePct: null,
            volume: null,
            dollarVolume: null,
            relativeVolume: null,
          },
          {
            key: 'equity:600519.sh',
            barId: 'yfinance|600519.SH',
            sourceId: 'yfinance',
            symbol: '600519.SH',
            name: '600519.SH',
            assetClass: 'equity',
            tag: 'US',
            price: null,
            change: null,
            changePct: null,
            volume: null,
            dollarVolume: null,
            relativeVolume: null,
          },
        ],
      },
    })

    const quotesSpy = vi.spyOn(datafeedApi, 'quotes').mockResolvedValue({
      s: 'ok',
      d: [
        {
          s: 'ok',
          n: 'eastmoney|0.000858',
          v: { lp: 148.2, ch: 3.96, chp: 2.75, description: '五粮液' },
        },
        {
          s: 'ok',
          n: 'eastmoney|600519.SH',
          v: { lp: 1566.5, ch: 24.9, chp: 1.62, description: '贵州茅台' },
        },
      ],
    })

    try {
      renderWorkbench()

      // Switch stage Scanner widget to Watchlist preset as well
      act(() => {
        useTradingCanvasStore
          .getState()
          .updateInstanceProps('widget-scanner-main', { preset: 'watchlist' })
      })

      await waitFor(() => {
        expect(quotesSpy).toHaveBeenCalledWith([
          'eastmoney|000858.SZ',
          'eastmoney|600519.SH',
        ])
      })

      // Both Left Panel `Watchlist & Hot Movers` AND Stage Scanner `Watchlist` render live prices & % changes!
      const leftPanel = screen.getByTestId('canvas-left-panel')
      await waitFor(() => {
        expect(within(leftPanel).getByText('148.20')).toBeTruthy()
        expect(within(leftPanel).getByText('+2.75%')).toBeTruthy()
        expect(within(leftPanel).getByText('1,566.50')).toBeTruthy()
        expect(within(leftPanel).getByText('+1.62%')).toBeTruthy()
      })

      const scannerRowWly = screen.getByTestId('canvas-scanner-row-000858.SZ')
      const scannerRowMt = screen.getByTestId('canvas-scanner-row-600519.SH')
      expect(within(scannerRowWly).getByText('148.20')).toBeTruthy()
      expect(within(scannerRowWly).getByText('+2.75%')).toBeTruthy()
      expect(within(scannerRowWly).getByText('五粮液')).toBeTruthy()
      expect(within(scannerRowMt).getByText('1,566.50')).toBeTruthy()
      expect(within(scannerRowMt).getByText('+1.62%')).toBeTruthy()
      expect(within(scannerRowMt).getByText('贵州茅台')).toBeTruthy()
    } finally {
      quotesSpy.mockRestore()
    }
  })
})
