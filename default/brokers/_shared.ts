/**
 * Shared standalone data models, position math, contract validation, and fuzzy ranking
 * for official & forked UTA Broker Plugins (`default/brokers/*`).
 *
 * Eliminates any runtime dependency on private monorepo `@traderalice/*` packages so
 * plugins run cleanly when staged in `$OPENALICE_HOME/data/uta-brokers/` or forked into
 * user Workspaces with only public npm packages (e.g. `decimal.js`, `ccxt`, `longbridge`, `viem`).
 */

import Decimal from 'decimal.js'
import { classifyErrorCode, type BrokerErrorCode } from './_sdk.ts'

export type { BrokerErrorCode }

export type SecType =
  | 'STK' | 'OPT' | 'FUT' | 'FOP' | 'IND' | 'CASH' | 'BOND' | 'CMDTY'
  | 'WAR' | 'IOPT' | 'FUND' | 'BAG' | 'NEWS' | 'CFD' | 'CRYPTO' | 'CRYPTO_PERP'

export type BarInterval = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w'
export type BarWhatToShow = 'TRADES' | 'MIDPOINT' | 'BID' | 'ASK'

export interface BarParams {
  interval: BarInterval
  start?: Date
  end?: Date
  limit?: number
  whatToShow?: BarWhatToShow
}

export interface Bar {
  timestamp: Date
  open: string
  high: string
  low: string
  close: string
  volume: string
}

export interface AccountInfo {
  baseCurrency: string
  netLiquidation: string
  totalCashValue: string
  unrealizedPnL: string
  realizedPnL?: string
  buyingPower?: string
  initMarginReq?: string
  maintMarginReq?: string
  dayTradesRemaining?: number
}

export interface PositionRisk {
  leverage?: string
  liquidationPrice?: string
  marginMode?: 'cross' | 'isolated'
}

export interface Position {
  contract: Contract
  currency: string
  side: 'long' | 'short'
  quantity: Decimal
  avgCost: string
  marketPrice: string
  marketValue: string
  unrealizedPnL: string
  realizedPnL: string
  multiplier: string
  avgCostSource?: 'broker' | 'wallet'
  risk?: PositionRisk
}

export interface TpSlParams {
  takeProfit?: { price: string }
  stopLoss?: { price: string; limitPrice?: string }
}

export interface PlaceOrderLeg {
  orderId: string
  kind: 'takeProfit' | 'stopLoss'
}

export interface PlaceOrderResult {
  success: boolean
  orderId?: string
  error?: string
  message?: string
  execution?: Record<string, unknown>
  orderState?: OrderState
  legs?: PlaceOrderLeg[]
}

export interface OpenOrder {
  contract: Contract
  order: Order
  orderState: OrderState
  orderId?: string
  avgFillPrice?: string
  tpsl?: TpSlParams
}

export interface Quote {
  contract: Contract
  last: string
  bid: string
  ask: string
  volume: string
  high?: string
  low?: string
  timestamp: Date
}

export interface MarketClock {
  isOpen: boolean
  nextOpen?: Date
  nextClose?: Date
  timestamp?: Date
}

export interface SubAccountRef {
  id: string
  label: string
  kind: 'spot' | 'derivatives' | 'unified'
}

export interface BrokerConnectionStateEvent {
  state: 'alive' | 'dead' | 'restored'
  error?: string
}

export interface AccountCapabilities {
  supportedSecTypes: string[]
  supportedOrderTypes: string[]
  historicalBars?: {
    supported: boolean
    quality?: 'realtime' | 'iex' | 'delayed' | 'subscription'
    qualityBySecType?: Record<string, 'realtime' | 'iex' | 'delayed' | 'subscription'>
    supportedBarSizes?: BarInterval[]
  }
}

export interface ExpandContractFilters {
  expiry?: string
  right?: 'C' | 'P'
  strikeMin?: number
  strikeMax?: number
  secType?: 'OPT' | 'FUT'
  limit?: number
}

export interface ContractExpansion {
  kind: 'contracts' | 'optionGrid'
  contracts?: Contract[]
  total?: number
  grid?: Array<{
    exchange: string
    tradingClass: string
    multiplier: string
    expirations: string[]
    strikes: number[]
  }>
  hint?: string
}

export interface BrokerConfigField {
  name: string
  type: 'text' | 'password' | 'number' | 'boolean' | 'select'
  label: string
  placeholder?: string
  default?: unknown
  required?: boolean
  options?: Array<{ value: string; label: string }>
  description?: string
  sensitive?: boolean
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface IBroker<_TMeta = unknown> {}

export const UNSET_DOUBLE = Number.MAX_VALUE
export const UNSET_INTEGER = 2147483647
export const UNSET_DECIMAL = new Decimal(Number.MAX_VALUE)

export class BrokerError extends Error {
  readonly code: BrokerErrorCode
  readonly permanent: boolean

  constructor(code: BrokerErrorCode, message: string) {
    super(message)
    this.name = 'BrokerError'
    this.code = code
    this.permanent = code === 'CONFIG' || code === 'AUTH'
  }

  static from(err: unknown, fallbackCode: BrokerErrorCode = 'UNKNOWN'): BrokerError {
    if (err instanceof BrokerError) return err
    const { code, message } = classifyErrorCode(err)
    const resolved = code === 'UNKNOWN' ? fallbackCode : code
    const be = new BrokerError(resolved, message)
    if (err instanceof Error) be.cause = err
    return be
  }
}

export class Contract {
  conId = 0
  symbol = ''
  secType: SecType | '' = ''
  lastTradeDateOrContractMonth = ''
  lastTradeDate = ''
  strike = UNSET_DOUBLE
  right = ''
  multiplier = ''
  exchange = ''
  primaryExchange = ''
  currency = ''
  localSymbol = ''
  tradingClass = ''
  includeExpired = false
  secIdType = ''
  secId = ''
  description = ''
  issuerId = ''
  comboLegsDescrip = ''
  comboLegs: unknown[] = []
  deltaNeutralContract: unknown = null
  aliceId?: string
  nativeKey?: string
}

export class ContractDescription {
  contract: Contract = new Contract()
  derivativeSecTypes: string[] = []
}

export class ContractDetails {
  contract: Contract = new Contract()
  marketName = ''
  minTick = 0
  orderTypes = ''
  validExchanges = ''
  priceMagnifier = 0
  underConId = 0
  longName = ''
  contractMonth = ''
  industry = ''
  category = ''
  subcategory = ''
  timeZoneId = ''
  tradingHours = ''
  liquidHours = ''
  evRule = ''
  evMultiplier = 0
  underSymbol = ''
  underSecType = ''
  marketRuleIds = ''
  realExpirationDate = ''
  stockType = ''
  minSize: Decimal = UNSET_DECIMAL
  sizeIncrement: Decimal = UNSET_DECIMAL
  suggestedSizeIncrement: Decimal = UNSET_DECIMAL
}

export class Order {
  orderId = 0
  clientId = 0
  permId = 0
  action = ''
  totalQuantity: Decimal = UNSET_DECIMAL
  orderType = ''
  lmtPrice: Decimal = UNSET_DECIMAL
  auxPrice: Decimal = UNSET_DECIMAL
  tif = ''
  ocaGroup = ''
  account = ''
  openClose = ''
  origin = 0
  orderRef = ''
  transmit = true
  parentId = 0
  outsideRth = false
  goodAfterTime = ''
  goodTillDate = ''
  trailStopPrice: Decimal = UNSET_DECIMAL
  trailingPercent: Decimal = UNSET_DECIMAL
  cashQty: Decimal = UNSET_DECIMAL
  filledQuantity: Decimal = UNSET_DECIMAL
}

export class OrderState {
  status = ''
  initMarginBefore = ''
  maintMarginBefore = ''
  equityWithLoanBefore = ''
  initMarginChange = ''
  maintMarginChange = ''
  equityWithLoanChange = ''
  initMarginAfter = ''
  maintMarginAfter = ''
  equityWithLoanAfter = ''
  commissionAndFees = UNSET_DOUBLE
  minCommissionAndFees = UNSET_DOUBLE
  maxCommissionAndFees = UNSET_DOUBLE
  commissionAndFeesCurrency = ''
  warningText = ''
  completedTime = ''
  completedStatus = ''
  rejectReason?: string
}

export class OrderCancel {
  manualOrderCancelTime = ''
  extOperator = ''
  manualOrderIndicator = UNSET_INTEGER
}

export function hydrateWireOrder(raw: Record<string, unknown>): Order {
  const o = new Order()
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) continue
    if (
      k === 'totalQuantity' ||
      k === 'lmtPrice' ||
      k === 'auxPrice' ||
      k === 'trailStopPrice' ||
      k === 'trailingPercent' ||
      k === 'cashQty' ||
      k === 'filledQuantity'
    ) {
      try {
        const d = new Decimal(String(v))
        if (d.isFinite()) {
          ;(o as unknown as Record<string, unknown>)[k] = d
        }
      } catch {
        // leave UNSET_DECIMAL
      }
    } else {
      ;(o as unknown as Record<string, unknown>)[k] = v
    }
  }
  return o
}

// ==================== Contract Discipline & Position Math ====================

const SEC_TYPES: readonly SecType[] = [
  'STK', 'OPT', 'FUT', 'FOP', 'IND', 'CASH', 'BOND', 'CMDTY',
  'WAR', 'IOPT', 'FUND', 'BAG', 'NEWS', 'CFD', 'CRYPTO', 'CRYPTO_PERP',
]
const SEC_TYPE_SET = new Set<string>(SEC_TYPES)

const SECTYPE_REQUIREMENTS: Partial<Record<SecType, Array<keyof Contract>>> = {
  OPT: ['lastTradeDateOrContractMonth', 'strike', 'right', 'multiplier'],
  FOP: ['lastTradeDateOrContractMonth', 'strike', 'right', 'multiplier'],
  FUT: ['lastTradeDateOrContractMonth', 'multiplier'],
}

export function assertContract(c: Contract): void {
  const errors: string[] = []
  if (!c.symbol) errors.push('symbol is required')
  if (!c.secType) errors.push('secType is required')
  else if (!SEC_TYPE_SET.has(c.secType)) errors.push(`secType "${c.secType}" is not a known SecType`)
  if (!c.exchange) errors.push('exchange is required')
  if (!c.currency) errors.push('currency is required')
  if (SEC_TYPE_SET.has(c.secType)) {
    for (const field of SECTYPE_REQUIREMENTS[c.secType as SecType] ?? []) {
      const v = c[field]
      const present = typeof v === 'string' ? v !== '' : typeof v === 'number' ? v !== UNSET_DOUBLE : v != null
      if (!present) errors.push(`${c.secType} requires ${field}`)
    }
  }
  if (errors.length > 0) throw new Error(`Invalid contract: ${errors.join('; ')}`)
}

export function derivePositionMath(input: {
  quantity: Decimal | string | number
  marketPrice: Decimal | string | number
  avgCost: Decimal | string | number
  multiplier: string
  side: 'long' | 'short'
}): { marketValue: string; unrealizedPnL: string } {
  const qty = Decimal.isDecimal(input.quantity) ? input.quantity : new Decimal(input.quantity || 0)
  const mark = Decimal.isDecimal(input.marketPrice) ? input.marketPrice : new Decimal(input.marketPrice || 0)
  const avg = Decimal.isDecimal(input.avgCost) ? input.avgCost : new Decimal(input.avgCost || 0)
  const multRaw = input.multiplier ? new Decimal(input.multiplier) : new Decimal(1)
  const mult = multRaw.isZero() ? new Decimal(1) : multRaw
  const sideSign = input.side === 'long' ? 1 : -1
  return {
    marketValue: qty.mul(mark).mul(mult).toString(),
    unrealizedPnL: qty.mul(mark.minus(avg)).mul(mult).mul(sideSign).toString(),
  }
}

export function buildContract(input: {
  symbol: string
  secType: SecType
  exchange: string
  currency: string
  localSymbol?: string
  lastTradeDateOrContractMonth?: string
  strike?: number
  right?: 'C' | 'P' | 'CALL' | 'PUT'
  multiplier?: string
  primaryExchange?: string
  conId?: number
  tradingClass?: string
  description?: string
}): Contract {
  const c = new Contract()
  c.symbol = input.symbol
  c.secType = input.secType
  c.exchange = input.exchange
  c.currency = input.currency
  c.localSymbol = input.localSymbol ?? input.symbol
  if (input.lastTradeDateOrContractMonth) c.lastTradeDateOrContractMonth = input.lastTradeDateOrContractMonth
  if (input.strike !== undefined) c.strike = input.strike
  if (input.right) c.right = input.right
  if (input.multiplier) c.multiplier = input.multiplier
  if (input.primaryExchange) c.primaryExchange = input.primaryExchange
  if (input.conId !== undefined) c.conId = input.conId
  if (input.tradingClass) c.tradingClass = input.tradingClass
  if (input.description) c.description = input.description
  assertContract(c)
  return c
}

export function buildPosition(input: {
  contract: Contract
  currency: string
  side: 'long' | 'short'
  quantity: Decimal
  avgCost: string
  marketPrice: string
  realizedPnL: string
  multiplier?: string
  marketValue?: string
  unrealizedPnL?: string
  avgCostSource?: 'broker' | 'wallet'
  risk?: PositionRisk
}): Position {
  const multiplier = input.multiplier ?? (input.contract.multiplier ? input.contract.multiplier : '1')
  if ((input.contract.secType === 'OPT' || input.contract.secType === 'FOP') && (multiplier === '1' || multiplier === '')) {
    throw new Error(`buildPosition: ${input.contract.secType} ${input.contract.symbol ?? '?'} has multiplier='${multiplier}'`)
  }
  let marketValue: string
  let unrealizedPnL: string
  if (input.marketValue !== undefined && input.unrealizedPnL !== undefined) {
    marketValue = input.marketValue
    unrealizedPnL = input.unrealizedPnL
  } else {
    const derived = derivePositionMath({
      quantity: input.quantity,
      marketPrice: input.marketPrice,
      avgCost: input.avgCost,
      multiplier,
      side: input.side,
    })
    marketValue = input.marketValue ?? derived.marketValue
    unrealizedPnL = input.unrealizedPnL ?? derived.unrealizedPnL
  }
  return {
    contract: input.contract,
    currency: input.currency,
    side: input.side,
    quantity: input.quantity,
    avgCost: input.avgCost,
    marketPrice: input.marketPrice,
    marketValue,
    unrealizedPnL,
    realizedPnL: input.realizedPnL,
    multiplier,
    ...(input.avgCostSource ? { avgCostSource: input.avgCostSource } : {}),
    ...(input.risk ? { risk: input.risk } : {}),
  }
}

export interface FuzzyRankInput {
  contract: Pick<Contract, 'symbol' | 'localSymbol' | 'description' | 'currency' | 'secType'>
  base?: string
  quote?: string
  name?: string
}

export function fuzzyRankContracts(
  entries: FuzzyRankInput[],
  query: string,
  options: { limit?: number } = {},
): ContractDescription[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const wbRe = new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
  const scored = entries
    .map((entry, i) => {
      const sym = (entry.contract.symbol ?? '').toLowerCase()
      const local = (entry.contract.localSymbol ?? '').toLowerCase()
      const base = (entry.base ?? '').toLowerCase()
      const quote = (entry.quote ?? '').toLowerCase()
      const name = (entry.name ?? entry.contract.description ?? '').toLowerCase()
      let s = 0
      if (sym === q || base === q || name === q) s = 100
      else if ((sym && sym.startsWith(q)) || (base && base.startsWith(q))) s = 80
      else if (name.startsWith(q) && (name.length === q.length || !/[a-z0-9]/i.test(name[q.length]!))) s = 70
      else if (name && wbRe.test(name)) s = 50
      else if (sym.includes(q) || local.includes(q) || name.includes(q)) s = 30
      else if (quote === q) s = 20
      return { entry, i, s }
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)

  return scored.slice(0, options.limit ?? 50).map((x) => {
    const desc = new ContractDescription()
    desc.contract = Object.assign(new Contract(), x.entry.contract)
    return desc
  })
}
