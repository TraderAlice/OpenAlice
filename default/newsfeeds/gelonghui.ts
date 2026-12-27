/**
 * OpenAlice Official Newsfeed Script — Gelonghui Live 格隆汇实时快讯 (`gelonghui`).
 *
 * Zero-dependency Stdio JSON v1 hot scraper for 7×24 Hong Kong, US, China ADR,
 * and A-share live dispatches without requiring an external RSSHub instance.
 *
 * Fork into any Workspace (`alice newsfeed fork --id gelonghui`) to customize.
 */

import { readFileSync } from 'node:fs'

const LIVE_URL = 'https://www.gelonghui.com/api/live-channels/all/lives/v4?category=all'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://www.gelonghui.com/live',
  Accept: 'application/json',
  Connection: 'close',
}

interface GelonghuiRow {
  id?: number | string
  title?: string
  content?: string
  contentPrefix?: string
  createTimestamp?: number
  level?: number
  route?: string
  relatedStocks?: Array<{
    code?: string
    market?: string
    name?: string
  }> | null
}

function mapStockSymbol(codeRaw: string, marketRaw?: string): { symbol: string; category?: string } | null {
  const code = codeRaw.trim().toUpperCase()
  if (!code) return null
  const market = (marketRaw ?? '').trim().toUpperCase()
  if (market === 'HK' || /^\d{5}$/.test(code)) {
    const num = code.replace(/^HK/, '').slice(-4).padStart(4, '0')
    return { symbol: `${num}.HK`, category: 'hk' }
  }
  if (market === 'SH' || market === 'SZ' || /^\d{6}$/.test(code)) {
    return { symbol: code, category: 'a-shares' }
  }
  if (market === 'US' || /^[A-Z]{1,6}$/.test(code)) {
    return { symbol: code, category: 'us' }
  }
  return { symbol: code }
}

async function handlePoll(params: Record<string, unknown>) {
  const limit = Math.max(5, Math.min(50, Number(params['limit'] ?? 25) || 25))
  const cursorId = params['cursor'] ? Number(params['cursor']) : 0

  const res = await fetch(`${LIVE_URL}&limit=${limit}`, {
    headers: HEADERS,
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`Gelonghui HTTP ${res.status}: ${res.statusText}`)
  }
  const json = (await res.json()) as { result?: GelonghuiRow[] }
  const rows = Array.isArray(json?.result) ? json.result : []

  const items: Array<Record<string, unknown>> = []
  let maxId = cursorId

  for (const row of rows) {
    const numId = Number(row.id ?? 0)
    if (Number.isFinite(numId) && numId > maxId) maxId = numId
    if (cursorId > 0 && Number.isFinite(numId) && numId <= cursorId) continue

    const rawBody = (row.content ?? '').trim()
    let title = (row.title ?? '').trim()
    let content = rawBody
    if (!title && rawBody) {
      const cleaned = row.contentPrefix && rawBody.startsWith(row.contentPrefix)
        ? rawBody.slice(row.contentPrefix.length).trim()
        : rawBody.replace(/^格隆汇\d+月\d+日[｜|]/, '').trim()
      title = cleaned.length > 84 ? `${cleaned.slice(0, 81)}...` : cleaned
      content = rawBody
    }
    if (!title) continue

    const tsSec = Number(row.createTimestamp ?? 0)
    const publishedAt = tsSec > 0
      ? (tsSec < 100_000_000_000 ? tsSec * 1000 : tsSec)
      : Date.now()

    const cats = new Set<string>(['hk'])
    const symbols: string[] = []
    for (const st of row.relatedStocks ?? []) {
      const mapped = st.code ? mapStockSymbol(st.code, st.market) : null
      if (mapped) {
        symbols.push(mapped.symbol)
        if (mapped.category) cats.add(mapped.category)
      }
    }
    if (/美股|纳指|标普|中概/.test(`${title} ${content}`)) cats.add('us')
    if (/中概/.test(`${title} ${content}`)) cats.add('china-concepts')
    if (/A股|沪深/.test(`${title} ${content}`)) cats.add('a-shares')

    const idStr = row.id !== undefined ? String(row.id) : undefined
    const url = typeof row.route === 'string' && /^https?:\/\//i.test(row.route.trim())
      ? row.route.trim()
      : idStr
        ? `https://www.gelonghui.com/live/${idStr}`
        : null
    const importance = typeof row.level === 'number' && row.level > 0 ? 'important' : 'normal'

    items.push({
      ...(idStr ? { id: idStr } : {}),
      title,
      content,
      publishedAt,
      url,
      source: 'gelonghui',
      categories: [...cats],
      symbols,
      importance,
    })
  }

  const utcDay = new Date().getUTCDay()
  const nextPollMs = utcDay === 0 || utcDay === 6 ? 240_000 : 90_000

  return {
    items,
    cursor: maxId > 0 ? String(maxId) : (params['cursor'] ?? null),
    nextPollMs,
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
        defaultPollMs: 90_000,
        supports_search: false,
        supports_watchlist: false,
        categories: ['hk', 'china-concepts', 'us', 'a-shares'],
      },
    }))
    return
  }

  if (req.method === 'poll') {
    const data = await handlePoll(req.params ?? {})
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
