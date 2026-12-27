import { useCallback, useEffect, useMemo, useState } from 'react'
import { barsApi, type AssetClass, type BarMeta, type HistoricalBar } from '../../../api/market'
import { newsApi } from '../../../api/news'
import type { NewsArticle } from '../../../api/types'
import { referenceApi, type ValuationStrip } from '../../../api/reference'
import { useDatafeedCatalog } from '../../../live/datafeed-catalog'
import { useWatchlist } from '../../../tabs/watchlist-store'

export type OverviewInterval = '5m' | '15m' | '1h' | '4h' | '1d'

export const OVERVIEW_INTERVALS: readonly { value: OverviewInterval; label: string }[] = [
  { value: '5m', label: '5m' },
  { value: '15m', label: '15m' },
  { value: '1h', label: '1H' },
  { value: '4h', label: '4H' },
  { value: '1d', label: '1D' },
]

export interface OverviewAssetSlot {
  readonly key: string
  readonly symbol: string
  readonly assetClass: AssetClass
  readonly barId?: string
  readonly label: string
  readonly tag: string
  readonly pinned?: boolean
}

export interface SlotQuoteSummary {
  readonly last: number
  readonly open: number
  readonly prevClose: number
  readonly change: number
  readonly changePct: number
  readonly high: number
  readonly low: number
  readonly volume: number | null
  /** Normalized position of `last` within `[low, high]` (0..1). */
  readonly rangeRatio: number
  readonly sparkline: number[]
}

export interface CachedBarsEntry {
  readonly bars: HistoricalBar[] | null
  readonly meta: BarMeta | null
  readonly summary: SlotQuoteSummary | null
  readonly loading: boolean
  readonly error: string | null
}

// ==================== Deterministic Fixture Seed Hook (Dev / Headless Shots) ====================

export interface OverviewFixtureSeed {
  readonly slots?: ReadonlyArray<OverviewAssetSlot>
  readonly barsBySymbol?: Record<string, HistoricalBar[]>
  readonly news?: ReadonlyArray<NewsArticle>
  readonly valuation?: ValuationStrip | null
}

let activeFixtureSeed: OverviewFixtureSeed | null = null

export function setOverviewFixtureSeed(seed: OverviewFixtureSeed | null): () => void {
  activeFixtureSeed = seed
  barsCache.clear()
  return () => {
    if (activeFixtureSeed === seed) {
      activeFixtureSeed = null
      barsCache.clear()
    }
  }
}

// ==================== Default Global Cross-Asset Benchmarks ====================

export const GLOBAL_BENCHMARK_SLOTS: ReadonlyArray<OverviewAssetSlot> = [
  { key: 'equity:spy', symbol: 'SPY', assetClass: 'equity', label: 'S&P 500 ETF', tag: 'US' },
  { key: 'equity:qqq', symbol: 'QQQ', assetClass: 'equity', label: 'Nasdaq 100', tag: 'US' },
  { key: 'crypto:btc-usd', symbol: 'BTC-USD', assetClass: 'crypto', label: 'Bitcoin', tag: 'CRYPTO' },
  { key: 'crypto:eth-usd', symbol: 'ETH-USD', assetClass: 'crypto', label: 'Ethereum', tag: 'CRYPTO' },
  { key: 'equity:gc=f', symbol: 'GC=F', assetClass: 'equity', barId: 'yfinance|GC=F', label: 'Gold Futures', tag: 'CMDTY' },
  { key: 'currency:eurusd', symbol: 'EURUSD', assetClass: 'currency', label: 'EUR / USD', tag: 'FX' },
  { key: 'currency:usdjpy', symbol: 'USDJPY', assetClass: 'currency', label: 'USD / JPY', tag: 'FX' },
  { key: 'equity:nvda', symbol: 'NVDA', assetClass: 'equity', label: 'NVIDIA', tag: 'US' },
]

const SLOT_OVERRIDES_STORAGE_KEY = 'openalice.market-overview.slot-overrides.v1'

function inferCnAsharesEastmoneyBarId(symbol: string, assetClass: AssetClass): { barId?: string; tag?: string } {
  if (assetClass !== 'equity') return {}
  const upper = symbol.trim().toUpperCase()
  const sz = /^(\d{6})\.(SZ|BJ)$/.exec(upper)
  if (sz) return { barId: `eastmoney|0.${sz[1]}`, tag: 'CN-A' }
  const sh = /^(\d{6})\.(SH|SS)$/.exec(upper)
  if (sh) return { barId: `eastmoney|1.${sh[1]}`, tag: 'CN-A' }
  const secid = /^([01])\.(\d{6})$/.exec(upper)
  if (secid) return { barId: `eastmoney|${secid[1]}.${secid[2]}`, tag: 'CN-A' }
  return {}
}

function tagForAssetClass(assetClass: AssetClass): string {
  switch (assetClass) {
    case 'crypto': return 'CRYPTO'
    case 'currency': return 'FX'
    case 'commodity': return 'CMDTY'
    default: return 'EQ'
  }
}

function readSlotOverrides(): Record<number, OverviewAssetSlot> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(SLOT_OVERRIDES_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, OverviewAssetSlot>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeSlotOverrides(next: Record<number, OverviewAssetSlot>): void {
  if (typeof localStorage === 'undefined') return
  try {
    if (Object.keys(next).length === 0) {
      localStorage.removeItem(SLOT_OVERRIDES_STORAGE_KEY)
    } else {
      localStorage.setItem(SLOT_OVERRIDES_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // ignore storage quota errors
  }
}

export function useMarketOverviewSlots(count = 8) {
  const watchlist = useWatchlist((s) => s.entries)
  const { bindings, sources } = useDatafeedCatalog()
  const [overrides, setOverrides] = useState<Record<number, OverviewAssetSlot>>(() =>
    activeFixtureSeed ? {} : readSlotOverrides(),
  )

  const eastmoneyActive = useMemo(
    () => sources.some((s) => s.id === 'eastmoney' && s.enabled),
    [sources],
  )

  const baseSlots = useMemo<OverviewAssetSlot[]>(() => {
    if (activeFixtureSeed?.slots?.length) {
      return activeFixtureSeed.slots.slice(0, count)
    }

    const bindingMap = new Map<string, (typeof bindings)[number]>()
    for (const b of bindings) {
      bindingMap.set(`${b.assetClass}:${b.symbol.toLowerCase()}`, b)
    }

    const seen = new Set<string>()
    const result: OverviewAssetSlot[] = []

    for (const item of watchlist) {
      const normKey = `${item.assetClass}:${item.symbol.toLowerCase()}`
      if (seen.has(normKey)) continue
      seen.add(normKey)

      const bound = bindingMap.get(normKey)
      const cnFallback = !bound && eastmoneyActive
        ? inferCnAsharesEastmoneyBarId(item.symbol, item.assetClass)
        : {}
      const barId = bound ? `${bound.sourceId}|${bound.nativeSymbol}` : cnFallback.barId

      result.push({
        key: normKey,
        symbol: item.symbol,
        assetClass: item.assetClass,
        ...(barId ? { barId } : {}),
        label: bound?.displayName || item.symbol,
        tag: cnFallback.tag ?? tagForAssetClass(item.assetClass),
        pinned: true,
      })
      if (result.length >= count) break
    }

    for (const bench of GLOBAL_BENCHMARK_SLOTS) {
      if (result.length >= count) break
      if (seen.has(bench.key)) continue
      seen.add(bench.key)
      result.push(bench)
    }

    return result
  }, [watchlist, bindings, eastmoneyActive, count])

  const slots = useMemo(
    () => baseSlots.map((slot, index) => overrides[index] ?? slot),
    [baseSlots, overrides],
  )

  const replaceSlot = useCallback((index: number, nextSlot: OverviewAssetSlot) => {
    setOverrides((prev) => {
      const next = { ...prev, [index]: nextSlot }
      writeSlotOverrides(next)
      return next
    })
  }, [])

  const resetSlots = useCallback(() => {
    setOverrides({})
    writeSlotOverrides({})
  }, [])

  return {
    slots,
    hasOverrides: Object.keys(overrides).length > 0,
    replaceSlot,
    resetSlots,
  }
}

// ==================== Shared Deduplicated Bar & Quote Cache ====================

export function computeSlotSummary(bars: HistoricalBar[] | null): SlotQuoteSummary | null {
  if (!bars || bars.length === 0) return null
  const latest = bars[bars.length - 1]!
  const prev = bars.length >= 2 ? bars[bars.length - 2]! : latest
  const windowBars = bars.slice(-Math.min(bars.length, 30))

  let high = -Infinity
  let low = Infinity
  for (const b of windowBars) {
    if (b.high > high) high = b.high
    if (b.low < low) low = b.low
  }
  if (!Number.isFinite(high)) high = latest.high
  if (!Number.isFinite(low)) low = latest.low

  const basePrice = prev.close > 0 ? prev.close : latest.open
  const change = latest.close - basePrice
  const changePct = basePrice !== 0 ? (change / basePrice) * 100 : 0
  const span = high - low
  const rangeRatio = span > 0 ? Math.max(0, Math.min(1, (latest.close - low) / span)) : 0.5

  return {
    last: latest.close,
    open: latest.open,
    prevClose: basePrice,
    change,
    changePct,
    high,
    low,
    volume: latest.volume,
    rangeRatio,
    sparkline: windowBars.map((b) => b.close),
  }
}

interface CacheRecord {
  bars: HistoricalBar[] | null
  meta: BarMeta | null
  summary: SlotQuoteSummary | null
  error: string | null
  fetchedAt: number
  inFlight?: Promise<void>
  listeners: Set<() => void>
}

const barsCache = new Map<string, CacheRecord>()
const CACHE_TTL_MS = 45_000

function cacheKeyFor(slot: OverviewAssetSlot, interval: OverviewInterval, count: number): string {
  return `${slot.barId ?? `${slot.assetClass}:${slot.symbol}`}|${interval}|${count}`
}

async function fetchIntoCache(key: string, slot: OverviewAssetSlot, interval: OverviewInterval, count: number): Promise<void> {
  let rec = barsCache.get(key)
  if (!rec) {
    rec = { bars: null, meta: null, summary: null, error: null, fetchedAt: 0, listeners: new Set() }
    barsCache.set(key, rec)
  }

  if (activeFixtureSeed?.barsBySymbol) {
    const seeded = activeFixtureSeed.barsBySymbol[slot.symbol] ?? activeFixtureSeed.barsBySymbol[slot.key] ?? []
    rec.bars = seeded
    rec.summary = computeSlotSummary(seeded)
    rec.error = seeded.length ? null : 'No seeded bars'
    rec.fetchedAt = Date.now()
    for (const fn of rec.listeners) fn()
    return
  }

  if (rec.inFlight) return rec.inFlight

  const task = (async () => {
    try {
      const res = await barsApi.bars({
        ...(slot.barId ? { barId: slot.barId } : { symbol: slot.symbol, assetClass: slot.assetClass }),
        interval,
        count,
      })
      if (res.results && res.results.length > 0) {
        rec!.bars = res.results
        rec!.meta = res.meta
        rec!.summary = computeSlotSummary(res.results)
        rec!.error = null
      } else {
        rec!.error = res.error ?? 'No K-line bars returned'
      }
    } catch (err) {
      rec!.error = err instanceof Error ? err.message : String(err)
    } finally {
      rec!.fetchedAt = Date.now()
      rec!.inFlight = undefined
      for (const fn of rec!.listeners) fn()
    }
  })()

  rec.inFlight = task
  return task
}

export function useOverviewSlotBars(
  slot: OverviewAssetSlot | null,
  interval: OverviewInterval,
  count = 120,
): CachedBarsEntry {
  const key = slot ? cacheKeyFor(slot, interval, count) : ''
  const [, bump] = useState(0)

  useEffect(() => {
    if (!slot || !key) return
    let rec = barsCache.get(key)
    if (!rec) {
      rec = { bars: null, meta: null, summary: null, error: null, fetchedAt: 0, listeners: new Set() }
      barsCache.set(key, rec)
    }
    const listener = () => bump((n) => n + 1)
    rec.listeners.add(listener)

    if (Date.now() - rec.fetchedAt > CACHE_TTL_MS || (!rec.bars && !rec.error)) {
      void fetchIntoCache(key, slot, interval, count)
    }

    const pollMs = interval === '1d' ? 180_000 : 60_000
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (!activeFixtureSeed) void fetchIntoCache(key, slot, interval, count)
    }, pollMs)

    return () => {
      rec?.listeners.delete(listener)
      clearInterval(timer)
    }
  }, [key, slot, interval, count])

  if (!slot || !key) {
    return { bars: null, meta: null, summary: null, loading: false, error: null }
  }
  const rec = barsCache.get(key)
  const seededImmediate = activeFixtureSeed?.barsBySymbol?.[slot.symbol]
  if (seededImmediate && (!rec || !rec.bars)) {
    return {
      bars: seededImmediate,
      meta: null,
      summary: computeSlotSummary(seededImmediate),
      loading: false,
      error: null,
    }
  }
  return {
    bars: rec?.bars ?? null,
    meta: rec?.meta ?? null,
    summary: rec?.summary ?? null,
    loading: !rec || (rec.fetchedAt === 0 && !rec.bars && !rec.error),
    error: rec?.error ?? null,
  }
}

// ==================== Live 7x24 News Wire & Valuation Strip ====================

export function useLiveMarketNews(limit = 24) {
  const [articles, setArticles] = useState<NewsArticle[]>(() =>
    activeFixtureSeed?.news ? [...activeFixtureSeed.news] : [],
  )
  const [loading, setLoading] = useState(() => !activeFixtureSeed?.news)

  useEffect(() => {
    if (activeFixtureSeed?.news) {
      setArticles([...activeFixtureSeed.news])
      setLoading(false)
      return
    }
    let alive = true
    const pull = async () => {
      try {
        const res = await newsApi.list({ limit })
        if (alive && Array.isArray(res?.items)) {
          setArticles(res.items)
        }
      } catch {
        // ignore transient news fetch errors on overview
      } finally {
        if (alive) setLoading(false)
      }
    }
    void pull()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void pull()
    }, 30_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [limit])

  return { articles, loading }
}

export function useOverviewValuation() {
  const [strip, setStrip] = useState<ValuationStrip | null>(() => activeFixtureSeed?.valuation ?? null)
  useEffect(() => {
    if (activeFixtureSeed && 'valuation' in activeFixtureSeed) {
      setStrip(activeFixtureSeed.valuation ?? null)
      return
    }
    let alive = true
    referenceApi.valuation()
      .then((res) => { if (alive) setStrip(res) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [])
  return strip
}

// ==================== Formatting Helpers ====================

export function formatTerminalPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 10_000) return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  if (abs >= 10) return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (abs >= 1) return value.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
  return value.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })
}

export function formatSignedPct(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return '—'
  const sign = pct > 0 ? '+' : ''
  return `${sign}${pct.toFixed(2)}%`
}

export function formatCompactNewsTime(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000)
  if (diffMin >= 0 && diffMin < 60) return `${Math.max(1, diffMin)}m`
  if (diffMin >= 60 && diffMin < 24 * 60) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
