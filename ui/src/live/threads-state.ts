import { create } from 'zustand'
import type { ViewSpec } from '../tabs/types'

export type ThreadsHarnessFilter = 'all' | 'chat' | 'auto-quant' | 'prediction'
export type ThreadsSourceFilter = 'all' | 'interactive' | 'delegated' | 'issue'
export type ThreadsPresenceFilter = 'active' | 'archived'

const REMEMBERABLE_THREAD_KINDS = new Set<string>([
  'workspace',
  'harness-surface',
])

/**
 * Whether a ViewSpec represents a real Threads conversation or studio
 * surface that clicking `Threads` should resume later. Excludes router/entry
 * specs (`threads`), new-chat landing composers, `commander`, `quick-start`,
 * and non-thread surfaces.
 */
export function isRememberableThreadSpec(spec: ViewSpec | null | undefined): spec is ViewSpec {
  return Boolean(spec && REMEMBERABLE_THREAD_KINDS.has(spec.kind))
}

export interface ThreadsState {
  /** Most recently visited thread/studio spec for resuming when clicking Threads. */
  lastSpec: ViewSpec | null
  filter: ThreadsHarnessFilter
  sourceFilter: ThreadsSourceFilter
  presenceFilter: ThreadsPresenceFilter
  searchQuery: string
  setLastSpec: (spec: ViewSpec | null) => void
  setFilter: (filter: ThreadsHarnessFilter) => void
  setSourceFilter: (sourceFilter: ThreadsSourceFilter) => void
  setPresenceFilter: (presenceFilter: ThreadsPresenceFilter) => void
  setSearchQuery: (query: string) => void
}

export const useThreadsState = create<ThreadsState>((set) => ({
  lastSpec: null,
  filter: 'all',
  sourceFilter: 'all',
  presenceFilter: 'active',
  searchQuery: '',
  setLastSpec: (lastSpec) => set({ lastSpec }),
  setFilter: (filter) => set({ filter }),
  setSourceFilter: (sourceFilter) => set({ sourceFilter }),
  setPresenceFilter: (presenceFilter) => set({ presenceFilter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
}))
