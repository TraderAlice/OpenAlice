import { create } from 'zustand'
import { preferencesApi, type PersistedExperimentEntry } from '../api/preferences'
import { reloadOnHotUpdate } from '../lib/hmr'
import {
  EXPERIMENT_DEFINITIONS,
  getExperimentDefinition,
  type ExperimentDefinition,
  type ExperimentId,
  type ExperimentValueMap,
} from './registry'
import { isValidExperimentValue, reconcileExperimentEntry } from './rollout'

reloadOnHotUpdate('experiments/store')

export const EXPERIMENTS_CACHE_KEY = 'openalice.experiments.cache.v1'
const LEGACY_BETA_STORAGE_KEY = 'openalice.beta-features.v1'

type SavedEntriesMap = Record<ExperimentId, PersistedExperimentEntry>
type PreviewOverridesMap = Partial<Record<ExperimentId, boolean | string>>

function parseCoercedValue(def: ExperimentDefinition, raw: string | null): boolean | string | undefined {
  if (raw === null) return undefined
  if (def.kind === 'boolean') {
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
    return undefined
  }
  return isValidExperimentValue(def, raw) ? raw : undefined
}

export function readUrlPreviewOverrides(search?: string): PreviewOverridesMap {
  const qs = search ?? (typeof window !== 'undefined' ? window.location.search : '')
  if (!qs) return {}
  const params = new URLSearchParams(qs)
  const out: PreviewOverridesMap = {}
  for (const def of EXPERIMENT_DEFINITIONS) {
    const raw = params.get(`preview.${def.id}`)
    const parsed = parseCoercedValue(def, raw)
    if (parsed !== undefined) {
      out[def.id as ExperimentId] = parsed
    }
  }
  return out
}

function syncUrlPreviewParam(id: ExperimentId, value: boolean | string | undefined): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return
  try {
    const url = new URL(window.location.href)
    const key = `preview.${id}`
    if (value === undefined) {
      if (!url.searchParams.has(key)) return
      url.searchParams.delete(key)
    } else {
      url.searchParams.set(key, String(value))
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  } catch {
    // ignore URL sync issues in synthetic test environments
  }
}

function readLocalCache(): {
  entries: Partial<Record<string, PersistedExperimentEntry>>
  absorbedLegacyPatch: Record<string, PersistedExperimentEntry> | null
} {
  if (typeof localStorage === 'undefined') {
    return { entries: {}, absorbedLegacyPatch: null }
  }
  let cached: Record<string, PersistedExperimentEntry> = {}
  try {
    const raw = localStorage.getItem(EXPERIMENTS_CACHE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { entries?: Record<string, PersistedExperimentEntry> }
      if (parsed && typeof parsed.entries === 'object' && parsed.entries) {
        cached = { ...parsed.entries }
      }
    }
  } catch {
    // ignore malformed local cache
  }

  // Silent one-time absorption of pre-experiments `openalice.beta-features.v1`
  let absorbedLegacyPatch: Record<string, PersistedExperimentEntry> | null = null
  try {
    const legacyRaw = localStorage.getItem(LEGACY_BETA_STORAGE_KEY)
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as { state?: Record<string, unknown> } | Record<string, unknown>
      const stateObj = (parsed && typeof parsed === 'object' && 'state' in parsed && parsed.state && typeof parsed.state === 'object')
        ? (parsed.state as Record<string, unknown>)
        : (parsed as Record<string, unknown>)
      const now = new Date().toISOString()
      const patch: Record<string, PersistedExperimentEntry> = {}
      for (const key of ['office', 'autoPrediction', 'commander'] as const) {
        if (stateObj?.[key] === true && !cached[key]) {
          const entry: PersistedExperimentEntry = {
            value: true,
            appliedGeneration: 0,
            userModified: true,
            everEnabled: true,
            updatedAt: now,
          }
          cached[key] = entry
          patch[key] = entry
        }
      }
      localStorage.removeItem(LEGACY_BETA_STORAGE_KEY)
      if (Object.keys(patch).length > 0) {
        absorbedLegacyPatch = patch
      }
    }
  } catch {
    try { localStorage.removeItem(LEGACY_BETA_STORAGE_KEY) } catch { /* ignore */ }
  }

  return { entries: cached, absorbedLegacyPatch }
}

function writeLocalCache(entries: SavedEntriesMap): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(EXPERIMENTS_CACHE_KEY, JSON.stringify({ version: 1, entries }))
  } catch {
    // ignore quota errors
  }
}

function buildReconciledEntries(raw: Partial<Record<string, PersistedExperimentEntry>>): {
  entries: SavedEntriesMap
  migratedPatch: Record<string, PersistedExperimentEntry>
} {
  const now = new Date().toISOString()
  const entries = {} as SavedEntriesMap
  const migratedPatch: Record<string, PersistedExperimentEntry> = {}

  for (const def of EXPERIMENT_DEFINITIONS) {
    const id = def.id as ExperimentId
    const { entry, migrated } = reconcileExperimentEntry(def, raw[id], now)
    entries[id] = entry
    if (migrated) {
      migratedPatch[id] = entry
    }
  }

  return { entries, migratedPatch }
}

function isAutomatedTestEnv(): boolean {
  return (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test'
}

export interface ExperimentsStoreState {
  entries: SavedEntriesMap
  previewOverrides: PreviewOverridesMap
  urlPreviewIds: Partial<Record<ExperimentId, boolean>>
  hydratedFromServer: boolean
  setSavedValue: <K extends ExperimentId>(id: K, value: ExperimentValueMap[K]) => void
  setPreviewValue: <K extends ExperimentId>(id: K, value: ExperimentValueMap[K] | undefined) => void
  commitPreviewValue: (id: ExperimentId) => void
  resetToDefaults: () => void
  hydrateFromServer: () => Promise<void>
}

function createInitialState(): Pick<ExperimentsStoreState, 'entries' | 'previewOverrides' | 'urlPreviewIds'> {
  const { entries: cached } = readLocalCache()
  const { entries } = buildReconciledEntries(cached)
  const urlPreviews = readUrlPreviewOverrides()
  const urlPreviewIds: Partial<Record<ExperimentId, boolean>> = {}
  for (const k of Object.keys(urlPreviews) as ExperimentId[]) {
    urlPreviewIds[k] = true
  }
  return {
    entries,
    previewOverrides: urlPreviews,
    urlPreviewIds,
  }
}

export const useExperimentsStore = create<ExperimentsStoreState>((set, get) => {
  const initial = createInitialState()

  return {
    ...initial,
    hydratedFromServer: false,

    setSavedValue: (id, value) => {
      const def = getExperimentDefinition(id)
      if (!isValidExperimentValue(def, value)) return
      const now = new Date().toISOString()
      const prev = get().entries[id]
      const nextEntry: PersistedExperimentEntry = {
        value,
        appliedGeneration: def.rolloutGeneration,
        userModified: true,
        everEnabled: Boolean(prev?.everEnabled) || (def.kind === 'boolean' ? value === true : String(value) !== def.baselineValue),
        updatedAt: now,
      }
      const nextEntries = { ...get().entries, [id]: nextEntry }
      const nextPreviews = { ...get().previewOverrides }
      delete nextPreviews[id]
      syncUrlPreviewParam(id, undefined)

      set({
        entries: nextEntries,
        previewOverrides: nextPreviews,
      })
      writeLocalCache(nextEntries)

      if (!isAutomatedTestEnv() && typeof fetch !== 'undefined') {
        void preferencesApi.saveExperiments({ [id]: nextEntry }).catch(() => undefined)
      }
    },

    setPreviewValue: (id, value) => {
      const def = getExperimentDefinition(id)
      const nextPreviews = { ...get().previewOverrides }
      if (value === undefined) {
        delete nextPreviews[id]
        syncUrlPreviewParam(id, undefined)
      } else {
        if (!isValidExperimentValue(def, value)) return
        nextPreviews[id] = value
        syncUrlPreviewParam(id, value)
      }
      set({ previewOverrides: nextPreviews })
    },

    commitPreviewValue: (id) => {
      const preview = get().previewOverrides[id]
      if (preview === undefined) return
      get().setSavedValue(id, preview as never)
    },

    resetToDefaults: () => {
      const { entries } = buildReconciledEntries({})
      writeLocalCache(entries)
      set({
        entries,
        previewOverrides: {},
        urlPreviewIds: {},
      })
    },

    hydrateFromServer: async () => {
      if (isAutomatedTestEnv() || typeof fetch === 'undefined') return
      try {
        const { absorbedLegacyPatch } = readLocalCache()
        const server = await preferencesApi.getExperiments()
        const mergedRaw: Partial<Record<string, PersistedExperimentEntry>> = {
          ...(absorbedLegacyPatch ?? {}),
          ...server.entries,
        }
        const { entries, migratedPatch } = buildReconciledEntries(mergedRaw)
        writeLocalCache(entries)
        set({ entries, hydratedFromServer: true })

        const outgoingPatch = {
          ...(absorbedLegacyPatch ?? {}),
          ...migratedPatch,
        }
        if (Object.keys(outgoingPatch).length > 0) {
          void preferencesApi.saveExperiments(outgoingPatch).catch(() => undefined)
        }
      } catch {
        set({ hydratedFromServer: true })
      }
    },
  }
})

// Kick off non-blocking project-file hydration outside unit-test environments.
if (typeof window !== 'undefined' && !isAutomatedTestEnv()) {
  queueMicrotask(() => {
    void useExperimentsStore.getState().hydrateFromServer()
  })
}

/** Select the DRAWN value (`previewOverride ?? savedValue`) — use everywhere UI is rendered. */
export function selectDrawnExperimentValue<K extends ExperimentId>(
  state: Pick<ExperimentsStoreState, 'entries' | 'previewOverrides'>,
  id: K,
): ExperimentValueMap[K] {
  const preview = state.previewOverrides[id]
  if (preview !== undefined) return preview as ExperimentValueMap[K]
  const entry = state.entries[id]
  if (entry !== undefined) return entry.value as ExperimentValueMap[K]
  return getExperimentDefinition(id).defaultValue as ExperimentValueMap[K]
}

/** Select the SAVED value — use in Settings controls to reflect persisted project truth. */
export function selectSavedExperimentValue<K extends ExperimentId>(
  state: Pick<ExperimentsStoreState, 'entries'>,
  id: K,
): ExperimentValueMap[K] {
  const entry = state.entries[id]
  if (entry !== undefined) return entry.value as ExperimentValueMap[K]
  return getExperimentDefinition(id).defaultValue as ExperimentValueMap[K]
}

export function useExperimentValue<K extends ExperimentId>(id: K): ExperimentValueMap[K] {
  return useExperimentsStore((state) => selectDrawnExperimentValue(state, id))
}

export function useExperimentSavedValue<K extends ExperimentId>(id: K): ExperimentValueMap[K] {
  return useExperimentsStore((state) => selectSavedExperimentValue(state, id))
}

export function useShouldShowInPageSwitcher(id: ExperimentId): boolean {
  return useExperimentsStore((state) => {
    const def = getExperimentDefinition(id)
    if (def.kind !== 'variant' || def.stage === 'graduated') return false
    if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) return true
    if (state.urlPreviewIds[id] || state.previewOverrides[id] !== undefined) return true
    return selectDrawnExperimentValue(state, 'showInPageExperimentSwitcher') === true
  })
}
