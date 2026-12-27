import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { DEFAULT_UPDATE_PREFERENCES, readUpdatePreferences, saveUpdatePreferences } from './update-preferences.js'

const homes: string[] = []
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))) })

it('defaults autoCheckApp and autoUpdateWorkspaces on and persists an explicit opt-out', async () => {
  const home = await mkdtemp(join(tmpdir(), 'update-preferences-'))
  homes.push(home)
  const path = join(home, 'data', 'update-preferences.json')
  expect(await readUpdatePreferences(path)).toEqual(DEFAULT_UPDATE_PREFERENCES)

  const saved = await saveUpdatePreferences({ autoCheckApp: false, autoUpdateWorkspaces: false }, path)
  expect(saved).toEqual({
    schemaVersion: 2,
    autoCheckApp: false,
    autoUpdateWorkspaces: false,
    autoUpdateAutoQuant: false,
    autoUpdateAutoPrediction: false,
  })
  expect(await readUpdatePreferences(path)).toEqual(saved)

  await writeFile(path, JSON.stringify({ autoCheckApp: 'off' }))
  await expect(readUpdatePreferences(path)).rejects.toThrow()
})

it('maps legacy per-harness inputs onto the unified autoUpdateWorkspaces switch', async () => {
  const home = await mkdtemp(join(tmpdir(), 'update-preferences-legacy-'))
  homes.push(home)
  const path = join(home, 'data', 'update-preferences.json')
  await saveUpdatePreferences({ autoCheckApp: true, autoUpdateAutoQuant: true, autoUpdateAutoPrediction: false }, path)
  expect(await readUpdatePreferences(path)).toEqual({
    schemaVersion: 2,
    autoCheckApp: true,
    autoUpdateWorkspaces: false,
    autoUpdateAutoQuant: false,
    autoUpdateAutoPrediction: false,
  })
})
