/**
 * TradingView-native Datafeed contract — core types.
 *
 * OpenAlice adopts TradingView's Datafeed / UDF primitives (`getConfig`,
 * `searchSymbols`, `resolveSymbol`, `getBars`, plus optional `getQuotes`,
 * `getMarks`, `getDepth`, `subscribeBars`) as the primary internal standard
 * for K-lines and market data feeds.
 *
 * Every K-line source runs through one of two engines underneath this contract:
 *  - `ScriptDatafeed` (shipped official scripts in `default/datafeeds/*.ts`
 *    plus user Workspace hot scrapers)
 *  - `UtaDatafeed` (live authenticated broker accounts)
 *
 * Cross-source federation uses `sourceId|nativeSymbol` (matching existing
 * `barId` / `aliceId` conventions so CCXT derivatives containing `:` never
 * collide). Inside any single `Datafeed`, methods only receive that feed's
 * own clean `nativeSymbol`.
 */

import type { AssetClass } from '../aggregate-search.js'
import type { BarCapability } from '../bars/types.js'
import type { BarQuality } from '../bars/quality.js'

// ==================== resolutions & source kinds ====================

export type ResolutionString = '1' | '5' | '15' | '30' | '60' | '240' | '1D' | '1W'

export type DatafeedKind = 'vendor' | 'uta' | 'custom'

export type DataStatus = 'streaming' | 'endofday' | 'delayed_streaming'

// ==================== TradingView core payloads ====================

export interface ExchangeDescriptor {
  value: string
  name: string
  desc: string
}

export interface SymbolTypeDescriptor {
  name: string
  value: string
}

/** TradingView `/config` payload. */
export interface DatafeedConfiguration {
  supported_resolutions: ResolutionString[]
  supports_search: boolean
  supports_group_request?: boolean
  supports_marks?: boolean
  supports_timescale_marks?: boolean
  supports_time?: boolean
  supports_quotes?: boolean
  supports_depth?: boolean
  supports_options?: boolean
  supports_scanner?: boolean
  scanner_presets?: string[]
  exchanges?: ExchangeDescriptor[]
  symbols_types?: SymbolTypeDescriptor[]
}

/** TradingView `/search` hit (+ optional OpenAlice federation fields). */
export interface SearchSymbolResultItem {
  /** Native symbol understood by the owning Datafeed (e.g. `AAPL`, `1.600519`, `BTC/USDT:USDT`). */
  symbol: string
  /** Federated identifier (`sourceId|nativeSymbol`) when returned by DatafeedRegistry. */
  full_name: string
  description: string
  /** Owning feed id (e.g. `yfinance`, `eastmoney`, `alpaca-paper`). */
  exchange: string
  ticker: string
  /** TradingView symbol type (`stock`, `crypto`, `forex`, `commodity`, `futures`, `index`, ...). */
  type: string
  /** Optional OpenAlice provenance metadata (non-breaking for UDF clients). */
  assetClass?: AssetClass | 'unknown'
  barCapability?: BarCapability
  sourceKind?: DatafeedKind
  /** True when the candidate came from an explicit Project-level asset binding. */
  bound?: boolean
}

/** TradingView `/symbols` (`LibrarySymbolInfo`) payload (+ optional OpenAlice provenance). */
export interface LibrarySymbolInfo {
  name: string
  ticker: string
  full_name: string
  description: string
  type: string
  exchange: string
  listed_exchange: string
  timezone: string
  session: string
  minmov: number
  pricescale: number
  has_intraday: boolean
  has_daily: boolean
  has_weekly_and_monthly: boolean
  supported_resolutions: ResolutionString[]
  data_status?: DataStatus
  /** OpenAlice federation provenance (stripped by `toUdfSymbolInfo` if strict UDF needed). */
  sourceId: string
  nativeSymbol: string
  assetClass?: AssetClass | 'unknown'
  barCapability?: BarCapability
  sourceKind?: DatafeedKind
}

/** Row-shaped OHLCV bar following TradingView JS Datafeed conventions. */
export interface DatafeedBar {
  /** Bar timestamp in Unix milliseconds (ascending). */
  time: number
  open: number
  high: number
  low: number
  close: number
  volume?: number | null
  /** Optional canonical YYYY-MM-DD / ISO date string preserved for calendar daily/weekly bars. */
  date?: string
}

/** TradingView `getBars` window parameters. */
export interface PeriodParams {
  /** Inclusive lower bound in Unix seconds. */
  from: number
  /** Inclusive upper bound in Unix seconds. */
  to: number
  /** Maximum number of most-recent bars to return (anchored to `to`). */
  countBack?: number
  firstDataRequest?: boolean
  /**
   * Optional explicit calendar-day bounds (`YYYY-MM-DD`) when the caller
   * originated from a date-bounded request (e.g. `/api/bars` or `getMarketBars`).
   * Lets special-case adapters enforce strict inclusive calendar-day filtering
   * without losing date-only vs intraday-instant intent.
   */
  explicitStartDate?: string
  explicitEndDate?: string
}

/** TradingView `getBars` result envelope. */
export interface HistoryResult {
  bars: DatafeedBar[]
  noData: boolean
  /** Unix seconds of the next available bar prior to `from` when `noData` is true. */
  nextTime?: number
  /** Optional quality audit computed before count truncation. */
  quality?: BarQuality
}

// ==================== optional extension payloads ====================

export interface QuoteData {
  s: 'ok' | 'error'
  /** Symbol name (`sourceId|nativeSymbol` at registry level, `nativeSymbol` inside a feed). */
  n: string
  v: Record<string, unknown>
}

export interface BarMark {
  id: string | number
  /** Unix seconds. */
  time: number
  color: string
  text: string
  label: string
  labelFontColor: string
  minSize: number
}

export interface DepthLevel {
  price: number
  volume: number
}

export interface DepthSnapshot {
  snapshot: boolean
  asks: DepthLevel[]
  bids: DepthLevel[]
}

export interface OptionContractQuote {
  contractSymbol: string
  /** Federated barId (`sourceId|contractSymbol`) populated by DatafeedRegistry for direct K-line drill-down. */
  barId?: string
  underlyingSymbol: string
  /** ISO calendar date (`YYYY-MM-DD`). */
  expiration: string
  /** Optional Unix seconds expiration timestamp (used by Yahoo `date=` queries). */
  expirationTimestamp?: number
  strike: number
  optionType: 'call' | 'put'
  /** Shares/coins represented by 1 contract (100 for US equities, 1 for Deribit crypto). */
  contractSize: number
  currency?: string
  bid?: number | null
  ask?: number | null
  mark?: number | null
  last?: number | null
  volume?: number | null
  openInterest?: number | null
  /** Implied volatility as decimal (e.g. `0.42` for 42%). */
  impliedVolatility?: number | null
  inTheMoney?: boolean
  delta?: number | null
  gamma?: number | null
  theta?: number | null
  vega?: number | null
  rho?: number | null
}

export interface OptionChainSnapshot {
  sourceId: string
  underlyingSymbol: string
  underlyingPrice: number | null
  currency?: string
  /** All available expiration dates (`YYYY-MM-DD`, sorted ascending). */
  expirations: string[]
  /** Active expiration date returned in `contracts` (or `null` when empty). */
  selectedExpiration: string | null
  contracts: OptionContractQuote[]
  asOf: string
}

export interface GetOptionChainOpts {
  /** Optional specific expiration date (`YYYY-MM-DD`) to fetch. */
  expiration?: string
  assetClass?: AssetClass
  /** Optional explicit owning feed id (`sourceId`). */
  sourceId?: string
}

export type DatafeedScanPreset =
  | 'gainers'
  | 'losers'
  | 'active'
  | 'growth_tech'
  | 'small_caps'
  | 'undervalued_growth'
  | 'undervalued_large'
  | 'crypto_top'
  | (string & {})

export type DatafeedScanSortBy =
  | 'change_pct'
  | 'dollar_volume'
  | 'volume'
  | 'relative_volume'
  | 'market_cap'
  | 'price'

export interface DatafeedScanRequest {
  sourceId?: string
  preset?: DatafeedScanPreset
  assetClass?: AssetClass
  sortBy?: DatafeedScanSortBy
  sortOrder?: 'asc' | 'desc'
  limit?: number
}

export interface DatafeedScanRow {
  /** Federated barId (`${sourceId}|${nativeSymbol}`) stamped by DatafeedRegistry for 1-click K-line drill-down. */
  barId: string
  sourceId: string
  /** Clean display ticker (e.g. `NVDA`, `000858.SZ`, `600519.SH`, `BTC-USD`). */
  symbol: string
  /** Feed-native symbol passed to `getBars` / `getQuotes` (e.g. `NVDA`, `0.000858`, `1.600519`, `BTC-USD`). */
  nativeSymbol: string
  name: string | null
  assetClass: AssetClass
  exchange?: string | null
  price: number | null
  change: number | null
  /** Percentage points! e.g. `22.83` = `+22.83%`, `-4.15` = `-4.15%` (NEVER 0.2283 ratio). */
  changePct: number | null
  volume: number | null
  dollarVolume: number | null
  relativeVolume: number | null
  marketCap?: number | null
  high?: number | null
  low?: number | null
  open?: number | null
  prevClose?: number | null
  turnoverPct?: number | null
}

export interface DatafeedScanResult {
  sourceId: string
  preset: string
  asOf: string
  totalCount?: number
  rows: DatafeedScanRow[]
}

// ==================== Datafeed interface ====================

export interface ResolveSymbolHint {
  assetClass?: AssetClass
}

export interface SearchSymbolsOpts {
  symbolType?: string
  limit?: number
}

/**
 * Core TradingView-native Datafeed interface implemented by every bar source.
 */
export interface Datafeed {
  readonly id: string
  readonly kind: DatafeedKind
  readonly displayName?: string
  readonly barCapability?: BarCapability

  getConfig(): Promise<DatafeedConfiguration>

  searchSymbols(
    userInput: string,
    opts?: SearchSymbolsOpts,
  ): Promise<SearchSymbolResultItem[]>

  resolveSymbol(
    nativeSymbol: string,
    hint?: ResolveSymbolHint,
  ): Promise<LibrarySymbolInfo>

  getBars(
    symbolInfo: LibrarySymbolInfo,
    resolution: ResolutionString,
    periodParams: PeriodParams,
  ): Promise<HistoryResult>

  // Optional extension hooks (feeds opt in via `getConfig()` capability flags)
  getQuotes?(nativeSymbols: string[]): Promise<QuoteData[]>
  getMarks?(
    symbolInfo: LibrarySymbolInfo,
    from: number,
    to: number,
    resolution: ResolutionString,
  ): Promise<BarMark[]>
  getDepth?(symbolInfo: LibrarySymbolInfo): Promise<DepthSnapshot>
  getOptionChain?(
    underlyingSymbol: string,
    opts?: { expiration?: string; assetClass?: AssetClass },
  ): Promise<OptionChainSnapshot>
  scan?(req: Omit<DatafeedScanRequest, 'sourceId'>): Promise<DatafeedScanResult>
  subscribeBars?(
    symbolInfo: LibrarySymbolInfo,
    resolution: ResolutionString,
    onTick: (bar: DatafeedBar) => void,
    subscriberUID: string,
  ): (() => void) | Promise<() => void>
}

/**
 * Dynamic provider for runtime-mutable Datafeeds (e.g. live UTA broker accounts
 * that connect/disconnect while the server is running).
 */
export interface DynamicDatafeedProvider {
  readonly id: string
  listFeeds(): Promise<Datafeed[]>
  getFeed(sourceId: string): Promise<Datafeed | undefined>
  /** Optional bulk federated search across all accounts owned by this provider. */
  searchAll?(userInput: string, opts?: SearchSymbolsOpts): Promise<SearchSymbolResultItem[]>
}

export interface DatafeedHealthError {
  readonly method: string
  readonly symbol?: string
  readonly resolution?: string
  readonly message: string
  readonly stderr?: string
  readonly exitCode?: number | null
  readonly timedOut?: boolean
  readonly at: string
}

export interface DatafeedHealth {
  readonly status: 'unknown' | 'healthy' | 'broken'
  readonly consecutiveFailures: number
  readonly lastOkAt?: string
  readonly lastErrorAt?: string
  readonly lastDurationMs?: number
  readonly lastError?: DatafeedHealthError
}

export interface DatafeedSourceDescriptor {
  id: string
  kind: DatafeedKind
  displayName: string
  override: boolean
  barCapability?: BarCapability
  supported_resolutions: ResolutionString[]
  supports_search: boolean
  supports_quotes: boolean
  supports_marks: boolean
  supports_depth: boolean
  supports_options: boolean
  supports_scanner: boolean
  scanner_presets?: string[]
  health?: DatafeedHealth
}

export interface FederatedSearchOpts {
  type?: string
  /** Optional owning feed id (`sourceId`) to scope search to a single Datafeed. */
  exchange?: string
  limit?: number
}

export interface DatafeedRegistry {
  register(feed: Datafeed, opts?: { override?: boolean }): void
  unregister(id: string): boolean
  registerDynamicProvider(provider: DynamicDatafeedProvider): void
  resolveFeed(sourceId: string): Promise<Datafeed | undefined>
  listSources(): Promise<DatafeedSourceDescriptor[]>

  // Unified health telemetry across all feeds (official scripts, custom scripts, UTA)
  getHealth(sourceId: string): DatafeedHealth
  recordHealthOk(sourceId: string, durationMs: number): void
  recordHealthError(sourceId: string, error: DatafeedHealthError, durationMs?: number): void
  clearHealth(sourceId: string): void

  // Federated TradingView Datafeed API
  getConfig(): Promise<DatafeedConfiguration>
  searchSymbols(query: string, opts?: FederatedSearchOpts): Promise<SearchSymbolResultItem[]>
  resolveSymbol(symbol: string, hint?: ResolveSymbolHint): Promise<LibrarySymbolInfo>
  getBars(
    symbolOrInfo: string | LibrarySymbolInfo,
    resolution: ResolutionString,
    periodParams: PeriodParams,
    hint?: ResolveSymbolHint,
  ): Promise<{ symbolInfo: LibrarySymbolInfo; result: HistoryResult }>
  getQuotes(symbols: string[]): Promise<QuoteData[]>
  getOptionChain(underlyingSymbol: string, opts?: GetOptionChainOpts): Promise<OptionChainSnapshot>
  scan(req?: DatafeedScanRequest): Promise<DatafeedScanResult>
}
