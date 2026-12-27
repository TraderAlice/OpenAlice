import { mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  canvasPreferencesPath,
  subscribeCanvasUpdates,
  type CanvasUpdateEvent,
} from '../core/canvas-preferences.js'
import { WorkspaceToolCenter } from '../core/workspace-tool-center.js'
import {
  createCanvasTools,
  createCanvasWorkspaceToolFactories,
} from './canvas-tools.js'

const roots: string[] = []

async function makeTempCanvasPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'openalice-canvas-tools-'))
  roots.push(dir)
  return join(dir, 'canvases.json')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
})

describe('canvas-tools (get_canvas_context & use_canvas)', () => {
  it('returns starter SceneGraph v2 context with world coordinates and market.* schemas when unpersisted', async () => {
    const path = await makeTempCanvasPath()
    const tools = createCanvasTools({ path })

    const ctx = (await tools.get_canvas_context!.execute!(
      {},
      { toolCallId: 'tc-1', messages: [] },
    )) as Record<string, any>

    expect(ctx.ok).toBe(true)
    expect(ctx.persisted).toBe(false)
    expect(ctx.schemaVersion).toBe(2)
    expect(ctx.pages).toHaveLength(2)
    expect(ctx.components.map((c: { key: string }) => c.key)).toEqual([
      'market.kline',
      'market.scanner',
      'market.heatmap',
      'market.wire',
    ])

    // Nested kline-main-1 inside section (40,40) -> frame (20,50) + padding (20,20) has world (80, 110)
    const nvdaEntry = ctx.page.nodes.find((n: { id: string }) => n.id === 'kline-main-1')
    expect(nvdaEntry).toMatchObject({
      id: 'kline-main-1',
      type: 'INSTANCE',
      componentKey: 'market.kline',
      autoLayoutChild: true,
      relative: { x: 20, y: 20 },
      world: { x: 80, y: 110, width: 460, height: 280 },
    })
  })

  it('executes figma.* code via use_canvas, persists with source=agent, increments revision, and broadcasts SSE update on default path', async () => {
    const defaultCanvasPath = canvasPreferencesPath()
    await unlink(defaultCanvasPath).catch(() => undefined)

    const events: CanvasUpdateEvent[] = []
    const unsub = subscribeCanvasUpdates((e) => events.push(e))

    try {
      const wtc = new WorkspaceToolCenter()
      for (const f of createCanvasWorkspaceToolFactories()) {
        wtc.register(f)
      }
      const wsTools = wtc.build({
        workspaceId: 'ws-alpha',
        workspaceLabel: 'Alpha Research',
        inboxStore: {} as never,
        entityStore: {} as never,
      })

      const useRes = (await wsTools.use_canvas!.execute!(
        {
          description: 'Add ETH-USD breakout thesis card and fly viewport to it',
          code: `
            const frame = figma.currentPage.findOne(n => n.type === 'FRAME')
            const eth = figma.createKline('ETH-USD', { interval: '4h', channel: 'emerald' })
            frame.appendChild(eth)

            const note = figma.createSticky()
            note.name = 'ETH Catalyst'
            note.characters = 'ETH staking inflow + L2 fee burn acceleration'
            note.x = 1100
            note.y = 780

            const link = figma.createConnector()
            link.connectorStart = { endpointNodeId: note.id, magnet: 'LEFT' }
            link.connectorEnd = { endpointNodeId: eth.id, magnet: 'BOTTOM' }
            link.text.characters = 'ETH Thesis'
            link.strokeColor = 'emerald'

            figma.viewport.scrollAndZoomIntoView([eth, note])
            figma.notify('Added ETH-USD thesis')
            console.log('eth id:', eth.id)
            return { ethId: eth.id, noteId: note.id }
          `,
        },
        { toolCallId: 'tc-2', messages: [] },
      )) as Record<string, any>

      expect(useRes.ok).toBe(true)
      expect(useRes.revision).toBe(1)
      expect(useRes.activePageId).toBe('page-main-desk')
      expect(useRes.notifications).toEqual(['Added ETH-USD thesis'])
      expect(useRes.logs).toHaveLength(1)
      expect(useRes.viewportCommand).toMatchObject({
        type: 'SCROLL_AND_ZOOM_INTO_VIEW',
        pageId: 'page-main-desk',
        nodeIds: [useRes.returnValue.ethId, useRes.returnValue.noteId],
      })

      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        revision: 1,
        activePageId: 'page-main-desk',
        source: 'agent',
      })

      // Second use_canvas call reads persisted state and increments revision to 2
      const secondRes = (await wsTools.use_canvas!.execute!(
        {
          code: `
            const page2 = figma.root.children.find(p => p.id === 'page-macro-cross')
            await figma.setCurrentPageAsync(page2)
            return { switchedTo: figma.currentPage.id }
          `,
        },
        { toolCallId: 'tc-3', messages: [] },
      )) as Record<string, any>

      expect(secondRes.revision).toBe(2)
      expect(secondRes.activePageId).toBe('page-macro-cross')

      // Inspect page-main-desk explicitly via pageId argument
      const mainCtx = (await wsTools.get_canvas_context!.execute!(
        { pageId: 'page-main-desk' },
        { toolCallId: 'tc-4', messages: [] },
      )) as Record<string, any>
      expect(mainCtx.persisted).toBe(true)
      expect(mainCtx.revision).toBe(2)
      expect(mainCtx.page.nodes.some((n: any) => n.componentProperties?.symbol === 'ETH-USD')).toBe(
        true,
      )
    } finally {
      unsub()
      await unlink(defaultCanvasPath).catch(() => undefined)
    }
  })

  it('rejects unknown pageId in get_canvas_context and does not persist failed scripts in use_canvas', async () => {
    const path = await makeTempCanvasPath()
    const tools = createCanvasTools({ path })

    await expect(
      tools.get_canvas_context!.execute!(
        { pageId: 'non-existent-page' },
        { toolCallId: 'tc-err-1', messages: [] },
      ),
    ).rejects.toThrow(/Unknown canvas page/)

    await expect(
      tools.use_canvas!.execute!(
        { code: `throw new Error('intentional abort')` },
        { toolCallId: 'tc-err-2', messages: [] },
      ),
    ).rejects.toThrow(/intentional abort/)

    const afterFail = (await tools.get_canvas_context!.execute!(
      {},
      { toolCallId: 'tc-check', messages: [] },
    )) as Record<string, any>
    expect(afterFail.persisted).toBe(false)
  })
})
