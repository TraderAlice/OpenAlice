/**
 * Stdio JSON v1 protocol for external workspace-hosted Datafeed scripts.
 *
 * One-shot execution model (v1):
 *   1. OpenAlice spawns the script with `cwd = workspace.dir`.
 *   2. OpenAlice writes a single JSON line (`ScriptDatafeedRequest`) to `stdin` and closes `stdin`.
 *   3. The script writes a single JSON object (`ScriptDatafeedResponse`) to `stdout` and exits 0.
 *   4. Any diagnostic logs go to `stderr` (captured for failure diagnostics, never parsed as data).
 *
 * Only `getBars` is strictly required for single-asset scrapers. If a script returns
 * `{ ok: false, error: "...", unsupported: true }` for `getConfig`, `resolveSymbol`,
 * or `searchSymbols`, the host adapter supplies sensible TradingView defaults.
 */

export const SCRIPT_DATAFEED_PROTOCOL_VERSION = 1 as const

export type ScriptDatafeedMethod =
  | 'getConfig'
  | 'searchSymbols'
  | 'resolveSymbol'
  | 'getBars'
  | 'getQuotes'
  | 'getDepth'
  | 'getOptionChain'
  | 'scan'

export interface ScriptDatafeedRequest {
  protocol: typeof SCRIPT_DATAFEED_PROTOCOL_VERSION
  method: ScriptDatafeedMethod
  params: Record<string, unknown>
}

export type ScriptDatafeedResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: string; unsupported?: boolean }

export type ScriptRuntimeKind = 'auto' | 'node' | 'bun' | 'tsx' | 'python' | 'uv'

export const SCRIPT_RUNTIME_KINDS: readonly ScriptRuntimeKind[] = [
  'auto',
  'node',
  'bun',
  'tsx',
  'python',
  'uv',
] as const

export const DEFAULT_SCRIPT_TIMEOUT_MS = 20_000
export const MAX_SCRIPT_TIMEOUT_MS = 120_000
export const MIN_SCRIPT_TIMEOUT_MS = 1_000
export const MAX_SCRIPT_STDOUT_BYTES = 16 * 1024 * 1024
export const MAX_SCRIPT_STDERR_BYTES = 8 * 1024

export const VALID_SOURCE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

export function isValidSourceId(id: string): boolean {
  return VALID_SOURCE_ID_RE.test(id)
}
