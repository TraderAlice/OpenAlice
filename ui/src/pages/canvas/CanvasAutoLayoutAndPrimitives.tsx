import { memo, useEffect, useId, useMemo, useState } from 'react'
import { Box, Columns3, LayoutGrid, Rows3 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { resolveConnectorGeometry } from './scene-graph'
import { useTradingCanvasStore } from './store'
import type {
  CanvasConnectorSceneNode,
  CanvasFrameSceneNode,
  CanvasSectionAccent,
  CanvasTextSceneNode,
  CanvasTextTone,
} from './types'

// ==================== 1. Figma Auto-Layout Frame (`FRAME`) ====================

const FRAME_ACCENT_STYLES: Record<
  CanvasSectionAccent,
  {
    autoSurface: string
    freeSurface: string
    badge: string
    pill: string
    dot: string
  }
> = {
  slate: {
    autoSurface: 'border-border/90 bg-secondary/18',
    freeSurface: 'border-border/80 bg-secondary/12',
    badge: 'border-border/85 bg-card/95 text-foreground',
    pill: 'bg-muted text-muted-foreground',
    dot: 'bg-muted-foreground/70',
  },
  emerald: {
    autoSurface: 'border-emerald-500/35 bg-emerald-500/[0.035]',
    freeSurface: 'border-emerald-500/30 bg-emerald-500/[0.02]',
    badge: 'border-emerald-500/40 bg-card/95 text-foreground',
    pill: 'bg-emerald-500/14 text-emerald-600 dark:text-emerald-400',
    dot: 'bg-emerald-500',
  },
  blue: {
    autoSurface: 'border-blue-500/35 bg-blue-500/[0.035]',
    freeSurface: 'border-blue-500/30 bg-blue-500/[0.02]',
    badge: 'border-blue-500/40 bg-card/95 text-foreground',
    pill: 'bg-blue-500/14 text-blue-600 dark:text-blue-400',
    dot: 'bg-blue-500',
  },
  violet: {
    autoSurface: 'border-violet-500/35 bg-violet-500/[0.035]',
    freeSurface: 'border-violet-500/30 bg-violet-500/[0.02]',
    badge: 'border-violet-500/40 bg-card/95 text-foreground',
    pill: 'bg-violet-500/14 text-violet-600 dark:text-violet-400',
    dot: 'bg-violet-500',
  },
  amber: {
    autoSurface: 'border-amber-500/35 bg-amber-500/[0.035]',
    freeSurface: 'border-amber-500/30 bg-amber-500/[0.02]',
    badge: 'border-amber-500/40 bg-card/95 text-foreground',
    pill: 'bg-amber-500/14 text-amber-600 dark:text-amber-400',
    dot: 'bg-amber-500',
  },
}

function getAutoLayoutBadgeText(node: CanvasFrameSceneNode): string | null {
  if (node.layoutMode === 'NONE') return null
  if (node.layoutWrap === 'WRAP') return 'AUTO · GRID'
  if (node.layoutMode === 'HORIZONTAL') return 'AUTO · ROW'
  return 'AUTO · COL'
}

function FrameHeaderIcon({ node }: { node: CanvasFrameSceneNode }) {
  if (node.layoutMode === 'NONE') {
    return <Box className="size-3 shrink-0 text-muted-foreground" aria-hidden />
  }
  if (node.layoutWrap === 'WRAP') {
    return <LayoutGrid className="size-3 shrink-0 text-primary" aria-hidden />
  }
  if (node.layoutMode === 'HORIZONTAL') {
    return <Columns3 className="size-3 shrink-0 text-primary" aria-hidden />
  }
  return <Rows3 className="size-3 shrink-0 text-primary" aria-hidden />
}

export const CanvasFrameView = memo(function CanvasFrameView({
  node,
  selected,
}: {
  node: CanvasFrameSceneNode
  selected: boolean
}) {
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState(node.name)

  useEffect(() => {
    if (!renaming) setDraftName(node.name)
  }, [node.name, renaming])

  const commitRename = () => {
    setRenaming(false)
    const next = draftName.trim()
    if (next && next !== node.name) {
      updateNode(node.id, { name: next })
    } else {
      setDraftName(node.name)
    }
  }

  const accentKey = node.accent ?? 'slate'
  const style = FRAME_ACCENT_STYLES[accentKey] ?? FRAME_ACCENT_STYLES.slate
  const isAutoLayout = node.layoutMode !== 'NONE'
  const autoBadge = getAutoLayoutBadgeText(node)

  return (
    <div
      data-testid={`canvas-frame-${node.id}`}
      className={`relative h-full w-full rounded-2xl transition-colors ${
        isAutoLayout
          ? `border ${style.autoSurface}`
          : `border-2 border-dashed ${style.freeSurface}`
      } ${selected ? 'ring-2 ring-primary' : ''} ${
        node.clipsContent ? 'overflow-hidden' : ''
      }`}
    >
      {/* Figma Auto-Layout top-left header pill positioned cleanly on top frame edge */}
      <div
        data-frame-header="true"
        onDoubleClick={(e) => {
          e.stopPropagation()
          setDraftName(node.name)
          setRenaming(true)
        }}
        className={`absolute -top-3 left-3.5 z-10 inline-flex max-w-[380px] items-center gap-1.5 rounded-md border px-2 py-0.5 shadow-xs backdrop-blur-xs ${style.badge}`}
      >
        <span className={`size-1.5 shrink-0 rounded-full ${style.dot}`} aria-hidden />
        <FrameHeaderIcon node={node} />

        {renaming ? (
          <input
            type="text"
            value={draftName}
            autoFocus
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraftName(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                commitRename()
              }
              if (e.key === 'Escape') {
                e.stopPropagation()
                setDraftName(node.name)
                setRenaming(false)
              }
            }}
            className="w-40 bg-transparent text-[11px] font-semibold text-foreground outline-none"
          />
        ) : (
          <span className="truncate text-[11px] font-semibold tracking-tight">
            {node.name}
          </span>
        )}

        {autoBadge && (
          <span
            className={`shrink-0 rounded px-1.5 py-px font-mono text-[9px] font-bold tracking-wider uppercase ${style.pill}`}
          >
            {autoBadge}
          </span>
        )}
      </div>
    </div>
  )
})

// ==================== 2. Free Canvas Typography (`TEXT`) ====================

const TEXT_TONE_CLASSES: Record<CanvasTextTone, string> = {
  foreground: 'text-foreground',
  muted: 'text-muted-foreground',
  emerald: 'text-emerald-500',
  blue: 'text-blue-500',
  amber: 'text-amber-500',
  violet: 'text-violet-500',
}

const FONT_WEIGHT_VALUES: Record<CanvasTextSceneNode['fontWeight'], number> = {
  normal: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
}

export const CanvasTextView = memo(function CanvasTextView({
  node,
  selected,
  editing,
  onEnterEdit,
  onExitEdit,
}: {
  node: CanvasTextSceneNode
  selected: boolean
  editing: boolean
  onEnterEdit: (id: string) => void
  onExitEdit: (id: string) => void
}) {
  const { t } = useTranslation()
  const updateNode = useTradingCanvasStore((s) => s.updateNode)

  const toneClass = TEXT_TONE_CLASSES[node.tone ?? 'foreground'] ?? TEXT_TONE_CLASSES.foreground
  const fontWeight = FONT_WEIGHT_VALUES[node.fontWeight] ?? 600
  const textAlign =
    node.textAlignHorizontal === 'CENTER'
      ? 'center'
      : node.textAlignHorizontal === 'RIGHT'
        ? 'right'
        : 'left'

  return (
    <div
      data-testid={`canvas-text-${node.id}`}
      onDoubleClick={(e) => {
        e.stopPropagation()
        onEnterEdit(node.id)
      }}
      className={`relative flex h-full w-full min-h-0 min-w-0 items-start rounded-lg px-2 py-1 transition-colors ${
        editing
          ? 'bg-card/85 ring-2 ring-primary backdrop-blur-xs'
          : selected
            ? 'bg-card/35'
            : 'hover:bg-card/20'
      }`}
    >
      {editing ? (
        <textarea
          value={node.characters}
          autoFocus
          placeholder={t('canvas.widgetText')}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onChange={(e) => updateNode(node.id, { characters: e.target.value })}
          onBlur={() => onExitEdit(node.id)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
              e.stopPropagation()
              onExitEdit(node.id)
            }
          }}
          style={{
            fontSize: `${node.fontSize}px`,
            fontWeight,
            textAlign,
            lineHeight: 1.25,
          }}
          className={`h-full w-full resize-none bg-transparent outline-none ${toneClass}`}
        />
      ) : (
        <div
          style={{
            fontSize: `${node.fontSize}px`,
            fontWeight,
            textAlign,
            lineHeight: 1.25,
          }}
          className={`w-full whitespace-pre-wrap break-words select-none ${toneClass}`}
        >
          {node.characters.trim().length > 0 ? (
            node.characters
          ) : (
            <span className="italic text-muted-foreground/60">
              {t('canvas.widgetText')}
            </span>
          )}
        </div>
      )}
    </div>
  )
})

// ==================== 3. Magnetic SVG Connectors Layer (`CONNECTOR`) ====================

export interface DraftConnectorPreview {
  readonly startX: number
  readonly startY: number
  readonly endX: number
  readonly endY: number
}

export interface CanvasConnectorsSvgLayerProps {
  readonly connectors: ReadonlyArray<CanvasConnectorSceneNode>
  readonly worldRectMap: ReadonlyMap<
    string,
    {
      worldX: number
      worldY: number
      width: number
      height: number
      parentId?: string | null
    }
  >
  readonly selectedIds: ReadonlyArray<string>
  readonly draftConnector?: DraftConnectorPreview | null
  readonly onSelectConnector?: (id: string, additive: boolean) => void
}

type ConnectorColorKey = CanvasSectionAccent | 'primary'

const CONNECTOR_STROKE_COLORS: Record<
  ConnectorColorKey,
  {
    stroke: string
    pillBorder: string
    pillDot: string
  }
> = {
  slate: {
    stroke: 'var(--muted-foreground)',
    pillBorder: 'border-border/90',
    pillDot: 'bg-muted-foreground',
  },
  emerald: {
    stroke: '#10b981',
    pillBorder: 'border-emerald-500/45',
    pillDot: 'bg-emerald-500',
  },
  blue: {
    stroke: '#3b82f6',
    pillBorder: 'border-blue-500/45',
    pillDot: 'bg-blue-500',
  },
  violet: {
    stroke: '#8b5cf6',
    pillBorder: 'border-violet-500/45',
    pillDot: 'bg-violet-500',
  },
  amber: {
    stroke: '#f59e0b',
    pillBorder: 'border-amber-500/45',
    pillDot: 'bg-amber-500',
  },
  primary: {
    stroke: 'var(--primary)',
    pillBorder: 'border-primary/60',
    pillDot: 'bg-primary',
  },
}

const CONNECTOR_MARKER_KEYS: ReadonlyArray<ConnectorColorKey> = [
  'slate',
  'emerald',
  'blue',
  'violet',
  'amber',
  'primary',
]

function buildDraftConnectorPath(draft: DraftConnectorPreview): string {
  const dx = draft.endX - draft.startX
  const dy = draft.endY - draft.startY
  const dist = Math.hypot(dx, dy)
  if (dist < 24) {
    return `M ${draft.startX.toFixed(1)} ${draft.startY.toFixed(1)} L ${draft.endX.toFixed(1)} ${draft.endY.toFixed(1)}`
  }
  const tension = Math.max(36, Math.min(150, dist * 0.38))
  if (Math.abs(dx) >= Math.abs(dy)) {
    const dir = dx >= 0 ? 1 : -1
    const c1x = draft.startX + dir * tension
    const c2x = draft.endX - dir * tension
    return `M ${draft.startX.toFixed(1)} ${draft.startY.toFixed(1)} C ${c1x.toFixed(1)} ${draft.startY.toFixed(1)}, ${c2x.toFixed(1)} ${draft.endY.toFixed(1)}, ${draft.endX.toFixed(1)} ${draft.endY.toFixed(1)}`
  }
  const dir = dy >= 0 ? 1 : -1
  const c1y = draft.startY + dir * tension
  const c2y = draft.endY - dir * tension
  return `M ${draft.startX.toFixed(1)} ${draft.startY.toFixed(1)} C ${draft.startX.toFixed(1)} ${c1y.toFixed(1)}, ${draft.endX.toFixed(1)} ${c2y.toFixed(1)}, ${draft.endX.toFixed(1)} ${draft.endY.toFixed(1)}`
}

export const CanvasConnectorsSvgLayer = memo(function CanvasConnectorsSvgLayer({
  connectors,
  worldRectMap,
  selectedIds,
  draftConnector,
  onSelectConnector,
}: CanvasConnectorsSvgLayerProps) {
  const { t } = useTranslation()
  const rawMarkerId = useId().replace(/:/g, '')
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const selectNode = useTradingCanvasStore((s) => s.selectNode)

  const [editingConnectorId, setEditingConnectorId] = useState<string | null>(null)
  const [draftLabel, setDraftLabel] = useState('')

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  const resolvedConnectors = useMemo(
    () =>
      connectors
        .map((conn) => {
          const geom = resolveConnectorGeometry(conn, worldRectMap)
          return geom ? { conn, geom } : null
        })
        .filter((item): item is NonNullable<typeof item> => item !== null),
    [connectors, worldRectMap],
  )

  const handleSelect = (id: string, additive: boolean) => {
    if (onSelectConnector) {
      onSelectConnector(id, additive)
    } else {
      selectNode(id, additive)
    }
  }

  const commitLabelEdit = (conn: CanvasConnectorSceneNode) => {
    setEditingConnectorId(null)
    const trimmed = draftLabel.trim()
    const prev = conn.text?.characters ?? ''
    if (trimmed !== prev) {
      updateNode(conn.id, { text: { characters: trimmed } })
    }
  }

  return (
    <>
      <svg
        className="pointer-events-none absolute left-0 top-0 z-[15] overflow-visible"
        style={{ width: 1, height: 1 }}
        aria-hidden={resolvedConnectors.length === 0 && !draftConnector}
      >
        <defs>
          {CONNECTOR_MARKER_KEYS.map((colorKey) => (
            <marker
              key={colorKey}
              id={`conn-arrow-${rawMarkerId}-${colorKey}`}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path
                d="M 1 1.5 L 9 5 L 1 8.5 z"
                fill={CONNECTOR_STROKE_COLORS[colorKey].stroke}
              />
            </marker>
          ))}
        </defs>

        {resolvedConnectors.map(({ conn, geom }) => {
          const isSelected = selectedSet.has(conn.id)
          const baseColor: ConnectorColorKey = conn.strokeColor ?? 'slate'
          const activeColor: ConnectorColorKey = isSelected ? 'primary' : baseColor
          const colorStyle =
            CONNECTOR_STROKE_COLORS[activeColor] ?? CONNECTOR_STROKE_COLORS.slate
          const strokeWeight = Math.max(1.5, conn.strokeWeight ?? 2)

          return (
            <g key={conn.id}>
              {/* Selection halo */}
              {isSelected && (
                <path
                  d={geom.pathD}
                  fill="none"
                  stroke="var(--primary)"
                  strokeOpacity={0.22}
                  strokeWidth={strokeWeight + 5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Crisp visible magnetic stroke */}
              <path
                d={geom.pathD}
                fill="none"
                stroke={colorStyle.stroke}
                strokeWidth={isSelected ? strokeWeight + 0.5 : strokeWeight}
                strokeLinecap="round"
                strokeLinejoin="round"
                markerEnd={`url(#conn-arrow-${rawMarkerId}-${activeColor})`}
              />

              {/* Origin magnetic port dot */}
              <circle
                cx={geom.startX}
                cy={geom.startY}
                r={isSelected ? 4 : 3.2}
                fill={colorStyle.stroke}
              />

              {/* Wide invisible interactive hit path */}
              <path
                d={geom.pathD}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                data-testid={`canvas-connector-${conn.id}`}
                className="pointer-events-auto cursor-pointer"
                onMouseDown={(e) => {
                  e.stopPropagation()
                  handleSelect(conn.id, e.shiftKey || e.metaKey)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  handleSelect(conn.id, false)
                  setDraftLabel(conn.text?.characters ?? '')
                  setEditingConnectorId(conn.id)
                }}
              />
            </g>
          )
        })}

        {/* Live drag-to-connect magnetic preview arrow */}
        {draftConnector && (
          <g data-testid="canvas-draft-connector">
            <path
              d={buildDraftConnectorPath(draftConnector)}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={2.25}
              strokeDasharray="6 4"
              strokeLinecap="round"
              markerEnd={`url(#conn-arrow-${rawMarkerId}-primary)`}
            />
            <circle
              cx={draftConnector.startX}
              cy={draftConnector.startY}
              r={4}
              fill="var(--primary)"
            />
          </g>
        )}
      </svg>

      {/* Positioned world-coordinate causal connector pills at exact Bezier midpoints */}
      {resolvedConnectors.map(({ conn, geom }) => {
        const isSelected = selectedSet.has(conn.id)
        const isEditing = editingConnectorId === conn.id
        const label = conn.text?.characters?.trim() ?? ''
        if (!label && !isSelected && !isEditing) return null

        const baseColor: ConnectorColorKey = conn.strokeColor ?? 'slate'
        const colorStyle =
          CONNECTOR_STROKE_COLORS[isSelected ? 'primary' : baseColor]
          ?? CONNECTOR_STROKE_COLORS.slate

        return (
          <div
            key={`label-${conn.id}`}
            data-testid={`canvas-connector-label-${conn.id}`}
            style={{
              left: `${geom.midX}px`,
              top: `${geom.midY}px`,
              transform: 'translate(-50%, -50%)',
            }}
            onMouseDown={(e) => {
              e.stopPropagation()
              handleSelect(conn.id, e.shiftKey || e.metaKey)
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              setDraftLabel(conn.text?.characters ?? '')
              setEditingConnectorId(conn.id)
            }}
            className={`pointer-events-auto absolute z-[16] inline-flex max-w-[220px] cursor-pointer items-center gap-1.5 rounded-full border bg-card/95 px-2.5 py-0.5 text-[10.5px] font-semibold text-foreground shadow-sm backdrop-blur-xs transition-colors ${
              colorStyle.pillBorder
            } ${isSelected ? 'ring-1 ring-primary' : ''}`}
          >
            <span
              className={`size-1.5 shrink-0 rounded-full ${
                (CONNECTOR_STROKE_COLORS[baseColor] ?? CONNECTOR_STROKE_COLORS.slate).pillDot
              }`}
              aria-hidden
            />
            {isEditing ? (
              <input
                type="text"
                value={draftLabel}
                autoFocus
                placeholder={t('canvas.connectorLabelPlaceholder')}
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onChange={(e) => setDraftLabel(e.target.value)}
                onBlur={() => commitLabelEdit(conn)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                    commitLabelEdit(conn)
                  }
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setEditingConnectorId(null)
                  }
                }}
                className="w-28 bg-transparent text-[10.5px] font-semibold text-foreground outline-none placeholder:text-muted-foreground/60"
              />
            ) : (
              <span className="truncate">
                {label || t('canvas.connectorLabelPlaceholder')}
              </span>
            )}
          </div>
        )
      })}
    </>
  )
})
