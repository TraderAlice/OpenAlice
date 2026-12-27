/**
 * OpenAlice Official Datafeed Script — TWSE + TPEx 臺灣證交所 (`twse`).
 *
 * Zero-dependency Stdio JSON v1 Datafeed covering official Taiwan listed (TWSE)
 * and OTC (TPEx) company discovery (with a 24h local temp-dir cache) and
 * `.TW` / `.TWO` historical K-lines via Yahoo Finance's chart API.
 *
 * Fork this script into any Workspace (`alice datafeed fork --id twse`) to
 * customize Taiwan endpoints or switch K-line upstreams.
 */

import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TWSE_LIST_URL = 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L'
const TPEX_LIST_URL = 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O'
const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com']
const ROSTER_CACHE_PATH = join(tmpdir(), 'openalice-twse-roster-v1.json')
const ROSTER_TTL_MS = 24 * 60 * 60_000
const HEADERS = {
  'User-Agent': 'Mozilla/5.0',
  Accept: 'application/json',
}

const SUPPORTED_RESOLUTIONS = ['1', '5', '15', '30', '60', '1D', '1W'] as const
const RES_TO_INTERVAL: Record<string, string> = {
  '1': '1m',
  '5': '5m',
  '15': '15m',
  '30': '30m',
  '60': '1h',
  '1D': '1d',
  '1W': '1wk',
}

interface TwCompany {
  code: string
  board: 'TW' | 'TWO'
  name: string
  abbr?: string
  enName?: string
}

function cleanStr(v: unknown): string {
  return String(v ?? '').replace(/[\s\u3000]+/g, ' ').trim()
}

async function loadRoster(): Promise<TwCompany[]> {
  try {
    const st = statSync(ROSTER_CACHE_PATH)
    if (Date.now() - st.mtimeMs < ROSTER_TTL_MS) {
      return JSON.parse(readFileSync(ROSTER_CACHE_PATH, 'utf8')) as TwCompany[]
    }
  } catch {
    // cache miss
  }

  const [twseRes, tpexRes] = await Promise.allSettled([
    fetch(TWSE_LIST_URL, { headers: HEADERS, signal: AbortSignal.timeout(10_000) }).then((r) => r.ok ? r.json() : []),
    fetch(TPEX_LIST_URL, { headers: HEADERS, signal: AbortSignal.timeout(10_000) }).then((r) => r.ok ? r.json() : []),
  ])

  const companies: TwCompany[] = []
  if (twseRes.status === 'fulfilled' && Array.isArray(twseRes.value)) {
    for (const row of twseRes.value as Array<Record<string, unknown>>) {
      const code = cleanStr(row['公司代號'])
      if (!code) continue
      companies.push({
        code,
        board: 'TW',
        name: cleanStr(row['公司名稱']) || code,
        abbr: cleanStr(row['公司簡稱']) || undefined,
        enName: cleanStr(row['英文簡稱']) || undefined,
      })
    }
  }
  if (tpexRes.status === 'fulfilled' && Array.isArray(tpexRes.value)) {
    for (const row of tpexRes.value as Array<Record<string, unknown>>) {
      const code = cleanStr(row['SecuritiesCompanyCode'] ?? row['公司代號'])
      if (!code) continue
      companies.push({
        code,
        board: 'TWO',
        name: cleanStr(row['CompanyName'] ?? row['公司名稱']) || code,
        abbr: cleanStr(row['CompanyAbbreviation'] ?? row['公司簡稱']) || undefined,
        enName: cleanStr(row['EnglishAbbreviation'] ?? row['英文簡稱']) || undefined,
      })
    }
  }

  if (companies.length > 0) {
    try { writeFileSync(ROSTER_CACHE_PATH, JSON.stringify(companies), 'utf8') } catch { /* ignore */ }
  }
  return companies
}

async function handleSearch(params: Record<string, unknown>) {
  const q = String(params['query'] ?? '').trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(30, Number(params['limit'] ?? 20) || 20))
  const needle = q.toLowerCase()
  const companies = await loadRoster()
  const scored: Array<{ c: TwCompany; score: number }> = []
  for (const c of companies) {
    const code = c.code.toLowerCase()
    let score = -1
    if (code === needle) score = 100
    else if (code.startsWith(needle)) score = 80
    else if (c.name.includes(q) || (c.abbr && c.abbr.includes(q))) score = 60
    else if (c.enName && c.enName.toLowerCase().includes(needle)) score = 40
    if (score >= 0) scored.push({ c, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map(({ c }) => ({
    symbol: `${c.code}.${c.board}`,
    description: `${c.abbr ?? c.name} (${c.board === 'TW' ? 'TWSE' : 'TPEx'})`,
    type: 'stock',
    assetClass: 'equity',
  }))
}

async function handleResolve(params: Record<string, unknown>) {
  const symbol = String(params['symbol'] ?? '').trim()
  return {
    name: symbol,
    description: `${symbol} (TWSE / TPEx)`,
    type: 'stock',
    timezone: 'Asia/Taipei',
    session: '0900-1330',
    minmov: 1,
    pricescale: 100,
    supported_resolutions: [...SUPPORTED_RESOLUTIONS],
    has_intraday: true,
    has_daily: true,
    has_weekly_and_monthly: true,
  }
}

async function handleGetBars(params: Record<string, unknown>) {
  const rawSymbol = String(params['symbol'] ?? '').trim().toUpperCase()
  const ticker = /\.(TW|TWO)$/.test(rawSymbol) ? rawSymbol : `${rawSymbol}.TW`
  const resolution = String(params['resolution'] ?? '1D')
  const interval = RES_TO_INTERVAL[resolution]
  if (!interval) throw new Error(`twse does not support resolution "${resolution}"`)

  const nowSec = Math.floor(Date.now() / 1000)
  const toSec = Math.min(nowSec + 86_400, Math.max(0, Math.floor(Number(params['to'] ?? nowSec))))
  let fromSec = Math.max(0, Math.floor(Number(params['from'] ?? Math.max(0, toSec - 365 * 86_400))))
  if (fromSec >= toSec) fromSec = Math.max(0, toSec - 7 * 86_400)

  let lastErr: Error | null = null
  let data: {
    chart?: {
      result?: Array<{
        timestamp?: number[]
        indicators?: { quote?: Array<{ open?: Array<number | null>; high?: Array<number | null>; low?: Array<number | null>; close?: Array<number | null>; volume?: Array<number | null> }> }
      }>
      error?: { code?: string; description?: string } | null
    }
  } | null = null

  for (const host of YAHOO_HOSTS) {
    try {
      const res = await fetch(
        `${host}/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${fromSec}&period2=${toSec}&interval=${interval}&includePrePost=false`,
        { headers: HEADERS, signal: AbortSignal.timeout(12_000) },
      )
      if (!res.ok) throw new Error(`TWSE chart HTTP ${res.status}: ${res.statusText}`)
      data = await res.json() as typeof data
      break
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err))
    }
  }
  if (!data) throw lastErr ?? new Error('TWSE chart request failed')
  if (data.chart?.error) {
    throw new Error(`TWSE chart error: ${data.chart.error.description ?? data.chart.error.code ?? 'unknown'}`)
  }

  const result = data.chart?.result?.[0]
  const timestamps = result?.timestamp ?? []
  const quote = result?.indicators?.quote?.[0]
  if (!quote || timestamps.length === 0) return { bars: [], noData: true }

  const isDaily = resolution === '1D' || resolution === '1W'
  const byTime = new Map<number, { time: number; open: number; high: number; low: number; close: number; volume?: number; date?: string }>()
  for (let i = 0; i < timestamps.length; i++) {
    const tsSec = timestamps[i]
    const open = quote.open?.[i]
    const high = quote.high?.[i]
    const low = quote.low?.[i]
    const close = quote.close?.[i]
    const vol = quote.volume?.[i]
    if (tsSec == null || open == null || high == null || low == null || close == null) continue
    if (![tsSec, open, high, low, close].every(Number.isFinite)) continue
    const timeMs = isDaily
      ? Date.parse(`${new Date(tsSec * 1000).toISOString().slice(0, 10)}T00:00:00.000Z`)
      : Math.trunc(tsSec * 1000)
    byTime.set(timeMs, {
      time: timeMs,
      open,
      high: Math.max(open, high, low, close),
      low: Math.min(open, high, low, close),
      close,
      ...(vol != null && Number.isFinite(vol) && vol >= 0 ? { volume: vol } : {}),
      ...(isDaily ? { date: new Date(timeMs).toISOString().slice(0, 10) } : {}),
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
  const cause = err instanceof Error ? (err as { cause?: unknown }).cause : undefined
  const causeMsg = cause instanceof Error ? `${(cause as { code?: string }).code ? `${(cause as { code?: string }).code}: ` : ''}${cause.message}` : ''
  const msg = err instanceof Error ? (causeMsg ? `${err.message} (${causeMsg})` : err.message) : String(err)
  console.error(err instanceof Error ? `${err.stack ?? msg}${cause ? `\nCaused by: ${String(cause)}` : ''}` : msg)
  console.log(JSON.stringify({ ok: false, error: msg }))
  process.exit(1)
})
