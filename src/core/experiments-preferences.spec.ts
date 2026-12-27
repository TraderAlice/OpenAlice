import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  readExperimentsPreferences,
  saveExperimentsPreferencesPatch,
} from './experiments-preferences.js'

describe('experimentsPreferences persistence', () => {
  let dir = ''
  let filePath = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-experiments-'))
    filePath = join(dir, 'experiments.json')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('returns empty schemaVersion 1 preferences when file does not exist', async () => {
    await expect(readExperimentsPreferences(filePath)).resolves.toEqual({
      schemaVersion: 1,
      entries: {},
    })
  })

  it('atomically merges boolean and variant entries and supports deletion via null', async () => {
    const first = await saveExperimentsPreferencesPatch({
      entries: {
        marketOverview: {
          value: 'wall',
          appliedGeneration: 1,
          userModified: false,
          everEnabled: true,
        },
        office: {
          value: true,
          appliedGeneration: 0,
          userModified: true,
          everEnabled: true,
        },
      },
    }, filePath)

    expect(first.entries['marketOverview']?.value).toBe('wall')
    expect(first.entries['office']?.value).toBe(true)

    const second = await saveExperimentsPreferencesPatch({
      entries: {
        marketOverview: {
          value: 'desk',
          appliedGeneration: 1,
          userModified: true,
          everEnabled: true,
        },
        office: null,
      },
    }, filePath)

    expect(second.entries['marketOverview']?.value).toBe('desk')
    expect(second.entries['marketOverview']?.userModified).toBe(true)
    expect(second.entries['office']).toBeUndefined()

    const reloaded = await readExperimentsPreferences(filePath)
    expect(reloaded).toEqual(second)
  })
})
