import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NewsCollectorConfig } from '../../domain/news/config.js'
import {
  NewsCollectorStore,
  ProjectWatchlistStore,
  createScriptNewsfeedManager,
} from '../../domain/news/index.js'
import { createNewsRoutes } from './news.js'
import { createNewsfeedRoutes } from './newsfeed.js'

const SAMPLE_SCRIPT = `
  import { readFileSync } from 'node:fs'
  const req = JSON.parse(readFileSync(0, 'utf8'))
  if (req.method === 'getConfig') {
    console.log(JSON.stringify({ ok: true, data: { mode: 'poll', defaultPollMs: 60000, supports_search: true } }))
    process.exit(0)
  }
  if (req.method === 'poll') {
    console.log(JSON.stringify({
      ok: true,
      data: {
        items: [{
          id: 'n1',
          title: '茅台特别分红公告',
          content: '贵州茅台宣布特别现金分红方案',
          publishedAt: Date.now(),
          url: 'https://example.com/maotai-div',
          source: 'cls',
          categories: ['a-shares'],
          symbols: ['600519'],
          importance: 'important',
          sentiment: 'positive'
        }],
        nextPollMs: 60000
      }
    }))
    process.exit(0)
  }
  if (req.method === 'searchNews') {
    const sym = String(req.params?.symbol ?? 'AAPL')
    console.log(JSON.stringify({
      ok: true,
      data: {
        items: [{
          id: 's-' + sym,
          title: sym + ' Quarterly Earnings Beat',
          content: 'Strong revenue guidance',
          publishedAt: Date.now(),
          url: 'https://example.com/earn/' + sym,
          source: 'yfinance',
          categories: ['us'],
          symbols: [sym],
          importance: 'normal',
          sentiment: 'positive'
        }]
      }
    }))
    process.exit(0)
  }
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
`

describe('createNewsfeedRoutes and structured createNewsRoutes', () => {
  let dir: string
  let wsDir: string
  let builtinDir: string
  let newsStore: NewsCollectorStore
  let watchlistStore: ProjectWatchlistStore
  let newsConfig: NewsCollectorConfig

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-newsfeed-routes-'))
    wsDir = join(dir, 'ws')
    builtinDir = join(dir, 'builtin')
    await mkdir(join(wsDir, 'newsfeeds'), { recursive: true })
    await mkdir(builtinDir, { recursive: true })
    await writeFile(join(builtinDir, 'cls.ts'), SAMPLE_SCRIPT, 'utf8')
    await writeFile(join(wsDir, 'newsfeeds', 'custom.ts'), SAMPLE_SCRIPT, 'utf8')

    newsStore = new NewsCollectorStore({ logPath: join(dir, 'news.jsonl') })
    await newsStore.init()
    watchlistStore = new ProjectWatchlistStore(join(dir, 'watchlist.json'))
    await watchlistStore.load()

    newsConfig = {
      enabled: true,
      intervalMinutes: 10,
      maxInMemory: 500,
      retentionDays: 7,
      feeds: [
        {
          name: 'Federal Reserve Press',
          url: 'https://www.federalreserve.gov/feeds/press_all.xml',
          source: 'fed',
          categories: ['macro'],
          enabled: true,
        },
      ],
    }
  })

  afterEach(async () => {
    await newsStore.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('manages script & RSS newsfeeds over HTTP and serves structured metadata + Watchlist sync on /api/news', async () => {
    const manager = createScriptNewsfeedManager({
      filePath: join(dir, 'newsfeeds.json'),
      builtinDir,
      newsStore,
      getNewsConfig: () => newsConfig,
      resolveWorkspace: (id) => (id === 'ws-1' ? { id: 'ws-1', dir: wsDir, tag: 'Main' } : null),
    })
    await manager.reload()

    const nfApp = createNewsfeedRoutes({ scriptNewsfeedManager: manager })
    const newsApp = createNewsRoutes({ newsProvider: newsStore, watchlistStore })

    // 1. Catalog includes official built-in + RSS
    const catRes = await nfApp.request('/catalog')
    expect(catRes.status).toBe(200)
    const catBody = await catRes.json()
    expect(catBody.sources.some((s: { id: string }) => s.id === 'cls')).toBe(true)
    expect(catBody.rssFeeds).toHaveLength(1)

    // 2. Pull `cls` and inspect structured projection on GET /api/news
    const pullRes = await nfApp.request('/sources/cls/pull', { method: 'POST' })
    expect(pullRes.status).toBe(200)
    expect(await pullRes.json()).toMatchObject({ ok: true, fetched: 1, ingested: 1 })

    // Exact structured symbol filter (`1.600519` matches structured `600519` even without "1.600519" in text!)
    const listRes = await newsApp.request('/?symbol=1.600519')
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json()
    expect(listBody.items).toHaveLength(1)
    expect(listBody.items[0]).toMatchObject({
      title: '茅台特别分红公告',
      symbols: ['600519'],
      importance: 'important',
      sentiment: 'positive',
    })

    // 3. Fork & restore official script
    const forkRes = await nfApp.request('/sources/cls/fork', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1' }),
    })
    expect(forkRes.status).toBe(200)
    expect(await forkRes.json()).toMatchObject({ ok: true, entry: 'newsfeeds/cls.ts' })

    const restoreRes = await nfApp.request('/sources/cls/restore', { method: 'POST' })
    expect(restoreRes.status).toBe(200)
    expect(await restoreRes.json()).toMatchObject({ ok: true, restored: true })

    // 4. Add & remove zero-code RSS feed hot
    const addRssRes = await nfApp.request('/rss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'ECB Press',
        source: 'ecb',
        url: 'https://www.ecb.europa.eu/rss/press.html',
      }),
    })
    expect(addRssRes.status).toBe(200)
    expect(newsConfig.feeds).toHaveLength(2)

    const delRssRes = await nfApp.request('/rss/ecb', { method: 'DELETE' })
    expect(delRssRes.status).toBe(200)
    expect(newsConfig.feeds).toHaveLength(1)

    // 5. Watchlist merge & read
    const wlRes = await newsApp.request('/watchlist/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entries: [{ assetClass: 'equity', symbol: '600519', addedAt: 1000 }],
        dismissedBoundKeys: [],
      }),
    })
    expect(wlRes.status).toBe(200)
    const wlSnap = await wlRes.json()
    expect(wlSnap.entries).toHaveLength(1)
    expect(wlSnap.entries[0].symbol).toBe('600519')
  })
})
