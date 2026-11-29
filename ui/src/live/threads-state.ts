import { create } from 'zustand'
import type { ViewSpec } from '../tabs/types'

export type ThreadsHarnessFilter = 'all' | 'chat' | 'auto-quant' | 'prediction'

const REMEMBERABLE_THREAD_KINDS = new Set<string>([
  'workspace',
  'harness-surface',
  'chat-landing',
  'auto-quant-landing',
  'auto-prediction-landing',
])

/**
 * Whether a ViewSpec represents a real Threads conversation/studio/landing
 * surface that clicking `Threads` should resume later. Excludes router/entry
 * specs (`threads`), `commander`, `quick-start`, and non-thread surfaces.
 */
export function isRememberableThreadSpec(spec: ViewSpec | null | undefined): spec is ViewSpec {
  return Boolean(spec && REMEMBERABLE_THREAD_KINDS.has(spec.kind))
}

export interface ThreadsState {
  /** Most recently visited thread/studio spec for resuming when clicking Threads. */
  lastSpec: ViewSpec | null
  filter: ThreadsHarnessFilter
  searchQuery: string
  setLastSpec: (spec: ViewSpec | null) => void
  setFilter: (filter: ThreadsHarnessFilter) => void
  setSearchQuery: (query: string) => void
}

export const useThreadsState = create<ThreadsState>((set) => ({
  lastSpec: null,
  filter: 'all',
  searchQuery: '',
  setLastSpec: (lastSpec) => set({ lastSpec }),
  setFilter: (filter) => set({ filter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
}))
