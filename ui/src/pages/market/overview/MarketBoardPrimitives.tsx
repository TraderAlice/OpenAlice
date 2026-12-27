import { type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ArrowUpRight, Flame, Search, Star, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AssetClass } from '../../../api/market'
import { useWatchlist } from '../../../tabs/watchlist-store'
import { formatBoardPct, formatBoardPrice, formatRvol } from './useMarketBoardsData'

export type BoardSortField = 'changePct' | 'dollarVolume' | 'relativeVolume' | 'price' | 'symbol'
export type BoardSortDir = 'asc' | 'desc'

export function WatchlistStarButton({
  assetClass,
  symbol,
  size = 'sm',
  className = '',
}: {
  assetClass: AssetClass
  symbol: string
  size?: 'xs' | 'sm'
  className?: string
}) {
  const { t } = useTranslation()
  const pinned = useWatchlist((s) =>
    s.entries.some(
      (e) => e.assetClass === assetClass && e.symbol.toLowerCase() === symbol.toLowerCase(),
    ),
  )
  const add = useWatchlist((s) => s.add)
  const remove = useWatchlist((s) => s.remove)

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    if (pinned) {
      remove(assetClass, symbol)
    } else {
      add(assetClass, symbol)
    }
  }

  const dim = size === 'xs' ? 'size-5' : 'size-6'
  const iconDim = size === 'xs' ? 'size-3' : 'size-3.5'
  const label = pinned
    ? t('market.overviewBoards.removeWatchlistAria', { symbol })
    : t('market.overviewBoards.addWatchlistAria', { symbol })

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={pinned}
      aria-label={label}
      title={label}
      className={`oa-icon-action inline-flex ${dim} shrink-0 items-center justify-center rounded transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${className}`}
    >
      <Star
        className={`${iconDim} transition-colors ${
          pinned
            ? 'fill-warning text-warning'
            : 'text-muted-foreground/45 hover:text-foreground'
        }`}
        aria-hidden
      />
    </button>
  )
}

export function AssetTagBadge({
  tag,
  className = '',
}: {
  tag: string
  className?: string
}) {
  const upper = tag.toUpperCase()
  let tone = 'border-border/70 bg-secondary/70 text-muted-foreground'
  if (upper === 'CN-A') {
    tone = 'border-primary/25 bg-primary/10 text-primary'
  } else if (upper === 'CRYPTO') {
    tone = 'border-warning/30 bg-warning/12 text-warning'
  } else if (upper === 'FX') {
    tone = 'border-success/25 bg-success/12 text-success'
  } else if (upper === 'CMDTY') {
    tone = 'border-ai-action/25 bg-ai-action/12 text-ai-action'
  } else if (upper === 'SECTOR') {
    tone = 'border-info/25 bg-info/12 text-info'
  }

  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1 py-px font-mono text-[9px] leading-[13px] font-semibold uppercase tracking-tight ${tone} ${className}`}
    >
      {tag}
    </span>
  )
}

export function PctChangePill({
  pct,
  size = 'sm',
  className = '',
}: {
  pct: number | null | undefined
  size?: 'xs' | 'sm' | 'md'
  className?: string
}) {
  const valid = pct != null && Number.isFinite(pct)
  const tone = !valid || pct === 0
    ? 'border-border/60 bg-muted/60 text-muted-foreground'
    : pct > 0
      ? 'border-success/25 bg-success/14 text-success'
      : 'border-destructive/25 bg-destructive/14 text-destructive'

  const sizing = size === 'xs'
    ? 'min-w-[54px] px-1.5 py-0.5 text-[10.5px] leading-[14px]'
    : size === 'md'
      ? 'min-w-[74px] px-2.5 py-1 text-[12px] leading-[16px]'
      : 'min-w-[66px] px-2 py-0.5 text-[11.5px] leading-[16px]'

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-end whitespace-nowrap rounded-md border font-mono font-semibold tabular-nums ${sizing} ${tone} ${className}`}
    >
      {formatBoardPct(pct)}
    </span>
  )
}

export function RvolBadge({
  value,
  className = '',
}: {
  value: number | null | undefined
  className?: string
}) {
  const { t } = useTranslation()
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return <span className={`font-mono text-[11.5px] tabular-nums text-muted-foreground/60 ${className}`}>—</span>
  }

  if (value >= 2.0) {
    return (
      <span
        title={t('market.overviewBoards.unusualRvolTitle')}
        className={`inline-flex items-center gap-0.5 rounded border border-warning/35 bg-warning/14 px-1.5 py-0.5 font-mono text-[11px] leading-[14px] font-semibold tabular-nums text-warning ${className}`}
      >
        <Flame className="size-2.5 shrink-0" aria-hidden />
        {formatRvol(value)}
      </span>
    )
  }

  return (
    <span
      className={`font-mono text-[11.5px] tabular-nums ${
        value >= 1.4 ? 'font-medium text-foreground' : 'text-muted-foreground'
      } ${className}`}
    >
      {formatRvol(value)}
    </span>
  )
}

export function DayRangeBar({
  low,
  high,
  price,
}: {
  low?: number | null
  high?: number | null
  price?: number | null
}) {
  const { t } = useTranslation()
  if (
    low == null
    || high == null
    || price == null
    || !Number.isFinite(low)
    || !Number.isFinite(high)
    || !Number.isFinite(price)
    || high <= low
  ) {
    return <span className="font-mono text-[11px] text-muted-foreground/50">—</span>
  }

  const ratio = Math.max(0, Math.min(1, (price - low) / (high - low)))
  const pctPos = `${Math.round(ratio * 100)}%`

  return (
    <div
      className="flex min-w-[112px] flex-col gap-0.5"
      title={t('market.overviewBoards.dayRangeTitle', {
        low: formatBoardPrice(low),
        high: formatBoardPrice(high),
      })}
    >
      <div className="flex items-center justify-between gap-2 font-mono text-[9.5px] leading-3 tabular-nums text-muted-foreground">
        <span>{formatBoardPrice(low)}</span>
        <span>{formatBoardPrice(high)}</span>
      </div>
      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary/45"
          style={{ width: pctPos }}
        />
        <span
          className="absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-1 ring-background"
          style={{ left: pctPos }}
        />
      </div>
    </div>
  )
}

export function SortableTh({
  field,
  activeField,
  direction,
  onSort,
  align = 'right',
  children,
  className = '',
}: {
  field: BoardSortField
  activeField: BoardSortField | null
  direction: BoardSortDir
  onSort: (field: BoardSortField) => void
  align?: 'left' | 'right'
  children: ReactNode
  className?: string
}) {
  const isActive = activeField === field
  const ariaSort = isActive ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'

  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className={`px-2.5 py-2 text-[11px] font-medium text-muted-foreground select-none ${
        align === 'right' ? 'text-right' : 'text-left'
      } ${className}`}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
          isActive ? 'font-semibold text-foreground' : ''
        } ${align === 'right' ? 'ml-auto flex-row-reverse' : ''}`}
      >
        <span>{children}</span>
        {isActive ? (
          direction === 'asc' ? (
            <ArrowUp className="size-3 shrink-0 text-primary" aria-hidden />
          ) : (
            <ArrowDown className="size-3 shrink-0 text-primary" aria-hidden />
          )
        ) : (
          <ArrowUpDown className="size-3 shrink-0 opacity-40" aria-hidden />
        )}
      </button>
    </th>
  )
}

export function BoardInlineSearch({
  value,
  onChange,
  onDirectJump,
  placeholder,
}: {
  value: string
  onChange: (next: string) => void
  onDirectJump?: (symbol: string) => void
  placeholder?: string
}) {
  const { t } = useTranslation()
  const resolvedPlaceholder = placeholder ?? t('market.overviewBoards.filterPlaceholder')
  const trimmed = value.trim()
  const looksLikeTicker = /^[A-Za-z0-9.=^-]{1,14}$/.test(trimmed)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && value) {
      e.preventDefault()
      onChange('')
    } else if (e.key === 'Enter' && looksLikeTicker && onDirectJump) {
      e.preventDefault()
      onDirectJump(trimmed.toUpperCase())
    }
  }

  return (
    <div className="flex items-center gap-1.5">
      <div className="relative flex items-center">
        <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground/70" aria-hidden />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={resolvedPlaceholder}
          aria-label={resolvedPlaceholder}
          className="oa-field-control h-7 w-44 rounded-md border border-border bg-background pl-8 pr-7 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none sm:w-52"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label={t('market.overviewBoards.clearFilterAria')}
            className="absolute right-1.5 inline-flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3" aria-hidden />
          </button>
        )}
      </div>
      {looksLikeTicker && onDirectJump && (
        <button
          type="button"
          onClick={() => onDirectJump(trimmed.toUpperCase())}
          title={t('market.overviewBoards.jumpToKlineTitle', { symbol: trimmed.toUpperCase() })}
          className="oa-pressable inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 font-mono text-[11px] font-semibold text-primary hover:bg-primary/15"
        >
          <span>{trimmed.toUpperCase()}</span>
          <ArrowUpRight className="size-3" aria-hidden />
        </button>
      )}
    </div>
  )
}
