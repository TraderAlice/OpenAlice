// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { preferencesApi } from '../../api/preferences'
import { en } from '../../i18n/locales/en'
import { ja } from '../../i18n/locales/ja'
import { zh } from '../../i18n/locales/zh'
import { zhHant } from '../../i18n/locales/zh-Hant'
import {
  CANVAS_CACHE_STORAGE_KEY,
  computeFitAllViewport,
  computeFitNodesViewport,
  getActiveCanvasPage,
  setCanvasFixtureSeed,
  useTradingCanvasStore,
} from './store'
import {
  CANVAS_GRID_SIZE,
  CANVAS_SEMANTIC_ZOOM_THRESHOLD,
  createStarterCanvasDocumentV2,
  cycleCanvasChannel,
  findSceneNodeInList,
  flattenPageScene,
  inferCanvasAssetTag,
  inferCanvasBarId,
  isKlineInstanceNode,
  migrateToCanvasDocumentV2,
  snapToGrid,
  type CanvasConnectorSceneNode,
  type CanvasDocumentV2,
  type CanvasFrameSceneNode,
  type CanvasSectionSceneNode,
  type KlineInstanceNode,
} from './types'

const LEGACY_CACHE_KEY = 'openalice.canvas.cache.v1'

let cleanupSeed: (() => void) | null = null

beforeEach(() => {
  localStorage.removeItem(CANVAS_CACHE_STORAGE_KEY)
  localStorage.removeItem(LEGACY_CACHE_KEY)
  cleanupSeed = setCanvasFixtureSeed(null)
  cleanupSeed()
  cleanupSeed = null
  useTradingCanvasStore.setState({
    doc: createStarterCanvasDocumentV2(),
    selectedIds: [],
    editingNodeId: null,
    activeTool: 'select',
    leftPanelOpen: true,
    rightPanelOpen: true,
    hydrated: false,
    positionsBySymbol: {},
    ordersBySymbol: {},
    undoStack: [],
    redoStack: [],
    pendingViewportCommand: null,
    lastAgentSyncAt: null,
  })
})

afterEach(() => {
  cleanupSeed?.()
  cleanupSeed = null
  vi.restoreAllMocks()
})

describe('canvas/types, starter v2 desk & v1 -> v2 migration', () => {
  it('snaps coordinates cleanly to 20px grid without negative zero', () => {
    expect(snapToGrid(0)).toBe(0)
    expect(snapToGrid(-3)).toBe(0)
    expect(snapToGrid(29)).toBe(20)
    expect(snapToGrid(31)).toBe(40)
    expect(snapToGrid(33, 10)).toBe(30)
  })

  it('cycles color channels in deterministic order', () => {
    expect(cycleCanvasChannel('none')).toBe('emerald')
    expect(cycleCanvasChannel('emerald')).toBe('blue')
    expect(cycleCanvasChannel('blue')).toBe('violet')
    expect(cycleCanvasChannel('violet')).toBe('amber')
    expect(cycleCanvasChannel('amber')).toBe('none')
  })

  it('creates a 2-page v2 SceneGraph starter desk with nested SECTION -> Auto-Layout FRAME -> INSTANCEs', () => {
    const doc = createStarterCanvasDocumentV2([
      { symbol: '000858.SZ', name: '五粮液', assetClass: 'equity' },
      { symbol: 'NVDA', assetClass: 'equity' },
    ])

    expect(doc.schemaVersion).toBe(2)
    expect(doc.type).toBe('DOCUMENT')
    expect(doc.children).toHaveLength(2)
    expect(doc.activePageId).toBe(doc.children[0]!.id)

    const page1 = doc.children[0]!
    const flattened = flattenPageScene(page1)
    const klines = flattened
      .map((e) => e.node)
      .filter((n): n is KlineInstanceNode => isKlineInstanceNode(n))

    expect(klines).toHaveLength(4)
    expect(klines[0]!.componentProperties.symbol).toBe('000858.SZ')
    expect(klines[0]!.componentProperties.barId).toBe('eastmoney|0.000858')
    expect(klines[0]!.componentProperties.tag).toBe('CN-A')
    expect(klines[0]!.componentProperties.channel).toBe('emerald')
    expect(klines.map((k) => k.componentProperties.symbol)).toEqual([
      '000858.SZ',
      'NVDA',
      'BTC-USD',
      'SPY',
    ])

    // 2x2 Auto-Layout grid resolved deterministic non-zero child slots
    expect(klines[0]!.x).toBe(20)
    expect(klines[0]!.y).toBe(20)
    expect(klines[1]!.x).toBe(500)
    expect(klines[1]!.y).toBe(20)
    expect(klines[2]!.x).toBe(20)
    expect(klines[2]!.y).toBe(320)

    const connectors = page1.children.filter(
      (n): n is CanvasConnectorSceneNode => n.type === 'CONNECTOR',
    )
    expect(connectors).toHaveLength(1)
    expect(connectors[0]!.text?.characters).toBe('Emerald Link')
  })

  it('losslessly migrates legacy v1 flat documents into nested v2 SceneGraph and hydrates from v1 cache fallback', async () => {
    const legacyV1 = {
      version: 1 as const,
      activePageId: 'page-legacy',
      updatedAt: '2026-04-10T00:00:00.000Z',
      pages: [
        {
          id: 'page-legacy',
          name: 'Legacy Alpha Desk',
          viewport: { x: 40, y: 20, zoom: 0.9 },
          nodes: [
            {
              id: 'sec-1',
              kind: 'section',
              x: 40,
              y: 40,
              w: 600,
              h: 420,
              title: 'Semis Group',
              accent: 'emerald',
            },
            {
              id: 'k-nvda',
              kind: 'kline',
              x: 60,
              y: 100,
              w: 460,
              h: 280,
              symbol: 'NVDA',
              name: 'NVIDIA',
              assetClass: 'equity',
              interval: '1h',
              showMa20: true,
              channel: 'emerald',
              draftOrderPrice: 139.4,
              draftOrderSide: 'BUY',
            },
            {
              id: 'note-1',
              kind: 'note',
              x: 700,
              y: 60,
              w: 320,
              h: 200,
              title: 'Catalyst',
              markdown: 'Blackwell ramp',
              tone: 'amber',
            },
          ],
        },
      ],
    }

    const migrated = migrateToCanvasDocumentV2(legacyV1)!
    expect(migrated).not.toBeNull()
    expect(migrated.schemaVersion).toBe(2)
    const page = migrated.children[0]!
    expect(page.name).toBe('Legacy Alpha Desk')

    const section = page.children.find(
      (n): n is CanvasSectionSceneNode => n.type === 'SECTION',
    )!
    expect(section.name).toBe('Semis Group')
    // Enclosed K-line was reparented into section with relative (x: 20, y: 60)
    expect(section.children).toHaveLength(1)
    const childKline = section.children[0] as KlineInstanceNode
    expect(childKline.id).toBe('k-nvda')
    expect(childKline.x).toBe(20)
    expect(childKline.y).toBe(60)
    expect(childKline.componentProperties.interval).toBe('1h')
    expect(childKline.componentProperties.draftOrderPrice).toBe(139.4)

    // Store hydrate falls back to legacy `openalice.canvas.cache.v1` when offline and upgrades cache to v2
    localStorage.setItem(LEGACY_CACHE_KEY, JSON.stringify(legacyV1))
    vi.spyOn(preferencesApi, 'getCanvases').mockRejectedValueOnce(new Error('offline'))

    await useTradingCanvasStore.getState().hydrate()
    expect(useTradingCanvasStore.getState().hydrated).toBe(true)
    expect(useTradingCanvasStore.getState().doc.schemaVersion).toBe(2)
    expect(getActiveCanvasPage(useTradingCanvasStore.getState().doc).name).toBe(
      'Legacy Alpha Desk',
    )
    expect(localStorage.getItem(CANVAS_CACHE_STORAGE_KEY)).toBeTruthy()
  })
})

describe('useTradingCanvasStore v2 SceneGraph & Auto-Layout', () => {
  it('hydrates from preferencesApi.getCanvases() and falls back to v2 localStorage cache', async () => {
    const customDoc = createStarterCanvasDocumentV2([{ symbol: 'AAPL', assetClass: 'equity' }])
    const renamed: CanvasDocumentV2 = {
      ...customDoc,
      children: customDoc.children.map((p, idx) =>
        idx === 0 ? { ...p, name: 'Saved Backend v2 Desk' } : p,
      ),
    }

    const spy = vi
      .spyOn(preferencesApi, 'getCanvases')
      .mockResolvedValueOnce({ exists: true, document: renamed })

    await useTradingCanvasStore.getState().hydrate()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(useTradingCanvasStore.getState().hydrated).toBe(true)
    expect(useTradingCanvasStore.getState().doc.children[0]!.name).toBe(
      'Saved Backend v2 Desk',
    )

    spy.mockRejectedValueOnce(new Error('offline'))
    useTradingCanvasStore.setState({
      doc: createStarterCanvasDocumentV2(),
      hydrated: false,
    })
    await useTradingCanvasStore.getState().hydrate()
    expect(useTradingCanvasStore.getState().doc.children[0]!.name).toBe(
      'Saved Backend v2 Desk',
    )
  })

  it('moves nested SECTION descendants once in world space, deduplicates ancestor+child selection, and protects Auto-Layout children', () => {
    const store = useTradingCanvasStore.getState()
    const beforePage = getActiveCanvasPage(store.doc)
    const beforeFlat = new Map(
      flattenPageScene(beforePage).map((e) => [e.node.id, e]),
    )

    const section = beforePage.children.find(
      (n): n is CanvasSectionSceneNode => n.type === 'SECTION',
    )!
    const nestedFrame = section.children.find(
      (n): n is CanvasFrameSceneNode => n.type === 'FRAME',
    )!
    const nestedKline = nestedFrame.children[0]!
    const outsideScanner = beforePage.children.find(
      (n) => n.id === 'widget-scanner-main',
    )!

    // Pass BOTH ancestor section AND its nested frame + kline; descendants must NOT move twice!
    store.moveNodes([section.id, nestedFrame.id, nestedKline.id], 33, 27, true)

    const afterPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const afterFlat = new Map(
      flattenPageScene(afterPage).map((e) => [e.node.id, e]),
    )

    expect(afterFlat.get(section.id)!.worldX).toBe(beforeFlat.get(section.id)!.worldX + 40)
    expect(afterFlat.get(section.id)!.worldY).toBe(beforeFlat.get(section.id)!.worldY + 20)
    expect(afterFlat.get(nestedFrame.id)!.worldX).toBe(
      beforeFlat.get(nestedFrame.id)!.worldX + 40,
    )
    expect(afterFlat.get(nestedKline.id)!.worldX).toBe(
      beforeFlat.get(nestedKline.id)!.worldX + 40,
    )
    expect(afterFlat.get(nestedKline.id)!.worldY).toBe(
      beforeFlat.get(nestedKline.id)!.worldY + 20,
    )
    expect(afterFlat.get(outsideScanner.id)!.worldX).toBe(
      beforeFlat.get(outsideScanner.id)!.worldX,
    )

    // Attempting to directly drag an Auto-Layout child is a safe no-op
    const revBefore = useTradingCanvasStore.getState().doc.revision
    useTradingCanvasStore.getState().moveNodes([nestedKline.id], 100, 100, false)
    expect(useTradingCanvasStore.getState().doc.revision).toBe(revBefore)
    const stillFlat = new Map(
      flattenPageScene(getActiveCanvasPage(useTradingCanvasStore.getState().doc)).map((e) => [
        e.node.id,
        e,
      ]),
    )
    expect(stillFlat.get(nestedKline.id)!.worldX).toBe(afterFlat.get(nestedKline.id)!.worldX)
  })

  it('wraps selected nodes into an Auto-Layout FRAME, reflows on child resize, and ungroups back to parent coordinates', () => {
    const idA = useTradingCanvasStore
      .getState()
      .addKlineFrame({ symbol: 'AAPL', assetClass: 'equity' }, { x: 1200, y: 820 })
    const idB = useTradingCanvasStore
      .getState()
      .addKlineFrame({ symbol: 'MSFT', assetClass: 'equity' }, { x: 1700, y: 820 })

    // Attach a connector to idA before wrapping to ensure reparenting preserves connectors!
    const connId = useTradingCanvasStore
      .getState()
      .addConnector(
        { endpointNodeId: 'widget-scanner-main', magnet: 'BOTTOM' },
        { endpointNodeId: idA, magnet: 'TOP' },
        'Pair Watch',
      )

    useTradingCanvasStore.getState().setSelectedIds([idA, idB])
    const frameId = useTradingCanvasStore
      .getState()
      .wrapSelectedInAutoLayout('HORIZONTAL', false)
    expect(frameId).toBeTruthy()

    const pageAfterWrap = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const frameFound = findSceneNodeInList(pageAfterWrap.children, frameId!)!
    const frame = frameFound.node as CanvasFrameSceneNode
    expect(frame.type).toBe('FRAME')
    expect(frame.layoutMode).toBe('HORIZONTAL')
    expect(frame.children.map((c) => c.id)).toEqual([idA, idB])
    // Connector survived reparenting!
    expect(findSceneNodeInList(pageAfterWrap.children, connId)).not.toBeNull()

    // Child B starts at padL (20) + childA.width (460) + itemSpacing (20) = 500
    expect(frame.children[0]!.x).toBe(20)
    expect(frame.children[1]!.x).toBe(500)

    // Resize child A wider (460 -> 560) -> Auto-Layout immediately reflows child B to x = 600 and expands frame width!
    useTradingCanvasStore.getState().resizeNode(idA, { width: 560, height: 300 })
    const reflowedFrame = findSceneNodeInList(
      getActiveCanvasPage(useTradingCanvasStore.getState().doc).children,
      frameId!,
    )!.node as CanvasFrameSceneNode
    expect(reflowedFrame.children[1]!.x).toBe(600)
    expect(reflowedFrame.width).toBe(20 + 560 + 20 + 460 + 20)

    // Capture world coords prior to ungrouping
    const flatBeforeUngroup = new Map(
      flattenPageScene(getActiveCanvasPage(useTradingCanvasStore.getState().doc)).map((e) => [
        e.node.id,
        e,
      ]),
    )

    useTradingCanvasStore.getState().ungroupContainer(frameId!)
    const pageAfterUngroup = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    expect(findSceneNodeInList(pageAfterUngroup.children, frameId!)).toBeNull()

    const flatAfterUngroup = new Map(
      flattenPageScene(pageAfterUngroup).map((e) => [e.node.id, e]),
    )
    expect(flatAfterUngroup.get(idA)!.worldX).toBe(flatBeforeUngroup.get(idA)!.worldX)
    expect(flatAfterUngroup.get(idA)!.worldY).toBe(flatBeforeUngroup.get(idA)!.worldY)
    expect(flatAfterUngroup.get(idB)!.worldX).toBe(flatBeforeUngroup.get(idB)!.worldX)
  })

  it('creates CONNECTOR & TEXT primitives and auto-prunes connectors when endpoints or ancestor containers are deleted', () => {
    const textId = useTradingCanvasStore
      .getState()
      .addText('Semiconductor Momentum', { x: 40, y: 800 })
    const klineId = useTradingCanvasStore
      .getState()
      .addKlineFrame({ symbol: 'AVGO', assetClass: 'equity' }, { x: 420, y: 800 })
    const connId = useTradingCanvasStore
      .getState()
      .addConnector(
        { endpointNodeId: textId, magnet: 'RIGHT' },
        { endpointNodeId: klineId, magnet: 'LEFT' },
        'AI Custom Silicon',
      )

    let page = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    expect(findSceneNodeInList(page.children, connId)).not.toBeNull()

    // Deleting endpoint `klineId` automatically prunes `connId`
    useTradingCanvasStore.getState().deleteNodes([klineId])
    page = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    expect(findSceneNodeInList(page.children, klineId)).toBeNull()
    expect(findSceneNodeInList(page.children, connId)).toBeNull()

    // Deleting ancestor `section-core-focus` ALSO prunes `connector-scanner-focus` targeting nested `kline-main-1`
    expect(findSceneNodeInList(page.children, 'connector-scanner-focus')).not.toBeNull()
    useTradingCanvasStore.getState().deleteNodes(['section-core-focus'])
    page = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    expect(findSceneNodeInList(page.children, 'section-core-focus')).toBeNull()
    expect(findSceneNodeInList(page.children, 'connector-scanner-focus')).toBeNull()
  })

  it('broadcasts clicked asset into matching color-channel K-lines nested inside Auto-Layout frames', () => {
    const matched = useTradingCanvasStore.getState().broadcastChannelAsset('emerald', {
      symbol: 'RGTI',
      name: 'Rigetti Computing',
      assetClass: 'equity',
      barId: 'yfinance|RGTI',
      tag: 'US',
    })
    expect(matched).toBe(1)

    const page = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const linked = flattenPageScene(page)
      .map((e) => e.node)
      .find(
        (n): n is KlineInstanceNode =>
          isKlineInstanceNode(n) && n.componentProperties.channel === 'emerald',
      )!
    expect(linked.componentProperties.symbol).toBe('RGTI')
    expect(linked.componentProperties.name).toBe('Rigetti Computing')

    const unmatched = useTradingCanvasStore.getState().broadcastChannelAsset('violet', {
      symbol: 'TSLA',
      name: 'Tesla',
      assetClass: 'equity',
      tag: 'US',
    })
    expect(unmatched).toBe(0)
  })

  it('supports 40-step undo/redo, skips viewport & ephemeral draft edits, and records applyExternalAgentDocument on undoStack', () => {
    const initialRev = useTradingCanvasStore.getState().doc.revision

    // Viewport & ephemeral draftOrderPrice edits MUST NOT pollute undoStack
    useTradingCanvasStore.getState().setViewport({ x: 120, y: 80, zoom: 0.9 })
    useTradingCanvasStore.getState().panBy(20, -10)
    useTradingCanvasStore.getState().updateNode('kline-main-1', {
      draftOrderPrice: 141.25,
      draftOrderSide: 'BUY',
    })
    useTradingCanvasStore.getState().updateInstanceProps('kline-main-1', {
      draftOrderPrice: 142.5,
    })
    expect(useTradingCanvasStore.getState().undoStack).toHaveLength(0)

    const kline1 = findSceneNodeInList(
      getActiveCanvasPage(useTradingCanvasStore.getState().doc).children,
      'kline-main-1',
    )!.node as KlineInstanceNode
    expect(kline1.componentProperties.draftOrderPrice).toBe(142.5)

    // Structural edit 1: add sticky note
    const noteId = useTradingCanvasStore.getState().addNote({ x: 1100, y: 800 })
    expect(useTradingCanvasStore.getState().undoStack).toHaveLength(1)
    expect(useTradingCanvasStore.getState().doc.revision).toBe(initialRev + 1)

    // Incoming Agent SSE update via applyExternalAgentDocument pushes current doc onto undoStack
    const agentDoc: CanvasDocumentV2 = {
      ...useTradingCanvasStore.getState().doc,
      revision: initialRev + 5,
      updatedAt: '2026-12-27T05:00:00.000Z',
      children: useTradingCanvasStore.getState().doc.children.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              name: 'Agent Upgraded Desk',
              selection: ['kline-main-2'],
            }
          : p,
      ),
      lastViewportCommand: {
        id: 'vp-cmd-1',
        type: 'SCROLL_AND_ZOOM_INTO_VIEW',
        pageId: 'page-main-desk',
        nodeIds: ['kline-main-2'],
        issuedAt: '2026-12-27T05:00:00.000Z',
      },
    }

    useTradingCanvasStore.getState().applyExternalAgentDocument(agentDoc)
    expect(useTradingCanvasStore.getState().undoStack).toHaveLength(2)
    expect(useTradingCanvasStore.getState().redoStack).toHaveLength(0)
    expect(getActiveCanvasPage(useTradingCanvasStore.getState().doc).name).toBe(
      'Agent Upgraded Desk',
    )
    expect(useTradingCanvasStore.getState().selectedIds).toEqual(['kline-main-2'])
    expect(useTradingCanvasStore.getState().pendingViewportCommand?.id).toBe('vp-cmd-1')
    expect(useTradingCanvasStore.getState().lastAgentSyncAt).toBe('2026-12-27T05:00:00.000Z')

    useTradingCanvasStore.getState().consumeViewportCommand()
    expect(useTradingCanvasStore.getState().pendingViewportCommand).toBeNull()

    // Undo Agent update -> restores pre-agent desk and increments monotonic revision
    useTradingCanvasStore.getState().undo()
    expect(getActiveCanvasPage(useTradingCanvasStore.getState().doc).name).toBe(
      'Main Trading Desk',
    )
    expect(useTradingCanvasStore.getState().doc.revision).toBe(initialRev + 6)
    expect(useTradingCanvasStore.getState().redoStack).toHaveLength(1)
    expect(
      findSceneNodeInList(
        getActiveCanvasPage(useTradingCanvasStore.getState().doc).children,
        noteId,
      ),
    ).not.toBeNull()

    // Undo sticky note addition
    useTradingCanvasStore.getState().undo()
    expect(
      findSceneNodeInList(
        getActiveCanvasPage(useTradingCanvasStore.getState().doc).children,
        noteId,
      ),
    ).toBeNull()

    // Redo sticky note addition
    useTradingCanvasStore.getState().redo()
    expect(
      findSceneNodeInList(
        getActiveCanvasPage(useTradingCanvasStore.getState().doc).children,
        noteId,
      ),
    ).not.toBeNull()

    // Enforce max 40 history entries
    for (let i = 0; i < 48; i += 1) {
      useTradingCanvasStore.getState().updateNode('note-desk-thesis', {
        characters: `Step ${i}`,
      })
    }
    expect(useTradingCanvasStore.getState().undoStack).toHaveLength(40)
  })

  it('routes all A-share ticker & secid formats to eastmoney and CN-A tag', () => {
    expect(inferCanvasBarId('equity', '000858.SZ')).toBe('eastmoney|0.000858')
    expect(inferCanvasBarId('equity', '600519.SH')).toBe('eastmoney|1.600519')
    expect(inferCanvasBarId('equity', '600519.SS')).toBe('eastmoney|1.600519')
    expect(inferCanvasBarId('equity', '430047.BJ')).toBe('eastmoney|0.430047')
    expect(inferCanvasBarId('equity', '0.000858')).toBe('eastmoney|0.000858')
    expect(inferCanvasBarId('equity', '1.600519')).toBe('eastmoney|1.600519')

    for (const sym of ['000858.SZ', '600519.SH', '600519.SS', '430047.BJ', '0.000858', '1.600519']) {
      expect(inferCanvasAssetTag('equity', sym)).toBe('CN-A')
    }
  })

  it('computes accurate viewports for fitAll and fitNodes without connector (0,0) skew, keeps 1440×900 above Bird’s-Eye threshold, and preserves cursor point on zoomAtPoint', () => {
    const page = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const allVp = computeFitAllViewport(page, { width: 1280, height: 800 })
    const singleNodeVp = computeFitNodesViewport(page, ['kline-main-2'], {
      width: 1280,
      height: 800,
    })
    expect(singleNodeVp.zoom).toBeGreaterThan(allVp.zoom)

    // Standard 1440×900 laptop center stage (with left 240px + right 300px panels + 48px activity rail -> ~836-852px stage width)
    // stays >= 55% semantic zoom threshold so Fit All shows live K-line charts rather than Bird's-Eye heat tiles
    const laptop1440StageVp = computeFitAllViewport(page, { width: 836, height: 856 })
    expect(laptop1440StageVp.zoom).toBeGreaterThanOrEqual(CANVAS_SEMANTIC_ZOOM_THRESHOLD)

    // Compact 1280×800 laptop center stage (~676-692px wide) avoids dropping down to 42%, and fitting core section stays >= 60%
    const laptop1280StageVp = computeFitAllViewport(page, { width: 676, height: 756 })
    expect(laptop1280StageVp.zoom).toBeGreaterThan(0.47)
    const coreSectionVp = computeFitNodesViewport(page, ['section-core-focus'], {
      width: 676,
      height: 756,
    })
    expect(coreSectionVp.zoom).toBeGreaterThanOrEqual(0.6)

    useTradingCanvasStore.getState().setViewport({ x: 100, y: 60, zoom: 0.8 })
    const stageRect = { left: 256, top: 0 }
    const clientX = 656
    const clientY = 300
    const sx = clientX - stageRect.left
    const sy = clientY - stageRect.top

    const beforeVp = getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport
    const worldXBefore = (sx - beforeVp.x) / beforeVp.zoom
    const worldYBefore = (sy - beforeVp.y) / beforeVp.zoom

    useTradingCanvasStore.getState().zoomAtPoint(1.25, clientX, clientY, stageRect)

    const afterVp = getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport
    expect(afterVp.zoom).toBe(1.25)
    expect((sx - afterVp.x) / afterVp.zoom).toBeCloseTo(worldXBefore, 5)
    expect((sy - afterVp.y) / afterVp.zoom).toBeCloseTo(worldYBefore, 5)
  })

  it('supports page CRUD, alignment, section wrapping, and trading overlay normalization', () => {
    const idA = useTradingCanvasStore
      .getState()
      .addKlineFrame({ symbol: 'AAPL', assetClass: 'equity' }, { x: 113, y: 827 })
    const idB = useTradingCanvasStore
      .getState()
      .addKlineFrame({ symbol: 'MSFT', assetClass: 'equity' }, { x: 615, y: 950 })

    useTradingCanvasStore.getState().setSelectedIds([idA, idB])
    useTradingCanvasStore.getState().alignSelected('row')

    const alignedFlat = new Map(
      flattenPageScene(getActiveCanvasPage(useTradingCanvasStore.getState().doc)).map((e) => [
        e.node.id,
        e,
      ]),
    )
    const entryA = alignedFlat.get(idA)!
    const entryB = alignedFlat.get(idB)!
    expect(entryA.worldY).toBe(entryB.worldY)
    expect(entryA.worldX % CANVAS_GRID_SIZE).toBe(0)
    expect(entryB.worldX).toBe(snapToGrid(entryA.worldX + entryA.width + CANVAS_GRID_SIZE))

    const wrappedSectionId = useTradingCanvasStore.getState().wrapSelectedInSection()
    expect(wrappedSectionId).toBeTruthy()
    const wrappedSec = findSceneNodeInList(
      getActiveCanvasPage(useTradingCanvasStore.getState().doc).children,
      wrappedSectionId!,
    )!.node as CanvasSectionSceneNode
    expect(wrappedSec.children.map((c) => c.id)).toEqual([idA, idB])

    useTradingCanvasStore.getState().setTradingOverlays(
      { nvda: [{ symbol: 'nvda', quantity: 100, averageCost: 135.5 }] },
      { aapl: [{ id: 'o1', symbol: 'aapl', side: 'BUY', quantity: 25, limitPrice: 220 }] },
    )
    expect(useTradingCanvasStore.getState().positionsBySymbol.NVDA?.[0]?.averageCost).toBe(
      135.5,
    )
    expect(useTradingCanvasStore.getState().ordersBySymbol.AAPL?.[0]?.limitPrice).toBe(220)

    useTradingCanvasStore.getState().addPage('Options Desk')
    expect(useTradingCanvasStore.getState().doc.children).toHaveLength(3)
    const addedId = useTradingCanvasStore.getState().doc.activePageId
    useTradingCanvasStore.getState().renamePage(addedId, 'Vol Surface')
    expect(getActiveCanvasPage(useTradingCanvasStore.getState().doc).name).toBe('Vol Surface')
    useTradingCanvasStore.getState().deletePage(addedId)
    expect(useTradingCanvasStore.getState().doc.children).toHaveLength(2)
  })
})

describe('canvas 4-locale i18n keys', () => {
  const requiredNewKeys = [
    'toolAddFrame',
    'toolConnector',
    'toolText',
    'undo',
    'redo',
    'widgetFrame',
    'widgetFrameDesc',
    'widgetText',
    'widgetConnector',
    'autoLayoutTitle',
    'autoLayoutBadge',
    'layoutHorizontal',
    'layoutVertical',
    'layoutWrapGrid',
    'layoutFree',
    'itemSpacingLabel',
    'framePaddingLabel',
    'wrapInAutoLayout',
    'ungroupContainer',
    'connectorLineTypeLabel',
    'connectorCurved',
    'connectorElbowed',
    'connectorStraight',
    'connectorLabelPlaceholder',
    'textContentLabel',
    'textFontSizeLabel',
    'agentSyncedBanner',
  ] as const

  it('defines non-empty translations across en, zh, zh-Hant, and ja', () => {
    for (const locale of [en, zh, zhHant, ja]) {
      for (const key of requiredNewKeys) {
        expect(typeof locale.canvas[key]).toBe('string')
        expect(locale.canvas[key].trim().length).toBeGreaterThan(0)
      }
    }
  })
})
