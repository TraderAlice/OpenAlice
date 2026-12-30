/**
 * Technical indicator functions — 纯数学计算
 *
 * Trend / momentum:  RSI, BBANDS, MACD, ATR
 * Volume (right-side): RVOL, OBV, MFI, VWAP
 * 接受 number[] 或 TrackedValues（自动提取 values）
 */

import { atr, bbands, ema, mfi, obv, rsi, rvol, typprice, vwap } from 'ta-lib/js'
import { toValues, type TrackedValues } from '../types'
import { latest } from './statistics'

type NumericInput = number[] | TrackedValues

/** Relative Strength Index (RSI) */
export function RSI(data: NumericInput, period: number = 14): number {
  const v = toValues(data)
  if (v.length < period + 1) {
    throw new Error(`RSI requires at least ${period + 1} data points, got ${v.length}`)
  }

  return latest(rsi(v, { timePeriod: period }).values)
}

/** Bollinger Bands (BBANDS) */
export function BBANDS(
  data: NumericInput,
  period: number = 20,
  stdDevMultiplier: number = 2,
): { upper: number; middle: number; lower: number } {
  const v = toValues(data)
  if (v.length < period) {
    throw new Error(`BBANDS requires at least ${period} data points, got ${v.length}`)
  }

  const bands = bbands(v.slice(-period), { timePeriod: period, nbDevUp: stdDevMultiplier, nbDevDn: stdDevMultiplier })
  return {
    upper: latest(bands.outUpperBand),
    middle: latest(bands.outMiddleBand),
    lower: latest(bands.outLowerBand),
  }
}

/**
 * MACD (Moving Average Convergence Divergence). Built from three EMAs rather
 * than TA-Lib's `macd`, which seeds the fast EMA later and so gives other
 * values on a short history.
 */
export function MACD(
  data: NumericInput,
  fastPeriod: number = 12,
  slowPeriod: number = 26,
  signalPeriod: number = 9,
): { macd: number; signal: number; histogram: number } {
  const v = toValues(data)
  if (fastPeriod > slowPeriod) {
    throw new Error(`MACD requires fast <= slow, got fast=${fastPeriod} and slow=${slowPeriod}`)
  }
  if (v.length < slowPeriod + signalPeriod) {
    throw new Error(
      `MACD requires at least ${slowPeriod + signalPeriod} data points, got ${v.length}`,
    )
  }

  const fast = ema(v, { timePeriod: fastPeriod })
  const slow = ema(v, { timePeriod: slowPeriod })
  const offset = slow.begIdx - fast.begIdx
  const line = slow.values.map((s, i) => fast.values[i + offset] - s)

  const macd = latest(line)
  const signal = latest(ema(line, { timePeriod: signalPeriod }).values)
  return { macd, signal, histogram: macd - signal }
}

/** Average True Range (ATR) */
export function ATR(
  highs: NumericInput,
  lows: NumericInput,
  closes: NumericInput,
  period: number = 14,
): number {
  const h = toValues(highs)
  const l = toValues(lows)
  const c = toValues(closes)
  if (h.length !== l.length || l.length !== c.length || h.length < period + 1) {
    throw new Error(`ATR requires at least ${period + 1} data points for all arrays`)
  }

  return latest(atr({ high: h, low: l, close: c }, { timePeriod: period }).values)
}

/**
 * Relative Volume (RVOL) — latest bar's volume divided by the average of the
 * preceding `period` bars. The single most useful right-side read: absolute
 * volume is meaningless across tickers (10M shares is huge for one, noise for
 * another); RVOL normalizes it against the symbol's own baseline. >1 means
 * the bar is trading heavier than usual; a 2–3+ print on a move is the
 * volume-confirmation signal momentum traders look for.
 */
export function RVOL(volumes: NumericInput, period: number = 20): number {
  const v = toValues(volumes)
  if (v.length < period + 1) {
    throw new Error(`RVOL requires at least ${period + 1} data points, got ${v.length}`)
  }

  const ratio = latest(rvol({ volume: v.slice(-period - 1) }, { timePeriod: period }).values)
  if (!Number.isFinite(ratio)) {
    throw new Error('RVOL requires a non-zero average baseline volume')
  }

  return ratio
}

/**
 * On-Balance Volume (OBV) — running total that adds the bar's volume on an
 * up-close and subtracts it on a down-close. Returns the latest cumulative
 * value; its slope (vs price) is what carries the accumulation/distribution
 * signal. Pair with CLOSE and VOLUME of the same length.
 */
export function OBV(closes: NumericInput, volumes: NumericInput): number {
  const c = toValues(closes)
  const vol = toValues(volumes)
  if (c.length !== vol.length || c.length < 2) {
    throw new Error(
      `OBV requires closes and volumes of equal length (>= 2), got ${c.length} and ${vol.length}`,
    )
  }

  // TA-Lib starts the total at the first bar's volume.
  const { values } = obv(c, { volume: vol })
  return latest(values) - values[0]
}

/**
 * Money Flow Index (MFI) — a volume-weighted RSI on the typical price
 * ((H+L+C)/3), bounded 0–100. Above ~80 = overbought on heavy money inflow,
 * below ~20 = oversold. Throws when no money flowed in the window: 0 or 100
 * would read as an extreme. Needs highs/lows/closes/volumes of equal length.
 */
export function MFI(
  highs: NumericInput,
  lows: NumericInput,
  closes: NumericInput,
  volumes: NumericInput,
  period: number = 14,
): number {
  const h = toValues(highs)
  const l = toValues(lows)
  const c = toValues(closes)
  const vol = toValues(volumes)
  if (
    h.length !== l.length ||
    l.length !== c.length ||
    c.length !== vol.length ||
    h.length < period + 1
  ) {
    throw new Error(`MFI requires at least ${period + 1} data points for all arrays`)
  }

  const window = (x: number[]) => x.slice(-period - 1)
  const prices = { high: window(h), low: window(l), close: window(c), volume: window(vol) }
  const value = latest(mfi(prices, { timePeriod: period }).values)

  // Two equal typical prices can differ in their last digit, hence the margin.
  const typical = typprice(prices).values
  if (typical.some((t, i) => i > 0 && t < 0)) {
    throw new Error('MFI requires prices of 0 or more')
  }
  const moved = (i: number) => Math.abs(typical[i] - typical[i - 1]) > Math.abs(typical[i]) * 1e-12
  if (!typical.some((_, i) => i > 0 && prices.volume[i] !== 0 && moved(i))) {
    throw new Error(`MFI requires volume on a price change within the last ${period} bars`)
  }

  return value
}

/**
 * Volume-Weighted Average Price (VWAP) over the supplied series — the average
 * price weighted by volume at each bar, using the typical price ((H+L+C)/3).
 * Price above VWAP = buyers in control over the window. Needs
 * highs/lows/closes/volumes of equal length.
 */
export function VWAP(
  highs: NumericInput,
  lows: NumericInput,
  closes: NumericInput,
  volumes: NumericInput,
): number {
  const h = toValues(highs)
  const l = toValues(lows)
  const c = toValues(closes)
  const vol = toValues(volumes)
  if (
    h.length !== l.length ||
    l.length !== c.length ||
    c.length !== vol.length ||
    h.length < 1
  ) {
    throw new Error('VWAP requires high/low/close/volume arrays of equal length (>= 1)')
  }

  if (vol.every((x) => x === 0)) {
    throw new Error('VWAP requires non-zero total volume')
  }

  return latest(vwap({ high: h, low: l, close: c, volume: vol }).values)
}
