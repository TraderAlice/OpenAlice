// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  defineVariantExperiment,
  EXPERIMENTS_CACHE_KEY,
  MARKET_OVERVIEW_EXPERIMENT,
  reconcileExperimentEntry,
  selectDrawnExperimentValue,
  selectSavedExperimentValue,
  useExperimentsStore,
} from './index'

const sampleDef = defineVariantExperiment({
  kind: 'variant',
  id: 'sampleLayout',
  title: 'Sample Layout',
  description: 'Test multi-variant rollout state machine',
  stage: 'exploration',
  defaultValue: 'classic',
  baselineValue: 'classic',
  rolloutGeneration: 0,
  variants: [
    { id: 'classic', label: 'Classic', shortLabel: 'Classic', description: 'Baseline' },
    { id: 'binance', label: 'Binance', shortLabel: 'Binance', description: 'Boards overview' },
    { id: 'columns', label: 'Columns', shortLabel: 'Columns', description: '3-column ranker' },
  ],
})

describe('Orca-style Experiment Rollout State Machine', () => {
  beforeEach(() => {
    localStorage.removeItem(EXPERIMENTS_CACHE_KEY)
    useExperimentsStore.getState().resetToDefaults()
  })

  afterEach(() => {
    localStorage.removeItem(EXPERIMENTS_CACHE_KEY)
    useExperimentsStore.getState().resetToDefaults()
  })

  it('performs a one-shot default-on flip when rolloutGeneration increments, then respects explicit user rollback', () => {
    // Profile saved at generation 0 on baseline 'classic'
    const preRollout = {
      value: 'classic',
      appliedGeneration: 0,
      userModified: true,
      everEnabled: false,
      updatedAt: '2026-12-01T00:00:00.000Z',
    }

    // Release bumps defaultValue -> 'binance' and rolloutGeneration -> 1
    const gen1Def = { ...sampleDef, defaultValue: 'binance' as const, rolloutGeneration: 1 }
    const flipped = reconcileExperimentEntry(gen1Def, preRollout)
    expect(flipped.migrated).toBe(true)
    expect(flipped.entry.value).toBe('binance')
    expect(flipped.entry.appliedGeneration).toBe(1)
    expect(flipped.entry.everEnabled).toBe(true)

    // User subsequently switches back to 'classic' at generation 1
    const explicitRollback = {
      ...flipped.entry,
      value: 'classic',
      userModified: true,
    }

    // Next boot at generation 1 MUST preserve their explicit 'classic' preference
    const nextBoot = reconcileExperimentEntry(gen1Def, explicitRollback)
    expect(nextBoot.migrated).toBe(false)
    expect(nextBoot.entry.value).toBe('classic')
    expect(nextBoot.entry.userModified).toBe(true)
  })

  it('preserves an early adopter non-baseline variant when rolloutGeneration increments', () => {
    const earlyAdopter = {
      value: 'columns',
      appliedGeneration: 0,
      userModified: true,
      everEnabled: true,
      updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const gen1Def = { ...sampleDef, defaultValue: 'binance' as const, rolloutGeneration: 1 }
    const reconciled = reconcileExperimentEntry(gen1Def, earlyAdopter)
    expect(reconciled.migrated).toBe(true)
    expect(reconciled.entry.value).toBe('columns')
    expect(reconciled.entry.appliedGeneration).toBe(1)
  })

  it('self-heals retired gen-1 K-line wall variants and migrates gen-1 baseline profiles to binance on generation 2', () => {
    for (const legacyId of ['wall', 'desk', 'pulse', 'cards'] as const) {
      const legacyCached = {
        value: legacyId,
        appliedGeneration: 1,
        userModified: true,
        everEnabled: true,
        updatedAt: '2026-12-20T00:00:00.000Z',
      }
      const healed = reconcileExperimentEntry(MARKET_OVERVIEW_EXPERIMENT, legacyCached)
      expect(healed.migrated).toBe(true)
      expect(healed.entry.value).toBe('binance')
      expect(healed.entry.appliedGeneration).toBe(2)
    }

    const gen1Baseline = {
      value: 'classic',
      appliedGeneration: 1,
      userModified: true,
      everEnabled: true,
      updatedAt: '2026-12-20T00:00:00.000Z',
    }
    const upgraded = reconcileExperimentEntry(MARKET_OVERVIEW_EXPERIMENT, gen1Baseline)
    expect(upgraded.migrated).toBe(true)
    expect(upgraded.entry.value).toBe('binance')
    expect(upgraded.entry.appliedGeneration).toBe(2)

    const gen2ClassicRollback = {
      ...upgraded.entry,
      value: 'classic',
      userModified: true,
    }
    const preserved = reconcileExperimentEntry(MARKET_OVERVIEW_EXPERIMENT, gen2ClassicRollback)
    expect(preserved.migrated).toBe(false)
    expect(preserved.entry.value).toBe('classic')
  })

  it('separates ephemeral previewOverrides from saved project values until commitPreviewValue is called', () => {
    const store = useExperimentsStore.getState()
    expect(selectSavedExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('binance')
    expect(selectDrawnExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('binance')

    // Preview 'heatmap' without saving
    store.setPreviewValue('marketOverview', 'heatmap')
    expect(selectDrawnExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('heatmap')
    expect(selectSavedExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('binance')

    // Clear preview -> drawn snaps back to 'binance'
    store.setPreviewValue('marketOverview', undefined)
    expect(selectDrawnExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('binance')

    // Preview 'columns' and commit as default -> saved becomes 'columns'
    store.setPreviewValue('marketOverview', 'columns')
    store.commitPreviewValue('marketOverview')
    expect(selectSavedExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('columns')
    expect(selectDrawnExperimentValue(useExperimentsStore.getState(), 'marketOverview')).toBe('columns')
    expect(useExperimentsStore.getState().previewOverrides.marketOverview).toBeUndefined()
  })
})
