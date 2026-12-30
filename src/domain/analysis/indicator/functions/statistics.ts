/**
 * Statistics functions — 纯数学计算
 *
 * SMA, EMA, STDEV, MAX, MIN, SUM, AVERAGE, MEDIAN, ROC, ZSCORE, SLOPE,
 * CORRELATION, HIGHEST, LOWEST
 * 接受 number[] 或 TrackedValues（自动提取 values）
 */

import { correl, ema, linearregSlope, max, min, roc, sma, stddev } from 'ta-lib/js'
import { toValues, type TrackedValues } from '../types'

type NumericInput = number[] | TrackedValues

/** The indicators return the latest value only. */
export function latest(values: ArrayLike<number>): number {
  return values[values.length - 1]
}

/** Simple Moving Average */
export function SMA(data: NumericInput, period: number): number {
  const v = toValues(data)
  if (!(v.length >= period)) {
    throw new Error(`SMA requires at least ${period} data points, got ${v.length}`)
  }
  return latest(sma(v.slice(-period), { timePeriod: period }).values)
}

/** Exponential Moving Average */
export function EMA(data: NumericInput, period: number): number {
  const v = toValues(data)
  if (!(v.length >= period)) {
    throw new Error(`EMA requires at least ${period} data points, got ${v.length}`)
  }
  return latest(ema(v, { timePeriod: period }).values)
}

/** Standard Deviation */
export function STDEV(data: NumericInput): number {
  const v = toValues(data)
  if (v.length === 0) {
    throw new Error('STDEV requires at least 1 data point')
  }
  if (v.length === 1) return 0
  return latest(stddev(v, { timePeriod: v.length }).values)
}

/** Maximum value */
export function MAX(data: NumericInput): number {
  const v = toValues(data)
  if (v.length === 0) {
    throw new Error('MAX requires at least 1 data point')
  }
  return Math.max(...v)
}

/** Minimum value */
export function MIN(data: NumericInput): number {
  const v = toValues(data)
  if (v.length === 0) {
    throw new Error('MIN requires at least 1 data point')
  }
  return Math.min(...v)
}

/** Sum */
export function SUM(data: NumericInput): number {
  const v = toValues(data)
  return v.reduce((acc, val) => acc + val, 0)
}

/** Average */
export function AVERAGE(data: NumericInput): number {
  const v = toValues(data)
  if (v.length === 0) {
    throw new Error('AVERAGE requires at least 1 data point')
  }
  return v.reduce((acc, val) => acc + val, 0) / v.length
}

/** Median */
export function MEDIAN(data: NumericInput): number {
  const v = [...toValues(data)].sort((a, b) => a - b)
  if (v.length === 0) throw new Error('MEDIAN requires at least 1 data point')
  const mid = Math.floor(v.length / 2)
  return v.length % 2 === 1 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

/** Rate of change over `period` bars, as a PERCENT: (last − prior) / prior × 100. */
export function ROC(data: NumericInput, period: number): number {
  const v = toValues(data)
  if (v.length < period + 1) {
    throw new Error(`ROC requires at least ${period + 1} data points, got ${v.length}`)
  }
  return latest(roc(v.slice(-period - 1), { timePeriod: period }).values)
}

/** Z-score of the latest value vs the trailing window: (last − mean) / stdev.
 *  `period` defaults to the whole series. Population stdev (matches STDEV). */
export function ZSCORE(data: NumericInput, period?: number): number {
  const all = toValues(data)
  if (all.length === 0) throw new Error('ZSCORE requires at least 1 data point')
  const n = period ?? all.length
  if (n === 1) return 0
  if (all.length < n) throw new Error(`ZSCORE requires at least ${n} data points, got ${all.length}`)
  const window = all.slice(-n)
  const sd = latest(stddev(window, { timePeriod: n }).values)
  return sd === 0 ? 0 : (latest(all) - latest(sma(window, { timePeriod: n }).values)) / sd
}

/** Least-squares regression slope over the last `period` points (price change
 *  per bar) — a signed, rankable trend strength. x = 0..period-1. */
export function SLOPE(data: NumericInput, period: number): number {
  const v = toValues(data)
  if (v.length < period) throw new Error(`SLOPE requires at least ${period} data points, got ${v.length}`)
  return latest(linearregSlope(v.slice(-period), { timePeriod: period }).values)
}

/** Pearson correlation of two series, aligned from the most-recent end over the
 *  overlapping length. Returns −1..1 (0 if either series is flat). */
export function CORRELATION(a: NumericInput, b: NumericInput): number {
  const av = toValues(a)
  const bv = toValues(b)
  const n = Math.min(av.length, bv.length)
  if (n < 2) throw new Error(`CORRELATION requires at least 2 aligned points, got ${n}`)
  return latest(correl(av.slice(-n), bv.slice(-n), { timePeriod: n }).values)
}

/** Highest value over the last `period` bars (e.g. a breakout / Donchian top). */
export function HIGHEST(data: NumericInput, period: number): number {
  const v = toValues(data)
  if (v.length < period) throw new Error(`HIGHEST requires at least ${period} data points, got ${v.length}`)
  if (period === 1) return latest(v)
  return latest(max(v.slice(-period), { timePeriod: period }).values)
}

/** Lowest value over the last `period` bars. */
export function LOWEST(data: NumericInput, period: number): number {
  const v = toValues(data)
  if (v.length < period) throw new Error(`LOWEST requires at least ${period} data points, got ${v.length}`)
  if (period === 1) return latest(v)
  return latest(min(v.slice(-period), { timePeriod: period }).values)
}
