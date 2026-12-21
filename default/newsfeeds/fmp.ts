/**
 * OpenAlice Official Newsfeed Script — Financial Modeling Prep (`fmp`).
 *
 * Ported from OpenAlice's internal FMP World News & Company News models.
 * OpenAlice automatically injects `OPENALICE_FMP_API_KEY` into this script's
 * subprocess environment when an FMP key is configured in Settings > Market Data.
 *
 * Fork into any Workspace (`alice newsfeed fork --id fmp`) to customize topics.
 */

import { readFileSync } from 'node:fs'

const BASE_URL = 'https://financialmodelingprep.com/stable/news'

interface FmpArticle {
  title?: string
  text?: string
  content?: string
  publishedDate?: string
  url?: string
  link?: string
  image?: string
  site?: string
  publisher?: string
  symbol?: string
  tickers?: string
}

function getApiKey(): string {
  const key = (process.env['OPENALICE_FMP_API_KEY'] ?? '').trim()
  if (!key) {
    throw new Error('Missing OPENALICE_FMP_API_KEY (configure FMP API Key in Settings > Market Data)')
  }
  return key
}

function stripHtml(raw: string): string {
  return raw.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()
}

function mapFmpRow(row: FmpArticle, defaultCategories: string[]): Record<string, unknown> | null {
  const title = (row.title ?? '').trim()
  if (!title) return null
  const content = stripHtml(row.text ?? row.content ?? '')
  const rawDate = (row.publishedDate ?? '').trim()
  const parsedTs = rawDate
    ? Date.parse(rawDate.includes('T') ? rawDate : `${rawDate.replace(' ', 'T')}Z`)
    : Date.now()
  const publishedAt = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Date.now()
  const linkRaw = (row.url ?? row.link ?? '').trim()
  const url = /^https?:\/\//i.test(linkRaw) ? linkRaw : null
  const imgRaw = (row.image ?? '').trim()
  const image = /^https?:\/\//i.test(imgRaw) ? imgRaw : null

  const symbols: string[] = []
  for (const field of [row.symbol, row.tickers]) {
    if (!field) continue
    for (const part of field.split(',')) {
      const clean = part.trim().toUpperCase().replace(/^[A-Z]+:/, '')
      if (clean && !symbols.includes(clean)) symbols.push(clean)
    }
  }

  return {
    ...(url ? { id: url } : {}),
    title,
    content,
    publishedAt,
    url,
    source: 'fmp',
    categories: defaultCategories,
    symbols,
    importance: 'normal',
    ...(image ? { image } : {}),
  }
}

async function fetchEndpoint(path: string): Promise<FmpArticle[]> {
  const res = await fetch(`${BASE_URL}/${path}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'OpenAlice/1.0' },
    signal: AbortSignal.timeout(12_000),
  })
  if (!res.ok) {
    throw new Error(`FMP News HTTP ${res.status}: ${res.statusText}`)
  }
  const json = (await res.json()) as unknown
  if (Array.isArray(json)) return json as FmpArticle[]
  if (json && typeof json === 'object' && Array.isArray((json as { content?: unknown }).content)) {
    return (json as { content: FmpArticle[] }).content
  }
  return []
}

async function handlePoll(params: Record<string, unknown>) {
  const apiKey = getApiKey()
  const watchlist = Array.isArray(params['watchlist'])
    ? (params['watchlist'] as Array<{ assetClass?: string; symbol?: string }>)
    : []

  const topics: Array<{ path: string; categories: string[] }> = [
    { path: `general-latest?page=0&limit=15&apikey=${encodeURIComponent(apiKey)}`, categories: ['markets', 'macro'] },
    { path: `stocks-latest?page=0&limit=15&apikey=${encodeURIComponent(apiKey)}`, categories: ['markets', 'us'] },
    { path: `forex-latest?page=0&limit=10&apikey=${encodeURIComponent(apiKey)}`, categories: ['fx'] },
    { path: `crypto-latest?page=0&limit=10&apikey=${encodeURIComponent(apiKey)}`, categories: ['crypto'] },
  ]

  const watchEquities = watchlist
    .filter((w) => (!w.assetClass || w.assetClass === 'equity') && w.symbol && /^[A-Za-z.]{1,10}$/.test(w.symbol.trim()))
    .map((w) => w.symbol!.trim().toUpperCase())
    .slice(0, 10)

  if (watchEquities.length > 0) {
    topics.push({
      path: `stock?symbols=${encodeURIComponent(watchEquities.join(','))}&page=0&limit=20&apikey=${encodeURIComponent(apiKey)}`,
      categories: ['markets', 'us'],
    })
  }

  const byKey = new Map<string, Record<string, unknown>>()
  const settled = await Promise.allSettled(
    topics.map(async (t) => ({ categories: t.categories, rows: await fetchEndpoint(t.path) })),
  )

  for (const res of settled) {
    if (res.status !== 'fulfilled') continue
    for (const row of res.value.rows) {
      const mapped = mapFmpRow(row, res.value.categories)
      if (!mapped) continue
      const key = String(mapped['url'] ?? mapped['title'])
      if (!byKey.has(key)) byKey.set(key, mapped)
    }
  }

  if (byKey.size === 0 && settled.every((r) => r.status === 'rejected')) {
    const first = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    throw first?.reason ?? new Error('FMP news fetch failed')
  }

  return {
    items: [...byKey.values()],
    nextPollMs: 300_000,
  }
}

async function handleSearchNews(params: Record<string, unknown>) {
  const apiKey = getApiKey()
  const symbol = typeof params['symbol'] === 'string' ? params['symbol'].trim().toUpperCase() : ''
  const keyword = typeof params['keyword'] === 'string' ? params['keyword'].trim().toLowerCase() : ''
  const limit = Math.max(1, Math.min(50, Number(params['limit'] ?? 20) || 20))

  const rows = symbol
    ? await fetchEndpoint(`stock?symbols=${encodeURIComponent(symbol)}&page=0&limit=${limit}&apikey=${encodeURIComponent(apiKey)}`)
    : await fetchEndpoint(`general-latest?page=0&limit=50&apikey=${encodeURIComponent(apiKey)}`)

  const items: Array<Record<string, unknown>> = []
  for (const row of rows) {
    const mapped = mapFmpRow(row, ['markets', 'us'])
    if (!mapped) continue
    if (keyword) {
      const hay = `${String(mapped['title'])} ${String(mapped['content'])}`.toLowerCase()
      if (!hay.includes(keyword)) continue
    }
    items.push(mapped)
    if (items.length >= limit) break
  }
  return { items }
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
        defaultPollMs: 300_000,
        supports_search: true,
        supports_watchlist: true,
        categories: ['markets', 'us', 'crypto', 'fx'],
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
