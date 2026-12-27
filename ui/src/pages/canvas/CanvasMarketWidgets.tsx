import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { ExternalLink, Flame, Grid3X3, Newspaper, Plus, Radar } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { datafeedApi, type DatafeedQuoteValues } from '../../api/datafeed'
import type { AssetClass } from '../../api/market'
import { AssetTagBadge, PctChangePill } from '../market/overview/MarketBoardPrimitives'
import {
  formatBoardPct,
  formatBoardPrice,
  useMarketBoardsData,
  type UnifiedBoardRow,
} from '../market/overview/useMarketBoardsData'
import {
  formatCompactNewsTime,
  useLiveMarketNews,
} from '../market/overview/useMarketOverviewData'
import { useTradingCanvasStore } from './store'
import {
  cycleCanvasChannel,
  getCanvasChannelMeta,
  inferCanvasAssetTag,
  inferCanvasBarId,
  type CanvasChannelColor,
  type HeatmapComponentProperties,
  type HeatmapInstanceNode,
  type ScannerComponentProperties,
  type ScannerInstanceNode,
  type WireInstanceNode,
} from './types'

const SECTOR_I18N_MAP: Record<string, string> = {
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
}

function buildWidgetHeatStyle(changePct: number | null | undefined, maxAbs = 4.5): CSSProperties {
  if (changePct == null || !Number.isFinite(changePct) || Math.abs(changePct) < 0.03) {
    return {
      backgroundColor: 'var(--secondary)',
      borderColor: 'var(--border)',
    }
  }
  const clamped = Math.max(-maxAbs, Math.min(maxAbs, changePct))
  const ratio = Math.abs(clamped) / maxAbs
  const toneVar = clamped > 0 ? 'var(--success)' : 'var(--destructive)'
  const bgMix = (11 + ratio * 28).toFixed(1)
  const borderMix = (24 + ratio * 40).toFixed(1)
  return {
    backgroundColor: `color-mix(in srgb, ${toneVar} ${bgMix}%, var(--card))`,
    borderColor: `color-mix(in srgb, ${toneVar} ${borderMix}%, var(--border))`,
  }
}

function WidgetChannelDotButton({
  nodeId,
  channel,
  onCycle,
}: {
  nodeId: string
  channel: CanvasChannelColor
  onCycle: () => void
}) {
  const { t } = useTranslation()
  const meta = getCanvasChannelMeta(channel)
  const label = `${t('canvas.channelLabel')}: ${
    channel === 'none' ? t('canvas.channelNone') : meta.label
  }`

  return (
    <button
      type="button"
      data-testid={`canvas-channel-dot-${nodeId}`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onCycle()
      }}
      title={label}
      aria-label={label}
      className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-accent focus-visible:outline-none ${
        channel !== 'none' ? `ring-2 ${meta.ringClass}` : ''
      }`}
    >
      <span className={`size-2.5 rounded-full ${meta.dotClass}`} />
    </button>
  )
}

interface BroadcastAssetPayload {
  symbol: string
  name: string
  assetClass: AssetClass
  barId?: string
  tag: string
}

// ==================== A-Share Watchlist Live Quote Routing & Enrichment ====================

export interface ParsedCanvasAshareSymbol {
  readonly code: string
  readonly marketPrefix: '0' | '1'
  readonly cleanSymbol: string
  readonly secid: string
  readonly ticker: string
}

export function parseCanvasAshareSymbol(rawSymbol: string): ParsedCanvasAshareSymbol | null {
  const stripped = rawSymbol
    .trim()
    .replace(/^[a-z0-9_-]+\|/i, '')
    .trim()
    .toUpperCase()
  if (!stripped) return null

  const sz = /^(\d{6})\.SZ$/.exec(stripped)
  if (sz) {
    const code = sz[1]!
    return {
      code,
      marketPrefix: '0',
      cleanSymbol: `${code}.SZ`,
      secid: `0.${code}`,
      ticker: `${code}.SZ`,
    }
  }

  const sh = /^(\d{6})\.(SH|SS)$/.exec(stripped)
  if (sh) {
    const code = sh[1]!
    return {
      code,
      marketPrefix: '1',
      cleanSymbol: `${code}.${sh[2]!}`,
      secid: `1.${code}`,
      ticker: `${code}.SH`,
    }
  }

  const bj = /^(\d{6})\.BJ$/.exec(stripped)
  if (bj) {
    const code = bj[1]!
    return {
      code,
      marketPrefix: '0',
      cleanSymbol: `${code}.BJ`,
      secid: `0.${code}`,
      ticker: `${code}.BJ`,
    }
  }

  const sec = /^([01])\.(\d{6})$/.exec(stripped)
  if (sec) {
    const marketPrefix = sec[1]! as '0' | '1'
    const code = sec[2]!
    return {
      code,
      marketPrefix,
      cleanSymbol: `${marketPrefix}.${code}`,
      secid: `${marketPrefix}.${code}`,
      ticker: `${code}.${marketPrefix === '1' ? 'SH' : 'SZ'}`,
    }
  }

  return null
}

export function buildCanvasWatchlistQuoteId(
  symbol: string,
  assetClass: AssetClass = 'equity',
): string {
  const ashare = parseCanvasAshareSymbol(symbol)
  if (ashare) {
    return `eastmoney|${ashare.cleanSymbol}`
  }
  const upper = symbol.trim().toUpperCase()
  if (assetClass === 'currency') {
    const cleanFx = upper.replace(/\//g, '')
    return `yfinance|${cleanFx.endsWith('=X') ? cleanFx : `${cleanFx}=X`}`
  }
  if (assetClass === 'crypto') {
    const cleanCrypto = upper.replace(/\//g, '-')
    const yahooCrypto = cleanCrypto.includes('-')
      ? cleanCrypto
      : cleanCrypto.endsWith('USDT') && cleanCrypto.length > 4
        ? `${cleanCrypto.slice(0, -4)}-USD`
        : `${cleanCrypto}-USD`
    return `yfinance|${yahooCrypto}`
  }
  return `yfinance|${upper}`
}

export function canvasQuoteLookupKeys(idOrSymbol: string): string[] {
  const trimmed = idOrSymbol.trim()
  if (!trimmed) return []
  const keys = new Set<string>([trimmed.toLowerCase()])
  const ashare = parseCanvasAshareSymbol(trimmed)
  if (ashare) {
    keys.add(`ashare:${ashare.marketPrefix}.${ashare.code}`)
    keys.add(`eastmoney|${ashare.cleanSymbol.toLowerCase()}`)
    keys.add(`eastmoney|${ashare.secid.toLowerCase()}`)
    keys.add(`eastmoney|${ashare.ticker.toLowerCase()}`)
    keys.add(ashare.cleanSymbol.toLowerCase())
    keys.add(ashare.secid.toLowerCase())
    keys.add(ashare.ticker.toLowerCase())
  }
  return [...keys]
}

export function indexCanvasQuoteResponses(
  items: ReadonlyArray<{ s: 'ok' | 'error'; n: string; v?: DatafeedQuoteValues }>,
): Map<string, DatafeedQuoteValues> {
  const map = new Map<string, DatafeedQuoteValues>()
  for (const item of items) {
    if (item.s !== 'ok' || !item.v) continue
    for (const key of canvasQuoteLookupKeys(item.n)) {
      map.set(key, item.v)
    }
    if (typeof item.v.short_name === 'string' && item.v.short_name.trim()) {
      for (const key of canvasQuoteLookupKeys(item.v.short_name)) {
        if (!map.has(key)) map.set(key, item.v)
      }
    }
  }
  return map
}

export function lookupCanvasQuoteForSymbol(
  quoteMap: ReadonlyMap<string, DatafeedQuoteValues>,
  symbol: string,
): DatafeedQuoteValues | undefined {
  for (const key of canvasQuoteLookupKeys(symbol)) {
    const hit = quoteMap.get(key)
    if (hit) return hit
  }
  return undefined
}

function finiteQuoteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * Ensures A-share rows (`*.SZ`, `*.SH`, `*.SS`, `*.BJ`, `0.xxxxxx`, `1.xxxxxx`) in
 * Canvas Scanner & Watchlist Quick-Drops route to `eastmoney|<symbol>` instead of
 * `yfinance|<symbol>` and match returned quotes whether `n` is `eastmoney|000858.SZ`
 * or `eastmoney|0.000858`.
 */
export function useCanvasEnrichedBoardRows(
  rows: readonly UnifiedBoardRow[],
): UnifiedBoardRow[] {
  const [ashareQuotes, setAshareQuotes] = useState<Map<string, DatafeedQuoteValues>>(
    () => new Map(),
  )

  const missingSignature = useMemo(() => {
    const ids: string[] = []
    for (const row of rows) {
      const ashare = parseCanvasAshareSymbol(row.symbol)
      if (!ashare) continue
      if (row.price == null || row.changePct == null) {
        ids.push(`eastmoney|${ashare.cleanSymbol}`)
      }
    }
    return [...new Set(ids)].join(',')
  }, [rows])

  useEffect(() => {
    if (!missingSignature) return
    const requestedIds = missingSignature.split(',').filter(Boolean)
    if (requestedIds.length === 0) return

    let alive = true

    const fetchAshareBatch = async () => {
      try {
        const res = await datafeedApi.quotes(requestedIds)
        if (!alive || res?.s !== 'ok' || !Array.isArray(res.d)) return
        const indexed = indexCanvasQuoteResponses(res.d)

        // Fallback to `eastmoney|<secid>` (e.g. demo MSW quote book) for any symbol that errored on ticker form
        const secidFallbacks: string[] = []
        for (const reqId of requestedIds) {
          if (!lookupCanvasQuoteForSymbol(indexed, reqId)) {
            const parsed = parseCanvasAshareSymbol(reqId)
            if (parsed) {
              const secidId = `eastmoney|${parsed.secid}`
              if (secidId.toLowerCase() !== reqId.toLowerCase()) {
                secidFallbacks.push(secidId)
              }
            }
          }
        }

        if (secidFallbacks.length > 0) {
          const fallbackRes = await datafeedApi
            .quotes([...new Set(secidFallbacks)])
            .catch(() => null)
          if (alive && fallbackRes?.s === 'ok' && Array.isArray(fallbackRes.d)) {
            const extra = indexCanvasQuoteResponses(fallbackRes.d)
            for (const [k, v] of extra) {
              if (!indexed.has(k)) indexed.set(k, v)
            }
          }
        }

        if (!alive || indexed.size === 0) return
        setAshareQuotes((prev) => {
          const next = new Map(prev)
          for (const [k, v] of indexed) next.set(k, v)
          return next
        })
      } catch {
        // Silently retain existing row values on transient quote error
      }
    }

    void fetchAshareBatch()
    return () => {
      alive = false
    }
  }, [missingSignature])

  return useMemo(() => {
    return rows.map((row) => {
      const ashare = parseCanvasAshareSymbol(row.symbol)
      if (!ashare) return row

      const q = lookupCanvasQuoteForSymbol(ashareQuotes, row.symbol)
      const needsEastmoneyRouting =
        row.sourceId !== 'eastmoney'
        || !row.barId
        || row.barId.startsWith('yfinance|')
        || row.tag !== 'CN-A'

      if (!q && !needsEastmoneyRouting) return row

      const barId =
        row.barId && row.barId.startsWith('eastmoney|')
          ? row.barId
          : `eastmoney|${ashare.secid}`

      return {
        ...row,
        barId,
        sourceId: 'eastmoney',
        tag: 'CN-A',
        name:
          q?.description?.trim() && row.name === row.symbol
            ? q.description.trim()
            : row.name || q?.description?.trim() || row.symbol,
        price: row.price ?? finiteQuoteNum(q?.lp),
        change: row.change ?? finiteQuoteNum(q?.ch),
        changePct: row.changePct ?? finiteQuoteNum(q?.chp),
        volume: row.volume ?? finiteQuoteNum(q?.volume),
        dollarVolume: row.dollarVolume ?? finiteQuoteNum(q?.dollar_volume),
        relativeVolume: row.relativeVolume ?? finiteQuoteNum(q?.relative_volume),
        marketCap: row.marketCap ?? finiteQuoteNum(q?.market_cap),
        high: row.high ?? finiteQuoteNum(q?.high_price),
        low: row.low ?? finiteQuoteNum(q?.low_price),
      }
    })
  }, [rows, ashareQuotes])
}

// ==================== 1. Live Movers Scanner Widget ====================

export const CanvasScannerWidget = memo(function CanvasScannerWidget({
  node,
}: {
  node: ScannerInstanceNode
}) {
  const { t } = useTranslation()
  const props = node.componentProperties
  const boards = useMarketBoardsData()
  const updateInstanceProps = useTradingCanvasStore((s) => s.updateInstanceProps)
  const broadcastChannelAsset = useTradingCanvasStore((s) => s.broadcastChannelAsset)
  const addKlineFrame = useTradingCanvasStore((s) => s.addKlineFrame)

  const presets: ReadonlyArray<{
    id: ScannerComponentProperties['preset']
    label: string
    hidden?: boolean
  }> = [
    { id: 'gainers', label: t('market.overviewBoards.railGainers') },
    { id: 'losers', label: t('market.overviewBoards.railLosers') },
    { id: 'active', label: t('market.overviewBoards.tabActive') },
    { id: 'watchlist', label: t('market.overviewBoards.tabWatchlist') },
    { id: 'crypto', label: t('market.overviewBoards.tabCrypto') },
    {
      id: 'cn_ashares',
      label: t('market.overviewBoards.tabCnAsharesShort'),
      hidden: !boards.eastmoneyEnabled && props.preset !== 'cn_ashares',
    },
  ]

  const rows = useCanvasEnrichedBoardRows(boards.rowsForTab(props.preset))

  const spawnPositionNearWidget = () => ({
    x: node.x >= 530 ? node.x - 490 : node.x + node.width + 20,
    y: node.y,
  })

  const handleRowClick = (row: UnifiedBoardRow) => {
    const payload: BroadcastAssetPayload = {
      symbol: row.symbol,
      name: row.name,
      assetClass: row.assetClass,
      ...(row.barId ? { barId: row.barId } : {}),
      tag: row.tag,
    }
    if (props.channel !== 'none') {
      const updated = broadcastChannelAsset(props.channel, payload)
      if (updated > 0) return
    }
    addKlineFrame(payload, spawnPositionNearWidget())
  }

  const handleSpawnClick = (e: React.MouseEvent, row: UnifiedBoardRow) => {
    e.stopPropagation()
    addKlineFrame(
      {
        symbol: row.symbol,
        name: row.name,
        assetClass: row.assetClass,
        ...(row.barId ? { barId: row.barId } : {}),
        tag: row.tag,
      },
      spawnPositionNearWidget(),
    )
  }

  return (
    <div
      data-testid={`canvas-widget-scanner-${node.id}`}
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border/85 bg-card shadow-sm"
    >
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/75 bg-secondary/40 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <WidgetChannelDotButton
            nodeId={node.id}
            channel={props.channel}
            onCycle={() =>
              updateInstanceProps(node.id, { channel: cycleCanvasChannel(props.channel) })
            }
          />
          <Radar className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate text-[12px] font-semibold text-foreground">
            {t('canvas.widgetScanner')}
          </span>
        </div>
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-muted-foreground">
          {rows.length}
        </span>
      </div>

      {/* Preset Tabs */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 bg-background/45 px-2 py-1.5"
      >
        {presets
          .filter((p) => !p.hidden)
          .map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={props.preset === p.id}
              onClick={(e) => {
                e.stopPropagation()
                updateInstanceProps(node.id, { preset: p.id })
              }}
              className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                props.preset === p.id
                  ? 'bg-primary/15 text-primary font-semibold'
                  : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
              }`}
            >
              {p.label}
            </button>
          ))}
      </div>

      {/* Scrollable Ticker List */}
      <div
        data-canvas-scrollable="true"
        className="min-h-0 flex-1 divide-y divide-border/45 overflow-y-auto"
      >
        {rows.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-[11.5px] text-muted-foreground">
            {boards.loading
              ? t('market.overviewBoards.loadingMovers')
              : t('market.overviewBoards.emptyQuotes')}
          </div>
        ) : (
          rows.map((row) => (
            <div
              key={row.key}
              role="button"
              tabIndex={0}
              data-testid={`canvas-scanner-row-${row.symbol}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                handleRowClick(row)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  handleRowClick(row)
                }
              }}
              className="group flex cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 transition-colors hover:bg-accent/65 focus-visible:bg-accent/65 focus-visible:outline-none"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 whitespace-nowrap font-mono text-[12px] font-semibold text-foreground">
                    {row.symbol}
                  </span>
                  <AssetTagBadge tag={row.tag} />
                </div>
                <div className="truncate text-[10.5px] text-muted-foreground">
                  {row.name}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <span className="font-mono text-[11.5px] font-medium tabular-nums text-foreground">
                  {formatBoardPrice(row.price)}
                </span>
                <PctChangePill pct={row.changePct} size="xs" />
                <button
                  type="button"
                  data-testid={`canvas-scanner-spawn-${row.symbol}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => handleSpawnClick(e, row)}
                  title={t('canvas.spawnKlineTitle')}
                  aria-label={`${t('canvas.spawnKlineTitle')}: ${row.symbol}`}
                  className="inline-flex size-5 items-center justify-center rounded border border-border/70 bg-background/75 text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                >
                  <Plus className="size-3" aria-hidden />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
})

// ==================== 2. Sector & Cross-Asset Heatmap Widget ====================

interface HeatmapCellSpec {
  key: string
  symbol: string
  name: string
  assetClass: AssetClass
  barId?: string
  tag: string
  changePct: number | null
  price: number | null
}

export const CanvasHeatmapWidget = memo(function CanvasHeatmapWidget({
  node,
}: {
  node: HeatmapInstanceNode
}) {
  const { t } = useTranslation()
  const props = node.componentProperties
  const boards = useMarketBoardsData()
  const updateInstanceProps = useTradingCanvasStore((s) => s.updateInstanceProps)
  const broadcastChannelAsset = useTradingCanvasStore((s) => s.broadcastChannelAsset)
  const addKlineFrame = useTradingCanvasStore((s) => s.addKlineFrame)

  const lenses: ReadonlyArray<{
    id: HeatmapComponentProperties['lens']
    label: string
  }> = [
    { id: 'sectors', label: t('market.overviewBoards.heatmapLensSectors') },
    { id: 'movers', label: t('market.overviewBoards.heatmapLensMovers') },
    { id: 'cross_asset', label: t('market.overviewBoards.heatmapLensCrossAsset') },
  ]

  const cells = useMemo<HeatmapCellSpec[]>(() => {
    if (props.lens === 'sectors') {
      return boards.sectors.map((s) => {
        const i18nKey = SECTOR_I18N_MAP[s.symbol.toUpperCase()]
        const localizedName = i18nKey
          ? t(i18nKey as 'market.overviewBoards.sectorXLK')
          : s.sector
        const raw1d = s.returns?.['1D']
        return {
          key: `sector:${s.symbol}`,
          symbol: s.symbol,
          name: localizedName || s.sector,
          assetClass: 'equity',
          barId: `yfinance|${s.symbol}`,
          tag: 'SECTOR',
          changePct: typeof raw1d === 'number' && Number.isFinite(raw1d) ? raw1d * 100 : null,
          price: null,
        }
      })
    }

    if (props.lens === 'movers') {
      const combined = [
        ...boards.gainers.slice(0, 6),
        ...boards.losers.slice(0, 6),
      ]
      const source = combined.length > 0 ? combined : boards.active.slice(0, 12)
      const seen = new Set<string>()
      const out: HeatmapCellSpec[] = []
      for (const r of source) {
        if (seen.has(r.key)) continue
        seen.add(r.key)
        out.push({
          key: r.key,
          symbol: r.symbol,
          name: r.name,
          assetClass: r.assetClass,
          barId: r.barId,
          tag: r.tag,
          changePct: r.changePct,
          price: r.price,
        })
        if (out.length >= 12) break
      }
      return out
    }

    const cross = [...boards.macroFx.slice(0, 8), ...boards.crypto.slice(0, 4)]
    return cross.slice(0, 12).map((r) => ({
      key: r.key,
      symbol: r.symbol,
      name: r.name,
      assetClass: r.assetClass,
      barId: r.barId,
      tag: r.tag,
      changePct: r.changePct,
      price: r.price,
    }))
  }, [
    props.lens,
    boards.sectors,
    boards.gainers,
    boards.losers,
    boards.active,
    boards.macroFx,
    boards.crypto,
    t,
  ])

  const spawnPositionNearWidget = () => ({
    x: node.x >= 530 ? node.x - 490 : node.x + node.width + 20,
    y: node.y,
  })

  const handleTileClick = (cell: HeatmapCellSpec) => {
    const payload: BroadcastAssetPayload = {
      symbol: cell.symbol,
      name: cell.name,
      assetClass: cell.assetClass,
      ...(cell.barId ? { barId: cell.barId } : {}),
      tag: cell.tag,
    }
    if (props.channel !== 'none') {
      const matched = broadcastChannelAsset(props.channel, payload)
      if (matched > 0) return
    }
    addKlineFrame(payload, spawnPositionNearWidget())
  }

  return (
    <div
      data-testid={`canvas-widget-heatmap-${node.id}`}
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border/85 bg-card shadow-sm"
    >
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/75 bg-secondary/40 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <WidgetChannelDotButton
            nodeId={node.id}
            channel={props.channel}
            onCycle={() =>
              updateInstanceProps(node.id, { channel: cycleCanvasChannel(props.channel) })
            }
          />
          <Grid3X3 className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate text-[12px] font-semibold text-foreground">
            {t('canvas.widgetHeatmap')}
          </span>
        </div>
      </div>

      {/* Lens Switcher */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="flex shrink-0 items-center gap-1 border-b border-border/60 bg-background/45 px-2 py-1.5"
      >
        {lenses.map((l) => (
          <button
            key={l.id}
            type="button"
            aria-pressed={props.lens === l.id}
            onClick={(e) => {
              e.stopPropagation()
              updateInstanceProps(node.id, { lens: l.id })
            }}
            className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
              props.lens === l.id
                ? 'bg-primary/15 text-primary font-semibold'
                : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
            }`}
          >
            {l.label}
          </button>
        ))}
      </div>

      {/* Heatmap Matrix */}
      <div
        data-canvas-scrollable="true"
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {cells.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-[11.5px] text-muted-foreground">
            {boards.loading
              ? t('market.overviewBoards.loadingSectors')
              : t('market.overviewBoards.emptySectors')}
          </div>
        ) : (
          <div className="grid h-full min-h-[220px] grid-cols-3 gap-1.5">
            {cells.map((cell) => {
              const positive = (cell.changePct ?? 0) > 0
              const negative = (cell.changePct ?? 0) < 0
              return (
                <div
                  key={cell.key}
                  role="button"
                  tabIndex={0}
                  data-testid={`canvas-heatmap-cell-${cell.symbol}`}
                  style={buildWidgetHeatStyle(cell.changePct)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleTileClick(cell)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      handleTileClick(cell)
                    }
                  }}
                  className="group relative flex cursor-pointer flex-col justify-between rounded-lg border p-2 transition-transform hover:brightness-105 focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
                >
                  <div className="flex items-start justify-between gap-1">
                    <span className="font-mono text-[11.5px] font-bold text-foreground">
                      {cell.symbol}
                    </span>
                    <button
                      type="button"
                      data-testid={`canvas-heatmap-spawn-${cell.symbol}`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation()
                        addKlineFrame(
                          {
                            symbol: cell.symbol,
                            name: cell.name,
                            assetClass: cell.assetClass,
                            ...(cell.barId ? { barId: cell.barId } : {}),
                            tag: cell.tag,
                          },
                          spawnPositionNearWidget(),
                        )
                      }}
                      title={t('canvas.spawnKlineTitle')}
                      aria-label={`${t('canvas.spawnKlineTitle')}: ${cell.symbol}`}
                      className="inline-flex size-4.5 shrink-0 items-center justify-center rounded border border-border/70 bg-background/80 text-muted-foreground opacity-80 transition-opacity hover:border-primary/40 hover:text-primary group-hover:opacity-100"
                    >
                      <Plus className="size-2.5" aria-hidden />
                    </button>
                  </div>

                  <div className="my-0.5 truncate text-[10px] text-muted-foreground">
                    {cell.name}
                  </div>

                  <div
                    className={`font-mono text-[11.5px] font-bold tabular-nums ${
                      positive
                        ? 'text-success'
                        : negative
                          ? 'text-destructive'
                          : 'text-muted-foreground'
                    }`}
                  >
                    {formatBoardPct(cell.changePct)}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
})

// ==================== 3. Live Market News Wire Widget ====================

function inferAssetClassFromTicker(rawSymbol: string): AssetClass {
  const upper = rawSymbol.trim().toUpperCase()
  if (upper.endsWith('-USD') || upper === 'BTC' || upper === 'ETH' || upper === 'SOL') {
    return 'crypto'
  }
  if (upper.endsWith('=X') || upper === 'EURUSD' || upper === 'USDJPY') {
    return 'currency'
  }
  return 'equity'
}

export const CanvasWireWidget = memo(function CanvasWireWidget({
  node,
}: {
  node: WireInstanceNode
}) {
  const { t } = useTranslation()
  const props = node.componentProperties
  const { articles, loading } = useLiveMarketNews(24)
  const updateInstanceProps = useTradingCanvasStore((s) => s.updateInstanceProps)
  const broadcastChannelAsset = useTradingCanvasStore((s) => s.broadcastChannelAsset)
  const addKlineFrame = useTradingCanvasStore((s) => s.addKlineFrame)

  const filtered = useMemo(
    () =>
      props.onlyImportant
        ? articles.filter((a) => a.importance === 'important')
        : articles,
    [articles, props.onlyImportant],
  )

  const spawnPositionNearWidget = () => ({
    x: node.x >= 530 ? node.x - 490 : node.x + node.width + 20,
    y: node.y,
  })

  const resolveTickerPayload = (rawTicker: string): BroadcastAssetPayload => {
    const clean = rawTicker.trim().toUpperCase()
    const assetClass = inferAssetClassFromTicker(clean)
    const symbol =
      assetClass === 'crypto' && !clean.includes('-') ? `${clean}-USD` : clean
    const barId = inferCanvasBarId(assetClass, symbol)
    const tag = inferCanvasAssetTag(assetClass, symbol, barId)
    return {
      symbol,
      name: symbol,
      assetClass,
      ...(barId ? { barId } : {}),
      tag,
    }
  }

  const handleTickerActivate = (ticker: string) => {
    const payload = resolveTickerPayload(ticker)
    if (props.channel !== 'none') {
      const matched = broadcastChannelAsset(props.channel, payload)
      if (matched > 0) return
    }
    addKlineFrame(payload, spawnPositionNearWidget())
  }

  return (
    <div
      data-testid={`canvas-widget-wire-${node.id}`}
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border/85 bg-card shadow-sm"
    >
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/75 bg-secondary/40 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <WidgetChannelDotButton
            nodeId={node.id}
            channel={props.channel}
            onCycle={() =>
              updateInstanceProps(node.id, { channel: cycleCanvasChannel(props.channel) })
            }
          />
          <Newspaper className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate text-[12px] font-semibold text-foreground">
            {t('canvas.widgetWire')}
          </span>
        </div>

        <button
          type="button"
          aria-pressed={Boolean(props.onlyImportant)}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            updateInstanceProps(node.id, { onlyImportant: !props.onlyImportant })
          }}
          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
            props.onlyImportant
              ? 'border-warning/40 bg-warning/14 text-warning'
              : 'border-border/65 bg-background/60 text-muted-foreground hover:text-foreground'
          }`}
        >
          <Flame className="size-2.5" aria-hidden />
          VIP
        </button>
      </div>

      {/* Scrollable Wire Feed */}
      <div
        data-canvas-scrollable="true"
        className="min-h-0 flex-1 divide-y divide-border/45 overflow-y-auto"
      >
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-[11.5px] text-muted-foreground">
            {loading ? '…' : t('canvas.widgetWireDesc')}
          </div>
        ) : (
          filtered.map((item, idx) => {
            const tickers = (item.symbols ?? []).slice(0, 3)
            const primaryTicker = tickers[0]
            return (
              <div
                key={item.id ?? `${item.time}-${idx}`}
                role={primaryTicker ? 'button' : undefined}
                tabIndex={primaryTicker ? 0 : undefined}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  if (primaryTicker) handleTickerActivate(primaryTicker)
                }}
                onKeyDown={(e) => {
                  if (primaryTicker && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault()
                    handleTickerActivate(primaryTicker)
                  }
                }}
                className={`flex flex-col gap-1 px-2.5 py-2 transition-colors ${
                  primaryTicker ? 'cursor-pointer hover:bg-accent/55' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono">{formatCompactNewsTime(item.time)}</span>
                    {item.source && (
                      <span className="truncate font-medium text-muted-foreground/85">
                        · {item.source}
                      </span>
                    )}
                    {item.importance === 'important' && (
                      <span className="rounded bg-warning/15 px-1 py-px font-mono text-[9px] font-semibold text-warning">
                        HOT
                      </span>
                    )}
                  </div>
                  {item.link && (
                    <a
                      href={item.link}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <ExternalLink className="size-3" aria-hidden />
                    </a>
                  )}
                </div>

                <div className="line-clamp-2 text-[11.5px] leading-snug font-medium text-foreground">
                  {item.title}
                </div>

                {tickers.length > 0 && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-1">
                    {tickers.map((sym) => (
                      <span
                        key={sym}
                        className="inline-flex items-center gap-0.5 rounded border border-primary/25 bg-primary/10 pl-1.5 pr-0.5 py-0.5 font-mono text-[10px] font-semibold text-primary"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleTickerActivate(sym)
                          }}
                          className="hover:underline"
                        >
                          {sym}
                        </button>
                        <button
                          type="button"
                          data-testid={`canvas-wire-spawn-${sym}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            addKlineFrame(resolveTickerPayload(sym), spawnPositionNearWidget())
                          }}
                          title={t('canvas.spawnKlineTitle')}
                          aria-label={`${t('canvas.spawnKlineTitle')}: ${sym}`}
                          className="inline-flex size-3.5 items-center justify-center rounded hover:bg-primary/20"
                        >
                          <Plus className="size-2.5" aria-hidden />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
})
