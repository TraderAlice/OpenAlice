#!/usr/bin/env node
/**
 * Daily mention counts and sentiment for one asset, from the AssetFeed API.
 * Read-only, no dependencies. The key comes from ASSETFEED_API_KEY.
 *
 * Reference: https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=OpenAlice
 */

import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const ENDPOINT = 'https://api.assetfeed.com/api/v2/get_chart_data'
const CLASSES = ['crypto', 'stock', 'etf', 'forex', 'commodity']
const WINDOWS = ['3', '7', '14', '30', '90', '180', '365']
const USAGE = `Usage: mentions.mjs <${CLASSES.join('|')}> <identifier> [--days ${WINDOWS.join('|')}]`

function parseArgs(argv) {
  const [assetClass, identifier, flag, days = '7', ...rest] = argv
  const validFlag = flag === undefined || (flag === '--days' && argv.length === 4)
  if (!CLASSES.includes(assetClass) || !identifier || !validFlag || !WINDOWS.includes(days) || rest.length) return null
  return { assetClass, identifier, days }
}

// What happened, and what to do, when the key is refused or out of requests.
function refusal(status, code) {
  if (status === 401) return 'AssetFeed rejected the API key. Check ASSETFEED_API_KEY.'
  if (code === 'tier_restricted') return 'AssetFeed: this key does not include that many days, use 7 or fewer (--days 7).'
  if (['credits_exhausted', 'insufficient_credits', 'member_limit_reached'].includes(code)) {
    return 'AssetFeed: this key has no requests left for now.'
  }
  if (status === 429) return 'AssetFeed: too many requests for now. Try again later.'
  return null
}

async function fetchSeries({ assetClass, identifier, days }, kind, { key, fetch }) {
  const url = new URL(ENDPOINT)
  url.search = new URLSearchParams({ class: assetClass, identifier, kind, days }).toString()
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20_000),
  })
  const body = await response.json().catch(() => null)
  const reason = body?.error?.message ?? body?.message ?? response.statusText
  // 422: the asset has no data of this kind. The other series may still exist.
  if (response.status === 422) return { unavailable: reason || 'no data' }
  const refused = response.ok ? null : refusal(response.status, body?.error?.code)
  if (refused) throw new Error(refused)
  if (!response.ok || !Array.isArray(body?.data?.series)) {
    throw new Error(`AssetFeed request failed (HTTP ${response.status}): ${reason || 'unexpected response'}`)
  }
  return { asset: body.data.asset, series: body.data.series }
}

function weekday(date) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
}

export async function run(argv, { env, fetch, stdout, stderr }) {
  const args = parseArgs(argv)
  if (!args) {
    stderr(`${USAGE}\n`)
    return 2
  }
  const key = (env.ASSETFEED_API_KEY ?? '').trim()
  if (!key) {
    stderr('ASSETFEED_API_KEY is not set, so this optional data source is not available.\n')
    return 2
  }

  try {
    const mentions = await fetchSeries(args, 'mentions', { key, fetch })
    const sentiment = await fetchSeries(args, 'index', { key, fetch })

    // A missing or null value means "unknown" and is never turned into 0.
    const byDate = new Map()
    for (const [field, result] of [['mentions', mentions], ['sentiment', sentiment]]) {
      for (const { date, value } of result.series ?? []) {
        const row = byDate.get(date) ?? { date, weekday: weekday(date), mentions: null, sentiment: null }
        row[field] = value ?? null
        byDate.set(date, row)
      }
    }
    const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))

    stdout(`${JSON.stringify({
      source: 'AssetFeed',
      asset: mentions.asset ?? sentiment.asset ?? { class: args.assetClass, identifier: args.identifier },
      requestedDays: Number(args.days),
      latestDate: days.at(-1)?.date ?? null,
      days,
      unavailable: [['mentions', mentions], ['sentiment', sentiment]]
        .filter(([, result]) => result.unavailable)
        .map(([series, result]) => ({ series, reason: result.unavailable })),
    }, null, 2)}\n`)
    return 0
  } catch (error) {
    stderr(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

// realpath: a workspace reached through a symlink must still run the script.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await run(process.argv.slice(2), {
    env: process.env,
    fetch: globalThis.fetch,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  })
}
