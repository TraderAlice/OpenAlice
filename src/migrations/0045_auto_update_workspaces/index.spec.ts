import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateAutoUpdateWorkspaces } from './index.js'

const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('0045_auto_update_workspaces migration', () => {
  it('upgrades v1 update-preferences.json to schemaVersion 2 with autoUpdateWorkspaces enabled', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m45-'))
    homes.push(home)
    const file = join(home, 'data', 'update-preferences.json')
    await mkdir(join(home, 'data'), { recursive: true })
    await writeFile(file, JSON.stringify({
      autoCheckApp: false,
      autoUpdateAutoQuant: false,
      autoUpdateAutoPrediction: false,
    }), 'utf8')

    expect(await migrateAutoUpdateWorkspaces(home)).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      schemaVersion: 2,
      autoCheckApp: false,
      autoUpdateWorkspaces: true,
      autoUpdateAutoQuant: true,
      autoUpdateAutoPrediction: true,
    })
  })

  it('is idempotent and respects explicit opt-out once schemaVersion is 2', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m45-idempotent-'))
    homes.push(home)
    const file = join(home, 'data', 'update-preferences.json')
    await mkdir(join(home, 'data'), { recursive: true })
    const v2 = {
      schemaVersion: 2,
      autoCheckApp: true,
      autoUpdateWorkspaces: false,
      autoUpdateAutoQuant: false,
      autoUpdateAutoPrediction: false,
    }
    await writeFile(file, JSON.stringify(v2), 'utf8')

    expect(await migrateAutoUpdateWorkspaces(home)).toBe(false)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(v2)
  })

  it('is a no-op when update-preferences.json does not exist yet', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m45-missing-'))
    homes.push(home)
    expect(await migrateAutoUpdateWorkspaces(home)).toBe(false)
  })
})
