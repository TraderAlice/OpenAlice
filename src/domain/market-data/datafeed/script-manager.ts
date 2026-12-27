/**
 * ScriptDatafeedManager — unified runtime for BOTH shipped official K-line
 * scripts (`default/datafeeds/*.ts`) and Project-level custom Workspace
 * scrapers (`$OPENALICE_HOME/data/datafeeds.json`).
 *
 * Responsibilities:
 *  - Load & register enabled official scripts (`yfinance`, `eastmoney`, `twse`, `fmp`)
 *    and custom Workspace scripts into `DatafeedRegistry` via one Stdio JSON v1 engine.
 *  - Inject `OPENALICE_FMP_API_KEY` exclusively when executing `fmp` (official or forked).
 *  - Support first-class Fork & Override (`forkBuiltin`), Restore Official (`restoreBuiltin`),
 *    unified enable/disable (`setSourceEnabled`), and verification (`verifySource`).
 *  - Index bound assets (`searchBindings`) for federated search (`/api/bars/search`)
 *    and expose `getUnifiedCatalog()` combining Official, Workspace, and UTA sources.
 */

import { existsSync, statSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AssetClass } from '../aggregate-search.js'
import { formatBarId, type BarCapability } from '../bars/types.js'
import type {
  Datafeed,
  DatafeedConfiguration,
  DatafeedHealth,
  DatafeedHealthError,
  DatafeedKind,
  DatafeedRegistry,
  DatafeedScanRequest,
  DatafeedScanResult,
  DatafeedScanRow,
  DepthSnapshot,
  HistoryResult,
  LibrarySymbolInfo,
  OptionChainSnapshot,
  OptionContractQuote,
  PeriodParams,
  QuoteData,
  ResolutionString,
  ResolveSymbolHint,
  SearchSymbolResultItem,
  SearchSymbolsOpts,
} from './types.js'
import { SUPPORTED_RESOLUTIONS, assetClassToTvType, parseResolution } from './udf.js'
import type { ScriptDatafeedMethod, ScriptRuntimeKind } from './script-protocol.js'
import { runDatafeedScript, ScriptExecError } from './script-runner.js'
import {
  ScriptDatafeedStore,
  normalizeAndValidateEntryPath,
  resolveEntryAbsPath,
  type AssetDatafeedBinding,
  type RegisteredScriptSource,
  type UpsertAssetBindingInput,
  type UpsertScriptSourceInput,
} from './script-store.js'
import { validateRawBars, verifyDatafeedScript, type VerifyScriptInput, type VerifyScriptReport } from './script-verifier.js'

export interface WorkspaceInfo {
  readonly id: string
  readonly dir: string
  readonly tag?: string
}

export type WorkspaceInfoResolver = (workspaceId: string) => WorkspaceInfo | null

export type ScriptSourceHealthError = DatafeedHealthError
export type ScriptSourceHealth = DatafeedHealth

export interface BuiltinDatafeedSpec {
  readonly id: 'yfinance' | 'eastmoney' | 'twse' | 'fmp' | 'deribit'
  readonly entry: string
  readonly displayName: string
  readonly description: string
  readonly barCapability: BarCapability
  readonly supportedResolutions: readonly ResolutionString[]
  readonly defaultSampleSymbol: string
  readonly supportsQuotes?: boolean
  readonly supportsOptions?: boolean
  readonly supportsScanner?: boolean
  readonly scannerPresets?: readonly string[]
  readonly requiresApiKey?: 'fmp'
  readonly defaultEnabled: boolean
}

export const BUILTIN_DATAFEED_SPECS: readonly BuiltinDatafeedSpec[] = [
  {
    id: 'yfinance',
    entry: 'yfinance.ts',
    displayName: 'Yahoo Finance',
    description: 'Global equities, ETFs, indices, US equity options, crypto, FX, and commodities',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
    defaultSampleSymbol: 'AAPL',
    supportsQuotes: true,
    supportsOptions: true,
    supportsScanner: true,
    scannerPresets: [
      'active',
      'gainers',
      'losers',
      'growth_tech',
      'small_caps',
      'undervalued_growth',
      'undervalued_large',
      'crypto_top',
    ],
    defaultEnabled: true,
  },
  {
    id: 'deribit',
    entry: 'deribit.ts',
    displayName: 'Deribit Options & Futures',
    description: 'Keyless crypto option chains (BTC, ETH, SOL, XRP, PAXG) and contract K-lines',
    barCapability: 'realtime',
    supportedResolutions: ['1', '5', '15', '30', '60', '240', '1D'],
    defaultSampleSymbol: 'BTC-PERPETUAL',
    supportsOptions: true,
    defaultEnabled: true,
  },
  {
    id: 'eastmoney',
    entry: 'eastmoney.ts',
    displayName: 'Eastmoney (东方财富)',
    description: 'China A-share discovery and front-adjusted K-lines',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
    defaultSampleSymbol: '1.600519',
    supportsQuotes: true,
    supportsScanner: true,
    scannerPresets: ['gainers', 'losers', 'active'],
    defaultEnabled: false,
  },
  {
    id: 'twse',
    entry: 'twse.ts',
    displayName: 'TWSE / TPEx (臺灣證交所)',
    description: 'Taiwan TWSE & TPEx discovery with Yahoo K-lines',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
    defaultSampleSymbol: '2330.TW',
    defaultEnabled: false,
  },
  {
    id: 'fmp',
    entry: 'fmp.ts',
    displayName: 'Financial Modeling Prep',
    description: 'US equities daily & intraday K-lines (API key required)',
    barCapability: 'delayed',
    supportedResolutions: ['1', '5', '15', '30', '60', '240', '1D'],
    defaultSampleSymbol: 'AAPL',
    requiresApiKey: 'fmp',
    defaultEnabled: false,
  },
] as const

const BUILTIN_SPEC_BY_ID = new Map<string, BuiltinDatafeedSpec>(
  BUILTIN_DATAFEED_SPECS.map((spec) => [spec.id, spec]),
)

export function getBuiltinDatafeedSpec(id: string): BuiltinDatafeedSpec | undefined {
  return BUILTIN_SPEC_BY_ID.get(id)
}

export interface ScriptSourceInventoryItem {
  readonly source: RegisteredScriptSource
  readonly workspaceTag?: string
  readonly workspaceDir?: string
  readonly workspaceMissing: boolean
  readonly active: boolean
  readonly health: ScriptSourceHealth
}

export interface ResolvedAssetBindingView {
  readonly binding: AssetDatafeedBinding
  readonly barId: string
  readonly source?: RegisteredScriptSource
  readonly workspaceTag?: string
  readonly workspaceMissing: boolean
  readonly health?: ScriptSourceHealth
}

export type UnifiedDatafeedOrigin = 'builtin' | 'workspace' | 'uta'

export interface UnifiedDatafeedBindingSummary {
  readonly assetKey: string
  readonly assetClass: AssetClass
  readonly symbol: string
  readonly sourceId: string
  readonly nativeSymbol: string
  readonly displayName?: string
  readonly barId: string
  readonly updatedAt: string
  readonly sourceOrigin: UnifiedDatafeedOrigin
  readonly sourceDisplayName: string
  readonly workspaceId?: string
  readonly workspaceTag?: string
  readonly workspaceMissing: boolean
  readonly health: DatafeedHealth
}

export interface UnifiedDatafeedCatalogItem {
  readonly id: string
  readonly origin: UnifiedDatafeedOrigin
  readonly kind: DatafeedKind
  readonly displayName: string
  readonly description?: string
  readonly enabled: boolean
  readonly active: boolean
  readonly overridden: boolean
  readonly barCapability?: BarCapability
  readonly supportedResolutions: ResolutionString[]
  readonly supportsQuotes?: boolean
  readonly supportsOptions?: boolean
  readonly supportsScanner?: boolean
  readonly scannerPresets?: string[]
  readonly defaultSampleSymbol?: string
  readonly requiresApiKey?: string
  readonly apiKeyConfigured?: boolean
  readonly entry?: string
  readonly runtime?: ScriptRuntimeKind
  readonly workspaceId?: string
  readonly workspaceTag?: string
  readonly workspaceDir?: string
  readonly workspaceMissing?: boolean
  readonly health: DatafeedHealth
  readonly boundAssets: UnifiedDatafeedBindingSummary[]
}

export interface UnifiedDatafeedCatalog {
  readonly sources: UnifiedDatafeedCatalogItem[]
  readonly bindings: UnifiedDatafeedBindingSummary[]
}

export interface ForkBuiltinResult {
  readonly source: RegisteredScriptSource
  readonly entry: string
  readonly absPath: string
}

export interface HealthMonitorOptions {
  /** Base interval between background sweeps (default: 30 minutes). */
  readonly intervalMs?: number
  /** Delay before the first startup sweep so boot stays snappy (default: 15 seconds). */
  readonly initialDelayMs?: number
  /** Pause between sequential probes within one sweep (default: 600ms). */
  readonly stepDelayMs?: number
  /** Skip probing a healthy source verified more recently than this (default: 25 minutes). */
  readonly freshnessWindowMs?: number
  /** Backoff interval once a source fails >= 3 consecutive times (default: 60 minutes). */
  readonly brokenBackoffMs?: number
  /** Timeout for each lightweight background probe (default: 10 seconds). */
  readonly probeTimeoutMs?: number
}

export interface HealthSweepSummary {
  readonly checked: string[]
  readonly skipped: string[]
  readonly passed: string[]
  readonly failed: string[]
}

const DEFAULT_HEALTH_INTERVAL_MS = 30 * 60_000
const DEFAULT_HEALTH_INITIAL_DELAY_MS = 15_000
const DEFAULT_HEALTH_STEP_DELAY_MS = 600
const DEFAULT_HEALTH_FRESHNESS_WINDOW_MS = 25 * 60_000
const DEFAULT_HEALTH_BROKEN_BACKOFF_MS = 60 * 60_000
const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 10_000

export interface ScriptDatafeedManagerDeps {
  readonly filePath: string
  readonly datafeedRegistry: DatafeedRegistry
  readonly resolveWorkspace: WorkspaceInfoResolver
  /** Directory containing official shipped scripts (`default/datafeeds`). Omit in isolated unit tests. */
  readonly builtinDir?: string
  /** Legacy extraVendors fallback (`eastmoney`, `twse`) when `builtinOverrides` has no explicit entry. */
  readonly getExtraVendors?: () => string[]
  /** Project FMP API key getter — injected exclusively as `OPENALICE_FMP_API_KEY` when executing `fmp`. */
  readonly getFmpApiKey?: () => string | undefined
}

function defaultConfig(): DatafeedConfiguration {
  return {
    supported_resolutions: [...SUPPORTED_RESOLUTIONS],
    supports_search: false,
    supports_quotes: false,
    supports_depth: false,
    supports_options: false,
    supports_scanner: false,
  }
}

function normalizeResolutions(raw: unknown): ResolutionString[] {
  if (!Array.isArray(raw)) return [...SUPPORTED_RESOLUTIONS]
  const valid: ResolutionString[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    try {
      const parsed = parseResolution(item)
      if (!valid.includes(parsed)) valid.push(parsed)
    } catch {
      // skip unknown resolution tokens
    }
  }
  return valid.length > 0 ? valid : [...SUPPORTED_RESOLUTIONS]
}

function buildFallbackSymbolInfo(
  meta: {
    id: string
    displayName: string
    kind: DatafeedKind
    barCapability: BarCapability
  },
  nativeSymbol: string,
  hint?: ResolveSymbolHint,
  resolutions: ResolutionString[] = [...SUPPORTED_RESOLUTIONS],
): LibrarySymbolInfo {
  const fullName = formatBarId(meta.id, nativeSymbol)
  const hasIntraday = resolutions.some((r) => r !== '1D' && r !== '1W')
  return {
    name: nativeSymbol,
    ticker: fullName,
    full_name: fullName,
    description: `${nativeSymbol} (${meta.displayName})`,
    type: assetClassToTvType(hint?.assetClass ?? 'unknown', nativeSymbol),
    exchange: meta.id,
    listed_exchange: meta.id,
    timezone: 'Etc/UTC',
    session: '24x7',
    minmov: 1,
    pricescale: 100,
    has_intraday: hasIntraday,
    has_daily: resolutions.includes('1D'),
    has_weekly_and_monthly: resolutions.includes('1W'),
    supported_resolutions: resolutions,
    data_status: 'delayed_streaming',
    sourceId: meta.id,
    nativeSymbol,
    ...(hint?.assetClass ? { assetClass: hint.assetClass } : { assetClass: 'unknown' }),
    barCapability: meta.barCapability,
    sourceKind: meta.kind,
  }
}

export class ScriptDatafeedManager {
  readonly store: ScriptDatafeedStore
  private readonly registeredIds = new Set<string>()
  private readonly configCache = new Map<string, { mtimeMs: number; config: DatafeedConfiguration }>()
  private readonly registry: DatafeedRegistry
  private readonly resolveWorkspace: WorkspaceInfoResolver
  private readonly builtinDir?: string
  private readonly getExtraVendors?: () => string[]
  private readonly getFmpApiKey?: () => string | undefined
  private healthInitialTimer: ReturnType<typeof setTimeout> | null = null
  private healthIntervalTimer: ReturnType<typeof setInterval> | null = null
  private healthMonitorGeneration = 0
  private activeSweepPromise: Promise<HealthSweepSummary> | null = null

  constructor(deps: ScriptDatafeedManagerDeps) {
    this.store = new ScriptDatafeedStore(deps.filePath)
    this.registry = deps.datafeedRegistry
    this.resolveWorkspace = deps.resolveWorkspace
    this.builtinDir = deps.builtinDir
    this.getExtraVendors = deps.getExtraVendors
    this.getFmpApiKey = deps.getFmpApiKey
  }

  getHealth(sourceId: string): ScriptSourceHealth {
    return this.registry.getHealth(sourceId)
  }

  private extraEnvForSource(sourceId: string): Record<string, string> | undefined {
    if (sourceId !== 'fmp') return undefined
    const key = this.getFmpApiKey?.()?.trim()
    return key ? { OPENALICE_FMP_API_KEY: key } : undefined
  }

  private isBuiltinEnabled(spec: BuiltinDatafeedSpec): boolean {
    const override = this.store.getBuiltinOverrideSync(spec.id)
    if (override?.enabled !== undefined) return override.enabled
    if (spec.requiresApiKey === 'fmp') {
      return Boolean(this.getFmpApiKey?.()?.trim())
    }
    if (spec.defaultEnabled) return true
    return (this.getExtraVendors?.() ?? []).includes(spec.id)
  }

  private buildScriptAdapter(target: {
    id: string
    kind: DatafeedKind
    displayName: string
    barCapability: BarCapability
    entry: string
    runtime?: ScriptRuntimeKind
    timeoutMs?: number
    workspaceId?: string
    builtinSpec?: BuiltinDatafeedSpec
  }): Datafeed {
    const manager = this

    const resolveDir = (): { dir: string } | { missingError: ScriptExecError } => {
      if (target.workspaceId) {
        const ws = manager.resolveWorkspace(target.workspaceId)
        if (!ws) {
          return {
            missingError: new ScriptExecError(
              `Workspace "${target.workspaceId}" for custom datafeed "${target.id}" is unavailable`,
              {
                sourceId: target.id,
                workspaceId: target.workspaceId,
                entry: target.entry,
                method: 'getBars',
                command: [],
                exitCode: null,
                timedOut: false,
                durationMs: 0,
                stderr: '',
              },
            ),
          }
        }
        return { dir: ws.dir }
      }
      if (!manager.builtinDir) {
        return {
          missingError: new ScriptExecError(
            `Built-in datafeed directory is not configured for "${target.id}"`,
            {
              sourceId: target.id,
              entry: target.entry,
              method: 'getBars',
              command: [],
              exitCode: null,
              timedOut: false,
              durationMs: 0,
              stderr: '',
            },
          ),
        }
      }
      return { dir: manager.builtinDir }
    }

    const exec = async (
      method: ScriptDatafeedMethod,
      params: Record<string, unknown>,
    ) => {
      const resolved = resolveDir()
      if ('missingError' in resolved) {
        throw resolved.missingError
      }
      return runDatafeedScript({
        workspaceDir: resolved.dir,
        entry: target.entry,
        method,
        params,
        runtime: target.runtime ?? 'auto',
        timeoutMs: target.timeoutMs,
        sourceId: target.id,
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        extraEnv: manager.extraEnvForSource(target.id),
      })
    }

    const feed: Datafeed = {
      id: target.id,
      kind: target.kind,
      displayName: target.displayName,
      barCapability: target.barCapability,

      async getConfig(): Promise<DatafeedConfiguration> {
        // Shipped official scripts declare static capabilities so catalog/config
        // reads never need to spawn 4 Node processes on every UI refresh.
        if (target.builtinSpec) {
          return {
            supported_resolutions: [...target.builtinSpec.supportedResolutions],
            supports_search: true,
            supports_quotes: Boolean(target.builtinSpec.supportsQuotes),
            supports_depth: false,
            supports_options: Boolean(target.builtinSpec.supportsOptions),
            supports_scanner: Boolean(target.builtinSpec.supportsScanner),
            ...(target.builtinSpec.scannerPresets
              ? { scanner_presets: [...target.builtinSpec.scannerPresets] }
              : {}),
          }
        }
        const resolved = resolveDir()
        if (!('missingError' in resolved)) {
          try {
            const absPath = resolveEntryAbsPath(resolved.dir, target.entry)
            const mtimeMs = statSync(absPath).mtimeMs
            const cached = manager.configCache.get(target.id)
            if (cached && cached.mtimeMs === mtimeMs) {
              return cached.config
            }
            const res = await exec('getConfig', {})
            const raw = res.data as Record<string, unknown> | undefined
            const scannerPresets = Array.isArray(raw?.['scanner_presets'])
              ? (raw['scanner_presets'] as unknown[])
                  .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
                  .map((p) => p.trim())
              : undefined
            const cfg: DatafeedConfiguration = !raw || typeof raw !== 'object'
              ? defaultConfig()
              : {
                  supported_resolutions: normalizeResolutions(raw['supported_resolutions']),
                  supports_search: Boolean(raw['supports_search']),
                  supports_quotes: Boolean(raw['supports_quotes']),
                  supports_depth: Boolean(raw['supports_depth']),
                  supports_options: Boolean(raw['supports_options']),
                  supports_scanner: Boolean(raw['supports_scanner']),
                  ...(scannerPresets && scannerPresets.length > 0 ? { scanner_presets: scannerPresets } : {}),
                  ...(typeof raw['supports_marks'] === 'boolean' ? { supports_marks: raw['supports_marks'] } : {}),
                }
            manager.configCache.set(target.id, { mtimeMs, config: cfg })
            return cfg
          } catch (err) {
            if (err instanceof ScriptExecError && err.unsupported) return defaultConfig()
            return defaultConfig()
          }
        }
        return defaultConfig()
      },

      async searchSymbols(userInput: string, opts?: SearchSymbolsOpts): Promise<SearchSymbolResultItem[]> {
        try {
          const res = await exec('searchSymbols', {
            query: userInput,
            ...(opts?.symbolType ? { symbolType: opts.symbolType } : {}),
            ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
          })
          if (!Array.isArray(res.data)) return []
          const out: SearchSymbolResultItem[] = []
          for (const raw of res.data) {
            if (!raw || typeof raw !== 'object') continue
            const rec = raw as Record<string, unknown>
            const sym = typeof rec['symbol'] === 'string' ? rec['symbol'].trim() : ''
            if (!sym) continue
            const fullName = formatBarId(target.id, sym)
            out.push({
              symbol: sym,
              full_name: fullName,
              description: typeof rec['description'] === 'string' && rec['description'].trim()
                ? rec['description'].trim()
                : sym,
              exchange: target.id,
              ticker: fullName,
              type: typeof rec['type'] === 'string' && rec['type'].trim() ? rec['type'].trim() : 'stock',
              assetClass: (typeof rec['assetClass'] === 'string' ? rec['assetClass'] : 'unknown') as SearchSymbolResultItem['assetClass'],
              barCapability: target.barCapability,
              sourceKind: target.kind,
            })
          }
          return out
        } catch (err) {
          if (err instanceof ScriptExecError && err.unsupported) return []
          return []
        }
      },

      async resolveSymbol(nativeSymbol: string, hint?: ResolveSymbolHint): Promise<LibrarySymbolInfo> {
        const defaultResolutions = target.builtinSpec
          ? [...target.builtinSpec.supportedResolutions]
          : [...SUPPORTED_RESOLUTIONS]
        const fallback = buildFallbackSymbolInfo(
          {
            id: target.id,
            displayName: target.displayName,
            kind: target.kind,
            barCapability: target.barCapability,
          },
          nativeSymbol,
          hint,
          defaultResolutions,
        )
        try {
          const res = await exec('resolveSymbol', {
            symbol: nativeSymbol,
            ...(hint?.assetClass ? { assetClass: hint.assetClass } : {}),
          })
          const raw = res.data as Record<string, unknown> | undefined
          if (!raw || typeof raw !== 'object') return fallback
          const resolutions = raw['supported_resolutions']
            ? normalizeResolutions(raw['supported_resolutions'])
            : fallback.supported_resolutions
          const sym = typeof raw['name'] === 'string' && raw['name'].trim() ? raw['name'].trim() : nativeSymbol
          const fullName = formatBarId(target.id, nativeSymbol)
          return {
            ...fallback,
            name: sym,
            ticker: fullName,
            full_name: fullName,
            description: typeof raw['description'] === 'string' && raw['description'].trim()
              ? raw['description'].trim()
              : fallback.description,
            type: typeof raw['type'] === 'string' && raw['type'].trim() ? raw['type'].trim() : fallback.type,
            timezone: typeof raw['timezone'] === 'string' && raw['timezone'].trim() ? raw['timezone'].trim() : fallback.timezone,
            session: typeof raw['session'] === 'string' && raw['session'].trim() ? raw['session'].trim() : fallback.session,
            minmov: typeof raw['minmov'] === 'number' && Number.isFinite(raw['minmov']) ? raw['minmov'] : fallback.minmov,
            pricescale: typeof raw['pricescale'] === 'number' && Number.isFinite(raw['pricescale']) ? raw['pricescale'] : fallback.pricescale,
            supported_resolutions: resolutions,
            has_intraday: typeof raw['has_intraday'] === 'boolean' ? raw['has_intraday'] : resolutions.some((r) => r !== '1D' && r !== '1W'),
            has_daily: typeof raw['has_daily'] === 'boolean' ? raw['has_daily'] : resolutions.includes('1D'),
            has_weekly_and_monthly: typeof raw['has_weekly_and_monthly'] === 'boolean' ? raw['has_weekly_and_monthly'] : resolutions.includes('1W'),
            sourceId: target.id,
            nativeSymbol,
            sourceKind: target.kind,
            barCapability: target.barCapability,
          }
        } catch (err) {
          if (err instanceof ScriptExecError && err.unsupported) return fallback
          throw err
        }
      },

      async getBars(
        symbolInfo: LibrarySymbolInfo,
        resolution: ResolutionString,
        periodParams: PeriodParams,
      ): Promise<HistoryResult> {
        const res = await exec('getBars', {
          symbol: symbolInfo.nativeSymbol,
          resolution,
          from: periodParams.from,
          to: periodParams.to,
          ...(symbolInfo.assetClass && symbolInfo.assetClass !== 'unknown' ? { assetClass: symbolInfo.assetClass } : {}),
          ...(periodParams.countBack !== undefined ? { countBack: periodParams.countBack } : {}),
          ...(periodParams.firstDataRequest !== undefined ? { firstDataRequest: periodParams.firstDataRequest } : {}),
          ...(periodParams.explicitStartDate ? { explicitStartDate: periodParams.explicitStartDate } : {}),
          ...(periodParams.explicitEndDate ? { explicitEndDate: periodParams.explicitEndDate } : {}),
        })

        const payload = res.data as Record<string, unknown> | undefined
        const rawBars = Array.isArray(payload) ? payload : payload?.['bars']
        const { bars, errors } = validateRawBars(rawBars)
        if (errors.length > 0) {
          throw new ScriptExecError(
            `Datafeed "${target.id}" returned invalid bars: ${errors[0]}`,
            {
              sourceId: target.id,
              ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
              entry: target.entry,
              method: 'getBars',
              command: res.command,
              exitCode: 0,
              timedOut: false,
              durationMs: res.durationMs,
              stderr: res.stderr,
            },
          )
        }

        const nextTime = payload && !Array.isArray(payload) && typeof payload['nextTime'] === 'number' && Number.isFinite(payload['nextTime'])
          ? Math.trunc(payload['nextTime'])
          : undefined
        const noData = payload && !Array.isArray(payload) && typeof payload['noData'] === 'boolean'
          ? payload['noData']
          : bars.length === 0

        return {
          bars,
          noData,
          ...(nextTime !== undefined ? { nextTime } : {}),
        }
      },

      async getQuotes(nativeSymbols: string[]): Promise<QuoteData[]> {
        try {
          const res = await exec('getQuotes', { symbols: nativeSymbols })
          if (!Array.isArray(res.data)) return []
          return res.data as QuoteData[]
        } catch (err) {
          if (err instanceof ScriptExecError && err.unsupported) return []
          throw err
        }
      },

      async getDepth(symbolInfo: LibrarySymbolInfo): Promise<DepthSnapshot> {
        const res = await exec('getDepth', { symbol: symbolInfo.nativeSymbol })
        const raw = res.data as Record<string, unknown> | undefined
        if (!raw || !Array.isArray(raw['asks']) || !Array.isArray(raw['bids'])) {
          throw new Error(`Datafeed "${target.id}" returned invalid depth snapshot`)
        }
        return {
          snapshot: raw['snapshot'] !== false,
          asks: raw['asks'] as DepthSnapshot['asks'],
          bids: raw['bids'] as DepthSnapshot['bids'],
        }
      },

      async getOptionChain(
        underlyingSymbol: string,
        opts?: { expiration?: string; assetClass?: AssetClass },
      ): Promise<OptionChainSnapshot> {
        const res = await exec('getOptionChain', {
          symbol: underlyingSymbol,
          ...(opts?.expiration ? { expiration: opts.expiration } : {}),
          ...(opts?.assetClass ? { assetClass: opts.assetClass } : {}),
        })
        const raw = res.data as Record<string, unknown> | undefined
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw['contracts'])) {
          throw new Error(`Datafeed "${target.id}" returned invalid option chain payload`)
        }
        const numOrNull = (v: unknown): number | null =>
          typeof v === 'number' && Number.isFinite(v) ? v : null
        const contracts: OptionContractQuote[] = []
        for (const item of raw['contracts']) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          const contractSymbol = typeof rec['contractSymbol'] === 'string' ? rec['contractSymbol'].trim() : ''
          const expiration = typeof rec['expiration'] === 'string' ? rec['expiration'].trim() : ''
          const strike = Number(rec['strike'])
          const optionType = rec['optionType'] === 'put' ? 'put' : rec['optionType'] === 'call' ? 'call' : null
          if (!contractSymbol || !expiration || !Number.isFinite(strike) || !optionType) continue
          const contractSizeRaw = Number(rec['contractSize'])
          contracts.push({
            contractSymbol,
            barId: formatBarId(target.id, contractSymbol),
            underlyingSymbol: typeof rec['underlyingSymbol'] === 'string' && rec['underlyingSymbol'].trim()
              ? rec['underlyingSymbol'].trim()
              : underlyingSymbol,
            expiration,
            ...(typeof rec['expirationTimestamp'] === 'number' && Number.isFinite(rec['expirationTimestamp'])
              ? { expirationTimestamp: Math.trunc(rec['expirationTimestamp']) }
              : {}),
            strike,
            optionType,
            contractSize: Number.isFinite(contractSizeRaw) && contractSizeRaw > 0 ? contractSizeRaw : 100,
            ...(typeof rec['currency'] === 'string' && rec['currency'].trim() ? { currency: rec['currency'].trim() } : {}),
            bid: numOrNull(rec['bid']),
            ask: numOrNull(rec['ask']),
            mark: numOrNull(rec['mark']),
            last: numOrNull(rec['last']),
            volume: numOrNull(rec['volume']),
            openInterest: numOrNull(rec['openInterest']),
            impliedVolatility: numOrNull(rec['impliedVolatility']),
            ...(typeof rec['inTheMoney'] === 'boolean' ? { inTheMoney: rec['inTheMoney'] } : {}),
            delta: numOrNull(rec['delta']),
            gamma: numOrNull(rec['gamma']),
            theta: numOrNull(rec['theta']),
            vega: numOrNull(rec['vega']),
            rho: numOrNull(rec['rho']),
          })
        }
        const expirations = Array.isArray(raw['expirations'])
          ? raw['expirations'].filter((e): e is string => typeof e === 'string' && e.trim().length > 0).sort()
          : [...new Set(contracts.map((c) => c.expiration))].sort()
        return {
          sourceId: target.id,
          underlyingSymbol: typeof raw['underlyingSymbol'] === 'string' && raw['underlyingSymbol'].trim()
            ? raw['underlyingSymbol'].trim()
            : underlyingSymbol,
          underlyingPrice: numOrNull(raw['underlyingPrice']),
          ...(typeof raw['currency'] === 'string' && raw['currency'].trim() ? { currency: raw['currency'].trim() } : {}),
          expirations,
          selectedExpiration: typeof raw['selectedExpiration'] === 'string' && raw['selectedExpiration'].trim()
            ? raw['selectedExpiration'].trim()
            : (expirations[0] ?? null),
          contracts,
          asOf: typeof raw['asOf'] === 'string' && raw['asOf'].trim() ? raw['asOf'].trim() : new Date().toISOString(),
        }
      },

      async scan(req: Omit<DatafeedScanRequest, 'sourceId'>): Promise<DatafeedScanResult> {
        const preset = req.preset?.trim() || 'active'
        const res = await exec('scan', {
          preset,
          ...(req.assetClass ? { assetClass: req.assetClass } : {}),
          ...(req.sortBy ? { sortBy: req.sortBy } : {}),
          ...(req.sortOrder ? { sortOrder: req.sortOrder } : {}),
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
        })
        const raw = res.data as Record<string, unknown> | unknown[] | undefined
        const rawRows = Array.isArray(raw)
          ? raw
          : raw && typeof raw === 'object' && Array.isArray(raw['rows'])
            ? (raw['rows'] as unknown[])
            : null
        if (!rawRows) {
          throw new Error(`Datafeed "${target.id}" returned invalid scan payload (expected rows array)`)
        }
        const numOrNull = (v: unknown): number | null =>
          typeof v === 'number' && Number.isFinite(v) ? v : null
        const validAssetClasses = new Set<AssetClass>(['equity', 'crypto', 'currency', 'commodity'])
        const rows: DatafeedScanRow[] = []
        for (const item of rawRows) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          const symbol = typeof rec['symbol'] === 'string' ? rec['symbol'].trim() : ''
          const nativeSymbol = typeof rec['nativeSymbol'] === 'string' && rec['nativeSymbol'].trim()
            ? rec['nativeSymbol'].trim()
            : symbol
          if (!symbol && !nativeSymbol) continue
          const cleanSymbol = symbol || nativeSymbol
          const rawAc = typeof rec['assetClass'] === 'string' ? (rec['assetClass'].trim() as AssetClass) : undefined
          const assetClass: AssetClass = rawAc && validAssetClasses.has(rawAc)
            ? rawAc
            : (req.assetClass ?? 'equity')
          rows.push({
            barId: formatBarId(target.id, nativeSymbol),
            sourceId: target.id,
            symbol: cleanSymbol,
            nativeSymbol,
            name: typeof rec['name'] === 'string' && rec['name'].trim() ? rec['name'].trim() : null,
            assetClass,
            ...(rec['exchange'] !== undefined
              ? { exchange: typeof rec['exchange'] === 'string' && rec['exchange'].trim() ? rec['exchange'].trim() : null }
              : {}),
            price: numOrNull(rec['price']),
            change: numOrNull(rec['change']),
            changePct: numOrNull(rec['changePct']),
            volume: numOrNull(rec['volume']),
            dollarVolume: numOrNull(rec['dollarVolume']),
            relativeVolume: numOrNull(rec['relativeVolume']),
            ...(rec['marketCap'] !== undefined ? { marketCap: numOrNull(rec['marketCap']) } : {}),
            ...(rec['high'] !== undefined ? { high: numOrNull(rec['high']) } : {}),
            ...(rec['low'] !== undefined ? { low: numOrNull(rec['low']) } : {}),
            ...(rec['open'] !== undefined ? { open: numOrNull(rec['open']) } : {}),
            ...(rec['prevClose'] !== undefined ? { prevClose: numOrNull(rec['prevClose']) } : {}),
            ...(rec['turnoverPct'] !== undefined ? { turnoverPct: numOrNull(rec['turnoverPct']) } : {}),
          })
        }
        const rawObj = !Array.isArray(raw) && raw && typeof raw === 'object' ? raw : undefined
        const totalCount = rawObj && typeof rawObj['totalCount'] === 'number' && Number.isFinite(rawObj['totalCount'])
          ? Math.trunc(rawObj['totalCount'])
          : undefined
        return {
          sourceId: target.id,
          preset: rawObj && typeof rawObj['preset'] === 'string' && rawObj['preset'].trim()
            ? rawObj['preset'].trim()
            : preset,
          asOf: rawObj && typeof rawObj['asOf'] === 'string' && rawObj['asOf'].trim()
            ? rawObj['asOf'].trim()
            : new Date().toISOString(),
          ...(totalCount !== undefined ? { totalCount } : {}),
          rows,
        }
      },
    }

    return feed
  }

  /** Synchronize `DatafeedRegistry` with built-in scripts and current persisted store. */
  syncRegistry(): { activeCount: number; builtinActiveCount: number; missingWorkspaceCount: number } {
    for (const prevId of this.registeredIds) {
      this.registry.unregister(prevId)
    }
    this.registeredIds.clear()

    const workspaceSources = this.store.listSourcesSync()
    const overriddenBuiltins = new Set<string>()
    for (const src of workspaceSources) {
      if (BUILTIN_SPEC_BY_ID.has(src.id) && src.override) {
        overriddenBuiltins.add(src.id)
      }
    }

    let builtinActiveCount = 0
    if (this.builtinDir) {
      for (const spec of BUILTIN_DATAFEED_SPECS) {
        if (overriddenBuiltins.has(spec.id)) continue
        if (!this.isBuiltinEnabled(spec)) continue
        const absPath = join(this.builtinDir, spec.entry)
        if (!existsSync(absPath)) continue
        this.registry.register(
          this.buildScriptAdapter({
            id: spec.id,
            kind: 'vendor',
            displayName: spec.displayName,
            barCapability: spec.barCapability,
            entry: spec.entry,
            builtinSpec: spec,
          }),
          { override: false },
        )
        this.registeredIds.add(spec.id)
        builtinActiveCount++
      }
    }

    let activeCount = 0
    let missingWorkspaceCount = 0

    for (const source of workspaceSources) {
      if (!source.enabled) continue
      const ws = this.resolveWorkspace(source.workspaceId)
      if (!ws) missingWorkspaceCount++
      // Still register so bindings referencing it surface an actionable diagnostic
      // ("Workspace X unavailable") rather than silently falling back to an unrelated vendor.
      this.registry.register(
        this.buildScriptAdapter({
          id: source.id,
          kind: 'custom',
          displayName: source.displayName ?? source.id,
          barCapability: 'free',
          entry: source.entry,
          runtime: source.runtime,
          timeoutMs: source.timeoutMs,
          workspaceId: source.workspaceId,
        }),
        { override: source.override === true },
      )
      this.registeredIds.add(source.id)
      if (ws) activeCount++
    }

    return { activeCount, builtinActiveCount, missingWorkspaceCount }
  }

  async reload(): Promise<{
    activeCount: number
    builtinActiveCount: number
    totalSources: number
    totalBindings: number
    missingWorkspaceCount: number
  }> {
    await this.store.load()
    this.configCache.clear()
    const { activeCount, builtinActiveCount, missingWorkspaceCount } = this.syncRegistry()
    return {
      activeCount,
      builtinActiveCount,
      totalSources: this.store.listSourcesSync().length,
      totalBindings: this.store.listBindingsSync().length,
      missingWorkspaceCount,
    }
  }

  async registerSource(input: UpsertScriptSourceInput): Promise<RegisteredScriptSource> {
    const ws = this.resolveWorkspace(input.workspaceId)
    if (!ws) {
      throw new Error(`Workspace not found: ${input.workspaceId}`)
    }
    const record = await this.store.upsertSource(input, ws.dir)
    this.configCache.delete(record.id)
    this.registry.clearHealth(record.id)
    this.syncRegistry()
    return record
  }

  async unregisterSource(id: string, opts: { removeBindings?: boolean } = {}): Promise<{ removed: boolean; removedBindings: number }> {
    const result = await this.store.removeSource(id, opts)
    if (result.removed) {
      this.configCache.delete(id)
      this.registry.clearHealth(id)
      this.syncRegistry()
    }
    return result
  }

  /**
   * Fork an official built-in script (`default/datafeeds/<id>.ts`) into a Coding
   * Workspace and register it with `override: true` so it immediately shadows
   * the shipped script.
   */
  async forkBuiltin(
    id: string,
    workspaceId: string,
    opts: { entry?: string; force?: boolean } = {},
  ): Promise<ForkBuiltinResult> {
    const spec = BUILTIN_SPEC_BY_ID.get(id)
    if (!spec) {
      const known = BUILTIN_DATAFEED_SPECS.map((s) => s.id).join(', ')
      throw new Error(`Unknown built-in datafeed "${id}". Official scripts: ${known}`)
    }
    if (!this.builtinDir) {
      throw new Error('Built-in datafeed directory is not configured')
    }
    const srcPath = join(this.builtinDir, spec.entry)
    if (!existsSync(srcPath)) {
      throw new Error(`Official script "${spec.entry}" not found at ${srcPath}`)
    }
    const ws = this.resolveWorkspace(workspaceId)
    if (!ws) {
      throw new Error(`Workspace not found: ${workspaceId}`)
    }
    const entry = normalizeAndValidateEntryPath(opts.entry?.trim() || `datafeeds/${spec.entry}`, ws.dir)
    const absPath = resolveEntryAbsPath(ws.dir, entry)
    if (existsSync(absPath) && !opts.force) {
      throw new Error(`Script already exists at "${entry}" in workspace "${ws.tag ?? ws.id}" (pass force=true or a different entry path)`)
    }
    await mkdir(dirname(absPath), { recursive: true })
    await copyFile(srcPath, absPath)

    const source = await this.store.upsertSource(
      {
        id: spec.id,
        workspaceId: ws.id,
        entry,
        displayName: `${spec.displayName} (Workspace Override)`,
        override: true,
        enabled: true,
      },
      ws.dir,
    )
    await this.store.setBuiltinEnabled(spec.id, true)
    this.configCache.delete(spec.id)
    this.registry.clearHealth(spec.id)
    this.syncRegistry()
    return { source, entry, absPath }
  }

  /** Drop a Workspace override for an official script and re-activate `default/datafeeds/<id>.ts`. */
  async restoreBuiltin(id: string): Promise<{ restored: boolean; hadOverride: boolean }> {
    const spec = BUILTIN_SPEC_BY_ID.get(id)
    if (!spec) {
      const known = BUILTIN_DATAFEED_SPECS.map((s) => s.id).join(', ')
      throw new Error(`Unknown built-in datafeed "${id}". Official scripts: ${known}`)
    }
    const { removed } = await this.store.removeSource(spec.id, { removeBindings: false })
    await this.store.setBuiltinEnabled(spec.id, true)
    this.configCache.delete(spec.id)
    this.registry.clearHealth(spec.id)
    this.syncRegistry()
    return { restored: true, hadOverride: removed }
  }

  /** Enable or disable any official script or Workspace script cleanly. */
  async setSourceEnabled(id: string, enabled: boolean): Promise<{ id: string; enabled: boolean }> {
    const existingWs = this.store.getSourceSync(id)
    const isBuiltin = BUILTIN_SPEC_BY_ID.has(id)
    if (!existingWs && !isBuiltin) {
      throw new Error(`Unknown datafeed source "${id}"`)
    }
    if (existingWs) {
      await this.store.setSourceEnabled(id, enabled)
    }
    if (isBuiltin) {
      await this.store.setBuiltinEnabled(id, enabled)
    }
    this.syncRegistry()
    return { id, enabled }
  }

  async bindAsset(input: UpsertAssetBindingInput): Promise<AssetDatafeedBinding> {
    return this.store.upsertBinding(input)
  }

  async unbindAsset(assetClass: AssetClass, symbol: string): Promise<boolean> {
    return this.store.removeBinding(assetClass, symbol)
  }

  resolveBinding(assetClass: AssetClass, symbol: string): ResolvedAssetBindingView | null {
    const binding = this.store.resolveBindingSync(assetClass, symbol)
    if (!binding) return null
    const source = this.store.getSourceSync(binding.sourceId)
    if (source && !source.enabled) return null
    const ws = source ? this.resolveWorkspace(source.workspaceId) : null
    return {
      binding,
      barId: formatBarId(binding.sourceId, binding.nativeSymbol),
      ...(source ? { source } : {}),
      ...(ws?.tag ? { workspaceTag: ws.tag } : {}),
      workspaceMissing: source ? !ws : false,
      health: this.getHealth(binding.sourceId),
    }
  }

  /** Search Project-level bound assets by symbol, nativeSymbol, displayName, or sourceId. */
  searchBindings(query: string): SearchSymbolResultItem[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const hits: SearchSymbolResultItem[] = []
    for (const binding of this.store.listBindingsSync()) {
      const wsSource = this.store.getSourceSync(binding.sourceId)
      if (wsSource && !wsSource.enabled) continue
      const haystack = [
        binding.symbol,
        binding.nativeSymbol,
        binding.displayName ?? '',
        binding.sourceId,
      ].join(' ').toLowerCase()
      if (!haystack.includes(q)) continue

      const builtin = BUILTIN_SPEC_BY_ID.get(binding.sourceId)
      const fullName = formatBarId(binding.sourceId, binding.nativeSymbol)
      const description = binding.displayName
        ?? (binding.nativeSymbol !== binding.symbol ? binding.nativeSymbol : binding.symbol)
      hits.push({
        symbol: binding.symbol,
        full_name: fullName,
        description,
        exchange: binding.sourceId,
        ticker: fullName,
        type: assetClassToTvType(binding.assetClass, binding.symbol),
        assetClass: binding.assetClass,
        barCapability: wsSource ? 'free' : (builtin?.barCapability ?? 'realtime'),
        sourceKind: wsSource ? 'custom' : (builtin ? 'vendor' : 'uta'),
        bound: true,
      })
    }
    return hits
  }

  getInventory(): {
    sources: ScriptSourceInventoryItem[]
    bindings: AssetDatafeedBinding[]
  } {
    const sources: ScriptSourceInventoryItem[] = this.store.listSourcesSync().map((source) => {
      const ws = this.resolveWorkspace(source.workspaceId)
      return {
        source,
        ...(ws?.tag ? { workspaceTag: ws.tag } : {}),
        ...(ws?.dir ? { workspaceDir: ws.dir } : {}),
        workspaceMissing: !ws,
        active: source.enabled && this.registeredIds.has(source.id) && Boolean(ws),
        health: this.getHealth(source.id),
      }
    })
    return {
      sources,
      bindings: this.store.listBindingsSync(),
    }
  }

  /** Unified catalog combining Official Scripts, Custom Workspace Scrapers, and live UTA feeds. */
  async getUnifiedCatalog(): Promise<UnifiedDatafeedCatalog> {
    const liveDescriptors = await this.registry.listSources()
    const liveById = new Map(liveDescriptors.map((d) => [d.id, d]))
    const wsSources = this.store.listSourcesSync()
    const wsById = new Map(wsSources.map((s) => [s.id, s]))

    const bindings: UnifiedDatafeedBindingSummary[] = this.store.listBindingsSync().map((binding) => {
      const wsSource = wsById.get(binding.sourceId)
      const builtin = BUILTIN_SPEC_BY_ID.get(binding.sourceId)
      const live = liveById.get(binding.sourceId)
      const ws = wsSource ? this.resolveWorkspace(wsSource.workspaceId) : null
      const sourceOrigin: UnifiedDatafeedOrigin = builtin
        ? 'builtin'
        : wsSource
          ? 'workspace'
          : 'uta'
      const sourceDisplayName = wsSource?.displayName
        ?? builtin?.displayName
        ?? live?.displayName
        ?? binding.sourceId
      return {
        assetKey: binding.assetKey,
        assetClass: binding.assetClass,
        symbol: binding.symbol,
        sourceId: binding.sourceId,
        nativeSymbol: binding.nativeSymbol,
        ...(binding.displayName ? { displayName: binding.displayName } : {}),
        barId: formatBarId(binding.sourceId, binding.nativeSymbol),
        updatedAt: binding.updatedAt,
        sourceOrigin,
        sourceDisplayName,
        ...(wsSource ? { workspaceId: wsSource.workspaceId } : {}),
        ...(ws?.tag ? { workspaceTag: ws.tag } : {}),
        workspaceMissing: wsSource ? !ws : false,
        health: this.getHealth(binding.sourceId),
      }
    })

    const bindingsBySource = new Map<string, UnifiedDatafeedBindingSummary[]>()
    for (const b of bindings) {
      const list = bindingsBySource.get(b.sourceId) ?? []
      list.push(b)
      bindingsBySource.set(b.sourceId, list)
    }

    const sources: UnifiedDatafeedCatalogItem[] = []

    // 1. Official built-in scripts (with optional Workspace override provenance).
    for (const spec of BUILTIN_DATAFEED_SPECS) {
      const overrideWs = wsById.get(spec.id)
      const isOverridden = Boolean(overrideWs?.override)
      const ws = overrideWs ? this.resolveWorkspace(overrideWs.workspaceId) : null
      const live = liveById.get(spec.id)
      const enabled = isOverridden ? Boolean(overrideWs?.enabled) : this.isBuiltinEnabled(spec)
      const active = isOverridden
        ? Boolean(overrideWs?.enabled && this.registeredIds.has(spec.id) && ws)
        : Boolean(enabled && this.registeredIds.has(spec.id))

      const scannerPresets = live?.scanner_presets
        ?? (spec.scannerPresets ? [...spec.scannerPresets] : undefined)
      sources.push({
        id: spec.id,
        origin: 'builtin',
        kind: isOverridden ? 'custom' : 'vendor',
        displayName: spec.displayName,
        description: spec.description,
        enabled,
        active,
        overridden: isOverridden,
        barCapability: spec.barCapability,
        supportedResolutions: live?.supported_resolutions ?? [...spec.supportedResolutions],
        supportsQuotes: live?.supports_quotes ?? Boolean(spec.supportsQuotes),
        supportsOptions: live?.supports_options ?? Boolean(spec.supportsOptions),
        supportsScanner: live?.supports_scanner ?? Boolean(spec.supportsScanner),
        ...(scannerPresets && scannerPresets.length > 0 ? { scannerPresets } : {}),
        defaultSampleSymbol: spec.defaultSampleSymbol,
        ...(spec.requiresApiKey ? { requiresApiKey: spec.requiresApiKey } : {}),
        ...(spec.requiresApiKey === 'fmp' ? { apiKeyConfigured: Boolean(this.getFmpApiKey?.()?.trim()) } : {}),
        entry: isOverridden ? overrideWs!.entry : spec.entry,
        ...(overrideWs?.runtime ? { runtime: overrideWs.runtime } : {}),
        ...(isOverridden ? { workspaceId: overrideWs!.workspaceId } : {}),
        ...(isOverridden && ws?.tag ? { workspaceTag: ws.tag } : {}),
        ...(isOverridden && ws?.dir ? { workspaceDir: ws.dir } : {}),
        ...(isOverridden ? { workspaceMissing: !ws } : {}),
        health: this.getHealth(spec.id),
        boundAssets: bindingsBySource.get(spec.id) ?? [],
      })
    }

    // 2. Custom Workspace scrapers (non-builtin IDs).
    for (const wsSource of wsSources) {
      if (BUILTIN_SPEC_BY_ID.has(wsSource.id) && wsSource.override) continue
      const ws = this.resolveWorkspace(wsSource.workspaceId)
      const live = liveById.get(wsSource.id)
      const boundAssets = bindingsBySource.get(wsSource.id) ?? []
      sources.push({
        id: wsSource.id,
        origin: 'workspace',
        kind: 'custom',
        displayName: wsSource.displayName ?? wsSource.id,
        enabled: wsSource.enabled,
        active: wsSource.enabled && this.registeredIds.has(wsSource.id) && Boolean(ws),
        overridden: false,
        barCapability: 'free',
        supportedResolutions: live?.supported_resolutions ?? [...SUPPORTED_RESOLUTIONS],
        supportsQuotes: Boolean(live?.supports_quotes),
        supportsOptions: Boolean(live?.supports_options),
        supportsScanner: Boolean(live?.supports_scanner),
        ...(live?.scanner_presets && live.scanner_presets.length > 0
          ? { scannerPresets: [...live.scanner_presets] }
          : {}),
        ...(boundAssets[0] ? { defaultSampleSymbol: boundAssets[0].nativeSymbol } : {}),
        entry: wsSource.entry,
        ...(wsSource.runtime ? { runtime: wsSource.runtime } : {}),
        workspaceId: wsSource.workspaceId,
        ...(ws?.tag ? { workspaceTag: ws.tag } : {}),
        ...(ws?.dir ? { workspaceDir: ws.dir } : {}),
        workspaceMissing: !ws,
        health: this.getHealth(wsSource.id),
        boundAssets,
      })
    }

    // 3. Live Broker UTA feeds.
    for (const desc of liveDescriptors) {
      if (desc.kind !== 'uta') continue
      sources.push({
        id: desc.id,
        origin: 'uta',
        kind: 'uta',
        displayName: desc.displayName,
        enabled: true,
        active: true,
        overridden: false,
        ...(desc.barCapability ? { barCapability: desc.barCapability } : {}),
        supportedResolutions: desc.supported_resolutions,
        supportsQuotes: desc.supports_quotes,
        supportsOptions: desc.supports_options,
        supportsScanner: desc.supports_scanner,
        ...(desc.scanner_presets && desc.scanner_presets.length > 0
          ? { scannerPresets: [...desc.scanner_presets] }
          : {}),
        health: this.getHealth(desc.id),
        boundAssets: bindingsBySource.get(desc.id) ?? [],
      })
    }

    return { sources, bindings }
  }

  async verifyScript(
    workspaceId: string,
    opts: Omit<VerifyScriptInput, 'workspaceDir'> & { runtime?: ScriptRuntimeKind },
  ): Promise<VerifyScriptReport> {
    const ws = this.resolveWorkspace(workspaceId)
    if (!ws) {
      throw new Error(`Workspace not found: ${workspaceId}`)
    }
    return verifyDatafeedScript({
      ...opts,
      workspaceDir: ws.dir,
    })
  }

  /** Run the contract verifier against any official or custom script by its `sourceId` and update health. */
  async verifySource(
    id: string,
    opts: {
      symbol?: string
      resolution?: string
      countBack?: number
      timeoutMs?: number
      allowEmpty?: boolean
      checkQuotes?: boolean
      checkDepth?: boolean
      checkScan?: boolean
    } = {},
  ): Promise<VerifyScriptReport> {
    const wsSource = this.store.getSourceSync(id)
    const builtin = BUILTIN_SPEC_BY_ID.get(id)
    if (!wsSource && !builtin) {
      throw new Error(`Unknown script datafeed source "${id}"`)
    }

    let workspaceDir: string
    let entry: string
    let runtime: ScriptRuntimeKind | undefined
    let timeoutMs: number | undefined

    if (wsSource) {
      const ws = this.resolveWorkspace(wsSource.workspaceId)
      if (!ws) {
        throw new Error(`Workspace "${wsSource.workspaceId}" for datafeed "${id}" is unavailable`)
      }
      workspaceDir = ws.dir
      entry = wsSource.entry
      runtime = wsSource.runtime
      timeoutMs = wsSource.timeoutMs
    } else {
      if (!this.builtinDir) {
        throw new Error('Built-in datafeed directory is not configured')
      }
      workspaceDir = this.builtinDir
      entry = builtin!.entry
    }

    const firstBinding = this.store.listBindingsSync().find((b) => b.sourceId === id)
    const symbol = opts.symbol?.trim() || firstBinding?.nativeSymbol || builtin?.defaultSampleSymbol
    if (!symbol) {
      throw new Error(`Symbol is required to verify "${id}" (no bound assets or default sample symbol found)`)
    }

    const report = await verifyDatafeedScript({
      workspaceDir,
      entry,
      symbol,
      resolution: opts.resolution ?? '1D',
      ...(opts.countBack !== undefined ? { countBack: opts.countBack } : {}),
      ...(runtime ? { runtime } : {}),
      timeoutMs: opts.timeoutMs ?? timeoutMs,
      ...(opts.allowEmpty ? { allowEmpty: true } : {}),
      ...(opts.checkQuotes ? { checkQuotes: true } : {}),
      ...(opts.checkDepth ? { checkDepth: true } : {}),
      ...(opts.checkScan !== undefined ? { checkScan: opts.checkScan } : {}),
      extraEnv: this.extraEnvForSource(id),
    })

    if (report.passed) {
      this.registry.recordHealthOk(id, report.durationMs)
    } else {
      this.registry.recordHealthError(
        id,
        {
          method: 'getBars',
          symbol,
          resolution: report.resolution,
          message: report.errors[0] ?? 'Verification failed',
          stderr: report.stderr,
          at: new Date().toISOString(),
        },
        report.durationMs,
      )
    }
    return report
  }

  /**
   * Run one sequential, rate-limit-safe background health sweep across active script datafeeds.
   *
   * Skips:
   * - disabled / inactive / missing-workspace feeds
   * - API-keyed / quota-limited feeds (e.g. `fmp`) so background checks never burn API quotas
   * - workspace-only feeds with no bound asset / sample symbol
   * - feeds whose passive or prior check is still within the freshness/backoff window
   */
  async runHealthSweep(opts: HealthMonitorOptions = {}): Promise<HealthSweepSummary> {
    if (this.activeSweepPromise) return this.activeSweepPromise

    const stepDelayMs = Math.max(0, opts.stepDelayMs ?? DEFAULT_HEALTH_STEP_DELAY_MS)
    const freshnessWindowMs = Math.max(0, opts.freshnessWindowMs ?? DEFAULT_HEALTH_FRESHNESS_WINDOW_MS)
    const brokenBackoffMs = Math.max(freshnessWindowMs, opts.brokenBackoffMs ?? DEFAULT_HEALTH_BROKEN_BACKOFF_MS)
    const probeTimeoutMs = Math.max(1_000, opts.probeTimeoutMs ?? DEFAULT_HEALTH_PROBE_TIMEOUT_MS)
    const generation = this.healthMonitorGeneration

    const task = (async (): Promise<HealthSweepSummary> => {
      const checked: string[] = []
      const skipped: string[] = []
      const passed: string[] = []
      const failed: string[] = []

      const catalog = await this.getUnifiedCatalog()
      const scriptSources = catalog.sources.filter(
        (s) => s.origin === 'builtin' || s.origin === 'workspace',
      )

      for (const item of scriptSources) {
        if (generation !== this.healthMonitorGeneration) break

        if (!item.active || !item.enabled || item.workspaceMissing || item.requiresApiKey || !item.defaultSampleSymbol) {
          skipped.push(item.id)
          continue
        }

        const health = this.getHealth(item.id)
        const now = Date.now()
        if (health.status === 'healthy' && health.lastOkAt) {
          const age = now - Date.parse(health.lastOkAt)
          if (Number.isFinite(age) && age >= 0 && age < freshnessWindowMs) {
            skipped.push(item.id)
            continue
          }
        } else if (health.status === 'broken' && health.lastErrorAt) {
          const age = now - Date.parse(health.lastErrorAt)
          const cooldown = health.consecutiveFailures >= 3 ? brokenBackoffMs : freshnessWindowMs
          if (Number.isFinite(age) && age >= 0 && age < cooldown) {
            skipped.push(item.id)
            continue
          }
        }

        if (checked.length > 0 && stepDelayMs > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, stepDelayMs)
            timer.unref?.()
          })
          if (generation !== this.healthMonitorGeneration) break
        }

        checked.push(item.id)
        try {
          const report = await this.verifySource(item.id, {
            symbol: item.defaultSampleSymbol,
            resolution: '1D',
            countBack: 5,
            timeoutMs: probeTimeoutMs,
            checkScan: false,
          })
          if (report.passed) passed.push(item.id)
          else failed.push(item.id)
        } catch {
          failed.push(item.id)
        }
      }

      return { checked, skipped, passed, failed }
    })().finally(() => {
      if (this.activeSweepPromise === task) this.activeSweepPromise = null
    })

    this.activeSweepPromise = task
    return task
  }

  /** Start the passive-first periodic background health probe (idempotent). */
  startHealthMonitor(opts: HealthMonitorOptions = {}): void {
    this.stopHealthMonitor()
    const intervalMs = Math.max(5_000, opts.intervalMs ?? DEFAULT_HEALTH_INTERVAL_MS)
    const initialDelayMs = Math.max(0, opts.initialDelayMs ?? DEFAULT_HEALTH_INITIAL_DELAY_MS)
    const generation = this.healthMonitorGeneration

    this.healthInitialTimer = setTimeout(() => {
      this.healthInitialTimer = null
      if (generation !== this.healthMonitorGeneration) return
      void this.runHealthSweep(opts).catch(() => undefined)
    }, initialDelayMs)
    this.healthInitialTimer.unref?.()

    this.healthIntervalTimer = setInterval(() => {
      if (generation !== this.healthMonitorGeneration) return
      void this.runHealthSweep(opts).catch(() => undefined)
    }, intervalMs)
    this.healthIntervalTimer.unref?.()
  }

  /** Stop the periodic background health monitor and cancel any pending probes. */
  stopHealthMonitor(): void {
    this.healthMonitorGeneration++
    if (this.healthInitialTimer) {
      clearTimeout(this.healthInitialTimer)
      this.healthInitialTimer = null
    }
    if (this.healthIntervalTimer) {
      clearInterval(this.healthIntervalTimer)
      this.healthIntervalTimer = null
    }
  }
}

export function createScriptDatafeedManager(deps: ScriptDatafeedManagerDeps): ScriptDatafeedManager {
  return new ScriptDatafeedManager(deps)
}
