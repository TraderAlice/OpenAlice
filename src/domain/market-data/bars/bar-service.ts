/**
 * Federated bar layer — thin backwards-compatible facade over `DatafeedRegistry`.
 *
 * All K-line data fetching, symbol resolution, provider capability quirks, and
 * dynamic registration live in `src/domain/market-data/datafeed/`. This module
 * preserves the existing `BarService` contract (`searchBarSources`, `getBars`,
 * `MAX_BARS` ceiling, `BarMeta` quality & freshness projection) for existing
 * `/api/bars/*` routes and Agent tools (`getMarketBars`, `calculateQuant`,
 * `calculateIndicator`, `snapshot`, `simulate`).
 */

import { describeBarFreshness } from './freshness.js'
import {
  createDatafeedRegistry,
  createUtaDatafeedProvider,
  formatBarDate,
  intervalToResolution,
  type DatafeedRegistry,
  type DatafeedRegistryOptions,
  type PeriodParams,
  type SearchSymbolResultItem,
} from '../datafeed/index.js'
import type {
  BarMeta,
  BarService,
  BarServiceDeps,
  BarSourceCandidate,
  GetBarsOpts,
  OhlcvBar,
} from './types.js'
import { formatBarId, parseBarId } from './types.js'

/** Hard ceiling on bars returned by any single fetch (explosion guard). */
const MAX_BARS = 5000

// ---- window heuristics (legacy behavior-preserving) ----

function getCalendarDays(interval: string): number {
  const match = interval.match(/^(\d+)([dwhm])$/)
  if (!match) return 365
  const n = parseInt(match[1], 10)
  switch (match[2]) {
    case 'd': return n * 730
    case 'w': return n * 1825
    case 'h': return n * 90
    case 'm': return n * 30
    default: return 365
  }
}

/** Approximate calendar days per bar — used to size a count-bounded window. */
function perBarDays(interval: string): number {
  const match = interval.match(/^(\d+)([dwhm])$/)
  if (!match) return 1.6
  const n = parseInt(match[1], 10)
  switch (match[2]) {
    case 'd': return n * 1.6
    case 'w': return n * 7.5
    case 'h': return n * 0.2
    case 'm': return n * 0.05
    default: return 1.6
  }
}

function startDateFor(opts: GetBarsOpts): string {
  if (opts.start) return opts.start
  const anchor = opts.asOf ?? opts.end
  const end = anchor ? new Date(anchor) : new Date()
  const days = opts.count != null
    ? Math.max(7, Math.ceil(opts.count * perBarDays(opts.interval)) + 5)
    : getCalendarDays(opts.interval)
  const start = new Date(end)
  start.setDate(start.getDate() - days)
  return start.toISOString().slice(0, 10)
}

function buildMeta(symbol: string, bars: OhlcvBar[], extra: Partial<BarMeta>): BarMeta {
  return {
    symbol,
    from: bars.length > 0 ? bars[0].date : '',
    to: bars.length > 0 ? bars[bars.length - 1].date : '',
    bars: bars.length,
    ...extra,
  }
}

/** Trading-day gap between two YYYY-MM-DD dates (Mon–Fri; holidays ignored, so
 *  a holiday inflates the gap by ≤1 — acceptable for a staleness signal). */
function tradingDaysBetween(fromISO: string, toISO: string): number {
  const a = new Date(`${fromISO}T00:00:00Z`)
  const b = new Date(`${toISO}T00:00:00Z`)
  if (!(b.getTime() > a.getTime())) return 0
  let days = 0
  const d = new Date(a)
  while (d.getTime() < b.getTime()) {
    d.setUTCDate(d.getUTCDate() + 1)
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) days++
  }
  return days
}

function computeFreshness(
  lastBarDate: string,
  opts: GetBarsOpts,
  now: () => Date,
  earliest: string,
  capability?: string,
): Pick<BarMeta, 'asOf' | 'isLatestActual' | 'staleTradingDays' | 'freshness'> {
  const observed = now()
  const freshness = describeBarFreshness(lastBarDate, Boolean(opts.end || opts.asOf), observed, { earliest, capability })
  if (!lastBarDate) return { freshness }
  const anchor = (opts.end ?? opts.asOf ?? observed.toISOString().slice(0, 10)).slice(0, 10)
  const gap = tradingDaysBetween(lastBarDate.slice(0, 10), anchor)
  return { asOf: anchor, isLatestActual: gap === 0, staleTradingDays: gap, freshness }
}

/** Sort ascending, cap to MAX_BARS (keep most-recent), then truncate to `count`. */
function finalize(data: OhlcvBar[], count?: number): OhlcvBar[] {
  data.sort((a, b) => a.date.localeCompare(b.date))
  let out = data
  if (out.length > MAX_BARS) {
    console.warn(`[bar-service] result ${out.length} bars exceeds MAX_BARS=${MAX_BARS}; keeping most recent`)
    out = out.slice(-MAX_BARS)
  }
  if (count != null && out.length > count) out = out.slice(-count)
  return out
}

function toBarSourceCandidate(item: SearchSymbolResultItem): BarSourceCandidate {
  const source = item.sourceKind ?? 'vendor'
  const sourceId = item.exchange
  const symbol = item.symbol
  const cap = item.barCapability
  const hasDistinctName = item.description && item.description !== symbol && source !== 'uta'
  const base = hasDistinctName
    ? `${symbol} · ${item.description} (${sourceId})`
    : `${symbol} (${sourceId})`
  return {
    barId: item.full_name,
    source,
    sourceId,
    symbol,
    ...(hasDistinctName ? { name: item.description } : {}),
    assetClass: item.assetClass ?? 'unknown',
    label: cap ? `${base} · ${cap}` : base,
    ...(cap ? { barCapability: cap } : {}),
  }
}

export function buildDefaultDatafeedRegistry(
  deps: Pick<BarServiceDeps, 'utaManager' | 'vendorProviders'> & Pick<DatafeedRegistryOptions, 'bindingSearch'>,
): DatafeedRegistry {
  const registry = createDatafeedRegistry({
    defaultSources: deps.vendorProviders,
    ...(deps.bindingSearch ? { bindingSearch: deps.bindingSearch } : {}),
  })
  if (deps.utaManager) {
    registry.registerDynamicProvider(createUtaDatafeedProvider(deps.utaManager))
  }
  return registry
}

export function createBarService(deps: BarServiceDeps): BarService {
  const registry = deps.datafeedRegistry ?? buildDefaultDatafeedRegistry(deps)

  return {
    async searchBarSources(query, opts) {
      const items = await registry.searchSymbols(query, {
        ...(opts?.limit != null ? { limit: opts.limit } : {}),
      })
      return items.map(toBarSourceCandidate)
    },

    async getBars(ref, opts) {
      const resolution = intervalToResolution(opts.interval)
      if (ref.assetClass != null && !['equity', 'crypto', 'currency', 'commodity'].includes(ref.assetClass)) {
        throw new Error(`Unsupported asset class: ${ref.assetClass}`)
      }
      if (opts.count != null && (!Number.isInteger(opts.count) || opts.count < 1 || opts.count > MAX_BARS)) {
        throw new Error(`count must be an integer between 1 and ${MAX_BARS}`)
      }
      for (const key of ['start', 'end', 'asOf'] as const) {
        const value = opts[key]
        if (
          value != null &&
          (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)
        ) {
          throw new Error(`${key} must be a valid YYYY-MM-DD date`)
        }
      }
      if (opts.end && opts.asOf && opts.end !== opts.asOf) throw new Error('end and asOf must agree')
      const endDate = opts.end ?? opts.asOf
      if (opts.start && endDate && opts.start > endDate) throw new Error('start must not follow end')

      let targetBarId: string
      let assetClassHint = ref.assetClass
      let resolvedViaBinding = false
      if ('symbol' in ref) {
        const bound = deps.resolveBinding?.(ref.assetClass, ref.symbol) ?? null
        if (bound) {
          targetBarId = formatBarId(bound.sourceId, bound.nativeSymbol)
          resolvedViaBinding = true
        } else {
          const provider = deps.vendorProviders[ref.assetClass]
          targetBarId = formatBarId(provider, ref.symbol)
        }
      } else {
        const parsed = parseBarId(ref.barId)
        if (!parsed) throw new Error(`Invalid barId "${ref.barId}" (expected "sourceId|nativeSymbol")`)
        targetBarId = ref.barId
      }

      const symbolInfo = await registry.resolveSymbol(targetBarId, assetClassHint ? { assetClass: assetClassHint } : undefined)
      const isUta = symbolInfo.sourceKind === 'uta'

      const computedStart = isUta
        ? (opts.start ?? (opts.count != null ? startDateFor(opts) : undefined))
        : startDateFor(opts)
      const fromSec = computedStart ? Math.floor(Date.parse(`${computedStart}T00:00:00.000Z`) / 1000) : 0
      const toSec = endDate
        ? Math.floor(Date.parse(`${endDate}T23:59:59.999Z`) / 1000)
        : Math.floor(Date.now() / 1000)

      const periodParams: PeriodParams = {
        from: fromSec,
        to: toSec,
        ...(opts.count != null ? { countBack: opts.count } : {}),
        firstDataRequest: !endDate,
        ...(opts.start ? { explicitStartDate: opts.start } : {}),
        ...(endDate ? { explicitEndDate: endDate } : {}),
      }

      const { result } = await registry.getBars(symbolInfo, resolution, periodParams)
      const shaped: OhlcvBar[] = result.bars
        .map((bar) => ({
          date: formatBarDate(bar, resolution),
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume ?? null,
        }))
        .filter((bar) => {
          const day = bar.date.slice(0, 10)
          if (opts.start && day < opts.start) return false
          if (endDate && day > endDate) return false
          return true
        })
      const filtered = finalize(shaped, opts.count)
      const cap = symbolInfo.barCapability

      return {
        bars: filtered,
        meta: buildMeta(symbolInfo.nativeSymbol, filtered, {
          ...(result.quality ? { quality: result.quality } : {}),
          interval: opts.interval,
          limit: MAX_BARS,
          truncatedRows: Math.max(0, shaped.length - MAX_BARS),
          source: symbolInfo.sourceKind ?? 'vendor',
          sourceId: symbolInfo.sourceId,
          barId: symbolInfo.full_name,
          ...(symbolInfo.sourceKind !== 'uta' ? { provider: symbolInfo.sourceId } : {}),
          ...(cap ? { barCapability: cap } : {}),
          ...(resolvedViaBinding ? { bound: true } : {}),
          ...computeFreshness(
            filtered[filtered.length - 1]?.date ?? '',
            opts,
            () => new Date(),
            filtered[0]?.date ?? '',
            cap,
          ),
        }),
      }
    },
  }
}
