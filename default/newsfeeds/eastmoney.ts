/**
 * OpenAlice Official Newsfeed Script — Eastmoney 东方财富 (`eastmoney`).
 *
 * Zero-dependency Stdio JSON v1 hot scraper covering:
 *  1. 7×24 China A-share & Hong Kong live market dispatches (`poll`)
 *  2. Automatic pre-fetching for A-share / HK Watchlist equities (`poll`)
 *  3. On-demand ticker & keyword news search (`searchNews`)
 *
 * Fork into any Workspace (`alice newsfeed fork --id eastmoney`) to customize.
 */

import { readFileSync } from 'node:fs'

const FAST_NEWS_URL = 'https://np-weblist.eastmoney.com/comm/web/getFastNewsList'
const SEARCH_NEWS_URL = 'https://search-api-web.eastmoney.com/search/jsonp'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://kuaixun.eastmoney.com/',
  Accept: 'application/json, text/plain, */*',
  Connection: 'close',
}

async function fetchWithRetry(url: string, headers: Record<string, string> = HEADERS, attempts = 2): Promise<Response> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
    } catch (err) {
      lastErr = err
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 300 * (i + 1)))
    }
  }
  throw lastErr
}

function parseChinaTimeMs(raw: string | undefined): number {
  if (!raw) return Date.now()
  const trimmed = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed.replace(/\s+/, 'T')}+08:00`)
    if (Number.isFinite(ms)) return ms
  }
  const fallback = Date.parse(trimmed)
  return Number.isFinite(fallback) ? fallback : Date.now()
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .trim()
}

function parseSecidToken(secid: string): { symbol: string; category?: string } | null {
  const trimmed = secid.trim().toUpperCase()
  const parts = trimmed.split('.')
  const code = parts.length === 2 ? parts[1]! : trimmed
  if (!code) return null
  if (/^\d{6}$/.test(code)) {
    if (code.startsWith('300') || code.startsWith('301')) return { symbol: code, category: 'chinext' }
    if (code.startsWith('688') || code.startsWith('689')) return { symbol: code, category: 'star' }
    if (/^[489]/.test(code) && !code.startsWith('6')) return { symbol: code, category: 'bse' }
    return { symbol: code, category: 'a-shares' }
  }
  if (/^\d{5}$/.test(code)) {
    return { symbol: `${code.slice(-4)}.HK`, category: 'hk' }
  }
  return { symbol: code }
}

function isChineseOrHkWatchlistSymbol(symbol: string): string | null {
  const clean = symbol.trim().toUpperCase()
  const m = clean.match(/^(?:[01]\.)?(\d{6})(?:\.(?:SH|SZ|SS|BJ))?$/)
  if (m) return m[1]!
  const hk = clean.match(/^(\d{4,5})\.HK$/)
  if (hk) return hk[1]!.padStart(5, '0')
  return null
}

function inferSentiment(text: string): 'positive' | 'negative' | undefined {
  if (/回购|增持|预增|分红|中标|获批|涨停|大涨|净利增长/.test(text) && !/减持|预亏|跌停/.test(text)) {
    return 'positive'
  }
  if (/减持|立案|调查|预亏|违约|警示函|跌停|暴跌|处罚/.test(text) && !/增持|预增/.test(text)) {
    return 'negative'
  }
  return undefined
}

interface FastNewsRow {
  code?: string
  title?: string
  summary?: string
  showTime?: string
  titleColor?: number
  realSort?: string
  stockList?: string[]
  image?: string[]
}

async function fetchFastNews(pageSize: number): Promise<FastNewsRow[]> {
  const qs = new URLSearchParams({
    client: 'web',
    biz: 'web_724',
    fastColumn: '102',
    sortEnd: '',
    pageSize: String(Math.max(5, Math.min(50, pageSize))),
    req_trace: String(Date.now()),
  })
  const res = await fetchWithRetry(`${FAST_NEWS_URL}?${qs.toString()}`)
  if (!res.ok) throw new Error(`Eastmoney 7x24 HTTP ${res.status}`)
  const json = (await res.json()) as { data?: { fastNewsList?: FastNewsRow[] } }
  return Array.isArray(json?.data?.fastNewsList) ? json.data.fastNewsList : []
}

async function searchEastmoneyArticles(keyword: string, limit: number, boundSymbol?: string): Promise<Array<Record<string, unknown>>> {
  const payload = {
    uid: '',
    keyword,
    type: ['cmsArticleWebOld'],
    client: 'web',
    clientType: 'web',
    clientVersion: 'curr',
    param: {
      cmsArticleWebOld: {
        searchScope: 'default',
        sort: 'default',
        pageIndex: 1,
        pageSize: Math.max(1, Math.min(20, limit)),
        preTag: '',
        postTag: '',
      },
    },
  }
  const url = `${SEARCH_NEWS_URL}?cb=j&param=${encodeURIComponent(JSON.stringify(payload))}`
  const res = await fetchWithRetry(url, { ...HEADERS, Referer: 'https://so.eastmoney.com/' })
  if (!res.ok) throw new Error(`Eastmoney search HTTP ${res.status}`)
  const text = await res.text()
  const jsonMatch = text.match(/^[^(]*\((.*)\)\s*;?\s*$/s)
  const parsed = JSON.parse(jsonMatch ? jsonMatch[1]! : text) as {
    result?: {
      cmsArticleWebOld?: Array<{
        code?: string
        date?: string
        title?: string
        content?: string
        url?: string
        mediaName?: string
        image?: string
      }>
    }
  }
  const list = parsed?.result?.cmsArticleWebOld ?? []
  const out: Array<Record<string, unknown>> = []

  for (const row of list) {
    const title = stripHtml(row.title ?? '')
    if (!title) continue
    const content = stripHtml(row.content ?? '')
    const publishedAt = parseChinaTimeMs(row.date)
    const code = (row.code ?? '').trim()
    const articleUrl = typeof row.url === 'string' && /^https?:\/\//i.test(row.url.trim())
      ? row.url.trim()
      : code
        ? `https://finance.eastmoney.com/a/${code}.html`
        : null
    const image = typeof row.image === 'string' && /^https?:\/\//i.test(row.image.trim())
      ? row.image.trim()
      : null
    const symbols: string[] = []
    const cats = new Set<string>(['a-shares'])
    if (boundSymbol) {
      const parsedSym = parseSecidToken(boundSymbol)
      if (parsedSym) {
        symbols.push(parsedSym.symbol)
        if (parsedSym.category) cats.add(parsedSym.category)
      }
    }
    const sentiment = inferSentiment(`${title} ${content}`)
    out.push({
      ...(code ? { id: `art-${code}` } : {}),
      title,
      content,
      publishedAt,
      url: articleUrl,
      source: 'eastmoney',
      categories: [...cats],
      symbols,
      importance: 'normal',
      ...(sentiment ? { sentiment } : {}),
      ...(image ? { image } : {}),
    })
  }
  return out
}

async function handlePoll(params: Record<string, unknown>) {
  const limit = Math.max(5, Math.min(50, Number(params['limit'] ?? 20) || 20))
  const cursor = typeof params['cursor'] === 'string' ? params['cursor'] : ''
  const fastRows = await fetchFastNews(limit)

  const items: Array<Record<string, unknown>> = []
  let maxSort = cursor

  for (const row of fastRows) {
    const sortKey = (row.realSort ?? row.code ?? '').trim()
    if (sortKey && sortKey > maxSort) maxSort = sortKey
    if (cursor && sortKey && sortKey <= cursor) continue

    const summary = (row.summary ?? '').trim()
    let title = (row.title ?? '').trim()
    if (!title && summary) {
      const m = summary.match(/^【([^】]{2,80})】/)
      title = m ? m[1]!.trim() : summary.slice(0, 72)
    }
    if (!title) continue

    const cats = new Set<string>(['a-shares'])
    const symbols: string[] = []
    for (const secid of row.stockList ?? []) {
      const parsed = parseSecidToken(secid)
      if (parsed) {
        symbols.push(parsed.symbol)
        if (parsed.category) cats.add(parsed.category)
      }
    }
    if (/港股|恒生|恒指/.test(`${title} ${summary}`)) cats.add('hk')
    if (/IPO|新股|申购/.test(`${title} ${summary}`)) cats.add('ipo')
    if (/ETF|基金/.test(`${title} ${summary}`)) cats.add('funds')

    const code = (row.code ?? '').trim()
    const url = code ? `https://finance.eastmoney.com/a/${code}.html` : null
    const firstImg = Array.isArray(row.image) ? row.image[0] : undefined
    const image = typeof firstImg === 'string' && /^https?:\/\//i.test(firstImg.trim()) ? firstImg.trim() : null
    const importance = typeof row.titleColor === 'number' && row.titleColor > 0 ? 'important' : 'normal'
    const sentiment = inferSentiment(`${title} ${summary}`)

    items.push({
      ...(code ? { id: code } : {}),
      title,
      content: summary,
      publishedAt: parseChinaTimeMs(row.showTime),
      url,
      source: 'eastmoney',
      categories: [...cats],
      symbols,
      importance,
      ...(sentiment ? { sentiment } : {}),
      ...(image ? { image } : {}),
    })
  }

  // Also pre-fetch news for up to 5 Chinese/HK Watchlist equities
  const watchlist = Array.isArray(params['watchlist'])
    ? (params['watchlist'] as Array<{ assetClass?: string; symbol?: string }>)
    : []
  const cnWatchSymbols: string[] = []
  for (const entry of watchlist) {
    if (entry.assetClass && entry.assetClass !== 'equity') continue
    const code = entry.symbol ? isChineseOrHkWatchlistSymbol(entry.symbol) : null
    if (code && !cnWatchSymbols.includes(code)) {
      cnWatchSymbols.push(code)
      if (cnWatchSymbols.length >= 5) break
    }
  }

  if (cnWatchSymbols.length > 0) {
    const settled = await Promise.allSettled(
      cnWatchSymbols.map((sym) => searchEastmoneyArticles(sym, 3, sym)),
    )
    for (const r of settled) {
      if (r.status === 'fulfilled') items.push(...r.value)
    }
  }

  const utcDay = new Date().getUTCDay()
  const nextPollMs = utcDay === 0 || utcDay === 6 ? 240_000 : 90_000

  return {
    items,
    cursor: maxSort || (params['cursor'] ?? null),
    nextPollMs,
  }
}

async function handleSearchNews(params: Record<string, unknown>) {
  const symbol = typeof params['symbol'] === 'string' ? params['symbol'].trim() : ''
  const keyword = typeof params['keyword'] === 'string' ? params['keyword'].trim() : ''
  const limit = Math.max(1, Math.min(30, Number(params['limit'] ?? 12) || 12))
  const cleanSym = symbol ? (isChineseOrHkWatchlistSymbol(symbol) ?? symbol) : ''
  const query = [cleanSym, keyword].filter(Boolean).join(' ').trim()
  if (!query) return { items: [] }
  const items = await searchEastmoneyArticles(query, limit, cleanSym || undefined)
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
        defaultPollMs: 120_000,
        supports_search: true,
        supports_watchlist: true,
        categories: ['a-shares', 'hk'],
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
