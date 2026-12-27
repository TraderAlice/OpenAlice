/**
 * TradingView UDF (Universal Data Feed) wire codecs & resolution converters.
 *
 * Pure, stateless helpers shared between:
 *  - `/api/datafeed/*` HTTP routes (encoding internal Datafeed results to UDF JSON)
 *  - Future external UDF HTTP / CLI script Datafeed adapters (decoding UDF JSON)
 *  - `BarService` facade (converting OpenAlice `BarInterval` <-> `ResolutionString`)
 */

import type { BarInterval } from '@traderalice/uta-protocol'
import type { AssetClass } from '../aggregate-search.js'
import type {
  DatafeedBar,
  HistoryResult,
  LibrarySymbolInfo,
  ResolutionString,
} from './types.js'

export const SUPPORTED_RESOLUTIONS: readonly ResolutionString[] = [
  '1', '5', '15', '30', '60', '240', '1D', '1W',
]

const INTERVAL_TO_RESOLUTION: Readonly<Record<BarInterval, ResolutionString>> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '1d': '1D',
  '1w': '1W',
}

const RESOLUTION_TO_INTERVAL: Readonly<Record<ResolutionString, BarInterval>> = {
  '1': '1m',
  '5': '5m',
  '15': '15m',
  '30': '30m',
  '60': '1h',
  '240': '4h',
  '1D': '1d',
  '1W': '1w',
}

/** Parse either a TradingView ResolutionString (`'1'`, `'60'`, `'1D'`, `'D'`, `'W'`)
 *  or an OpenAlice BarInterval (`'1m'`, `'1h'`, `'1d'`, `'1w'`). */
export function parseResolution(input: string): ResolutionString {
  const trimmed = input.trim()
  if (trimmed === 'D' || trimmed === 'd') return '1D'
  if (trimmed === 'W' || trimmed === 'w') return '1W'
  if ((SUPPORTED_RESOLUTIONS as readonly string[]).includes(trimmed)) {
    return trimmed as ResolutionString
  }
  const upper = trimmed.toUpperCase()
  if ((SUPPORTED_RESOLUTIONS as readonly string[]).includes(upper)) {
    return upper as ResolutionString
  }
  const lower = trimmed.toLowerCase() as BarInterval
  if (lower in INTERVAL_TO_RESOLUTION) {
    return INTERVAL_TO_RESOLUTION[lower]
  }
  throw new Error(`Unsupported bar resolution: ${input}`)
}

export function intervalToResolution(interval: string): ResolutionString {
  const lower = interval.trim().toLowerCase() as BarInterval
  if (lower in INTERVAL_TO_RESOLUTION) {
    return INTERVAL_TO_RESOLUTION[lower]
  }
  throw new Error(`Unsupported bar interval: ${interval}`)
}

export function resolutionToInterval(resolution: ResolutionString): BarInterval {
  return RESOLUTION_TO_INTERVAL[resolution]
}

export function isDailyOrWeeklyResolution(resolution: ResolutionString): boolean {
  return resolution === '1D' || resolution === '1W'
}

// ==================== TradingView UDF HTTP wire shapes ====================

export type UdfHistoryResponse =
  | {
      s: 'ok'
      /** Bar timestamps in Unix seconds. */
      t: number[]
      o: number[]
      h: number[]
      l: number[]
      c: number[]
      v?: Array<number | null>
    }
  | {
      s: 'no_data'
      nextTime?: number
    }
  | {
      s: 'error'
      errmsg: string
    }

export interface UdfSymbolInfo {
  name: string
  ticker: string
  full_name: string
  description: string
  type: string
  exchange: string
  listed_exchange: string
  timezone: string
  session: string
  minmov: number
  pricescale: number
  has_intraday: boolean
  has_daily: boolean
  has_weekly_and_monthly: boolean
  supported_resolutions: ResolutionString[]
  data_status?: LibrarySymbolInfo['data_status']
}

/** Encode internal row-shaped HistoryResult into TradingView UDF columnar JSON. */
export function toUdfHistoryResponse(result: HistoryResult): UdfHistoryResponse {
  if (result.noData || result.bars.length === 0) {
    return result.nextTime != null
      ? { s: 'no_data', nextTime: Math.floor(result.nextTime) }
      : { s: 'no_data' }
  }
  const t: number[] = []
  const o: number[] = []
  const h: number[] = []
  const l: number[] = []
  const c: number[] = []
  const v: Array<number | null> = []
  let hasAnyVolume = false

  for (const bar of result.bars) {
    t.push(Math.floor(bar.time / 1000))
    o.push(bar.open)
    h.push(bar.high)
    l.push(bar.low)
    c.push(bar.close)
    const vol = bar.volume ?? null
    if (vol !== null) hasAnyVolume = true
    v.push(vol)
  }

  return hasAnyVolume
    ? { s: 'ok', t, o, h, l, c, v }
    : { s: 'ok', t, o, h, l, c }
}

/** Decode a TradingView UDF columnar response into internal row-shaped HistoryResult. */
export function fromUdfHistoryResponse(udf: UdfHistoryResponse): HistoryResult {
  if (udf.s === 'error') {
    throw new Error(udf.errmsg || 'Datafeed returned an unspecified error')
  }
  if (udf.s === 'no_data') {
    return {
      bars: [],
      noData: true,
      ...(udf.nextTime != null ? { nextTime: udf.nextTime } : {}),
    }
  }
  const len = Math.min(udf.t.length, udf.o.length, udf.h.length, udf.l.length, udf.c.length)
  const bars: DatafeedBar[] = []
  for (let i = 0; i < len; i++) {
    const timeSec = udf.t[i]
    const open = udf.o[i]
    const high = udf.h[i]
    const low = udf.l[i]
    const close = udf.c[i]
    if (
      typeof timeSec !== 'number' || !Number.isFinite(timeSec) ||
      typeof open !== 'number' || !Number.isFinite(open) ||
      typeof high !== 'number' || !Number.isFinite(high) ||
      typeof low !== 'number' || !Number.isFinite(low) ||
      typeof close !== 'number' || !Number.isFinite(close)
    ) {
      continue
    }
    const rawVol = udf.v?.[i]
    const volume = typeof rawVol === 'number' && Number.isFinite(rawVol) ? rawVol : null
    bars.push({
      time: Math.trunc(timeSec * 1000),
      open,
      high,
      low,
      close,
      volume,
    })
  }
  bars.sort((a, b) => a.time - b.time)
  return {
    bars,
    noData: bars.length === 0,
  }
}

/** Project internal LibrarySymbolInfo to standard TradingView UDF `/symbols` JSON. */
export function toUdfSymbolInfo(info: LibrarySymbolInfo): UdfSymbolInfo {
  return {
    name: info.name,
    ticker: info.ticker,
    full_name: info.full_name,
    description: info.description,
    type: info.type,
    exchange: info.exchange,
    listed_exchange: info.listed_exchange,
    timezone: info.timezone,
    session: info.session,
    minmov: info.minmov,
    pricescale: info.pricescale,
    has_intraday: info.has_intraday,
    has_daily: info.has_daily,
    has_weekly_and_monthly: info.has_weekly_and_monthly,
    supported_resolutions: info.supported_resolutions,
    ...(info.data_status ? { data_status: info.data_status } : {}),
  }
}

/** Parse a date/ISO string returned by legacy providers into Unix ms. */
export function parseBarTimestampMs(raw: string | number | Date): number {
  if (raw instanceof Date) return raw.getTime()
  if (typeof raw === 'number') return raw > 1e12 ? Math.trunc(raw) : Math.trunc(raw * 1000)
  const trimmed = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return Date.parse(`${trimmed}T00:00:00.000Z`)
  }
  return Date.parse(trimmed)
}

/** Map OpenAlice AssetClass (+ optional native symbol) to TradingView symbol type. */
export function assetClassToTvType(assetClass: AssetClass | 'unknown', nativeSymbol?: string): string {
  if (assetClass === 'equity' && nativeSymbol?.startsWith('^')) return 'index'
  switch (assetClass) {
    case 'equity': return 'stock'
    case 'crypto': return 'crypto'
    case 'currency': return 'forex'
    case 'commodity': return 'commodity'
    default: return 'stock'
  }
}

/** Format a DatafeedBar into OpenAlice's canonical `OhlcvBar.date` string. */
export function formatBarDate(bar: DatafeedBar, resolution: ResolutionString): string {
  if (bar.date) {
    return isDailyOrWeeklyResolution(resolution) ? bar.date.slice(0, 10) : bar.date
  }
  const iso = new Date(bar.time).toISOString()
  return isDailyOrWeeklyResolution(resolution) ? iso.slice(0, 10) : iso
}
