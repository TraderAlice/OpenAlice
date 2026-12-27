import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  CandlestickSeries,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LineData,
  type UTCTimestamp,
} from 'lightweight-charts'
import { ArrowUpRight, Check, MousePointerClick } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { HistoricalBar } from '../../api/market'
import { Skeleton } from '../../components/StateViews'
import { useWorkspace } from '../../tabs/store'
import { readSemanticColor } from '../../theme/semanticColors'
import { useEffectivePalette, useEffectiveTheme } from '../../theme/useEffectiveTheme'
import { AssetTagBadge } from '../market/overview/MarketBoardPrimitives'
import { MiniSparkline } from '../market/overview/TerminalKlineTile'
import {
  formatSignedPct,
  formatTerminalPrice,
  OVERVIEW_INTERVALS,
  useOverviewSlotBars,
  type OverviewAssetSlot,
} from '../market/overview/useMarketOverviewData'
import { useTradingCanvasStore } from './store'
import {
  cycleCanvasChannel,
  getCanvasChannelMeta,
  type CanvasOrderOverlay,
  type CanvasPositionOverlay,
  type KlineInstanceNode,
} from './types'

function safeSemanticColor(token: string, fallback: string): string {
  try {
    return readSemanticColor(token)
  } catch {
    return fallback
  }
}

function readCanvasChartPalette() {
  return {
    text: safeSemanticColor('chart-axis', '#8a919e'),
    grid: safeSemanticColor('chart-grid', 'rgba(138, 145, 158, 0.14)'),
    primary: safeSemanticColor('primary', '#3b82f6'),
    primaryMuted: safeSemanticColor('primary-muted', 'rgba(59, 130, 246, 0.35)'),
    labelBg: safeSemanticColor('popover', '#181a20'),
    positive: safeSemanticColor('chart-positive', '#10b981'),
    negative: safeSemanticColor('chart-negative', '#ef4444'),
    positiveMuted: safeSemanticColor('chart-positive-muted', 'rgba(16, 185, 129, 0.32)'),
    negativeMuted: safeSemanticColor('chart-negative-muted', 'rgba(239, 68, 68, 0.32)'),
    success: safeSemanticColor('success', '#10b981'),
    warning: safeSemanticColor('warning', '#f59e0b'),
    info: safeSemanticColor('info', '#38bdf8'),
    destructive: safeSemanticColor('destructive', '#ef4444'),
  }
}

function parseBarTimestamp(s: string, indexFallback: number): UTCTimestamp {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(s)
    ? `${s}T00:00:00Z`
    : s.includes(' ')
      ? `${s.replace(' ', 'T')}Z`
      : s
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return (1_700_000_000 + indexFallback * 86_400) as UTCTimestamp
  return Math.floor(ms / 1000) as UTCTimestamp
}

function deduplicateSortedBars(bars: HistoricalBar[]) {
  const mapped = bars.map((b, idx) => ({
    time: parseBarTimestamp(b.date, idx),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume ?? 0,
  }))
  mapped.sort((a, b) => (a.time as number) - (b.time as number))
  const unique: typeof mapped = []
  for (const item of mapped) {
    if (unique.length > 0 && unique[unique.length - 1]!.time === item.time) {
      unique[unique.length - 1] = item
    } else {
      unique.push(item)
    }
  }
  return unique
}

function computeMa(
  points: ReadonlyArray<{ time: UTCTimestamp; close: number }>,
  period = 20,
): LineData[] {
  if (points.length < period) return []
  const out: LineData[] = []
  let sum = 0
  for (let i = 0; i < points.length; i += 1) {
    sum += points[i]!.close
    if (i >= period) sum -= points[i - period]!.close
    if (i >= period - 1) {
      out.push({ time: points[i]!.time, value: sum / period })
    }
  }
  return out
}

function buildBirdseyeHeatStyle(changePct: number | null | undefined, maxAbs = 5): CSSProperties {
  if (changePct == null || !Number.isFinite(changePct) || Math.abs(changePct) < 0.03) {
    return {
      backgroundColor: 'var(--card)',
      borderColor: 'var(--border)',
    }
  }
  const clamped = Math.max(-maxAbs, Math.min(maxAbs, changePct))
  const ratio = Math.abs(clamped) / maxAbs
  const toneVar = clamped > 0 ? 'var(--success)' : 'var(--destructive)'
  const bgMix = (12 + ratio * 30).toFixed(1)
  const borderMix = (28 + ratio * 42).toFixed(1)
  return {
    backgroundColor: `color-mix(in srgb, ${toneVar} ${bgMix}%, var(--card))`,
    borderColor: `color-mix(in srgb, ${toneVar} ${borderMix}%, var(--border))`,
  }
}

function KlineChartCanvasBody({
  node,
  bars,
  loading,
  error,
  positions,
  orders,
  editing,
  onEnterEdit,
  onExitEdit,
}: {
  node: KlineInstanceNode
  bars: HistoricalBar[] | null
  loading: boolean
  error: string | null
  positions: ReadonlyArray<CanvasPositionOverlay>
  orders: ReadonlyArray<CanvasOrderOverlay>
  editing: boolean
  onEnterEdit: () => void
  onExitEdit: () => void
}) {
  const { t, i18n } = useTranslation()
  const effectiveTheme = useEffectiveTheme()
  const effectivePalette = useEffectivePalette()
  const props = node.componentProperties

  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const maRef = useRef<ISeriesApi<'Line'> | null>(null)
  const priceLinesRef = useRef<IPriceLine[]>([])

  const preparedBars = useMemo(
    () => (bars && bars.length > 0 ? deduplicateSortedBars(bars) : []),
    [bars],
  )

  // Mount lightweight-charts instance (only in full-chart zoom >= 0.55)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const colors = readCanvasChartPalette()
    let chart: IChartApi | null = null

    try {
      chart = createChart(el, {
        localization: {
          locale: i18n.language,
        },
        layout: {
          background: { color: 'transparent' },
          textColor: colors.text,
          fontSize: 10,
          attributionLogo: false,
        },
        grid: {
          vertLines: { color: colors.grid },
          horzLines: { color: colors.grid },
        },
        crosshair: {
          vertLine: { color: colors.primaryMuted, labelBackgroundColor: colors.labelBg },
          horzLine: { color: colors.primaryMuted, labelBackgroundColor: colors.labelBg },
        },
        rightPriceScale: {
          borderColor: colors.grid,
          scaleMargins: { top: 0.1, bottom: 0.22 },
        },
        timeScale: {
          borderColor: colors.grid,
          timeVisible: props.interval !== '1d',
          secondsVisible: false,
          rightOffset: 3,
        },
        autoSize: true,
      })

      const candle = chart.addSeries(CandlestickSeries, {
        upColor: colors.positive,
        downColor: colors.negative,
        borderUpColor: colors.positive,
        borderDownColor: colors.negative,
        wickUpColor: colors.positive,
        wickDownColor: colors.negative,
        priceLineVisible: true,
      })

      const ma = chart.addSeries(LineSeries, {
        color: colors.primary,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      })

      const volume = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: '',
        lastValueVisible: false,
        priceLineVisible: false,
      })
      volume.priceScale().applyOptions({
        scaleMargins: { top: 0.8, bottom: 0 },
      })

      chartRef.current = chart
      candleRef.current = candle
      volumeRef.current = volume
      maRef.current = ma
    } catch {
      // Graceful fallback when running in headless JSDOM without Canvas 2D support
    }

    return () => {
      priceLinesRef.current = []
      chart?.remove()
      chartRef.current = null
      candleRef.current = null
      volumeRef.current = null
      maRef.current = null
    }
  }, [effectiveTheme, effectivePalette, props.interval])

  // Sync chart date-axis locale whenever UI language changes without recreating canvas
  useEffect(() => {
    chartRef.current?.applyOptions({
      localization: {
        locale: i18n.language,
      },
    })
  }, [i18n.language])

  // Update candle, volume, and MA20 series data
  useEffect(() => {
    if (!candleRef.current || !volumeRef.current || !maRef.current || !chartRef.current) return
    if (preparedBars.length === 0) {
      candleRef.current.setData([])
      volumeRef.current.setData([])
      maRef.current.setData([])
      return
    }
    const colors = readCanvasChartPalette()
    const candles: CandlestickData[] = preparedBars.map((b) => ({
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    }))
    const volumes: HistogramData[] = preparedBars.map((b) => ({
      time: b.time,
      value: b.volume,
      color: b.close >= b.open ? colors.positiveMuted : colors.negativeMuted,
    }))
    candleRef.current.setData(candles)
    volumeRef.current.setData(volumes)
    maRef.current.setData(props.showMa20 ? computeMa(preparedBars, 20) : [])
    chartRef.current.timeScale().fitContent()
  }, [preparedBars, props.showMa20, effectiveTheme, effectivePalette])

  // Sync Position Avg Entry, Open Limit Orders, and Live Draft Order Price Lines
  useEffect(() => {
    const candle = candleRef.current
    if (!candle || typeof candle.createPriceLine !== 'function') return

    if (typeof candle.removePriceLine === 'function') {
      for (const existing of priceLinesRef.current) {
        try {
          candle.removePriceLine(existing)
        } catch {
          // ignore stale line reference
        }
      }
    }
    priceLinesRef.current = []

    const colors = readCanvasChartPalette()
    const solidStyle = (LineStyle?.Solid ?? 0) as LineStyle
    const dottedStyle = (LineStyle?.Dotted ?? 1) as LineStyle
    const dashedStyle = (LineStyle?.Dashed ?? 2) as LineStyle

    for (const pos of positions) {
      if (!Number.isFinite(pos.averageCost) || pos.averageCost <= 0 || pos.quantity === 0) continue
      const line = candle.createPriceLine({
        price: pos.averageCost,
        color: pos.quantity > 0 ? colors.success : colors.primary,
        lineWidth: 2,
        lineStyle: solidStyle,
        axisLabelVisible: true,
        title: t('canvas.priceLineAvgEntry', { qty: pos.quantity }),
      })
      if (line) priceLinesRef.current.push(line)
    }

    for (const ord of orders) {
      if (!Number.isFinite(ord.limitPrice) || ord.limitPrice <= 0) continue
      const line = candle.createPriceLine({
        price: ord.limitPrice,
        color: colors.warning,
        lineWidth: 1,
        lineStyle: dashedStyle,
        axisLabelVisible: true,
        title: t('canvas.priceLineOpenOrder', { side: ord.side, qty: ord.quantity }),
      })
      if (line) priceLinesRef.current.push(line)
    }

    if (
      props.draftOrderPrice != null
      && Number.isFinite(props.draftOrderPrice)
      && props.draftOrderPrice > 0
    ) {
      const side = props.draftOrderSide ?? 'BUY'
      const line = candle.createPriceLine({
        price: props.draftOrderPrice,
        color: side === 'SELL' ? colors.destructive : colors.info,
        lineWidth: 2,
        lineStyle: dottedStyle,
        axisLabelVisible: true,
        title: t('canvas.priceLineDraft', { side }),
      })
      if (line) priceLinesRef.current.push(line)
    }
  }, [
    positions,
    orders,
    props.draftOrderPrice,
    props.draftOrderSide,
    effectiveTheme,
    effectivePalette,
    t,
  ])

  const hasDraftLine =
    props.draftOrderPrice != null
    && Number.isFinite(props.draftOrderPrice)
    && props.draftOrderPrice > 0

  return (
    <div
      className="group/kline-body relative min-h-0 flex-1"
      onPointerDown={editing ? (e) => e.stopPropagation() : undefined}
      onWheel={editing ? (e) => e.stopPropagation() : undefined}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Crisp overlay summary pills for active position / open order / draft order */}
      {(positions.length > 0 || orders.length > 0 || hasDraftLine) && (
        <div className="pointer-events-none absolute top-2 left-2.5 z-10 flex flex-wrap items-center gap-1">
          {positions.map((pos, idx) => (
            <span
              key={`pos-${idx}`}
              data-testid={`canvas-priceline-pos-${props.symbol}`}
              className="inline-flex items-center gap-1 rounded border border-success/35 bg-card/90 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums text-success shadow-xs backdrop-blur-xs"
            >
              <span>{t('canvas.priceLineAvgEntry', { qty: pos.quantity })}</span>
              <span className="text-muted-foreground">@</span>
              <span>{formatTerminalPrice(pos.averageCost)}</span>
            </span>
          ))}
          {orders.map((ord) => (
            <span
              key={ord.id}
              data-testid={`canvas-priceline-ord-${props.symbol}`}
              className="inline-flex items-center gap-1 rounded border border-warning/35 bg-card/90 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums text-warning shadow-xs backdrop-blur-xs"
            >
              <span>{t('canvas.priceLineOpenOrder', { side: ord.side, qty: ord.quantity })}</span>
              <span className="text-muted-foreground">@</span>
              <span>{formatTerminalPrice(ord.limitPrice)}</span>
            </span>
          ))}
          {hasDraftLine && (
            <span
              data-testid={`canvas-priceline-draft-${props.symbol}`}
              className={`inline-flex items-center gap-1 rounded border bg-card/90 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums shadow-xs backdrop-blur-xs ${
                props.draftOrderSide === 'SELL'
                  ? 'border-destructive/40 text-destructive'
                  : 'border-info/40 text-info'
              }`}
            >
              <span>{t('canvas.priceLineDraft', { side: props.draftOrderSide ?? 'BUY' })}</span>
              <span className="text-muted-foreground">@</span>
              <span>{formatTerminalPrice(props.draftOrderPrice)}</span>
            </span>
          )}
        </div>
      )}

      {/* Figma Wheel / Drag Shield when NOT editing candles */}
      {!editing && (
        <div
          data-testid={`canvas-kline-shield-${props.symbol}`}
          onDoubleClick={(e) => {
            e.stopPropagation()
            onEnterEdit()
          }}
          className="absolute inset-0 z-10 flex items-end justify-center pb-2.5"
        >
          <span className="pointer-events-none inline-flex items-center gap-1 rounded-full border border-border/80 bg-popover/90 px-2.5 py-0.5 text-[10.5px] font-medium text-muted-foreground opacity-0 shadow-sm backdrop-blur-xs transition-opacity duration-150 group-hover/kline-body:opacity-100">
            <MousePointerClick className="size-3 text-primary" aria-hidden />
            {t('canvas.doubleClickChartHint')}
          </span>
        </div>
      )}

      {/* Active Interactive Chart Mode Badge */}
      {editing && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onExitEdit()
          }}
          data-testid={`canvas-kline-editing-badge-${props.symbol}`}
          className="absolute top-2 right-14 z-20 inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary px-2.5 py-0.5 text-[10.5px] font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
        >
          <Check className="size-3" aria-hidden />
          {t('canvas.interactiveChartBadge')}
        </button>
      )}

      {loading && preparedBars.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col justify-end gap-2 bg-card/60 p-3" aria-hidden>
          <div className="flex h-2/3 items-end gap-1.5">
            {Array.from({ length: 16 }).map((_, idx) => (
              <Skeleton
                key={idx}
                className={`flex-1 rounded-xs ${(['h-1/3', 'h-3/5', 'h-2/5', 'h-4/5'] as const)[idx % 4]}`}
              />
            ))}
          </div>
        </div>
      )}

      {!loading && error && preparedBars.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 p-3 text-center">
          <span className="font-mono text-[11px] text-muted-foreground">{props.symbol}</span>
          <span className="max-w-[240px] truncate text-[11px] text-muted-foreground/80">{error}</span>
        </div>
      )}
    </div>
  )
}

export const CanvasKlineFrame = memo(function CanvasKlineFrame({
  node,
  isBirdseye,
  selected,
  editing,
  onEnterEdit,
  onExitEdit,
}: {
  node: KlineInstanceNode
  isBirdseye: boolean
  selected: boolean
  editing: boolean
  onEnterEdit: (id: string) => void
  onExitEdit: (id: string) => void
}) {
  const { t } = useTranslation()
  const props = node.componentProperties
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const updateInstanceProps = useTradingCanvasStore((s) => s.updateInstanceProps)
  const positions = useTradingCanvasStore(
    (s) => s.positionsBySymbol[props.symbol.toUpperCase()],
  )
  const orders = useTradingCanvasStore(
    (s) => s.ordersBySymbol[props.symbol.toUpperCase()],
  )

  const [compactControls] = useState(false)
  // Keep lightweight-charts mounted once visited at detail zoom (>= 0.55) so crossing
  // 55% <-> 50% never tears down or re-creates HTML5 Canvas contexts on the main thread,
  // while pages booting in Bird's-Eye mode (e.g. 16-chart wall at 44%) still mount 0 charts!
  const [hasMountedChart, setHasMountedChart] = useState(() => !isBirdseye)
  useEffect(() => {
    if (!isBirdseye && !hasMountedChart) {
      setHasMountedChart(true)
    }
  }, [isBirdseye, hasMountedChart])

  const slot = useMemo<OverviewAssetSlot>(
    () => ({
      key: `${props.assetClass}:${props.symbol.toLowerCase()}`,
      symbol: props.symbol,
      assetClass: props.assetClass,
      ...(props.barId ? { barId: props.barId } : {}),
      label: props.name || props.symbol,
      tag: props.tag,
    }),
    [props.assetClass, props.symbol, props.barId, props.name, props.tag],
  )

  const { bars, summary, loading, error } = useOverviewSlotBars(slot, props.interval, 120)
  const isPositive = (summary?.changePct ?? 0) >= 0
  const channelMeta = getCanvasChannelMeta(props.channel)

  const handleCycleChannel = (e: React.MouseEvent) => {
    e.stopPropagation()
    updateInstanceProps(node.id, { channel: cycleCanvasChannel(props.channel) })
  }

  const handleOpenDetail = (e: React.MouseEvent) => {
    e.stopPropagation()
    openOrFocus({
      kind: 'market-detail',
      params: {
        assetClass: props.assetClass,
        symbol: props.symbol,
        ...(props.barId ? { source: props.barId } : {}),
      },
    })
  }

  return (
    <div className="relative h-full w-full">
      {/* ==================== Full Interactive K-Line Frame (kept alive across 55% threshold) ==================== */}
      {hasMountedChart && (
        <div
          data-testid={`canvas-kline-frame-${props.symbol}`}
          aria-hidden={isBirdseye || undefined}
          style={
            isBirdseye
              ? { visibility: 'hidden', pointerEvents: 'none' }
              : undefined
          }
          className={`relative flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm ${
            editing
              ? 'border-primary ring-2 ring-primary'
              : selected
                ? 'border-primary/70'
                : 'border-border/85'
          }`}
        >
          {/* Frame Header Bar (Drag-Handle Friendly) */}
          <div
            data-canvas-drag-handle="true"
            className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-border/75 bg-secondary/40 px-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              {/* Color Channel Cycling Dot */}
              <button
                type="button"
                data-testid={`canvas-channel-dot-${node.id}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleCycleChannel}
                title={`${t('canvas.channelLabel')}: ${
                  props.channel === 'none' ? t('canvas.channelNone') : channelMeta.label
                }`}
                aria-label={`${t('canvas.channelLabel')}: ${
                  props.channel === 'none' ? t('canvas.channelNone') : channelMeta.label
                }`}
                className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-accent focus-visible:outline-none ${
                  props.channel !== 'none' ? `ring-2 ${channelMeta.ringClass}` : ''
                }`}
              >
                <span className={`size-2.5 rounded-full ${channelMeta.dotClass}`} />
              </button>

              <span className="shrink-0 whitespace-nowrap font-mono text-[12.5px] font-bold tracking-tight text-foreground">
                {props.symbol}
              </span>

              {props.name && props.name !== props.symbol && node.width >= 390 && (
                <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                  {props.name}
                </span>
              )}

              <AssetTagBadge tag={props.tag} />
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {summary && (
                <div className="flex shrink-0 items-baseline gap-1 whitespace-nowrap font-mono tabular-nums">
                  <span className="text-[12px] font-semibold text-foreground">
                    {formatTerminalPrice(summary.last)}
                  </span>
                  <span
                    className={`rounded px-1 py-0.5 text-[10px] font-semibold ${
                      isPositive
                        ? 'bg-success/14 text-success'
                        : 'bg-destructive/14 text-destructive'
                    }`}
                  >
                    {formatSignedPct(summary.changePct)}
                  </span>
                </div>
              )}

              {!compactControls && node.width >= 360 && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="flex shrink-0 items-center gap-0.5 rounded-md border border-border/65 bg-background/65 p-0.5"
                >
                  {OVERVIEW_INTERVALS.map((iv) => (
                    <button
                      key={iv.value}
                      type="button"
                      aria-pressed={props.interval === iv.value}
                      onClick={(e) => {
                        e.stopPropagation()
                        updateInstanceProps(node.id, { interval: iv.value })
                      }}
                      className={`shrink-0 whitespace-nowrap rounded px-1 py-0.5 font-mono text-[9.5px] leading-none font-medium transition-colors ${
                        props.interval === iv.value
                          ? 'bg-primary/15 text-primary font-semibold'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {iv.label}
                    </button>
                  ))}
                </div>
              )}

              {node.width >= 460 && (
                <button
                  type="button"
                  aria-pressed={props.showMa20}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    updateInstanceProps(node.id, { showMa20: !props.showMa20 })
                  }}
                  className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[9.5px] leading-none font-semibold transition-colors ${
                    props.showMa20
                      ? 'border-primary/35 bg-primary/12 text-primary'
                      : 'border-border/60 bg-background/50 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  MA20
                </button>
              )}

              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleOpenDetail}
                title={t('canvas.openMarketDetail')}
                aria-label={t('canvas.openMarketDetail')}
                className="inline-flex size-5.5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none"
              >
                <ArrowUpRight className="size-3.5" aria-hidden />
              </button>
            </div>
          </div>

          {/* Candlestick + Volume + Price Lines + Figma Shield */}
          <KlineChartCanvasBody
            node={node}
            bars={bars}
            loading={loading}
            error={error}
            positions={positions ?? []}
            orders={orders ?? []}
            editing={editing}
            onEnterEdit={() => onEnterEdit(node.id)}
            onExitEdit={() => onExitEdit(node.id)}
          />
        </div>
      )}

      {/* ==================== Semantic Zoom Bird's-Eye Heat Tile (zoom < 0.55) ==================== */}
      {isBirdseye && (
        <div
          data-testid={`canvas-kline-birdseye-${props.symbol}`}
          style={buildBirdseyeHeatStyle(summary?.changePct)}
          className={`absolute inset-0 z-20 flex h-full w-full flex-col justify-between overflow-hidden rounded-2xl border-2 p-5 shadow-sm ${
            selected ? 'ring-4 ring-primary' : ''
          }`}
        >
          {/* Top meta bar */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span
                className={`size-4 shrink-0 rounded-full ${channelMeta.dotClass}`}
                aria-hidden
              />
              <span className="rounded-md border border-border/70 bg-background/70 px-2 py-0.5 font-mono text-[13px] font-bold tracking-wider text-muted-foreground uppercase">
                {props.tag}
              </span>
              {positions && positions.length > 0 && (
                <span className="rounded-md border border-success/40 bg-background/85 px-2 py-0.5 font-mono text-[12px] font-bold text-success">
                  {t('canvas.priceLineAvgEntry', { qty: positions[0]!.quantity })}
                </span>
              )}
            </div>
            <span className="font-mono text-[12px] font-semibold tracking-wide text-muted-foreground/85 uppercase">
              {props.interval.toUpperCase()}
            </span>
          </div>

          {/* Center giant ticker & name */}
          <div className="my-1 min-w-0">
            <div className="truncate font-mono text-[36px] leading-[1.05] font-bold tracking-tight text-foreground">
              {props.symbol}
            </div>
            <div className="mt-1.5 truncate text-[16px] font-medium text-muted-foreground">
              {props.name}
            </div>
          </div>

          {/* Bottom price + % pill + sparkline */}
          <div className="flex items-end justify-between gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="font-mono text-[22px] leading-none font-semibold tabular-nums text-foreground">
                {summary ? formatTerminalPrice(summary.last) : '—'}
              </span>
              <span
                className={`inline-flex w-fit items-center rounded-lg px-2.5 py-1 font-mono text-[22px] leading-none font-bold tabular-nums ${
                  !summary
                    ? 'bg-background/70 text-muted-foreground'
                    : isPositive
                      ? 'bg-background/85 text-success'
                      : 'bg-background/85 text-destructive'
                }`}
              >
                {summary ? formatSignedPct(summary.changePct) : '—'}
              </span>
            </div>

            {summary && summary.sparkline.length >= 2 && (
              <div className="shrink-0 rounded-lg bg-background/45 px-2.5 py-1.5">
                <MiniSparkline
                  values={summary.sparkline}
                  positive={isPositive}
                  width={156}
                  height={50}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
})
