import { fetchJson } from './client'

export type ScriptNewsfeedMode = 'poll' | 'stream'

export interface NewsfeedHealthError {
  message: string
  method: string
  at: string
  exitCode?: number | null
  timedOut?: boolean
  stderr?: string
}

export interface NewsfeedHealth {
  status: 'healthy' | 'broken' | 'unverified'
  consecutiveFailures: number
  lastCheckedAt?: string
  lastSuccessAt?: string
  nextPollAt?: string
  lastItemCount?: number
  lastIngestedCount?: number
  streamRunning?: boolean
  lastError?: NewsfeedHealthError
}

export type UnifiedNewsfeedOrigin = 'builtin' | 'workspace'

export interface UnifiedNewsfeedCatalogItem {
  id: string
  origin: UnifiedNewsfeedOrigin
  displayName: string
  description?: string
  mode: ScriptNewsfeedMode
  pollIntervalMs: number
  categories: string[]
  supportsSearch: boolean
  supportsWatchlist: boolean
  enabled: boolean
  active: boolean
  overridden: boolean
  requiresApiKey?: 'fmp'
  apiKeyConfigured?: boolean
  defaultSampleSymbol?: string
  workspaceId?: string
  workspaceTag?: string
  entry?: string
  runtime?: string
  workspaceMissing?: boolean
  scriptMissing?: boolean
  disabledReason?: string
  cursor?: string | null
  health: NewsfeedHealth
}

export interface UnifiedRssFeedCatalogItem {
  id: string
  source: string
  name: string
  url: string
  categories: string[]
  description?: string
  enabled: boolean
  active: boolean
  health: NewsfeedHealth
}

export interface UnifiedNewsfeedCatalog {
  enabled: boolean
  intervalMinutes: number
  retentionDays: number
  maxInMemory: number
  sources: UnifiedNewsfeedCatalogItem[]
  rssFeeds: UnifiedRssFeedCatalogItem[]
}

export interface VerifyNewsCheckItem {
  name: 'resolve' | 'getConfig' | 'poll' | 'stream' | 'searchNews'
  status: 'pass' | 'fail' | 'skipped'
  durationMs: number
  message: string
  stderr?: string
}

export interface VerifyNewsScriptReport {
  passed: boolean
  entry: string
  resolvedRuntime?: string
  mode: ScriptNewsfeedMode
  checks: VerifyNewsCheckItem[]
  itemCount: number
  nextPollMs?: number
  cursor?: string | null
  sampleItems: Array<{
    title: string
    publishedAt: string
    source: string | null
    url: string | null
    categories: string[]
    symbols: string[]
    importance: 'normal' | 'important' | null
    sentiment: 'positive' | 'negative' | 'neutral' | null
  }>
}

export interface PullNewsfeedResponse {
  ok: boolean
  id: string
  fetched: number
  ingested: number
  durationMs: number
  nextPollMs?: number
}

export const newsfeedApi = {
  catalog(): Promise<UnifiedNewsfeedCatalog> {
    return fetchJson('/api/newsfeed/catalog')
  },

  updateSettings(patch: {
    enabled?: boolean
    intervalMinutes?: number
    retentionDays?: number
    maxInMemory?: number
  }): Promise<{ ok: boolean }> {
    return fetchJson('/api/newsfeed/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },

  toggleSource(id: string, enabled: boolean): Promise<{ ok: boolean; id: string; enabled: boolean }> {
    return fetchJson(`/api/newsfeed/sources/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    })
  },

  forkBuiltin(
    id: string,
    workspaceId: string,
    opts?: { entry?: string; force?: boolean },
  ): Promise<{ ok: boolean; id: string; workspaceId: string; entry: string; absPath: string }> {
    return fetchJson(`/api/newsfeed/sources/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      body: JSON.stringify({ workspaceId, ...opts }),
    })
  },

  restoreBuiltin(id: string): Promise<{ ok: boolean; id: string; restored: boolean }> {
    return fetchJson(`/api/newsfeed/sources/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },

  verifySource(
    id: string,
    opts?: { symbol?: string; keyword?: string; checkSearch?: boolean; allowEmpty?: boolean },
  ): Promise<{ ok: boolean; report?: VerifyNewsScriptReport; error?: string }> {
    return fetchJson(`/api/newsfeed/sources/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    })
  },

  pullSource(id: string): Promise<PullNewsfeedResponse> {
    return fetchJson(`/api/newsfeed/sources/${encodeURIComponent(id)}/pull`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },

  pullAll(): Promise<{ ok: boolean; totalFetched: number; totalIngested: number; sources: number }> {
    return fetchJson('/api/newsfeed/pull-all', {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },

  unregisterSource(id: string): Promise<{ ok: boolean; id: string; removed: boolean }> {
    return fetchJson(`/api/newsfeed/custom/sources/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },

  upsertRss(feed: {
    name: string
    url: string
    source: string
    categories?: string[]
    description?: string
    enabled?: boolean
  }): Promise<{ ok: boolean }> {
    return fetchJson('/api/newsfeed/rss', {
      method: 'POST',
      body: JSON.stringify(feed),
    })
  },

  removeRss(source: string): Promise<{ ok: boolean; removed: boolean }> {
    return fetchJson(`/api/newsfeed/rss/${encodeURIComponent(source)}`, {
      method: 'DELETE',
    })
  },
}
