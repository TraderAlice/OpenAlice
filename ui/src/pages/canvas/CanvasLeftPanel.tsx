import { memo, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Box,
  Columns3,
  FileStack,
  FolderKanban,
  GripVertical,
  Layers,
  LayoutGrid,
  Newspaper,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Spline,
  StickyNote,
  Trash2,
  TrendingUp,
  Type,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { barsApi, type AssetClass, type BarSourceCandidate } from '../../api/market'
import { TopBar } from '../../components/PageTopBar'
import { AssetTagBadge, PctChangePill } from '../market/overview/MarketBoardPrimitives'
import {
  formatBoardPrice,
  useMarketBoardsData,
  type UnifiedBoardRow,
} from '../market/overview/useMarketBoardsData'
import { GLOBAL_BENCHMARK_SLOTS } from '../market/overview/useMarketOverviewData'
import { useCanvasEnrichedBoardRows } from './CanvasMarketWidgets'
import { getActiveCanvasPage, useTradingCanvasStore } from './store'
import {
  buildWorldRectMap,
  countPageSceneNodes,
  flattenPageScene,
  getCanvasChannelMeta,
  inferCanvasAssetTag,
  isHeatmapInstanceNode,
  isKlineInstanceNode,
  isScannerInstanceNode,
  isWireInstanceNode,
  resolveConnectorGeometry,
  type CanvasChannelColor,
  type FlattenedSceneEntry,
  type SceneNode,
} from './types'

export const CANVAS_DND_MIME = 'application/x-openalice-canvas'

type LeftDrawerTab = 'assets' | 'layers'

interface QuickDropRow {
  readonly key: string
  readonly symbol: string
  readonly name: string
  readonly assetClass: AssetClass
  readonly barId?: string
  readonly tag: string
  readonly price: number | null
  readonly changePct: number | null
}

function toQuickDropRow(row: UnifiedBoardRow): QuickDropRow {
  return {
    key: row.key,
    symbol: row.symbol,
    name: row.name,
    assetClass: row.assetClass,
    barId: row.barId,
    tag: row.tag,
    price: row.price,
    changePct: row.changePct,
  }
}

function setCanvasDragPayload(
  e: React.DragEvent<HTMLElement>,
  payload: Record<string, unknown>,
): void {
  try {
    e.dataTransfer.effectAllowed = 'copy'
    const serialized = JSON.stringify(payload)
    e.dataTransfer.setData(CANVAS_DND_MIME, serialized)
    e.dataTransfer.setData('text/plain', String(payload.symbol ?? payload.type ?? ''))
  } catch {
    // ignore environments where dataTransfer is stubbed
  }
}

function getNodeChannel(node: SceneNode): CanvasChannelColor {
  if (node.type === 'INSTANCE') {
    return node.componentProperties.channel
  }
  return 'none'
}

function nodeDisplayLabel(
  node: SceneNode,
  labels: {
    scanner: string
    heatmap: string
    wire: string
    section: string
    frame: string
    note: string
    text: string
    connector: string
  },
): { title: string; subtitle: string; isAutoFrame: boolean; isMonospaceTitle: boolean } {
  if (isKlineInstanceNode(node)) {
    const p = node.componentProperties
    return {
      title: p.symbol,
      subtitle: `${p.interval.toUpperCase()} · ${p.name}`,
      isAutoFrame: false,
      isMonospaceTitle: true,
    }
  }
  if (isScannerInstanceNode(node)) {
    return {
      title: labels.scanner,
      subtitle: node.componentProperties.preset.replace('_', ' ').toUpperCase(),
      isAutoFrame: false,
      isMonospaceTitle: false,
    }
  }
  if (isHeatmapInstanceNode(node)) {
    return {
      title: labels.heatmap,
      subtitle: node.componentProperties.lens.replace('_', ' ').toUpperCase(),
      isAutoFrame: false,
      isMonospaceTitle: false,
    }
  }
  if (isWireInstanceNode(node)) {
    return {
      title: labels.wire,
      subtitle: node.componentProperties.onlyImportant ? 'IMPORTANT' : 'LIVE 7×24',
      isAutoFrame: false,
      isMonospaceTitle: false,
    }
  }

  switch (node.type) {
    case 'SECTION':
      return {
        title: node.name || labels.section,
        subtitle: `${node.children.length} · ${Math.round(node.width)}×${Math.round(node.height)}`,
        isAutoFrame: false,
        isMonospaceTitle: false,
      }
    case 'FRAME': {
      const modeDesc =
        node.layoutMode === 'NONE'
          ? 'FREE'
          : node.layoutWrap === 'WRAP'
            ? 'WRAP GRID'
            : node.layoutMode === 'HORIZONTAL'
              ? 'ROW'
              : 'COLUMN'
      return {
        title: node.name || labels.frame,
        subtitle: `${modeDesc} · ${node.children.length}`,
        isAutoFrame: node.layoutMode !== 'NONE',
        isMonospaceTitle: false,
      }
    }
    case 'STICKY':
      return {
        title: node.name || labels.note,
        subtitle: `${Math.round(node.width)}×${Math.round(node.height)}`,
        isAutoFrame: false,
        isMonospaceTitle: false,
      }
    case 'TEXT': {
      const firstLine = node.characters.split('\n')[0]?.trim()
      return {
        title: firstLine || node.name || labels.text,
        subtitle: `${node.fontSize}px · ${node.fontWeight}`,
        isAutoFrame: false,
        isMonospaceTitle: false,
      }
    }
    case 'CONNECTOR':
      return {
        title: node.text?.characters?.trim() || node.name || labels.connector,
        subtitle: node.connectorLineType,
        isAutoFrame: false,
        isMonospaceTitle: false,
      }
  }
}

function LayerSceneNodeIcon({ node }: { node: SceneNode }) {
  if (isKlineInstanceNode(node)) {
    return <TrendingUp className="size-3.5 shrink-0 text-primary" aria-hidden />
  }
  if (isScannerInstanceNode(node)) {
    return <Activity className="size-3.5 shrink-0 text-success" aria-hidden />
  }
  if (isHeatmapInstanceNode(node)) {
    return <LayoutGrid className="size-3.5 shrink-0 text-info" aria-hidden />
  }
  if (isWireInstanceNode(node)) {
    return <Newspaper className="size-3.5 shrink-0 text-warning" aria-hidden />
  }

  switch (node.type) {
    case 'SECTION':
      return <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    case 'FRAME':
      return node.layoutMode !== 'NONE' ? (
        <Columns3 className="size-3.5 shrink-0 text-primary" aria-hidden />
      ) : (
        <Box className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      )
    case 'STICKY':
      return <StickyNote className="size-3.5 shrink-0 text-amber-500" aria-hidden />
    case 'TEXT':
      return <Type className="size-3.5 shrink-0 text-violet-500" aria-hidden />
    case 'CONNECTOR':
      return <Spline className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
  }
}

export const CanvasLeftPanel = memo(function CanvasLeftPanel({
  stageSize,
}: {
  stageSize: { width: number; height: number }
}) {
  const { t } = useTranslation()

  const activePageId = useTradingCanvasStore((s) => getActiveCanvasPage(s.doc).id)
  const activePageChildren = useTradingCanvasStore(
    (s) => getActiveCanvasPage(s.doc).children,
  )
  const pageSignatures = useTradingCanvasStore(
    useShallow((s) =>
      s.doc.children.map((p) => `${p.id}\n${countPageSceneNodes(p.children)}\n${p.name}`),
    ),
  )
  const pagesSummary = useMemo(
    () =>
      pageSignatures.map((sig) => {
        const firstNl = sig.indexOf('\n')
        const secondNl = sig.indexOf('\n', firstNl + 1)
        return {
          id: sig.slice(0, firstNl),
          nodeCount: Number(sig.slice(firstNl + 1, secondNl)),
          name: sig.slice(secondNl + 1),
        }
      }),
    [pageSignatures],
  )

  const selectedIds = useTradingCanvasStore((s) => s.selectedIds)
  const setActivePage = useTradingCanvasStore((s) => s.setActivePage)
  const addPage = useTradingCanvasStore((s) => s.addPage)
  const renamePage = useTradingCanvasStore((s) => s.renamePage)
  const deletePage = useTradingCanvasStore((s) => s.deletePage)
  const setViewport = useTradingCanvasStore((s) => s.setViewport)
  const togglePanels = useTradingCanvasStore((s) => s.togglePanels)
  const selectNode = useTradingCanvasStore((s) => s.selectNode)
  const addKlineFrame = useTradingCanvasStore((s) => s.addKlineFrame)
  const addWidget = useTradingCanvasStore((s) => s.addWidget)
  const addSection = useTradingCanvasStore((s) => s.addSection)
  const addFrame = useTradingCanvasStore((s) => s.addFrame)
  const addNote = useTradingCanvasStore((s) => s.addNote)
  const addText = useTradingCanvasStore((s) => s.addText)

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  const [activeTab, setActiveTab] = useState<LeftDrawerTab>('assets')
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  // Federated ticker search state (debounced 180ms)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<BarSourceCandidate[]>([])
  const [searching, setSearching] = useState(false)

  const { watchlistRows: rawWatchlistRows, gainers } = useMarketBoardsData()
  const watchlistRows = useCanvasEnrichedBoardRows(rawWatchlistRows)

  useEffect(() => {
    const q = searchQuery.trim()
    if (!q) {
      setSearchHits([])
      setSearching(false)
      return
    }

    let alive = true
    setSearching(true)
    const timer = setTimeout(() => {
      barsApi
        .searchSources(q, 8)
        .then((res) => {
          if (!alive) return
          const candidates = Array.isArray(res)
            ? (res as BarSourceCandidate[])
            : Array.isArray(res?.candidates)
              ? res.candidates
              : []
          setSearchHits(candidates)
        })
        .catch(() => {
          if (!alive) return
          setSearchHits([])
        })
        .finally(() => {
          if (alive) setSearching(false)
        })
    }, 180)

    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [searchQuery])

  const quickDropRows = useMemo<QuickDropRow[]>(() => {
    const seen = new Set<string>()
    const out: QuickDropRow[] = []

    for (const row of watchlistRows) {
      const key = `${row.assetClass}:${row.symbol.toUpperCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(toQuickDropRow(row))
    }

    let addedGainers = 0
    for (const row of gainers) {
      if (addedGainers >= 6) break
      const key = `${row.assetClass}:${row.symbol.toUpperCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(toQuickDropRow(row))
      addedGainers += 1
    }

    if (out.length === 0) {
      for (const bench of GLOBAL_BENCHMARK_SLOTS.slice(0, 6)) {
        out.push({
          key: bench.key,
          symbol: bench.symbol,
          name: bench.label,
          assetClass: bench.assetClass,
          barId: bench.barId,
          tag: bench.tag,
          price: null,
          changePct: null,
        })
      }
    }

    return out
  }, [watchlistRows, gainers])

  const startRenamePage = (pageId: string, currentName: string) => {
    setRenamingPageId(pageId)
    setRenameDraft(currentName)
  }

  const commitRenamePage = (pageId: string, fallbackName: string) => {
    const trimmed = renameDraft.trim()
    renamePage(pageId, trimmed || fallbackName)
    setRenamingPageId(null)
  }

  const spawnCandidateKline = (hit: BarSourceCandidate) => {
    const assetClass: AssetClass = hit.assetClass === 'unknown' ? 'equity' : hit.assetClass
    const tag = inferCanvasAssetTag(assetClass, hit.symbol, hit.barId)
    addKlineFrame({
      symbol: hit.symbol,
      name: hit.name || hit.symbol,
      assetClass,
      barId: hit.barId,
      tag,
    })
  }

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && searchQuery) {
      e.preventDefault()
      setSearchQuery('')
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
      const trimmed = searchQuery.trim()
      if (!trimmed) return
      if (searchHits.length > 0) {
        spawnCandidateKline(searchHits[0]!)
      } else if (/^[A-Za-z0-9.=^-]{1,16}$/.test(trimmed)) {
        const upper = trimmed.toUpperCase()
        const assetClass: AssetClass = upper.includes('-USD') ? 'crypto' : 'equity'
        addKlineFrame({
          symbol: upper,
          name: upper,
          assetClass,
          tag: inferCanvasAssetTag(assetClass, upper),
        })
      }
      setSearchQuery('')
    }
  }

  const flattenedLayers = useMemo(
    () =>
      flattenPageScene({
        id: activePageId,
        type: 'CANVAS',
        name: '',
        viewport: { x: 0, y: 0, zoom: 1 },
        children: activePageChildren,
      }),
    [activePageId, activePageChildren],
  )

  const worldRectMap = useMemo(
    () => buildWorldRectMap(flattenedLayers),
    [flattenedLayers],
  )

  const focusAndCenterEntry = (entry: FlattenedSceneEntry, additive: boolean) => {
    selectNode(entry.node.id, additive)
    const currentPage = getActiveCanvasPage(useTradingCanvasStore.getState().doc)
    const zoom = currentPage.viewport.zoom || 0.85
    const sw = stageSize.width > 0 ? stageSize.width : 920
    const sh = stageSize.height > 0 ? stageSize.height : 640

    let centerX = entry.worldX + entry.width / 2
    let centerY = entry.worldY + entry.height / 2

    if (entry.node.type === 'CONNECTOR') {
      const geom = resolveConnectorGeometry(entry.node, worldRectMap)
      if (!geom) return
      centerX = geom.midX
      centerY = geom.midY
    }

    setViewport({
      x: Math.round(sw / 2 - centerX * zoom),
      y: Math.round(sh / 2 - centerY * zoom),
      zoom,
    })
  }

  const kindLabels = useMemo(
    () => ({
      scanner: t('canvas.widgetScanner'),
      heatmap: t('canvas.widgetHeatmap'),
      wire: t('canvas.widgetWire'),
      section: t('canvas.widgetSection'),
      frame: t('canvas.widgetFrame'),
      note: t('canvas.widgetNote'),
      text: t('canvas.widgetText'),
      connector: t('canvas.widgetConnector'),
    }),
    [t],
  )

  return (
    <aside
      data-testid="canvas-left-panel"
      className="w-64 shrink-0 border-r border-border bg-sidebar text-sidebar-foreground flex flex-col min-h-0 select-none"
    >
      {/* Figma UI3 Left Bar Header: Single Minimize-UI (⌘\) Button */}
      <TopBar
        title={t('nav.item.canvas')}
        actions={
          <button
            type="button"
            data-testid="canvas-collapse-left-btn"
            onClick={() => togglePanels()}
            title={t('canvas.togglePanels')}
            aria-label={t('canvas.togglePanels')}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <PanelLeftClose className="size-4" aria-hidden />
          </button>
        }
      />

      {/* Top Figma Pages Section */}
      <div className="border-b border-border px-2.5 py-2">
        <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            <FileStack className="size-3.5 text-muted-foreground/80" aria-hidden />
            <span>{t('canvas.pagesHeading')}</span>
            <span className="rounded bg-muted px-1 py-px font-mono text-[10px] font-medium text-muted-foreground">
              {pagesSummary.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => addPage()}
            title={t('canvas.newPage')}
            aria-label={t('canvas.newPage')}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        </div>

        <div className="max-h-32 space-y-0.5 overflow-y-auto pr-0.5">
          {pagesSummary.map((page) => {
            const isActive = page.id === activePageId
            const isRenaming = renamingPageId === page.id

            return (
              <div
                key={page.id}
                onClick={() => {
                  if (!isRenaming) setActivePage(page.id)
                }}
                onDoubleClick={() => startRenamePage(page.id, page.name)}
                className={`group flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-primary/12 font-medium text-foreground ring-1 ring-primary/25'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                }`}
              >
                <span
                  className={`size-1.5 shrink-0 rounded-full ${
                    isActive ? 'bg-primary' : 'bg-muted-foreground/35'
                  }`}
                  aria-hidden
                />

                {isRenaming ? (
                  <input
                    type="text"
                    value={renameDraft}
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => commitRenamePage(page.id, page.name)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                        commitRenamePage(page.id, page.name)
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setRenamingPageId(null)
                      }
                    }}
                    className="h-5 min-w-0 flex-1 rounded border border-primary/40 bg-background px-1.5 text-[12px] text-foreground focus:outline-none"
                  />
                ) : (
                  <span className="min-w-0 flex-1 truncate">{page.name}</span>
                )}

                {!isRenaming && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <span className="font-mono text-[10px] text-muted-foreground/70 group-hover:hidden">
                      {page.nodeCount}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        startRenamePage(page.id, page.name)
                      }}
                      className="hidden size-4 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground group-hover:inline-flex"
                      aria-label={page.name}
                    >
                      <Pencil className="size-2.5" aria-hidden />
                    </button>
                    {pagesSummary.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          deletePage(page.id)
                        }}
                        title={t('canvas.deletePageAria')}
                        aria-label={t('canvas.deletePageAria')}
                        className="hidden size-4 items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive group-hover:inline-flex"
                      >
                        <Trash2 className="size-2.5" aria-hidden />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Middle Switcher: Assets (default) vs Layers */}
      <div className="border-b border-border bg-muted/25 p-1.5">
        <div className="grid grid-cols-2 gap-1 rounded-md bg-muted/70 p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('assets')}
            className={`inline-flex items-center justify-center gap-1.5 rounded py-1 text-[11.5px] font-medium transition-colors ${
              activeTab === 'assets'
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Sparkles className="size-3 text-primary" aria-hidden />
            <span>{t('canvas.assetsHeading')}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('layers')}
            className={`inline-flex items-center justify-center gap-1.5 rounded py-1 text-[11.5px] font-medium transition-colors ${
              activeTab === 'layers'
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Layers className="size-3" aria-hidden />
            <span>{t('canvas.layersHeading')}</span>
            <span className="font-mono text-[10px] text-muted-foreground">
              {flattenedLayers.length}
            </span>
          </button>
        </div>
      </div>

      {/* Scrollable Tab Content */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {activeTab === 'assets' ? (
          <div className="space-y-3.5 p-2.5">
            {/* 1. Federated Ticker Search -> K-Line Frame */}
            <div className="space-y-1.5">
              <div className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground/70"
                  aria-hidden
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder={t('canvas.searchTickerPlaceholder')}
                  aria-label={t('canvas.searchTickerPlaceholder')}
                  className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-7 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/50 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label="Clear"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                )}
              </div>

              {searchQuery.trim().length > 0 && (
                <div className="rounded-md border border-border bg-background/80 p-1 space-y-0.5">
                  {searching && searchHits.length === 0 ? (
                    <div className="px-2 py-2 text-[11px] text-muted-foreground">
                      {t('market.overviewBoards.klineSearchingSources')}
                    </div>
                  ) : searchHits.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        const upper = searchQuery.trim().toUpperCase()
                        if (!upper) return
                        const assetClass: AssetClass = upper.includes('-USD')
                          ? 'crypto'
                          : 'equity'
                        addKlineFrame({
                          symbol: upper,
                          name: upper,
                          assetClass,
                          tag: inferCanvasAssetTag(assetClass, upper),
                        })
                        setSearchQuery('')
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[11.5px] hover:bg-muted/70"
                    >
                      <span className="font-mono font-semibold text-foreground">
                        {searchQuery.trim().toUpperCase()}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded bg-primary/12 px-1.5 py-0.5 text-[10.5px] font-medium text-primary">
                        <Plus className="size-2.5" aria-hidden />
                        {t('canvas.addKlineBtn')}
                      </span>
                    </button>
                  ) : (
                    searchHits.map((hit) => {
                      const assetClass: AssetClass =
                        hit.assetClass === 'unknown' ? 'equity' : hit.assetClass
                      const tag = inferCanvasAssetTag(assetClass, hit.symbol, hit.barId)

                      return (
                        <div
                          key={hit.barId}
                          draggable
                          onDragStart={(e) =>
                            setCanvasDragPayload(e, {
                              type: 'kline',
                              kind: 'kline',
                              symbol: hit.symbol,
                              name: hit.name || hit.symbol,
                              assetClass,
                              barId: hit.barId,
                              tag,
                            })
                          }
                          onClick={() => {
                            spawnCandidateKline(hit)
                            setSearchQuery('')
                          }}
                          title={t('canvas.spawnKlineTitle')}
                          className="group flex items-center justify-between gap-1.5 rounded px-2 py-1.5 cursor-pointer transition-colors hover:bg-muted/70"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[12px] font-semibold text-foreground">
                                {hit.symbol}
                              </span>
                              <span className="rounded bg-muted px-1 py-px font-mono text-[9.5px] text-muted-foreground">
                                {hit.sourceId}
                              </span>
                            </div>
                            {hit.name && (
                              <div className="truncate text-[10.5px] text-muted-foreground">
                                {hit.name}
                              </div>
                            )}
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                            <Plus className="size-2.5" aria-hidden />
                            {t('canvas.addKlineBtn')}
                          </span>
                        </div>
                      )
                    })
                  )}
                </div>
              )}
            </div>

            {/* 2. Market Widgets & Figma Primitives Gallery */}
            <div className="space-y-1.5">
              <div className="px-0.5 text-[10.5px] font-semibold tracking-wide text-muted-foreground uppercase">
                {t('canvas.widgetsGroup')}
              </div>

              <div className="space-y-1.5">
                <button
                  type="button"
                  data-testid="canvas-asset-frame"
                  draggable
                  onDragStart={(e) =>
                    setCanvasDragPayload(e, {
                      type: 'frame',
                      kind: 'frame',
                    })
                  }
                  onClick={() =>
                    addFrame({ layoutMode: 'HORIZONTAL', layoutWrap: 'WRAP' })
                  }
                  className="group flex w-full items-start gap-2.5 rounded-lg border border-border/80 bg-background/60 p-2 text-left transition-colors hover:border-primary/35 hover:bg-muted/50 cursor-grab active:cursor-grabbing"
                >
                  <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-primary/30 bg-primary/12 text-primary">
                    <Columns3 className="size-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[12px] font-medium text-foreground">
                        {t('canvas.widgetFrame')}
                      </span>
                      <Plus className="size-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                    </div>
                    <p className="line-clamp-2 text-[10.5px] leading-[14px] text-muted-foreground">
                      {t('canvas.widgetFrameDesc')}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  draggable
                  onDragStart={(e) =>
                    setCanvasDragPayload(e, {
                      type: 'widget-scanner',
                      kind: 'widget-scanner',
                    })
                  }
                  onClick={() => addWidget('market.scanner')}
                  className="group flex w-full items-start gap-2.5 rounded-lg border border-border/80 bg-background/60 p-2 text-left transition-colors hover:border-primary/35 hover:bg-muted/50 cursor-grab active:cursor-grabbing"
                >
                  <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-success/25 bg-success/12 text-success">
                    <Activity className="size-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[12px] font-medium text-foreground">
                        {t('canvas.widgetScanner')}
                      </span>
                      <Plus className="size-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                    </div>
                    <p className="line-clamp-2 text-[10.5px] leading-[14px] text-muted-foreground">
                      {t('canvas.widgetScannerDesc')}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  draggable
                  onDragStart={(e) =>
                    setCanvasDragPayload(e, {
                      type: 'widget-heatmap',
                      kind: 'widget-heatmap',
                    })
                  }
                  onClick={() => addWidget('market.heatmap')}
                  className="group flex w-full items-start gap-2.5 rounded-lg border border-border/80 bg-background/60 p-2 text-left transition-colors hover:border-primary/35 hover:bg-muted/50 cursor-grab active:cursor-grabbing"
                >
                  <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-info/25 bg-info/12 text-info">
                    <LayoutGrid className="size-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[12px] font-medium text-foreground">
                        {t('canvas.widgetHeatmap')}
                      </span>
                      <Plus className="size-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                    </div>
                    <p className="line-clamp-2 text-[10.5px] leading-[14px] text-muted-foreground">
                      {t('canvas.widgetHeatmapDesc')}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  draggable
                  onDragStart={(e) =>
                    setCanvasDragPayload(e, {
                      type: 'widget-wire',
                      kind: 'widget-wire',
                    })
                  }
                  onClick={() => addWidget('market.wire')}
                  className="group flex w-full items-start gap-2.5 rounded-lg border border-border/80 bg-background/60 p-2 text-left transition-colors hover:border-primary/35 hover:bg-muted/50 cursor-grab active:cursor-grabbing"
                >
                  <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-warning/30 bg-warning/12 text-warning">
                    <Newspaper className="size-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[12px] font-medium text-foreground">
                        {t('canvas.widgetWire')}
                      </span>
                      <Plus className="size-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                    </div>
                    <p className="line-clamp-2 text-[10.5px] leading-[14px] text-muted-foreground">
                      {t('canvas.widgetWireDesc')}
                    </p>
                  </div>
                </button>

                <div className="space-y-1">
                  <button
                    type="button"
                    data-testid="canvas-asset-section"
                    draggable
                    onDragStart={(e) =>
                      setCanvasDragPayload(e, {
                        type: 'section',
                        kind: 'section',
                      })
                    }
                    onClick={() => addSection()}
                    className="group flex w-full items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/60 px-2.5 py-1.5 text-left transition-colors hover:border-primary/35 hover:bg-muted/50 cursor-grab active:cursor-grabbing"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FolderKanban className="size-3.5 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                      <span className="text-[11.5px] font-medium text-foreground">
                        {t('canvas.widgetSection')}
                      </span>
                    </span>
                    <Plus className="size-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                  </button>

                  <button
                    type="button"
                    data-testid="canvas-asset-note"
                    draggable
                    onDragStart={(e) =>
                      setCanvasDragPayload(e, {
                        type: 'note',
                        kind: 'note',
                      })
                    }
                    onClick={() => addNote()}
                    className="group flex w-full items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/60 px-2.5 py-1.5 text-left transition-colors hover:border-primary/35 hover:bg-muted/50 cursor-grab active:cursor-grabbing"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <StickyNote className="size-3.5 shrink-0 text-amber-500" aria-hidden />
                      <span className="text-[11.5px] font-medium text-foreground">
                        {t('canvas.widgetNote')}
                      </span>
                    </span>
                    <Plus className="size-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                  </button>

                  <button
                    type="button"
                    data-testid="canvas-asset-text"
                    draggable
                    onDragStart={(e) =>
                      setCanvasDragPayload(e, {
                        type: 'text',
                        kind: 'text',
                      })
                    }
                    onClick={() => addText()}
                    className="group flex w-full items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/60 px-2.5 py-1.5 text-left transition-colors hover:border-primary/35 hover:bg-muted/50 cursor-grab active:cursor-grabbing"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Type className="size-3.5 shrink-0 text-violet-500" aria-hidden />
                      <span className="text-[11.5px] font-medium text-foreground">
                        {t('canvas.widgetText')}
                      </span>
                    </span>
                    <Plus className="size-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                  </button>
                </div>
              </div>
            </div>

            {/* 3. Watchlist & Hot Movers Quick-Drops */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[10.5px] font-semibold tracking-wide text-muted-foreground uppercase">
                  {t('canvas.quickPicksGroup')}
                </span>
                <span className="font-mono text-[10px] text-muted-foreground/70">
                  {quickDropRows.length}
                </span>
              </div>

              <div className="space-y-0.5">
                {quickDropRows.map((row) => (
                  <div
                    key={row.key}
                    draggable
                    onDragStart={(e) =>
                      setCanvasDragPayload(e, {
                        type: 'kline',
                        kind: 'kline',
                        symbol: row.symbol,
                        name: row.name,
                        assetClass: row.assetClass,
                        barId: row.barId,
                        tag: row.tag,
                      })
                    }
                    onClick={() =>
                      addKlineFrame({
                        symbol: row.symbol,
                        name: row.name,
                        assetClass: row.assetClass,
                        barId: row.barId,
                        tag: row.tag,
                      })
                    }
                    title={t('canvas.spawnKlineTitle')}
                    className="group flex items-center justify-between gap-1.5 rounded-md px-1.5 py-1.5 transition-colors hover:bg-muted/65 cursor-grab active:cursor-grabbing"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <GripVertical
                        className="size-3 shrink-0 text-muted-foreground/40 group-hover:text-muted-foreground"
                        aria-hidden
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="shrink-0 whitespace-nowrap font-mono text-[11.5px] font-semibold text-foreground">
                            {row.symbol}
                          </span>
                          <AssetTagBadge tag={row.tag} />
                        </div>
                        <div className="truncate text-[10.5px] text-muted-foreground">
                          {row.name}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-0.5">
                      <span className="font-mono text-[11px] tabular-nums text-foreground">
                        {formatBoardPrice(row.price)}
                      </span>
                      <PctChangePill pct={row.changePct} size="xs" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          /* Indented Figma SceneGraph Layers Hierarchy */
          <div className="p-1.5 space-y-0.5">
            {flattenedLayers.map((entry) => {
              const { node } = entry
              const isSelected = selectedSet.has(node.id)
              const info = nodeDisplayLabel(node, kindLabels)
              const channelId = getNodeChannel(node)
              const channel =
                channelId !== 'none' ? getCanvasChannelMeta(channelId) : null

              return (
                <button
                  key={node.id}
                  type="button"
                  data-testid={`canvas-layer-item-${node.id}`}
                  onClick={(e) =>
                    focusAndCenterEntry(entry, e.shiftKey || e.metaKey)
                  }
                  style={{ paddingLeft: `${8 + entry.depth * 14}px` }}
                  className={`flex w-full items-center gap-2 rounded-md pr-2 py-1.5 text-left transition-colors ${
                    isSelected
                      ? 'bg-primary/14 text-foreground ring-1 ring-primary/30'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  <LayerSceneNodeIcon node={node} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`truncate text-[12px] font-medium text-foreground ${
                          info.isMonospaceTitle ? 'font-mono font-semibold' : ''
                        }`}
                      >
                        {info.title}
                      </span>
                      {info.isAutoFrame && (
                        <span className="shrink-0 rounded bg-primary/14 px-1 py-px font-mono text-[9px] font-bold text-primary">
                          AUTO
                        </span>
                      )}
                      {channel && (
                        <span
                          className={`size-2 shrink-0 rounded-full ${channel.dotClass}`}
                          title={channel.label}
                        />
                      )}
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {info.subtitle}
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </aside>
  )
})
