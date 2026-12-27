import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  CandlestickChart,
  Columns3,
  Frame,
  Hand,
  LayoutGrid,
  Lock,
  Maximize2,
  Minus,
  MousePointer2,
  PanelLeftOpen,
  Plus,
  Radar,
  Redo2,
  Sparkles,
  Spline,
  StickyNote,
  Type,
  Undo2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AssetClass } from '../../api/market'
import {
  CanvasConnectorsSvgLayer,
  CanvasFrameView,
  CanvasTextView,
} from './CanvasAutoLayoutAndPrimitives'
import { CanvasKlineFrame } from './CanvasKlineFrame'
import { CanvasLeftPanel } from './CanvasLeftPanel'
import {
  CanvasHeatmapWidget,
  CanvasScannerWidget,
  CanvasWireWidget,
} from './CanvasMarketWidgets'
import { CanvasRightInspector } from './CanvasRightInspector'
import { CanvasNoteView, CanvasSectionView } from './CanvasSectionAndNote'
import {
  computeFitAllViewport,
  computeFitNodesViewport,
  getActiveCanvasPage,
  useTradingCanvasStore,
} from './store'
import {
  buildWorldRectMap,
  CANVAS_GRID_SIZE,
  CANVAS_SEMANTIC_ZOOM_THRESHOLD,
  flattenPageScene,
  isContainerSceneNode,
  isHeatmapInstanceNode,
  isKlineInstanceNode,
  isScannerInstanceNode,
  isWireInstanceNode,
  resolveConnectorGeometry,
  snapToGrid,
  type CanvasConnectorSceneNode,
  type CanvasViewport,
  type ConnectorMagnet,
  type FlattenedSceneEntry,
  type ResolvedPortSide,
  type SceneNode,
} from './types'

interface QuickAddTickerSpec {
  readonly symbol: string
  readonly name: string
  readonly assetClass: AssetClass
  readonly barId?: string
  readonly tag: string
}

const QUICK_ADD_TICKERS: readonly QuickAddTickerSpec[] = [
  { symbol: 'NVDA', name: 'NVIDIA Corporation', assetClass: 'equity', barId: 'yfinance|NVDA', tag: 'US' },
  { symbol: 'BTC-USD', name: 'Bitcoin USD', assetClass: 'crypto', barId: 'yfinance|BTC-USD', tag: 'CRYPTO' },
  { symbol: '000858.SZ', name: '五粮液', assetClass: 'equity', barId: 'eastmoney|0.000858', tag: 'CN-A' },
  { symbol: 'SPY', name: 'S&P 500 ETF', assetClass: 'equity', barId: 'yfinance|SPY', tag: 'US' },
  { symbol: 'ETH-USD', name: 'Ethereum USD', assetClass: 'crypto', barId: 'yfinance|ETH-USD', tag: 'CRYPTO' },
  { symbol: 'TSLA', name: 'Tesla, Inc.', assetClass: 'equity', barId: 'yfinance|TSLA', tag: 'US' },
  { symbol: '600519.SH', name: '贵州茅台', assetClass: 'equity', barId: 'eastmoney|1.600519', tag: 'CN-A' },
  { symbol: 'QQQ', name: 'Nasdaq 100 ETF', assetClass: 'equity', barId: 'yfinance|QQQ', tag: 'US' },
  { symbol: 'SOL-USD', name: 'Solana USD', assetClass: 'crypto', barId: 'yfinance|SOL-USD', tag: 'CRYPTO' },
  { symbol: 'GC=F', name: 'Gold Futures', assetClass: 'equity', barId: 'yfinance|GC=F', tag: 'CMDTY' },
]

const FIGMA_ZOOM_STOPS = [0.2, 0.25, 0.33, 0.5, 0.65, 0.8, 1, 1.25, 1.5, 2, 2.5] as const
const ZOOM_GLIDE_MS = 110
const PORT_SIDES: readonly ResolvedPortSide[] = ['TOP', 'RIGHT', 'BOTTOM', 'LEFT']

function pickFigmaZoomStep(currentZoom: number, direction: 1 | -1): number {
  const eps = Math.max(0.02, currentZoom * 0.08)
  if (direction > 0) {
    for (const stop of FIGMA_ZOOM_STOPS) {
      if (stop > currentZoom + eps) return stop
    }
    return FIGMA_ZOOM_STOPS[FIGMA_ZOOM_STOPS.length - 1]!
  }
  for (let i = FIGMA_ZOOM_STOPS.length - 1; i >= 0; i -= 1) {
    const stop = FIGMA_ZOOM_STOPS[i]!
    if (stop < currentZoom - eps) return stop
  }
  return FIGMA_ZOOM_STOPS[0]!
}

function shouldAnimateDiscreteZoom(): boolean {
  const mode = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE
  if (mode === 'test') return false
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    return false
  }
  if (
    typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return false
  }
  return true
}

interface MarqueeScreenBox {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

interface DraftConnectorPreview {
  readonly startX: number
  readonly startY: number
  readonly endX: number
  readonly endY: number
}

type ResizeDirection = 'se' | 'e' | 's'

function minDimensionsForSceneNode(node: SceneNode): { minW: number; minH: number } {
  switch (node.type) {
    case 'SECTION':
      return { minW: 320, minH: 240 }
    case 'FRAME':
      return { minW: 260, minH: 180 }
    case 'STICKY':
      return { minW: 220, minH: 160 }
    case 'TEXT':
      return { minW: 120, minH: 36 }
    case 'CONNECTOR':
      return { minW: 0, minH: 0 }
    case 'INSTANCE':
      switch (node.componentKey) {
        case 'market.kline':
          return { minW: 300, minH: 200 }
        case 'market.heatmap':
          return { minW: 300, minH: 240 }
        case 'market.scanner':
          return { minW: 280, minH: 240 }
        case 'market.wire':
          return { minW: 280, minH: 220 }
      }
  }
}

function portAnchorWorldPoint(
  box: { worldX: number; worldY: number; width: number; height: number },
  side: ResolvedPortSide,
): { x: number; y: number } {
  switch (side) {
    case 'TOP':
      return { x: box.worldX + box.width / 2, y: box.worldY }
    case 'RIGHT':
      return { x: box.worldX + box.width, y: box.worldY + box.height / 2 }
    case 'BOTTOM':
      return { x: box.worldX + box.width / 2, y: box.worldY + box.height }
    case 'LEFT':
      return { x: box.worldX, y: box.worldY + box.height / 2 }
  }
}

function nearestPortAnchor(
  box: { worldX: number; worldY: number; width: number; height: number },
  targetWorldX: number,
  targetWorldY: number,
): { x: number; y: number; side: ResolvedPortSide } {
  let bestSide: ResolvedPortSide = 'RIGHT'
  let bestPt = portAnchorWorldPoint(box, 'RIGHT')
  let bestDist = Infinity
  for (const side of PORT_SIDES) {
    const pt = portAnchorWorldPoint(box, side)
    const d = Math.hypot(targetWorldX - pt.x, targetWorldY - pt.y)
    if (d < bestDist) {
      bestDist = d
      bestSide = side
      bestPt = pt
    }
  }
  return { ...bestPt, side: bestSide }
}

function portPositionClass(side: ResolvedPortSide): string {
  switch (side) {
    case 'TOP':
      return 'left-1/2 -top-1.5 -translate-x-1/2'
    case 'RIGHT':
      return '-right-1.5 top-1/2 -translate-y-1/2'
    case 'BOTTOM':
      return 'left-1/2 -bottom-1.5 -translate-x-1/2'
    case 'LEFT':
      return '-left-1.5 top-1/2 -translate-y-1/2'
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest(
      'button, input, textarea, select, a, [contenteditable="true"], [data-canvas-no-drag="true"]',
    ),
  )
}

interface DropPayload {
  type?: string
  kind?: string
  symbol?: string
  name?: string
  assetClass?: AssetClass
  barId?: string
  tag?: string
}

interface CanvasNodesLayerProps {
  readonly sectionEntries: ReadonlyArray<FlattenedSceneEntry>
  readonly frameEntries: ReadonlyArray<FlattenedSceneEntry>
  readonly foregroundEntries: ReadonlyArray<FlattenedSceneEntry>
  readonly connectorNodes: ReadonlyArray<CanvasConnectorSceneNode>
  readonly worldRectMap: ReadonlyMap<
    string,
    { worldX: number; worldY: number; width: number; height: number; parentId: string | null }
  >
  readonly selectedIds: ReadonlyArray<string>
  readonly editingNodeId: string | null
  readonly isBirdseye: boolean
  readonly showConnectorPorts: boolean
  readonly draftConnector: DraftConnectorPreview | null
  readonly lockedAutoLayoutDragId: string | null
  readonly onNodeMouseDown: (
    e: ReactMouseEvent<HTMLDivElement>,
    entry: FlattenedSceneEntry,
  ) => void
  readonly onResizeMouseDown: (
    e: ReactMouseEvent<HTMLDivElement>,
    entry: FlattenedSceneEntry,
    dir: ResizeDirection,
  ) => void
  readonly onPortMouseDown: (
    e: ReactMouseEvent<HTMLDivElement>,
    entry: FlattenedSceneEntry,
    side: ResolvedPortSide,
  ) => void
  readonly onSelectConnector: (id: string, additive?: boolean) => void
  readonly onEnterEdit: (id: string) => void
  readonly onExitEdit: (id: string) => void
}

const CanvasNodesLayer = memo(function CanvasNodesLayer({
  sectionEntries,
  frameEntries,
  foregroundEntries,
  connectorNodes,
  worldRectMap,
  selectedIds,
  editingNodeId,
  isBirdseye,
  showConnectorPorts,
  draftConnector,
  lockedAutoLayoutDragId,
  onNodeMouseDown,
  onResizeMouseDown,
  onPortMouseDown,
  onSelectConnector,
  onEnterEdit,
  onExitEdit,
}: CanvasNodesLayerProps) {
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  const renderNodeBody = (node: SceneNode, isSelected: boolean, isEditing: boolean) => {
    if (node.type === 'SECTION') {
      return <CanvasSectionView node={node} selected={isSelected} />
    }
    if (node.type === 'FRAME') {
      return <CanvasFrameView node={node} selected={isSelected} />
    }
    if (node.type === 'STICKY') {
      return <CanvasNoteView node={node} selected={isSelected} />
    }
    if (node.type === 'TEXT') {
      return (
        <CanvasTextView
          node={node}
          selected={isSelected}
          editing={isEditing}
          onEnterEdit={onEnterEdit}
          onExitEdit={onExitEdit}
        />
      )
    }
    if (isKlineInstanceNode(node)) {
      return (
        <CanvasKlineFrame
          node={node}
          isBirdseye={isBirdseye}
          selected={isSelected}
          editing={isEditing}
          onEnterEdit={onEnterEdit}
          onExitEdit={onExitEdit}
        />
      )
    }
    if (isScannerInstanceNode(node)) {
      return <CanvasScannerWidget node={node} />
    }
    if (isHeatmapInstanceNode(node)) {
      return <CanvasHeatmapWidget node={node} />
    }
    if (isWireInstanceNode(node)) {
      return <CanvasWireWidget node={node} />
    }
    return null
  }

  const renderEntryWrapper = (entry: FlattenedSceneEntry, zClass: string) => {
    const { node } = entry
    const isSelected = selectedSet.has(node.id)
    const isEditing = editingNodeId === node.id
    const showLockHint = lockedAutoLayoutDragId === node.id

    return (
      <div
        key={node.id}
        data-canvas-node-id={node.id}
        data-canvas-node-type={node.type}
        data-canvas-auto-layout-child={entry.autoLayoutChild ? 'true' : undefined}
        data-testid={`canvas-node-${node.id}`}
        onMouseDown={(e) => onNodeMouseDown(e, entry)}
        style={{
          left: `${entry.worldX}px`,
          top: `${entry.worldY}px`,
          width: `${entry.width}px`,
          height: `${entry.height}px`,
          ...(isSelected
            ? {
                boxShadow:
                  '0 0 0 2px var(--primary), 0 12px 28px -8px color-mix(in srgb, var(--shadow-color) 38%, transparent)',
              }
            : {}),
        }}
        className={`group/node absolute ${isEditing ? 'z-20' : zClass} rounded-xl ${
          isSelected ? 'ring-2 ring-primary' : ''
        }`}
      >
        {renderNodeBody(node, isSelected, isEditing)}

        {showLockHint && (
          <div
            aria-hidden
            className="pointer-events-none absolute left-1/2 -top-7 z-40 inline-flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-md border border-primary/40 bg-card/95 px-2 py-0.5 text-[10px] font-semibold text-primary shadow-sm"
          >
            <Lock className="h-2.5 w-2.5" />
            <span>Auto-Layout</span>
          </div>
        )}

        {showConnectorPorts && (
          <>
            {PORT_SIDES.map((side) => (
              <div
                key={side}
                data-canvas-port={side}
                data-canvas-port-node-id={node.id}
                data-testid={`canvas-port-${node.id}-${side}`}
                onMouseDown={(e) => onPortMouseDown(e, entry, side)}
                className={`absolute ${portPositionClass(side)} z-40 flex h-3.5 w-3.5 cursor-crosshair items-center justify-center rounded-full border-2 border-background bg-primary shadow-sm transition-transform hover:scale-125`}
              />
            ))}
          </>
        )}

        {isSelected && !showConnectorPorts && (
          <>
            {/* Figma crisp corner handles */}
            <span
              aria-hidden
              className="pointer-events-none absolute -left-1.5 -top-1.5 z-30 h-2.5 w-2.5 rounded-[2px] border-2 border-primary bg-background shadow-sm"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute -right-1.5 -top-1.5 z-30 h-2.5 w-2.5 rounded-[2px] border-2 border-primary bg-background shadow-sm"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute -bottom-1.5 -left-1.5 z-30 h-2.5 w-2.5 rounded-[2px] border-2 border-primary bg-background shadow-sm"
            />

            {/* Interactive Right Edge Resize Handle */}
            <div
              data-canvas-resize-handle="e"
              onMouseDown={(e) => onResizeMouseDown(e, entry, 'e')}
              className="absolute -right-1.5 top-3 bottom-3 z-30 w-3 cursor-ew-resize"
            />

            {/* Interactive Bottom Edge Resize Handle */}
            <div
              data-canvas-resize-handle="s"
              onMouseDown={(e) => onResizeMouseDown(e, entry, 's')}
              className="absolute -bottom-1.5 left-3 right-3 z-30 h-3 cursor-ns-resize"
            />

            {/* Interactive Bottom-Right Corner Resize Handle */}
            <div
              data-testid={`canvas-resize-se-${node.id}`}
              data-canvas-resize-handle="se"
              onMouseDown={(e) => onResizeMouseDown(e, entry, 'se')}
              className="absolute -bottom-2 -right-2 z-30 flex h-4 w-4 cursor-nwse-resize items-center justify-center"
            >
              <span className="h-2.5 w-2.5 rounded-[2px] border-2 border-primary bg-background shadow-sm" />
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <>
      {sectionEntries.map((entry) => renderEntryWrapper(entry, 'z-0'))}
      {frameEntries.map((entry) => renderEntryWrapper(entry, 'z-[5]'))}
      {foregroundEntries.map((entry) => renderEntryWrapper(entry, 'z-10'))}
      <div className="pointer-events-none absolute left-0 top-0 z-[15]">
        <CanvasConnectorsSvgLayer
          connectors={connectorNodes}
          worldRectMap={worldRectMap}
          selectedIds={selectedIds}
          draftConnector={draftConnector}
          onSelectConnector={onSelectConnector}
        />
      </div>
    </>
  )
})

export function TradingCanvasWorkbench() {
  const { t } = useTranslation()
  const dotPatternId = useId()

  const activePageId = useTradingCanvasStore((s) => getActiveCanvasPage(s.doc).id)
  const activePageName = useTradingCanvasStore((s) => getActiveCanvasPage(s.doc).name)
  const viewport = useTradingCanvasStore((s) => getActiveCanvasPage(s.doc).viewport)
  const pageChildren = useTradingCanvasStore((s) => getActiveCanvasPage(s.doc).children)
  const selectedIds = useTradingCanvasStore((s) => s.selectedIds)
  const editingNodeId = useTradingCanvasStore((s) => s.editingNodeId)
  const activeTool = useTradingCanvasStore((s) => s.activeTool)
  const leftPanelOpen = useTradingCanvasStore((s) => s.leftPanelOpen)
  const rightPanelOpen = useTradingCanvasStore((s) => s.rightPanelOpen)
  const hydrated = useTradingCanvasStore((s) => s.hydrated)
  const canUndo = useTradingCanvasStore((s) => s.undoStack.length > 0)
  const canRedo = useTradingCanvasStore((s) => s.redoStack.length > 0)
  const pendingViewportCommand = useTradingCanvasStore((s) => s.pendingViewportCommand)
  const lastAgentSyncAt = useTradingCanvasStore((s) => s.lastAgentSyncAt)

  const hydrate = useTradingCanvasStore((s) => s.hydrate)
  const connectLiveStream = useTradingCanvasStore((s) => s.connectLiveStream)
  const consumeViewportCommand = useTradingCanvasStore((s) => s.consumeViewportCommand)
  const undo = useTradingCanvasStore((s) => s.undo)
  const redo = useTradingCanvasStore((s) => s.redo)
  const panBy = useTradingCanvasStore((s) => s.panBy)
  const zoomAtPoint = useTradingCanvasStore((s) => s.zoomAtPoint)
  const setViewport = useTradingCanvasStore((s) => s.setViewport)
  const fitAll = useTradingCanvasStore((s) => s.fitAll)
  const setActiveTool = useTradingCanvasStore((s) => s.setActiveTool)
  const setLeftPanelOpen = useTradingCanvasStore((s) => s.setLeftPanelOpen)
  const setRightPanelOpen = useTradingCanvasStore((s) => s.setRightPanelOpen)
  const selectNode = useTradingCanvasStore((s) => s.selectNode)
  const setSelectedIds = useTradingCanvasStore((s) => s.setSelectedIds)
  const clearSelection = useTradingCanvasStore((s) => s.clearSelection)
  const setEditingNode = useTradingCanvasStore((s) => s.setEditingNode)
  const moveNodes = useTradingCanvasStore((s) => s.moveNodes)
  const resizeNode = useTradingCanvasStore((s) => s.resizeNode)
  const addKlineFrame = useTradingCanvasStore((s) => s.addKlineFrame)
  const addWidget = useTradingCanvasStore((s) => s.addWidget)
  const addSection = useTradingCanvasStore((s) => s.addSection)
  const addFrame = useTradingCanvasStore((s) => s.addFrame)
  const addNote = useTradingCanvasStore((s) => s.addNote)
  const addText = useTradingCanvasStore((s) => s.addText)

  const stageRef = useRef<HTMLDivElement>(null)
  const isSpacePressedRef = useRef(false)
  const zoomAnimFrameRef = useRef<number | null>(null)
  const zoomAnimTargetRef = useRef<number | null>(null)
  const seenAgentSyncRef = useRef<string | null>(lastAgentSyncAt)

  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 780,
  })
  const [isSpacePressed, setIsSpacePressed] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [marqueeBox, setMarqueeBox] = useState<MarqueeScreenBox | null>(null)
  const [draftConnector, setDraftConnector] = useState<DraftConnectorPreview | null>(null)
  const [lockedAutoLayoutDragId, setLockedAutoLayoutDragId] = useState<string | null>(null)
  const [showAgentBanner, setShowAgentBanner] = useState(false)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const cancelZoomGlide = useCallback(() => {
    if (zoomAnimFrameRef.current !== null) {
      window.cancelAnimationFrame(zoomAnimFrameRef.current)
      zoomAnimFrameRef.current = null
    }
    zoomAnimTargetRef.current = null
  }, [])

  useEffect(() => () => cancelZoomGlide(), [cancelZoomGlide])

  useEffect(() => {
    if (!hydrated) {
      void hydrate()
    }
  }, [hydrated, hydrate])

  // Live Agent SSE Stream subscription
  useEffect(() => {
    const disconnect = connectLiveStream()
    return disconnect
  }, [connectLiveStream])

  // Show sleek floating notification pill for 3.5s whenever lastAgentSyncAt updates
  useEffect(() => {
    if (!lastAgentSyncAt || lastAgentSyncAt === seenAgentSyncRef.current) return
    seenAgentSyncRef.current = lastAgentSyncAt
    setShowAgentBanner(true)
    const timer = window.setTimeout(() => {
      setShowAgentBanner(false)
    }, 3500)
    return () => window.clearTimeout(timer)
  }, [lastAgentSyncAt])

  // Measure center stage dimensions for Fit All, left panel placement, and zoom centering
  useEffect(() => {
    const el = stageRef.current
    if (!el) return

    const updateSize = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setStageSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: Math.round(rect.width), height: Math.round(rect.height) },
        )
      }
    }

    updateSize()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => updateSize())
    ro.observe(el)
    return () => ro.disconnect()
  }, [leftPanelOpen, rightPanelOpen])

  // Viewport-isolated SceneGraph world flattening (0 recomputation during 120fps pan/zoom!)
  const {
    flattenedEntries,
    worldRectMap,
    sectionEntries,
    frameEntries,
    foregroundEntries,
    connectorNodes,
  } = useMemo(() => {
    const syntheticPage = {
      id: activePageId,
      type: 'CANVAS' as const,
      name: '',
      viewport: { x: 0, y: 0, zoom: 1 },
      children: pageChildren,
    }
    const entries = flattenPageScene(syntheticPage)
    const rectMap = buildWorldRectMap(entries)
    const sections: FlattenedSceneEntry[] = []
    const frames: FlattenedSceneEntry[] = []
    const foreground: FlattenedSceneEntry[] = []
    const connectors: CanvasConnectorSceneNode[] = []

    for (const entry of entries) {
      if (entry.node.type === 'SECTION') {
        sections.push(entry)
      } else if (entry.node.type === 'FRAME') {
        frames.push(entry)
      } else if (entry.node.type === 'CONNECTOR') {
        connectors.push(entry.node)
      } else {
        foreground.push(entry)
      }
    }

    return {
      flattenedEntries: entries,
      worldRectMap: rectMap,
      sectionEntries: sections,
      frameEntries: frames,
      foregroundEntries: foreground,
      connectorNodes: connectors,
    }
  }, [activePageId, pageChildren])

  // Non-passive wheel / trackpad gesture listener on stageRef
  useEffect(() => {
    const el = stageRef.current
    if (!el) return

    const onWheel = (e: WheelEvent) => {
      const state = useTradingCanvasStore.getState()
      const currentEditingId = state.editingNodeId
      const target = e.target

      // 1. Let interactive chart pan/zoom natively when inside an actively editing chart body
      if (currentEditingId && target instanceof Element) {
        const editingWrapper = target.closest(`[data-canvas-node-id="${currentEditingId}"]`)
        if (editingWrapper && !target.closest('[data-canvas-drag-handle="true"]')) {
          return
        }
      }

      // 2. Let scrollable widget lists scroll natively on plain wheel/2-finger vertical scroll
      if (!e.ctrlKey && !e.metaKey && target instanceof Element) {
        const scrollable = target.closest<HTMLElement>('[data-canvas-scrollable="true"]')
        if (scrollable && scrollable.scrollHeight > scrollable.clientHeight + 1) {
          const canScrollUp = e.deltaY < 0 && scrollable.scrollTop > 0
          const canScrollDown =
            e.deltaY > 0 &&
            scrollable.scrollTop + scrollable.clientHeight < scrollable.scrollHeight - 1
          if (canScrollUp || canScrollDown) {
            return
          }
        }
      }

      e.preventDefault()
      cancelZoomGlide()
      const rect = el.getBoundingClientRect()
      const page = getActiveCanvasPage(state.doc)
      const currentZoom = page.viewport.zoom ?? 1

      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.0045)
        state.zoomAtPoint(currentZoom * factor, e.clientX, e.clientY, rect)
      } else {
        state.panBy(-e.deltaX, -e.deltaY)
      }
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [cancelZoomGlide])

  const animateViewportTo = useCallback(
    (target: CanvasViewport) => {
      cancelZoomGlide()
      if (!shouldAnimateDiscreteZoom()) {
        setViewport(target)
        return
      }
      const startVp = getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport
      if (
        Math.abs(startVp.x - target.x) < 0.5
        && Math.abs(startVp.y - target.y) < 0.5
        && Math.abs(startVp.zoom - target.zoom) < 0.002
      ) {
        setViewport(target)
        return
      }

      zoomAnimTargetRef.current = target.zoom
      const startTime = performance.now()
      const tick = (now: number) => {
        const tNorm = Math.min(1, (now - startTime) / ZOOM_GLIDE_MS)
        const eased = 1 - Math.pow(1 - tNorm, 3)
        const nextVp: CanvasViewport = {
          x: startVp.x + (target.x - startVp.x) * eased,
          y: startVp.y + (target.y - startVp.y) * eased,
          zoom: startVp.zoom + (target.zoom - startVp.zoom) * eased,
        }
        setViewport(tNorm >= 1 ? target : nextVp)
        if (tNorm < 1) {
          zoomAnimFrameRef.current = window.requestAnimationFrame(tick)
        } else {
          zoomAnimFrameRef.current = null
          zoomAnimTargetRef.current = null
        }
      }
      zoomAnimFrameRef.current = window.requestAnimationFrame(tick)
    },
    [cancelZoomGlide, setViewport],
  )

  // Execute pending Agent SSE / use_canvas viewport fly-to commands smoothly
  useEffect(() => {
    if (!pendingViewportCommand) return
    const state = useTradingCanvasStore.getState()
    if (
      pendingViewportCommand.pageId
      && pendingViewportCommand.pageId !== state.doc.activePageId
      && state.doc.children.some((p) => p.id === pendingViewportCommand.pageId)
    ) {
      state.setActivePage(pendingViewportCommand.pageId)
    }

    const latestPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    let targetVp: CanvasViewport | null = null
    if (pendingViewportCommand.type === 'SCROLL_AND_ZOOM_INTO_VIEW') {
      targetVp =
        pendingViewportCommand.nodeIds && pendingViewportCommand.nodeIds.length > 0
          ? computeFitNodesViewport(latestPage, pendingViewportCommand.nodeIds, stageSize)
          : computeFitAllViewport(latestPage, stageSize)
    } else if (
      pendingViewportCommand.type === 'SET_VIEWPORT'
      && pendingViewportCommand.viewport
    ) {
      targetVp = pendingViewportCommand.viewport
    }

    consumeViewportCommand()
    if (targetVp) {
      animateViewportTo(targetVp)
    }
  }, [animateViewportCommandId(pendingViewportCommand), animateViewportTo, consumeViewportCommand, stageSize])

  const zoomAroundStageCenter = useCallback(
    (nextZoom: number) => {
      const rect = stageRef.current?.getBoundingClientRect() ?? {
        left: 0,
        top: 0,
        width: stageSize.width,
        height: stageSize.height,
      }
      const w = rect.width || stageSize.width
      const h = rect.height || stageSize.height
      if (!shouldAnimateDiscreteZoom()) {
        zoomAtPoint(nextZoom, rect.left + w / 2, rect.top + h / 2, rect)
        return
      }
      const currentVp = getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport
      const clampedZoom = Math.max(0.2, Math.min(2.5, Number(nextZoom.toFixed(4))))
      const sx = w / 2
      const sy = h / 2
      const worldX = (sx - currentVp.x) / (currentVp.zoom || 1)
      const worldY = (sy - currentVp.y) / (currentVp.zoom || 1)
      animateViewportTo({
        x: sx - worldX * clampedZoom,
        y: sy - worldY * clampedZoom,
        zoom: clampedZoom,
      })
    },
    [animateViewportTo, stageSize.height, stageSize.width, zoomAtPoint],
  )

  const stepZoom = useCallback(
    (direction: 1 | -1) => {
      const baseZoom =
        zoomAnimTargetRef.current
        ?? getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport.zoom
      zoomAroundStageCenter(pickFigmaZoomStep(baseZoom, direction))
    },
    [zoomAroundStageCenter],
  )

  const handleFitAll = useCallback(() => {
    if (!shouldAnimateDiscreteZoom()) {
      fitAll(stageSize)
      return
    }
    const page = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    animateViewportTo(computeFitAllViewport(page, stageSize))
  }, [animateViewportTo, fitAll, stageSize])

  // Clear polite live-region announcements shortly after screen readers read them
  useEffect(() => {
    if (!liveAnnouncement) return
    const timer = window.setTimeout(() => setLiveAnnouncement(''), 1000)
    return () => window.clearTimeout(timer)
  }, [liveAnnouncement])

  // Keyboard shortcuts (Mod+Z, Mod+Shift+Z/Ctrl+Y, Shift+A, V, H, X, T, Space, Esc, Delete, Arrows, Mod+\, Shift+1)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        useTradingCanvasStore.getState().togglePanels()
        return
      }

      if (isEditableElement(e.target)) {
        if (e.key === 'Escape' && e.target instanceof HTMLElement) {
          e.target.blur()
        }
        return
      }

      const state = useTradingCanvasStore.getState()

      // Undo / Redo (⌘Z / ⌘⇧Z / Ctrl+Y)
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (e.key === 'z' || e.key === 'Z') {
          e.preventDefault()
          if (e.shiftKey) {
            state.redo()
          } else {
            state.undo()
          }
          return
        }
        if (e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'y' || e.key === 'Y')) {
          e.preventDefault()
          state.redo()
          return
        }
        if (e.key === '=' || e.key === '+') {
          e.preventDefault()
          stepZoom(1)
          return
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault()
          stepZoom(-1)
          return
        }
        if (e.key === '0') {
          e.preventDefault()
          zoomAroundStageCenter(1)
          return
        }
      }

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault()
        isSpacePressedRef.current = true
        setIsSpacePressed(true)
        return
      }

      if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.code === 'Digit1' || e.key === '!' || e.key === '1') {
          e.preventDefault()
          handleFitAll()
          return
        }
        if ((e.key === 'A' || e.key === 'a' || e.code === 'KeyA') && state.selectedIds.length >= 1) {
          e.preventDefault()
          state.wrapSelectedInAutoLayout('HORIZONTAL', true)
          return
        }
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (
        state.selectedIds.length > 0 &&
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown')
      ) {
        e.preventDefault()
        const step = e.shiftKey ? CANVAS_GRID_SIZE * 5 : CANVAS_GRID_SIZE
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        state.moveNodes(state.selectedIds, dx, dy, false)
        const dirLabel =
          e.key === 'ArrowLeft'
            ? 'moved left'
            : e.key === 'ArrowRight'
              ? 'moved right'
              : e.key === 'ArrowUp'
                ? 'moved up'
                : 'moved down'
        setLiveAnnouncement(`Selection ${dirLabel}`)
        return
      }

      if (e.key === 'v' || e.key === 'V') {
        state.setActiveTool('select')
      } else if (e.key === 'h' || e.key === 'H') {
        state.setActiveTool('hand')
      } else if (e.key === 'x' || e.key === 'X') {
        state.setActiveTool('connector')
      } else if (e.key === 't' || e.key === 'T') {
        state.setActiveTool('text')
      } else if (e.key === 'Escape') {
        setDraftConnector(null)
        if (state.editingNodeId) {
          state.setEditingNode(null)
        } else if (state.activeTool !== 'select') {
          state.setActiveTool('select')
        } else {
          state.clearSelection()
        }
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (state.selectedIds.length > 0) {
          e.preventDefault()
          state.deleteNodes()
        }
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        isSpacePressedRef.current = false
        setIsSpacePressed(false)
      }
    }

    const onWindowBlur = () => {
      isSpacePressedRef.current = false
      setIsSpacePressed(false)
      setIsPanning(false)
      setMarqueeBox(null)
      setDraftConnector(null)
      setLockedAutoLayoutDragId(null)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [handleFitAll, stepZoom, zoomAroundStageCenter])

  const clientToWorld = useCallback((clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 }
    const vp = getActiveCanvasPage(useTradingCanvasStore.getState().doc).viewport
    const zoom = vp.zoom || 1
    return {
      x: (clientX - rect.left - vp.x) / zoom,
      y: (clientY - rect.top - vp.y) / zoom,
    }
  }, [])

  const startConnectorDrag = useCallback(
    (
      sourceEntry: FlattenedSceneEntry,
      explicitSide: ResolvedPortSide | null,
      startClientX: number,
      startClientY: number,
    ) => {
      const sourceId = sourceEntry.node.id
      const sourceMagnet: ConnectorMagnet = explicitSide ?? 'AUTO'
      const initialCursor = clientToWorld(startClientX, startClientY)
      const initialAnchor = explicitSide
        ? portAnchorWorldPoint(sourceEntry, explicitSide)
        : nearestPortAnchor(sourceEntry, initialCursor.x, initialCursor.y)

      setDraftConnector({
        startX: initialAnchor.x,
        startY: initialAnchor.y,
        endX: initialCursor.x,
        endY: initialCursor.y,
      })

      const onMove = (ev: MouseEvent) => {
        const pt = clientToWorld(ev.clientX, ev.clientY)
        const startPt = explicitSide
          ? portAnchorWorldPoint(sourceEntry, explicitSide)
          : nearestPortAnchor(sourceEntry, pt.x, pt.y)
        setDraftConnector({
          startX: startPt.x,
          startY: startPt.y,
          endX: pt.x,
          endY: pt.y,
        })
      }

      const onUp = (ev: MouseEvent) => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        setDraftConnector(null)

        const state = useTradingCanvasStore.getState()
        let targetId: string | null = null
        let targetMagnet: ConnectorMagnet = 'AUTO'

        if (ev.target instanceof Element) {
          const portEl = ev.target.closest<HTMLElement>('[data-canvas-port]')
          if (portEl) {
            const portNodeId = portEl.dataset.canvasPortNodeId
            const portSide = portEl.dataset.canvasPort as ResolvedPortSide | undefined
            if (portNodeId && portNodeId !== sourceId) {
              targetId = portNodeId
              if (portSide) targetMagnet = portSide
            }
          }
          if (!targetId) {
            const nodeEl = ev.target.closest<HTMLElement>('[data-canvas-node-id]')
            if (nodeEl?.dataset.canvasNodeId && nodeEl.dataset.canvasNodeId !== sourceId) {
              targetId = nodeEl.dataset.canvasNodeId
            }
          }
        }

        if (!targetId) {
          const pt = clientToWorld(ev.clientX, ev.clientY)
          const entries = flattenPageScene(getActiveCanvasPage(state.doc))
          // Prefer deepest foreground leaf nodes first, then containers
          for (let i = entries.length - 1; i >= 0; i -= 1) {
            const candidate = entries[i]!
            if (candidate.node.id === sourceId || candidate.node.type === 'CONNECTOR') continue
            if (isContainerSceneNode(candidate.node)) continue
            if (
              pt.x >= candidate.worldX
              && pt.x <= candidate.worldX + candidate.width
              && pt.y >= candidate.worldY
              && pt.y <= candidate.worldY + candidate.height
            ) {
              targetId = candidate.node.id
              break
            }
          }
          if (!targetId) {
            for (let i = entries.length - 1; i >= 0; i -= 1) {
              const candidate = entries[i]!
              if (candidate.node.id === sourceId || !isContainerSceneNode(candidate.node)) continue
              if (
                pt.x >= candidate.worldX
                && pt.x <= candidate.worldX + candidate.width
                && pt.y >= candidate.worldY
                && pt.y <= candidate.worldY + candidate.height
              ) {
                targetId = candidate.node.id
                break
              }
            }
          }
        }

        if (targetId && targetId !== sourceId) {
          const connId = state.addConnector(
            { endpointNodeId: sourceId, magnet: sourceMagnet },
            { endpointNodeId: targetId, magnet: targetMagnet },
          )
          state.selectNode(connId, false)
          state.setActiveTool('select')
        }
      }

      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [clientToWorld],
  )

  const handlePortMouseDown = useCallback(
    (
      e: ReactMouseEvent<HTMLDivElement>,
      entry: FlattenedSceneEntry,
      side: ResolvedPortSide,
    ) => {
      if (e.button !== 0) return
      e.stopPropagation()
      e.preventDefault()
      startConnectorDrag(entry, side, e.clientX, e.clientY)
    },
    [startConnectorDrag],
  )

  const startPanDrag = useCallback(
    (startClientX: number, startClientY: number) => {
      cancelZoomGlide()
      let lastX = startClientX
      let lastY = startClientY
      setIsPanning(true)

      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - lastX
        const dy = ev.clientY - lastY
        lastX = ev.clientX
        lastY = ev.clientY
        if (dx !== 0 || dy !== 0) {
          panBy(dx, dy)
        }
      }

      const onUp = () => {
        setIsPanning(false)
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }

      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [cancelZoomGlide, panBy],
  )

  const startMarqueeDrag = useCallback(
    (startClientX: number, startClientY: number, additive: boolean, fallbackClickAction: () => void) => {
      const stageEl = stageRef.current
      if (!stageEl) return
      const rect = stageEl.getBoundingClientRect()
      const initialSelected = useTradingCanvasStore.getState().selectedIds
      let moved = false

      const onMove = (ev: MouseEvent) => {
        if (!moved && Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < 4) {
          return
        }
        moved = true

        const x1 = startClientX - rect.left
        const y1 = startClientY - rect.top
        const x2 = ev.clientX - rect.left
        const y2 = ev.clientY - rect.top

        const left = Math.min(x1, x2)
        const top = Math.min(y1, y2)
        const width = Math.abs(x2 - x1)
        const height = Math.abs(y2 - y1)
        setMarqueeBox({ left, top, width, height })

        const state = useTradingCanvasStore.getState()
        const page = getActiveCanvasPage(state.doc)
        const vp = page.viewport
        const entries = flattenPageScene(page)
        const rectMap = buildWorldRectMap(entries)

        const worldLeft = (left - vp.x) / vp.zoom
        const worldTop = (top - vp.y) / vp.zoom
        const worldRight = (left + width - vp.x) / vp.zoom
        const worldBottom = (top + height - vp.y) / vp.zoom

        const hitIds: string[] = []
        for (const entry of entries) {
          if (entry.node.type === 'CONNECTOR') {
            const geom = resolveConnectorGeometry(entry.node, rectMap)
            if (
              geom
              && geom.midX >= worldLeft
              && geom.midX <= worldRight
              && geom.midY >= worldTop
              && geom.midY <= worldBottom
            ) {
              hitIds.push(entry.node.id)
            }
          } else if (isContainerSceneNode(entry.node)) {
            const enclosed =
              entry.worldX >= worldLeft &&
              entry.worldX + entry.width <= worldRight &&
              entry.worldY >= worldTop &&
              entry.worldY + entry.height <= worldBottom
            if (enclosed) hitIds.push(entry.node.id)
          } else {
            const intersects =
              entry.worldX < worldRight &&
              entry.worldX + entry.width > worldLeft &&
              entry.worldY < worldBottom &&
              entry.worldY + entry.height > worldTop
            if (intersects) hitIds.push(entry.node.id)
          }
        }

        const nextSelection = additive
          ? Array.from(new Set([...initialSelected, ...hitIds]))
          : hitIds
        setSelectedIds(nextSelection)
      }

      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        setMarqueeBox(null)
        if (!moved) {
          fallbackClickAction()
        }
      }

      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [setSelectedIds],
  )

  const spawnTextAtClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      const pt = clientToWorld(clientX, clientY)
      const atWorld = {
        x: snapToGrid(pt.x, CANVAS_GRID_SIZE),
        y: snapToGrid(pt.y, CANVAS_GRID_SIZE),
      }
      const id = addText('Section Heading', atWorld)
      selectNode(id, false)
      setEditingNode(id)
      setActiveTool('select')
    },
    [addText, clientToWorld, selectNode, setActiveTool, setEditingNode],
  )

  const handleStageMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (e.button === 1 || (e.button === 0 && (isSpacePressed || activeTool === 'hand'))) {
        e.preventDefault()
        startPanDrag(e.clientX, e.clientY)
        return
      }

      if (e.button !== 0) return

      if (activeTool === 'text') {
        e.preventDefault()
        spawnTextAtClientPoint(e.clientX, e.clientY)
        return
      }

      if (activeTool === 'connector') {
        clearSelection()
        return
      }

      const additive = e.shiftKey || e.metaKey
      startMarqueeDrag(e.clientX, e.clientY, additive, () => {
        if (!additive) {
          clearSelection()
          setEditingNode(null)
        }
      })
    },
    [
      activeTool,
      clearSelection,
      isSpacePressed,
      setEditingNode,
      spawnTextAtClientPoint,
      startMarqueeDrag,
      startPanDrag,
    ],
  )

  const handleNodeMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>, entry: FlattenedSceneEntry) => {
      const { node } = entry
      const state = useTradingCanvasStore.getState()
      // Allow middle-click, Space+drag, or Hand tool to bubble to stage pan
      if (e.button === 1 || isSpacePressedRef.current || state.activeTool === 'hand') {
        return
      }
      if (e.button !== 0) return

      // In Connector tool, mousedown anywhere on a card starts a magnetic connector drag
      if (state.activeTool === 'connector') {
        e.stopPropagation()
        e.preventDefault()
        startConnectorDrag(entry, null, e.clientX, e.clientY)
        return
      }

      // In Text tool, clicking empty container interior drops text at cursor
      if (state.activeTool === 'text' && isContainerSceneNode(node)) {
        e.stopPropagation()
        e.preventDefault()
        spawnTextAtClientPoint(e.clientX, e.clientY)
        return
      }

      // When actively editing a chart, sticky, or text body, allow native pointer interaction inside body
      if (
        state.editingNodeId === node.id &&
        e.target instanceof Element &&
        !e.target.closest('[data-canvas-drag-handle="true"]')
      ) {
        e.stopPropagation()
        return
      }

      // Let interactive buttons/inputs inside nodes process clicks normally without starting drag
      if (isInteractiveControl(e.target)) {
        e.stopPropagation()
        return
      }

      const stageEl = stageRef.current
      const page = getActiveCanvasPage(state.doc)
      const vp = page.viewport ?? { x: 0, y: 0, zoom: 1 }

      // For an unselected Section or Frame backdrop, dragging inside empty interior starts marquee box-select,
      // while clicking/dragging the top title header (or an already-selected container) drags the container!
      if (isContainerSceneNode(node) && !state.selectedIds.includes(node.id) && stageEl) {
        const rect = stageEl.getBoundingClientRect()
        const worldY = (e.clientY - rect.top - vp.y) / vp.zoom
        const localY = worldY - entry.worldY
        const hitHeader =
          localY <= 44 ||
          (e.target instanceof Element &&
            Boolean(
              e.target.closest('[data-section-header="true"], [data-frame-header="true"]'),
            ))
        if (!hitHeader) {
          e.stopPropagation()
          const additive = e.shiftKey || e.metaKey
          startMarqueeDrag(e.clientX, e.clientY, additive, () => {
            const latest = useTradingCanvasStore.getState()
            if (latest.selectedIds.length > 0 && !additive) {
              latest.clearSelection()
              latest.setEditingNode(null)
            } else {
              latest.selectNode(node.id, additive)
            }
          })
          return
        }
      }

      e.stopPropagation()
      const additive = e.shiftKey || e.metaKey

      if (state.editingNodeId && state.editingNodeId !== node.id) {
        setEditingNode(null)
      }

      let dragIds: string[]
      if (additive) {
        selectNode(node.id, true)
        const updated = useTradingCanvasStore.getState().selectedIds
        if (!updated.includes(node.id)) return
        dragIds = updated
      } else if (state.selectedIds.includes(node.id)) {
        dragIds = state.selectedIds
      } else {
        selectNode(node.id, false)
        dragIds = [node.id]
      }

      const startX = e.clientX
      const startY = e.clientY
      const zoom = Math.max(0.1, vp.zoom)
      let appliedDx = 0
      let appliedDy = 0
      let dragging = false

      const onMove = (ev: MouseEvent) => {
        if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) {
          return
        }
        dragging = true
        if (entry.autoLayoutChild && dragIds.length === 1 && dragIds[0] === node.id) {
          setLockedAutoLayoutDragId(node.id)
          return
        }
        const rawWorldDx = (ev.clientX - startX) / zoom
        const rawWorldDy = (ev.clientY - startY) / zoom
        const snappedDx = snapToGrid(rawWorldDx, CANVAS_GRID_SIZE)
        const snappedDy = snapToGrid(rawWorldDy, CANVAS_GRID_SIZE)
        const stepDx = snappedDx - appliedDx
        const stepDy = snappedDy - appliedDy
        if (stepDx !== 0 || stepDy !== 0) {
          appliedDx = snappedDx
          appliedDy = snappedDy
          moveNodes(dragIds, stepDx, stepDy, true)
        }
      }

      const onUp = () => {
        setLockedAutoLayoutDragId(null)
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }

      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [
      moveNodes,
      selectNode,
      setEditingNode,
      spawnTextAtClientPoint,
      startConnectorDrag,
      startMarqueeDrag,
    ],
  )

  const handleResizeMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>, entry: FlattenedSceneEntry, dir: ResizeDirection) => {
      if (e.button !== 0) return
      e.stopPropagation()
      e.preventDefault()

      const { node } = entry
      const state = useTradingCanvasStore.getState()
      if (!state.selectedIds.includes(node.id)) {
        selectNode(node.id, false)
      }

      const startX = e.clientX
      const startY = e.clientY
      const startBox = { x: node.x, y: node.y, width: node.width, height: node.height }
      const { minW, minH } = minDimensionsForSceneNode(node)
      const page = getActiveCanvasPage(state.doc)
      const zoom = Math.max(0.1, page.viewport.zoom ?? 1)

      const onMove = (ev: MouseEvent) => {
        const worldDx = (ev.clientX - startX) / zoom
        const worldDy = (ev.clientY - startY) / zoom
        const nextW =
          dir === 'e' || dir === 'se'
            ? Math.max(minW, snapToGrid(startBox.width + worldDx, CANVAS_GRID_SIZE))
            : startBox.width
        const nextH =
          dir === 's' || dir === 'se'
            ? Math.max(minH, snapToGrid(startBox.height + worldDy, CANVAS_GRID_SIZE))
            : startBox.height

        resizeNode(
          node.id,
          { x: startBox.x, y: startBox.y, width: nextW, height: nextH, w: nextW, h: nextH },
          true,
        )
      }

      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }

      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [resizeNode, selectNode],
  )

  const handleSelectConnector = useCallback(
    (id: string, additive = false) => {
      selectNode(id, additive)
    },
    [selectNode],
  )

  const handleEnterEdit = useCallback(
    (id: string) => {
      selectNode(id, false)
      setEditingNode(id)
    },
    [selectNode, setEditingNode],
  )

  const handleExitEdit = useCallback(
    (id: string) => {
      if (useTradingCanvasStore.getState().editingNodeId === id) {
        setEditingNode(null)
      }
    },
    [setEditingNode],
  )

  // HTML5 Drag & Drop from CanvasLeftPanel Assets Drawer
  const handleStageDragOver = useCallback((e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }, [])

  const handleStageDrop = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      e.preventDefault()
      const raw =
        e.dataTransfer.getData('application/x-openalice-canvas') ||
        e.dataTransfer.getData('text/plain')
      if (!raw) return

      let payload: DropPayload
      try {
        payload = JSON.parse(raw) as DropPayload
      } catch {
        return
      }

      const rect = stageRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 }
      const worldX = snapToGrid((e.clientX - rect.left - viewport.x) / viewport.zoom, CANVAS_GRID_SIZE)
      const worldY = snapToGrid((e.clientY - rect.top - viewport.y) / viewport.zoom, CANVAS_GRID_SIZE)
      const atWorld = { x: worldX, y: worldY }

      const itemKind = payload.type ?? payload.kind
      if ((itemKind === 'kline' || itemKind === 'market.kline') && payload.symbol) {
        const id = addKlineFrame(
          {
            symbol: payload.symbol,
            name: payload.name,
            assetClass: payload.assetClass ?? 'equity',
            barId: payload.barId,
            tag: payload.tag,
          },
          atWorld,
        )
        selectNode(id, false)
      } else if (itemKind === 'frame' || itemKind === 'FRAME') {
        const id = addFrame({ layoutMode: 'HORIZONTAL', layoutWrap: 'WRAP' }, atWorld)
        selectNode(id, false)
      } else if (itemKind === 'text' || itemKind === 'TEXT') {
        const id = addText('Section Heading', atWorld)
        selectNode(id, false)
        setEditingNode(id)
      } else if (
        itemKind === 'widget-scanner' ||
        itemKind === 'widget-heatmap' ||
        itemKind === 'widget-wire' ||
        itemKind === 'market.scanner' ||
        itemKind === 'market.heatmap' ||
        itemKind === 'market.wire'
      ) {
        const id = addWidget(itemKind, atWorld)
        selectNode(id, false)
      } else if (itemKind === 'section' || itemKind === 'SECTION') {
        const id = addSection(atWorld)
        selectNode(id, false)
      } else if (itemKind === 'note' || itemKind === 'sticky' || itemKind === 'STICKY') {
        const id = addNote(atWorld)
        selectNode(id, false)
      }
    },
    [
      addFrame,
      addKlineFrame,
      addNote,
      addSection,
      addText,
      addWidget,
      selectNode,
      setEditingNode,
      viewport.x,
      viewport.y,
      viewport.zoom,
    ],
  )

  // Helpers for Floating Figma Toolbar quick-add & center-anchored zoom
  const getStageCenterWorld = useCallback(
    (boxW = 440, boxH = 280) => {
      const jitter = (flattenedEntries.length % 5) * CANVAS_GRID_SIZE
      const cx = (stageSize.width / 2 - viewport.x) / viewport.zoom - boxW / 2 + jitter
      const cy = (stageSize.height / 2 - viewport.y) / viewport.zoom - boxH / 2 + jitter
      return {
        x: snapToGrid(cx, CANVAS_GRID_SIZE),
        y: snapToGrid(cy, CANVAS_GRID_SIZE),
      }
    },
    [flattenedEntries.length, stageSize.height, stageSize.width, viewport.x, viewport.y, viewport.zoom],
  )

  const handleQuickAddKline = useCallback(() => {
    const existingSymbols = new Set<string>()
    for (const entry of flattenedEntries) {
      if (isKlineInstanceNode(entry.node)) {
        existingSymbols.add(entry.node.componentProperties.symbol.toUpperCase())
      }
    }
    const nextAsset =
      QUICK_ADD_TICKERS.find((item) => !existingSymbols.has(item.symbol.toUpperCase())) ??
      QUICK_ADD_TICKERS[flattenedEntries.length % QUICK_ADD_TICKERS.length]!
    const id = addKlineFrame(nextAsset, getStageCenterWorld(460, 280))
    selectNode(id, false)
  }, [addKlineFrame, flattenedEntries, getStageCenterWorld, selectNode])

  const handleRestorePanels = useCallback(() => {
    setLeftPanelOpen(true)
    setRightPanelOpen(true)
  }, [setLeftPanelOpen, setRightPanelOpen])

  // Spatial dot-grid geometry tracking viewport pan & zoom via GPU-cached SVG <pattern>
  const rawStep = CANVAS_GRID_SIZE * viewport.zoom
  const gridStep = Math.max(8, rawStep < 11 ? rawStep * 2 : rawStep)
  const bgPosX = ((viewport.x % gridStep) + gridStep) % gridStep
  const bgPosY = ((viewport.y % gridStep) + gridStep) % gridStep

  const isBirdseye = viewport.zoom < CANVAS_SEMANTIC_ZOOM_THRESHOLD
  const panelsCollapsed = !leftPanelOpen || !rightPanelOpen

  const stageCursorClass = isPanning
    ? 'cursor-grabbing'
    : isSpacePressed || activeTool === 'hand'
      ? 'cursor-grab'
      : activeTool === 'connector'
        ? 'cursor-crosshair'
        : activeTool === 'text'
          ? 'cursor-text'
          : 'cursor-default'

  return (
    <div
      data-testid="trading-canvas-workbench"
      className="flex flex-1 h-full w-full min-w-0 min-h-0 overflow-hidden bg-background text-foreground"
    >
      {leftPanelOpen && <CanvasLeftPanel stageSize={stageSize} />}

      <div
        ref={stageRef}
        data-testid="trading-canvas-stage"
        onMouseDown={handleStageMouseDown}
        onDragOver={handleStageDragOver}
        onDrop={handleStageDrop}
        style={{
          touchAction: 'none',
          WebkitUserSelect: 'none',
          userSelect: 'none',
        }}
        className={`relative flex-1 min-w-0 min-h-0 overflow-hidden bg-background select-none ${stageCursorClass}`}
      >
        {/* GPU-Cached SVG <pattern> Dot Grid */}
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <pattern
              id={dotPatternId}
              patternUnits="userSpaceOnUse"
              x={bgPosX}
              y={bgPosY}
              width={gridStep}
              height={gridStep}
            >
              <circle
                cx={1.5}
                cy={1.5}
                r={1.15}
                fill="color-mix(in srgb, var(--muted-foreground) 26%, var(--border))"
              />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill={`url(#${dotPatternId})`} />
        </svg>

        <div className="sr-only" aria-live="polite">
          {liveAnnouncement}
        </div>

        {/* Top-center Live Agent SSE Sync Notification Pill */}
        {showAgentBanner && (
          <div
            data-testid="canvas-agent-synced-banner"
            onMouseDown={(e) => e.stopPropagation()}
            style={{ top: '12px', left: '50%', transform: 'translateX(-50%)' }}
            className="pointer-events-none absolute z-40 inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-primary/40 bg-card/95 px-3 py-1 text-xs font-medium text-foreground shadow-lg backdrop-blur-md"
          >
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            <span>{t('canvas.agentSyncedBanner')}</span>
          </div>
        )}

        {/* Top-left floating Figma header pill when UI is minimized (⌘\) OR Bird's-Eye semantic zoom is active */}
        {(panelsCollapsed || isBirdseye) && (
          <div
            data-testid="canvas-top-status-pill"
            onMouseDown={(e) => e.stopPropagation()}
            style={{ top: '12px', left: '12px' }}
            className="absolute z-30 flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-border/90 bg-card/95 px-2 py-1 text-xs shadow-md backdrop-blur-md"
          >
            {panelsCollapsed && (
              <button
                type="button"
                data-testid="canvas-restore-panels-btn"
                onClick={handleRestorePanels}
                title={t('canvas.togglePanels')}
                aria-label={t('canvas.togglePanels')}
                className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium text-foreground transition-colors hover:bg-accent hover:text-primary"
              >
                <PanelLeftOpen className="h-3.5 w-3.5 text-primary" />
                <span>{activePageName || t('canvas.title')}</span>
              </button>
            )}

            {isBirdseye && (
              <span
                data-testid="canvas-birdseye-badge"
                className="inline-flex items-center gap-1 rounded-md bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary"
              >
                <LayoutGrid className="h-3 w-3" />
                {t('canvas.birdseyeBadge')}
              </span>
            )}
          </div>
        )}

        {/* World Transform Layer */}
        <div
          data-testid="trading-canvas-world"
          style={{
            transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom})`,
            transformOrigin: '0 0',
            backfaceVisibility: 'hidden',
          }}
          className="absolute left-0 top-0 h-0 w-0 will-change-transform"
        >
          <CanvasNodesLayer
            sectionEntries={sectionEntries}
            frameEntries={frameEntries}
            foregroundEntries={foregroundEntries}
            connectorNodes={connectorNodes}
            worldRectMap={worldRectMap}
            selectedIds={selectedIds}
            editingNodeId={editingNodeId}
            isBirdseye={isBirdseye}
            showConnectorPorts={activeTool === 'connector'}
            draftConnector={draftConnector}
            lockedAutoLayoutDragId={lockedAutoLayoutDragId}
            onNodeMouseDown={handleNodeMouseDown}
            onResizeMouseDown={handleResizeMouseDown}
            onPortMouseDown={handlePortMouseDown}
            onSelectConnector={handleSelectConnector}
            onEnterEdit={handleEnterEdit}
            onExitEdit={handleExitEdit}
          />
        </div>

        {/* Figma Marquee Selection Box */}
        {marqueeBox && (
          <div
            data-testid="canvas-marquee-box"
            style={{
              left: `${marqueeBox.left}px`,
              top: `${marqueeBox.top}px`,
              width: `${marqueeBox.width}px`,
              height: `${marqueeBox.height}px`,
            }}
            className="pointer-events-none absolute z-30 rounded-[2px] border border-primary bg-primary/10"
          />
        )}

        {/* Compact Floating Bottom-Center Figma Toolbar (never clips horizontally, ends cleanly on Fit All) */}
        <div
          data-testid="canvas-floating-toolbar"
          onMouseDown={(e) => e.stopPropagation()}
          style={{ bottom: '14px', left: '50%', transform: 'translateX(-50%)' }}
          className="absolute z-30 flex max-w-[calc(100%-20px)] items-center gap-0.5 whitespace-nowrap rounded-full border border-border/90 bg-card/95 px-2.5 py-1 shadow-xl backdrop-blur-md"
        >
          {/* Tools: Select (V), Hand (H), Connector (X), Text (T) */}
          <button
            type="button"
            data-testid="canvas-tool-select"
            onClick={() => setActiveTool('select')}
            title={t('canvas.toolSelect')}
            aria-label={t('canvas.toolSelect')}
            className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium transition-colors ${
              activeTool === 'select' && !isSpacePressed
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <MousePointer2 className="h-3.5 w-3.5 shrink-0" />
          </button>

          <button
            type="button"
            data-testid="canvas-tool-hand"
            onClick={() => setActiveTool('hand')}
            title={t('canvas.toolHand')}
            aria-label={t('canvas.toolHand')}
            className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium transition-colors ${
              activeTool === 'hand' || isSpacePressed
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <Hand className="h-3.5 w-3.5 shrink-0" />
          </button>

          <button
            type="button"
            data-testid="canvas-tool-connector"
            onClick={() => setActiveTool('connector')}
            title={t('canvas.toolConnector')}
            aria-label={t('canvas.toolConnector')}
            className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium transition-colors ${
              activeTool === 'connector' && !isSpacePressed
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <Spline className="h-3.5 w-3.5 shrink-0" />
          </button>

          <button
            type="button"
            data-testid="canvas-tool-text"
            onClick={() => setActiveTool('text')}
            title={t('canvas.toolText')}
            aria-label={t('canvas.toolText')}
            className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium transition-colors ${
              activeTool === 'text' && !isSpacePressed
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <Type className="h-3.5 w-3.5 shrink-0" />
          </button>

          <div className="mx-1 h-4 w-px shrink-0 bg-border" />

          {/* Quick-Add Spatial Primitives */}
          <button
            type="button"
            data-testid="canvas-add-kline"
            onClick={handleQuickAddKline}
            title={t('canvas.toolAddKline')}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
          >
            <CandlestickChart className="h-3.5 w-3.5 text-primary" />
            <span>{t('canvas.toolAddKline')}</span>
          </button>

          <button
            type="button"
            data-testid="canvas-add-frame"
            onClick={() => {
              const id = addFrame(
                { layoutMode: 'HORIZONTAL', layoutWrap: 'WRAP' },
                getStageCenterWorld(520, 340),
              )
              selectNode(id, false)
            }}
            title={t('canvas.toolAddFrame')}
            aria-label={t('canvas.toolAddFrame')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Columns3 className="h-3.5 w-3.5 text-primary" />
          </button>

          <button
            type="button"
            data-testid="canvas-add-scanner"
            onClick={() => {
              const id = addWidget('widget-scanner', getStageCenterWorld(340, 420))
              selectNode(id, false)
            }}
            title={t('canvas.toolAddScanner')}
            aria-label={t('canvas.toolAddScanner')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Radar className="h-3.5 w-3.5 text-success" />
          </button>

          <button
            type="button"
            data-testid="canvas-add-heatmap"
            onClick={() => {
              const id = addWidget('widget-heatmap', getStageCenterWorld(380, 320))
              selectNode(id, false)
            }}
            title={t('canvas.toolAddHeatmap')}
            aria-label={t('canvas.toolAddHeatmap')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-primary" />
          </button>

          <button
            type="button"
            data-testid="canvas-add-section"
            onClick={() => {
              const id = addSection(getStageCenterWorld(640, 420))
              selectNode(id, false)
            }}
            title={t('canvas.toolAddSection')}
            aria-label={t('canvas.toolAddSection')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Frame className="h-3.5 w-3.5 text-ai-action" />
          </button>

          <button
            type="button"
            data-testid="canvas-add-note"
            onClick={() => {
              const id = addNote(getStageCenterWorld(300, 220))
              selectNode(id, false)
            }}
            title={t('canvas.toolAddNote')}
            aria-label={t('canvas.toolAddNote')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <StickyNote className="h-3.5 w-3.5 text-warning" />
          </button>

          <div className="mx-1 h-4 w-px shrink-0 bg-border" />

          {/* Undo / Redo History */}
          <button
            type="button"
            data-testid="canvas-undo-btn"
            onClick={() => undo()}
            disabled={!canUndo}
            title={t('canvas.undo')}
            aria-label={t('canvas.undo')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            data-testid="canvas-redo-btn"
            onClick={() => redo()}
            disabled={!canRedo}
            title={t('canvas.redo')}
            aria-label={t('canvas.redo')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>

          <div className="mx-1 h-4 w-px shrink-0 bg-border" />

          {/* Zoom Controls & Fit All */}
          <button
            type="button"
            data-testid="canvas-zoom-out"
            onClick={() => stepZoom(-1)}
            aria-label="Zoom out"
            title="Zoom out (⌘−)"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            data-testid="canvas-zoom-reset"
            onClick={() => zoomAroundStageCenter(1)}
            title={`${t('canvas.zoomReset')} (⌘0)`}
            className="min-w-[46px] shrink-0 rounded-full px-1.5 py-1 text-center font-mono text-xs font-semibold tabular-nums text-foreground transition-colors hover:bg-accent"
          >
            {Math.round(viewport.zoom * 100)}%
          </button>

          <button
            type="button"
            data-testid="canvas-zoom-in"
            onClick={() => stepZoom(1)}
            aria-label="Zoom in"
            title="Zoom in (⌘+)"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            data-testid="canvas-fit-all"
            onClick={handleFitAll}
            title={t('canvas.fitAll')}
            aria-label={t('canvas.fitAll')}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {rightPanelOpen && <CanvasRightInspector />}
    </div>
  )
}

function animateViewportCommandId(cmd: { id: string } | null): string | null {
  return cmd?.id ?? null
}

export default TradingCanvasWorkbench
