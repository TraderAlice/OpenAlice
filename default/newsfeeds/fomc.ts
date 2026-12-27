/**
 * OpenAlice Official Newsfeed Script — Federal Reserve FOMC Documents (`fomc`).
 *
 * Ported from OpenAlice's internal FOMC calendar scraper (`fomc-documents.ts`).
 * Scrapes the Federal Reserve's FOMC calendar page for official monetary policy
 * statements, meeting minutes, and Summary of Economic Projections (SEP).
 *
 * Fork into any Workspace (`alice newsfeed fork --id fomc`) to customize.
 */

import { readFileSync } from 'node:fs'

const FED_BASE = 'https://www.federalreserve.gov'
const FOMC_CALENDAR_URL = `${FED_BASE}/monetarypolicy/fomccalendars.htm`

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
}

function isoDateFromYmd(ymd: string): string {
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`
}

const PATTERNS: ReadonlyArray<{
  re: RegExp
  type: string
  title: (dateStr: string) => string
  summary: (dateStr: string) => string
}> = [
  {
    re: /\/newsevents\/pressreleases\/monetary(\d{8})a1?\.htm/g,
    type: 'statement',
    title: (d) => `FOMC Monetary Policy Statement (${d})`,
    summary: (d) => `Federal Open Market Committee official monetary policy statement released on ${d}.`,
  },
  {
    re: /\/monetarypolicy\/fomcminutes(\d{8})\.htm/g,
    type: 'minutes',
    title: (d) => `FOMC Meeting Minutes (${d})`,
    summary: (d) => `Minutes of the Federal Open Market Committee meeting for ${d}.`,
  },
  {
    re: /\/monetarypolicy\/files\/fomcprojtabl(\d{8})\.pdf/g,
    type: 'projections',
    title: (d) => `FOMC Summary of Economic Projections (${d})`,
    summary: (d) => `Federal Reserve FOMC economic projection materials (dot plot & macro forecasts) for ${d}.`,
  },
]

async function handlePoll(params: Record<string, unknown>) {
  const limit = Math.max(5, Math.min(60, Number(params['limit'] ?? 20) || 20))
  const res = await fetch(FOMC_CALENDAR_URL, {
    headers: HEADERS,
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    throw new Error(`FOMC calendar HTTP ${res.status}: ${res.statusText}`)
  }
  const html = await res.text()

  const seen = new Set<string>()
  const rows: Array<{
    id: string
    ymd: string
    title: string
    content: string
    publishedAt: number
    url: string
  }> = []

  for (const pat of PATTERNS) {
    const regex = new RegExp(pat.re.source, 'g')
    for (const m of html.matchAll(regex)) {
      const ymd = m[1]!
      const dateStr = isoDateFromYmd(ymd)
      const id = `${pat.type}-${ymd}`
      if (seen.has(id)) continue
      seen.add(id)
      // FOMC releases normally land at 14:00 ET (18:00/19:00 UTC)
      const publishedAt = Date.parse(`${dateStr}T18:00:00Z`)
      if (!Number.isFinite(publishedAt)) continue
      rows.push({
        id,
        ymd,
        title: pat.title(dateStr),
        content: pat.summary(dateStr),
        publishedAt,
        url: `${FED_BASE}${m[0]}`,
      })
    }
  }

  rows.sort((a, b) => b.publishedAt - a.publishedAt)
  const items = rows.slice(0, limit).map((row) => ({
    id: row.id,
    title: row.title,
    content: row.content,
    publishedAt: row.publishedAt,
    url: row.url,
    source: 'fomc',
    categories: ['macro', 'us', 'bonds'],
    symbols: ['SPY', 'QQQ', 'TLT', 'DXY'],
    importance: 'important',
  }))

  return {
    items,
    nextPollMs: 1_800_000,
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
        defaultPollMs: 1_800_000,
        supports_search: false,
        supports_watchlist: false,
        categories: ['macro', 'us', 'bonds'],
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
