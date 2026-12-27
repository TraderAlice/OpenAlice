import type { PersistedExperimentEntry } from '../api/preferences'
import type { ExperimentDefinition } from './registry'

export interface ReconciledExperimentResult {
  readonly entry: PersistedExperimentEntry
  /** True when one-shot rollout migration or invalid-variant convergence changed the stored record. */
  readonly migrated: boolean
}

export function isValidExperimentValue(def: ExperimentDefinition, candidate: unknown): candidate is boolean | string {
  if (def.kind === 'boolean') {
    return typeof candidate === 'boolean'
  }
  return typeof candidate === 'string' && def.variants.some((v) => v.id === candidate)
}

function baselineFor(def: ExperimentDefinition): boolean | string {
  if (def.kind === 'boolean') {
    return def.baselineValue ?? false
  }
  return def.baselineValue
}

function isNonBaseline(def: ExperimentDefinition, value: boolean | string): boolean {
  return value !== baselineFor(def)
}

/**
 * Pure Orca-inspired progressive rollout state machine:
 *
 * 1. Uninitialized profiles start at `def.defaultValue` with `appliedGeneration = def.rolloutGeneration`.
 * 2. Invalid or retired variant IDs converge safely to `def.defaultValue`.
 * 3. When `def.rolloutGeneration > stored.appliedGeneration`:
 *    - Profiles sitting on the pre-rollout baseline (e.g. `false` or `'classic'`) flip ONCE to
 *      `def.defaultValue` and advance `appliedGeneration` to `def.rolloutGeneration`.
 *    - Early adopters who had already selected a non-baseline variant (e.g. `'desk'`) keep their
 *      explicit choice while advancing `appliedGeneration`.
 * 4. Once `appliedGeneration === def.rolloutGeneration`, any explicit user choice (including
 *    switching back to `'classic'` or `false`) sticks permanently across restarts.
 */
export function reconcileExperimentEntry(
  def: ExperimentDefinition,
  stored: PersistedExperimentEntry | undefined,
  nowIso = new Date().toISOString(),
): ReconciledExperimentResult {
  if (!stored) {
    return {
      entry: {
        value: def.defaultValue,
        appliedGeneration: def.rolloutGeneration,
        userModified: false,
        everEnabled: isNonBaseline(def, def.defaultValue),
        updatedAt: nowIso,
      },
      migrated: false,
    }
  }

  const validStored = isValidExperimentValue(def, stored.value)
  const currentValue = validStored ? stored.value : def.defaultValue
  let nextValue = currentValue
  let nextUserModified = validStored ? Boolean(stored.userModified) : false
  let migrated = !validStored

  const storedGen = Number.isInteger(stored.appliedGeneration) && stored.appliedGeneration >= 0
    ? stored.appliedGeneration
    : 0

  if (storedGen < def.rolloutGeneration) {
    migrated = true
    const onBaseline = currentValue === baselineFor(def)
    if (onBaseline || !stored.userModified) {
      // One-shot default-on flip! Reset userModified for this generation;
      // if the user switches back afterwards, appliedGeneration is already current so it sticks.
      nextValue = def.defaultValue
      nextUserModified = false
    }
  }

  const everEnabled = Boolean(stored.everEnabled) || isNonBaseline(def, nextValue)

  return {
    entry: {
      value: nextValue,
      appliedGeneration: Math.max(storedGen, def.rolloutGeneration),
      userModified: nextUserModified,
      everEnabled,
      updatedAt: migrated ? nowIso : (stored.updatedAt ?? nowIso),
    },
    migrated,
  }
}
