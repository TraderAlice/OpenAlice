/**
 * OpenAlice Official Datafeed Script — Yahoo Finance (`yfinance`).
 *
 * Zero-dependency Stdio JSON v1 Datafeed covering global equities, ETFs,
 * indices, crypto pairs, FX spot, and commodity futures via Yahoo's public
 * `/v8/finance/chart` and `/v1/finance/search` endpoints.
 *
 * Fork this script into any Workspace (`alice datafeed fork --id yfinance`)
 * to customize headers, proxies, retries, or alternate endpoints.
 */

import { readFileSync } from 'node:fs'

const CHART_HOSTS = [
  'https://query1.finance.yahoo.com',
  'https://query2.finance.yahoo.com',
]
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

// Yahoo enforces strict lookback windows on intraday intervals.
const MAX_LOOKBACK_SEC: Record<string, number> = {
  '1': 7 * 86_400,
  '5': 59 * 86_400,
  '15': 59 * 86_400,
  '30': 59 * 86_400,
  '60': 729 * 86_400,
}

const COMMODITY_ALIASES: Record<string, string> = {
  gold: 'GC=F',
  silver: 'SI=F',
  wti: 'CL=F',
  crude: 'CL=F',
  crude_oil: 'CL=F',
  brent: 'BZ=F',
  natgas: 'NG=F',
  natural_gas: 'NG=F',
  copper: 'HG=F',
  platinum: 'PL=F',
  palladium: 'PA=F',
  corn: 'ZC=F',
  wheat: 'ZW=F',
  soybeans: 'ZS=F',
  coffee: 'KC=F',
  sugar: 'SB=F',
  cotton: 'CT=F',
}

function toYahooTicker(symbol: string, assetClass?: string): string {
  const trimmed = symbol.trim()
  const lower = trimmed.toLowerCase()
  if (assetClass === 'commodity' || lower in COMMODITY_ALIASES) {
    return COMMODITY_ALIASES[lower] ?? trimmed.toUpperCase()
  }
  if (assetClass === 'currency') {
    const clean = trimmed.toUpperCase().replace(/\//g, '')
    if (clean.endsWith('=X')) return clean
    return `${clean}=X`
  }
  if (assetClass === 'crypto') {
    const clean = trimmed.toUpperCase().replace(/\//g, '-')
    if (clean.includes('-')) return clean
    if (clean.endsWith('USDT') && clean.length > 4) return `${clean.slice(0, -4)}-USD`
    if (clean.endsWith('USD') && clean.length > 3) return `${clean.slice(0, -3)}-USD`
    return `${clean}-USD`
  }
  return trimmed.toUpperCase()
}

function mapQuoteType(quoteType: string | undefined): { type: string; assetClass: string } {
  switch ((quoteType ?? '').toUpperCase()) {
    case 'CRYPTOCURRENCY': return { type: 'crypto', assetClass: 'crypto' }
    case 'CURRENCY': return { type: 'forex', assetClass: 'currency' }
    case 'FUTURE': return { type: 'futures', assetClass: 'commodity' }
    case 'INDEX': return { type: 'index', assetClass: 'equity' }
    default: return { type: 'stock', assetClass: 'equity' }
  }
}

async function fetchYahooJson<T>(path: string): Promise<T> {
  let lastError: Error | null = null
  for (const host of CHART_HOSTS) {
    try {
      const res = await fetch(`${host}${path}`, {
        headers: HEADERS,
        signal: AbortSignal.timeout(12_000),
      })
      if (res.status === 429 || res.status === 401 || res.status === 403) {
        const snippet = (await res.text().catch(() => '')).slice(0, 200)
        throw new Error(`Yahoo Finance rate-limited or blocked (HTTP ${res.status}): ${snippet || res.statusText}`)
      }
      if (!res.ok) {
        const snippet = (await res.text().catch(() => '')).slice(0, 200)
        throw new Error(`Yahoo Finance HTTP ${res.status}: ${snippet || res.statusText}`)
      }
      return (await res.json()) as T
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
    }
  }
  throw lastError ?? new Error('Yahoo Finance request failed')
}

async function handleSearch(params: Record<string, unknown>) {
  const query = String(params['query'] ?? '').trim()
  if (!query) return []
  const limit = Math.max(1, Math.min(30, Number(params['limit'] ?? 15) || 15))
  const data = await fetchYahooJson<{
    quotes?: Array<{
      symbol?: string
      shortname?: string
      longname?: string
      quoteType?: string
    }>
  }>(`/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=${limit}&newsCount=0&enableFuzzyQuery=false`)

  const out: Array<Record<string, unknown>> = []
  for (const item of data.quotes ?? []) {
    const sym = (item.symbol ?? '').trim()
    if (!sym) continue
    const mapped = mapQuoteType(item.quoteType)
    out.push({
      symbol: sym,
      description: item.shortname || item.longname || sym,
      type: mapped.type,
      assetClass: mapped.assetClass,
    })
  }
  return out
}

async function handleResolve(params: Record<string, unknown>) {
  const symbol = String(params['symbol'] ?? '').trim()
  const assetClass = typeof params['assetClass'] === 'string' ? params['assetClass'] : undefined
  const is24x7 = assetClass === 'crypto' || assetClass === 'currency'
  const supported = assetClass === 'commodity' ? ['1D'] : [...SUPPORTED_RESOLUTIONS]
  return {
    name: symbol,
    description: `${symbol} (Yahoo Finance)`,
    type: assetClass === 'crypto' ? 'crypto' : assetClass === 'currency' ? 'forex' : assetClass === 'commodity' ? 'commodity' : symbol.startsWith('^') ? 'index' : 'stock',
    timezone: is24x7 ? 'Etc/UTC' : 'America/New_York',
    session: is24x7 ? '24x7' : '0930-1600',
    minmov: 1,
    pricescale: is24x7 ? 10000 : 100,
    supported_resolutions: supported,
    has_intraday: supported.some((r) => r !== '1D' && r !== '1W'),
    has_daily: true,
    has_weekly_and_monthly: supported.includes('1W'),
  }
}

async function handleGetBars(params: Record<string, unknown>) {
  const rawSymbol = String(params['symbol'] ?? '').trim()
  const resolution = String(params['resolution'] ?? '1D')
  const assetClass = typeof params['assetClass'] === 'string' ? params['assetClass'] : undefined
  const interval = RES_TO_INTERVAL[resolution]
  if (!interval) {
    throw new Error(`yfinance does not support resolution "${resolution}"`)
  }
  const ticker = toYahooTicker(rawSymbol, assetClass)
  const nowSec = Math.floor(Date.now() / 1000)
  const toSec = Math.min(nowSec + 86_400, Math.max(0, Math.floor(Number(params['to'] ?? nowSec))))
  let fromSec = Math.max(0, Math.floor(Number(params['from'] ?? Math.max(0, toSec - 365 * 86_400))))
  const maxLookback = MAX_LOOKBACK_SEC[resolution]
  if (maxLookback !== undefined && (toSec - fromSec) > maxLookback) {
    fromSec = Math.max(0, toSec - maxLookback)
  }
  if (fromSec >= toSec) {
    fromSec = Math.max(0, toSec - 7 * 86_400)
  }

  const data = await fetchYahooJson<{
    chart?: {
      result?: Array<{
        timestamp?: number[]
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>
            high?: Array<number | null>
            low?: Array<number | null>
            close?: Array<number | null>
            volume?: Array<number | null>
          }>
        }
      }>
      error?: { code?: string; description?: string } | null
    }
  }>(`/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${fromSec}&period2=${toSec}&interval=${interval}&includePrePost=false`)

  if (data.chart?.error) {
    throw new Error(`Yahoo Finance error (${data.chart.error.code ?? 'unknown'}): ${data.chart.error.description ?? 'request failed'}`)
  }

  const result = data.chart?.result?.[0]
  const timestamps = result?.timestamp ?? []
  const quote = result?.indicators?.quote?.[0]
  if (!quote || timestamps.length === 0) {
    return { bars: [], noData: true }
  }

  const isDaily = resolution === '1D' || resolution === '1W'
  const byTime = new Map<number, { time: number; open: number; high: number; low: number; close: number; volume?: number; date?: string }>()

  for (let i = 0; i < timestamps.length; i++) {
    const tsSec = timestamps[i]
    const open = quote.open?.[i]
    const high = quote.high?.[i]
    const low = quote.low?.[i]
    const close = quote.close?.[i]
    const vol = quote.volume?.[i]
    if (
      tsSec == null || !Number.isFinite(tsSec) ||
      open == null || !Number.isFinite(open) ||
      high == null || !Number.isFinite(high) ||
      low == null || !Number.isFinite(low) ||
      close == null || !Number.isFinite(close)
    ) {
      continue
    }
    const safeHigh = Math.max(open, high, low, close)
    const safeLow = Math.min(open, high, low, close)
    const timeMs = isDaily
      ? Date.parse(`${new Date(tsSec * 1000).toISOString().slice(0, 10)}T00:00:00.000Z`)
      : Math.trunc(tsSec * 1000)
    const date = isDaily ? new Date(timeMs).toISOString().slice(0, 10) : undefined
    byTime.set(timeMs, {
      time: timeMs,
      open,
      high: safeHigh,
      low: safeLow,
      close,
      ...(vol != null && Number.isFinite(vol) && vol >= 0 ? { volume: vol } : {}),
      ...(date ? { date } : {}),
    })
  }

  const explicitStart = typeof params['explicitStartDate'] === 'string' ? params['explicitStartDate'] : undefined
  const explicitEnd = typeof params['explicitEndDate'] === 'string' ? params['explicitEndDate'] : undefined

  const bars = [...byTime.values()]
    .filter((b) => {
      if (!isDaily || !b.date) return true
      if (explicitStart && b.date < explicitStart) return false
      if (explicitEnd && b.date > explicitEnd) return false
      return true
    })
    .sort((a, b) => a.time - b.time)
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
