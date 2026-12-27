/**
 * Deterministic contract verifier for Newsfeed scraper scripts (`alice newsfeed verify`).
 *
 * Validates `getConfig` (optional), `poll` (or a short `stream` probe when `mode === 'stream'`),
 * optional `searchNews`, and strict item schema rules (non-empty title, Unix-ms or ISO-8601
 * timestamps rather than accidental Unix seconds, valid HTTP(S) URLs, structured tags/symbols).
 */

import type { NewsImportance, NewsSentiment } from '../types.js'
import {
  MAX_NEWSFEED_POLL_MS,
  MIN_NEWSFEED_POLL_MS,
  type NormalizedScriptNewsItem,
  type ScriptNewsfeedConfig,
  type ScriptNewsfeedMode,
  type ScriptRuntimeKind,
  type ScriptNewsfeedWatchlistHint,
} from './script-protocol.js'
import { NewsScriptExecError, runNewsfeedScript, spawnNewsfeedStream } from './script-runner.js'

export interface VerifyNewsScriptInput {
  entry: string
  symbol?: string
  keyword?: string
  watchlist?: ReadonlyArray<ScriptNewsfeedWatchlistHint>
  limit?: number
  runtime?: ScriptRuntimeKind
  timeoutMs?: number
  allowEmpty?: boolean
  checkSearch?: boolean
  extraEnv?: Record<string, string>
}

export interface VerifyNewsCheckItem {
  readonly name: 'resolve' | 'getConfig' | 'poll' | 'stream' | 'searchNews'
  readonly status: 'pass' | 'fail' | 'skipped'
  readonly durationMs: number
  readonly message: string
  readonly stderr?: string
}

export interface VerifyNewsScriptReport {
  readonly passed: boolean
  readonly entry: string
  readonly resolvedRuntime?: string
  readonly mode: ScriptNewsfeedMode
  readonly checks: VerifyNewsCheckItem[]
  readonly itemCount: number
  readonly nextPollMs?: number
  readonly cursor?: string | null
  readonly sampleItems: Array<{
    title: string
    publishedAt: string
    source: string | null
    url: string | null
    categories: string[]
    symbols: string[]
    importance: NewsImportance | null
    sentiment: NewsSentiment | null
  }>
}

const VALID_IMPORTANCE = new Set<NewsImportance>(['normal', 'important'])
const VALID_SENTIMENT = new Set<NewsSentiment>(['positive', 'negative', 'neutral'])

function parseHttpUrlOrNull(raw: unknown, fieldName: string, index: number): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') {
    throw new Error(`items[${index}].${fieldName} must be a string or null`)
  }
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`items[${index}].${fieldName} is not a valid URL: "${trimmed.slice(0, 120)}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`items[${index}].${fieldName} must use http: or https: protocol`)
  }
  return trimmed
}

function parsePublishedTimestampMs(raw: unknown, index: number): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) {
      throw new Error(`items[${index}].publishedAt must be a positive Unix-millisecond timestamp`)
    }
    if (raw < 100_000_000_000) {
      throw new Error(
        `items[${index}].publishedAt (${raw}) looks like Unix seconds; multiply timestamps by 1000 for Unix milliseconds`,
      )
    }
    return Math.trunc(raw)
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim()
    if (/^\d+$/.test(trimmed)) {
      return parsePublishedTimestampMs(Number(trimmed), index)
    }
    const parsed = Date.parse(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`items[${index}].publishedAt ("${trimmed}") is not a valid ISO-8601 timestamp`)
    }
    return parsed
  }
  throw new Error(`items[${index}].publishedAt is required (Unix milliseconds or ISO-8601 string)`)
}

export function validateRawNewsItems(raw: unknown): NormalizedScriptNewsItem[] {
  if (!Array.isArray(raw)) {
    throw new Error('Expected `items` to be an array of news objects')
  }
  const out: NormalizedScriptNewsItem[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== 'object') {
      throw new Error(`items[${i}] must be an object`)
    }
    const rec = item as Record<string, unknown>
    const title = typeof rec['title'] === 'string' ? rec['title'].trim() : ''
    const content = typeof rec['content'] === 'string' ? rec['content'].trim() : ''
    const effectiveTitle = title || (content ? content.slice(0, 120) : '')
    if (!effectiveTitle) {
      throw new Error(`items[${i}].title must be a non-empty string`)
    }
    const publishedAtMs = parsePublishedTimestampMs(rec['publishedAt'], i)
    const url = parseHttpUrlOrNull(rec['url'], 'url', i)
    const image = parseHttpUrlOrNull(rec['image'], 'image', i)
    const source = typeof rec['source'] === 'string' && rec['source'].trim()
      ? rec['source'].trim()
      : null

    let importance: NewsImportance | null = null
    if (rec['importance'] !== undefined && rec['importance'] !== null) {
      if (typeof rec['importance'] !== 'string' || !VALID_IMPORTANCE.has(rec['importance'] as NewsImportance)) {
        throw new Error(`items[${i}].importance must be "normal" or "important"`)
      }
      importance = rec['importance'] as NewsImportance
    }

    let sentiment: NewsSentiment | null = null
    if (rec['sentiment'] !== undefined && rec['sentiment'] !== null) {
      if (typeof rec['sentiment'] !== 'string' || !VALID_SENTIMENT.has(rec['sentiment'] as NewsSentiment)) {
        throw new Error(`items[${i}].sentiment must be "positive", "negative", or "neutral"`)
      }
      sentiment = rec['sentiment'] as NewsSentiment
    }

    const categoriesSet = new Set<string>()
    if (rec['categories'] !== undefined && rec['categories'] !== null) {
      if (!Array.isArray(rec['categories'])) {
        throw new Error(`items[${i}].categories must be an array of strings`)
      }
      for (const tag of rec['categories']) {
        if (typeof tag === 'string' && tag.trim()) categoriesSet.add(tag.trim().toLowerCase())
      }
    }
    if (importance === 'important') categoriesSet.add('important')
    if (sentiment === 'positive' || sentiment === 'negative') categoriesSet.add(sentiment)

    const symbolsSet = new Set<string>()
    if (rec['symbols'] !== undefined && rec['symbols'] !== null) {
      if (!Array.isArray(rec['symbols'])) {
        throw new Error(`items[${i}].symbols must be an array of strings`)
      }
      for (const sym of rec['symbols']) {
        if (typeof sym === 'string' && sym.trim()) symbolsSet.add(sym.trim().toUpperCase())
      }
    }

    const id = rec['id'] !== undefined && rec['id'] !== null && String(rec['id']).trim()
      ? String(rec['id']).trim()
      : undefined

    out.push({
      ...(id ? { id } : {}),
      title: effectiveTitle,
      content,
      publishedAtMs,
      url,
      source,
      categories: [...categoriesSet],
      symbols: [...symbolsSet],
      importance,
      sentiment,
      image,
    })
  }
  return out
}

export async function verifyNewsfeedScript(
  workspaceDir: string,
  input: VerifyNewsScriptInput,
): Promise<VerifyNewsScriptReport> {
  const checks: VerifyNewsCheckItem[] = []
  let resolvedRuntime: string | undefined
  let declaredMode: ScriptNewsfeedMode = 'poll'
  let supportsSearch = false
  const timeoutMs = input.timeoutMs ?? 20_000

  // 1. Optional getConfig
  const configStart = Date.now()
  try {
    const cfgRes = await runNewsfeedScript({
      workspaceDir,
      entry: input.entry,
      method: 'getConfig',
      ...(input.runtime ? { runtime: input.runtime } : {}),
      timeoutMs,
      ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
    })
    resolvedRuntime = cfgRes.resolvedRuntime
    const cfg = (cfgRes.data ?? {}) as ScriptNewsfeedConfig
    if (cfg.mode !== undefined && cfg.mode !== 'poll' && cfg.mode !== 'stream') {
      throw new Error(`getConfig.mode must be "poll" or "stream" (got "${String(cfg.mode)}")`)
    }
    if (cfg.mode) declaredMode = cfg.mode
    if (cfg.defaultPollMs !== undefined) {
      if (typeof cfg.defaultPollMs !== 'number' || !Number.isFinite(cfg.defaultPollMs) || cfg.defaultPollMs < MIN_NEWSFEED_POLL_MS || cfg.defaultPollMs > MAX_NEWSFEED_POLL_MS) {
        throw new Error(`getConfig.defaultPollMs must be between ${MIN_NEWSFEED_POLL_MS} and ${MAX_NEWSFEED_POLL_MS}`)
      }
    }
    supportsSearch = Boolean(cfg.supports_search)
    checks.push({
      name: 'getConfig',
      status: 'pass',
      durationMs: cfgRes.durationMs,
      message: `mode=${declaredMode}${cfg.defaultPollMs ? `, defaultPollMs=${cfg.defaultPollMs}` : ''}${supportsSearch ? ', supports_search=true' : ''}`,
      ...(cfgRes.stderr ? { stderr: cfgRes.stderr } : {}),
    })
  } catch (err) {
    if (err instanceof NewsScriptExecError && err.unsupported) {
      checks.push({
        name: 'getConfig',
        status: 'skipped',
        durationMs: err.diagnostic.durationMs,
        message: 'getConfig not implemented (using default mode=poll)',
      })
    } else if (err instanceof NewsScriptExecError && err.diagnostic.command.length === 0) {
      checks.push({
        name: 'resolve',
        status: 'fail',
        durationMs: err.diagnostic.durationMs,
        message: err.message,
      })
      return {
        passed: false,
        entry: input.entry,
        mode: declaredMode,
        checks,
        itemCount: 0,
        sampleItems: [],
      }
    } else {
      const diag = err instanceof NewsScriptExecError ? err.diagnostic : null
      checks.push({
        name: 'getConfig',
        status: 'fail',
        durationMs: diag?.durationMs ?? Date.now() - configStart,
        message: err instanceof Error ? err.message : String(err),
        ...(diag?.stderr ? { stderr: diag.stderr } : {}),
      })
      return {
        passed: false,
        entry: input.entry,
        resolvedRuntime,
        mode: declaredMode,
        checks,
        itemCount: 0,
        sampleItems: [],
      }
    }
  }

  let validatedItems: NormalizedScriptNewsItem[] = []
  let nextPollMs: number | undefined
  let cursor: string | null | undefined

  // 2. Try `poll` first (even stream scripts are encouraged to support one-shot `poll` for instant verification)
  let pollUnsupportedForStream = false
  const pollStart = Date.now()
  try {
    const watchlist = input.watchlist
      ?? (input.symbol ? [{ assetClass: 'equity' as const, symbol: input.symbol }] : [])
    const pollRes = await runNewsfeedScript({
      workspaceDir,
      entry: input.entry,
      method: 'poll',
      params: {
        cursor: null,
        watchlist,
        limit: input.limit ?? 20,
      },
      ...(input.runtime ? { runtime: input.runtime } : {}),
      timeoutMs,
      ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
    })
    resolvedRuntime = resolvedRuntime ?? pollRes.resolvedRuntime
    const payload = (pollRes.data ?? {}) as Record<string, unknown>
    validatedItems = validateRawNewsItems(payload['items'])
    if (payload['nextPollMs'] !== undefined && payload['nextPollMs'] !== null) {
      const np = Number(payload['nextPollMs'])
      if (!Number.isFinite(np) || np <= 0) {
        throw new Error(`poll.nextPollMs must be a positive number (got ${String(payload['nextPollMs'])})`)
      }
      nextPollMs = Math.trunc(np)
    }
    if (typeof payload['cursor'] === 'string' || payload['cursor'] === null) {
      cursor = payload['cursor'] as string | null
    }
    if (validatedItems.length === 0 && !input.allowEmpty) {
      throw new Error('poll returned 0 items (pass allowEmpty: true if upstream feed is legitimately quiet right now)')
    }
    checks.push({
      name: 'poll',
      status: 'pass',
      durationMs: pollRes.durationMs,
      message: `Validated ${validatedItems.length} item(s)${nextPollMs ? `, nextPollMs=${nextPollMs}` : ''}`,
      ...(pollRes.stderr ? { stderr: pollRes.stderr } : {}),
    })
  } catch (err) {
    if (err instanceof NewsScriptExecError && err.unsupported && declaredMode === 'stream') {
      pollUnsupportedForStream = true
      checks.push({
        name: 'poll',
        status: 'skipped',
        durationMs: err.diagnostic.durationMs,
        message: 'Stream-only script (probing NDJSON stream instead)',
      })
    } else {
      const diag = err instanceof NewsScriptExecError ? err.diagnostic : null
      checks.push({
        name: 'poll',
        status: 'fail',
        durationMs: diag?.durationMs ?? Date.now() - pollStart,
        message: err instanceof Error ? err.message : String(err),
        ...(diag?.stderr ? { stderr: diag.stderr } : {}),
      })
    }
  }

  // 2b. If stream-only, run a bounded stream probe
  if (pollUnsupportedForStream) {
    const streamStart = Date.now()
    let stderrTail = ''
    try {
      const streamProbe = await new Promise<{ items: NormalizedScriptNewsItem[]; cursor?: string | null }>((resolveProbe, rejectProbe) => {
        let settled = false
        const probeTimeout = setTimeout(() => {
          if (settled) return
          settled = true
          void handle.stop().finally(() => {
            if (input.allowEmpty) resolveProbe({ items: [] })
            else rejectProbe(new Error(`Stream emitted no items/heartbeat within ${Math.min(timeoutMs, 8000)}ms`))
          })
        }, Math.min(timeoutMs, 8000))

        const handle = spawnNewsfeedStream({
          workspaceDir,
          entry: input.entry,
          params: { cursor: null, watchlist: input.watchlist ?? [] },
          ...(input.runtime ? { runtime: input.runtime } : {}),
          ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
          onStderr: (s) => { stderrTail = s },
          onFrame: (frame) => {
            if (settled) return
            if (frame.type === 'error') {
              settled = true
              clearTimeout(probeTimeout)
              void handle.stop().finally(() => rejectProbe(new Error(frame.error)))
              return
            }
            if (frame.type === 'items') {
              try {
                const normalized = validateRawNewsItems(frame.items)
                settled = true
                clearTimeout(probeTimeout)
                void handle.stop().finally(() => resolveProbe({ items: normalized, cursor: frame.cursor }))
              } catch (e) {
                settled = true
                clearTimeout(probeTimeout)
                void handle.stop().finally(() => rejectProbe(e))
              }
              return
            }
            if (frame.type === 'heartbeat' && input.allowEmpty) {
              settled = true
              clearTimeout(probeTimeout)
              void handle.stop().finally(() => resolveProbe({ items: [], cursor: frame.cursor }))
            }
          },
          onError: (e) => {
            if (settled) return
            settled = true
            clearTimeout(probeTimeout)
            void handle.stop().finally(() => rejectProbe(e))
          },
          onExit: ({ code, stderr }) => {
            if (settled) return
            settled = true
            clearTimeout(probeTimeout)
            rejectProbe(new Error(`Stream exited prematurely with code ${code ?? 'unknown'}${stderr ? `: ${stderr}` : ''}`))
          },
        })
        resolvedRuntime = resolvedRuntime ?? handle.resolvedRuntime
      })
      validatedItems = streamProbe.items
      cursor = streamProbe.cursor
      checks.push({
        name: 'stream',
        status: 'pass',
        durationMs: Date.now() - streamStart,
        message: `Stream validated (${validatedItems.length} item(s))`,
        ...(stderrTail ? { stderr: stderrTail } : {}),
      })
    } catch (err) {
      checks.push({
        name: 'stream',
        status: 'fail',
        durationMs: Date.now() - streamStart,
        message: err instanceof Error ? err.message : String(err),
        ...(stderrTail ? { stderr: stderrTail } : {}),
      })
    }
  }

  // 3. Optional searchNews check
  if (input.checkSearch || (supportsSearch && (input.symbol || input.keyword))) {
    const searchStart = Date.now()
    try {
      const searchRes = await runNewsfeedScript({
        workspaceDir,
        entry: input.entry,
        method: 'searchNews',
        params: {
          ...(input.symbol ? { symbol: input.symbol } : {}),
          ...(input.keyword ? { keyword: input.keyword } : {}),
          limit: input.limit ?? 10,
        },
        ...(input.runtime ? { runtime: input.runtime } : {}),
        timeoutMs,
        ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
      })
      const payload = (searchRes.data ?? {}) as Record<string, unknown>
      const searchItems = validateRawNewsItems(payload['items'])
      checks.push({
        name: 'searchNews',
        status: 'pass',
        durationMs: searchRes.durationMs,
        message: `searchNews returned ${searchItems.length} valid item(s)`,
        ...(searchRes.stderr ? { stderr: searchRes.stderr } : {}),
      })
    } catch (err) {
      if (err instanceof NewsScriptExecError && err.unsupported && !input.checkSearch) {
        checks.push({
          name: 'searchNews',
          status: 'skipped',
          durationMs: err.diagnostic.durationMs,
          message: 'searchNews not implemented',
        })
      } else {
        const diag = err instanceof NewsScriptExecError ? err.diagnostic : null
        checks.push({
          name: 'searchNews',
          status: 'fail',
          durationMs: diag?.durationMs ?? Date.now() - searchStart,
          message: err instanceof Error ? err.message : String(err),
          ...(diag?.stderr ? { stderr: diag.stderr } : {}),
        })
      }
    }
  }

  const passed = checks.every((c) => c.status !== 'fail')
  return {
    passed,
    entry: input.entry,
    ...(resolvedRuntime ? { resolvedRuntime } : {}),
    mode: declaredMode,
    checks,
    itemCount: validatedItems.length,
    ...(nextPollMs !== undefined ? { nextPollMs } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    sampleItems: validatedItems.slice(0, 5).map((item) => ({
      title: item.title,
      publishedAt: new Date(item.publishedAtMs).toISOString(),
      source: item.source,
      url: item.url,
      categories: item.categories,
      symbols: item.symbols,
      importance: item.importance,
      sentiment: item.sentiment,
    })),
  }
}
