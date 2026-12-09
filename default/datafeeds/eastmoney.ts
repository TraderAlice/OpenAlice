/**
 * OpenAlice Official Datafeed Script — Eastmoney 东方财富 (`eastmoney`).
 *
 * Zero-dependency Stdio JSON v1 Datafeed covering China A-share discovery
 * (Chinese name / ticker / pinyin) and front-adjusted (前复权, fqt=1) K-lines
 * via Eastmoney's public endpoints.
 *
 * Fork this script into any Workspace (`alice datafeed fork --id eastmoney`)
 * to patch anti-scraping headers, cookies, or alternate endpoints in place.
 */

import { readFileSync } from 'node:fs'

const KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'
const SUGGEST_URL = 'https://searchapi.eastmoney.com/api/suggest/get'
const SUGGEST_TOKEN = 'D43BF722C8E33BDC906FB84D85E326E8'
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://quote.eastmoney.com/',
  Connection: 'close',
}

function formatError(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = (err as { cause?: unknown }).cause
  if (cause instanceof Error) {
    const code = (cause as { code?: string }).code
    return `${err.message} (${code ? `${code}: ` : ''}${cause.message})`
  }
  return err.message
}

async function fetchWithRetry(url: string, timeoutMs: number, attempts = 2): Promise<Response> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeoutMs) })
    } catch (err) {
      lastErr = err
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 250 * (i + 1)))
    }
  }
  throw lastErr
}

const SUPPORTED_RESOLUTIONS = ['1', '5', '15', '30', '60', '1D', '1W'] as const

const RES_TO_KLT: Record<string, string> = {
  '1': '1',
  '5': '5',
  '15': '15',
  '30': '30',
  '60': '60',
  '1D': '101',
  '1W': '102',
}

/** Normalize `1.600519`, `600519.SH`, `000858.SZ`, or bare `600519` → Eastmoney secid. */
function toSecid(symbol: string): string {
  const trimmed = symbol.trim().toUpperCase()
  if (/^\d+\.\d+$/.test(trimmed)) return trimmed
  const sh = trimmed.match(/^(\d{6})\.(SH|SS)$/)
  if (sh) return `1.${sh[1]}`
  const sz = trimmed.match(/^(\d{6})\.SZ$/)
  if (sz) return `0.${sz[1]}`
  const bj = trimmed.match(/^(\d{6})\.BJ$/)
  if (bj) return `0.${bj[1]}`
  if (/^\d{6}$/.test(trimmed)) {
    return /^[569]/.test(trimmed) ? `1.${trimmed}` : `0.${trimmed}`
  }
  return trimmed
}

function formatYmd(unixSec: number): string {
  return new Date(unixSec * 1000).toISOString().slice(0, 10).replace(/-/g, '')
}

async function handleSearch(params: Record<string, unknown>) {
  const query = String(params['query'] ?? '').trim()
  if (!query) return []
  const limit = Math.max(1, Math.min(20, Number(params['limit'] ?? 12) || 12))
  const url = `${SUGGEST_URL}?input=${encodeURIComponent(query)}&type=14&count=${limit}&token=${SUGGEST_TOKEN}`
  const res = await fetchWithRetry(url, 10_000)
  if (!res.ok) throw new Error(`Eastmoney search HTTP ${res.status}: ${res.statusText}`)
  const raw = (await res.json()) as {
    QuotationCodeTable?: {
      Data?: Array<{
        Code?: string
        Name?: string
        SecurityType?: string | number
        SecurityTypeName?: string
        MktNum?: string | number
      }>
    }
  }
  const rows = raw.QuotationCodeTable?.Data ?? []
  return rows
    .filter((d) => Number(d.SecurityType) === 1 || Number(d.SecurityType) === 2)
    .filter((d) => d.Code && d.MktNum !== undefined)
    .map((d) => ({
      symbol: `${d.MktNum}.${d.Code}`,
      description: d.Name ? `${d.Name}${d.SecurityTypeName ? ` (${d.SecurityTypeName})` : ''}` : `${d.Code}`,
      type: 'stock',
      assetClass: 'equity',
    }))
}

async function handleResolve(params: Record<string, unknown>) {
  const symbol = String(params['symbol'] ?? '').trim()
  return {
    name: symbol,
    description: `${symbol} (东方财富 · 前复权)`,
    type: 'stock',
    timezone: 'Asia/Shanghai',
    session: '0930-1130,1300-1500',
    minmov: 1,
    pricescale: 100,
    supported_resolutions: [...SUPPORTED_RESOLUTIONS],
    has_intraday: true,
    has_daily: true,
    has_weekly_and_monthly: true,
  }
}

async function handleGetBars(params: Record<string, unknown>) {
  const symbol = String(params['symbol'] ?? '').trim()
  const resolution = String(params['resolution'] ?? '1D')
  const klt = RES_TO_KLT[resolution]
  if (!klt) throw new Error(`eastmoney does not support resolution "${resolution}"`)

  const secid = toSecid(symbol)
  const explicitStart = typeof params['explicitStartDate'] === 'string' ? params['explicitStartDate'].replace(/-/g, '') : undefined
  const explicitEnd = typeof params['explicitEndDate'] === 'string' ? params['explicitEndDate'].replace(/-/g, '') : undefined
  const fromSec = Number(params['from'] ?? 0)
  const toSec = Number(params['to'] ?? Math.floor(Date.now() / 1000))
  const beg = explicitStart ?? (Number.isFinite(fromSec) && fromSec > 0 ? formatYmd(fromSec) : '0')
  const end = explicitEnd ?? (Number.isFinite(toSec) && toSec > 0 ? formatYmd(toSec) : '20500101')

  const url =
    `${KLINE_URL}?secid=${encodeURIComponent(secid)}&klt=${klt}&fqt=1&beg=${beg}&end=${end}` +
    '&fields1=f1,f2,f3,f4,f5&fields2=f51,f52,f53,f54,f55,f56,f57'

  const res = await fetchWithRetry(url, 12_000)
  if (!res.ok) throw new Error(`Eastmoney kline HTTP ${res.status}: ${res.statusText}`)
  const raw = (await res.json()) as { data?: { klines?: string[] } | null }
  const klines = raw.data?.klines ?? []
  if (klines.length === 0) return { bars: [], noData: true }

  const isDaily = resolution === '1D' || resolution === '1W'
  const byTime = new Map<number, { time: number; open: number; high: number; low: number; close: number; volume?: number; date?: string }>()

  for (const line of klines) {
    // Eastmoney CSV is OCHL order: date, open, close, high, low, volume, amount
    const [dateStr, openStr, closeStr, highStr, lowStr, volStr] = line.split(',')
    if (!dateStr) continue
    const open = Number(openStr)
    const close = Number(closeStr)
    const high = Number(highStr)
    const low = Number(lowStr)
    const volume = Number(volStr)
    if (![open, high, low, close].every(Number.isFinite)) continue

    let timeMs: number
    if (dateStr.includes(' ')) {
      const [dPart, tPart] = dateStr.split(' ')
      const hms = tPart && tPart.split(':').length === 2 ? `${tPart}:00` : (tPart ?? '00:00:00')
      timeMs = Date.parse(`${dPart}T${hms}+08:00`)
    } else {
      timeMs = Date.parse(`${dateStr}T00:00:00.000Z`)
    }
    if (!Number.isFinite(timeMs)) continue

    byTime.set(timeMs, {
      time: Math.trunc(timeMs),
      open,
      high: Math.max(open, high, low, close),
      low: Math.min(open, high, low, close),
      close,
      ...(Number.isFinite(volume) && volume >= 0 ? { volume } : {}),
      ...(isDaily ? { date: dateStr.slice(0, 10) } : {}),
    })
  }

  const bars = [...byTime.values()].sort((a, b) => a.time - b.time)
  return { bars, noData: bars.length === 0 }
}

async function main() {
  const req = JSON.parse(readFileSync(0, 'utf8')) as { protocol: number; method: string; params?: Record<string, unknown> }
  const params = req.params ?? {}

  if (req.method === 'getConfig') {
    console.log(JSON.stringify({
      ok: true,
      data: {
        supported_resolutions: [...SUPPORTED_RESOLUTIONS],
        supports_search: true,
        supports_quotes: false,
        supports_depth: false,
      },
    }))
    return
  }
  if (req.method === 'searchSymbols') {
    console.log(JSON.stringify({ ok: true, data: await handleSearch(params) }))
    return
  }
  if (req.method === 'resolveSymbol') {
    console.log(JSON.stringify({ ok: true, data: await handleResolve(params) }))
    return
  }
  if (req.method === 'getBars') {
    console.log(JSON.stringify({ ok: true, data: await handleGetBars(params) }))
    return
  }

  console.log(JSON.stringify({ ok: false, error: `Unsupported method: ${req.method}`, unsupported: true }))
}

main().catch((err) => {
  const msg = formatError(err)
  console.error(err instanceof Error ? `${err.stack ?? msg}${err.cause ? `\nCaused by: ${String(err.cause)}` : ''}` : msg)
  console.log(JSON.stringify({ ok: false, error: msg }))
  process.exit(1)
})
