/**
 * Cross-language stdio NDJSON (JSON-RPC style) protocol for OpenAlice UTA Broker Plugins.
 *
 * Plugins may be authored in TypeScript/JavaScript, Python, or compiled native binaries
 * (Rust, Go, C++, etc.). Host and plugin communicate via UTF-8 newline-delimited JSON
 * on stdin/stdout (stderr is reserved for diagnostic logs):
 *
 * Request line (stdin):
 *   {"protocol":1,"id":1,"method":"getPositions","params":{"accountId":"...","config":{...}}}
 *
 * Response line (stdout):
 *   {"id":1,"ok":true,"data":[...]}
 *   {"id":1,"ok":false,"error":"Invalid API key","code":"AUTH"}
 *
 * Optional async event line from stateful socket plugins (stdout, no `id`):
 *   {"event":"connectionState","data":{"state":"dead","error":"TWS socket closed"}}
 *
 * Both resident loops (handling multiple requests over one warm process until idle TTL)
 * and simple one-shot scripts (reading one line, printing one response, and exiting 0)
 * are natively supported.
 */

import Decimal from 'decimal.js'
import {
  Contract,
  ComboLeg,
  DeltaNeutralContract,
  Order,
  OrderState,
  UNSET_DECIMAL,
  type ContractDescription,
  type ContractDetails,
  type OrderCancel,
} from '@traderalice/ibkr'
import {
  BrokerError,
  type AccountCapabilities,
  type AccountInfo,
  type Bar,
  type BarParams,
  type BrokerConnectionStateEvent,
  type BrokerErrorCode,
  type ContractExpansion,
  type ExpandContractFilters,
  type MarketClock,
  type OpenOrder,
  type PlaceOrderResult,
  type Position,
  type Quote,
  type SubAccountRef,
  type TpSlParams,
} from '@traderalice/uta-protocol'

export const BROKER_PLUGIN_PROTOCOL_VERSION = 1 as const

export const BROKER_PLUGIN_RUNTIMES = [
  'auto',
  'node',
  'bun',
  'tsx',
  'python',
  'uv',
  'binary',
] as const

export type BrokerPluginRuntimeKind = (typeof BROKER_PLUGIN_RUNTIMES)[number]

export const BROKER_PLUGIN_METHODS = [
  'describe',
  'init',
  'close',
  'getCapabilities',
  'listSubAccounts',
  'searchContracts',
  'getContractDetails',
  'expandContract',
  'refreshCatalog',
  'getAccount',
  'getPositions',
  'getOrders',
  'getOrder',
  'getOpenOrders',
  'getQuote',
  'getMarketClock',
  'getHistorical',
  'placeOrder',
  'modifyOrder',
  'cancelOrder',
  'closePosition',
  'getOptionContracts',
  'getOptionChain',
  'getOrderBook',
  'getFundingRate',
] as const

export type BrokerPluginMethod = (typeof BROKER_PLUGIN_METHODS)[number]

export const DEFAULT_PLUGIN_TIMEOUT_MS = 30_000
export const MIN_PLUGIN_TIMEOUT_MS = 1_000
export const MAX_PLUGIN_TIMEOUT_MS = 180_000
export const DEFAULT_PLUGIN_IDLE_TIMEOUT_MS = 60_000
export const MAX_PLUGIN_LINE_BYTES = 16 * 1024 * 1024
export const MAX_PLUGIN_STDERR_BYTES = 64 * 1024

export const VALID_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

export interface BrokerPluginSubtitleSegment {
  field: string
  label?: string
  falseLabel?: string
  prefix?: string
}

export interface BrokerPluginPresetManifest {
  id: string
  label: string
  description: string
  category: 'recommended' | 'crypto' | 'testing'
  hint?: string
  defaultName: string
  badge: string
  badgeColor: string
  guardCategory: 'crypto' | 'securities'
  modes?: Array<{ id: string; label: string }>
  /** JSON Schema for the account setup wizard (`useSchemaForm`). */
  schema: Record<string, unknown>
  subtitleFields: BrokerPluginSubtitleSegment[]
  writeOnlyFields?: string[]
  fingerprintFields: string[]
  /** Mode values treated as paper/demo/testnet (default: ['paper', 'demo', 'testnet']). */
  paperModes?: string[]
  /** Optional static key/value overrides merged into engine config for multi-preset plugins (e.g. ccxt exchange id). */
  engineDefaults?: Record<string, unknown>
}

export interface BrokerPluginDescribeResult {
  id: string
  displayName: string
  description?: string
  version?: string
  idleTimeoutMs?: number
  defaultAssetClass?: 'equity' | 'crypto' | 'currency' | 'commodity' | 'unknown'
  capabilities: AccountCapabilities
  presets: BrokerPluginPresetManifest[]
}

export interface BrokerPluginRequest {
  protocol: typeof BROKER_PLUGIN_PROTOCOL_VERSION
  id: number
  method: BrokerPluginMethod
  params: Record<string, unknown>
}

export type BrokerPluginResponse =
  | { id?: number; ok: true; data: unknown }
  | { id?: number; ok: false; error: string; code?: BrokerErrorCode; unsupported?: boolean }

export interface BrokerPluginPushEvent {
  event: 'connectionState'
  data: BrokerConnectionStateEvent
}

// ==================== Wire Serialization & Hydration ====================

export interface WireContract extends Record<string, unknown> {
  nativeKey?: string
  subAccountId?: string
  assetClass?: 'equity' | 'crypto' | 'currency' | 'commodity' | 'unknown'
}

export function serializeContract(contract: Contract, nativeKey?: string): WireContract {
  const plain: WireContract = {}
  for (const [k, v] of Object.entries(contract)) {
    if (v === undefined || typeof v === 'function') continue
    if (Decimal.isDecimal(v)) {
      plain[k] = v.isFinite() ? v.toString() : undefined
    } else {
      plain[k] = v
    }
  }
  const extraNative = (contract as unknown as { nativeKey?: string }).nativeKey
  if (nativeKey ?? extraNative) {
    plain.nativeKey = nativeKey ?? extraNative
  }
  return plain
}

export function hydrateContract(raw: unknown): Contract {
  const c = new Contract()
  if (!raw || typeof raw !== 'object') return c
  const obj = raw as Record<string, unknown>
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue
    if (k === 'comboLegs' && Array.isArray(v)) {
      c.comboLegs = v.map((leg) => Object.assign(new ComboLeg(), leg))
    } else if (k === 'deltaNeutralContract' && v && typeof v === 'object') {
      c.deltaNeutralContract = Object.assign(new DeltaNeutralContract(), v)
    } else {
      ;(c as unknown as Record<string, unknown>)[k] = v
    }
  }
  return c
}

export function serializeOrder(order: Partial<Order>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(order)) {
    if (v === undefined || typeof v === 'function') continue
    if (Decimal.isDecimal(v)) {
      if (v !== UNSET_DECIMAL && v.isFinite()) {
        out[k] = v.toString()
      }
    } else {
      out[k] = v
    }
  }
  return out
}

export function hydrateOrder(raw: unknown): Order {
  const o = new Order()
  if (!raw || typeof raw !== 'object') return o
  const obj = raw as Record<string, unknown>
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue
    if (k === 'totalQuantity' || k === 'filledQuantity' || k === 'cashQty') {
      if (typeof v === 'string' || typeof v === 'number') {
        try {
          const d = new Decimal(String(v))
          if (d.isFinite()) {
            ;(o as unknown as Record<string, unknown>)[k] = d
            continue
          }
        } catch {
          // ignore unparseable decimal
        }
      }
      if (Decimal.isDecimal(v)) {
        ;(o as unknown as Record<string, unknown>)[k] = v
      }
    } else {
      ;(o as unknown as Record<string, unknown>)[k] = v
    }
  }
  return o
}

export function hydrateOrderState(raw: unknown): OrderState {
  const st = new OrderState()
  if (!raw || typeof raw !== 'object') return st
  Object.assign(st, raw)
  return st
}

export function hydratePosition(raw: unknown): Position {
  if (!raw || typeof raw !== 'object') {
    throw new BrokerError('UNKNOWN', 'Plugin returned invalid position entry')
  }
  const obj = raw as Record<string, unknown>
  const qtyRaw = obj['quantity']
  const quantity = Decimal.isDecimal(qtyRaw)
    ? qtyRaw
    : new Decimal(String(qtyRaw ?? '0'))

  return {
    contract: hydrateContract(obj['contract']),
    currency: String(obj['currency'] ?? 'USD'),
    side: obj['side'] === 'short' ? 'short' : 'long',
    quantity,
    avgCost: String(obj['avgCost'] ?? '0'),
    marketPrice: String(obj['marketPrice'] ?? '0'),
    marketValue: String(obj['marketValue'] ?? '0'),
    unrealizedPnL: String(obj['unrealizedPnL'] ?? '0'),
    realizedPnL: String(obj['realizedPnL'] ?? '0'),
    multiplier: String(obj['multiplier'] ?? '1'),
    ...(obj['avgCostSource'] === 'wallet' || obj['avgCostSource'] === 'broker'
      ? { avgCostSource: obj['avgCostSource'] }
      : {}),
    ...(obj['risk'] && typeof obj['risk'] === 'object'
      ? { risk: obj['risk'] as Position['risk'] }
      : {}),
  }
}

export function hydrateOpenOrder(raw: unknown): OpenOrder {
  if (!raw || typeof raw !== 'object') {
    throw new BrokerError('UNKNOWN', 'Plugin returned invalid open order entry')
  }
  const obj = raw as Record<string, unknown>
  return {
    contract: hydrateContract(obj['contract']),
    order: hydrateOrder(obj['order']),
    orderState: hydrateOrderState(obj['orderState']),
    ...(typeof obj['orderId'] === 'string' ? { orderId: obj['orderId'] } : {}),
    ...(typeof obj['avgFillPrice'] === 'string' ? { avgFillPrice: obj['avgFillPrice'] } : {}),
    ...(obj['tpsl'] && typeof obj['tpsl'] === 'object' ? { tpsl: obj['tpsl'] as TpSlParams } : {}),
  }
}

export function hydrateQuote(raw: unknown): Quote {
  if (!raw || typeof raw !== 'object') {
    throw new BrokerError('UNKNOWN', 'Plugin returned invalid quote')
  }
  const obj = raw as Record<string, unknown>
  return {
    contract: hydrateContract(obj['contract']),
    last: String(obj['last'] ?? '0'),
    bid: String(obj['bid'] ?? '0'),
    ask: String(obj['ask'] ?? '0'),
    volume: String(obj['volume'] ?? '0'),
    ...(obj['high'] != null ? { high: String(obj['high']) } : {}),
    ...(obj['low'] != null ? { low: String(obj['low']) } : {}),
    timestamp: obj['timestamp'] ? new Date(obj['timestamp'] as string | number) : new Date(),
  }
}

export function hydrateMarketClock(raw: unknown): MarketClock {
  if (!raw || typeof raw !== 'object') {
    return { isOpen: true }
  }
  const obj = raw as Record<string, unknown>
  return {
    isOpen: Boolean(obj['isOpen']),
    ...(obj['nextOpen'] ? { nextOpen: new Date(obj['nextOpen'] as string | number) } : {}),
    ...(obj['nextClose'] ? { nextClose: new Date(obj['nextClose'] as string | number) } : {}),
    ...(obj['timestamp'] ? { timestamp: new Date(obj['timestamp'] as string | number) } : {}),
  }
}

export function hydrateBar(raw: unknown): Bar {
  if (!raw || typeof raw !== 'object') {
    throw new BrokerError('UNKNOWN', 'Plugin returned invalid bar')
  }
  const obj = raw as Record<string, unknown>
  return {
    timestamp: new Date(obj['timestamp'] as string | number),
    open: String(obj['open'] ?? '0'),
    high: String(obj['high'] ?? '0'),
    low: String(obj['low'] ?? '0'),
    close: String(obj['close'] ?? '0'),
    volume: String(obj['volume'] ?? '0'),
  }
}

export function serializeBarParams(params: BarParams): Record<string, unknown> {
  return {
    interval: params.interval,
    ...(params.start ? { start: params.start.toISOString() } : {}),
    ...(params.end ? { end: params.end.toISOString() } : {}),
    ...(params.limit !== undefined ? { limit: params.limit } : {}),
    ...(params.whatToShow ? { whatToShow: params.whatToShow } : {}),
  }
}

export function hydrateContractDescription(raw: unknown): ContractDescription {
  if (!raw || typeof raw !== 'object') {
    return { contract: new Contract(), derivativeSecTypes: [] }
  }
  const obj = raw as Record<string, unknown>
  return {
    contract: hydrateContract(obj['contract']),
    derivativeSecTypes: Array.isArray(obj['derivativeSecTypes'])
      ? obj['derivativeSecTypes'].map(String)
      : [],
  }
}

export function hydrateContractDetails(raw: unknown): ContractDetails | null {
  if (raw == null) return null
  if (typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  return {
    ...(obj as unknown as ContractDetails),
    contract: hydrateContract(obj['contract']),
  }
}

export function hydrateContractExpansion(raw: unknown): ContractExpansion {
  if (!raw || typeof raw !== 'object') {
    return { kind: 'contracts', contracts: [], total: 0 }
  }
  const obj = raw as Record<string, unknown>
  return {
    kind: obj['kind'] === 'optionGrid' ? 'optionGrid' : 'contracts',
    ...(Array.isArray(obj['contracts'])
      ? { contracts: obj['contracts'].map(hydrateContract) }
      : {}),
    ...(typeof obj['total'] === 'number' ? { total: obj['total'] } : {}),
    ...(Array.isArray(obj['grid']) ? { grid: obj['grid'] as ContractExpansion['grid'] } : {}),
    ...(typeof obj['hint'] === 'string' ? { hint: obj['hint'] } : {}),
  }
}

export function hydrateAccountInfo(raw: unknown): AccountInfo {
  if (!raw || typeof raw !== 'object') {
    throw new BrokerError('UNKNOWN', 'Plugin returned invalid AccountInfo')
  }
  const obj = raw as Record<string, unknown>
  return {
    baseCurrency: String(obj['baseCurrency'] ?? 'USD'),
    netLiquidation: String(obj['netLiquidation'] ?? '0'),
    totalCashValue: String(obj['totalCashValue'] ?? '0'),
    unrealizedPnL: String(obj['unrealizedPnL'] ?? '0'),
    ...(obj['realizedPnL'] != null ? { realizedPnL: String(obj['realizedPnL']) } : {}),
    ...(obj['buyingPower'] != null ? { buyingPower: String(obj['buyingPower']) } : {}),
    ...(obj['initMarginReq'] != null ? { initMarginReq: String(obj['initMarginReq']) } : {}),
    ...(obj['maintMarginReq'] != null ? { maintMarginReq: String(obj['maintMarginReq']) } : {}),
    ...(typeof obj['dayTradesRemaining'] === 'number'
      ? { dayTradesRemaining: obj['dayTradesRemaining'] }
      : {}),
  }
}

export type {
  AccountCapabilities,
  AccountInfo,
  Bar,
  BarParams,
  BrokerConnectionStateEvent,
  BrokerErrorCode,
  ContractDescription,
  ContractDetails,
  ContractExpansion,
  ExpandContractFilters,
  MarketClock,
  OpenOrder,
  OrderCancel,
  PlaceOrderResult,
  Position,
  Quote,
  SubAccountRef,
  TpSlParams,
}
