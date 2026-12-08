/**
 * ScriptDatafeedManager — bridges Project-level custom source registry & asset
 * bindings (`$OPENALICE_HOME/data/datafeeds.json`), owning Coding Workspaces,
 * isolated script execution, per-source health tracking, and `DatafeedRegistry`.
 *
 * Keeps `domain/` decoupled from `workspaces/` via a structural `WorkspaceInfoResolver`.
 */

import type { AssetClass } from '../aggregate-search.js'
import { formatBarId } from '../bars/types.js'
import type {
  Datafeed,
  DatafeedConfiguration,
  DatafeedRegistry,
  DepthSnapshot,
  HistoryResult,
  LibrarySymbolInfo,
  PeriodParams,
  QuoteData,
  ResolutionString,
  ResolveSymbolHint,
  SearchSymbolResultItem,
  SearchSymbolsOpts,
} from './types.js'
import { SUPPORTED_RESOLUTIONS, parseResolution } from './udf.js'
import { assetClassToTvType } from './adapters/vendor-datafeed.js'
import type { ScriptDatafeedMethod, ScriptRuntimeKind } from './script-protocol.js'
import { runDatafeedScript, ScriptExecError } from './script-runner.js'
import {
  ScriptDatafeedStore,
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

export interface ScriptSourceHealthError {
  readonly method: ScriptDatafeedMethod
  readonly symbol?: string
  readonly resolution?: string
  readonly message: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly at: string
}

export interface ScriptSourceHealth {
  readonly status: 'unknown' | 'healthy' | 'broken'
  readonly consecutiveFailures: number
  readonly lastOkAt?: string
  readonly lastErrorAt?: string
  readonly lastDurationMs?: number
  readonly lastError?: ScriptSourceHealthError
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

export interface ScriptDatafeedManagerDeps {
  readonly filePath: string
  readonly datafeedRegistry: DatafeedRegistry
  readonly resolveWorkspace: WorkspaceInfoResolver
}

function defaultConfig(): DatafeedConfiguration {
  return {
    supported_resolutions: [...SUPPORTED_RESOLUTIONS],
    supports_search: false,
    supports_quotes: false,
    supports_depth: false,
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
  source: RegisteredScriptSource,
  nativeSymbol: string,
  hint?: ResolveSymbolHint,
  resolutions: ResolutionString[] = [...SUPPORTED_RESOLUTIONS],
): LibrarySymbolInfo {
  const fullName = formatBarId(source.id, nativeSymbol)
  const hasIntraday = resolutions.some((r) => r !== '1D' && r !== '1W')
  return {
    name: nativeSymbol,
    ticker: fullName,
    full_name: fullName,
    description: `${nativeSymbol} (${source.displayName ?? source.id})`,
    type: assetClassToTvType(hint?.assetClass ?? 'unknown'),
    exchange: source.id,
    listed_exchange: source.id,
    timezone: 'Etc/UTC',
    session: '24x7',
    minmov: 1,
    pricescale: 100,
    has_intraday: hasIntraday,
    has_daily: resolutions.includes('1D'),
    has_weekly_and_monthly: resolutions.includes('1W'),
    supported_resolutions: resolutions,
    data_status: 'delayed_streaming',
    sourceId: source.id,
    nativeSymbol,
    ...(hint?.assetClass ? { assetClass: hint.assetClass } : { assetClass: 'unknown' }),
    barCapability: 'free',
    sourceKind: 'custom',
  }
}

export class ScriptDatafeedManager {
  readonly store: ScriptDatafeedStore
  private readonly registeredIds = new Set<string>()
  private readonly healthBySource = new Map<string, ScriptSourceHealth>()
  private readonly registry: DatafeedRegistry
  private readonly resolveWorkspace: WorkspaceInfoResolver

  constructor(deps: ScriptDatafeedManagerDeps) {
    this.store = new ScriptDatafeedStore(deps.filePath)
    this.registry = deps.datafeedRegistry
    this.resolveWorkspace = deps.resolveWorkspace
  }

  getHealth(sourceId: string): ScriptSourceHealth {
    return this.healthBySource.get(sourceId) ?? { status: 'unknown', consecutiveFailures: 0 }
  }

  private recordOk(sourceId: string, durationMs: number): void {
    const prev = this.healthBySource.get(sourceId)
    this.healthBySource.set(sourceId, {
      status: 'healthy',
      consecutiveFailures: 0,
      lastOkAt: new Date().toISOString(),
      ...(prev?.lastErrorAt ? { lastErrorAt: prev.lastErrorAt } : {}),
      lastDurationMs: durationMs,
    })
  }

  private recordFailure(
    sourceId: string,
    method: ScriptDatafeedMethod,
    err: unknown,
    context: { symbol?: string; resolution?: string } = {},
  ): void {
    const prev = this.healthBySource.get(sourceId)
    const now = new Date().toISOString()
    const execErr = err instanceof ScriptExecError ? err : null
    const message = err instanceof Error ? err.message : String(err)
    this.healthBySource.set(sourceId, {
      status: 'broken',
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      ...(prev?.lastOkAt ? { lastOkAt: prev.lastOkAt } : {}),
      lastErrorAt: now,
      ...(execErr ? { lastDurationMs: execErr.diagnostic.durationMs } : {}),
      lastError: {
        method,
        ...(context.symbol ? { symbol: context.symbol } : {}),
        ...(context.resolution ? { resolution: context.resolution } : {}),
        message,
        stderr: execErr?.diagnostic.stderr ?? '',
        exitCode: execErr?.diagnostic.exitCode ?? null,
        timedOut: execErr?.diagnostic.timedOut ?? false,
        at: now,
      },
    })
  }

  private buildAdapter(source: RegisteredScriptSource): Datafeed {
    const manager = this

    const exec = async (
      method: ScriptDatafeedMethod,
      params: Record<string, unknown>,
      context: { symbol?: string; resolution?: string } = {},
    ) => {
      const ws = manager.resolveWorkspace(source.workspaceId)
      if (!ws) {
        const missingErr = new ScriptExecError(
          `Workspace "${source.workspaceId}" for custom datafeed "${source.id}" is unavailable`,
          {
            sourceId: source.id,
            workspaceId: source.workspaceId,
            entry: source.entry,
            method,
            command: [],
            exitCode: null,
            timedOut: false,
            durationMs: 0,
            stderr: '',
          },
        )
        manager.recordFailure(source.id, method, missingErr, context)
        throw missingErr
      }
      try {
        const result = await runDatafeedScript({
          workspaceDir: ws.dir,
          entry: source.entry,
          method,
          params,
          runtime: source.runtime ?? 'auto',
          timeoutMs: source.timeoutMs,
          sourceId: source.id,
          workspaceId: source.workspaceId,
        })
        manager.recordOk(source.id, result.durationMs)
        return result
      } catch (err) {
        if (!(err instanceof ScriptExecError && err.unsupported)) {
          manager.recordFailure(source.id, method, err, context)
        }
        throw err
      }
    }

    const feed: Datafeed = {
      id: source.id,
      kind: 'custom',
      displayName: source.displayName ?? source.id,
      barCapability: 'free',

      async getConfig(): Promise<DatafeedConfiguration> {
        try {
          const res = await exec('getConfig', {})
          const raw = res.data as Record<string, unknown> | undefined
          if (!raw || typeof raw !== 'object') return defaultConfig()
          return {
            supported_resolutions: normalizeResolutions(raw['supported_resolutions']),
            supports_search: Boolean(raw['supports_search']),
            supports_quotes: Boolean(raw['supports_quotes']),
            supports_depth: Boolean(raw['supports_depth']),
            ...(typeof raw['supports_marks'] === 'boolean' ? { supports_marks: raw['supports_marks'] } : {}),
          }
        } catch (err) {
          if (err instanceof ScriptExecError && err.unsupported) return defaultConfig()
          // getConfig is probed during inventory listing; degrade gracefully to default config
          // while preserving health diagnostics on getBars/resolveSymbol.
          return defaultConfig()
        }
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
            const fullName = formatBarId(source.id, sym)
            out.push({
              symbol: sym,
              full_name: fullName,
              description: typeof rec['description'] === 'string' && rec['description'].trim()
                ? rec['description'].trim()
                : sym,
              exchange: source.id,
              ticker: fullName,
              type: typeof rec['type'] === 'string' && rec['type'].trim() ? rec['type'].trim() : 'stock',
              assetClass: (typeof rec['assetClass'] === 'string' ? rec['assetClass'] : 'unknown') as SearchSymbolResultItem['assetClass'],
              barCapability: 'free',
              sourceKind: 'custom',
            })
          }
          return out
        } catch (err) {
          if (err instanceof ScriptExecError && err.unsupported) return []
          return []
        }
      },

      async resolveSymbol(nativeSymbol: string, hint?: ResolveSymbolHint): Promise<LibrarySymbolInfo> {
        const fallback = buildFallbackSymbolInfo(source, nativeSymbol, hint)
        try {
          const res = await exec('resolveSymbol', {
            symbol: nativeSymbol,
            ...(hint?.assetClass ? { assetClass: hint.assetClass } : {}),
          }, { symbol: nativeSymbol })
          const raw = res.data as Record<string, unknown> | undefined
          if (!raw || typeof raw !== 'object') return fallback
          const resolutions = raw['supported_resolutions']
            ? normalizeResolutions(raw['supported_resolutions'])
            : fallback.supported_resolutions
          const sym = typeof raw['name'] === 'string' && raw['name'].trim() ? raw['name'].trim() : nativeSymbol
          const fullName = formatBarId(source.id, nativeSymbol)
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
            sourceId: source.id,
            nativeSymbol,
            sourceKind: 'custom',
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
          ...(periodParams.countBack !== undefined ? { countBack: periodParams.countBack } : {}),
          ...(periodParams.firstDataRequest !== undefined ? { firstDataRequest: periodParams.firstDataRequest } : {}),
          ...(periodParams.explicitStartDate ? { explicitStartDate: periodParams.explicitStartDate } : {}),
          ...(periodParams.explicitEndDate ? { explicitEndDate: periodParams.explicitEndDate } : {}),
        }, { symbol: symbolInfo.nativeSymbol, resolution })

        const payload = res.data as Record<string, unknown> | undefined
        const rawBars = Array.isArray(payload) ? payload : payload?.['bars']
        const { bars, errors } = validateRawBars(rawBars)
        if (errors.length > 0) {
          const validationErr = new ScriptExecError(
            `Custom datafeed "${source.id}" returned invalid bars: ${errors[0]}`,
            {
              sourceId: source.id,
              workspaceId: source.workspaceId,
              entry: source.entry,
              method: 'getBars',
              command: res.command,
              exitCode: 0,
              timedOut: false,
              durationMs: res.durationMs,
              stderr: res.stderr,
            },
          )
          manager.recordFailure(source.id, 'getBars', validationErr, { symbol: symbolInfo.nativeSymbol, resolution })
          throw validationErr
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
        const res = await exec('getDepth', { symbol: symbolInfo.nativeSymbol }, { symbol: symbolInfo.nativeSymbol })
        const raw = res.data as Record<string, unknown> | undefined
        if (!raw || !Array.isArray(raw['asks']) || !Array.isArray(raw['bids'])) {
          throw new Error(`Custom datafeed "${source.id}" returned invalid depth snapshot`)
        }
        return {
          snapshot: raw['snapshot'] !== false,
          asks: raw['asks'] as DepthSnapshot['asks'],
          bids: raw['bids'] as DepthSnapshot['bids'],
        }
      },
    }

    return feed
  }

  /** Synchronize `DatafeedRegistry` with the current in-memory store. */
  private syncRegistry(): { activeCount: number; missingWorkspaceCount: number } {
    for (const prevId of this.registeredIds) {
      this.registry.unregister(prevId)
    }
    this.registeredIds.clear()

    let activeCount = 0
    let missingWorkspaceCount = 0

    for (const source of this.store.listSourcesSync()) {
      if (!source.enabled) continue
      const ws = this.resolveWorkspace(source.workspaceId)
      if (!ws) missingWorkspaceCount++
      // Still register so bindings referencing it surface an actionable diagnostic
      // ("Workspace X unavailable") rather than silently falling back to an unrelated vendor.
      this.registry.register(this.buildAdapter(source), { override: source.override === true })
      this.registeredIds.add(source.id)
      if (ws) activeCount++
    }

    return { activeCount, missingWorkspaceCount }
  }

  async reload(): Promise<{ activeCount: number; totalSources: number; totalBindings: number; missingWorkspaceCount: number }> {
    await this.store.load()
    const { activeCount, missingWorkspaceCount } = this.syncRegistry()
    return {
      activeCount,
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
    // Reset stale failure state when re-registered/updated.
    this.healthBySource.delete(record.id)
    this.syncRegistry()
    return record
  }

  async unregisterSource(id: string, opts: { removeBindings?: boolean } = {}): Promise<{ removed: boolean; removedBindings: number }> {
    const result = await this.store.removeSource(id, opts)
    if (result.removed) {
      this.healthBySource.delete(id)
      this.syncRegistry()
    }
    return result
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
      ...(source ? { health: this.getHealth(source.id) } : {}),
    }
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
}

export function createScriptDatafeedManager(deps: ScriptDatafeedManagerDeps): ScriptDatafeedManager {
  return new ScriptDatafeedManager(deps)
}
