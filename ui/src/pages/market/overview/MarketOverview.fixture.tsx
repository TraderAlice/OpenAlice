import type { HistoricalBar, SectorRotationRow } from '../../../api/market'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useWatchlist } from '../../../tabs/watchlist-store'
import VariantBinance from './VariantBinance'
import VariantColumns from './VariantColumns'
import VariantHeatmap from './VariantHeatmap'
import VariantSplit from './VariantSplit'
import { setMarketBoardsFixtureSeed, type UnifiedBoardRow } from './useMarketBoardsData'

function generateSeededBars(
  basePrice: number,
  driftPct: number,
  volatility: number,
  seed: number,
  lastDayPct: number,
  count = 95,
): HistoricalBar[] {
  const bars: HistoricalBar[] = []
  let price = basePrice
  let rng = seed
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0
    return rng / 0xffffffff
  }
  const startMs = Date.UTC(2026, 8, 1)
  for (let i = 0; i < count; i += 1) {
    const step = i === count - 1
      ? price * lastDayPct
      : (nextRand() - 0.48 + driftPct) * volatility * price
    const open = price
    const close = Math.max(basePrice * 0.4, open + step)
    const high = Math.max(open, close) + nextRand() * volatility * 0.55 * price
    const low = Math.min(open, close) - nextRand() * volatility * 0.55 * price
    const volume = Math.round((0.6 + nextRand() * 1.4) * 2_450_000)
    const date = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10)
    bars.push({ date, open, high, low, close, volume })
    price = close
  }
  return bars
}

function row(spec: {
  symbol: string
  name: string
  assetClass?: UnifiedBoardRow['assetClass']
  tag?: string
  barId?: string
  sourceId?: string
  price: number
  changePct: number
  dollarVolume: number
  relativeVolume?: number
  low?: number
  high?: number
}): UnifiedBoardRow {
  const assetClass = spec.assetClass ?? 'equity'
  const prev = spec.price / (1 + spec.changePct / 100)
  const change = spec.price - prev
  const spread = Math.max(Math.abs(change) * 1.35, spec.price * 0.012)
  const low = spec.low ?? Number((Math.min(prev, spec.price) - spread * 0.35).toFixed(4))
  const high = spec.high ?? Number((Math.max(prev, spec.price) + spread * 0.42).toFixed(4))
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
    relativeVolume: spec.relativeVolume ?? 1.25,
    low,
    high,
  }
}

const WATCHLIST_ROWS: UnifiedBoardRow[] = [
  row({
    symbol: '000858.SZ',
    name: '五粮液',
    tag: 'CN-A',
    barId: 'eastmoney|0.000858',
    sourceId: 'eastmoney',
    price: 146.85,
    changePct: 3.42,
    dollarVolume: 6_840_000_000,
    relativeVolume: 2.38,
    low: 141.9,
    high: 147.6,
  }),
  row({
    symbol: '600519.SH',
    name: '贵州茅台',
    tag: 'CN-A',
    barId: 'eastmoney|1.600519',
    sourceId: 'eastmoney',
    price: 1558.0,
    changePct: 1.94,
    dollarVolume: 8_920_000_000,
    relativeVolume: 1.76,
    low: 1528.0,
    high: 1566.5,
  }),
  row({
    symbol: 'NVDA',
    name: 'NVIDIA Corporation',
    price: 142.6,
    changePct: 4.86,
    dollarVolume: 38_400_000_000,
    relativeVolume: 1.94,
    low: 136.4,
    high: 143.5,
  }),
  row({
    symbol: 'BTC-USD',
    name: 'Bitcoin USD',
    assetClass: 'crypto',
    tag: 'CRYPTO',
    price: 99_420.0,
    changePct: 3.18,
    dollarVolume: 34_200_000_000,
    relativeVolume: 1.62,
    low: 96_150.0,
    high: 100_180.0,
  }),
]

const ACTIVE_ROWS: UnifiedBoardRow[] = [
  WATCHLIST_ROWS[2]!,
  row({ symbol: 'TSLA', name: 'Tesla, Inc.', price: 358.4, changePct: -3.74, dollarVolume: 29_100_000_000, relativeVolume: 2.15 }),
  row({ symbol: 'AAPL', name: 'Apple Inc.', price: 248.9, changePct: 1.18, dollarVolume: 14_600_000_000, relativeVolume: 1.14 }),
  row({ symbol: 'PLTR', name: 'Palantir Technologies', price: 78.35, changePct: 11.42, dollarVolume: 13_200_000_000, relativeVolume: 3.45 }),
  row({ symbol: 'AMD', name: 'Advanced Micro Devices', price: 131.2, changePct: -2.65, dollarVolume: 10_800_000_000, relativeVolume: 1.68 }),
  row({ symbol: 'META', name: 'Meta Platforms, Inc.', price: 618.75, changePct: 2.34, dollarVolume: 9_950_000_000, relativeVolume: 1.31 }),
  row({ symbol: 'MSFT', name: 'Microsoft Corporation', price: 446.1, changePct: 0.84, dollarVolume: 9_420_000_000, relativeVolume: 1.05 }),
  row({ symbol: 'AVGO', name: 'Broadcom Inc.', price: 232.8, changePct: 6.72, dollarVolume: 9_180_000_000, relativeVolume: 2.64 }),
  row({ symbol: 'AMZN', name: 'Amazon.com, Inc.', price: 226.45, changePct: 1.62, dollarVolume: 8_740_000_000, relativeVolume: 1.22 }),
  row({ symbol: 'SMCI', name: 'Super Micro Computer', price: 36.9, changePct: -8.45, dollarVolume: 7_620_000_000, relativeVolume: 2.92 }),
  row({ symbol: 'MSTR', name: 'MicroStrategy Inc.', price: 388.5, changePct: 7.95, dollarVolume: 7_150_000_000, relativeVolume: 2.28 }),
  row({ symbol: 'COIN', name: 'Coinbase Global', price: 298.2, changePct: 5.48, dollarVolume: 5_480_000_000, relativeVolume: 1.87 }),
]

const GAINERS_ROWS: UnifiedBoardRow[] = [
  row({ symbol: 'RGTI', name: 'Rigetti Computing', price: 11.84, changePct: 24.63, dollarVolume: 3_420_000_000, relativeVolume: 4.82 }),
  row({ symbol: 'IONQ', name: 'IonQ, Inc.', price: 44.2, changePct: 16.85, dollarVolume: 4_180_000_000, relativeVolume: 3.74 }),
  row({ symbol: 'SOUN', name: 'SoundHound AI', price: 19.65, changePct: 14.28, dollarVolume: 2_950_000_000, relativeVolume: 3.36 }),
  ACTIVE_ROWS[3]!, // PLTR +11.42%
  row({ symbol: 'APP', name: 'AppLovin Corporation', price: 342.1, changePct: 9.64, dollarVolume: 4_860_000_000, relativeVolume: 2.51 }),
  ACTIVE_ROWS[10]!, // MSTR +7.95%
  row({ symbol: 'CRWD', name: 'CrowdStrike Holdings', price: 376.4, changePct: 7.18, dollarVolume: 3_620_000_000, relativeVolume: 2.19 }),
  ACTIVE_ROWS[7]!, // AVGO +6.72%
  row({ symbol: 'ARM', name: 'Arm Holdings plc', price: 149.8, changePct: 5.92, dollarVolume: 3_110_000_000, relativeVolume: 1.84 }),
  ACTIVE_ROWS[11]!, // COIN +5.48%
  ACTIVE_ROWS[0]!, // NVDA +4.86%
  row({ symbol: 'ANET', name: 'Arista Networks', price: 114.3, changePct: 4.15, dollarVolume: 2_380_000_000, relativeVolume: 1.56 }),
]

const LOSERS_ROWS: UnifiedBoardRow[] = [
  row({ symbol: 'MRNA', name: 'Moderna, Inc.', price: 41.25, changePct: -11.64, dollarVolume: 2_840_000_000, relativeVolume: 3.58 }),
  row({ symbol: 'ENPH', name: 'Enphase Energy', price: 68.4, changePct: -9.32, dollarVolume: 1_960_000_000, relativeVolume: 2.74 }),
  ACTIVE_ROWS[9]!, // SMCI -8.45%
  row({ symbol: 'NKE', name: 'NIKE, Inc.', price: 74.15, changePct: -6.88, dollarVolume: 3_520_000_000, relativeVolume: 2.91 }),
  row({ symbol: 'INTC', name: 'Intel Corporation', price: 19.82, changePct: -5.46, dollarVolume: 4_120_000_000, relativeVolume: 2.12 }),
  row({ symbol: 'BA', name: 'Boeing Company', price: 169.3, changePct: -4.52, dollarVolume: 3_290_000_000, relativeVolume: 1.79 }),
  row({ symbol: 'UNH', name: 'UnitedHealth Group', price: 504.6, changePct: -4.11, dollarVolume: 4_650_000_000, relativeVolume: 2.04 }),
  ACTIVE_ROWS[1]!, // TSLA -3.74%
  row({ symbol: 'PFE', name: 'Pfizer Inc.', price: 25.44, changePct: -3.18, dollarVolume: 2_140_000_000, relativeVolume: 1.48 }),
  ACTIVE_ROWS[4]!, // AMD -2.65%
  row({ symbol: 'XOM', name: 'Exxon Mobil Corp.', price: 108.7, changePct: -2.14, dollarVolume: 2_880_000_000, relativeVolume: 1.33 }),
  row({ symbol: 'CVS', name: 'CVS Health Corp.', price: 46.9, changePct: -1.89, dollarVolume: 1_650_000_000, relativeVolume: 1.26 }),
]

const CRYPTO_ROWS: UnifiedBoardRow[] = [
  WATCHLIST_ROWS[3]!,
  row({ symbol: 'ETH-USD', name: 'Ethereum USD', assetClass: 'crypto', tag: 'CRYPTO', price: 3_642.5, changePct: 4.42, dollarVolume: 19_800_000_000, relativeVolume: 1.74 }),
  row({ symbol: 'SOL-USD', name: 'Solana USD', assetClass: 'crypto', tag: 'CRYPTO', price: 218.4, changePct: 7.85, dollarVolume: 8_420_000_000, relativeVolume: 2.31 }),
  row({ symbol: 'XRP-USD', name: 'XRP USD', assetClass: 'crypto', tag: 'CRYPTO', price: 2.41, changePct: -2.36, dollarVolume: 6_950_000_000, relativeVolume: 1.54 }),
  row({ symbol: 'BNB-USD', name: 'BNB USD', assetClass: 'crypto', tag: 'CRYPTO', price: 712.8, changePct: 1.65, dollarVolume: 2_140_000_000, relativeVolume: 1.18 }),
  row({ symbol: 'DOGE-USD', name: 'Dogecoin USD', assetClass: 'crypto', tag: 'CRYPTO', price: 0.3685, changePct: 6.12, dollarVolume: 4_850_000_000, relativeVolume: 2.09 }),
  row({ symbol: 'AVAX-USD', name: 'Avalanche USD', assetClass: 'crypto', tag: 'CRYPTO', price: 44.6, changePct: -1.48, dollarVolume: 1_280_000_000, relativeVolume: 1.12 }),
  row({ symbol: 'LINK-USD', name: 'Chainlink USD', assetClass: 'crypto', tag: 'CRYPTO', price: 26.9, changePct: 9.14, dollarVolume: 1_940_000_000, relativeVolume: 2.67 }),
]

const MACRO_FX_ROWS: UnifiedBoardRow[] = [
  row({ symbol: 'SPY', name: 'S&P 500 ETF', price: 601.45, changePct: 0.92, dollarVolume: 28_600_000_000, relativeVolume: 1.16 }),
  row({ symbol: 'QQQ', name: 'Nasdaq 100 ETF', price: 526.8, changePct: 1.54, dollarVolume: 19_400_000_000, relativeVolume: 1.28 }),
  row({ symbol: 'DIA', name: 'Dow Jones ETF', price: 438.2, changePct: -0.24, dollarVolume: 4_120_000_000, relativeVolume: 0.98 }),
  row({ symbol: 'IWM', name: 'Russell 2000 ETF', price: 229.6, changePct: 1.12, dollarVolume: 6_480_000_000, relativeVolume: 1.21 }),
  row({ symbol: 'GC=F', name: 'Gold Futures', tag: 'CMDTY', price: 2_684.4, changePct: 0.68, dollarVolume: 9_200_000_000, relativeVolume: 1.15 }),
  row({ symbol: 'SI=F', name: 'Silver Futures', tag: 'CMDTY', price: 30.82, changePct: 1.45, dollarVolume: 2_450_000_000, relativeVolume: 1.32 }),
  row({ symbol: 'CL=F', name: 'WTI Crude Oil', tag: 'CMDTY', price: 69.35, changePct: -1.64, dollarVolume: 7_800_000_000, relativeVolume: 1.41 }),
  row({ symbol: 'EURUSD', name: 'EUR / USD', assetClass: 'currency', tag: 'FX', barId: 'yfinance|EURUSD=X', price: 1.0486, changePct: -0.32, dollarVolume: 0, relativeVolume: 1.04 }),
  row({ symbol: 'USDJPY', name: 'USD / JPY', assetClass: 'currency', tag: 'FX', barId: 'yfinance|USDJPY=X', price: 156.42, changePct: 0.48, dollarVolume: 0, relativeVolume: 1.19 }),
  row({ symbol: 'USDCNH', name: 'USD / CNH', assetClass: 'currency', tag: 'FX', barId: 'yfinance|USDCNH=X', price: 7.2845, changePct: 0.14, dollarVolume: 0, relativeVolume: 1.02 }),
]

const CN_ASHARES_ROWS: UnifiedBoardRow[] = [
  WATCHLIST_ROWS[0]!, // 000858.SZ 五粮液
  WATCHLIST_ROWS[1]!, // 600519.SH 贵州茅台
  row({ symbol: '300750.SZ', name: '宁德时代', tag: 'CN-A', barId: 'eastmoney|0.300750', sourceId: 'eastmoney', price: 268.4, changePct: 4.56, dollarVolume: 11_400_000_000, relativeVolume: 2.18 }),
  row({ symbol: '002594.SZ', name: '比亚迪', tag: 'CN-A', barId: 'eastmoney|0.002594', sourceId: 'eastmoney', price: 294.2, changePct: 2.81, dollarVolume: 7_650_000_000, relativeVolume: 1.65 }),
  row({ symbol: '601318.SH', name: '中国平安', tag: 'CN-A', barId: 'eastmoney|1.601318', sourceId: 'eastmoney', price: 54.68, changePct: -0.92, dollarVolume: 5_210_000_000, relativeVolume: 1.14 }),
  row({ symbol: '600036.SH', name: '招商银行', tag: 'CN-A', barId: 'eastmoney|1.600036', sourceId: 'eastmoney', price: 39.45, changePct: 1.15, dollarVolume: 4_180_000_000, relativeVolume: 1.29 }),
]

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
      '3M': (ret1wPct * 3.1) / 100,
      '6M': (ret1wPct * 4.5) / 100,
    },
    rel_strength: {
      '1D': ret1dPct / 100 - spy1d,
      '1W': (ret1wPct - 1.4) / 100,
      '1M': (ret1wPct * 1.5) / 100,
      '3M': (ret1wPct * 2.2) / 100,
      '6M': (ret1wPct * 3.0) / 100,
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

const SEEDED_SECTORS: SectorRotationRow[] = [
  makeSector('XLK', 'Technology', 2.46, 4.82, 14_800_000_000, 0.258, 1.54, 88.4),
  makeSector('XLF', 'Financials', 1.12, 2.35, 9_200_000_000, 0.161, 1.22, 74.2),
  makeSector('XLY', 'Consumer Discretionary', -0.84, 1.15, 7_400_000_000, 0.129, 1.38, 61.5),
  makeSector('XLV', 'Health Care', -1.92, -3.14, 6_100_000_000, 0.106, 1.67, 31.8),
  makeSector('XLC', 'Communication Services', 1.78, 3.64, 5_300_000_000, 0.092, 1.41, 81.0),
  makeSector('XLI', 'Industrials', 0.64, 1.42, 4_200_000_000, 0.073, 1.09, 64.1),
  makeSector('XLE', 'Energy', -2.38, -4.05, 3_900_000_000, 0.068, 1.72, 24.6),
  makeSector('XLP', 'Consumer Staples', 0.28, 0.65, 2_400_000_000, 0.042, 0.96, 52.3),
  makeSector('XLU', 'Utilities', -0.52, -0.88, 1_750_000_000, 0.031, 1.05, 45.7),
  makeSector('XLB', 'Materials', 0.91, 1.76, 1_250_000_000, 0.022, 1.18, 59.4),
  makeSector('XLRE', 'Real Estate', -1.16, -1.95, 1_020_000_000, 0.018, 1.14, 38.9),
]

const SEEDED_BARS: Record<string, HistoricalBar[]> = {
  NVDA: generateSeededBars(116, 0.045, 0.028, 901, 0.0486),
  TSLA: generateSeededBars(310, 0.035, 0.034, 902, -0.0374),
  AAPL: generateSeededBars(228, 0.025, 0.016, 903, 0.0118),
  PLTR: generateSeededBars(52, 0.055, 0.036, 904, 0.1142),
  '000858.SZ': generateSeededBars(134, 0.038, 0.022, 101, 0.0342),
  '600519.SH': generateSeededBars(1495, 0.024, 0.018, 202, 0.0194),
  SPY: generateSeededBars(578, 0.028, 0.012, 303, 0.0092),
  'BTC-USD': generateSeededBars(91_500, 0.052, 0.031, 404, 0.0318),
}

function installSeed() {
  const prevWatchlist = useWatchlist.getState().entries
  const prevDismissed = useWatchlist.getState().dismissedBoundKeys
  useWatchlist.setState({
    entries: [
      { assetClass: 'equity', symbol: '000858.SZ', addedAt: 1_735_000_004_000 },
      { assetClass: 'equity', symbol: '600519.SH', addedAt: 1_735_000_003_000 },
      { assetClass: 'equity', symbol: 'NVDA', addedAt: 1_735_000_002_000 },
      { assetClass: 'crypto', symbol: 'BTC-USD', addedAt: 1_735_000_001_000 },
    ],
    dismissedBoundKeys: [],
  })

  const cleanupBoards = setMarketBoardsFixtureSeed({
    active: ACTIVE_ROWS,
    gainers: GAINERS_ROWS,
    losers: LOSERS_ROWS,
    growthTech: GAINERS_ROWS.slice(1, 11),
    smallCaps: GAINERS_ROWS.slice(0, 8),
    crypto: CRYPTO_ROWS,
    macroFx: MACRO_FX_ROWS,
    cnAshares: CN_ASHARES_ROWS,
    watchlistRows: WATCHLIST_ROWS,
    sectors: SEEDED_SECTORS,
    barsBySymbol: SEEDED_BARS,
  })

  return () => {
    cleanupBoards()
    useWatchlist.setState({
      entries: prevWatchlist,
      dismissedBoundKeys: prevDismissed,
    })
  }
}

export const binance = defineFixture({
  title: 'Variant A · Binance Markets Overview (A · 币安总览)',
  width: 1360,
  height: 840,
  setup: installSeed,
  render: () => <VariantBinance />,
})

export const columns = defineFixture({
  title: 'Variant B · Multi-List 3-Column Live Ranker (B · 多榜同屏)',
  width: 1360,
  height: 840,
  setup: installSeed,
  render: () => <VariantColumns />,
})

export const heatmap = defineFixture({
  title: 'Variant C · Weighted Sector & Mover Heatmap (C · 热力大盘)',
  width: 1360,
  height: 840,
  setup: installSeed,
  render: () => <VariantHeatmap />,
})

export const split = defineFixture({
  title: 'Variant D · Master Movers + Quick-Peek K-Line (D · 榜单速览)',
  width: 1360,
  height: 840,
  setup: installSeed,
  render: () => <VariantSplit />,
})
