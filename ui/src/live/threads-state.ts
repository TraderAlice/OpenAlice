import { create } from 'zustand'
import type { ViewSpec } from '../tabs/types'

export type ThreadsHarnessFilter = 'all' | 'chat' | 'auto-quant' | 'prediction'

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
