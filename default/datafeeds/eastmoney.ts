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

const KLINE_URL = process.env['OPENALICE_EASTMONEY_KLINE_URL'] || 'https://push2his.eastmoney.com/api/qt/stock/kline/get'
const ULIST_URL = process.env['OPENALICE_EASTMONEY_ULIST_URL'] || 'https://push2.eastmoney.com/api/qt/ulist.np/get'
const CLIST_URL = process.env['OPENALICE_EASTMONEY_CLIST_URL'] || 'https://push2.eastmoney.com/api/qt/clist/get'
const QUOTE_FIELDS = 'f2,f3,f4,f5,f6,f8,f10,f12,f13,f14,f15,f16,f17,f18,f20'
const ASHARE_FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'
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
const SCANNER_PRESETS = ['gainers', 'losers', 'active'] as const

const RES_TO_KLT: Record<string, string> = {
  '1': '1',
  '5': '5',
  '15': '15',
  '30': '30',
  '60': '60',
  '1D': '101',
  '1W': '102',
}

/** Normalize `1.600519`, `600519.SH`, `600519.SS`, `000858.SZ`, `430047.BJ`, or bare `600519` → Eastmoney secid. */
function toSecid(symbol: string): string {
  const trimmed = symbol.trim().replace(/^eastmoney\|/i, '').toUpperCase()
  if (/^\d+\.\d+$/.test(trimmed)) return trimmed
  const sh = trimmed.match(/^(\d{6})\.(SH|SS)$/) ?? trimmed.match(/^(?:SH|SS)\.?(\d{6})$/)
  if (sh) return `1.${sh[1]}`
  const sz = trimmed.match(/^(\d{6})\.SZ$/) ?? trimmed.match(/^SZ\.?(\d{6})$/)
  if (sz) return `0.${sz[1]}`
  const bj = trimmed.match(/^(\d{6})\.BJ$/) ?? trimmed.match(/^BJ\.?(\d{6})$/)
  if (bj) return `0.${bj[1]}`
  if (/^\d{6}$/.test(trimmed)) {
    return /^(?:[56]|900)/.test(trimmed) ? `1.${trimmed}` : `0.${trimmed}`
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
    .filter((d) => {
      const st = Number(d.SecurityType)
      return st === 1 || st === 2 || st === 27
    })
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

function emNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const trimmed = v.trim()
    if (!trimmed || trimmed === '-') return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function emStr(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  if (!trimmed || trimmed === '-') return null
  // Eastmoney pads 3-character Chinese stock names with internal spaces (e.g. "五 粮 液").
  return trimmed.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1')
}

function isBeijingAshareCode(code: string): boolean {
  return /^(?:43|83|87|92)\d{4}$/.test(code)
}

function formatAshareSymbol(code: string, mkt: number): string {
  if (mkt === 1) return `${code}.SH`
  return `${code}.${isBeijingAshareCode(code) ? 'BJ' : 'SZ'}`
}

async function handleGetQuotes(params: Record<string, unknown>) {
  const rawSymbols = Array.isArray(params['symbols']) ? params['symbols'] : []
  const entries: Array<{ inputSym: string; secid: string; codeHint: string | null }> = []
  for (const raw of rawSymbols) {
    const inputSym = String(raw ?? '').trim()
    if (!inputSym) continue
    const secid = toSecid(inputSym)
    const codeMatch = secid.match(/^\d+\.(\d{6})$/)
    entries.push({ inputSym, secid, codeHint: codeMatch ? codeMatch[1]! : null })
  }
  if (entries.length === 0) return []

  const uniqueSecids = [...new Set(entries.map((e) => e.secid))]
  const url = `${ULIST_URL}?fltt=2&invt=2&fields=${QUOTE_FIELDS}&secids=${encodeURIComponent(uniqueSecids.join(','))}`
  const res = await fetchWithRetry(url, 12_000)
  if (!res.ok) throw new Error(`Eastmoney quotes HTTP ${res.status}: ${res.statusText}`)
  const payload = (await res.json()) as {
    data?: { diff?: Array<Record<string, unknown>> | Record<string, Record<string, unknown>> } | null
  }
  const rawDiff = payload.data?.diff
  const diffRows: Array<Record<string, unknown>> = Array.isArray(rawDiff)
    ? rawDiff
    : rawDiff && typeof rawDiff === 'object'
      ? Object.values(rawDiff)
      : []

  const bySecid = new Map<string, Record<string, unknown>>()
  const byCode = new Map<string, Record<string, unknown>>()
  for (const row of diffRows) {
    const code = String(row['f12'] ?? '').trim()
    const mkt = Number(row['f13'])
    if (!code) continue
    byCode.set(code, row)
    if (Number.isFinite(mkt)) {
      bySecid.set(`${mkt}.${code}`, row)
    }
  }

  return entries.map(({ inputSym, secid, codeHint }) => {
    const row = bySecid.get(secid) ?? (codeHint ? byCode.get(codeHint) : undefined)
    if (!row) {
      return {
        s: 'error' as const,
        n: inputSym,
        v: { errmsg: `No Eastmoney quote found for "${inputSym}"` },
      }
    }
    const code = String(row['f12'] ?? '').trim()
    const mkt = Number(row['f13'])
    const shortName = formatAshareSymbol(code, mkt)
    const name = emStr(row['f14'])
    return {
      s: 'ok' as const,
      n: inputSym,
      v: {
        lp: emNum(row['f2']),
        chp: emNum(row['f3']),
        ch: emNum(row['f4']),
        volume: emNum(row['f5']),
        dollar_volume: emNum(row['f6']),
        turnover_pct: emNum(row['f8']),
        relative_volume: emNum(row['f10']),
        high_price: emNum(row['f15']),
        low_price: emNum(row['f16']),
        open_price: emNum(row['f17']),
        prev_close_price: emNum(row['f18']),
        market_cap: emNum(row['f20']),
        short_name: shortName,
        description: name ?? shortName,
        exchange: mkt === 1 ? 'SSE' : isBeijingAshareCode(code) ? 'BSE' : 'SZSE',
        asset_class: 'equity',
      },
    }
  })
}

const SORT_BY_TO_FID: Record<string, string> = {
  change_pct: 'f3',
  dollar_volume: 'f6',
  volume: 'f5',
  relative_volume: 'f10',
  market_cap: 'f20',
  price: 'f2',
}

async function handleScan(params: Record<string, unknown>) {
  const preset = typeof params['preset'] === 'string' && params['preset'].trim()
    ? params['preset'].trim()
    : 'active'
  const sortBy = typeof params['sortBy'] === 'string' ? params['sortBy'].trim() : ''
  const sortOrder = params['sortOrder'] === 'asc' || params['sortOrder'] === 'desc'
    ? params['sortOrder']
    : undefined
  const limit = Math.max(1, Math.min(100, Math.floor(Number(params['limit'] ?? 25) || 25)))

  let fid = 'f3'
  let po = 1
  if (preset === 'losers') {
    fid = 'f3'
    po = 0
  } else if (preset === 'active') {
    fid = 'f6'
    po = 1
  } else {
    fid = 'f3'
    po = 1
  }

  if (sortBy && SORT_BY_TO_FID[sortBy]) {
    fid = SORT_BY_TO_FID[sortBy]!
  }
  if (sortOrder === 'asc') po = 0
  else if (sortOrder === 'desc') po = 1

  const pz = Math.min(100, Math.max(limit + 15, 30))
  const url =
    `${CLIST_URL}?pn=1&pz=${pz}&po=${po}&np=1&fltt=2&invt=2&fid=${fid}` +
    `&fs=${ASHARE_FS}&fields=${QUOTE_FIELDS}`

  const res = await fetchWithRetry(url, 12_000)
  if (!res.ok) throw new Error(`Eastmoney scan HTTP ${res.status}: ${res.statusText}`)
  const payload = (await res.json()) as {
    data?: {
      total?: number
      diff?: Array<Record<string, unknown>> | Record<string, Record<string, unknown>>
    } | null
  }
  const rawDiff = payload.data?.diff
  const diffRows: Array<Record<string, unknown>> = Array.isArray(rawDiff)
    ? rawDiff
    : rawDiff && typeof rawDiff === 'object'
      ? Object.values(rawDiff)
      : []

  const allRows: Array<Record<string, unknown>> = []
  for (const d of diffRows) {
    const code = String(d['f12'] ?? '').trim()
    const mkt = Number(d['f13'])
    if (!code || !Number.isFinite(mkt)) continue
    allRows.push({
      symbol: formatAshareSymbol(code, mkt),
      nativeSymbol: `${mkt}.${code}`,
      name: emStr(d['f14']),
      assetClass: 'equity',
      exchange: mkt === 1 ? 'SSE' : 'SZSE',
      price: emNum(d['f2']),
      changePct: emNum(d['f3']),
      change: emNum(d['f4']),
      volume: emNum(d['f5']),
      dollarVolume: emNum(d['f6']),
      turnoverPct: emNum(d['f8']),
      relativeVolume: emNum(d['f10']),
      high: emNum(d['f15']),
      low: emNum(d['f16']),
      open: emNum(d['f17']),
      prevClose: emNum(d['f18']),
      marketCap: emNum(d['f20']),
    })
  }

  // Filter out suspended stocks ('-' -> null price/changePct) unless entire market is in pre-open reset.
  const activeRows = allRows.filter((r) => r['price'] !== null && r['changePct'] !== null)
  const finalRows = (activeRows.length > 0 ? activeRows : allRows).slice(0, limit)

  return {
    sourceId: 'eastmoney',
    preset,
    asOf: new Date().toISOString(),
    ...(typeof payload.data?.total === 'number' && Number.isFinite(payload.data.total)
      ? { totalCount: payload.data.total }
      : {}),
    rows: finalRows,
  }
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
        supports_quotes: true,
        supports_depth: false,
        supports_scanner: true,
        scanner_presets: [...SCANNER_PRESETS],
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
  if (req.method === 'getQuotes') {
    console.log(JSON.stringify({ ok: true, data: await handleGetQuotes(params) }))
    return
  }
  if (req.method === 'scan') {
    console.log(JSON.stringify({ ok: true, data: await handleScan(params) }))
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
