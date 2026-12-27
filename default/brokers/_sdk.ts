/**
 * Zero-dependency SDK for OpenAlice UTA Broker Plugins (`default/brokers/*`).
 *
 * Speaks the newline-delimited JSON-RPC protocol over `process.stdin` / `process.stdout`.
 * Uses ONLY Node/Bun built-in modules (`node:readline`, `node:fs`, `node:path`) so
 * standalone `.ts` / `.mjs` plugins require zero external npm installations.
 */

import { createInterface } from 'node:readline'

export type BrokerErrorCode =
  | 'CONFIG'
  | 'AUTH'
  | 'NETWORK'
  | 'EXCHANGE'
  | 'MARKET_CLOSED'
  | 'CONNECTING'
  | 'UNKNOWN'

export class PluginBrokerError extends Error {
  readonly code: BrokerErrorCode
  readonly permanent: boolean

  constructor(code: BrokerErrorCode, message: string) {
    super(message)
    this.name = 'BrokerError'
    this.code = code
    this.permanent = code === 'CONFIG' || code === 'AUTH'
  }
}

export function classifyErrorCode(err: unknown): { code: BrokerErrorCode; message: string } {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code
    const msg = err instanceof Error ? err.message : String((err as { message?: unknown }).message ?? err)
    if (
      typeof code === 'string' &&
      ['CONFIG', 'AUTH', 'NETWORK', 'EXCHANGE', 'MARKET_CLOSED', 'CONNECTING', 'UNKNOWN'].includes(code)
    ) {
      return { code: code as BrokerErrorCode, message: msg }
    }
  }
  const msg = err instanceof Error ? err.message : String(err)
  const m = msg.toLowerCase()
  if (/market.?closed|not.?open|trading.?halt|outside.?trading.?hours/i.test(m)) {
    return { code: 'MARKET_CLOSED', message: msg }
  }
  if (/timeout|timed out|etimedout|econnrefused|econnreset|socket hang up|enotfound|fetch failed|unable to connect|429|rate.?limit|502|503|504/i.test(m)) {
    return { code: 'NETWORK', message: msg }
  }
  if (/401|unauthorized|invalid.?key|invalid.?signature|authentication/i.test(m)) {
    return { code: 'AUTH', message: msg }
  }
  if (/403|forbidden|insufficient|not.?enough|margin/i.test(m)) {
    return { code: 'EXCHANGE', message: msg }
  }
  return { code: 'UNKNOWN', message: msg }
}

// ==================== Exact Fixed-Point Decimal String Helpers (Zero-Dep) ====================

const SCALE_DIGITS = 18
const SCALE_FACTOR = 10n ** BigInt(SCALE_DIGITS)

export function parseScaledBigInt(val: string | number): bigint {
  const s = String(val).trim()
  if (!s || s === 'NaN' || s === 'Infinity' || s === '-Infinity') {
    throw new Error(`Invalid decimal string: "${val}"`)
  }
  // Handle scientific notation if encountered (e.g. 1e-7)
  if (/e/i.test(s)) {
    const num = Number(s)
    if (!Number.isFinite(num)) throw new Error(`Invalid decimal number: "${val}"`)
    return parseScaledBigInt(num.toFixed(SCALE_DIGITS))
  }
  const neg = s.startsWith('-')
  const clean = s.replace(/^[+-]/, '')
  const [intPart = '0', fracPart = ''] = clean.split('.')
  const paddedFrac = (fracPart + '0'.repeat(SCALE_DIGITS)).slice(0, SCALE_DIGITS)
  const raw = BigInt(intPart || '0') * SCALE_FACTOR + BigInt(paddedFrac || '0')
  return neg ? -raw : raw
}

export function formatScaledBigInt(v: bigint): string {
  if (v === 0n) return '0'
  const neg = v < 0n
  const abs = neg ? -v : v
  const intPart = abs / SCALE_FACTOR
  const fracPart = (abs % SCALE_FACTOR).toString().padStart(SCALE_DIGITS, '0').replace(/0+$/, '')
  const body = fracPart ? `${intPart.toString()}.${fracPart}` : intPart.toString()
  return neg ? `-${body}` : body
}

export function normalizeDecimal(val: string | number): string {
  return formatScaledBigInt(parseScaledBigInt(val))
}

export function decimalAbs(val: string | number): string {
  const b = parseScaledBigInt(val)
  return formatScaledBigInt(b < 0n ? -b : b)
}

export function decimalAdd(a: string | number, b: string | number): string {
  return formatScaledBigInt(parseScaledBigInt(a) + parseScaledBigInt(b))
}

export function decimalCompare(a: string | number, b: string | number): -1 | 0 | 1 {
  const ba = parseScaledBigInt(a)
  const bb = parseScaledBigInt(b)
  return ba < bb ? -1 : ba > bb ? 1 : 0
}

export function isPositiveWholeNumber(val: string | number | undefined | null): boolean {
  if (val === undefined || val === null) return false
  const b = parseScaledBigInt(val)
  return b > 0n && b % SCALE_FACTOR === 0n
}

// ==================== Fuzzy Contract Ranking (Zero-Dep) ====================

export function fuzzyRankItems<T>(
  items: Array<{ item: T; symbol: string; localSymbol?: string; name?: string }>,
  pattern: string,
  limit = 25,
): T[] {
  const q = pattern.trim().toUpperCase()
  if (!q) return []
  const scored: Array<{ item: T; score: number; len: number }> = []
  for (const entry of items) {
    const sym = (entry.symbol || '').toUpperCase()
    const loc = (entry.localSymbol || '').toUpperCase()
    const name = (entry.name || '').toUpperCase()
    let score = 0
    if (sym === q || loc === q) score = 100
    else if (sym.startsWith(q) || loc.startsWith(q)) score = 80
    else if (sym.includes(q) || loc.includes(q)) score = 60
    else if (name.startsWith(q)) score = 50
    else if (name.includes(q)) score = 30
    if (score > 0) {
      scored.push({ item: entry.item, score, len: sym.length || loc.length })
    }
  }
  scored.sort((a, b) => b.score - a.score || a.len - b.len)
  return scored.slice(0, limit).map((s) => s.item)
}

// ==================== Wire JSON Sanitizer ====================

function sanitizeForWire(val: unknown): unknown {
  if (val === null || val === undefined) return val
  if (val instanceof Date) return val.toISOString()
  if (typeof val === 'bigint') return val.toString()
  if (Array.isArray(val)) return val.map(sanitizeForWire)
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    // Decimal.js instances have `s`, `e`, `d` and `toFixed`/`toString`
    if (
      typeof (obj as { toString?: unknown }).toString === 'function' &&
      typeof (obj as { isFinite?: unknown }).isFinite === 'function' &&
      Array.isArray((obj as { d?: unknown }).d)
    ) {
      const finite = (obj as { isFinite: () => boolean }).isFinite()
      return finite ? (obj as { toString: () => string }).toString() : undefined
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || typeof v === 'function') continue
      const sv = sanitizeForWire(v)
      if (sv !== undefined) out[k] = sv
    }
    return out
  }
  return val
}

export function emitPluginEvent(event: string, data: unknown): void {
  process.stdout.write(JSON.stringify({ event, data: sanitizeForWire(data) }) + '\n')
}

export type PluginMethodHandlers = Record<
  string,
  (params: Record<string, unknown>) => unknown | Promise<unknown>
>

/**
 * Start the stdio NDJSON request loop.
 */
export function serveBrokerPlugin(handlers: PluginMethodHandlers): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

  rl.on('line', async (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let req: { id?: number; method?: string; params?: Record<string, unknown> }
    try {
      req = JSON.parse(trimmed)
    } catch {
      process.stdout.write(JSON.stringify({ ok: false, error: 'Invalid JSON request line', code: 'CONFIG' }) + '\n')
      return
    }

    const id = req.id
    const method = req.method ?? ''
    const params = req.params ?? {}
    const handler = handlers[method]

    if (!handler) {
      process.stdout.write(
        JSON.stringify({
          ...(id !== undefined ? { id } : {}),
          ok: false,
          error: `Unsupported plugin method "${method}"`,
          code: 'CONFIG',
          unsupported: true,
        }) + '\n',
      )
      return
    }

    try {
      const data = await handler(params)
      process.stdout.write(
        JSON.stringify({
          ...(id !== undefined ? { id } : {}),
          ok: true,
          data: sanitizeForWire(data),
        }) + '\n',
      )
      if (method === 'close') {
        rl.close()
        process.exit(0)
      }
    } catch (err) {
      const { code, message } = classifyErrorCode(err)
      process.stdout.write(
        JSON.stringify({
          ...(id !== undefined ? { id } : {}),
          ok: false,
          error: message,
          code,
        }) + '\n',
      )
    }
  })

  rl.on('close', () => {
    if (typeof handlers['close'] === 'function') {
      Promise.resolve(handlers['close']({})).finally(() => process.exit(0))
    } else {
      process.exit(0)
    }
  })
}

// ==================== Legacy IBroker Class Adapter ====================

export interface LegacyBrokerLike {
  init(): Promise<void>
  close(): Promise<void>
  getCapabilities(): unknown
  getNativeKey(contract: Record<string, unknown>): string
  resolveNativeKey(nativeKey: string): Record<string, unknown>
  setConnectionStateListener?(cb: ((evt: unknown) => void) | null): void
  listSubAccounts?(): Promise<unknown[]>
  subAccountForContract?(contract: Record<string, unknown>): string | undefined
  assetClassFor?(contract: Record<string, unknown>): string
  searchContracts(pattern: string): Promise<Array<{ contract: Record<string, unknown>; derivativeSecTypes?: string[] }>>
  getContractDetails(query: Record<string, unknown>): Promise<{ contract: Record<string, unknown> } | null>
  expandContract?(nativeKey: string, filters?: Record<string, unknown>): Promise<{ kind: string; contracts?: Array<Record<string, unknown>>; total?: number; grid?: unknown; hint?: string }>
  refreshCatalog?(): Promise<void>
  getAccount(subAccountId?: string): Promise<unknown>
  getPositions(subAccountId?: string): Promise<Array<{ contract: Record<string, unknown> } & Record<string, unknown>>>
  getOrders(orderIds: string[]): Promise<Array<{ contract: Record<string, unknown> } & Record<string, unknown>>>
  getOrder(orderId: string, symbolHint?: string): Promise<({ contract: Record<string, unknown> } & Record<string, unknown>) | null>
  getOpenOrders?(): Promise<Array<{ contract: Record<string, unknown> } & Record<string, unknown>>>
  getQuote(contract: Record<string, unknown>): Promise<{ contract: Record<string, unknown> } & Record<string, unknown>>
  getMarketClock(): Promise<unknown>
  getHistorical?(contract: Record<string, unknown>, params: Record<string, unknown>): Promise<unknown[]>
  placeOrder(contract: Record<string, unknown>, order: Record<string, unknown>, tpsl?: unknown): Promise<unknown>
  modifyOrder(orderId: string, changes: Record<string, unknown>): Promise<unknown>
  cancelOrder(orderId: string, orderCancel?: unknown): Promise<unknown>
  closePosition(contract: Record<string, unknown>, quantity?: unknown): Promise<unknown>
  getOptionContracts?(underlying: string, filters: unknown): Promise<unknown>
  getOptionChain?(underlying: string, filters: unknown): Promise<unknown>
  getOrderBook?(contract: Record<string, unknown>, limit?: number): Promise<unknown>
  getFundingRate?(contract: Record<string, unknown>): Promise<unknown>
}

export function serveWrappedBrokerClass(opts: {
  describe: () => unknown | Promise<unknown>
  createInstance: (initParams: {
    accountId: string
    label: string
    presetId?: string
    keyless?: boolean
    config: Record<string, unknown>
  }) => Promise<{
    broker: LegacyBrokerLike
    hydrateOrder?: (raw: Record<string, unknown>) => Record<string, unknown>
    hydrateQuantity?: (raw: string) => unknown
    setUsdRates?: (rates: Record<string, string>) => void
  }>
}): void {
  let active: Awaited<ReturnType<typeof opts.createInstance>> | null = null

  const stampContract = (broker: LegacyBrokerLike, c: Record<string, unknown> | undefined | null) => {
    if (!c || typeof c !== 'object') return c
    try {
      const nk = broker.getNativeKey(c)
      if (nk) c['nativeKey'] = nk
      const sub = broker.subAccountForContract?.(c)
      if (sub) c['subAccountId'] = sub
      const ac = broker.assetClassFor?.(c)
      if (ac) c['assetClass'] = ac
    } catch {
      // ignore best-effort metadata enrichment
    }
    return c
  }

  const resolveInputContract = (broker: LegacyBrokerLike, raw: unknown): Record<string, unknown> => {
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (typeof obj['nativeKey'] === 'string' && obj['nativeKey']) {
      try {
        const resolved = broker.resolveNativeKey(obj['nativeKey'])
        // Preserve explicitly supplied fields while using resolved defaults
        return Object.assign(resolved, Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== '' && v !== 0)))
      } catch {
        return obj
      }
    }
    return obj
  }

  const isKeylessParams = (params: Record<string, unknown>): boolean => {
    const ctx = (params['_context'] ?? params) as { keyless?: unknown; config?: Record<string, unknown> }
    return ctx.keyless === true || ctx.config?.['keyless'] === true
  }

  const ensureActive = async (params: Record<string, unknown>) => {
    if (active) return active
    const ctx = (params['_context'] ?? params) as {
      accountId?: string
      label?: string
      presetId?: string
      keyless?: boolean
      config?: Record<string, unknown>
    }
    active = await opts.createInstance({
      accountId: ctx.accountId ?? 'default',
      label: ctx.label ?? ctx.accountId ?? 'default',
      presetId: ctx.presetId,
      keyless: Boolean(ctx.keyless),
      config: ctx.config ?? {},
    })
    active.broker.setConnectionStateListener?.((evt) => emitPluginEvent('connectionState', evt))
    await active.broker.init()
    return active
  }

  serveBrokerPlugin({
    describe: async () => opts.describe(),

    init: async (params) => {
      if (active) {
        await active.broker.close().catch(() => {})
        active = null
      }
      const inst = await ensureActive(params)
      return { capabilities: inst.broker.getCapabilities() }
    },

    close: async () => {
      if (active) {
        const b = active.broker
        active = null
        await b.close().catch(() => {})
      }
      return { closed: true }
    },

    getCapabilities: async (params) => {
      const { broker } = await ensureActive(params)
      return broker.getCapabilities()
    },

    listSubAccounts: async (params) => {
      const { broker } = await ensureActive(params)
      return broker.listSubAccounts ? await broker.listSubAccounts() : [{ id: 'default', label: 'Default', kind: 'unified' }]
    },

    searchContracts: async (params) => {
      const { broker } = await ensureActive(params)
      const list = await broker.searchContracts(String(params['pattern'] ?? ''))
      for (const item of list) stampContract(broker, item.contract)
      return list
    },

    getContractDetails: async (params) => {
      const { broker } = await ensureActive(params)
      const query = resolveInputContract(broker, params['query'])
      const details = await broker.getContractDetails(query)
      if (details) stampContract(broker, details.contract)
      return details
    },

    expandContract: async (params) => {
      const { broker } = await ensureActive(params)
      if (!broker.expandContract) {
        throw new PluginBrokerError('CONFIG', 'Contract expansion is not supported by this broker plugin.')
      }
      const res = await broker.expandContract(
        String(params['nativeKey'] ?? ''),
        params['filters'] as Record<string, unknown> | undefined,
      )
      if (res.contracts) {
        for (const c of res.contracts) stampContract(broker, c)
      }
      return res
    },

    refreshCatalog: async (params) => {
      const { broker } = await ensureActive(params)
      await broker.refreshCatalog?.()
      return { refreshed: true }
    },

    getAccount: async (params) => {
      if (isKeylessParams(params)) {
        return { baseCurrency: 'USD', netLiquidation: '0', totalCashValue: '0', unrealizedPnL: '0' }
      }
      const inst = await ensureActive(params)
      if (params['usdRates'] && typeof params['usdRates'] === 'object') {
        inst.setUsdRates?.(params['usdRates'] as Record<string, string>)
      }
      return inst.broker.getAccount(params['subAccountId'] as string | undefined)
    },

    getPositions: async (params) => {
      if (isKeylessParams(params)) return []
      const { broker } = await ensureActive(params)
      const positions = await broker.getPositions(params['subAccountId'] as string | undefined)
      for (const p of positions) stampContract(broker, p.contract)
      return positions
    },

    getOrders: async (params) => {
      if (isKeylessParams(params)) return []
      const { broker } = await ensureActive(params)
      const ids = Array.isArray(params['orderIds']) ? params['orderIds'].map(String) : []
      const orders = await broker.getOrders(ids)
      for (const o of orders) stampContract(broker, o.contract)
      return orders
    },

    getOrder: async (params) => {
      if (isKeylessParams(params)) return null
      const { broker } = await ensureActive(params)
      const ord = await broker.getOrder(
        String(params['orderId'] ?? ''),
        params['symbolHint'] as string | undefined,
      )
      if (ord) stampContract(broker, ord.contract)
      return ord
    },

    getOpenOrders: async (params) => {
      if (isKeylessParams(params)) return []
      const { broker } = await ensureActive(params)
      if (!broker.getOpenOrders) return []
      const orders = await broker.getOpenOrders()
      for (const o of orders) stampContract(broker, o.contract)
      return orders
    },

    getQuote: async (params) => {
      const { broker } = await ensureActive(params)
      const c = resolveInputContract(broker, params['contract'])
      const q = await broker.getQuote(c)
      stampContract(broker, q.contract)
      return q
    },

    getMarketClock: async (params) => {
      const { broker } = await ensureActive(params)
      return broker.getMarketClock()
    },

    getHistorical: async (params) => {
      const { broker } = await ensureActive(params)
      if (!broker.getHistorical) {
        throw new PluginBrokerError('CONFIG', 'Historical bars are not supported by this broker plugin.')
      }
      const c = resolveInputContract(broker, params['contract'])
      const rawBp = (params['params'] ?? {}) as Record<string, unknown>
      const barParams: Record<string, unknown> = {
        ...rawBp,
        ...(rawBp['start'] ? { start: new Date(String(rawBp['start'])) } : {}),
        ...(rawBp['end'] ? { end: new Date(String(rawBp['end'])) } : {}),
      }
      return broker.getHistorical(c, barParams)
    },

    placeOrder: async (params) => {
      const inst = await ensureActive(params)
      const c = resolveInputContract(inst.broker, params['contract'])
      const rawOrder = (params['order'] ?? {}) as Record<string, unknown>
      const order = inst.hydrateOrder ? inst.hydrateOrder(rawOrder) : rawOrder
      return inst.broker.placeOrder(c, order, params['tpsl'])
    },

    modifyOrder: async (params) => {
      const inst = await ensureActive(params)
      const rawChanges = (params['changes'] ?? {}) as Record<string, unknown>
      const changes = inst.hydrateOrder ? inst.hydrateOrder(rawChanges) : rawChanges
      return inst.broker.modifyOrder(String(params['orderId'] ?? ''), changes)
    },

    cancelOrder: async (params) => {
      const { broker } = await ensureActive(params)
      return broker.cancelOrder(String(params['orderId'] ?? ''), params['orderCancel'])
    },

    closePosition: async (params) => {
      const inst = await ensureActive(params)
      const c = resolveInputContract(inst.broker, params['contract'])
      const qty = params['quantity'] !== undefined && params['quantity'] !== null
        ? (inst.hydrateQuantity ? inst.hydrateQuantity(String(params['quantity'])) : String(params['quantity']))
        : undefined
      return inst.broker.closePosition(c, qty)
    },

    getOptionContracts: async (params) => {
      const { broker } = await ensureActive(params)
      if (!broker.getOptionContracts) {
        throw new PluginBrokerError('CONFIG', 'getOptionContracts is not supported by this broker plugin.')
      }
      return broker.getOptionContracts(String(params['underlying'] ?? ''), params['filters'] ?? {})
    },

    getOptionChain: async (params) => {
      const { broker } = await ensureActive(params)
      if (!broker.getOptionChain) {
        throw new PluginBrokerError('CONFIG', 'getOptionChain is not supported by this broker plugin.')
      }
      return broker.getOptionChain(String(params['underlying'] ?? ''), params['filters'] ?? {})
    },

    getOrderBook: async (params) => {
      const { broker } = await ensureActive(params)
      if (!broker.getOrderBook) {
        throw new PluginBrokerError('CONFIG', 'getOrderBook is not supported by this broker plugin.')
      }
      const c = resolveInputContract(broker, params['contract'])
      return broker.getOrderBook(c, typeof params['limit'] === 'number' ? params['limit'] : 20)
    },

    getFundingRate: async (params) => {
      const { broker } = await ensureActive(params)
      if (!broker.getFundingRate) {
        throw new PluginBrokerError('CONFIG', 'getFundingRate is not supported by this broker plugin.')
      }
      const c = resolveInputContract(broker, params['contract'])
      return broker.getFundingRate(c)
    },
  })
}
