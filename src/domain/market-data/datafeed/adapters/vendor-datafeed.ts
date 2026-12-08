/**
 * Special-case Datafeed adapter for built-in OpenTypeBB vendors
 * (`yfinance`, `fmp`, `eastmoney`, `twse`, and any configured vendor id).
 *
 * All vendor-specific quirks — unsupported resolutions (e.g. `4h` on yfinance /
 * eastmoney / twse, `1w` on fmp), Yahoo intraday retention windows, Yahoo `^`
 * index fast-path, crypto `-` / FX `=X` symbol matching, and commodity 1D-only
 * restriction — are encapsulated here instead of leaking into central routing.
 */

import { aggregateSymbolSearch, type AssetClass, type MarketSearchDeps } from '../../aggregate-search.js'
import type {
  CommodityClientLike,
  CryptoClientLike,
  CurrencyClientLike,
  EquityClientLike,
} from '../../client/types.js'
import { inspectBarQuality, invalidOhlcFields } from '../../bars/quality.js'
import { formatBarId, type BarCapability } from '../../bars/types.js'
import type {
  Datafeed,
  DatafeedBar,
  DatafeedConfiguration,
  DynamicDatafeedProvider,
  HistoryResult,
  LibrarySymbolInfo,
  PeriodParams,
  ResolutionString,
  ResolveSymbolHint,
  SearchSymbolResultItem,
  SearchSymbolsOpts,
} from '../types.js'
import {
  isDailyOrWeeklyResolution,
  parseBarTimestampMs,
  resolutionToInterval,
} from '../udf.js'

export interface VendorDatafeedDeps {
  marketSearch: MarketSearchDeps
  equityClient: EquityClientLike
  cryptoClient: CryptoClientLike
  currencyClient: CurrencyClientLike
  commodityClient: CommodityClientLike
  vendorProviders: Record<AssetClass, string>
}

interface VendorProfile {
  readonly displayName: string
  readonly barCapability: BarCapability
  readonly supportedResolutions: ResolutionString[]
  readonly timezone: string
  readonly session: string
  readonly pricescale: number
}

const DEFAULT_VENDOR_RESOLUTIONS: ResolutionString[] = ['1', '5', '15', '30', '60', '240', '1D', '1W']

const VENDOR_PROFILES: Readonly<Record<string, VendorProfile>> = {
  yfinance: {
    displayName: 'Yahoo Finance',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
    timezone: 'America/New_York',
    session: '0930-1600',
    pricescale: 100,
  },
  fmp: {
    displayName: 'Financial Modeling Prep',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '240', '1D'],
    timezone: 'America/New_York',
    session: '0930-1600',
    pricescale: 100,
  },
  eastmoney: {
    displayName: 'Eastmoney',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
    timezone: 'Asia/Shanghai',
    session: '0930-1130,1300-1500',
    pricescale: 100,
  },
  twse: {
    displayName: 'TWSE (via Yahoo)',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
    timezone: 'Asia/Taipei',
    session: '0900-1330',
    pricescale: 100,
  },
}

const KNOWN_BUILTIN_VENDORS = ['yfinance', 'fmp', 'eastmoney', 'twse'] as const

function profileFor(provider: string): VendorProfile {
  return VENDOR_PROFILES[provider] ?? {
    displayName: provider,
    barCapability: 'delayed',
    supportedResolutions: [...DEFAULT_VENDOR_RESOLUTIONS],
    timezone: 'Etc/UTC',
    session: '24x7',
    pricescale: 100,
  }
}

export function assetClassToTvType(assetClass: AssetClass | 'unknown', nativeSymbol?: string): string {
  if (assetClass === 'equity' && nativeSymbol?.startsWith('^')) return 'index'
  switch (assetClass) {
    case 'equity': return 'stock'
    case 'crypto': return 'crypto'
    case 'currency': return 'forex'
    case 'commodity': return 'commodity'
    default: return 'stock'
  }
}

function sessionForAssetClass(assetClass: AssetClass, fallbackSession: string): string {
  if (assetClass === 'crypto' || assetClass === 'currency') return '24x7'
  return fallbackSession
}

function pricescaleForAssetClass(assetClass: AssetClass, fallback: number): number {
  if (assetClass === 'currency') return 10000
  if (assetClass === 'crypto') return 10000
  return fallback
}

function matchesVendorCatalogHit(
  sourceId: string,
  nativeSymbol: string,
  hit: { symbol?: string; id?: string; assetClass: AssetClass; sourceId?: string },
  vendorProviders: Record<AssetClass, string>,
): boolean {
  if ((hit.sourceId ?? vendorProviders[hit.assetClass]) !== sourceId) return false
  const hitSymbol = String(hit.symbol ?? hit.id ?? '')
  if (hitSymbol === nativeSymbol) return true
  if (sourceId !== 'yfinance') return false
  // Yahoo crypto search strips '-' (BTC-USD -> BTCUSD), while historical accepts both.
  if (hit.assetClass === 'crypto' && nativeSymbol.includes('-')) {
    return hitSymbol.toUpperCase() === nativeSymbol.replace(/-/g, '').toUpperCase()
  }
  // Yahoo currency search strips '=X' and expands 3-letter USD-base pairs (JPY=X -> USDJPY).
  if (hit.assetClass === 'currency' && /=X$/i.test(nativeSymbol)) {
    const normalizedFx = nativeSymbol.toUpperCase().replace(/=X$/, '').replace(/^([A-Z]{3})$/, 'USD$1')
    return hitSymbol.toUpperCase() === normalizedFx
  }
  return false
}

function isFullBar(d: Record<string, unknown>): boolean {
  return invalidOhlcFields(d).length === 0
}

function buildVendorSymbolInfo(
  provider: string,
  nativeSymbol: string,
  assetClass: AssetClass,
  description?: string,
): LibrarySymbolInfo {
  const profile = profileFor(provider)
  const supported = assetClass === 'commodity'
    ? (['1D'] as ResolutionString[])
    : [...profile.supportedResolutions]
  return {
    name: nativeSymbol,
    ticker: formatBarId(provider, nativeSymbol),
    full_name: formatBarId(provider, nativeSymbol),
    description: description || nativeSymbol,
    type: assetClassToTvType(assetClass, nativeSymbol),
    exchange: provider,
    listed_exchange: provider,
    timezone: assetClass === 'crypto' || assetClass === 'currency' ? 'Etc/UTC' : profile.timezone,
    session: sessionForAssetClass(assetClass, profile.session),
    minmov: 1,
    pricescale: pricescaleForAssetClass(assetClass, profile.pricescale),
    has_intraday: supported.some((r) => !isDailyOrWeeklyResolution(r)),
    has_daily: supported.includes('1D'),
    has_weekly_and_monthly: supported.includes('1W'),
    supported_resolutions: supported,
    data_status: 'delayed_streaming',
    sourceId: provider,
    nativeSymbol,
    assetClass,
    barCapability: profile.barCapability,
    sourceKind: 'vendor',
  }
}

export function createVendorDatafeed(provider: string, deps: VendorDatafeedDeps): Datafeed {
  const profile = profileFor(provider)

  async function resolveAssetClassForSymbol(
    nativeSymbol: string,
    hint?: ResolveSymbolHint,
  ): Promise<{ assetClass: AssetClass; description?: string }> {
    if (hint?.assetClass) {
      return { assetClass: hint.assetClass }
    }
    // Fast-path Yahoo index syntax (e.g. ^N225, ^GSPC) directly to equity
    // without needing a catalog round-trip.
    if (provider === 'yfinance' && nativeSymbol.startsWith('^') && nativeSymbol.length > 1) {
      return { assetClass: 'equity' }
    }
    // Search providers sometimes accept the base symbol but not their own
    // normalized pair/secid (BTCUSD -> BTC, 1.600519 -> 600519, JPY=X -> JPY).
    // Broaden only the lookup query; the returned identity must still match exactly.
    const queries = [...new Set([
      nativeSymbol,
      ...nativeSymbol.split(/[.\/=-]/).filter((part) => part.length >= 3),
      ...(/^[A-Z0-9]{6,}$/.test(nativeSymbol) ? [nativeSymbol.slice(0, -3)] : []),
    ])].slice(0, 4)
    const matches = (
      await Promise.all(queries.map((query) => aggregateSymbolSearch(deps.marketSearch, query, 100)))
    ).flat()
    const matchedHits = matches.filter((hit) =>
      matchesVendorCatalogHit(provider, nativeSymbol, hit, deps.vendorProviders),
    )
    const classes = new Set(matchedHits.map((hit) => hit.assetClass))
    if (classes.size !== 1) {
      throw new Error(
        `Cannot uniquely resolve asset class for "${formatBarId(provider, nativeSymbol)}". ` +
        `Use market search-bars for an exact barId, or pass --asset-class (equity|crypto|currency|commodity) / assetClass explicitly.`,
      )
    }
    const assetClass = [...classes][0]!
    const description = matchedHits.find((h) => h.name)?.name ?? undefined
    return { assetClass, description }
  }

  return {
    id: provider,
    kind: 'vendor',
    displayName: profile.displayName,
    barCapability: profile.barCapability,

    async getConfig(): Promise<DatafeedConfiguration> {
      return {
        supported_resolutions: [...profile.supportedResolutions],
        supports_search: true,
        supports_group_request: false,
        supports_marks: false,
        supports_timescale_marks: false,
        supports_time: true,
        supports_quotes: false,
        supports_depth: false,
        exchanges: [{ value: provider, name: profile.displayName, desc: `${profile.displayName} (vendor)` }],
      }
    },

    async searchSymbols(userInput: string, opts?: SearchSymbolsOpts): Promise<SearchSymbolResultItem[]> {
      const limit = opts?.limit ?? 20
      const all = await aggregateSymbolSearch(deps.marketSearch, userInput, limit)
      const items: SearchSymbolResultItem[] = []
      for (const hit of all) {
        const hitProvider = hit.sourceId ?? deps.vendorProviders[hit.assetClass]
        if (hitProvider !== provider) continue
        const symbol = String(hit.symbol ?? hit.id ?? '').trim()
        if (!symbol) continue
        const tvType = assetClassToTvType(hit.assetClass, symbol)
        if (opts?.symbolType && opts.symbolType !== tvType && opts.symbolType !== hit.assetClass) continue
        items.push({
          symbol,
          full_name: formatBarId(provider, symbol),
          description: hit.name?.trim() || symbol,
          exchange: provider,
          ticker: formatBarId(provider, symbol),
          type: tvType,
          assetClass: hit.assetClass,
          barCapability: profile.barCapability,
          sourceKind: 'vendor',
        })
      }
      return items.slice(0, limit)
    },

    async resolveSymbol(nativeSymbol: string, hint?: ResolveSymbolHint): Promise<LibrarySymbolInfo> {
      const { assetClass, description } = await resolveAssetClassForSymbol(nativeSymbol, hint)
      return buildVendorSymbolInfo(provider, nativeSymbol, assetClass, description)
    },

    async getBars(
      symbolInfo: LibrarySymbolInfo,
      resolution: ResolutionString,
      periodParams: PeriodParams,
    ): Promise<HistoryResult> {
      const interval = resolutionToInterval(resolution)
      const assetClass = (symbolInfo.assetClass && symbolInfo.assetClass !== 'unknown')
        ? symbolInfo.assetClass
        : 'equity'
      const symbol = symbolInfo.nativeSymbol

      if (interval === '4h' && ['yfinance', 'eastmoney', 'twse'].includes(provider)) {
        throw new Error(`${provider} does not supply 4h bars; request 1h and aggregate locally, or choose a source supporting 4h`)
      }
      if (provider === 'fmp' && interval === '1w') {
        throw new Error('fmp does not supply 1w bars; request 1d and aggregate locally')
      }
      if (assetClass === 'commodity' && interval !== '1d') {
        throw new Error('Commodity vendor bars support only 1d; choose an explicit broker source for other intervals')
      }

      let start_date = periodParams.explicitStartDate
        ?? new Date(periodParams.from * 1000).toISOString().slice(0, 10)
      const end_date = periodParams.explicitEndDate
        ?? (!periodParams.firstDataRequest && Number.isFinite(periodParams.to) && periodParams.to > 0
          ? new Date(periodParams.to * 1000).toISOString().slice(0, 10)
          : undefined)

      // Yahoo intraday retention is measured from now, not the requested anchor.
      // Only inferred windows may shrink; explicit dates must remain truthful.
      if (['yfinance', 'twse'].includes(provider) && ['1m', '5m', '15m', '30m', '1h'].includes(interval)) {
        const retention = interval === '1m' ? 7 : interval === '1h' ? 729 : 59
        const earliest = new Date(Date.now() - retention * 86400000).toISOString().slice(0, 10)
        if (!periodParams.explicitStartDate && start_date < earliest) start_date = earliest
        if (
          (periodParams.explicitStartDate && periodParams.explicitStartDate < earliest) ||
          (end_date && end_date < earliest)
        ) {
          throw new Error(`yfinance ${interval} history is limited to recent ${retention} days; choose a later window, daily bars, or another source`)
        }
      }

      const params = (extra?: Record<string, unknown>) => ({
        symbol,
        start_date,
        provider,
        ...(end_date ? { end_date } : {}),
        ...extra,
      })

      let raw: Array<Record<string, unknown>>
      switch (assetClass) {
        case 'equity':
          raw = await deps.equityClient.getHistorical(params({ interval }))
          break
        case 'crypto':
          raw = await deps.cryptoClient.getHistorical(params({ interval }))
          break
        case 'currency':
          raw = await deps.currencyClient.getHistorical(params({ interval }))
          break
        case 'commodity':
          raw = await deps.commodityClient.getSpotPrices(params())
          break
      }

      const boundedRaw = raw.filter((row) => {
        const rowDate = String(row.date ?? '')
        if (periodParams.explicitStartDate && rowDate.slice(0, 10) < periodParams.explicitStartDate) return false
        if (periodParams.explicitEndDate && rowDate.slice(0, 10) > periodParams.explicitEndDate) return false
        if (!periodParams.explicitStartDate && !periodParams.explicitEndDate && !periodParams.firstDataRequest && Number.isFinite(periodParams.from) && Number.isFinite(periodParams.to)) {
          const ts = parseBarTimestampMs(rowDate)
          if (Number.isFinite(ts)) {
            if (ts < periodParams.from * 1000) return false
            if (ts > periodParams.to * 1000 + (isDailyOrWeeklyResolution(resolution) ? 86_399_999 : 0)) return false
          }
        }
        return true
      })

      const quality = inspectBarQuality(boundedRaw)
      const bars: DatafeedBar[] = boundedRaw
        .filter(isFullBar)
        .map((row) => {
          const rawDate = String(row.date)
          const time = parseBarTimestampMs(rawDate)
          return {
            time: Number.isFinite(time) ? time : 0,
            date: rawDate,
            open: Number(row.open),
            high: Number(row.high),
            low: Number(row.low),
            close: Number(row.close),
            volume: row.volume === '' || row.volume == null ? null : Number(row.volume),
          }
        })
        .sort((a, b) => (a.date && b.date ? a.date.localeCompare(b.date) : a.time - b.time))

      const out = periodParams.countBack != null && bars.length > periodParams.countBack
        ? bars.slice(-periodParams.countBack)
        : bars

      return {
        bars: out,
        noData: out.length === 0,
        quality,
      }
    },
  }
}

/**
 * Dynamic provider exposing all built-in OpenTypeBB vendors as individual
 * `Datafeed`s while fanning federated search through a single
 * `aggregateSymbolSearch` call (preserving live `extraVendors` toggles).
 */
export function createVendorDatafeedProvider(deps: VendorDatafeedDeps): DynamicDatafeedProvider {
  const cache = new Map<string, Datafeed>()

  function getOrCreate(providerId: string): Datafeed {
    let feed = cache.get(providerId)
    if (!feed) {
      feed = createVendorDatafeed(providerId, deps)
      cache.set(providerId, feed)
    }
    return feed
  }

  function knownIds(): string[] {
    return [...new Set([
      ...KNOWN_BUILTIN_VENDORS,
      ...Object.values(deps.vendorProviders),
    ])]
  }

  return {
    id: 'builtin-vendors',

    async listFeeds(): Promise<Datafeed[]> {
      return knownIds().map(getOrCreate)
    },

    async getFeed(sourceId: string): Promise<Datafeed | undefined> {
      if (knownIds().includes(sourceId)) {
        return getOrCreate(sourceId)
      }
      return undefined
    },

    async searchAll(userInput: string, opts?: SearchSymbolsOpts): Promise<SearchSymbolResultItem[]> {
      const limit = opts?.limit ?? 20
      const results = await aggregateSymbolSearch(deps.marketSearch, userInput, limit)
      const items: SearchSymbolResultItem[] = []
      for (const hit of results) {
        const provider = hit.sourceId ?? deps.vendorProviders[hit.assetClass]
        const symbol = String(hit.symbol ?? hit.id ?? '').trim()
        if (!symbol) continue
        const tvType = assetClassToTvType(hit.assetClass, symbol)
        if (opts?.symbolType && opts.symbolType !== tvType && opts.symbolType !== hit.assetClass) continue
        const profile = profileFor(provider)
        items.push({
          symbol,
          full_name: formatBarId(provider, symbol),
          description: hit.name?.trim() || symbol,
          exchange: provider,
          ticker: formatBarId(provider, symbol),
          type: tvType,
          assetClass: hit.assetClass,
          barCapability: profile.barCapability,
          sourceKind: 'vendor',
        })
      }
      return items
    },
  }
}
