import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateRetireDeadYahooRss } from './index.js'

const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('0047_retire_dead_yahoo_rss migration', () => {
  it('removes the dead finance.yahoo.com/news/rssindex feed while preserving all other feeds', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m47-'))
    homes.push(home)
    const file = join(home, 'data', 'config', 'news.json')
    await mkdir(join(home, 'data', 'config'), { recursive: true })
    await writeFile(file, JSON.stringify({
      enabled: true,
      intervalMinutes: 10,
      maxInMemory: 2000,
      retentionDays: 7,
      feeds: [
        {
          name: 'Federal Reserve Press',
          url: 'https://www.federalreserve.gov/feeds/press_all.xml',
          source: 'fed',
          enabled: true,
        },
        {
          name: 'Yahoo Finance',
          url: 'https://finance.yahoo.com/news/rssindex',
          source: 'yahoo-finance',
          enabled: true,
        },
        {
          name: 'Custom Yahoo Ticker Feed',
          url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=AAPL&region=US&lang=en-US',
          source: 'custom-yahoo-aapl',
          enabled: true,
        },
      ],
    }), 'utf8')

    expect(await migrateRetireDeadYahooRss(home)).toBe(true)
    const updated = JSON.parse(await readFile(file, 'utf8'))
    expect(updated.feeds.map((f: { source: string }) => f.source)).toEqual(['fed', 'custom-yahoo-aapl'])

    // Idempotent on second run
    expect(await migrateRetireDeadYahooRss(home)).toBe(false)
  })

  it('is a no-op when news.json does not exist', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oa-m47-missing-'))
    homes.push(home)
    expect(await migrateRetireDeadYahooRss(home)).toBe(false)
  })
})
