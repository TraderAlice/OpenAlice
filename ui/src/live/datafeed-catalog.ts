import { useEffect } from 'react'
import { create } from 'zustand'
import {
  datafeedApi,
  type UnifiedDatafeedBindingSummary,
  type UnifiedDatafeedCatalogItem,
} from '../api/datafeed'
import type { AssetClass } from '../api/market'

interface DatafeedCatalogState {
  sources: UnifiedDatafeedCatalogItem[]
  bindings: UnifiedDatafeedBindingSummary[]
  loading: boolean
  loaded: boolean
  error: string | null
  lastFetchedAt: number
  refresh: (opts?: { silent?: boolean; force?: boolean }) => Promise<void>
  toggleSource: (id: string, enabled: boolean) => Promise<void>
  forkBuiltin: (id: string, workspaceId: string, opts?: { entry?: string; force?: boolean }) => Promise<{ entry: string; absPath: string }>
  restoreBuiltin: (id: string) => Promise<void>
  unregisterSource: (id: string, removeBindings?: boolean) => Promise<void>
  unbindAsset: (assetClass: AssetClass, symbol: string) => Promise<void>
}

let inFlight: Promise<void> | null = null

export const useDatafeedCatalogStore = create<DatafeedCatalogState>((set, get) => ({
  sources: [],
  bindings: [],
  loading: false,
  loaded: false,
  error: null,
  lastFetchedAt: 0,

  async refresh(opts = {}) {
    if (!opts.force && inFlight) return inFlight
    if (!opts.silent) set({ loading: true, error: null })
    const task = datafeedApi
      .catalog()
      .then((catalog) => {
        set({
          sources: catalog.sources ?? [],
          bindings: catalog.bindings ?? [],
          loading: false,
          loaded: true,
          error: null,
          lastFetchedAt: Date.now(),
        })
      })
      .catch((err) => {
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

  async toggleSource(id, enabled) {
    await datafeedApi.toggleSource(id, enabled)
    await get().refresh({ silent: true, force: true })
  },

  async forkBuiltin(id, workspaceId, opts) {
    const res = await datafeedApi.forkBuiltin(id, workspaceId, opts)
    await get().refresh({ silent: true, force: true })
    return { entry: res.entry, absPath: res.absPath }
  },

  async restoreBuiltin(id) {
    await datafeedApi.restoreBuiltin(id)
    await get().refresh({ silent: true, force: true })
  },

  async unregisterSource(id, removeBindings = false) {
    await datafeedApi.unregisterSource(id, removeBindings)
    await get().refresh({ silent: true, force: true })
  },

  async unbindAsset(assetClass, symbol) {
    await datafeedApi.unbindAsset(assetClass, symbol)
    await get().refresh({ silent: true, force: true })
  },
}))

let focusListeners = 0
let detachFocusListeners: (() => void) | null = null

const CATALOG_POLL_MS = 60_000

function subscribeFocusRefresh(): () => void {
  focusListeners++
  if (focusListeners === 1 && typeof window !== 'undefined') {
    const onFocus = () => {
      if (Date.now() - useDatafeedCatalogStore.getState().lastFetchedAt > 1500) {
        void useDatafeedCatalogStore.getState().refresh({ silent: true })
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus()
    }
    // Lightweight visible-tab sync so background backend health checks appear
    // without manual reload (reads local in-memory health state; zero upstream traffic).
    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void useDatafeedCatalogStore.getState().refresh({ silent: true })
      }
    }, CATALOG_POLL_MS)
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    detachFocusListeners = () => {
      window.clearInterval(pollTimer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
  return () => {
    focusListeners = Math.max(0, focusListeners - 1)
    if (focusListeners === 0 && detachFocusListeners) {
      detachFocusListeners()
      detachFocusListeners = null
    }
  }
}

/** Shared reactive access to the unified Market Datafeeds catalog & bound assets. */
export function useDatafeedCatalog() {
  const state = useDatafeedCatalogStore()

  useEffect(() => {
    const { loaded, lastFetchedAt, refresh } = useDatafeedCatalogStore.getState()
    if (!loaded || Date.now() - lastFetchedAt > 5000) {
      void refresh({ silent: loaded })
    }
    return subscribeFocusRefresh()
  }, [])

  return state
}
