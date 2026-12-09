import { describe, expect, it } from 'vitest'
import {
  bsPriceAndGreeks,
  buildPresetLegs,
  enrichOptionContract,
  evaluateStrategyPayoff,
  normCdf,
} from './options-math'
import type { OptionContractQuote } from '../api/datafeed'

describe('Black-Scholes pricing, Greeks, and multi-leg payoff engine', () => {
  it('computes accurate standard normal CDF and textbook Black-Scholes put-call parity', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6)
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3)
    expect(normCdf(-1.96)).toBeCloseTo(0.025, 3)

    const S = 100
    const K = 100
    const T = 0.5
    const r = 0.05
    const iv = 0.25
    const call = bsPriceAndGreeks({ spot: S, strike: K, timeYears: T, iv, rate: r, optionType: 'call' })
    const put = bsPriceAndGreeks({ spot: S, strike: K, timeYears: T, iv, rate: r, optionType: 'put' })

    // Put-Call Parity: C - P = S - K * e^(-rT)
    expect(call.price - put.price).toBeCloseTo(S - K * Math.exp(-r * T), 4)
    expect(call.delta - put.delta).toBeCloseTo(1, 5)
    expect(call.gamma).toBeCloseTo(put.gamma, 5)
    expect(call.vegaPer1Pct).toBeCloseTo(put.vegaPer1Pct, 5)
    expect(call.thetaPerDay).toBeLessThan(0)
  })

  it('evaluates long call (unlimited upside, bounded loss, exact breakeven) and bull call spread (bounded profit/loss)', () => {
    const nowMs = Date.parse('2026-12-09T12:00:00Z')
    const longCall = evaluateStrategyPayoff({
      spot: 100,
      nowMs,
      legs: [
        {
          id: 'c100',
          side: 'buy',
          kind: 'call',
          expiration: '2027-01-09',
          strike: 100,
          contractSize: 100,
          quantity: 1,
          entryPrice: 5,
          priceSource: 'mid',
          iv: 0.3,
        },
      ],
    })
    expect(longCall.netDebit).toBe(500)
    expect(longCall.maxProfit).toBe('unlimited')
    expect(longCall.maxLoss).toBeCloseTo(-500, 1)
    expect(longCall.breakevens[0]).toBeCloseTo(105, 1)

    const spread = evaluateStrategyPayoff({
      spot: 100,
      nowMs,
      legs: [
        {
          id: 'c100',
          side: 'buy',
          kind: 'call',
          expiration: '2027-01-09',
          strike: 100,
          contractSize: 100,
          quantity: 1,
          entryPrice: 6,
          priceSource: 'mid',
          iv: 0.3,
        },
        {
          id: 'c110',
          side: 'sell',
          kind: 'call',
          expiration: '2027-01-09',
          strike: 110,
          contractSize: 100,
          quantity: 1,
          entryPrice: 2,
          priceSource: 'mid',
          iv: 0.3,
        },
      ],
    })
    expect(spread.netDebit).toBe(400)
    expect(spread.maxProfit).toBeCloseTo(600, 1)
    expect(spread.maxLoss).toBeCloseTo(-400, 1)
    expect(spread.breakevens[0]).toBeCloseTo(104, 1)
  })

  it('builds TradingView-style iron condor and straddle presets from live chain contracts', () => {
    const nowMs = Date.parse('2026-12-09T12:00:00Z')
    const raw: OptionContractQuote[] = []
    for (const strike of [85, 90, 95, 100, 105, 110, 115]) {
      for (const optionType of ['call', 'put'] as const) {
        raw.push({
          contractSymbol: `TEST270109${optionType === 'call' ? 'C' : 'P'}${strike}`,
          barId: `yfinance|TEST270109${optionType === 'call' ? 'C' : 'P'}${strike}`,
          underlyingSymbol: 'TEST',
          expiration: '2027-01-09',
          strike,
          optionType,
          contractSize: 100,
          bid: 2,
          ask: 2.2,
          mark: 2.1,
          impliedVolatility: 0.35,
        })
      }
    }
    const enriched = raw.map((c) => enrichOptionContract(c, 100, nowMs))
    expect(enriched[0]?.computedDelta).not.toBeNull()

    const condor = buildPresetLegs('iron-condor', enriched, 100)
    expect(condor).toHaveLength(4)
    expect(condor.filter((l) => l.side === 'buy')).toHaveLength(2)
    expect(condor.filter((l) => l.side === 'sell')).toHaveLength(2)

    const straddle = buildPresetLegs('straddle', enriched, 100)
    expect(straddle).toHaveLength(2)
    expect(straddle.every((l) => l.strike === 100 && l.side === 'buy')).toBe(true)
  })
})
