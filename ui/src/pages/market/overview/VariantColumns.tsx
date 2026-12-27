import { useMemo, useState } from 'react'
import { Compass, RefreshCw, Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Skeleton } from '../../../components/StateViews'
import { useWorkspace } from '../../../tabs/store'
import {
  AssetTagBadge,
  BoardInlineSearch,
  PctChangePill,
  RvolBadge,
  WatchlistStarButton,
} from './MarketBoardPrimitives'
import {
  formatBoardPct,
  formatBoardPrice,
  formatCompactDollarVol,
  useMarketBoardsData,
  type UnifiedBoardRow,
} from './useMarketBoardsData'

type VolumeColumnSource = 'us_active' | 'crypto' | 'cn_ashares' | 'watchlist'

const CORE_TAPE_SYMBOLS = ['SPY', 'QQQ', 'BTC-USD', 'ETH-USD', 'GC=F', 'EURUSD'] as const

/**
 * Variant B (`columns`) — `B · 多榜同屏` (Zero-Tab-Switch 3-Column Live Ranker).
 * Top cross-asset & Watchlist ticker tape + 3 side-by-side ranked leaderboards
 * (Top Gainers | Top Losers | Unusual Volume) + bottom 11 GICS Sectors Strength Strip.
 */
export default function VariantColumns() {
  const { t } = useTranslation()
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const boards = useMarketBoardsData()
  const {
    loading,
    refreshing,
    active,
    gainers,
    losers,
    crypto,
    macroFx,
    cnAshares,
    watchlistRows,
    sectors,
    eastmoneyEnabled,
    refresh,
    openRowDetail,
  } = boards

  const [volumeSource, setVolumeSource] = useState<VolumeColumnSource>('us_active')
  const [filterQuery, setFilterQuery] = useState('')

  const effectiveVolumeSource: VolumeColumnSource =
    volumeSource === 'cn_ashares' && !eastmoneyEnabled ? 'us_active' : volumeSource

  // Build top slim Cross-Asset & Watchlist Ticker Tape (pinned Watchlist first + flagship benchmarks)
  const tickerTapeItems = useMemo(() => {
    const bySym = new Map<string, UnifiedBoardRow>()
    for (const r of [...macroFx, ...crypto, ...active, ...gainers, ...losers, ...cnAshares]) {
      const upper = r.symbol.toUpperCase()
      if (!bySym.has(upper)) bySym.set(upper, r)
    }

    const out: Array<{ row: UnifiedBoardRow; pinned: boolean }> = []
    const seen = new Set<string>()

    for (const w of watchlistRows) {
      const upper = w.symbol.toUpperCase()
      if (seen.has(upper)) continue
      seen.add(upper)
      out.push({ row: w, pinned: true })
    }

    for (const sym of CORE_TAPE_SYMBOLS) {
      if (seen.has(sym)) continue
      const row = bySym.get(sym)
      if (!row) continue
      seen.add(sym)
      out.push({ row, pinned: false })
    }

    return out
  }, [watchlistRows, macroFx, crypto, active, gainers, losers, cnAshares])

  const matchQuery = (r: UnifiedBoardRow) => {
    const q = filterQuery.trim().toLowerCase()
    if (!q) return true
    return (
      r.symbol.toLowerCase().includes(q)
      || r.name.toLowerCase().includes(q)
      || r.tag.toLowerCase().includes(q)
    )
  }

  const rankedGainers = useMemo(() => {
    return [...gainers]
      .filter(matchQuery)
      .sort((a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity))
  }, [gainers, filterQuery])

  const rankedLosers = useMemo(() => {
    return [...losers]
      .filter(matchQuery)
      .sort((a, b) => (a.changePct ?? Infinity) - (b.changePct ?? Infinity))
  }, [losers, filterQuery])

  const rankedVolume = useMemo(() => {
    const raw =
      effectiveVolumeSource === 'crypto'
        ? crypto
        : effectiveVolumeSource === 'cn_ashares'
          ? cnAshares
          : effectiveVolumeSource === 'watchlist'
            ? watchlistRows
            : active

    return [...raw]
      .filter(matchQuery)
      .sort((a, b) => {
        const dvDiff = (b.dollarVolume ?? -1) - (a.dollarVolume ?? -1)
        if (dvDiff !== 0) return dvDiff
        return (b.relativeVolume ?? -1) - (a.relativeVolume ?? -1)
      })
  }, [effectiveVolumeSource, active, crypto, cnAshares, watchlistRows, filterQuery])

  const sortedSectors = useMemo(() => {
    return [...sectors].sort(
      (a, b) => (b.returns?.['1D'] ?? -Infinity) - (a.returns?.['1D'] ?? -Infinity),
    )
  }, [sectors])

  const maxGainAbs = useMemo(() => {
    let max = 5
    for (const r of rankedGainers) {
      if (r.changePct != null && Math.abs(r.changePct) > max) max = Math.abs(r.changePct)
    }
    return max
  }, [rankedGainers])

  const maxLossAbs = useMemo(() => {
    let max = 5
    for (const r of rankedLosers) {
      if (r.changePct != null && Math.abs(r.changePct) > max) max = Math.abs(r.changePct)
    }
    return max
  }, [rankedLosers])

  const maxDollarVol = useMemo(() => {
    let max = 1
    for (const r of rankedVolume) {
      if (r.dollarVolume != null && r.dollarVolume > max) max = r.dollarVolume
    }
    return max
  }, [rankedVolume])

  const handleDirectJump = (rawSymbol: string) => {
    const upper = rawSymbol.trim().toUpperCase()
    if (!upper) return
    const existing = [
      ...watchlistRows,
      ...active,
      ...gainers,
      ...losers,
      ...crypto,
      ...macroFx,
      ...cnAshares,
    ].find((r) => r.symbol.toUpperCase() === upper)
    if (existing) {
      openRowDetail(existing)
      return
    }
    if (/^\d{6}\.SZ$/.test(upper) && eastmoneyEnabled) {
      openRowDetail({ assetClass: 'equity', symbol: upper, barId: `eastmoney|0.${upper.slice(0, 6)}` })
      return
    }
    if (/^\d{6}\.(SH|SS)$/.test(upper) && eastmoneyEnabled) {
      openRowDetail({ assetClass: 'equity', symbol: upper, barId: `eastmoney|1.${upper.slice(0, 6)}` })
      return
    }
    openRowDetail({ assetClass: 'equity', symbol: upper })
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-testid="market-variant-columns"
    >
      {/* Top Slim Cross-Asset & Watchlist Ticker Tape */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-secondary/25 px-3 py-1.5">
        <div
          aria-label={t('market.overviewBoards.tickerTapeAria')}
          className="scrollbar-hide flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto whitespace-nowrap"
        >
          {tickerTapeItems.length === 0 && loading ? (
            Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-6 w-28 shrink-0 rounded-md" />
            ))
          ) : (
            tickerTapeItems.map(({ row, pinned }) => {
              const pct = row.changePct
              const pctTone =
                pct != null && pct > 0
                  ? 'text-success'
                  : pct != null && pct < 0
                    ? 'text-destructive'
                    : 'text-muted-foreground'
              return (
                <button
                  key={`${row.key}-${pinned ? 'pin' : 'core'}`}
                  type="button"
                  onClick={() => openRowDetail(row)}
                  title={t('market.overviewBoards.clickForKlineTitle', {
                    symbol: row.symbol,
                    name: row.name,
                  })}
                  className="oa-pressable inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border/70 bg-card/90 px-2 py-1 text-[11.5px] transition-colors hover:border-primary/40 hover:bg-muted/60"
                >
                  {pinned && <Star className="size-3 shrink-0 fill-warning text-warning" aria-hidden />}
                  <span className="font-mono font-semibold text-foreground">{row.symbol}</span>
                  <span className="font-mono tabular-nums text-foreground/85">
                    {formatBoardPrice(row.price)}
                  </span>
                  <span className={`font-mono font-semibold tabular-nums ${pctTone}`}>
                    {formatBoardPct(pct)}
                  </span>
                </button>
              )
            })
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="hidden md:block">
            <BoardInlineSearch
              value={filterQuery}
              onChange={setFilterQuery}
              onDirectJump={handleDirectJump}
              placeholder={t('market.overviewBoards.filterAllListsPlaceholder')}
            />
          </div>
          <button
            type="button"
            onClick={refresh}
            aria-label={t('market.overviewBoards.refreshAria')}
            title={t('market.overviewBoards.refreshAria')}
            className="oa-icon-action inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin text-primary' : ''}`} aria-hidden />
          </button>
        </div>
      </div>

      {/* Main Viewport: 3 Side-by-Side Full-Height Ranked Columns */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2.5 overflow-y-auto p-3 [overscroll-behavior:contain] lg:grid-cols-3 lg:overflow-hidden">
        {/* Column 1: Top Gainers */}
        <RankerColumnShell
          title={t('market.overviewBoards.colGainersTitle')}
          accentClass="bg-success"
          rightSlot={
            <span className="font-mono text-[10.5px] font-medium text-success">
              1D +%
            </span>
          }
        >
          <RankerList
            rows={rankedGainers}
            loading={loading}
            emptyText={
              filterQuery.trim()
                ? t('market.overviewBoards.emptyFilterMatches', { query: filterQuery.trim() })
                : t('market.overviewBoards.emptyQuotes')
            }
            tone="gain"
            maxMetric={maxGainAbs}
            onOpenRow={openRowDetail}
          />
        </RankerColumnShell>

        {/* Column 2: Top Losers */}
        <RankerColumnShell
          title={t('market.overviewBoards.colLosersTitle')}
          accentClass="bg-destructive"
          rightSlot={
            <span className="font-mono text-[10.5px] font-medium text-destructive">
              1D -%
            </span>
          }
        >
          <RankerList
            rows={rankedLosers}
            loading={loading}
            emptyText={
              filterQuery.trim()
                ? t('market.overviewBoards.emptyFilterMatches', { query: filterQuery.trim() })
                : t('market.overviewBoards.emptyQuotes')
            }
            tone="loss"
            maxMetric={maxLossAbs}
            onOpenRow={openRowDetail}
          />
        </RankerColumnShell>

        {/* Column 3: Unusual Volume / Active Leaders */}
        <RankerColumnShell
          title={t('market.overviewBoards.colVolumeTitle')}
          accentClass="bg-warning"
          rightSlot={
            <div
              role="group"
              aria-label={t('market.overviewBoards.colVolumeTitle')}
              className="flex items-center gap-0.5 rounded-md border border-border/70 bg-background/80 p-0.5"
            >
              {(
                [
                  { id: 'us_active', label: t('market.overviewBoards.sourceUs') },
                  { id: 'crypto', label: t('market.overviewBoards.sourceCrypto') },
                  ...(eastmoneyEnabled ? [{ id: 'cn_ashares' as const, label: t('market.overviewBoards.tabCnAsharesShort').replace(/^🇨🇳\s*/, '') }] : []),
                  { id: 'watchlist', label: '★' },
                ] as const
              ).map((opt) => {
                const activeOpt = effectiveVolumeSource === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={activeOpt}
                    onClick={() => setVolumeSource(opt.id)}
                    className={`rounded px-1.5 py-0.5 text-[10.5px] leading-3.5 font-medium transition-colors ${
                      activeOpt
                        ? 'bg-foreground text-background'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          }
        >
          <RankerList
            rows={rankedVolume}
            loading={loading}
            emptyText={
              effectiveVolumeSource === 'watchlist'
                ? t('market.overviewBoards.emptyWatchlistVolume')
                : filterQuery.trim()
                  ? t('market.overviewBoards.emptyFilterMatches', { query: filterQuery.trim() })
                  : t('market.overviewBoards.emptyQuotes')
            }
            tone="volume"
            maxMetric={maxDollarVol}
            onOpenRow={openRowDetail}
          />
        </RankerColumnShell>
      </div>

      {/* Bottom Compact 11 GICS Sectors Strength Strip */}
      <div className="flex shrink-0 items-center gap-2 border-t border-border/80 bg-secondary/20 px-3 py-1.5">
        <button
          type="button"
          onClick={() => openOrFocus({ kind: 'market-rotation', params: {} })}
          title={t('market.overviewBoards.fullRotationLink')}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold text-foreground transition-colors hover:bg-muted hover:text-primary"
        >
          <Compass className="size-3.5 text-primary" aria-hidden />
          <span>{t('market.overviewBoards.sectorsStripBtn')}</span>
        </button>

        <div
          aria-label={t('market.overviewBoards.sectorsStripBtn')}
          className="scrollbar-hide flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto whitespace-nowrap"
        >
          {sortedSectors.length === 0 ? (
            <span className="text-[11px] text-muted-foreground">
              {loading
                ? t('market.overviewBoards.loadingSectors')
                : t('market.overviewBoards.emptySectors')}
            </span>
          ) : (
            sortedSectors.map((sec) => {
              const pct = sec.returns?.['1D'] != null ? sec.returns['1D'] * 100 : null
              const tone =
                pct != null && pct > 0
                  ? 'border-success/25 bg-success/10 text-success hover:bg-success/18'
                  : pct != null && pct < 0
                    ? 'border-destructive/25 bg-destructive/10 text-destructive hover:bg-destructive/18'
                    : 'border-border/70 bg-muted/50 text-muted-foreground hover:bg-muted'
              return (
                <button
                  key={sec.symbol}
                  type="button"
                  onClick={() =>
                    openRowDetail({
                      assetClass: 'equity',
                      symbol: sec.symbol,
                      barId: `yfinance|${sec.symbol}`,
                    })
                  }
                  title={t('market.overviewBoards.clickForKlineTitle', {
                    symbol: sec.symbol,
                    name: sec.sector,
                  })}
                  className={`oa-pressable inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums transition-colors ${tone}`}
                >
                  <span>{sec.symbol}</span>
                  <span>{formatBoardPct(pct)}</span>
                </button>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}

function RankerColumnShell({
  title,
  accentClass,
  rightSlot,
  children,
}: {
  title: string
  accentClass: string
  rightSlot?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="oa-data-surface flex min-h-[300px] min-w-0 flex-col overflow-hidden rounded-xl border lg:min-h-0">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-secondary/25 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`size-2 shrink-0 rounded-full ${accentClass}`} aria-hidden />
          <h2 className="truncate text-[12.5px] font-semibold text-foreground">{title}</h2>
        </div>
        {rightSlot}
      </div>
      {children}
    </section>
  )
}

function RankerList({
  rows,
  loading,
  emptyText,
  tone,
  maxMetric,
  onOpenRow,
}: {
  rows: UnifiedBoardRow[]
  loading: boolean
  emptyText: string
  tone: 'gain' | 'loss' | 'volume'
  maxMetric: number
  onOpenRow: (row: UnifiedBoardRow) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-border/40 bg-muted/20 px-2.5 py-1 text-[10.5px] font-medium text-muted-foreground">
        <span>{t('market.overviewBoards.colRankInstrument')}</span>
        <span>
          {tone === 'volume'
            ? t('market.overviewBoards.colPriceAndVol')
            : t('market.overviewBoards.colLastAndChange')}
        </span>
      </div>

      <div className="min-h-0 flex-1 divide-y divide-border/40 overflow-y-auto [overscroll-behavior:contain] [scrollbar-gutter:stable]">
        {loading && rows.length === 0 ? (
          Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="px-3 py-2">
              <Skeleton className="h-6 w-full rounded" />
            </div>
          ))
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center text-[12px] text-muted-foreground">
            {emptyText}
          </div>
        ) : (
          rows.map((row, index) => {
            const rawIntensity =
              tone === 'volume'
                ? (row.dollarVolume ?? 0) / Math.max(1, maxMetric)
                : Math.abs(row.changePct ?? 0) / Math.max(1, maxMetric)
            const clampedPct = Math.round(Math.max(6, Math.min(100, rawIntensity * 100)))
            const barClass =
              tone === 'gain'
                ? 'bg-success/[0.08]'
                : tone === 'loss'
                  ? 'bg-destructive/[0.08]'
                  : 'bg-warning/[0.08]'

            return (
              <div
                key={`${row.key}-${row.barId ?? ''}`}
                className="group relative flex min-w-0 items-center gap-1.5 px-2 py-1.5 transition-colors hover:bg-muted/45"
              >
                {/* Background intensity bar proportional to % move or $Vol */}
                <div
                  aria-hidden
                  className={`pointer-events-none absolute inset-y-0 right-0 transition-[width] ${barClass}`}
                  style={{ width: `${clampedPct}%` }}
                />

                <span className="relative z-10 w-4 shrink-0 text-right font-mono text-[10.5px] tabular-nums text-muted-foreground/70">
                  {index + 1}
                </span>

                <WatchlistStarButton
                  assetClass={row.assetClass}
                  symbol={row.symbol}
                  size="xs"
                  className="relative z-10"
                />

                <button
                  type="button"
                  onClick={() => onOpenRow(row)}
                  className="relative z-10 flex min-w-0 flex-1 items-center justify-between gap-2 rounded py-0.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <div className="flex min-w-0 flex-col">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-mono text-[12.5px] font-semibold text-foreground group-hover:text-primary">
                        {row.symbol}
                      </span>
                      {row.tag !== 'US' && <AssetTagBadge tag={row.tag} />}
                    </div>
                    <span className="truncate text-[11px] leading-3.5 text-muted-foreground">
                      {row.name}
                    </span>
                  </div>

                  {tone === 'volume' ? (
                    <div className="flex shrink-0 items-center gap-2 text-right">
                      <div className="flex flex-col items-end">
                        <span className="font-mono text-[12px] font-semibold tabular-nums text-foreground">
                          {formatCompactDollarVol(row.dollarVolume)}
                        </span>
                        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                          {formatBoardPrice(row.price)}{' '}
                          <span
                            className={
                              row.changePct != null && row.changePct > 0
                                ? 'text-success'
                                : row.changePct != null && row.changePct < 0
                                  ? 'text-destructive'
                                  : ''
                            }
                          >
                            {formatBoardPct(row.changePct)}
                          </span>
                        </span>
                      </div>
                      <RvolBadge value={row.relativeVolume} />
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-2 text-right">
                      <div className="flex flex-col items-end">
                        <span className="font-mono text-[12px] font-medium tabular-nums text-foreground">
                          {formatBoardPrice(row.price)}
                        </span>
                        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                          {formatCompactDollarVol(row.dollarVolume)}
                        </span>
                      </div>
                      <PctChangePill pct={row.changePct} size="xs" />
                    </div>
                  )}
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
