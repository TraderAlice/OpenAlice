import type { HistoricalBar } from '../../api/market'
import {
  applyAutoLayoutToDocument,
  applyAutoLayoutToNode,
  applyAutoLayoutToPage,
  buildWorldRectMap,
  CANVAS_GRID_SIZE,
  CANVAS_SEMANTIC_ZOOM_THRESHOLD,
  countPageSceneNodes,
  createStarterCanvasDocumentV2,
  findSceneNodeInList,
  flattenPageScene,
  getActiveCanvasPageV2,
  inferCanvasAssetTag,
  inferCanvasBarId,
  isCanvasDocumentV2,
  isContainerSceneNode,
  isHeatmapInstanceNode,
  isKlineInstanceNode,
  isScannerInstanceNode,
  isWireInstanceNode,
  mapSceneTree,
  migrateToCanvasDocumentV2,
  removeSceneNodesById,
  resolveConnectorGeometry,
  snapToGrid,
  type AssetClass,
  type BaseSceneNodeFields,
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
  type CanvasViewport,
  type CanvasViewportCommand,
  type ConnectorEndpoint,
  type ConnectorLineType,
  type ConnectorMagnet,
  type ContainerSceneNode,
  type FigmaPaint,
  type FigmaRgbColor,
  type FigmaSolidPaint,
  type FlattenedSceneEntry,
  type HeatmapComponentProperties,
  type HeatmapInstanceNode,
  type KlineComponentProperties,
  type KlineInstanceNode,
  type MarketComponentKey,
  type OverviewInterval,
  type ResolvedConnectorGeometry,
  type ResolvedPortSide,
  type ScannerComponentProperties,
  type ScannerInstanceNode,
  type SceneNode,
  type WireComponentProperties,
  type WireInstanceNode,
} from './scene-graph'

export {
  applyAutoLayoutToDocument,
  applyAutoLayoutToNode,
  applyAutoLayoutToPage,
  buildWorldRectMap,
  CANVAS_GRID_SIZE,
  CANVAS_SEMANTIC_ZOOM_THRESHOLD,
  countPageSceneNodes,
  createStarterCanvasDocumentV2,
  findSceneNodeInList,
  flattenPageScene,
  getActiveCanvasPageV2,
  inferCanvasAssetTag,
  inferCanvasBarId,
  isCanvasDocumentV2,
  isContainerSceneNode,
  isHeatmapInstanceNode,
  isKlineInstanceNode,
  isScannerInstanceNode,
  isWireInstanceNode,
  mapSceneTree,
  migrateToCanvasDocumentV2,
  removeSceneNodesById,
  resolveConnectorGeometry,
  snapToGrid,
}

export type {
  AssetClass,
  BaseSceneNodeFields,
  CanvasChannelColor,
  CanvasConnectorSceneNode,
  CanvasDocumentV2,
  CanvasFrameSceneNode,
  CanvasInstanceSceneNode,
  CanvasNoteTone,
  CanvasPageNode,
  CanvasSectionAccent,
  CanvasSectionSceneNode,
  CanvasStickySceneNode,
  CanvasTextSceneNode,
  CanvasTextTone,
  CanvasViewport,
  CanvasViewportCommand,
  ConnectorEndpoint,
  ConnectorLineType,
  ConnectorMagnet,
  ContainerSceneNode,
  FigmaPaint,
  FigmaRgbColor,
  FigmaSolidPaint,
  FlattenedSceneEntry,
  HeatmapComponentProperties,
  HeatmapInstanceNode,
  HistoricalBar,
  KlineComponentProperties,
  KlineInstanceNode,
  MarketComponentKey,
  OverviewInterval,
  ResolvedConnectorGeometry,
  ResolvedPortSide,
  ScannerComponentProperties,
  ScannerInstanceNode,
  SceneNode,
  WireComponentProperties,
  WireInstanceNode,
}

export type CanvasTool = 'select' | 'hand' | 'connector' | 'text'
export type CanvasDocument = CanvasDocumentV2

export const CANVAS_CHANNELS: ReadonlyArray<{
  id: CanvasChannelColor
  label: string
  dotClass: string
  ringClass: string
}> = [
  {
    id: 'none',
    label: 'Unlinked',
    dotClass: 'bg-muted-foreground/30 border border-border',
    ringClass: 'ring-border/60',
  },
  {
    id: 'emerald',
    label: 'Emerald',
    dotClass: 'bg-emerald-500',
    ringClass: 'ring-emerald-500/45',
  },
  {
    id: 'blue',
    label: 'Blue',
    dotClass: 'bg-blue-500',
    ringClass: 'ring-blue-500/45',
  },
  {
    id: 'violet',
    label: 'Violet',
    dotClass: 'bg-violet-500',
    ringClass: 'ring-violet-500/45',
  },
  {
    id: 'amber',
    label: 'Amber',
    dotClass: 'bg-amber-500',
    ringClass: 'ring-amber-500/45',
  },
]

export function cycleCanvasChannel(current: CanvasChannelColor): CanvasChannelColor {
  const idx = CANVAS_CHANNELS.findIndex((c) => c.id === current)
  const nextIdx = idx < 0 ? 1 : (idx + 1) % CANVAS_CHANNELS.length
  return CANVAS_CHANNELS[nextIdx]!.id
}

export function getCanvasChannelMeta(channel: CanvasChannelColor) {
  return CANVAS_CHANNELS.find((c) => c.id === channel) ?? CANVAS_CHANNELS[0]!
}

export interface CanvasPositionOverlay {
  symbol: string
  quantity: number
  averageCost: number
  unrealizedPnL?: number | null
}

export interface CanvasOrderOverlay {
  id: string
  symbol: string
  side: 'BUY' | 'SELL'
  quantity: number
  limitPrice: number
}

export const createStarterCanvasDocument = createStarterCanvasDocumentV2
