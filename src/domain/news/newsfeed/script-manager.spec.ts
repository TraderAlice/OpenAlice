import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NewsCollectorConfig } from '../config.js'
import { NewsCollectorStore } from '../store.js'
import type { NewsItem } from '../types.js'
import {
  BUILTIN_NEWSFEED_SPECS,
  createScriptNewsfeedManager,
  runNewsfeedScript,
  validateRawNewsItems,
  verifyNewsfeedScript,
} from './index.js'

const BUILTIN_NEWSFEEDS_DIR = resolve(process.cwd(), 'default', 'newsfeeds')

function makePollScript(opts: {
  sourceLabel?: string
  nextPollMs?: number
  importance?: 'normal' | 'important'
  sentiment?: 'positive' | 'negative'
  fail?: boolean
} = {}): string {
  if (opts.fail) {
    return `
      import { readFileSync } from 'node:fs'
      readFileSync(0, 'utf8')
      console.error('upstream anti-bot 403')
      console.log(JSON.stringify({ ok: false, error: 'HTTP 403 Forbidden' }))
      process.exit(1)
    `
  }
  const sourceLabel = opts.sourceLabel ?? 'ws-telegraph'
  const nextPollMs = opts.nextPollMs ?? 45_000
  const imp = opts.importance ?? 'important'
  const sent = opts.sentiment ?? 'positive'
  return `
    import { readFileSync } from 'node:fs'
    const req = JSON.parse(readFileSync(0, 'utf8'))
    if (req.method === 'getConfig') {
      console.log(JSON.stringify({
        ok: true,
        data: { mode: 'poll', defaultPollMs: 60000, supports_search: true, supports_watchlist: true, categories: ['a-shares'] }
      }))
      process.exit(0)
    }
    if (req.method === 'poll') {
      const watchSyms = Array.isArray(req.params?.watchlist) ? req.params.watchlist.map((w) => w.symbol) : []
      const now = Date.now()
      console.log(JSON.stringify({
        ok: true,
        data: {
          cursor: 'cur-2',
          nextPollMs: ${nextPollMs},
          items: [
            {
              id: 'item-1',
              title: 'Major Buyback Announced',
              content: 'Watchlist symbols: ' + watchSyms.join(','),
              publishedAt: now - 1000,
              url: 'https://example.com/news/1',
              source: '${sourceLabel}',
              categories: ['chinext'],
              symbols: watchSyms.length > 0 ? watchSyms : ['300750'],
              importance: '${imp}',
              sentiment: '${sent}'
            }
          ]
        }
      }))
      process.exit(0)
    }
    if (req.method === 'searchNews') {
      const sym = String(req.params?.symbol ?? 'UNKNOWN')
      console.log(JSON.stringify({
        ok: true,
        data: {
          items: [
            {
              id: 'search-' + sym,
              title: 'Deep search result for ' + sym,
              content: 'On-demand article body',
              publishedAt: Date.now(),
              url: 'https://example.com/search/' + sym,
              source: '${sourceLabel}',
              categories: ['us'],
              symbols: [sym],
              importance: 'normal'
            }
          ]
        }
      }))
      process.exit(0)
    }
    console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
  `
}

function makeStreamScript(titleText: string): string {
  return `
    import { readFileSync } from 'node:fs'
    // Read one line from stdin
    const input = readFileSync(0, 'utf8')
    const req = JSON.parse(input)
    if (req.method === 'getConfig') {
      console.log(JSON.stringify({ ok: true, data: { mode: 'stream', categories: ['macro'] } }))
      process.exit(0)
    }
    if (req.method === 'poll') {
      console.log(JSON.stringify({ ok: false, error: 'stream-only', unsupported: true }))
      process.exit(0)
    }
    if (req.method === 'stream') {
      console.log(JSON.stringify({
        type: 'items',
        cursor: 'stream-cur-1',
        items: [{
          id: 's-' + ${JSON.stringify(titleText)},
          title: ${JSON.stringify(titleText)},
          content: 'Live WebSocket push dispatch',
          publishedAt: Date.now(),
          url: 'https://example.com/live/' + encodeURIComponent(${JSON.stringify(titleText)}),
          source: 'live-ws',
          categories: ['fx'],
          importance: 'important'
        }]
      }))
      setInterval(() => {
        console.log(JSON.stringify({ type: 'heartbeat', cursor: 'stream-cur-1' }))
      }, 2000)
    }
  `
}

describe('ScriptNewsfeedManager, verifier, and official scripts', () => {
  let rootDir: string
  let wsDir: string
  let newsStore: NewsCollectorStore
  let newsConfig: NewsCollectorConfig

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'oa-newsfeed-test-'))
    wsDir = join(rootDir, 'ws-alpha')
    await mkdir(join(wsDir, 'newsfeeds'), { recursive: true })
    newsStore = new NewsCollectorStore({
      logPath: join(rootDir, 'news.jsonl'),
      maxInMemory: 200,
      retentionDays: 7,
    })
    await newsStore.init()
    newsConfig = {
      enabled: true,
      intervalMinutes: 10,
      maxInMemory: 200,
      retentionDays: 7,
      feeds: [],
    }
  })

  afterEach(async () => {
    await newsStore.close()
    await rm(rootDir, { recursive: true, force: true })
  })

  it('rejects Unix-second timestamps in validateRawNewsItems with a clear self-healing hint', () => {
    expect(() =>
      validateRawNewsItems([
        {
          title: 'Bad timestamp',
          publishedAt: 1735689600, // seconds instead of ms!
        },
      ]),
    ).toThrow(/Unix seconds/)
  })

  it('verifies, registers, polls with Watchlist passthrough, emits live subscriber events, and searches on demand', async () => {
    await writeFile(join(wsDir, 'newsfeeds', 'custom.ts'), makePollScript({ nextPollMs: 50_000 }), 'utf8')

    const liveItems: NewsItem[] = []
    const unsub = newsStore.subscribe((item) => liveItems.push(item))

    const manager = createScriptNewsfeedManager({
      filePath: join(rootDir, 'newsfeeds.json'),
      newsStore,
      getNewsConfig: () => newsConfig,
      getWatchlist: () => [{ assetClass: 'equity', symbol: '600519' }],
      resolveWorkspace: (id) => (id === 'ws-1' ? { id: 'ws-1', dir: wsDir, tag: 'Alpha' } : null),
    })
    await manager.reload()

    const report = await manager.verifyScript('ws-1', {
      entry: 'newsfeeds/custom.ts',
      symbol: 'AAPL',
      checkSearch: true,
    })
    expect(report.passed).toBe(true)
    expect(report.nextPollMs).toBe(50_000)

    await manager.registerSource({
      id: 'alpha-feed',
      workspaceId: 'ws-1',
      entry: 'newsfeeds/custom.ts',
      displayName: 'Alpha Feed',
    })

    const pullRes = await manager.pullSource('alpha-feed')
    expect(pullRes.fetched).toBe(1)
    expect(pullRes.ingested).toBe(1)
    expect(pullRes.cursor).toBe('cur-2')
    expect(liveItems).toHaveLength(1)
    expect(liveItems[0]!.metadata.symbols).toBe('600519')
    expect(liveItems[0]!.metadata.importance).toBe('important')
    expect(liveItems[0]!.metadata.sentiment).toBe('positive')
    expect(liveItems[0]!.metadata.categories).toContain('chinext')

    // Second pull deduplicates identical article
    const pullRes2 = await manager.pullSource('alpha-feed')
    expect(pullRes2.ingested).toBe(0)

    // On-demand searchNews ingests newly found article into store
    const searchRes = await manager.searchNews({ symbol: 'NVDA' })
    expect(searchRes.items).toHaveLength(1)
    expect(searchRes.items[0]!.symbols).toEqual(['NVDA'])
    expect(searchRes.ingested).toBe(1)
    expect(newsStore.count).toBe(2)

    unsub()
    await manager.stop()
  })

  it('supports resident NDJSON stream mode scrapers and verifies stream-only scripts', async () => {
    await writeFile(join(wsDir, 'newsfeeds', 'live.ts'), makeStreamScript('Initial Flash Dispatch'), 'utf8')

    const report = await verifyNewsfeedScript(wsDir, { entry: 'newsfeeds/live.ts' })
    expect(report.passed).toBe(true)
    expect(report.mode).toBe('stream')
    expect(report.itemCount).toBe(1)

    const manager = createScriptNewsfeedManager({
      filePath: join(rootDir, 'newsfeeds.json'),
      newsStore,
      getNewsConfig: () => newsConfig,
      resolveWorkspace: (id) => (id === 'ws-1' ? { id: 'ws-1', dir: wsDir, tag: 'Alpha' } : null),
    })
    await manager.reload()
    await manager.registerSource({
      id: 'live-stream',
      workspaceId: 'ws-1',
      entry: 'newsfeeds/live.ts',
    })

    const ingested = new Promise<NewsItem>((resolveItem) => {
      const off = newsStore.subscribe((item) => {
        off()
        resolveItem(item)
      })
    })

    manager.start()
    const item = await ingested
    expect(item.title).toBe('Initial Flash Dispatch')
    expect(item.metadata.importance).toBe('important')

    await manager.stop()
    expect(manager.getHealth('live-stream').streamRunning).toBe(false)
  })

  it('forks and restores official built-in newsfeed scripts and validates all shipped getConfig contracts', async () => {
    for (const spec of BUILTIN_NEWSFEED_SPECS) {
      const res = await runNewsfeedScript({
        workspaceDir: BUILTIN_NEWSFEEDS_DIR,
        entry: spec.entry,
        method: 'getConfig',
      })
      const cfg = res.data as { mode?: string; defaultPollMs?: number }
      expect(cfg.mode).toBe('poll')
      expect(typeof cfg.defaultPollMs).toBe('number')
    }

    const builtinTmp = join(rootDir, 'builtin-newsfeeds')
    await mkdir(builtinTmp, { recursive: true })
    await writeFile(join(builtinTmp, 'cls.ts'), makePollScript({ sourceLabel: 'official-cls' }), 'utf8')

    const manager = createScriptNewsfeedManager({
      filePath: join(rootDir, 'newsfeeds.json'),
      builtinDir: builtinTmp,
      newsStore,
      getNewsConfig: () => newsConfig,
      resolveWorkspace: (id) => (id === 'ws-1' ? { id: 'ws-1', dir: wsDir, tag: 'Alpha' } : null),
    })
    await manager.reload()

    const forked = await manager.forkBuiltin('cls', 'ws-1')
    expect(forked.entry).toBe('newsfeeds/cls.ts')
    expect(manager.getUnifiedCatalog().sources.find((s) => s.id === 'cls')?.overridden).toBe(true)

    const restored = await manager.restoreBuiltin('cls')
    expect(restored.restored).toBe(true)
    expect(manager.getUnifiedCatalog().sources.find((s) => s.id === 'cls')?.overridden).toBe(false)
  })

  it('handles failing background poll workers cleanly without unhandled promise rejections', async () => {
    await writeFile(join(wsDir, 'newsfeeds', 'broken.ts'), makePollScript({ fail: true }), 'utf8')
    const manager = createScriptNewsfeedManager({
      filePath: join(rootDir, 'newsfeeds.json'),
      newsStore,
      getNewsConfig: () => newsConfig,
      resolveWorkspace: (id) => (id === 'ws-1' ? { id: 'ws-1', dir: wsDir, tag: 'Alpha' } : null),
    })
    await manager.reload()
    await manager.registerSource({
      id: 'broken-feed',
      workspaceId: 'ws-1',
      entry: 'newsfeeds/broken.ts',
    })

    manager.start()
    const deadline = Date.now() + 5000
    while (manager.getHealth('broken-feed').status !== 'broken' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(manager.getHealth('broken-feed').status).toBe('broken')
    expect(manager.getHealth('broken-feed').lastError?.stderr).toContain('upstream anti-bot 403')
    await manager.stop()
  })

  it('jin10.ts deduplicates single-sentence flashes without 【标题】 while preserving body remainder for bracketed or multi-part dispatches', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          data: [
            {
              id: '20261227210001',
              time: '2026-12-27 21:00:01',
              type: 0,
              important: 1,
              data: {
                title: '',
                content: '现货黄金刚刚突破2700.00美元/盎司关口，最新报2700.02美元/盎司，日内涨0.52%。',
              },
            },
            {
              id: '20261227210002',
              time: '2026-12-27 21:00:02',
              type: 0,
              important: 0,
              data: {
                title: '',
                content: '【美联储会议纪要】多数官员认为通胀继续放缓，后续降息节奏取决于就业与通胀数据。',
              },
            },
            {
              id: '20261227210003',
              time: '2026-12-27 21:00:03',
              type: 0,
              important: 0,
              data: {
                title: '',
                content: '【快讯标题无正文】',
              },
            },
            {
              id: '20261227210004',
              time: '2026-12-27 21:00:04',
              type: 0,
              important: 0,
              data: {
                title: '美债收益率短线跳水',
                content: '美债收益率短线跳水',
              },
            },
          ],
        }),
      )
    })

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const mockUrl = `http://127.0.0.1:${port}/get_flash_list`

    try {
      const res = await runNewsfeedScript({
        workspaceDir: BUILTIN_NEWSFEEDS_DIR,
        entry: 'jin10.ts',
        method: 'poll',
        params: { limit: 10 },
        extraEnv: { OPENALICE_JIN10_FLASH_URL: mockUrl },
      })

      const payload = res.data as { items: Array<{ id: string; title: string; content: string }> }
      expect(payload.items).toHaveLength(4)

      // 1. Single-sentence flash without 【标题】: title has sentence, content is '' (no duplicate body)
      expect(payload.items[0]).toMatchObject({
        id: '20261227210001',
        title: '现货黄金刚刚突破2700.00美元/盎司关口，最新报2700.02美元/盎司，日内涨0.52%。',
        content: '',
      })

      // 2. Bracketed 【标题】正文: title = header, content = remainder only
      expect(payload.items[1]).toMatchObject({
        id: '20261227210002',
        title: '美联储会议纪要',
        content: '多数官员认为通胀继续放缓，后续降息节奏取决于就业与通胀数据。',
      })

      // 3. Bracketed 【标题】 with no body: content is '' instead of repeating 【标题】
      expect(payload.items[2]).toMatchObject({
        id: '20261227210003',
        title: '快讯标题无正文',
        content: '',
      })

      // 4. Explicit title identical to content: content is ''
      expect(payload.items[3]).toMatchObject({
        id: '20261227210004',
        title: '美债收益率短线跳水',
        content: '',
      })

      // Contract verifier passes cleanly on all normalized items
      const normalized = validateRawNewsItems(payload.items)
      expect(normalized).toHaveLength(4)
      expect(normalized[0]!.content).toBe('')
      expect(normalized[1]!.content).toBe('多数官员认为通胀继续放缓，后续降息节奏取决于就业与通胀数据。')
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    }
  })
})
