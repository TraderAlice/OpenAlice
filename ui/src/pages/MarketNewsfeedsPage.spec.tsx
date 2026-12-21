// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '../i18n'
import { useNewsfeedCatalogStore } from '../live/newsfeed-catalog'
import { useWorkspace } from '../tabs/store'
import { MarketNewsfeedsPage } from './MarketNewsfeedsPage'

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  toggleSource: vi.fn().mockResolvedValue({ ok: true }),
  pullSource: vi.fn().mockResolvedValue({ ok: true, id: 'cls', fetched: 12, ingested: 4, durationMs: 180 }),
  verifySource: vi.fn().mockResolvedValue({
    ok: true,
    report: {
      passed: true,
      entry: 'cls.ts',
      mode: 'poll',
      checks: [{ name: 'poll', status: 'pass', durationMs: 145, message: 'ok' }],
      itemCount: 12,
      sampleItems: [],
    },
  }),
  upsertRss: vi.fn().mockResolvedValue({ ok: true }),
  removeRss: vi.fn().mockResolvedValue({ ok: true, removed: true }),
  updateSettings: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('../api/newsfeed', () => ({
  newsfeedApi: mocks,
}))

vi.mock('../components/workspace/api', () => ({
  listWorkspaces: vi.fn().mockResolvedValue([
    { id: 'ws-research', tag: 'Research', displayName: 'Research Desk', dir: '/tmp/ws-research' },
  ]),
}))

const SAMPLE_CATALOG = {
  enabled: true,
  intervalMinutes: 10,
  retentionDays: 7,
  maxInMemory: 2000,
  sources: [
    {
      id: 'cls',
      origin: 'builtin' as const,
      displayName: 'CLS Telegraph (财联社电报)',
      description: '7×24 China & global market telegraph',
      mode: 'poll' as const,
      pollIntervalMs: 60_000,
      categories: ['a-shares', 'macro'],
      supportsSearch: false,
      supportsWatchlist: false,
      enabled: true,
      active: true,
      overridden: false,
      entry: 'default/newsfeeds/cls.ts',
      health: { status: 'healthy' as const, consecutiveFailures: 0, lastItemCount: 20 },
    },
  ],
  rssFeeds: [
    {
      id: 'rss:fed',
      source: 'fed',
      name: 'Federal Reserve Press',
      url: 'https://www.federalreserve.gov/feeds/press_all.xml',
      categories: ['macro'],
      enabled: true,
      active: true,
      health: { status: 'healthy' as const, consecutiveFailures: 0 },
    },
  ],
}

beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage('en')
  mocks.catalog.mockResolvedValue(SAMPLE_CATALOG)
  useNewsfeedCatalogStore.setState({
    ...SAMPLE_CATALOG,
    loading: false,
    loaded: true,
    error: null,
    lastFetchedAt: Date.now(),
  })
  useWorkspace.setState({
    tabs: {},
    tree: { kind: 'leaf', group: { id: 'g1', tabIds: [], activeTabId: null } },
    focusedGroupId: 'g1',
    selectedSidebar: null,
  })
})

afterEach(cleanup)

describe('MarketNewsfeedsPage', () => {
  it('renders official script newsfeeds and RSS subscriptions, verifies/pulls scripts, and validates new RSS URLs', async () => {
    render(<MarketNewsfeedsPage />)

    expect(screen.getByText('CLS Telegraph (财联社电报)')).toBeTruthy()
    expect(screen.getByText('Federal Reserve Press')).toBeTruthy()

    // Pull a script source
    fireEvent.click(screen.getByRole('button', { name: 'Pull CLS Telegraph (财联社电报)' }))
    await waitFor(() => expect(mocks.pullSource).toHaveBeenCalledWith('cls'))
    expect(await screen.findByText(/Pulled 12 \(4 new\)/)).toBeTruthy()

    // Verify a script source
    fireEvent.click(screen.getByRole('button', { name: 'Verify CLS Telegraph (财联社电报)' }))
    await waitFor(() => expect(mocks.verifySource).toHaveBeenCalledWith('cls', {}))
    expect(await screen.findByText(/Passed — 12 articles/)).toBeTruthy()

    // Validate RSS URL before adding
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'ECB Press' } })
    fireEvent.change(screen.getByLabelText('Source tag'), { target: { value: 'ecb' } })
    const urlInput = screen.getByLabelText('Feed URL')
    fireEvent.change(urlInput, { target: { value: 'invalid-url' } })
    fireEvent.blur(urlInput)

    expect(urlInput.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toContain('Enter a valid http:// or https:// feed URL.')

    fireEvent.change(urlInput, { target: { value: 'https://www.ecb.europa.eu/rss/press.html' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add feed' }))
    await waitFor(() =>
      expect(mocks.upsertRss).toHaveBeenCalledWith({
        name: 'ECB Press',
        source: 'ecb',
        url: 'https://www.ecb.europa.eu/rss/press.html',
        enabled: true,
      }),
    )
  })
})
