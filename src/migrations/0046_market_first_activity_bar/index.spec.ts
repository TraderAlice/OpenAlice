import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateMarketFirstActivityBar } from './index.js'

const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('0046_market_first_activity_bar migration', () => {
  it('promotes market to the top of primary when legacy layout starts with chat', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m46-'))
    homes.push(home)
    const file = join(home, 'data', 'ui-layout.json')
    await mkdir(join(home, 'data'), { recursive: true })
    await writeFile(file, JSON.stringify({
      version: 1,
      groups: [
        { id: 'primary', items: ['chat', 'inbox', 'issue', 'auto-quant', 'tracked', 'market'] },
        { id: 'system', items: ['settings', 'dev'] },
      ],
      hidden: [],
    }), 'utf8')

    expect(await migrateMarketFirstActivityBar(home)).toBe(true)
    const updated = JSON.parse(await readFile(file, 'utf8'))
    expect(updated.groups[0].items).toEqual(['market', 'chat', 'inbox', 'issue', 'auto-quant', 'tracked'])

    // Idempotent on second run
    expect(await migrateMarketFirstActivityBar(home)).toBe(false)
  })

  it('respects hidden market or custom-group placement', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m46-custom-'))
    homes.push(home)
    const file = join(home, 'data', 'ui-layout.json')
    await mkdir(join(home, 'data'), { recursive: true })
    const hiddenDoc = {
      version: 1,
      groups: [{ id: 'primary', items: ['chat', 'inbox', 'market'] }],
      hidden: ['market'],
    }
    await writeFile(file, JSON.stringify(hiddenDoc), 'utf8')
    expect(await migrateMarketFirstActivityBar(home)).toBe(false)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(hiddenDoc)
  })

  it('is a no-op when ui-layout.json does not exist', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m46-missing-'))
    homes.push(home)
    expect(await migrateMarketFirstActivityBar(home)).toBe(false)
  })
})
