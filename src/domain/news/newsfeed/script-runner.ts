/**
 * Isolated subprocess runner for official and Workspace-hosted Newsfeed scripts.
 *
 * Reuses `buildScriptEnv` and `resolveScriptCommand` from the Datafeed engine so
 * Node/TSX/Bun and Python/uv (PEP 723 inline dependencies) behave identically
 * across K-line Datafeeds and Newsfeeds. Adds `spawnNewsfeedStream` for long-lived
 * NDJSON streaming scrapers (WebSocket / SSE / self-timed daemons).
 */

import { spawn } from 'node:child_process'
import { terminateProcessTree } from '@traderalice/guardian-runtime'
import { buildScriptEnv, resolveScriptCommand } from '../../market-data/datafeed/index.js'
import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_NEWS_SCRIPT_STDERR_BYTES,
  MAX_NEWS_SCRIPT_STDOUT_BYTES,
  MAX_NEWS_STREAM_LINE_BYTES,
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_NEWSFEED_PROTOCOL_VERSION,
  type ScriptNewsfeedMethod,
  type ScriptNewsfeedRequest,
  type ScriptNewsfeedResponse,
  type ScriptNewsfeedStreamFrame,
  type ScriptRuntimeKind,
} from './script-protocol.js'

export interface NewsScriptDiagnostic {
  readonly sourceId?: string
  readonly workspaceId?: string
  readonly entry: string
  readonly method: ScriptNewsfeedMethod
  readonly command: string[]
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly durationMs: number
  readonly stderr: string
}

export class NewsScriptExecError extends Error {
  readonly unsupported: boolean
  readonly diagnostic: NewsScriptDiagnostic

  constructor(message: string, diagnostic: NewsScriptDiagnostic, opts: { unsupported?: boolean } = {}) {
    super(message)
    this.name = 'NewsScriptExecError'
    this.unsupported = opts.unsupported ?? false
    this.diagnostic = diagnostic
  }
}

export interface RunNewsScriptOptions {
  workspaceDir: string
  entry: string
  method: Exclude<ScriptNewsfeedMethod, 'stream'>
  params?: Record<string, unknown>
  runtime?: ScriptRuntimeKind
  timeoutMs?: number
  sourceId?: string
  workspaceId?: string
  extraEnv?: Record<string, string>
}

export interface RunNewsScriptResult {
  data: unknown
  durationMs: number
  stderr: string
  command: string[]
  resolvedRuntime: string
}

export interface SpawnNewsStreamOptions {
  workspaceDir: string
  entry: string
  params?: Record<string, unknown>
  runtime?: ScriptRuntimeKind
  sourceId?: string
  workspaceId?: string
  extraEnv?: Record<string, string>
  onFrame: (frame: ScriptNewsfeedStreamFrame) => void | Promise<void>
  onStderr?: (stderrTail: string) => void
  onExit?: (info: { code: number | null; stderr: string; command: string[] }) => void
  onError?: (err: Error) => void
}

export interface NewsStreamHandle {
  readonly pid: number | undefined
  readonly absPath: string
  readonly command: string[]
  readonly resolvedRuntime: string
  stop(): Promise<void>
}

function appendCappedTail(current: string, chunk: Buffer, maxBytes: number): string {
  const combined = current + chunk.toString('utf8')
  if (Buffer.byteLength(combined, 'utf8') <= maxBytes) return combined
  return combined.slice(-maxBytes)
}

function parseScriptResponse(stdout: string): ScriptNewsfeedResponse {
  const trimmed = stdout.trim()
  if (!trimmed) {
    throw new Error('Newsfeed script produced empty stdout (expected `{ "ok": true, "data": ... }`)')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    let lastParsed: unknown
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const candidate = JSON.parse(lines[i]!)
        if (candidate && typeof candidate === 'object' && 'ok' in candidate) {
          lastParsed = candidate
          break
        }
      } catch {
        // continue scanning upwards
      }
    }
    if (lastParsed === undefined) {
      throw new Error(`Newsfeed script stdout is not valid JSON: ${trimmed.slice(0, 240)}`)
    }
    parsed = lastParsed
  }
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as Record<string, unknown>)['ok'] !== 'boolean') {
    throw new Error('Newsfeed script response must be a JSON object with boolean `ok` field')
  }
  const obj = parsed as Record<string, unknown>
  if (obj['ok'] === true) {
    return { ok: true, data: obj['data'] }
  }
  return {
    ok: false,
    error: typeof obj['error'] === 'string' && obj['error'].trim() ? obj['error'].trim() : 'Script returned ok: false',
    ...(obj['unsupported'] === true ? { unsupported: true } : {}),
  }
}

export async function runNewsfeedScript(opts: RunNewsScriptOptions): Promise<RunNewsScriptResult> {
  const startedAt = Date.now()
  const timeoutMs = Math.max(
    MIN_SCRIPT_TIMEOUT_MS,
    Math.min(MAX_SCRIPT_TIMEOUT_MS, opts.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS),
  )
  const env = buildScriptEnv(opts.workspaceDir, {
    OPENALICE_NEWSFEED_PROTOCOL: String(SCRIPT_NEWSFEED_PROTOCOL_VERSION),
    ...opts.extraEnv,
  })

  let argv: string[]
  let resolvedRuntime: string
  try {
    const resolved = resolveScriptCommand(opts.workspaceDir, opts.entry, opts.runtime ?? 'auto', env)
    argv = resolved.argv
    resolvedRuntime = resolved.resolvedRuntime
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new NewsScriptExecError(message, {
      ...(opts.sourceId ? { sourceId: opts.sourceId } : {}),
      ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
      entry: opts.entry,
      method: opts.method,
      command: [],
      exitCode: null,
      timedOut: false,
      durationMs: Date.now() - startedAt,
      stderr: '',
    })
  }

  const [file, ...args] = argv
  const request: ScriptNewsfeedRequest = {
    protocol: SCRIPT_NEWSFEED_PROTOCOL_VERSION,
    method: opts.method,
    params: opts.params ?? {},
  }

  return new Promise<RunNewsScriptResult>((resolvePromise, rejectPromise) => {
    let stdoutBytes = 0
    const stdoutChunks: Buffer[] = []
    let stderr = ''
    let timedOut = false
    let overflowed = false
    let settled = false

    const child = spawn(file!, args, {
      cwd: opts.workspaceDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const finishError = (message: string, exitCode: number | null, unsupported = false) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      rejectPromise(new NewsScriptExecError(message, {
        ...(opts.sourceId ? { sourceId: opts.sourceId } : {}),
        ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
        entry: opts.entry,
        method: opts.method,
        command: argv,
        exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
        stderr: stderr.trim(),
      }, { unsupported }))
    }

    const killChild = () => {
      if (child.pid !== undefined) {
        void terminateProcessTree(child.pid).catch(() => {
          try { child.kill('SIGKILL') } catch { /* ignore */ }
        })
      } else {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      killChild()
      finishError(`Newsfeed script timed out after ${timeoutMs}ms`, null)
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_NEWS_SCRIPT_STDOUT_BYTES) {
        overflowed = true
        killChild()
        finishError(`Newsfeed script stdout exceeded ${MAX_NEWS_SCRIPT_STDOUT_BYTES} bytes`, null)
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendCappedTail(stderr, chunk, MAX_NEWS_SCRIPT_STDERR_BYTES)
    })

    child.once('error', (err) => {
      finishError(`Failed to spawn newsfeed script (${file}): ${err.message}`, null)
    })

    child.once('close', (code) => {
      if (settled || timedOut || overflowed) return
      const durationMs = Date.now() - startedAt
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')

      if (code !== 0) {
        try {
          const parsed = parseScriptResponse(stdout)
          if (!parsed.ok) {
            finishError(parsed.error, code, Boolean(parsed.unsupported))
            return
          }
        } catch {
          // fall through
        }
        const stderrFirstLine = stderr.trim().split(/\r?\n/).find((l) => l.trim().length > 0)
        finishError(
          `Newsfeed script exited with code ${code ?? 'unknown'}${stderrFirstLine ? `: ${stderrFirstLine}` : ''}`,
          code,
        )
        return
      }

      let response: ScriptNewsfeedResponse
      try {
        response = parseScriptResponse(stdout)
      } catch (err) {
        finishError(err instanceof Error ? err.message : String(err), code)
        return
      }

      if (!response.ok) {
        finishError(response.error, code, Boolean(response.unsupported))
        return
      }

      settled = true
      clearTimeout(timer)
      resolvePromise({
        data: response.data,
        durationMs,
        stderr: stderr.trim(),
        command: argv,
        resolvedRuntime,
      })
    })

    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify(request) + '\n', 'utf8')
  })
}

export function parseStreamFrame(line: string): ScriptNewsfeedStreamFrame | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  const parsed = JSON.parse(trimmed) as Record<string, unknown>
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Stream frame must be a JSON object')
  }
  // Support `{ ok: false, error, unsupported }` envelope if a poll-only script was invoked as stream
  if (parsed['ok'] === false && typeof parsed['error'] === 'string') {
    return { type: 'error', error: parsed['error'], fatal: true }
  }
  if (parsed['type'] === 'items' && Array.isArray(parsed['items'])) {
    return {
      type: 'items',
      items: parsed['items'] as ScriptNewsfeedStreamFrame & { type: 'items' } extends { items: infer I } ? I : never,
      ...(typeof parsed['cursor'] === 'string' || parsed['cursor'] === null ? { cursor: parsed['cursor'] as string | null } : {}),
    }
  }
  if (parsed['type'] === 'heartbeat') {
    return {
      type: 'heartbeat',
      ...(typeof parsed['cursor'] === 'string' || parsed['cursor'] === null ? { cursor: parsed['cursor'] as string | null } : {}),
    }
  }
  if (parsed['type'] === 'error') {
    return {
      type: 'error',
      error: typeof parsed['error'] === 'string' && parsed['error'].trim() ? parsed['error'].trim() : 'Stream error',
      ...(parsed['fatal'] === true ? { fatal: true } : {}),
    }
  }
  throw new Error(`Unrecognized stream frame type "${String(parsed['type'] ?? '(missing)')}"`)
}

export function spawnNewsfeedStream(opts: SpawnNewsStreamOptions): NewsStreamHandle {
  const env = buildScriptEnv(opts.workspaceDir, {
    OPENALICE_NEWSFEED_PROTOCOL: String(SCRIPT_NEWSFEED_PROTOCOL_VERSION),
    ...opts.extraEnv,
  })
  const resolved = resolveScriptCommand(opts.workspaceDir, opts.entry, opts.runtime ?? 'auto', env)
  const [file, ...args] = resolved.argv
  const child = spawn(file!, args, {
    cwd: opts.workspaceDir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  let stderr = ''
  let lineBuffer = ''
  let stopped = false
  let exitPromiseResolve: (() => void) | null = null
  const exitPromise = new Promise<void>((r) => {
    exitPromiseResolve = r
  })

  child.stdout?.on('data', (chunk: Buffer) => {
    if (stopped) return
    lineBuffer += chunk.toString('utf8')
    if (Buffer.byteLength(lineBuffer, 'utf8') > MAX_NEWS_STREAM_LINE_BYTES) {
      opts.onError?.(new Error(`Stream NDJSON line exceeded ${MAX_NEWS_STREAM_LINE_BYTES} bytes`))
      lineBuffer = ''
      return
    }
    let newlineIdx = lineBuffer.indexOf('\n')
    while (newlineIdx !== -1) {
      const rawLine = lineBuffer.slice(0, newlineIdx)
      lineBuffer = lineBuffer.slice(newlineIdx + 1)
      try {
        const frame = parseStreamFrame(rawLine)
        if (frame) {
          void Promise.resolve(opts.onFrame(frame)).catch((err: unknown) => {
            opts.onError?.(err instanceof Error ? err : new Error(String(err)))
          })
        }
      } catch (err) {
        opts.onError?.(err instanceof Error ? err : new Error(String(err)))
      }
      newlineIdx = lineBuffer.indexOf('\n')
    }
  })

  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = appendCappedTail(stderr, chunk, MAX_NEWS_SCRIPT_STDERR_BYTES)
    opts.onStderr?.(stderr.trim())
  })

  child.once('error', (err) => {
    opts.onError?.(new Error(`Failed to spawn newsfeed stream (${file}): ${err.message}`))
  })

  child.once('close', (code) => {
    exitPromiseResolve?.()
    if (!stopped) {
      opts.onExit?.({ code, stderr: stderr.trim(), command: resolved.argv })
    }
  })

  const request: ScriptNewsfeedRequest = {
    protocol: SCRIPT_NEWSFEED_PROTOCOL_VERSION,
    method: 'stream',
    params: opts.params ?? {},
  }
  child.stdin?.on('error', () => {})
  child.stdin?.end(JSON.stringify(request) + '\n', 'utf8')

  return {
    pid: child.pid,
    absPath: resolved.absPath,
    command: resolved.argv,
    resolvedRuntime: resolved.resolvedRuntime,
    async stop() {
      if (stopped) return exitPromise
      stopped = true
      if (child.pid !== undefined) {
        await terminateProcessTree(child.pid).catch(() => {
          try { child.kill('SIGKILL') } catch { /* ignore */ }
        })
      } else {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }
      await Promise.race([
        exitPromise,
        new Promise<void>((r) => setTimeout(r, 1500)),
      ])
    },
  }
}
