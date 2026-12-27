// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '../i18n'
import { NewsPage } from './NewsPage'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  watchlist: [{ assetClass: 'equity', symbol: '600519.SH', addedAt: 1 }],
}))

vi.mock('../api', () => ({ api: { news: { list: mocks.list } } }))
vi.mock('../tabs/watchlist-store', () => ({
  useWatchlist: (selector: (state: { entries: typeof mocks.watchlist }) => unknown) =>
    selector({ entries: mocks.watchlist }),
}))

class MockEventSource {
  static latest: MockEventSource | null = null
  private listeners = new Map<string, Set<(e: MessageEvent) => void>>()
  onerror: (() => void) | null = null

  constructor(_url: string) {
    MockEventSource.latest = this
  }

  addEventListener(type: string, cb: EventListener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(cb as (e: MessageEvent) => void)
  }

  removeEventListener(type: string, cb: EventListener) {
    this.listeners.get(type)?.delete(cb as (e: MessageEvent) => void)
  }

  emit(type: string, payload: unknown) {
    const evt = { data: typeof payload === 'string' ? payload : JSON.stringify(payload) } as MessageEvent
    for (const cb of this.listeners.get(type) ?? []) cb(evt)
  }

  close() {}
}

function RoutedNewsPage() {
  const [search] = useSearchParams()
  return (
    <NewsPage
      spec={{
        kind: 'news',
        params: {
          category: search.get('category') ?? undefined,
          view: search.get('view') ?? undefined,
        },
      }}
    />
  )
}

beforeEach(async () => {
  MockEventSource.latest = null
  vi.stubGlobal('EventSource', MockEventSource)
  await i18n.changeLanguage('en')
  mocks.list.mockResolvedValue({
    items: [
      {
        id: 1,
        time: '2026-12-20T10:00:00.000Z',
        title: '贵州茅台中期特别分红实施',
        content: '每股派发现金红利',
        source: 'cls',
        link: 'https://example.com/1',
        categories: 'a-shares',
        symbols: ['600519'],
        importance: 'important',
        sentiment: 'positive',
      },
      {
        id: 2,
        time: '2026-12-20T09:00:00.000Z',
        title: 'General macro note',
        content: 'Neutral routine summary',
        source: 'fed',
        link: null,
        categories: 'macro',
        symbols: [],
        importance: 'normal',
        sentiment: null,
      },
    ],
    count: 2,
    lookback: '24h',
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('NewsPage structured hot-scraper metadata and live SSE stream', () => {
  it('filters Watchlist and Important views using structured symbols and importance', async () => {
    render(
      <MemoryRouter initialEntries={['/market/news?view=watchlist']}>
        <RoutedNewsPage />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: '贵州茅台中期特别分红实施' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'General macro note' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Important' }))
    expect(await screen.findByRole('heading', { name: '贵州茅台中期特别分红实施' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'General macro note' })).toBeNull()
  })

  it('queues incoming SSE dispatches behind a floating banner when scrolled down and reveals on click', async () => {
    render(
      <MemoryRouter initialEntries={['/market/news']}>
        <RoutedNewsPage />
      </MemoryRouter>,
    )

    await screen.findByRole('heading', { name: '贵州茅台中期特别分红实施' })
    expect(MockEventSource.latest).not.toBeNull()

    // Scroll down past threshold so reading isn't interrupted
    const stream = screen.getByLabelText('News stream')
    Object.defineProperty(stream, 'scrollTop', { value: 240, writable: true })
    fireEvent.scroll(stream)

    act(() => {
      MockEventSource.latest!.emit('ready', { ok: true })
      MockEventSource.latest!.emit('news', {
        id: 3,
        time: '2026-12-20T10:05:00.000Z',
        title: 'Breaking FOMC Flash',
        content: 'Emergency statement',
        source: 'jin10',
        link: null,
        categories: 'macro',
        symbols: [],
        importance: 'important',
      })
    })

    // Not yet inserted while scrolled down; floating banner appears instead
    expect(screen.queryByRole('heading', { name: 'Breaking FOMC Flash' })).toBeNull()
    const bannerBtn = await screen.findByRole('button', { name: /1 new dispatch/i })
    fireEvent.click(bannerBtn)

    expect(await screen.findByRole('heading', { name: 'Breaking FOMC Flash' })).toBeTruthy()
  })
})
