import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateCanvasFrontDoorActivityBar } from './index.js'

const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createHomeWithLayout(layout: unknown): Promise<{ home: string; file: string }> {
  const home = await mkdtemp(join(tmpdir(), 'oa-m48-'))
  homes.push(home)
  const file = join(home, 'data', 'ui-layout.json')
  await mkdir(join(home, 'data'), { recursive: true })
  await writeFile(
    file,
    typeof layout === 'string' ? layout : JSON.stringify(layout, null, 2) + '\n',
    'utf8',
  )
  return { home, file }
}

describe('0048_canvas_front_door_activity_bar migration', () => {
  it('upgrades a v0.94.1 primary layout starting with chat to canvas, chat, market', async () => {
    const { home, file } = await createHomeWithLayout({
      version: 1,
      groups: [
        { id: 'primary', items: ['chat', 'inbox', 'issue', 'auto-quant', 'tracked', 'market'] },
        { id: 'beta', items: ['prediction', 'office', 'portfolio', 'connectors'] },
        { id: 'system', items: ['workspaces', 'automation', 'settings', 'dev'] },
      ],
      hidden: ['dev'],
    })

    expect(await migrateCanvasFrontDoorActivityBar(home)).toBe(true)
    const updated = JSON.parse(await readFile(file, 'utf8'))
    expect(updated.groups[0].items).toEqual([
      'canvas',
      'chat',
      'market',
      'inbox',
      'issue',
      'auto-quant',
      'tracked',
    ])
    expect(updated.groups[1].items).toEqual(['prediction', 'office', 'portfolio', 'connectors'])
    expect(updated.hidden).toEqual(['dev'])

    // Strictly idempotent on subsequent runs without touching disk
    const fixedTime = new Date('2026-01-01T00:00:00.000Z')
    await utimes(file, fixedTime, fixedTime)
    expect(await migrateCanvasFrontDoorActivityBar(home)).toBe(false)
    expect((await stat(file)).mtimeMs).toBe(fixedTime.getTime())
  })

  it('upgrades v0.95.0-beta.3 / 0046 market-first layouts (with or without canvas)', async () => {
    const preCanvas = await createHomeWithLayout({
      version: 1,
      groups: [
        { id: 'primary', items: ['market', 'chat', 'inbox', 'issue', 'auto-quant', 'tracked'] },
        { id: 'system', items: ['settings', 'dev'] },
      ],
      hidden: ['dev'],
    })
    expect(await migrateCanvasFrontDoorActivityBar(preCanvas.home)).toBe(true)
    expect(JSON.parse(await readFile(preCanvas.file, 'utf8')).groups[0].items).toEqual([
      'canvas',
      'chat',
      'market',
      'inbox',
      'issue',
      'auto-quant',
      'tracked',
    ])

    const beta3 = await createHomeWithLayout({
      version: 1,
      groups: [
        { id: 'primary', items: ['market', 'canvas', 'chat', 'inbox', 'issue', 'auto-quant', 'tracked'] },
        { id: 'system', items: ['settings', 'dev'] },
      ],
      hidden: ['dev'],
    })
    expect(await migrateCanvasFrontDoorActivityBar(beta3.home)).toBe(true)
    expect(JSON.parse(await readFile(beta3.file, 'utf8')).groups[0].items).toEqual([
      'canvas',
      'chat',
      'market',
      'inbox',
      'issue',
      'auto-quant',
      'tracked',
    ])
  })

  it('reorders [canvas, market, chat, ...] so chat precedes market behind canvas', async () => {
    const { home, file } = await createHomeWithLayout({
      version: 1,
      groups: [
        { id: 'primary', items: ['canvas', 'market', 'chat', 'inbox', 'issue', 'auto-quant', 'tracked'] },
        { id: 'system', items: ['settings', 'dev'] },
      ],
      hidden: ['dev'],
    })

    expect(await migrateCanvasFrontDoorActivityBar(home)).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8')).groups[0].items).toEqual([
      'canvas',
      'chat',
      'market',
      'inbox',
      'issue',
      'auto-quant',
      'tracked',
    ])
    expect(await migrateCanvasFrontDoorActivityBar(home)).toBe(false)
  })

  it('does not touch layouts where canvas is hidden or manually placed in a non-primary group', async () => {
    const hiddenCanvasDoc = {
      version: 1,
      groups: [
        { id: 'primary', items: ['market', 'canvas', 'chat', 'inbox'] },
        { id: 'system', items: ['settings', 'dev'] },
      ],
      hidden: ['canvas', 'dev'],
    }
    const hiddenCase = await createHomeWithLayout(hiddenCanvasDoc)
    expect(await migrateCanvasFrontDoorActivityBar(hiddenCase.home)).toBe(false)
    expect(JSON.parse(await readFile(hiddenCase.file, 'utf8'))).toEqual(hiddenCanvasDoc)

    const movedCanvasDoc = {
      version: 1,
      groups: [
        { id: 'primary', items: ['market', 'chat', 'inbox'] },
        { id: 'custom:desk', label: 'Desk', items: ['canvas'] },
        { id: 'system', items: ['settings', 'dev'] },
      ],
      hidden: ['dev'],
    }
    const movedCase = await createHomeWithLayout(movedCanvasDoc)
    expect(await migrateCanvasFrontDoorActivityBar(movedCase.home)).toBe(false)
    expect(JSON.parse(await readFile(movedCase.file, 'utf8'))).toEqual(movedCanvasDoc)
  })

  it('excludes hidden or relocated chat/market from the promoted lead and stays idempotent', async () => {
    const hiddenMarket = await createHomeWithLayout({
      version: 1,
      groups: [
        { id: 'primary', items: ['chat', 'inbox', 'issue', 'market'] },
        { id: 'system', items: ['settings'] },
      ],
      hidden: ['market'],
    })
    expect(await migrateCanvasFrontDoorActivityBar(hiddenMarket.home)).toBe(true)
    expect(JSON.parse(await readFile(hiddenMarket.file, 'utf8')).groups[0].items).toEqual([
      'canvas',
      'chat',
      'inbox',
      'issue',
      'market',
    ])
    expect(await migrateCanvasFrontDoorActivityBar(hiddenMarket.home)).toBe(false)

    const hiddenChat = await createHomeWithLayout({
      version: 1,
      groups: [
        { id: 'primary', items: ['market', 'chat', 'inbox'] },
        { id: 'system', items: ['settings'] },
      ],
      hidden: ['chat'],
    })
    expect(await migrateCanvasFrontDoorActivityBar(hiddenChat.home)).toBe(true)
    expect(JSON.parse(await readFile(hiddenChat.file, 'utf8')).groups[0].items).toEqual([
      'canvas',
      'market',
      'chat',
      'inbox',
    ])
    const fixedTime = new Date('2026-01-02T00:00:00.000Z')
    await utimes(hiddenChat.file, fixedTime, fixedTime)
    expect(await migrateCanvasFrontDoorActivityBar(hiddenChat.home)).toBe(false)
    expect((await stat(hiddenChat.file)).mtimeMs).toBe(fixedTime.getTime())

    const movedMarket = await createHomeWithLayout({
      version: 1,
      groups: [
        { id: 'primary', items: ['chat', 'inbox'] },
        { id: 'custom:markets', label: 'Markets', items: ['market'] },
        { id: 'system', items: ['settings'] },
      ],
      hidden: [],
    })
    expect(await migrateCanvasFrontDoorActivityBar(movedMarket.home)).toBe(true)
    const movedUpdated = JSON.parse(await readFile(movedMarket.file, 'utf8'))
    expect(movedUpdated.groups[0].items).toEqual(['canvas', 'chat', 'inbox'])
    expect(movedUpdated.groups[1].items).toEqual(['market'])
  })

  it('preserves user-customized primary lead items', async () => {
    const customLeadDoc = {
      version: 1,
      groups: [
        { id: 'primary', items: ['portfolio', 'market', 'chat', 'inbox'] },
        { id: 'system', items: ['settings', 'dev'] },
      ],
      hidden: ['dev'],
    }
    const { home, file } = await createHomeWithLayout(customLeadDoc)
    const fixedTime = new Date('2026-01-03T00:00:00.000Z')
    await utimes(file, fixedTime, fixedTime)

    expect(await migrateCanvasFrontDoorActivityBar(home)).toBe(false)
    expect((await stat(file)).mtimeMs).toBe(fixedTime.getTime())
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(customLeadDoc)
  })

  it('returns false when ui-layout.json is missing or malformed non-object', async () => {
    const missingHome = await mkdtemp(join(tmpdir(), 'oa-m48-missing-'))
    homes.push(missingHome)
    expect(await migrateCanvasFrontDoorActivityBar(missingHome)).toBe(false)

    const arrayHome = await createHomeWithLayout([1, 2, 3])
    expect(await migrateCanvasFrontDoorActivityBar(arrayHome.home)).toBe(false)

    const nullHome = await createHomeWithLayout(null)
    expect(await migrateCanvasFrontDoorActivityBar(nullHome.home)).toBe(false)

    const malformedHome = await createHomeWithLayout('{not-valid-json')
    expect(await migrateCanvasFrontDoorActivityBar(malformedHome.home)).toBe(false)
  })
})
