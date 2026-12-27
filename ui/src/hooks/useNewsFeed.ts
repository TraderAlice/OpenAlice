import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '../api'
import type { NewsQuery } from '../api/news'
import type { NewsArticle } from '../api/types'

const REFRESH_MS = 60_000
const MAX_CLIENT_BUFFER = 300

type Load = (isRefresh: boolean) => void

export interface UseNewsFeed {
  articles: NewsArticle[]
  sources: string[]
  loading: boolean
  refreshing: boolean
  loadError: string | null
  liveConnected: boolean
  liveIncoming: NewsArticle[]
  flushLiveIncoming: () => void
  refresh: () => void
  retry: () => void
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function articleIdentity(article: NewsArticle): string {
  if (typeof article.id === 'number') return `id:${article.id}`
  return `${article.time}-${article.link ?? article.title}`
}

function mergeSources(current: string[], articles: NewsArticle[]): string[] {
  const next = new Set(current)
  for (const article of articles) {
    if (article.source) next.add(article.source)
  }
  return [...next]
}

function matchesLiveQuery(article: NewsArticle, query: NewsQuery): boolean {
  if (query.startTime) {
    const startMs = Date.parse(query.startTime)
    const artMs = Date.parse(article.time)
    if (Number.isFinite(startMs) && Number.isFinite(artMs) && artMs <= startMs) return false
  }
  if (query.source) {
    const allowed = new Set(query.source.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    const src = article.source?.toLowerCase()
    const feedId = article.feedId?.toLowerCase()
    if ((!src || !allowed.has(src)) && (!feedId || !allowed.has(feedId))) return false
  }
  const searchable = [
    article.title,
    article.content,
    article.categories ?? '',
    (article.symbols ?? []).join(','),
  ].join('\n').toLowerCase()

  if (query.keyword) {
    const kw = query.keyword.trim().toLowerCase()
    if (kw && !searchable.includes(kw)) return false
  }
  if (query.symbol) {
    const sym = query.symbol.trim().toLowerCase()
    if (sym) {
      const clean = sym.replace(/^[01]\./, '')
      const structMatch = (article.symbols ?? []).some((s) => {
        const low = s.toLowerCase()
        return low === sym || low === clean || low.replace(/\.(sh|sz|ss|bj|hk)$/i, '') === clean
      })
      if (!structMatch && !searchable.includes(sym)) return false
    }
  }
  return true
}

export function useNewsFeed(params: NewsQuery): UseNewsFeed {
  const [articles, setArticles] = useState<NewsArticle[]>([])
  const [liveIncoming, setLiveIncoming] = useState<NewsArticle[]>([])
  const [liveConnected, setLiveConnected] = useState(false)
  const [sources, setSources] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const mounted = useRef(false)
  const queryEpoch = useRef(0)
  const requestEpoch = useRef(0)
  const hasLoaded = useRef(false)
  const loadRef = useRef<Load>(() => undefined)
  const knownKeysRef = useRef<Set<string>>(new Set())

  const {
    lookback,
    limit,
    source,
    startTime,
    endTime,
    keyword,
    symbol,
  } = params

  const flushLiveIncoming = useCallback(() => {
    setLiveIncoming((pending) => {
      if (pending.length === 0) return pending
      setArticles((current) => {
        const seen = new Set(current.map(articleIdentity))
        const additions = pending.filter((a) => !seen.has(articleIdentity(a)))
        if (additions.length === 0) return current
        const merged = [...current, ...additions]
        return merged.length > MAX_CLIENT_BUFFER ? merged.slice(-MAX_CLIENT_BUFFER) : merged
      })
      return []
    })
  }, [])

  useEffect(() => {
    mounted.current = true
    const epoch = ++queryEpoch.current
    let disposed = false
    let activeController: AbortController | null = null
    const query: NewsQuery = {
      ...(lookback === undefined ? {} : { lookback }),
      ...(limit === undefined ? {} : { limit }),
      ...(source === undefined ? {} : { source }),
      ...(startTime === undefined ? {} : { startTime }),
      ...(endTime === undefined ? {} : { endTime }),
      ...(keyword === undefined ? {} : { keyword }),
      ...(symbol === undefined ? {} : { symbol }),
    }

    setLiveIncoming([])
    setLoading(true)
    setRefreshing(false)
    setLoadError(null)
    hasLoaded.current = false

    const load: Load = (isRefresh) => {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      const request = ++requestEpoch.current
      if (mounted.current && !disposed && epoch === queryEpoch.current) {
        setLoadError(null)
        if (isRefresh) setRefreshing(true)
        else setLoading(true)
      }

      void api.news.list(query, controller.signal).then((response) => {
        if (!mounted.current || disposed || epoch !== queryEpoch.current || request !== requestEpoch.current) return
        hasLoaded.current = true
        knownKeysRef.current = new Set(response.items.map(articleIdentity))
        setArticles(response.items)
        if (!isRefresh) setLiveIncoming([])
        setSources((current) => mergeSources(current, response.items))
        setLoadError(null)
      }).catch((cause: unknown) => {
        if (controller.signal.aborted) return
        if (!mounted.current || disposed || epoch !== queryEpoch.current || request !== requestEpoch.current) return
        if (!isRefresh) {
          knownKeysRef.current = new Set()
          setArticles([])
        }
        setLoadError(errorMessage(cause))
      }).finally(() => {
        if (!mounted.current || disposed || epoch !== queryEpoch.current || request !== requestEpoch.current) return
        setLoading(false)
        setRefreshing(false)
        if (activeController === controller) activeController = null
      })
    }

    loadRef.current = (isRefresh) => load(isRefresh)
    load(false)
    const interval = setInterval(() => { if (!activeController) load(true) }, REFRESH_MS)

    return () => {
      disposed = true
      activeController?.abort()
      mounted.current = false
      queryEpoch.current += 1
      requestEpoch.current += 1
      clearInterval(interval)
      loadRef.current = () => undefined
    }
  }, [lookback, limit, source, startTime, endTime, keyword, symbol])

  // Real-time SSE subscription (`/api/news/stream`) for active tail streams (disabled when endTime pins a historical window or on Electron app:// IPC)
  useEffect(() => {
    const isTestEnv = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test'
    if (endTime) {
      setLiveConnected(false)
      return
    }
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return
    if (window.location?.protocol === 'app:') return
    // In JSDOM unit tests, only connect if EventSource was explicitly stubbed/provided
    if (isTestEnv && typeof EventSource !== 'function') return

    let es: EventSource | null = null
    try {
      es = new EventSource('/api/news/stream')
    } catch {
      return
    }

    const activeQuery: NewsQuery = { lookback, limit, source, startTime, endTime, keyword, symbol }

    const onReady = () => {
      setLiveConnected(true)
    }

    const onNews = (event: MessageEvent) => {
      try {
        const incoming = JSON.parse(String(event.data)) as NewsArticle
        if (!incoming || typeof incoming.title !== 'string') return
        if (incoming.source) {
          setSources((current) => (current.includes(incoming.source!) ? current : [...current, incoming.source!]))
        }
        if (!matchesLiveQuery(incoming, activeQuery)) return
        const key = articleIdentity(incoming)
        if (knownKeysRef.current.has(key)) return
        knownKeysRef.current.add(key)
        setLiveIncoming((prev) => {
          if (prev.some((p) => articleIdentity(p) === key)) return prev
          return [...prev, incoming]
        })
      } catch {
        // Ignore malformed SSE payload
      }
    }

    es.addEventListener('ready', onReady)
    es.addEventListener('news', onNews as EventListener)
    es.onerror = () => {
      setLiveConnected(false)
    }

    return () => {
      setLiveConnected(false)
      es?.removeEventListener('ready', onReady)
      es?.removeEventListener('news', onNews as EventListener)
      es?.close()
    }
  }, [lookback, limit, source, startTime, endTime, keyword, symbol])

  const refresh = useCallback(() => {
    loadRef.current(hasLoaded.current)
  }, [])

  return {
    articles,
    sources,
    loading,
    refreshing,
    loadError,
    liveConnected,
    liveIncoming,
    flushLiveIncoming,
    refresh,
    retry: refresh,
  }
}
