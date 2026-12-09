import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ViewSpec } from './types'
import { reloadOnHotUpdate } from '../lib/hmr'

reloadOnHotUpdate('tabs/watchlist-store')

type AssetClass = Extract<ViewSpec, { kind: 'market-detail' }>['params']['assetClass']

export interface WatchlistEntry {
  assetClass: AssetClass
  symbol: string
  /** ms since epoch — used for sort order. Newest pinned first. */
  addedAt: number
}

interface WatchlistState {
  entries: WatchlistEntry[]
  /** Keys (`assetClass:symbol`) explicitly removed by the user so auto-sync from bound datafeeds won't re-add them. */
  dismissedBoundKeys: string[]
}

interface WatchlistActions {
  add: (assetClass: AssetClass, symbol: string) => void
  remove: (assetClass: AssetClass, symbol: string) => void
  has: (assetClass: AssetClass, symbol: string) => boolean
  syncBoundAssets: (items: ReadonlyArray<{ assetClass: AssetClass; symbol: string }>) => void
}

function entryKey(assetClass: AssetClass, symbol: string): string {
  return `${assetClass}:${symbol.toLowerCase()}`
}

/**
 * Pinned market assets the user wants quick access to. Persisted in
 * localStorage. Phase-2 minimal — just an unordered list, no folders or
 * tags. Sort is newest-first so freshly pinned assets jump to the top.
 *
 * Backed by `openalice.watchlist.v1`. Phase 3+ may sync to the backend
 * once the persistence story for personal config solidifies.
 */
export const useWatchlist = create<WatchlistState & WatchlistActions>()(
  persist(
    (set, get) => ({
      entries: [],
      dismissedBoundKeys: [],
      add: (assetClass, symbol) => {
        set((state) => {
          const key = entryKey(assetClass, symbol)
          const dismissed = (state.dismissedBoundKeys ?? []).filter((k) => k !== key)
          if (state.entries.some((e) => entryKey(e.assetClass, e.symbol) === key)) {
            return dismissed.length === (state.dismissedBoundKeys ?? []).length
              ? state
              : { dismissedBoundKeys: dismissed }
          }
          return {
            entries: [{ assetClass, symbol, addedAt: Date.now() }, ...state.entries],
            dismissedBoundKeys: dismissed,
          }
        })
      },
      remove: (assetClass, symbol) => {
        set((state) => {
          const key = entryKey(assetClass, symbol)
          const dismissed = state.dismissedBoundKeys ?? []
          return {
            entries: state.entries.filter((e) => entryKey(e.assetClass, e.symbol) !== key),
            dismissedBoundKeys: dismissed.includes(key) ? dismissed : [...dismissed, key],
          }
        })
      },
      has: (assetClass, symbol) => {
        const key = entryKey(assetClass, symbol)
        return get().entries.some((e) => entryKey(e.assetClass, e.symbol) === key)
      },
      syncBoundAssets: (items) => {
        if (items.length === 0) return
        set((state) => {
          const existing = new Set(state.entries.map((e) => entryKey(e.assetClass, e.symbol)))
          const dismissed = new Set(state.dismissedBoundKeys ?? [])
          const additions: WatchlistEntry[] = []
          const now = Date.now()
          for (const item of items) {
            const key = entryKey(item.assetClass, item.symbol)
            if (existing.has(key) || dismissed.has(key)) continue
            existing.add(key)
            additions.push({ assetClass: item.assetClass, symbol: item.symbol, addedAt: now })
          }
          if (additions.length === 0) return state
          return { entries: [...additions, ...state.entries] }
        })
      },
    }),
    {
      name: 'openalice.watchlist.v1',
      version: 1,
    },
  ),
)
