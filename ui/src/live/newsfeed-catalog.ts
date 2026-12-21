import { useEffect } from 'react'
import { create } from 'zustand'
import {
  newsfeedApi,
  type PullNewsfeedResponse,
  type UnifiedNewsfeedCatalogItem,
  type UnifiedRssFeedCatalogItem,
} from '../api/newsfeed'

interface NewsfeedCatalogState {
  enabled: boolean
  intervalMinutes: number
  retentionDays: number
  maxInMemory: number
  sources: UnifiedNewsfeedCatalogItem[]
  rssFeeds: UnifiedRssFeedCatalogItem[]
  loading: boolean
  loaded: boolean
  error: string | null
  lastFetchedAt: number
  refresh: (opts?: { silent?: boolean; force?: boolean }) => Promise<void>
  updateSettings: (patch: { enabled?: boolean; intervalMinutes?: number; retentionDays?: number }) => Promise<void>
  toggleSource: (id: string, enabled: boolean) => Promise<void>
  forkBuiltin: (id: string, workspaceId: string, opts?: { entry?: string; force?: boolean }) => Promise<{ entry: string; absPath: string }>
  restoreBuiltin: (id: string) => Promise<void>
  unregisterSource: (id: string) => Promise<void>
  pullSource: (id: string) => Promise<PullNewsfeedResponse>
  pullAll: () => Promise<{ totalFetched: number; totalIngested: number; sources: number }>
  upsertRss: (feed: { name: string; url: string; source: string; categories?: string[]; description?: string; enabled?: boolean }) => Promise<void>
  removeRss: (source: string) => Promise<void>
}

let inFlight: Promise<void> | null = null

export const useNewsfeedCatalogStore = create<NewsfeedCatalogState>((set, get) => ({
  enabled: true,
  intervalMinutes: 10,
  retentionDays: 7,
  maxInMemory: 2000,
  sources: [],
  rssFeeds: [],
  loading: false,
  loaded: false,
  error: null,
  lastFetchedAt: 0,

  async refresh(opts = {}) {
    if (!opts.force && inFlight) return inFlight
    if (!opts.silent) set({ loading: true, error: null })
    const task = newsfeedApi
      .catalog()
      .then((catalog) => {
        set({
          enabled: catalog.enabled,
          intervalMinutes: catalog.intervalMinutes,
          retentionDays: catalog.retentionDays,
          maxInMemory: catalog.maxInMemory,
          sources: catalog.sources,
          rssFeeds: catalog.rssFeeds,
          loading: false,
          loaded: true,
          error: null,
          lastFetchedAt: Date.now(),
        })
      })
      .catch((err: unknown) => {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        })
      })
      .finally(() => {
        if (inFlight === task) inFlight = null
      })
    inFlight = task
    return task
  },

  async updateSettings(patch) {
    set((s) => ({ ...s, ...patch }))
    await newsfeedApi.updateSettings(patch)
    await get().refresh({ silent: true, force: true })
  },

  async toggleSource(id, enabled) {
    if (id.startsWith('rss:')) {
      set((s) => ({
        rssFeeds: s.rssFeeds.map((f) => (f.id === id ? { ...f, enabled, active: s.enabled && enabled } : f)),
      }))
    } else {
      set((s) => ({
        sources: s.sources.map((src) => (src.id === id ? { ...src, enabled } : src)),
      }))
    }
    await newsfeedApi.toggleSource(id, enabled)
    await get().refresh({ silent: true, force: true })
  },

  async forkBuiltin(id, workspaceId, opts) {
    const res = await newsfeedApi.forkBuiltin(id, workspaceId, opts)
    await get().refresh({ silent: true, force: true })
    return { entry: res.entry, absPath: res.absPath }
  },

  async restoreBuiltin(id) {
    await newsfeedApi.restoreBuiltin(id)
    await get().refresh({ silent: true, force: true })
  },

  async unregisterSource(id) {
    await newsfeedApi.unregisterSource(id)
    await get().refresh({ silent: true, force: true })
  },

  async pullSource(id) {
    const res = await newsfeedApi.pullSource(id)
    await get().refresh({ silent: true, force: true })
    return res
  },

  async pullAll() {
    const res = await newsfeedApi.pullAll()
    await get().refresh({ silent: true, force: true })
    return res
  },

  async upsertRss(feed) {
    await newsfeedApi.upsertRss(feed)
    await get().refresh({ silent: true, force: true })
  },

  async removeRss(source) {
    await newsfeedApi.removeRss(source)
    await get().refresh({ silent: true, force: true })
  },
}))

const STALE_MS = 30_000

export function useNewsfeedCatalog(): NewsfeedCatalogState {
  const state = useNewsfeedCatalogStore()
  useEffect(() => {
    if (!state.loaded || Date.now() - state.lastFetchedAt > STALE_MS) {
      void state.refresh({ silent: state.loaded })
    }
  }, [state.loaded, state.lastFetchedAt, state.refresh])
  return state
}
