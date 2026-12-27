import { create } from 'zustand'
import { fetchJson, headers } from '../../api/client'
import type { HistoricalBar } from '../../api/market'
import { preferencesApi, type CanvasDocumentRecord } from '../../api/preferences'
import { useWatchlist } from '../../tabs/watchlist-store'
import {
  setMarketBoardsFixtureSeed,
  type MarketBoardsFixtureSeed,
} from '../market/overview/useMarketBoardsData'
import { setOverviewFixtureSeed } from '../market/overview/useMarketOverviewData'
import {
  applyAutoLayoutToDocument,
  applyAutoLayoutToPage,
  buildWorldRectMap,
  CANVAS_GRID_SIZE,
  createStarterCanvasDocumentV2,
  findSceneNodeInList,
  flattenPageScene,
  getActiveCanvasPageV2,
  inferCanvasAssetTag,
  inferCanvasBarId,
  isContainerSceneNode,
  isKlineInstanceNode,
  mapSceneTree,
  migrateToCanvasDocumentV2,
  removeSceneNodesById,
  resolveConnectorGeometry,
  snapToGrid,
  type AssetClass,
  type CanvasChannelColor,
  type CanvasConnectorSceneNode,
  type CanvasDocumentV2,
  type CanvasFrameSceneNode,
  type CanvasInstanceSceneNode,
  type CanvasOrderOverlay,
  type CanvasPageNode,
  type CanvasPositionOverlay,
  type CanvasSectionSceneNode,
  type CanvasStickySceneNode,
  type CanvasTextSceneNode,
  type CanvasTool,
  type CanvasViewport,
  type CanvasViewportCommand,
  type ConnectorEndpoint,
  type ContainerSceneNode,
  type FlattenedSceneEntry,
  type KlineInstanceNode,
  type SceneNode,
} from './types'

export const CANVAS_CACHE_STORAGE_KEY = 'openalice.canvas.cache.v2'
const LEGACY_CANVAS_CACHE_STORAGE_KEY = 'openalice.canvas.cache.v1'

const MIN_CANVAS_ZOOM = 0.2
const MAX_CANVAS_ZOOM = 2.5
const SAVE_DEBOUNCE_MS = 400
const MAX_UNDO_STACK = 40

const INSTANCE_CONVENIENCE_PROP_KEYS = new Set([
  'symbol',
  'assetClass',
  'barId',
  'tag',
  'interval',
  'showMa20',
  'channel',
  'preset',
  'lens',
  'onlyImportant',
  'draftOrderPrice',
  'draftOrderSide',
])

export interface CanvasFixtureSeed {
  readonly doc?: CanvasDocumentRecord | Record<string, unknown>
  readonly selectedIds?: string[]
  readonly editingNodeId?: string | null
  readonly leftPanelOpen?: boolean
  readonly rightPanelOpen?: boolean
  readonly positionsBySymbol?: Record<string, CanvasPositionOverlay[]>
  readonly ordersBySymbol?: Record<string, CanvasOrderOverlay[]>
  readonly barsBySymbol?: Record<string, HistoricalBar[]>
  readonly boardsSeed?: MarketBoardsFixtureSeed
}

let activeCanvasFixtureSeed: CanvasFixtureSeed | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingPersistDoc: CanvasDocumentV2 | null = null
let pendingSkipRemote = false
let idCounter = 0

function makeCanvasId(prefix: string): string {
  idCounter += 1
  const rand = Math.random().toString(36).slice(2, 7)
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${rand}`
}

function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, Number(zoom.toFixed(4))))
}

function pushUndoSnapshot(
  stack: readonly CanvasDocumentV2[],
  snapshot: CanvasDocumentV2,
): CanvasDocumentV2[] {
  const next = [...stack, snapshot]
  return next.length > MAX_UNDO_STACK ? next.slice(next.length - MAX_UNDO_STACK) : next
}

function minDimensionsForSceneNode(node: SceneNode): { minW: number; minH: number } {
  switch (node.type) {
    case 'SECTION':
      return { minW: 320, minH: 240 }
    case 'FRAME':
      return { minW: 240, minH: 160 }
    case 'INSTANCE':
      return node.componentKey === 'market.kline'
        ? { minW: 300, minH: 200 }
        : { minW: 280, minH: 220 }
    case 'STICKY':
      return { minW: 200, minH: 140 }
    case 'TEXT':
      return { minW: 120, minH: 32 }
    case 'CONNECTOR':
      return { minW: 0, minH: 0 }
  }
}

function normalizeSymbolOverlayMap<T>(record: Record<string, T[]> | undefined): Record<string, T[]> {
  if (!record) return {}
  const out: Record<string, T[]> = {}
  for (const [sym, items] of Object.entries(record)) {
    const key = sym.trim().toUpperCase()
    if (!key || !Array.isArray(items)) continue
    out[key] = items
  }
  return out
}

function normalizeCanvasDoc(doc: CanvasDocumentV2): CanvasDocumentV2 {
  const hasActive = doc.children.some((p) => p.id === doc.activePageId)
  const normalized: CanvasDocumentV2 = {
    ...doc,
    schemaVersion: 2,
    id: doc.id || '0:0',
    type: 'DOCUMENT',
    name: doc.name || 'OpenAlice Trading Canvas',
    revision:
      typeof doc.revision === 'number' && Number.isFinite(doc.revision) && doc.revision >= 1
        ? Math.floor(doc.revision)
        : 1,
    activePageId: hasActive ? doc.activePageId : doc.children[0]!.id,
    children: doc.children.map((p) => ({
      ...p,
      type: 'CANVAS',
      viewport: {
        x: Number.isFinite(p.viewport.x) ? p.viewport.x : 0,
        y: Number.isFinite(p.viewport.y) ? p.viewport.y : 0,
        zoom: clampZoom(p.viewport.zoom),
      },
      children: [...p.children],
    })),
    updatedAt:
      typeof doc.updatedAt === 'string' && doc.updatedAt
        ? doc.updatedAt
        : new Date().toISOString(),
  }
  return applyAutoLayoutToDocument(normalized)
}

function extractCanvasDocument(payload: unknown): CanvasDocumentV2 | null {
  const migrated = migrateToCanvasDocumentV2(payload)
  if (!migrated) return null
  return normalizeCanvasDoc(migrated)
}

function readCachedCanvasDoc(): CanvasDocumentV2 | null {
  if (typeof localStorage === 'undefined') return null
  for (const key of [CANVAS_CACHE_STORAGE_KEY, LEGACY_CANVAS_CACHE_STORAGE_KEY]) {
    try {
      const raw = localStorage.getItem(key)
      if (!raw) continue
      const parsed = extractCanvasDocument(JSON.parse(raw))
      if (parsed) {
        if (key === LEGACY_CANVAS_CACHE_STORAGE_KEY) {
          writeCachedCanvasDoc(parsed)
        }
        return parsed
      }
    } catch {
      // ignore corrupted cache entries
    }
  }
  return null
}

function writeCachedCanvasDoc(doc: CanvasDocumentV2): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CANVAS_CACHE_STORAGE_KEY, JSON.stringify(doc))
  } catch {
    // ignore storage quota errors
  }
}

function getViteEnv(): { MODE?: string; VITE_DEMO_MODE?: unknown } | undefined {
  return (import.meta as unknown as { env?: { MODE?: string; VITE_DEMO_MODE?: unknown } }).env
}

function isTestEnv(): boolean {
  return getViteEnv()?.MODE === 'test'
}

function isDemoEnv(): boolean {
  const env = getViteEnv()
  return env?.MODE === 'demo' || Boolean(env?.VITE_DEMO_MODE)
}

interface CanvasPreferencesBridge {
  getCanvases?: () => Promise<unknown>
  saveCanvases?: (doc: CanvasDocumentV2) => Promise<unknown>
}

async function fetchRemoteCanvases(): Promise<CanvasDocumentV2 | null> {
  const bridge = preferencesApi as unknown as CanvasPreferencesBridge
  const res = bridge.getCanvases
    ? await bridge.getCanvases()
    : await fetchJson('/api/preferences/canvases')
  return extractCanvasDocument(res)
}

async function putRemoteCanvases(doc: CanvasDocumentV2): Promise<void> {
  const bridge = preferencesApi as unknown as CanvasPreferencesBridge
  if (bridge.saveCanvases) {
    await bridge.saveCanvases(doc)
    return
  }
  await fetchJson('/api/preferences/canvases', {
    method: 'PUT',
    headers,
    body: JSON.stringify(doc),
  })
}

function schedulePersistDoc(doc: CanvasDocumentV2, skipRemote = false): void {
  if (activeCanvasFixtureSeed) return
  pendingPersistDoc = doc
  pendingSkipRemote = skipRemote
  writeCachedCanvasDoc(doc)
  if (skipRemote || isTestEnv()) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    const latest = pendingPersistDoc
    const skip = pendingSkipRemote
    pendingPersistDoc = null
    if (!latest || activeCanvasFixtureSeed || isTestEnv() || skip) return
    void putRemoteCanvases(latest).catch(() => undefined)
  }, SAVE_DEBOUNCE_MS)
}

/**
 * High-frequency viewport persistence (wheel/pinch/animated button zoom).
 * Avoids synchronous JSON.stringify + localStorage disk writes on 120Hz frames.
 */
function schedulePersistViewport(doc: CanvasDocumentV2): void {
  if (activeCanvasFixtureSeed) return
  pendingPersistDoc = doc
  pendingSkipRemote = false
  if (isTestEnv()) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    const latest = pendingPersistDoc
    pendingPersistDoc = null
    if (!latest || activeCanvasFixtureSeed) return
    writeCachedCanvasDoc(latest)
    if (!isTestEnv()) {
      void putRemoteCanvases(latest).catch(() => undefined)
    }
  }, SAVE_DEBOUNCE_MS)
}

function getWatchlistStarterSeeds() {
  try {
    return useWatchlist.getState().entries.map((e) => ({
      symbol: e.symbol,
      assetClass: e.assetClass,
    }))
  } catch {
    return []
  }
}

export function getActiveCanvasPage(doc: CanvasDocumentV2): CanvasPageNode {
  return getActiveCanvasPageV2(doc)
}

function commitActivePageUpdate(
  doc: CanvasDocumentV2,
  updater: (page: CanvasPageNode) => CanvasPageNode,
  bumpRevision = true,
): CanvasDocumentV2 {
  const active = getActiveCanvasPage(doc)
  const updatedPage = applyAutoLayoutToPage(updater(active))
  return {
    ...doc,
    revision: bumpRevision ? doc.revision + 1 : doc.revision,
    activePageId: active.id,
    children: doc.children.map((p) => (p.id === active.id ? updatedPage : p)),
    updatedAt: new Date().toISOString(),
  }
}

function updateActivePageViewport(
  doc: CanvasDocumentV2,
  nextViewport: CanvasViewport,
): CanvasDocumentV2 {
  const active = getActiveCanvasPage(doc)
  const prev = active.viewport
  if (
    prev.x === nextViewport.x
    && prev.y === nextViewport.y
    && prev.zoom === nextViewport.zoom
  ) {
    return doc
  }
  const updatedPage: CanvasPageNode = {
    ...active,
    viewport: nextViewport,
  }
  return {
    ...doc,
    activePageId: active.id,
    children: doc.children.map((p) => (p.id === active.id ? updatedPage : p)),
  }
}

function computeViewportFromBounds(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  stageSize: { width: number; height: number },
  pad = 44,
): CanvasViewport {
  const contentW = Math.max(200, maxX - minX)
  const contentH = Math.max(200, maxY - minY)
  const availW = Math.max(160, stageSize.width - pad * 2)
  const availH = Math.max(160, stageSize.height - pad * 2)
  const zoom = clampZoom(Math.min(availW / contentW, availH / contentH, 1.15))
  const x = Math.round((stageSize.width - contentW * zoom) / 2 - minX * zoom)
  const y = Math.round((stageSize.height - contentH * zoom) / 2 - minY * zoom)
  return { x, y, zoom }
}

export function computeFitAllViewport(
  page: CanvasPageNode,
  stageSize: { width: number; height: number },
): CanvasViewport {
  if (
    !Number.isFinite(stageSize.width)
    || !Number.isFinite(stageSize.height)
    || stageSize.width <= 0
    || stageSize.height <= 0
  ) {
    return { x: 0, y: 0, zoom: 0.85 }
  }

  const entries = flattenPageScene(page).filter((e) => e.node.type !== 'CONNECTOR')
  if (entries.length === 0) {
    return { x: 0, y: 0, zoom: 0.85 }
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const e of entries) {
    if (e.worldX < minX) minX = e.worldX
    if (e.worldY < minY) minY = e.worldY
    if (e.worldX + e.width > maxX) maxX = e.worldX + e.width
    if (e.worldY + e.height > maxY) maxY = e.worldY + e.height
  }

  return computeViewportFromBounds(minX, minY, maxX, maxY, stageSize, 44)
}

export function computeFitNodesViewport(
  page: CanvasPageNode,
  nodeIds: readonly string[],
  stageSize: { width: number; height: number },
): CanvasViewport {
  if (
    nodeIds.length === 0
    || !Number.isFinite(stageSize.width)
    || !Number.isFinite(stageSize.height)
    || stageSize.width <= 0
    || stageSize.height <= 0
  ) {
    return computeFitAllViewport(page, stageSize)
  }

  const entries = flattenPageScene(page)
  const idSet = new Set(nodeIds)
  const matched = entries.filter((e) => idSet.has(e.node.id))
  if (matched.length === 0) {
    return computeFitAllViewport(page, stageSize)
  }

  const worldRectMap = buildWorldRectMap(entries)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let hasBounds = false

  for (const e of matched) {
    if (e.node.type === 'CONNECTOR') {
      const geom = resolveConnectorGeometry(e.node, worldRectMap)
      if (!geom) continue
      minX = Math.min(minX, geom.startX, geom.endX)
      minY = Math.min(minY, geom.startY, geom.endY)
      maxX = Math.max(maxX, geom.startX, geom.endX)
      maxY = Math.max(maxY, geom.startY, geom.endY)
      hasBounds = true
      continue
    }
    minX = Math.min(minX, e.worldX)
    minY = Math.min(minY, e.worldY)
    maxX = Math.max(maxX, e.worldX + e.width)
    maxY = Math.max(maxY, e.worldY + e.height)
    hasBounds = true
  }

  if (!hasBounds) {
    return computeFitAllViewport(page, stageSize)
  }

  return computeViewportFromBounds(minX, minY, maxX, maxY, stageSize, 56)
}

function findOpenPlacement(
  page: CanvasPageNode,
  width: number,
  height: number,
  atWorld?: { x: number; y: number },
): { x: number; y: number } {
  if (atWorld && Number.isFinite(atWorld.x) && Number.isFinite(atWorld.y)) {
    return {
      x: snapToGrid(atWorld.x),
      y: snapToGrid(atWorld.y),
    }
  }
  const vp = page.viewport
  const defaultCenterWorldX = (-vp.x + 480) / (vp.zoom || 1) - width / 2
  const defaultCenterWorldY = (-vp.y + 320) / (vp.zoom || 1) - height / 2
  let baseX = snapToGrid(Math.max(40, defaultCenterWorldX))
  let baseY = snapToGrid(Math.max(40, defaultCenterWorldY))

  const flattened = flattenPageScene(page)
  for (let step = 0; step < 16; step += 1) {
    const candidateX = baseX + step * (CANVAS_GRID_SIZE * 2)
    const candidateY = baseY + step * (CANVAS_GRID_SIZE * 2)
    const exactCollision = flattened.some(
      (e) =>
        e.node.type !== 'SECTION'
        && e.node.type !== 'CONNECTOR'
        && Math.abs(e.worldX - candidateX) < CANVAS_GRID_SIZE
        && Math.abs(e.worldY - candidateY) < CANVAS_GRID_SIZE,
    )
    if (!exactCollision) {
      baseX = candidateX
      baseY = candidateY
      break
    }
  }

  return { x: baseX, y: baseY }
}

interface HierarchyEntry {
  node: SceneNode
  parentId: string | null
  parentNode: ContainerSceneNode | null
  worldX: number
  worldY: number
}

function buildHierarchyIndex(page: CanvasPageNode): Map<string, HierarchyEntry> {
  const index = new Map<string, HierarchyEntry>()
  const visit = (
    nodes: readonly SceneNode[],
    parentNode: ContainerSceneNode | null,
    offsetX: number,
    offsetY: number,
  ) => {
    for (const node of nodes) {
      const worldX = offsetX + node.x
      const worldY = offsetY + node.y
      index.set(node.id, {
        node,
        parentId: parentNode?.id ?? null,
        parentNode,
        worldX,
        worldY,
      })
      if (isContainerSceneNode(node) && node.children.length > 0) {
        visit(node.children, node, worldX, worldY)
      }
    }
  }
  visit(page.children, null, 0, 0)
  return index
}

function hasSelectedAncestor(
  id: string,
  selectedSet: ReadonlySet<string>,
  index: ReadonlyMap<string, HierarchyEntry>,
): boolean {
  let currentParentId = index.get(id)?.parentId ?? null
  while (currentParentId) {
    if (selectedSet.has(currentParentId)) return true
    currentParentId = index.get(currentParentId)?.parentId ?? null
  }
  return false
}

function collectExpandedRemoveIds(
  nodes: readonly SceneNode[],
  seedIds: ReadonlySet<string>,
): Set<string> {
  const expanded = new Set(seedIds)

  const addSubtree = (list: readonly SceneNode[]) => {
    for (const n of list) {
      expanded.add(n.id)
      if (isContainerSceneNode(n)) addSubtree(n.children)
    }
  }

  const walk = (list: readonly SceneNode[]) => {
    for (const n of list) {
      if (expanded.has(n.id)) {
        if (isContainerSceneNode(n)) addSubtree(n.children)
      } else if (isContainerSceneNode(n)) {
        walk(n.children)
      }
    }
  }
  walk(nodes)

  const markPrunedConnectors = (list: readonly SceneNode[]) => {
    for (const n of list) {
      if (n.type === 'CONNECTOR') {
        const startRemoved =
          'endpointNodeId' in n.connectorStart && expanded.has(n.connectorStart.endpointNodeId)
        const endRemoved =
          'endpointNodeId' in n.connectorEnd && expanded.has(n.connectorEnd.endpointNodeId)
        if (startRemoved || endRemoved) expanded.add(n.id)
      } else if (isContainerSceneNode(n)) {
        markPrunedConnectors(n.children)
      }
    }
  }
  markPrunedConnectors(nodes)

  return expanded
}

/**
 * Detaches nodes by ID when reparenting into a Section or Auto-Layout Frame,
 * WITHOUT pruning attached Connectors!
 */
function detachSceneNodesPreservingConnectors(
  nodes: readonly SceneNode[],
  detachIds: ReadonlySet<string>,
): SceneNode[] {
  const out: SceneNode[] = []
  for (const node of nodes) {
    if (detachIds.has(node.id)) continue
    if (isContainerSceneNode(node)) {
      out.push({
        ...node,
        children: detachSceneNodesPreservingConnectors(node.children, detachIds),
      })
    } else {
      out.push(node)
    }
  }
  return out
}

function isEphemeralDraftOnlyPatch(target: SceneNode, patch: Record<string, unknown>): boolean {
  if (target.type !== 'INSTANCE' || target.componentKey !== 'market.kline') {
    return false
  }
  const topKeys = Object.keys(patch)
  if (topKeys.length === 0) return false

  let hasDraftKey = false
  for (const key of topKeys) {
    if (key === 'draftOrderPrice' || key === 'draftOrderSide') {
      hasDraftKey = true
      continue
    }
    if (key === 'componentProperties') {
      const incomingProps = patch.componentProperties
      if (!incomingProps || typeof incomingProps !== 'object') return false
      const currentProps = target.componentProperties as unknown as Record<string, unknown>
      const propEntries = Object.entries(incomingProps as Record<string, unknown>)
      for (const [pKey, pVal] of propEntries) {
        if (pKey === 'draftOrderPrice' || pKey === 'draftOrderSide') {
          if (currentProps[pKey] !== pVal) hasDraftKey = true
          continue
        }
        if (currentProps[pKey] !== pVal) {
          return false
        }
      }
      continue
    }
    return false
  }

  return hasDraftKey
}

function applyPatchToSceneNode(node: SceneNode, patch: Record<string, unknown>): SceneNode {
  const normalizedBase: Record<string, unknown> = { ...patch }
  if (typeof normalizedBase.w === 'number' && normalizedBase.width === undefined) {
    normalizedBase.width = normalizedBase.w
  }
  if (typeof normalizedBase.h === 'number' && normalizedBase.height === undefined) {
    normalizedBase.height = normalizedBase.h
  }
  delete normalizedBase.w
  delete normalizedBase.h

  if (node.type === 'INSTANCE') {
    const convenienceProps: Record<string, unknown> = {}
    for (const key of INSTANCE_CONVENIENCE_PROP_KEYS) {
      if (key in normalizedBase) {
        convenienceProps[key] = normalizedBase[key]
        delete normalizedBase[key]
      }
    }
    const explicitProps =
      normalizedBase.componentProperties && typeof normalizedBase.componentProperties === 'object'
        ? (normalizedBase.componentProperties as Record<string, unknown>)
        : undefined
    delete normalizedBase.componentProperties

    const mergedProps =
      Object.keys(convenienceProps).length > 0 || explicitProps
        ? {
            ...(node.componentProperties as unknown as Record<string, unknown>),
            ...convenienceProps,
            ...(explicitProps ?? {}),
          }
        : node.componentProperties

    return {
      ...node,
      ...normalizedBase,
      id: node.id,
      type: 'INSTANCE',
      componentKey: node.componentKey,
      componentProperties: mergedProps,
    } as CanvasInstanceSceneNode
  }

  if (node.type === 'STICKY') {
    let nextText = node.text
    if (normalizedBase.text && typeof normalizedBase.text === 'object') {
      const t = normalizedBase.text as { characters?: unknown }
      if (typeof t.characters === 'string') {
        nextText = { characters: t.characters }
      }
      delete normalizedBase.text
    } else if (typeof normalizedBase.characters === 'string') {
      nextText = { characters: normalizedBase.characters }
      delete normalizedBase.characters
    } else if (typeof normalizedBase.markdown === 'string') {
      nextText = { characters: normalizedBase.markdown }
      delete normalizedBase.markdown
    }
    if (typeof normalizedBase.title === 'string' && normalizedBase.name === undefined) {
      normalizedBase.name = normalizedBase.title
    }
    delete normalizedBase.title

    return {
      ...node,
      ...normalizedBase,
      id: node.id,
      type: 'STICKY',
      text: nextText,
    } as CanvasStickySceneNode
  }

  if (node.type === 'CONNECTOR') {
    let nextText = node.text
    if (normalizedBase.text && typeof normalizedBase.text === 'object') {
      const t = normalizedBase.text as { characters?: unknown }
      if (typeof t.characters === 'string') {
        nextText = { characters: t.characters }
      }
      delete normalizedBase.text
    } else if (typeof normalizedBase.characters === 'string') {
      nextText = { characters: normalizedBase.characters }
      delete normalizedBase.characters
    }

    return {
      ...node,
      ...normalizedBase,
      id: node.id,
      type: 'CONNECTOR',
      ...(nextText ? { text: nextText } : {}),
    } as CanvasConnectorSceneNode
  }

  return {
    ...node,
    ...normalizedBase,
    id: node.id,
    type: node.type,
  } as SceneNode
}

export interface TradingCanvasState {
  doc: CanvasDocumentV2
  selectedIds: string[]
  editingNodeId: string | null
  activeTool: CanvasTool
  leftPanelOpen: boolean
  rightPanelOpen: boolean
  hydrated: boolean
  positionsBySymbol: Record<string, CanvasPositionOverlay[]>
  ordersBySymbol: Record<string, CanvasOrderOverlay[]>
  undoStack: CanvasDocumentV2[]
  redoStack: CanvasDocumentV2[]
  pendingViewportCommand: CanvasViewportCommand | null
  lastAgentSyncAt: string | null

  hydrate: () => Promise<void>
  connectLiveStream: () => () => void
  applyExternalAgentDocument: (incoming: CanvasDocumentV2) => void
  consumeViewportCommand: () => void
  undo: () => void
  redo: () => void
  setActivePage: (pageId: string) => void
  addPage: (name?: string) => void
  renamePage: (pageId: string, name: string) => void
  deletePage: (pageId: string) => void
  setViewport: (viewport: CanvasViewport) => void
  panBy: (dx: number, dy: number) => void
  zoomAtPoint: (
    nextZoom: number,
    clientX: number,
    clientY: number,
    stageRect: { left: number; top: number },
  ) => void
  fitAll: (stageSize: { width: number; height: number }) => void
  fitNodes: (nodeIds: readonly string[], stageSize: { width: number; height: number }) => void
  setActiveTool: (tool: CanvasTool) => void
  togglePanels: () => void
  setLeftPanelOpen: (open: boolean) => void
  setRightPanelOpen: (open: boolean) => void
  selectNode: (id: string, additive?: boolean) => void
  setSelectedIds: (ids: string[]) => void
  clearSelection: () => void
  setEditingNode: (id: string | null) => void
  moveNodes: (ids: string[], worldDx: number, worldDy: number, snap?: boolean) => void
  resizeNode: (
    id: string,
    nextBox: {
      x?: number
      y?: number
      width?: number
      height?: number
      w?: number
      h?: number
    },
    snap?: boolean,
  ) => void
  updateNode: (id: string, patch: Record<string, unknown>) => void
  updateInstanceProps: (id: string, propsPatch: Record<string, unknown>) => void
  addKlineFrame: (
    asset: {
      symbol: string
      name?: string
      assetClass: AssetClass
      barId?: string
      tag?: string
    },
    atWorld?: { x: number; y: number },
    parentId?: string | null,
  ) => string
  addWidget: (
    kind:
      | 'market.scanner'
      | 'market.heatmap'
      | 'market.wire'
      | 'widget-scanner'
      | 'widget-heatmap'
      | 'widget-wire',
    atWorld?: { x: number; y: number },
  ) => string
  addSection: (atWorld?: { x: number; y: number }) => string
  addFrame: (
    options?: {
      layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL'
      layoutWrap?: 'NO_WRAP' | 'WRAP'
      name?: string
    },
    atWorld?: { x: number; y: number },
  ) => string
  addNote: (atWorld?: { x: number; y: number }) => string
  addText: (characters?: string, atWorld?: { x: number; y: number }) => string
  addConnector: (start: ConnectorEndpoint, end: ConnectorEndpoint, label?: string) => string
  deleteNodes: (ids?: string[]) => void
  alignSelected: (mode: 'row' | 'grid') => void
  wrapSelectedInSection: () => string | null
  wrapSelectedInAutoLayout: (
    mode?: 'HORIZONTAL' | 'VERTICAL',
    wrap?: boolean,
  ) => string | null
  ungroupContainer: (id: string) => void
  autoArrangeActivePage: () => void
  resetStarterDesk: () => void
  broadcastChannelAsset: (
    channel: CanvasChannelColor,
    asset: {
      symbol: string
      name?: string
      assetClass: AssetClass
      barId?: string
      tag?: string
    },
  ) => number
  setTradingOverlays: (
    positions: Record<string, CanvasPositionOverlay[]>,
    orders: Record<string, CanvasOrderOverlay[]>,
  ) => void
}

export const useTradingCanvasStore = create<TradingCanvasState>()((set, get) => ({
  doc: createStarterCanvasDocumentV2(getWatchlistStarterSeeds()),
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

  hydrate: async () => {
    if (activeCanvasFixtureSeed) {
      set({ hydrated: true })
      return
    }
    try {
      const remote = await fetchRemoteCanvases()
      if (remote) {
        writeCachedCanvasDoc(remote)
        set({
          doc: remote,
          selectedIds: [],
          editingNodeId: null,
          undoStack: [],
          redoStack: [],
          hydrated: true,
        })
        return
      }
    } catch {
      // fall back to localStorage cache or starter desk
    }

    const cached = readCachedCanvasDoc()
    if (cached) {
      set({
        doc: cached,
        selectedIds: [],
        editingNodeId: null,
        undoStack: [],
        redoStack: [],
        hydrated: true,
      })
      return
    }

    const starter = createStarterCanvasDocumentV2(getWatchlistStarterSeeds())
    writeCachedCanvasDoc(starter)
    set({
      doc: starter,
      selectedIds: [],
      editingNodeId: null,
      undoStack: [],
      redoStack: [],
      hydrated: true,
    })
  },

  connectLiveStream: () => {
    if (
      activeCanvasFixtureSeed
      || isTestEnv()
      || isDemoEnv()
      || typeof window === 'undefined'
      || window.location?.protocol === 'app:'
      || typeof EventSource === 'undefined'
    ) {
      return () => undefined
    }

    let es: EventSource | null = null
    try {
      es = new EventSource('/api/preferences/canvases/stream')
    } catch {
      return () => undefined
    }

    let disposed = false
    const onCanvasUpdate = (rawEvent: Event) => {
      if (disposed || activeCanvasFixtureSeed) return
      try {
        const msg = rawEvent as MessageEvent
        const payload = JSON.parse(String(msg.data)) as {
          revision?: number
          activePageId?: string
          updatedAt?: string
          source?: 'ui' | 'agent'
          viewportCommand?: CanvasViewportCommand | null
        }
        if (!payload || typeof payload !== 'object') return
        const incomingRevision = typeof payload.revision === 'number' ? payload.revision : 0
        if (payload.source !== 'agent' && incomingRevision <= get().doc.revision) {
          return
        }

        void (async () => {
          try {
            const remote = await fetchRemoteCanvases()
            if (!remote || disposed || activeCanvasFixtureSeed) return
            if (payload.source !== 'agent' && remote.revision <= get().doc.revision) return

            const state = get()
            const normalized = normalizeCanvasDoc(remote)
            const activePage = getActiveCanvasPage(normalized)
            const validIds = new Set(flattenPageScene(activePage).map((e) => e.node.id))
            const adoptedSelection =
              Array.isArray(activePage.selection) && activePage.selection.length > 0
                ? activePage.selection.filter((id) => validIds.has(id))
                : null
            const nextSelected =
              adoptedSelection ?? state.selectedIds.filter((id) => validIds.has(id))
            const nextEditing =
              state.editingNodeId && nextSelected.includes(state.editingNodeId)
                ? state.editingNodeId
                : null

            writeCachedCanvasDoc(normalized)
            set({
              undoStack: pushUndoSnapshot(state.undoStack, state.doc),
              redoStack: [],
              doc: normalized,
              selectedIds: nextSelected,
              editingNodeId: nextEditing,
              pendingViewportCommand:
                payload.viewportCommand ?? normalized.lastViewportCommand ?? null,
              lastAgentSyncAt: new Date().toISOString(),
            })
          } catch {
            // ignore transient fetch errors on SSE wakeup
          }
        })()
      } catch {
        // ignore malformed SSE frames
      }
    }

    es.addEventListener('canvas-update', onCanvasUpdate)
    return () => {
      disposed = true
      es?.removeEventListener('canvas-update', onCanvasUpdate)
      es?.close()
    }
  },

  applyExternalAgentDocument: (incoming) => {
    const migrated = migrateToCanvasDocumentV2(incoming) ?? incoming
    const normalized = normalizeCanvasDoc(migrated)
    const state = get()
    const activePage = getActiveCanvasPage(normalized)
    const validIds = new Set(flattenPageScene(activePage).map((e) => e.node.id))
    const adoptedSelection =
      Array.isArray(activePage.selection) && activePage.selection.length > 0
        ? activePage.selection.filter((id) => validIds.has(id))
        : null
    const nextSelected =
      adoptedSelection ?? state.selectedIds.filter((id) => validIds.has(id))
    const nextEditing =
      state.editingNodeId && nextSelected.includes(state.editingNodeId)
        ? state.editingNodeId
        : null

    writeCachedCanvasDoc(normalized)
    set({
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      doc: normalized,
      selectedIds: nextSelected,
      editingNodeId: nextEditing,
      pendingViewportCommand: incoming.lastViewportCommand ?? normalized.lastViewportCommand ?? null,
      lastAgentSyncAt: incoming.updatedAt || normalized.updatedAt,
    })
  },

  consumeViewportCommand: () => set({ pendingViewportCommand: null }),

  undo: () => {
    const state = get()
    if (state.undoStack.length === 0) return
    const snapshot = state.undoStack[state.undoStack.length - 1]!
    const nextUndo = state.undoStack.slice(0, -1)
    const nextRedo = pushUndoSnapshot(state.redoStack, state.doc)
    const restoredDoc = normalizeCanvasDoc({
      ...snapshot,
      revision: state.doc.revision + 1,
      updatedAt: new Date().toISOString(),
    })
    const activePage = getActiveCanvasPage(restoredDoc)
    const validIds = new Set(flattenPageScene(activePage).map((e) => e.node.id))
    const nextSelected = state.selectedIds.filter((id) => validIds.has(id))
    set({
      doc: restoredDoc,
      undoStack: nextUndo,
      redoStack: nextRedo,
      selectedIds: nextSelected,
      editingNodeId:
        state.editingNodeId && nextSelected.includes(state.editingNodeId)
          ? state.editingNodeId
          : null,
    })
    schedulePersistDoc(restoredDoc)
  },

  redo: () => {
    const state = get()
    if (state.redoStack.length === 0) return
    const snapshot = state.redoStack[state.redoStack.length - 1]!
    const nextRedo = state.redoStack.slice(0, -1)
    const nextUndo = pushUndoSnapshot(state.undoStack, state.doc)
    const restoredDoc = normalizeCanvasDoc({
      ...snapshot,
      revision: state.doc.revision + 1,
      updatedAt: new Date().toISOString(),
    })
    const activePage = getActiveCanvasPage(restoredDoc)
    const validIds = new Set(flattenPageScene(activePage).map((e) => e.node.id))
    const nextSelected = state.selectedIds.filter((id) => validIds.has(id))
    set({
      doc: restoredDoc,
      undoStack: nextUndo,
      redoStack: nextRedo,
      selectedIds: nextSelected,
      editingNodeId:
        state.editingNodeId && nextSelected.includes(state.editingNodeId)
          ? state.editingNodeId
          : null,
    })
    schedulePersistDoc(restoredDoc)
  },

  setActivePage: (pageId) => {
    const state = get()
    if (!state.doc.children.some((p) => p.id === pageId)) return
    if (state.doc.activePageId === pageId) return
    const nextDoc: CanvasDocumentV2 = {
      ...state.doc,
      revision: state.doc.revision + 1,
      activePageId: pageId,
      updatedAt: new Date().toISOString(),
    }
    set({ doc: nextDoc, selectedIds: [], editingNodeId: null })
    schedulePersistDoc(nextDoc)
  },

  addPage: (name) => {
    const state = get()
    const nextIndex = state.doc.children.length + 1
    const newPage: CanvasPageNode = {
      id: makeCanvasId('page'),
      type: 'CANVAS',
      name: name?.trim() || `Desk ${nextIndex}`,
      viewport: { x: 0, y: 0, zoom: 0.85 },
      selection: [],
      children: [],
    }
    const nextDoc: CanvasDocumentV2 = {
      ...state.doc,
      revision: state.doc.revision + 1,
      activePageId: newPage.id,
      children: [...state.doc.children, newPage],
      updatedAt: new Date().toISOString(),
    }
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
  },

  renamePage: (pageId, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const state = get()
    const existing = state.doc.children.find((p) => p.id === pageId)
    if (!existing || existing.name === trimmed) return
    const nextDoc: CanvasDocumentV2 = {
      ...state.doc,
      revision: state.doc.revision + 1,
      children: state.doc.children.map((p) => (p.id === pageId ? { ...p, name: trimmed } : p)),
      updatedAt: new Date().toISOString(),
    }
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
    })
    schedulePersistDoc(nextDoc)
  },

  deletePage: (pageId) => {
    const state = get()
    if (state.doc.children.length <= 1) return
    const remaining = state.doc.children.filter((p) => p.id !== pageId)
    if (remaining.length === state.doc.children.length) return
    const nextActiveId =
      state.doc.activePageId === pageId ? remaining[0]!.id : state.doc.activePageId
    const nextDoc: CanvasDocumentV2 = {
      ...state.doc,
      revision: state.doc.revision + 1,
      activePageId: nextActiveId,
      children: remaining,
      updatedAt: new Date().toISOString(),
    }
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      ...(state.doc.activePageId === pageId ? { selectedIds: [], editingNodeId: null } : {}),
    })
    schedulePersistDoc(nextDoc)
  },

  setViewport: (viewport) => {
    const nextZoom = clampZoom(viewport.zoom)
    const nextX = Number.isFinite(viewport.x) ? viewport.x : 0
    const nextY = Number.isFinite(viewport.y) ? viewport.y : 0
    const prevDoc = get().doc
    const nextDoc = updateActivePageViewport(prevDoc, {
      x: nextX,
      y: nextY,
      zoom: nextZoom,
    })
    if (nextDoc === prevDoc) return
    set({ doc: nextDoc })
    schedulePersistViewport(nextDoc)
  },

  panBy: (dx, dy) => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return
    const prevDoc = get().doc
    const page = getActiveCanvasPage(prevDoc)
    const nextDoc = updateActivePageViewport(prevDoc, {
      x: page.viewport.x + dx,
      y: page.viewport.y + dy,
      zoom: page.viewport.zoom,
    })
    if (nextDoc === prevDoc) return
    set({ doc: nextDoc })
    schedulePersistViewport(nextDoc)
  },

  zoomAtPoint: (nextZoom, clientX, clientY, stageRect) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const prevVp = page.viewport
    const clampedZoom = clampZoom(nextZoom)
    const sx = clientX - stageRect.left
    const sy = clientY - stageRect.top
    const worldX = (sx - prevVp.x) / (prevVp.zoom || 1)
    const worldY = (sy - prevVp.y) / (prevVp.zoom || 1)
    const nextX = sx - worldX * clampedZoom
    const nextY = sy - worldY * clampedZoom
    const nextDoc = updateActivePageViewport(state.doc, {
      x: nextX,
      y: nextY,
      zoom: clampedZoom,
    })
    if (nextDoc === state.doc) return
    set({ doc: nextDoc })
    schedulePersistViewport(nextDoc)
  },

  fitAll: (stageSize) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const target = computeFitAllViewport(page, stageSize)
    const nextDoc = updateActivePageViewport(state.doc, target)
    if (nextDoc === state.doc) return
    set({ doc: nextDoc })
    schedulePersistViewport(nextDoc)
  },

  fitNodes: (nodeIds, stageSize) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const target = computeFitNodesViewport(page, nodeIds, stageSize)
    const nextDoc = updateActivePageViewport(state.doc, target)
    if (nextDoc === state.doc) return
    set({ doc: nextDoc })
    schedulePersistViewport(nextDoc)
  },

  setActiveTool: (tool) => set({ activeTool: tool }),

  togglePanels: () =>
    set((state) => {
      const collapse = state.leftPanelOpen || state.rightPanelOpen
      return {
        leftPanelOpen: !collapse,
        rightPanelOpen: !collapse,
      }
    }),

  setLeftPanelOpen: (open) => set({ leftPanelOpen: open }),

  setRightPanelOpen: (open) => set({ rightPanelOpen: open }),

  selectNode: (id, additive = false) =>
    set((state) => {
      if (additive) {
        const exists = state.selectedIds.includes(id)
        const nextIds = exists
          ? state.selectedIds.filter((item) => item !== id)
          : [...state.selectedIds, id]
        return {
          selectedIds: nextIds,
          editingNodeId:
            state.editingNodeId && nextIds.includes(state.editingNodeId)
              ? state.editingNodeId
              : null,
        }
      }
      return {
        selectedIds: [id],
        editingNodeId: state.editingNodeId === id ? id : null,
      }
    }),

  setSelectedIds: (ids) =>
    set((state) => {
      const unique = [...new Set(ids)]
      return {
        selectedIds: unique,
        editingNodeId:
          state.editingNodeId && unique.includes(state.editingNodeId)
            ? state.editingNodeId
            : null,
      }
    }),

  clearSelection: () => set({ selectedIds: [], editingNodeId: null }),

  setEditingNode: (id) =>
    set((state) => ({
      editingNodeId: id,
      ...(id && !state.selectedIds.includes(id) ? { selectedIds: [id] } : {}),
    })),

  moveNodes: (ids, worldDx, worldDy, snap = false) => {
    if (ids.length === 0) return
    if (!Number.isFinite(worldDx) || !Number.isFinite(worldDy)) return

    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const index = buildHierarchyIndex(page)
    const requestedSet = new Set(ids)

    const effectiveIds: string[] = []
    for (const id of ids) {
      const entry = index.get(id)
      if (!entry || entry.node.type === 'CONNECTOR') continue
      if (hasSelectedAncestor(id, requestedSet, index)) continue
      if (entry.parentNode?.type === 'FRAME' && entry.parentNode.layoutMode !== 'NONE') {
        continue
      }
      if (!effectiveIds.includes(id)) {
        effectiveIds.push(id)
      }
    }

    if (effectiveIds.length === 0) return

    const anchorNode = index.get(effectiveIds[0]!)!.node
    const appliedDx = snap
      ? snapToGrid(anchorNode.x + worldDx) - anchorNode.x
      : worldDx
    const appliedDy = snap
      ? snapToGrid(anchorNode.y + worldDy) - anchorNode.y
      : worldDy

    if (appliedDx === 0 && appliedDy === 0) return

    const moveSet = new Set(effectiveIds)
    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: mapSceneTree(p.children, (n) =>
        moveSet.has(n.id)
          ? {
              ...n,
              x: n.x + appliedDx,
              y: n.y + appliedDy,
            }
          : n,
      ),
    }))

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
    })
    schedulePersistDoc(nextDoc)
  },

  resizeNode: (id, nextBox, snap = false) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const found = findSceneNodeInList(page.children, id)
    if (!found) return
    const target = found.node

    const { minW, minH } = minDimensionsForSceneNode(target)
    const rawX =
      typeof nextBox.x === 'number' && Number.isFinite(nextBox.x) ? nextBox.x : target.x
    const rawY =
      typeof nextBox.y === 'number' && Number.isFinite(nextBox.y) ? nextBox.y : target.y
    const explicitW = nextBox.width ?? nextBox.w
    const explicitH = nextBox.height ?? nextBox.h
    const rawW =
      typeof explicitW === 'number' && Number.isFinite(explicitW)
        ? explicitW
        : target.width
    const rawH =
      typeof explicitH === 'number' && Number.isFinite(explicitH)
        ? explicitH
        : target.height

    const x = snap ? snapToGrid(rawX) : rawX
    const y = snap ? snapToGrid(rawY) : rawY
    const width = Math.max(minW, snap ? snapToGrid(rawW) : rawW)
    const height = Math.max(minH, snap ? snapToGrid(rawH) : rawH)

    if (
      x === target.x
      && y === target.y
      && width === target.width
      && height === target.height
    ) {
      return
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: mapSceneTree(p.children, (n) =>
        n.id === id ? { ...n, x, y, width, height } : n,
      ),
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
    })
    schedulePersistDoc(nextDoc)
  },

  updateNode: (id, patch) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const found = findSceneNodeInList(page.children, id)
    if (!found) return

    const ephemeralDraftOnly = isEphemeralDraftOnlyPatch(found.node, patch)
    const nextDoc = commitActivePageUpdate(
      state.doc,
      (p) => ({
        ...p,
        children: mapSceneTree(p.children, (n) =>
          n.id === id ? applyPatchToSceneNode(n, patch) : n,
        ),
      }),
      !ephemeralDraftOnly,
    )

    if (ephemeralDraftOnly) {
      set({ doc: nextDoc })
      schedulePersistDoc(nextDoc, true)
      return
    }

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
    })
    schedulePersistDoc(nextDoc, false)
  },

  updateInstanceProps: (id, propsPatch) => {
    get().updateNode(id, { componentProperties: propsPatch })
  },

  addKlineFrame: (asset, atWorld, parentId = null) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const symbol = asset.symbol.trim()
    const barId = inferCanvasBarId(asset.assetClass, symbol, asset.barId)
    const tag = asset.tag || inferCanvasAssetTag(asset.assetClass, symbol, barId)
    const width = 460
    const height = 280
    const id = makeCanvasId('kline')

    const index = parentId ? buildHierarchyIndex(page) : null
    const parentEntry = parentId && index ? index.get(parentId) : undefined
    const validParent =
      parentEntry && isContainerSceneNode(parentEntry.node) ? parentEntry : null

    const pos = validParent
      ? atWorld && Number.isFinite(atWorld.x) && Number.isFinite(atWorld.y)
        ? {
            x: snapToGrid(atWorld.x - validParent.worldX),
            y: snapToGrid(atWorld.y - validParent.worldY),
          }
        : { x: 20, y: 50 }
      : findOpenPlacement(page, width, height, atWorld)

    const node: KlineInstanceNode = {
      id,
      type: 'INSTANCE',
      name: `${symbol} K-Line`,
      x: pos.x,
      y: pos.y,
      width,
      height,
      componentKey: 'market.kline',
      componentProperties: {
        symbol,
        name: asset.name?.trim() || symbol,
        assetClass: asset.assetClass,
        ...(barId ? { barId } : {}),
        tag,
        interval: '1d',
        showMa20: true,
        channel: 'none',
      },
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: validParent
        ? mapSceneTree(p.children, (n) =>
            n.id === validParent.node.id && isContainerSceneNode(n)
              ? { ...n, children: [...n.children, node] }
              : n,
          )
        : [...p.children, node],
    }))

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  addWidget: (kind, atWorld) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const normalizedKind =
      kind === 'widget-scanner'
        ? 'market.scanner'
        : kind === 'widget-heatmap'
          ? 'market.heatmap'
          : kind === 'widget-wire'
            ? 'market.wire'
            : kind

    const id = makeCanvasId(normalizedKind.replace('.', '-'))
    let node: CanvasInstanceSceneNode

    if (normalizedKind === 'market.scanner') {
      const width = 360
      const height = 420
      const pos = findOpenPlacement(page, width, height, atWorld)
      node = {
        id,
        type: 'INSTANCE',
        name: 'Live Movers Scanner',
        x: pos.x,
        y: pos.y,
        width,
        height,
        componentKey: 'market.scanner',
        componentProperties: {
          preset: 'gainers',
          channel: 'emerald',
        },
      }
    } else if (normalizedKind === 'market.heatmap') {
      const width = 420
      const height = 380
      const pos = findOpenPlacement(page, width, height, atWorld)
      node = {
        id,
        type: 'INSTANCE',
        name: 'Sector & Asset Heatmap',
        x: pos.x,
        y: pos.y,
        width,
        height,
        componentKey: 'market.heatmap',
        componentProperties: {
          lens: 'sectors',
          channel: 'none',
        },
      }
    } else {
      const width = 360
      const height = 400
      const pos = findOpenPlacement(page, width, height, atWorld)
      node = {
        id,
        type: 'INSTANCE',
        name: 'Market News Wire',
        x: pos.x,
        y: pos.y,
        width,
        height,
        componentKey: 'market.wire',
        componentProperties: {
          onlyImportant: false,
          channel: 'none',
        },
      }
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: [...p.children, node],
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  addSection: (atWorld) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const width = 640
    const height = 420
    const pos = findOpenPlacement(page, width, height, atWorld)
    const id = makeCanvasId('section')
    const section: CanvasSectionSceneNode = {
      id,
      type: 'SECTION',
      name: 'Workspace Section',
      x: pos.x,
      y: pos.y,
      width,
      height,
      accent: 'slate',
      children: [],
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: [section, ...p.children],
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  addFrame: (options, atWorld) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const layoutMode = options?.layoutMode ?? 'HORIZONTAL'
    const layoutWrap =
      options?.layoutWrap ?? (layoutMode === 'HORIZONTAL' ? 'WRAP' : 'NO_WRAP')
    const width = 520
    const height = 340
    const pos = findOpenPlacement(page, width, height, atWorld)
    const id = makeCanvasId('frame')

    const frame: CanvasFrameSceneNode = {
      id,
      type: 'FRAME',
      name:
        options?.name?.trim()
        || (layoutMode === 'NONE' ? 'Canvas Frame' : 'Auto-Layout Frame'),
      x: pos.x,
      y: pos.y,
      width,
      height,
      layoutMode,
      layoutWrap,
      itemSpacing: 20,
      counterAxisSpacing: 20,
      paddingTop: 44,
      paddingRight: 20,
      paddingBottom: 20,
      paddingLeft: 20,
      primaryAxisSizingMode:
        layoutMode === 'NONE' || layoutWrap === 'WRAP' ? 'FIXED' : 'AUTO',
      counterAxisSizingMode: layoutMode === 'NONE' ? 'FIXED' : 'AUTO',
      accent: 'emerald',
      children: [],
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: [...p.children, frame],
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  addNote: (atWorld) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const width = 340
    const height = 220
    const pos = findOpenPlacement(page, width, height, atWorld)
    const id = makeCanvasId('sticky')
    const note: CanvasStickySceneNode = {
      id,
      type: 'STICKY',
      name: 'Trade Thesis',
      x: pos.x,
      y: pos.y,
      width,
      height,
      text: {
        characters: '- Catalyst & regime context\n- Entry trigger & invalidation level',
      },
      tone: 'amber',
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: [...p.children, note],
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  addText: (characters, atWorld) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const textValue = characters !== undefined ? characters : 'Section Heading'
    const width = 320
    const height = 56
    const pos = findOpenPlacement(page, width, height, atWorld)
    const id = makeCanvasId('text')
    const textNode: CanvasTextSceneNode = {
      id,
      type: 'TEXT',
      name: textValue.trim().slice(0, 32) || 'Canvas Text',
      x: pos.x,
      y: pos.y,
      width,
      height,
      characters: textValue,
      fontSize: 24,
      fontWeight: 'semibold',
      textAlignHorizontal: 'LEFT',
      tone: 'foreground',
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: [...p.children, textNode],
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  addConnector: (start, end, label) => {
    const state = get()
    const id = makeCanvasId('connector')
    const connector: CanvasConnectorSceneNode = {
      id,
      type: 'CONNECTOR',
      name: label?.trim() || 'Connector',
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      connectorStart: start,
      connectorEnd: end,
      connectorLineType: 'CURVED',
      text: {
        characters: label ?? '',
      },
      strokeColor: 'emerald',
      strokeWeight: 2,
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: [...p.children, connector],
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  deleteNodes: (ids) => {
    const state = get()
    const targets = ids ?? state.selectedIds
    if (targets.length === 0) return
    const page = getActiveCanvasPage(state.doc)
    const expandedRemoveSet = collectExpandedRemoveIds(page.children, new Set(targets))

    const existingIds = new Set(flattenPageScene(page).map((e) => e.node.id))
    const actuallyRemoves = [...expandedRemoveSet].some((id) => existingIds.has(id))
    if (!actuallyRemoves) return

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: removeSceneNodesById(p.children, expandedRemoveSet),
    }))
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: state.selectedIds.filter((id) => !expandedRemoveSet.has(id)),
      editingNodeId:
        state.editingNodeId && expandedRemoveSet.has(state.editingNodeId)
          ? null
          : state.editingNodeId,
    })
    schedulePersistDoc(nextDoc)
  },

  alignSelected: (mode) => {
    const state = get()
    if (state.selectedIds.length < 2) return
    const page = getActiveCanvasPage(state.doc)
    const index = buildHierarchyIndex(page)
    const selectedSet = new Set(state.selectedIds)

    const eligible = flattenPageScene(page).filter(
      (e) =>
        selectedSet.has(e.node.id)
        && e.node.type !== 'CONNECTOR'
        && !e.autoLayoutChild
        && !hasSelectedAncestor(e.node.id, selectedSet, index),
    )
    const nonSectionTargets = eligible.filter((e) => e.node.type !== 'SECTION')
    const targets = nonSectionTargets.length >= 2 ? nonSectionTargets : eligible
    if (targets.length < 2) return

    const sorted = [...targets].sort((a, b) =>
      mode === 'row'
        ? a.worldX - b.worldX || a.worldY - b.worldY
        : a.worldY - b.worldY || a.worldX - b.worldX,
    )
    const anchorWorldX = snapToGrid(Math.min(...sorted.map((e) => e.worldX)))
    const anchorWorldY = snapToGrid(Math.min(...sorted.map((e) => e.worldY)))
    const gap = CANVAS_GRID_SIZE
    const worldPositions = new Map<string, { worldX: number; worldY: number }>()

    if (mode === 'row') {
      let cursorX = anchorWorldX
      for (const e of sorted) {
        worldPositions.set(e.node.id, { worldX: cursorX, worldY: anchorWorldY })
        cursorX = snapToGrid(cursorX + e.width + gap)
      }
    } else {
      const cols = Math.max(2, Math.ceil(Math.sqrt(sorted.length)))
      let cursorY = anchorWorldY
      for (let i = 0; i < sorted.length; i += cols) {
        const row = sorted.slice(i, i + cols)
        let cursorX = anchorWorldX
        let rowMaxH = 0
        for (const e of row) {
          worldPositions.set(e.node.id, { worldX: cursorX, worldY: cursorY })
          cursorX = snapToGrid(cursorX + e.width + gap)
          if (e.height > rowMaxH) rowMaxH = e.height
        }
        cursorY = snapToGrid(cursorY + rowMaxH + gap)
      }
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: mapSceneTree(p.children, (n, parentId) => {
        const nextWorld = worldPositions.get(n.id)
        if (!nextWorld) return n
        const parentWorld = parentId ? index.get(parentId) : null
        const offsetX = parentWorld?.worldX ?? 0
        const offsetY = parentWorld?.worldY ?? 0
        return {
          ...n,
          x: nextWorld.worldX - offsetX,
          y: nextWorld.worldY - offsetY,
        }
      }),
    }))

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
    })
    schedulePersistDoc(nextDoc)
  },

  wrapSelectedInSection: () => {
    const state = get()
    if (state.selectedIds.length === 0) return null
    const page = getActiveCanvasPage(state.doc)
    const index = buildHierarchyIndex(page)
    const selectedSet = new Set(state.selectedIds)

    const targets: FlattenedSceneEntry[] = flattenPageScene(page).filter(
      (e) =>
        selectedSet.has(e.node.id)
        && e.node.type !== 'CONNECTOR'
        && e.node.type !== 'SECTION'
        && !hasSelectedAncestor(e.node.id, selectedSet, index),
    )
    if (targets.length === 0) return null

    const targetIdSet = new Set(targets.map((t) => t.node.id))
    let minWorldX = Infinity
    let minWorldY = Infinity
    let maxWorldX = -Infinity
    let maxWorldY = -Infinity
    for (const t of targets) {
      if (t.worldX < minWorldX) minWorldX = t.worldX
      if (t.worldY < minWorldY) minWorldY = t.worldY
      if (t.worldX + t.width > maxWorldX) maxWorldX = t.worldX + t.width
      if (t.worldY + t.height > maxWorldY) maxWorldY = t.worldY + t.height
    }

    const secWorldX = snapToGrid(minWorldX - 20)
    const secWorldY = snapToGrid(minWorldY - 50)
    const secWidth = Math.max(320, snapToGrid(maxWorldX - secWorldX + 20))
    const secHeight = Math.max(240, snapToGrid(maxWorldY - secWorldY + 20))
    const id = makeCanvasId('section')

    const reparentedChildren: SceneNode[] = targets.map((t) => ({
      ...t.node,
      x: t.worldX - secWorldX,
      y: t.worldY - secWorldY,
    }))

    const section: CanvasSectionSceneNode = {
      id,
      type: 'SECTION',
      name: 'Focus Group',
      x: secWorldX,
      y: secWorldY,
      width: secWidth,
      height: secHeight,
      accent: 'blue',
      children: reparentedChildren,
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => {
      const stripped = detachSceneNodesPreservingConnectors(p.children, targetIdSet)
      return {
        ...p,
        children: [section, ...stripped],
      }
    })

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  wrapSelectedInAutoLayout: (mode = 'HORIZONTAL', wrap = true) => {
    const state = get()
    if (state.selectedIds.length === 0) return null
    const page = getActiveCanvasPage(state.doc)
    const index = buildHierarchyIndex(page)
    const selectedSet = new Set(state.selectedIds)

    const targets: FlattenedSceneEntry[] = flattenPageScene(page).filter(
      (e) =>
        selectedSet.has(e.node.id)
        && e.node.type !== 'CONNECTOR'
        && !hasSelectedAncestor(e.node.id, selectedSet, index),
    )
    if (targets.length === 0) return null

    const sorted = [...targets].sort((a, b) => {
      if (mode === 'VERTICAL') {
        return a.worldY - b.worldY || a.worldX - b.worldX
      }
      if (wrap) {
        const rowA = Math.round(a.worldY / 100)
        const rowB = Math.round(b.worldY / 100)
        return rowA - rowB || a.worldX - b.worldX
      }
      return a.worldX - b.worldX || a.worldY - b.worldY
    })

    let minWorldX = Infinity
    let minWorldY = Infinity
    let maxWorldX = -Infinity
    let maxWorldY = -Infinity
    for (const t of sorted) {
      if (t.worldX < minWorldX) minWorldX = t.worldX
      if (t.worldY < minWorldY) minWorldY = t.worldY
      if (t.worldX + t.width > maxWorldX) maxWorldX = t.worldX + t.width
      if (t.worldY + t.height > maxWorldY) maxWorldY = t.worldY + t.height
    }

    const firstParentId = sorted[0]!.parentId
    const sharedSectionEntry =
      firstParentId
      && sorted.every((t) => t.parentId === firstParentId)
      && index.get(firstParentId)?.node.type === 'SECTION'
        ? index.get(firstParentId)!
        : null

    const parentWorldX = sharedSectionEntry?.worldX ?? 0
    const parentWorldY = sharedSectionEntry?.worldY ?? 0
    const frameX = snapToGrid(minWorldX - parentWorldX)
    const frameY = snapToGrid(minWorldY - parentWorldY)

    const padL = 20
    const padR = 20
    const padT = 44
    const padB = 20
    const gap = 20
    const bboxW = maxWorldX - minWorldX
    const bboxH = maxWorldY - minWorldY

    let initialWidth = Math.max(320, snapToGrid(bboxW + padL + padR))
    let initialHeight = Math.max(220, snapToGrid(bboxH + padT + padB))

    if (mode === 'HORIZONTAL' && wrap && sorted.length >= 2) {
      const cols = Math.min(sorted.length, sorted.length >= 6 ? 3 : 2)
      const widestSorted = [...sorted].map((t) => t.width).sort((a, b) => b - a)
      const multiColWidth =
        widestSorted.slice(0, cols).reduce((acc, w) => acc + w, 0)
        + (cols - 1) * gap
        + padL
        + padR
      initialWidth = Math.max(initialWidth, snapToGrid(multiColWidth))
    }

    const id = makeCanvasId('frame')
    const layoutWrap = wrap ? 'WRAP' : 'NO_WRAP'
    const reparentedChildren: SceneNode[] = sorted.map((t) => ({
      ...t.node,
      x: 0,
      y: 0,
    }))

    const frame: CanvasFrameSceneNode = {
      id,
      type: 'FRAME',
      name: 'Auto-Layout Frame',
      x: frameX,
      y: frameY,
      width: initialWidth,
      height: initialHeight,
      layoutMode: mode,
      layoutWrap,
      itemSpacing: gap,
      counterAxisSpacing: gap,
      paddingTop: padT,
      paddingRight: padR,
      paddingBottom: padB,
      paddingLeft: padL,
      primaryAxisSizingMode: wrap ? 'FIXED' : 'AUTO',
      counterAxisSizingMode: 'AUTO',
      accent: 'emerald',
      children: reparentedChildren,
    }

    const targetIdSet = new Set(sorted.map((t) => t.node.id))
    const nextDoc = commitActivePageUpdate(state.doc, (p) => {
      const stripped = detachSceneNodesPreservingConnectors(p.children, targetIdSet)
      if (sharedSectionEntry) {
        return {
          ...p,
          children: mapSceneTree(stripped, (n) =>
            n.id === sharedSectionEntry.node.id && n.type === 'SECTION'
              ? { ...n, children: [...n.children, frame] }
              : n,
          ),
        }
      }
      return {
        ...p,
        children: [...stripped, frame],
      }
    })

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [id],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
    return id
  },

  ungroupContainer: (id) => {
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const found = findSceneNodeInList(page.children, id)
    if (!found || !isContainerSceneNode(found.node)) return

    const liftedIds = found.node.children.map((c) => c.id)

    const liftInList = (nodes: readonly SceneNode[]): SceneNode[] => {
      const out: SceneNode[] = []
      for (const n of nodes) {
        if (n.id === id && isContainerSceneNode(n)) {
          for (const child of n.children) {
            out.push({
              ...child,
              x: n.x + child.x,
              y: n.y + child.y,
            })
          }
          continue
        }
        if (isContainerSceneNode(n)) {
          out.push({
            ...n,
            children: liftInList(n.children),
          })
        } else {
          out.push(n)
        }
      }
      return out
    }

    const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
      ...p,
      children: liftInList(p.children),
    }))

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: liftedIds,
      editingNodeId: state.editingNodeId === id ? null : state.editingNodeId,
    })
    schedulePersistDoc(nextDoc)
  },

  autoArrangeActivePage: () => {
    const state = get()
    const rawPage = getActiveCanvasPage(state.doc)
    if (rawPage.children.length === 0) return

    const page = applyAutoLayoutToPage(rawPage)
    const gap = CANVAS_GRID_SIZE

    // Ensure Sections fit their nested Auto-Layout Frames / children cleanly
    const normalizedRoot = page.children.map((node) => {
      if (node.type !== 'SECTION' || node.children.length === 0) return node
      let maxChildRight = 0
      let maxChildBottom = 0
      for (const child of node.children) {
        if (child.type === 'CONNECTOR') continue
        maxChildRight = Math.max(maxChildRight, child.x + child.width)
        maxChildBottom = Math.max(maxChildBottom, child.y + child.height)
      }
      return {
        ...node,
        width: Math.max(node.width, snapToGrid(maxChildRight + 20)),
        height: Math.max(node.height, snapToGrid(maxChildBottom + 20)),
      }
    })

    const primaryContainers = normalizedRoot.filter(
      (n): n is ContainerSceneNode => n.type === 'SECTION' || n.type === 'FRAME',
    )
    const looseKlines = normalizedRoot.filter(isKlineInstanceNode)
    const sideNodes = normalizedRoot.filter(
      (n) =>
        n.type !== 'SECTION'
        && n.type !== 'FRAME'
        && n.type !== 'CONNECTOR'
        && !isKlineInstanceNode(n),
    )

    const updatedPositions = new Map<string, { x: number; y: number; width?: number; height?: number }>()
    let cursorY = 40
    let maxPrimaryRight = 40

    for (const container of primaryContainers) {
      updatedPositions.set(container.id, {
        x: 40,
        y: cursorY,
        width: container.width,
        height: container.height,
      })
      maxPrimaryRight = Math.max(maxPrimaryRight, 40 + container.width)
      cursorY = snapToGrid(cursorY + container.height + gap * 2)
    }

    if (looseKlines.length > 0) {
      const cols = looseKlines.length >= 6 ? 3 : 2
      for (let i = 0; i < looseKlines.length; i += cols) {
        const row = looseKlines.slice(i, i + cols)
        let cursorX = 40
        let rowH = 0
        for (const k of row) {
          updatedPositions.set(k.id, { x: cursorX, y: cursorY })
          maxPrimaryRight = Math.max(maxPrimaryRight, cursorX + k.width)
          rowH = Math.max(rowH, k.height)
          cursorX = snapToGrid(cursorX + k.width + gap)
        }
        cursorY = snapToGrid(cursorY + rowH + gap)
      }
    }

    const rightColumnX =
      primaryContainers.length > 0 || looseKlines.length > 0
        ? snapToGrid(maxPrimaryRight + gap * 2)
        : 40
    let sideCursorY = 40
    for (const side of sideNodes) {
      updatedPositions.set(side.id, { x: rightColumnX, y: sideCursorY })
      sideCursorY = snapToGrid(sideCursorY + side.height + gap * 2)
    }

    const nextDoc = commitActivePageUpdate(state.doc, () => ({
      ...page,
      children: normalizedRoot.map((n) => {
        const patch = updatedPositions.get(n.id)
        return patch
          ? {
              ...n,
              x: patch.x,
              y: patch.y,
              ...(patch.width != null ? { width: patch.width } : {}),
              ...(patch.height != null ? { height: patch.height } : {}),
            }
          : n
      }),
    }))

    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
    })
    schedulePersistDoc(nextDoc)
  },

  resetStarterDesk: () => {
    const state = get()
    const starter = createStarterCanvasDocumentV2(getWatchlistStarterSeeds())
    const nextDoc: CanvasDocumentV2 = {
      ...starter,
      revision: state.doc.revision + 1,
    }
    set({
      doc: nextDoc,
      undoStack: pushUndoSnapshot(state.undoStack, state.doc),
      redoStack: [],
      selectedIds: [],
      editingNodeId: null,
    })
    schedulePersistDoc(nextDoc)
  },

  broadcastChannelAsset: (channel, asset) => {
    if (channel === 'none') return 0
    const state = get()
    const page = getActiveCanvasPage(state.doc)
    const symbol = asset.symbol.trim()
    const barId = inferCanvasBarId(asset.assetClass, symbol, asset.barId)
    const tag = asset.tag || inferCanvasAssetTag(asset.assetClass, symbol, barId)

    let updatedCount = 0
    const nextChildren = mapSceneTree(page.children, (node) => {
      if (!isKlineInstanceNode(node) || node.componentProperties.channel !== channel) {
        return node
      }
      updatedCount += 1
      return {
        ...node,
        name: `${symbol} K-Line`,
        componentProperties: {
          ...node.componentProperties,
          symbol,
          name: asset.name?.trim() || symbol,
          assetClass: asset.assetClass,
          ...(barId ? { barId } : { barId: undefined }),
          tag,
          draftOrderPrice: null,
          draftOrderSide: null,
        },
      }
    })

    if (updatedCount > 0) {
      const nextDoc = commitActivePageUpdate(state.doc, (p) => ({
        ...p,
        children: nextChildren,
      }))
      set({
        doc: nextDoc,
        undoStack: pushUndoSnapshot(state.undoStack, state.doc),
        redoStack: [],
      })
      schedulePersistDoc(nextDoc)
    }

    return updatedCount
  },

  setTradingOverlays: (positions, orders) => {
    set({
      positionsBySymbol: normalizeSymbolOverlayMap(positions),
      ordersBySymbol: normalizeSymbolOverlayMap(orders),
    })
  },
}))

export function setCanvasFixtureSeed(seed: CanvasFixtureSeed | null): () => void {
  activeCanvasFixtureSeed = seed
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }

  const mergedBars = seed?.barsBySymbol ?? seed?.boardsSeed?.barsBySymbol
  const cleanupBoards = setMarketBoardsFixtureSeed(
    seed?.boardsSeed
      ? {
          ...seed.boardsSeed,
          ...(mergedBars ? { barsBySymbol: mergedBars } : {}),
        }
      : mergedBars
        ? { barsBySymbol: mergedBars }
        : null,
  )
  const cleanupOverview = setOverviewFixtureSeed(
    mergedBars ? { barsBySymbol: mergedBars } : null,
  )

  if (seed) {
    const resolvedDoc = seed.doc
      ? extractCanvasDocument(seed.doc) ?? createStarterCanvasDocumentV2()
      : createStarterCanvasDocumentV2()
    useTradingCanvasStore.setState({
      doc: resolvedDoc,
      selectedIds: seed.selectedIds ? [...seed.selectedIds] : [],
      editingNodeId: seed.editingNodeId ?? null,
      leftPanelOpen: seed.leftPanelOpen ?? true,
      rightPanelOpen: seed.rightPanelOpen ?? true,
      positionsBySymbol: normalizeSymbolOverlayMap(seed.positionsBySymbol),
      ordersBySymbol: normalizeSymbolOverlayMap(seed.ordersBySymbol),
      undoStack: [],
      redoStack: [],
      pendingViewportCommand: null,
      lastAgentSyncAt: null,
      hydrated: true,
    })
  } else {
    useTradingCanvasStore.setState({
      doc: createStarterCanvasDocumentV2(getWatchlistStarterSeeds()),
      selectedIds: [],
      editingNodeId: null,
      activeTool: 'select',
      leftPanelOpen: true,
      rightPanelOpen: true,
      positionsBySymbol: {},
      ordersBySymbol: {},
      undoStack: [],
      redoStack: [],
      pendingViewportCommand: null,
      lastAgentSyncAt: null,
      hydrated: false,
    })
  }

  return () => {
    cleanupOverview()
    cleanupBoards()
    if (activeCanvasFixtureSeed === seed) {
      activeCanvasFixtureSeed = null
      useTradingCanvasStore.setState({
        doc: createStarterCanvasDocumentV2(getWatchlistStarterSeeds()),
        selectedIds: [],
        editingNodeId: null,
        activeTool: 'select',
        leftPanelOpen: true,
        rightPanelOpen: true,
        positionsBySymbol: {},
        ordersBySymbol: {},
        undoStack: [],
        redoStack: [],
        pendingViewportCommand: null,
        lastAgentSyncAt: null,
        hydrated: false,
      })
    }
  }
}
