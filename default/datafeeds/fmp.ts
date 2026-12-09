/**
 * OpenAlice Official Datafeed Script — Financial Modeling Prep (`fmp`).
 *
 * Zero-dependency Stdio JSON v1 Datafeed reading `OPENALICE_FMP_API_KEY`
 * (injected exclusively for `fmp` from Settings -> Market Data -> API Keys).
 *
 * Fork this script into any Workspace (`alice datafeed fork --id fmp`) to
 * customize adjustment modes, endpoints, or retries.
 */

import { readFileSync } from 'node:fs'

const FMP_BASE = 'https://financialmodelingprep.com/stable'
const SUPPORTED_RESOLUTIONS = ['1', '5', '15', '30', '60', '240', '1D'] as const

const RES_TO_CHART: Record<string, string> = {
  '1': '1min',
  '5': '5min',
  '15': '15min',
  '30': '30min',
  '60': '1hour',
  '240': '4hour',
}

function requireApiKey(): string {
  const key = (process.env['OPENALICE_FMP_API_KEY'] ?? '').trim()
  if (!key) {
    throw new Error('FMP API key is not configured (configure in Settings -> Market Data -> API Keys)')
  }
  return key
}

async function fetchFmpJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000) })
  if (!res.ok) {
    const snippet = (await res.text().catch(() => '')).slice(0, 240)
    throw new Error(`FMP HTTP ${res.status}: ${snippet || res.statusText}`)
  }
  const data = (await res.json()) as unknown
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>
    const errMsg = rec['Error Message'] ?? rec['error']
    if (errMsg) throw new Error(`FMP error: ${String(errMsg)}`)
  }
  return data as T
}

async function handleSearch(params: Record<string, unknown>) {
  const query = String(params['query'] ?? '').trim()
  if (!query) return []
  const apiKey = (process.env['OPENALICE_FMP_API_KEY'] ?? '').trim()
  if (!apiKey) return []
  const limit = Math.max(1, Math.min(30, Number(params['limit'] ?? 15) || 15))
  const rows = await fetchFmpJson<Array<{ symbol?: string; name?: string; exchangeShortName?: string }>>(
    `${FMP_BASE}/search-symbol?query=${encodeURIComponent(query)}&limit=${limit}&apikey=${encodeURIComponent(apiKey)}`,
  )
  if (!Array.isArray(rows)) return []
  return rows
    .filter((r) => typeof r.symbol === 'string' && r.symbol.trim())
    .map((r) => ({
      symbol: r.symbol!.trim(),
      description: r.name ? `${r.name}${r.exchangeShortName ? ` (${r.exchangeShortName})` : ''}` : r.symbol!.trim(),
      type: 'stock',
      assetClass: 'equity',
    }))
}

async function handleResolve(params: Record<string, unknown>) {
  const symbol = String(params['symbol'] ?? '').trim()
  return {
    name: symbol,
    description: `${symbol} (FMP)`,
    type: 'stock',
    timezone: 'America/New_York',
    session: '0930-1600',
    minmov: 1,
    pricescale: 100,
    supported_resolutions: [...SUPPORTED_RESOLUTIONS],
    has_intraday: true,
    has_daily: true,
    has_weekly_and_monthly: false,
  }
}

async function handleGetBars(params: Record<string, unknown>) {
  const apiKey = requireApiKey()
  const symbol = String(params['symbol'] ?? '').trim().toUpperCase()
  const resolution = String(params['resolution'] ?? '1D')
  if (resolution !== '1D' && !(resolution in RES_TO_CHART)) {
    throw new Error(`fmp does not support resolution "${resolution}"`)
  }

  const nowSec = Math.floor(Date.now() / 1000)
  const fromSec = Number(params['from'] ?? Math.max(0, nowSec - 365 * 86_400))
  const toSec = Number(params['to'] ?? nowSec)
  const fromDate = typeof params['explicitStartDate'] === 'string'
    ? params['explicitStartDate']
    : new Date(Math.max(0, fromSec) * 1000).toISOString().slice(0, 10)
  const toDate = typeof params['explicitEndDate'] === 'string'
    ? params['explicitEndDate']
    : new Date(Math.max(0, toSec) * 1000).toISOString().slice(0, 10)

  const endpoint = resolution === '1D'
    ? `${FMP_BASE}/historical-price-eod/full?symbol=${encodeURIComponent(symbol)}&from=${fromDate}&to=${toDate}&apikey=${encodeURIComponent(apiKey)}`
    : `${FMP_BASE}/historical-chart/${RES_TO_CHART[resolution]}?symbol=${encodeURIComponent(symbol)}&from=${fromDate}&to=${toDate}&apikey=${encodeURIComponent(apiKey)}`

  const rows = await fetchFmpJson<Array<Record<string, unknown>>>(endpoint)
  if (!Array.isArray(rows) || rows.length === 0) return { bars: [], noData: true }

  const isDaily = resolution === '1D'
  const byTime = new Map<number, { time: number; open: number; high: number; low: number; close: number; volume?: number; date?: string }>()

  for (const row of rows) {
    const rawDate = String(row['date'] ?? '').trim()
    if (!rawDate) continue
    const open = Number(row['adjOpen'] ?? row['open'])
    const high = Number(row['adjHigh'] ?? row['high'])
    const low = Number(row['adjLow'] ?? row['low'])
    const close = Number(row['adjClose'] ?? row['close'])
    const volume = row['volume'] != null ? Number(row['volume']) : undefined
    if (![open, high, low, close].every(Number.isFinite)) continue

    const iso = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? `${rawDate}T00:00:00.000Z`
      : rawDate.includes(' ')
        ? `${rawDate.replace(' ', 'T')}Z`
        : rawDate
    const timeMs = Date.parse(iso)
    if (!Number.isFinite(timeMs)) continue

    byTime.set(timeMs, {
      time: Math.trunc(timeMs),
      open,
      high: Math.max(open, high, low, close),
      low: Math.min(open, high, low, close),
      close,
      ...(volume !== undefined && Number.isFinite(volume) && volume >= 0 ? { volume } : {}),
      ...(isDaily ? { date: rawDate.slice(0, 10) } : {}),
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
