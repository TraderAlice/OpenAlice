/**
 * OpenAlice Official Newsfeed Script — Jin10 Flash 金十数据快讯 (`jin10`).
 *
 * Zero-dependency Stdio JSON v1 hot scraper for 7×24 global macro, central bank,
 * FX, gold, oil, and futures flash dispatches. Maps Jin10's `important === 1`
 * flag directly to OpenAlice's `Important` view.
 *
 * Fork into any Workspace (`alice newsfeed fork --id jin10`) to customize headers
 * or filter channels.
 */

import { readFileSync } from 'node:fs'

const FLASH_URL =
  process.env['OPENALICE_JIN10_FLASH_URL'] ||
  'https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1'

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'x-app-id': 'bVBF4FyRTn5NJF5n',
  'x-version': '1.0.0',
  Referer: 'https://www.jin10.com/',
  Accept: 'application/json',
  Connection: 'close',
}

async function fetchWithRetry(url: string, attempts = 2): Promise<Response> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10_000) })
    } catch (err) {
      lastErr = err
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 300 * (i + 1)))
    }
  }
  throw lastErr
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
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

function computeAdaptivePollMs(): number {
  const utcDay = new Date().getUTCDay()
  return utcDay === 0 || utcDay === 6 ? 180_000 : 60_000
}

function classifyCategories(text: string): string[] {
  const cats = new Set<string>(['macro'])
  if (/汇率|美元|欧元|日元|英镑|人民币|外汇|USD|EUR|JPY|GBP|CNH/i.test(text)) cats.add('fx')
  if (/黄金|白银|原油|WTI|布伦特|铜|天然气|期货|大宗/i.test(text)) cats.add('futures')
  if (/国债|美债|收益率|美联储|央行|利率|降息|加息|鲍威尔|非农|CPI|PCE/i.test(text)) cats.add('bonds')
  if (/美股|纳指|标普|道指|华尔街/i.test(text)) cats.add('us')
  if (/A股|沪指|深成指|创业板/.test(text)) cats.add('a-shares')
  if (/港股|恒指/.test(text)) cats.add('hk')
  return [...cats]
}

interface Jin10Item {
  id?: string
  time?: string
  type?: number
  important?: number
  extras?: { ad?: boolean }
  data?: {
    title?: string
    content?: string
    pic?: string
    source_link?: string
  }
}

function splitFlashHeadlineAndSummary(
  rawTitle: string,
  rawContent: string,
): { title: string; summary: string } {
  let title = rawTitle.trim()
  let summary = rawContent.trim()

  if (!title) {
    const bracket = summary.match(/^【([^】]{2,80})】(.*)$/s)
    if (bracket) {
      title = bracket[1]!.trim()
      summary = bracket[2]!.trim()
    } else {
      const [firstLineRaw = '', ...restLines] = summary.split('\n')
      const firstLine = firstLineRaw.trim()
      const rest = restLines.join('\n').trim()

      if (firstLine.length > 84) {
        // Prefer splitting on a natural sentence/clause boundary within the headline budget
        // so neither the headline nor the remainder repeats or cuts mid-clause.
        const headWindow = firstLine.slice(0, 84)
        const clauseMatch = headWindow.match(/^(.{12,80}?)[。！？；]|^(.{12,80}?)\.\s+/)
        if (clauseMatch) {
          const fullMatched = clauseMatch[0]!
          const cleanHead = (clauseMatch[1] ?? clauseMatch[2] ?? fullMatched).trim()
          const tailFirst = firstLine.slice(fullMatched.length).trim()
          title = cleanHead
          summary = [tailFirst, rest].filter(Boolean).join('\n').trim()
        } else {
          title = `${firstLine.slice(0, 81)}...`
          const tailFirst = firstLine.slice(81).trim()
          summary = [tailFirst, rest].filter(Boolean).join('\n').trim()
        }
      } else {
        title = firstLine
        summary = rest
      }
    }
  } else if (summary) {
    const bracketPrefix = `【${title}】`
    if (summary.startsWith(bracketPrefix)) {
      summary = summary.slice(bracketPrefix.length).trim()
    } else if (summary.startsWith(title)) {
      const after = summary.slice(title.length).replace(/^[\s:：—\-]+/, '').trim()
      summary = after
    }
  }

  if (summary.trim() === title.trim()) {
    summary = ''
  }

  return { title, summary }
}

async function handlePoll(params: Record<string, unknown>) {
  const limit = Math.max(5, Math.min(50, Number(params['limit'] ?? 25) || 25))
  const cursor = typeof params['cursor'] === 'string' ? params['cursor'] : ''

  const res = await fetchWithRetry(FLASH_URL)
  if (!res.ok) {
    throw new Error(`Jin10 HTTP ${res.status}: ${res.statusText}`)
  }
  const json = (await res.json()) as { data?: Jin10Item[] }
  const rows = Array.isArray(json?.data) ? json.data : []

  const items: Array<Record<string, unknown>> = []
  let maxCursor = cursor

  for (const row of rows.slice(0, limit)) {
    if (row.extras?.ad || row.type === 1) continue
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (id && id > maxCursor) maxCursor = id
    if (cursor && id && id <= cursor) continue

    const rawTitle = stripHtml(row.data?.title ?? '')
    const rawContent = stripHtml(row.data?.content ?? '')
    if (!rawTitle && !rawContent) continue

    const { title, summary } = splitFlashHeadlineAndSummary(rawTitle, rawContent)
    if (!title) continue

    const publishedAt = parseChinaTimeMs(row.time)
    const importance = row.important === 1 ? 'important' : 'normal'
    const categories = classifyCategories(`${title} ${summary}`)
    const url = typeof row.data?.source_link === 'string' && /^https?:\/\//i.test(row.data.source_link.trim())
      ? row.data.source_link.trim()
      : null
    const image = typeof row.data?.pic === 'string' && /^https?:\/\//i.test(row.data.pic.trim())
      ? row.data.pic.trim()
      : null

    items.push({
      ...(id ? { id } : {}),
      title,
      content: summary,
      publishedAt,
      url,
      source: 'jin10',
      categories,
      symbols: [],
      importance,
      ...(image ? { image } : {}),
    })
  }

  return {
    items,
    cursor: maxCursor || (params['cursor'] ?? null),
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
        categories: ['macro', 'fx', 'futures', 'bonds'],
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
