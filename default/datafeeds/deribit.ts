/**
 * OpenAlice Official Datafeed Script — Deribit Options & Futures (`deribit`).
 *
 * Zero-dependency, keyless Stdio JSON v1 Datafeed covering:
 *  - Crypto option chains (BTC, ETH, SOL, XRP, PAXG) via a single fast
 *    `get_book_summary_by_currency` call
 *  - Option contract & perpetual/futures K-lines via Deribit's native
 *    `get_tradingview_chart_data` endpoint
 *
 * Fork this script into any Workspace (`alice datafeed fork --id deribit`) to
 * customize venues, quote currency conversion, or alternate endpoints.
 */

import { readFileSync } from 'node:fs'

const DERIBIT_API = 'https://www.deribit.com/api/v2/public'
const SUPPORTED_RESOLUTIONS = ['1', '5', '15', '30', '60', '240', '1D'] as const
const SUPPORTED_CURRENCIES = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'PAXG'])

const MONTHS: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
}

function normalizeUnderlyingCurrency(rawSymbol: string): string {
  const upper = rawSymbol.trim().toUpperCase()
  const base = upper
    .replace(/[-/_](USD|USDT|USDC|PERP|PERPETUAL).*$/i, '')
    .replace(/(USDT|USDC|USD)$/i, '')
  return base || upper
}

/** Parse Deribit option name (`BTC-18DEC26-50000-C` or `SOL_USDC-18DEC26-150-P`). */
function parseDeribitOptionName(name: string): {
  underlying: string
  isLinearUsdc: boolean
  expiration: string
  strike: number
  optionType: 'call' | 'put'
} | null {
  const parts = name.split('-')
  if (parts.length !== 4) return null
  const [prefix, dateToken, strikeStr, side] = parts
  if (!prefix || !dateToken || !strikeStr || (side !== 'C' && side !== 'P')) return null
  const m = dateToken.match(/^(\d{1,2})([A-Z]{3})(\d{2})$/)
  if (!m) return null
  const day = m[1]!.padStart(2, '0')
  const month = MONTHS[m[2]!]
  const year = `20${m[3]!}`
  if (!month) return null
  const strike = Number(strikeStr)
  if (!Number.isFinite(strike)) return null
  const isLinearUsdc = prefix.endsWith('_USDC')
  const underlying = prefix.replace(/_USDC$/, '')
  return {
    underlying,
    isLinearUsdc,
    expiration: `${year}-${month}-${day}`,
    strike,
    optionType: side === 'C' ? 'call' : 'put',
  }
}

async function fetchDeribit<T>(path: string): Promise<T> {
  const res = await fetch(`${DERIBIT_API}${path}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  })
  if (!res.ok) {
    const snippet = (await res.text().catch(() => '')).slice(0, 200)
    throw new Error(`Deribit HTTP ${res.status}: ${snippet || res.statusText}`)
  }
  const json = (await res.json()) as { result?: T; error?: { code?: number; message?: string } }
  if (json.error) {
    throw new Error(`Deribit API error (${json.error.code ?? 'unknown'}): ${json.error.message ?? 'request failed'}`)
  }
  if (json.result === undefined) throw new Error('Deribit returned empty result')
  return json.result
}

interface DeribitBookSummary {
  instrument_name: string
  underlying_price?: number
  underlying_index?: string
  quote_currency?: string
  mark_price?: number | null
  bid_price?: number | null
  ask_price?: number | null
  last?: number | null
  volume?: number | null
  open_interest?: number | null
  mark_iv?: number | null
}

async function handleGetOptionChain(params: Record<string, unknown>) {
  const rawSymbol = String(params['symbol'] ?? '').trim()
  const currency = normalizeUnderlyingCurrency(rawSymbol)
  if (!SUPPORTED_CURRENCIES.has(currency)) {
    throw new Error(`Deribit does not list options for "${rawSymbol}" (supported: ${[...SUPPORTED_CURRENCIES].join(', ')})`)
  }
  const requestedExp = typeof params['expiration'] === 'string' && params['expiration'].trim()
    ? params['expiration'].trim().slice(0, 10)
    : undefined

  // BTC and ETH use native currency book summary; SOL/XRP/PAXG are USDC-settled linear options on Deribit.
  const apiCurrency = currency === 'BTC' || currency === 'ETH' ? currency : 'USDC'
  const summaries = await fetchDeribit<DeribitBookSummary[]>(
    `/get_book_summary_by_currency?currency=${encodeURIComponent(apiCurrency)}&kind=option`,
  )

  const parsedRows: Array<{
    parsed: NonNullable<ReturnType<typeof parseDeribitOptionName>>
    row: DeribitBookSummary
  }> = []

  const expSet = new Set<string>()
  for (const row of summaries) {
    const parsed = parseDeribitOptionName(row.instrument_name)
    if (!parsed || parsed.underlying !== currency) continue
    expSet.add(parsed.expiration)
    parsedRows.push({ parsed, row })
  }

  const expirations = [...expSet].sort()
  if (expirations.length === 0) {
    throw new Error(`No active Deribit options found for ${currency}`)
  }
  const selectedExpiration = requestedExp && expSet.has(requestedExp) ? requestedExp : expirations[0]!

  let underlyingPrice: number | null = null
  const contracts: Array<Record<string, unknown>> = []

  for (const { parsed, row } of parsedRows) {
    if (parsed.expiration !== selectedExpiration) continue
    const refPrice = typeof row.underlying_price === 'number' && Number.isFinite(row.underlying_price) && row.underlying_price > 0
      ? row.underlying_price
      : null
    if (underlyingPrice === null && refPrice !== null) underlyingPrice = refPrice

    // Inverse BTC/ETH options quote prices in coin units; convert to USD using underlying_price.
    const mult = parsed.isLinearUsdc ? 1 : (refPrice ?? 1)
    const toUsd = (v: number | null | undefined): number | null =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Number((v * mult).toFixed(2)) : null

    const bid = toUsd(row.bid_price)
    const ask = toUsd(row.ask_price)
    const mark = toUsd(row.mark_price)
    const last = toUsd(row.last)
    const iv = typeof row.mark_iv === 'number' && Number.isFinite(row.mark_iv) ? row.mark_iv / 100 : null
    const inTheMoney = underlyingPrice !== null
      ? (parsed.optionType === 'call' ? underlyingPrice > parsed.strike : underlyingPrice < parsed.strike)
      : undefined

    contracts.push({
      contractSymbol: row.instrument_name,
      underlyingSymbol: currency,
      expiration: parsed.expiration,
      strike: parsed.strike,
      optionType: parsed.optionType,
      contractSize: 1,
      currency: 'USD',
      bid,
      ask,
      mark,
      last,
      volume: typeof row.volume === 'number' && Number.isFinite(row.volume) ? row.volume : null,
      openInterest: typeof row.open_interest === 'number' && Number.isFinite(row.open_interest) ? row.open_interest : null,
      impliedVolatility: iv,
      ...(inTheMoney !== undefined ? { inTheMoney } : {}),
    })
  }

  return {
    underlyingSymbol: currency,
    underlyingPrice,
    currency: 'USD',
    expirations,
    selectedExpiration,
    contracts,
    asOf: new Date().toISOString(),
  }
}

async function handleSearch(params: Record<string, unknown>) {
  const q = String(params['query'] ?? '').trim().toUpperCase()
  if (!q) return []
  const limit = Math.max(1, Math.min(30, Number(params['limit'] ?? 15) || 15))
  const currency = normalizeUnderlyingCurrency(q)
  if (!SUPPORTED_CURRENCIES.has(currency) && !q.includes('-')) return []
  const targetCur = SUPPORTED_CURRENCIES.has(currency) ? currency : 'BTC'
  const apiCur = targetCur === 'BTC' || targetCur === 'ETH' ? targetCur : 'USDC'
  const rows = await fetchDeribit<Array<{ instrument_name: string; kind?: string }>>(
    `/get_instruments?currency=${encodeURIComponent(apiCur)}&expired=false`,
  )
  return rows
    .filter((r) => r.instrument_name.toUpperCase().includes(q))
    .slice(0, limit)
    .map((r) => ({
      symbol: r.instrument_name,
      description: `${r.instrument_name} (Deribit ${r.kind ?? 'derivative'})`,
      type: r.kind === 'option' ? 'option' : 'crypto',
      assetClass: 'crypto',
    }))
}

async function handleResolve(params: Record<string, unknown>) {
  const symbol = String(params['symbol'] ?? '').trim().toUpperCase()
  const parsed = parseDeribitOptionName(symbol)
  return {
    name: symbol,
    description: parsed
      ? `${symbol} (Deribit Option · ${parsed.isLinearUsdc ? 'USDC' : parsed.underlying})`
      : `${symbol} (Deribit)`,
    type: parsed ? 'option' : 'crypto',
    timezone: 'Etc/UTC',
    session: '24x7',
    minmov: 1,
    pricescale: parsed && !parsed.isLinearUsdc ? 10000 : 100,
    supported_resolutions: [...SUPPORTED_RESOLUTIONS],
    has_intraday: true,
    has_daily: true,
    has_weekly_and_monthly: false,
  }
}

async function handleGetBars(params: Record<string, unknown>) {
  const symbol = String(params['symbol'] ?? '').trim().toUpperCase()
  const resolution = String(params['resolution'] ?? '1D')
  if (!(SUPPORTED_RESOLUTIONS as readonly string[]).includes(resolution)) {
    throw new Error(`deribit does not support resolution "${resolution}"`)
  }
  const nowMs = Date.now()
  const toSec = Number(params['to'] ?? Math.floor(nowMs / 1000))
  const fromSec = Number(params['from'] ?? Math.max(0, toSec - 30 * 86_400))
  const startMs = Math.max(0, Math.floor(fromSec * 1000))
  const endMs = Math.max(startMs + 60_000, Math.floor(toSec * 1000))

  const data = await fetchDeribit<{
    status: string
    ticks?: number[]
    open?: number[]
    high?: number[]
    low?: number[]
    close?: number[]
    volume?: number[]
  }>(
    `/get_tradingview_chart_data?instrument_name=${encodeURIComponent(symbol)}&start_timestamp=${startMs}&end_timestamp=${endMs}&resolution=${encodeURIComponent(resolution)}`,
  )

  const ticks = data.ticks ?? []
  if (data.status === 'no_data' || ticks.length === 0) {
    return { bars: [], noData: true }
  }

  const isDaily = resolution === '1D'
  const byTime = new Map<number, { time: number; open: number; high: number; low: number; close: number; volume?: number; date?: string }>()
  for (let i = 0; i < ticks.length; i++) {
    const time = ticks[i]
    const open = data.open?.[i]
    const high = data.high?.[i]
    const low = data.low?.[i]
    const close = data.close?.[i]
    const vol = data.volume?.[i]
    if (
      time == null || open == null || high == null || low == null || close == null ||
      ![time, open, high, low, close].every(Number.isFinite)
    ) {
      continue
    }
    byTime.set(time, {
      time: Math.trunc(time),
      open,
      high: Math.max(open, high, low, close),
      low: Math.min(open, high, low, close),
      close,
      ...(vol != null && Number.isFinite(vol) && vol >= 0 ? { volume: vol } : {}),
      ...(isDaily ? { date: new Date(time).toISOString().slice(0, 10) } : {}),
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
        supports_options: true,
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
  if (req.method === 'getOptionChain') {
    console.log(JSON.stringify({ ok: true, data: await handleGetOptionChain(params) }))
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
