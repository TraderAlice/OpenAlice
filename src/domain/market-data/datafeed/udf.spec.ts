import { describe, expect, it } from 'vitest'
import {
  formatBarDate,
  fromUdfHistoryResponse,
  intervalToResolution,
  isDailyOrWeeklyResolution,
  parseBarTimestampMs,
  parseResolution,
  resolutionToInterval,
  toUdfHistoryResponse,
  toUdfSymbolInfo,
  type LibrarySymbolInfo,
} from './index.js'

describe('UDF resolution & timestamp helpers', () => {
  it('maps TradingView ResolutionString and OpenAlice BarInterval symmetrically', () => {
    expect(intervalToResolution('1m')).toBe('1')
    expect(intervalToResolution('1h')).toBe('60')
    expect(intervalToResolution('4h')).toBe('240')
    expect(intervalToResolution('1d')).toBe('1D')
    expect(intervalToResolution('1w')).toBe('1W')

    expect(resolutionToInterval('1')).toBe('1m')
    expect(resolutionToInterval('60')).toBe('1h')
    expect(resolutionToInterval('240')).toBe('4h')
    expect(resolutionToInterval('1D')).toBe('1d')
    expect(resolutionToInterval('1W')).toBe('1w')

    expect(parseResolution('D')).toBe('1D')
    expect(parseResolution('W')).toBe('1W')
    expect(parseResolution('1h')).toBe('60')
    expect(parseResolution('240')).toBe('240')
    expect(() => parseResolution('2h')).toThrow(/Unsupported bar resolution/)
    expect(() => intervalToResolution('2h')).toThrow(/Unsupported bar interval/)
  })

  it('classifies daily/weekly resolutions and formats dates cleanly', () => {
    expect(isDailyOrWeeklyResolution('1D')).toBe(true)
    expect(isDailyOrWeeklyResolution('1W')).toBe(true)
    expect(isDailyOrWeeklyResolution('60')).toBe(false)

    const ms = parseBarTimestampMs('2024-06-15')
    expect(ms).toBe(Date.parse('2024-06-15T00:00:00.000Z'))
    expect(formatBarDate({ time: ms, open: 1, high: 2, low: 0.5, close: 1.5 }, '1D')).toBe('2024-06-15')
    expect(formatBarDate({ time: ms, open: 1, high: 2, low: 0.5, close: 1.5 }, '60')).toBe('2024-06-15T00:00:00.000Z')
  })
})

describe('UDF columnar <-> row history codecs', () => {
  it('round-trips bars with volume between HistoryResult and TradingView UDF columnar JSON', () => {
    const history = {
      bars: [
        { time: 1_704_067_200_000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
        { time: 1_704_153_600_000, open: 11, high: 13, low: 10.5, close: 12.5, volume: 250 },
      ],
      noData: false,
    }
    const udf = toUdfHistoryResponse(history)
    expect(udf).toEqual({
      s: 'ok',
      t: [1_704_067_200, 1_704_153_600],
      o: [10, 11],
      h: [12, 13],
      l: [9, 10.5],
      c: [11, 12.5],
      v: [100, 250],
    })
    expect(fromUdfHistoryResponse(udf)).toEqual(history)
  })

  it('encodes and decodes no_data with optional nextTime', () => {
    expect(toUdfHistoryResponse({ bars: [], noData: true, nextTime: 1_700_000_000 })).toEqual({
      s: 'no_data',
      nextTime: 1_700_000_000,
    })
    expect(fromUdfHistoryResponse({ s: 'no_data', nextTime: 1_700_000_000 })).toEqual({
      bars: [],
      noData: true,
      nextTime: 1_700_000_000,
    })
  })

  it('throws cleanly on UDF error envelope', () => {
    expect(() => fromUdfHistoryResponse({ s: 'error', errmsg: 'rate limited' })).toThrow('rate limited')
  })

  it('projects LibrarySymbolInfo to standard TradingView UDF SymbolInfo without internal fields', () => {
    const info: LibrarySymbolInfo = {
      name: 'AAPL',
      ticker: 'yfinance|AAPL',
      full_name: 'yfinance|AAPL',
      description: 'Apple Inc.',
      type: 'stock',
      exchange: 'yfinance',
      listed_exchange: 'yfinance',
      timezone: 'America/New_York',
      session: '0930-1600',
      minmov: 1,
      pricescale: 100,
      has_intraday: true,
      has_daily: true,
      has_weekly_and_monthly: true,
      supported_resolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
      data_status: 'delayed_streaming',
      sourceId: 'yfinance',
      nativeSymbol: 'AAPL',
      assetClass: 'equity',
      barCapability: 'delayed',
      sourceKind: 'vendor',
    }
    const udf = toUdfSymbolInfo(info)
    expect(udf).not.toHaveProperty('sourceId')
    expect(udf).not.toHaveProperty('barCapability')
    expect(udf).toMatchObject({
      name: 'AAPL',
      ticker: 'yfinance|AAPL',
      session: '0930-1600',
      pricescale: 100,
    })
  })
})
