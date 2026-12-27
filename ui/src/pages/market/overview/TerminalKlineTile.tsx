import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CandlestickSeries,
  createChart,
  HistogramSeries,
  LineSeries,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type LineData,
  type UTCTimestamp,
} from 'lightweight-charts'
import { ChevronDown, Maximize2, Search, Star, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { barsApi, type AssetClass, type BarSourceCandidate, type HistoricalBar } from '../../../api/market'
import { Skeleton } from '../../../components/StateViews'
import { readSemanticColor } from '../../../theme/semanticColors'
import { useEffectivePalette, useEffectiveTheme } from '../../../theme/useEffectiveTheme'
import {
  formatSignedPct,
  formatTerminalPrice,
  OVERVIEW_INTERVALS,
  useOverviewSlotBars,
  type OverviewAssetSlot,
  type OverviewInterval,
} from './useMarketOverviewData'

function safeSemanticColor(token: string, fallback: string): string {
  try {
    return readSemanticColor(token)
  } catch {
    return fallback
  }
}

function readChartPalette() {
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

function computeMa(points: ReadonlyArray<{ time: UTCTimestamp; close: number }>, period = 20): LineData[] {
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

export function MiniSparkline({
  values,
  positive,
  width = 64,
  height = 20,
}: {
  values: ReadonlyArray<number>
  positive: boolean
  width?: number
  height?: number
}) {
  if (values.length < 2) {
    return <span style={{ width, height }} className="inline-block" aria-hidden />
  }
  let min = Infinity
  let max = -Infinity
  for (const v of values) {
    if (v < min) min = v
    if (v > max) max = v
  }
  const span = max - min || 1
  const pad = 2
  const pts = values
    .map((v, idx) => {
      const x = (idx / (values.length - 1)) * width
      const y = height - pad - ((v - min) / span) * (height - pad * 2)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={`shrink-0 overflow-visible ${positive ? 'text-success' : 'text-destructive'}`}
      aria-hidden
    >
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  )
}

export interface TerminalKlineTileProps {
  slot: OverviewAssetSlot
  interval: OverviewInterval
  barCount?: number
  showMa20?: boolean
  showIntervalPicker?: boolean
  onIntervalChange?: (next: OverviewInterval) => void
  onSwapSlot?: (next: OverviewAssetSlot) => void
  onExpand: (slot: OverviewAssetSlot) => void
  /** Compact height mode for medium card grids. */
  compact?: boolean
  className?: string
}

export function TerminalKlineTile({
  slot,
  interval,
  barCount = 110,
  showMa20 = true,
  showIntervalPicker = false,
  onIntervalChange,
  onSwapSlot,
  onExpand,
  compact = false,
  className = '',
}: TerminalKlineTileProps) {
  const { t, i18n } = useTranslation()
  const chartLocale = i18n.language || 'en'
  const effectiveTheme = useEffectiveTheme()
  const effectivePalette = useEffectivePalette()
  const { bars, summary, loading, error } = useOverviewSlotBars(slot, interval, barCount)

  const [hoveredOhlc, setHoveredOhlc] = useState<{
    open: number
    high: number
    low: number
    close: number
  } | null>(null)

  // Inline symbol swapper popover state
  const [pickerOpen, setPickerOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [candidates, setCandidates] = useState<BarSourceCandidate[]>([])
  const [searching, setSearching] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const maRef = useRef<ISeriesApi<'Line'> | null>(null)

  const preparedBars = useMemo(() => (bars && bars.length > 0 ? deduplicateSortedBars(bars) : []), [bars])

  useEffect(() => {
    if (!pickerOpen) return
    const q = searchQuery.trim()
    if (!q) {
      setCandidates([])
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(() => {
      barsApi.searchSources(q, 8)
        .then((res) => {
          if (!cancelled) setCandidates(res.candidates ?? [])
        })
        .catch(() => {
          if (!cancelled) setCandidates([])
        })
        .finally(() => {
          if (!cancelled) setSearching(false)
        })
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [pickerOpen, searchQuery])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const colors = readChartPalette()
    const chart = createChart(el, {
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
        scaleMargins: { top: 0.08, bottom: 0.22 },
      },
      timeScale: {
        borderColor: colors.grid,
        timeVisible: interval !== '1d',
        secondsVisible: false,
        rightOffset: 2,
      },
      localization: { locale: chartLocale },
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

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData) {
        setHoveredOhlc(null)
        return
      }
      const data = param.seriesData.get(candle) as CandlestickData | undefined
      if (data && typeof data.close === 'number') {
        setHoveredOhlc({
          open: data.open,
          high: data.high,
          low: data.low,
          close: data.close,
        })
      } else {
        setHoveredOhlc(null)
      }
    })

    chartRef.current = chart
    candleRef.current = candle
    volumeRef.current = volume
    maRef.current = ma

    return () => {
      chart.remove()
      chartRef.current = null
      candleRef.current = null
      volumeRef.current = null
      maRef.current = null
    }
  }, [effectiveTheme, effectivePalette, interval])

  useEffect(() => {
    chartRef.current?.applyOptions?.({ localization: { locale: chartLocale } })
  }, [chartLocale, effectiveTheme, effectivePalette, interval])

  useEffect(() => {
    if (!candleRef.current || !volumeRef.current || !maRef.current || !chartRef.current) return
    if (preparedBars.length === 0) {
      candleRef.current.setData([])
      volumeRef.current.setData([])
      maRef.current.setData([])
      return
    }
    const colors = readChartPalette()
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
    maRef.current.setData(showMa20 ? computeMa(preparedBars, 20) : [])
    chartRef.current.timeScale().fitContent()
  }, [preparedBars, showMa20, effectiveTheme, effectivePalette])

  const isPositive = (summary?.changePct ?? 0) >= 0
  const displayedPrice = hoveredOhlc ? hoveredOhlc.close : summary?.last

  return (
    <div
      data-testid={`kline-tile-${slot.symbol}`}
      className={`relative flex min-h-0 min-w-0 flex-col bg-card [contain:layout_style_paint] ${className}`}
    >
      {/* Ultra-compact 30px terminal tile bar */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-1.5 border-b border-border/70 bg-secondary/35 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {onSwapSlot ? (
            <button
              type="button"
              onClick={() => {
                setPickerOpen((v) => !v)
                setSearchQuery('')
              }}
              aria-expanded={pickerOpen}
              aria-label={t('market.overviewBoards.klineSwitchSymbolAria', { symbol: slot.symbol })}
              className="inline-flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
            >
              {slot.pinned && <Star className="size-2.5 shrink-0 fill-warning text-warning" aria-hidden />}
              <span className="font-mono text-[12px] font-semibold tracking-tight text-foreground">
                {slot.symbol}
              </span>
              {slot.label !== slot.symbol && !compact && (
                <span className="hidden max-w-[96px] truncate text-[11px] text-muted-foreground sm:inline">
                  {slot.label}
                </span>
              )}
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          ) : (
            <div className="flex min-w-0 items-center gap-1">
              {slot.pinned && <Star className="size-2.5 shrink-0 fill-warning text-warning" aria-hidden />}
              <span className="font-mono text-[12px] font-semibold tracking-tight text-foreground">
                {slot.symbol}
              </span>
              {slot.label !== slot.symbol && (
                <span className="truncate text-[11px] text-muted-foreground">{slot.label}</span>
              )}
            </div>
          )}

          <span className="hidden rounded bg-muted px-1 py-0.2 font-mono text-[9px] font-medium text-muted-foreground xl:inline">
            {slot.tag}
          </span>

          {hoveredOhlc && !compact && (
            <span className="hidden items-center gap-1.5 font-mono text-[10px] tabular-nums text-muted-foreground 2xl:inline-flex">
              <span>O {formatTerminalPrice(hoveredOhlc.open)}</span>
              <span>H {formatTerminalPrice(hoveredOhlc.high)}</span>
              <span>L {formatTerminalPrice(hoveredOhlc.low)}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {summary && (
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-[12px] font-semibold text-foreground">
                {formatTerminalPrice(displayedPrice)}
              </span>
              <span
                className={`rounded px-1 py-0.2 text-[10px] font-semibold ${
                  isPositive
                    ? 'bg-success/12 text-success'
                    : 'bg-destructive/12 text-destructive'
                }`}
              >
                {formatSignedPct(summary.changePct)}
              </span>
            </div>
          )}

          {showIntervalPicker && onIntervalChange && (
            <div className="hidden items-center gap-0.5 rounded border border-border/60 bg-background/60 p-0.5 sm:flex">
              {OVERVIEW_INTERVALS.map((iv) => (
                <button
                  key={iv.value}
                  type="button"
                  aria-pressed={interval === iv.value}
                  onClick={() => onIntervalChange(iv.value)}
                  className={`rounded px-1.5 py-0.2 font-mono text-[10px] font-medium transition-colors ${
                    interval === iv.value
                      ? 'bg-primary/15 text-primary'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {iv.label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => onExpand(slot)}
            aria-label={t('market.overviewBoards.openFullKlineAria', { symbol: slot.symbol })}
            title={t('market.openSymbol', { symbol: slot.symbol })}
            className="inline-flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
          >
            <Maximize2 className="size-3" aria-hidden />
          </button>
        </div>
      </div>

      {/* Inline quick-swap dropdown */}
      {pickerOpen && onSwapSlot && (
        <div className="absolute inset-x-2 top-9 z-20 rounded-lg border border-border bg-popover p-2 shadow-lg">
          <div className="flex items-center gap-1.5 border-b border-border/60 pb-1.5">
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('market.overviewBoards.klineSearchPlaceholder')}
              aria-label={t('market.overviewBoards.klineSearchPlaceholder')}
              autoFocus
              className="min-w-0 flex-1 bg-transparent text-[12px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            <button
              type="button"
              onClick={() => setPickerOpen(false)}
              aria-label={t('market.overviewBoards.klineCloseSearchAria')}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
          <div className="mt-1.5 max-h-44 overflow-y-auto">
            {searching && (
              <div className="px-2 py-2 text-[11px] text-muted-foreground">
                {t('market.overviewBoards.klineSearchingSources')}
              </div>
            )}
            {!searching && searchQuery.trim() && candidates.length === 0 && (
              <div className="px-2 py-2 text-[11px] text-muted-foreground">
                {t('market.overviewBoards.klineNoSources')}
              </div>
            )}
            {!searchQuery.trim() && (
              <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
                {t('market.overviewBoards.klineSwapHint')}
              </div>
            )}
            {candidates.map((cand) => {
              const ac: AssetClass = cand.assetClass === 'unknown' ? 'equity' : cand.assetClass
              return (
                <button
                  key={cand.barId}
                  type="button"
                  onClick={() => {
                    onSwapSlot({
                      key: `${ac}:${cand.symbol.toLowerCase()}`,
                      symbol: cand.symbol,
                      assetClass: ac,
                      barId: cand.barId,
                      label: cand.name || cand.symbol,
                      tag: cand.sourceId.toUpperCase(),
                    })
                    setPickerOpen(false)
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[11px] hover:bg-accent"
                >
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-foreground">{cand.symbol}</span>
                    {cand.name && <span className="ml-1.5 truncate text-muted-foreground">{cand.name}</span>}
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{cand.sourceId}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Candlestick + Volume Canvas Area */}
      <div className="relative min-h-0 flex-1">
        <div ref={containerRef} className="h-full w-full" />

        {loading && preparedBars.length === 0 && (
          <div className="absolute inset-0 flex flex-col justify-end gap-2 bg-card/60 p-3" aria-hidden>
            <div className="flex items-end gap-1.5 h-2/3">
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
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-3 text-center">
            <span className="font-mono text-[11px] text-muted-foreground">{slot.symbol}</span>
            <span className="max-w-[240px] truncate text-[11px] text-muted-foreground/80">{error}</span>
          </div>
        )}
      </div>
    </div>
  )
}
