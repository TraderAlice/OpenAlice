import { useMemo, useState } from 'react'
import { ArrowUpRight, Compass, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SectorRotationRow } from '../../../api/market'
import { Skeleton } from '../../../components/StateViews'
import { useWorkspace } from '../../../tabs/store'
import {
  AssetTagBadge,
  BoardInlineSearch,
  DayRangeBar,
  PctChangePill,
  RvolBadge,
  SortableTh,
  WatchlistStarButton,
  type BoardSortDir,
  type BoardSortField,
} from './MarketBoardPrimitives'
import {
  formatBoardPct,
  formatBoardPrice,
  formatCompactDollarVol,
  parseCnAshareSymbol,
  useMarketBoardsData,
  type MarketBoardTabId,
  type UnifiedBoardRow,
} from './useMarketBoardsData'

type BoardTabLabelKey =
  | 'market.overviewBoards.tabActive'
  | 'market.overviewBoards.tabWatchlist'
  | 'market.overviewBoards.tabGainers'
  | 'market.overviewBoards.tabLosers'
  | 'market.overviewBoards.tabGrowthTech'
  | 'market.overviewBoards.tabSmallCaps'
  | 'market.overviewBoards.tabCrypto'
  | 'market.overviewBoards.tabMacroFx'
  | 'market.overviewBoards.tabCnAshares'
  | 'market.overviewBoards.tabSectors'

interface TabSpec {
  readonly id: MarketBoardTabId
  readonly labelKey: BoardTabLabelKey
  readonly cnOnly?: boolean
}

const BOARD_TABS: readonly TabSpec[] = [
  { id: 'active', labelKey: 'market.overviewBoards.tabActive' },
  { id: 'watchlist', labelKey: 'market.overviewBoards.tabWatchlist' },
  { id: 'gainers', labelKey: 'market.overviewBoards.tabGainers' },
  { id: 'losers', labelKey: 'market.overviewBoards.tabLosers' },
  { id: 'growth_tech', labelKey: 'market.overviewBoards.tabGrowthTech' },
  { id: 'small_caps', labelKey: 'market.overviewBoards.tabSmallCaps' },
  { id: 'crypto', labelKey: 'market.overviewBoards.tabCrypto' },
  { id: 'macro_fx', labelKey: 'market.overviewBoards.tabMacroFx' },
  { id: 'cn_ashares', labelKey: 'market.overviewBoards.tabCnAshares', cnOnly: true },
  { id: 'sectors', labelKey: 'market.overviewBoards.tabSectors' },
]

function compareNullableNumbers(a: number | null | undefined, b: number | null | undefined, dir: BoardSortDir): number {
  const av = a != null && Number.isFinite(a) ? a : null
  const bv = b != null && Number.isFinite(b) ? b : null
  if (av === null && bv === null) return 0
  if (av === null) return 1
  if (bv === null) return -1
  return dir === 'asc' ? av - bv : bv - av
}

/**
 * Variant A (`binance`) — `A · 币安总览` (Binance Markets Overview style).
 * Top 4 high-density highlight cards + unified multi-board interactive quote table.
 */
export default function VariantBinance() {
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
    watchlistRows,
    sectors,
    benchmarkSpy1dPct,
    eastmoneyEnabled,
    refresh,
    rowsForTab,
    openRowDetail,
  } = boards

  const [selectedTab, setSelectedTab] = useState<MarketBoardTabId>('active')
  const [filterQuery, setFilterQuery] = useState('')
  const [sortField, setSortField] = useState<BoardSortField | null>(null)
  const [sortDir, setSortDir] = useState<BoardSortDir>('desc')

  const activeTab: MarketBoardTabId =
    selectedTab === 'cn_ashares' && !eastmoneyEnabled ? 'active' : selectedTab

  const crossAssetPulseRows = useMemo<UnifiedBoardRow[]>(() => {
    const bySym = new Map<string, UnifiedBoardRow>()
    for (const r of [...macroFx, ...crypto, ...watchlistRows, ...active]) {
      const upper = r.symbol.toUpperCase()
      if (!bySym.has(upper)) bySym.set(upper, r)
    }
    const preferred = ['SPY', 'QQQ', 'BTC-USD', 'GC=F', 'ETH-USD', 'EURUSD']
    const picked: UnifiedBoardRow[] = []
    for (const sym of preferred) {
      const found = bySym.get(sym)
      if (found) picked.push(found)
      if (picked.length >= 4) break
    }
    if (picked.length < 4) {
      for (const r of watchlistRows) {
        if (picked.some((p) => p.key === r.key)) continue
        picked.push(r)
        if (picked.length >= 4) break
      }
    }
    return picked.slice(0, 4)
  }, [macroFx, crypto, watchlistRows, active])

  const handleSelectTab = (tab: MarketBoardTabId) => {
    setSelectedTab(tab)
    setSortField(null)
  }

  const handleSort = (field: BoardSortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortField(field)
      setSortDir(field === 'symbol' ? 'asc' : activeTab === 'losers' && field === 'changePct' ? 'asc' : 'desc')
    }
  }

  const handleDirectJump = (rawSymbol: string) => {
    const upper = rawSymbol.trim().toUpperCase()
    if (!upper) return
    // Match against known rows first to preserve assetClass & barId
    const existing = [
      ...watchlistRows,
      ...active,
      ...gainers,
      ...losers,
      ...crypto,
      ...macroFx,
      ...boards.cnAshares,
    ].find((r) => r.symbol.toUpperCase() === upper)
    if (existing) {
      openRowDetail(existing)
      return
    }
    const cn = parseCnAshareSymbol(upper)
    if (cn && eastmoneyEnabled) {
      openRowDetail({ assetClass: 'equity', symbol: upper, barId: `eastmoney|${cn.secid}` })
      return
    }
    const isCrypto = upper.endsWith('-USD') || upper === 'BTC' || upper === 'ETH' || upper === 'SOL'
    openRowDetail({
      assetClass: isCrypto ? 'crypto' : 'equity',
      symbol: isCrypto && !upper.includes('-') ? `${upper}-USD` : upper,
    })
  }

  const visibleTabs = useMemo(
    () => BOARD_TABS.filter((t) => !t.cnOnly || eastmoneyEnabled),
    [eastmoneyEnabled],
  )

  const filteredAndSortedRows = useMemo<UnifiedBoardRow[]>(() => {
    const base = rowsForTab(activeTab)
    const q = filterQuery.trim().toLowerCase()
    const filtered = q
      ? base.filter(
          (r) =>
            r.symbol.toLowerCase().includes(q)
            || r.name.toLowerCase().includes(q)
            || r.tag.toLowerCase().includes(q),
        )
      : base

    if (!sortField) return filtered
    const copy = [...filtered]
    copy.sort((a, b) => {
      switch (sortField) {
        case 'symbol':
          return sortDir === 'asc'
            ? a.symbol.localeCompare(b.symbol)
            : b.symbol.localeCompare(a.symbol)
        case 'price':
          return compareNullableNumbers(a.price, b.price, sortDir)
        case 'changePct':
          return compareNullableNumbers(a.changePct, b.changePct, sortDir)
        case 'dollarVolume':
          return compareNullableNumbers(a.dollarVolume, b.dollarVolume, sortDir)
        case 'relativeVolume':
          return compareNullableNumbers(a.relativeVolume, b.relativeVolume, sortDir)
      }
    })
    return copy
  }, [rowsForTab, activeTab, filterQuery, sortField, sortDir])

  const filteredSectors = useMemo<SectorRotationRow[]>(() => {
    const q = filterQuery.trim().toLowerCase()
    const list = q
      ? sectors.filter(
          (s) => s.symbol.toLowerCase().includes(q) || s.sector.toLowerCase().includes(q),
        )
      : sectors
    if (!sortField) return list
    const copy = [...list]
    copy.sort((a, b) => {
      if (sortField === 'symbol') {
        return sortDir === 'asc'
          ? a.symbol.localeCompare(b.symbol)
          : b.symbol.localeCompare(a.symbol)
      }
      if (sortField === 'changePct') {
        return compareNullableNumbers(a.returns?.['1D'], b.returns?.['1D'], sortDir)
      }
      if (sortField === 'dollarVolume') {
        return compareNullableNumbers(a.dollar_volume, b.dollar_volume, sortDir)
      }
      if (sortField === 'relativeVolume') {
        return compareNullableNumbers(a.rvol, b.rvol, sortDir)
      }
      return 0
    })
    return copy
  }, [sectors, filterQuery, sortField, sortDir])

  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-background px-3 py-3 [overscroll-behavior:contain] [scrollbar-gutter:stable] md:px-5"
      data-testid="market-variant-binance"
    >
      {/* Top 4 High-Density Binance-Style Highlight Cards */}
      <section
        aria-label={t('market.overviewBoards.highlightsAria')}
        className="grid shrink-0 grid-cols-1 gap-2.5 sm:grid-cols-2 @[66rem]:grid-cols-4"
      >
        <HighlightCard
          title={t('market.overviewBoards.cardActiveTitle')}
          subtitle={t('market.overviewBoards.cardActiveSub')}
          moreLabel={t('market.overviewBoards.more')}
          emptyLabel={t('market.overviewBoards.emptyQuotes')}
          rows={active.slice(0, 4)}
          loading={loading}
          showVolume
          onMore={() => handleSelectTab('active')}
          onSelectRow={openRowDetail}
        />
        <HighlightCard
          title={t('market.overviewBoards.cardGainersTitle')}
          subtitle={t('market.overviewBoards.cardGainersSub')}
          moreLabel={t('market.overviewBoards.more')}
          emptyLabel={t('market.overviewBoards.emptyQuotes')}
          rows={gainers.slice(0, 4)}
          loading={loading}
          onMore={() => handleSelectTab('gainers')}
          onSelectRow={openRowDetail}
        />
        <HighlightCard
          title={t('market.overviewBoards.cardLosersTitle')}
          subtitle={t('market.overviewBoards.cardLosersSub')}
          moreLabel={t('market.overviewBoards.more')}
          emptyLabel={t('market.overviewBoards.emptyQuotes')}
          rows={losers.slice(0, 4)}
          loading={loading}
          onMore={() => handleSelectTab('losers')}
          onSelectRow={openRowDetail}
        />
        <HighlightCard
          title={t('market.overviewBoards.cardCrossAssetTitle')}
          subtitle={t('market.overviewBoards.cardCrossAssetSub')}
          moreLabel={t('market.overviewBoards.more')}
          emptyLabel={t('market.overviewBoards.emptyQuotes')}
          rows={crossAssetPulseRows}
          loading={loading}
          showTag
          onMore={() => handleSelectTab('macro_fx')}
          onSelectRow={openRowDetail}
        />
      </section>

      {/* Main Interactive Quote Table */}
      <section
        aria-label={t('market.overviewBoards.quotesTableAria')}
        className="oa-data-surface flex min-h-[380px] flex-1 flex-col overflow-hidden rounded-xl border"
      >
        {/* Filter Tabs & Inline Search Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-secondary/25 px-3 py-2">
          <div
            role="tablist"
            aria-label={t('market.overviewBoards.categoriesAria')}
            className="scrollbar-hide flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          >
            {visibleTabs.map((tab) => {
              const isSelected = activeTab === tab.id
              const countBadge = tab.id === 'watchlist' ? watchlistRows.length : null
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => handleSelectTab(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] leading-4 font-medium transition-colors ${
                    isSelected
                      ? 'bg-foreground text-background shadow-xs'
                      : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
                  }`}
                >
                  <span>{t(tab.labelKey)}</span>
                  {countBadge !== null && (
                    <span
                      className={`rounded-full px-1.5 py-px font-mono text-[10px] leading-3 tabular-nums ${
                        isSelected
                          ? 'bg-background/20 text-background'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {countBadge}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {benchmarkSpy1dPct != null && (
              <span
                title={t('market.overviewBoards.spyBenchmarkTitle')}
                className="hidden items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-0.5 font-mono text-[11px] tabular-nums md:inline-flex"
              >
                <span className="text-muted-foreground">SPY</span>
                <span
                  className={
                    benchmarkSpy1dPct > 0
                      ? 'font-semibold text-success'
                      : benchmarkSpy1dPct < 0
                        ? 'font-semibold text-destructive'
                        : 'text-muted-foreground'
                  }
                >
                  {formatBoardPct(benchmarkSpy1dPct)}
                </span>
              </span>
            )}
            <BoardInlineSearch
              value={filterQuery}
              onChange={setFilterQuery}
              onDirectJump={handleDirectJump}
              placeholder={t('market.overviewBoards.filterPlaceholder')}
            />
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

        {/* Semantic Quote / Sector Table */}
        <div className="min-h-0 flex-1 overflow-auto [overscroll-behavior:contain] [scrollbar-gutter:stable]">
          {activeTab === 'sectors' ? (
            <SectorsTableView
              sectors={filteredSectors}
              loading={loading}
              sortField={sortField}
              sortDir={sortDir}
              onSort={handleSort}
              onOpenSectorEtf={(symbol) =>
                openRowDetail({ assetClass: 'equity', symbol, barId: `yfinance|${symbol}` })
              }
              onOpenRotationBoard={() => openOrFocus({ kind: 'market-rotation', params: {} })}
            />
          ) : (
            <table className="w-full min-w-[680px] border-collapse text-left">
              <thead className="sticky top-0 z-10 border-b border-border/80 bg-card/95 backdrop-blur-xs">
                <tr>
                  <th scope="col" className="w-9 px-2 py-2 text-center text-[11px] font-medium text-muted-foreground">
                    ★
                  </th>
                  <SortableTh
                    field="symbol"
                    activeField={sortField}
                    direction={sortDir}
                    onSort={handleSort}
                    align="left"
                  >
                    {t('market.overviewBoards.colInstrument')}
                  </SortableTh>
                  <SortableTh
                    field="price"
                    activeField={sortField}
                    direction={sortDir}
                    onSort={handleSort}
                  >
                    {t('market.overviewBoards.colLastPrice')}
                  </SortableTh>
                  <SortableTh
                    field="changePct"
                    activeField={sortField}
                    direction={sortDir}
                    onSort={handleSort}
                  >
                    {t('market.overviewBoards.colChange24h')}
                  </SortableTh>
                  <SortableTh
                    field="dollarVolume"
                    activeField={sortField}
                    direction={sortDir}
                    onSort={handleSort}
                  >
                    {t('market.overviewBoards.colDollarVol')}
                  </SortableTh>
                  <SortableTh
                    field="relativeVolume"
                    activeField={sortField}
                    direction={sortDir}
                    onSort={handleSort}
                  >
                    {t('market.overviewBoards.colRvol')}
                  </SortableTh>
                  <th
                    scope="col"
                    className="hidden px-2.5 py-2 text-left text-[11px] font-medium text-muted-foreground xl:table-cell"
                  >
                    {t('market.overviewBoards.colDayRange')}
                  </th>
                  <th
                    scope="col"
                    className="w-24 px-3 py-2 text-right text-[11px] font-medium text-muted-foreground"
                  >
                    {t('market.overviewBoards.colChart')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50 text-[12.5px]">
                {loading && filteredAndSortedRows.length === 0 ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={8} className="px-3 py-2.5">
                        <Skeleton className="h-5 w-full rounded" />
                      </td>
                    </tr>
                  ))
                ) : filteredAndSortedRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-[12.5px] text-muted-foreground">
                      {activeTab === 'watchlist'
                        ? t('market.overviewBoards.emptyWatchlistTable')
                        : filterQuery.trim()
                          ? t('market.overviewBoards.emptyFilterMatches', { query: filterQuery.trim() })
                          : t('market.overviewBoards.emptyQuotes')}
                    </td>
                  </tr>
                ) : (
                  filteredAndSortedRows.map((row) => (
                    <tr
                      key={`${row.key}-${row.barId ?? ''}`}
                      onClick={() => openRowDetail(row)}
                      className="group cursor-pointer transition-colors hover:bg-muted/45"
                    >
                      <td className="px-2 py-2 text-center">
                        <WatchlistStarButton assetClass={row.assetClass} symbol={row.symbol} />
                      </td>
                      <td className="max-w-[260px] px-2.5 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 font-mono text-[13px] font-semibold text-foreground group-hover:text-primary">
                            {row.symbol}
                          </span>
                          <AssetTagBadge tag={row.tag} />
                          {row.name && row.name !== row.symbol && (
                            <span className="min-w-0 truncate text-[12px] text-muted-foreground">
                              {row.name}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono text-[13px] font-medium tabular-nums text-foreground">
                        {formatBoardPrice(row.price)}
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <PctChangePill pct={row.changePct} />
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono text-[12px] tabular-nums text-foreground/85">
                        {formatCompactDollarVol(row.dollarVolume)}
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <RvolBadge value={row.relativeVolume} />
                      </td>
                      <td className="hidden px-2.5 py-2 xl:table-cell">
                        <DayRangeBar low={row.low} high={row.high} price={row.price} />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            openRowDetail(row)
                          }}
                          className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background/80 px-2 py-1 font-mono text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <span>{t('market.overviewBoards.klineBtn')}</span>
                          <ArrowUpRight className="size-3" aria-hidden />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  )
}

function HighlightCard({
  title,
  subtitle,
  moreLabel,
  emptyLabel,
  rows,
  loading,
  showVolume = false,
  showTag = false,
  onMore,
  onSelectRow,
}: {
  title: string
  subtitle: string
  moreLabel: string
  emptyLabel: string
  rows: UnifiedBoardRow[]
  loading: boolean
  showVolume?: boolean
  showTag?: boolean
  onMore: () => void
  onSelectRow: (row: UnifiedBoardRow) => void
}) {
  return (
    <div className="oa-data-surface flex min-w-0 flex-col rounded-xl border p-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <h2 className="truncate text-[12.5px] font-semibold text-foreground">{title}</h2>
          <span className="hidden truncate text-[10.5px] text-muted-foreground 2xl:inline">
            {subtitle}
          </span>
        </div>
        <button
          type="button"
          onClick={onMore}
          className="shrink-0 text-[11px] font-medium text-muted-foreground transition-colors hover:text-primary"
        >
          {moreLabel}
        </button>
      </div>

      <div className="flex flex-col gap-0.5">
        {loading && rows.length === 0 ? (
          Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="my-0.5 h-7 w-full rounded" />
          ))
        ) : rows.length === 0 ? (
          <div className="px-1.5 py-4 text-center text-[11.5px] text-muted-foreground">
            {emptyLabel}
          </div>
        ) : (
          rows.map((row) => (
            <button
              key={`${row.key}-${row.barId ?? ''}`}
              type="button"
              onClick={() => onSelectRow(row)}
              className="group flex w-full min-w-0 items-center justify-between gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                <span className="shrink-0 whitespace-nowrap font-mono text-[12px] font-semibold text-foreground group-hover:text-primary">
                  {row.symbol}
                </span>
                {showTag && <AssetTagBadge tag={row.tag} />}
                {row.name && row.name !== row.symbol ? (
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                    {row.name}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {showVolume && row.dollarVolume != null ? (
                  <span className="hidden shrink-0 whitespace-nowrap font-mono text-[10.5px] tabular-nums text-muted-foreground sm:inline">
                    {formatCompactDollarVol(row.dollarVolume)}
                  </span>
                ) : null}
                <span className="shrink-0 whitespace-nowrap font-mono text-[11.5px] font-medium tabular-nums text-foreground">
                  {formatBoardPrice(row.price)}
                </span>
                <PctChangePill pct={row.changePct} size="xs" />
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  )
}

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

function SectorsTableView({
  sectors,
  loading,
  sortField,
  sortDir,
  onSort,
  onOpenSectorEtf,
  onOpenRotationBoard,
}: {
  sectors: SectorRotationRow[]
  loading: boolean
  sortField: BoardSortField | null
  sortDir: BoardSortDir
  onSort: (field: BoardSortField) => void
  onOpenSectorEtf: (symbol: string) => void
  onOpenRotationBoard: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-3 py-1.5 text-[11.5px] text-muted-foreground">
        <span>{t('market.overviewBoards.sectorsBannerHint')}</span>
        <button
          type="button"
          onClick={onOpenRotationBoard}
          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
        >
          <Compass className="size-3.5" aria-hidden />
          <span>{t('market.overviewBoards.fullRotationLink')}</span>
        </button>
      </div>
      <table className="w-full min-w-[680px] border-collapse text-left">
        <thead className="sticky top-0 z-10 border-b border-border/80 bg-card/95 backdrop-blur-xs">
          <tr>
            <th scope="col" className="w-9 px-2 py-2 text-center text-[11px] font-medium text-muted-foreground">
              ★
            </th>
            <SortableTh
              field="symbol"
              activeField={sortField}
              direction={sortDir}
              onSort={onSort}
              align="left"
            >
              {t('market.overviewBoards.colSectorEtf')}
            </SortableTh>
            <SortableTh
              field="changePct"
              activeField={sortField}
              direction={sortDir}
              onSort={onSort}
            >
              {t('market.overviewBoards.colReturn1d')}
            </SortableTh>
            <th scope="col" className="px-2.5 py-2 text-right text-[11px] font-medium text-muted-foreground">
              {t('market.overviewBoards.colReturn1w')}
            </th>
            <th scope="col" className="px-2.5 py-2 text-right text-[11px] font-medium text-muted-foreground">
              {t('market.overviewBoards.colReturn1m')}
            </th>
            <SortableTh
              field="dollarVolume"
              activeField={sortField}
              direction={sortDir}
              onSort={onSort}
            >
              {t('market.overviewBoards.colDollarVol')}
            </SortableTh>
            <SortableTh
              field="relativeVolume"
              activeField={sortField}
              direction={sortDir}
              onSort={onSort}
            >
              {t('market.overviewBoards.colRvol')}
            </SortableTh>
            <th scope="col" className="w-24 px-3 py-2 text-right text-[11px] font-medium text-muted-foreground">
              {t('market.overviewBoards.colChart')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/50 text-[12.5px]">
          {loading && sectors.length === 0 ? (
            Array.from({ length: 6 }).map((_, i) => (
              <tr key={i}>
                <td colSpan={8} className="px-3 py-2.5">
                  <Skeleton className="h-5 w-full rounded" />
                </td>
              </tr>
            ))
          ) : sectors.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-4 py-10 text-center text-[12.5px] text-muted-foreground">
                {t('market.overviewBoards.emptySectors')}
              </td>
            </tr>
          ) : (
            sectors.map((s) => {
              const r1d = s.returns?.['1D'] != null ? s.returns['1D'] * 100 : null
              const r1w = s.returns?.['1W'] != null ? s.returns['1W'] * 100 : null
              const r1m = s.returns?.['1M'] != null ? s.returns['1M'] * 100 : null
              const sectorKey = SECTOR_LABEL_KEYS[s.symbol.toUpperCase() as keyof typeof SECTOR_LABEL_KEYS]
              const sectorName = sectorKey ? t(sectorKey) : s.sector
              return (
                <tr
                  key={s.symbol}
                  onClick={() => onOpenSectorEtf(s.symbol)}
                  className="group cursor-pointer transition-colors hover:bg-muted/45"
                >
                  <td className="px-2 py-2 text-center">
                    <WatchlistStarButton assetClass="equity" symbol={s.symbol} />
                  </td>
                  <td className="px-2.5 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-mono text-[13px] font-semibold text-foreground group-hover:text-primary">
                        {s.symbol}
                      </span>
                      <AssetTagBadge tag="SECTOR" />
                      <span className="truncate text-[12px] text-muted-foreground">{sectorName}</span>
                    </div>
                  </td>
                  <td className="px-2.5 py-2 text-right">
                    <PctChangePill pct={r1d} />
                  </td>
                  <td
                    className={`px-2.5 py-2 text-right font-mono text-[12px] tabular-nums ${
                      r1w != null && r1w > 0
                        ? 'text-success'
                        : r1w != null && r1w < 0
                          ? 'text-destructive'
                          : 'text-muted-foreground'
                    }`}
                  >
                    {formatBoardPct(r1w)}
                  </td>
                  <td
                    className={`px-2.5 py-2 text-right font-mono text-[12px] tabular-nums ${
                      r1m != null && r1m > 0
                        ? 'text-success'
                        : r1m != null && r1m < 0
                          ? 'text-destructive'
                          : 'text-muted-foreground'
                    }`}
                  >
                    {formatBoardPct(r1m)}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-[12px] tabular-nums text-foreground/85">
                    {formatCompactDollarVol(s.dollar_volume)}
                  </td>
                  <td className="px-2.5 py-2 text-right">
                    <RvolBadge value={s.rvol} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenSectorEtf(s.symbol)
                      }}
                      className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background/80 px-2 py-1 font-mono text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                    >
                      <span>{t('market.overviewBoards.klineBtn')}</span>
                      <ArrowUpRight className="size-3" aria-hidden />
                    </button>
                  </td>
                </tr>
              )
            })
          )}
        </tbody>
      </table>
    </div>
  )
}
