import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'

import type { EngineContext } from '../../core/types.js'
import type { GetNewsV2Options, NewsImportance, NewsItem, NewsSentiment } from '../../domain/news/types.js'
import type { WatchlistAssetClass, WatchlistEntryItem } from '../../domain/news/watchlist-store.js'

const VALID_LOOKBACKS = new Set(['1h', '2h', '12h', '24h', '1d', '2d', '7d', '30d'])
const DEFAULT_LOOKBACK = '24h'
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const VALID_WATCHLIST_CLASSES = new Set<WatchlistAssetClass>(['equity', 'crypto', 'currency', 'commodity'])

export interface ShapedNewsArticle {
  id: number
  time: string
  title: string
  content: string
  source: string | null
  feedId: string | null
  link: string | null
  categories: string | null
  symbols: string[]
  importance: NewsImportance | null
  sentiment: NewsSentiment | null
  image: string | null
}

export function shapeNewsItem(item: NewsItem): ShapedNewsArticle {
  const rawImp = item.metadata.importance
  const importance: NewsImportance | null =
    rawImp === 'important' || rawImp === 'normal' ? rawImp : null
  const rawSent = item.metadata.sentiment
  const sentiment: NewsSentiment | null =
    rawSent === 'positive' || rawSent === 'negative' || rawSent === 'neutral' ? rawSent : null

  return {
    id: item.id,
    time: item.time.toISOString(),
    title: item.title,
    content: item.content,
    source: item.metadata.source ?? null,
    feedId: item.metadata.feedId ?? null,
    link: item.metadata.link ?? null,
    categories: item.metadata.categories ?? null,
    symbols: parseSymbolsCsv(item.metadata.symbols),
    importance,
    sentiment,
    image: safeHttpImageUrl(item.metadata.image),
  }
}

/** News routes: GET /, GET /stream, GET|PUT|POST /watchlist */
export function createNewsRoutes(ctx: Pick<EngineContext, 'newsProvider' | 'watchlistStore'>) {
  const app = new Hono()

  app.get('/', async (c) => {
    if (!ctx.newsProvider) {
      return c.json({ error: 'News provider not available' }, 503)
    }

    const startRaw = c.req.query('startTime')
    const endRaw = c.req.query('endTime')
    const startTime = parseQueryTime(startRaw)
    const parsedEndTime = parseQueryTime(endRaw)
    const endTime = parsedEndTime ?? new Date()
    if (startRaw !== undefined && !startTime) {
      return c.json({ error: 'Invalid startTime; expected an ISO timestamp' }, 400)
    }
    if (endRaw !== undefined && !parsedEndTime) {
      return c.json({ error: 'Invalid endTime; expected an ISO timestamp' }, 400)
    }
    if (startTime && startTime.getTime() >= endTime.getTime()) {
      return c.json({ error: 'startTime must be before endTime' }, 400)
    }

    const lookback = c.req.query('lookback') || DEFAULT_LOOKBACK
    if (!startTime && !VALID_LOOKBACKS.has(lookback)) {
      return c.json({
        error: `Invalid lookback "${lookback}". Valid: ${[...VALID_LOOKBACKS].join(', ')}`,
      }, 400)
    }

    const limit = parseLimit(c.req.query('limit'))
    const sourceFilter = c.req.query('source')
    const sourceValues = sourceFilter?.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) ?? []
    const sources = sourceValues.length > 0 ? new Set(sourceValues) : undefined
    const keyword = normalizedTerm(c.req.query('keyword'))
    const symbol = normalizedTerm(c.req.query('symbol'))
    const hasFilters = Boolean(sources || keyword || symbol)
    const options: GetNewsV2Options = {
      endTime,
      ...(startTime ? { startTime } : { lookback }),
      ...(hasFilters ? {} : { limit }),
    }

    let items = await ctx.newsProvider.getNewsV2(options)
    items = items.filter((item) => matchesNewsFilters(item, sources, keyword, symbol))
    items.sort(compareNewsItems)
    if (items.length > limit) items = items.slice(-limit)

    const shaped = items.map(shapeNewsItem)

    return c.json({ items: shaped, count: shaped.length, lookback: startTime ? null : lookback })
  })

  // GET /api/news/stream → real-time SSE stream of newly ingested news items
  app.get('/stream', (c) => {
    if (!ctx.newsProvider?.subscribe) {
      return c.json({ error: 'Live news stream not supported' }, 503)
    }
    // Electron child IPC buffers whole responses via arrayBuffer(); avoid infinite streams on IPC transport.
    if (process.env['OPENALICE_WEB_TRANSPORT'] === 'ipc') {
      return c.body(null, 204)
    }
    const provider = ctx.newsProvider
    return streamSSE(c, async (stream) => {
      let closed = false
      const unsub = provider.subscribe!((item) => {
        if (closed) return
        void stream.writeSSE({
          event: 'news',
          id: String(item.id),
          data: JSON.stringify(shapeNewsItem(item)),
        }).catch(() => {})
      })

      const keepAlive = setInterval(() => {
        if (closed) return
        void stream.writeSSE({ event: 'ping', data: '' }).catch(() => {})
      }, 25_000)

      await stream.writeSSE({ event: 'ready', data: JSON.stringify({ ok: true }) }).catch(() => {})

      await new Promise<void>((resolveWait) => {
        stream.onAbort(() => {
          closed = true
          clearInterval(keepAlive)
          unsub()
          resolveWait()
        })
      })
    })
  })

  // GET /api/news/watchlist → read project-scoped Watchlist snapshot
  app.get('/watchlist', (c) => {
    if (!ctx.watchlistStore) {
      return c.json({ schemaVersion: 1, entries: [], dismissedBoundKeys: [] })
    }
    return c.json(ctx.watchlistStore.getSnapshot())
  })

  // PUT /api/news/watchlist → replace project-scoped Watchlist snapshot
  app.put('/watchlist', async (c) => {
    if (!ctx.watchlistStore) {
      return c.json({ schemaVersion: 1, entries: [], dismissedBoundKeys: [] })
    }
    try {
      const body = await c.req.json<{
        entries?: unknown
        dismissedBoundKeys?: unknown
      }>()
      const entries = sanitizeWatchlistEntries(body.entries)
      const dismissedBoundKeys = Array.isArray(body.dismissedBoundKeys)
        ? body.dismissedBoundKeys.filter((x): x is string => typeof x === 'string')
        : []
      const snapshot = await ctx.watchlistStore.replace({ entries, dismissedBoundKeys })
      return c.json(snapshot)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/news/watchlist/merge → merge browser localStorage entries into project Watchlist
  app.post('/watchlist/merge', async (c) => {
    if (!ctx.watchlistStore) {
      return c.json({ schemaVersion: 1, entries: [], dismissedBoundKeys: [] })
    }
    try {
      const body = await c.req.json<{
        entries?: unknown
        dismissedBoundKeys?: unknown
      }>()
      const entries = sanitizeWatchlistEntries(body.entries)
      const dismissedBoundKeys = Array.isArray(body.dismissedBoundKeys)
        ? body.dismissedBoundKeys.filter((x): x is string => typeof x === 'string')
        : []
      const snapshot = await ctx.watchlistStore.merge({ entries, dismissedBoundKeys })
      return c.json(snapshot)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  return app
}

function sanitizeWatchlistEntries(raw: unknown): WatchlistEntryItem[] {
  if (!Array.isArray(raw)) return []
  const out: WatchlistEntryItem[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    const assetClass = typeof rec['assetClass'] === 'string' ? rec['assetClass'].trim() as WatchlistAssetClass : null
    const symbol = typeof rec['symbol'] === 'string' ? rec['symbol'].trim() : ''
    const addedAt = typeof rec['addedAt'] === 'number' && Number.isFinite(rec['addedAt']) ? rec['addedAt'] : Date.now()
    if (!assetClass || !VALID_WATCHLIST_CLASSES.has(assetClass) || !symbol) continue
    out.push({ assetClass, symbol, addedAt })
  }
  return out
}

function parseSymbolsCsv(raw: string | null | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
}

function parseQueryTime(raw: string | undefined): Date | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const value = new Date(raw)
  return Number.isNaN(value.getTime()) ? undefined : value
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_LIMIT
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(parsed)))
}

function normalizedTerm(value: string | undefined): string | undefined {
  const term = value?.trim().toLowerCase()
  return term || undefined
}

function matchesNewsFilters(
  item: NewsItem,
  sources: Set<string> | undefined,
  keyword: string | undefined,
  symbol: string | undefined,
): boolean {
  if (sources) {
    const source = item.metadata.source?.toLowerCase()
    const feedId = item.metadata.feedId?.toLowerCase()
    if ((!source || !sources.has(source)) && (!feedId || !sources.has(feedId))) return false
  }

  const searchable = [
    item.title,
    item.content,
    item.metadata.categories ?? '',
    item.metadata.symbols ?? '',
  ].join('\n').toLowerCase()

  if (keyword && !searchable.includes(keyword)) {
    return false
  }

  if (symbol) {
    const structuredSymbols = parseSymbolsCsv(item.metadata.symbols).map((s) => s.toLowerCase())
    const cleanSymbol = symbol.replace(/^[01]\./, '')
    const exactMatch = structuredSymbols.some(
      (s) => s === symbol || s === cleanSymbol || s.replace(/\.(sh|sz|ss|bj|hk)$/i, '') === cleanSymbol,
    )
    if (!exactMatch && !searchable.includes(symbol)) {
      return false
    }
  }

  return true
}

function compareNewsItems(a: NewsItem, b: NewsItem): number {
  const timeDelta = a.time.getTime() - b.time.getTime()
  if (Number.isFinite(timeDelta) && timeDelta !== 0) return timeDelta
  if (a.id !== b.id) return a.id - b.id
  return a.title < b.title ? -1 : a.title > b.title ? 1 : 0
}

function safeHttpImageUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw.trim())
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
    return raw.trim()
  } catch {
    return null
  }
}
