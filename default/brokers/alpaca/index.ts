/**
 * Alpaca Official UTA Broker Plugin — 100% Zero External Dependencies.
 *
 * Uses built-in `fetch` directly against Alpaca Trading REST v2 & Market Data v2/v1beta
 * (`@alpacahq/alpaca-trade-api` is completely retired).
 * Supports US equities (`STK`), spot crypto (`CRYPTO`), and permission-gated single-leg
 * options (`OPT`, `expandContract`, `getOptionContracts`, `getOptionChain`), plus
 * disk-backed asset catalog caching in `OPENALICE_BROKER_CACHE_DIR`.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  PluginBrokerError,
  decimalAbs,
  decimalAdd,
  decimalCompare,
  fuzzyRankItems,
  isPositiveWholeNumber,
  normalizeDecimal,
  serveBrokerPlugin,
} from '../_sdk.ts'

interface AlpacaConfig {
  paper: boolean
  apiKey: string
  apiSecret: string
}

interface AlpacaAssetRaw {
  symbol: string
  name?: string
  class?: string
  exchange?: string
  min_order_size?: string
  min_trade_increment?: string
  price_increment?: string
  tradable?: boolean
  status?: string
}

interface AlpacaOrderLegRaw {
  id: string
  limit_price?: string | null
  stop_price?: string | null
}

interface AlpacaOrderRaw {
  id: string
  symbol: string
  asset_class?: string
  side: string
  type: string
  time_in_force?: string
  qty?: string | null
  notional?: string | null
  filled_qty?: string | null
  filled_avg_price?: string | null
  limit_price?: string | null
  stop_price?: string | null
  extended_hours?: boolean
  order_class?: string
  status: string
  reject_reason?: string | null
  legs?: AlpacaOrderLegRaw[] | null
}

interface AlpacaPositionRaw {
  symbol: string
  asset_class?: string
  side: string
  qty: string
  avg_entry_price: string
  current_price: string
  market_value: string
  unrealized_pl: string
}

interface AlpacaAccountRaw {
  equity: string
  cash: string
  buying_power: string
  daytrade_count?: number
  options_trading_level?: number
  trading_blocked?: boolean
  account_blocked?: boolean
}

const ALPACA_TIMEFRAME: Record<string, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '4h': '4Hour',
  '1d': '1Day',
  '1w': '1Week',
}

const CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000

const ALPACA_DESCRIBE = {
  id: 'alpaca',
  displayName: 'Alpaca (Stocks, Crypto & Options)',
  description: 'Zero-dependency Alpaca Trading & Market Data v2 plugin.',
  version: '1.0.0',
  idleTimeoutMs: 60_000,
  capabilities: {
    supportedSecTypes: ['STK', 'CRYPTO'],
    supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT', 'TRAIL'],
    historicalBars: {
      supported: true,
      quality: 'iex',
      qualityBySecType: { CRYPTO: 'realtime' },
    },
  },
  presets: [
    {
      id: 'alpaca',
      label: 'Alpaca (Stocks & Crypto)',
      description: 'US stocks, ETFs and spot crypto trading; read-only option contracts and snapshots.',
      category: 'recommended',
      hint: 'Paper and Live use **separate** API keys — generate from the matching dashboard at alpaca.markets. Paper is free and unlimited; Live places real orders on real money.',
      defaultName: 'alpaca-paper',
      badge: 'AL',
      badgeColor: 'text-success',
      guardCategory: 'securities',
      modes: [
        { id: 'paper', label: 'Paper Trading' },
        { id: 'live', label: 'Live Trading' },
      ],
      schema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            default: 'paper',
            description: 'Mode',
            oneOf: [
              { const: 'paper', title: 'Paper Trading' },
              { const: 'live', title: 'Live Trading' },
            ],
          },
          apiKey: { type: 'string', minLength: 1, description: 'API Key', writeOnly: true },
          apiSecret: { type: 'string', minLength: 1, description: 'Secret Key', writeOnly: true },
        },
        required: ['apiKey', 'apiSecret'],
      },
      subtitleFields: [{ field: 'mode', prefix: 'Alpaca · ' }],
      writeOnlyFields: ['apiKey', 'apiSecret'],
      fingerprintFields: ['mode', 'apiKey'],
      paperModes: ['paper'],
    },
  ],
}

function ibkrOrderTypeToAlpaca(orderType: string): string {
  switch (orderType) {
    case 'MKT': return 'market'
    case 'LMT': return 'limit'
    case 'STP': return 'stop'
    case 'STP LMT': return 'stop_limit'
    case 'TRAIL': return 'trailing_stop'
    default: return orderType.toLowerCase()
  }
}

function ibkrTifToAlpaca(tif: string): string {
  switch (tif) {
    case 'DAY': return 'day'
    case 'GTC': return 'gtc'
    case 'IOC': return 'ioc'
    case 'FOK': return 'fok'
    case 'OPG': return 'opg'
    default: return (tif || '').toLowerCase() || 'day'
  }
}

function mapAlpacaOrderStatus(status: string): string {
  switch (status) {
    case 'filled': return 'Filled'
    case 'new':
    case 'accepted':
    case 'pending_new':
    case 'accepted_for_bidding':
    case 'partially_filled':
      return 'Submitted'
    case 'canceled':
    case 'expired':
    case 'replaced':
      return 'Cancelled'
    case 'done_for_day':
    case 'suspended':
    case 'rejected':
      return 'Inactive'
    default:
      return 'Submitted'
  }
}

function makeOrderState(status: string, rejectReason?: string) {
  return {
    status: mapAlpacaOrderStatus(status),
    ...(rejectReason ? { rejectReason } : {}),
  }
}

function makeContract(rawTicker: string, assetClass?: string): Record<string, unknown> {
  const ticker = rawTicker.toUpperCase()
  const option = /^([A-Z0-9.]+)(\d{6})([CP])(\d{8})$/.exec(ticker)
  if (option && assetClass !== 'us_equity') {
    return {
      symbol: option[1]!,
      localSymbol: ticker,
      nativeKey: ticker,
      secType: 'OPT',
      exchange: 'SMART',
      currency: 'USD',
      lastTradeDateOrContractMonth: `20${option[2]!}`,
      right: option[3]!,
      strike: Number(option[4]!) / 1000,
      multiplier: '100',
    }
  }
  if (assetClass === 'crypto' || ticker.includes('/')) {
    const symbol = ticker.includes('/') ? ticker : ticker.replace(/(USDT|USDC|USD|BTC)$/, '/$1')
    if (!symbol.includes('/')) throw new Error(`Unrecognized Alpaca crypto pair: ${ticker}`)
    return {
      symbol,
      localSymbol: symbol,
      nativeKey: symbol,
      secType: 'CRYPTO',
      exchange: 'ALPACA',
      currency: symbol.split('/')[1]!,
    }
  }
  return {
    symbol: ticker,
    localSymbol: ticker,
    nativeKey: ticker,
    secType: 'STK',
    exchange: 'SMART',
    currency: 'USD',
  }
}

function resolveSymbol(contract: Record<string, unknown>): string | null {
  if (typeof contract['nativeKey'] === 'string' && contract['nativeKey']) {
    const nk = contract['nativeKey'].toUpperCase()
    return nk
  }
  if (contract['secType'] === 'OPT') return typeof contract['localSymbol'] === 'string' ? contract['localSymbol'] : null
  if (contract['secType'] && !['STK', 'CRYPTO'].includes(String(contract['secType']))) return null
  return typeof contract['symbol'] === 'string' ? contract['symbol'].toUpperCase() : null
}

class AlpacaSession {
  private catalog: AlpacaAssetRaw[] | null = null
  private catalogBySymbol: Map<string, AlpacaAssetRaw> | null = null
  optionsTradingLevel = 0

  private readonly cfg: AlpacaConfig
  constructor(cfg: AlpacaConfig) {
    this.cfg = cfg
  }

  private get tradingOrigin(): string {
    return this.cfg.paper ? 'https://paper-api.alpaca.markets' : 'https://api.alpaca.markets'
  }

  async request<T>(
    method: string,
    path: string,
    opts: {
      query?: Record<string, string | number | undefined>
      body?: unknown
      dataApi?: boolean
    } = {},
  ): Promise<T> {
    if (!this.cfg.apiKey || !this.cfg.apiSecret) {
      throw new PluginBrokerError(
        'CONFIG',
        'No API credentials configured. Set apiKey and apiSecret to enable this Alpaca account.',
      )
    }
    const origin = opts.dataApi ? 'https://data.alpaca.markets' : this.tradingOrigin
    const url = new URL(path, origin)
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (v !== undefined) url.searchParams.set(k, String(v))
      }
    }
    const headers: Record<string, string> = {
      'APCA-API-KEY-ID': this.cfg.apiKey,
      'APCA-API-SECRET-KEY': this.cfg.apiSecret,
    }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    const res = await fetch(url, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    })
    if (res.status === 204) return undefined as T
    const text = await res.text()
    if (!res.ok) {
      if (res.status === 401) {
        throw new PluginBrokerError('AUTH', `Alpaca 401 Unauthorized: verify your API key and secret (${path})`)
      }
      if (res.status === 403 && !/recent SIP data/i.test(text)) {
        throw new PluginBrokerError('AUTH', `Alpaca 403 Forbidden (${path}): ${text.slice(0, 600)}`)
      }
      const err = new Error(`Request failed with status code ${res.status} (${path}) — alpaca: ${text.slice(0, 800)}`)
      ;(err as Error & { status?: number }).status = res.status
      throw err
    }
    return (text ? JSON.parse(text) : undefined) as T
  }

  private get catalogCacheFile(): string | null {
    const dir = process.env['OPENALICE_BROKER_CACHE_DIR']
    if (!dir) return null
    try {
      mkdirSync(dir, { recursive: true })
      return join(dir, `alpaca-assets-${this.cfg.paper ? 'paper' : 'live'}.json`)
    } catch {
      return null
    }
  }

  private setCatalog(assets: AlpacaAssetRaw[]): void {
    this.catalog = assets
    this.catalogBySymbol = new Map(assets.map((a) => [a.symbol, a]))
  }

  async ensureCatalogLoaded(force = false): Promise<void> {
    if (!force && this.catalog !== null) return
    const cacheFile = this.catalogCacheFile
    if (!force && cacheFile && existsSync(cacheFile)) {
      try {
        const st = statSync(cacheFile)
        if (Date.now() - st.mtimeMs < CATALOG_CACHE_TTL_MS) {
          const cached = JSON.parse(readFileSync(cacheFile, 'utf8')) as AlpacaAssetRaw[]
          if (Array.isArray(cached) && cached.length > 0) {
            this.setCatalog(cached)
            return
          }
        }
      } catch {
        // fall through to live fetch
      }
    }

    const raw = await this.request<AlpacaAssetRaw[]>('GET', '/v2/assets', { query: { status: 'active' } })
    const tradable = (raw ?? []).filter((a) => a.tradable !== false)
    this.setCatalog(tradable)
    if (cacheFile) {
      try {
        writeFileSync(cacheFile, JSON.stringify(tradable), 'utf8')
      } catch {
        // non-fatal disk cache write failure
      }
    }
  }

  async init(): Promise<{ capabilities: Record<string, unknown> }> {
    const account = await this.request<AlpacaAccountRaw>('GET', '/v2/account')
    this.optionsTradingLevel = account.options_trading_level ?? 0
    void this.ensureCatalogLoaded().catch(() => {})
    return { capabilities: this.getCapabilities() }
  }

  getCapabilities(): Record<string, unknown> {
    return {
      supportedSecTypes: ['STK', 'CRYPTO', ...(this.optionsTradingLevel > 0 ? ['OPT'] : [])],
      supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT', 'TRAIL'],
      historicalBars: {
        supported: true,
        quality: 'iex',
        qualityBySecType: { CRYPTO: 'realtime' },
      },
    }
  }

  contractFor(symbol: string, assetClass?: string): Record<string, unknown> {
    const asset = this.catalogBySymbol?.get(symbol)
      ?? this.catalog?.find((a) => a.class === 'crypto' && a.symbol.replace('/', '') === symbol)
    const c = makeContract(asset?.symbol ?? symbol, assetClass ?? asset?.class)
    if (asset?.name) c['description'] = asset.name
    if (asset?.exchange) c['primaryExchange'] = asset.exchange
    return c
  }

  canonicalSymbol(contract: Record<string, unknown>): string | null {
    const symbol = resolveSymbol(contract)
    if (!symbol) return null
    const c = this.contractFor(symbol, contract['secType'] === 'CRYPTO' ? 'crypto' : undefined)
    return resolveSymbol(c)
  }

  async searchContracts(pattern: string) {
    if (!pattern.trim()) return []
    await this.ensureCatalogLoaded().catch(() => {})
    if (!this.catalog) {
      const c = makeContract(pattern.trim().toUpperCase())
      return [{ contract: c, derivativeSecTypes: c['secType'] === 'STK' ? ['OPT'] : [] }]
    }
    const items = this.catalog.map((a) => {
      const c = makeContract(a.symbol, a.class)
      if (a.name) c['description'] = a.name
      if (a.exchange) c['primaryExchange'] = a.exchange
      return {
        item: {
          contract: c,
          derivativeSecTypes: c['secType'] === 'STK' ? ['OPT'] : [],
        },
        symbol: String(c['symbol'] ?? a.symbol),
        localSymbol: String(c['localSymbol'] ?? a.symbol),
        name: a.name,
      }
    })
    return fuzzyRankItems(items, pattern, 25)
  }

  async getContractDetails(query: Record<string, unknown>) {
    await this.ensureCatalogLoaded().catch(() => {})
    const symbol = resolveSymbol(query)
    if (!symbol) return null
    const contract = this.contractFor(symbol)
    const details: Record<string, unknown> = {
      contract,
      validExchanges: 'SMART,NYSE,NASDAQ,ARCA',
      orderTypes: 'MKT,LMT,STP,STP LMT,TRAIL',
      stockType: contract['secType'] === 'STK' ? 'COMMON' : '',
    }
    if (contract['secType'] === 'CRYPTO') {
      details['validExchanges'] = 'ALPACA'
      details['orderTypes'] = 'MKT,LMT,STP LMT'
      const asset = this.catalogBySymbol?.get(symbol)
      if (asset?.price_increment) details['minTick'] = Number(asset.price_increment)
      if (asset?.min_order_size) details['minSize'] = asset.min_order_size
      if (asset?.min_trade_increment) details['sizeIncrement'] = asset.min_trade_increment
    } else if (contract['secType'] === 'OPT') {
      details['orderTypes'] = this.optionsTradingLevel > 0 ? 'MKT,LMT,STP,STP LMT' : ''
      details['minSize'] = '1'
      details['sizeIncrement'] = '1'
    }
    return details
  }

  async getAccount() {
    const [account, positions] = await Promise.all([
      this.request<AlpacaAccountRaw>('GET', '/v2/account'),
      this.request<AlpacaPositionRaw[]>('GET', '/v2/positions'),
    ])
    this.optionsTradingLevel = account.options_trading_level ?? 0
    let unrealizedPnL = '0'
    for (const p of positions) {
      unrealizedPnL = decimalAdd(unrealizedPnL, p.unrealized_pl || '0')
    }
    return {
      baseCurrency: 'USD',
      netLiquidation: normalizeDecimal(account.equity),
      totalCashValue: normalizeDecimal(account.cash),
      unrealizedPnL,
      buyingPower: normalizeDecimal(account.buying_power),
      ...(account.daytrade_count != null ? { dayTradesRemaining: Math.max(0, 3 - account.daytrade_count) } : {}),
    }
  }

  async getPositions() {
    await this.ensureCatalogLoaded().catch(() => {})
    const raw = await this.request<AlpacaPositionRaw[]>('GET', '/v2/positions')
    return raw.map((p) => {
      const contract = this.contractFor(p.symbol, p.asset_class)
      return {
        contract,
        currency: 'USD',
        side: p.side === 'long' ? 'long' : 'short',
        quantity: decimalAbs(p.qty),
        avgCost: normalizeDecimal(p.avg_entry_price),
        marketPrice: normalizeDecimal(p.current_price),
        marketValue: decimalAbs(p.market_value),
        unrealizedPnL: normalizeDecimal(p.unrealized_pl),
        realizedPnL: '0',
        multiplier: String(contract['multiplier'] || '1'),
      }
    })
  }

  private mapOpenOrder(o: AlpacaOrderRaw) {
    const contract = this.contractFor(o.symbol, o.asset_class)
    const order: Record<string, unknown> = {
      action: o.side.toUpperCase(),
      orderType: (
        {
          market: 'MKT',
          limit: 'LMT',
          stop: 'STP',
          stop_limit: 'STP LMT',
          trailing_stop: 'TRAIL',
        } as Record<string, string>
      )[o.type] ?? o.type.toUpperCase(),
      orderId: 0,
    }
    if (o.qty != null) order['totalQuantity'] = o.qty
    if (o.notional != null) order['cashQty'] = o.notional
    if (o.limit_price) order['lmtPrice'] = o.limit_price
    if (o.stop_price) order['auxPrice'] = o.stop_price
    if (o.time_in_force) order['tif'] = o.time_in_force.toUpperCase()
    if (o.extended_hours) order['outsideRth'] = true
    if (o.filled_qty != null) order['filledQuantity'] = o.filled_qty

    let tpsl: Record<string, unknown> | undefined
    if (o.order_class === 'bracket' && o.legs?.length) {
      let takeProfit: { price: string } | undefined
      let stopLoss: { price: string; limitPrice?: string } | undefined
      for (const leg of o.legs) {
        if (leg.limit_price && !leg.stop_price) takeProfit = { price: leg.limit_price }
        else if (leg.stop_price) {
          stopLoss = {
            price: leg.stop_price,
            ...(leg.limit_price ? { limitPrice: leg.limit_price } : {}),
          }
        }
      }
      if (takeProfit || stopLoss) tpsl = { ...(takeProfit ? { takeProfit } : {}), ...(stopLoss ? { stopLoss } : {}) }
    }

    return {
      contract,
      order,
      orderState: makeOrderState(o.status, o.reject_reason ?? undefined),
      ...(o.id ? { orderId: o.id } : {}),
      ...(o.filled_avg_price != null ? { avgFillPrice: o.filled_avg_price } : {}),
      ...(tpsl ? { tpsl } : {}),
    }
  }

  async getOrder(orderId: string) {
    try {
      const raw = await this.request<AlpacaOrderRaw>('GET', `/v2/orders/${encodeURIComponent(orderId)}`)
      return this.mapOpenOrder(raw)
    } catch {
      return null
    }
  }

  async getOrders(orderIds: string[]) {
    const out = []
    for (const id of orderIds) {
      const ord = await this.getOrder(id)
      if (ord) out.push(ord)
    }
    return out
  }

  async getOpenOrders() {
    const raw = await this.request<AlpacaOrderRaw[]>('GET', '/v2/orders', { query: { status: 'open' } })
    return (raw ?? []).map((o) => this.mapOpenOrder(o))
  }

  async getMarketClock() {
    const clock = await this.request<{ is_open: boolean; next_open: string; next_close: string; timestamp: string }>('GET', '/v2/clock')
    return {
      isOpen: clock.is_open,
      nextOpen: clock.next_open,
      nextClose: clock.next_close,
      timestamp: clock.timestamp,
    }
  }

  async getQuote(contract: Record<string, unknown>) {
    const symbol = this.canonicalSymbol(contract)
    if (!symbol) throw new PluginBrokerError('EXCHANGE', 'Cannot resolve contract to Alpaca symbol')
    const resolved = this.contractFor(symbol)

    if (resolved['secType'] === 'CRYPTO') {
      const result = await this.request<{
        snapshots?: Record<string, {
          dailyBar?: { v: number; h: number; l: number; t: string }
          latestTrade?: { p: number; t: string }
          latestQuote?: { bp: number; ap: number; t: string }
        }>
      }>('GET', '/v1beta3/crypto/us/snapshots', { query: { symbols: String(resolved['symbol']) }, dataApi: true })
      const snap = result.snapshots?.[String(resolved['symbol'])]
      if (!snap?.latestTrade || !snap.latestQuote) {
        throw new Error(`No complete Alpaca crypto snapshot for ${resolved['symbol']}`)
      }
      return {
        contract: resolved,
        last: String(snap.latestTrade.p),
        bid: String(snap.latestQuote.bp),
        ask: String(snap.latestQuote.ap),
        volume: String(snap.dailyBar?.v ?? 0),
        ...(snap.dailyBar ? { high: String(snap.dailyBar.h), low: String(snap.dailyBar.l) } : {}),
        timestamp: snap.latestQuote.t,
      }
    }

    if (resolved['secType'] === 'OPT') {
      throw new PluginBrokerError('CONFIG', 'Use option-chain snapshots with explicit feed metadata for Alpaca options.')
    }

    const snap = await this.request<{
      latestTrade?: { p: number; t: string }
      latestQuote?: { bp: number; ap: number; t: string }
      dailyBar?: { v: number; h: number; l: number }
    }>('GET', `/v2/stocks/${encodeURIComponent(symbol)}/snapshot`, { dataApi: true })

    if (!snap?.latestTrade || !snap.latestQuote) {
      throw new Error(`No complete Alpaca equity snapshot for ${symbol}`)
    }
    return {
      contract: resolved,
      last: String(snap.latestTrade.p),
      bid: String(snap.latestQuote.bp),
      ask: String(snap.latestQuote.ap),
      volume: String(snap.dailyBar?.v ?? 0),
      ...(snap.dailyBar ? { high: String(snap.dailyBar.h), low: String(snap.dailyBar.l) } : {}),
      timestamp: snap.latestTrade.t,
    }
  }

  async getHistorical(contract: Record<string, unknown>, params: Record<string, unknown>) {
    const symbol = this.canonicalSymbol(contract)
    if (!symbol) throw new PluginBrokerError('EXCHANGE', 'Cannot resolve contract to Alpaca symbol')
    const resolved = this.contractFor(symbol)
    const interval = String(params['interval'] ?? '1d')
    const timeframe = ALPACA_TIMEFRAME[interval]
    if (!timeframe) throw new PluginBrokerError('CONFIG', `Unsupported bar interval "${interval}"`)
    const limit = params['limit'] == null ? undefined : Math.max(1, Math.floor(Number(params['limit'])))

    if (resolved['secType'] === 'OPT') {
      throw new PluginBrokerError('CONFIG', 'Alpaca option history is not enabled; use option-chain snapshots.')
    }

    if (resolved['secType'] === 'CRYPTO') {
      type RawBar = { t: string; o: number; h: number; l: number; c: number; v: number }
      const rows: RawBar[] = []
      let pageToken: string | undefined
      const intervalMsMap: Record<string, number> = {
        '1m': 60000, '5m': 300000, '15m': 900000, '30m': 1800000,
        '1h': 3600000, '4h': 14400000, '1d': 86400000, '1w': 604800000,
      }
      const endTs = params['end'] ? new Date(String(params['end'])).getTime() : Date.now()
      const startIso = params['start']
        ? String(params['start'])
        : new Date(endTs - (intervalMsMap[interval] ?? 86400000) * (limit ?? 1000) * 2).toISOString()
      const seen = new Set<string>()
      const cryptoSym = String(resolved['symbol'])
      do {
        const page = await this.request<{ bars?: Record<string, RawBar[]>; next_page_token?: string | null }>(
          'GET',
          '/v1beta3/crypto/us/bars',
          {
            dataApi: true,
            query: {
              symbols: cryptoSym,
              timeframe,
              start: startIso,
              ...(params['end'] ? { end: String(params['end']) } : {}),
              sort: 'desc',
              limit: Math.min(limit == null ? 10000 : limit - rows.length, 10000),
              page_token: pageToken,
            },
          },
        )
        rows.push(...(page.bars?.[cryptoSym] ?? []))
        pageToken = page.next_page_token ?? undefined
        if (pageToken && seen.has(pageToken)) break
        if (pageToken) seen.add(pageToken)
      } while (pageToken && (limit == null || rows.length < limit))

      return rows
        .slice(0, limit)
        .sort((a, b) => a.t.localeCompare(b.t))
        .map((b) => ({
          timestamp: b.t,
          open: String(b.o),
          high: String(b.h),
          low: String(b.l),
          close: String(b.c),
          volume: String(b.v),
        }))
    }

    // Equity bars with automatic SIP -> IEX fallback for free-tier recent 15m window
    const drainStockBars = async (feed: 'sip' | 'iex') => {
      type RawBar = { t: string; o: number; h: number; l: number; c: number; v: number }
      const bars: RawBar[] = []
      let pageToken: string | undefined
      const seen = new Set<string>()
      const directLimitOnly = Boolean(limit && !params['start'] && !params['end'])
      do {
        const page = await this.request<{ bars?: RawBar[]; next_page_token?: string | null }>(
          'GET',
          `/v2/stocks/${encodeURIComponent(symbol)}/bars`,
          {
            dataApi: true,
            query: {
              timeframe,
              adjustment: 'all',
              feed,
              ...(params['start'] ? { start: String(params['start']) } : {}),
              ...(params['end'] ? { end: String(params['end']) } : {}),
              limit: directLimitOnly ? Math.min(limit!, 10000) : 10000,
              page_token: pageToken,
            },
          },
        )
        bars.push(...(page.bars ?? []))
        pageToken = page.next_page_token ?? undefined
        if (directLimitOnly && bars.length >= limit!) break
        if (pageToken && seen.has(pageToken)) break
        if (pageToken) seen.add(pageToken)
      } while (pageToken)
      return bars
    }

    let rawBars
    try {
      rawBars = await drainStockBars('sip')
    } catch (err) {
      if ((err as { status?: number })?.status === 403 && /recent SIP data/i.test(String(err))) {
        rawBars = await drainStockBars('iex')
      } else {
        throw err
      }
    }

    const sliced = limit == null ? rawBars : rawBars.slice(-limit)
    return sliced.map((b) => ({
      timestamp: b.t,
      open: String(b.o),
      high: String(b.h),
      low: String(b.l),
      close: String(b.c),
      volume: String(b.v),
    }))
  }

  private validateOptionOrder(
    order: Record<string, unknown>,
    tpsl?: Record<string, unknown>,
    amendment = false,
  ): string | undefined {
    const orderType = String(order['orderType'] ?? '')
    const tif = String(order['tif'] ?? 'DAY')
    if ((!amendment || order['orderType']) && !['MKT', 'LMT', 'STP', 'STP LMT'].includes(orderType)) {
      return 'Alpaca single-leg options support MKT, LMT, STP and STP LMT only.'
    }
    if ((!amendment || order['tif']) && !['DAY', 'GTC'].includes(tif)) {
      return 'Alpaca options require DAY or GTC time in force.'
    }
    if (order['parentId'] || order['ocaGroup'] || order['goodTillDate'] || order['trailStopPrice'] != null) {
      return 'Alpaca options do not support parent/OCA, GTD or trailing-stop fields.'
    }
    const qty = order['totalQuantity'] as string | number | undefined
    if ((!amendment || qty != null) && !isPositiveWholeNumber(qty)) {
      return 'Alpaca options require a positive whole number of contracts.'
    }
    if (order['cashQty'] != null) {
      return 'Alpaca options do not support cash-notional orders.'
    }
    if (tpsl || order['outsideRth'] || order['trailingPercent'] != null) {
      return 'Alpaca options do not support attached TP/SL, trailing or extended-hours orders.'
    }
    return undefined
  }

  private async optionPermissionError(): Promise<string | undefined> {
    const account = await this.request<AlpacaAccountRaw>('GET', '/v2/account')
    this.optionsTradingLevel = account.options_trading_level ?? 0
    if (this.optionsTradingLevel < 1) {
      return `Alpaca options trading is disabled for this account (options_trading_level=${this.optionsTradingLevel}). Enable options approval in Alpaca.`
    }
    if (account.trading_blocked || account.account_blocked) {
      return 'Alpaca reports that this account is blocked for trading.'
    }
    return undefined
  }

  async placeOrder(contract: Record<string, unknown>, order: Record<string, unknown>, tpsl?: Record<string, unknown>) {
    const symbol = this.canonicalSymbol(contract)
    if (!symbol) return { success: false, error: 'Cannot resolve contract to Alpaca symbol' }

    const resolved = this.contractFor(symbol)
    const orderType = String(order['orderType'] ?? 'MKT')
    const tif = String(order['tif'] ?? 'DAY')

    if (resolved['secType'] === 'OPT') {
      const err = this.validateOptionOrder(order, tpsl)
      if (err) return { success: false, error: err }
    }
    if (resolved['secType'] === 'CRYPTO') {
      if (!['MKT', 'LMT', 'STP LMT'].includes(orderType)) return { success: false, error: 'Alpaca crypto supports MKT, LMT and STP LMT only.' }
      if (!['GTC', 'IOC'].includes(tif)) return { success: false, error: 'Alpaca crypto requires GTC or IOC time in force.' }
      if (tpsl || order['outsideRth']) return { success: false, error: 'Alpaca crypto does not support attached TP/SL or extended-hours flags.' }
    }

    try {
      if (resolved['secType'] === 'OPT') {
        const permErr = await this.optionPermissionError()
        if (permErr) return { success: false, error: permErr }
      }

      const payload: Record<string, unknown> = {
        symbol,
        side: String(order['action'] ?? 'BUY').toLowerCase(),
        type: ibkrOrderTypeToAlpaca(orderType),
        time_in_force: ibkrTifToAlpaca(tif),
      }
      if (order['totalQuantity'] != null) payload['qty'] = String(order['totalQuantity'])
      else if (order['cashQty'] != null) payload['notional'] = String(order['cashQty'])

      if (order['lmtPrice'] != null && Number.isFinite(Number(order['lmtPrice'])) && Number(order['lmtPrice']) < 1e300) {
        payload['limit_price'] = String(order['lmtPrice'])
      }
      if (order['auxPrice'] != null && Number.isFinite(Number(order['auxPrice'])) && Number(order['auxPrice']) < 1e300) {
        if (orderType === 'TRAIL') payload['trail_price'] = String(order['auxPrice'])
        else payload['stop_price'] = String(order['auxPrice'])
      }
      if (order['trailingPercent'] != null && Number.isFinite(Number(order['trailingPercent'])) && Number(order['trailingPercent']) < 1e300) {
        payload['trail_percent'] = String(order['trailingPercent'])
      }
      if (order['outsideRth']) payload['extended_hours'] = true

      const tp = tpsl?.['takeProfit'] as { price: string } | undefined
      const sl = tpsl?.['stopLoss'] as { price: string; limitPrice?: string } | undefined
      if (tp || sl) {
        payload['order_class'] = tp && sl ? 'bracket' : 'oto'
        if (tp) payload['take_profit'] = { limit_price: parseFloat(tp.price) }
        if (sl) {
          payload['stop_loss'] = {
            stop_price: parseFloat(sl.price),
            ...(sl.limitPrice ? { limit_price: parseFloat(sl.limitPrice) } : {}),
          }
        }
      }

      const result = await this.request<AlpacaOrderRaw>('POST', '/v2/orders', { body: payload })
      const legs = (result.legs ?? [])
        .filter((l) => l.id)
        .map((l) => ({
          orderId: l.id,
          kind: (l.stop_price ? 'stopLoss' : 'takeProfit') as 'stopLoss' | 'takeProfit',
        }))
      return {
        success: true,
        orderId: result.id,
        orderState: makeOrderState(result.status),
        ...(legs.length > 0 ? { legs } : {}),
      }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async modifyOrder(orderId: string, changes: Record<string, unknown>) {
    try {
      const existing = await this.request<AlpacaOrderRaw>('GET', `/v2/orders/${encodeURIComponent(orderId)}`)
      const contract = this.contractFor(existing.symbol, existing.asset_class)
      if (contract['secType'] === 'OPT') {
        const err = this.validateOptionOrder(changes, undefined, true)
        if (err) return { success: false, error: err }
        if (changes['orderType'] && ibkrOrderTypeToAlpaca(String(changes['orderType'])) !== existing.type) {
          return { success: false, error: 'Alpaca cannot replace the order type; cancel and submit a new order.' }
        }
        const permErr = await this.optionPermissionError()
        if (permErr) return { success: false, error: permErr }
      }
      if (contract['secType'] === 'CRYPTO') {
        if (changes['tif'] && !['GTC', 'IOC'].includes(String(changes['tif']))) {
          return { success: false, error: 'Alpaca crypto requires GTC or IOC time in force.' }
        }
        if (changes['trailingPercent'] != null) {
          return { success: false, error: 'Alpaca crypto does not support trailing orders.' }
        }
      }
      const patch: Record<string, unknown> = {}
      if (changes['totalQuantity'] != null) patch['qty'] = String(changes['totalQuantity'])
      if (changes['lmtPrice'] != null) patch['limit_price'] = String(changes['lmtPrice'])
      if (changes['auxPrice'] != null) patch['stop_price'] = String(changes['auxPrice'])
      if (changes['trailingPercent'] != null) patch['trail'] = String(changes['trailingPercent'])
      if (changes['tif']) patch['time_in_force'] = ibkrTifToAlpaca(String(changes['tif']))

      const result = await this.request<AlpacaOrderRaw>('PATCH', `/v2/orders/${encodeURIComponent(orderId)}`, { body: patch })
      return {
        success: true,
        orderId: result.id,
        orderState: makeOrderState(result.status),
      }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async cancelOrder(orderId: string) {
    try {
      await this.request('DELETE', `/v2/orders/${encodeURIComponent(orderId)}`)
      return { success: true, orderId, orderState: { status: 'Cancelled' } }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async closePosition(contract: Record<string, unknown>, quantity?: string) {
    const symbol = this.canonicalSymbol(contract)
    if (!symbol) return { success: false, error: 'Cannot resolve contract to Alpaca symbol' }

    if (quantity !== undefined && quantity !== null) {
      const positions = await this.getPositions()
      const pos = positions.find((p) => p.contract['nativeKey'] === symbol)
      if (!pos) return { success: false, error: `No position for ${symbol}` }
      if (decimalCompare(quantity, '0') <= 0 || decimalCompare(quantity, pos.quantity) > 0) {
        return { success: false, error: 'Close quantity must be positive and cannot exceed the position.' }
      }
      return this.placeOrder(contract, {
        action: pos.side === 'long' ? 'SELL' : 'BUY',
        orderType: 'MKT',
        totalQuantity: quantity,
        tif: pos.contract['secType'] === 'CRYPTO' ? 'GTC' : 'DAY',
      })
    }

    try {
      const resolved = this.contractFor(symbol)
      const pathSym = resolved['secType'] === 'CRYPTO' ? symbol.replace('/', '') : symbol
      const result = await this.request<AlpacaOrderRaw>('DELETE', `/v2/positions/${encodeURIComponent(pathSym)}`)
      return {
        success: true,
        orderId: result.id,
        orderState: makeOrderState(result.status),
      }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private optionQuery(filters: Record<string, unknown>) {
    return {
      expiration_date: filters['expiration'] as string | undefined,
      expiration_date_gte: filters['expirationFrom'] as string | undefined,
      expiration_date_lte: filters['expirationTo'] as string | undefined,
      type: filters['right'] as string | undefined,
      strike_price_gte: filters['strikeMin'] as number | undefined,
      strike_price_lte: filters['strikeMax'] as number | undefined,
      limit: (filters['limit'] as number | undefined) ?? 100,
      page_token: filters['pageToken'] as string | undefined,
    }
  }

  async getOptionContracts(underlying: string, filters: Record<string, unknown> = {}) {
    const result = await this.request<{
      option_contracts?: Array<Record<string, unknown>>
      next_page_token?: string | null
    }>('GET', '/v2/options/contracts', {
      query: {
        underlying_symbols: underlying,
        status: 'active',
        ...this.optionQuery(filters),
        expiration_date_lte: (filters['expirationTo'] ?? filters['expiration'] ?? '2099-12-31') as string,
      },
    })
    return {
      contracts: result.option_contracts ?? [],
      nextPageToken: result.next_page_token ?? null,
      metadata: {
        retrievedAt: new Date().toISOString(),
        openInterest: 'Daily observation; use open_interest_date per contract.',
      },
    }
  }

  async getOptionChain(underlying: string, filters: Record<string, unknown> = {}) {
    const feed = String(filters['feed'] ?? 'indicative')
    const result = await this.request<{
      snapshots?: Record<string, unknown>
      next_page_token?: string | null
    }>('GET', `/v1beta1/options/snapshots/${encodeURIComponent(underlying)}`, {
      dataApi: true,
      query: { ...this.optionQuery(filters), feed },
    })
    return {
      snapshots: result.snapshots ?? {},
      nextPageToken: result.next_page_token ?? null,
      metadata: {
        feed,
        retrievedAt: new Date().toISOString(),
        indicative: feed === 'indicative',
        possiblyDelayed: feed === 'indicative',
        note:
          feed === 'indicative'
            ? 'Trades are delayed and quotes are modified. Not executable OPRA quotes. Use each trade/quote timestamp; delay is not inferred from retrieval time.'
            : 'OPRA subscription required. Use each trade/quote timestamp.',
      },
    }
  }

  async expandContract(nativeKey: string, filters: Record<string, unknown> = {}) {
    const c = this.contractFor(nativeKey)
    if (c['secType'] !== 'STK' || (filters['secType'] && filters['secType'] !== 'OPT')) {
      throw new Error('Alpaca expands stock option contracts only.')
    }
    const expiry = String(filters['expiry'] ?? '')
    if (!/^\d{8}$/.test(expiry)) {
      throw new Error('Alpaca option expansion requires expiry YYYYMMDD. Use option-contracts for paginated expiration discovery.')
    }
    const rows: Array<Record<string, unknown>> = []
    const seen = new Set<string>()
    let pageToken: string | undefined
    do {
      const page = await this.getOptionContracts(nativeKey, {
        expiration: expiry.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
        right: filters['right'] === 'C' ? 'call' : filters['right'] === 'P' ? 'put' : undefined,
        strikeMin: filters['strikeMin'],
        strikeMax: filters['strikeMax'],
        limit: 1000,
        pageToken,
      })
      rows.push(...page.contracts)
      pageToken = page.nextPageToken ?? undefined
      if (pageToken && seen.has(pageToken)) throw new Error('Alpaca repeated an option pagination token.')
      if (pageToken) seen.add(pageToken)
    } while (pageToken)

    const cap = Math.min(Number(filters['limit'] ?? 60), 200)
    return {
      kind: 'contracts',
      total: rows.length,
      contracts: rows.slice(0, cap).map((row) => {
        const opt = makeContract(String(row['symbol']), 'us_option')
        opt['multiplier'] = String(row['multiplier'] ?? row['size'] ?? '100')
        return opt
      }),
      hint: 'Single-leg options trading requires Alpaca account approval; quantities are whole contracts and prices are per unit of the underlying.',
    }
  }

  async getOrderBook(contract: Record<string, unknown>, limit = 20) {
    const resolved = this.contractFor(this.canonicalSymbol(contract) ?? '')
    if (resolved['secType'] !== 'CRYPTO') throw new Error('Alpaca order books are available for crypto only.')
    const sym = String(resolved['symbol'])
    const result = await this.request<{
      orderbooks?: Record<string, { t: string; b: Array<{ p: number; s: number }>; a: Array<{ p: number; s: number }> }>
    }>('GET', '/v1beta3/crypto/us/latest/orderbooks', { dataApi: true, query: { symbols: sym } })
    const book = result.orderbooks?.[sym]
    if (!book) throw new Error(`No Alpaca order book for ${sym}`)
    return {
      symbol: sym,
      timestamp: book.t,
      bids: book.b.slice(0, limit).map((l) => [String(l.p), String(l.s)]),
      asks: book.a.slice(0, limit).map((l) => [String(l.p), String(l.s)]),
    }
  }
}

let session: AlpacaSession | null = null

function getSession(params: Record<string, unknown>): AlpacaSession {
  if (session) return session
  const ctx = (params['_context'] ?? params) as { config?: Record<string, unknown> }
  const cfg = ctx.config ?? {}
  const paper = cfg['paper'] !== undefined ? Boolean(cfg['paper']) : cfg['mode'] !== 'live'
  session = new AlpacaSession({
    paper,
    apiKey: String(cfg['apiKey'] ?? ''),
    apiSecret: String(cfg['apiSecret'] ?? ''),
  })
  return session
}

serveBrokerPlugin({
  describe: () => ALPACA_DESCRIBE,
  init: async (params) => {
    session = null
    return getSession(params).init()
  },
  close: () => {
    session = null
    return { closed: true }
  },
  getCapabilities: (params) => getSession(params).getCapabilities(),
  listSubAccounts: () => [{ id: 'default', label: 'Default', kind: 'unified' }],
  searchContracts: (params) => getSession(params).searchContracts(String(params['pattern'] ?? '')),
  getContractDetails: (params) => getSession(params).getContractDetails((params['query'] ?? {}) as Record<string, unknown>),
  expandContract: (params) =>
    getSession(params).expandContract(String(params['nativeKey'] ?? ''), (params['filters'] ?? {}) as Record<string, unknown>),
  refreshCatalog: async (params) => {
    await getSession(params).ensureCatalogLoaded(true)
    return { refreshed: true }
  },
  getAccount: (params) => getSession(params).getAccount(),
  getPositions: (params) => getSession(params).getPositions(),
  getOrders: (params) => getSession(params).getOrders(Array.isArray(params['orderIds']) ? params['orderIds'].map(String) : []),
  getOrder: (params) => getSession(params).getOrder(String(params['orderId'] ?? '')),
  getOpenOrders: (params) => getSession(params).getOpenOrders(),
  getQuote: (params) => getSession(params).getQuote((params['contract'] ?? {}) as Record<string, unknown>),
  getMarketClock: (params) => getSession(params).getMarketClock(),
  getHistorical: (params) =>
    getSession(params).getHistorical(
      (params['contract'] ?? {}) as Record<string, unknown>,
      (params['params'] ?? {}) as Record<string, unknown>,
    ),
  placeOrder: (params) =>
    getSession(params).placeOrder(
      (params['contract'] ?? {}) as Record<string, unknown>,
      (params['order'] ?? {}) as Record<string, unknown>,
      params['tpsl'] as Record<string, unknown> | undefined,
    ),
  modifyOrder: (params) =>
    getSession(params).modifyOrder(String(params['orderId'] ?? ''), (params['changes'] ?? {}) as Record<string, unknown>),
  cancelOrder: (params) => getSession(params).cancelOrder(String(params['orderId'] ?? '')),
  closePosition: (params) =>
    getSession(params).closePosition(
      (params['contract'] ?? {}) as Record<string, unknown>,
      params['quantity'] != null ? String(params['quantity']) : undefined,
    ),
  getOptionContracts: (params) =>
    getSession(params).getOptionContracts(
      String(params['underlying'] ?? ''),
      (params['filters'] ?? {}) as Record<string, unknown>,
    ),
  getOptionChain: (params) =>
    getSession(params).getOptionChain(
      String(params['underlying'] ?? ''),
      (params['filters'] ?? {}) as Record<string, unknown>,
    ),
  getOrderBook: (params) =>
    getSession(params).getOrderBook(
      (params['contract'] ?? {}) as Record<string, unknown>,
      typeof params['limit'] === 'number' ? params['limit'] : 20,
    ),
})
