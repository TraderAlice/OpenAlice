/**
 * Federated TradingView-native Datafeed Registry.
 *
 * Owns:
 *  - Dynamic registration (`register(feed, { override })` / `unregister(id)`)
 *    so future external UDF HTTP services or hot-editable scraper scripts can
 *    plug in or override built-in vendors without touching core routing.
 *  - Dynamic providers (`registerDynamicProvider`) for live runtime feeds
 *    such as built-in OpenTypeBB vendors and connected UTA broker accounts.
 *  - Federated TradingView Datafeed API (`getConfig`, `searchSymbols`,
 *    `resolveSymbol`, `getBars`, `getQuotes`) using `sourceId|nativeSymbol`
 *    cross-source identity.
 */

import type { AssetClass } from '../aggregate-search.js'
import {
  formatBarId,
  isDerivativeBarId,
  parseBarId,
  type BarCapability,
} from '../bars/types.js'
import type {
  Datafeed,
  DatafeedConfiguration,
  DatafeedHealth,
  DatafeedHealthError,
  DatafeedRegistry,
  DatafeedScanPreset,
  DatafeedScanRequest,
  DatafeedScanResult,
  DatafeedScanRow,
  DatafeedScanSortBy,
  DatafeedSourceDescriptor,
  DynamicDatafeedProvider,
  ExchangeDescriptor,
  FederatedSearchOpts,
  GetOptionChainOpts,
  HistoryResult,
  LibrarySymbolInfo,
  OptionChainSnapshot,
  PeriodParams,
  QuoteData,
  ResolutionString,
  ResolveSymbolHint,
  SearchSymbolResultItem,
} from './types.js'
import { SUPPORTED_RESOLUTIONS } from './udf.js'

export interface DatafeedRegistryOptions {
  /** Default sourceId per asset class when resolving bare symbols without `sourceId|`. */
  defaultSources?: Partial<Record<AssetClass, string>>
  /** Optional provider returning matching Project-level bound assets to merge into federated search. */
  bindingSearch?: (query: string) => SearchSymbolResultItem[]
}

const UNKNOWN_HEALTH: DatafeedHealth = { status: 'unknown', consecutiveFailures: 0 }
const SCAN_CACHE_TTL_MS = 45_000

function getScanSortValue(row: DatafeedScanRow, sortBy: DatafeedScanSortBy): number | null {
  switch (sortBy) {
    case 'change_pct':
      return row.changePct
    case 'dollar_volume':
      return row.dollarVolume
    case 'volume':
      return row.volume
    case 'relative_volume':
      return row.relativeVolume
    case 'market_cap':
      return row.marketCap ?? null
    case 'price':
      return row.price
  }
}

interface DiagnosticLike {
  readonly method?: string
  readonly stderr?: string
  readonly exitCode?: number | null
  readonly timedOut?: boolean
  readonly durationMs?: number
}

function extractHealthError(
  err: unknown,
  fallbackMethod: string,
  context: { symbol?: string; resolution?: string } = {},
): { error: DatafeedHealthError; durationMs?: number } {
  const message = err instanceof Error ? err.message : String(err)
  const diag = err && typeof err === 'object' && 'diagnostic' in err
    ? (err as { diagnostic?: DiagnosticLike }).diagnostic
    : undefined
  return {
    error: {
      method: diag?.method ?? fallbackMethod,
      ...(context.symbol ? { symbol: context.symbol } : {}),
      ...(context.resolution ? { resolution: context.resolution } : {}),
      message,
      ...(diag?.stderr !== undefined ? { stderr: diag.stderr } : {}),
      ...(diag?.exitCode !== undefined ? { exitCode: diag.exitCode } : {}),
      ...(diag?.timedOut !== undefined ? { timedOut: diag.timedOut } : {}),
      at: new Date().toISOString(),
    },
    ...(diag?.durationMs !== undefined ? { durationMs: diag.durationMs } : {}),
  }
}

const FRESHNESS_RANK: Record<BarCapability, number> = {
  realtime: 0,
  iex: 1,
  subscription: 2,
  delayed: 3,
  free: 4,
}

function candidateRelevance(query: string, item: SearchSymbolResultItem): number {
  const q = query.trim().toLowerCase()
  const symbol = item.symbol.toLowerCase()
  const desc = item.description.toLowerCase()
  if (symbol === q || desc === q) return 4
  if (symbol.startsWith(q)) return 3
  if (desc.startsWith(q)) return 2
  if (symbol.includes(q) || desc.includes(q)) return 1
  return 0
}

function normalizeSearchItem(feed: Pick<Datafeed, 'id' | 'kind' | 'barCapability'>, item: SearchSymbolResultItem): SearchSymbolResultItem {
  const fullName = item.full_name.includes('|') ? item.full_name : formatBarId(feed.id, item.symbol)
  return {
    ...item,
    full_name: fullName,
    ticker: item.ticker || fullName,
    exchange: item.exchange || feed.id,
    barCapability: item.barCapability ?? feed.barCapability,
    sourceKind: item.sourceKind ?? feed.kind,
  }
}

export function createDatafeedRegistry(options: DatafeedRegistryOptions = {}): DatafeedRegistry {
  const staticFeeds = new Map<string, { feed: Datafeed; override: boolean }>()
  const dynamicProviders: DynamicDatafeedProvider[] = []
  const healthBySource = new Map<string, DatafeedHealth>()
  const scanCache = new Map<string, { expiresAt: number; result: DatafeedScanResult }>()

  function invalidateScanCacheForSource(sourceId: string): void {
    const prefix = `${sourceId}|`
    for (const key of scanCache.keys()) {
      if (key.startsWith(prefix)) scanCache.delete(key)
    }
  }

  function getHealth(sourceId: string): DatafeedHealth {
    return healthBySource.get(sourceId) ?? UNKNOWN_HEALTH
  }

  function recordHealthOk(sourceId: string, durationMs: number): void {
    const prev = healthBySource.get(sourceId)
    healthBySource.set(sourceId, {
      status: 'healthy',
      consecutiveFailures: 0,
      lastOkAt: new Date().toISOString(),
      ...(prev?.lastErrorAt ? { lastErrorAt: prev.lastErrorAt } : {}),
      lastDurationMs: durationMs,
    })
  }

  function recordHealthError(sourceId: string, error: DatafeedHealthError, durationMs?: number): void {
    const prev = healthBySource.get(sourceId)
    healthBySource.set(sourceId, {
      status: 'broken',
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      ...(prev?.lastOkAt ? { lastOkAt: prev.lastOkAt } : {}),
      lastErrorAt: error.at,
      ...(durationMs !== undefined ? { lastDurationMs: durationMs } : {}),
      lastError: error,
    })
  }

  function clearHealth(sourceId: string): void {
    healthBySource.delete(sourceId)
  }

  async function allActiveFeeds(): Promise<Array<{ feed: Datafeed; override: boolean }>> {
    const byId = new Map<string, { feed: Datafeed; override: boolean }>()
    // 1. Dynamic providers form the baseline layer.
    const dynamicLists = await Promise.allSettled(dynamicProviders.map((p) => p.listFeeds()))
    for (const res of dynamicLists) {
      if (res.status !== 'fulfilled') continue
      for (const feed of res.value) {
        if (!byId.has(feed.id)) byId.set(feed.id, { feed, override: false })
      }
    }
    // 2. Registered feeds add new sources or override matching baseline ids.
    for (const [id, entry] of staticFeeds) {
      if (entry.override || !byId.has(id)) {
        byId.set(id, entry)
      }
    }
    return [...byId.values()]
  }

  async function resolveFeed(sourceId: string): Promise<Datafeed | undefined> {
    const registered = staticFeeds.get(sourceId)
    if (registered?.override) return registered.feed
    for (const provider of dynamicProviders) {
      const dynamic = await provider.getFeed(sourceId)
      if (dynamic) return dynamic
    }
    return registered?.feed
  }

  async function listSources(): Promise<DatafeedSourceDescriptor[]> {
    const active = await allActiveFeeds()
    const descriptors = await Promise.all(
      active.map(async ({ feed, override }): Promise<DatafeedSourceDescriptor> => {
        const cfg = await feed.getConfig().catch((): DatafeedConfiguration => ({
          supported_resolutions: [...SUPPORTED_RESOLUTIONS],
          supports_search: true,
        }))
        return {
          id: feed.id,
          kind: feed.kind,
          displayName: feed.displayName ?? feed.id,
          override,
          ...(feed.barCapability ? { barCapability: feed.barCapability } : {}),
          supported_resolutions: cfg.supported_resolutions,
          supports_search: cfg.supports_search,
          supports_quotes: Boolean(cfg.supports_quotes ?? feed.getQuotes),
          supports_marks: Boolean(cfg.supports_marks ?? feed.getMarks),
          supports_depth: Boolean(cfg.supports_depth ?? feed.getDepth),
          supports_options: Boolean(cfg.supports_options),
          supports_scanner: Boolean(cfg.supports_scanner ?? feed.scan),
          ...(cfg.scanner_presets && cfg.scanner_presets.length > 0
            ? { scanner_presets: [...cfg.scanner_presets] }
            : {}),
          health: getHealth(feed.id),
        }
      }),
    )
    return descriptors.sort((a, b) => a.id.localeCompare(b.id))
  }

  async function getConfig(): Promise<DatafeedConfiguration> {
    const sources = await listSources()
    const resolutionSet = new Set<ResolutionString>()
    const exchanges: ExchangeDescriptor[] = []
    let supportsQuotes = false
    let supportsMarks = false
    let supportsDepth = false
    let supportsOptions = false
    let supportsScanner = false
    const scannerPresetSet = new Set<string>()

    for (const src of sources) {
      for (const r of src.supported_resolutions) resolutionSet.add(r)
      exchanges.push({
        value: src.id,
        name: src.displayName,
        desc: `${src.displayName} (${src.kind})`,
      })
      if (src.supports_quotes) supportsQuotes = true
      if (src.supports_marks) supportsMarks = true
      if (src.supports_depth) supportsDepth = true
      if (src.supports_options) supportsOptions = true
      if (src.supports_scanner) supportsScanner = true
      for (const p of src.scanner_presets ?? []) scannerPresetSet.add(p)
    }

    const orderedResolutions = SUPPORTED_RESOLUTIONS.filter((r) => resolutionSet.has(r))
    return {
      supported_resolutions: orderedResolutions.length > 0 ? orderedResolutions : [...SUPPORTED_RESOLUTIONS],
      supports_search: true,
      supports_group_request: false,
      supports_marks: supportsMarks,
      supports_timescale_marks: false,
      supports_time: true,
      supports_quotes: supportsQuotes,
      supports_depth: supportsDepth,
      supports_options: supportsOptions,
      supports_scanner: supportsScanner,
      ...(scannerPresetSet.size > 0 ? { scanner_presets: [...scannerPresetSet] } : {}),
      exchanges,
      symbols_types: [
        { name: 'All types', value: '' },
        { name: 'Stock', value: 'stock' },
        { name: 'Option', value: 'option' },
        { name: 'Crypto', value: 'crypto' },
        { name: 'Forex', value: 'forex' },
        { name: 'Commodity', value: 'commodity' },
        { name: 'Futures', value: 'futures' },
        { name: 'Index', value: 'index' },
      ],
    }
  }

  async function searchSymbols(query: string, opts: FederatedSearchOpts = {}): Promise<SearchSymbolResultItem[]> {
    const q = query.trim()
    if (!q) return []
    const requestedLimit = opts.limit ?? 20
    const limit = Math.max(1, Math.min(100, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 20))
    const searchOpts = { ...(opts.type ? { symbolType: opts.type } : {}), limit }

    const collectBoundHits = (exchangeFilter?: string): SearchSymbolResultItem[] => {
      if (!options.bindingSearch) return []
      try {
        const raw = options.bindingSearch(q)
        return raw.filter((item) => {
          if (exchangeFilter && item.exchange !== exchangeFilter) return false
          if (opts.type && item.type !== opts.type) return false
          return true
        })
      } catch {
        return []
      }
    }

    // Scoped search targeting a single Datafeed (`exchange` === `sourceId`).
    if (opts.exchange) {
      const feed = await resolveFeed(opts.exchange)
      const boundHits = collectBoundHits(opts.exchange)
      if (!feed) return boundHits.slice(0, limit)
      const hits = await feed.searchSymbols(q, searchOpts)
      const out: SearchSymbolResultItem[] = []
      const seen = new Set<string>()
      for (const item of [...boundHits, ...hits.map((h) => normalizeSearchItem(feed, h))]) {
        if (!item.symbol.trim() || !item.full_name.trim() || seen.has(item.full_name)) continue
        seen.add(item.full_name)
        out.push(item)
      }
      return out.slice(0, limit)
    }

    const overriddenIds = new Set<string>()
    for (const [id, entry] of staticFeeds) {
      if (entry.override) overriddenIds.add(id)
    }

    const tasks: Array<Promise<SearchSymbolResultItem[]>> = [
      Promise.resolve(collectBoundHits()),
    ]

    // Dynamic providers (using bulk searchAll when provided to avoid N redundant fanouts).
    for (const provider of dynamicProviders) {
      if (provider.searchAll) {
        tasks.push(
          provider.searchAll(q, searchOpts).then((items) =>
            items.filter((item) => !overriddenIds.has(item.exchange)),
          ),
        )
      } else {
        tasks.push(
          provider.listFeeds().then(async (feeds) => {
            const perFeed = await Promise.allSettled(
              feeds
                .filter((feed) => !overriddenIds.has(feed.id))
                .map((feed) =>
                  feed.searchSymbols(q, searchOpts).then((items) =>
                    items.map((item) => normalizeSearchItem(feed, item)),
                  ),
                ),
            )
            return perFeed.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
          }),
        )
      }
    }

    // Registered custom / override feeds.
    for (const { feed } of staticFeeds.values()) {
      tasks.push(
        feed.searchSymbols(q, searchOpts).then((items) =>
          items.map((item) => normalizeSearchItem(feed, item)),
        ),
      )
    }

    const settled = await Promise.allSettled(tasks)
    const out: SearchSymbolResultItem[] = []
    const seen = new Set<string>()

    for (const res of settled) {
      if (res.status !== 'fulfilled') continue
      for (const item of res.value) {
        if (!item.symbol.trim() || !item.full_name.trim() || seen.has(item.full_name)) continue
        seen.add(item.full_name)
        out.push(item)
      }
    }

    // User intent first, explicit bound assets next on ties, real/spot exposure third, freshness fourth.
    out.sort(
      (a, b) =>
        candidateRelevance(q, b) - candidateRelevance(q, a) ||
        Number(Boolean(b.bound)) - Number(Boolean(a.bound)) ||
        Number(isDerivativeBarId(a.full_name)) - Number(isDerivativeBarId(b.full_name)) ||
        (a.barCapability ? FRESHNESS_RANK[a.barCapability] : 5) -
        (b.barCapability ? FRESHNESS_RANK[b.barCapability] : 5),
    )

    return out.slice(0, limit)
  }

  async function resolveSymbol(symbol: string, hint?: ResolveSymbolHint): Promise<LibrarySymbolInfo> {
    const trimmed = symbol.trim()
    if (!trimmed) throw new Error('Symbol must be non-empty')

    const parsed = parseBarId(trimmed)
    if (parsed) {
      const feed = await resolveFeed(parsed.sourceId)
      if (!feed) {
        throw new Error(
          `Cannot uniquely resolve asset class for "${trimmed}". Unknown datafeed "${parsed.sourceId}".`,
        )
      }
      const started = Date.now()
      try {
        const info = await feed.resolveSymbol(parsed.nativeSymbol, hint)
        return {
          ...info,
          sourceId: feed.id,
          nativeSymbol: info.nativeSymbol || parsed.nativeSymbol,
          full_name: formatBarId(feed.id, info.nativeSymbol || parsed.nativeSymbol),
          ticker: formatBarId(feed.id, info.nativeSymbol || parsed.nativeSymbol),
          sourceKind: info.sourceKind ?? feed.kind,
          barCapability: info.barCapability ?? feed.barCapability,
        }
      } catch (err) {
        const { error, durationMs } = extractHealthError(err, 'resolveSymbol', { symbol: parsed.nativeSymbol })
        recordHealthError(feed.id, error, durationMs ?? (Date.now() - started))
        throw err
      }
    }

    // Bare symbol without `sourceId|`: use configured default source for hinted assetClass,
    // or fall back to federated search.
    if (hint?.assetClass) {
      const defaultSourceId = options.defaultSources?.[hint.assetClass]
      if (defaultSourceId) {
        const feed = await resolveFeed(defaultSourceId)
        if (feed) {
          return resolveSymbol(formatBarId(feed.id, trimmed), hint)
        }
      }
    }

    const candidates = await searchSymbols(trimmed, { limit: 5 })
    const exact = candidates.find((c) => c.symbol.toLowerCase() === trimmed.toLowerCase()) ?? candidates[0]
    if (!exact) {
      throw new Error(`Unknown symbol "${trimmed}". Specify "sourceId|symbol" or search first.`)
    }
    return resolveSymbol(exact.full_name, {
      ...(hint?.assetClass ? { assetClass: hint.assetClass } : exact.assetClass && exact.assetClass !== 'unknown' ? { assetClass: exact.assetClass } : {}),
    })
  }

  async function getBars(
    symbolOrInfo: string | LibrarySymbolInfo,
    resolution: ResolutionString,
    periodParams: PeriodParams,
    hint?: ResolveSymbolHint,
  ): Promise<{ symbolInfo: LibrarySymbolInfo; result: HistoryResult }> {
    const symbolInfo = typeof symbolOrInfo === 'string'
      ? await resolveSymbol(symbolOrInfo, hint)
      : symbolOrInfo
    const feed = await resolveFeed(symbolInfo.sourceId)
    if (!feed) {
      throw new Error(`Datafeed "${symbolInfo.sourceId}" is not registered`)
    }
    const started = Date.now()
    try {
      const result = await feed.getBars(symbolInfo, resolution, periodParams)
      recordHealthOk(feed.id, Date.now() - started)
      return { symbolInfo, result }
    } catch (err) {
      const { error, durationMs } = extractHealthError(err, 'getBars', {
        symbol: symbolInfo.nativeSymbol,
        resolution,
      })
      recordHealthError(feed.id, error, durationMs ?? (Date.now() - started))
      throw err
    }
  }

  async function getQuotes(symbols: string[]): Promise<QuoteData[]> {
    const grouped = new Map<string, Array<{ original: string; native: string }>>()
    const directErrors: QuoteData[] = []

    for (const raw of symbols) {
      const trimmed = raw.trim()
      if (!trimmed) continue
      const parsed = parseBarId(trimmed)
      if (!parsed) {
        directErrors.push({
          s: 'error',
          n: trimmed,
          v: { errmsg: `Invalid symbol "${trimmed}" (expected "sourceId|nativeSymbol")` },
        })
        continue
      }
      const list = grouped.get(parsed.sourceId) ?? []
      list.push({ original: trimmed, native: parsed.nativeSymbol })
      grouped.set(parsed.sourceId, list)
    }

    const results: QuoteData[] = [...directErrors]
    await Promise.all(
      [...grouped.entries()].map(async ([sourceId, entries]) => {
        const feed = await resolveFeed(sourceId)
        if (!feed) {
          for (const e of entries) {
            results.push({ s: 'error', n: e.original, v: { errmsg: `Unknown datafeed "${sourceId}"` } })
          }
          return
        }
        if (!feed.getQuotes) {
          for (const e of entries) {
            results.push({ s: 'error', n: e.original, v: { errmsg: `Datafeed "${sourceId}" does not support quotes` } })
          }
          return
        }
        try {
          const quotes = await feed.getQuotes(entries.map((e) => e.native))
          for (const quote of quotes) {
            const fullName = quote.n.includes('|') ? quote.n : formatBarId(sourceId, quote.n)
            results.push({ ...quote, n: fullName })
          }
        } catch (err) {
          const errmsg = err instanceof Error ? err.message : String(err)
          for (const e of entries) {
            results.push({ s: 'error', n: e.original, v: { errmsg } })
          }
        }
      }),
    )

    return results
  }

  async function getOptionChain(
    underlyingSymbol: string,
    opts: GetOptionChainOpts = {},
  ): Promise<OptionChainSnapshot> {
    const trimmed = underlyingSymbol.trim()
    if (!trimmed) throw new Error('underlyingSymbol is required')

    const parsed = parseBarId(trimmed)
    const explicitSourceId = opts.sourceId?.trim() || parsed?.sourceId
    const cleanUnderlying = parsed ? parsed.nativeSymbol : trimmed

    const runOnFeed = async (feed: Datafeed): Promise<OptionChainSnapshot> => {
      if (!feed.getOptionChain) {
        throw new Error(`Datafeed "${feed.id}" does not support option chains`)
      }
      const started = Date.now()
      try {
        const snapshot = await feed.getOptionChain(cleanUnderlying, {
          ...(opts.expiration ? { expiration: opts.expiration } : {}),
          ...(opts.assetClass ? { assetClass: opts.assetClass } : {}),
        })
        recordHealthOk(feed.id, Date.now() - started)
        return {
          ...snapshot,
          sourceId: feed.id,
          contracts: snapshot.contracts.map((c) => ({
            ...c,
            barId: c.barId || formatBarId(feed.id, c.contractSymbol),
          })),
        }
      } catch (err) {
        const { error, durationMs } = extractHealthError(err, 'getOptionChain', { symbol: cleanUnderlying })
        recordHealthError(feed.id, error, durationMs ?? (Date.now() - started))
        throw err
      }
    }

    if (explicitSourceId) {
      const feed = await resolveFeed(explicitSourceId)
      if (!feed) throw new Error(`Unknown datafeed "${explicitSourceId}"`)
      return runOnFeed(feed)
    }

    // Choose best active option-capable feed for the asset class.
    const active = await allActiveFeeds()
    const optionFeeds: Datafeed[] = []
    for (const { feed } of active) {
      if (!feed.getOptionChain) continue
      const cfg = await feed.getConfig().catch(() => null)
      if (cfg?.supports_options) optionFeeds.push(feed)
    }
    if (optionFeeds.length === 0) {
      throw new Error(`No active datafeed supports option chains for "${cleanUnderlying}"`)
    }

    const preferredIds = opts.assetClass === 'crypto'
      ? ['deribit']
      : opts.assetClass === 'equity'
        ? ['yfinance']
        : ['yfinance', 'deribit']

    // Keep custom workspace option scrapers plus only builtin feeds suited to this asset class.
    const eligibleFeeds = optionFeeds.filter(
      (f) => f.kind === 'custom' || preferredIds.includes(f.id),
    )
    if (eligibleFeeds.length === 0) {
      throw new Error(`No active datafeed supports option chains for "${cleanUnderlying}"`)
    }

    eligibleFeeds.sort((a, b) => {
      // Custom workspace option scrapers override defaults if explicitly registered.
      if (a.kind === 'custom' && b.kind !== 'custom') return -1
      if (b.kind === 'custom' && a.kind !== 'custom') return 1
      const ia = preferredIds.indexOf(a.id)
      const ib = preferredIds.indexOf(b.id)
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    })

    let firstErr: unknown
    for (const feed of eligibleFeeds) {
      try {
        return await runOnFeed(feed)
      } catch (err) {
        if (!firstErr) firstErr = err
      }
    }
    throw firstErr instanceof Error ? firstErr : new Error(`Option chain unavailable for "${cleanUnderlying}"`)
  }

  async function scan(req: DatafeedScanRequest = {}): Promise<DatafeedScanResult> {
    const preset: DatafeedScanPreset = (req.preset?.trim() || 'active') as DatafeedScanPreset
    const assetClass = req.assetClass
    const sortBy = req.sortBy
    const sortOrder = req.sortOrder
    const rawLimit = req.limit ?? 25
    const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 25))
    const explicitSourceId = req.sourceId?.trim() || undefined

    const runScanOnFeed = async (feed: Datafeed): Promise<DatafeedScanResult> => {
      if (!feed.scan) {
        throw new Error(`Datafeed "${feed.id}" does not support scanner`)
      }
      const cacheKey = `${feed.id}|${preset}|${assetClass ?? ''}|${sortBy ?? ''}|${sortOrder ?? ''}|${limit}`
      const now = Date.now()
      const cached = scanCache.get(cacheKey)
      if (cached && cached.expiresAt > now) {
        return {
          ...cached.result,
          rows: cached.result.rows.map((r) => ({ ...r })),
        }
      }

      const started = Date.now()
      try {
        const rawResult = await feed.scan({
          preset,
          ...(assetClass ? { assetClass } : {}),
          ...(sortBy ? { sortBy } : {}),
          ...(sortOrder ? { sortOrder } : {}),
          limit,
        })
        recordHealthOk(feed.id, Date.now() - started)

        let rows: DatafeedScanRow[] = (rawResult.rows ?? []).map((row) => {
          const nativeSymbol = (row.nativeSymbol || row.symbol).trim()
          const symbol = (row.symbol || nativeSymbol).trim()
          return {
            ...row,
            symbol,
            nativeSymbol,
            sourceId: feed.id,
            barId: formatBarId(feed.id, nativeSymbol),
          }
        })

        if (sortBy || sortOrder) {
          const effectiveSortBy: DatafeedScanSortBy =
            sortBy ?? (preset === 'gainers' || preset === 'losers' ? 'change_pct' : 'dollar_volume')
          const defaultOrder: 'asc' | 'desc' =
            preset === 'losers' && effectiveSortBy === 'change_pct' ? 'asc' : 'desc'
          const dir = (sortOrder ?? defaultOrder) === 'asc' ? 1 : -1
          rows = [...rows].sort((a, b) => {
            const av = getScanSortValue(a, effectiveSortBy)
            const bv = getScanSortValue(b, effectiveSortBy)
            const aValid = typeof av === 'number' && Number.isFinite(av)
            const bValid = typeof bv === 'number' && Number.isFinite(bv)
            if (!aValid && !bValid) return 0
            if (!aValid) return 1
            if (!bValid) return -1
            return (av - bv) * dir
          })
        }

        if (rows.length > limit) {
          rows = rows.slice(0, limit)
        }

        const normalized: DatafeedScanResult = {
          sourceId: feed.id,
          preset: rawResult.preset || preset,
          asOf: rawResult.asOf || new Date().toISOString(),
          ...(rawResult.totalCount !== undefined ? { totalCount: rawResult.totalCount } : {}),
          rows,
        }
        scanCache.set(cacheKey, {
          expiresAt: Date.now() + SCAN_CACHE_TTL_MS,
          result: normalized,
        })
        return {
          ...normalized,
          rows: normalized.rows.map((r) => ({ ...r })),
        }
      } catch (err) {
        if (err && typeof err === 'object' && 'unsupported' in err && (err as { unsupported?: boolean }).unsupported) {
          throw new Error(`Datafeed "${feed.id}" does not support scanner`)
        }
        const { error, durationMs } = extractHealthError(err, 'scan')
        recordHealthError(feed.id, error, durationMs ?? (Date.now() - started))
        throw err
      }
    }

    if (explicitSourceId) {
      const feed = await resolveFeed(explicitSourceId)
      if (!feed) throw new Error(`Unknown datafeed "${explicitSourceId}"`)
      const cfg = await feed.getConfig().catch(() => null)
      if (cfg?.supports_scanner === false || !feed.scan) {
        throw new Error(`Datafeed "${feed.id}" does not support scanner`)
      }
      return runScanOnFeed(feed)
    }

    const active = await allActiveFeeds()
    const scannerFeeds: Datafeed[] = []
    for (const { feed } of active) {
      if (!feed.scan) continue
      const cfg = await feed.getConfig().catch(() => null)
      if (cfg?.supports_scanner ?? Boolean(feed.scan)) {
        scannerFeeds.push(feed)
      }
    }
    if (scannerFeeds.length === 0) {
      throw new Error('No active datafeed supports scanner')
    }

    // Prefer 'yfinance' by default when sourceId is omitted, then remaining scanner-capable feeds.
    scannerFeeds.sort((a, b) => {
      const ay = a.id === 'yfinance' ? 0 : 1
      const by = b.id === 'yfinance' ? 0 : 1
      return ay - by
    })

    let firstErr: unknown
    for (const feed of scannerFeeds) {
      try {
        return await runScanOnFeed(feed)
      } catch (err) {
        if (!firstErr) firstErr = err
      }
    }
    throw firstErr instanceof Error ? firstErr : new Error('Market scanner unavailable')
  }

  return {
    register(feed, opts) {
      invalidateScanCacheForSource(feed.id)
      staticFeeds.set(feed.id, { feed, override: Boolean(opts?.override) })
    },
    unregister(id) {
      invalidateScanCacheForSource(id)
      return staticFeeds.delete(id)
    },
    registerDynamicProvider(provider) {
      dynamicProviders.push(provider)
    },
    resolveFeed,
    listSources,
    getHealth,
    recordHealthOk,
    recordHealthError,
    clearHealth,
    getConfig,
    searchSymbols,
    resolveSymbol,
    getBars,
    getQuotes,
    getOptionChain,
    scan,
  }
}
