/**
 * ScriptNewsfeedManager — unified hot-scraper runtime and scheduler for:
 *  1. Official shipped Newsfeed scripts (`default/newsfeeds/*.ts`)
 *  2. Custom & Forked Coding-Workspace scrapers (`$OPENALICE_HOME/data/newsfeeds.json`)
 *  3. Zero-code RSS/Atom feed subscriptions (`$OPENALICE_HOME/data/config/news.json`)
 *
 * Supports dual script execution modes:
 *  - `poll` (default, zero resident memory): script returns `{ items, cursor, nextPollMs }`
 *    to control its own adaptive polling timer.
 *  - `stream` (resident NDJSON daemon): long-lived process for WebSocket/SSE feeds,
 *    with automatic `fs.watch` hot-restart on file edit and crash backoff supervision.
 */

import { existsSync, watch, type FSWatcher } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fetchAndParseFeed } from '../collector/rss-parser.js'
import type { NewsCollectorConfig } from '../config.js'
import { computeDedupKey, type NewsCollectorStore } from '../store.js'
import type { NewsImportance, NewsRecord, NewsSentiment, RSSFeedConfig } from '../types.js'
import {
  DEFAULT_NEWSFEED_POLL_MS,
  clampNewsfeedPollMs,
  isValidSourceId,
  type NormalizedScriptNewsItem,
  type ScriptNewsfeedConfig,
  type ScriptNewsfeedMethod,
  type ScriptNewsfeedMode,
  type ScriptNewsfeedWatchlistHint,
  type ScriptRuntimeKind,
} from './script-protocol.js'
import {
  NewsScriptExecError,
  runNewsfeedScript,
  spawnNewsfeedStream,
  type NewsStreamHandle,
} from './script-runner.js'
import {
  ScriptNewsfeedStore,
  normalizeAndValidateEntryPath,
  resolveEntryAbsPath,
  type RegisteredNewsScriptSource,
  type UpsertNewsScriptSourceInput,
} from './script-store.js'
import {
  validateRawNewsItems,
  verifyNewsfeedScript,
  type VerifyNewsScriptInput,
  type VerifyNewsScriptReport,
} from './script-verifier.js'

export interface NewsWorkspaceInfo {
  readonly id: string
  readonly dir: string
  readonly tag?: string
}

export type NewsWorkspaceResolver = (workspaceId: string) => NewsWorkspaceInfo | null

export interface NewsfeedHealthError {
  readonly message: string
  readonly method: ScriptNewsfeedMethod | 'rss'
  readonly at: string
  readonly exitCode?: number | null
  readonly timedOut?: boolean
  readonly stderr?: string
}

export interface NewsfeedHealth {
  readonly status: 'healthy' | 'broken' | 'unverified'
  readonly consecutiveFailures: number
  readonly lastCheckedAt?: string
  readonly lastSuccessAt?: string
  readonly nextPollAt?: string
  readonly lastItemCount?: number
  readonly lastIngestedCount?: number
  readonly streamRunning?: boolean
  readonly lastError?: NewsfeedHealthError
}

export interface BuiltinNewsfeedSpec {
  readonly id: 'yfinance' | 'cls' | 'jin10' | 'eastmoney' | 'fomc' | 'gelonghui' | 'fmp'
  readonly entry: string
  readonly displayName: string
  readonly description: string
  readonly mode: ScriptNewsfeedMode
  readonly defaultPollMs: number
  readonly categories: readonly string[]
  readonly supportsSearch?: boolean
  readonly supportsWatchlist?: boolean
  readonly defaultSampleSymbol?: string
  readonly requiresApiKey?: 'fmp'
  readonly defaultEnabled: boolean
}

export const BUILTIN_NEWSFEED_SPECS: readonly BuiltinNewsfeedSpec[] = [
  {
    id: 'cls',
    entry: 'cls.ts',
    displayName: 'CLS Telegraph (财联社电报)',
    description: '7×24 China & global market telegraph with red-alert importance and theme tags',
    mode: 'poll',
    defaultPollMs: 60_000,
    categories: ['a-shares', 'macro', 'themes'],
    defaultEnabled: true,
  },
  {
    id: 'jin10',
    entry: 'jin10.ts',
    displayName: 'Jin10 Flash (金十数据快讯)',
    description: '7×24 global macro, central banks, FX, gold, and commodities flash stream',
    mode: 'poll',
    defaultPollMs: 60_000,
    categories: ['macro', 'fx', 'futures', 'bonds'],
    defaultEnabled: true,
  },
  {
    id: 'eastmoney',
    entry: 'eastmoney.ts',
    displayName: 'Eastmoney 7×24 & Equity News (东方财富)',
    description: 'China A-share & Hong Kong 7×24 dispatches plus Watchlist and per-ticker stock news',
    mode: 'poll',
    defaultPollMs: 120_000,
    categories: ['a-shares', 'hk'],
    supportsSearch: true,
    supportsWatchlist: true,
    defaultSampleSymbol: '600519',
    defaultEnabled: true,
  },
  {
    id: 'yfinance',
    entry: 'yfinance.ts',
    displayName: 'Yahoo Finance News',
    description: 'US & global market headlines plus Watchlist ticker news and on-demand symbol search',
    mode: 'poll',
    defaultPollMs: 180_000,
    categories: ['markets', 'us'],
    supportsSearch: true,
    supportsWatchlist: true,
    defaultSampleSymbol: 'AAPL',
    defaultEnabled: true,
  },
  {
    id: 'fomc',
    entry: 'fomc.ts',
    displayName: 'Federal Reserve FOMC Documents',
    description: 'Official FOMC monetary policy statements, minutes, projections, and press releases',
    mode: 'poll',
    defaultPollMs: 1_800_000,
    categories: ['macro', 'us', 'bonds'],
    defaultEnabled: true,
  },
  {
    id: 'gelonghui',
    entry: 'gelonghui.ts',
    displayName: 'Gelonghui Live (格隆汇实时快讯)',
    description: '7×24 Hong Kong, US, China ADR, and A-share real-time market dispatches',
    mode: 'poll',
    defaultPollMs: 90_000,
    categories: ['hk', 'china-concepts', 'us', 'a-shares'],
    defaultEnabled: false,
  },
  {
    id: 'fmp',
    entry: 'fmp.ts',
    displayName: 'Financial Modeling Prep News',
    description: 'Global news, press releases, equities, FX, crypto & company news (API key required)',
    mode: 'poll',
    defaultPollMs: 300_000,
    categories: ['markets', 'us', 'crypto', 'fx'],
    supportsSearch: true,
    supportsWatchlist: true,
    defaultSampleSymbol: 'AAPL',
    requiresApiKey: 'fmp',
    defaultEnabled: false,
  },
] as const

const BUILTIN_NEWS_SPEC_BY_ID = new Map<string, BuiltinNewsfeedSpec>(
  BUILTIN_NEWSFEED_SPECS.map((s) => [s.id, s]),
)

export function getBuiltinNewsfeedSpec(id: string): BuiltinNewsfeedSpec | undefined {
  return BUILTIN_NEWS_SPEC_BY_ID.get(id)
}

export type UnifiedNewsfeedOrigin = 'builtin' | 'workspace'

export interface UnifiedNewsfeedCatalogItem {
  readonly id: string
  readonly origin: UnifiedNewsfeedOrigin
  readonly displayName: string
  readonly description?: string
  readonly mode: ScriptNewsfeedMode
  readonly pollIntervalMs: number
  readonly categories: string[]
  readonly supportsSearch: boolean
  readonly supportsWatchlist: boolean
  readonly enabled: boolean
  readonly active: boolean
  readonly overridden: boolean
  readonly requiresApiKey?: 'fmp'
  readonly apiKeyConfigured?: boolean
  readonly defaultSampleSymbol?: string
  readonly workspaceId?: string
  readonly workspaceTag?: string
  readonly entry?: string
  readonly runtime?: ScriptRuntimeKind
  readonly workspaceMissing?: boolean
  readonly scriptMissing?: boolean
  readonly disabledReason?: string
  readonly cursor?: string | null
  readonly health: NewsfeedHealth
}

export interface UnifiedRssFeedCatalogItem {
  readonly id: string
  readonly source: string
  readonly name: string
  readonly url: string
  readonly categories: string[]
  readonly description?: string
  readonly enabled: boolean
  readonly active: boolean
  readonly health: NewsfeedHealth
}

export interface UnifiedNewsfeedCatalog {
  readonly enabled: boolean
  readonly intervalMinutes: number
  readonly retentionDays: number
  readonly maxInMemory: number
  readonly sources: UnifiedNewsfeedCatalogItem[]
  readonly rssFeeds: UnifiedRssFeedCatalogItem[]
}

export interface PullNewsfeedResult {
  readonly id: string
  readonly fetched: number
  readonly ingested: number
  readonly durationMs: number
  readonly nextPollMs?: number
  readonly cursor?: string | null
}

export interface SearchNewsOptions {
  readonly symbol?: string
  readonly keyword?: string
  readonly sourceId?: string
  readonly limit?: number
}

export interface SearchNewsResultItem {
  readonly id?: number
  readonly title: string
  readonly content: string
  readonly time: string
  readonly source: string | null
  readonly feedId: string
  readonly link: string | null
  readonly categories: string[]
  readonly symbols: string[]
  readonly importance: NewsImportance | null
  readonly sentiment: NewsSentiment | null
  readonly image: string | null
}

export interface SearchNewsResult {
  readonly items: SearchNewsResultItem[]
  readonly ingested: number
  readonly queriedSources: string[]
  readonly errors: Array<{ sourceId: string; error: string }>
}

export interface ForkBuiltinNewsfeedResult {
  readonly id: string
  readonly workspaceId: string
  readonly entry: string
  readonly absPath: string
  readonly source: RegisteredNewsScriptSource
}

export interface ScriptNewsfeedManagerDeps {
  readonly filePath: string
  readonly builtinDir?: string
  readonly newsStore: NewsCollectorStore
  readonly resolveWorkspace: NewsWorkspaceResolver
  readonly getFmpApiKey?: () => string | undefined
  readonly getWatchlist?: () => ReadonlyArray<ScriptNewsfeedWatchlistHint>
  readonly getNewsConfig: () => NewsCollectorConfig
  readonly persistNewsConfig?: (next: NewsCollectorConfig) => Promise<void>
  readonly onIngested?: (record: NewsRecord) => void | Promise<void>
}

interface ActiveResolvedScriptTarget {
  readonly id: string
  readonly displayName: string
  readonly workspaceDir: string
  readonly workspaceId?: string
  readonly entry: string
  readonly absPath: string
  readonly mode: ScriptNewsfeedMode
  readonly basePollMs: number
  readonly userOverridePollMs?: number
  readonly runtime?: ScriptRuntimeKind
  readonly timeoutMs?: number
  readonly categories: readonly string[]
  readonly supportsSearch: boolean
  readonly supportsWatchlist: boolean
  readonly extraEnv?: Record<string, string>
}

interface PollWorkerState {
  timer: ReturnType<typeof setTimeout> | null
  stopped: boolean
  targetKey: string
}

interface StreamWorkerState {
  handle: NewsStreamHandle | null
  watcher: FSWatcher | null
  watchDebounce: ReturnType<typeof setTimeout> | null
  restartTimer: ReturnType<typeof setTimeout> | null
  stopped: boolean
  targetKey: string
}

function defaultHealth(): NewsfeedHealth {
  return { status: 'unverified', consecutiveFailures: 0 }
}

export class ScriptNewsfeedManager {
  readonly store: ScriptNewsfeedStore
  private readonly builtinDir: string | null
  private readonly newsStore: NewsCollectorStore
  private readonly resolveWorkspace: NewsWorkspaceResolver
  private readonly getFmpApiKey: () => string | undefined
  private readonly getWatchlist: () => ReadonlyArray<ScriptNewsfeedWatchlistHint>
  private readonly getNewsConfig: () => NewsCollectorConfig
  private readonly persistNewsConfig?: (next: NewsCollectorConfig) => Promise<void>
  private readonly onIngested?: (record: NewsRecord) => void | Promise<void>

  private readonly healthById = new Map<string, NewsfeedHealth>()
  private readonly dynamicConfigById = new Map<string, ScriptNewsfeedConfig>()
  private readonly pollWorkers = new Map<string, PollWorkerState>()
  private readonly streamWorkers = new Map<string, StreamWorkerState>()
  private readonly inFlightPolls = new Map<string, Promise<PullNewsfeedResult>>()

  private rssTimer: ReturnType<typeof setInterval> | null = null
  private rssIntervalMsApplied = 0
  private rssInFlight: Promise<{ fetched: number; ingested: number }> | null = null
  private running = false

  constructor(deps: ScriptNewsfeedManagerDeps) {
    this.store = new ScriptNewsfeedStore(deps.filePath)
    this.builtinDir = deps.builtinDir ?? null
    this.newsStore = deps.newsStore
    this.resolveWorkspace = deps.resolveWorkspace
    this.getFmpApiKey = deps.getFmpApiKey ?? (() => undefined)
    this.getWatchlist = deps.getWatchlist ?? (() => [])
    this.getNewsConfig = deps.getNewsConfig
    this.persistNewsConfig = deps.persistNewsConfig
    this.onIngested = deps.onIngested
  }

  /** Reload `$OPENALICE_HOME/data/newsfeeds.json` and reconcile active background workers. */
  async reload(): Promise<{ loaded: number; activeScripts: number; activeRss: number }> {
    await this.store.load()
    return this.reconcile()
  }

  /** Start background self-paced script workers + RSS loop. */
  start(): void {
    if (this.running) return
    this.running = true
    this.reconcile()
  }

  /** Stop all timers, file watchers, and resident stream subprocesses. */
  async stop(): Promise<void> {
    this.running = false
    this.stopRssLoop()
    for (const id of [...this.pollWorkers.keys()]) {
      this.stopPollWorker(id)
    }
    const streamStops: Promise<void>[] = []
    for (const id of [...this.streamWorkers.keys()]) {
      streamStops.push(this.stopStreamWorker(id))
    }
    await Promise.allSettled(streamStops)
  }

  /** Re-sync background workers after config edits (FMP API key, news.json changes, Workspace availability). */
  reconcile(): { loaded: number; activeScripts: number; activeRss: number } {
    const cfg = this.getNewsConfig()
    this.newsStore.updateLimits({
      maxInMemory: cfg.maxInMemory,
      retentionDays: cfg.retentionDays,
    })

    const targets = cfg.enabled !== false ? this.resolveActiveScriptTargets() : new Map<string, ActiveResolvedScriptTarget>()
    const activeRssFeeds = cfg.enabled !== false
      ? cfg.feeds.filter((f) => f.enabled !== false)
      : []

    if (!this.running || cfg.enabled === false) {
      this.stopRssLoop()
      for (const id of [...this.pollWorkers.keys()]) this.stopPollWorker(id)
      for (const id of [...this.streamWorkers.keys()]) void this.stopStreamWorker(id)
      return {
        loaded: this.store.listSources().length,
        activeScripts: targets.size,
        activeRss: activeRssFeeds.length,
      }
    }

    // Reconcile script workers
    for (const id of [...this.pollWorkers.keys()]) {
      const target = targets.get(id)
      if (!target || target.mode !== 'poll') {
        this.stopPollWorker(id)
      }
    }
    for (const id of [...this.streamWorkers.keys()]) {
      const target = targets.get(id)
      if (!target || target.mode !== 'stream') {
        void this.stopStreamWorker(id)
      }
    }

    let staggerIdx = 0
    for (const [id, target] of targets) {
      const key = this.computeTargetKey(target)
      if (target.mode === 'stream') {
        const existing = this.streamWorkers.get(id)
        if (!existing || existing.targetKey !== key) {
          void this.stopStreamWorker(id).then(() => {
            if (this.running) this.startStreamWorker(target, key)
          })
        }
      } else {
        const existing = this.pollWorkers.get(id)
        if (!existing || existing.targetKey !== key) {
          this.stopPollWorker(id)
          this.startPollWorker(target, key, staggerIdx * 350)
          staggerIdx += 1
        }
      }
    }

    // Reconcile RSS loop
    const desiredRssIntervalMs = Math.max(60_000, (cfg.intervalMinutes || 10) * 60_000)
    if (activeRssFeeds.length === 0) {
      this.stopRssLoop()
    } else if (!this.rssTimer || this.rssIntervalMsApplied !== desiredRssIntervalMs) {
      this.stopRssLoop()
      this.rssIntervalMsApplied = desiredRssIntervalMs
      void this.pullAllRssFeeds().catch((err: unknown) => {
        console.warn('[newsfeed] initial RSS fetch failed:', err instanceof Error ? err.message : err)
      })
      this.rssTimer = setInterval(() => {
        void this.pullAllRssFeeds().catch((err: unknown) => {
          console.warn('[newsfeed] periodic RSS fetch failed:', err instanceof Error ? err.message : err)
        })
      }, desiredRssIntervalMs)
    }

    return {
      loaded: this.store.listSources().length,
      activeScripts: targets.size,
      activeRss: activeRssFeeds.length,
    }
  }

  getHealth(id: string): NewsfeedHealth {
    return this.healthById.get(id) ?? defaultHealth()
  }

  getUnifiedCatalog(): UnifiedNewsfeedCatalog {
    const cfg = this.getNewsConfig()
    const masterEnabled = cfg.enabled !== false
    const customSources = this.store.listSources()
    const customById = new Map(customSources.map((s) => [s.id, s]))
    const activeTargets = this.resolveActiveScriptTargets()
    const catalogSources: UnifiedNewsfeedCatalogItem[] = []

    // 1. Official built-in script newsfeeds (with optional Workspace fork overrides)
    for (const spec of BUILTIN_NEWSFEED_SPECS) {
      if (!this.builtinDir && !customById.has(spec.id)) continue
      const custom = customById.get(spec.id)
      const isOverridden = Boolean(custom && custom.override === true)
      const apiKeyConfigured = spec.requiresApiKey === 'fmp' ? Boolean(this.getFmpApiKey()?.trim()) : undefined
      const cursorRec = this.store.getCursor(spec.id)
      const dynCfg = this.dynamicConfigById.get(spec.id)

      if (isOverridden && custom) {
        const ws = this.resolveWorkspace(custom.workspaceId)
        const workspaceMissing = ws === null
        const absPath = ws ? resolveEntryAbsPath(ws.dir, custom.entry) : null
        const scriptMissing = Boolean(ws && absPath && !existsSync(absPath))
        const enabled = custom.enabled
        const active = masterEnabled && enabled && activeTargets.has(spec.id)
        const disabledReason = !masterEnabled
          ? 'News collection master switch is disabled'
          : !enabled
            ? undefined
            : spec.requiresApiKey === 'fmp' && !apiKeyConfigured
              ? 'Requires FMP API key in Settings > Market Data'
              : workspaceMissing
                ? `Workspace "${custom.workspaceId}" is unavailable`
                : scriptMissing
                  ? `Script "${custom.entry}" not found in Workspace`
                  : undefined

        catalogSources.push({
          id: spec.id,
          origin: 'builtin',
          displayName: custom.displayName ?? spec.displayName,
          description: custom.description ?? spec.description,
          mode: custom.mode ?? dynCfg?.mode ?? spec.mode,
          pollIntervalMs: custom.pollIntervalMs ?? dynCfg?.defaultPollMs ?? spec.defaultPollMs,
          categories: [...(dynCfg?.categories ?? spec.categories)],
          supportsSearch: Boolean(dynCfg?.supports_search ?? spec.supportsSearch),
          supportsWatchlist: Boolean(dynCfg?.supports_watchlist ?? spec.supportsWatchlist),
          enabled,
          active,
          overridden: true,
          ...(spec.requiresApiKey ? { requiresApiKey: spec.requiresApiKey, apiKeyConfigured } : {}),
          ...(spec.defaultSampleSymbol ? { defaultSampleSymbol: spec.defaultSampleSymbol } : {}),
          workspaceId: custom.workspaceId,
          ...(ws?.tag ? { workspaceTag: ws.tag } : {}),
          entry: custom.entry,
          ...(custom.runtime ? { runtime: custom.runtime } : {}),
          workspaceMissing,
          scriptMissing,
          ...(disabledReason ? { disabledReason } : {}),
          ...(cursorRec?.cursor !== undefined ? { cursor: cursorRec.cursor } : {}),
          health: this.getHealth(spec.id),
        })
      } else {
        const override = this.store.getBuiltinOverride(spec.id)
        const enabled = override?.enabled ?? spec.defaultEnabled
        const builtinAbs = this.builtinDir ? join(this.builtinDir, spec.entry) : null
        const scriptMissing = Boolean(builtinAbs && !existsSync(builtinAbs))
        const active = masterEnabled && enabled && activeTargets.has(spec.id)
        const disabledReason = !masterEnabled
          ? 'News collection master switch is disabled'
          : !enabled
            ? undefined
            : spec.requiresApiKey === 'fmp' && !apiKeyConfigured
              ? 'Requires FMP API key in Settings > Market Data'
              : scriptMissing
                ? `Official script "${spec.entry}" not found`
                : undefined

        catalogSources.push({
          id: spec.id,
          origin: 'builtin',
          displayName: spec.displayName,
          description: spec.description,
          mode: dynCfg?.mode ?? spec.mode,
          pollIntervalMs: override?.pollIntervalMs ?? dynCfg?.defaultPollMs ?? spec.defaultPollMs,
          categories: [...(dynCfg?.categories ?? spec.categories)],
          supportsSearch: Boolean(dynCfg?.supports_search ?? spec.supportsSearch),
          supportsWatchlist: Boolean(dynCfg?.supports_watchlist ?? spec.supportsWatchlist),
          enabled,
          active,
          overridden: false,
          ...(spec.requiresApiKey ? { requiresApiKey: spec.requiresApiKey, apiKeyConfigured } : {}),
          ...(spec.defaultSampleSymbol ? { defaultSampleSymbol: spec.defaultSampleSymbol } : {}),
          entry: `default/newsfeeds/${spec.entry}`,
          scriptMissing,
          ...(disabledReason ? { disabledReason } : {}),
          ...(cursorRec?.cursor !== undefined ? { cursor: cursorRec.cursor } : {}),
          health: this.getHealth(spec.id),
        })
      }
    }

    // 2. Pure custom Workspace script newsfeeds
    for (const src of customSources) {
      if (BUILTIN_NEWS_SPEC_BY_ID.has(src.id) && src.override === true) continue
      if (BUILTIN_NEWS_SPEC_BY_ID.has(src.id) && src.override !== true) continue
      const ws = this.resolveWorkspace(src.workspaceId)
      const workspaceMissing = ws === null
      const absPath = ws ? resolveEntryAbsPath(ws.dir, src.entry) : null
      const scriptMissing = Boolean(ws && absPath && !existsSync(absPath))
      const dynCfg = this.dynamicConfigById.get(src.id)
      const cursorRec = this.store.getCursor(src.id)
      const active = masterEnabled && src.enabled && activeTargets.has(src.id)
      const disabledReason = !masterEnabled
        ? 'News collection master switch is disabled'
        : !src.enabled
          ? undefined
          : workspaceMissing
            ? `Workspace "${src.workspaceId}" is unavailable`
            : scriptMissing
              ? `Script "${src.entry}" not found in Workspace`
              : undefined

      catalogSources.push({
        id: src.id,
        origin: 'workspace',
        displayName: src.displayName ?? src.id,
        ...(src.description ? { description: src.description } : {}),
        mode: src.mode ?? dynCfg?.mode ?? 'poll',
        pollIntervalMs: src.pollIntervalMs ?? dynCfg?.defaultPollMs ?? DEFAULT_NEWSFEED_POLL_MS,
        categories: [...(dynCfg?.categories ?? [])],
        supportsSearch: Boolean(dynCfg?.supports_search),
        supportsWatchlist: Boolean(dynCfg?.supports_watchlist),
        enabled: src.enabled,
        active,
        overridden: Boolean(src.override),
        workspaceId: src.workspaceId,
        ...(ws?.tag ? { workspaceTag: ws.tag } : {}),
        entry: src.entry,
        ...(src.runtime ? { runtime: src.runtime } : {}),
        workspaceMissing,
        scriptMissing,
        ...(disabledReason ? { disabledReason } : {}),
        ...(cursorRec?.cursor !== undefined ? { cursor: cursorRec.cursor } : {}),
        health: this.getHealth(src.id),
      })
    }

    // 3. Zero-code RSS/Atom feeds
    const rssFeeds: UnifiedRssFeedCatalogItem[] = cfg.feeds.map((feed) => {
      const id = `rss:${feed.source}`
      const enabled = feed.enabled !== false
      return {
        id,
        source: feed.source,
        name: feed.name,
        url: feed.url,
        categories: [...(feed.categories ?? [])],
        ...(feed.description ? { description: feed.description } : {}),
        enabled,
        active: masterEnabled && enabled,
        health: this.getHealth(id),
      }
    })

    return {
      enabled: masterEnabled,
      intervalMinutes: cfg.intervalMinutes,
      retentionDays: cfg.retentionDays,
      maxInMemory: cfg.maxInMemory,
      sources: catalogSources,
      rssFeeds,
    }
  }

  /** Enable or disable a built-in script, custom Workspace script, or `rss:<source>` feed. */
  async setSourceEnabled(id: string, enabled: boolean): Promise<{ id: string; enabled: boolean }> {
    const key = id.trim()
    if (key.startsWith('rss:')) {
      const rssSource = key.slice(4).trim()
      await this.toggleRssFeed(rssSource, enabled)
      return { id: key, enabled }
    }

    const custom = this.store.getSource(key)
    const spec = BUILTIN_NEWS_SPEC_BY_ID.get(key)

    if (custom && (!spec || custom.override === true)) {
      await this.store.upsertSource({
        id: custom.id,
        workspaceId: custom.workspaceId,
        entry: custom.entry,
        ...(custom.displayName ? { displayName: custom.displayName } : {}),
        ...(custom.description ? { description: custom.description } : {}),
        ...(custom.mode ? { mode: custom.mode } : {}),
        ...(custom.pollIntervalMs !== undefined ? { pollIntervalMs: custom.pollIntervalMs } : {}),
        ...(custom.runtime ? { runtime: custom.runtime } : {}),
        ...(custom.timeoutMs !== undefined ? { timeoutMs: custom.timeoutMs } : {}),
        ...(custom.override !== undefined ? { override: custom.override } : {}),
        enabled,
      })
      this.reconcile()
      return { id: key, enabled }
    }

    if (spec) {
      const prev = this.store.getBuiltinOverride(key)
      await this.store.setBuiltinOverride(key, {
        ...prev,
        enabled,
      })
      this.reconcile()
      return { id: key, enabled }
    }

    throw new Error(`Unknown newsfeed source "${key}"`)
  }

  /** Update collection master switch / retention / interval / RSS list and hot-reconcile immediately. */
  async updateNewsSettings(patch: Partial<NewsCollectorConfig>): Promise<NewsCollectorConfig> {
    const current = this.getNewsConfig()
    const next: NewsCollectorConfig = {
      enabled: patch.enabled ?? current.enabled,
      intervalMinutes: patch.intervalMinutes ?? current.intervalMinutes,
      maxInMemory: patch.maxInMemory ?? current.maxInMemory,
      retentionDays: patch.retentionDays ?? current.retentionDays,
      feeds: patch.feeds ?? current.feeds,
    }
    if (this.persistNewsConfig) {
      await this.persistNewsConfig(next)
    } else {
      Object.assign(current, next)
    }
    this.reconcile()
    return next
  }

  async toggleRssFeed(sourceSlug: string, enabled: boolean): Promise<RSSFeedConfig> {
    const current = this.getNewsConfig()
    const target = sourceSlug.trim().toLowerCase()
    const idx = current.feeds.findIndex((f) => f.source.trim().toLowerCase() === target)
    if (idx === -1) {
      throw new Error(`RSS feed "${sourceSlug}" not found`)
    }
    const updated: NewsCollectorConfig['feeds'][number] = { ...current.feeds[idx]!, enabled }
    const nextFeeds = current.feeds.map((f, i) => (i === idx ? updated : f))
    await this.updateNewsSettings({ feeds: nextFeeds })
    return updated
  }

  async upsertRssFeed(feed: RSSFeedConfig): Promise<RSSFeedConfig> {
    const name = feed.name.trim()
    const url = feed.url.trim()
    const source = feed.source.trim()
    if (!name || !url || !source) {
      throw new Error('RSS feed name, url, and source are required')
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      throw new Error(`Invalid RSS URL: "${url}"`)
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('RSS URL must use http: or https:')
    }

    const normalized: NewsCollectorConfig['feeds'][number] = {
      name,
      url,
      source,
      ...(feed.categories && feed.categories.length > 0
        ? { categories: feed.categories.map((c) => c.trim().toLowerCase()).filter(Boolean) }
        : {}),
      ...(feed.description?.trim() ? { description: feed.description.trim() } : {}),
      enabled: feed.enabled !== false,
    }

    const current = this.getNewsConfig()
    const lowerSource = source.toLowerCase()
    const existingIdx = current.feeds.findIndex((f) => f.source.trim().toLowerCase() === lowerSource)
    const nextFeeds = existingIdx >= 0
      ? current.feeds.map((f, i) => (i === existingIdx ? normalized : f))
      : [...current.feeds, normalized]

    await this.updateNewsSettings({ feeds: nextFeeds })
    if (normalized.enabled && this.running && current.enabled !== false) {
      void this.pullSingleRssFeed(normalized).catch(() => {})
    }
    return normalized
  }

  async removeRssFeed(sourceSlug: string): Promise<{ removed: boolean }> {
    const current = this.getNewsConfig()
    const target = sourceSlug.trim().toLowerCase()
    const nextFeeds = current.feeds.filter((f) => f.source.trim().toLowerCase() !== target)
    const removed = nextFeeds.length !== current.feeds.length
    if (removed) {
      await this.updateNewsSettings({ feeds: nextFeeds })
      this.healthById.delete(`rss:${sourceSlug.trim()}`)
    }
    return { removed }
  }

  /** Fork an official built-in script (`default/newsfeeds/<id>.ts`) into a Coding Workspace with `override: true`. */
  async forkBuiltin(
    id: string,
    workspaceId: string,
    opts: { entry?: string; force?: boolean } = {},
  ): Promise<ForkBuiltinNewsfeedResult> {
    const key = id.trim()
    const spec = BUILTIN_NEWS_SPEC_BY_ID.get(key)
    if (!spec) {
      throw new Error(`"${key}" is not an official built-in newsfeed (available: ${BUILTIN_NEWSFEED_SPECS.map((s) => s.id).join(', ')})`)
    }
    if (!this.builtinDir) {
      throw new Error('Official built-in newsfeeds directory is not configured in this runtime')
    }
    const srcAbs = join(this.builtinDir, spec.entry)
    if (!existsSync(srcAbs)) {
      throw new Error(`Official script file missing at ${srcAbs}`)
    }
    const ws = this.resolveWorkspace(workspaceId.trim())
    if (!ws) {
      throw new Error(`Workspace "${workspaceId}" is not registered or missing on disk`)
    }

    const entry = normalizeAndValidateEntryPath(opts.entry?.trim() || `newsfeeds/${spec.entry}`, ws.dir)
    const destAbs = resolveEntryAbsPath(ws.dir, entry)
    if (!existsSync(destAbs) || opts.force) {
      await mkdir(dirname(destAbs), { recursive: true })
      await copyFile(srcAbs, destAbs)
    }

    const source = await this.registerSource({
      id: spec.id,
      workspaceId: ws.id,
      entry,
      displayName: spec.displayName,
      description: spec.description,
      mode: spec.mode,
      pollIntervalMs: spec.defaultPollMs,
      override: true,
      enabled: true,
    })

    return {
      id: spec.id,
      workspaceId: ws.id,
      entry,
      absPath: destAbs,
      source,
    }
  }

  /** Remove a Workspace override for an official script and restore `default/newsfeeds/<id>.ts`. */
  async restoreBuiltin(id: string): Promise<{ restored: boolean }> {
    const key = id.trim()
    if (!BUILTIN_NEWS_SPEC_BY_ID.has(key)) {
      throw new Error(`"${key}" is not an official built-in newsfeed`)
    }
    const existing = this.store.getSource(key)
    if (!existing) {
      this.reconcile()
      return { restored: false }
    }
    await this.store.removeSource(key)
    this.healthById.delete(key)
    this.dynamicConfigById.delete(key)
    this.reconcile()
    return { restored: true }
  }

  /** Register or update a custom Workspace newsfeed script. */
  async registerSource(input: UpsertNewsScriptSourceInput): Promise<RegisteredNewsScriptSource> {
    const id = input.id.trim()
    if (!isValidSourceId(id)) {
      throw new Error(`Invalid sourceId "${id}": use lowercase letters, digits, "-" or "_" (max 64 chars)`)
    }
    if (BUILTIN_NEWS_SPEC_BY_ID.has(id) && input.override !== true) {
      throw new Error(
        `Source id "${id}" collides with an official built-in newsfeed. Pass override: true (or use fork) to intentionally override it, or choose a distinct id.`,
      )
    }
    const ws = this.resolveWorkspace(input.workspaceId)
    if (!ws) {
      throw new Error(`Workspace "${input.workspaceId}" is not registered or missing on disk`)
    }
    const absEntry = resolveEntryAbsPath(ws.dir, input.entry)
    if (!existsSync(absEntry)) {
      throw new Error(`Newsfeed script not found at "${input.entry}" inside Workspace "${ws.id}" (${absEntry})`)
    }

    // Probe optional getConfig once on registration so mode/capabilities show up immediately
    let detectedConfig: ScriptNewsfeedConfig | undefined
    try {
      const cfgRes = await runNewsfeedScript({
        workspaceDir: ws.dir,
        entry: input.entry,
        method: 'getConfig',
        ...(input.runtime ? { runtime: input.runtime } : {}),
        timeoutMs: 10_000,
        sourceId: id,
        workspaceId: ws.id,
        extraEnv: this.extraEnvForSource(id),
      })
      detectedConfig = (cfgRes.data ?? {}) as ScriptNewsfeedConfig
      this.dynamicConfigById.set(id, detectedConfig)
    } catch {
      // Optional getConfig; ignore if unsupported
    }

    const record = await this.store.upsertSource(
      {
        ...input,
        id,
        ...(input.mode
          ? { mode: input.mode }
          : detectedConfig?.mode
            ? { mode: detectedConfig.mode }
            : {}),
      },
      ws.dir,
    )
    this.reconcile()
    return record
  }

  async unregisterSource(id: string): Promise<{ removed: boolean }> {
    const key = id.trim()
    this.stopPollWorker(key)
    await this.stopStreamWorker(key)
    const res = await this.store.removeSource(key)
    this.healthById.delete(key)
    this.dynamicConfigById.delete(key)
    this.reconcile()
    return res
  }

  /** Deterministically verify an unregistered or edited script inside a Workspace. */
  async verifyScript(workspaceId: string, input: VerifyNewsScriptInput): Promise<VerifyNewsScriptReport> {
    const ws = this.resolveWorkspace(workspaceId)
    if (!ws) {
      throw new Error(`Workspace "${workspaceId}" is not registered or missing on disk`)
    }
    return verifyNewsfeedScript(ws.dir, {
      ...input,
      watchlist: input.watchlist ?? this.getWatchlist(),
    })
  }

  /** Verify any official built-in or registered custom source by ID and update its health state. */
  async verifySource(
    id: string,
    opts: Omit<VerifyNewsScriptInput, 'entry' | 'extraEnv'> = {},
  ): Promise<VerifyNewsScriptReport> {
    const key = id.trim()
    const resolved = this.resolveScriptLocation(key)
    const report = await verifyNewsfeedScript(resolved.workspaceDir, {
      ...opts,
      entry: resolved.entry,
      watchlist: opts.watchlist ?? this.getWatchlist(),
      ...(resolved.runtime && !opts.runtime ? { runtime: resolved.runtime } : {}),
      ...(resolved.extraEnv ? { extraEnv: resolved.extraEnv } : {}),
    })

    const now = new Date().toISOString()
    if (report.passed) {
      const prev = this.healthById.get(key)
      this.healthById.set(key, {
        status: 'healthy',
        consecutiveFailures: 0,
        lastCheckedAt: now,
        lastSuccessAt: now,
        lastItemCount: report.itemCount,
        ...(prev?.nextPollAt ? { nextPollAt: prev.nextPollAt } : {}),
        ...(prev?.streamRunning ? { streamRunning: prev.streamRunning } : {}),
      })
    } else {
      const failed = report.checks.find((c) => c.status === 'fail')
      const prev = this.healthById.get(key)
      this.healthById.set(key, {
        status: 'broken',
        consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
        lastCheckedAt: now,
        ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
        lastError: {
          message: failed?.message ?? 'Verification failed',
          method: (failed?.name === 'resolve' ? 'poll' : (failed?.name ?? 'poll')) as ScriptNewsfeedMethod,
          at: now,
          ...(failed?.stderr ? { stderr: failed.stderr } : {}),
        },
      })
    }
    return report
  }

  /** Trigger an immediate manual pull for one script or `rss:<source>` feed and ingest items into Store. */
  async pullSource(id: string): Promise<PullNewsfeedResult> {
    const key = id.trim()
    if (key.startsWith('rss:')) {
      const slug = key.slice(4).trim().toLowerCase()
      const feed = this.getNewsConfig().feeds.find((f) => f.source.trim().toLowerCase() === slug)
      if (!feed) throw new Error(`RSS feed "${key}" not found`)
      const start = Date.now()
      const res = await this.pullSingleRssFeed(feed)
      return {
        id: key,
        fetched: res.fetched,
        ingested: res.ingested,
        durationMs: Date.now() - start,
      }
    }

    const existingFlight = this.inFlightPolls.get(key)
    if (existingFlight) return existingFlight

    const target = this.buildAdHocScriptTarget(key)
    const promise = this.executeScriptPoll(target)
    this.inFlightPolls.set(key, promise)
    try {
      return await promise
    } finally {
      if (this.inFlightPolls.get(key) === promise) {
        this.inFlightPolls.delete(key)
      }
    }
  }

  /** Trigger an immediate pull across all active script pollers + active RSS feeds. */
  async pullAll(): Promise<{ totalFetched: number; totalIngested: number; sources: number }> {
    const targets = [...this.resolveActiveScriptTargets().values()].filter((t) => t.mode === 'poll')
    const scriptPromises = targets.map((t) => this.pullSource(t.id).catch(() => ({ fetched: 0, ingested: 0 })))
    const [scriptResults, rssResult] = await Promise.all([
      Promise.all(scriptPromises),
      this.pullAllRssFeeds().catch(() => ({ fetched: 0, ingested: 0 })),
    ])
    let totalFetched = rssResult.fetched
    let totalIngested = rssResult.ingested
    for (const r of scriptResults) {
      totalFetched += r.fetched
      totalIngested += r.ingested
    }
    return {
      totalFetched,
      totalIngested,
      sources: targets.length + this.getNewsConfig().feeds.filter((f) => f.enabled !== false).length,
    }
  }

  /**
   * On-demand news search across `supportsSearch` script scrapers (or a specific `sourceId`).
   * Newly discovered items are automatically ingested and deduplicated into `NewsCollectorStore`.
   */
  async searchNews(opts: SearchNewsOptions): Promise<SearchNewsResult> {
    const symbol = opts.symbol?.trim()
    const keyword = opts.keyword?.trim()
    if (!symbol && !keyword) {
      throw new Error('Either symbol or keyword is required for searchNews')
    }
    const limit = Math.max(1, Math.min(100, opts.limit ?? 20))

    let candidates: ActiveResolvedScriptTarget[] = []
    if (opts.sourceId?.trim()) {
      candidates = [this.buildAdHocScriptTarget(opts.sourceId.trim())]
    } else {
      const active = [...this.resolveActiveScriptTargets().values()]
      candidates = active.filter((t) => t.supportsSearch)
      // If no active target declares supportsSearch upfront, try custom Workspace targets too
      for (const t of active) {
        if (!t.supportsSearch && t.workspaceId && !BUILTIN_NEWS_SPEC_BY_ID.has(t.id)) {
          candidates.push(t)
        }
      }
    }

    const items: SearchNewsResultItem[] = []
    const errors: Array<{ sourceId: string; error: string }> = []
    let totalIngested = 0

    await Promise.allSettled(
      candidates.map(async (target) => {
        try {
          const res = await runNewsfeedScript({
            workspaceDir: target.workspaceDir,
            entry: target.entry,
            method: 'searchNews',
            params: {
              ...(symbol ? { symbol } : {}),
              ...(keyword ? { keyword } : {}),
              limit,
            },
            ...(target.runtime ? { runtime: target.runtime } : {}),
            timeoutMs: target.timeoutMs ?? 20_000,
            sourceId: target.id,
            ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
            ...(target.extraEnv ? { extraEnv: target.extraEnv } : {}),
          })
          const payload = (res.data ?? {}) as Record<string, unknown>
          const normalized = validateRawNewsItems(payload['items'])
          for (const item of normalized) {
            const ingested = await this.ingestNormalizedScriptItem(target, item)
            if (ingested.isNew) totalIngested += 1
            items.push({
              ...(ingested.seq ? { id: ingested.seq } : {}),
              title: item.title,
              content: item.content,
              time: new Date(item.publishedAtMs).toISOString(),
              source: item.source ?? target.id,
              feedId: target.id,
              link: item.url,
              categories: this.mergeCategories(target.categories, item.categories),
              symbols: item.symbols,
              importance: item.importance,
              sentiment: item.sentiment,
              image: item.image,
            })
          }
        } catch (err) {
          if (err instanceof NewsScriptExecError && err.unsupported && !opts.sourceId) {
            return
          }
          errors.push({
            sourceId: target.id,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }),
    )

    // Deduplicate combined search output by link/title and sort newest-first
    const seen = new Set<string>()
    const deduped: SearchNewsResultItem[] = []
    items.sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
    for (const item of items) {
      const key = item.link ?? `${item.title}|${item.time}`
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push(item)
      if (deduped.length >= limit) break
    }

    return {
      items: deduped,
      ingested: totalIngested,
      queriedSources: candidates.map((c) => c.id),
      errors,
    }
  }

  // ==================== Internal Workers & Resolution ====================

  private extraEnvForSource(id: string): Record<string, string> | undefined {
    const spec = BUILTIN_NEWS_SPEC_BY_ID.get(id)
    if (spec?.requiresApiKey === 'fmp') {
      const key = this.getFmpApiKey()?.trim()
      return key ? { OPENALICE_FMP_API_KEY: key } : undefined
    }
    return undefined
  }

  private resolveScriptLocation(id: string): {
    workspaceDir: string
    workspaceId?: string
    entry: string
    absPath: string
    runtime?: ScriptRuntimeKind
    timeoutMs?: number
    extraEnv?: Record<string, string>
  } {
    const custom = this.store.getSource(id)
    const spec = BUILTIN_NEWS_SPEC_BY_ID.get(id)

    if (custom && (!spec || custom.override === true)) {
      const ws = this.resolveWorkspace(custom.workspaceId)
      if (!ws) throw new Error(`Workspace "${custom.workspaceId}" for newsfeed "${id}" is unavailable`)
      const absPath = resolveEntryAbsPath(ws.dir, custom.entry)
      if (!existsSync(absPath)) {
        throw new Error(`Newsfeed script "${custom.entry}" not found in Workspace "${ws.id}"`)
      }
      return {
        workspaceDir: ws.dir,
        workspaceId: ws.id,
        entry: custom.entry,
        absPath,
        ...(custom.runtime ? { runtime: custom.runtime } : {}),
        ...(custom.timeoutMs !== undefined ? { timeoutMs: custom.timeoutMs } : {}),
        ...(this.extraEnvForSource(id) ? { extraEnv: this.extraEnvForSource(id) } : {}),
      }
    }

    if (spec) {
      if (!this.builtinDir) {
        throw new Error('Official built-in newsfeeds directory is not configured')
      }
      const absPath = join(this.builtinDir, spec.entry)
      if (!existsSync(absPath)) {
        throw new Error(`Official newsfeed script missing at ${absPath}`)
      }
      return {
        workspaceDir: this.builtinDir,
        entry: spec.entry,
        absPath,
        ...(this.extraEnvForSource(id) ? { extraEnv: this.extraEnvForSource(id) } : {}),
      }
    }

    throw new Error(`Unknown newsfeed source "${id}"`)
  }

  private buildAdHocScriptTarget(id: string): ActiveResolvedScriptTarget {
    const loc = this.resolveScriptLocation(id)
    const custom = this.store.getSource(id)
    const spec = BUILTIN_NEWS_SPEC_BY_ID.get(id)
    const override = spec ? this.store.getBuiltinOverride(id) : undefined
    const dyn = this.dynamicConfigById.get(id)
    if (spec?.requiresApiKey === 'fmp' && !this.getFmpApiKey()?.trim()) {
      throw new Error('FMP newsfeed requires an FMP API key in Settings > Market Data')
    }
    return {
      id,
      displayName: custom?.displayName ?? spec?.displayName ?? id,
      workspaceDir: loc.workspaceDir,
      ...(loc.workspaceId ? { workspaceId: loc.workspaceId } : {}),
      entry: loc.entry,
      absPath: loc.absPath,
      mode: custom?.mode ?? dyn?.mode ?? spec?.mode ?? 'poll',
      basePollMs: dyn?.defaultPollMs ?? spec?.defaultPollMs ?? DEFAULT_NEWSFEED_POLL_MS,
      ...(custom?.pollIntervalMs !== undefined
        ? { userOverridePollMs: custom.pollIntervalMs }
        : override?.pollIntervalMs !== undefined
          ? { userOverridePollMs: override.pollIntervalMs }
          : {}),
      ...(loc.runtime ? { runtime: loc.runtime } : {}),
      ...(loc.timeoutMs !== undefined ? { timeoutMs: loc.timeoutMs } : {}),
      categories: dyn?.categories ?? spec?.categories ?? [],
      supportsSearch: Boolean(dyn?.supports_search ?? spec?.supportsSearch ?? true),
      supportsWatchlist: Boolean(dyn?.supports_watchlist ?? spec?.supportsWatchlist ?? true),
      ...(loc.extraEnv ? { extraEnv: loc.extraEnv } : {}),
    }
  }

  private resolveActiveScriptTargets(): Map<string, ActiveResolvedScriptTarget> {
    const out = new Map<string, ActiveResolvedScriptTarget>()
    const customSources = this.store.listSources()
    const customById = new Map(customSources.map((s) => [s.id, s]))

    for (const spec of BUILTIN_NEWSFEED_SPECS) {
      const custom = customById.get(spec.id)
      const isOverridden = Boolean(custom && custom.override === true)
      if (spec.requiresApiKey === 'fmp' && !this.getFmpApiKey()?.trim()) continue

      if (isOverridden && custom) {
        if (!custom.enabled) continue
        try {
          out.set(spec.id, this.buildAdHocScriptTarget(spec.id))
        } catch {
          // Missing workspace or script — surfaced in catalog diagnostics
        }
      } else if (this.builtinDir) {
        const override = this.store.getBuiltinOverride(spec.id)
        const enabled = override?.enabled ?? spec.defaultEnabled
        if (!enabled) continue
        try {
          out.set(spec.id, this.buildAdHocScriptTarget(spec.id))
        } catch {
          // Missing script
        }
      }
    }

    for (const src of customSources) {
      if (BUILTIN_NEWS_SPEC_BY_ID.has(src.id)) continue
      if (!src.enabled) continue
      try {
        out.set(src.id, this.buildAdHocScriptTarget(src.id))
      } catch {
        // Missing workspace or script
      }
    }

    return out
  }

  private computeTargetKey(t: ActiveResolvedScriptTarget): string {
    const hasKey = Boolean(t.extraEnv?.['OPENALICE_FMP_API_KEY'])
    return `${t.absPath}|${t.mode}|${t.userOverridePollMs ?? t.basePollMs}|${t.runtime ?? 'auto'}|${hasKey}`
  }

  private startPollWorker(target: ActiveResolvedScriptTarget, targetKey: string, initialDelayMs: number): void {
    const state: PollWorkerState = {
      timer: null,
      stopped: false,
      targetKey,
    }
    this.pollWorkers.set(target.id, state)

    const scheduleNext = (delayMs: number) => {
      if (state.stopped || !this.running) return
      const nextAt = new Date(Date.now() + delayMs).toISOString()
      const prevHealth = this.healthById.get(target.id) ?? defaultHealth()
      this.healthById.set(target.id, {
        ...prevHealth,
        nextPollAt: nextAt,
      })
      state.timer = setTimeout(() => {
        if (state.stopped || !this.running) return
        const freshTarget = this.resolveActiveScriptTargets().get(target.id)
        if (!freshTarget || freshTarget.mode !== 'poll') {
          this.stopPollWorker(target.id)
          return
        }
        const runPromise = this.inFlightPolls.get(target.id) ?? (() => {
          const p = this.executeScriptPoll(freshTarget)
          this.inFlightPolls.set(target.id, p)
          const clearFlight = () => {
            if (this.inFlightPolls.get(target.id) === p) this.inFlightPolls.delete(target.id)
          }
          p.then(clearFlight, clearFlight)
          return p
        })()

        void runPromise
          .then((res) => {
            const effectiveMs = clampNewsfeedPollMs(
              freshTarget.userOverridePollMs ?? res.nextPollMs ?? freshTarget.basePollMs,
              freshTarget.basePollMs,
            )
            scheduleNext(effectiveMs)
          })
          .catch(() => {
            const failures = this.healthById.get(target.id)?.consecutiveFailures ?? 1
            const base = freshTarget.userOverridePollMs ?? freshTarget.basePollMs
            const backoff = Math.min(30 * 60_000, base * Math.pow(2, Math.min(5, failures - 1)))
            scheduleNext(clampNewsfeedPollMs(backoff, base))
          })
      }, Math.max(0, initialDelayMs))
      initialDelayMs = 0
    }

    scheduleNext(initialDelayMs)
  }

  private stopPollWorker(id: string): void {
    const state = this.pollWorkers.get(id)
    if (!state) return
    state.stopped = true
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    this.pollWorkers.delete(id)
  }

  private startStreamWorker(target: ActiveResolvedScriptTarget, targetKey: string): void {
    const state: StreamWorkerState = {
      handle: null,
      watcher: null,
      watchDebounce: null,
      restartTimer: null,
      stopped: false,
      targetKey,
    }
    this.streamWorkers.set(target.id, state)

    const launch = () => {
      if (state.stopped || !this.running) return
      const freshTarget = this.resolveActiveScriptTargets().get(target.id)
      if (!freshTarget || freshTarget.mode !== 'stream') {
        void this.stopStreamWorker(target.id)
        return
      }
      const cursorRec = this.store.getCursor(target.id)
      try {
        const handle = spawnNewsfeedStream({
          workspaceDir: freshTarget.workspaceDir,
          entry: freshTarget.entry,
          params: {
            cursor: cursorRec?.cursor ?? null,
            ...(cursorRec?.lastSuccessTs ? { sinceTs: cursorRec.lastSuccessTs } : {}),
            watchlist: freshTarget.supportsWatchlist ? this.getWatchlist() : [],
          },
          ...(freshTarget.runtime ? { runtime: freshTarget.runtime } : {}),
          sourceId: freshTarget.id,
          ...(freshTarget.workspaceId ? { workspaceId: freshTarget.workspaceId } : {}),
          ...(freshTarget.extraEnv ? { extraEnv: freshTarget.extraEnv } : {}),
          onFrame: async (frame) => {
            if (state.stopped) return
            const now = new Date().toISOString()
            if (frame.type === 'items') {
              const normalized = validateRawNewsItems(frame.items)
              let ingestedCount = 0
              for (const item of normalized) {
                const res = await this.ingestNormalizedScriptItem(freshTarget, item)
                if (res.isNew) ingestedCount += 1
              }
              await this.store.setCursor(freshTarget.id, {
                ...(frame.cursor !== undefined ? { cursor: frame.cursor } : {}),
                lastSuccessTs: Date.now(),
              })
              this.healthById.set(freshTarget.id, {
                status: 'healthy',
                consecutiveFailures: 0,
                lastCheckedAt: now,
                lastSuccessAt: now,
                lastItemCount: normalized.length,
                lastIngestedCount: ingestedCount,
                streamRunning: true,
              })
            } else if (frame.type === 'heartbeat') {
              if (frame.cursor !== undefined) {
                await this.store.setCursor(freshTarget.id, { cursor: frame.cursor, lastSuccessTs: Date.now() })
              }
              const prev = this.healthById.get(freshTarget.id)
              this.healthById.set(freshTarget.id, {
                status: 'healthy',
                consecutiveFailures: 0,
                lastCheckedAt: now,
                lastSuccessAt: now,
                ...(prev?.lastItemCount !== undefined ? { lastItemCount: prev.lastItemCount } : {}),
                ...(prev?.lastIngestedCount !== undefined ? { lastIngestedCount: prev.lastIngestedCount } : {}),
                streamRunning: true,
              })
            } else if (frame.type === 'error') {
              const prev = this.healthById.get(freshTarget.id)
              this.healthById.set(freshTarget.id, {
                status: 'broken',
                consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
                lastCheckedAt: now,
                ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
                streamRunning: !frame.fatal,
                lastError: {
                  message: frame.error,
                  method: 'stream',
                  at: now,
                },
              })
              if (frame.fatal) {
                await handle.stop()
              }
            }
          },
          onError: (err) => {
            if (state.stopped) return
            const now = new Date().toISOString()
            const prev = this.healthById.get(freshTarget.id)
            this.healthById.set(freshTarget.id, {
              status: 'broken',
              consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
              lastCheckedAt: now,
              ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
              streamRunning: false,
              lastError: {
                message: err.message,
                method: 'stream',
                at: now,
              },
            })
          },
          onExit: ({ code, stderr }) => {
            if (state.stopped || !this.running) return
            state.handle = null
            const now = new Date().toISOString()
            const prev = this.healthById.get(freshTarget.id)
            const failures = (prev?.consecutiveFailures ?? 0) + 1
            this.healthById.set(freshTarget.id, {
              status: 'broken',
              consecutiveFailures: failures,
              lastCheckedAt: now,
              ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
              streamRunning: false,
              lastError: {
                message: `Stream exited unexpectedly (code ${code ?? 'unknown'})`,
                method: 'stream',
                at: now,
                exitCode: code,
                ...(stderr ? { stderr } : {}),
              },
            })
            const delayMs = Math.min(120_000, 2000 * Math.pow(2, Math.min(6, failures - 1)))
            state.restartTimer = setTimeout(() => {
              state.restartTimer = null
              launch()
            }, delayMs)
          },
        })

        state.handle = handle
        const prev = this.healthById.get(freshTarget.id) ?? defaultHealth()
        this.healthById.set(freshTarget.id, { ...prev, streamRunning: true })

        if (!state.watcher) {
          try {
            state.watcher = watch(handle.absPath, { persistent: false }, () => {
              if (state.stopped || !this.running) return
              if (state.watchDebounce) clearTimeout(state.watchDebounce)
              state.watchDebounce = setTimeout(() => {
                state.watchDebounce = null
                if (state.stopped || !this.running) return
                const currentHandle = state.handle
                state.handle = null
                void (currentHandle ? currentHandle.stop() : Promise.resolve()).finally(() => {
                  if (!state.stopped && this.running) launch()
                })
              }, 300)
            })
          } catch {
            // fs.watch may be unsupported in restricted sandboxes; manual reload still works
          }
        }
      } catch (err) {
        const now = new Date().toISOString()
        const prev = this.healthById.get(freshTarget.id)
        const failures = (prev?.consecutiveFailures ?? 0) + 1
        this.healthById.set(freshTarget.id, {
          status: 'broken',
          consecutiveFailures: failures,
          lastCheckedAt: now,
          ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
          streamRunning: false,
          lastError: {
            message: err instanceof Error ? err.message : String(err),
            method: 'stream',
            at: now,
          },
        })
      }
    }

    launch()
  }

  private async stopStreamWorker(id: string): Promise<void> {
    const state = this.streamWorkers.get(id)
    if (!state) return
    state.stopped = true
    this.streamWorkers.delete(id)
    if (state.watchDebounce) {
      clearTimeout(state.watchDebounce)
      state.watchDebounce = null
    }
    if (state.restartTimer) {
      clearTimeout(state.restartTimer)
      state.restartTimer = null
    }
    if (state.watcher) {
      try { state.watcher.close() } catch { /* ignore */ }
      state.watcher = null
    }
    if (state.handle) {
      const h = state.handle
      state.handle = null
      await h.stop().catch(() => {})
    }
    const prev = this.healthById.get(id)
    if (prev?.streamRunning) {
      this.healthById.set(id, { ...prev, streamRunning: false })
    }
  }

  private async executeScriptPoll(target: ActiveResolvedScriptTarget): Promise<PullNewsfeedResult> {
    const startedAt = Date.now()
    const cursorRec = this.store.getCursor(target.id)
    try {
      const res = await runNewsfeedScript({
        workspaceDir: target.workspaceDir,
        entry: target.entry,
        method: 'poll',
        params: {
          cursor: cursorRec?.cursor ?? null,
          ...(cursorRec?.lastSuccessTs ? { sinceTs: cursorRec.lastSuccessTs } : {}),
          watchlist: target.supportsWatchlist ? this.getWatchlist() : [],
          limit: 40,
        },
        ...(target.runtime ? { runtime: target.runtime } : {}),
        timeoutMs: target.timeoutMs ?? 25_000,
        sourceId: target.id,
        ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        ...(target.extraEnv ? { extraEnv: target.extraEnv } : {}),
      })

      const payload = (res.data ?? {}) as Record<string, unknown>
      const normalized = validateRawNewsItems(payload['items'])
      let ingestedCount = 0

      // Sort oldest-first before ingesting so seq & live stream preserve chronological order
      const chronological = [...normalized].sort((a, b) => a.publishedAtMs - b.publishedAtMs)
      for (const item of chronological) {
        const ing = await this.ingestNormalizedScriptItem(target, item)
        if (ing.isNew) ingestedCount += 1
      }

      const nextCursor = typeof payload['cursor'] === 'string' || payload['cursor'] === null
        ? (payload['cursor'] as string | null)
        : undefined
      const nextPollMs = typeof payload['nextPollMs'] === 'number' && Number.isFinite(payload['nextPollMs']) && payload['nextPollMs'] > 0
        ? Math.trunc(payload['nextPollMs'])
        : undefined

      await this.store.setCursor(target.id, {
        ...(nextCursor !== undefined ? { cursor: nextCursor } : {}),
        lastSuccessTs: Date.now(),
      })

      const now = new Date().toISOString()
      const prev = this.healthById.get(target.id)
      this.healthById.set(target.id, {
        status: 'healthy',
        consecutiveFailures: 0,
        lastCheckedAt: now,
        lastSuccessAt: now,
        lastItemCount: normalized.length,
        lastIngestedCount: ingestedCount,
        ...(prev?.nextPollAt ? { nextPollAt: prev.nextPollAt } : {}),
      })

      return {
        id: target.id,
        fetched: normalized.length,
        ingested: ingestedCount,
        durationMs: res.durationMs,
        ...(nextPollMs !== undefined ? { nextPollMs } : {}),
        ...(nextCursor !== undefined ? { cursor: nextCursor } : {}),
      }
    } catch (err) {
      const now = new Date().toISOString()
      const prev = this.healthById.get(target.id)
      const diag = err instanceof NewsScriptExecError ? err.diagnostic : null
      this.healthById.set(target.id, {
        status: 'broken',
        consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
        lastCheckedAt: now,
        ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
        ...(prev?.nextPollAt ? { nextPollAt: prev.nextPollAt } : {}),
        lastError: {
          message: err instanceof Error ? err.message : String(err),
          method: 'poll',
          at: now,
          ...(diag ? { exitCode: diag.exitCode, timedOut: diag.timedOut } : {}),
          ...(diag?.stderr ? { stderr: diag.stderr } : {}),
        },
      })
      throw err
    }
  }

  private mergeCategories(defaults: readonly string[], itemCats: readonly string[]): string[] {
    const out = new Set<string>()
    for (const c of defaults) {
      if (c.trim()) out.add(c.trim().toLowerCase())
    }
    for (const c of itemCats) {
      if (c.trim()) out.add(c.trim().toLowerCase())
    }
    return [...out]
  }

  private async ingestNormalizedScriptItem(
    target: ActiveResolvedScriptTarget,
    item: NormalizedScriptNewsItem,
  ): Promise<{ isNew: boolean; seq?: number }> {
    const guid = item.id ? `${target.id}:${item.id}` : undefined
    const dedupKey = computeDedupKey({
      guid,
      link: item.url ?? undefined,
      title: item.title,
      content: item.content,
    })
    const categories = this.mergeCategories(target.categories, item.categories)
    const record = await this.newsStore.ingestRecord({
      title: item.title,
      content: item.content,
      pubTime: new Date(item.publishedAtMs),
      dedupKey,
      metadata: {
        source: item.source ?? target.id,
        feedId: target.id,
        link: item.url,
        guid: guid ?? null,
        ingestSource: 'script',
        dedupKey,
        ...(categories.length > 0 ? { categories: categories.join(',') } : {}),
        ...(item.symbols.length > 0 ? { symbols: item.symbols.join(',') } : {}),
        ...(item.importance ? { importance: item.importance } : {}),
        ...(item.sentiment ? { sentiment: item.sentiment } : {}),
        ...(item.image ? { image: item.image } : {}),
      },
    })
    if (record) {
      await this.onIngested?.(record)
      return { isNew: true, seq: record.seq }
    }
    return { isNew: false }
  }

  // ==================== RSS Loop ====================

  private stopRssLoop(): void {
    if (this.rssTimer) {
      clearInterval(this.rssTimer)
      this.rssTimer = null
    }
    this.rssIntervalMsApplied = 0
  }

  private async pullAllRssFeeds(): Promise<{ fetched: number; ingested: number }> {
    if (this.rssInFlight) return this.rssInFlight
    const cfg = this.getNewsConfig()
    if (cfg.enabled === false) return { fetched: 0, ingested: 0 }
    const activeFeeds = cfg.feeds.filter((f) => f.enabled !== false)
    if (activeFeeds.length === 0) return { fetched: 0, ingested: 0 }

    const run = (async () => {
      let totalFetched = 0
      let totalIngested = 0
      for (const feed of activeFeeds) {
        try {
          const res = await this.pullSingleRssFeed(feed)
          totalFetched += res.fetched
          totalIngested += res.ingested
        } catch (err) {
          console.warn(
            `[newsfeed] RSS fetch failed for ${feed.name} (${feed.url}): ${err instanceof Error ? err.message : err}`,
          )
        }
      }
      return { fetched: totalFetched, ingested: totalIngested }
    })()

    this.rssInFlight = run
    try {
      return await run
    } finally {
      this.rssInFlight = null
    }
  }

  private async pullSingleRssFeed(feed: RSSFeedConfig): Promise<{ fetched: number; ingested: number }> {
    const id = `rss:${feed.source}`
    const now = new Date().toISOString()
    try {
      const items = await fetchAndParseFeed(feed.url)
      let ingested = 0
      const chronological = [...items].reverse()
      for (const item of chronological) {
        const dedupKey = computeDedupKey({
          guid: item.guid ?? undefined,
          link: item.link ?? undefined,
          title: item.title,
          content: item.content,
        })
        const record = await this.newsStore.ingestRecord({
          title: item.title,
          content: item.content,
          pubTime: item.pubDate ?? new Date(),
          dedupKey,
          metadata: {
            source: feed.source,
            feedId: id,
            link: item.link,
            guid: item.guid,
            ingestSource: 'rss',
            dedupKey,
            ...(feed.categories && feed.categories.length > 0 ? { categories: feed.categories.join(',') } : {}),
            ...(item.image ? { image: item.image } : {}),
          },
        })
        if (record) {
          ingested += 1
          await this.onIngested?.(record)
        }
      }
      this.healthById.set(id, {
        status: 'healthy',
        consecutiveFailures: 0,
        lastCheckedAt: now,
        lastSuccessAt: now,
        lastItemCount: items.length,
        lastIngestedCount: ingested,
      })
      return { fetched: items.length, ingested }
    } catch (err) {
      const prev = this.healthById.get(id)
      this.healthById.set(id, {
        status: 'broken',
        consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
        lastCheckedAt: now,
        ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
        lastError: {
          message: err instanceof Error ? err.message : String(err),
          method: 'rss',
          at: now,
        },
      })
      throw err
    }
  }
}

export function createScriptNewsfeedManager(deps: ScriptNewsfeedManagerDeps): ScriptNewsfeedManager {
  return new ScriptNewsfeedManager(deps)
}
