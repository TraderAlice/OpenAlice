/**
 * Isolated subprocess runner for Workspace-hosted TS and Python Datafeed scripts.
 *
 * Always executes with `cwd = workspaceDir` so each script transparently inherits
 * its own Workspace's `node_modules`, `.venv`, `uv` / `pyproject.toml`, and local
 * config files. Strict stdout/stderr caps and timeout process-tree termination
 * ensure a buggy scraper can never hang or crash OpenAlice.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, extname, join } from 'node:path'
import { terminateProcessTree } from '@traderalice/guardian-runtime'
import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_SCRIPT_STDERR_BYTES,
  MAX_SCRIPT_STDOUT_BYTES,
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_DATAFEED_PROTOCOL_VERSION,
  type ScriptDatafeedMethod,
  type ScriptDatafeedRequest,
  type ScriptDatafeedResponse,
  type ScriptRuntimeKind,
} from './script-protocol.js'
import { resolveEntryAbsPath } from './script-store.js'

export interface ScriptDiagnostic {
  readonly sourceId?: string
  readonly workspaceId?: string
  readonly entry: string
  readonly method: ScriptDatafeedMethod
  readonly command: string[]
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly durationMs: number
  readonly stderr: string
}

export class ScriptExecError extends Error {
  readonly unsupported: boolean
  readonly diagnostic: ScriptDiagnostic

  constructor(message: string, diagnostic: ScriptDiagnostic, opts: { unsupported?: boolean } = {}) {
    super(message)
    this.name = 'ScriptExecError'
    this.unsupported = opts.unsupported ?? false
    this.diagnostic = diagnostic
  }
}

export interface RunScriptOptions {
  workspaceDir: string
  entry: string
  method: ScriptDatafeedMethod
  params?: Record<string, unknown>
  runtime?: ScriptRuntimeKind
  timeoutMs?: number
  sourceId?: string
  workspaceId?: string
  /** Optional extra environment variables scoped exclusively to this script invocation. */
  extraEnv?: Record<string, string>
}

export interface RunScriptResult {
  data: unknown
  durationMs: number
  stderr: string
  command: string[]
  resolvedRuntime: string
}

const JS_TS_EXTS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'])
const PY_EXTS = new Set(['.py'])

const STRIP_ENV_EXACT = new Set([
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'COLORFGBG',
])

const STRIP_ENV_PREFIXES = [
  'VSCODE_',
  'CLAUDE_CODE_',
  'ITERM_',
  'WT_',
  'KITTY_',
  'ALACRITTY_',
  'WEZTERM_',
  'GHOSTTY_',
]

function isBunStandaloneRuntime(): boolean {
  return Boolean((globalThis as { __OPENALICE_BUN_STANDALONE__?: boolean }).__OPENALICE_BUN_STANDALONE__)
}

export function buildScriptEnv(workspaceDir: string, extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (STRIP_ENV_EXACT.has(k)) continue
    if (STRIP_ENV_PREFIXES.some((prefix) => k.startsWith(prefix))) continue
    out[k] = v
  }
  const extraBins: string[] = []
  const localBin = join(workspaceDir, 'node_modules', '.bin')
  if (existsSync(localBin)) extraBins.push(localBin)
  const venvBin = process.platform === 'win32'
    ? join(workspaceDir, '.venv', 'Scripts')
    : join(workspaceDir, '.venv', 'bin')
  if (existsSync(venvBin)) extraBins.push(venvBin)
  if (process.platform !== 'win32') {
    const home = homedir()
    for (const candidate of [
      join(home, '.local', 'bin'),
      join(home, '.bun', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ]) {
      if (existsSync(candidate)) extraBins.push(candidate)
    }
  }
  const existingPath = out['PATH'] ?? ''
  const existingSet = new Set(existingPath.split(delimiter).filter(Boolean))
  const prepend = extraBins.filter((dir) => !existingSet.has(dir))
  if (prepend.length > 0) {
    out['PATH'] = [...prepend, existingPath].filter(Boolean).join(delimiter)
  }
  out['PYTHONIOENCODING'] = 'utf-8'
  out['OPENALICE_DATAFEED_PROTOCOL'] = String(SCRIPT_DATAFEED_PROTOCOL_VERSION)
  if (process.versions['electron']) {
    out['ELECTRON_RUN_AS_NODE'] = '1'
  }
  if (isBunStandaloneRuntime()) {
    out['BUN_BE_BUN'] = '1'
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v !== undefined) out[k] = v
    }
  }
  return out
}

function hasPep723Header(absPath: string): boolean {
  try {
    const head = readFileSync(absPath, 'utf8').slice(0, 1024)
    return /^#\s*\/\/\/\s*script\b/m.test(head)
  } catch {
    return false
  }
}

function findOnPath(binName: string, pathEnv: string | undefined): string | null {
  if (!pathEnv) return null
  const dirs = pathEnv.split(delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${binName}${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

export function resolveScriptCommand(
  workspaceDir: string,
  entry: string,
  runtime: ScriptRuntimeKind = 'auto',
  env: NodeJS.ProcessEnv = process.env,
): { argv: string[]; resolvedRuntime: string; absPath: string } {
  const absPath = resolveEntryAbsPath(workspaceDir, entry)
  if (!existsSync(absPath)) {
    throw new Error(`Datafeed script not found: ${entry} (expected at ${absPath})`)
  }
  const ext = extname(absPath).toLowerCase()
  const isWin = process.platform === 'win32'
  const isBunRuntime = Boolean(process.versions['bun'] || isBunStandaloneRuntime())

  if (runtime === 'node') {
    const nodeBin = isBunRuntime ? (findOnPath('node', env['PATH']) ?? 'node') : process.execPath
    return { argv: [nodeBin, absPath], resolvedRuntime: 'node', absPath }
  }
  if (runtime === 'bun') {
    const bunBin = isBunRuntime ? process.execPath : (findOnPath('bun', env['PATH']) ?? 'bun')
    return { argv: [bunBin, 'run', absPath], resolvedRuntime: 'bun', absPath }
  }
  if (runtime === 'tsx') {
    const localTsx = join(workspaceDir, 'node_modules', '.bin', isWin ? 'tsx.cmd' : 'tsx')
    const tsxBin = existsSync(localTsx) ? localTsx : (findOnPath('tsx', env['PATH']) ?? 'tsx')
    return { argv: [tsxBin, absPath], resolvedRuntime: 'tsx', absPath }
  }
  if (runtime === 'uv') {
    const uvBin = findOnPath('uv', env['PATH']) ?? 'uv'
    const args = hasPep723Header(absPath) ? ['run', '--script', absPath] : ['run', 'python', absPath]
    return { argv: [uvBin, ...args], resolvedRuntime: 'uv', absPath }
  }
  if (runtime === 'python') {
    const venvPy = isWin
      ? join(workspaceDir, '.venv', 'Scripts', 'python.exe')
      : join(workspaceDir, '.venv', 'bin', 'python')
    if (existsSync(venvPy)) {
      return { argv: [venvPy, absPath], resolvedRuntime: 'python-venv', absPath }
    }
    const pyBin = isWin
      ? (findOnPath('python', env['PATH']) ?? 'python')
      : (findOnPath('python3', env['PATH']) ?? findOnPath('python', env['PATH']) ?? 'python3')
    return { argv: [pyBin, absPath], resolvedRuntime: 'python', absPath }
  }

  // runtime === 'auto'
  if (JS_TS_EXTS.has(ext)) {
    if (ext === '.ts' || ext === '.mts' || ext === '.cts') {
      const localTsx = join(workspaceDir, 'node_modules', '.bin', isWin ? 'tsx.cmd' : 'tsx')
      if (existsSync(localTsx)) {
        return { argv: [localTsx, absPath], resolvedRuntime: 'tsx', absPath }
      }
      if (isBunRuntime) {
        return { argv: [process.execPath, 'run', absPath], resolvedRuntime: 'bun', absPath }
      }
      return { argv: [process.execPath, absPath], resolvedRuntime: 'node', absPath }
    }
    if (isBunRuntime) {
      return { argv: [process.execPath, 'run', absPath], resolvedRuntime: 'bun', absPath }
    }
    return { argv: [process.execPath, absPath], resolvedRuntime: 'node', absPath }
  }

  if (PY_EXTS.has(ext)) {
    const venvPy = isWin
      ? join(workspaceDir, '.venv', 'Scripts', 'python.exe')
      : join(workspaceDir, '.venv', 'bin', 'python')
    if (existsSync(venvPy)) {
      return { argv: [venvPy, absPath], resolvedRuntime: 'python-venv', absPath }
    }
    const uvBin = findOnPath('uv', env['PATH'])
    if (uvBin && hasPep723Header(absPath)) {
      return { argv: [uvBin, 'run', '--script', absPath], resolvedRuntime: 'uv', absPath }
    }
    if (uvBin && existsSync(join(workspaceDir, 'pyproject.toml'))) {
      return { argv: [uvBin, 'run', 'python', absPath], resolvedRuntime: 'uv', absPath }
    }
    const pyBin = isWin
      ? (findOnPath('python', env['PATH']) ?? 'python')
      : (findOnPath('python3', env['PATH']) ?? findOnPath('python', env['PATH']) ?? 'python3')
    return { argv: [pyBin, absPath], resolvedRuntime: 'python', absPath }
  }

  throw new Error(
    `Unsupported datafeed script extension "${ext || '(none)'}" for "${entry}". Supported: .ts, .mts, .js, .mjs, .cjs, .py`,
  )
}

function appendCappedTail(current: string, chunk: Buffer, maxBytes: number): string {
  const combined = current + chunk.toString('utf8')
  if (Buffer.byteLength(combined, 'utf8') <= maxBytes) return combined
  return combined.slice(-maxBytes)
}

function parseScriptResponse(stdout: string): ScriptDatafeedResponse {
  const trimmed = stdout.trim()
  if (!trimmed) {
    throw new Error('Datafeed script produced empty stdout (expected a JSON object `{ "ok": true, "data": ... }`)')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // Fallback: parse the last non-empty JSON line in case a dependency printed a banner line.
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
      throw new Error(`Datafeed script stdout is not valid JSON: ${trimmed.slice(0, 240)}`)
    }
    parsed = lastParsed
  }
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as Record<string, unknown>)['ok'] !== 'boolean') {
    throw new Error('Datafeed script response must be a JSON object with boolean `ok` field')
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

export async function runDatafeedScript(opts: RunScriptOptions): Promise<RunScriptResult> {
  const startedAt = Date.now()
  const timeoutMs = Math.max(
    MIN_SCRIPT_TIMEOUT_MS,
    Math.min(MAX_SCRIPT_TIMEOUT_MS, opts.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS),
  )
  const env = buildScriptEnv(opts.workspaceDir, opts.extraEnv)
  let argv: string[]
  let resolvedRuntime: string
  try {
    const resolved = resolveScriptCommand(opts.workspaceDir, opts.entry, opts.runtime ?? 'auto', env)
    argv = resolved.argv
    resolvedRuntime = resolved.resolvedRuntime
  } catch (err) {
    const durationMs = Date.now() - startedAt
    const message = err instanceof Error ? err.message : String(err)
    throw new ScriptExecError(message, {
      ...(opts.sourceId ? { sourceId: opts.sourceId } : {}),
      ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
      entry: opts.entry,
      method: opts.method,
      command: [],
      exitCode: null,
      timedOut: false,
      durationMs,
      stderr: '',
    })
  }

  const [file, ...args] = argv
  const request: ScriptDatafeedRequest = {
    protocol: SCRIPT_DATAFEED_PROTOCOL_VERSION,
    method: opts.method,
    params: opts.params ?? {},
  }

  return new Promise<RunScriptResult>((resolvePromise, rejectPromise) => {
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
      rejectPromise(new ScriptExecError(message, {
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
      finishError(`Datafeed script timed out after ${timeoutMs}ms`, null)
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_SCRIPT_STDOUT_BYTES) {
        overflowed = true
        killChild()
        finishError(`Datafeed script stdout exceeded ${MAX_SCRIPT_STDOUT_BYTES} bytes`, null)
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendCappedTail(stderr, chunk, MAX_SCRIPT_STDERR_BYTES)
    })

    child.once('error', (err) => {
      finishError(`Failed to spawn datafeed script (${file}): ${err.message}`, null)
    })

    child.once('close', (code) => {
      if (settled || timedOut || overflowed) return
      const durationMs = Date.now() - startedAt
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')

      if (code !== 0) {
        // Still try parsing a structured error envelope if the script emitted one before exiting non-zero.
        try {
          const parsed = parseScriptResponse(stdout)
          if (!parsed.ok) {
            finishError(parsed.error, code, Boolean(parsed.unsupported))
            return
          }
        } catch {
          // fall through to exit-code diagnostic
        }
        const stderrFirstLine = stderr.trim().split(/\r?\n/).find((l) => l.trim().length > 0)
        finishError(
          `Datafeed script exited with code ${code ?? 'unknown'}${stderrFirstLine ? `: ${stderrFirstLine}` : ''}`,
          code,
        )
        return
      }

      let response: ScriptDatafeedResponse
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

    // Write the single JSON request line and close stdin.
    child.stdin?.on('error', () => {
      // Child may exit before consuming stdin; close handler reports the real reason.
    })
    child.stdin?.end(JSON.stringify(request) + '\n', 'utf8')
  })
}
