import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  ExternalLink,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AssetClass } from '../../../api/market'
import { useWatchlist } from '../../../tabs/watchlist-store'
import { TerminalKlineTile } from './TerminalKlineTile'
import {
  formatBoardPct,
  formatBoardPrice,
  formatCompactDollarVol,
  formatRvol,
  useMarketBoardsData,
  type MarketBoardTabId,
  type UnifiedBoardRow,
} from './useMarketBoardsData'
import type { OverviewAssetSlot, OverviewInterval } from './useMarketOverviewData'

type SplitSortField = 'symbol' | 'price' | 'changePct' | 'dollarVolume' | 'relativeVolume'
type SortDirection = 'asc' | 'desc'

type SplitTabLabelKey =
  | 'market.overviewBoards.tabActive'
  | 'market.overviewBoards.tabWatchlist'
  | 'market.overviewBoards.tabGainers'
  | 'market.overviewBoards.tabLosers'
  | 'market.overviewBoards.tabGrowthTech'
  | 'market.overviewBoards.tabCrypto'
  | 'market.overviewBoards.tabMacroFxShort'
  | 'market.overviewBoards.tabCnAsharesShort'

interface SplitCategoryTab {
  readonly id: Exclude<MarketBoardTabId, 'sectors' | 'small_caps'>
  readonly labelKey: SplitTabLabelKey
}

const BASE_SPLIT_TABS: readonly SplitCategoryTab[] = [
  { id: 'active', labelKey: 'market.overviewBoards.tabActive' },
  { id: 'watchlist', labelKey: 'market.overviewBoards.tabWatchlist' },
  { id: 'gainers', labelKey: 'market.overviewBoards.tabGainers' },
  { id: 'losers', labelKey: 'market.overviewBoards.tabLosers' },
  { id: 'growth_tech', labelKey: 'market.overviewBoards.tabGrowthTech' },
  { id: 'crypto', labelKey: 'market.overviewBoards.tabCrypto' },
  { id: 'macro_fx', labelKey: 'market.overviewBoards.tabMacroFxShort' },
]

function StarCellButton({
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
      onClick={(e) => {
        e.stopPropagation()
        if (pinned) remove(assetClass, symbol)
        else add(assetClass, symbol)
      }}
      className={`inline-flex size-6 items-center justify-center rounded transition-colors hover:bg-accent focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)] ${
        pinned ? 'text-warning' : 'text-muted-foreground/50 hover:text-foreground'
      }`}
    >
      <Star className={`size-3.5 ${pinned ? 'fill-warning' : ''}`} aria-hidden />
    </button>
  )
}

function SortIcon({
  active,
  direction,
}: {
  active: boolean
  direction: SortDirection
}) {
  if (!active) return <ArrowUpDown className="size-3 opacity-45" aria-hidden />
  return direction === 'asc'
    ? <ArrowUp className="size-3 text-primary" aria-hidden />
    : <ArrowDown className="size-3 text-primary" aria-hidden />
}

/**
 * Variant D (`split`) — `D · 榜单速览` (Master Movers Leaderboard + Right Quick-Peek K-Line Drawer).
 */
export default function VariantSplit() {
  const { t } = useTranslation()
  const watchlistEntries = useWatchlist((s) => s.entries)
  const {
    loading,
    refreshing,
    active,
    watchlistRows,
    cnAshares,
    eastmoneyEnabled,
    refresh,
    rowsForTab,
    openRowDetail,
  } = useMarketBoardsData()

  const [activeTab, setActiveTab] = useState<MarketBoardTabId>('active')
  const [filterQuery, setFilterQuery] = useState('')
  const [sortField, setSortField] = useState<SplitSortField | null>(null)
  const [sortDir, setSortDir] = useState<SortDirection>('desc')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [interval, setIntervalState] = useState<OverviewInterval>('1d')

  const tabs = useMemo<SplitCategoryTab[]>(() => {
    if (eastmoneyEnabled || cnAshares.length > 0) {
      return [...BASE_SPLIT_TABS, { id: 'cn_ashares', labelKey: 'market.overviewBoards.tabCnAsharesShort' }]
    }
    return [...BASE_SPLIT_TABS]
  }, [eastmoneyEnabled, cnAshares.length])

  const baseRows = useMemo(() => rowsForTab(activeTab), [rowsForTab, activeTab])

  const displayedRows = useMemo(() => {
    const q = filterQuery.trim().toLowerCase()
    const filtered = q
      ? baseRows.filter(
          (r) =>
            r.symbol.toLowerCase().includes(q)
            || r.name.toLowerCase().includes(q)
            || r.tag.toLowerCase().includes(q),
        )
      : baseRows

    if (!sortField) return filtered

    const dirMul = sortDir === 'asc' ? 1 : -1
    return [...filtered].sort((a, b) => {
      if (sortField === 'symbol') {
        return a.symbol.localeCompare(b.symbol) * dirMul
      }
      const av = a[sortField]
      const bv = b[sortField]
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      return (av - bv) * dirMul
    })
  }, [baseRows, filterQuery, sortField, sortDir])

  const selectedRow = useMemo<UnifiedBoardRow | null>(() => {
    if (selectedKey) {
      const inCurrent = displayedRows.find((r) => r.key === selectedKey)
      if (inCurrent) return inCurrent
      const inBase = baseRows.find((r) => r.key === selectedKey)
      if (inBase) return inBase
    }
    return displayedRows[0] ?? baseRows[0] ?? watchlistRows[0] ?? active[0] ?? null
  }, [selectedKey, displayedRows, baseRows, watchlistRows, active])

  const selectedPinned = useMemo(() => {
    if (!selectedRow) return false
    const target = `${selectedRow.assetClass}:${selectedRow.symbol.toLowerCase()}`
    return watchlistEntries.some((e) => `${e.assetClass}:${e.symbol.toLowerCase()}` === target)
  }, [selectedRow, watchlistEntries])

  const selectedSlot = useMemo<OverviewAssetSlot | null>(() => {
    if (!selectedRow) return null
    return {
      key: selectedRow.key,
      symbol: selectedRow.symbol,
      assetClass: selectedRow.assetClass,
      ...(selectedRow.barId ? { barId: selectedRow.barId } : {}),
      label: selectedRow.name,
      tag: selectedRow.tag,
      pinned: selectedPinned,
    }
  }, [selectedRow, selectedPinned])

  const handleSortClick = (field: SplitSortField) => {
    if (sortField !== field) {
      setSortField(field)
      setSortDir(field === 'symbol' ? 'asc' : 'desc')
    } else if (sortDir === 'desc') {
      setSortDir('asc')
    } else {
      setSortField(null)
    }
  }

  const ariaSortFor = (field: SplitSortField): 'ascending' | 'descending' | 'none' => {
    if (sortField !== field) return 'none'
    return sortDir === 'asc' ? 'ascending' : 'descending'
  }

  const dayRangeRatio = useMemo(() => {
    if (
      !selectedRow
      || selectedRow.low == null
      || selectedRow.high == null
      || selectedRow.price == null
      || selectedRow.high <= selectedRow.low
    ) {
      return null
    }
    return Math.max(0, Math.min(1, (selectedRow.price - selectedRow.low) / (selectedRow.high - selectedRow.low)))
  }, [selectedRow])

  return (
    <div
      data-testid="market-variant-split"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1.6fr)_minmax(340px,1fr)]">
        {/* Left Pane (~62%): Master Movers Leaderboard Table */}
        <section
          aria-label={t('market.overviewBoards.quotesTableAria')}
          className="flex min-h-0 min-w-0 flex-col border-b border-border lg:border-r lg:border-b-0"
        >
          {/* Category Tabs & Filter Toolbar */}
          <div className="flex shrink-0 flex-col gap-2 border-b border-border bg-card/75 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <div
                className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none]"
                role="tablist"
                aria-label={t('market.overviewBoards.categoriesAria')}
              >
                {tabs.map((tab) => {
                  const isActive = activeTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => {
                        setActiveTab(tab.id)
                        setSortField(null)
                        setSelectedKey(null)
                      }}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                        isActive
                          ? 'bg-primary text-primary-foreground shadow-2xs'
                          : 'bg-secondary/65 text-muted-foreground hover:bg-accent hover:text-foreground'
                      }`}
                    >
                      <span>{t(tab.labelKey)}</span>
                      {tab.id === 'watchlist' && watchlistRows.length > 0 && (
                        <span className="rounded-full bg-background/25 px-1.5 font-mono text-[10px]">
                          {watchlistRows.length}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>

              <button
                type="button"
                onClick={refresh}
                aria-label={t('market.overviewBoards.refreshAria')}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-secondary/45 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex min-w-[200px] max-w-xs flex-1 items-center">
                <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" aria-hidden />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder={t('market.overviewBoards.filterSplitPlaceholder')}
                  aria-label={t('market.overviewBoards.filterSplitPlaceholder')}
                  className="h-7 w-full rounded-md border border-border bg-background pl-8 pr-7 text-[12px] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary"
                />
                {filterQuery && (
                  <button
                    type="button"
                    onClick={() => setFilterQuery('')}
                    aria-label={t('market.overviewBoards.clearFilterAria')}
                    className="absolute right-1.5 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                )}
              </div>

              <span className="hidden text-[11px] text-muted-foreground sm:inline">
                {t('market.overviewBoards.splitClickHint', { count: displayedRows.length })}
              </span>
            </div>
          </div>

          {/* Sortable Semantic Table */}
          <div className="min-h-0 flex-1 overflow-auto [overscroll-behavior:contain] [scrollbar-gutter:stable]">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 z-10 border-b border-border bg-secondary/95 text-[11px] font-medium text-muted-foreground backdrop-blur-xs">
                <tr>
                  <th scope="col" className="w-8 py-2 pl-2.5 pr-1 text-center" aria-label={t('market.watchlist')}>
                    ★
                  </th>
                  <th scope="col" aria-sort={ariaSortFor('symbol')} className="py-2 px-2">
                    <button
                      type="button"
                      onClick={() => handleSortClick('symbol')}
                      className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                    >
                      <span>{t('market.overviewBoards.colSymbolName')}</span>
                      <SortIcon active={sortField === 'symbol'} direction={sortDir} />
                    </button>
                  </th>
                  <th scope="col" aria-sort={ariaSortFor('price')} className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSortClick('price')}
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground"
                    >
                      <span>{t('market.overviewBoards.colPrice')}</span>
                      <SortIcon active={sortField === 'price'} direction={sortDir} />
                    </button>
                  </th>
                  <th scope="col" aria-sort={ariaSortFor('changePct')} className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSortClick('changePct')}
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground"
                    >
                      <span>{t('market.overviewBoards.colChangePct')}</span>
                      <SortIcon active={sortField === 'changePct'} direction={sortDir} />
                    </button>
                  </th>
                  <th
                    scope="col"
                    aria-sort={ariaSortFor('dollarVolume')}
                    className="hidden py-2 px-2 text-right sm:table-cell"
                  >
                    <button
                      type="button"
                      onClick={() => handleSortClick('dollarVolume')}
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground"
                    >
                      <span>{t('market.overviewBoards.colDollarVolShort')}</span>
                      <SortIcon active={sortField === 'dollarVolume'} direction={sortDir} />
                    </button>
                  </th>
                  <th
                    scope="col"
                    aria-sort={ariaSortFor('relativeVolume')}
                    className="hidden py-2 px-2 text-right md:table-cell"
                  >
                    <button
                      type="button"
                      onClick={() => handleSortClick('relativeVolume')}
                      className="inline-flex items-center justify-end gap-1 font-medium hover:text-foreground"
                    >
                      <span>{t('market.overviewBoards.colRvolShort')}</span>
                      <SortIcon active={sortField === 'relativeVolume'} direction={sortDir} />
                    </button>
                  </th>
                  <th scope="col" className="w-9 py-2 pl-1 pr-2.5 text-right">
                    <span className="sr-only">{t('market.overviewBoards.klineBtn')}</span>
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-border/50 text-[12px]">
                {displayedRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center text-[12px] text-muted-foreground">
                      {loading
                        ? t('market.overviewBoards.loadingMovers')
                        : filterQuery
                          ? t('market.overviewBoards.emptyFilterMatches', { query: filterQuery })
                          : activeTab === 'watchlist'
                            ? t('market.overviewBoards.emptyWatchlistTable')
                            : t('market.overviewBoards.emptyQuotes')}
                    </td>
                  </tr>
                ) : (
                  displayedRows.map((row) => {
                    const isSelected = selectedRow?.key === row.key
                    const positive = (row.changePct ?? 0) >= 0

                    return (
                      <tr
                        key={row.key}
                        onClick={() => setSelectedKey(row.key)}
                        onDoubleClick={() => openRowDetail(row)}
                        className={`group cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-primary/10 shadow-[inset_3px_0_0_var(--primary)]'
                            : 'hover:bg-accent/55'
                        }`}
                      >
                        <td className="py-1.5 pl-2.5 pr-1 text-center">
                          <StarCellButton assetClass={row.assetClass} symbol={row.symbol} />
                        </td>

                        <td className="max-w-[210px] py-1.5 px-2">
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() => setSelectedKey(row.key)}
                            onDoubleClick={() => openRowDetail(row)}
                            className="flex w-full min-w-0 flex-col text-left focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
                          >
                            <span className="flex items-center gap-1.5">
                              <span className="font-mono text-[12px] font-bold text-foreground">
                                {row.symbol}
                              </span>
                              <span className="rounded bg-muted px-1 py-0.2 font-mono text-[9px] font-medium text-muted-foreground">
                                {row.tag}
                              </span>
                            </span>
                            <span className="truncate text-[11px] text-muted-foreground">
                              {row.name}
                            </span>
                          </button>
                        </td>

                        <td className="py-1.5 px-2 text-right font-mono font-semibold tabular-nums text-foreground">
                          {formatBoardPrice(row.price)}
                        </td>

                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">
                          <span
                            className={`inline-block min-w-[66px] rounded px-1.5 py-0.5 text-center text-[11px] font-semibold ${
                              positive
                                ? 'bg-success/14 text-success'
                                : 'bg-destructive/14 text-destructive'
                            }`}
                          >
                            {formatBoardPct(row.changePct)}
                          </span>
                        </td>

                        <td className="hidden py-1.5 px-2 text-right font-mono text-[11px] tabular-nums text-muted-foreground sm:table-cell">
                          {formatCompactDollarVol(row.dollarVolume)}
                        </td>

                        <td className="hidden py-1.5 px-2 text-right font-mono text-[11px] tabular-nums md:table-cell">
                          {row.relativeVolume != null ? (
                            <span
                              className={
                                row.relativeVolume >= 2
                                  ? 'rounded bg-warning-background/80 px-1.5 py-0.5 font-semibold text-warning'
                                  : 'text-muted-foreground'
                              }
                            >
                              {formatRvol(row.relativeVolume)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>

                        <td className="py-1.5 pl-1 pr-2.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              openRowDetail(row)
                            }}
                            aria-label={t('market.overviewBoards.openFullKlineAria', { symbol: row.symbol })}
                            title={t('market.openSymbol', { symbol: row.symbol })}
                            className="inline-flex size-6 items-center justify-center rounded text-muted-foreground opacity-70 transition-all hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
                          >
                            <ExternalLink className="size-3.5" aria-hidden />
                          </button>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right Pane (~38%): Quick-Peek K-Line Inspector */}
        <aside
          aria-label={t('market.overviewBoards.quickKlineInspectorAria')}
          className="flex min-h-[420px] min-w-0 flex-col bg-card"
        >
          {selectedRow && selectedSlot ? (
            <>
              {/* Selected Instrument Summary & Primary CTA Header */}
              <div className="shrink-0 border-b border-border px-3.5 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[16px] font-bold tracking-tight text-foreground">
                        {selectedRow.symbol}
                      </span>
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                        {selectedRow.tag}
                      </span>
                      <StarCellButton
                        assetClass={selectedRow.assetClass}
                        symbol={selectedRow.symbol}
                      />
                    </div>
                    <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
                      {selectedRow.name}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => openRowDetail(selectedRow)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-[12px] font-semibold text-primary-foreground shadow-2xs transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
                  >
                    <span>{t('market.overviewBoards.openFullKlineBtn')}</span>
                  </button>
                </div>

                {/* Live Quote & Change Strip */}
                <div className="mt-2.5 flex flex-wrap items-baseline gap-2 font-mono tabular-nums">
                  <span className="text-[22px] font-bold leading-none text-foreground">
                    {formatBoardPrice(selectedRow.price)}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[12px] font-bold ${
                      (selectedRow.changePct ?? 0) >= 0
                        ? 'bg-success/15 text-success'
                        : 'bg-destructive/15 text-destructive'
                    }`}
                  >
                    {formatBoardPct(selectedRow.changePct)}
                  </span>
                  {selectedRow.change != null && Number.isFinite(selectedRow.change) && (
                    <span
                      className={`text-[12px] font-medium ${
                        selectedRow.change >= 0 ? 'text-success' : 'text-destructive'
                      }`}
                    >
                      {selectedRow.change >= 0 ? '+' : ''}
                      {selectedRow.change.toFixed(2)}
                    </span>
                  )}
                </div>

                {/* Key Trading Metrics Strip ($Vol / RVOL / Day Low-High) */}
                <div className="mt-2.5 grid grid-cols-3 gap-2 rounded-md border border-border/70 bg-secondary/35 px-2.5 py-1.5 font-mono text-[11px] tabular-nums">
                  <div className="min-w-0">
                    <div className="font-sans text-[10px] text-muted-foreground">
                      {t('market.overviewBoards.colDollarVol')}
                    </div>
                    <div className="mt-0.5 truncate font-semibold text-foreground">
                      {formatCompactDollarVol(selectedRow.dollarVolume)}
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="font-sans text-[10px] text-muted-foreground">
                      {t('market.overviewBoards.colRvol')}
                    </div>
                    <div
                      className={`mt-0.5 truncate font-semibold ${
                        (selectedRow.relativeVolume ?? 0) >= 2 ? 'text-warning' : 'text-foreground'
                      }`}
                    >
                      {formatRvol(selectedRow.relativeVolume)}
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="font-sans text-[10px] text-muted-foreground">
                      {t('market.overviewBoards.colDayRangeLH')}
                    </div>
                    <div className="mt-0.5 truncate font-semibold text-foreground">
                      {selectedRow.low != null && selectedRow.high != null
                        ? `${formatBoardPrice(selectedRow.low)} — ${formatBoardPrice(selectedRow.high)}`
                        : '—'}
                    </div>
                    {dayRangeRatio != null && (
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${Math.round(dayRangeRatio * 100)}%` }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Embedded Live K-Line Chart with Interval Picker & MA20 */}
              <TerminalKlineTile
                slot={selectedSlot}
                interval={interval}
                barCount={110}
                showMa20
                showIntervalPicker
                onIntervalChange={setIntervalState}
                onExpand={() => openRowDetail(selectedRow)}
                className="min-h-[280px] flex-1"
              />

              <div className="flex shrink-0 items-center justify-between border-t border-border/70 bg-secondary/25 px-3 py-1.5 text-[11px] text-muted-foreground">
                <span>{t('market.overviewBoards.ma20OverlayHint')}</span>
                <button
                  type="button"
                  onClick={() => openRowDetail(selectedRow)}
                  className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
                >
                  <span>{t('market.overviewBoards.depthAndFundamentals')}</span>
                  <ArrowUpRight className="size-3" aria-hidden />
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-[12px] text-muted-foreground">
              {loading
                ? t('market.overviewBoards.loadingInspector')
                : t('market.overviewBoards.selectRowForKline')}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
