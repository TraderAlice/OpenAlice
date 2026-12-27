import { reloadOnHotUpdate } from '../lib/hmr'
import {
  EXPERIMENTS_CACHE_KEY,
  selectDrawnExperimentValue,
  useExperimentsStore,
} from '../experiments'

reloadOnHotUpdate('live/beta-features')

/**
 * Unified Beta / Experiments facade.
 *
 * Delegates directly to the AliceProject-scoped `useExperimentsStore`
 * (`$OPENALICE_HOME/data/experiments.json` + first-paint cache) while keeping
 * existing selector and test-helper ergonomics (`useBetaFeatures((s) => s.office)`,
 * `useBetaFeatures.setState(...)`, `useBetaFeatures.getState()`).
 */
export const BETA_FEATURES_STORAGE_KEY = EXPERIMENTS_CACHE_KEY

export interface BetaFeatures {
  office: boolean
  autoPrediction: boolean
  commander: boolean
}

export interface BetaFeaturesStore extends BetaFeatures {
  canvas: boolean
  setOffice: (office: boolean) => void
  setAutoPrediction: (autoPrediction: boolean) => void
  setCommander: (commander: boolean) => void
  setCanvas: (canvas: boolean) => void
}

export const DEFAULT_BETA_FEATURES: BetaFeatures = {
  office: false,
  autoPrediction: false,
  commander: false,
}

export function normalizeBetaFeatures(persisted: unknown): BetaFeatures {
  const stored = persisted && typeof persisted === 'object'
    ? persisted as Record<string, unknown>
    : {}
  return {
    office: stored.office === true,
    autoPrediction: stored.autoPrediction === true,
    commander: stored.commander === true,
  }
}

function projectBetaSlice(state = useExperimentsStore.getState()): BetaFeaturesStore {
  return {
    office: selectDrawnExperimentValue(state, 'office'),
    autoPrediction: selectDrawnExperimentValue(state, 'autoPrediction'),
    commander: selectDrawnExperimentValue(state, 'commander'),
    canvas: selectDrawnExperimentValue(state, 'canvas'),
    setOffice: (office: boolean) => state.setSavedValue('office', office),
    setAutoPrediction: (autoPrediction: boolean) => state.setSavedValue('autoPrediction', autoPrediction),
    setCommander: (commander: boolean) => state.setSavedValue('commander', commander),
    setCanvas: (canvas: boolean) => state.setSavedValue('canvas', canvas),
  }
}

export function useBetaFeatures<T = BetaFeaturesStore>(
  selector?: (state: BetaFeaturesStore) => T,
): T {
  return useExperimentsStore((expState) => {
    const projected = projectBetaSlice(expState)
    return selector ? selector(projected) : (projected as unknown as T)
  })
}

useBetaFeatures.getState = (): BetaFeaturesStore => projectBetaSlice(useExperimentsStore.getState())

useBetaFeatures.setState = (partial: Partial<BetaFeatures & { canvas: boolean }>): void => {
  const store = useExperimentsStore.getState()
  if (typeof partial.office === 'boolean') store.setSavedValue('office', partial.office)
  if (typeof partial.autoPrediction === 'boolean') store.setSavedValue('autoPrediction', partial.autoPrediction)
  if (typeof partial.commander === 'boolean') store.setSavedValue('commander', partial.commander)
  if (typeof partial.canvas === 'boolean') store.setSavedValue('canvas', partial.canvas)
  else if (partial === DEFAULT_BETA_FEATURES) store.setSavedValue('canvas', true)
}
