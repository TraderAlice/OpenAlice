/**
 * Special-case DynamicDatafeedProvider wrapping OpenAlice's UTA broker gateway.
 *
 * Each bar-capable UTA account (CCXT, Alpaca, Longbridge, LeverUp, ...) is
 * projected as a live TradingView-native `Datafeed` whose `id` is the UTA
 * account's `sourceId`. Accounts that do not advertise historical-bar support
 * (e.g. order-only IBKR) are excluded from search and rejected loudly on fetch.
 */

import type { Bar, BarParams } from '@traderalice/uta-protocol'
import type { AssetClass } from '../../aggregate-search.js'
import { inspectBarQuality, invalidOhlcFields } from '../../bars/quality.js'
import {
  formatBarId,
  parseBarId,
  type BarCapability,
  type UtaBarGateway,
} from '../../bars/types.js'
import type {
  Datafeed,
  DatafeedBar,
  DatafeedConfiguration,
  DynamicDatafeedProvider,
  HistoryResult,
  LibrarySymbolInfo,
  PeriodParams,
  ResolutionString,
  ResolveSymbolHint,
  SearchSymbolResultItem,
  SearchSymbolsOpts,
} from '../types.js'
import {
  isDailyOrWeeklyResolution,
  resolutionToInterval,
  SUPPORTED_RESOLUTIONS,
} from '../udf.js'

function secTypeToAssetClass(secType: string | undefined): AssetClass | 'unknown' {
  switch ((secType ?? '').toUpperCase()) {
    case 'STK': case 'ETF': case 'WAR': return 'equity'
    case 'CRYPTO': case 'CRYPTO_PERP': return 'crypto'
    case 'CASH': return 'currency'
    case 'FUT': case 'FOP': case 'CMDTY': return 'commodity'
    default: return 'unknown'
  }
}

function assetClassToTvType(assetClass: AssetClass | 'unknown'): string {
  switch (assetClass) {
    case 'equity': return 'stock'
    case 'crypto': return 'crypto'
    case 'currency': return 'forex'
    case 'commodity': return 'futures'
    default: return 'stock'
  }
}

function dateOfBrokerBar(bar: Bar, resolution: ResolutionString): string {
  const iso = new Date(bar.timestamp).toISOString()
  if (isDailyOrWeeklyResolution(resolution)) return iso.slice(0, 10)
  return iso
}

function isFullBar(d: Record<string, unknown>): boolean {
  return invalidOhlcFields(d).length === 0
}

function buildUtaSymbolInfo(
  sourceId: string,
  nativeSymbol: string,
  assetClass: AssetClass | 'unknown',
  barCapability: BarCapability,
): LibrarySymbolInfo {
  const barId = formatBarId(sourceId, nativeSymbol)
  const is24x7 = assetClass === 'crypto' || assetClass === 'currency' || nativeSymbol.includes('/')
  return {
    name: nativeSymbol,
    ticker: barId,
    full_name: barId,
    description: `${nativeSymbol} (${sourceId})`,
    type: assetClassToTvType(assetClass),
    exchange: sourceId,
    listed_exchange: sourceId,
    timezone: is24x7 ? 'Etc/UTC' : 'America/New_York',
    session: is24x7 ? '24x7' : '0930-1600',
    minmov: 1,
    pricescale: is24x7 ? 10000 : 100,
    has_intraday: true,
    has_daily: true,
    has_weekly_and_monthly: true,
    supported_resolutions: [...SUPPORTED_RESOLUTIONS],
    data_status: barCapability === 'realtime' ? 'streaming' : 'delayed_streaming',
    sourceId,
    nativeSymbol,
    assetClass,
    barCapability,
    sourceKind: 'uta',
  }
}

function createUtaAccountDatafeed(
  sourceId: string,
  utaManager: UtaBarGateway,
  declaredCapability?: BarCapability,
): Datafeed {
  return {
    id: sourceId,
    kind: 'uta',
    displayName: sourceId,
    barCapability: declaredCapability ?? 'realtime',

    async getConfig(): Promise<DatafeedConfiguration> {
      return {
        supported_resolutions: [...SUPPORTED_RESOLUTIONS],
        supports_search: true,
        supports_group_request: false,
        supports_marks: false,
        supports_timescale_marks: false,
        supports_time: true,
        supports_quotes: false,
        supports_depth: false,
        exchanges: [{ value: sourceId, name: sourceId, desc: `${sourceId} (broker)` }],
      }
    },

    async searchSymbols(userInput: string, opts?: SearchSymbolsOpts): Promise<SearchSymbolResultItem[]> {
      const capabilityAware = typeof utaManager.getBarCapabilities === 'function'
      const [hits, caps] = await Promise.all([
        utaManager.searchContracts(userInput),
        utaManager.getBarCapabilities?.() ?? Promise.resolve<Record<string, BarCapability>>({}),
      ])
      const cap = caps[sourceId]
      if (capabilityAware && !cap) return []
      const effectiveCap: BarCapability = cap ?? declaredCapability ?? 'realtime'
      const out: SearchSymbolResultItem[] = []
      const seen = new Set<string>()
      for (const hit of hits) {
        if (hit.source !== sourceId) continue
        const barId = hit.contract.aliceId
        if (!barId || seen.has(barId)) continue
        const parsed = parseBarId(barId)
        const symbol = (hit.contract.symbol || hit.contract.localSymbol || '').trim()
        if (!parsed || parsed.nativeSymbol === '-1' || !symbol) continue
        seen.add(barId)
        const assetClass = hit.assetClass ?? secTypeToAssetClass(hit.contract.secType)
        const tvType = assetClassToTvType(assetClass)
        if (opts?.symbolType && opts.symbolType !== tvType && opts.symbolType !== assetClass) continue
        out.push({
          symbol: parsed.nativeSymbol,
          full_name: barId,
          description: symbol,
          exchange: sourceId,
          ticker: barId,
          type: tvType,
          assetClass,
          barCapability: effectiveCap,
          sourceKind: 'uta',
        })
      }
      return opts?.limit != null ? out.slice(0, opts.limit) : out
    },

    async resolveSymbol(nativeSymbol: string, hint?: ResolveSymbolHint): Promise<LibrarySymbolInfo> {
      const barId = formatBarId(sourceId, nativeSymbol)
      const caps = (await utaManager.getBarCapabilities?.(barId)) ?? {}
      const cap = caps[sourceId] ?? declaredCapability ?? 'realtime'
      return buildUtaSymbolInfo(sourceId, nativeSymbol, hint?.assetClass ?? 'unknown', cap)
    },

    async getBars(
      symbolInfo: LibrarySymbolInfo,
      resolution: ResolutionString,
      periodParams: PeriodParams,
    ): Promise<HistoryResult> {
      const barId = formatBarId(sourceId, symbolInfo.nativeSymbol)
      const acct = await utaManager.get(sourceId)
      if (!acct) throw new Error(`UTA source "${sourceId}" not found for barId "${barId}"`)
      const caps: Record<string, BarCapability> = (await utaManager.getBarCapabilities?.(barId)) ?? {}
      const cap = caps[sourceId]
      if (utaManager.getBarCapabilities && !cap) {
        throw new Error(`UTA source "${sourceId}" does not advertise historical-bar support.`)
      }
      const interval = resolutionToInterval(resolution)
      const start = periodParams.explicitStartDate
        ? new Date(periodParams.explicitStartDate)
        : Number.isFinite(periodParams.from) && periodParams.from > 0
          ? new Date(periodParams.from * 1000)
          : undefined
      const end = periodParams.explicitEndDate
        ? new Date(`${periodParams.explicitEndDate}T23:59:59.999Z`)
        : Number.isFinite(periodParams.to) && periodParams.to > 0 && !periodParams.firstDataRequest
          ? new Date(periodParams.to * 1000)
          : undefined
      const params: BarParams = {
        interval,
        start,
        end,
        limit: periodParams.countBack,
      }
      const wireBars = await acct.getHistorical({ aliceId: barId }, params)

      const shaped = wireBars.map((b) => {
        const date = dateOfBrokerBar(b, resolution)
        const time = new Date(b.timestamp).getTime()
        return {
          date,
          time: Number.isFinite(time) ? time : 0,
          open: Number(b.open),
          high: Number(b.high),
          low: Number(b.low),
          close: Number(b.close),
          volume: b.volume === '' || b.volume == null ? null : Number(b.volume),
        }
      })

      const bounded = shaped.filter((bar) => {
        if (periodParams.explicitStartDate && bar.date.slice(0, 10) < periodParams.explicitStartDate) return false
        if (periodParams.explicitEndDate && bar.date.slice(0, 10) > periodParams.explicitEndDate) return false
        if (!periodParams.explicitStartDate && !periodParams.explicitEndDate && !periodParams.firstDataRequest && Number.isFinite(periodParams.from) && Number.isFinite(periodParams.to)) {
          if (bar.time < periodParams.from * 1000) return false
          if (bar.time > periodParams.to * 1000 + (isDailyOrWeeklyResolution(resolution) ? 86_399_999 : 0)) return false
        }
        return true
      })

      const quality = inspectBarQuality(bounded as unknown as Array<Record<string, unknown>>)
      const valid: DatafeedBar[] = bounded
        .filter((row) => isFullBar(row as unknown as Record<string, unknown>))
        .map((row) => ({
          time: row.time,
          date: row.date,
          open: row.open,
          high: row.high,
          low: row.low,
          close: row.close,
          volume: row.volume,
        }))
        .sort((a, b) => (a.date && b.date ? a.date.localeCompare(b.date) : a.time - b.time))

      const out = periodParams.countBack != null && valid.length > periodParams.countBack
        ? valid.slice(-periodParams.countBack)
        : valid

      return {
        bars: out,
        noData: out.length === 0,
        quality,
      }
    },
  }
}

export function createUtaDatafeedProvider(utaManager: UtaBarGateway): DynamicDatafeedProvider {
  return {
    id: 'uta-brokers',

    async listFeeds(): Promise<Datafeed[]> {
      if (typeof utaManager.getBarCapabilities !== 'function') return []
      try {
        const caps = await utaManager.getBarCapabilities()
        return Object.entries(caps).map(([sourceId, cap]) =>
          createUtaAccountDatafeed(sourceId, utaManager, cap),
        )
      } catch {
        return []
      }
    },

    async getFeed(sourceId: string): Promise<Datafeed | undefined> {
      const exists = await utaManager.has(sourceId)
      if (!exists) return undefined
      let cap: BarCapability | undefined
      try {
        const caps = await utaManager.getBarCapabilities?.()
        cap = caps?.[sourceId]
      } catch {
        // Defer capability rejection to getBars so the error message stays loud and explicit.
      }
      return createUtaAccountDatafeed(sourceId, utaManager, cap)
    },

    async searchAll(userInput: string, opts?: SearchSymbolsOpts): Promise<SearchSymbolResultItem[]> {
      const capabilityAware = typeof utaManager.getBarCapabilities === 'function'
      const [hitsRes, capsRes] = await Promise.allSettled([
        utaManager.searchContracts(userInput),
        utaManager.getBarCapabilities?.() ?? Promise.resolve<Record<string, BarCapability>>({}),
      ])
      if (hitsRes.status !== 'fulfilled') return []
      const caps: Record<string, BarCapability> = capsRes.status === 'fulfilled' ? capsRes.value : {}
      const out: SearchSymbolResultItem[] = []
      const seen = new Set<string>()
      for (const hit of hitsRes.value) {
        const barId = hit.contract.aliceId
        if (!barId || seen.has(barId)) continue
        const parsed = parseBarId(barId)
        const symbol = (hit.contract.symbol || hit.contract.localSymbol || '').trim()
        const cap = caps[hit.source]
        if ((capabilityAware && (!cap || capsRes.status !== 'fulfilled')) || !parsed || parsed.nativeSymbol === '-1' || !symbol) {
          continue
        }
        seen.add(barId)
        const effectiveCap: BarCapability = cap ?? 'realtime'
        const assetClass = hit.assetClass ?? secTypeToAssetClass(hit.contract.secType)
        const tvType = assetClassToTvType(assetClass)
        if (opts?.symbolType && opts.symbolType !== tvType && opts.symbolType !== assetClass) continue
        out.push({
          symbol,
          full_name: barId,
          description: symbol,
          exchange: hit.source,
          ticker: barId,
          type: tvType,
          assetClass,
          barCapability: effectiveCap,
          sourceKind: 'uta',
        })
      }
      return out
    },
  }
}
