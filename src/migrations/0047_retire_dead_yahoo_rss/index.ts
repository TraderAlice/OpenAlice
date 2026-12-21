import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Migration } from '../types.js'

const RETIRED_YAHOO_RSS_RE = /^https?:\/\/finance\.yahoo\.com\/news\/rssindex\/?$/i

/**
 * Remove the dead shipped Yahoo Finance RSS entry (`https://finance.yahoo.com/news/rssindex`,
 * permanently returning HTTP 404) from existing `data/config/news.json` files now that
 * the built-in `yfinance` hot-scraper script (`default/newsfeeds/yfinance.ts`) supersedes it.
 *
 * Idempotent and surgical: preserves all other feeds, user settings, and any custom
 * Yahoo URLs that do not match the retired `finance.yahoo.com/news/rssindex` endpoint.
 */
export async function migrateRetireDeadYahooRss(userDataHome: string): Promise<boolean> {
  const path = join(userDataHome, 'data', 'config', 'news.json')
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const doc = raw as Record<string, unknown>
  if (!Array.isArray(doc['feeds'])) return false

  const feeds = doc['feeds'] as Array<Record<string, unknown>>
  const nextFeeds = feeds.filter((feed) => {
    if (!feed || typeof feed !== 'object') return true
    const url = typeof feed['url'] === 'string' ? feed['url'].trim() : ''
    return !RETIRED_YAHOO_RSS_RE.test(url)
  })

  if (nextFeeds.length === feeds.length) return false

  const nextDoc = {
    ...doc,
    feeds: nextFeeds,
  }

  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(nextDoc, null, 2) + '\n', { mode: 0o600 })
  await rename(temp, path)
  return true
}

export const migration: Migration = {
  id: '0047_retire_dead_yahoo_rss',
  appVersion: '0.95.0',
  introducedAt: '2026-12-21',
  affects: ['data/config/news.json'],
  summary: 'Remove the dead shipped Yahoo Finance RSS URL (404) from existing news.json configs in favor of the built-in yfinance script newsfeed.',
  up: async (ctx) => {
    await migrateRetireDeadYahooRss(ctx.userDataHome())
  },
}
