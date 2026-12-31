import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { defaultPath } from '../core/paths.js'

const script = defaultPath('skills', 'asset-mentions', 'scripts', 'mentions.mjs')
const { run } = await import(pathToFileURL(script).href)

// Seven invented days that end the day before yesterday (seen from 2026-03-12).
const DATES = ['2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10']
const MENTIONS = [410, 430, 390, 120, 100, 420, 440]
const SENTIMENT = [55, 57, null, 49, 51, 60, null]

function reply(kind: string, values: (number | null)[]) {
  return new Response(JSON.stringify({
    success: true,
    data: {
      asset: { class: 'stock', identifier: 'AAPL', name: 'Apple Inc.' },
      kind,
      days: 7,
      series: values.map((value, i) => ({ date: DATES[i], value })),
    },
    meta: null,
  }))
}

function failure(status: number, message: string, code = 'x') {
  return new Response(JSON.stringify({ success: false, error: { code, message } }), { status })
}

const bothKinds = async (url: URL) =>
  url.searchParams.get('kind') === 'mentions' ? reply('mentions', MENTIONS) : reply('index', SENTIMENT)

async function call(argv: string[], fetchImpl: (url: URL) => Promise<Response>, env: Record<string, string> = { ASSETFEED_API_KEY: 'test-key' }) {
  const fetch = vi.fn(fetchImpl)
  let out = ''
  let err = ''
  const code = await run(argv, {
    env,
    fetch,
    stdout: (text: string) => { out += text },
    stderr: (text: string) => { err += text },
  })
  return { code, out, err, fetch }
}

describe('asset-mentions skill', () => {
  it('asks for 7 days of both series with the key in a header', async () => {
    const { code, fetch } = await call(['stock', 'AAPL'], bothKinds)

    expect(code).toBe(0)
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      'https://api.assetfeed.com/api/v2/get_chart_data?class=stock&identifier=AAPL&kind=mentions&days=7',
      'https://api.assetfeed.com/api/v2/get_chart_data?class=stock&identifier=AAPL&kind=index&days=7',
    ])
    expect(fetch.mock.calls[0]).toEqual([expect.any(URL), expect.objectContaining({
      headers: { Authorization: 'Bearer test-key' },
    })])
  })

  it('prints one row per day with the weekday and keeps unknown sentiment as null', async () => {
    const { out } = await call(['stock', 'AAPL'], bothKinds)
    const result = JSON.parse(out)

    expect(result.asset).toEqual({ class: 'stock', identifier: 'AAPL', name: 'Apple Inc.' })
    expect(result.latestDate).toBe('2026-03-10')
    expect(result.days).toHaveLength(7)
    expect(result.days[2]).toEqual({ date: '2026-03-06', weekday: 'Fri', mentions: 390, sentiment: null })
    expect(result.days[3]).toEqual({ date: '2026-03-07', weekday: 'Sat', mentions: 120, sentiment: 49 })
    expect(result.days[6]).toEqual({ date: '2026-03-10', weekday: 'Tue', mentions: 440, sentiment: null })
    expect(result.unavailable).toEqual([])
    expect(out).not.toContain('test-key')
  })

  it('keeps the mention series when the asset has no sentiment data', async () => {
    const { code, out } = await call(['forex', 'EUR-USD'], async (url) =>
      url.searchParams.get('kind') === 'mentions' ? reply('mentions', MENTIONS) : failure(422, 'No index for this asset'))
    const result = JSON.parse(out)

    expect(code).toBe(0)
    expect(result.unavailable).toEqual([{ series: 'sentiment', reason: 'No index for this asset' }])
    expect(result.days[0]).toEqual({ date: '2026-03-04', weekday: 'Wed', mentions: 410, sentiment: null })
  })

  it('reports no latest date when nothing arrived', async () => {
    const { code, out } = await call(['crypto', 'bitcoin'], async (url) => reply(url.searchParams.get('kind') ?? '', []))

    expect(code).toBe(0)
    expect(JSON.parse(out)).toMatchObject({ latestDate: null, days: [] })
  })

  it('does not call the API without a key', async () => {
    const { code, err, fetch } = await call(['stock', 'AAPL'], bothKinds, {})

    expect(code).toBe(2)
    expect(err).toContain('ASSETFEED_API_KEY')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    [['bond', 'X']],
    [['stock']],
    [['stock', 'AAPL', '--days', '5']],
    [['stock', 'AAPL', '--json']],
  ])('rejects bad arguments %j', async (argv) => {
    const { code, err, fetch } = await call(argv, bothKinds)

    expect(code).toBe(2)
    expect(err).toContain('Usage:')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('passes a requested window through', async () => {
    const { fetch } = await call(['stock', 'AAPL', '--days', '3'], bothKinds)

    expect(String(fetch.mock.calls[0]?.[0])).toContain('days=3')
  })

  // status and error code as the API sends them
  it.each([
    [401, 'invalid_api_key', 'rejected the API key'],
    [403, 'tier_restricted', 'does not include that many days, use 7 or fewer'],
    [429, 'credits_exhausted', 'no requests left for now'],
    [429, 'insufficient_credits', 'no requests left for now'],
    [429, 'member_limit_reached', 'no requests left for now'],
    [429, 'rate_limited', 'too many requests for now'],
    [500, 'server_error', 'HTTP 500'],
  ])('explains HTTP %i %s', async (status, errorCode, message) => {
    const { code, out, err } = await call(['stock', 'AAPL'], async () => failure(status, 'server text', errorCode))

    expect(code).toBe(1)
    expect(out).toBe('')
    expect(err).toContain(message)
    expect(err).not.toContain('test-key')
  })

  it('fails cleanly when the request does not complete', async () => {
    const { code, err } = await call(['stock', 'AAPL'], async () => { throw new Error('network down') })

    expect(code).toBe(1)
    expect(err).toContain('network down')
  })

  it('ships with new Chat workspaces', async () => {
    const template = JSON.parse(await readFile(new URL('../../templates/chat/template.json', import.meta.url), 'utf8'))
    const skill = await readFile(defaultPath('skills', 'asset-mentions', 'SKILL.md'), 'utf8')

    expect(template.bundledSkills).toContain('asset-mentions')
    expect(skill).toMatch(/^---\r?\nname: asset-mentions\r?\n/)
  })
})
