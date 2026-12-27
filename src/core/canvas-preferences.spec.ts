import { mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createStarterCanvasDocumentV2 } from '../domain/canvas/scene-graph.js'
import {
  canvasPreferencesPath,
  MAX_CANVAS_NODES_PER_PAGE,
  MAX_CANVAS_PAGES,
  readCanvasPreferences,
  subscribeCanvasUpdates,
  writeCanvasPreferences,
  type CanvasUpdateEvent,
} from './canvas-preferences.js'

const roots: string[] = []

async function canvasFile(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'openalice-canvas-prefs-'))
  roots.push(root)
  return join(root, 'canvases.json')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('canvas-preferences (SceneGraph v2)', () => {
  it('returns { exists: false, document: null } when canvases.json does not exist or is malformed', async () => {
    const path = await canvasFile()
    expect(await readCanvasPreferences(path)).toEqual({
      exists: false,
      document: null,
    })

    await writeFile(path, '{not-json', 'utf8')
    expect(await readCanvasPreferences(path)).toEqual({
      exists: false,
      document: null,
    })
  })

  it('persists v2 SceneGraph documents atomically with 0o600 permissions and auto-layout applied', async () => {
    const path = await canvasFile()
    const starter = createStarterCanvasDocumentV2()
    const result = await writeCanvasPreferences(starter, path)

    expect(result.exists).toBe(true)
    expect(result.document.schemaVersion).toBe(2)
    expect(result.document.type).toBe('DOCUMENT')
    expect(result.document.revision).toBe(1)
    expect(result.document.activePageId).toBe('page-main-desk')
    expect(result.document.children).toHaveLength(2)
    expect(typeof result.document.updatedAt).toBe('string')

    if (process.platform !== 'win32') {
      const info = await stat(path)
      expect(info.mode & 0o777).toBe(0o600)
    }

    const loaded = await readCanvasPreferences(path)
    expect(loaded).toEqual(result)
  })

  it('losslessly upgrades legacy v1 payloads on both write and read (including section containment)', async () => {
    const path = await canvasFile()
    const legacyPayload = {
      version: 1 as const,
      activePageId: 'desk-main',
      pages: [
        {
          id: 'desk-main',
          name: 'Main Trading Desk',
          viewport: { x: 24, y: -12, zoom: 0.88 },
          nodes: [
            {
              id: 'sec-1',
              kind: 'section',
              title: 'AI Semis',
              x: 40,
              y: 40,
              w: 600,
              h: 400,
              accent: 'emerald',
            },
            {
              id: 'kline-nvda',
              kind: 'kline',
              symbol: 'NVDA',
              x: 60,
              y: 90,
              w: 470,
              h: 290,
              channel: 'emerald',
            },
          ],
        },
      ],
    }

    // Direct legacy v1 file on disk reads back as v2
    await writeFile(path, JSON.stringify(legacyPayload), 'utf8')
    const migratedOnRead = await readCanvasPreferences(path)
    expect(migratedOnRead.exists).toBe(true)
    expect(migratedOnRead.document?.schemaVersion).toBe(2)
    const section = migratedOnRead.document?.children[0]?.children[0]
    expect(section?.type).toBe('SECTION')
    if (section?.type === 'SECTION') {
      expect(section.children).toHaveLength(1)
      expect(section.children[0]).toMatchObject({
        id: 'kline-nvda',
        type: 'INSTANCE',
        componentKey: 'market.kline',
        x: 20,
        y: 50,
      })
    }

    // Legacy v1 write upgrades on disk and increments monotonic revision
    const written = await writeCanvasPreferences(legacyPayload, path)
    expect(written.document.schemaVersion).toBe(2)
    expect(written.document.revision).toBe(2)
  })

  it('tracks monotonic revision across sequential and concurrent writes', async () => {
    const path = await canvasFile()
    const base = createStarterCanvasDocumentV2()

    const r1 = await writeCanvasPreferences({ ...base, revision: 1 }, path)
    expect(r1.document.revision).toBe(1)

    // Writing with stale revision=1 still advances to 2
    const r2 = await writeCanvasPreferences({ ...base, revision: 1 }, path)
    expect(r2.document.revision).toBe(2)

    // Writing with higher incoming revision=10 jumps to 10
    const r3 = await writeCanvasPreferences({ ...base, revision: 10 }, path)
    expect(r3.document.revision).toBe(10)

    // Serialized concurrent writes increment monotonically without corruption
    const writes = [1, 2, 3, 4].map((idx) =>
      writeCanvasPreferences(
        {
          ...base,
          revision: 1,
          name: `Concurrent Desk ${idx}`,
        },
        path,
      ),
    )
    const results = await Promise.all(writes)
    expect(results.map((r) => r.document.revision)).toEqual([11, 12, 13, 14])
    const finalRead = await readCanvasPreferences(path)
    expect(finalRead.document?.revision).toBe(14)
    expect(finalRead.document?.name).toBe('Concurrent Desk 4')
  })

  it('normalizes activePageId to the first page if activePageId is not present in pages', async () => {
    const path = await canvasFile()
    const starter = createStarterCanvasDocumentV2()
    const saved = await writeCanvasPreferences(
      {
        ...starter,
        activePageId: 'deleted-page',
      },
      path,
    )
    expect(saved.document.activePageId).toBe(starter.children[0]!.id)
  })

  it('emits subscribeCanvasUpdates events with source & viewportCommand when committing to default canvasPreferencesPath()', async () => {
    const targetDefaultPath = canvasPreferencesPath()
    await unlink(targetDefaultPath).catch(() => undefined)

    const events: CanvasUpdateEvent[] = []
    const unsub = subscribeCanvasUpdates((ev) => events.push(ev))

    try {
      const starter = createStarterCanvasDocumentV2()
      const vpCmd = {
        id: 'vp-1',
        type: 'SCROLL_AND_ZOOM_INTO_VIEW' as const,
        pageId: starter.activePageId,
        nodeIds: ['kline-main-1'],
        issuedAt: '2026-12-27T04:00:00.000Z',
      }

      // Non-default path does NOT broadcast global project event
      const customPath = await canvasFile()
      await writeCanvasPreferences(starter, customPath, { source: 'agent' })
      expect(events).toHaveLength(0)

      // Default path broadcasts with source & viewportCommand
      const saved = await writeCanvasPreferences(
        {
          ...starter,
          lastViewportCommand: vpCmd,
        },
        undefined,
        { source: 'agent' },
      )

      expect(events).toHaveLength(1)
      expect(events[0]).toEqual({
        revision: saved.document.revision,
        activePageId: saved.document.activePageId,
        updatedAt: saved.document.updatedAt,
        source: 'agent',
        viewportCommand: vpCmd,
      })

      unsub()
      await writeCanvasPreferences(starter)
      expect(events).toHaveLength(1)
    } finally {
      unsub()
      await unlink(targetDefaultPath).catch(() => undefined)
    }
  })

  it('rejects non-finite viewport numbers, empty ids, >30 pages, and >500 total nested scene nodes per page', async () => {
    const path = await canvasFile()
    const starter = createStarterCanvasDocumentV2()

    expect(() =>
      writeCanvasPreferences(
        {
          ...starter,
          children: [
            {
              ...starter.children[0]!,
              viewport: { x: 0, y: 0, zoom: Number.NaN },
            },
          ],
        },
        path,
      ),
    ).toThrow()

    expect(() =>
      writeCanvasPreferences(
        {
          ...starter,
          activePageId: '',
        },
        path,
      ),
    ).toThrow()

    expect(() =>
      writeCanvasPreferences(
        {
          ...starter,
          children: Array.from({ length: MAX_CANVAS_PAGES + 1 }, (_, i) => ({
            id: `p-${i}`,
            type: 'CANVAS' as const,
            name: `Page ${i}`,
            viewport: { x: 0, y: 0, zoom: 1 },
            children: [],
          })),
        },
        path,
      ),
    ).toThrow()

    // Nested nodes inside a SECTION count toward MAX_CANVAS_NODES_PER_PAGE via countPageSceneNodes!
    expect(() =>
      writeCanvasPreferences(
        {
          ...starter,
          children: [
            {
              id: 'p-heavy',
              type: 'CANVAS' as const,
              name: 'Too Many Nested Nodes',
              viewport: { x: 0, y: 0, zoom: 1 },
              children: [
                {
                  id: 'sec-parent',
                  type: 'SECTION' as const,
                  name: 'Huge Section',
                  x: 0,
                  y: 0,
                  width: 1000,
                  height: 1000,
                  accent: 'slate' as const,
                  children: Array.from({ length: MAX_CANVAS_NODES_PER_PAGE }, (_, i) => ({
                    id: `txt-${i}`,
                    type: 'TEXT' as const,
                    name: `T${i}`,
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 30,
                    characters: 'hi',
                    fontSize: 16,
                    fontWeight: 'normal' as const,
                  })),
                },
              ],
            },
          ],
        },
        path,
      ),
    ).toThrow()
  })
})
