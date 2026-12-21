/**
 * OpenAlice Official Newsfeed Script — CLS Telegraph 财联社电报 (`cls`).
 *
 * Zero-dependency Stdio JSON v1 hot scraper for 7×24 China & global market
 * telegraphs. Extracts red-alert importance (`level: A | B`), concept subjects,
 * related stock symbols, and adapts `nextPollMs` between active trading hours
 * and weekend quiet windows.
 *
 * Fork into any Workspace (`alice newsfeed fork --id cls`) to customize headers,
 * endpoints, or keyword tagging.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const ENDPOINTS = [
  'https://www.cls.cn/v1/roll/get_roll_list',
  'https://api3.cls.cn/v1/roll/get_roll_list',
]

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://www.cls.cn/telegraph',
  Connection: 'close',
}

function buildSignedQuery(params: Record<string, string>): string {
  const sorted = Object.entries(params)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const sha1 = createHash('sha1').update(sorted).digest('hex')
  const sign = createHash('md5').update(sha1).digest('hex')
  return `${sorted}&sign=${sign}`
}

function computeAdaptivePollMs(): number {
  const now = new Date()
  const utcDay = now.getUTCDay()
  if (utcDay === 0 || utcDay === 6) return 180_000
  // China market active window ~01:00–08:00 UTC (09:00–16:00 CST) -> 45s, else 75s
  const utcHour = now.getUTCHours()
  return utcHour >= 1 && utcHour <= 8 ? 45_000 : 75_000
}

function normalizeTickerCode(raw: string): { symbol: string; boardCategory?: string } | null {
  const clean = raw.trim().toUpperCase().replace(/^(SH|SZ|BJ|HK|US)/, '')
  if (!clean) return null
  if (/^\d{6}$/.test(clean)) {
    if (clean.startsWith('300') || clean.startsWith('301')) return { symbol: clean, boardCategory: 'chinext' }
    if (clean.startsWith('688') || clean.startsWith('689')) return { symbol: clean, boardCategory: 'star' }
    if (/^[489]/.test(clean) && !clean.startsWith('6')) return { symbol: clean, boardCategory: 'bse' }
    return { symbol: clean, boardCategory: 'a-shares' }
  }
  if (/^\d{4,5}$/.test(clean)) {
    return { symbol: `${clean.padStart(4, '0')}.HK`, boardCategory: 'hk' }
  }
  return { symbol: clean }
}

function inferCategoriesAndSentiment(text: string, subjectNames: string[]): {
  categories: string[]
  sentiment?: 'positive' | 'negative'
} {
  const cats = new Set<string>(['a-shares'])
  const joined = `${text} ${subjectNames.join(' ')}`
  if (/期货|大宗|原油|黄金|铜|铁矿/.test(joined)) cats.add('futures')
  if (/港股|恒指|恒生/.test(joined)) cats.add('hk')
  if (/美股|纳斯达克|标普|道琼斯|美联储|FOMC/i.test(joined)) cats.add('us')
  if (/央行|利率|国债|债券|LPR|MLF/.test(joined)) {
    cats.add('macro')
    cats.add('bonds')
  }
  if (/外汇|人民币|美元|汇率/.test(joined)) cats.add('fx')
  if (/IPO|新股|申购|上市/.test(joined)) cats.add('ipo')
  if (/ETF|基金|公募/.test(joined)) cats.add('funds')
  if (subjectNames.length > 0) cats.add('themes')

  let sentiment: 'positive' | 'negative' | undefined
  if (/回购|增持|预增|大涨|中标|获批|突破|利好|净利增长/.test(text) && !/减持|预亏|下跌/.test(text)) {
    sentiment = 'positive'
  } else if (/减持|立案|调查|预亏|违约|警示函|暴跌|下调|处罚/.test(text) && !/增持|预增/.test(text)) {
    sentiment = 'negative'
  }

  return { categories: [...cats], ...(sentiment ? { sentiment } : {}) }
}

interface ClsRollItem {
  id?: number | string
  title?: string
  brief?: string
  content?: string
  ctime?: number
  level?: string
  is_ad?: number
  img?: string
  shareurl?: string
  stock_list?: Array<{ StockID?: string; stock_id?: string; code?: string }>
  subjects?: Array<{ subject_name?: string }>
}

async function fetchRollList(limit: number): Promise<ClsRollItem[]> {
  const qs = buildSignedQuery({
    app: 'CailianpressWeb',
    cuid: 'cls-openalice',
    os: 'web',
    rn: String(Math.max(5, Math.min(50, limit))),
    sv: '8.4.6',
  })
  let lastErr: unknown
  for (const base of ENDPOINTS) {
    try {
      const res = await fetch(`${base}?${qs}`, {
        headers: HEADERS,
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as { errno?: number; data?: { roll_data?: ClsRollItem[] } }
      if (Array.isArray(json?.data?.roll_data)) {
        return json.data.roll_data
      }
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('CLS telegraph endpoints unreachable')
}

async function handlePoll(params: Record<string, unknown>) {
  const limit = Math.max(5, Math.min(50, Number(params['limit'] ?? 25) || 25))
  const cursorId = params['cursor'] ? Number(params['cursor']) : 0
  const rows = await fetchRollList(limit)

  const items: Array<Record<string, unknown>> = []
  let maxId = cursorId

  for (const row of rows) {
    if (row.is_ad === 1) continue
    const numId = Number(row.id ?? 0)
    if (Number.isFinite(numId) && numId > maxId) maxId = numId
    if (cursorId > 0 && Number.isFinite(numId) && numId <= cursorId) continue

    const rawBody = (row.content || row.brief || '').trim()
    let title = (row.title || '').trim()
    let content = rawBody
    if (!title && rawBody) {
      const bracketMatch = rawBody.match(/^【([^】]{2,80})】(.*)$/s)
      if (bracketMatch) {
        title = bracketMatch[1]!.trim()
        content = bracketMatch[2]!.trim() || rawBody
      } else {
        title = rawBody.slice(0, 72)
      }
    }
    if (!title) continue

    const ctimeSec = Number(row.ctime ?? 0)
    const publishedAt = ctimeSec > 0 ? ctimeSec * 1000 : Date.now()

    const subjectNames = (row.subjects ?? [])
      .map((s) => (s.subject_name ?? '').trim())
      .filter(Boolean)

    const { categories, sentiment } = inferCategoriesAndSentiment(`${title} ${content}`, subjectNames)
    const catSet = new Set(categories)
    for (const subj of subjectNames.slice(0, 3)) catSet.add(subj)

    const symbols: string[] = []
    for (const st of row.stock_list ?? []) {
      const code = st.StockID ?? st.stock_id ?? st.code ?? ''
      const norm = normalizeTickerCode(code)
      if (norm) {
        symbols.push(norm.symbol)
        if (norm.boardCategory) catSet.add(norm.boardCategory)
      }
    }

    const level = (row.level ?? '').toUpperCase()
    const importance = level === 'A' || level === 'B' ? 'important' : 'normal'
    const idStr = row.id !== undefined ? String(row.id) : undefined
    const url = idStr ? `https://www.cls.cn/detail/${idStr}` : (row.shareurl || null)
    const image = typeof row.img === 'string' && /^https?:\/\//i.test(row.img.trim()) ? row.img.trim() : null

    items.push({
      ...(idStr ? { id: idStr } : {}),
      title,
      content,
      publishedAt,
      url,
      source: 'cls',
      categories: [...catSet],
      symbols,
      importance,
      ...(sentiment ? { sentiment } : {}),
      ...(image ? { image } : {}),
    })
  }

  return {
    items,
    cursor: maxId > 0 ? String(maxId) : (params['cursor'] ?? null),
    nextPollMs: computeAdaptivePollMs(),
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
        defaultPollMs: 60_000,
        supports_search: false,
        supports_watchlist: false,
        categories: ['a-shares', 'macro', 'themes'],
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
