import { useEffect, useMemo, useRef, useState } from 'react'
import type { PayoffPoint } from '../../../lib/options-math'
import { formatAxisMoney, formatOptionPrice, formatSignedMoney } from './format'

interface Props {
  points: PayoffPoint[]
  spot: number
  breakevens: number[]
  currency?: string
  whatIfLabel: string
  expirationLabel: string
  spotLabel: string
  breakevenLabel: string
  daysForward: number
  ivShiftPct: number
}

interface Segment {
  positive: boolean
  pts: Array<{ x: number; y: number }>
}

const CHART_HEIGHT = 232
const PAD_LEFT = 56
const PAD_RIGHT = 18
const PAD_TOP = 24
const PAD_BOTTOM = 28

/**
 * Interactive SVG Options Payoff Diagram mirroring TradingView's Strategy Builder chart:
 * - Solid Expiration P&L split into profit (green) & loss (red) segments with shaded area fills
 * - Dashed T+0 / What-If theoretical Black-Scholes curve
 * - Current Spot vertical guide & Breakeven markers on the zero P&L baseline
 * - Pointer crosshair showing exact Underlying Price, Expiration P&L, and What-If P&L
 */
export function PayoffChart({
  points,
  spot,
  breakevens,
  currency = 'USD',
  whatIfLabel,
  expirationLabel,
  spotLabel,
  breakevenLabel,
  daysForward,
  ivShiftPct,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const next = Math.max(320, Math.round(el.clientWidth))
      setWidth((prev) => (prev === next ? prev : next))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const plot = useMemo(() => {
    if (points.length < 2) return null

    const plotW = Math.max(100, width - PAD_LEFT - PAD_RIGHT)
    const plotH = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM

    const minX = points[0]!.price
    const maxX = points[points.length - 1]!.price
    const xSpan = Math.max(1e-6, maxX - minX)

    let minY = 0
    let maxY = 0
    for (const pt of points) {
      if (pt.expirationPnl < minY) minY = pt.expirationPnl
      if (pt.expirationPnl > maxY) maxY = pt.expirationPnl
      if (pt.whatIfPnl < minY) minY = pt.whatIfPnl
      if (pt.whatIfPnl > maxY) maxY = pt.whatIfPnl
    }
    const rawSpan = Math.max(1e-3, maxY - minY)
    const padY = rawSpan * 0.14
    const yMin = minY - padY
    const yMax = maxY + padY
    const ySpan = Math.max(1e-3, yMax - yMin)

    const toX = (price: number) => PAD_LEFT + ((price - minX) / xSpan) * plotW
    const toY = (pnl: number) => PAD_TOP + ((yMax - pnl) / ySpan) * plotH
    const zeroY = toY(0)

    // Split Expiration P&L curve at exact zero-crossings for crisp green/red profit & loss fills.
    const segments: Segment[] = []
    let current: Segment | null = null
    for (let i = 0; i < points.length; i++) {
      const pt = points[i]!
      const x = toX(pt.price)
      const y = toY(pt.expirationPnl)
      const isPos = pt.expirationPnl >= 0

      if (!current) {
        current = { positive: isPos, pts: [{ x, y }] }
        segments.push(current)
        continue
      }

      const prevPt = points[i - 1]!
      const prevPos = prevPt.expirationPnl >= 0
      if (isPos === prevPos) {
        current.pts.push({ x, y })
      } else {
        const denom = pt.expirationPnl - prevPt.expirationPnl
        const ratio = Math.abs(denom) > 1e-9 ? -prevPt.expirationPnl / denom : 0.5
        const crossPrice = prevPt.price + ratio * (pt.price - prevPt.price)
        const crossX = toX(crossPrice)
        current.pts.push({ x: crossX, y: zeroY })
        current = { positive: isPos, pts: [{ x: crossX, y: zeroY }, { x, y }] }
        segments.push(current)
      }
    }

    const whatIfPath = points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${toX(pt.price).toFixed(1)},${toY(pt.whatIfPnl).toFixed(1)}`)
      .join(' ')

    const yTicks = [yMax - padY * 0.4, (yMax + 0) / 2, 0, (yMin + 0) / 2, yMin + padY * 0.4]
      .filter((v, idx, arr) => arr.findIndex((other) => Math.abs(other - v) < ySpan * 0.12) === idx)
      .sort((a, b) => b - a)

    const xTickCount = Math.min(6, Math.max(4, Math.floor(plotW / 95)))
    const xTicks: number[] = []
    for (let i = 0; i < xTickCount; i++) {
      xTicks.push(minX + (xSpan * i) / (xTickCount - 1))
    }

    const spotX = spot >= minX && spot <= maxX ? toX(spot) : null
    const visibleBreakevens = breakevens
      .filter((be) => be >= minX && be <= maxX)
      .map((be) => ({ price: be, x: toX(be) }))

    return {
      plotW,
      plotH,
      minX,
      maxX,
      zeroY,
      toX,
      toY,
      segments,
      whatIfPath,
      yTicks,
      xTicks,
      spotX,
      visibleBreakevens,
    }
  }, [points, width, spot, breakevens])

  if (!plot) return null

  const hovered = hoverIdx != null ? points[hoverIdx] ?? null : null
  const hoveredX = hovered ? plot.toX(hovered.price) : null
  const hoveredExpY = hovered ? plot.toY(hovered.expirationPnl) : null
  const hoveredWhatIfY = hovered ? plot.toY(hovered.whatIfPnl) : null
  const spotDeltaPct = hovered && spot > 0 ? ((hovered.price - spot) / spot) * 100 : 0

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const relX = e.clientX - rect.left
    if (relX < PAD_LEFT || relX > width - PAD_RIGHT) {
      setHoverIdx(null)
      return
    }
    const ratio = (relX - PAD_LEFT) / plot.plotW
    const idx = Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))))
    setHoverIdx(idx)
  }

  const whatIfSuffix =
    daysForward > 0 || ivShiftPct !== 0
      ? ` (${daysForward > 0 ? `+${daysForward}d` : 'T+0'}${ivShiftPct !== 0 ? `, IV ${ivShiftPct > 0 ? '+' : ''}${ivShiftPct}%` : ''})`
      : ' (T+0)'

  return (
    <div ref={containerRef} className="w-full select-none">
      {/* Legend + live hover readout bar */}
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
        <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 rounded-full bg-[var(--chart-positive)]" />
            {expirationLabel}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3.5 border-t-2 border-dashed border-[var(--primary)]" />
            {whatIfLabel}
            {whatIfSuffix}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full border border-foreground bg-background" />
            {breakevenLabel}
          </span>
        </div>

        {hovered && (
          <div
            data-testid="payoff-hover-readout"
            className="flex flex-wrap items-center gap-3 rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px]"
          >
            <span className="font-medium text-foreground">
              ${formatOptionPrice(hovered.price)}{' '}
              <span className="text-muted-foreground">
                ({spotDeltaPct >= 0 ? '+' : ''}{spotDeltaPct.toFixed(1)}%)
              </span>
            </span>
            <span className={hovered.expirationPnl >= 0 ? 'font-medium text-[var(--chart-positive)]' : 'font-medium text-[var(--chart-negative)]'}>
              Exp {formatSignedMoney(hovered.expirationPnl, currency)}
            </span>
            <span className="font-medium text-primary">
              Now {formatSignedMoney(hovered.whatIfPnl, currency)}
            </span>
          </div>
        )}
      </div>

      <svg
        role="img"
        aria-label="Options strategy payoff diagram"
        width={width}
        height={CHART_HEIGHT}
        viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
        className="block w-full overflow-visible rounded-lg border border-border/60 bg-background/60"
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHoverIdx(null)}
      >
        {/* Horizontal gridlines & Y ticks */}
        {plot.yTicks.map((val, idx) => {
          const y = plot.toY(val)
          const isZero = Math.abs(val) < 1e-6
          return (
            <g key={idx}>
              <line
                x1={PAD_LEFT}
                x2={width - PAD_RIGHT}
                y1={y}
                y2={y}
                stroke={isZero ? 'var(--border)' : 'var(--chart-grid)'}
                strokeWidth={isZero ? 1.25 : 1}
                strokeDasharray={isZero ? undefined : '2 3'}
              />
              <text
                x={PAD_LEFT - 7}
                y={y + 3.5}
                textAnchor="end"
                fontSize={10}
                fill={isZero ? 'var(--foreground)' : 'var(--chart-axis)'}
                fontWeight={isZero ? 600 : 400}
              >
                {formatAxisMoney(val)}
              </text>
            </g>
          )
        })}

        {/* X axis price ticks */}
        {plot.xTicks.map((price, idx) => {
          const x = plot.toX(price)
          return (
            <g key={idx}>
              <line
                x1={x}
                x2={x}
                y1={CHART_HEIGHT - PAD_BOTTOM}
                y2={CHART_HEIGHT - PAD_BOTTOM + 4}
                stroke="var(--border)"
                strokeWidth={1}
              />
              <text
                x={x}
                y={CHART_HEIGHT - 9}
                textAnchor="middle"
                fontSize={10}
                fill="var(--chart-axis)"
              >
                ${formatOptionPrice(price)}
              </text>
            </g>
          )
        })}

        {/* Profit / Loss area fills & Expiration P&L strokes */}
        {plot.segments.map((seg, idx) => {
          if (seg.pts.length < 2) return null
          const lineD = seg.pts
            .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
            .join(' ')
          const first = seg.pts[0]!
          const last = seg.pts[seg.pts.length - 1]!
          const areaD = `${lineD} L${last.x.toFixed(1)},${plot.zeroY.toFixed(1)} L${first.x.toFixed(1)},${plot.zeroY.toFixed(1)} Z`
          return (
            <g key={idx}>
              <path
                d={areaD}
                fill={seg.positive ? 'var(--chart-positive-muted)' : 'var(--chart-negative-muted)'}
                opacity={0.45}
              />
              <path
                d={lineD}
                fill="none"
                stroke={seg.positive ? 'var(--chart-positive)' : 'var(--chart-negative)'}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </g>
          )
        })}

        {/* What-If / T+0 Black-Scholes curve */}
        <path
          d={plot.whatIfPath}
          fill="none"
          stroke="var(--primary)"
          strokeWidth={1.75}
          strokeDasharray="5 3"
          strokeLinejoin="round"
        />

        {/* Current Spot vertical dashed line */}
        {plot.spotX !== null && (
          <g>
            <line
              x1={plot.spotX}
              x2={plot.spotX}
              y1={PAD_TOP}
              y2={CHART_HEIGHT - PAD_BOTTOM}
              stroke="var(--muted-foreground)"
              strokeWidth={1}
              strokeDasharray="3 3"
              opacity={0.85}
            />
            <text
              x={plot.spotX}
              y={PAD_TOP - 7}
              textAnchor="middle"
              fontSize={10}
              fontWeight={600}
              fill="var(--foreground)"
            >
              {spotLabel} ${formatOptionPrice(spot)}
            </text>
          </g>
        )}

        {/* Breakeven markers on zero line */}
        {plot.visibleBreakevens.map((be, idx) => (
          <g key={idx}>
            <circle
              cx={be.x}
              cy={plot.zeroY}
              r={3.5}
              fill="var(--background)"
              stroke="var(--foreground)"
              strokeWidth={1.5}
            />
          </g>
        ))}

        {/* Interactive hover crosshair */}
        {hoveredX !== null && hoveredExpY !== null && hoveredWhatIfY !== null && (
          <g pointerEvents="none">
            <line
              x1={hoveredX}
              x2={hoveredX}
              y1={PAD_TOP}
              y2={CHART_HEIGHT - PAD_BOTTOM}
              stroke="var(--foreground)"
              strokeWidth={1}
              strokeDasharray="2 2"
              opacity={0.45}
            />
            <circle
              cx={hoveredX}
              cy={hoveredExpY}
              r={4}
              fill={hovered!.expirationPnl >= 0 ? 'var(--chart-positive)' : 'var(--chart-negative)'}
              stroke="var(--background)"
              strokeWidth={1.5}
            />
            <circle
              cx={hoveredX}
              cy={hoveredWhatIfY}
              r={3.5}
              fill="var(--primary)"
              stroke="var(--background)"
              strokeWidth={1.5}
            />
          </g>
        )}
      </svg>
    </div>
  )
}
