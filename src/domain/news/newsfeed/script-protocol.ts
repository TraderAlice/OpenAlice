/**
 * Stdio JSON / NDJSON v1 wire protocol between OpenAlice and Newsfeed scraper scripts.
 *
 * Supports two script-controlled execution modes:
 *  - `poll` (default, zero idle RAM): OpenAlice writes one JSON request line to `stdin`
 *    and closes `stdin`. The script fetches news items and writes one JSON response
 *    (`{ ok: true, data: { items, cursor?, nextPollMs? } }`) to `stdout`, choosing its
 *    own next wakeup interval (`nextPollMs`).
 *  - `stream` (resident daemon for WebSocket/SSE feeds): OpenAlice writes one JSON
 *    `stream` request line to `stdin`, and the long-lived script emits NDJSON frames
 *    (`{ type: 'items' | 'heartbeat' | 'error', ... }`) to `stdout`.
 */

import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_RUNTIME_KINDS,
  VALID_SOURCE_ID_RE,
  isValidSourceId,
  type ScriptRuntimeKind,
} from '../../market-data/datafeed/script-protocol.js'
import type { NewsImportance, NewsSentiment } from '../types.js'

export {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_RUNTIME_KINDS,
  VALID_SOURCE_ID_RE,
  isValidSourceId,
  type ScriptRuntimeKind,
}

export const SCRIPT_NEWSFEED_PROTOCOL_VERSION = 1 as const

export const SCRIPT_NEWSFEED_MODES = ['poll', 'stream'] as const
export type ScriptNewsfeedMode = typeof SCRIPT_NEWSFEED_MODES[number]

export type ScriptNewsfeedMethod =
  | 'getConfig'
  | 'poll'
  | 'stream'
  | 'searchNews'

/** Minimum allowed self-paced poll interval (15 seconds). */
export const MIN_NEWSFEED_POLL_MS = 15_000
/** Maximum allowed self-paced poll interval (6 hours). */
export const MAX_NEWSFEED_POLL_MS = 6 * 3_600_000
/** Default poll interval when neither script nor user overrides it (3 minutes). */
export const DEFAULT_NEWSFEED_POLL_MS = 180_000

/** Hard stdout cap per one-shot invocation (16 MiB). */
export const MAX_NEWS_SCRIPT_STDOUT_BYTES = 16 * 1024 * 1024
/** Maximum NDJSON single-line byte length in stream mode (4 MiB). */
export const MAX_NEWS_STREAM_LINE_BYTES = 4 * 1024 * 1024
/** Maximum stderr tail captured for diagnostics (64 KiB). */
export const MAX_NEWS_SCRIPT_STDERR_BYTES = 64 * 1024

export interface ScriptNewsfeedWatchlistHint {
  readonly assetClass: 'equity' | 'crypto' | 'currency' | 'commodity'
  readonly symbol: string
}

export interface RawScriptNewsItem {
  readonly id?: string | number
  readonly title: string
  readonly content?: string
  /** Unix milliseconds (e.g. `1735689600000`) or ISO-8601 timestamp string. */
  readonly publishedAt: number | string
  readonly url?: string | null
  readonly source?: string | null
  readonly categories?: readonly string[]
  readonly symbols?: readonly string[]
  readonly importance?: NewsImportance
  readonly sentiment?: NewsSentiment
  readonly image?: string | null
}

export interface NormalizedScriptNewsItem {
  readonly id?: string
  readonly title: string
  readonly content: string
  readonly publishedAtMs: number
  readonly url: string | null
  readonly source: string | null
  readonly categories: string[]
  readonly symbols: string[]
  readonly importance: NewsImportance | null
  readonly sentiment: NewsSentiment | null
  readonly image: string | null
}

export interface ScriptNewsfeedConfig {
  readonly mode?: ScriptNewsfeedMode
  readonly defaultPollMs?: number
  readonly supports_search?: boolean
  readonly supports_watchlist?: boolean
  readonly categories?: readonly string[]
}

export interface ScriptNewsfeedPollResult {
  readonly items: readonly RawScriptNewsItem[]
  readonly cursor?: string | null
  readonly nextPollMs?: number
}

export interface ScriptNewsfeedSearchResult {
  readonly items: readonly RawScriptNewsItem[]
}

export type ScriptNewsfeedStreamFrame =
  | {
      readonly type: 'items'
      readonly items: readonly RawScriptNewsItem[]
      readonly cursor?: string | null
    }
  | {
      readonly type: 'heartbeat'
      readonly cursor?: string | null
    }
  | {
      readonly type: 'error'
      readonly error: string
      readonly fatal?: boolean
    }

export interface ScriptNewsfeedRequest<TParams = Record<string, unknown>> {
  readonly protocol: typeof SCRIPT_NEWSFEED_PROTOCOL_VERSION
  readonly method: ScriptNewsfeedMethod
  readonly params: TParams
}

export type ScriptNewsfeedResponse<TData = unknown> =
  | { readonly ok: true; readonly data: TData }
  | { readonly ok: false; readonly error: string; readonly unsupported?: boolean }

export function clampNewsfeedPollMs(raw: number | undefined, fallback = DEFAULT_NEWSFEED_POLL_MS): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(MIN_NEWSFEED_POLL_MS, Math.min(MAX_NEWSFEED_POLL_MS, Math.trunc(raw)))
}
