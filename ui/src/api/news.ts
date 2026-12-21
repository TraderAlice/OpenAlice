import { fetchJson } from './client'
import type { NewsListResponse } from './types'
import type { AssetClass } from './market'

export interface NewsQuery {
  lookback?: string
  limit?: number
  source?: string
  startTime?: string
  endTime?: string
  keyword?: string
  symbol?: string
}

export interface WatchlistSyncEntry {
  assetClass: AssetClass
  symbol: string
  addedAt: number
}

export interface WatchlistSyncSnapshot {
  schemaVersion: 1
  entries: WatchlistSyncEntry[]
  dismissedBoundKeys: string[]
}

export const newsApi = {
  async list(params?: NewsQuery, signal?: AbortSignal): Promise<NewsListResponse> {
    const qs = new URLSearchParams()
    if (params?.lookback) qs.set('lookback', params.lookback)
    if (params?.limit != null) qs.set('limit', String(params.limit))
    if (params?.source) qs.set('source', params.source)
    if (params?.startTime) qs.set('startTime', params.startTime)
    if (params?.endTime) qs.set('endTime', params.endTime)
    if (params?.keyword) qs.set('keyword', params.keyword)
    if (params?.symbol) qs.set('symbol', params.symbol)
    const query = qs.toString()
    return fetchJson(`/api/news${query ? `?${query}` : ''}`, signal ? { signal } : undefined)
  },

  async getWatchlist(): Promise<WatchlistSyncSnapshot> {
    return fetchJson('/api/news/watchlist')
  },

  async putWatchlist(body: {
    entries: WatchlistSyncEntry[]
    dismissedBoundKeys: string[]
  }): Promise<WatchlistSyncSnapshot> {
    return fetchJson('/api/news/watchlist', {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },

  async mergeWatchlist(body: {
    entries: WatchlistSyncEntry[]
    dismissedBoundKeys: string[]
  }): Promise<WatchlistSyncSnapshot> {
    return fetchJson('/api/news/watchlist/merge', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
}
