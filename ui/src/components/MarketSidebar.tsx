import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { Bot, ChevronDown, Database, X } from 'lucide-react'
import { type AssetClass, type BarSourceCandidate } from '../api/market'
import { useDatafeedCatalog } from '../live/datafeed-catalog'
import { useNewsfeedCatalog } from '../live/newsfeed-catalog'
import { useAssetSearch } from './market/useAssetSearch'
import { useWorkspace } from '../tabs/store'
import { useWatchlist } from '../tabs/watchlist-store'
import { getFocusedTab, type ViewSpec } from '../tabs/types'
import { SidebarRow } from './SidebarRow'
import { SidebarSectionHeader } from './SidebarSectionHeader'
import { Spinner } from './StateViews'
import { Button } from './ui/button'
import { inputClass, isImeComposing } from './form'
import { parseCnAshareSymbol } from '../pages/market/overview/useMarketBoardsData'
import { NewsMarketNavigation } from './market/NewsMarketNavigation.js'

const ASSET_CLASS_COLORS: Record<string, string> = {
  equity: 'bg-primary/15 text-primary',
  crypto: 'bg-warning/15 text-warning',
  currency: 'bg-success/15 text-success',
  commodity: 'bg-ai-action/15 text-ai-action',
  unknown: 'bg-muted text-muted-foreground',
}

const CAPABILITY_COLOR: Record<string, string> = {
  realtime: 'text-success', iex: 'text-primary', delayed: 'text-muted-foreground',
  subscription: 'text-warning', free: 'text-muted-foreground',
}

/** A crypto venue's "AAPL" is synthetic — the route segment still needs a valid
 *  asset class, so map 'unknown' to a sane default. */
function routeAssetClass(c: BarSourceCandidate['assetClass']): AssetClass {
  return c === 'unknown' ? 'equity' : c
}

/**
 * Market sidebar — search + browse + watchlist. Modelled after VS Code's
 * Extension Marketplace: the sidebar IS the search panel, results land
 * inline, clicking opens a market-detail tab in the editor area. Pinning
 * an asset (via the ⭐ button on the detail page) adds it to the
 * watchlist below.
 *
 * Search results are debounced 300ms.
 */
export function MarketSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [watchlistOpen, setWatchlistOpen] = useState(true)
  // Shared with the main search box — one search logic, no drift.
  const { results, loading } = useAssetSearch(query)
  const { sources: datafeedSources, bindings } = useDatafeedCatalog()
  const eastmoneyEnabled = datafeedSources.some((s) => s.id === 'eastmoney' && s.enabled)
  const { sources: newsfeedSources, rssFeeds: newsRssFeeds } = useNewsfeedCatalog()
  const activeFeedCount = datafeedSources.filter((s) => s.active).length
  const brokenFeedCount = datafeedSources.filter((s) => s.enabled && s.health.status === 'broken').length
  const activeNewsfeedCount = newsfeedSources.filter((s) => s.active).length + newsRssFeeds.filter((f) => f.active).length
  const brokenNewsfeedCount =
    newsfeedSources.filter((s) => s.enabled && s.health.status === 'broken').length +
    newsRssFeeds.filter((f) => f.enabled && f.health.status === 'broken').length
  const [highlight, setHighlight] = useState(0)

  useEffect(() => {
    setHighlight(0)
  }, [results])

  const watchlist = useWatchlist((s) => s.entries)
  const removeFromWatchlist = useWatchlist((s) => s.remove)
  const syncBoundAssets = useWatchlist((s) => s.syncBoundAssets)

  useEffect(() => {
    if (bindings.length > 0) syncBoundAssets(bindings)
  }, [bindings, syncBoundAssets])

  const bindingByKey = useMemo(() => {
    const map = new Map<string, (typeof bindings)[number]>()
    for (const b of bindings) {
      map.set(`${b.assetClass}:${b.symbol.toLowerCase()}`, b)
    }
    return map
  }, [bindings])
  const openTab = useWorkspace((s) => s.openOrFocus)
  const openOrFocus = (spec: ViewSpec) => {
    openTab(spec)
    onNavigate?.()
  }

  const focusedSpec = useWorkspace((state) => getFocusedTab(state)?.spec)
  const isFocused = (kind: ViewSpec['kind']) => focusedSpec?.kind === kind
  const isFocusedDetail = (assetClass: string, symbol: string, source?: string) =>
    focusedSpec?.kind === 'market-detail' &&
    focusedSpec.params.assetClass === assetClass &&
    focusedSpec.params.symbol === symbol &&
    (source === undefined || focusedSpec.params.source === source)

  const handleSelectResult = (c: BarSourceCandidate) => {
    if (!c.symbol) return
    // Open the chart on THIS exact provider (source = barId).
    openOrFocus({ kind: 'market-detail', params: { assetClass: routeAssetClass(c.assetClass), symbol: c.symbol, source: c.barId } })
  }

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      if (!query) return
      event.preventDefault()
      setQuery('')
      return
    }
    if (loading || results.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setHighlight((current) => Math.min(current + 1, results.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlight((current) => Math.max(current - 1, 0))
    } else if (event.key === 'Enter') {
      if (isImeComposing(event)) return
      event.preventDefault()
      handleSelectResult(results[highlight])
    }
  }

  return (
    <div className="flex flex-col gap-1 h-full overflow-hidden">
      {/* Search box */}
      <div className="px-3 pt-2 shrink-0">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={t('market.searchPlaceholder')}
          aria-label={t('market.searchPlaceholder')}
          className={`${inputClass} px-2.5 text-[13px]`}
        />
      </div>

      <div className="flex-1 overflow-y-auto min-h-0 pb-4">
        {/* Search results — only when query is non-empty */}
        {query.trim() && (
          <>
            <SidebarSectionHeader>
              {t('market.searchResults')}{loading ? ` (${t('common.searching')})` : results.length ? ` (${results.length})` : ''}
            </SidebarSectionHeader>
            {loading && (
              <div className="flex items-center gap-2 px-3 py-2 text-[12px] leading-[18px] text-muted-foreground">
                <Spinner size="sm" />
                <span>{t('common.searching')}</span>
              </div>
            )}
            {!loading && results.length === 0 && (
              <div className="px-3 py-1.5 space-y-1">
                <p className="text-[12px] leading-relaxed text-muted-foreground">{t('market.noMatches')}</p>
                <button
                  type="button"
                  onClick={() => {
                    const sym = query.trim().toUpperCase()
                    if (!sym) return
                    setQuery('')
                    openOrFocus({ kind: 'market-detail', params: { assetClass: 'equity', symbol: sym } })
                  }}
                  className="flex w-full items-center gap-1.5 rounded-md border border-dashed border-primary/40 bg-primary/5 px-2.5 py-1.5 text-left text-[12px] font-medium text-primary hover:bg-primary/10 transition-colors cursor-pointer"
                >
                  <Bot className="size-3.5 shrink-0" aria-hidden />
                  <span className="leading-snug">{t('market.openAndConnectScraper', { symbol: query.trim() })}</span>
                </button>
              </div>
            )}
            {results.map((c, index) => (
              <div
                key={c.barId}
                data-keyboard-highlighted={index === highlight ? 'true' : 'false'}
                onMouseEnter={() => setHighlight(index)}
                className={index === highlight ? 'bg-muted/70' : undefined}
              >
                <SidebarRow
                  label={
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono font-semibold shrink-0">{c.symbol}</span>
                      {c.name && <span className="text-muted-foreground truncate">{c.name}</span>}
                    </span>
                  }
                  active={isFocusedDetail(routeAssetClass(c.assetClass), c.symbol, c.barId)}
                  onClick={() => handleSelectResult(c)}
                  trail={<SourceTrail c={c} />}
                />
              </div>
            ))}
          </>
        )}

        <NewsMarketNavigation
          active={isFocused('news')}
          category={focusedSpec?.kind === 'news' ? focusedSpec.params.category ?? null : null}
          onSelect={(category) => {
            const next = new URLSearchParams()
            if (focusedSpec?.kind === 'news' && focusedSpec.params.view) next.set('view', focusedSpec.params.view)
            if (category) next.set('category', category)
            else next.delete('category')
            navigate({ pathname: '/market/news', search: next.toString() })
            onNavigate?.()
          }}
          newsfeedsActive={isFocused('market-newsfeeds')}
          activeNewsfeedCount={activeNewsfeedCount}
          brokenNewsfeedCount={brokenNewsfeedCount}
          onOpenNewsfeeds={() => openOrFocus({ kind: 'market-newsfeeds', params: {} })}
        />
        <MarketSection label={t('market.marketsSection')}>
          <SidebarRow
            label={t('market.browseMarkets')}
            active={isFocused('market-list')}
            onClick={() => openOrFocus({ kind: 'market-list', params: {} })}
          />
          <SidebarRow
            label={
              <span className="flex items-center gap-1.5 min-w-0">
                <Database className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{t('market.datafeedsNav')}</span>
              </span>
            }
            active={isFocused('market-datafeeds')}
            onClick={() => openOrFocus({ kind: 'market-datafeeds', params: {} })}
            trail={
              <span className="flex items-center gap-1.5 shrink-0">
                {brokenFeedCount > 0 && (
                  <span
                    className="size-2 rounded-full bg-destructive"
                    title={t('market.datafeedBrokenBanner', { count: brokenFeedCount })}
                    aria-label={t('market.datafeedBrokenBanner', { count: brokenFeedCount })}
                  />
                )}
                {activeFeedCount > 0 && (
                  <span className="text-[11px] tabular-nums text-muted-foreground">{activeFeedCount}</span>
                )}
              </span>
            }
          />
          <Collapsible open={watchlistOpen} onOpenChange={setWatchlistOpen}>
            <CollapsibleTrigger aria-label={t('market.watchlist')} className="oa-nav-row group mx-2 flex min-h-10 w-[calc(100%-1rem)] items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] leading-[18px] text-sidebar-foreground hover:bg-sidebar-accent/60 focus-visible:outline-2 focus-visible:outline-ring md:min-h-8">
              <span>{t('market.watchlist')}</span>
              {watchlist.length > 0 && <span className="text-[11px] tabular-nums text-muted-foreground">{watchlist.length}</span>}
              <ChevronDown aria-hidden className="ml-auto size-3.5 text-muted-foreground transition-transform duration-[180ms] group-aria-[expanded=false]:-rotate-90 motion-reduce:transition-none" />
            </CollapsibleTrigger>
            <CollapsibleContent aria-hidden={!watchlistOpen} inert={!watchlistOpen}>
              <div className="ml-3 border-l border-border/50">
                {watchlist.length === 0 ? (
                  <p className="px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
                    {t('market.emptyWatchlistHint')}
                  </p>
                ) : (
                  watchlist.map((entry) => {
                    const binding = bindingByKey.get(`${entry.assetClass}:${entry.symbol.toLowerCase()}`)
                    const cnAshare = !binding && entry.assetClass === 'equity' ? parseCnAshareSymbol(entry.symbol) : null
                    const inferredSource =
                      binding?.barId
                      ?? (cnAshare && (eastmoneyEnabled || /^[01]\.\d{6}$/.test(entry.symbol.trim()))
                        ? `eastmoney|${cnAshare.secid}`
                        : undefined)
                    const dotColor = binding
                      ? binding.health.status === 'healthy'
                        ? 'bg-success'
                        : binding.health.status === 'broken'
                          ? 'bg-destructive'
                          : 'bg-muted-foreground/50'
                      : null
                    return (
                      <SidebarRow
                        key={`${entry.assetClass}:${entry.symbol}`}
                        title={binding ? `${entry.symbol}${binding.displayName ? ` · ${binding.displayName}` : ''} · ${binding.barId}` : undefined}
                        label={
                          binding ? (
                            <span className="flex items-center gap-1.5 min-w-0">
                              <span className={`size-1.5 rounded-full shrink-0 ${dotColor}`} aria-hidden />
                              <span className="text-[12.5px] font-medium tabular-nums shrink-0">{entry.symbol}</span>
                              {binding.displayName && (
                                <span className="text-[12px] text-muted-foreground truncate">{binding.displayName}</span>
                              )}
                            </span>
                          ) : (
                            <span className="text-[12.5px] font-medium tabular-nums truncate">{entry.symbol}</span>
                          )
                        }
                        active={
                          inferredSource
                            ? isFocusedDetail(entry.assetClass, entry.symbol, inferredSource) || isFocusedDetail(entry.assetClass, entry.symbol)
                            : isFocusedDetail(entry.assetClass, entry.symbol)
                        }
                        onClick={() =>
                          openOrFocus({
                            kind: 'market-detail',
                            params: inferredSource
                              ? { assetClass: entry.assetClass, symbol: entry.symbol, source: inferredSource }
                              : { assetClass: entry.assetClass, symbol: entry.symbol },
                          })
                        }
                        trail={
                          <>
                            {!binding && <AssetClassChip cls={entry.assetClass} />}
                            <Button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                removeFromWatchlist(entry.assetClass, entry.symbol)
                              }}
                              variant="ghost"
                              size="icon-xs"
                              className="size-5 text-muted-foreground/55 hover:text-destructive focus-visible:text-destructive"
                              aria-label={t('market.removeFromWatchlist', { symbol: entry.symbol })}
                            >
                              <X className="size-3" aria-hidden />
                            </Button>
                          </>
                        }
                      />
                    )
                  })
                )}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </MarketSection>
        <MarketSection label={t('market.analyticsSection')}>
          <SidebarRow
            label={t('market.boardMovers')}
            active={focusedSpec?.kind === 'market-board' && focusedSpec.params.board === 'movers'}
            onClick={() => openOrFocus({ kind: 'market-board', params: { board: 'movers' } })}
          />
          <SidebarRow
            label={t('market.sectorRotation')}
            active={isFocused('market-rotation')}
            onClick={() => openOrFocus({ kind: 'market-rotation', params: {} })}
          />
          <SidebarRow
            label={t('market.boardTermStructure')}
            active={focusedSpec?.kind === 'market-board' && focusedSpec.params.board === 'term-structure'}
            onClick={() => openOrFocus({ kind: 'market-board', params: { board: 'term-structure' } })}
          />
        </MarketSection>
        <MarketSection label={t('market.macroSection')}>
          <SidebarRow
            label={t('market.boardCalendar')}
            active={focusedSpec?.kind === 'market-board' && focusedSpec.params.board === 'calendar'}
            onClick={() => openOrFocus({ kind: 'market-board', params: { board: 'calendar' } })}
          />
          <SidebarRow
            label={t('market.boardMacro')}
            active={focusedSpec?.kind === 'market-board' && focusedSpec.params.board === 'macro'}
            onClick={() => openOrFocus({ kind: 'market-board', params: { board: 'macro' } })}
          />
          <SidebarRow
            label={t('market.boardGlobalMacro')}
            active={focusedSpec?.kind === 'market-board' && focusedSpec.params.board === 'global-macro'}
            onClick={() => openOrFocus({ kind: 'market-board', params: { board: 'global-macro' } })}
          />
          <SidebarRow
            label={t('market.boardFed')}
            active={focusedSpec?.kind === 'market-board' && focusedSpec.params.board === 'fed'}
            onClick={() => openOrFocus({ kind: 'market-board', params: { board: 'fed' } })}
          />
          <SidebarRow
            label={t('market.boardShipping')}
            active={focusedSpec?.kind === 'market-board' && focusedSpec.params.board === 'shipping'}
            onClick={() => openOrFocus({ kind: 'market-board', params: { board: 'shipping' } })}
          />
        </MarketSection>
      </div>
    </div>
  )
}

function MarketSection({ label, children, count }: {
  label: string
  children: ReactNode
  count?: number
}) {
  return (
    <section role="group" aria-label={label} className="mt-3">
      <SidebarSectionHeader hierarchy trailing={count ? <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span> : undefined}>
        {label}
      </SidebarSectionHeader>
      <div className="ml-3">{children}</div>
    </section>
  )
}

function AssetClassChip({ cls }: { cls: string }) {
  return (
    <span className={`shrink-0 rounded-sm px-1 font-mono text-[10px] leading-[14px] ${ASSET_CLASS_COLORS[cls] ?? ASSET_CLASS_COLORS.unknown}`}>
      {cls}
    </span>
  )
}

/** Explicit provider + freshness + asset class for a search hit — this is how
 *  same-symbol sources are disambiguated (TradingView-style). */
function SourceTrail({ c }: { c: BarSourceCandidate }) {
  // Provider is the disambiguator; keep it compact so the ticker is never
  // crushed. (Asset class is shown in the wider main search box, not here.)
  return (
    <span className="flex shrink-0 items-center gap-1" title={`${c.barId}${c.barCapability ? `, ${c.barCapability}` : ''}`}>
      <span className="text-[10px] text-foreground/75 font-medium truncate max-w-[96px]">{c.sourceId}</span>
      {c.barCapability && (
        <span className={`text-[9px] ${CAPABILITY_COLOR[c.barCapability] ?? 'text-muted-foreground'}`}>{c.barCapability}</span>
      )}
    </span>
  )
}
