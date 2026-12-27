/**
 * Canonical v2 Figma / FigJam-compatible SceneGraph, Auto-Layout solver,
 * magnetic Connector geometry solver, and lossless v1 -> v2 migrator.
 *
 * Pure TypeScript (zero Node/DOM runtime globals) so backend persistence,
 * the `figma.*` VM plugin sandbox, MCP tools, and the React WebUI share one
 * identical layout & coordinate contract.
 */

export type AssetClass = 'equity' | 'crypto' | 'currency' | 'commodity'
export type OverviewInterval = '5m' | '15m' | '1h' | '4h' | '1d'
export type CanvasChannelColor = 'none' | 'emerald' | 'blue' | 'violet' | 'amber'
export type CanvasSectionAccent = 'slate' | 'emerald' | 'blue' | 'violet' | 'amber'
export type CanvasNoteTone = 'amber' | 'blue' | 'emerald' | 'slate'
export type CanvasTextTone = 'foreground' | 'muted' | 'emerald' | 'blue' | 'amber' | 'violet'
export type ConnectorMagnet = 'AUTO' | 'TOP' | 'RIGHT' | 'BOTTOM' | 'LEFT'
export type ConnectorLineType = 'CURVED' | 'ELBOWED' | 'STRAIGHT'

export const CANVAS_GRID_SIZE = 20
export const CANVAS_SEMANTIC_ZOOM_THRESHOLD = 0.55

export interface CanvasViewport {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

export interface FigmaRgbColor {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a?: number
}

export interface FigmaSolidPaint {
  readonly type: 'SOLID'
  readonly color: FigmaRgbColor
  readonly opacity?: number
  readonly visible?: boolean
}

export type FigmaPaint = FigmaSolidPaint

// ==================== Market Component Library (`INSTANCE`) ====================

export type MarketComponentKey =
  | 'market.kline'
  | 'market.scanner'
  | 'market.heatmap'
  | 'market.wire'

export interface KlineComponentProperties {
  symbol: string
  name: string
  assetClass: AssetClass
  barId?: string
  tag: string
  interval: OverviewInterval
  showMa20: boolean
  channel: CanvasChannelColor
  draftOrderPrice?: number | null
  draftOrderSide?: 'BUY' | 'SELL' | null
}

export interface ScannerComponentProperties {
  preset: 'active' | 'gainers' | 'losers' | 'crypto' | 'cn_ashares' | 'watchlist'
  channel: CanvasChannelColor
}

export interface HeatmapComponentProperties {
  lens: 'sectors' | 'movers' | 'cross_asset'
  channel: CanvasChannelColor
}

export interface WireComponentProperties {
  onlyImportant?: boolean
  channel: CanvasChannelColor
}

export interface BaseSceneNodeFields {
  id: string
  name: string
  /** Position relative to parent (`CANVAS`, `SECTION`, or `FRAME`). */
  x: number
  y: number
  width: number
  height: number
  visible?: boolean
  locked?: boolean
  fills?: FigmaPaint[]
  pluginData?: Record<string, string>
}

export interface KlineInstanceNode extends BaseSceneNodeFields {
  type: 'INSTANCE'
  componentKey: 'market.kline'
  componentProperties: KlineComponentProperties
}

export interface ScannerInstanceNode extends BaseSceneNodeFields {
  type: 'INSTANCE'
  componentKey: 'market.scanner'
  componentProperties: ScannerComponentProperties
}

export interface HeatmapInstanceNode extends BaseSceneNodeFields {
  type: 'INSTANCE'
  componentKey: 'market.heatmap'
  componentProperties: HeatmapComponentProperties
}

export interface WireInstanceNode extends BaseSceneNodeFields {
  type: 'INSTANCE'
  componentKey: 'market.wire'
  componentProperties: WireComponentProperties
}

export type CanvasInstanceSceneNode =
  | KlineInstanceNode
  | ScannerInstanceNode
  | HeatmapInstanceNode
  | WireInstanceNode

// ==================== Containers & FigJam Primitives ====================

export interface CanvasSectionSceneNode extends BaseSceneNodeFields {
  type: 'SECTION'
  accent: CanvasSectionAccent
  children: SceneNode[]
}

export interface CanvasFrameSceneNode extends BaseSceneNodeFields {
  type: 'FRAME'
  layoutMode: 'NONE' | 'HORIZONTAL' | 'VERTICAL'
  layoutWrap: 'NO_WRAP' | 'WRAP'
  itemSpacing: number
  counterAxisSpacing?: number
  paddingTop: number
  paddingRight: number
  paddingBottom: number
  paddingLeft: number
  primaryAxisSizingMode: 'AUTO' | 'FIXED'
  counterAxisSizingMode: 'AUTO' | 'FIXED'
  clipsContent?: boolean
  accent?: CanvasSectionAccent
  children: SceneNode[]
}

export interface CanvasStickySceneNode extends BaseSceneNodeFields {
  type: 'STICKY'
  text: {
    characters: string
  }
  tone: CanvasNoteTone
  authorName?: string
}

export interface CanvasTextSceneNode extends BaseSceneNodeFields {
  type: 'TEXT'
  characters: string
  fontSize: number
  fontWeight: 'normal' | 'medium' | 'semibold' | 'bold'
  textAlignHorizontal?: 'LEFT' | 'CENTER' | 'RIGHT'
  tone?: CanvasTextTone
}

export type ConnectorEndpoint =
  | {
      endpointNodeId: string
      magnet?: ConnectorMagnet
    }
  | {
      position: {
        x: number
        y: number
      }
    }

export interface CanvasConnectorSceneNode extends BaseSceneNodeFields {
  type: 'CONNECTOR'
  connectorStart: ConnectorEndpoint
  connectorEnd: ConnectorEndpoint
  connectorLineType: ConnectorLineType
  text?: {
    characters: string
  }
  strokeColor?: CanvasSectionAccent
  strokeWeight?: number
}

export type SceneNode =
  | CanvasSectionSceneNode
  | CanvasFrameSceneNode
  | CanvasInstanceSceneNode
  | CanvasStickySceneNode
  | CanvasTextSceneNode
  | CanvasConnectorSceneNode

export type ContainerSceneNode = CanvasSectionSceneNode | CanvasFrameSceneNode

export interface CanvasPageNode {
  id: string
  type: 'CANVAS'
  name: string
  viewport: CanvasViewport
  selection?: string[]
  children: SceneNode[]
}

export interface CanvasViewportCommand {
  readonly id: string
  readonly type: 'SCROLL_AND_ZOOM_INTO_VIEW' | 'SET_VIEWPORT'
  readonly pageId: string
  readonly nodeIds?: readonly string[]
  readonly viewport?: CanvasViewport
  readonly issuedAt: string
}

export interface CanvasDocumentV2 {
  readonly schemaVersion: 2
  readonly id: string
  readonly type: 'DOCUMENT'
  readonly name: string
  readonly revision: number
  readonly activePageId: string
  readonly children: CanvasPageNode[]
  readonly lastViewportCommand?: CanvasViewportCommand | null
  readonly updatedAt: string
}

// ==================== Type Guards & Grid Helpers ====================

export function isContainerSceneNode(node: SceneNode): node is ContainerSceneNode {
  return node.type === 'SECTION' || node.type === 'FRAME'
}

export function isKlineInstanceNode(node: SceneNode): node is KlineInstanceNode {
  return node.type === 'INSTANCE' && node.componentKey === 'market.kline'
}

export function isScannerInstanceNode(node: SceneNode): node is ScannerInstanceNode {
  return node.type === 'INSTANCE' && node.componentKey === 'market.scanner'
}

export function isHeatmapInstanceNode(node: SceneNode): node is HeatmapInstanceNode {
  return node.type === 'INSTANCE' && node.componentKey === 'market.heatmap'
}

export function isWireInstanceNode(node: SceneNode): node is WireInstanceNode {
  return node.type === 'INSTANCE' && node.componentKey === 'market.wire'
}

export function snapToGrid(value: number, grid = CANVAS_GRID_SIZE): number {
  if (!Number.isFinite(value)) return 0
  if (!Number.isFinite(grid) || grid <= 0) {
    const rounded = Math.round(value)
    return Object.is(rounded, -0) ? 0 : rounded
  }
  const snapped = Math.round(value / grid) * grid
  return Object.is(snapped, -0) ? 0 : snapped
}

export function inferCanvasAssetTag(
  assetClass: AssetClass,
  symbol: string,
  barId?: string,
): string {
  const upper = symbol.trim().toUpperCase()
  if (
    barId?.startsWith('eastmoney|') ||
    /^(\d{6}\.(SZ|SH|SS|BJ)|[01]\.\d{6})$/.test(upper)
  ) {
    return 'CN-A'
  }
  if (assetClass === 'crypto') return 'CRYPTO'
  if (assetClass === 'currency' || upper.endsWith('=X')) return 'FX'
  if (assetClass === 'commodity' || upper.endsWith('=F')) return 'CMDTY'
  return 'US'
}

export function inferCanvasBarId(
  assetClass: AssetClass,
  symbol: string,
  explicitBarId?: string,
): string | undefined {
  if (explicitBarId) return explicitBarId
  const upper = symbol.trim().toUpperCase()
  if (assetClass === 'equity') {
    const sz = /^(\d{6})\.SZ$/.exec(upper)
    if (sz) return `eastmoney|0.${sz[1]}`
    const sh = /^(\d{6})\.(SH|SS)$/.exec(upper)
    if (sh) return `eastmoney|1.${sh[1]}`
    const bj = /^(\d{6})\.BJ$/.exec(upper)
    if (bj) return `eastmoney|0.${bj[1]}`
    const secid = /^([01]\.\d{6})$/.exec(upper)
    if (secid) return `eastmoney|${secid[1]}`
    if (upper.endsWith('=F')) return `yfinance|${upper}`
  }
  if (assetClass === 'currency') {
    const clean = upper.replace(/\//g, '')
    return `yfinance|${clean.endsWith('=X') ? clean : `${clean}=X`}`
  }
  return undefined
}

// ==================== Deterministic Figma Auto-Layout Solver ====================

export function applyAutoLayoutToNode(node: SceneNode): SceneNode {
  if (node.type === 'SECTION') {
    let changed = false
    const nextChildren = node.children.map((child) => {
      const next = applyAutoLayoutToNode(child)
      if (next !== child) changed = true
      return next
    })
    return changed ? { ...node, children: nextChildren } : node
  }

  if (node.type !== 'FRAME') {
    return node
  }

  const resolvedChildren = node.children.map((child) => applyAutoLayoutToNode(child))
  if (node.layoutMode === 'NONE') {
    const same = resolvedChildren.every((c, i) => c === node.children[i])
    return same ? node : { ...node, children: resolvedChildren }
  }

  const padL = Math.max(0, Number.isFinite(node.paddingLeft) ? node.paddingLeft : 20)
  const padR = Math.max(0, Number.isFinite(node.paddingRight) ? node.paddingRight : 20)
  const padT = Math.max(0, Number.isFinite(node.paddingTop) ? node.paddingTop : 44)
  const padB = Math.max(0, Number.isFinite(node.paddingBottom) ? node.paddingBottom : 20)
  const gap = Math.max(0, Number.isFinite(node.itemSpacing) ? node.itemSpacing : 20)
  const crossGap = Math.max(
    0,
    Number.isFinite(node.counterAxisSpacing) ? (node.counterAxisSpacing as number) : gap,
  )

  const laidOutChildren: SceneNode[] = []

  if (node.layoutMode === 'HORIZONTAL') {
    const wrap = node.layoutWrap === 'WRAP'
    const maxInnerW = Math.max(200, node.width - padL - padR)
    let cursorX = padL
    let cursorY = padT
    let rowMaxH = 0
    let maxRight = padL
    let itemsInRow = 0

    for (const child of resolvedChildren) {
      if (child.visible === false || child.type === 'CONNECTOR') {
        laidOutChildren.push(child)
        continue
      }
      if (wrap && itemsInRow > 0 && cursorX - padL + child.width > maxInnerW) {
        cursorX = padL
        cursorY += rowMaxH + crossGap
        rowMaxH = 0
        itemsInRow = 0
      }
      const nextChild =
        child.x === cursorX && child.y === cursorY
          ? child
          : { ...child, x: cursorX, y: cursorY }
      laidOutChildren.push(nextChild)
      cursorX += child.width + gap
      if (nextChild.x + nextChild.width > maxRight) {
        maxRight = nextChild.x + nextChild.width
      }
      if (child.height > rowMaxH) {
        rowMaxH = child.height
      }
      itemsInRow += 1
    }

    const contentRight = itemsInRow > 0 || maxRight > padL ? maxRight + padR : node.width
    const contentBottom = itemsInRow > 0 || rowMaxH > 0 ? cursorY + rowMaxH + padB : node.height

    const nextWidth = wrap
      ? Math.max(320, node.primaryAxisSizingMode === 'FIXED' ? node.width : Math.max(node.width, contentRight))
      : node.primaryAxisSizingMode === 'AUTO'
        ? Math.max(240, contentRight)
        : node.width

    const nextHeight =
      node.counterAxisSizingMode === 'AUTO' || (wrap && node.primaryAxisSizingMode === 'AUTO')
        ? Math.max(160, contentBottom)
        : node.height

    return {
      ...node,
      width: nextWidth,
      height: nextHeight,
      children: laidOutChildren,
    }
  }

  // VERTICAL Auto-Layout
  const wrap = node.layoutWrap === 'WRAP'
  const maxInnerH = Math.max(200, node.height - padT - padB)
  let cursorX = padL
  let cursorY = padT
  let colMaxW = 0
  let maxBottom = padT
  let itemsInCol = 0

  for (const child of resolvedChildren) {
    if (child.visible === false || child.type === 'CONNECTOR') {
      laidOutChildren.push(child)
      continue
    }
    if (wrap && itemsInCol > 0 && cursorY - padT + child.height > maxInnerH) {
      cursorY = padT
      cursorX += colMaxW + crossGap
      colMaxW = 0
      itemsInCol = 0
    }
    const nextChild =
      child.x === cursorX && child.y === cursorY
        ? child
        : { ...child, x: cursorX, y: cursorY }
    laidOutChildren.push(nextChild)
    cursorY += child.height + gap
    if (nextChild.y + nextChild.height > maxBottom) {
      maxBottom = nextChild.y + nextChild.height
    }
    if (child.width > colMaxW) {
      colMaxW = child.width
    }
    itemsInCol += 1
  }

  const contentBottom = itemsInCol > 0 || maxBottom > padT ? maxBottom + padB : node.height
  const contentRight = itemsInCol > 0 || colMaxW > 0 ? cursorX + colMaxW + padR : node.width

  const nextHeight = wrap
    ? Math.max(240, node.primaryAxisSizingMode === 'FIXED' ? node.height : Math.max(node.height, contentBottom))
    : node.primaryAxisSizingMode === 'AUTO'
      ? Math.max(180, contentBottom)
      : node.height

  const nextWidth =
    node.counterAxisSizingMode === 'AUTO' || (wrap && node.primaryAxisSizingMode === 'AUTO')
      ? Math.max(240, contentRight)
      : node.width

  return {
    ...node,
    width: nextWidth,
    height: nextHeight,
    children: laidOutChildren,
  }
}

export function applyAutoLayoutToPage(page: CanvasPageNode): CanvasPageNode {
  let changed = false
  const nextChildren = page.children.map((child) => {
    const next = applyAutoLayoutToNode(child)
    if (next !== child) changed = true
    return next
  })
  return changed ? { ...page, children: nextChildren } : page
}

export function applyAutoLayoutToDocument(doc: CanvasDocumentV2): CanvasDocumentV2 {
  let changed = false
  const nextPages = doc.children.map((page) => {
    const next = applyAutoLayoutToPage(page)
    if (next !== page) changed = true
    return next
  })
  return changed ? { ...doc, children: nextPages } : doc
}

// ==================== World Coordinate Flattening & Tree Queries ====================

export interface FlattenedSceneEntry {
  readonly node: SceneNode
  readonly parentId: string | null
  readonly parentType: 'CANVAS' | 'SECTION' | 'FRAME'
  readonly depth: number
  readonly worldX: number
  readonly worldY: number
  readonly width: number
  readonly height: number
  /** True when parent is a `FRAME` with active Auto-Layout (`layoutMode !== 'NONE'`). */
  readonly autoLayoutChild: boolean
}

export function flattenPageScene(page: CanvasPageNode): FlattenedSceneEntry[] {
  const out: FlattenedSceneEntry[] = []

  const visit = (
    nodes: readonly SceneNode[],
    parentId: string | null,
    parentType: 'CANVAS' | 'SECTION' | 'FRAME',
    offsetX: number,
    offsetY: number,
    depth: number,
    autoLayoutChild: boolean,
  ) => {
    for (const node of nodes) {
      if (node.visible === false) continue
      const worldX = offsetX + node.x
      const worldY = offsetY + node.y
      out.push({
        node,
        parentId,
        parentType,
        depth,
        worldX,
        worldY,
        width: node.width,
        height: node.height,
        autoLayoutChild,
      })
      if (isContainerSceneNode(node) && node.children.length > 0) {
        const childAuto = node.type === 'FRAME' && node.layoutMode !== 'NONE'
        visit(node.children, node.id, node.type, worldX, worldY, depth + 1, childAuto)
      }
    }
  }

  visit(page.children, null, 'CANVAS', 0, 0, 0, false)
  return out
}

export function buildWorldRectMap(
  entries: readonly FlattenedSceneEntry[],
): Map<string, { worldX: number; worldY: number; width: number; height: number; parentId: string | null }> {
  const map = new Map<
    string,
    { worldX: number; worldY: number; width: number; height: number; parentId: string | null }
  >()
  for (const e of entries) {
    map.set(e.node.id, {
      worldX: e.worldX,
      worldY: e.worldY,
      width: e.width,
      height: e.height,
      parentId: e.parentId,
    })
  }
  return map
}

export function findSceneNodeInList(
  nodes: readonly SceneNode[],
  id: string,
  parentId: string | null = null,
): { node: SceneNode; parentId: string | null; index: number } | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]!
    if (n.id === id) {
      return { node: n, parentId, index: i }
    }
    if (isContainerSceneNode(n)) {
      const hit = findSceneNodeInList(n.children, id, n.id)
      if (hit) return hit
    }
  }
  return null
}

export function mapSceneTree(
  nodes: readonly SceneNode[],
  mapper: (node: SceneNode, parentId: string | null) => SceneNode,
  parentId: string | null = null,
): SceneNode[] {
  let changed = false
  const next = nodes.map((node) => {
    let current = node
    if (isContainerSceneNode(current)) {
      const nextChildren = mapSceneTree(current.children, mapper, current.id)
      if (nextChildren !== current.children) {
        current = { ...current, children: nextChildren }
      }
    }
    const mapped = mapper(current, parentId)
    if (mapped !== node) changed = true
    return mapped
  })
  return changed ? next : (nodes as SceneNode[])
}

export function removeSceneNodesById(
  nodes: readonly SceneNode[],
  removeIds: ReadonlySet<string>,
): SceneNode[] {
  const out: SceneNode[] = []
  for (const node of nodes) {
    if (removeIds.has(node.id)) continue
    if (node.type === 'CONNECTOR') {
      const startRemoved =
        'endpointNodeId' in node.connectorStart &&
        removeIds.has(node.connectorStart.endpointNodeId)
      const endRemoved =
        'endpointNodeId' in node.connectorEnd &&
        removeIds.has(node.connectorEnd.endpointNodeId)
      if (startRemoved || endRemoved) continue
    }
    if (isContainerSceneNode(node)) {
      out.push({
        ...node,
        children: removeSceneNodesById(node.children, removeIds),
      })
    } else {
      out.push(node)
    }
  }
  return out
}

export function countPageSceneNodes(nodes: readonly SceneNode[]): number {
  let total = 0
  for (const n of nodes) {
    total += 1
    if (isContainerSceneNode(n)) {
      total += countPageSceneNodes(n.children)
    }
  }
  return total
}

// ==================== Magnetic Connector Geometry Solver ====================

export type ResolvedPortSide = 'TOP' | 'RIGHT' | 'BOTTOM' | 'LEFT'

export interface ResolvedConnectorGeometry {
  readonly startX: number
  readonly startY: number
  readonly startSide: ResolvedPortSide
  readonly endX: number
  readonly endY: number
  readonly endSide: ResolvedPortSide
  readonly pathD: string
  readonly midX: number
  readonly midY: number
}

function portAnchorOnBox(
  box: { worldX: number; worldY: number; width: number; height: number },
  side: ResolvedPortSide,
): { x: number; y: number } {
  switch (side) {
    case 'TOP':
      return { x: box.worldX + box.width / 2, y: box.worldY }
    case 'BOTTOM':
      return { x: box.worldX + box.width / 2, y: box.worldY + box.height }
    case 'LEFT':
      return { x: box.worldX, y: box.worldY + box.height / 2 }
    case 'RIGHT':
      return { x: box.worldX + box.width, y: box.worldY + box.height / 2 }
  }
}

function sideUnitNormal(side: ResolvedPortSide): { nx: number; ny: number } {
  switch (side) {
    case 'TOP':
      return { nx: 0, ny: -1 }
    case 'BOTTOM':
      return { nx: 0, ny: 1 }
    case 'LEFT':
      return { nx: -1, ny: 0 }
    case 'RIGHT':
      return { nx: 1, ny: 0 }
  }
}

function chooseAutoSides(
  startBox: { worldX: number; worldY: number; width: number; height: number } | null,
  endBox: { worldX: number; worldY: number; width: number; height: number } | null,
  fallbackStart: { x: number; y: number },
  fallbackEnd: { x: number; y: number },
): { startSide: ResolvedPortSide; endSide: ResolvedPortSide } {
  const scx = startBox ? startBox.worldX + startBox.width / 2 : fallbackStart.x
  const scy = startBox ? startBox.worldY + startBox.height / 2 : fallbackStart.y
  const ecx = endBox ? endBox.worldX + endBox.width / 2 : fallbackEnd.x
  const ecy = endBox ? endBox.worldY + endBox.height / 2 : fallbackEnd.y
  const dx = ecx - scx
  const dy = ecy - scy

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { startSide: 'RIGHT', endSide: 'LEFT' }
      : { startSide: 'LEFT', endSide: 'RIGHT' }
  }
  return dy >= 0
    ? { startSide: 'BOTTOM', endSide: 'TOP' }
    : { startSide: 'TOP', endSide: 'BOTTOM' }
}

export function resolveConnectorGeometry(
  connector: CanvasConnectorSceneNode,
  worldMap: ReadonlyMap<
    string,
    { worldX: number; worldY: number; width: number; height: number }
  >,
): ResolvedConnectorGeometry | null {
  const startBox =
    'endpointNodeId' in connector.connectorStart
      ? worldMap.get(connector.connectorStart.endpointNodeId) ?? null
      : null
  const endBox =
    'endpointNodeId' in connector.connectorEnd
      ? worldMap.get(connector.connectorEnd.endpointNodeId) ?? null
      : null

  if ('endpointNodeId' in connector.connectorStart && !startBox) return null
  if ('endpointNodeId' in connector.connectorEnd && !endBox) return null

  const fallbackStart =
    'position' in connector.connectorStart
      ? connector.connectorStart.position
      : { x: 0, y: 0 }
  const fallbackEnd =
    'position' in connector.connectorEnd
      ? connector.connectorEnd.position
      : { x: 0, y: 0 }

  const auto = chooseAutoSides(startBox, endBox, fallbackStart, fallbackEnd)

  const startSide: ResolvedPortSide =
    'endpointNodeId' in connector.connectorStart &&
    connector.connectorStart.magnet &&
    connector.connectorStart.magnet !== 'AUTO'
      ? connector.connectorStart.magnet
      : auto.startSide

  const endSide: ResolvedPortSide =
    'endpointNodeId' in connector.connectorEnd &&
    connector.connectorEnd.magnet &&
    connector.connectorEnd.magnet !== 'AUTO'
      ? connector.connectorEnd.magnet
      : auto.endSide

  const startPt = startBox ? portAnchorOnBox(startBox, startSide) : fallbackStart
  const endPt = endBox ? portAnchorOnBox(endBox, endSide) : fallbackEnd

  const dist = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y)

  if (connector.connectorLineType === 'STRAIGHT') {
    return {
      startX: startPt.x,
      startY: startPt.y,
      startSide,
      endX: endPt.x,
      endY: endPt.y,
      endSide,
      pathD: `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} L ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`,
      midX: (startPt.x + endPt.x) / 2,
      midY: (startPt.y + endPt.y) / 2,
    }
  }

  if (connector.connectorLineType === 'ELBOWED') {
    const horizontalPrimary = startSide === 'LEFT' || startSide === 'RIGHT'
    if (horizontalPrimary) {
      const midX = (startPt.x + endPt.x) / 2
      return {
        startX: startPt.x,
        startY: startPt.y,
        startSide,
        endX: endPt.x,
        endY: endPt.y,
        endSide,
        pathD: `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} L ${midX.toFixed(1)} ${startPt.y.toFixed(1)} L ${midX.toFixed(1)} ${endPt.y.toFixed(1)} L ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`,
        midX,
        midY: (startPt.y + endPt.y) / 2,
      }
    }
    const midY = (startPt.y + endPt.y) / 2
    return {
      startX: startPt.x,
      startY: startPt.y,
      startSide,
      endX: endPt.x,
      endY: endPt.y,
      endSide,
      pathD: `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} L ${startPt.x.toFixed(1)} ${midY.toFixed(1)} L ${endPt.x.toFixed(1)} ${midY.toFixed(1)} L ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`,
      midX: (startPt.x + endPt.x) / 2,
      midY,
    }
  }

  // Default: CURVED cubic Bezier along magnetic port normals
  const tension = Math.max(44, Math.min(180, dist * 0.42))
  const n1 = sideUnitNormal(startSide)
  const n2 = sideUnitNormal(endSide)
  const c1x = startPt.x + n1.nx * tension
  const c1y = startPt.y + n1.ny * tension
  const c2x = endPt.x + n2.nx * tension
  const c2y = endPt.y + n2.ny * tension
  // Evaluate cubic Bezier at t = 0.5 for exact label pill anchor
  const midX = 0.125 * startPt.x + 0.375 * c1x + 0.375 * c2x + 0.125 * endPt.x
  const midY = 0.125 * startPt.y + 0.375 * c1y + 0.375 * c2y + 0.125 * endPt.y

  return {
    startX: startPt.x,
    startY: startPt.y,
    startSide,
    endX: endPt.x,
    endY: endPt.y,
    endSide,
    pathD: `M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${endPt.x.toFixed(1)} ${endPt.y.toFixed(1)}`,
    midX,
    midY,
  }
}

// ==================== Starter v2 Desk & Lossless v1 -> v2 Migration ====================

export function getActiveCanvasPageV2(doc: CanvasDocumentV2): CanvasPageNode {
  return doc.children.find((p) => p.id === doc.activePageId) ?? doc.children[0]!
}

function convertLegacyV1Node(raw: Record<string, unknown>, dx = 0, dy = 0): SceneNode | null {
  const id = typeof raw.id === 'string' && raw.id ? raw.id : `node-${Math.random().toString(36).slice(2, 8)}`
  const kind = raw.kind
  const x = (typeof raw.x === 'number' && Number.isFinite(raw.x) ? raw.x : 0) - dx
  const y = (typeof raw.y === 'number' && Number.isFinite(raw.y) ? raw.y : 0) - dy
  const width =
    typeof raw.w === 'number' && Number.isFinite(raw.w)
      ? raw.w
      : typeof raw.width === 'number' && Number.isFinite(raw.width)
        ? raw.width
        : 360
  const height =
    typeof raw.h === 'number' && Number.isFinite(raw.h)
      ? raw.h
      : typeof raw.height === 'number' && Number.isFinite(raw.height)
        ? raw.height
        : 260

  const channel: CanvasChannelColor =
    raw.channel === 'emerald' ||
    raw.channel === 'blue' ||
    raw.channel === 'violet' ||
    raw.channel === 'amber'
      ? raw.channel
      : 'none'

  if (kind === 'kline') {
    const symbol = typeof raw.symbol === 'string' && raw.symbol ? raw.symbol : 'NVDA'
    const assetClass: AssetClass =
      raw.assetClass === 'crypto' ||
      raw.assetClass === 'currency' ||
      raw.assetClass === 'commodity'
        ? raw.assetClass
        : 'equity'
    const barId = typeof raw.barId === 'string' && raw.barId ? raw.barId : inferCanvasBarId(assetClass, symbol)
    const tag = typeof raw.tag === 'string' && raw.tag ? raw.tag : inferCanvasAssetTag(assetClass, symbol, barId)
    const interval: OverviewInterval =
      raw.interval === '5m' ||
      raw.interval === '15m' ||
      raw.interval === '1h' ||
      raw.interval === '4h' ||
      raw.interval === '1d'
        ? raw.interval
        : '1d'

    return {
      id,
      type: 'INSTANCE',
      name: `${symbol} K-Line`,
      x,
      y,
      width,
      height,
      componentKey: 'market.kline',
      componentProperties: {
        symbol,
        name: typeof raw.name === 'string' && raw.name ? raw.name : symbol,
        assetClass,
        ...(barId ? { barId } : {}),
        tag,
        interval,
        showMa20: raw.showMa20 !== false,
        channel,
        ...(typeof raw.draftOrderPrice === 'number' ? { draftOrderPrice: raw.draftOrderPrice } : {}),
        ...(raw.draftOrderSide === 'BUY' || raw.draftOrderSide === 'SELL'
          ? { draftOrderSide: raw.draftOrderSide }
          : {}),
      },
    }
  }

  if (kind === 'widget-scanner') {
    const preset =
      raw.preset === 'active' ||
      raw.preset === 'gainers' ||
      raw.preset === 'losers' ||
      raw.preset === 'crypto' ||
      raw.preset === 'cn_ashares' ||
      raw.preset === 'watchlist'
        ? raw.preset
        : 'gainers'
    return {
      id,
      type: 'INSTANCE',
      name: 'Live Movers Scanner',
      x,
      y,
      width,
      height,
      componentKey: 'market.scanner',
      componentProperties: { preset, channel },
    }
  }

  if (kind === 'widget-heatmap') {
    const lens =
      raw.lens === 'sectors' || raw.lens === 'movers' || raw.lens === 'cross_asset'
        ? raw.lens
        : 'sectors'
    return {
      id,
      type: 'INSTANCE',
      name: 'Sector & Asset Heatmap',
      x,
      y,
      width,
      height,
      componentKey: 'market.heatmap',
      componentProperties: { lens, channel },
    }
  }

  if (kind === 'widget-wire') {
    return {
      id,
      type: 'INSTANCE',
      name: 'Market News Wire',
      x,
      y,
      width,
      height,
      componentKey: 'market.wire',
      componentProperties: {
        onlyImportant: Boolean(raw.onlyImportant),
        channel,
      },
    }
  }

  if (kind === 'note') {
    const tone: CanvasNoteTone =
      raw.tone === 'amber' || raw.tone === 'blue' || raw.tone === 'emerald' || raw.tone === 'slate'
        ? raw.tone
        : 'amber'
    return {
      id,
      type: 'STICKY',
      name: typeof raw.title === 'string' ? raw.title : 'Thesis Note',
      x,
      y,
      width,
      height,
      text: {
        characters: typeof raw.markdown === 'string' ? raw.markdown : '',
      },
      tone,
    }
  }

  return null
}

function migrateLegacyV1Page(rawPage: Record<string, unknown>, idx: number): CanvasPageNode {
  const id = typeof rawPage.id === 'string' && rawPage.id ? rawPage.id : `page-${idx + 1}`
  const name = typeof rawPage.name === 'string' && rawPage.name ? rawPage.name : `Page ${idx + 1}`
  const vpRaw = (rawPage.viewport ?? {}) as Partial<CanvasViewport>
  const viewport: CanvasViewport = {
    x: typeof vpRaw.x === 'number' && Number.isFinite(vpRaw.x) ? vpRaw.x : 0,
    y: typeof vpRaw.y === 'number' && Number.isFinite(vpRaw.y) ? vpRaw.y : 0,
    zoom: typeof vpRaw.zoom === 'number' && Number.isFinite(vpRaw.zoom) && vpRaw.zoom > 0 ? vpRaw.zoom : 0.85,
  }

  const rawNodes = Array.isArray(rawPage.nodes)
    ? (rawPage.nodes as Array<Record<string, unknown>>)
    : []

  const sections: CanvasSectionSceneNode[] = []
  const others: Array<Record<string, unknown>> = []

  for (const item of rawNodes) {
    if (!item || typeof item !== 'object') continue
    if (item.kind === 'section') {
      const accent: CanvasSectionAccent =
        item.accent === 'emerald' ||
        item.accent === 'blue' ||
        item.accent === 'violet' ||
        item.accent === 'amber'
          ? item.accent
          : 'slate'
      sections.push({
        id: typeof item.id === 'string' && item.id ? item.id : `section-${sections.length + 1}`,
        type: 'SECTION',
        name: typeof item.title === 'string' && item.title ? item.title : 'Section',
        x: typeof item.x === 'number' && Number.isFinite(item.x) ? item.x : 0,
        y: typeof item.y === 'number' && Number.isFinite(item.y) ? item.y : 0,
        width: typeof item.w === 'number' && Number.isFinite(item.w) ? item.w : 640,
        height: typeof item.h === 'number' && Number.isFinite(item.h) ? item.h : 420,
        accent,
        children: [],
      })
    } else {
      others.push(item)
    }
  }

  const rootChildren: SceneNode[] = [...sections]

  for (const item of others) {
    const ix = typeof item.x === 'number' && Number.isFinite(item.x) ? item.x : 0
    const iy = typeof item.y === 'number' && Number.isFinite(item.y) ? item.y : 0
    const iw = typeof item.w === 'number' && Number.isFinite(item.w) ? item.w : 360
    const ih = typeof item.h === 'number' && Number.isFinite(item.h) ? item.h : 260
    const cx = ix + iw / 2
    const cy = iy + ih / 2

    const parentSection = sections.find(
      (sec) =>
        cx >= sec.x &&
        cx <= sec.x + sec.width &&
        cy >= sec.y &&
        cy <= sec.y + sec.height,
    )

    if (parentSection) {
      const converted = convertLegacyV1Node(item, parentSection.x, parentSection.y)
      if (converted) parentSection.children.push(converted)
    } else {
      const converted = convertLegacyV1Node(item, 0, 0)
      if (converted) rootChildren.push(converted)
    }
  }

  return {
    id,
    type: 'CANVAS',
    name,
    viewport,
    selection: [],
    children: rootChildren,
  }
}

export function isCanvasDocumentV2(raw: unknown): raw is CanvasDocumentV2 {
  if (!raw || typeof raw !== 'object') return false
  const doc = raw as Partial<CanvasDocumentV2>
  return (
    doc.schemaVersion === 2 &&
    doc.type === 'DOCUMENT' &&
    Array.isArray(doc.children) &&
    doc.children.length > 0 &&
    doc.children.every(
      (p) =>
        p &&
        typeof p === 'object' &&
        p.type === 'CANVAS' &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        Array.isArray(p.children) &&
        p.viewport != null &&
        Number.isFinite(p.viewport.x) &&
        Number.isFinite(p.viewport.y) &&
        Number.isFinite(p.viewport.zoom) &&
        p.viewport.zoom > 0,
    )
  )
}

export function migrateToCanvasDocumentV2(raw: unknown): CanvasDocumentV2 | null {
  if (!raw || typeof raw !== 'object') return null

  const unwrapped =
    'document' in (raw as Record<string, unknown>) &&
    (raw as { document?: unknown }).document &&
    typeof (raw as { document?: unknown }).document === 'object'
      ? (raw as { document: unknown }).document
      : raw

  if (isCanvasDocumentV2(unwrapped)) {
    const hasActive = unwrapped.children.some((p) => p.id === unwrapped.activePageId)
    const normalized: CanvasDocumentV2 = {
      ...unwrapped,
      schemaVersion: 2,
      id: unwrapped.id || '0:0',
      type: 'DOCUMENT',
      name: unwrapped.name || 'OpenAlice Trading Canvas',
      revision:
        typeof unwrapped.revision === 'number' &&
        Number.isFinite(unwrapped.revision) &&
        unwrapped.revision >= 1
          ? Math.floor(unwrapped.revision)
          : 1,
      activePageId: hasActive ? unwrapped.activePageId : unwrapped.children[0]!.id,
      updatedAt:
        typeof unwrapped.updatedAt === 'string' && unwrapped.updatedAt
          ? unwrapped.updatedAt
          : new Date().toISOString(),
    }
    return applyAutoLayoutToDocument(normalized)
  }

  // Check Legacy V1 (`{ version: 1, activePageId, pages: [...] }`)
  const v1 = unwrapped as {
    version?: unknown
    activePageId?: unknown
    pages?: unknown
    updatedAt?: unknown
  }
  if (v1.version === 1 && Array.isArray(v1.pages) && v1.pages.length > 0) {
    const pages = (v1.pages as Array<Record<string, unknown>>).map((p, idx) =>
      migrateLegacyV1Page(p, idx),
    )
    const requestedActive = typeof v1.activePageId === 'string' ? v1.activePageId : ''
    const activePageId = pages.some((p) => p.id === requestedActive)
      ? requestedActive
      : pages[0]!.id
    return applyAutoLayoutToDocument({
      schemaVersion: 2,
      id: '0:0',
      type: 'DOCUMENT',
      name: 'OpenAlice Trading Canvas',
      revision: 1,
      activePageId,
      children: pages,
      lastViewportCommand: null,
      updatedAt:
        typeof v1.updatedAt === 'string' && v1.updatedAt
          ? v1.updatedAt
          : new Date().toISOString(),
    })
  }

  return null
}

interface SeedAssetSpec {
  symbol: string
  name: string
  assetClass: AssetClass
  barId?: string
  tag: string
}

const DEFAULT_MAIN_DESK_SEEDS: ReadonlyArray<SeedAssetSpec> = [
  {
    symbol: 'NVDA',
    name: 'NVIDIA Corp.',
    assetClass: 'equity',
    barId: 'yfinance|NVDA',
    tag: 'US',
  },
  {
    symbol: 'BTC-USD',
    name: 'Bitcoin / USD',
    assetClass: 'crypto',
    barId: 'yfinance|BTC-USD',
    tag: 'CRYPTO',
  },
  {
    symbol: 'SPY',
    name: 'S&P 500 ETF',
    assetClass: 'equity',
    barId: 'yfinance|SPY',
    tag: 'US',
  },
  {
    symbol: 'GC=F',
    name: 'Gold Futures',
    assetClass: 'equity',
    barId: 'yfinance|GC=F',
    tag: 'CMDTY',
  },
]

const MACRO_PAGE_SEEDS: ReadonlyArray<SeedAssetSpec> = [
  {
    symbol: 'SPY',
    name: 'S&P 500 ETF',
    assetClass: 'equity',
    barId: 'yfinance|SPY',
    tag: 'US',
  },
  {
    symbol: 'QQQ',
    name: 'Nasdaq 100 ETF',
    assetClass: 'equity',
    barId: 'yfinance|QQQ',
    tag: 'US',
  },
  {
    symbol: 'BTC-USD',
    name: 'Bitcoin / USD',
    assetClass: 'crypto',
    barId: 'yfinance|BTC-USD',
    tag: 'CRYPTO',
  },
  {
    symbol: 'EURUSD',
    name: 'EUR / USD',
    assetClass: 'currency',
    barId: 'yfinance|EURUSD=X',
    tag: 'FX',
  },
]

export function createStarterCanvasDocumentV2(
  watchlistSeeds?: ReadonlyArray<{
    symbol: string
    name?: string
    assetClass: AssetClass
    barId?: string
    tag?: string
  }>,
): CanvasDocumentV2 {
  const picked: SeedAssetSpec[] = []
  const seen = new Set<string>()

  for (const seed of watchlistSeeds ?? []) {
    const symbol = seed.symbol.trim()
    if (!symbol) continue
    const key = `${seed.assetClass}:${symbol.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    const barId = inferCanvasBarId(seed.assetClass, symbol, seed.barId)
    picked.push({
      symbol,
      name: seed.name?.trim() || symbol,
      assetClass: seed.assetClass,
      ...(barId ? { barId } : {}),
      tag: seed.tag || inferCanvasAssetTag(seed.assetClass, symbol, barId),
    })
    if (picked.length >= 4) break
  }

  for (const fallback of DEFAULT_MAIN_DESK_SEEDS) {
    if (picked.length >= 4) break
    const key = `${fallback.assetClass}:${fallback.symbol.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    picked.push(fallback)
  }

  const mainKlines: KlineInstanceNode[] = picked.slice(0, 4).map((item, idx) => ({
    id: `kline-main-${idx + 1}`,
    type: 'INSTANCE',
    name: `${item.symbol} K-Line`,
    x: 0,
    y: 0,
    width: 460,
    height: 280,
    componentKey: 'market.kline',
    componentProperties: {
      symbol: item.symbol,
      name: item.name,
      assetClass: item.assetClass,
      ...(item.barId ? { barId: item.barId } : {}),
      tag: item.tag,
      interval: '1d',
      showMa20: true,
      channel: idx === 0 ? 'emerald' : 'none',
    },
  }))

  const macroKlines: KlineInstanceNode[] = MACRO_PAGE_SEEDS.map((item, idx) => ({
    id: `kline-macro-${idx + 1}`,
    type: 'INSTANCE',
    name: `${item.symbol} K-Line`,
    x: 0,
    y: 0,
    width: 460,
    height: 280,
    componentKey: 'market.kline',
    componentProperties: {
      symbol: item.symbol,
      name: item.name,
      assetClass: item.assetClass,
      ...(item.barId ? { barId: item.barId } : {}),
      tag: item.tag,
      interval: '1d',
      showMa20: true,
      channel: idx === 0 ? 'blue' : 'none',
    },
  }))

  const page1: CanvasPageNode = {
    id: 'page-main-desk',
    type: 'CANVAS',
    name: 'Main Trading Desk',
    viewport: { x: 0, y: 0, zoom: 0.85 },
    selection: [],
    children: [
      {
        id: 'section-core-focus',
        type: 'SECTION',
        name: 'Core Watchlist & Focus',
        x: 20,
        y: 20,
        width: 1004,
        height: 676,
        accent: 'emerald',
        children: [
          {
            id: 'frame-core-grid',
            type: 'FRAME',
            name: 'Auto-Layout Focus Grid',
            x: 12,
            y: 44,
            width: 980,
            height: 620,
            layoutMode: 'HORIZONTAL',
            layoutWrap: 'WRAP',
            itemSpacing: 20,
            counterAxisSpacing: 20,
            paddingTop: 20,
            paddingRight: 20,
            paddingBottom: 20,
            paddingLeft: 20,
            primaryAxisSizingMode: 'FIXED',
            counterAxisSizingMode: 'AUTO',
            accent: 'emerald',
            children: mainKlines,
          },
        ],
      },
      {
        id: 'widget-scanner-main',
        type: 'INSTANCE',
        name: 'Live Movers Scanner',
        x: 1040,
        y: 20,
        width: 300,
        height: 420,
        componentKey: 'market.scanner',
        componentProperties: {
          preset: 'gainers',
          channel: 'emerald',
        },
      },
      {
        id: 'note-desk-thesis',
        type: 'STICKY',
        name: 'Spatial Desk Playbook',
        x: 1040,
        y: 456,
        width: 300,
        height: 240,
        text: {
          characters: [
            '- **Emerald Channel**: Click any ticker in Gainers Scanner to broadcast into linked K-lines.',
            '- **Figma Auto-Layout**: Drag or `use_canvas` into Auto-Layout Frames (`Shift+A`).',
            '- **Magnetic Connectors**: Press `X` to link catalysts & notes to K-line targets (`⌘Z` undo).',
          ].join('\n'),
        },
        tone: 'amber',
      },
      {
        id: 'connector-scanner-focus',
        type: 'CONNECTOR',
        name: 'Emerald Channel Broadcast',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        connectorStart: {
          endpointNodeId: 'widget-scanner-main',
          magnet: 'LEFT',
        },
        connectorEnd: {
          endpointNodeId: 'kline-main-1',
          magnet: 'RIGHT',
        },
        connectorLineType: 'CURVED',
        text: {
          characters: 'Emerald Link',
        },
        strokeColor: 'emerald',
        strokeWeight: 2,
      },
    ],
  }

  const page2: CanvasPageNode = {
    id: 'page-macro-cross',
    type: 'CANVAS',
    name: 'Macro & Cross-Asset',
    viewport: { x: 0, y: 0, zoom: 0.85 },
    selection: [],
    children: [
      {
        id: 'section-macro-regime',
        type: 'SECTION',
        name: 'Macro & Cross-Asset Regime',
        x: 20,
        y: 20,
        width: 1004,
        height: 676,
        accent: 'blue',
        children: [
          {
            id: 'frame-macro-grid',
            type: 'FRAME',
            name: 'Macro Auto-Layout Grid',
            x: 12,
            y: 44,
            width: 980,
            height: 620,
            layoutMode: 'HORIZONTAL',
            layoutWrap: 'WRAP',
            itemSpacing: 20,
            counterAxisSpacing: 20,
            paddingTop: 20,
            paddingRight: 20,
            paddingBottom: 20,
            paddingLeft: 20,
            primaryAxisSizingMode: 'FIXED',
            counterAxisSizingMode: 'AUTO',
            accent: 'blue',
            children: macroKlines,
          },
        ],
      },
      {
        id: 'widget-heatmap-macro',
        type: 'INSTANCE',
        name: 'Sector & Asset Heatmap',
        x: 1040,
        y: 20,
        width: 320,
        height: 676,
        componentKey: 'market.heatmap',
        componentProperties: {
          lens: 'sectors',
          channel: 'blue',
        },
      },
    ],
  }

  return applyAutoLayoutToDocument({
    schemaVersion: 2,
    id: '0:0',
    type: 'DOCUMENT',
    name: 'OpenAlice Trading Canvas',
    revision: 1,
    activePageId: page1.id,
    children: [page1, page2],
    lastViewportCommand: null,
    updatedAt: new Date().toISOString(),
  })
}
