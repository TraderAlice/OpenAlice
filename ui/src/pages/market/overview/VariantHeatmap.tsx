import { useMemo, useState, type CSSProperties } from 'react'
import { ArrowUpRight, ExternalLink, RefreshCw, Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AssetClass, SectorRotationRow } from '../../../api/market'
import { useWorkspace } from '../../../tabs/store'
import { useWatchlist } from '../../../tabs/watchlist-store'
import {
  formatBoardPct,
  formatBoardPrice,
  formatCompactDollarVol,
  formatRvol,
  useMarketBoardsData,
  type UnifiedBoardRow,
} from './useMarketBoardsData'

type HeatmapLens = 'sectors' | 'movers' | 'cross_asset'
type QuickRailTab = 'watchlist' | 'gainers' | 'losers' | 'rvol'

const SECTOR_LABEL_KEYS = {
  XLK: 'market.overviewBoards.sectorXLK',
  XLF: 'market.overviewBoards.sectorXLF',
  XLV: 'market.overviewBoards.sectorXLV',
  XLY: 'market.overviewBoards.sectorXLY',
  XLC: 'market.overviewBoards.sectorXLC',
  XLI: 'market.overviewBoards.sectorXLI',
  XLP: 'market.overviewBoards.sectorXLP',
  XLE: 'market.overviewBoards.sectorXLE',
  XLU: 'market.overviewBoards.sectorXLU',
  XLRE: 'market.overviewBoards.sectorXLRE',
  XLB: 'market.overviewBoards.sectorXLB',
} as const

/**
 * Semantic emerald/crimson surface tint proportional to `changePct` (`clamp(-maxAbs, +maxAbs)`).
 * Uses `color-mix` against `--card` and `--border` so foreground text maintains high contrast
 * in both dark and light appearances across all OpenAlice palettes.
 */
function buildHeatTileStyle(changePct: number | null | undefined, maxAbs = 5): CSSProperties {
  if (changePct == null || !Number.isFinite(changePct) || Math.abs(changePct) < 0.03) {
    return {
      backgroundColor: 'var(--secondary)',
      borderColor: 'var(--border)',
    }
  }
  const clamped = Math.max(-maxAbs, Math.min(maxAbs, changePct))
  const ratio = Math.abs(clamped) / maxAbs
  const toneVar = clamped > 0 ? 'var(--success)' : 'var(--destructive)'
  const bgMix = (10 + ratio * 28).toFixed(1)
  const borderMix = (24 + ratio * 40).toFixed(1)
  return {
    backgroundColor: `color-mix(in srgb, ${toneVar} ${bgMix}%, var(--card))`,
    borderColor: `color-mix(in srgb, ${toneVar} ${borderMix}%, var(--border))`,
  }
}

function pctToneBadgeClass(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct) || pct === 0) {
    return 'bg-background/75 text-muted-foreground'
  }
  return pct > 0
    ? 'bg-background/80 text-success'
    : 'bg-background/80 text-destructive'
}

/**
 * Bento span class for 11 GICS sectors in a 6×4 = 24-cell dense matrix:
 * 3 × (2×2) + 4 × (2×1) + 4 × (1×1) = 12 + 8 + 4 = 24 cells (zero holes).
 */
function sectorBentoSpan(rank: number, total: number): {
  gridClass: string
  tier: 'lg' | 'md' | 'sm'
} {
  if (total === 11) {
    if (rank < 3) return { gridClass: 'sm:col-span-2 md:col-span-2 md:row-span-2', tier: 'lg' }
    if (rank < 7) return { gridClass: 'sm:col-span-2 md:col-span-2 md:row-span-1', tier: 'md' }
    return { gridClass: 'col-span-1 md:col-span-1 md:row-span-1', tier: 'sm' }
  }
  if (rank < 2) return { gridClass: 'sm:col-span-2 md:col-span-2 md:row-span-2', tier: 'lg' }
  if (rank < 6) return { gridClass: 'sm:col-span-2 md:col-span-2 md:row-span-1', tier: 'md' }
  return { gridClass: 'col-span-1', tier: 'sm' }
}

/**
 * Bento span class for 18 hot movers in a 6×4 = 24-cell dense matrix:
 * 1 × (2×2) + 3 × (2×1) + 14 × (1×1) = 4 + 6 + 14 = 24 cells (zero holes).
 */
function moverBentoSpan(rank: number, total: number): {
  gridClass: string
  tier: 'lg' | 'md' | 'sm'
} {
  if (total >= 16) {
    if (rank === 0) return { gridClass: 'sm:col-span-2 md:col-span-2 md:row-span-2', tier: 'lg' }
    if (rank <= 3) return { gridClass: 'sm:col-span-2 md:col-span-2 md:row-span-1', tier: 'md' }
    return { gridClass: 'col-span-1 md:col-span-1 md:row-span-1', tier: 'sm' }
  }
  if (total >= 10) {
    if (rank < 2) return { gridClass: 'sm:col-span-2 md:col-span-2 md:row-span-1', tier: 'md' }
  }
  return { gridClass: 'col-span-1', tier: 'sm' }
}

function WatchlistStarToggle({
  assetClass,
  symbol,
}: {
  assetClass: AssetClass
  symbol: string
}) {
  const { t } = useTranslation()
  const entries = useWatchlist((s) => s.entries)
  const add = useWatchlist((s) => s.add)
  const remove = useWatchlist((s) => s.remove)

  const pinned = useMemo(() => {
    const target = `${assetClass}:${symbol.toLowerCase()}`
    return entries.some((e) => `${e.assetClass}:${e.symbol.toLowerCase()}` === target)
  }, [entries, assetClass, symbol])

  return (
    <button
      type="button"
      aria-label={
        pinned
          ? t('market.overviewBoards.removeWatchlistAria', { symbol })
          : t('market.overviewBoards.addWatchlistAria', { symbol })
      }
      aria-pressed={pinned}
      onClick={() => {
        if (pinned) remove(assetClass, symbol)
        else add(assetClass, symbol)
      }}
      className={`inline-flex size-6 shrink-0 items-center justify-center rounded transition-colors hover:bg-accent focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)] ${
        pinned ? 'text-warning' : 'text-muted-foreground/55 hover:text-foreground'
      }`}
    >
      <Star className={`size-3.5 ${pinned ? 'fill-warning' : ''}`} aria-hidden />
    </button>
  )
}

function SectorHeatTile({
  sector,
  rank,
  total,
  onSelect,
}: {
  sector: SectorRotationRow
  rank: number
  total: number
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const pct1d = sector.returns['1D'] != null ? sector.returns['1D'] * 100 : null
  const rel1d = sector.rel_strength['1D'] != null ? sector.rel_strength['1D'] * 100 : null
  const dvSharePct = sector.dv_share != null ? sector.dv_share * 100 : null
  const { gridClass, tier } = sectorBentoSpan(rank, total)
  const sectorKey = SECTOR_LABEL_KEYS[sector.symbol.toUpperCase() as keyof typeof SECTOR_LABEL_KEYS]
  const sectorLabel = sectorKey ? t(sectorKey) : sector.sector

  return (
    <button
      type="button"
      onClick={onSelect}
      style={buildHeatTileStyle(pct1d, 5)}
      className={`group relative flex min-h-[104px] min-w-0 flex-col justify-between overflow-hidden rounded-lg border p-2.5 text-left transition-all hover:brightness-[1.03] focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)] ${gridClass}`}
    >
      <div className="flex min-w-0 items-start justify-between gap-1.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-[13px] font-bold tracking-tight text-foreground">
              {sector.symbol}
            </span>
            {dvSharePct != null && tier !== 'sm' && (
              <span className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                DV {dvSharePct.toFixed(1)}%
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[11px] font-medium text-foreground/85">
            {sectorLabel}
          </div>
        </div>

        <ExternalLink
          className="size-3 shrink-0 text-foreground/45 opacity-0 transition-opacity group-hover:opacity-100"
          aria-hidden
        />
      </div>

      <div className="my-1.5 flex items-baseline gap-2">
        <span
          className={`inline-flex items-center rounded-md px-1.5 py-0.5 font-mono font-bold tabular-nums shadow-2xs ${
            tier === 'lg' ? 'text-[20px] leading-tight' : tier === 'md' ? 'text-[15px]' : 'text-[13px]'
          } ${pctToneBadgeClass(pct1d)}`}
        >
          {formatBoardPct(pct1d)}
        </span>
        {tier === 'lg' && rel1d != null && (
          <span className="font-mono text-[11px] tabular-nums text-foreground/80">
            vs SPY {rel1d >= 0 ? '+' : ''}
            {rel1d.toFixed(2)}%
          </span>
        )}
      </div>

      <div className="flex min-w-0 items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-foreground/80">
        <span className="truncate">
          {sector.dollar_volume != null ? `$Vol ${formatCompactDollarVol(sector.dollar_volume)}` : sector.sector}
        </span>
        {sector.rvol != null && (
          <span className="shrink-0 rounded bg-background/65 px-1 py-0.2">
            RVOL {formatRvol(sector.rvol)}
          </span>
        )}
      </div>
    </button>
  )
}

function AssetHeatTile({
  row,
  gridClass,
  tier,
  pinned,
  maxAbs,
  onSelect,
}: {
  row: UnifiedBoardRow
  gridClass: string
  tier: 'lg' | 'md' | 'sm'
  pinned: boolean
  maxAbs: number
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      style={buildHeatTileStyle(row.changePct, maxAbs)}
      className={`group relative flex min-h-[96px] min-w-0 flex-col justify-between overflow-hidden rounded-lg border p-2.5 text-left transition-all hover:brightness-[1.03] focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)] ${gridClass}`}
    >
      <div className="flex min-w-0 items-start justify-between gap-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            {pinned && <Star className="size-2.5 shrink-0 fill-warning text-warning" aria-hidden />}
            <span className="truncate font-mono text-[12px] font-bold tracking-tight text-foreground">
              {row.symbol}
            </span>
            {tier !== 'sm' && (
              <span className="shrink-0 rounded bg-background/70 px-1 py-0.2 font-mono text-[9px] text-muted-foreground">
                {row.tag}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[10px] text-foreground/80">
            {row.name}
          </div>
        </div>
        <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-foreground">
          {formatBoardPrice(row.price)}
        </span>
      </div>

      <div className="my-1 flex items-baseline justify-between gap-1.5">
        <span
          className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono font-bold tabular-nums shadow-2xs ${
            tier === 'lg' ? 'text-[19px] leading-tight' : tier === 'md' ? 'text-[14px]' : 'text-[12px]'
          } ${pctToneBadgeClass(row.changePct)}`}
        >
          {formatBoardPct(row.changePct)}
        </span>
        {tier === 'lg' && row.dollarVolume != null && (
          <span className="font-mono text-[11px] tabular-nums text-foreground/80">
            $Vol {formatCompactDollarVol(row.dollarVolume)}
          </span>
        )}
      </div>

      <div className="flex min-w-0 items-center justify-between gap-1.5 font-mono text-[10px] tabular-nums text-foreground/75">
        <span className="truncate">
          {row.dollarVolume != null ? formatCompactDollarVol(row.dollarVolume) : row.tag}
        </span>
        {row.relativeVolume != null && (
          <span
            className={`shrink-0 rounded px-1 py-0.2 ${
              row.relativeVolume >= 2
                ? 'bg-warning-background/85 font-semibold text-warning'
                : 'bg-background/60 text-foreground/80'
            }`}
          >
            {formatRvol(row.relativeVolume)}
          </span>
        )}
      </div>
    </button>
  )
}

/**
 * Variant C (`heatmap`) — `C · 热力大盘` (Finviz / Futu Market Heatmap + Quick Mover Leaderboard Rail).
 */
export default function VariantHeatmap() {
  const { t } = useTranslation()
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const watchlistEntries = useWatchlist((s) => s.entries)
  const {
    loading,
    refreshing,
    active,
    gainers,
    losers,
    crypto,
    macroFx,
    watchlistRows,
    sectors,
    benchmarkSpy1dPct,
    refresh,
    openRowDetail,
  } = useMarketBoardsData()

  const [lens, setLens] = useState<HeatmapLens>('sectors')
  const [railTab, setRailTab] = useState<QuickRailTab>('gainers')

  const pinnedSet = useMemo(
    () => new Set(watchlistEntries.map((e) => `${e.assetClass}:${e.symbol.toLowerCase()}`)),
    [watchlistEntries],
  )

  // Sort GICS 11 sectors by dollar-volume share (`dv_share` / `dollar_volume`) so hero tiles reflect true money flow
  const orderedSectors = useMemo(() => {
    return [...sectors].sort((a, b) => {
      const aWeight = a.dv_share ?? a.dollar_volume ?? 0
      const bWeight = b.dv_share ?? b.dollar_volume ?? 0
      return bWeight - aWeight
    })
  }, [sectors])

  const sectorBreadth = useMemo(() => {
    let up = 0
    let down = 0
    for (const s of sectors) {
      const r = s.returns['1D'] ?? 0
      if (r > 0) up += 1
      else if (r < 0) down += 1
    }
    return { up, down }
  }, [sectors])

  // Top 18 hot movers combining biggest gainers, losers, and active dollar-volume leaders
  const hotMovers18 = useMemo(() => {
    const picked: UnifiedBoardRow[] = []
    const seen = new Set<string>()
    const pushUnique = (row: UnifiedBoardRow | undefined) => {
      if (!row) return
      const k = `${row.assetClass}:${row.symbol.toUpperCase()}`
      if (seen.has(k)) return
      seen.add(k)
      picked.push(row)
    }

    const maxLen = Math.max(active.length, gainers.length, losers.length)
    for (let i = 0; i < maxLen && picked.length < 18; i += 1) {
      pushUnique(active[i])
      if (picked.length < 18) pushUnique(gainers[i])
      if (picked.length < 18) pushUnique(losers[i])
    }

    return picked.sort((a, b) => {
      const aProm = (a.dollarVolume ?? 0) + Math.abs(a.changePct ?? 0) * 25_000_000
      const bProm = (b.dollarVolume ?? 0) + Math.abs(b.changePct ?? 0) * 25_000_000
      return bProm - aProm
    })
  }, [active, gainers, losers])

  // Cross-asset panorama combining Watchlist, Crypto, and Macro/FX
  const crossAssetTiles = useMemo(() => {
    const out: UnifiedBoardRow[] = []
    const seen = new Set<string>()
    for (const list of [watchlistRows, crypto, macroFx]) {
      for (const row of list) {
        const k = `${row.assetClass}:${row.symbol.toUpperCase()}`
        if (seen.has(k)) continue
        seen.add(k)
        out.push(row)
        if (out.length >= 18) return out
      }
    }
    return out
  }, [watchlistRows, crypto, macroFx])

  // Unusual RVOL / active volume rail list
  const rvolLeaders = useMemo(() => {
    const seen = new Set<string>()
    const pool: UnifiedBoardRow[] = []
    for (const list of [active, gainers, losers, watchlistRows]) {
      for (const row of list) {
        const k = `${row.assetClass}:${row.symbol.toUpperCase()}`
        if (seen.has(k)) continue
        seen.add(k)
        pool.push(row)
      }
    }
    return pool
      .sort((a, b) => {
        const rDiff = (b.relativeVolume ?? 0) - (a.relativeVolume ?? 0)
        if (Math.abs(rDiff) > 0.05) return rDiff
        return (b.dollarVolume ?? 0) - (a.dollarVolume ?? 0)
      })
      .slice(0, 24)
  }, [active, gainers, losers, watchlistRows])

  const railRows = useMemo(() => {
    switch (railTab) {
      case 'watchlist':
        return watchlistRows
      case 'gainers':
        return gainers
      case 'losers':
        return losers
      case 'rvol':
        return rvolLeaders
    }
  }, [railTab, watchlistRows, gainers, losers, rvolLeaders])

  return (
    <div
      data-testid="market-variant-heatmap"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* Top Lens Selector & SPY Anchor Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card/75 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label={t('market.overviewBoards.heatmapLensAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={lens === 'sectors'}
            onClick={() => setLens('sectors')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
              lens === 'sectors'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'bg-secondary/70 text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <span>{t('market.overviewBoards.heatmapLensSectors')}</span>
            <span className="font-mono text-[10px] opacity-80">{sectors.length || 11}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={lens === 'movers'}
            onClick={() => setLens('movers')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
              lens === 'movers'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'bg-secondary/70 text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <span>{t('market.overviewBoards.heatmapLensMovers')}</span>
            <span className="font-mono text-[10px] opacity-80">{hotMovers18.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={lens === 'cross_asset'}
            onClick={() => setLens('cross_asset')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
              lens === 'cross_asset'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'bg-secondary/70 text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <span>{t('market.overviewBoards.heatmapLensCrossAsset')}</span>
            <span className="font-mono text-[10px] opacity-80">{crossAssetTiles.length}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* SPY Anchor Badge */}
          <button
            type="button"
            onClick={() =>
              openRowDetail({ assetClass: 'equity', symbol: 'SPY', barId: 'yfinance|SPY' })
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary/55 px-2.5 py-1 font-mono text-[11px] tabular-nums transition-colors hover:bg-accent"
            title={t('market.openSymbol', { symbol: 'SPY' })}
          >
            <span className="font-semibold text-foreground">{t('market.overviewBoards.spyAnchorLabel')}</span>
            <span
              className={`font-semibold ${
                (benchmarkSpy1dPct ?? 0) >= 0 ? 'text-success' : 'text-destructive'
              }`}
            >
              {formatBoardPct(benchmarkSpy1dPct)}
            </span>
          </button>

          {lens === 'sectors' && sectors.length > 0 && (
            <div className="hidden items-center gap-1.5 rounded-md border border-border/70 bg-secondary/35 px-2 py-1 font-mono text-[11px] tabular-nums sm:inline-flex">
              <span className="text-success">▲ {sectorBreadth.up}</span>
              <span className="text-muted-foreground">/</span>
              <span className="text-destructive">▼ {sectorBreadth.down}</span>
            </div>
          )}

          {/* Heat Color Scale Legend */}
          <div
            className="hidden items-center gap-1 font-mono text-[10px] text-muted-foreground xl:inline-flex"
            aria-label={t('market.overviewBoards.heatmapScaleAria')}
          >
            <span>-5%</span>
            <span className="size-2.5 rounded-xs" style={buildHeatTileStyle(-5, 5)} />
            <span className="size-2.5 rounded-xs" style={buildHeatTileStyle(-2, 5)} />
            <span className="size-2.5 rounded-xs border border-border bg-secondary" />
            <span className="size-2.5 rounded-xs" style={buildHeatTileStyle(2, 5)} />
            <span className="size-2.5 rounded-xs" style={buildHeatTileStyle(5, 5)} />
            <span>+5%</span>
          </div>

          {lens === 'sectors' && (
            <button
              type="button"
              onClick={() => openOrFocus({ kind: 'market-rotation', params: {} })}
              className="hidden items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:inline-flex"
            >
              <span>{t('market.overviewBoards.rotationMatrixBtn')}</span>
              <ArrowUpRight className="size-3" aria-hidden />
            </button>
          )}

          <button
            type="button"
            onClick={refresh}
            aria-label={t('market.overviewBoards.refreshAria')}
            className="inline-flex size-7 items-center justify-center rounded-md border border-border bg-secondary/45 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
          </button>
        </div>
      </div>

      {/* Main Split Body: Bento Heatmap Canvas + Companion Quick Leaderboard Rail */}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left Heatmap Matrix */}
        <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto p-3 [overscroll-behavior:contain]">
          {lens === 'sectors' && (
            orderedSectors.length > 0 ? (
              <div className="grid min-h-[520px] flex-1 grid-cols-2 gap-2 sm:grid-cols-4 md:grid-flow-dense md:grid-cols-6 md:grid-rows-4">
                {orderedSectors.map((sector, idx) => (
                  <SectorHeatTile
                    key={sector.symbol}
                    sector={sector}
                    rank={idx}
                    total={orderedSectors.length}
                    onSelect={() =>
                      openRowDetail({
                        assetClass: 'equity',
                        symbol: sector.symbol,
                        barId: `yfinance|${sector.symbol}`,
                      })
                    }
                  />
                ))}
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border p-8 text-center text-[12px] text-muted-foreground">
                {loading
                  ? t('market.overviewBoards.loadingSectors')
                  : t('market.overviewBoards.emptySectors')}
              </div>
            )
          )}

          {lens === 'movers' && (
            hotMovers18.length > 0 ? (
              <div className="grid min-h-[520px] flex-1 grid-cols-2 gap-2 sm:grid-cols-4 md:grid-flow-dense md:grid-cols-6 md:grid-rows-4">
                {hotMovers18.map((row, idx) => {
                  const { gridClass, tier } = moverBentoSpan(idx, hotMovers18.length)
                  const isPinned = pinnedSet.has(`${row.assetClass}:${row.symbol.toLowerCase()}`)
                  return (
                    <AssetHeatTile
                      key={row.key}
                      row={row}
                      gridClass={gridClass}
                      tier={tier}
                      pinned={isPinned}
                      maxAbs={8}
                      onSelect={() => openRowDetail(row)}
                    />
                  )
                })}
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border p-8 text-center text-[12px] text-muted-foreground">
                {loading
                  ? t('market.overviewBoards.loadingMovers')
                  : t('market.overviewBoards.emptyQuotes')}
              </div>
            )
          )}

          {lens === 'cross_asset' && (
            crossAssetTiles.length > 0 ? (
              <div className="grid min-h-[520px] flex-1 grid-cols-2 gap-2 sm:grid-cols-4 md:grid-flow-dense md:grid-cols-6 md:grid-rows-4">
                {crossAssetTiles.map((row, idx) => {
                  const { gridClass, tier } = moverBentoSpan(idx, crossAssetTiles.length)
                  const isPinned = pinnedSet.has(`${row.assetClass}:${row.symbol.toLowerCase()}`)
                  return (
                    <AssetHeatTile
                      key={row.key}
                      row={row}
                      gridClass={gridClass}
                      tier={tier}
                      pinned={isPinned}
                      maxAbs={5}
                      onSelect={() => openRowDetail(row)}
                    />
                  )
                })}
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border p-8 text-center text-[12px] text-muted-foreground">
                {loading
                  ? t('market.overviewBoards.loadingMovers')
                  : t('market.overviewBoards.emptyQuotes')}
              </div>
            )
          )}
        </div>

        {/* Right Companion Quick Leaderboard Rail */}
        <aside
          aria-label={t('market.overviewBoards.quickLeaderboardAria')}
          className="flex min-h-0 min-w-0 flex-col border-t border-border bg-card lg:border-t-0 lg:border-l"
        >
          <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border/80 bg-secondary/35 px-2.5 py-2">
            <div className="grid flex-1 grid-cols-4 gap-1" role="tablist" aria-label={t('market.overviewBoards.categoriesAria')}>
              {(
                [
                  { id: 'watchlist', label: t('market.overviewBoards.tabWatchlist') },
                  { id: 'gainers', label: t('market.overviewBoards.railGainers') },
                  { id: 'losers', label: t('market.overviewBoards.railLosers') },
                  { id: 'rvol', label: t('market.overviewBoards.railRvol') },
                ] as const
              ).map((tabOpt) => (
                <button
                  key={tabOpt.id}
                  type="button"
                  role="tab"
                  aria-selected={railTab === tabOpt.id}
                  onClick={() => setRailTab(tabOpt.id)}
                  className={`rounded px-1.5 py-1 text-center text-[11px] font-medium transition-colors ${
                    railTab === tabOpt.id
                      ? 'bg-primary/15 text-primary font-semibold'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                  }`}
                >
                  {tabOpt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto [overscroll-behavior:contain] [scrollbar-gutter:stable]">
            {railRows.length === 0 ? (
              <div className="px-4 py-8 text-center text-[12px] text-muted-foreground">
                {railTab === 'watchlist'
                  ? t('market.overviewBoards.emptyWatchlistTable')
                  : loading
                    ? t('market.overviewBoards.loadingMovers')
                    : t('market.overviewBoards.emptyQuotes')}
              </div>
            ) : (
              railRows.slice(0, 20).map((row, idx) => {
                const positive = (row.changePct ?? 0) >= 0
                return (
                  <div
                    key={row.key}
                    className="group flex items-center gap-1.5 px-2 py-1.5 transition-colors hover:bg-accent/55"
                  >
                    <WatchlistStarToggle assetClass={row.assetClass} symbol={row.symbol} />

                    <button
                      type="button"
                      onClick={() => openRowDetail(row)}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-1 py-0.5 text-left focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="w-4 shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                            {idx + 1}
                          </span>
                          <span className="truncate font-mono text-[12px] font-semibold text-foreground group-hover:text-primary">
                            {row.symbol}
                          </span>
                          <span className="shrink-0 rounded bg-muted px-1 font-mono text-[9px] text-muted-foreground">
                            {row.tag}
                          </span>
                        </div>
                        <div className="truncate pl-5 text-[10px] text-muted-foreground">
                          {row.name}
                        </div>
                      </div>

                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <div className="text-[12px] font-semibold text-foreground">
                          {formatBoardPrice(row.price)}
                        </div>
                        <div className="mt-0.5 flex items-center justify-end gap-1">
                          {railTab === 'rvol' && row.relativeVolume != null && (
                            <span className="rounded bg-warning-background/80 px-1 text-[9px] font-semibold text-warning">
                              {formatRvol(row.relativeVolume)}
                            </span>
                          )}
                          <span
                            className={`inline-block rounded px-1.5 py-0.2 text-[10px] font-semibold ${
                              positive
                                ? 'bg-success/14 text-success'
                                : 'bg-destructive/14 text-destructive'
                            }`}
                          >
                            {formatBoardPct(row.changePct)}
                          </span>
                        </div>
                      </div>
                    </button>
                  </div>
                )
              })
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
