import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlignHorizontalJustifyStart,
  ArrowUpRight,
  Box,
  BoxSelect,
  CheckCircle2,
  Columns3,
  ExternalLink,
  FolderKanban,
  Hand,
  LayoutGrid,
  MousePointerClick,
  Newspaper,
  PanelLeftClose,
  RotateCcw,
  Rows3,
  Settings2,
  Spline,
  StickyNote,
  Trash2,
  TrendingUp,
  Type,
  Ungroup,
  ZoomIn,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { HistoricalBar } from '../../api/market'
import {
  OrderEntryError,
  tradingApi,
  type ContractSearchHit,
} from '../../api/trading'
import type { Position } from '../../api/types'
import { useWorkspace } from '../../tabs/store'
import { AssetTagBadge, PctChangePill } from '../market/overview/MarketBoardPrimitives'
import {
  formatSignedPct,
  formatTerminalPrice,
  OVERVIEW_INTERVALS,
  useOverviewSlotBars,
  type OverviewAssetSlot,
} from '../market/overview/useMarketOverviewData'
import { getActiveCanvasPage, useTradingCanvasStore } from './store'
import {
  CANVAS_CHANNELS,
  flattenPageScene,
  isHeatmapInstanceNode,
  isKlineInstanceNode,
  isScannerInstanceNode,
  isWireInstanceNode,
  type CanvasChannelColor,
  type CanvasConnectorSceneNode,
  type CanvasFrameSceneNode,
  type CanvasNoteTone,
  type CanvasOrderOverlay,
  type CanvasPositionOverlay,
  type CanvasSectionAccent,
  type CanvasTextSceneNode,
  type CanvasTextTone,
  type ConnectorLineType,
  type FlattenedSceneEntry,
  type HeatmapComponentProperties,
  type KlineInstanceNode,
  type ScannerComponentProperties,
  type SceneNode,
} from './types'

interface PositionAccountMeta {
  readonly utaId: string
  readonly aliceId: string
}

const KLINE_SIZE_PRESETS: ReadonlyArray<{ label: string; w: number; h: number }> = [
  { label: 'S 380×250', w: 380, h: 250 },
  { label: 'M 470×290', w: 470, h: 290 },
  { label: 'L 640×380', w: 640, h: 380 },
]

const SECTION_ACCENTS: ReadonlyArray<{
  id: CanvasSectionAccent
  swatch: string
}> = [
  { id: 'slate', swatch: 'bg-slate-500' },
  { id: 'emerald', swatch: 'bg-emerald-500' },
  { id: 'blue', swatch: 'bg-blue-500' },
  { id: 'violet', swatch: 'bg-violet-500' },
  { id: 'amber', swatch: 'bg-amber-500' },
]

const NOTE_TONES: ReadonlyArray<{
  id: CanvasNoteTone
  swatch: string
}> = [
  { id: 'amber', swatch: 'bg-amber-500' },
  { id: 'blue', swatch: 'bg-blue-500' },
  { id: 'emerald', swatch: 'bg-emerald-500' },
  { id: 'slate', swatch: 'bg-slate-500' },
]

const TEXT_TONES: ReadonlyArray<{
  id: CanvasTextTone
  swatch: string
}> = [
  { id: 'foreground', swatch: 'bg-foreground' },
  { id: 'muted', swatch: 'bg-muted-foreground' },
  { id: 'emerald', swatch: 'bg-emerald-500' },
  { id: 'blue', swatch: 'bg-blue-500' },
  { id: 'amber', swatch: 'bg-amber-500' },
  { id: 'violet', swatch: 'bg-violet-500' },
]

const FRAME_GAP_PRESETS = [8, 16, 20, 28] as const
const FRAME_PADDING_PRESETS = [12, 20, 28] as const
const TEXT_FONT_SIZES = [16, 20, 28, 36, 48] as const

function isFixtureHost(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.fixtureState) {
    return true
  }
  if (typeof window !== 'undefined' && '__OPENALICE_FIXTURES__' in window) {
    return true
  }
  return false
}

function isMockFn(fn: unknown): boolean {
  return typeof fn === 'function' && 'mock' in (fn as unknown as Record<string, unknown>)
}

function isDemoMode(): boolean {
  return (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'demo'
}

function shouldSkipAutoUtaPoll(): boolean {
  if (isFixtureHost()) return true
  const mode = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE
  if (mode === 'test' && !isMockFn(tradingApi.listUTAs)) {
    return true
  }
  return false
}

function symbolAliases(rawSymbol: string): string[] {
  const clean = rawSymbol.trim().toUpperCase()
  if (!clean) return []
  const keys = new Set<string>([clean])

  if (clean.includes('/')) {
    const [base, quote] = clean.split('/')
    if (base && quote) {
      keys.add(`${base}-${quote === 'USDT' ? 'USD' : quote}`)
      keys.add(`${base}-${quote}`)
    }
  } else if (clean.endsWith('USDT') && clean.length > 4) {
    keys.add(`${clean.slice(0, -4)}-USD`)
  }
  return [...keys]
}

function buildFallbackDemoHit(node: KlineInstanceNode): ContractSearchHit {
  const props = node.componentProperties
  if (props.assetClass === 'crypto') {
    return {
      source: 'demo-crypto',
      contract: {
        aliceId: `${props.symbol}:CRYPTO`,
        symbol: props.symbol,
        secType: 'CRYPTO',
        currency: 'USD',
      },
      derivativeSecTypes: [],
    }
  }
  return {
    source: 'demo-paper',
    contract: {
      aliceId: `${props.symbol}@SMART:STK`,
      symbol: props.symbol,
      secType: 'STK',
      currency: props.tag === 'CN-A' ? 'CNY' : 'USD',
    },
    derivativeSecTypes: [],
  }
}

function parseOpenOrders(
  utaId: string,
  rawOrders: unknown[],
  ordersMap: Record<string, CanvasOrderOverlay[]>,
): void {
  rawOrders.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return
    const row = entry as {
      id?: string | number
      orderId?: string | number
      symbol?: string
      side?: string
      action?: string
      quantity?: string | number
      limitPrice?: string | number
      lmtPrice?: string | number
      price?: string | number
      contract?: { symbol?: string; localSymbol?: string; aliceId?: string }
      order?: {
        action?: string
        totalQuantity?: string | number
        lmtPrice?: string | number
      }
    }

    const rawSym =
      row.contract?.symbol
      ?? row.contract?.localSymbol
      ?? row.symbol
      ?? row.contract?.aliceId?.split('@')[0]?.split(':')[0]
      ?? ''
    const aliases = symbolAliases(rawSym)
    if (aliases.length === 0) return

    const rawSide = String(row.order?.action ?? row.side ?? row.action ?? 'BUY').toUpperCase()
    const side: 'BUY' | 'SELL' = rawSide === 'SELL' ? 'SELL' : 'BUY'
    const quantity = Number(row.order?.totalQuantity ?? row.quantity ?? 0)
    const limitPrice = Number(
      row.order?.lmtPrice ?? row.limitPrice ?? row.lmtPrice ?? row.price ?? NaN,
    )

    if (
      !Number.isFinite(limitPrice)
      || limitPrice <= 0
      || limitPrice > 1e14
      || !Number.isFinite(quantity)
      || quantity <= 0
    ) {
      return
    }

    const id = String(row.orderId ?? row.id ?? `${utaId}-ord-${idx}`)
    for (const sym of aliases) {
      if (!ordersMap[sym]) ordersMap[sym] = []
      ordersMap[sym]!.push({
        id,
        symbol: sym,
        side,
        quantity,
        limitPrice,
      })
    }
  })
}

function parsePositions(
  utaId: string,
  positions: Position[],
  positionsMap: Record<string, CanvasPositionOverlay[]>,
  accountMetaMap: Record<string, PositionAccountMeta>,
): void {
  for (const pos of positions) {
    const loose = pos as Position & {
      symbol?: string
      averageCost?: string | number
    }
    const rawSym =
      pos.contract?.symbol
      ?? pos.contract?.localSymbol
      ?? loose.symbol
      ?? pos.contract?.aliceId?.split('@')[0]?.split(':')[0]
      ?? ''
    const aliases = symbolAliases(rawSym)
    if (aliases.length === 0) continue

    const rawQty = Number(pos.quantity)
    const averageCost = Number(pos.avgCost ?? loose.averageCost)
    if (
      !Number.isFinite(rawQty)
      || rawQty === 0
      || !Number.isFinite(averageCost)
      || averageCost <= 0
    ) {
      continue
    }

    const signedQty = pos.side === 'short' && rawQty > 0 ? -rawQty : rawQty
    const rawPnl = Number(pos.unrealizedPnL)
    const unrealizedPnL = Number.isFinite(rawPnl) ? rawPnl : null
    const aliceId =
      pos.contract?.aliceId
      ?? pos.contract?.localSymbol
      ?? pos.contract?.symbol
      ?? loose.symbol
      ?? aliases[0]!

    for (const sym of aliases) {
      if (!positionsMap[sym]) positionsMap[sym] = []
      positionsMap[sym]!.push({
        symbol: sym,
        quantity: signedQty,
        averageCost,
        unrealizedPnL,
      })
      if (!accountMetaMap[sym]) {
        accountMetaMap[sym] = { utaId, aliceId }
      }
    }
  }
}

function ChannelPicker({
  value,
  onChange,
}: {
  value: CanvasChannelColor
  onChange: (next: CanvasChannelColor) => void
}) {
  const { t } = useTranslation()

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{t('canvas.channelLabel')}</span>
        <span className="font-mono text-[10.5px] text-foreground">
          {value === 'none'
            ? t('canvas.channelNone')
            : CANVAS_CHANNELS.find((c) => c.id === value)?.label ?? value}
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        {CANVAS_CHANNELS.map((ch) => {
          const active = value === ch.id
          const label = ch.id === 'none' ? t('canvas.channelNone') : ch.label
          return (
            <button
              key={ch.id}
              type="button"
              onClick={() => onChange(ch.id)}
              title={label}
              aria-label={label}
              aria-pressed={active}
              className={`inline-flex h-7 flex-1 items-center justify-center rounded-md border transition-colors ${
                active
                  ? 'border-primary bg-primary/12 ring-1 ring-primary/35'
                  : 'border-border bg-background/70 hover:bg-muted/60'
              }`}
            >
              <span className={`size-2.5 rounded-full ${ch.dotClass}`} />
            </button>
          )
        })}
      </div>
    </div>
  )
}

function AccentSwatchPicker({
  value,
  onChange,
}: {
  value: CanvasSectionAccent
  onChange: (next: CanvasSectionAccent) => void
}) {
  return (
    <div className="flex items-center gap-1.5">
      {SECTION_ACCENTS.map((acc) => {
        const active = value === acc.id
        return (
          <button
            key={acc.id}
            type="button"
            onClick={() => onChange(acc.id)}
            aria-label={acc.id}
            aria-pressed={active}
            className={`inline-flex h-7 flex-1 items-center justify-center rounded-md border transition-colors ${
              active
                ? 'border-primary bg-primary/12 ring-1 ring-primary/35'
                : 'border-border bg-card hover:bg-muted/60'
            }`}
          >
            <span className={`size-2.5 rounded-full ${acc.swatch}`} />
          </button>
        )
      })}
    </div>
  )
}

// ==================== Pair Relative Strength & Correlation Card ====================

interface PairSeriesAnalytics {
  readonly count: number
  readonly ratio: number
  readonly returnPctA: number
  readonly returnPctB: number
  readonly spreadPct: number
  readonly correlation: number
  readonly normA: number[]
  readonly normB: number[]
}

function alignAndAnalyzePair(
  barsA: HistoricalBar[] | null,
  barsB: HistoricalBar[] | null,
): PairSeriesAnalytics | null {
  if (!barsA || !barsB || barsA.length < 2 || barsB.length < 2) return null

  const validA = barsA.filter((b) => Number.isFinite(b.close) && b.close > 0)
  const validB = barsB.filter((b) => Number.isFinite(b.close) && b.close > 0)
  if (validA.length < 2 || validB.length < 2) return null

  const keyFn = (d: string) => (d.length >= 16 ? d.slice(0, 16) : d.slice(0, 10))
  const mapB = new Map<string, number>()
  for (const b of validB) {
    mapB.set(keyFn(b.date), b.close)
  }

  let paired: Array<{ a: number; b: number }> = []
  for (const a of validA) {
    const matchedB = mapB.get(keyFn(a.date))
    if (matchedB != null) {
      paired.push({ a: a.close, b: matchedB })
    }
  }

  if (paired.length < 5) {
    const dayMapB = new Map<string, number>()
    for (const b of validB) dayMapB.set(b.date.slice(0, 10), b.close)
    const byDay: Array<{ a: number; b: number }> = []
    for (const a of validA) {
      const mb = dayMapB.get(a.date.slice(0, 10))
      if (mb != null) byDay.push({ a: a.close, b: mb })
    }
    if (byDay.length >= 5) {
      paired = byDay
    } else {
      const len = Math.min(60, validA.length, validB.length)
      const sliceA = validA.slice(-len)
      const sliceB = validB.slice(-len)
      paired = sliceA.map((item, idx) => ({ a: item.close, b: sliceB[idx]!.close }))
    }
  }

  const windowPairs = paired.slice(-60)
  if (windowPairs.length < 2) return null

  const baseA = windowPairs[0]!.a
  const baseB = windowPairs[0]!.b
  const lastA = windowPairs[windowPairs.length - 1]!.a
  const lastB = windowPairs[windowPairs.length - 1]!.b

  const normA = windowPairs.map((p) => ((p.a - baseA) / baseA) * 100)
  const normB = windowPairs.map((p) => ((p.b - baseB) / baseB) * 100)
  const returnPctA = normA[normA.length - 1]!
  const returnPctB = normB[normB.length - 1]!
  const spreadPct = returnPctA - returnPctB
  const ratio = lastB > 0 ? lastA / lastB : 0

  const retA: number[] = []
  const retB: number[] = []
  for (let i = 1; i < windowPairs.length; i += 1) {
    const prev = windowPairs[i - 1]!
    const curr = windowPairs[i]!
    if (prev.a > 0 && curr.a > 0 && prev.b > 0 && curr.b > 0) {
      retA.push(Math.log(curr.a / prev.a))
      retB.push(Math.log(curr.b / prev.b))
    }
  }

  let correlation = 0
  if (retA.length >= 2) {
    const meanA = retA.reduce((acc, v) => acc + v, 0) / retA.length
    const meanB = retB.reduce((acc, v) => acc + v, 0) / retB.length
    let cov = 0
    let varA = 0
    let varB = 0
    for (let i = 0; i < retA.length; i += 1) {
      const da = retA[i]! - meanA
      const db = retB[i]! - meanB
      cov += da * db
      varA += da * da
      varB += db * db
    }
    const denom = Math.sqrt(varA * varB)
    if (denom > 1e-12) {
      correlation = Math.max(-1, Math.min(1, cov / denom))
    }
  }

  return {
    count: windowPairs.length,
    ratio,
    returnPctA,
    returnPctB,
    spreadPct,
    correlation,
    normA,
    normB,
  }
}

function formatRatioValue(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '—'
  if (ratio >= 100) return ratio.toFixed(2)
  if (ratio >= 1) return ratio.toFixed(3)
  if (ratio >= 0.01) return ratio.toFixed(4)
  return ratio.toFixed(6)
}

function PairComparisonCard({
  nodeA,
  nodeB,
}: {
  nodeA: KlineInstanceNode
  nodeB: KlineInstanceNode
}) {
  const { t } = useTranslation()
  const propsA = nodeA.componentProperties
  const propsB = nodeB.componentProperties

  const sharedInterval = propsA.interval
  const slotA = useMemo<OverviewAssetSlot>(
    () => ({
      key: `${propsA.assetClass}:${propsA.symbol.toLowerCase()}`,
      symbol: propsA.symbol,
      assetClass: propsA.assetClass,
      barId: propsA.barId,
      label: propsA.name,
      tag: propsA.tag,
    }),
    [propsA.assetClass, propsA.symbol, propsA.barId, propsA.name, propsA.tag],
  )

  const slotB = useMemo<OverviewAssetSlot>(
    () => ({
      key: `${propsB.assetClass}:${propsB.symbol.toLowerCase()}`,
      symbol: propsB.symbol,
      assetClass: propsB.assetClass,
      barId: propsB.barId,
      label: propsB.name,
      tag: propsB.tag,
    }),
    [propsB.assetClass, propsB.symbol, propsB.barId, propsB.name, propsB.tag],
  )

  const entryA = useOverviewSlotBars(slotA, sharedInterval, 90)
  const entryB = useOverviewSlotBars(slotB, sharedInterval, 90)

  const analytics = useMemo(
    () => alignAndAnalyzePair(entryA.bars, entryB.bars),
    [entryA.bars, entryB.bars],
  )

  const chartGeometry = useMemo(() => {
    if (!analytics || analytics.normA.length < 2) return null
    const width = 264
    const height = 124
    const padLeft = 40
    const padRight = 8
    const padY = 14
    const all = [0, ...analytics.normA, ...analytics.normB]
    let minVal = Math.min(...all)
    let maxVal = Math.max(...all)
    if (maxVal - minVal < 0.5) {
      maxVal += 0.5
      minVal -= 0.5
    }
    const span = maxVal - minVal

    const toX = (idx: number, len: number) =>
      padLeft + (idx / Math.max(1, len - 1)) * (width - padLeft - padRight)
    const toY = (val: number) =>
      height - padY - ((val - minVal) / span) * (height - padY * 2)

    const pointsA = analytics.normA
      .map((v, idx) => `${toX(idx, analytics.normA.length).toFixed(1)},${toY(v).toFixed(1)}`)
      .join(' ')
    const pointsB = analytics.normB
      .map((v, idx) => `${toX(idx, analytics.normB.length).toFixed(1)},${toY(v).toFixed(1)}`)
      .join(' ')

    const lastIdx = analytics.normA.length - 1
    return {
      width,
      height,
      padLeft,
      padY,
      zeroY: toY(0),
      maxVal,
      minVal,
      pointsA,
      pointsB,
      endAX: toX(lastIdx, analytics.normA.length),
      endAY: toY(analytics.normA[lastIdx]!),
      endBX: toX(lastIdx, analytics.normB.length),
      endBY: toY(analytics.normB[lastIdx]!),
    }
  }, [analytics])

  return (
    <div
      data-testid="canvas-pair-comparison"
      className="rounded-lg border border-border bg-background/55 p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold text-foreground">
          {t('canvas.pairComparisonTitle')}
        </span>
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          {sharedInterval.toUpperCase()}
          {analytics ? ` · ${analytics.count}B` : ''}
        </span>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-1.5">
        <div
          data-testid={`canvas-pair-pill-${propsA.symbol}`}
          className="flex min-w-fit flex-1 items-center justify-between gap-2 rounded-md border border-primary/25 bg-primary/8 px-2 py-1"
        >
          <div className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full bg-primary" />
            <span className="whitespace-nowrap font-mono text-[11px] font-semibold text-foreground">
              {propsA.symbol}
            </span>
          </div>
          <span
            className={`shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold tabular-nums ${
              (analytics?.returnPctA ?? 0) >= 0 ? 'text-success' : 'text-destructive'
            }`}
          >
            {analytics ? formatSignedPct(analytics.returnPctA) : '—'}
          </span>
        </div>

        <div
          data-testid={`canvas-pair-pill-${propsB.symbol}`}
          className="flex min-w-fit flex-1 items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-2 py-1"
        >
          <div className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full bg-warning" />
            <span className="whitespace-nowrap font-mono text-[11px] font-semibold text-foreground">
              {propsB.symbol}
            </span>
          </div>
          <span
            className={`shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold tabular-nums ${
              (analytics?.returnPctB ?? 0) >= 0 ? 'text-success' : 'text-destructive'
            }`}
          >
            {analytics ? formatSignedPct(analytics.returnPctB) : '—'}
          </span>
        </div>
      </div>

      {/* 2-Line Normalized % Return SVG Chart */}
      <div className="rounded-md border border-border/80 bg-card p-1.5">
        {chartGeometry ? (
          <svg
            viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
            className="h-[124px] w-full overflow-visible"
            role="img"
            aria-label={`${propsA.symbol} vs ${propsB.symbol}`}
          >
            <line
              x1={chartGeometry.padLeft}
              x2={chartGeometry.width - 6}
              y1={chartGeometry.padY}
              y2={chartGeometry.padY}
              stroke="var(--border)"
              strokeOpacity={0.45}
              strokeWidth={1}
            />
            <line
              x1={chartGeometry.padLeft}
              x2={chartGeometry.width - 6}
              y1={chartGeometry.height - chartGeometry.padY}
              y2={chartGeometry.height - chartGeometry.padY}
              stroke="var(--border)"
              strokeOpacity={0.45}
              strokeWidth={1}
            />
            <line
              x1={chartGeometry.padLeft}
              x2={chartGeometry.width - 6}
              y1={chartGeometry.zeroY}
              y2={chartGeometry.zeroY}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.5}
              strokeDasharray="3 3"
              strokeWidth={1}
            />

            <text
              x={chartGeometry.width - 6}
              y={10}
              textAnchor="end"
              fill="var(--muted-foreground)"
              fontSize="9"
              fontFamily="var(--font-mono)"
            >
              {formatSignedPct(chartGeometry.maxVal)}
            </text>
            <text
              data-testid="canvas-pair-zero-label"
              x={chartGeometry.padLeft - 5}
              y={Math.max(11, Math.min(chartGeometry.height - 5, chartGeometry.zeroY + 3))}
              textAnchor="end"
              fill="var(--muted-foreground)"
              fontSize="9"
              fontFamily="var(--font-mono)"
            >
              0.00%
            </text>
            <text
              x={chartGeometry.width - 6}
              y={chartGeometry.height - 3}
              textAnchor="end"
              fill="var(--muted-foreground)"
              fontSize="9"
              fontFamily="var(--font-mono)"
            >
              {formatSignedPct(chartGeometry.minVal)}
            </text>

            <polyline
              fill="none"
              stroke="var(--warning)"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={chartGeometry.pointsB}
            />
            <polyline
              fill="none"
              stroke="var(--primary)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={chartGeometry.pointsA}
            />

            <circle
              cx={chartGeometry.endBX}
              cy={chartGeometry.endBY}
              r={2.8}
              fill="var(--warning)"
            />
            <circle
              cx={chartGeometry.endAX}
              cy={chartGeometry.endAY}
              r={3}
              fill="var(--primary)"
            />
          </svg>
        ) : (
          <div className="flex h-[124px] items-center justify-center text-[11px] text-muted-foreground">
            {entryA.loading || entryB.loading ? 'Loading pair bars…' : '—'}
          </div>
        )}
      </div>

      {/* Metrics Strip: Ratio, Spread, Correlation r */}
      <div className="space-y-1.5 pt-0.5 text-[11.5px]">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-muted-foreground">
            {t('canvas.pairRatioLabel', { a: propsA.symbol, b: propsB.symbol })}
          </span>
          <span className="shrink-0 font-mono font-semibold tabular-nums text-foreground">
            {analytics ? formatRatioValue(analytics.ratio) : '—'}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">{t('canvas.pairSpreadLabel')}</span>
          <span
            className={`font-mono font-semibold tabular-nums ${
              (analytics?.spreadPct ?? 0) >= 0 ? 'text-success' : 'text-destructive'
            }`}
          >
            {analytics ? formatSignedPct(analytics.spreadPct) : '—'}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">{t('canvas.pairCorrelationLabel')}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-foreground">
            {analytics
              ? `${analytics.correlation >= 0 ? '+' : ''}${analytics.correlation.toFixed(2)}`
              : '—'}
          </span>
        </div>
      </div>
    </div>
  )
}

// ==================== Single K-Line Frame + Quick Trade Ticket ====================

function KlineInspectorView({
  node,
  positionAccountMap,
  onOrderMutated,
}: {
  node: KlineInstanceNode
  positionAccountMap: Record<string, PositionAccountMeta>
  onOrderMutated: () => void
}) {
  const { t } = useTranslation()
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const props = node.componentProperties

  const updateInstanceProps = useTradingCanvasStore((s) => s.updateInstanceProps)
  const resizeNode = useTradingCanvasStore((s) => s.resizeNode)
  const deleteNodes = useTradingCanvasStore((s) => s.deleteNodes)
  const positionsBySymbol = useTradingCanvasStore((s) => s.positionsBySymbol)
  const ordersBySymbol = useTradingCanvasStore((s) => s.ordersBySymbol)

  const slot = useMemo<OverviewAssetSlot>(
    () => ({
      key: `${props.assetClass}:${props.symbol.toLowerCase()}`,
      symbol: props.symbol,
      assetClass: props.assetClass,
      barId: props.barId,
      label: props.name,
      tag: props.tag,
    }),
    [props.assetClass, props.symbol, props.barId, props.name, props.tag],
  )
  const { summary } = useOverviewSlotBars(slot, props.interval, 90)

  const symbolUpper = props.symbol.toUpperCase()
  const activePositions = positionsBySymbol[symbolUpper] ?? []
  const primaryPosition = activePositions[0] ?? null
  const hasSeededTradingContext =
    activePositions.length > 0
    || (ordersBySymbol[symbolUpper]?.length ?? 0) > 0
    || props.draftOrderPrice != null

  const [contracts, setContracts] = useState<ContractSearchHit[]>(() =>
    isFixtureHost() || isDemoMode() || hasSeededTradingContext
      ? [buildFallbackDemoHit(node)]
      : [],
  )
  const [utasConfigured, setUtasConfigured] = useState<number | null>(() =>
    isFixtureHost() || isDemoMode() || hasSeededTradingContext ? 1 : null,
  )
  const [selectedHitIdx, setSelectedHitIdx] = useState(0)
  const [side, setSide] = useState<'BUY' | 'SELL'>(() => props.draftOrderSide ?? 'BUY')
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>(() =>
    props.draftOrderPrice != null ? 'LIMIT' : 'MARKET',
  )
  const [quantity, setQuantity] = useState('1')
  const [limitPrice, setLimitPrice] = useState(() =>
    props.draftOrderPrice != null ? String(props.draftOrderPrice) : '',
  )
  const [submitting, setSubmitting] = useState(false)
  const [closingPos, setClosingPos] = useState(false)
  const [ticketFeedback, setTicketFeedback] = useState<{
    tone: 'success' | 'error'
    text: string
  } | null>(null)

  const userTouchedDraftRef = useRef(false)
  const prevSymbolRef = useRef(props.symbol)

  useEffect(() => {
    if (prevSymbolRef.current === props.symbol) return
    prevSymbolRef.current = props.symbol
    userTouchedDraftRef.current = false
    setSelectedHitIdx(0)
    setSide(props.draftOrderSide ?? 'BUY')
    setOrderType(props.draftOrderPrice != null ? 'LIMIT' : 'MARKET')
    setLimitPrice(props.draftOrderPrice != null ? String(props.draftOrderPrice) : '')
    setTicketFeedback(null)
  }, [props.symbol, props.draftOrderPrice, props.draftOrderSide])

  useEffect(() => {
    const mode = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE
    if (mode === 'test' && !isMockFn(tradingApi.searchContracts)) {
      if (hasSeededTradingContext) {
        setContracts([buildFallbackDemoHit(node)])
        setUtasConfigured(1)
      } else {
        setContracts([])
        setUtasConfigured(0)
      }
      return
    }

    let alive = true
    tradingApi
      .searchContracts(props.symbol, props.assetClass)
      .then((res) => {
        if (!alive) return
        const hits = Array.isArray(res?.results) ? res.results : []
        const configured =
          typeof res?.utasConfigured === 'number'
            ? res.utasConfigured
            : hits.length > 0
              ? 1
              : 0

        if (hits.length > 0) {
          setContracts(hits)
          setUtasConfigured(configured)
          setSelectedHitIdx(0)
        } else if (isFixtureHost() || isDemoMode() || hasSeededTradingContext) {
          setContracts([buildFallbackDemoHit(node)])
          setUtasConfigured(Math.max(1, configured))
          setSelectedHitIdx(0)
        } else {
          setContracts([])
          setUtasConfigured(configured)
        }
      })
      .catch(() => {
        if (!alive) return
        if (isFixtureHost() || isDemoMode() || hasSeededTradingContext) {
          setContracts([buildFallbackDemoHit(node)])
          setUtasConfigured(1)
        } else {
          setContracts([])
          setUtasConfigured(0)
        }
      })

    return () => {
      alive = false
    }
  }, [node, props.symbol, props.assetClass, hasSeededTradingContext])

  useEffect(() => {
    const nodeId = node.id
    return () => {
      if (userTouchedDraftRef.current && !isFixtureHost()) {
        useTradingCanvasStore
          .getState()
          .updateInstanceProps(nodeId, { draftOrderPrice: null, draftOrderSide: null })
      }
    }
  }, [node.id])

  const syncDraftLine = useCallback(
    (nextType: 'MARKET' | 'LIMIT', nextPriceRaw: string, nextSide: 'BUY' | 'SELL') => {
      userTouchedDraftRef.current = true
      if (nextType !== 'LIMIT') {
        updateInstanceProps(node.id, { draftOrderPrice: null, draftOrderSide: null })
        return
      }
      const parsed = Number(nextPriceRaw.trim())
      if (Number.isFinite(parsed) && parsed > 0) {
        updateInstanceProps(node.id, { draftOrderPrice: parsed, draftOrderSide: nextSide })
      } else {
        updateInstanceProps(node.id, { draftOrderPrice: null, draftOrderSide: null })
      }
    },
    [node.id, updateInstanceProps],
  )

  const selectedHit = contracts[selectedHitIdx] ?? contracts[0] ?? null

  const handleUseLastPrice = () => {
    const refPrice = summary?.last
    if (refPrice == null || !Number.isFinite(refPrice) || refPrice <= 0) return
    const formatted =
      refPrice >= 10
        ? refPrice.toFixed(2)
        : refPrice >= 1
          ? refPrice.toFixed(4)
          : refPrice.toFixed(6)
    setLimitPrice(formatted)
    syncDraftLine('LIMIT', formatted, side)
  }

  const handlePlaceOrder = async () => {
    if (!selectedHit) return
    const qty = quantity.trim()
    if (!qty || Number(qty) <= 0) return
    if (orderType === 'LIMIT' && (!limitPrice.trim() || Number(limitPrice) <= 0)) return

    setSubmitting(true)
    setTicketFeedback(null)
    try {
      const aliceId =
        selectedHit.contract.aliceId
        ?? selectedHit.contract.localSymbol
        ?? selectedHit.contract.symbol
        ?? props.symbol

      await tradingApi.placeOrder(selectedHit.source, {
        aliceId,
        symbol: props.symbol,
        action: side,
        orderType: orderType === 'LIMIT' ? 'LMT' : 'MKT',
        totalQuantity: qty,
        ...(orderType === 'LIMIT' ? { lmtPrice: limitPrice.trim() } : {}),
        tif: 'DAY',
        message: `Canvas ${side} ${qty} ${props.symbol}${
          orderType === 'LIMIT' ? ` @ ${limitPrice.trim()}` : ' MKT'
        }`,
      })

      userTouchedDraftRef.current = false
      updateInstanceProps(node.id, { draftOrderPrice: null, draftOrderSide: null })
      setTicketFeedback({
        tone: 'success',
        text: t('canvas.orderSubmitted'),
      })
      onOrderMutated()
    } catch (err) {
      const msg =
        err instanceof OrderEntryError
          ? err.response.error
          : err instanceof Error
            ? err.message
            : String(err)
      setTicketFeedback({ tone: 'error', text: msg })
    } finally {
      setSubmitting(false)
    }
  }

  const handleClosePosition = async () => {
    if (!primaryPosition) return
    const meta = positionAccountMap[symbolUpper]
    const utaId = meta?.utaId ?? selectedHit?.source ?? 'demo-paper'
    const aliceId =
      meta?.aliceId
      ?? selectedHit?.contract.aliceId
      ?? selectedHit?.contract.symbol
      ?? props.symbol

    setClosingPos(true)
    setTicketFeedback(null)
    try {
      await tradingApi.closePosition(utaId, {
        aliceId,
        symbol: props.symbol,
        qty: String(Math.abs(primaryPosition.quantity)),
        message: `Canvas close ${props.symbol}`,
      })
      setTicketFeedback({
        tone: 'success',
        text: t('canvas.orderSubmitted'),
      })
      onOrderMutated()
    } catch (err) {
      const msg =
        err instanceof OrderEntryError
          ? err.response.error
          : err instanceof Error
            ? err.message
            : String(err)
      setTicketFeedback({ tone: 'error', text: msg })
    } finally {
      setClosingPos(false)
    }
  }

  const computedPnl = useMemo(() => {
    if (!primaryPosition) return null
    if (
      primaryPosition.unrealizedPnL != null
      && Number.isFinite(primaryPosition.unrealizedPnL)
    ) {
      return primaryPosition.unrealizedPnL
    }
    if (summary?.last != null && Number.isFinite(summary.last)) {
      return (summary.last - primaryPosition.averageCost) * primaryPosition.quantity
    }
    return null
  }, [primaryPosition, summary?.last])

  const canSubmitOrder =
    Boolean(selectedHit)
    && !submitting
    && Boolean(quantity.trim())
    && Number(quantity) > 0
    && (orderType !== 'LIMIT' || (Boolean(limitPrice.trim()) && Number(limitPrice) > 0))

  return (
    <div className="space-y-3.5 p-3">
      {/* 1. Frame & Chart Properties */}
      <section className="rounded-lg border border-border bg-background/55 p-3 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[14px] font-bold text-foreground">
                {props.symbol}
              </span>
              <AssetTagBadge tag={props.tag} />
            </div>
            <div className="truncate text-[11px] text-muted-foreground">{props.name}</div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-0.5">
            <span className="font-mono text-[12.5px] font-semibold tabular-nums text-foreground">
              {formatTerminalPrice(summary?.last)}
            </span>
            <PctChangePill pct={summary?.changePct} size="xs" />
          </div>
        </div>

        <button
          type="button"
          onClick={() =>
            openOrFocus({
              kind: 'market-detail',
              params: {
                assetClass: props.assetClass,
                symbol: props.symbol,
                ...(props.barId ? { source: props.barId } : {}),
              },
            })
          }
          className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground transition-colors hover:border-primary/35 hover:bg-muted/60"
        >
          <span>{t('canvas.openMarketDetail')}</span>
          <ExternalLink className="size-3 text-muted-foreground" aria-hidden />
        </button>

        {/* Timeframe + MA20 */}
        <div className="space-y-1.5">
          <div className="text-[11px] text-muted-foreground">
            {t('canvas.frameSectionTitle')}
          </div>
          <div className="flex items-center gap-1">
            <div className="grid flex-1 grid-cols-5 gap-0.5 rounded-md border border-border bg-card p-0.5">
              {OVERVIEW_INTERVALS.map((item) => {
                const active = props.interval === item.value
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => updateInstanceProps(node.id, { interval: item.value })}
                    className={`rounded py-1 font-mono text-[10.5px] font-medium transition-colors ${
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              onClick={() =>
                updateInstanceProps(node.id, { showMa20: !props.showMa20 })
              }
              aria-pressed={props.showMa20}
              className={`h-7 shrink-0 rounded-md border px-2 font-mono text-[10.5px] font-semibold transition-colors ${
                props.showMa20
                  ? 'border-primary/40 bg-primary/14 text-primary'
                  : 'border-border bg-card text-muted-foreground hover:text-foreground'
              }`}
            >
              MA20
            </button>
          </div>
        </div>

        {/* Color Channel Picker */}
        <ChannelPicker
          value={props.channel}
          onChange={(channel) => updateInstanceProps(node.id, { channel })}
        />

        {/* Compact W x H Presets + Delete */}
        <div className="space-y-1.5 pt-0.5">
          <div className="grid grid-cols-3 gap-1">
            {KLINE_SIZE_PRESETS.map((preset) => {
              const isMatch =
                Math.abs(node.width - preset.w) <= 10
                && Math.abs(node.height - preset.h) <= 10
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() =>
                    resizeNode(
                      node.id,
                      {
                        x: node.x,
                        y: node.y,
                        width: preset.w,
                        height: preset.h,
                      },
                      true,
                    )
                  }
                  className={`rounded-md border py-1 font-mono text-[10px] font-medium transition-colors ${
                    isMatch
                      ? 'border-primary/40 bg-primary/12 text-primary'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>

          <button
            type="button"
            onClick={() => deleteNodes([node.id])}
            className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="size-3" aria-hidden />
            <span>{t('canvas.deleteNode')}</span>
          </button>
        </div>
      </section>

      {/* 2. Active Position Card (when symbol has an open position) */}
      {primaryPosition && (
        <section className="rounded-lg border border-primary/30 bg-primary/6 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold text-foreground">
              {t('canvas.positionHeading')}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                primaryPosition.quantity >= 0
                  ? 'bg-success/15 text-success'
                  : 'bg-destructive/15 text-destructive'
              }`}
            >
              {primaryPosition.quantity >= 0 ? 'LONG' : 'SHORT'}{' '}
              {Math.abs(primaryPosition.quantity)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-md border border-border/70 bg-card/80 px-2 py-1.5">
              <div className="text-[10px] text-muted-foreground">
                {t('canvas.avgEntryLabel')}
              </div>
              <div className="font-mono text-[12px] font-semibold tabular-nums text-foreground">
                {formatTerminalPrice(primaryPosition.averageCost)}
              </div>
            </div>

            <div className="rounded-md border border-border/70 bg-card/80 px-2 py-1.5">
              <div className="text-[10px] text-muted-foreground">
                {t('canvas.unrealizedPnlLabel')}
              </div>
              <div
                className={`font-mono text-[12px] font-semibold tabular-nums ${
                  (computedPnl ?? 0) >= 0 ? 'text-success' : 'text-destructive'
                }`}
              >
                {computedPnl != null
                  ? `${computedPnl >= 0 ? '+' : ''}${computedPnl.toLocaleString('en-US', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}`
                  : '—'}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={closingPos}
            onClick={handleClosePosition}
            className="inline-flex h-7 w-full items-center justify-center rounded-md border border-destructive/35 bg-destructive/12 text-[11.5px] font-semibold text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-50"
          >
            {closingPos ? t('canvas.submittingOrder') : t('canvas.closePositionBtn')}
          </button>
        </section>
      )}

      {/* 3. Inline Quick Trade Ticket */}
      <section className="rounded-lg border border-border bg-background/55 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-foreground">
            {t('canvas.tradeTicketTitle')}
          </span>
          <TrendingUp className="size-3.5 text-primary" aria-hidden />
        </div>

        {utasConfigured === 0 && contracts.length === 0 ? (
          <div className="rounded-md border border-dashed border-border bg-card/70 p-2.5 space-y-2 text-center">
            <p className="text-[11.5px] leading-[16px] text-muted-foreground">
              {t('canvas.noBrokerConnected')}
            </p>
            <button
              type="button"
              onClick={() =>
                openOrFocus({
                  kind: 'settings',
                  params: { category: 'trading' },
                })
              }
              className="inline-flex h-7 w-full items-center justify-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2.5 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/16"
            >
              <Settings2 className="size-3" aria-hidden />
              <span>{t('canvas.configureBrokerLink')}</span>
              <ArrowUpRight className="size-3" aria-hidden />
            </button>
          </div>
        ) : contracts.length === 0 && utasConfigured !== null ? (
          <div className="rounded-md border border-border/70 bg-card/70 px-2.5 py-2 text-[11.5px] text-muted-foreground">
            {t('canvas.noMatchingContract')}
          </div>
        ) : (
          <div className="space-y-2.5">
            {/* Contract selector */}
            <div className="space-y-1">
              <label className="block text-[10.5px] font-medium text-muted-foreground">
                {t('canvas.contractLabel')}
              </label>
              <select
                value={selectedHitIdx}
                onChange={(e) => setSelectedHitIdx(Number(e.target.value))}
                aria-label={t('canvas.contractLabel')}
                className="h-7.5 w-full rounded-md border border-border bg-card px-2 font-mono text-[11px] text-foreground focus:border-primary/50 focus:outline-none"
              >
                {contracts.map((hit, idx) => {
                  const idLabel =
                    hit.contract.aliceId
                    ?? hit.contract.localSymbol
                    ?? hit.contract.symbol
                    ?? props.symbol
                  return (
                    <option key={`${hit.source}-${idLabel}-${idx}`} value={idx}>
                      {hit.source} · {idLabel}
                    </option>
                  )
                })}
              </select>
            </div>

            {/* Side: BUY / SELL */}
            <div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                onClick={() => {
                  setSide('BUY')
                  if (orderType === 'LIMIT') syncDraftLine('LIMIT', limitPrice, 'BUY')
                }}
                className={`rounded py-1 text-[11.5px] font-semibold transition-colors ${
                  side === 'BUY'
                    ? 'bg-success text-success-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('canvas.sideBuy')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSide('SELL')
                  if (orderType === 'LIMIT') syncDraftLine('LIMIT', limitPrice, 'SELL')
                }}
                className={`rounded py-1 text-[11.5px] font-semibold transition-colors ${
                  side === 'SELL'
                    ? 'bg-destructive text-destructive-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('canvas.sideSell')}
              </button>
            </div>

            {/* Type: MARKET / LIMIT */}
            <div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                onClick={() => {
                  setOrderType('MARKET')
                  syncDraftLine('MARKET', limitPrice, side)
                }}
                className={`rounded py-1 text-[11px] font-medium transition-colors ${
                  orderType === 'MARKET'
                    ? 'bg-primary/15 font-semibold text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('canvas.typeMarket')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOrderType('LIMIT')
                  const seedPrice =
                    limitPrice.trim()
                    || (summary?.last != null && Number.isFinite(summary.last)
                      ? summary.last >= 10
                        ? summary.last.toFixed(2)
                        : summary.last.toFixed(4)
                      : '')
                  if (seedPrice !== limitPrice) setLimitPrice(seedPrice)
                  syncDraftLine('LIMIT', seedPrice, side)
                }}
                className={`rounded py-1 text-[11px] font-medium transition-colors ${
                  orderType === 'LIMIT'
                    ? 'bg-primary/15 font-semibold text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('canvas.typeLimit')}
              </button>
            </div>

            {/* Quantity */}
            <div className="space-y-1">
              <label className="block text-[10.5px] font-medium text-muted-foreground">
                {t('canvas.quantityLabel')}
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                aria-label={t('canvas.quantityLabel')}
                className="h-7.5 w-full rounded-md border border-border bg-card px-2.5 font-mono text-[12px] tabular-nums text-foreground focus:border-primary/50 focus:outline-none"
              />
            </div>

            {/* Limit Price + Quick Fill Last */}
            {orderType === 'LIMIT' && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[10.5px] font-medium text-muted-foreground">
                    {t('canvas.limitPriceLabel')}
                  </label>
                  <button
                    type="button"
                    onClick={handleUseLastPrice}
                    disabled={summary?.last == null}
                    className="rounded border border-primary/30 bg-primary/10 px-1.5 py-px font-mono text-[10px] font-medium text-primary hover:bg-primary/16 disabled:opacity-40"
                  >
                    {t('canvas.useLastPrice')}
                  </button>
                </div>
                <input
                  type="text"
                  inputMode="decimal"
                  value={limitPrice}
                  onChange={(e) => {
                    const next = e.target.value
                    setLimitPrice(next)
                    syncDraftLine('LIMIT', next, side)
                  }}
                  placeholder={summary?.last != null ? String(summary.last) : '0.00'}
                  aria-label={t('canvas.limitPriceLabel')}
                  className="h-7.5 w-full rounded-md border border-border bg-card px-2.5 font-mono text-[12px] tabular-nums text-foreground focus:border-primary/50 focus:outline-none"
                />
              </div>
            )}

            {/* Submit Button */}
            <button
              type="button"
              disabled={!canSubmitOrder}
              onClick={handlePlaceOrder}
              className={`inline-flex h-8 w-full items-center justify-center rounded-md text-[12px] font-semibold transition-colors disabled:opacity-45 ${
                side === 'BUY'
                  ? 'bg-success text-success-foreground hover:bg-success/90'
                  : 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
              }`}
            >
              {submitting
                ? t('canvas.submittingOrder')
                : side === 'BUY'
                  ? t('canvas.submitBuyOrder')
                  : t('canvas.submitSellOrder')}
            </button>
          </div>
        )}

        {ticketFeedback && (
          <div
            role="status"
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] leading-[15px] ${
              ticketFeedback.tone === 'success'
                ? 'border-success/30 bg-success/10 text-success'
                : 'border-destructive/30 bg-destructive/10 text-destructive'
            }`}
          >
            {ticketFeedback.tone === 'success' && (
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
            )}
            <span className="min-w-0 flex-1 break-words">{ticketFeedback.text}</span>
          </div>
        )}
      </section>
    </div>
  )
}

// ==================== Figma Auto-Layout Frame Inspector (`FRAME`) ====================

function FrameAutoLayoutInspector({ node }: { node: CanvasFrameSceneNode }) {
  const { t } = useTranslation()
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const ungroupContainer = useTradingCanvasStore((s) => s.ungroupContainer)
  const deleteNodes = useTradingCanvasStore((s) => s.deleteNodes)

  const layoutModes: ReadonlyArray<{
    key: string
    label: string
    active: boolean
    icon: typeof Box
    apply: () => void
  }> = [
    {
      key: 'free',
      label: t('canvas.layoutFree'),
      active: node.layoutMode === 'NONE',
      icon: Box,
      apply: () =>
        updateNode(node.id, {
          layoutMode: 'NONE',
          layoutWrap: 'NO_WRAP',
        }),
    },
    {
      key: 'row',
      label: t('canvas.layoutHorizontal'),
      active: node.layoutMode === 'HORIZONTAL' && node.layoutWrap !== 'WRAP',
      icon: Columns3,
      apply: () =>
        updateNode(node.id, {
          layoutMode: 'HORIZONTAL',
          layoutWrap: 'NO_WRAP',
          primaryAxisSizingMode: 'AUTO',
          counterAxisSizingMode: 'AUTO',
        }),
    },
    {
      key: 'col',
      label: t('canvas.layoutVertical'),
      active: node.layoutMode === 'VERTICAL' && node.layoutWrap !== 'WRAP',
      icon: Rows3,
      apply: () =>
        updateNode(node.id, {
          layoutMode: 'VERTICAL',
          layoutWrap: 'NO_WRAP',
          primaryAxisSizingMode: 'AUTO',
          counterAxisSizingMode: 'AUTO',
        }),
    },
    {
      key: 'wrap',
      label: t('canvas.layoutWrapGrid'),
      active: node.layoutMode === 'HORIZONTAL' && node.layoutWrap === 'WRAP',
      icon: LayoutGrid,
      apply: () =>
        updateNode(node.id, {
          layoutMode: 'HORIZONTAL',
          layoutWrap: 'WRAP',
          primaryAxisSizingMode: 'FIXED',
          counterAxisSizingMode: 'AUTO',
        }),
    },
  ]

  return (
    <div className="p-3 space-y-3.5">
      <section className="rounded-lg border border-border bg-background/55 p-3 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Columns3 className="size-4 text-primary" aria-hidden />
            <span className="text-[12.5px] font-semibold text-foreground">
              {t('canvas.autoLayoutTitle')}
            </span>
          </div>
          {node.layoutMode !== 'NONE' && (
            <span className="rounded bg-primary/14 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-primary uppercase">
              {t('canvas.autoLayoutBadge')}
            </span>
          )}
        </div>

        <input
          type="text"
          value={node.name}
          onChange={(e) => updateNode(node.id, { name: e.target.value })}
          className="h-8 w-full rounded-md border border-border bg-card px-2.5 text-[12px] text-foreground focus:border-primary/50 focus:outline-none"
        />

        {/* Layout Mode 2x2 Switcher */}
        <div className="grid grid-cols-2 gap-1.5">
          {layoutModes.map((mode) => {
            const Icon = mode.icon
            return (
              <button
                key={mode.key}
                type="button"
                aria-pressed={mode.active}
                onClick={mode.apply}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                  mode.active
                    ? 'border-primary/45 bg-primary/14 font-semibold text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                }`}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{mode.label}</span>
              </button>
            )
          })}
        </div>

        {/* Gap (itemSpacing) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t('canvas.itemSpacingLabel')}</span>
            <span className="font-mono text-[10.5px] text-foreground">
              {node.itemSpacing}px
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {FRAME_GAP_PRESETS.map((gap) => {
              const active = node.itemSpacing === gap
              return (
                <button
                  key={gap}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    updateNode(node.id, {
                      itemSpacing: gap,
                      counterAxisSpacing: gap,
                    })
                  }
                  className={`rounded-md border py-1 font-mono text-[10.5px] font-medium transition-colors ${
                    active
                      ? 'border-primary/40 bg-primary/12 text-primary font-semibold'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  {gap}
                </button>
              )
            })}
          </div>
        </div>

        {/* Padding */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t('canvas.framePaddingLabel')}</span>
            <span className="font-mono text-[10.5px] text-foreground">
              {node.paddingLeft}px
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {FRAME_PADDING_PRESETS.map((pad) => {
              const active =
                node.paddingLeft === pad
                && node.paddingRight === pad
                && node.paddingBottom === pad
              return (
                <button
                  key={pad}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    updateNode(node.id, {
                      paddingTop: pad,
                      paddingRight: pad,
                      paddingBottom: pad,
                      paddingLeft: pad,
                    })
                  }
                  className={`rounded-md border py-1 font-mono text-[10.5px] font-medium transition-colors ${
                    active
                      ? 'border-primary/40 bg-primary/12 text-primary font-semibold'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  {pad}px
                </button>
              )
            })}
          </div>
        </div>

        {/* Accent Color Swatches */}
        <AccentSwatchPicker
          value={node.accent ?? 'slate'}
          onChange={(accent) => updateNode(node.id, { accent })}
        />

        {/* Ungroup Frame + Delete */}
        <div className="space-y-1.5 pt-0.5">
          <button
            type="button"
            data-testid="canvas-ungroup-btn"
            onClick={() => ungroupContainer(node.id)}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-primary/35 bg-primary/10 px-2.5 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/16"
          >
            <Ungroup className="size-3.5" aria-hidden />
            <span>{t('canvas.ungroupContainer')}</span>
          </button>

          <button
            type="button"
            onClick={() => deleteNodes([node.id])}
            className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="size-3" aria-hidden />
            <span>{t('canvas.deleteNode')}</span>
          </button>
        </div>
      </section>
    </div>
  )
}

// ==================== Magnetic Connector Inspector (`CONNECTOR`) ====================

function ConnectorInspector({ node }: { node: CanvasConnectorSceneNode }) {
  const { t } = useTranslation()
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const deleteNodes = useTradingCanvasStore((s) => s.deleteNodes)

  const lineTypes: ReadonlyArray<{ id: ConnectorLineType; label: string }> = [
    { id: 'CURVED', label: t('canvas.connectorCurved') },
    { id: 'ELBOWED', label: t('canvas.connectorElbowed') },
    { id: 'STRAIGHT', label: t('canvas.connectorStraight') },
  ]

  return (
    <div className="p-3 space-y-3.5">
      <section className="rounded-lg border border-border bg-background/55 p-3 space-y-3">
        <div className="flex items-center gap-2">
          <Spline className="size-4 text-emerald-500" aria-hidden />
          <span className="text-[12.5px] font-semibold text-foreground">
            {t('canvas.widgetConnector')}
          </span>
        </div>

        {/* Line Type Switcher */}
        <div className="space-y-1.5">
          <div className="text-[11px] text-muted-foreground">
            {t('canvas.connectorLineTypeLabel')}
          </div>
          <div className="grid grid-cols-3 gap-1">
            {lineTypes.map((lt) => {
              const active = node.connectorLineType === lt.id
              return (
                <button
                  key={lt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    updateNode(node.id, { connectorLineType: lt.id })
                  }
                  className={`rounded-md border py-1.5 text-[11px] font-medium transition-colors ${
                    active
                      ? 'border-primary/40 bg-primary/14 font-semibold text-primary'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  {lt.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Causal Label Input */}
        <input
          type="text"
          value={node.text?.characters ?? ''}
          onChange={(e) =>
            updateNode(node.id, { text: { characters: e.target.value } })
          }
          placeholder={t('canvas.connectorLabelPlaceholder')}
          aria-label={t('canvas.connectorLabelPlaceholder')}
          className="h-8 w-full rounded-md border border-border bg-card px-2.5 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/50 focus:outline-none"
        />

        {/* Stroke Color Swatches */}
        <AccentSwatchPicker
          value={node.strokeColor ?? 'slate'}
          onChange={(strokeColor) => updateNode(node.id, { strokeColor })}
        />

        <button
          type="button"
          onClick={() => deleteNodes([node.id])}
          className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 className="size-3" aria-hidden />
          <span>{t('canvas.deleteNode')}</span>
        </button>
      </section>
    </div>
  )
}

// ==================== Free Typography Inspector (`TEXT`) ====================

function TextInspector({ node }: { node: CanvasTextSceneNode }) {
  const { t } = useTranslation()
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const deleteNodes = useTradingCanvasStore((s) => s.deleteNodes)

  const weights: ReadonlyArray<{
    id: 'medium' | 'bold'
    label: string
  }> = [
    { id: 'medium', label: 'Medium' },
    { id: 'bold', label: 'Bold' },
  ]

  return (
    <div className="p-3 space-y-3.5">
      <section className="rounded-lg border border-border bg-background/55 p-3 space-y-3">
        <div className="flex items-center gap-2">
          <Type className="size-4 text-violet-500" aria-hidden />
          <span className="text-[12.5px] font-semibold text-foreground">
            {t('canvas.widgetText')}
          </span>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] text-muted-foreground">
            {t('canvas.textContentLabel')}
          </label>
          <textarea
            rows={4}
            value={node.characters}
            onChange={(e) => updateNode(node.id, { characters: e.target.value })}
            placeholder={t('canvas.widgetText')}
            className="w-full rounded-md border border-border bg-card p-2.5 text-[12px] leading-[17px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/50 focus:outline-none"
          />
        </div>

        {/* Font Size Presets */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t('canvas.textFontSizeLabel')}</span>
            <span className="font-mono text-[10.5px] text-foreground">
              {node.fontSize}px
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {TEXT_FONT_SIZES.map((sz) => {
              const active = node.fontSize === sz
              return (
                <button
                  key={sz}
                  type="button"
                  aria-pressed={active}
                  onClick={() => updateNode(node.id, { fontSize: sz })}
                  className={`rounded-md border py-1 font-mono text-[10.5px] font-medium transition-colors ${
                    active
                      ? 'border-primary/40 bg-primary/14 font-semibold text-primary'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  {sz}
                </button>
              )
            })}
          </div>
        </div>

        {/* Font Weight */}
        <div className="grid grid-cols-2 gap-1.5">
          {weights.map((w) => {
            const active =
              w.id === 'bold'
                ? node.fontWeight === 'bold' || node.fontWeight === 'semibold'
                : node.fontWeight === 'medium' || node.fontWeight === 'normal'
            return (
              <button
                key={w.id}
                type="button"
                aria-pressed={active}
                onClick={() => updateNode(node.id, { fontWeight: w.id })}
                className={`rounded-md border py-1.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'border-primary/40 bg-primary/14 font-semibold text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                }`}
              >
                {w.label}
              </button>
            )
          })}
        </div>

        {/* Tone Swatches */}
        <div className="flex items-center gap-1.5">
          {TEXT_TONES.map((tone) => {
            const active = (node.tone ?? 'foreground') === tone.id
            return (
              <button
                key={tone.id}
                type="button"
                onClick={() => updateNode(node.id, { tone: tone.id })}
                aria-label={tone.id}
                aria-pressed={active}
                className={`inline-flex h-7 flex-1 items-center justify-center rounded-md border transition-colors ${
                  active
                    ? 'border-primary bg-primary/12 ring-1 ring-primary/35'
                    : 'border-border bg-card hover:bg-muted/60'
                }`}
              >
                <span className={`size-2.5 rounded-full ${tone.swatch}`} />
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => deleteNodes([node.id])}
          className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 className="size-3" aria-hidden />
          <span>{t('canvas.deleteNode')}</span>
        </button>
      </section>
    </div>
  )
}

// ==================== Widget / Section / Sticky Property Inspector ====================

function NodePropertiesInspector({
  node,
}: {
  node: Exclude<
    SceneNode,
    KlineInstanceNode | CanvasFrameSceneNode | CanvasConnectorSceneNode | CanvasTextSceneNode
  >
}) {
  const { t } = useTranslation()
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const updateInstanceProps = useTradingCanvasStore((s) => s.updateInstanceProps)
  const ungroupContainer = useTradingCanvasStore((s) => s.ungroupContainer)
  const deleteNodes = useTradingCanvasStore((s) => s.deleteNodes)

  const scannerPresets: ReadonlyArray<{
    id: ScannerComponentProperties['preset']
    label: string
  }> = [
    { id: 'gainers', label: t('market.overviewBoards.tabGainers') },
    { id: 'losers', label: t('market.overviewBoards.tabLosers') },
    { id: 'active', label: t('market.overviewBoards.tabActive') },
    { id: 'watchlist', label: t('market.overviewBoards.tabWatchlist') },
    { id: 'crypto', label: t('market.overviewBoards.tabCrypto') },
    { id: 'cn_ashares', label: t('market.overviewBoards.tabCnAsharesShort') },
  ]

  const heatmapLenses: ReadonlyArray<{
    id: HeatmapComponentProperties['lens']
    label: string
  }> = [
    { id: 'sectors', label: t('market.overviewBoards.heatmapLensSectors') },
    { id: 'movers', label: t('market.overviewBoards.heatmapLensMovers') },
    { id: 'cross_asset', label: t('market.overviewBoards.heatmapLensCrossAsset') },
  ]

  return (
    <div className="p-3 space-y-3.5">
      <section className="rounded-lg border border-border bg-background/55 p-3 space-y-3">
        {isScannerInstanceNode(node) && (
          <>
            <div className="flex items-center gap-2">
              <Activity className="size-4 text-success" aria-hidden />
              <span className="text-[12.5px] font-semibold text-foreground">
                {t('canvas.widgetScanner')}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1">
              {scannerPresets.map((item) => {
                const active = node.componentProperties.preset === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => updateInstanceProps(node.id, { preset: item.id })}
                    className={`truncate rounded-md border px-2 py-1.5 text-left text-[11px] font-medium transition-colors ${
                      active
                        ? 'border-primary/40 bg-primary/12 text-foreground'
                        : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    }`}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>

            <ChannelPicker
              value={node.componentProperties.channel}
              onChange={(channel) => updateInstanceProps(node.id, { channel })}
            />
          </>
        )}

        {isHeatmapInstanceNode(node) && (
          <>
            <div className="flex items-center gap-2">
              <LayoutGrid className="size-4 text-info" aria-hidden />
              <span className="text-[12.5px] font-semibold text-foreground">
                {t('canvas.widgetHeatmap')}
              </span>
            </div>

            <div className="space-y-1">
              {heatmapLenses.map((item) => {
                const active = node.componentProperties.lens === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => updateInstanceProps(node.id, { lens: item.id })}
                    className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
                      active
                        ? 'border-primary/40 bg-primary/12 text-foreground'
                        : 'border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    }`}
                  >
                    <span>{item.label}</span>
                  </button>
                )
              })}
            </div>

            <ChannelPicker
              value={node.componentProperties.channel}
              onChange={(channel) => updateInstanceProps(node.id, { channel })}
            />
          </>
        )}

        {isWireInstanceNode(node) && (
          <>
            <div className="flex items-center gap-2">
              <Newspaper className="size-4 text-warning" aria-hidden />
              <span className="text-[12.5px] font-semibold text-foreground">
                {t('canvas.widgetWire')}
              </span>
            </div>

            <button
              type="button"
              onClick={() =>
                updateInstanceProps(node.id, {
                  onlyImportant: !node.componentProperties.onlyImportant,
                })
              }
              aria-pressed={Boolean(node.componentProperties.onlyImportant)}
              className={`flex w-full items-center justify-between rounded-md border px-2.5 py-2 text-[11.5px] font-medium transition-colors ${
                node.componentProperties.onlyImportant
                  ? 'border-warning/40 bg-warning/12 text-foreground'
                  : 'border-border bg-card text-muted-foreground hover:text-foreground'
              }`}
            >
              <span>Important Only</span>
              <span className="font-mono text-[10.5px]">
                {node.componentProperties.onlyImportant ? 'ON' : 'ALL'}
              </span>
            </button>

            <ChannelPicker
              value={node.componentProperties.channel}
              onChange={(channel) => updateInstanceProps(node.id, { channel })}
            />
          </>
        )}

        {node.type === 'SECTION' && (
          <>
            <div className="flex items-center gap-2">
              <FolderKanban className="size-4 text-muted-foreground" aria-hidden />
              <span className="text-[12.5px] font-semibold text-foreground">
                {t('canvas.widgetSection')}
              </span>
            </div>

            <input
              type="text"
              value={node.name}
              onChange={(e) => updateNode(node.id, { name: e.target.value })}
              className="h-8 w-full rounded-md border border-border bg-card px-2.5 text-[12px] text-foreground focus:border-primary/50 focus:outline-none"
            />

            <AccentSwatchPicker
              value={node.accent}
              onChange={(accent) => updateNode(node.id, { accent })}
            />

            {node.children.length > 0 && (
              <button
                type="button"
                data-testid="canvas-ungroup-btn"
                onClick={() => ungroupContainer(node.id)}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-primary/35 bg-primary/10 px-2.5 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/16"
              >
                <Ungroup className="size-3.5" aria-hidden />
                <span>{t('canvas.ungroupContainer')}</span>
              </button>
            )}
          </>
        )}

        {node.type === 'STICKY' && (
          <>
            <div className="flex items-center gap-2">
              <StickyNote className="size-4 text-amber-500" aria-hidden />
              <span className="text-[12.5px] font-semibold text-foreground">
                {t('canvas.widgetNote')}
              </span>
            </div>

            <input
              type="text"
              value={node.name}
              onChange={(e) => updateNode(node.id, { name: e.target.value })}
              placeholder={t('canvas.noteTitlePlaceholder')}
              className="h-8 w-full rounded-md border border-border bg-card px-2.5 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/50 focus:outline-none"
            />

            <div className="flex items-center gap-1.5">
              {NOTE_TONES.map((tone) => {
                const active = node.tone === tone.id
                return (
                  <button
                    key={tone.id}
                    type="button"
                    onClick={() => updateNode(node.id, { tone: tone.id })}
                    aria-label={tone.id}
                    aria-pressed={active}
                    className={`inline-flex h-7 flex-1 items-center justify-center rounded-md border transition-colors ${
                      active
                        ? 'border-primary bg-primary/12 ring-1 ring-primary/35'
                        : 'border-border bg-card hover:bg-muted/60'
                    }`}
                  >
                    <span className={`size-2.5 rounded-full ${tone.swatch}`} />
                  </button>
                )
              })}
            </div>

            <textarea
              rows={7}
              value={node.text?.characters ?? ''}
              onChange={(e) =>
                updateNode(node.id, { text: { characters: e.target.value } })
              }
              placeholder={t('canvas.noteBodyPlaceholder')}
              className="w-full rounded-md border border-border bg-card p-2.5 text-[12px] leading-[17px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/50 focus:outline-none"
            />
          </>
        )}

        <button
          type="button"
          onClick={() => deleteNodes([node.id])}
          className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 className="size-3" aria-hidden />
          <span>{t('canvas.deleteNode')}</span>
        </button>
      </section>
    </div>
  )
}

// ==================== Main Right Contextual Inspector ====================

function InspectorZoomBadge() {
  const zoomPct = useTradingCanvasStore((s) =>
    Math.round(getActiveCanvasPage(s.doc).viewport.zoom * 100),
  )
  return (
    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
      {zoomPct}%
    </span>
  )
}

export const CanvasRightInspector = memo(function CanvasRightInspector() {
  const { t } = useTranslation()

  const activePageId = useTradingCanvasStore((s) => getActiveCanvasPage(s.doc).id)
  const activePageChildren = useTradingCanvasStore(
    (s) => getActiveCanvasPage(s.doc).children,
  )
  const selectedIds = useTradingCanvasStore((s) => s.selectedIds)
  const autoArrangeActivePage = useTradingCanvasStore((s) => s.autoArrangeActivePage)
  const resetStarterDesk = useTradingCanvasStore((s) => s.resetStarterDesk)
  const alignSelected = useTradingCanvasStore((s) => s.alignSelected)
  const wrapSelectedInSection = useTradingCanvasStore((s) => s.wrapSelectedInSection)
  const wrapSelectedInAutoLayout = useTradingCanvasStore(
    (s) => s.wrapSelectedInAutoLayout,
  )
  const deleteNodes = useTradingCanvasStore((s) => s.deleteNodes)
  const setTradingOverlays = useTradingCanvasStore((s) => s.setTradingOverlays)

  const [positionAccountMap, setPositionAccountMap] = useState<
    Record<string, PositionAccountMeta>
  >({})

  const syncTradingOverlays = useCallback(async () => {
    if (isFixtureHost()) return
    try {
      const res = await tradingApi.listUTAs()
      const utas = Array.isArray(res?.utas) ? res.utas : []
      const readableUtas = utas.filter(
        (u) =>
          u.health == null
          || (u.health.disabled !== true
            && u.health.reach !== 'down'
            && u.health.tier !== 'data'),
      )

      const positionsMap: Record<string, CanvasPositionOverlay[]> = {}
      const ordersMap: Record<string, CanvasOrderOverlay[]> = {}
      const metaMap: Record<string, PositionAccountMeta> = {}

      await Promise.all(
        readableUtas.map(async (uta) => {
          const [posRes, ordRes] = await Promise.all([
            tradingApi.utaPositions(uta.id).catch(() => ({ positions: [] })),
            tradingApi.utaOrders(uta.id).catch(() => ({ orders: [] })),
          ])
          if (Array.isArray(posRes?.positions)) {
            parsePositions(uta.id, posRes.positions, positionsMap, metaMap)
          }
          if (Array.isArray(ordRes?.orders)) {
            parseOpenOrders(uta.id, ordRes.orders, ordersMap)
          }
        }),
      )

      if (!isFixtureHost()) {
        setPositionAccountMap(metaMap)
        setTradingOverlays(positionsMap, ordersMap)
      }
    } catch {
      // UTA is optional; silently keep canvas running when trading service is absent
    }
  }, [setTradingOverlays])

  useEffect(() => {
    if (shouldSkipAutoUtaPoll()) return
    void syncTradingOverlays()
  }, [syncTradingOverlays])

  const flattenedById = useMemo(() => {
    const entries = flattenPageScene({
      id: activePageId,
      type: 'CANVAS',
      name: '',
      viewport: { x: 0, y: 0, zoom: 1 },
      children: activePageChildren,
    })
    const map = new Map<string, FlattenedSceneEntry>()
    for (const entry of entries) {
      map.set(entry.node.id, entry)
    }
    return map
  }, [activePageId, activePageChildren])

  const selectedNodes = useMemo(() => {
    if (selectedIds.length === 0) return []
    const out: SceneNode[] = []
    for (const id of selectedIds) {
      const hit = flattenedById.get(id)
      if (hit) out.push(hit.node)
    }
    return out
  }, [flattenedById, selectedIds])

  const selectedKlines = useMemo(
    () => selectedNodes.filter(isKlineInstanceNode),
    [selectedNodes],
  )

  const singleNode = selectedNodes.length === 1 ? selectedNodes[0]! : null

  const headerTitle = useMemo(() => {
    if (selectedNodes.length === 0) return t('canvas.title')
    if (selectedNodes.length >= 2) {
      return t('canvas.multiSelectTitle', { count: selectedNodes.length })
    }
    const n = selectedNodes[0]!
    if (isKlineInstanceNode(n)) {
      return `${n.componentProperties.symbol} · ${t('canvas.tradeTicketTitle')}`
    }
    if (n.type === 'FRAME') return t('canvas.autoLayoutTitle')
    if (n.type === 'CONNECTOR') return t('canvas.widgetConnector')
    if (n.type === 'TEXT') return t('canvas.widgetText')
    return t('canvas.frameSectionTitle')
  }, [selectedNodes, t])

  return (
    <aside
      data-testid="canvas-right-inspector"
      className="w-[300px] shrink-0 border-l border-border bg-card flex flex-col min-h-0"
    >
      {/* Inspector Top Header (<InspectorZoomBadge /> only — no duplicate collapse button) */}
      <div className="flex h-[var(--oa-topbar-height,44px)] items-center justify-between gap-2 border-b border-border px-3 select-none">
        <span className="truncate text-[12px] font-semibold text-foreground">
          {headerTitle}
        </span>
        <InspectorZoomBadge />
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {selectedNodes.length === 0 ? (
          /* Mode 1: 0 Selected (Canvas Overview) */
          <div className="p-3 space-y-3.5">
            <section className="rounded-lg border border-border bg-background/55 p-3 space-y-2.5">
              <div className="text-[12.5px] font-semibold text-foreground">
                {t('canvas.inspectorEmptyTitle')}
              </div>
              <p className="text-[11.5px] leading-[17px] text-muted-foreground">
                {t('canvas.inspectorEmptyHint')}
              </p>

              <div className="space-y-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => autoArrangeActivePage()}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-primary/35 bg-primary/10 px-2.5 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/16"
                >
                  <LayoutGrid className="size-3.5" aria-hidden />
                  <span>{t('canvas.autoArrangeGrid')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => resetStarterDesk()}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                  <RotateCcw className="size-3.5" aria-hidden />
                  <span>{t('canvas.resetDefaultDesk')}</span>
                </button>
              </div>
            </section>

            {/* Keyboard & Trackpad Controls Card */}
            <section className="rounded-lg border border-border bg-background/55 p-3 space-y-2.5">
              <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                {t('canvas.shortcutsTitle')}
              </div>

              <div className="space-y-2 text-[11.5px] leading-[16px] text-muted-foreground">
                <div className="flex items-start gap-2">
                  <Hand className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  <span>{t('canvas.shortcutPan')}</span>
                </div>
                <div className="flex items-start gap-2">
                  <ZoomIn className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  <span>{t('canvas.shortcutZoom')}</span>
                </div>
                <div className="flex items-start gap-2">
                  <MousePointerClick className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  <span>{t('canvas.shortcutEditChart')}</span>
                </div>
                <div className="flex items-start gap-2">
                  <PanelLeftClose className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  <span>{t('canvas.shortcutImmersive')}</span>
                </div>
              </div>
            </section>
          </div>
        ) : selectedNodes.length >= 2 ? (
          /* Mode 2: >= 2 Nodes Selected (Wrap in Auto Layout + Alignment + Pair Comparison) */
          <div className="p-3 space-y-3.5">
            <section className="rounded-lg border border-border bg-background/55 p-3 space-y-2.5">
              <div className="text-[12px] font-semibold text-foreground">
                {t('canvas.multiSelectTitle', { count: selectedNodes.length })}
              </div>

              <button
                type="button"
                data-testid="canvas-wrap-autolayout-btn"
                onClick={() => wrapSelectedInAutoLayout('HORIZONTAL', true)}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 text-[11.5px] font-semibold text-primary-foreground shadow-xs transition-opacity hover:opacity-90"
              >
                <Columns3 className="size-3.5" aria-hidden />
                <span>{t('canvas.wrapInAutoLayout')}</span>
              </button>

              <button
                type="button"
                onClick={() => wrapSelectedInSection()}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-primary/35 bg-primary/10 px-2.5 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/16"
              >
                <BoxSelect className="size-3.5" aria-hidden />
                <span>{t('canvas.wrapInSection')}</span>
              </button>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => alignSelected('row')}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2 text-[11px] font-medium text-foreground transition-colors hover:border-primary/35 hover:bg-muted/60"
                >
                  <AlignHorizontalJustifyStart className="size-3.5 text-primary" aria-hidden />
                  <span>{t('canvas.alignRow')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => alignSelected('grid')}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2 text-[11px] font-medium text-foreground transition-colors hover:border-primary/35 hover:bg-muted/60"
                >
                  <LayoutGrid className="size-3.5 text-primary" aria-hidden />
                  <span>{t('canvas.alignGrid')}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => deleteNodes()}
                className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3" aria-hidden />
                <span>{t('canvas.deleteNode')}</span>
              </button>
            </section>

            {selectedKlines.length >= 2 && (
              <PairComparisonCard
                nodeA={selectedKlines[0]!}
                nodeB={selectedKlines[1]!}
              />
            )}
          </div>
        ) : singleNode && isKlineInstanceNode(singleNode) ? (
          /* Mode 3: 1 K-Line Frame Selected */
          <KlineInspectorView
            key={singleNode.id}
            node={singleNode}
            positionAccountMap={positionAccountMap}
            onOrderMutated={() => {
              void syncTradingOverlays()
            }}
          />
        ) : singleNode && singleNode.type === 'FRAME' ? (
          /* Mode 4: 1 Figma Auto-Layout Frame Selected */
          <FrameAutoLayoutInspector node={singleNode} />
        ) : singleNode && singleNode.type === 'CONNECTOR' ? (
          /* Mode 5: 1 Magnetic Connector Selected */
          <ConnectorInspector node={singleNode} />
        ) : singleNode && singleNode.type === 'TEXT' ? (
          /* Mode 6: 1 Free Typography Node Selected */
          <TextInspector node={singleNode} />
        ) : singleNode ? (
          /* Mode 7: 1 Section / Sticky / Market Widget Selected */
          <NodePropertiesInspector node={singleNode} />
        ) : null}
      </div>
    </aside>
  )
})
