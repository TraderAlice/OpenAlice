import { describe, expect, it } from 'vitest'

import {
  createStarterCanvasDocumentV2,
  flattenPageScene,
  getActiveCanvasPageV2,
} from './scene-graph.js'
import { executeFigmaCanvasScript } from './figma-sandbox.js'

describe('executeFigmaCanvasScript (isolated node:vm Figma/FigJam runtime)', () => {
  it('blocks access to host globals (process, require, fs, fetch, Buffer, eval/Function) without mutating baseDoc on failure', async () => {
    const base = createStarterCanvasDocumentV2()
    const snapshot = structuredClone(base)

    const probe = await executeFigmaCanvasScript(
      base,
      `
        return {
          hasProcess: typeof process !== 'undefined',
          hasRequire: typeof require !== 'undefined',
          hasFetch: typeof fetch !== 'undefined',
          hasBuffer: typeof Buffer !== 'undefined',
          hasGlobalProcess: typeof globalThis.process !== 'undefined',
        }
      `,
    )
    expect(probe.returnValue).toEqual({
      hasProcess: false,
      hasRequire: false,
      hasFetch: false,
      hasBuffer: false,
      hasGlobalProcess: false,
    })

    // Dynamic Function constructor / eval escape is blocked by VM codeGeneration policy
    await expect(
      executeFigmaCanvasScript(base, `return Function('return this')()`),
    ).rejects.toThrow()

    expect(base).toEqual(snapshot)
  })

  it('enforces execution timeout on infinite loops and unresolved promises', async () => {
    const base = createStarterCanvasDocumentV2()
    await expect(
      executeFigmaCanvasScript(base, `while (true) {}`, { timeoutMs: 80 }),
    ).rejects.toThrow()

    await expect(
      executeFigmaCanvasScript(base, `await new Promise(() => {})`, { timeoutMs: 80 }),
    ).rejects.toThrow(/timed out/i)
  })

  it('builds nested SECTION -> Auto-Layout FRAME -> Market INSTANCEs, Stickies, Texts & Connectors and resolves Auto-Layout geometry', async () => {
    const res = await executeFigmaCanvasScript(
      createStarterCanvasDocumentV2(),
      `
        await figma.loadFontAsync({ family: 'Inter', style: 'Bold' })
        const fonts = await figma.listAvailableFontsAsync()
        console.log('fonts available:', fonts.length)

        const page = figma.createPage('AI Semis Playbook')
        await figma.setCurrentPageAsync(page)

        const heading = figma.createText()
        heading.fontName = { family: 'Inter', style: 'Bold' }
        heading.fontSize = 32
        heading.characters = 'AI Semiconductor Breakout Thesis'
        heading.x = 40
        heading.y = 20
        heading.fills = [{ type: 'SOLID', color: { r: 0.1, g: 0.85, b: 0.55 } }]

        const section = figma.createSection()
        section.name = 'Semiconductor Leaders'
        section.x = 40
        section.y = 80
        section.resize(1100, 720)
        section.accent = 'emerald'

        const grid = figma.createFrame()
        grid.name = 'Semis Auto-Layout Grid'
        grid.x = 20
        grid.y = 50
        grid.resize(980, 300)
        grid.layoutMode = 'HORIZONTAL'
        grid.layoutWrap = 'WRAP'
        grid.itemSpacing = 20
        grid.counterAxisSpacing = 20
        grid.padding = 20
        grid.primaryAxisSizingMode = 'FIXED'
        grid.counterAxisSizingMode = 'AUTO'
        section.appendChild(grid)

        const klineComp = await figma.importComponentByKeyAsync('market.kline')
        const nvda = klineComp.createInstance()
        nvda.setProperties({ symbol: 'NVDA', interval: '4h', channel: 'emerald', draftOrderPrice: 142.5, draftOrderSide: 'BUY' })
        grid.appendChild(nvda)

        const tsm = figma.createKline('TSM', { interval: '1d', channel: 'emerald' })
        grid.appendChild(tsm)

        const wly = figma.createKline('000858.SZ', { interval: '1d' })
        grid.appendChild(wly)

        const scanner = figma.createInstance('scanner', { preset: 'gainers', channel: 'emerald' })
        scanner.x = 1180
        scanner.y = 80

        const sticky = figma.createSticky()
        sticky.name = 'Catalyst Checklist'
        sticky.text.characters = '1. CoWoS capacity expansion\\n2. Blackwell gross margin ramp'
        sticky.authorVisible = true
        sticky.fills = [{ type: 'SOLID', color: { r: 0.2, g: 0.5, b: 0.95 } }]
        sticky.x = 1180
        sticky.y = 540

        const conn = figma.createConnector()
        conn.connectorStart = { endpointNodeId: sticky.id, magnet: 'LEFT' }
        conn.connectorEnd = { endpointNodeId: nvda.id, magnet: 'RIGHT' }
        conn.connectorLineType = 'CURVED'
        conn.text.characters = 'Target $142.5'
        conn.strokeColor = 'emerald'
        conn.strokeWeight = 2.5

        nvda.setPluginData('thesisId', 'ai-semis-q4')
        figma.currentPage.selection = [nvda, tsm]
        figma.viewport.scrollAndZoomIntoView([section, sticky])
        figma.notify('Built AI Semis Playbook')
        figma.closePlugin()

        return {
          pageId: page.id,
          nvdaId: nvda.id,
          wlyId: wly.id,
          pluginVal: nvda.getPluginData('thesisId'),
          pluginKeys: nvda.getPluginDataKeys(),
        }
      `,
    )

    expect(res.logs).toEqual(['fonts available: 5'])
    expect(res.notifications).toEqual(['Built AI Semis Playbook'])
    expect(res.viewportCommand).toMatchObject({
      type: 'SCROLL_AND_ZOOM_INTO_VIEW',
      pageId: (res.returnValue as { pageId: string }).pageId,
    })
    expect(res.viewportCommand?.nodeIds).toHaveLength(2)

    const activePage = getActiveCanvasPageV2(res.document)
    expect(activePage.name).toBe('AI Semis Playbook')
    expect(activePage.selection).toHaveLength(2)

    // Check Auto-Layout resolved child coordinates & AUTO height!
    const flat = flattenPageScene(activePage)
    const gridEntry = flat.find((e) => e.node.name === 'Semis Auto-Layout Grid')
    expect(gridEntry?.node.type).toBe('FRAME')
    if (gridEntry?.node.type === 'FRAME') {
      // 2 items on row 1 (460 + 20 + 460 + 40 padding = 980), 3rd wraps to row 2!
      expect(gridEntry.node.children).toHaveLength(3)
      expect(gridEntry.node.children[0]).toMatchObject({ x: 20, y: 20 })
      expect(gridEntry.node.children[1]).toMatchObject({ x: 500, y: 20 })
      expect(gridEntry.node.children[2]).toMatchObject({ x: 20, y: 320 })
      // Frame counterAxisSizingMode=AUTO expanded height to fit 2 rows (20 + 280 + 20 + 280 + 20 = 620)
      expect(gridEntry.node.height).toBe(620)

      // Check CN A-share barId & tag inference on 000858.SZ (did NOT keep stale NVDA barId!)
      const wlyNode = gridEntry.node.children[2]!
      expect(wlyNode.type).toBe('INSTANCE')
      if (wlyNode.type === 'INSTANCE' && wlyNode.componentKey === 'market.kline') {
        expect(wlyNode.componentProperties).toMatchObject({
          symbol: '000858.SZ',
          barId: 'eastmoney|0.000858',
          tag: 'CN-A',
        })
      }
    }

    // Check RGB -> tone mappings on heading & sticky
    const headingNode = flat.find((e) => e.node.type === 'TEXT')?.node
    expect(headingNode?.type === 'TEXT' && headingNode.tone).toBe('emerald')
    expect(headingNode?.type === 'TEXT' && headingNode.fontWeight).toBe('bold')

    const stickyNode = flat.find((e) => e.node.type === 'STICKY')?.node
    expect(stickyNode?.type === 'STICKY' && stickyNode.tone).toBe('blue')
    expect(stickyNode?.type === 'STICKY' && stickyNode.authorName).toBe('Alice Agent')
  })

  it('supports findAll, findOne, getNodeByIdAsync, clone, and remove (with automatic dangling connector cleanup)', async () => {
    const starter = createStarterCanvasDocumentV2()
    const res = await executeFigmaCanvasScript(
      starter,
      `
        const klines = figma.currentPage.findAll(n => n.type === 'INSTANCE' && n.componentKey === 'market.kline')
        const first = await figma.getNodeByIdAsync('kline-main-1')
        const cloned = first.clone()
        cloned.setProperties({ symbol: 'AAPL' })

        // Removing kline-main-1 should also prune connector-scanner-focus pointing to kline-main-1!
        first.remove()

        const remainingConnectors = figma.currentPage.findAll(n => n.type === 'CONNECTOR')
        return {
          initialKlineCount: klines.length,
          clonedSymbol: cloned.componentProperties.symbol,
          clonedParentType: cloned.parent.type,
          remainingConnectorCount: remainingConnectors.length,
        }
      `,
    )

    expect(res.returnValue).toEqual({
      initialKlineCount: 4,
      clonedSymbol: 'AAPL',
      clonedParentType: 'FRAME',
      remainingConnectorCount: 0,
    })
  })

  it('enforces the 500 scene nodes per page cap inside the sandbox', async () => {
    await expect(
      executeFigmaCanvasScript(
        createStarterCanvasDocumentV2(),
        `
          for (let i = 0; i < 505; i++) {
            figma.createText()
          }
        `,
      ),
    ).rejects.toThrow(/500/)
  })
})
