/**
 * Isolated `node:vm` Figma Design + FigJam + OpenAlice Market Component Library
 * Plugin API Runtime (`figma.*`) backed directly by `CanvasDocumentV2`.
 *
 * Security invariants:
 * - Runs inside a fresh `vm.createContext` with `codeGeneration: { strings: false, wasm: false }`.
 * - Zero Node/Web host capabilities (`process`, `require`, `fs`, `fetch`, `Buffer`, timers, etc. are absent).
 * - Enforces synchronous V8 execution timeout + async Promise timeout (default 3000ms).
 * - Enforces `MAX_CANVAS_PAGES` (30) and `MAX_CANVAS_NODES_PER_PAGE` (500 total nested nodes/page).
 * - Resolves deterministic Auto-Layout (`applyAutoLayoutToDocument`) before returning.
 */

import vm from 'node:vm'
import {
  applyAutoLayoutToDocument,
  countPageSceneNodes,
  createStarterCanvasDocumentV2,
  getActiveCanvasPageV2,
  inferCanvasAssetTag,
  inferCanvasBarId,
  isContainerSceneNode,
  removeSceneNodesById,
  type AssetClass,
  type CanvasChannelColor,
  type CanvasConnectorSceneNode,
  type CanvasDocumentV2,
  type CanvasFrameSceneNode,
  type CanvasInstanceSceneNode,
  type CanvasNoteTone,
  type CanvasPageNode,
  type CanvasSectionAccent,
  type CanvasSectionSceneNode,
  type CanvasStickySceneNode,
  type CanvasTextSceneNode,
  type CanvasTextTone,
  type CanvasViewportCommand,
  type ConnectorEndpoint,
  type ConnectorLineType,
  type ConnectorMagnet,
  type FigmaPaint,
  type FigmaRgbColor,
  type HeatmapComponentProperties,
  type KlineComponentProperties,
  type MarketComponentKey,
  type OverviewInterval,
  type ScannerComponentProperties,
  type SceneNode,
  type WireComponentProperties,
} from './scene-graph.js'
import { MAX_CANVAS_NODES_PER_PAGE, MAX_CANVAS_PAGES } from '../../core/canvas-preferences.js'

export const DEFAULT_FIGMA_SANDBOX_TIMEOUT_MS = 3_000

export interface FigmaSandboxOptions {
  readonly timeoutMs?: number
}

export interface FigmaSandboxExecutionResult {
  readonly document: CanvasDocumentV2
  readonly returnValue: unknown
  readonly logs: string[]
  readonly notifications: string[]
  readonly viewportCommand: CanvasViewportCommand | null
}

// ==================== Component Metadata & Normalization ====================

const MARKET_COMPONENT_TITLES: Record<MarketComponentKey, string> = {
  'market.kline': 'Market K-Line Card',
  'market.scanner': 'Live Movers Scanner',
  'market.heatmap': 'Sector & Asset Heatmap',
  'market.wire': 'Market News Wire',
}

export function resolveMarketComponentKey(rawKey: string): MarketComponentKey {
  const normalized = String(rawKey ?? '')
    .trim()
    .toLowerCase()
    .replace(/\//g, '.')
  switch (normalized) {
    case 'market.kline':
    case 'kline':
    case 'chart':
      return 'market.kline'
    case 'market.scanner':
    case 'scanner':
    case 'widget-scanner':
    case 'widget.scanner':
      return 'market.scanner'
    case 'market.heatmap':
    case 'heatmap':
    case 'widget-heatmap':
    case 'widget.heatmap':
      return 'market.heatmap'
    case 'market.wire':
    case 'wire':
    case 'news':
    case 'widget-wire':
    case 'widget.wire':
      return 'market.wire'
    default:
      throw new Error(
        `Unknown market component key "${rawKey}". Expected one of: market.kline, market.scanner, market.heatmap, market.wire`,
      )
  }
}

function normalizeUnitChannel(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v > 1 ? Math.max(0, Math.min(1, v / 255)) : Math.max(0, Math.min(1, v))
}

function normalizeFigmaPaints(raw: unknown): FigmaPaint[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: FigmaPaint[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (rec.type !== 'SOLID' || !rec.color || typeof rec.color !== 'object') continue
    const col = rec.color as Record<string, unknown>
    const color: FigmaRgbColor = {
      r: normalizeUnitChannel(Number(col.r ?? 0)),
      g: normalizeUnitChannel(Number(col.g ?? 0)),
      b: normalizeUnitChannel(Number(col.b ?? 0)),
      ...(col.a !== undefined && Number.isFinite(Number(col.a))
        ? { a: normalizeUnitChannel(Number(col.a)) }
        : {}),
    }
    out.push({
      type: 'SOLID',
      color,
      ...(rec.opacity !== undefined && Number.isFinite(Number(rec.opacity))
        ? { opacity: Math.max(0, Math.min(1, Number(rec.opacity))) }
        : {}),
      ...(typeof rec.visible === 'boolean' ? { visible: rec.visible } : {}),
    })
  }
  return out
}

function classifyRgbSemantic(
  color: FigmaRgbColor,
): 'emerald' | 'blue' | 'violet' | 'amber' | 'slate' {
  const { r, g, b } = color
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max - min < 0.08) return 'slate'
  if (g >= r * 1.18 && g >= b * 1.08) return 'emerald'
  if (r > 0.32 && b > 0.42 && b > g * 1.15 && r > g * 1.05) return 'violet'
  if (b >= r * 1.15 && b >= g * 1.05) return 'blue'
  if (r >= 0.45 && r >= b * 1.25) return 'amber'
  return 'slate'
}

function rgbToSectionAccent(color: FigmaRgbColor): CanvasSectionAccent {
  return classifyRgbSemantic(color)
}

function rgbToStickyTone(color: FigmaRgbColor): CanvasNoteTone {
  const c = classifyRgbSemantic(color)
  if (c === 'violet') return 'blue'
  return c
}

function rgbToTextTone(color: FigmaRgbColor, opacity = 1): CanvasTextTone {
  const c = classifyRgbSemantic(color)
  if (c !== 'slate') return c
  const lum = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b
  if (opacity < 0.65 || (lum > 0.35 && lum < 0.68)) return 'muted'
  return 'foreground'
}

const VALID_ACCENTS = new Set<CanvasSectionAccent>(['slate', 'emerald', 'blue', 'violet', 'amber'])
const VALID_NOTE_TONES = new Set<CanvasNoteTone>(['amber', 'blue', 'emerald', 'slate'])
const VALID_TEXT_TONES = new Set<CanvasTextTone>([
  'foreground',
  'muted',
  'emerald',
  'blue',
  'amber',
  'violet',
])
const VALID_CHANNELS = new Set<CanvasChannelColor>(['none', 'emerald', 'blue', 'violet', 'amber'])
const VALID_ASSET_CLASSES = new Set<AssetClass>(['equity', 'crypto', 'currency', 'commodity'])
const VALID_INTERVALS = new Set<OverviewInterval>(['5m', '15m', '1h', '4h', '1d'])
const VALID_MAGNETS = new Set<ConnectorMagnet>(['AUTO', 'TOP', 'RIGHT', 'BOTTOM', 'LEFT'])

function inferSmartAssetClass(symbol: string, fallback: AssetClass = 'equity'): AssetClass {
  const upper = symbol.trim().toUpperCase()
  if (/-(USD|USDT|USDC)$/.test(upper)) return 'crypto'
  if (upper.endsWith('=X')) return 'currency'
  return fallback
}

function normalizeInterval(raw: unknown, fallback: OverviewInterval): OverviewInterval {
  if (typeof raw !== 'string') return fallback
  const lower = raw.trim().toLowerCase() as OverviewInterval
  if (VALID_INTERVALS.has(lower)) return lower
  if (lower === ('1w' as OverviewInterval) || lower === ('d' as OverviewInterval)) return '1d'
  if (lower === ('60' as OverviewInterval) || lower === ('60m' as OverviewInterval)) return '1h'
  if (lower === ('240' as OverviewInterval)) return '4h'
  if (lower === ('15' as OverviewInterval)) return '15m'
  if (lower === ('5' as OverviewInterval)) return '5m'
  return fallback
}

function normalizeFontStyleToWeight(
  style: unknown,
): 'normal' | 'medium' | 'semibold' | 'bold' {
  const s = String(style ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
  if (s.includes('semibold') || s.includes('demibold')) return 'semibold'
  if (s.includes('bold') || s.includes('black') || s.includes('heavy')) return 'bold'
  if (s.includes('medium')) return 'medium'
  return 'normal'
}

function weightToFontStyle(weight: CanvasTextSceneNode['fontWeight']): string {
  switch (weight) {
    case 'bold':
      return 'Bold'
    case 'semibold':
      return 'Semi Bold'
    case 'medium':
      return 'Medium'
    default:
      return 'Regular'
  }
}

function formatConsoleArg(arg: unknown): string {
  if (typeof arg === 'string') return arg
  if (arg === undefined) return 'undefined'
  if (arg === null) return 'null'
  if (typeof arg === 'number' || typeof arg === 'boolean' || typeof arg === 'bigint') {
    return String(arg)
  }
  if (typeof arg === 'symbol') return arg.toString()
  try {
    return JSON.stringify(arg)
  } catch {
    return '[Object]'
  }
}

// ==================== Mutable Document State & Proxy Builder ====================

interface MutableCanvasDoc {
  schemaVersion: 2
  id: string
  type: 'DOCUMENT'
  name: string
  revision: number
  activePageId: string
  children: CanvasPageNode[]
  lastViewportCommand: CanvasViewportCommand | null
  updatedAt: string
}

type ParentContainer = CanvasPageNode | CanvasSectionSceneNode | CanvasFrameSceneNode

export async function executeFigmaCanvasScript(
  baseDoc: CanvasDocumentV2 | null,
  code: string,
  opts?: FigmaSandboxOptions,
): Promise<FigmaSandboxExecutionResult> {
  const timeoutMs =
    opts?.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Math.min(30_000, Math.max(50, Math.floor(opts.timeoutMs)))
      : DEFAULT_FIGMA_SANDBOX_TIMEOUT_MS

  const sourceDoc = baseDoc ?? createStarterCanvasDocumentV2()
  const doc = structuredClone(sourceDoc) as MutableCanvasDoc
  if (!doc.lastViewportCommand) doc.lastViewportCommand = null

  const logs: string[] = []
  const notifications: string[] = []
  let latestViewportCommand: CanvasViewportCommand | null = null

  // Collect all existing IDs so generated IDs never collide
  const usedIds = new Set<string>([doc.id])
  const registerExistingIds = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      usedIds.add(n.id)
      if (isContainerSceneNode(n)) registerExistingIds(n.children)
    }
  }
  for (const page of doc.children) {
    usedIds.add(page.id)
    registerExistingIds(page.children)
  }

  let idCounter = 1
  const nextId = (prefix: string): string => {
    while (true) {
      const candidate = `${prefix}-${idCounter}`
      idCounter += 1
      if (!usedIds.has(candidate)) {
        usedIds.add(candidate)
        return candidate
      }
    }
  }

  // Proxy caches & reverse lookup (proxy -> underlying node/page/doc)
  const proxyByTarget = new WeakMap<object, Record<string, unknown>>()
  const targetByProxy = new WeakMap<object, MutableCanvasDoc | CanvasPageNode | SceneNode>()

  const getActivePage = (): CanvasPageNode =>
    doc.children.find((p) => p.id === doc.activePageId) ?? doc.children[0]!

  const assertPageNodeLimit = (page: CanvasPageNode, adding = 0) => {
    const count = countPageSceneNodes(page.children) + adding
    if (count > MAX_CANVAS_NODES_PER_PAGE) {
      throw new Error(
        `Canvas page "${page.name}" (${page.id}) exceeds maximum ${MAX_CANVAS_NODES_PER_PAGE} scene nodes`,
      )
    }
  }

  // Locate a SceneNode anywhere in `doc`, returning its page, parent container, and index
  const locateSceneNode = (
    nodeId: string,
  ): {
    page: CanvasPageNode
    parent: ParentContainer
    node: SceneNode
    index: number
    worldOffsetX: number
    worldOffsetY: number
  } | null => {
    const searchInContainer = (
      page: CanvasPageNode,
      container: ParentContainer,
      ox: number,
      oy: number,
    ): {
      page: CanvasPageNode
      parent: ParentContainer
      node: SceneNode
      index: number
      worldOffsetX: number
      worldOffsetY: number
    } | null => {
      for (let i = 0; i < container.children.length; i += 1) {
        const child = container.children[i]!
        if (child.id === nodeId) {
          return {
            page,
            parent: container,
            node: child,
            index: i,
            worldOffsetX: ox,
            worldOffsetY: oy,
          }
        }
        if (isContainerSceneNode(child)) {
          const hit = searchInContainer(page, child, ox + child.x, oy + child.y)
          if (hit) return hit
        }
      }
      return null
    }

    for (const page of doc.children) {
      const hit = searchInContainer(page, page, 0, 0)
      if (hit) return hit
    }
    return null
  }

  const findPageContainingContainer = (container: ParentContainer): CanvasPageNode => {
    if (container.type === 'CANVAS') return container
    const hit = locateSceneNode(container.id)
    return hit ? hit.page : getActivePage()
  }

  const isDescendantOrSelf = (candidateAncestor: SceneNode, targetId: string): boolean => {
    if (candidateAncestor.id === targetId) return true
    if (!isContainerSceneNode(candidateAncestor)) return false
    return candidateAncestor.children.some((c) => isDescendantOrSelf(c, targetId))
  }

  const unwrapSceneNode = (input: unknown): SceneNode => {
    if (!input || typeof input !== 'object') {
      throw new Error('Expected a Figma SceneNode object')
    }
    const target = targetByProxy.get(input)
    if (!target || target.type === 'DOCUMENT' || target.type === 'CANVAS') {
      throw new Error('Expected a SceneNode (cannot append DOCUMENT or PAGE into a container)')
    }
    return target as SceneNode
  }

  const reparentSceneNode = (
    container: ParentContainer,
    childInput: unknown,
    insertIndex?: number,
  ): void => {
    const child = unwrapSceneNode(childInput)
    if (container.type !== 'CANVAS' && isDescendantOrSelf(child, container.id)) {
      throw new Error(`Cannot append node "${child.id}" into itself or its own descendant`)
    }

    const targetPage = findPageContainingContainer(container)
    const currentLoc = locateSceneNode(child.id)
    const movingAcrossPages = !currentLoc || currentLoc.page.id !== targetPage.id
    if (movingAcrossPages) {
      assertPageNodeLimit(
        targetPage,
        1 + (isContainerSceneNode(child) ? countPageSceneNodes(child.children) : 0),
      )
    }

    if (currentLoc) {
      const idx = currentLoc.parent.children.findIndex((c) => c.id === child.id)
      if (idx !== -1) currentLoc.parent.children.splice(idx, 1)
    }

    if (insertIndex === undefined) {
      container.children.push(child)
    } else {
      const clamped = Math.max(0, Math.min(container.children.length, Math.floor(insertIndex)))
      container.children.splice(clamped, 0, child)
    }
  }

  const appendNewNodeToCurrentPage = <T extends SceneNode>(node: T): T => {
    const page = getActivePage()
    const addedCount = 1 + (isContainerSceneNode(node) ? countPageSceneNodes(node.children) : 0)
    assertPageNodeLimit(page, addedCount)
    page.children.push(node)
    return node
  }

  const deepCloneSceneNode = (src: SceneNode): SceneNode => {
    const copy = structuredClone(src)
    const reId = (n: SceneNode) => {
      n.id = nextId(n.type.toLowerCase())
      if (isContainerSceneNode(n)) {
        for (const child of n.children) reId(child)
      }
    }
    reId(copy)
    return copy
  }

  const collectDescendants = (
    children: readonly SceneNode[],
    predicate?: (proxy: Record<string, unknown>) => boolean,
    stopAtFirst = false,
  ): Array<Record<string, unknown>> => {
    const results: Array<Record<string, unknown>> = []
    const walk = (list: readonly SceneNode[]): boolean => {
      for (const n of list) {
        const p = wrapSceneNode(n)
        if (!predicate || Boolean(predicate(p))) {
          results.push(p)
          if (stopAtFirst) return true
        }
        if (isContainerSceneNode(n) && n.children.length > 0) {
          if (walk(n.children) && stopAtFirst) return true
        }
      }
      return false
    }
    walk(children)
    return results
  }

  const attachPluginDataMethods = (
    obj: Record<string, unknown>,
    holder: { pluginData?: Record<string, string> },
  ) => {
    obj.setPluginData = (key: string, value: string) => {
      const k = String(key)
      const v = String(value ?? '')
      if (!v) {
        if (holder.pluginData) delete holder.pluginData[k]
        return
      }
      if (!holder.pluginData) holder.pluginData = {}
      holder.pluginData[k] = v
    }
    obj.getPluginData = (key: string): string => holder.pluginData?.[String(key)] ?? ''
    obj.getPluginDataKeys = (): string[] => Object.keys(holder.pluginData ?? {})
  }

  const attachQueryMethods = (
    obj: Record<string, unknown>,
    getChildren: () => readonly SceneNode[],
  ) => {
    obj.findChildren = (fn?: (node: Record<string, unknown>) => boolean) => {
      const list = getChildren().map((c) => wrapSceneNode(c))
      return typeof fn === 'function' ? list.filter((p) => Boolean(fn(p))) : list
    }
    obj.findChild = (fn?: (node: Record<string, unknown>) => boolean) => {
      const list = getChildren().map((c) => wrapSceneNode(c))
      if (typeof fn !== 'function') return list[0] ?? null
      return list.find((p) => Boolean(fn(p))) ?? null
    }
    obj.findAll = (fn?: (node: Record<string, unknown>) => boolean) =>
      collectDescendants(getChildren(), typeof fn === 'function' ? fn : undefined, false)
    obj.findOne = (fn: (node: Record<string, unknown>) => boolean) => {
      if (typeof fn !== 'function') return null
      const hits = collectDescendants(getChildren(), fn, true)
      return hits[0] ?? null
    }
    obj.findAllWithCriteria = (criteria?: { types?: readonly string[] }) => {
      const allowed = Array.isArray(criteria?.types) ? new Set(criteria.types) : null
      return collectDescendants(
        getChildren(),
        allowed ? (p) => allowed.has(String(p.type)) : undefined,
        false,
      )
    }
  }

  // Normalize ConnectorEndpoint accepting either ID string or SceneNode proxy
  const normalizeConnectorEndpoint = (
    raw: unknown,
    fallback: ConnectorEndpoint,
  ): ConnectorEndpoint => {
    if (!raw || typeof raw !== 'object') return fallback
    const rec = raw as Record<string, unknown>
    if ('endpointNodeId' in rec && rec.endpointNodeId != null) {
      let endpointNodeId = ''
      if (typeof rec.endpointNodeId === 'string') {
        endpointNodeId = rec.endpointNodeId.trim()
      } else if (typeof rec.endpointNodeId === 'object') {
        const target = targetByProxy.get(rec.endpointNodeId)
        if (target && 'id' in target) endpointNodeId = target.id
        else if (typeof (rec.endpointNodeId as { id?: unknown }).id === 'string') {
          endpointNodeId = ((rec.endpointNodeId as { id: string }).id).trim()
        }
      }
      if (!endpointNodeId) throw new Error('Connector endpointNodeId must be a non-empty string')
      const rawMagnet =
        typeof rec.magnet === 'string' ? (rec.magnet.trim().toUpperCase() as ConnectorMagnet) : 'AUTO'
      const magnet: ConnectorMagnet = VALID_MAGNETS.has(rawMagnet) ? rawMagnet : 'AUTO'
      return { endpointNodeId, magnet }
    }
    if ('position' in rec && rec.position && typeof rec.position === 'object') {
      const pos = rec.position as Record<string, unknown>
      const x = Number(pos.x ?? 0)
      const y = Number(pos.y ?? 0)
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error('Connector endpoint position must have finite x and y numbers')
      }
      return { position: { x, y } }
    }
    return fallback
  }

  // Normalize Instance componentProperties patches
  const applyInstancePropertiesPatch = (
    node: CanvasInstanceSceneNode,
    rawPatch: Record<string, unknown>,
  ) => {
    // Strip Figma `#propId` suffixes if an LLM includes them
    const patch: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rawPatch)) {
      const cleanKey = k.includes('#') ? k.split('#')[0]!.trim() : k.trim()
      patch[cleanKey] = v
    }

    if (node.componentKey === 'market.kline') {
      const prev = node.componentProperties
      const rawSymbol =
        typeof patch.symbol === 'string' && patch.symbol.trim()
          ? patch.symbol.trim().toUpperCase()
          : prev.symbol
      const symbolChanged = rawSymbol !== prev.symbol

      let nextAssetClass: AssetClass = prev.assetClass
      if (typeof patch.assetClass === 'string' && VALID_ASSET_CLASSES.has(patch.assetClass as AssetClass)) {
        nextAssetClass = patch.assetClass as AssetClass
      } else if (symbolChanged) {
        nextAssetClass = inferSmartAssetClass(rawSymbol, 'equity')
      }
      const assetClassChanged = nextAssetClass !== prev.assetClass

      const explicitBarId =
        'barId' in patch
          ? typeof patch.barId === 'string' && patch.barId.trim()
            ? patch.barId.trim()
            : undefined
          : undefined
      const nextBarId =
        'barId' in patch
          ? explicitBarId
          : symbolChanged || assetClassChanged
            ? inferCanvasBarId(nextAssetClass, rawSymbol)
            : prev.barId

      const nextTag =
        typeof patch.tag === 'string' && patch.tag.trim()
          ? patch.tag.trim()
          : symbolChanged || assetClassChanged || 'barId' in patch
            ? inferCanvasAssetTag(nextAssetClass, rawSymbol, nextBarId)
            : prev.tag

      const nextName =
        typeof patch.name === 'string' && patch.name.trim()
          ? patch.name.trim()
          : symbolChanged && (prev.name === prev.symbol || prev.name === `${prev.symbol} K-Line`)
            ? rawSymbol
            : prev.name

      if (symbolChanged && (node.name === `${prev.symbol} K-Line` || node.name === prev.symbol)) {
        node.name = `${rawSymbol} K-Line`
      }

      const nextInterval =
        'interval' in patch ? normalizeInterval(patch.interval, prev.interval) : prev.interval
      const nextShowMa20 =
        typeof patch.showMa20 === 'boolean' ? patch.showMa20 : prev.showMa20
      const nextChannel: CanvasChannelColor =
        typeof patch.channel === 'string' && VALID_CHANNELS.has(patch.channel as CanvasChannelColor)
          ? (patch.channel as CanvasChannelColor)
          : prev.channel

      const nextProps: KlineComponentProperties = {
        symbol: rawSymbol,
        name: nextName,
        assetClass: nextAssetClass,
        ...(nextBarId ? { barId: nextBarId } : {}),
        tag: nextTag,
        interval: nextInterval,
        showMa20: nextShowMa20,
        channel: nextChannel,
        ...('draftOrderPrice' in patch
          ? {
              draftOrderPrice:
                typeof patch.draftOrderPrice === 'number' && Number.isFinite(patch.draftOrderPrice)
                  ? patch.draftOrderPrice
                  : null,
            }
          : prev.draftOrderPrice !== undefined
            ? { draftOrderPrice: prev.draftOrderPrice }
            : {}),
        ...('draftOrderSide' in patch
          ? {
              draftOrderSide:
                patch.draftOrderSide === 'BUY' || patch.draftOrderSide === 'SELL'
                  ? patch.draftOrderSide
                  : null,
            }
          : prev.draftOrderSide !== undefined
            ? { draftOrderSide: prev.draftOrderSide }
            : {}),
      }
      node.componentProperties = nextProps
      return
    }

    if (node.componentKey === 'market.scanner') {
      const prev = node.componentProperties
      const validPresets = new Set<ScannerComponentProperties['preset']>([
        'active',
        'gainers',
        'losers',
        'crypto',
        'cn_ashares',
        'watchlist',
      ])
      node.componentProperties = {
        preset:
          typeof patch.preset === 'string' &&
          validPresets.has(patch.preset as ScannerComponentProperties['preset'])
            ? (patch.preset as ScannerComponentProperties['preset'])
            : prev.preset,
        channel:
          typeof patch.channel === 'string' && VALID_CHANNELS.has(patch.channel as CanvasChannelColor)
            ? (patch.channel as CanvasChannelColor)
            : prev.channel,
      }
      return
    }

    if (node.componentKey === 'market.heatmap') {
      const prev = node.componentProperties
      const validLenses = new Set<HeatmapComponentProperties['lens']>([
        'sectors',
        'movers',
        'cross_asset',
      ])
      node.componentProperties = {
        lens:
          typeof patch.lens === 'string' &&
          validLenses.has(patch.lens as HeatmapComponentProperties['lens'])
            ? (patch.lens as HeatmapComponentProperties['lens'])
            : prev.lens,
        channel:
          typeof patch.channel === 'string' && VALID_CHANNELS.has(patch.channel as CanvasChannelColor)
            ? (patch.channel as CanvasChannelColor)
            : prev.channel,
      }
      return
    }

    if (node.componentKey === 'market.wire') {
      const prev = node.componentProperties
      const nextWire: WireComponentProperties = {
        onlyImportant:
          typeof patch.onlyImportant === 'boolean'
            ? patch.onlyImportant
            : Boolean(prev.onlyImportant),
        channel:
          typeof patch.channel === 'string' && VALID_CHANNELS.has(patch.channel as CanvasChannelColor)
            ? (patch.channel as CanvasChannelColor)
            : prev.channel,
      }
      node.componentProperties = nextWire
    }
  }

  // Forward declarations for mutual recursion
  let rootProxy!: Record<string, unknown>

  function wrapPage(page: CanvasPageNode): Record<string, unknown> {
    const cached = proxyByTarget.get(page)
    if (cached) return cached

    const pageHolder = page as CanvasPageNode & { pluginData?: Record<string, string> }
    const proxy: Record<string, unknown> = {}

    Object.defineProperties(proxy, {
      id: { get: () => page.id, enumerable: true },
      type: { get: () => 'CANVAS', enumerable: true },
      name: {
        get: () => page.name,
        set: (v: unknown) => {
          const s = String(v ?? '').trim()
          if (s) page.name = s
        },
        enumerable: true,
      },
      parent: { get: () => rootProxy, enumerable: true },
      children: {
        get: () => page.children.map((c) => wrapSceneNode(c)),
        enumerable: true,
      },
      selection: {
        get: () => {
          const ids = new Set(page.selection ?? [])
          if (ids.size === 0) return []
          return collectDescendants(page.children, (p) => ids.has(String(p.id)))
        },
        set: (items: unknown) => {
          if (!Array.isArray(items)) {
            page.selection = []
            return
          }
          const validIds = new Set<string>()
          for (const item of items) {
            let candidateId = ''
            if (typeof item === 'string') candidateId = item
            else if (item && typeof item === 'object') {
              const target = targetByProxy.get(item)
              if (target && 'id' in target) candidateId = target.id
              else if (typeof (item as { id?: unknown }).id === 'string') {
                candidateId = (item as { id: string }).id
              }
            }
            if (candidateId) {
              const loc = locateSceneNode(candidateId)
              if (loc && loc.page.id === page.id) validIds.add(candidateId)
            }
          }
          page.selection = [...validIds]
        },
        enumerable: true,
      },
      backgrounds: {
        get: () => [],
        set: () => {
          /* Figma PageNode backgrounds compatibility shim */
        },
        enumerable: true,
      },
    })

    proxy.appendChild = (child: unknown) => {
      reparentSceneNode(page, child)
    }
    proxy.insertChild = (index: number, child: unknown) => {
      reparentSceneNode(page, child, index)
    }
    proxy.remove = () => {
      if (doc.children.length <= 1) {
        throw new Error('Cannot remove the last remaining canvas page')
      }
      const idx = doc.children.findIndex((p) => p.id === page.id)
      if (idx !== -1) {
        doc.children.splice(idx, 1)
        if (doc.activePageId === page.id) {
          doc.activePageId = doc.children[0]!.id
        }
      }
    }

    attachPluginDataMethods(proxy, pageHolder)
    attachQueryMethods(proxy, () => page.children)

    proxyByTarget.set(page, proxy)
    targetByProxy.set(proxy, page)
    return proxy
  }

  function wrapSceneNode(node: SceneNode): Record<string, unknown> {
    const cached = proxyByTarget.get(node)
    if (cached) return cached

    let explicitTextSize = false
    let explicitName = false
    const proxy: Record<string, unknown> = {}

    const setDimension = (w: number, h: number) => {
      if (!Number.isFinite(w) || !Number.isFinite(h)) {
        throw new Error('Node dimensions width and height must be finite numbers')
      }
      const minVal = node.type === 'CONNECTOR' ? 0 : 1
      node.width = Math.max(minVal, Math.round(w))
      node.height = Math.max(minVal, Math.round(h))
      if (node.type === 'TEXT') explicitTextSize = true
    }

    Object.defineProperties(proxy, {
      id: { get: () => node.id, enumerable: true },
      type: { get: () => node.type, enumerable: true },
      name: {
        get: () => node.name,
        set: (v: unknown) => {
          node.name = String(v ?? '')
          explicitName = true
        },
        enumerable: true,
      },
      x: {
        get: () => node.x,
        set: (v: unknown) => {
          const n = Number(v)
          if (Number.isFinite(n)) node.x = Math.round(n)
        },
        enumerable: true,
      },
      y: {
        get: () => node.y,
        set: (v: unknown) => {
          const n = Number(v)
          if (Number.isFinite(n)) node.y = Math.round(n)
        },
        enumerable: true,
      },
      width: {
        get: () => node.width,
        set: (v: unknown) => {
          const n = Number(v)
          if (Number.isFinite(n)) setDimension(n, node.height)
        },
        enumerable: true,
      },
      height: {
        get: () => node.height,
        set: (v: unknown) => {
          const n = Number(v)
          if (Number.isFinite(n)) setDimension(node.width, n)
        },
        enumerable: true,
      },
      visible: {
        get: () => node.visible !== false,
        set: (v: unknown) => {
          node.visible = Boolean(v)
        },
        enumerable: true,
      },
      locked: {
        get: () => Boolean(node.locked),
        set: (v: unknown) => {
          node.locked = Boolean(v)
        },
        enumerable: true,
      },
      parent: {
        get: () => {
          const loc = locateSceneNode(node.id)
          if (!loc) return null
          return loc.parent.type === 'CANVAS'
            ? wrapPage(loc.parent)
            : wrapSceneNode(loc.parent)
        },
        enumerable: true,
      },
      absoluteBoundingBox: {
        get: () => {
          const loc = locateSceneNode(node.id)
          const wx = (loc?.worldOffsetX ?? 0) + node.x
          const wy = (loc?.worldOffsetY ?? 0) + node.y
          return { x: wx, y: wy, width: node.width, height: node.height }
        },
        enumerable: true,
      },
      fills: {
        get: () => (node.fills ? structuredClone(node.fills) : []),
        set: (v: unknown) => {
          const paints = normalizeFigmaPaints(v)
          if (!paints) return
          node.fills = paints
          const firstSolid = paints.find((p) => p.type === 'SOLID' && p.visible !== false)
          if (!firstSolid) return
          if (node.type === 'SECTION' || node.type === 'FRAME') {
            node.accent = rgbToSectionAccent(firstSolid.color)
          } else if (node.type === 'STICKY') {
            node.tone = rgbToStickyTone(firstSolid.color)
          } else if (node.type === 'TEXT') {
            node.tone = rgbToTextTone(firstSolid.color, firstSolid.opacity ?? 1)
          }
        },
        enumerable: true,
      },
      // Common Figma visual compatibility shims so LLM styling code never throws
      opacity: { get: () => 1, set: () => {}, enumerable: false },
      cornerRadius: { get: () => 16, set: () => {}, enumerable: false },
      effects: { get: () => [], set: () => {}, enumerable: false },
      layoutAlign: { get: () => 'INHERIT', set: () => {}, enumerable: false },
      layoutGrow: { get: () => 0, set: () => {}, enumerable: false },
    })

    proxy.resize = (w: number, h: number) => setDimension(Number(w), Number(h))
    proxy.resizeWithoutConstraints = (w: number, h: number) => setDimension(Number(w), Number(h))

    proxy.remove = () => {
      const loc = locateSceneNode(node.id)
      if (!loc) return
      const removedIds = new Set<string>([node.id])
      if (isContainerSceneNode(node)) {
        const gather = (list: readonly SceneNode[]) => {
          for (const item of list) {
            removedIds.add(item.id)
            if (isContainerSceneNode(item)) gather(item.children)
          }
        }
        gather(node.children)
      }
      loc.page.children = removeSceneNodesById(loc.page.children, removedIds)
      if (loc.page.selection) {
        loc.page.selection = loc.page.selection.filter((id) => !removedIds.has(id))
      }
    }

    proxy.clone = () => {
      const loc = locateSceneNode(node.id)
      const targetPage = loc ? loc.page : getActivePage()
      const targetParent: ParentContainer = loc ? loc.parent : targetPage
      const addedCount = 1 + (isContainerSceneNode(node) ? countPageSceneNodes(node.children) : 0)
      assertPageNodeLimit(targetPage, addedCount)
      const cloned = deepCloneSceneNode(node)
      targetParent.children.push(cloned)
      return wrapSceneNode(cloned)
    }

    attachPluginDataMethods(proxy, node)

    // Type-specific Figma / FigJam / Market Component capabilities
    if (node.type === 'SECTION') {
      Object.defineProperties(proxy, {
        accent: {
          get: () => node.accent,
          set: (v: unknown) => {
            if (typeof v === 'string' && VALID_ACCENTS.has(v as CanvasSectionAccent)) {
              node.accent = v as CanvasSectionAccent
            }
          },
          enumerable: true,
        },
        children: {
          get: () => node.children.map((c) => wrapSceneNode(c)),
          enumerable: true,
        },
      })
      proxy.appendChild = (child: unknown) => reparentSceneNode(node, child)
      proxy.insertChild = (index: number, child: unknown) => reparentSceneNode(node, child, index)
      attachQueryMethods(proxy, () => node.children)
    } else if (node.type === 'FRAME') {
      Object.defineProperties(proxy, {
        layoutMode: {
          get: () => node.layoutMode,
          set: (v: unknown) => {
            const m = String(v ?? '').toUpperCase()
            if (m === 'NONE' || m === 'HORIZONTAL' || m === 'VERTICAL') {
              node.layoutMode = m
            }
          },
          enumerable: true,
        },
        layoutWrap: {
          get: () => node.layoutWrap,
          set: (v: unknown) => {
            const w = String(v ?? '').toUpperCase()
            if (w === 'NO_WRAP' || w === 'WRAP') {
              node.layoutWrap = w
            }
          },
          enumerable: true,
        },
        itemSpacing: {
          get: () => node.itemSpacing,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) node.itemSpacing = Math.round(n)
          },
          enumerable: true,
        },
        counterAxisSpacing: {
          get: () => node.counterAxisSpacing ?? node.itemSpacing,
          set: (v: unknown) => {
            if (v === null || v === undefined) {
              delete node.counterAxisSpacing
              return
            }
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) node.counterAxisSpacing = Math.round(n)
          },
          enumerable: true,
        },
        paddingTop: {
          get: () => node.paddingTop,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) node.paddingTop = Math.round(n)
          },
          enumerable: true,
        },
        paddingRight: {
          get: () => node.paddingRight,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) node.paddingRight = Math.round(n)
          },
          enumerable: true,
        },
        paddingBottom: {
          get: () => node.paddingBottom,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) node.paddingBottom = Math.round(n)
          },
          enumerable: true,
        },
        paddingLeft: {
          get: () => node.paddingLeft,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) node.paddingLeft = Math.round(n)
          },
          enumerable: true,
        },
        padding: {
          get: () => node.paddingTop,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) {
              const p = Math.round(n)
              node.paddingTop = p
              node.paddingRight = p
              node.paddingBottom = p
              node.paddingLeft = p
            }
          },
          enumerable: false,
        },
        horizontalPadding: {
          get: () => node.paddingLeft,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) {
              node.paddingLeft = Math.round(n)
              node.paddingRight = Math.round(n)
            }
          },
          enumerable: false,
        },
        verticalPadding: {
          get: () => node.paddingTop,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) {
              node.paddingTop = Math.round(n)
              node.paddingBottom = Math.round(n)
            }
          },
          enumerable: false,
        },
        primaryAxisSizingMode: {
          get: () => node.primaryAxisSizingMode,
          set: (v: unknown) => {
            const m = String(v ?? '').toUpperCase()
            if (m === 'AUTO' || m === 'FIXED') node.primaryAxisSizingMode = m
          },
          enumerable: true,
        },
        counterAxisSizingMode: {
          get: () => node.counterAxisSizingMode,
          set: (v: unknown) => {
            const m = String(v ?? '').toUpperCase()
            if (m === 'AUTO' || m === 'FIXED') node.counterAxisSizingMode = m
          },
          enumerable: true,
        },
        layoutSizingHorizontal: {
          get: () => {
            const mode =
              node.layoutMode === 'VERTICAL'
                ? node.counterAxisSizingMode
                : node.primaryAxisSizingMode
            return mode === 'AUTO' ? 'HUG' : 'FIXED'
          },
          set: (v: unknown) => {
            const mapped = String(v ?? '').toUpperCase() === 'HUG' ? 'AUTO' : 'FIXED'
            if (node.layoutMode === 'VERTICAL') node.counterAxisSizingMode = mapped
            else node.primaryAxisSizingMode = mapped
          },
          enumerable: false,
        },
        layoutSizingVertical: {
          get: () => {
            const mode =
              node.layoutMode === 'VERTICAL'
                ? node.primaryAxisSizingMode
                : node.counterAxisSizingMode
            return mode === 'AUTO' ? 'HUG' : 'FIXED'
          },
          set: (v: unknown) => {
            const mapped = String(v ?? '').toUpperCase() === 'HUG' ? 'AUTO' : 'FIXED'
            if (node.layoutMode === 'VERTICAL') node.primaryAxisSizingMode = mapped
            else node.counterAxisSizingMode = mapped
          },
          enumerable: false,
        },
        clipsContent: {
          get: () => Boolean(node.clipsContent),
          set: (v: unknown) => {
            node.clipsContent = Boolean(v)
          },
          enumerable: true,
        },
        accent: {
          get: () => node.accent ?? 'slate',
          set: (v: unknown) => {
            if (typeof v === 'string' && VALID_ACCENTS.has(v as CanvasSectionAccent)) {
              node.accent = v as CanvasSectionAccent
            }
          },
          enumerable: true,
        },
        strokes: {
          get: () => [],
          set: (v: unknown) => {
            const paints = normalizeFigmaPaints(v)
            const firstSolid = paints?.find((p) => p.type === 'SOLID' && p.visible !== false)
            if (firstSolid) node.accent = rgbToSectionAccent(firstSolid.color)
          },
          enumerable: false,
        },
        primaryAxisAlignItems: { get: () => 'MIN', set: () => {}, enumerable: false },
        counterAxisAlignItems: { get: () => 'MIN', set: () => {}, enumerable: false },
        children: {
          get: () => node.children.map((c) => wrapSceneNode(c)),
          enumerable: true,
        },
      })
      proxy.appendChild = (child: unknown) => reparentSceneNode(node, child)
      proxy.insertChild = (index: number, child: unknown) => reparentSceneNode(node, child, index)
      attachQueryMethods(proxy, () => node.children)
    } else if (node.type === 'INSTANCE') {
      Object.defineProperties(proxy, {
        componentKey: { get: () => node.componentKey, enumerable: true },
        mainComponent: {
          get: () => ({
            id: `component:${node.componentKey}`,
            type: 'COMPONENT',
            key: node.componentKey,
            name: MARKET_COMPONENT_TITLES[node.componentKey],
          }),
          enumerable: true,
        },
        componentProperties: {
          get: () => structuredClone(node.componentProperties),
          set: (v: unknown) => {
            if (v && typeof v === 'object') {
              applyInstancePropertiesPatch(node, v as Record<string, unknown>)
            }
          },
          enumerable: true,
        },
      })
      proxy.setProperties = (patch: Record<string, unknown>) => {
        if (patch && typeof patch === 'object') {
          applyInstancePropertiesPatch(node, patch)
        }
      }
      attachQueryMethods(proxy, () => [])
    } else if (node.type === 'STICKY') {
      const textSubProxy: Record<string, unknown> = {}
      Object.defineProperties(textSubProxy, {
        characters: {
          get: () => node.text.characters,
          set: (v: unknown) => {
            node.text = { characters: String(v ?? '') }
          },
          enumerable: true,
        },
        fontSize: { get: () => 14, set: () => {}, enumerable: false },
        fontName: {
          get: () => ({ family: 'Inter', style: 'Regular' }),
          set: () => {},
          enumerable: false,
        },
      })

      Object.defineProperties(proxy, {
        text: { get: () => textSubProxy, enumerable: true },
        characters: {
          get: () => node.text.characters,
          set: (v: unknown) => {
            node.text = { characters: String(v ?? '') }
          },
          enumerable: false,
        },
        tone: {
          get: () => node.tone,
          set: (v: unknown) => {
            if (typeof v === 'string' && VALID_NOTE_TONES.has(v as CanvasNoteTone)) {
              node.tone = v as CanvasNoteTone
            }
          },
          enumerable: true,
        },
        authorVisible: {
          get: () => Boolean(node.authorName),
          set: (v: unknown) => {
            if (v) {
              if (!node.authorName) node.authorName = 'Alice Agent'
            } else {
              delete node.authorName
            }
          },
          enumerable: true,
        },
        authorName: {
          get: () => node.authorName ?? '',
          set: (v: unknown) => {
            const s = String(v ?? '').trim()
            if (s) node.authorName = s
            else delete node.authorName
          },
          enumerable: true,
        },
      })
      attachQueryMethods(proxy, () => [])
    } else if (node.type === 'TEXT') {
      const autoMeasureIfNeeded = () => {
        if (explicitTextSize) return
        const lines = (node.characters || ' ').split('\n')
        const longest = Math.max(1, ...lines.map((l) => l.length))
        node.width = Math.max(120, Math.min(960, Math.round(longest * node.fontSize * 0.58 + 24)))
        node.height = Math.max(32, Math.round(lines.length * node.fontSize * 1.45 + 12))
      }

      Object.defineProperties(proxy, {
        characters: {
          get: () => node.characters,
          set: (v: unknown) => {
            const s = String(v ?? '')
            node.characters = s
            if (!explicitName && s.trim()) {
              node.name = s.trim().split('\n')[0]!.slice(0, 48)
            }
            autoMeasureIfNeeded()
          },
          enumerable: true,
        },
        fontSize: {
          get: () => node.fontSize,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 8) {
              node.fontSize = Math.min(160, Math.round(n))
              autoMeasureIfNeeded()
            }
          },
          enumerable: true,
        },
        fontWeight: {
          get: () => node.fontWeight,
          set: (v: unknown) => {
            if (typeof v === 'number') {
              node.fontWeight =
                v >= 700 ? 'bold' : v >= 600 ? 'semibold' : v >= 500 ? 'medium' : 'normal'
              return
            }
            node.fontWeight = normalizeFontStyleToWeight(v)
          },
          enumerable: true,
        },
        fontName: {
          get: () => ({ family: 'Inter', style: weightToFontStyle(node.fontWeight) }),
          set: (v: unknown) => {
            if (v && typeof v === 'object' && 'style' in (v as Record<string, unknown>)) {
              node.fontWeight = normalizeFontStyleToWeight((v as { style?: unknown }).style)
            }
          },
          enumerable: true,
        },
        textAlignHorizontal: {
          get: () => node.textAlignHorizontal ?? 'LEFT',
          set: (v: unknown) => {
            const align = String(v ?? '').toUpperCase()
            if (align === 'LEFT' || align === 'CENTER' || align === 'RIGHT') {
              node.textAlignHorizontal = align
            }
          },
          enumerable: true,
        },
        tone: {
          get: () => node.tone ?? 'foreground',
          set: (v: unknown) => {
            if (typeof v === 'string' && VALID_TEXT_TONES.has(v as CanvasTextTone)) {
              node.tone = v as CanvasTextTone
            }
          },
          enumerable: true,
        },
        textAutoResize: { get: () => 'WIDTH_AND_HEIGHT', set: () => {}, enumerable: false },
      })
      attachQueryMethods(proxy, () => [])
    } else if (node.type === 'CONNECTOR') {
      const connectorTextProxy: Record<string, unknown> = {}
      Object.defineProperties(connectorTextProxy, {
        characters: {
          get: () => node.text?.characters ?? '',
          set: (v: unknown) => {
            node.text = { characters: String(v ?? '') }
          },
          enumerable: true,
        },
        fontSize: { get: () => 12, set: () => {}, enumerable: false },
      })

      Object.defineProperties(proxy, {
        connectorStart: {
          get: () => structuredClone(node.connectorStart),
          set: (v: unknown) => {
            node.connectorStart = normalizeConnectorEndpoint(v, node.connectorStart)
          },
          enumerable: true,
        },
        connectorEnd: {
          get: () => structuredClone(node.connectorEnd),
          set: (v: unknown) => {
            node.connectorEnd = normalizeConnectorEndpoint(v, node.connectorEnd)
          },
          enumerable: true,
        },
        connectorLineType: {
          get: () => node.connectorLineType,
          set: (v: unknown) => {
            const t = String(v ?? '').toUpperCase()
            if (t === 'CURVED' || t === 'ELBOWED' || t === 'STRAIGHT') {
              node.connectorLineType = t as ConnectorLineType
            } else if (t === 'ORTHOGONAL') {
              node.connectorLineType = 'ELBOWED'
            }
          },
          enumerable: true,
        },
        text: {
          get: () => connectorTextProxy,
          set: (v: unknown) => {
            if (typeof v === 'string') node.text = { characters: v }
            else if (v && typeof v === 'object' && 'characters' in (v as Record<string, unknown>)) {
              node.text = { characters: String((v as { characters?: unknown }).characters ?? '') }
            }
          },
          enumerable: true,
        },
        characters: {
          get: () => node.text?.characters ?? '',
          set: (v: unknown) => {
            node.text = { characters: String(v ?? '') }
          },
          enumerable: false,
        },
        strokeColor: {
          get: () => node.strokeColor ?? 'slate',
          set: (v: unknown) => {
            if (typeof v === 'string' && VALID_ACCENTS.has(v as CanvasSectionAccent)) {
              node.strokeColor = v as CanvasSectionAccent
            }
          },
          enumerable: true,
        },
        strokeWeight: {
          get: () => node.strokeWeight ?? 2,
          set: (v: unknown) => {
            const n = Number(v)
            if (Number.isFinite(n) && n > 0) node.strokeWeight = Math.min(12, n)
          },
          enumerable: true,
        },
        strokes: {
          get: () => [],
          set: (v: unknown) => {
            const paints = normalizeFigmaPaints(v)
            const firstSolid = paints?.find((p) => p.type === 'SOLID' && p.visible !== false)
            if (firstSolid) node.strokeColor = rgbToSectionAccent(firstSolid.color)
          },
          enumerable: false,
        },
        connectorStartStrokeCap: { get: () => 'NONE', set: () => {}, enumerable: false },
        connectorEndStrokeCap: { get: () => 'ARROW_EQUILATERAL', set: () => {}, enumerable: false },
      })
      attachQueryMethods(proxy, () => [])
    }

    proxyByTarget.set(node, proxy)
    targetByProxy.set(proxy, node)
    return proxy
  }

  // Build `figma.root` DocumentNode proxy
  rootProxy = {}
  const docHolder = doc as MutableCanvasDoc & { pluginData?: Record<string, string> }
  Object.defineProperties(rootProxy, {
    id: { get: () => doc.id, enumerable: true },
    type: { get: () => 'DOCUMENT', enumerable: true },
    name: {
      get: () => doc.name,
      set: (v: unknown) => {
        const s = String(v ?? '').trim()
        if (s) doc.name = s
      },
      enumerable: true,
    },
    parent: { get: () => null, enumerable: true },
    children: {
      get: () => doc.children.map((p) => wrapPage(p)),
      enumerable: true,
    },
  })
  rootProxy.appendChild = (pageInput: unknown) => {
    const target = pageInput && typeof pageInput === 'object' ? targetByProxy.get(pageInput) : null
    if (!target || target.type !== 'CANVAS') {
      throw new Error('figma.root.appendChild expects a PageNode')
    }
    const idx = doc.children.findIndex((p) => p.id === target.id)
    if (idx !== -1) doc.children.splice(idx, 1)
    doc.children.push(target)
  }
  rootProxy.findChildren = (fn?: (p: Record<string, unknown>) => boolean) => {
    const pages = doc.children.map((p) => wrapPage(p))
    return typeof fn === 'function' ? pages.filter((p) => Boolean(fn(p))) : pages
  }
  rootProxy.findChild = (fn?: (p: Record<string, unknown>) => boolean) => {
    const pages = doc.children.map((p) => wrapPage(p))
    if (typeof fn !== 'function') return pages[0] ?? null
    return pages.find((p) => Boolean(fn(p))) ?? null
  }
  rootProxy.findAll = (fn?: (n: Record<string, unknown>) => boolean) => {
    const all: Array<Record<string, unknown>> = []
    for (const page of doc.children) {
      const pProxy = wrapPage(page)
      if (!fn || Boolean(fn(pProxy))) all.push(pProxy)
      all.push(...collectDescendants(page.children, typeof fn === 'function' ? fn : undefined))
    }
    return all
  }
  rootProxy.findOne = (fn: (n: Record<string, unknown>) => boolean) => {
    if (typeof fn !== 'function') return null
    for (const page of doc.children) {
      const pProxy = wrapPage(page)
      if (fn(pProxy)) return pProxy
      const hit = collectDescendants(page.children, fn, true)
      if (hit[0]) return hit[0]
    }
    return null
  }
  attachPluginDataMethods(rootProxy, docHolder)
  targetByProxy.set(rootProxy, doc)

  // Component descriptor factory
  const buildComponentHandle = (rawKey: string) => {
    const key = resolveMarketComponentKey(rawKey)
    const title = MARKET_COMPONENT_TITLES[key]
    return {
      id: `component:${key}`,
      type: 'COMPONENT' as const,
      key,
      name: title,
      createInstance: () => {
        let node: CanvasInstanceSceneNode
        if (key === 'market.kline') {
          node = {
            id: nextId('kline'),
            type: 'INSTANCE',
            name: 'NVDA K-Line',
            x: 0,
            y: 0,
            width: 460,
            height: 280,
            componentKey: 'market.kline',
            componentProperties: {
              symbol: 'NVDA',
              name: 'NVDA',
              assetClass: 'equity',
              barId: 'yfinance|NVDA',
              tag: 'US',
              interval: '1d',
              showMa20: true,
              channel: 'none',
            },
          }
        } else if (key === 'market.scanner') {
          node = {
            id: nextId('scanner'),
            type: 'INSTANCE',
            name: 'Live Movers Scanner',
            x: 0,
            y: 0,
            width: 360,
            height: 430,
            componentKey: 'market.scanner',
            componentProperties: {
              preset: 'gainers',
              channel: 'none',
            },
          }
        } else if (key === 'market.heatmap') {
          node = {
            id: nextId('heatmap'),
            type: 'INSTANCE',
            name: 'Sector & Asset Heatmap',
            x: 0,
            y: 0,
            width: 400,
            height: 380,
            componentKey: 'market.heatmap',
            componentProperties: {
              lens: 'sectors',
              channel: 'none',
            },
          }
        } else {
          node = {
            id: nextId('wire'),
            type: 'INSTANCE',
            name: 'Market News Wire',
            x: 0,
            y: 0,
            width: 360,
            height: 360,
            componentKey: 'market.wire',
            componentProperties: {
              onlyImportant: false,
              channel: 'none',
            },
          }
        }
        appendNewNodeToCurrentPage(node)
        return wrapSceneNode(node)
      },
    }
  }

  let vpCmdSeq = 0
  const viewportProxy: Record<string, unknown> = {}
  Object.defineProperties(viewportProxy, {
    center: {
      get: () => {
        const vp = getActivePage().viewport
        return { x: vp.x, y: vp.y }
      },
      set: (v: unknown) => {
        if (!v || typeof v !== 'object') return
        const rec = v as Record<string, unknown>
        const x = Number(rec.x)
        const y = Number(rec.y)
        if (Number.isFinite(x) && Number.isFinite(y)) {
          const page = getActivePage()
          page.viewport = { ...page.viewport, x, y }
        }
      },
      enumerable: true,
    },
    zoom: {
      get: () => getActivePage().viewport.zoom,
      set: (v: unknown) => {
        const z = Number(v)
        if (Number.isFinite(z) && z > 0) {
          const page = getActivePage()
          page.viewport = { ...page.viewport, zoom: Math.max(0.15, Math.min(4, z)) }
        }
      },
      enumerable: true,
    },
    bounds: {
      get: () => {
        const vp = getActivePage().viewport
        return {
          x: vp.x,
          y: vp.y,
          width: Math.round(1440 / vp.zoom),
          height: Math.round(900 / vp.zoom),
        }
      },
      enumerable: true,
    },
  })

  viewportProxy.scrollAndZoomIntoView = (rawNodes: unknown) => {
    const items = Array.isArray(rawNodes) ? rawNodes : rawNodes != null ? [rawNodes] : []
    const nodeIds: string[] = []
    for (const item of items) {
      if (typeof item === 'string' && item.trim()) {
        nodeIds.push(item.trim())
      } else if (item && typeof item === 'object') {
        const target = targetByProxy.get(item)
        if (target && target.type !== 'DOCUMENT' && target.type !== 'CANVAS') {
          nodeIds.push(target.id)
        } else if (typeof (item as { id?: unknown }).id === 'string') {
          nodeIds.push((item as { id: string }).id)
        }
      }
    }
    const page = getActivePage()
    vpCmdSeq += 1
    latestViewportCommand = {
      id: `vp-cmd-${Date.now()}-${vpCmdSeq}`,
      type: 'SCROLL_AND_ZOOM_INTO_VIEW',
      pageId: page.id,
      nodeIds,
      issuedAt: new Date().toISOString(),
    }
    doc.lastViewportCommand = latestViewportCommand
  }

  const switchCurrentPage = (pageInput: unknown) => {
    let targetId = ''
    if (typeof pageInput === 'string') targetId = pageInput
    else if (pageInput && typeof pageInput === 'object') {
      const target = targetByProxy.get(pageInput)
      if (target && target.type === 'CANVAS') targetId = target.id
      else if (typeof (pageInput as { id?: unknown }).id === 'string') {
        targetId = (pageInput as { id: string }).id
      }
    }
    const found = doc.children.find((p) => p.id === targetId)
    if (!found) {
      throw new Error(`Unknown canvas page "${targetId || String(pageInput)}"`)
    }
    doc.activePageId = found.id
  }

  const lookupNodeById = (id: unknown) => {
    const key = String(id ?? '').trim()
    if (!key) return null
    if (key === doc.id) return rootProxy
    const page = doc.children.find((p) => p.id === key)
    if (page) return wrapPage(page)
    const loc = locateSceneNode(key)
    return loc ? wrapSceneNode(loc.node) : null
  }

  // Construct the `figma` global object
  const figmaGlobal: Record<string, unknown> = {
    editorType: 'figjam',
    command: 'use_canvas',
    mixed: Symbol('figma.mixed'),
    root: rootProxy,
    viewport: viewportProxy,

    setCurrentPageAsync: async (page: unknown) => {
      switchCurrentPage(page)
    },

    createPage: (name?: string) => {
      if (doc.children.length >= MAX_CANVAS_PAGES) {
        throw new Error(`Canvas document cannot exceed ${MAX_CANVAS_PAGES} pages`)
      }
      const page: CanvasPageNode = {
        id: nextId('page'),
        type: 'CANVAS',
        name:
          typeof name === 'string' && name.trim()
            ? name.trim()
            : `Page ${doc.children.length + 1}`,
        viewport: { x: 0, y: 0, zoom: 0.85 },
        selection: [],
        children: [],
      }
      doc.children.push(page)
      return wrapPage(page)
    },

    createSection: () => {
      const section: CanvasSectionSceneNode = {
        id: nextId('section'),
        type: 'SECTION',
        name: 'Section',
        x: 0,
        y: 0,
        width: 640,
        height: 420,
        accent: 'slate',
        children: [],
      }
      appendNewNodeToCurrentPage(section)
      return wrapSceneNode(section)
    },

    createFrame: () => {
      const frame: CanvasFrameSceneNode = {
        id: nextId('frame'),
        type: 'FRAME',
        name: 'Frame',
        x: 0,
        y: 0,
        width: 480,
        height: 320,
        layoutMode: 'NONE',
        layoutWrap: 'NO_WRAP',
        itemSpacing: 20,
        counterAxisSpacing: 20,
        paddingTop: 20,
        paddingRight: 20,
        paddingBottom: 20,
        paddingLeft: 20,
        primaryAxisSizingMode: 'AUTO',
        counterAxisSizingMode: 'AUTO',
        clipsContent: false,
        accent: 'slate',
        children: [],
      }
      appendNewNodeToCurrentPage(frame)
      return wrapSceneNode(frame)
    },

    createSticky: () => {
      const sticky: CanvasStickySceneNode = {
        id: nextId('sticky'),
        type: 'STICKY',
        name: 'Thesis Note',
        x: 0,
        y: 0,
        width: 320,
        height: 220,
        text: { characters: '' },
        tone: 'amber',
      }
      appendNewNodeToCurrentPage(sticky)
      return wrapSceneNode(sticky)
    },

    createText: () => {
      const text: CanvasTextSceneNode = {
        id: nextId('text'),
        type: 'TEXT',
        name: 'Text',
        x: 0,
        y: 0,
        width: 240,
        height: 40,
        characters: '',
        fontSize: 20,
        fontWeight: 'semibold',
        textAlignHorizontal: 'LEFT',
        tone: 'foreground',
      }
      appendNewNodeToCurrentPage(text)
      return wrapSceneNode(text)
    },

    createConnector: () => {
      const connector: CanvasConnectorSceneNode = {
        id: nextId('connector'),
        type: 'CONNECTOR',
        name: 'Connector',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        connectorStart: { position: { x: 0, y: 0 } },
        connectorEnd: { position: { x: 160, y: 0 } },
        connectorLineType: 'CURVED',
        text: { characters: '' },
        strokeColor: 'slate',
        strokeWeight: 2,
      }
      appendNewNodeToCurrentPage(connector)
      return wrapSceneNode(connector)
    },

    importComponentByKey: (key: string) => buildComponentHandle(key),
    importComponentByKeyAsync: async (key: string) => buildComponentHandle(key),

    createInstance: (key: string, props?: Record<string, unknown>) => {
      const inst = buildComponentHandle(key).createInstance()
      if (props && typeof props === 'object') {
        ;(inst.setProperties as (p: Record<string, unknown>) => void)(props)
      }
      return inst
    },

    createKline: (symbol: string, props?: Record<string, unknown>) => {
      const inst = buildComponentHandle('market.kline').createInstance()
      ;(inst.setProperties as (p: Record<string, unknown>) => void)({
        ...(props && typeof props === 'object' ? props : {}),
        symbol,
      })
      return inst
    },

    getNodeById: (id: string) => lookupNodeById(id),
    getNodeByIdAsync: async (id: string) => lookupNodeById(id),

    // Essential LLM Figma Plugin muscle-memory shims (NEVER throw!)
    loadFontAsync: async (_fontName?: unknown) => undefined,
    listAvailableFontsAsync: async () => [
      { fontName: { family: 'Inter', style: 'Regular' } },
      { fontName: { family: 'Inter', style: 'Medium' } },
      { fontName: { family: 'Inter', style: 'Semi Bold' } },
      { fontName: { family: 'Inter', style: 'Bold' } },
      { fontName: { family: 'JetBrains Mono', style: 'Regular' } },
    ],
    notify: (message: unknown) => {
      notifications.push(String(message ?? ''))
      return { cancel: () => {} }
    },
    closePlugin: (message?: unknown) => {
      if (message !== undefined && message !== null && String(message).trim() !== '') {
        notifications.push(String(message))
      }
    },
  }

  Object.defineProperty(figmaGlobal, 'currentPage', {
    get: () => wrapPage(getActivePage()),
    set: (page: unknown) => switchCurrentPage(page),
    enumerable: true,
  })

  const consoleGlobal = {
    log: (...args: unknown[]) => logs.push(args.map(formatConsoleArg).join(' ')),
    info: (...args: unknown[]) => logs.push(args.map(formatConsoleArg).join(' ')),
    warn: (...args: unknown[]) => logs.push(`[warn] ${args.map(formatConsoleArg).join(' ')}`),
    error: (...args: unknown[]) => logs.push(`[error] ${args.map(formatConsoleArg).join(' ')}`),
  }

  const sandbox = Object.create(null) as Record<string, unknown>
  sandbox.figma = figmaGlobal
  sandbox.console = consoleGlobal

  const context = vm.createContext(sandbox, {
    name: 'OpenAliceFigmaCanvasSandbox',
    codeGeneration: {
      strings: false,
      wasm: false,
    },
  })

  const wrappedSource = `(async () => {\n${code}\n})()`
  const script = new vm.Script(wrappedSource, { filename: 'use_canvas.js' })

  let rawReturn: unknown
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const executionPromise = Promise.resolve(script.runInContext(context, { timeout: timeoutMs }))
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Figma canvas script timed out after ${timeoutMs}ms`))
      }, timeoutMs)
    })
    rawReturn = await Promise.race([executionPromise, timeoutPromise])
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : String(err)
    throw new Error(msg)
  } finally {
    if (timer) clearTimeout(timer)
  }

  // Final structural limits check across all pages
  if (doc.children.length < 1 || doc.children.length > MAX_CANVAS_PAGES) {
    throw new Error(`Canvas document must have between 1 and ${MAX_CANVAS_PAGES} pages`)
  }
  for (const page of doc.children) {
    assertPageNodeLimit(page, 0)
  }

  const resolvedDoc = applyAutoLayoutToDocument({
    schemaVersion: 2,
    id: doc.id,
    type: 'DOCUMENT',
    name: doc.name,
    revision: doc.revision,
    activePageId: getActivePage().id,
    children: doc.children,
    lastViewportCommand: latestViewportCommand ?? doc.lastViewportCommand ?? null,
    updatedAt: new Date().toISOString(),
  })

  const sanitizeReturnValue = (val: unknown, seen = new WeakSet<object>()): unknown => {
    if (val === undefined || val === null) return null
    if (typeof val === 'string' || typeof val === 'boolean') return val
    if (typeof val === 'number') return Number.isFinite(val) ? val : null
    if (typeof val === 'function' || typeof val === 'symbol') return undefined
    if (typeof val === 'bigint') return val.toString()
    if (Array.isArray(val)) {
      return val.map((item) => sanitizeReturnValue(item, seen))
    }
    if (typeof val === 'object') {
      const target = targetByProxy.get(val)
      if (target) {
        return {
          id: target.id,
          type: target.type,
          name: target.name,
        }
      }
      if (seen.has(val)) return '[Circular]'
      seen.add(val)
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        const sanitized = sanitizeReturnValue(v, seen)
        if (sanitized !== undefined) out[k] = sanitized
      }
      return out
    }
    return null
  }

  return {
    document: resolvedDoc,
    returnValue: sanitizeReturnValue(rawReturn),
    logs,
    notifications,
    viewportCommand: latestViewportCommand,
  }
}
