import { barsApi, type AssetClass, type HistoricalBar, type SectorRotationRow } from '../../api/market'
import { tradingApi } from '../../api/trading'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { useWatchlist } from '../../tabs/watchlist-store'
import type { MarketBoardsFixtureSeed, UnifiedBoardRow } from '../market/overview/useMarketBoardsData'
import { setCanvasFixtureSeed, useTradingCanvasStore } from './store'
import TradingCanvasWorkbench from './TradingCanvasWorkbench'
import {
  applyAutoLayoutToDocument,
  type CanvasChannelColor,
  type CanvasDocumentV2,
  type KlineInstanceNode,
} from './types'

/**
 * Generates a realistic 90-bar OHLCV series whose final close equals `targetClose`
 * and whose final bar return equals `lastDayPct` (percentage points, e.g. `4.86` -> `+4.86%`).
 */
function generateAnchoredBars(
  targetClose: number,
  lastDayPct: number,
  drift: number,
  volatility: number,
  seed: number,
  count = 88,
): HistoricalBar[] {
  const rawCloses: number[] = []
  let price = 100
  let rng = seed >>> 0
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0
    return rng / 0xffffffff
  }

  for (let i = 0; i < count - 1; i += 1) {
    const move = (nextRand() - 0.485 + drift) * volatility
    price = Math.max(25, price * (1 + move))
    rawCloses.push(price)
  }

  const prevTarget = targetClose / (1 + lastDayPct / 100)
  const scale = prevTarget / rawCloses[rawCloses.length - 1]!
  const scaledCloses = rawCloses.map((c) => c * scale)
  scaledCloses.push(targetClose)

  const startMs = Date.UTC(2026, 8, 10)
  const bars: HistoricalBar[] = []
  for (let i = 0; i < scaledCloses.length; i += 1) {
    const close = scaledCloses[i]!
    const prev = i === 0 ? close * (1 - drift * 0.5) : scaledCloses[i - 1]!
    const open = i === scaledCloses.length - 1 ? prev : prev * (1 + (nextRand() - 0.5) * volatility * 0.28)
    const wickUp = (0.18 + nextRand() * 0.55) * volatility * close
    const wickDown = (0.18 + nextRand() * 0.55) * volatility * close
    const high = Number((Math.max(open, close) + wickUp).toFixed(4))
    const low = Number(Math.max(0.01, Math.min(open, close) - wickDown).toFixed(4))
    const volume = Math.round((0.65 + nextRand() * 1.45) * 2_800_000)
    const date = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10)
    bars.push({
      date,
      open: Number(open.toFixed(4)),
      high,
      low,
      close: Number(close.toFixed(4)),
      volume,
    })
  }
  return bars
}

function makeRow(spec: {
  symbol: string
  name: string
  assetClass?: AssetClass
  tag?: string
  barId?: string
  sourceId?: string
  price: number
  changePct: number
  dollarVolume: number
  relativeVolume?: number
}): UnifiedBoardRow {
  const assetClass = spec.assetClass ?? 'equity'
  const prev = spec.price / (1 + spec.changePct / 100)
  const change = spec.price - prev
  const spread = Math.max(Math.abs(change) * 1.35, spec.price * 0.012)
  const sourceId = spec.sourceId ?? (spec.tag === 'CN-A' ? 'eastmoney' : 'yfinance')
  const barId = spec.barId ?? `${sourceId}|${spec.symbol}`
  return {
    key: `${assetClass}:${spec.symbol.toLowerCase()}`,
    barId,
    sourceId,
    symbol: spec.symbol,
    name: spec.name,
    assetClass,
    tag: spec.tag ?? 'US',
    price: spec.price,
    change: Number(change.toFixed(4)),
    changePct: spec.changePct,
    volume: Math.round(spec.dollarVolume / Math.max(spec.price, 0.01)),
    dollarVolume: spec.dollarVolume,
    relativeVolume: spec.relativeVolume ?? 1.4,
    low: Number((Math.min(prev, spec.price) - spread * 0.32).toFixed(4)),
    high: Number((Math.max(prev, spec.price) + spread * 0.38).toFixed(4)),
  }
}

function makeSector(
  symbol: string,
  sector: string,
  ret1dPct: number,
  ret1wPct: number,
  dollarVolume: number,
  dvShare: number,
  rvol: number,
  score: number,
): SectorRotationRow {
  const spy1d = 0.0092
  return {
    symbol,
    sector,
    returns: {
      '1D': ret1dPct / 100,
      '1W': ret1wPct / 100,
      '1M': (ret1wPct * 1.8) / 100,
      '3M': (ret1wPct * 3.0) / 100,
      '6M': (ret1wPct * 4.4) / 100,
    },
    rel_strength: {
      '1D': ret1dPct / 100 - spy1d,
      '1W': (ret1wPct - 1.4) / 100,
      '1M': (ret1wPct * 1.4) / 100,
      '3M': (ret1wPct * 2.1) / 100,
      '6M': (ret1wPct * 2.9) / 100,
    },
    momentum_acceleration: 0.42,
    dollar_volume: dollarVolume,
    dv_share: dvShare,
    dv_share_change: 0.012,
    rvol,
    rotation_score: score,
    bars: 180,
  }
}

const WATCHLIST_ROWS: UnifiedBoardRow[] = [
  makeRow({ symbol: 'NVDA', name: 'NVIDIA Corporation', price: 142.6, changePct: 4.86, dollarVolume: 38_400_000_000, relativeVolume: 1.94 }),
  makeRow({ symbol: 'BTC-USD', name: 'Bitcoin USD', assetClass: 'crypto', tag: 'CRYPTO', price: 99_420.0, changePct: 3.18, dollarVolume: 34_200_000_000, relativeVolume: 1.62 }),
  makeRow({ symbol: '000858.SZ', name: '五粮液', tag: 'CN-A', barId: 'eastmoney|0.000858', sourceId: 'eastmoney', price: 146.85, changePct: 3.42, dollarVolume: 6_840_000_000, relativeVolume: 2.38 }),
  makeRow({ symbol: '600519.SH', name: '贵州茅台', tag: 'CN-A', barId: 'eastmoney|1.600519', sourceId: 'eastmoney', price: 1558.0, changePct: 1.94, dollarVolume: 8_920_000_000, relativeVolume: 1.76 }),
]

const GAINERS_ROWS: UnifiedBoardRow[] = [
  makeRow({ symbol: 'RGTI', name: 'Rigetti Computing', price: 11.84, changePct: 24.63, dollarVolume: 3_420_000_000, relativeVolume: 4.82 }),
  makeRow({ symbol: 'IONQ', name: 'IonQ, Inc.', price: 44.2, changePct: 16.85, dollarVolume: 4_180_000_000, relativeVolume: 3.74 }),
  makeRow({ symbol: 'PLTR', name: 'Palantir Technologies', price: 78.35, changePct: 11.42, dollarVolume: 13_200_000_000, relativeVolume: 3.45 }),
  makeRow({ symbol: 'APP', name: 'AppLovin Corporation', price: 342.1, changePct: 9.64, dollarVolume: 4_860_000_000, relativeVolume: 2.51 }),
  makeRow({ symbol: 'MSTR', name: 'MicroStrategy Inc.', price: 388.5, changePct: 7.95, dollarVolume: 7_150_000_000, relativeVolume: 2.28 }),
  makeRow({ symbol: 'AVGO', name: 'Broadcom Inc.', price: 232.8, changePct: 6.72, dollarVolume: 9_180_000_000, relativeVolume: 2.64 }),
  makeRow({ symbol: 'ARM', name: 'Arm Holdings plc', price: 149.8, changePct: 5.92, dollarVolume: 3_110_000_000, relativeVolume: 1.84 }),
  WATCHLIST_ROWS[0]!,
]

const ACTIVE_ROWS: UnifiedBoardRow[] = [
  WATCHLIST_ROWS[0]!,
  makeRow({ symbol: 'TSLA', name: 'Tesla, Inc.', price: 358.4, changePct: -3.74, dollarVolume: 29_100_000_000, relativeVolume: 2.15 }),
  makeRow({ symbol: 'AAPL', name: 'Apple Inc.', price: 248.9, changePct: 1.18, dollarVolume: 14_600_000_000, relativeVolume: 1.14 }),
  GAINERS_ROWS[2]!,
  GAINERS_ROWS[5]!,
  makeRow({ symbol: 'SMCI', name: 'Super Micro Computer', price: 36.9, changePct: -8.45, dollarVolume: 7_620_000_000, relativeVolume: 2.92 }),
  makeRow({ symbol: 'MSFT', name: 'Microsoft Corporation', price: 446.1, changePct: 0.84, dollarVolume: 9_420_000_000, relativeVolume: 1.05 }),
  makeRow({ symbol: 'META', name: 'Meta Platforms, Inc.', price: 618.75, changePct: 2.34, dollarVolume: 9_950_000_000, relativeVolume: 1.31 }),
]

const LOSERS_ROWS: UnifiedBoardRow[] = [
  makeRow({ symbol: 'MRNA', name: 'Moderna, Inc.', price: 41.25, changePct: -11.64, dollarVolume: 2_840_000_000, relativeVolume: 3.58 }),
  ACTIVE_ROWS[5]!,
  makeRow({ symbol: 'INTC', name: 'Intel Corporation', price: 19.82, changePct: -5.46, dollarVolume: 4_120_000_000, relativeVolume: 2.12 }),
  ACTIVE_ROWS[1]!,
]

const CRYPTO_ROWS: UnifiedBoardRow[] = [
  WATCHLIST_ROWS[1]!,
  makeRow({ symbol: 'ETH-USD', name: 'Ethereum USD', assetClass: 'crypto', tag: 'CRYPTO', price: 3_642.5, changePct: 4.42, dollarVolume: 19_800_000_000, relativeVolume: 1.74 }),
  makeRow({ symbol: 'SOL-USD', name: 'Solana USD', assetClass: 'crypto', tag: 'CRYPTO', price: 218.4, changePct: 7.85, dollarVolume: 8_420_000_000, relativeVolume: 2.31 }),
  makeRow({ symbol: 'XRP-USD', name: 'XRP USD', assetClass: 'crypto', tag: 'CRYPTO', price: 2.41, changePct: -2.36, dollarVolume: 6_950_000_000, relativeVolume: 1.54 }),
]

const MACRO_FX_ROWS: UnifiedBoardRow[] = [
  makeRow({ symbol: 'SPY', name: 'S&P 500 ETF', price: 601.45, changePct: 0.92, dollarVolume: 28_600_000_000, relativeVolume: 1.16 }),
  makeRow({ symbol: 'QQQ', name: 'Nasdaq 100 ETF', price: 526.8, changePct: 1.54, dollarVolume: 19_400_000_000, relativeVolume: 1.28 }),
  makeRow({ symbol: 'GC=F', name: 'Gold Futures', tag: 'CMDTY', barId: 'yfinance|GC=F', price: 2_684.4, changePct: 0.68, dollarVolume: 9_200_000_000, relativeVolume: 1.15 }),
  makeRow({ symbol: 'CL=F', name: 'WTI Crude Oil', tag: 'CMDTY', barId: 'yfinance|CL=F', price: 69.35, changePct: -1.64, dollarVolume: 7_800_000_000, relativeVolume: 1.41 }),
  makeRow({ symbol: 'EURUSD', name: 'EUR / USD', assetClass: 'currency', tag: 'FX', barId: 'yfinance|EURUSD=X', price: 1.0486, changePct: -0.32, dollarVolume: 0, relativeVolume: 1.04 }),
]

const SEEDED_SECTORS: SectorRotationRow[] = [
  makeSector('XLK', 'Technology', 2.46, 4.82, 14_800_000_000, 0.258, 1.54, 88.4),
  makeSector('XLC', 'Communication Services', 1.78, 3.64, 5_300_000_000, 0.092, 1.41, 81.0),
  makeSector('XLF', 'Financials', 1.12, 2.35, 9_200_000_000, 0.161, 1.22, 74.2),
  makeSector('XLI', 'Industrials', 0.64, 1.42, 4_200_000_000, 0.073, 1.09, 64.1),
  makeSector('XLY', 'Consumer Discretionary', -0.84, 1.15, 7_400_000_000, 0.129, 1.38, 61.5),
  makeSector('XLV', 'Health Care', -1.92, -3.14, 6_100_000_000, 0.106, 1.67, 31.8),
  makeSector('XLE', 'Energy', -2.38, -4.05, 3_900_000_000, 0.068, 1.72, 24.6),
]

const SEEDED_BARS: Record<string, HistoricalBar[]> = {
  NVDA: generateAnchoredBars(142.6, 4.86, 0.012, 0.024, 901),
  AAPL: generateAnchoredBars(248.9, 1.18, 0.007, 0.015, 903),
  META: generateAnchoredBars(618.75, 2.34, 0.009, 0.021, 909),
  'BTC-USD': generateAnchoredBars(99_420, 3.18, 0.011, 0.026, 404),
  '000858.SZ': generateAnchoredBars(146.85, 3.42, 0.008, 0.021, 101),
  '600519.SH': generateAnchoredBars(1_558.0, 1.94, 0.006, 0.016, 202),
  SPY: generateAnchoredBars(601.45, 0.92, 0.005, 0.011, 303),
  QQQ: generateAnchoredBars(526.8, 1.54, 0.007, 0.014, 305),
  PLTR: generateAnchoredBars(78.35, 11.42, 0.016, 0.032, 904),
  AVGO: generateAnchoredBars(232.8, 6.72, 0.011, 0.024, 905),
  ARM: generateAnchoredBars(149.8, 5.92, 0.01, 0.027, 906),
  TSLA: generateAnchoredBars(358.4, -3.74, 0.009, 0.031, 902),
  SMCI: generateAnchoredBars(36.9, -8.45, -0.009, 0.038, 907),
  MRNA: generateAnchoredBars(41.25, -11.64, -0.011, 0.033, 908),
  'ETH-USD': generateAnchoredBars(3_642.5, 4.42, 0.01, 0.027, 405),
  'SOL-USD': generateAnchoredBars(218.4, 7.85, 0.014, 0.034, 406),
  'GC=F': generateAnchoredBars(2_684.4, 0.68, 0.004, 0.012, 501),
  'CL=F': generateAnchoredBars(69.35, -1.64, -0.004, 0.021, 502),
  RGTI: generateAnchoredBars(11.84, 24.63, 0.018, 0.045, 911),
}

const BOARDS_SEED: MarketBoardsFixtureSeed = {
  active: ACTIVE_ROWS,
  gainers: GAINERS_ROWS,
  losers: LOSERS_ROWS,
  growthTech: GAINERS_ROWS.slice(1, 7),
  smallCaps: GAINERS_ROWS.slice(0, 5),
  crypto: CRYPTO_ROWS,
  macroFx: MACRO_FX_ROWS,
  cnAshares: WATCHLIST_ROWS.slice(2, 4),
  watchlistRows: WATCHLIST_ROWS,
  sectors: SEEDED_SECTORS,
  barsBySymbol: SEEDED_BARS,
}

function installDeterministicApiStubs(): () => void {
  const origListUTAs = tradingApi.listUTAs
  const origUtaPositions = tradingApi.utaPositions
  const origUtaOrders = tradingApi.utaOrders
  const origSearchContracts = tradingApi.searchContracts
  const origSearchSources = barsApi.searchSources

  tradingApi.listUTAs = async () => ({
    utas: [
      {
        id: 'ibkr-prime',
        label: 'IBKR Prime',
        presetId: 'ibkr',
        engine: 'ibkr',
        status: 'connected',
        enabled: true,
      } as never,
    ],
  })

  tradingApi.utaPositions = async () => ({
    positions: [
      {
        symbol: 'NVDA',
        quantity: 100,
        averageCost: 135.2,
        marketPrice: 142.6,
        marketValue: 14_260,
        unrealizedPnL: 740,
        currency: 'USD',
      } as never,
    ],
  })

  tradingApi.utaOrders = async () => ({ orders: [] })

  tradingApi.searchContracts = async (pattern: string) => {
    const sym = pattern.trim().toUpperCase() || 'NVDA'
    return {
      utasConfigured: 1,
      count: 1,
      results: [
        {
          source: 'ibkr-prime',
          contract: {
            aliceId: `${sym}.STK.SMART.USD`,
            symbol: sym,
            secType: 'STK',
            exchange: 'SMART',
            currency: 'USD',
            description: `${sym} Common Stock`,
          },
          derivativeSecTypes: ['OPT'],
        },
      ],
    }
  }

  barsApi.searchSources = async (q: string) => {
    const needle = q.trim().toUpperCase()
    return ACTIVE_ROWS.filter(
      (r) => r.symbol.includes(needle) || r.name.toUpperCase().includes(needle),
    ).map((r) => ({
      barId: r.barId ?? `yfinance|${r.symbol}`,
      sourceId: r.sourceId ?? 'yfinance',
      symbol: r.symbol,
      name: r.name,
      assetClass: r.assetClass,
      exchange: r.tag,
    })) as never
  }

  return () => {
    tradingApi.listUTAs = origListUTAs
    tradingApi.utaPositions = origUtaPositions
    tradingApi.utaOrders = origUtaOrders
    tradingApi.searchContracts = origSearchContracts
    barsApi.searchSources = origSearchSources
  }
}

function makeDeskDoc(): CanvasDocumentV2 {
  const focusKlines: KlineInstanceNode[] = [
    {
      id: 'kline-nvda',
      type: 'INSTANCE',
      name: 'NVDA K-Line',
      x: 0,
      y: 0,
      width: 300,
      height: 340,
      componentKey: 'market.kline',
      componentProperties: {
        symbol: 'NVDA',
        name: 'NVIDIA Corp.',
        assetClass: 'equity',
        barId: 'yfinance|NVDA',
        tag: 'US',
        interval: '1d',
        showMa20: true,
        channel: 'emerald',
        draftOrderPrice: 139.4,
        draftOrderSide: 'BUY',
      },
    },
    {
      id: 'kline-btc',
      type: 'INSTANCE',
      name: 'BTC-USD K-Line',
      x: 0,
      y: 0,
      width: 300,
      height: 340,
      componentKey: 'market.kline',
      componentProperties: {
        symbol: 'BTC-USD',
        name: 'Bitcoin USD',
        assetClass: 'crypto',
        barId: 'yfinance|BTC-USD',
        tag: 'CRYPTO',
        interval: '1d',
        showMa20: true,
        channel: 'blue',
      },
    },
    {
      id: 'kline-wuliangye',
      type: 'INSTANCE',
      name: '000858.SZ K-Line',
      x: 0,
      y: 0,
      width: 300,
      height: 340,
      componentKey: 'market.kline',
      componentProperties: {
        symbol: '000858.SZ',
        name: '五粮液',
        assetClass: 'equity',
        barId: 'eastmoney|0.000858',
        tag: 'CN-A',
        interval: '1d',
        showMa20: true,
        channel: 'none',
      },
    },
    {
      id: 'kline-spy',
      type: 'INSTANCE',
      name: 'SPY K-Line',
      x: 0,
      y: 0,
      width: 300,
      height: 340,
      componentKey: 'market.kline',
      componentProperties: {
        symbol: 'SPY',
        name: 'S&P 500 ETF',
        assetClass: 'equity',
        barId: 'yfinance|SPY',
        tag: 'US',
        interval: '1d',
        showMa20: true,
        channel: 'none',
      },
    },
  ]

  return applyAutoLayoutToDocument({
    schemaVersion: 2,
    id: '0:0',
    type: 'DOCUMENT',
    name: 'OpenAlice Trading Canvas',
    revision: 1,
    activePageId: 'page-main-desk',
    lastViewportCommand: null,
    updatedAt: '2026-12-27T12:00:00.000Z',
    children: [
      {
        id: 'page-main-desk',
        type: 'CANVAS',
        name: 'Main Trading Desk',
        viewport: { x: 16, y: 12, zoom: 0.82 },
        selection: ['kline-nvda'],
        children: [
          {
            id: 'widget-scanner-live',
            type: 'INSTANCE',
            name: 'Live Movers Scanner',
            x: 0,
            y: 16,
            width: 268,
            height: 460,
            componentKey: 'market.scanner',
            componentProperties: {
              preset: 'gainers',
              channel: 'emerald',
            },
          },
          {
            id: 'note-thesis',
            type: 'STICKY',
            name: 'AI Semis & Cross-Asset Thesis',
            x: 0,
            y: 500,
            width: 268,
            height: 316,
            text: {
              characters: [
                '- **Emerald Link**: Scanner clicks broadcast live into `NVDA` focus chart.',
                '- **Position Overlay**: Holding `100 NVDA @ $135.20` (`+$740` open PnL), scaling limit bid at `$139.40`.',
                '- **A-Share Liquor**: `000858.SZ` volume breakout above 20D MA.',
              ].join('\n'),
            },
            tone: 'amber',
          },
          {
            id: 'section-core',
            type: 'SECTION',
            name: 'Core Watchlist & Focus',
            x: 360,
            y: 16,
            width: 680,
            height: 800,
            accent: 'emerald',
            children: [
              {
                id: 'frame-focus-grid',
                type: 'FRAME',
                name: 'Auto-Layout Focus Grid',
                x: 16,
                y: 52,
                width: 648,
                height: 734,
                layoutMode: 'HORIZONTAL',
                layoutWrap: 'WRAP',
                itemSpacing: 16,
                counterAxisSpacing: 16,
                paddingTop: 22,
                paddingRight: 16,
                paddingBottom: 16,
                paddingLeft: 16,
                primaryAxisSizingMode: 'FIXED',
                counterAxisSizingMode: 'AUTO',
                accent: 'emerald',
                children: focusKlines,
              },
            ],
          },
          {
            id: 'connector-emerald-link',
            type: 'CONNECTOR',
            name: 'Emerald Link',
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            connectorStart: {
              endpointNodeId: 'widget-scanner-live',
              magnet: 'RIGHT',
            },
            connectorEnd: {
              endpointNodeId: 'kline-nvda',
              magnet: 'LEFT',
            },
            connectorLineType: 'CURVED',
            text: {
              characters: 'Emerald Link',
            },
            strokeColor: 'emerald',
            strokeWeight: 2,
          },
          {
            id: 'connector-thesis-target',
            type: 'CONNECTOR',
            name: 'Thesis Target',
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            connectorStart: {
              endpointNodeId: 'note-thesis',
              magnet: 'RIGHT',
            },
            connectorEnd: {
              endpointNodeId: 'kline-nvda',
              magnet: 'LEFT',
            },
            connectorLineType: 'CURVED',
            text: {
              characters: 'Thesis Target $139.4',
            },
            strokeColor: 'amber',
            strokeWeight: 2,
          },
        ],
      },
      {
        id: 'page-macro-regime',
        type: 'CANVAS',
        name: 'Macro & Cross-Asset',
        viewport: { x: 20, y: 20, zoom: 0.85 },
        selection: [],
        children: [],
      },
    ],
  })
}

function makeBirdseyeDoc(): CanvasDocumentV2 {
  const aiSpecs: ReadonlyArray<{
    symbol: string
    name: string
    channel: CanvasChannelColor
  }> = [
    { symbol: 'NVDA', name: 'NVIDIA Corp.', channel: 'emerald' },
    { symbol: 'PLTR', name: 'Palantir Tech', channel: 'emerald' },
    { symbol: 'AVGO', name: 'Broadcom Inc.', channel: 'none' },
    { symbol: 'ARM', name: 'Arm Holdings', channel: 'none' },
    { symbol: 'META', name: 'Meta Platforms', channel: 'none' },
    { symbol: 'AAPL', name: 'Apple Inc.', channel: 'none' },
    { symbol: 'TSLA', name: 'Tesla, Inc.', channel: 'amber' },
    { symbol: 'SMCI', name: 'Super Micro', channel: 'none' },
  ]

  const macroSpecs: ReadonlyArray<{
    symbol: string
    name: string
    assetClass: AssetClass
    barId: string
    tag: string
    channel: CanvasChannelColor
  }> = [
    { symbol: 'BTC-USD', name: 'Bitcoin USD', assetClass: 'crypto', barId: 'yfinance|BTC-USD', tag: 'CRYPTO', channel: 'blue' },
    { symbol: 'SOL-USD', name: 'Solana USD', assetClass: 'crypto', barId: 'yfinance|SOL-USD', tag: 'CRYPTO', channel: 'blue' },
    { symbol: 'ETH-USD', name: 'Ethereum USD', assetClass: 'crypto', barId: 'yfinance|ETH-USD', tag: 'CRYPTO', channel: 'none' },
    { symbol: '000858.SZ', name: '五粮液', assetClass: 'equity', barId: 'eastmoney|0.000858', tag: 'CN-A', channel: 'violet' },
    { symbol: '600519.SH', name: '贵州茅台', assetClass: 'equity', barId: 'eastmoney|1.600519', tag: 'CN-A', channel: 'none' },
    { symbol: 'SPY', name: 'S&P 500 ETF', assetClass: 'equity', barId: 'yfinance|SPY', tag: 'US', channel: 'none' },
    { symbol: 'GC=F', name: 'Gold Futures', assetClass: 'equity', barId: 'yfinance|GC=F', tag: 'CMDTY', channel: 'none' },
    { symbol: 'CL=F', name: 'WTI Crude Oil', assetClass: 'equity', barId: 'yfinance|CL=F', tag: 'CMDTY', channel: 'none' },
  ]

  const aiNodes: KlineInstanceNode[] = aiSpecs.map((item) => ({
    id: `bird-ai-${item.symbol}`,
    type: 'INSTANCE',
    name: `${item.symbol} K-Line`,
    x: 0,
    y: 0,
    width: 520,
    height: 300,
    componentKey: 'market.kline',
    componentProperties: {
      symbol: item.symbol,
      name: item.name,
      assetClass: 'equity',
      barId: `yfinance|${item.symbol}`,
      tag: 'US',
      interval: '1d',
      showMa20: true,
      channel: item.channel,
    },
  }))

  const macroNodes: KlineInstanceNode[] = macroSpecs.map((item) => ({
    id: `bird-macro-${item.symbol}`,
    type: 'INSTANCE',
    name: `${item.symbol} K-Line`,
    x: 0,
    y: 0,
    width: 520,
    height: 300,
    componentKey: 'market.kline',
    componentProperties: {
      symbol: item.symbol,
      name: item.name,
      assetClass: item.assetClass,
      barId: item.barId,
      tag: item.tag,
      interval: '1d',
      showMa20: true,
      channel: item.channel,
    },
  }))

  return applyAutoLayoutToDocument({
    schemaVersion: 2,
    id: '0:0',
    type: 'DOCUMENT',
    name: 'Global Regime Wall',
    revision: 1,
    activePageId: 'page-spatial-wall',
    lastViewportCommand: null,
    updatedAt: '2026-12-27T12:00:00.000Z',
    children: [
      {
        id: 'page-spatial-wall',
        type: 'CANVAS',
        name: 'Global Regime Wall (16 Assets)',
        viewport: { x: 34, y: 52, zoom: 0.44 },
        selection: [],
        children: [
          {
            id: 'section-ai-semis',
            type: 'SECTION',
            name: 'AI & Semis',
            x: 20,
            y: 30,
            width: 1160,
            height: 1450,
            accent: 'emerald',
            children: [
              {
                id: 'frame-ai-semis-grid',
                type: 'FRAME',
                name: 'AI & Semis Auto-Layout Grid',
                x: 20,
                y: 56,
                width: 1120,
                height: 1360,
                layoutMode: 'HORIZONTAL',
                layoutWrap: 'WRAP',
                itemSpacing: 40,
                counterAxisSpacing: 28,
                paddingTop: 24,
                paddingRight: 20,
                paddingBottom: 20,
                paddingLeft: 20,
                primaryAxisSizingMode: 'FIXED',
                counterAxisSizingMode: 'AUTO',
                accent: 'emerald',
                children: aiNodes,
              },
            ],
          },
          {
            id: 'section-crypto-macro',
            type: 'SECTION',
            name: 'Crypto & Macro',
            x: 1280,
            y: 30,
            width: 1160,
            height: 1450,
            accent: 'blue',
            children: [
              {
                id: 'frame-crypto-macro-grid',
                type: 'FRAME',
                name: 'Crypto & Macro Auto-Layout Grid',
                x: 20,
                y: 56,
                width: 1120,
                height: 1360,
                layoutMode: 'HORIZONTAL',
                layoutWrap: 'WRAP',
                itemSpacing: 40,
                counterAxisSpacing: 28,
                paddingTop: 24,
                paddingRight: 20,
                paddingBottom: 20,
                paddingLeft: 20,
                primaryAxisSizingMode: 'FIXED',
                counterAxisSizingMode: 'AUTO',
                accent: 'blue',
                children: macroNodes,
              },
            ],
          },
          {
            id: 'connector-regime-bridge',
            type: 'CONNECTOR',
            name: 'Risk-On Liquidity Bridge',
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            connectorStart: {
              endpointNodeId: 'section-ai-semis',
              magnet: 'RIGHT',
            },
            connectorEnd: {
              endpointNodeId: 'section-crypto-macro',
              magnet: 'LEFT',
            },
            connectorLineType: 'CURVED',
            text: {
              characters: 'Risk-On Beta',
            },
            strokeColor: 'blue',
            strokeWeight: 3,
          },
        ],
      },
    ],
  })
}

function makePairDoc(): CanvasDocumentV2 {
  const base = makeDeskDoc()
  const page = base.children[0]!
  return applyAutoLayoutToDocument({
    ...base,
    children: [
      {
        ...page,
        name: 'Cross-Asset Pair Desk',
        viewport: { x: 16, y: 12, zoom: 0.82 },
        selection: ['kline-nvda', 'kline-btc'],
        children: page.children
          .filter((n) => n.id !== 'connector-emerald-link')
          .map((n) => {
            if (n.id === 'widget-scanner-live') {
              return {
                id: 'widget-heatmap-pair',
                type: 'INSTANCE' as const,
                name: 'Sector & Asset Heatmap',
                x: 0,
                y: 16,
                width: 268,
                height: 460,
                componentKey: 'market.heatmap' as const,
                componentProperties: {
                  lens: 'sectors' as const,
                  channel: 'blue' as const,
                },
              }
            }
            if (n.id === 'section-core' && n.type === 'SECTION') {
              return {
                ...n,
                children: n.children.map((child) =>
                  child.id === 'frame-focus-grid' && child.type === 'FRAME'
                    ? {
                        ...child,
                        children: child.children.map((leaf) =>
                          leaf.id === 'kline-nvda' &&
                          leaf.type === 'INSTANCE' &&
                          leaf.componentKey === 'market.kline'
                            ? {
                                ...leaf,
                                componentProperties: {
                                  ...leaf.componentProperties,
                                  draftOrderPrice: null,
                                  draftOrderSide: null,
                                },
                              }
                            : leaf,
                        ),
                      }
                    : child,
                ),
              }
            }
            if (n.id === 'connector-thesis-target' && n.type === 'CONNECTOR') {
              return {
                ...n,
                text: { characters: 'NVDA vs BTC Beta' },
                strokeColor: 'blue' as const,
              }
            }
            return n
          }),
      },
    ],
  })
}

function installWatchlistSeed(): () => void {
  const prevEntries = useWatchlist.getState().entries
  const prevDismissed = useWatchlist.getState().dismissedBoundKeys
  useWatchlist.setState({
    entries: [
      { assetClass: 'equity', symbol: 'NVDA', addedAt: 1_735_000_004_000 },
      { assetClass: 'crypto', symbol: 'BTC-USD', addedAt: 1_735_000_003_000 },
      { assetClass: 'equity', symbol: '000858.SZ', addedAt: 1_735_000_002_000 },
      { assetClass: 'equity', symbol: '600519.SH', addedAt: 1_735_000_001_000 },
    ],
    dismissedBoundKeys: [],
  })
  return () => {
    useWatchlist.setState({
      entries: prevEntries,
      dismissedBoundKeys: prevDismissed,
    })
  }
}

export const desk = defineFixture({
  title: 'Trading Canvas · Figma v2 Auto-Layout SceneGraph, Magnetic Connectors & Live Trade Ticket',
  width: 1440,
  height: 860,
  setup: () => {
    const cleanupWatchlist = installWatchlistSeed()
    const cleanupApis = installDeterministicApiStubs()
    const cleanupCanvas = setCanvasFixtureSeed({
      doc: makeDeskDoc(),
      selectedIds: ['kline-nvda'],
      leftPanelOpen: true,
      rightPanelOpen: true,
      positionsBySymbol: {
        NVDA: [
          {
            symbol: 'NVDA',
            quantity: 100,
            averageCost: 135.2,
            unrealizedPnL: 740,
          },
        ],
      },
      barsBySymbol: SEEDED_BARS,
      boardsSeed: BOARDS_SEED,
    })
    return () => {
      cleanupCanvas()
      cleanupApis()
      cleanupWatchlist()
    }
  },
  interact: async (frame) => {
    // Allow contract search promise to settle, ensure draft LIMIT line at $139.40 stays visible on NVDA,
    // and scroll the Right Inspector body so Active Position + full Quick Trade Ticket CTA are visible
    await new Promise((r) => setTimeout(r, 40))
    useTradingCanvasStore.getState().updateInstanceProps('kline-nvda', {
      draftOrderPrice: 139.4,
      draftOrderSide: 'BUY',
    })
    const scrollBody = frame.querySelector<HTMLElement>(
      '[data-testid="canvas-right-inspector"] .overflow-y-auto',
    )
    if (scrollBody) {
      scrollBody.scrollTop = scrollBody.scrollHeight
    }
  },
  render: () => <TradingCanvasWorkbench />,
})

export const birdseye = defineFixture({
  title: "Trading Canvas · Zoomed-Out Semantic Bird's-Eye Spatial Heatmap (0.44x)",
  width: 1440,
  height: 860,
  setup: () => {
    const cleanupWatchlist = installWatchlistSeed()
    const cleanupApis = installDeterministicApiStubs()
    const cleanupCanvas = setCanvasFixtureSeed({
      doc: makeBirdseyeDoc(),
      selectedIds: [],
      leftPanelOpen: false,
      rightPanelOpen: false,
      barsBySymbol: SEEDED_BARS,
      boardsSeed: BOARDS_SEED,
    })
    return () => {
      cleanupCanvas()
      cleanupApis()
      cleanupWatchlist()
    }
  },
  render: () => <TradingCanvasWorkbench />,
})

export const pair = defineFixture({
  title: 'Trading Canvas · Multi-Select Auto-Layout Pair Relative Strength, Price Ratio & Correlation',
  width: 1440,
  height: 860,
  setup: () => {
    const cleanupWatchlist = installWatchlistSeed()
    const cleanupApis = installDeterministicApiStubs()
    const cleanupCanvas = setCanvasFixtureSeed({
      doc: makePairDoc(),
      selectedIds: ['kline-nvda', 'kline-btc'],
      leftPanelOpen: true,
      rightPanelOpen: true,
      barsBySymbol: SEEDED_BARS,
      boardsSeed: BOARDS_SEED,
    })
    return () => {
      cleanupCanvas()
      cleanupApis()
      cleanupWatchlist()
    }
  },
  render: () => <TradingCanvasWorkbench />,
})
