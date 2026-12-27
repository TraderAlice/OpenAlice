/**
 * News Collector — collected-RSS archive tools (globRss / grepRss / readRss)
 *
 * Creates AI tools that query the persistent news store.
 * Uses endTime = new Date() (real-time mode, not backtesting).
 */

import { tool } from 'ai'
import { z } from 'zod'
import type { INewsProvider, NewsItem } from '../types.js'
import type { ScriptNewsfeedManager } from '../newsfeed/script-manager.js'

const SEARCH_DEFAULT_LIMIT = 500
/** Default cap on windowRss OUTPUT — a wide date window can match hundreds; we
 *  bound what's returned and report how many were omitted, rather than wall the
 *  caller's context. */
const WINDOW_DEFAULT_LIMIT = 40

// ==================== Pure functions (testable) ====================

/** Context injected into pure functions */
export interface NewsToolContext {
  getNews: () => Promise<NewsItem[]>
}

export interface GlobRssResult {
  id: number
  /** Publish time (ISO) — so matches can be put on a timeline without reading each. */
  time: string
  title: string
  contentLength: number
  metadata: string
}

export interface GrepRssResult {
  id: number
  /** Publish time (ISO) — so matches can be put on a timeline without reading each. */
  time: string
  title: string
  matchedText: string
  contentLength: number
  metadata: string
}

export interface WindowRssResult {
  id: number
  time: string
  title: string
  /** Present only when a pattern was given (the matched snippet). */
  matchedText?: string
  metadata: string
}

function truncateMetadata(metadata: Record<string, string | null>, maxLength: number = 40): string {
  const str = JSON.stringify(metadata)
  if (str.length <= maxLength) return str
  return str.slice(0, maxLength - 3) + '...'
}

function matchesMetadataFilter(metadata: Record<string, string | null>, filter: Record<string, string>): boolean {
  for (const [key, value] of Object.entries(filter)) {
    if (metadata[key] !== value) return false
  }
  return true
}

/** Match news by title regex (like "ls" / "glob") */
export async function globRss(
  context: NewsToolContext,
  options: {
    pattern: string
    metadataFilter?: Record<string, string>
    limit?: number
  },
): Promise<GlobRssResult[]> {
  const news = await context.getNews()
  const regex = new RegExp(options.pattern, 'i')
  const results: GlobRssResult[] = []

  for (const item of news) {
    if (options.metadataFilter && !matchesMetadataFilter(item.metadata, options.metadataFilter)) continue
    if (!regex.test(item.title)) continue

    results.push({
      id: item.id,
      time: new Date(item.time).toISOString(),
      title: item.title,
      contentLength: item.content.length,
      metadata: truncateMetadata(item.metadata),
    })

    if (options.limit && results.length >= options.limit) break
  }

  return results
}

/** Search news content by pattern (like "grep") */
export async function grepRss(
  context: NewsToolContext,
  options: {
    pattern: string
    contextChars?: number
    metadataFilter?: Record<string, string>
    limit?: number
  },
): Promise<GrepRssResult[]> {
  const news = await context.getNews()
  const regex = new RegExp(options.pattern, 'gi')
  const contextChars = options.contextChars ?? 50
  const results: GrepRssResult[] = []

  for (const item of news) {
    if (options.metadataFilter && !matchesMetadataFilter(item.metadata, options.metadataFilter)) continue

    const searchText = `${item.title}\n${item.content}`
    const match = regex.exec(searchText)
    if (!match) continue

    const matchStart = match.index
    const matchEnd = matchStart + match[0].length
    const contextStart = Math.max(0, matchStart - contextChars)
    const contextEnd = Math.min(searchText.length, matchEnd + contextChars)

    let matchedText = ''
    if (contextStart > 0) matchedText += '...'
    matchedText += searchText.slice(contextStart, contextEnd)
    if (contextEnd < searchText.length) matchedText += '...'

    results.push({
      id: item.id,
      time: new Date(item.time).toISOString(),
      title: item.title,
      matchedText,
      contentLength: item.content.length,
      metadata: truncateMetadata(item.metadata),
    })

    regex.lastIndex = 0

    if (options.limit && results.length >= options.limit) break
  }

  return results
}

/** Articles within a time window (event study) — optionally pattern-filtered,
 *  returned OLDEST-first so they line up against a price path. The window itself
 *  is set by the caller's `getNews` (provider start/endTime). */
export async function windowRss(
  context: NewsToolContext,
  options: { pattern?: string; metadataFilter?: Record<string, string>; contextChars?: number; limit?: number },
): Promise<WindowRssResult[]> {
  const news = await context.getNews()
  const regex = options.pattern ? new RegExp(options.pattern, 'i') : null
  const contextChars = options.contextChars ?? 50
  const out: WindowRssResult[] = []

  for (const item of news) {
    if (options.metadataFilter && !matchesMetadataFilter(item.metadata, options.metadataFilter)) continue
    let matchedText: string | undefined
    if (regex) {
      const searchText = `${item.title}\n${item.content}`
      const m = regex.exec(searchText)
      if (!m) continue
      const s = Math.max(0, m.index - contextChars)
      const e = Math.min(searchText.length, m.index + m[0].length + contextChars)
      matchedText = `${s > 0 ? '...' : ''}${searchText.slice(s, e)}${e < searchText.length ? '...' : ''}`
    }
    out.push({
      id: item.id,
      time: new Date(item.time).toISOString(),
      title: item.title,
      ...(matchedText ? { matchedText } : {}),
      metadata: truncateMetadata(item.metadata),
    })
  }
  out.sort((a, b) => a.time.localeCompare(b.time)) // oldest-first for timeline alignment
  return options.limit ? out.slice(0, options.limit) : out
}

/** Read full news content by stable id (like "cat") */
export async function readRss(
  context: NewsToolContext,
  options: { id: number },
): Promise<NewsItem | null> {
  const news = await context.getNews()
  return news.find((item) => item.id === options.id) ?? null
}

// ==================== AI Tool factory ====================

export function createNewsArchiveTools(
  provider: INewsProvider,
  newsfeedManager?: Pick<ScriptNewsfeedManager, 'searchNews'>,
) {
  return {
    globRss: tool({
      description: `Search the collected-RSS archive by title pattern (like "ls" / "glob").

The archive holds articles pulled from the user's SUBSCRIBED RSS feeds —
coverage is exactly the feed list, not the news at large. Empty results mean
"not in the subscribed feeds", not "nothing happened".

Returns matching headlines with a stable \`id\`, title, content length, and metadata preview.
Pass an \`id\` to readRss to read the stored feed content — the id is stable across calls,
so you do NOT need to repeat your \`lookback\`.
Use this to quickly scan what the subscribed feeds picked up.

Searches the complete available recent index within \`lookback\`, then applies
\`limit\` to matching results (default ${SEARCH_DEFAULT_LIMIT}, oldest-first). The collector
index is bounded by its memory/retention settings; it is not the full disk archive.

Example: globRss({ pattern: "BTC|Bitcoin", lookback: "1d" })`,
      inputSchema: z.object({
        pattern: z.string().describe('Regex to match against article titles'),
        lookback: z.string().optional().describe('Time range: "1h", "12h", "1d", "7d" within the available recent index'),
        metadataFilter: z.record(z.string(), z.string()).optional().describe('Filter by metadata key-value'),
        limit: z.number().int().positive().optional().describe(`Max matching results, oldest-first (default ${SEARCH_DEFAULT_LIMIT})`),
      }).meta({ examples: [{ pattern: 'BTC|Bitcoin', lookback: '1d' }] }),
      execute: async ({ pattern, lookback, metadataFilter, limit }) => {
        return globRss(
          { getNews: () => provider.getNewsV2({ endTime: new Date(), lookback }) },
          { pattern, metadataFilter, limit: limit ?? SEARCH_DEFAULT_LIMIT },
        )
      },
    }),

    grepRss: tool({
      description: `Search collected-RSS article content by pattern (like "grep").

Searches articles pulled from the user's SUBSCRIBED RSS feeds (coverage = the
feed list). Returns matched text with surrounding context.
Use this to find specific mentions in the collected articles.

Searches the complete available recent index within \`lookback\`, then applies
\`limit\` to matching results (default ${SEARCH_DEFAULT_LIMIT}, oldest-first). The collector
index is bounded by its memory/retention settings; it is not the full disk archive.

Example: grepRss({ pattern: "interest rate", lookback: "2d" })`,
      inputSchema: z.object({
        pattern: z.string().describe('Regex to search in title and content'),
        lookback: z.string().optional().describe('Time range: "1h", "12h", "1d", "7d" within the available recent index'),
        contextChars: z.number().int().positive().optional().describe('Context chars around match (default: 50)'),
        metadataFilter: z.record(z.string(), z.string()).optional().describe('Filter by metadata key-value'),
        limit: z.number().int().positive().optional().describe(`Max matching results, oldest-first (default ${SEARCH_DEFAULT_LIMIT})`),
      }).meta({ examples: [{ pattern: 'interest rate', lookback: '2d' }] }),
      execute: async ({ pattern, lookback, contextChars, metadataFilter, limit }) => {
        return grepRss(
          { getNews: () => provider.getNewsV2({ endTime: new Date(), lookback }) },
          { pattern, contextChars, metadataFilter, limit: limit ?? SEARCH_DEFAULT_LIMIT },
        )
      },
    }),

    windowRss: tool({
      description: `Articles within a DATE WINDOW (event study), oldest-first — for aligning news against a price path ("what hit between the gap-up and the fade").

Returns id + ISO time + title (+ matched snippet when a pattern is given), sorted oldest→newest so the timeline lines up with bars. Pair with dated market snapshots to compare the price path with candidate catalysts.

Coverage is the available recent collector index, bounded by memory/retention settings,
not the full disk archive. It contains the user's SUBSCRIBED RSS feeds only (not the news at large) — an empty window means "nothing in the subscribed feeds for that span", not "nothing happened". Pass a \`pattern\` to filter, or omit it to get everything in the window.

Example: windowRss({ from: "2026-06-20", to: "2026-06-26", pattern: "Iran|oil" })`,
      inputSchema: z.object({
        from: z.string().describe('Window start (YYYY-MM-DD or ISO).'),
        to: z.string().optional().describe('Window end (YYYY-MM-DD or ISO). Default: now.'),
        pattern: z.string().optional().describe('Optional regex over title+content. Omit for everything in the window.'),
        contextChars: z.number().int().positive().optional().describe('Context chars around a pattern match (default 50).'),
        metadataFilter: z.record(z.string(), z.string()).optional().describe('Filter by metadata key-value (e.g. source).'),
        limit: z.number().int().positive().optional().describe(`Max results returned (default ${WINDOW_DEFAULT_LIMIT}). A wide window can match hundreds; raise this, or narrow the pattern/window. The result reports total + how many were omitted.`),
      }).meta({ examples: [{ from: '2026-06-20', to: '2026-06-26', pattern: 'Iran|oil' }] }),
      execute: async ({ from, to, pattern, contextChars, metadataFilter, limit }) => {
        const startTime = new Date(from)
        const endTime = to ? new Date(to) : new Date()
        if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) {
          return { error: 'from/to must be YYYY-MM-DD or ISO dates.' }
        }
        // Fetch ALL matches in the window, then bound the OUTPUT (a wide window can
        // be a wall of hundreds) — and say how many we left out, oldest-first.
        const all = await windowRss(
          { getNews: () => provider.getNewsV2({ startTime, endTime }) },
          { pattern, contextChars, metadataFilter },
        )
        const cap = limit ?? WINDOW_DEFAULT_LIMIT
        const results = all.slice(0, cap)
        const omitted = all.length - results.length
        return {
          from: startTime.toISOString(),
          to: endTime.toISOString(),
          total: all.length,
          shown: results.length,
          ...(omitted > 0 ? { omitted, note: `${omitted} more match(es) in this window are not shown (oldest-first; showing the earliest ${results.length}). Narrow the pattern/window, or raise limit.` } : {}),
          results,
        }
      },
    }),

    readRss: tool({
      description: `Read stored feed content of a collected-RSS article by stable id (like "cat").

Use after globRss/grepRss to read a specific article — pass the \`id\` from their
results. The id is stable, so it resolves regardless of what \`lookback\` you used
to find the item (no need to repeat it). The collector can retrieve retained disk records
even after they leave the recent search index. Content is what the feed supplied,
which may be a summary; this does not fetch the publisher webpage.`,
      inputSchema: z.object({
        id: z.number().int().nonnegative().describe('Stable article id from globRss/grepRss results'),
      }).meta({ examples: [{ id: 0 }] }),
      execute: async ({ id }) => {
        const result = provider.getNewsById ? await provider.getNewsById(id) : await readRss(
          { getNews: () => provider.getNewsV2({ endTime: new Date() }) },
          { id },
        )
        return result ?? { error: `Article id ${id} not found` }
      },
    }),

    searchNews: tool({
      description: [
        'On-demand live news search by symbol and/or keyword across active Newsfeed hot scrapers',
        '(such as Eastmoney for China/HK equities, Yahoo Finance for US/global markets, FMP, and custom Workspace scrapers).',
        'Newly discovered articles are automatically deduplicated and persisted into the local news archive.',
      ].join(' '),
      inputSchema: z.object({
        symbol: z.string().optional().describe('Ticker symbol to search news for (e.g. "AAPL", "600519", "0700.HK", "BTC")'),
        keyword: z.string().optional().describe('Keyword or phrase to search for'),
        sourceId: z.string().optional().describe('Optional specific newsfeed sourceId to query (e.g. "eastmoney", "yfinance")'),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum number of articles to return (default 20)'),
      }).meta({ examples: [{ symbol: 'AAPL', limit: 10 }, { symbol: '600519', keyword: '分红' }] }),
      execute: async ({ symbol, keyword, sourceId, limit }) => {
        if (!symbol?.trim() && !keyword?.trim()) {
          return { error: 'Provide at least one of symbol or keyword' }
        }
        if (!newsfeedManager) {
          return { error: 'Live script newsfeed manager is unavailable; use glob/grep on collected archive' }
        }
        try {
          return await newsfeedManager.searchNews({
            ...(symbol?.trim() ? { symbol: symbol.trim() } : {}),
            ...(keyword?.trim() ? { keyword: keyword.trim() } : {}),
            ...(sourceId?.trim() ? { sourceId: sourceId.trim() } : {}),
            ...(limit !== undefined ? { limit } : {}),
          })
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) }
        }
      },
    }),
  }
}
