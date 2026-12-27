/**
 * Black-Scholes pricing, Greeks, multi-leg payoff curves (Expiration + T+0 / What-If),
 * and TradingView-style Options Strategy Builder presets.
 *
 * Pure, zero-dependency math module used by OptionChainTable, StrategyBuilderPanel,
 * and PayoffChart.
 */

import type { OptionContractQuote } from '../api/datafeed'

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI)
export const DEFAULT_RISK_FREE_RATE = 0.045

/** Standard normal probability density function n(x). */
export function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x)
}

/** Standard normal cumulative distribution function N(x) (Abramowitz & Stegun 7.1.26, |err| < 7.5e-8). */
export function normCdf(x: number): number {
  if (x < -8) return 0
  if (x > 8) return 1
  const sign = x < 0 ? -1 : 1
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const a1 = 0.254829592
  const a2 = -0.284496736
  const a3 = 1.421413741
  const a4 = -1.453152027
  const a5 = 1.061405429
  const erf = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-z * z)
  return 0.5 * (1 + sign * erf)
}

export interface BsInputs {
  spot: number
  strike: number
  /** Time to expiration in years (`dte / 365`). */
  timeYears: number
  /** Implied volatility as decimal (e.g. 0.35 for 35%). */
  iv: number
  /** Annual risk-free rate as decimal (default 4.5%). */
  rate?: number
  optionType: 'call' | 'put'
}

export interface BsResult {
  price: number
  delta: number
  gamma: number
  /** Daily time decay (dollar change per +1 calendar day). */
  thetaPerDay: number
  /** Dollar change per +1 percentage point (+0.01) change in IV. */
  vegaPer1Pct: number
  /** Dollar change per +1 percentage point (+0.01) change in interest rate. */
  rho: number
}

export function bsPriceAndGreeks(input: BsInputs): BsResult {
  const S = Math.max(1e-6, input.spot)
  const K = Math.max(1e-6, input.strike)
  const T = Math.max(0, input.timeYears)
  const sigma = Math.max(0, input.iv)
  const r = input.rate ?? DEFAULT_RISK_FREE_RATE

  const intrinsic = input.optionType === 'call' ? Math.max(0, S - K) : Math.max(0, K - S)
  if (T <= 1e-6 || sigma <= 1e-4) {
    const delta = input.optionType === 'call'
      ? (S > K ? 1 : S < K ? 0 : 0.5)
      : (S < K ? -1 : S > K ? 0 : -0.5)
    return { price: intrinsic, delta, gamma: 0, thetaPerDay: 0, vegaPer1Pct: 0, rho: 0 }
  }

  const sqrtT = Math.sqrt(T)
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT)
  const d2 = d1 - sigma * sqrtT
  const pdfD1 = normPdf(d1)
  const discK = K * Math.exp(-r * T)

  let price: number
  let delta: number
  let thetaAnnual: number
  let rhoAnnual: number

  if (input.optionType === 'call') {
    const nd1 = normCdf(d1)
    const nd2 = normCdf(d2)
    price = S * nd1 - discK * nd2
    delta = nd1
    thetaAnnual = -(S * pdfD1 * sigma) / (2 * sqrtT) - r * discK * nd2
    rhoAnnual = K * T * Math.exp(-r * T) * nd2
  } else {
    const nMinusD1 = normCdf(-d1)
    const nMinusD2 = normCdf(-d2)
    price = discK * nMinusD2 - S * nMinusD1
    delta = normCdf(d1) - 1
    thetaAnnual = -(S * pdfD1 * sigma) / (2 * sqrtT) + r * discK * nMinusD2
    rhoAnnual = -K * T * Math.exp(-r * T) * nMinusD2
  }

  const gamma = pdfD1 / (S * sigma * sqrtT)
  const vegaPer1Pct = (S * pdfD1 * sqrtT) / 100

  return {
    price: Math.max(0, price),
    delta,
    gamma,
    thetaPerDay: thetaAnnual / 365,
    vegaPer1Pct,
    rho: rhoAnnual / 100,
  }
}

/** Fractional calendar days from `nowMs` until end of `expiration` (`YYYY-MM-DD`, 16:00 UTC approx). */
export function daysToExpiration(expiration: string, nowMs = Date.now()): number {
  const expMs = Date.parse(`${expiration.slice(0, 10)}T21:00:00.000Z`)
  if (!Number.isFinite(expMs)) return 0
  return Math.max(0, (expMs - nowMs) / 86_400_000)
}

export function midPriceForContract(c: OptionContractQuote): number {
  if (c.bid != null && c.ask != null && c.bid > 0 && c.ask > 0) {
    return Number(((c.bid + c.ask) / 2).toFixed(4))
  }
  if (c.mark != null && c.mark > 0) return c.mark
  if (c.last != null && c.last > 0) return c.last
  if (c.ask != null && c.ask > 0) return c.ask
  if (c.bid != null && c.bid > 0) return c.bid
  return 0
}

export interface EnrichedOptionContract extends OptionContractQuote {
  mid: number
  dte: number
  effectiveIv: number | null
  computedDelta: number | null
  computedGamma: number | null
  computedTheta: number | null
  computedVega: number | null
}

/** Fill in client-side BS Greeks whenever a feed (e.g. Yahoo v7 or Deribit book summary) omits them. */
export function enrichOptionContract(
  contract: OptionContractQuote,
  spot: number | null,
  nowMs = Date.now(),
  rate = DEFAULT_RISK_FREE_RATE,
): EnrichedOptionContract {
  const mid = midPriceForContract(contract)
  const dte = daysToExpiration(contract.expiration, nowMs)
  const rawIv = contract.impliedVolatility != null && contract.impliedVolatility > 0.005 && contract.impliedVolatility < 10
    ? contract.impliedVolatility
    : null

  let delta = contract.delta ?? null
  let gamma = contract.gamma ?? null
  let theta = contract.theta ?? null
  let vega = contract.vega ?? null

  if ((delta === null || gamma === null || theta === null || vega === null) && spot && spot > 0 && rawIv !== null) {
    const bs = bsPriceAndGreeks({
      spot,
      strike: contract.strike,
      timeYears: Math.max(dte / 365, 1 / 365 / 24),
      iv: rawIv,
      rate,
      optionType: contract.optionType,
    })
    delta = delta ?? bs.delta
    gamma = gamma ?? bs.gamma
    theta = theta ?? bs.thetaPerDay
    vega = vega ?? bs.vegaPer1Pct
  }

  return {
    ...contract,
    mid,
    dte,
    effectiveIv: rawIv,
    computedDelta: delta,
    computedGamma: gamma,
    computedTheta: theta,
    computedVega: vega,
  }
}

// ==================== Multi-Leg Strategy Builder & Payoff Engine ====================

export type LegPriceSource = 'mid' | 'bid' | 'ask' | 'last' | 'custom'

export interface StrategyLeg {
  id: string
  side: 'buy' | 'sell'
  kind: 'call' | 'put' | 'underlying'
  contractSymbol?: string
  barId?: string
  expiration?: string
  strike: number
  contractSize: number
  quantity: number
  entryPrice: number
  priceSource: LegPriceSource
  /** Decimal IV (e.g. 0.40 for 40%). */
  iv: number
  bid?: number | null
  ask?: number | null
  mark?: number | null
  last?: number | null
}

export interface PayoffPoint {
  price: number
  expirationPnl: number
  whatIfPnl: number
}

export interface StrategyEvaluation {
  points: PayoffPoint[]
  netDebit: number
  maxProfit: number | 'unlimited'
  maxLoss: number | 'unlimited'
  breakevens: number[]
  horizonDays: number
  greeks: {
    delta: number
    gamma: number
    thetaPerDay: number
    vegaPer1Pct: number
  }
}

export function evaluateStrategyPayoff(opts: {
  legs: StrategyLeg[]
  spot: number
  daysForward?: number
  /** Percentage-point shift to IV (e.g. +10 means IV + 0.10). */
  ivShiftPct?: number
  rate?: number
  nowMs?: number
  samples?: number
}): StrategyEvaluation {
  const { legs, spot, daysForward = 0, ivShiftPct = 0, rate = DEFAULT_RISK_FREE_RATE, nowMs = Date.now(), samples = 121 } = opts
  if (legs.length === 0 || !(spot > 0)) {
    return {
      points: [],
      netDebit: 0,
      maxProfit: 0,
      maxLoss: 0,
      breakevens: [],
      horizonDays: 0,
      greeks: { delta: 0, gamma: 0, thetaPerDay: 0, vegaPer1Pct: 0 },
    }
  }

  const legDtes = legs.map((leg) =>
    leg.kind === 'underlying' || !leg.expiration ? null : daysToExpiration(leg.expiration, nowMs),
  )
  const optionDtes = legDtes.filter((d): d is number => d !== null)
  const horizonDays = optionDtes.length > 0 ? Math.min(...optionDtes) : 30

  const strikes = legs.map((l) => l.strike).filter((k) => k > 0)
  const minRef = Math.min(spot, ...strikes)
  const maxRef = Math.max(spot, ...strikes)
  const strikeSpan = maxRef - minRef
  const horizonScale = horizonDays <= 7 ? 0.06 : horizonDays <= 21 ? 0.1 : 0.16
  const pad = Math.max(spot * horizonScale, strikeSpan * 0.9)
  const minPrice = Math.max(0.01, minRef - pad)
  const maxPrice = maxRef + pad

  const netDebit = legs.reduce((sum, leg) => {
    const sign = leg.side === 'buy' ? 1 : -1
    return sum + sign * leg.entryPrice * leg.quantity * leg.contractSize
  }, 0)

  const evalLegValueAt = (leg: StrategyLeg, idx: number, underlyingPrice: number, elapsedDays: number, ivShift: number): number => {
    if (leg.kind === 'underlying') return underlyingPrice
    const baseDte = legDtes[idx] ?? horizonDays
    const remDays = Math.max(0, baseDte - elapsedDays)
    const adjIv = Math.max(0.01, (leg.iv > 0 ? leg.iv : 0.4) + ivShift / 100)
    return bsPriceAndGreeks({
      spot: underlyingPrice,
      strike: leg.strike,
      timeYears: remDays / 365,
      iv: adjIv,
      rate,
      optionType: leg.kind,
    }).price
  }

  const totalPnlAt = (underlyingPrice: number, elapsedDays: number, ivShift: number): number => {
    let pnl = 0
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i]!
      const val = evalLegValueAt(leg, i, underlyingPrice, elapsedDays, ivShift)
      const sign = leg.side === 'buy' ? 1 : -1
      pnl += sign * (val - leg.entryPrice) * leg.quantity * leg.contractSize
    }
    return pnl
  }

  const clampedForward = Math.max(0, Math.min(horizonDays, daysForward))
  const points: PayoffPoint[] = []
  const count = Math.max(21, samples)
  for (let i = 0; i < count; i++) {
    const price = minPrice + ((maxPrice - minPrice) * i) / (count - 1)
    points.push({
      price,
      expirationPnl: totalPnlAt(price, horizonDays, 0),
      whatIfPnl: totalPnlAt(price, clampedForward, ivShiftPct),
    })
  }

  // Exact kink checks at every strike + near-zero + far-right slope for Max Profit/Loss & Breakevens.
  const criticalPrices = [...new Set([0.0001, ...strikes, ...points.map((p) => p.price)])].sort((a, b) => a - b)
  const criticalPnls = criticalPrices.map((p) => ({ price: p, pnl: totalPnlAt(p, horizonDays, 0) }))

  // Asymptotic slope as S -> infinity (net long calls + net long shares).
  let rightSlope = 0
  for (const leg of legs) {
    const sign = leg.side === 'buy' ? 1 : -1
    if (leg.kind === 'call' || leg.kind === 'underlying') {
      rightSlope += sign * leg.quantity * leg.contractSize
    }
  }

  let bestPnl = -Infinity
  let worstPnl = Infinity
  for (const pt of criticalPnls) {
    if (pt.pnl > bestPnl) bestPnl = pt.pnl
    if (pt.pnl < worstPnl) worstPnl = pt.pnl
  }

  const maxProfit: number | 'unlimited' = rightSlope > 1e-6 ? 'unlimited' : bestPnl
  const maxLoss: number | 'unlimited' = rightSlope < -1e-6 ? 'unlimited' : worstPnl

  // Breakevens along expiration curve via zero-crossings.
  const breakevens: number[] = []
  for (let i = 1; i < criticalPnls.length; i++) {
    const a = criticalPnls[i - 1]!
    const b = criticalPnls[i]!
    if (Math.abs(a.pnl) < 1e-6 && a.price > 0.01) {
      if (!breakevens.some((be) => Math.abs(be - a.price) < Math.max(0.01, spot * 0.001))) {
        breakevens.push(a.price)
      }
      continue
    }
    if ((a.pnl < 0 && b.pnl > 0) || (a.pnl > 0 && b.pnl < 0)) {
      const ratio = -a.pnl / (b.pnl - a.pnl)
      const cross = a.price + ratio * (b.price - a.price)
      if (!breakevens.some((be) => Math.abs(be - cross) < Math.max(0.01, spot * 0.001))) {
        breakevens.push(cross)
      }
    }
  }

  // Portfolio Greeks at current spot (and What-If shift).
  const greeks = { delta: 0, gamma: 0, thetaPerDay: 0, vegaPer1Pct: 0 }
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i]!
    const mult = (leg.side === 'buy' ? 1 : -1) * leg.quantity * leg.contractSize
    if (leg.kind === 'underlying') {
      greeks.delta += mult
      continue
    }
    const baseDte = legDtes[i] ?? horizonDays
    const remDays = Math.max(0, baseDte - clampedForward)
    const adjIv = Math.max(0.01, (leg.iv > 0 ? leg.iv : 0.4) + ivShiftPct / 100)
    const g = bsPriceAndGreeks({
      spot,
      strike: leg.strike,
      timeYears: Math.max(remDays / 365, 1 / 365 / 24),
      iv: adjIv,
      rate,
      optionType: leg.kind,
    })
    greeks.delta += mult * g.delta
    greeks.gamma += mult * g.gamma
    greeks.thetaPerDay += mult * g.thetaPerDay
    greeks.vegaPer1Pct += mult * g.vegaPer1Pct
  }

  return { points, netDebit, maxProfit, maxLoss, breakevens, horizonDays, greeks }
}

// ==================== Strategy Builder Presets ====================

export type StrategyPresetId =
  | 'long-call'
  | 'long-put'
  | 'bull-call-spread'
  | 'bear-put-spread'
  | 'straddle'
  | 'strangle'
  | 'iron-condor'
  | 'covered-call'

export function contractToLeg(contract: EnrichedOptionContract, side: 'buy' | 'sell', quantity = 1): StrategyLeg {
  const entry = contract.mid > 0 ? contract.mid : (contract.mark ?? contract.last ?? 0)
  return {
    id: `${contract.contractSymbol}-${side}-${Math.random().toString(36).slice(2, 7)}`,
    side,
    kind: contract.optionType,
    contractSymbol: contract.contractSymbol,
    barId: contract.barId,
    expiration: contract.expiration,
    strike: contract.strike,
    contractSize: contract.contractSize,
    quantity,
    entryPrice: entry,
    priceSource: 'mid',
    iv: contract.effectiveIv ?? 0.4,
    bid: contract.bid,
    ask: contract.ask,
    mark: contract.mark,
    last: contract.last,
  }
}

export function buildPresetLegs(
  preset: StrategyPresetId,
  contracts: EnrichedOptionContract[],
  spot: number,
): StrategyLeg[] {
  if (contracts.length === 0 || !(spot > 0)) return []
  const calls = contracts.filter((c) => c.optionType === 'call').sort((a, b) => a.strike - b.strike)
  const puts = contracts.filter((c) => c.optionType === 'put').sort((a, b) => a.strike - b.strike)

  const nearestIdx = (list: EnrichedOptionContract[], target: number): number => {
    if (list.length === 0) return -1
    let best = 0
    let bestDiff = Math.abs(list[0]!.strike - target)
    for (let i = 1; i < list.length; i++) {
      const diff = Math.abs(list[i]!.strike - target)
      if (diff < bestDiff) {
        bestDiff = diff
        best = i
      }
    }
    return best
  }

  const pick = (list: EnrichedOptionContract[], idx: number): EnrichedOptionContract | undefined => {
    if (list.length === 0) return undefined
    const clamped = Math.max(0, Math.min(list.length - 1, idx))
    return list[clamped]
  }

  const atmCallIdx = nearestIdx(calls, spot)
  const atmPutIdx = nearestIdx(puts, spot)

  switch (preset) {
    case 'long-call': {
      const c = pick(calls, atmCallIdx)
      return c ? [contractToLeg(c, 'buy')] : []
    }
    case 'long-put': {
      const p = pick(puts, atmPutIdx)
      return p ? [contractToLeg(p, 'buy')] : []
    }
    case 'bull-call-spread': {
      const longC = pick(calls, atmCallIdx)
      const shortC = pick(calls, atmCallIdx + 2)
      return longC && shortC && longC.strike !== shortC.strike
        ? [contractToLeg(longC, 'buy'), contractToLeg(shortC, 'sell')]
        : longC ? [contractToLeg(longC, 'buy')] : []
    }
    case 'bear-put-spread': {
      const longP = pick(puts, atmPutIdx)
      const shortP = pick(puts, atmPutIdx - 2)
      return longP && shortP && longP.strike !== shortP.strike
        ? [contractToLeg(longP, 'buy'), contractToLeg(shortP, 'sell')]
        : longP ? [contractToLeg(longP, 'buy')] : []
    }
    case 'straddle': {
      const c = pick(calls, atmCallIdx)
      const p = pick(puts, atmPutIdx)
      return [...(c ? [contractToLeg(c, 'buy')] : []), ...(p ? [contractToLeg(p, 'buy')] : [])]
    }
    case 'strangle': {
      const c = pick(calls, atmCallIdx + 2)
      const p = pick(puts, atmPutIdx - 2)
      return [...(c ? [contractToLeg(c, 'buy')] : []), ...(p ? [contractToLeg(p, 'buy')] : [])]
    }
    case 'iron-condor': {
      const shortP = pick(puts, atmPutIdx - 1)
      const longP = pick(puts, atmPutIdx - 3)
      const shortC = pick(calls, atmCallIdx + 1)
      const longC = pick(calls, atmCallIdx + 3)
      return [
        ...(longP ? [contractToLeg(longP, 'buy')] : []),
        ...(shortP ? [contractToLeg(shortP, 'sell')] : []),
        ...(shortC ? [contractToLeg(shortC, 'sell')] : []),
        ...(longC ? [contractToLeg(longC, 'buy')] : []),
      ]
    }
    case 'covered-call': {
      const shortC = pick(calls, atmCallIdx + 2)
      if (!shortC) return []
      return [
        {
          id: `underlying-buy-${Math.random().toString(36).slice(2, 7)}`,
          side: 'buy',
          kind: 'underlying',
          contractSymbol: shortC.underlyingSymbol,
          strike: spot,
          contractSize: shortC.contractSize,
          quantity: 1,
          entryPrice: spot,
          priceSource: 'custom',
          iv: 0,
        },
        contractToLeg(shortC, 'sell'),
      ]
    }
  }
}
