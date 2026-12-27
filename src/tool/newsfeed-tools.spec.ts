import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspaceToolCenter } from '../core/workspace-tool-center.js'
import { NewsCollectorStore, createNewsArchiveTools, createScriptNewsfeedManager } from '../domain/news/index.js'
import { resolveCommand } from '../server/cli-commands.js'
import { newsfeedWorkspaceToolFactories } from './newsfeed-tools.js'

const VALID_NEWS_SCRIPT = `
  import { readFileSync } from 'node:fs'
  const req = JSON.parse(readFileSync(0, 'utf8'))
  if (req.method === 'getConfig') {
    console.log(JSON.stringify({ ok: true, data: { mode: 'poll', defaultPollMs: 60000, supports_search: true } }))
    process.exit(0)
  }
  if (req.method === 'poll' || req.method === 'searchNews') {
    console.log(JSON.stringify({
      ok: true,
      data: {
        items: [{
          id: 't1',
          title: 'CLI Verified Dispatch',
          content: 'Hot scraper dispatch body',
          publishedAt: Date.now(),
          url: 'https://example.com/cli-news',
          symbols: ['AAPL'],
          importance: 'important'
        }],
        nextPollMs: 60000
      }
    }))
    process.exit(0)
  }
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
`

describe('alice newsfeed and alice news CLI/MCP tools', () => {
  let rootDir: string
  let wsDir: string
  let newsStore: NewsCollectorStore

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'oa-newsfeed-tools-'))
    wsDir = join(rootDir, 'ws-tools')
    await mkdir(join(wsDir, 'newsfeeds'), { recursive: true })
    await writeFile(join(wsDir, 'newsfeeds', 'custom.ts'), VALID_NEWS_SCRIPT, 'utf8')
    newsStore = new NewsCollectorStore({ logPath: join(rootDir, 'news.jsonl') })
    await newsStore.init()
  })

  afterEach(async () => {
    await newsStore.close()
    await rm(rootDir, { recursive: true, force: true })
  })

  it('maps `alice news` and `alice newsfeed` commands and preserves `alice rss` alias', () => {
    expect(resolveCommand('data', 'news', 'glob')).toBe('globRss')
    expect(resolveCommand('data', 'news', 'grep')).toBe('grepRss')
    expect(resolveCommand('data', 'news', 'window')).toBe('windowRss')
    expect(resolveCommand('data', 'news', 'read')).toBe('readRss')
    expect(resolveCommand('data', 'news', 'search')).toBe('searchNews')
    expect(resolveCommand('data', 'rss', 'glob')).toBe('globRss')
    expect(resolveCommand('data', 'newsfeed', 'verify')).toBe('newsfeed_verify')
    expect(resolveCommand('data', 'newsfeed', 'register')).toBe('newsfeed_register')
    expect(resolveCommand('data', 'newsfeed', 'fork')).toBe('newsfeed_fork')
    expect(resolveCommand('data', 'newsfeed', 'pull')).toBe('newsfeed_pull')
  })

  it('executes verify -> register -> pull -> searchNews end-to-end', async () => {
    const manager = createScriptNewsfeedManager({
      filePath: join(rootDir, 'newsfeeds.json'),
      newsStore,
      getNewsConfig: () => ({
        enabled: true,
        intervalMinutes: 10,
        maxInMemory: 200,
        retentionDays: 7,
        feeds: [],
      }),
      resolveWorkspace: (id) => (id === 'ws-tools' ? { id: 'ws-tools', dir: wsDir, tag: 'ToolsWS' } : null),
    })
    await manager.reload()

    const center = new WorkspaceToolCenter()
    for (const f of newsfeedWorkspaceToolFactories) center.register(f)

    const wsTools = center.build({
      workspaceId: 'ws-tools',
      workspaceLabel: 'ToolsWS',
      inboxStore: {} as never,
      entityStore: {} as never,
      scriptNewsfeedManager: manager,
      resolveWorkspace: (id) => (id === 'ws-tools' ? { id: 'ws-tools', dir: wsDir, tag: 'ToolsWS' } : null),
    })

    const exec = async (name: string, args: Record<string, unknown>) =>
      (await wsTools[name]!.execute!(args, { toolCallId: 'tc', messages: [] })) as Record<string, unknown>

    const verifyRes = await exec('newsfeed_verify', { entry: 'newsfeeds/custom.ts' })
    expect(verifyRes['ok']).toBe(true)

    const regRes = await exec('newsfeed_register', {
      id: 'my-scraper',
      entry: 'newsfeeds/custom.ts',
      displayName: 'My Scraper',
    })
    expect(regRes['ok']).toBe(true)

    const pullRes = await exec('newsfeed_pull', { id: 'my-scraper' })
    expect(pullRes).toMatchObject({ ok: true, fetched: 1, ingested: 1 })

    const archiveTools = createNewsArchiveTools(newsStore, manager)
    const searchRes = (await archiveTools.searchNews.execute!(
      { symbol: 'AAPL', limit: 5 },
      { toolCallId: 'tc2', messages: [] },
    )) as { items: Array<{ title: string }> }
    expect(searchRes.items).toHaveLength(1)
    expect(searchRes.items[0]!.title).toBe('CLI Verified Dispatch')
  })
})
