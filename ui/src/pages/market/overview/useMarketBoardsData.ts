import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  datafeedApi,
  type DatafeedQuoteValues,
  type DatafeedScanRow,
  type UnifiedDatafeedBindingSummary,
} from '../../../api/datafeed'
import {
  marketApi,
  type AssetClass,
  type HistoricalBar,
  type SectorRotationRow,
} from '../../../api/market'
import { referenceApi, type MoverRow } from '../../../api/reference'
import { useDatafeedCatalog } from '../../../live/datafeed-catalog'
import { useWorkspace } from '../../../tabs/store'
import { useWatchlist } from '../../../tabs/watchlist-store'
import { setOverviewFixtureSeed } from './useMarketOverviewData'

export type MarketBoardTabId =
  | 'active'
  | 'watchlist'
  | 'gainers'
  | 'losers'
  | 'growth_tech'
  | 'small_caps'
  | 'crypto'
  | 'macro_fx'
  | 'cn_ashares'
  | 'sectors'

export interface UnifiedBoardRow {
  readonly key: string
  readonly barId?: string
  readonly sourceId?: string
  readonly symbol: string
  readonly name: string
  readonly assetClass: AssetClass
  readonly tag: string
  readonly price: number | null
  readonly change: number | null
  /** Percentage points (e.g. `14.25` = `+14.25%`). */
  readonly changePct: number | null
  readonly volume: number | null
  readonly dollarVolume: number | null
  readonly relativeVolume: number | null
  readonly marketCap?: number | null
  readonly high?: number | null
  readonly low?: number | null
}

export interface MarketBoardsSnapshot {
  readonly loading: boolean
  readonly refreshing: boolean
  readonly updatedAt: number | null
  readonly active: UnifiedBoardRow[]
  readonly gainers: UnifiedBoardRow[]
  readonly losers: UnifiedBoardRow[]
  readonly growthTech: UnifiedBoardRow[]
  readonly smallCaps: UnifiedBoardRow[]
  readonly crypto: UnifiedBoardRow[]
  readonly macroFx: UnifiedBoardRow[]
  readonly cnAshares: UnifiedBoardRow[]
  readonly watchlistRows: UnifiedBoardRow[]
  readonly sectors: SectorRotationRow[]
  readonly benchmarkSpy1dPct: number | null
  readonly eastmoneyEnabled: boolean
  readonly refresh: () => void
  readonly rowsForTab: (tab: MarketBoardTabId) => UnifiedBoardRow[]
  readonly openRowDetail: (row: Pick<UnifiedBoardRow, 'assetClass' | 'symbol' | 'barId'>) => void
}

export interface MarketBoardsFixtureSeed {
  readonly active?: UnifiedBoardRow[]
  readonly gainers?: UnifiedBoardRow[]
  readonly losers?: UnifiedBoardRow[]
  readonly growthTech?: UnifiedBoardRow[]
  readonly smallCaps?: UnifiedBoardRow[]
  readonly crypto?: UnifiedBoardRow[]
  readonly macroFx?: UnifiedBoardRow[]
  readonly cnAshares?: UnifiedBoardRow[]
  readonly watchlistRows?: UnifiedBoardRow[]
  readonly sectors?: SectorRotationRow[]
  readonly barsBySymbol?: Record<string, HistoricalBar[]>
}

let activeBoardsSeed: MarketBoardsFixtureSeed | null = null
const seedListeners = new Set<() => void>()

export function setMarketBoardsFixtureSeed(seed: MarketBoardsFixtureSeed | null): () => void {
  activeBoardsSeed = seed
  const cleanupOverview = setOverviewFixtureSeed(
    seed?.barsBySymbol ? { barsBySymbol: seed.barsBySymbol } : null,
  )
  for (const fn of seedListeners) fn()
  return () => {
    cleanupOverview()
    if (activeBoardsSeed === seed) {
      activeBoardsSeed = null
      for (const fn of seedListeners) fn()
    }
  }
}

interface MacroTargetSpec {
  readonly quoteId: string
  readonly barId: string
  readonly symbol: string
  readonly name: string
  readonly assetClass: AssetClass
  readonly tag: string
}

const MACRO_FX_TARGETS: readonly MacroTargetSpec[] = [
  { quoteId: 'yfinance|SPY', barId: 'yfinance|SPY', symbol: 'SPY', name: 'S&P 500 ETF', assetClass: 'equity', tag: 'US' },
  { quoteId: 'yfinance|QQQ', barId: 'yfinance|QQQ', symbol: 'QQQ', name: 'Nasdaq 100 ETF', assetClass: 'equity', tag: 'US' },
  { quoteId: 'yfinance|DIA', barId: 'yfinance|DIA', symbol: 'DIA', name: 'Dow Jones ETF', assetClass: 'equity', tag: 'US' },
  { quoteId: 'yfinance|IWM', barId: 'yfinance|IWM', symbol: 'IWM', name: 'Russell 2000 ETF', assetClass: 'equity', tag: 'US' },
  { quoteId: 'yfinance|GC=F', barId: 'yfinance|GC=F', symbol: 'GC=F', name: 'Gold Futures', assetClass: 'equity', tag: 'CMDTY' },
  { quoteId: 'yfinance|SI=F', barId: 'yfinance|SI=F', symbol: 'SI=F', name: 'Silver Futures', assetClass: 'equity', tag: 'CMDTY' },
  { quoteId: 'yfinance|CL=F', barId: 'yfinance|CL=F', symbol: 'CL=F', name: 'WTI Crude', assetClass: 'equity', tag: 'CMDTY' },
  { quoteId: 'yfinance|EURUSD=X', barId: 'yfinance|EURUSD=X', symbol: 'EURUSD', name: 'EUR / USD', assetClass: 'currency', tag: 'FX' },
  { quoteId: 'yfinance|USDJPY=X', barId: 'yfinance|USDJPY=X', symbol: 'USDJPY', name: 'USD / JPY', assetClass: 'currency', tag: 'FX' },
  { quoteId: 'yfinance|USDCNH=X', barId: 'yfinance|USDCNH=X', symbol: 'USDCNH', name: 'USD / CNH', assetClass: 'currency', tag: 'FX' },
]

const CRYPTO_FALLBACK_SPECS: readonly { quoteId: string; symbol: string; name: string }[] = [
  { quoteId: 'yfinance|BTC-USD', symbol: 'BTC-USD', name: 'Bitcoin' },
  { quoteId: 'yfinance|ETH-USD', symbol: 'ETH-USD', name: 'Ethereum' },
  { quoteId: 'yfinance|SOL-USD', symbol: 'SOL-USD', name: 'Solana' },
  { quoteId: 'yfinance|BNB-USD', symbol: 'BNB-USD', name: 'BNB' },
  { quoteId: 'yfinance|XRP-USD', symbol: 'XRP-USD', name: 'XRP' },
  { quoteId: 'yfinance|DOGE-USD', symbol: 'DOGE-USD', name: 'Dogecoin' },
  { quoteId: 'yfinance|ADA-USD', symbol: 'ADA-USD', name: 'Cardano' },
  { quoteId: 'yfinance|AVAX-USD', symbol: 'AVAX-USD', name: 'Avalanche' },
  { quoteId: 'yfinance|LINK-USD', symbol: 'LINK-USD', name: 'Chainlink' },
  { quoteId: 'yfinance|LTC-USD', symbol: 'LTC-USD', name: 'Litecoin' },
]

const COMMODITY_QUOTE_MAP: Record<string, string> = {
  gold: 'GC=F',
  silver: 'SI=F',
  wti: 'CL=F',
  crude: 'CL=F',
  crude_oil: 'CL=F',
  brent: 'BZ=F',
  natgas: 'NG=F',
  copper: 'HG=F',
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export interface CnAshareIdentity {
  readonly code: string
  readonly market: 0 | 1
  readonly secid: string
  readonly canonicalSymbol: string
  readonly yahooSymbol: string
}

/**
 * Parse China A-share symbols across ticker (`000858.SZ`, `600519.SH`, `600519.SS`,
 * `430047.BJ`) and Eastmoney `secid` (`0.000858`, `1.600519`) formats.
 */
export function parseCnAshareSymbol(rawSymbol: string): CnAshareIdentity | null {
  const trimmed = rawSymbol.trim().toUpperCase()
  if (!trimmed) return null
  const pipeIdx = trimmed.indexOf('|')
  const sym = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1).trim() : trimmed

  const sz = /^(\d{6})\.SZ$/.exec(sym)
  if (sz) {
    return {
      code: sz[1],
      market: 0,
      secid: `0.${sz[1]}`,
      canonicalSymbol: `${sz[1]}.SZ`,
      yahooSymbol: `${sz[1]}.SZ`,
    }
  }

  const sh = /^(\d{6})\.(SH|SS)$/.exec(sym)
  if (sh) {
    return {
      code: sh[1],
      market: 1,
      secid: `1.${sh[1]}`,
      canonicalSymbol: `${sh[1]}.SH`,
      yahooSymbol: `${sh[1]}.SS`,
    }
  }

  const bj = /^(\d{6})\.BJ$/.exec(sym)
  if (bj) {
    return {
      code: bj[1],
      market: 0,
      secid: `0.${bj[1]}`,
      canonicalSymbol: `${bj[1]}.BJ`,
      yahooSymbol: `${bj[1]}.BJ`,
    }
  }

  const secidMatch = /^([01])\.(\d{6})$/.exec(sym)
  if (secidMatch) {
    const market = secidMatch[1] === '1' ? 1 : 0
    const code = secidMatch[2]
    const suffix = market === 1 ? 'SH' : /^[489]/.test(code) ? 'BJ' : 'SZ'
    const yahooSuffix = market === 1 ? 'SS' : suffix
    return {
      code,
      market,
      secid: `${market}.${code}`,
      canonicalSymbol: `${code}.${suffix}`,
      yahooSymbol: `${code}.${yahooSuffix}`,
    }
  }

  return null
}

/**
 * Expand a returned quote `n` (`eastmoney|000858.SZ`, `eastmoney|0.000858`,
 * `yfinance|600519.SS`, etc.) into normalized lowercase lookup keys so watchlist
 * entries match regardless of whether the feed echoed ticker or secid format.
 */
export function normalizeQuoteLookupKeys(quoteIdOrSymbol: string): string[] {
  const lower = quoteIdOrSymbol.trim().toLowerCase()
  if (!lower) return []
  const keys = new Set<string>([lower])
  const cn = parseCnAshareSymbol(lower)
  if (cn) {
    const pipeIdx = lower.indexOf('|')
    const sourcePrefix = pipeIdx >= 0 ? lower.slice(0, pipeIdx) : 'eastmoney'
    keys.add(`ashare:${cn.secid}`)
    keys.add(`${sourcePrefix}|${cn.secid}`)
    keys.add(`${sourcePrefix}|${cn.canonicalSymbol.toLowerCase()}`)
    keys.add(`${sourcePrefix}|${cn.yahooSymbol.toLowerCase()}`)
    keys.add(`eastmoney|${cn.secid}`)
    keys.add(`eastmoney|${cn.canonicalSymbol.toLowerCase()}`)
    keys.add(`eastmoney|${cn.yahooSymbol.toLowerCase()}`)
  }
  return [...keys]
}

function inferTag(assetClass: AssetClass, symbol: string, sourceId?: string): string {
  const upper = symbol.toUpperCase()
  if (sourceId === 'eastmoney' || parseCnAshareSymbol(upper) !== null) return 'CN-A'
  if (assetClass === 'crypto') return 'CRYPTO'
  if (assetClass === 'currency' || upper.endsWith('=X')) return 'FX'
  if (assetClass === 'commodity' || upper.endsWith('=F')) return 'CMDTY'
  return 'US'
}

function mapScanRow(row: DatafeedScanRow): UnifiedBoardRow {
  const assetClass: AssetClass = row.assetClass ?? 'equity'
  const symbol = row.symbol.trim()
  return {
    key: `${assetClass}:${symbol.toLowerCase()}`,
    barId: row.barId,
    sourceId: row.sourceId,
    symbol,
    name: row.name?.trim() || symbol,
    assetClass,
    tag: inferTag(assetClass, symbol, row.sourceId),
    price: finiteOrNull(row.price),
    change: finiteOrNull(row.change),
    changePct: finiteOrNull(row.changePct),
    volume: finiteOrNull(row.volume),
    dollarVolume: finiteOrNull(row.dollarVolume),
    relativeVolume: finiteOrNull(row.relativeVolume),
    marketCap: finiteOrNull(row.marketCap),
    high: finiteOrNull(row.high),
    low: finiteOrNull(row.low),
  }
}

function mapReferenceMoverRow(row: MoverRow): UnifiedBoardRow {
  const symbol = row.symbol.trim()
  // Note: referenceApi.movers() returns `percent_change` as a decimal ratio (e.g. 0.2283 = +22.83%)
  const pct = finiteOrNull(row.percent_change)
  return {
    key: `equity:${symbol.toLowerCase()}`,
    barId: `yfinance|${symbol}`,
    sourceId: 'yfinance',
    symbol,
    name: row.name?.trim() || symbol,
    assetClass: 'equity',
    tag: 'US',
    price: finiteOrNull(row.price),
    change: finiteOrNull(row.change),
    changePct: pct != null ? pct * 100 : null,
    volume: finiteOrNull(row.volume),
    dollarVolume: finiteOrNull(row.dollar_volume),
    relativeVolume: finiteOrNull(row.relative_volume),
  }
}

export function resolveWatchlistTarget(
  assetClass: AssetClass,
  symbol: string,
  bindingMap: Map<string, UnifiedDatafeedBindingSummary>,
  eastmoneyEnabled: boolean,
): {
  key: string
  quoteId: string
  barId: string
  sourceId: string
  fallbackName: string
  tag: string
  ashareLookupKey?: string
  yahooFallbackQuoteId?: string
} {
  const key = `${assetClass}:${symbol.toLowerCase()}`
  const trimmed = symbol.trim()
  const cn = parseCnAshareSymbol(trimmed)
  const bound = bindingMap.get(key)
  if (bound) {
    const barId = bound.barId || `${bound.sourceId}|${bound.nativeSymbol}`
    return {
      key,
      quoteId: barId,
      barId,
      sourceId: bound.sourceId,
      fallbackName: bound.displayName || symbol,
      tag: inferTag(assetClass, symbol, bound.sourceId),
      ...(cn ? { ashareLookupKey: `ashare:${cn.secid}`, yahooFallbackQuoteId: `yfinance|${cn.yahooSymbol}` } : {}),
    }
  }

  const upper = trimmed.toUpperCase()

  if (cn) {
    const emBarId = `eastmoney|${cn.secid}`
    const yfBarId = `yfinance|${cn.yahooSymbol}`
    return {
      key,
      quoteId: emBarId,
      barId: eastmoneyEnabled ? emBarId : yfBarId,
      sourceId: 'eastmoney',
      fallbackName: symbol,
      tag: 'CN-A',
      ashareLookupKey: `ashare:${cn.secid}`,
      yahooFallbackQuoteId: yfBarId,
    }
  }

  if (assetClass === 'currency') {
    const cleanFx = upper.replace(/\//g, '')
    const yahooFx = cleanFx.endsWith('=X') ? cleanFx : `${cleanFx}=X`
    return {
      key,
      quoteId: `yfinance|${yahooFx}`,
      barId: `yfinance|${yahooFx}`,
      sourceId: 'yfinance',
      fallbackName: cleanFx.length === 6 ? `${cleanFx.slice(0, 3)} / ${cleanFx.slice(3)}` : symbol,
      tag: 'FX',
    }
  }

  if (assetClass === 'crypto') {
    const cleanCrypto = upper.replace(/\//g, '-')
    const yahooCrypto = cleanCrypto.includes('-')
      ? cleanCrypto
      : cleanCrypto.endsWith('USDT') && cleanCrypto.length > 4
        ? `${cleanCrypto.slice(0, -4)}-USD`
        : `${cleanCrypto}-USD`
    return {
      key,
      quoteId: `yfinance|${yahooCrypto}`,
      barId: `yfinance|${yahooCrypto}`,
      sourceId: 'yfinance',
      fallbackName: symbol,
      tag: 'CRYPTO',
    }
  }

  if (assetClass === 'commodity') {
    const mapped = COMMODITY_QUOTE_MAP[trimmed.toLowerCase()] ?? upper
    return {
      key,
      quoteId: `yfinance|${mapped}`,
      barId: `yfinance|${mapped}`,
      sourceId: 'yfinance',
      fallbackName: symbol,
      tag: 'CMDTY',
    }
  }

  return {
    key,
    quoteId: `yfinance|${upper}`,
    barId: `yfinance|${upper}`,
    sourceId: 'yfinance',
    fallbackName: symbol,
    tag: inferTag(assetClass, upper, 'yfinance'),
  }
}

interface BoardsCoreState {
  loading: boolean
  refreshing: boolean
  updatedAt: number | null
  active: UnifiedBoardRow[]
  gainers: UnifiedBoardRow[]
  losers: UnifiedBoardRow[]
  growthTech: UnifiedBoardRow[]
  smallCaps: UnifiedBoardRow[]
  crypto: UnifiedBoardRow[]
  macroFx: UnifiedBoardRow[]
  cnAshares: UnifiedBoardRow[]
  sectors: SectorRotationRow[]
  benchmarkSpy1dPct: number | null
}

const EMPTY_CORE_STATE: BoardsCoreState = {
  loading: true,
  refreshing: false,
  updatedAt: null,
  active: [],
  gainers: [],
  losers: [],
  growthTech: [],
  smallCaps: [],
  crypto: [],
  macroFx: [],
  cnAshares: [],
  sectors: [],
  benchmarkSpy1dPct: null,
}

export function useMarketBoardsData(): MarketBoardsSnapshot {
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const watchlistEntries = useWatchlist((s) => s.entries)
  const watchlistDismissed = useWatchlist((s) => s.dismissedBoundKeys)
  const { sources, bindings, loaded: catalogLoaded } = useDatafeedCatalog()

  const [, bumpSeed] = useState(0)
  useEffect(() => {
    const onSeed = () => bumpSeed((n) => n + 1)
    seedListeners.add(onSeed)
    return () => {
      seedListeners.delete(onSeed)
    }
  }, [])

  const eastmoneyCatalogDisabled = useMemo(
    () => catalogLoaded && sources.some((s) => s.id === 'eastmoney' && !s.enabled),
    [catalogLoaded, sources],
  )

  const eastmoneyEnabled = activeBoardsSeed
    ? Boolean(activeBoardsSeed.cnAshares && activeBoardsSeed.cnAshares.length > 0)
    : !eastmoneyCatalogDisabled

  const bindingMap = useMemo(() => {
    const map = new Map<string, UnifiedDatafeedBindingSummary>()
    for (const b of bindings) {
      map.set(`${b.assetClass}:${b.symbol.toLowerCase()}`, b)
    }
    return map
  }, [bindings])

  const [core, setCore] = useState<BoardsCoreState>(() =>
    activeBoardsSeed
      ? {
          ...EMPTY_CORE_STATE,
          loading: false,
          updatedAt: Date.now(),
        }
      : EMPTY_CORE_STATE,
  )

  const [watchlistQuotes, setWatchlistQuotes] = useState<Map<string, DatafeedQuoteValues>>(() => new Map())
  const [refreshNonce, setRefreshNonce] = useState(0)
  const hasLoadedOnceRef = useRef(false)

  const refresh = useCallback(() => {
    setRefreshNonce((n) => n + 1)
  }, [])

  // Fetch core scans, macro/FX quotes, A-share scans, and GICS sector rotation
  useEffect(() => {
    if (activeBoardsSeed) return

    let alive = true
    setCore((prev) => ({
      ...prev,
      loading: !hasLoadedOnceRef.current,
      refreshing: hasLoadedOnceRef.current,
    }))

    const safeScan = async (
      sourceId: string,
      preset: string,
      limit = 25,
      assetClass?: AssetClass,
    ): Promise<UnifiedBoardRow[] | null> => {
      try {
        const res = await datafeedApi.scan({
          sourceId,
          preset,
          ...(assetClass ? { assetClass } : {}),
          limit,
        })
        if (res?.ok && Array.isArray(res.rows) && res.rows.length > 0) {
          return res.rows.map(mapScanRow)
        }
        return null
      } catch {
        return null
      }
    }

    const loadAll = async () => {
      const macroQuoteIds = MACRO_FX_TARGETS.map((m) => m.quoteId)

      const [
        activeScan,
        gainersScan,
        losersScan,
        growthTechScan,
        smallCapsScan,
        cryptoScan,
        macroQuotesRes,
        sectorRes,
        cnGainersScan,
        cnActiveScan,
      ] = await Promise.all([
        safeScan('yfinance', 'active', 25),
        safeScan('yfinance', 'gainers', 25),
        safeScan('yfinance', 'losers', 25),
        safeScan('yfinance', 'growth_tech', 25),
        safeScan('yfinance', 'small_caps', 25),
        safeScan('yfinance', 'crypto_top', 20, 'crypto'),
        datafeedApi.quotes(macroQuoteIds).catch(() => null),
        marketApi.sectorRotation().catch(() => null),
        eastmoneyEnabled ? safeScan('eastmoney', 'gainers', 15) : Promise.resolve(null),
        eastmoneyEnabled ? safeScan('eastmoney', 'active', 15) : Promise.resolve(null),
      ])

      // Graceful fallback to referenceApi.movers() when /api/datafeed/scan is unavailable
      let fallbackMovers: Awaited<ReturnType<typeof referenceApi.movers>> | null = null
      if (!activeScan || !gainersScan || !losersScan) {
        fallbackMovers = await referenceApi.movers().catch(() => null)
      }

      const active = activeScan ?? (fallbackMovers?.active ?? []).map(mapReferenceMoverRow)
      const gainers = gainersScan ?? (fallbackMovers?.gainers ?? []).map(mapReferenceMoverRow)
      const losers = losersScan ?? (fallbackMovers?.losers ?? []).map(mapReferenceMoverRow)
      const growthTech = growthTechScan ?? (fallbackMovers?.growthTech ?? []).map(mapReferenceMoverRow)
      const smallCaps = smallCapsScan ?? (fallbackMovers?.smallCaps ?? []).map(mapReferenceMoverRow)

      // Macro / FX / Commodities rows from batch quotes
      const macroQuoteMap = new Map<string, DatafeedQuoteValues>()
      if (macroQuotesRes?.s === 'ok' && Array.isArray(macroQuotesRes.d)) {
        for (const item of macroQuotesRes.d) {
          if (item.s === 'ok' && item.v) {
            macroQuoteMap.set(item.n.toLowerCase(), item.v)
          }
        }
      }

      const macroFx: UnifiedBoardRow[] = MACRO_FX_TARGETS.map((spec) => {
        const q = macroQuoteMap.get(spec.quoteId.toLowerCase())
        return {
          key: `${spec.assetClass}:${spec.symbol.toLowerCase()}`,
          barId: spec.barId,
          sourceId: 'yfinance',
          symbol: spec.symbol,
          name: spec.name,
          assetClass: spec.assetClass,
          tag: spec.tag,
          price: finiteOrNull(q?.lp),
          change: finiteOrNull(q?.ch),
          changePct: finiteOrNull(q?.chp),
          volume: finiteOrNull(q?.volume),
          dollarVolume: finiteOrNull(q?.dollar_volume),
          relativeVolume: finiteOrNull(q?.relative_volume),
          marketCap: finiteOrNull(q?.market_cap),
          high: finiteOrNull(q?.high_price),
          low: finiteOrNull(q?.low_price),
        }
      })

      // Crypto fallback to batch quotes if scan preset crypto_top isn't active yet
      let crypto = cryptoScan ?? []
      if (crypto.length === 0) {
        const cq = await datafeedApi
          .quotes(CRYPTO_FALLBACK_SPECS.map((c) => c.quoteId))
          .catch(() => null)
        if (cq?.s === 'ok' && Array.isArray(cq.d)) {
          const cqMap = new Map<string, DatafeedQuoteValues>()
          for (const item of cq.d) {
            if (item.s === 'ok' && item.v) cqMap.set(item.n.toLowerCase(), item.v)
          }
          crypto = CRYPTO_FALLBACK_SPECS.map((spec) => {
            const q = cqMap.get(spec.quoteId.toLowerCase())
            return {
              key: `crypto:${spec.symbol.toLowerCase()}`,
              barId: spec.quoteId,
              sourceId: 'yfinance',
              symbol: spec.symbol,
              name: q?.description?.trim() || spec.name,
              assetClass: 'crypto' as const,
              tag: 'CRYPTO',
              price: finiteOrNull(q?.lp),
              change: finiteOrNull(q?.ch),
              changePct: finiteOrNull(q?.chp),
              volume: finiteOrNull(q?.volume),
              dollarVolume: finiteOrNull(q?.dollar_volume),
              relativeVolume: finiteOrNull(q?.relative_volume),
              marketCap: finiteOrNull(q?.market_cap),
              high: finiteOrNull(q?.high_price),
              low: finiteOrNull(q?.low_price),
            }
          }).filter((r) => r.price != null)
        }
      }

      // Merge Eastmoney A-share gainers + active turnover leaders (deduped)
      const cnAshares: UnifiedBoardRow[] = []
      if (eastmoneyEnabled) {
        const seenCn = new Set<string>()
        for (const r of [...(cnActiveScan ?? []), ...(cnGainersScan ?? [])]) {
          if (seenCn.has(r.symbol)) continue
          seenCn.add(r.symbol)
          cnAshares.push(r)
        }
      }

      const sectors = Array.isArray(sectorRes?.sectors) ? sectorRes.sectors : []
      const spyFromSector = finiteOrNull(sectorRes?.benchmark?.returns?.['1D'])
      const spyFromMacro = macroFx.find((r) => r.symbol === 'SPY')?.changePct ?? null
      const benchmarkSpy1dPct = spyFromSector != null ? spyFromSector * 100 : spyFromMacro

      if (!alive) return
      hasLoadedOnceRef.current = true
      setCore({
        loading: false,
        refreshing: false,
        updatedAt: Date.now(),
        active,
        gainers,
        losers,
        growthTech,
        smallCaps,
        crypto,
        macroFx,
        cnAshares,
        sectors,
        benchmarkSpy1dPct,
      })
    }

    void loadAll()

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (!activeBoardsSeed) void loadAll()
    }, 45_000)

    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [eastmoneyEnabled, refreshNonce])

  // Batch-quote Watchlist symbols so pinned A-shares (e.g. 000858.SZ -> 五粮液) & US/Crypto get live quotes
  useEffect(() => {
    if (activeBoardsSeed) return
    if (watchlistEntries.length === 0) {
      setWatchlistQuotes(new Map())
      return
    }

    let alive = true
    const targets = watchlistEntries.map((item) =>
      resolveWatchlistTarget(item.assetClass, item.symbol, bindingMap, eastmoneyEnabled),
    )
    const uniqueQuoteIds = [...new Set(targets.map((t) => t.quoteId))]

    datafeedApi
      .quotes(uniqueQuoteIds)
      .then(async (res) => {
        if (!alive || res?.s !== 'ok' || !Array.isArray(res.d)) return
        const next = new Map<string, DatafeedQuoteValues>()
        for (const item of res.d) {
          if (item.s === 'ok' && item.v) {
            for (const lookupKey of normalizeQuoteLookupKeys(item.n)) {
              next.set(lookupKey, item.v)
            }
          }
        }

        // Fallback to Yahoo Finance only if Eastmoney is disabled/unregistered on the backend
        const missingYahooFallbacks = [
          ...new Set(
            targets
              .filter(
                (t) =>
                  t.yahooFallbackQuoteId
                  && !next.has(t.quoteId.toLowerCase())
                  && (!t.ashareLookupKey || !next.has(t.ashareLookupKey)),
              )
              .map((t) => t.yahooFallbackQuoteId!),
          ),
        ]
        if (missingYahooFallbacks.length > 0 && eastmoneyCatalogDisabled) {
          const fbRes = await datafeedApi.quotes(missingYahooFallbacks).catch(() => null)
          if (alive && fbRes?.s === 'ok' && Array.isArray(fbRes.d)) {
            for (const item of fbRes.d) {
              if (item.s === 'ok' && item.v) {
                for (const lookupKey of normalizeQuoteLookupKeys(item.n)) {
                  next.set(lookupKey, item.v)
                }
              }
            }
          }
        }

        if (alive) setWatchlistQuotes(next)
      })
      .catch(() => undefined)

    return () => {
      alive = false
    }
  }, [watchlistEntries, bindingMap, eastmoneyEnabled, eastmoneyCatalogDisabled, refreshNonce])

  const active = activeBoardsSeed ? (activeBoardsSeed.active ?? []) : core.active
  const gainers = activeBoardsSeed ? (activeBoardsSeed.gainers ?? []) : core.gainers
  const losers = activeBoardsSeed ? (activeBoardsSeed.losers ?? []) : core.losers
  const growthTech = activeBoardsSeed ? (activeBoardsSeed.growthTech ?? []) : core.growthTech
  const smallCaps = activeBoardsSeed ? (activeBoardsSeed.smallCaps ?? []) : core.smallCaps
  const crypto = activeBoardsSeed ? (activeBoardsSeed.crypto ?? []) : core.crypto
  const macroFx = activeBoardsSeed ? (activeBoardsSeed.macroFx ?? []) : core.macroFx
  const cnAshares = activeBoardsSeed ? (activeBoardsSeed.cnAshares ?? []) : core.cnAshares
  const sectors = activeBoardsSeed ? (activeBoardsSeed.sectors ?? []) : core.sectors

  const benchmarkSpy1dPct = useMemo(() => {
    if (activeBoardsSeed) {
      const spyRow =
        activeBoardsSeed.macroFx?.find((r) => r.symbol === 'SPY')
        ?? activeBoardsSeed.active?.find((r) => r.symbol === 'SPY')
      return spyRow?.changePct ?? null
    }
    return core.benchmarkSpy1dPct
  }, [core.benchmarkSpy1dPct, macroFx, active])

  // Cross-lookup map from loaded boards for instant Watchlist enrichment
  const boardLookup = useMemo(() => {
    const byKey = new Map<string, UnifiedBoardRow>()
    const bySymbol = new Map<string, UnifiedBoardRow>()
    const byAshare = new Map<string, UnifiedBoardRow>()
    for (const list of [
      activeBoardsSeed?.watchlistRows ?? [],
      active,
      gainers,
      losers,
      growthTech,
      smallCaps,
      crypto,
      macroFx,
      cnAshares,
    ]) {
      for (const row of list) {
        if (!byKey.has(row.key)) byKey.set(row.key, row)
        const upper = row.symbol.toUpperCase()
        if (!bySymbol.has(upper)) bySymbol.set(upper, row)
        const cn = parseCnAshareSymbol(upper)
        if (cn && !byAshare.has(`ashare:${cn.secid}`)) {
          byAshare.set(`ashare:${cn.secid}`, row)
        }
      }
    }
    return { byKey, bySymbol, byAshare }
  }, [active, gainers, losers, growthTech, smallCaps, crypto, macroFx, cnAshares])

  const watchlistRows = useMemo<UnifiedBoardRow[]>(() => {
    if (activeBoardsSeed) {
      const dismissed = new Set((watchlistDismissed ?? []).map((k) => k.toLowerCase()))
      const out: UnifiedBoardRow[] = []
      const seen = new Set<string>()

      for (const entry of watchlistEntries) {
        const k = `${entry.assetClass}:${entry.symbol.toLowerCase()}`
        if (seen.has(k)) continue
        seen.add(k)
        const cn = parseCnAshareSymbol(entry.symbol)
        const matched =
          boardLookup.byKey.get(k)
          ?? boardLookup.bySymbol.get(entry.symbol.toUpperCase())
          ?? (cn ? boardLookup.byAshare.get(`ashare:${cn.secid}`) : undefined)
        if (matched) {
          out.push(matched)
        } else {
          const resolved = resolveWatchlistTarget(entry.assetClass, entry.symbol, bindingMap, eastmoneyEnabled)
          out.push({
            key: k,
            barId: resolved.barId,
            sourceId: resolved.sourceId,
            symbol: entry.symbol,
            name: resolved.fallbackName,
            assetClass: entry.assetClass,
            tag: resolved.tag,
            price: null,
            change: null,
            changePct: null,
            volume: null,
            dollarVolume: null,
            relativeVolume: null,
          })
        }
      }

      for (const seeded of activeBoardsSeed.watchlistRows ?? []) {
        const k = `${seeded.assetClass}:${seeded.symbol.toLowerCase()}`
        if (seen.has(k) || dismissed.has(k)) continue
        seen.add(k)
        out.push(seeded)
      }
      return out
    }

    const seen = new Set<string>()
    const out: UnifiedBoardRow[] = []
    for (const item of watchlistEntries) {
      const resolved = resolveWatchlistTarget(item.assetClass, item.symbol, bindingMap, eastmoneyEnabled)
      if (seen.has(resolved.key)) continue
      seen.add(resolved.key)

      const q =
        watchlistQuotes.get(resolved.quoteId.toLowerCase())
        ?? (resolved.ashareLookupKey ? watchlistQuotes.get(resolved.ashareLookupKey) : undefined)
        ?? watchlistQuotes.get(`eastmoney|${item.symbol.trim().toLowerCase()}`)
      const fallback =
        boardLookup.byKey.get(resolved.key)
        ?? boardLookup.bySymbol.get(item.symbol.toUpperCase())
        ?? (resolved.ashareLookupKey ? boardLookup.byAshare.get(resolved.ashareLookupKey) : undefined)

      out.push({
        key: resolved.key,
        barId: resolved.barId,
        sourceId: resolved.sourceId,
        symbol: item.symbol,
        name: q?.description?.trim() || fallback?.name || resolved.fallbackName,
        assetClass: item.assetClass,
        tag: resolved.tag,
        price: finiteOrNull(q?.lp) ?? fallback?.price ?? null,
        change: finiteOrNull(q?.ch) ?? fallback?.change ?? null,
        changePct: finiteOrNull(q?.chp) ?? fallback?.changePct ?? null,
        volume: finiteOrNull(q?.volume) ?? fallback?.volume ?? null,
        dollarVolume: finiteOrNull(q?.dollar_volume) ?? fallback?.dollarVolume ?? null,
        relativeVolume: finiteOrNull(q?.relative_volume) ?? fallback?.relativeVolume ?? null,
        marketCap: finiteOrNull(q?.market_cap) ?? fallback?.marketCap ?? null,
        high: finiteOrNull(q?.high_price) ?? fallback?.high ?? null,
        low: finiteOrNull(q?.low_price) ?? fallback?.low ?? null,
      })
    }
    return out
  }, [watchlistEntries, watchlistDismissed, bindingMap, eastmoneyEnabled, watchlistQuotes, boardLookup])

  const sectorAsUnifiedRows = useMemo<UnifiedBoardRow[]>(
    () =>
      sectors.map((s) => {
        const ret1d = finiteOrNull(s.returns?.['1D'])
        return {
          key: `equity:${s.symbol.toLowerCase()}`,
          barId: `yfinance|${s.symbol}`,
          sourceId: 'yfinance',
          symbol: s.symbol,
          name: s.sector,
          assetClass: 'equity',
          tag: 'SECTOR',
          price: null,
          change: null,
          changePct: ret1d != null ? ret1d * 100 : null,
          volume: null,
          dollarVolume: finiteOrNull(s.dollar_volume),
          relativeVolume: finiteOrNull(s.rvol),
        }
      }),
    [sectors],
  )

  const rowsForTab = useCallback(
    (tab: MarketBoardTabId): UnifiedBoardRow[] => {
      switch (tab) {
        case 'active':
          return active
        case 'watchlist':
          return watchlistRows
        case 'gainers':
          return gainers
        case 'losers':
          return losers
        case 'growth_tech':
          return growthTech
        case 'small_caps':
          return smallCaps
        case 'crypto':
          return crypto
        case 'macro_fx':
          return macroFx
        case 'cn_ashares':
          return cnAshares
        case 'sectors':
          return sectorAsUnifiedRows
      }
    },
    [
      active,
      watchlistRows,
      gainers,
      losers,
      growthTech,
      smallCaps,
      crypto,
      macroFx,
      cnAshares,
      sectorAsUnifiedRows,
    ],
  )

  const openRowDetail = useCallback(
    (row: Pick<UnifiedBoardRow, 'assetClass' | 'symbol' | 'barId'>) => {
      openOrFocus({
        kind: 'market-detail',
        params: {
          assetClass: row.assetClass,
          symbol: row.symbol,
          ...(row.barId ? { source: row.barId } : {}),
        },
      })
    },
    [openOrFocus],
  )

  return {
    loading: activeBoardsSeed ? false : core.loading,
    refreshing: activeBoardsSeed ? false : core.refreshing,
    updatedAt: activeBoardsSeed ? Date.now() : core.updatedAt,
    active,
    gainers,
    losers,
    growthTech,
    smallCaps,
    crypto,
    macroFx,
    cnAshares,
    watchlistRows,
    sectors,
    benchmarkSpy1dPct,
    eastmoneyEnabled,
    refresh,
    rowsForTab,
    openRowDetail,
  }
}

// ==================== Formatting Helpers ====================

export function formatBoardPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 10_000) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  }
  if (abs >= 10) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }
  if (abs >= 1) {
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  }
  return value.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })
}

export function formatBoardPct(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return '—'
  const sign = pct > 0 ? '+' : ''
  return `${sign}${pct.toFixed(2)}%`
}

export function formatCompactDollarVol(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '—'
  const abs = Math.abs(value)
  if (abs >= 1e12) return `$${(value / 1e12).toFixed(2)}T`
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(1)}M`
  if (abs >= 1e3) return `$${(value / 1e3).toFixed(1)}K`
  return `$${value.toFixed(0)}`
}

export function formatRvol(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '—'
  return `${value.toFixed(1)}x`
}
