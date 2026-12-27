/**
 * OpenAlice Official Newsfeed Script — Yahoo Finance (`yfinance`).
 *
 * Zero-dependency Stdio JSON v1 hot scraper combining:
 *  - Multi-symbol batch headline feed (`feeds.finance.yahoo.com/rss/2.0/headline?s=...`)
 *    to fetch US benchmarks + user Watchlist tickers in a single rate-limit-free request
 *    with full article descriptions.
 *  - `/v1/finance/search` JSON API for free-text keyword search, thumbnails, and
 *    `relatedTickers` (with automatic fallback to the headline feed on HTTP 429).
 *
 * Fork into any Workspace (`alice newsfeed fork --id yfinance`) to customize.
 */

import { readFileSync } from 'node:fs'

const SEARCH_HOSTS = [
  'https://query2.finance.yahoo.com',
  'https://query1.finance.yahoo.com',
]
const HEADLINE_RSS_URL = 'https://feeds.finance.yahoo.com/rss/2.0/headline'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0',
  Accept: 'application/json, application/rss+xml, text/xml, */*',
}

const DEFAULT_BENCHMARKS = ['SPY', 'QQQ', 'BTC-USD', 'GC=F']

function toYahooSymbol(symbol: string, assetClass?: string): string | null {
  const trimmed = symbol.trim().toUpperCase()
  if (!trimmed) return null
  if (/^\d{6}$/.test(trimmed)) return null
  if (assetClass === 'crypto') {
    const clean = trimmed.replace(/\//g, '-')
    if (clean.includes('-')) return clean
    if (clean.endsWith('USDT') && clean.length > 4) return `${clean.slice(0, -4)}-USD`
    return `${clean}-USD`
  }
  if (assetClass === 'currency') {
    const clean = trimmed.replace(/\//g, '')
    return clean.endsWith('=X') ? clean : `${clean}=X`
  }
  return trimmed
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .trim()
}

function extractXmlTag(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return m ? decodeXmlEntities(m[1]!) : ''
}

async function fetchBatchHeadlineRss(
  symbols: string[],
  boundSymbolsHint: string[],
): Promise<Array<Record<string, unknown>>> {
  if (symbols.length === 0) return []
  const qs = new URLSearchParams({
    s: symbols.join(','),
    region: 'US',
    lang: 'en-US',
  })
  const res = await fetch(`${HEADLINE_RSS_URL}?${qs.toString()}`, {
    headers: HEADERS,
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`Yahoo headline RSS HTTP ${res.status}`)
  }
  const xml = await res.text()
  const itemBlocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? []
  const out: Array<Record<string, unknown>> = []

  for (const block of itemBlocks) {
    const title = extractXmlTag(block, 'title')
    if (!title) continue
    const description = extractXmlTag(block, 'description').replace(/<[^>]+>/g, '').trim()
    const linkRaw = extractXmlTag(block, 'link')
    const guid = extractXmlTag(block, 'guid')
    const pubDateStr = extractXmlTag(block, 'pubDate')
    const pubMs = pubDateStr ? Date.parse(pubDateStr) : Date.now()
    const publishedAt = Number.isFinite(pubMs) && pubMs > 0 ? pubMs : Date.now()
    const url = /^https?:\/\//i.test(linkRaw) ? linkRaw : null

    const matchedSymbols = new Set<string>(boundSymbolsHint)
    const upperText = `${title} ${description}`.toUpperCase()
    for (const sym of symbols) {
      const clean = sym.replace(/-USD$/, '').replace(/=F$/, '').replace(/=X$/, '')
      if (clean.length >= 2 && new RegExp(`\\b${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(upperText)) {
        matchedSymbols.add(clean)
      }
    }

    const cats = new Set<string>(['markets', 'us'])
    if (matchedSymbols.has('BTC') || /BITCOIN|CRYPTO|ETHEREUM/i.test(upperText)) cats.add('crypto')
    if (/GOLD|CRUDE|OIL|FUTURES/i.test(upperText)) cats.add('futures')
    if (/FED|FOMC|TREASURY|INFLATION|CPI/i.test(upperText)) cats.add('macro')

    out.push({
      ...(guid ? { id: guid } : {}),
      title,
      content: description,
      publishedAt,
      url,
      source: 'yfinance',
      categories: [...cats],
      symbols: [...matchedSymbols],
      importance: 'normal',
    })
  }
  return out
}

interface YahooSearchNewsRow {
  uuid?: string
  title?: string
  publisher?: string
  link?: string
  providerPublishTime?: number | string
  relatedTickers?: string[]
  thumbnail?: {
    resolutions?: Array<{ url?: string; width?: number }>
  }
}

async function fetchYahooJsonSearch(query: string, count: number): Promise<YahooSearchNewsRow[]> {
  const path = `/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=0&newsCount=${Math.max(1, Math.min(25, count))}`
  let lastErr: unknown
  for (const host of SEARCH_HOSTS) {
    try {
      const res = await fetch(`${host}${path}`, {
        headers: HEADERS,
        signal: AbortSignal.timeout(10_000),
      })
      if (res.status === 429) {
        lastErr = new Error('Yahoo HTTP 429')
        continue
      }
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`)
      const json = (await res.json()) as { news?: YahooSearchNewsRow[] }
      return Array.isArray(json?.news) ? json.news : []
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Yahoo search news unreachable')
}

function mapJsonNewsItem(row: YahooSearchNewsRow, requestedSymbol?: string): Record<string, unknown> | null {
  const title = (row.title ?? '').trim()
  if (!title) return null
  const url = typeof row.link === 'string' && /^https?:\/\//i.test(row.link.trim()) ? row.link.trim() : null
  let publishedAt = Date.now()
  if (typeof row.providerPublishTime === 'number' && row.providerPublishTime > 0) {
    publishedAt = row.providerPublishTime < 100_000_000_000
      ? row.providerPublishTime * 1000
      : row.providerPublishTime
  } else if (typeof row.providerPublishTime === 'string') {
    const ms = Date.parse(row.providerPublishTime)
    if (Number.isFinite(ms)) publishedAt = ms
  }

  const symbols = new Set<string>()
  if (requestedSymbol) symbols.add(requestedSymbol.toUpperCase())
  for (const t of row.relatedTickers ?? []) {
    if (typeof t === 'string' && t.trim()) {
      symbols.add(t.trim().toUpperCase())
      symbols.add(t.trim().toUpperCase().replace(/-USD$/, ''))
    }
  }

  const resolutions = row.thumbnail?.resolutions ?? []
  const pickedImg = resolutions.find((r) => (r.width ?? 0) >= 140 && (r.width ?? 0) <= 640)?.url ?? resolutions[0]?.url
  const image = typeof pickedImg === 'string' && /^https?:\/\//i.test(pickedImg.trim()) ? pickedImg.trim() : null
  const publisher = (row.publisher ?? '').trim()

  return {
    ...(row.uuid ? { id: row.uuid } : {}),
    title,
    content: publisher ? `Source: ${publisher}` : '',
    publishedAt,
    url,
    source: 'yfinance',
    categories: ['markets', 'us'],
    symbols: [...symbols],
    importance: 'normal',
    ...(image ? { image } : {}),
  }
}

async function handlePoll(params: Record<string, unknown>) {
  const limit = Math.max(5, Math.min(50, Number(params['limit'] ?? 30) || 30))
  const watchlist = Array.isArray(params['watchlist'])
    ? (params['watchlist'] as Array<{ assetClass?: string; symbol?: string }>)
    : []

  const symbols = [...DEFAULT_BENCHMARKS]
  for (const entry of watchlist) {
    if (!entry.symbol) continue
    const ySym = toYahooSymbol(entry.symbol, entry.assetClass)
    if (ySym && !symbols.includes(ySym)) {
      symbols.push(ySym)
      if (symbols.length >= 16) break
    }
  }

  const items = await fetchBatchHeadlineRss(symbols, [])
  const utcDay = new Date().getUTCDay()
  const nextPollMs = utcDay === 0 || utcDay === 6 ? 300_000 : 180_000

  return {
    items: items.slice(0, limit),
    nextPollMs,
  }
}

async function handleSearchNews(params: Record<string, unknown>) {
  const symbol = typeof params['symbol'] === 'string' ? params['symbol'].trim() : ''
  const keyword = typeof params['keyword'] === 'string' ? params['keyword'].trim() : ''
  const limit = Math.max(1, Math.min(30, Number(params['limit'] ?? 15) || 15))

  // When searching by symbol without free-text keyword, batch headline RSS gives richer summaries and zero 429s
  if (symbol && !keyword) {
    const ySym = toYahooSymbol(symbol) ?? symbol.toUpperCase()
    try {
      const rssItems = await fetchBatchHeadlineRss([ySym], [symbol.toUpperCase()])
      if (rssItems.length > 0) {
        return { items: rssItems.slice(0, limit) }
      }
    } catch {
      // Fall back to JSON search below
    }
  }

  const query = [symbol, keyword].filter(Boolean).join(' ').trim()
  if (!query) return { items: [] }

  try {
    const rows = await fetchYahooJsonSearch(query, limit)
    const items = rows
      .map((r) => mapJsonNewsItem(r, symbol || undefined))
      .filter((x): x is Record<string, unknown> => x !== null)
    return { items }
  } catch (err) {
    if (symbol) {
      const ySym = toYahooSymbol(symbol) ?? symbol.toUpperCase()
      const rssItems = await fetchBatchHeadlineRss([ySym], [symbol.toUpperCase()])
      const filtered = keyword
        ? rssItems.filter((it) => `${String(it['title'])} ${String(it['content'])}`.toLowerCase().includes(keyword.toLowerCase()))
        : rssItems
      return { items: filtered.slice(0, limit) }
    }
    throw err
  }
}

async function main() {
  const req = JSON.parse(readFileSync(0, 'utf8')) as {
    method?: string
    params?: Record<string, unknown>
  }

  if (req.method === 'getConfig') {
    console.log(JSON.stringify({
      ok: true,
      data: {
        mode: 'poll',
        defaultPollMs: 180_000,
        supports_search: true,
        supports_watchlist: true,
        categories: ['markets', 'us'],
      },
    }))
    return
  }

  if (req.method === 'poll') {
    const data = await handlePoll(req.params ?? {})
    console.log(JSON.stringify({ ok: true, data }))
    return
  }

  if (req.method === 'searchNews') {
    const data = await handleSearchNews(req.params ?? {})
    console.log(JSON.stringify({ ok: true, data }))
    return
  }

  console.log(JSON.stringify({ ok: false, error: `Unsupported method: ${String(req.method)}`, unsupported: true }))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err))
  console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }))
  process.exit(1)
})
