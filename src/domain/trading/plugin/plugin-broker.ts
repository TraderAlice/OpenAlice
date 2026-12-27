/**
 * PluginBroker — IBroker adapter backed by an on-demand, auto-reaping
 * cross-language stdio NDJSON subprocess (`BrokerPluginSessionPool`).
 *
 * Bridges synchronous `IBroker` contract-identity methods (`getNativeKey`,
 * `resolveNativeKey`, `getCapabilities`, `subAccountForContract`, `assetClassFor`)
 * cleanly with stateless/ephemeral subprocess requests.
 */

import type Decimal from 'decimal.js'
import {
  Contract,
  type ContractDescription,
  type ContractDetails,
  type Order,
  type OrderCancel,
} from '@traderalice/ibkr'
import {
  BrokerError,
  type AccountCapabilities,
  type AccountInfo,
  type Bar,
  type BarParams,
  type BrokerConnectionStateEvent,
  type BrokerResearch,
  type ContractExpansion,
  type ExpandContractFilters,
  type IBroker,
  type MarketClock,
  type OpenOrder,
  type OptionResearchFilters,
  type PlaceOrderResult,
  type Position,
  type Quote,
  type SubAccountRef,
  type TpSlParams,
} from '@traderalice/uta-protocol'
import type { FxService } from '../fx-service.js'
import {
  hydrateAccountInfo,
  hydrateBar,
  hydrateContractDescription,
  hydrateContractDetails,
  hydrateContractExpansion,
  hydrateMarketClock,
  hydrateOpenOrder,
  hydratePosition,
  hydrateQuote,
  serializeBarParams,
  serializeContract,
  serializeOrder,
  type BrokerPluginMethod,
  type BrokerPluginRuntimeKind,
  type WireContract,
} from './plugin-protocol.js'
import type { BrokerPluginSessionPool } from './plugin-runner.js'

export interface PluginBrokerOptions {
  id: string
  label: string
  pluginId: string
  presetId: string
  pluginDir: string
  entry: string
  cacheDir: string
  runtime?: BrokerPluginRuntimeKind
  timeoutMs?: number
  idleTimeoutMs?: number
  capabilities: AccountCapabilities
  defaultAssetClass?: 'equity' | 'crypto' | 'currency' | 'commodity' | 'unknown'
  brokerConfig: Record<string, unknown>
  keyless: boolean
  pool: BrokerPluginSessionPool
  extraEnv?: Record<string, string>
  /** Optional lazy check/ensure before spawning (e.g. verifying local dependencies are installed). */
  beforeInvoke?: () => Promise<{ pluginDir: string; entry: string }>
}

export class PluginBroker implements IBroker, BrokerResearch {
  readonly id: string
  readonly label: string
  readonly brokerEngine: string
  readonly keyless: boolean

  private capabilities: AccountCapabilities
  private readonly defaultAssetClass?: 'equity' | 'crypto' | 'currency' | 'commodity' | 'unknown'
  private connectionListener: ((event: BrokerConnectionStateEvent) => void) | null = null
  private fxService?: FxService
  private readonly seenContracts = new Map<string, Contract>()
  private activePluginDir: string
  private activeEntry: string

  constructor(private readonly opts: PluginBrokerOptions) {
    this.id = opts.id
    this.label = opts.label
    this.brokerEngine = opts.pluginId
    this.keyless = opts.keyless
    this.capabilities = opts.capabilities
    this.defaultAssetClass = opts.defaultAssetClass
    this.activePluginDir = opts.pluginDir
    this.activeEntry = opts.entry
  }

  setFxService(fx: FxService): void {
    this.fxService = fx
  }

  setConnectionStateListener(listener: ((event: BrokerConnectionStateEvent) => void) | null): void {
    this.connectionListener = listener
  }

  private get sessionKey(): string {
    return `${this.opts.pluginId}:${this.id}`
  }

  private async invoke<T = unknown>(
    method: BrokerPluginMethod,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    if (this.opts.beforeInvoke) {
      const resolved = await this.opts.beforeInvoke()
      this.activePluginDir = resolved.pluginDir
      this.activeEntry = resolved.entry
    }
    const session = this.opts.pool.getOrCreateSession({
      sessionKey: this.sessionKey,
      pluginDir: this.activePluginDir,
      entry: this.activeEntry,
      cacheDir: this.opts.cacheDir,
      runtime: this.opts.runtime,
      idleTimeoutMs: this.opts.idleTimeoutMs,
      defaultTimeoutMs: this.opts.timeoutMs,
      extraEnv: this.opts.extraEnv,
      initParams: {
        accountId: this.id,
        label: this.label,
        presetId: this.opts.presetId,
        keyless: this.opts.keyless,
        config: this.opts.brokerConfig,
      },
      onConnectionState: (evt) => this.connectionListener?.(evt),
    })
    return session.enqueue<T>(method, params, timeoutMs)
  }

  private rememberContract(contract: Contract): Contract {
    const key = this.getNativeKey(contract)
    if (key) {
      ;(contract as unknown as WireContract).nativeKey = key
      this.seenContracts.set(key, contract)
    }
    return contract
  }

  // ==================== Lifecycle ====================

  async init(): Promise<void> {
    const res = await this.invoke<{ capabilities?: AccountCapabilities } | undefined>('init')
    if (res && typeof res === 'object' && res.capabilities) {
      this.capabilities = res.capabilities
    }
  }

  async close(): Promise<void> {
    await this.opts.pool.dropSession(this.sessionKey)
  }

  // ==================== Capabilities & Identity ====================

  getCapabilities(): AccountCapabilities {
    return this.capabilities
  }

  getNativeKey(contract: Contract): string {
    const explicit = (contract as unknown as WireContract).nativeKey
    if (typeof explicit === 'string' && explicit.length > 0) return explicit

    if (this.brokerEngine === 'ibkr' && typeof contract.conId === 'number' && contract.conId > 0) {
      return String(contract.conId)
    }
    if (contract.localSymbol && contract.localSymbol.length > 0) {
      return contract.localSymbol
    }
    if (contract.symbol && contract.symbol.length > 0) {
      return contract.symbol
    }
    if (typeof contract.conId === 'number' && contract.conId > 0) {
      return String(contract.conId)
    }
    return ''
  }

  resolveNativeKey(nativeKey: string): Contract {
    const cached = this.seenContracts.get(nativeKey)
    if (cached) {
      const copy = Object.assign(new Contract(), cached)
      ;(copy as unknown as WireContract).nativeKey = nativeKey
      return copy
    }

    const c = new Contract()
    ;(c as unknown as WireContract).nativeKey = nativeKey

    if (this.brokerEngine === 'ibkr') {
      const asInt = Number(nativeKey)
      if (Number.isInteger(asInt) && asInt > 0 && String(asInt) === nativeKey.trim()) {
        c.conId = asInt
        return c
      }
      if (nativeKey.startsWith('HUB:')) {
        throw new BrokerError(
          'CONFIG',
          `"${nativeKey}" is a directory hub, not a tradeable contract — call expandContract first.`,
        )
      }
    }

    if (this.brokerEngine === 'ccxt') {
      c.localSymbol = nativeKey
      const baseQuote = nativeKey.split(':')[0] ?? nativeKey
      const [base, quote] = baseQuote.split('/')
      c.symbol = base || nativeKey
      if (quote) c.currency = quote
      c.secType = nativeKey.includes(':') ? 'FUT' : 'CRYPTO'
      return c
    }

    if (this.brokerEngine === 'longbridge') {
      const dot = nativeKey.lastIndexOf('.')
      if (dot > 0) {
        const code = nativeKey.slice(0, dot)
        const mkt = nativeKey.slice(dot + 1).toUpperCase()
        c.localSymbol = `${code}.${mkt}`
        c.symbol = code
        c.exchange = mkt
        c.secType = 'STK'
        c.currency = mkt === 'HK' ? 'HKD' : mkt === 'SH' || mkt === 'SZ' ? 'CNY' : mkt === 'SG' ? 'SGD' : 'USD'
        return c
      }
    }

    // Default / Alpaca / LeverUp / custom plugins:
    c.localSymbol = nativeKey
    if (nativeKey.includes('/')) {
      const [base, quote] = nativeKey.split('/')
      c.symbol = base || nativeKey
      c.currency = quote || 'USD'
      c.secType = 'CRYPTO'
    } else if (/^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(nativeKey)) {
      // OCC option symbol (e.g. AAPL250117C00200000)
      const match = /^([A-Z]{1,6})(\d{6})([CP])(\d{8})$/.exec(nativeKey)!
      c.symbol = match[1]!
      c.lastTradeDateOrContractMonth = `20${match[2]!}`
      c.right = match[3]!
      c.strike = Number(match[4]!) / 1000
      c.secType = 'OPT'
      c.currency = 'USD'
      c.multiplier = '100'
    } else {
      c.symbol = nativeKey
      c.secType = this.defaultAssetClass === 'crypto' ? 'CRYPTO' : 'STK'
      c.currency = 'USD'
    }
    return c
  }

  assetClassFor(contract: Contract): 'equity' | 'crypto' | 'currency' | 'commodity' | 'unknown' {
    const wireAc = (contract as unknown as WireContract).assetClass
    if (wireAc) return wireAc
    if (this.defaultAssetClass) return this.defaultAssetClass
    const st = (contract.secType || '').toUpperCase()
    if (st === 'CRYPTO' || st === 'CRYPTO_PERP') return 'crypto'
    if (st === 'CASH') return 'currency'
    if (st === 'CMDTY') return 'commodity'
    if (st === 'STK' || st === 'OPT' || st === 'WAR' || st === 'IOPT' || st === 'BOND' || st === 'IND') return 'equity'
    return 'unknown'
  }

  subAccountForContract(contract: Contract): string | undefined {
    const explicit = (contract as unknown as WireContract).subAccountId
    if (explicit) return explicit
    if (this.brokerEngine === 'ccxt') {
      const sym = contract.localSymbol || this.getNativeKey(contract)
      if (sym.includes(':') || contract.secType === 'FUT') return 'derivatives'
      if (sym.includes('/') || contract.secType === 'CRYPTO') return 'spot'
    }
    return undefined
  }

  // ==================== Sub-accounts ====================

  async listSubAccounts(): Promise<SubAccountRef[]> {
    const res = await this.invoke<SubAccountRef[] | null | undefined>('listSubAccounts')
    if (!Array.isArray(res) || res.length === 0) {
      return [{ id: 'default', label: 'Default', kind: 'unified' }]
    }
    return res
  }

  // ==================== Contract Search & Expansion ====================

  async searchContracts(pattern: string): Promise<ContractDescription[]> {
    const raw = await this.invoke<unknown[]>('searchContracts', { pattern })
    if (!Array.isArray(raw)) return []
    return raw.map((item) => {
      const desc = hydrateContractDescription(item)
      this.rememberContract(desc.contract)
      return desc
    })
  }

  async getContractDetails(query: Contract): Promise<ContractDetails | null> {
    const raw = await this.invoke<unknown>('getContractDetails', {
      query: serializeContract(query, this.getNativeKey(query)),
    })
    const details = hydrateContractDetails(raw)
    if (details) this.rememberContract(details.contract)
    return details
  }

  async expandContract(nativeKey: string, filters?: ExpandContractFilters): Promise<ContractExpansion> {
    const raw = await this.invoke<unknown>('expandContract', {
      nativeKey,
      ...(filters ? { filters } : {}),
    })
    const expansion = hydrateContractExpansion(raw)
    if (expansion.contracts) {
      for (const c of expansion.contracts) this.rememberContract(c)
    }
    return expansion
  }

  async refreshCatalog(): Promise<void> {
    await this.invoke('refreshCatalog')
  }

  // ==================== Queries ====================

  async getAccount(subAccountId?: string): Promise<AccountInfo> {
    if (this.keyless) {
      return {
        baseCurrency: 'USD',
        netLiquidation: '0',
        totalCashValue: '0',
        unrealizedPnL: '0',
      }
    }
    let usdRates: Record<string, string> | undefined
    if (this.fxService && this.brokerEngine === 'longbridge') {
      usdRates = { USD: '1' }
      await Promise.all(
        ['HKD', 'CNY', 'SGD', 'EUR'].map(async (ccy) => {
          try {
            const r = await this.fxService!.convertToUsd('1', ccy)
            usdRates![ccy] = r.usd
          } catch {
            // best effort
          }
        }),
      )
    }
    const raw = await this.invoke<unknown>('getAccount', {
      ...(subAccountId ? { subAccountId } : {}),
      ...(usdRates ? { usdRates } : {}),
    })
    return hydrateAccountInfo(raw)
  }

  async getPositions(subAccountId?: string): Promise<Position[]> {
    if (this.keyless) return []
    const raw = await this.invoke<unknown[]>('getPositions', {
      ...(subAccountId ? { subAccountId } : {}),
    })
    if (!Array.isArray(raw)) return []
    return raw.map((item) => {
      const pos = hydratePosition(item)
      this.rememberContract(pos.contract)
      return pos
    })
  }

  async getOrders(orderIds: string[]): Promise<OpenOrder[]> {
    if (this.keyless) return []
    const raw = await this.invoke<unknown[]>('getOrders', { orderIds })
    if (!Array.isArray(raw)) return []
    return raw.map((item) => {
      const ord = hydrateOpenOrder(item)
      this.rememberContract(ord.contract)
      return ord
    })
  }

  async getOrder(orderId: string, symbolHint?: string): Promise<OpenOrder | null> {
    if (this.keyless) return null
    const raw = await this.invoke<unknown>('getOrder', {
      orderId,
      ...(symbolHint ? { symbolHint } : {}),
    })
    if (!raw) return null
    const ord = hydrateOpenOrder(raw)
    this.rememberContract(ord.contract)
    return ord
  }

  async getOpenOrders(): Promise<OpenOrder[]> {
    if (this.keyless) return []
    const raw = await this.invoke<unknown[]>('getOpenOrders')
    if (!Array.isArray(raw)) return []
    return raw.map((item) => {
      const ord = hydrateOpenOrder(item)
      this.rememberContract(ord.contract)
      return ord
    })
  }

  async getQuote(contract: Contract): Promise<Quote> {
    const raw = await this.invoke<unknown>('getQuote', {
      contract: serializeContract(contract, this.getNativeKey(contract)),
    })
    const quote = hydrateQuote(raw)
    this.rememberContract(quote.contract)
    return quote
  }

  async getMarketClock(): Promise<MarketClock> {
    const raw = await this.invoke<unknown>('getMarketClock')
    return hydrateMarketClock(raw)
  }

  async getHistorical(contract: Contract, params: BarParams): Promise<Bar[]> {
    if (!this.capabilities.historicalBars?.supported) {
      throw new BrokerError('CONFIG', `Historical bars are not supported by broker plugin "${this.brokerEngine}".`)
    }
    const raw = await this.invoke<unknown[]>('getHistorical', {
      contract: serializeContract(contract, this.getNativeKey(contract)),
      params: serializeBarParams(params),
    })
    if (!Array.isArray(raw)) return []
    return raw.map(hydrateBar)
  }

  // ==================== Trading Writes ====================

  async placeOrder(contract: Contract, order: Order, tpsl?: TpSlParams): Promise<PlaceOrderResult> {
    const res = await this.invoke<PlaceOrderResult>('placeOrder', {
      contract: serializeContract(contract, this.getNativeKey(contract)),
      order: serializeOrder(order),
      ...(tpsl ? { tpsl } : {}),
    })
    return res
  }

  async modifyOrder(orderId: string, changes: Partial<Order>): Promise<PlaceOrderResult> {
    return this.invoke<PlaceOrderResult>('modifyOrder', {
      orderId,
      changes: serializeOrder(changes),
    })
  }

  async cancelOrder(orderId: string, orderCancel?: OrderCancel): Promise<PlaceOrderResult> {
    return this.invoke<PlaceOrderResult>('cancelOrder', {
      orderId,
      ...(orderCancel ? { orderCancel } : {}),
    })
  }

  async closePosition(contract: Contract, quantity?: Decimal): Promise<PlaceOrderResult> {
    return this.invoke<PlaceOrderResult>('closePosition', {
      contract: serializeContract(contract, this.getNativeKey(contract)),
      ...(quantity !== undefined ? { quantity: quantity.toString() } : {}),
    })
  }

  // ==================== Optional Research / Depth Hooks ====================

  async getOptionContracts(underlying: string, filters: OptionResearchFilters): Promise<Record<string, unknown>> {
    return this.invoke<Record<string, unknown>>('getOptionContracts', { underlying, filters })
  }

  async getOptionChain(underlying: string, filters: OptionResearchFilters): Promise<Record<string, unknown>> {
    return this.invoke<Record<string, unknown>>('getOptionChain', { underlying, filters })
  }

  async getOrderBook(contract: Contract, limit = 20): Promise<unknown> {
    return this.invoke<unknown>('getOrderBook', {
      contract: serializeContract(contract, this.getNativeKey(contract)),
      limit,
    })
  }

  async getFundingRate(contract: Contract): Promise<Record<string, unknown>> {
    return this.invoke<Record<string, unknown>>('getFundingRate', {
      contract: serializeContract(contract, this.getNativeKey(contract)),
    })
  }
}
