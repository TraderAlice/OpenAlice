/**
 * Cross-language stdio NDJSON subprocess runner & ephemeral session pool
 * for UTA Broker Plugins.
 *
 * Design principles:
 * - Upper callers issue stateless requests; the pool spawns the plugin process
 *   lazily on first request and keeps it warm ONLY during active bursts.
 * - After `idleTimeoutMs` (default 60s) of inactivity, the session sends a
 *   graceful `close` message and reaps the subprocess so idle accounts consume
 *   0 processes and never hold stale sockets across laptop sleep/wake.
 * - Watches the entry file's `mtimeMs` before dispatching: editing a plugin
 *   script on disk immediately tears down any warm process and respawns fresh.
 * - Supports TypeScript/JS (`.ts`, `.js`), Python (`.py`, `uv` PEP-723, `.venv`),
 *   and compiled native executables (Rust, Go, C++, etc.).
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { terminateProcessTree } from '@traderalice/guardian-runtime'
import { BrokerError, type BrokerConnectionStateEvent, type BrokerErrorCode } from '@traderalice/uta-protocol'
import { buildScriptEnv, resolveScriptCommand } from '../../market-data/datafeed/script-runner.js'
import { resolveEntryAbsPath } from '../../market-data/datafeed/script-store.js'
import {
  BROKER_PLUGIN_PROTOCOL_VERSION,
  DEFAULT_PLUGIN_IDLE_TIMEOUT_MS,
  DEFAULT_PLUGIN_TIMEOUT_MS,
  MAX_PLUGIN_LINE_BYTES,
  MAX_PLUGIN_STDERR_BYTES,
  MAX_PLUGIN_TIMEOUT_MS,
  MIN_PLUGIN_TIMEOUT_MS,
  type BrokerPluginMethod,
  type BrokerPluginRequest,
  type BrokerPluginResponse,
  type BrokerPluginRuntimeKind,
} from './plugin-protocol.js'

const SCRIPT_EXTS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.py'])
const BROKER_ERROR_CODES = new Set<string>([
  'CONFIG',
  'AUTH',
  'NETWORK',
  'EXCHANGE',
  'MARKET_CLOSED',
  'CONNECTING',
  'UNKNOWN',
])

export interface ResolvedPluginCommand {
  argv: string[]
  resolvedRuntime: string
  absPath: string
}

export function buildBrokerPluginEnv(
  pluginDir: string,
  cacheDir: string,
  extraEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env = buildScriptEnv(pluginDir, extraEnv)
  env['OPENALICE_BROKER_PROTOCOL'] = String(BROKER_PLUGIN_PROTOCOL_VERSION)
  env['OPENALICE_BROKER_CACHE_DIR'] = cacheDir
  if (process.versions['electron']) {
    env['ELECTRON_RUN_AS_NODE'] = '1'
  }
  if ((globalThis as { __OPENALICE_BUN_STANDALONE__?: boolean }).__OPENALICE_BUN_STANDALONE__) {
    env['BUN_BE_BUN'] = '1'
  }
  return env
}

function isExecutableFile(absPath: string): boolean {
  if (process.platform === 'win32') {
    const ext = extname(absPath).toLowerCase()
    return ext === '.exe' || ext === '.bat' || ext === '.cmd'
  }
  try {
    accessSync(absPath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveBrokerPluginCommand(
  pluginDir: string,
  entry: string,
  runtime: BrokerPluginRuntimeKind = 'auto',
  env: NodeJS.ProcessEnv = process.env,
): ResolvedPluginCommand {
  const absPath = resolveEntryAbsPath(pluginDir, entry)
  if (!existsSync(absPath)) {
    throw new BrokerError('CONFIG', `Broker plugin entry not found: ${entry} (expected at ${absPath})`)
  }
  const ext = extname(absPath).toLowerCase()

  if (runtime === 'binary') {
    return { argv: [absPath], resolvedRuntime: 'binary', absPath }
  }

  if (runtime === 'auto' && !SCRIPT_EXTS.has(ext)) {
    if (isExecutableFile(absPath)) {
      return { argv: [absPath], resolvedRuntime: 'binary', absPath }
    }
    throw new BrokerError(
      'CONFIG',
      `Unsupported broker plugin entry "${entry}". Use .ts/.js/.py or a chmod +x compiled binary.`,
    )
  }

  return resolveScriptCommand(pluginDir, entry, runtime === 'auto' ? 'auto' : runtime, env)
}

function appendCappedTail(current: string, chunk: Buffer, maxBytes: number): string {
  const combined = current + chunk.toString('utf8')
  if (Buffer.byteLength(combined, 'utf8') <= maxBytes) return combined
  return combined.slice(-maxBytes)
}

function toBrokerError(resp: Extract<BrokerPluginResponse, { ok: false }>): BrokerError {
  if (resp.code && BROKER_ERROR_CODES.has(resp.code)) {
    return new BrokerError(resp.code as BrokerErrorCode, resp.error)
  }
  return BrokerError.from(new Error(resp.error))
}

function getFileMtimeMs(absPath: string): number {
  try {
    return statSync(absPath).mtimeMs
  } catch {
    return 0
  }
}

export interface BrokerPluginInvokeOptions {
  pluginDir: string
  entry: string
  cacheDir: string
  method: BrokerPluginMethod
  params?: Record<string, unknown>
  runtime?: BrokerPluginRuntimeKind
  timeoutMs?: number
  extraEnv?: Record<string, string>
}

/**
 * Execute a single stateless invocation against a plugin (used by `describe` and `verify`).
 */
export async function runBrokerPluginOneShot(opts: BrokerPluginInvokeOptions): Promise<{
  data: unknown
  durationMs: number
  stderr: string
  resolvedRuntime: string
}> {
  const startedAt = Date.now()
  const timeoutMs = Math.max(
    MIN_PLUGIN_TIMEOUT_MS,
    Math.min(MAX_PLUGIN_TIMEOUT_MS, opts.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS),
  )
  const env = buildBrokerPluginEnv(opts.pluginDir, opts.cacheDir, opts.extraEnv)
  const { argv, resolvedRuntime } = resolveBrokerPluginCommand(
    opts.pluginDir,
    opts.entry,
    opts.runtime ?? 'auto',
    env,
  )
  const [file, ...args] = argv
  const req: BrokerPluginRequest = {
    protocol: BROKER_PLUGIN_PROTOCOL_VERSION,
    id: 1,
    method: opts.method,
    params: opts.params ?? {},
  }

  return new Promise((resolvePromise, rejectPromise) => {
    let stderr = ''
    let settled = false
    let parsedResponse: BrokerPluginResponse | null = null

    const child = spawn(file!, args, {
      cwd: opts.pluginDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const killChild = () => {
      if (child.pid !== undefined) {
        void terminateProcessTree(child.pid).catch(() => {
          try { child.kill('SIGKILL') } catch { /* ignore */ }
        })
      } else {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }
    }

    const finishError = (err: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killChild()
      rejectPromise(err)
    }

    const finishOk = (resp: BrokerPluginResponse) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // Politely close stdin & reap so resident-loop plugins exit immediately after one-shot probe.
      try { child.stdin?.end() } catch { /* ignore */ }
      killChild()
      if (!resp.ok) {
        rejectPromise(toBrokerError(resp))
        return
      }
      resolvePromise({
        data: resp.data,
        durationMs: Date.now() - startedAt,
        stderr: stderr.trim(),
        resolvedRuntime,
      })
    }

    const timer = setTimeout(() => {
      finishError(new BrokerError('NETWORK', `Broker plugin ${opts.method} timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (line) => {
        if (settled) return
        if (Buffer.byteLength(line, 'utf8') > MAX_PLUGIN_LINE_BYTES) {
          finishError(new BrokerError('UNKNOWN', `Broker plugin stdout line exceeded ${MAX_PLUGIN_LINE_BYTES} bytes`))
          return
        }
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) return
        try {
          const obj = JSON.parse(trimmed) as Record<string, unknown>
          if (typeof obj['ok'] === 'boolean') {
            parsedResponse = obj as unknown as BrokerPluginResponse
            finishOk(parsedResponse)
          }
        } catch {
          // ignore non-JSON banner lines
        }
      })
    }

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendCappedTail(stderr, chunk, MAX_PLUGIN_STDERR_BYTES)
    })

    child.once('error', (err) => {
      finishError(new BrokerError('CONFIG', `Failed to spawn broker plugin (${file}): ${err.message}`))
    })

    child.once('close', (code) => {
      if (settled) return
      if (parsedResponse) {
        finishOk(parsedResponse)
        return
      }
      const stderrLine = stderr.trim().split(/\r?\n/).find((l) => l.trim().length > 0)
      finishError(
        new BrokerError(
          'UNKNOWN',
          `Broker plugin exited (${code ?? 'unknown'}) without JSON response${stderrLine ? `: ${stderrLine}` : ''}`,
        ),
      )
    })

    child.stdin?.on('error', () => { /* child exit handler surfaces root cause */ })
    child.stdin?.write(JSON.stringify(req) + '\n', 'utf8')
    // Do NOT close stdin immediately before response in case the plugin uses readline async iterator,
    // wait — closing stdin (`end`) after writing 1 line causes both `for await (line of rl)` AND
    // `fs.readFileSync(0)` one-shot scripts to read the line and exit cleanly!
    child.stdin?.end()
  })
}

export interface SessionConfig {
  sessionKey: string
  pluginDir: string
  entry: string
  cacheDir: string
  runtime?: BrokerPluginRuntimeKind
  idleTimeoutMs?: number
  defaultTimeoutMs?: number
  extraEnv?: Record<string, string>
  initParams: Record<string, unknown>
  onConnectionState?: (event: BrokerConnectionStateEvent) => void
}

interface PendingCall {
  id: number
  method: BrokerPluginMethod
  resolve: (data: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface SpawnedChildHandle {
  readonly proc: ChildProcess
  readonly pending: Map<number, PendingCall>
  stderr: string
  exitedCode: number | null
  hasExited: boolean
}

class EphemeralPluginProcess {
  private handle: SpawnedChildHandle | null = null
  private nextId = 1
  private initialized = false
  private initInFlight: Promise<void> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private spawnedMtimeMs = 0
  private oneShotDetected = false
  private closed = false
  /** Serialize calls on the same session so single-socket venues (e.g. IBKR TWS) never race on init/close. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly cfg: SessionConfig) {}

  enqueue<T = unknown>(
    method: BrokerPluginMethod,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    const run = () => this.invokeInternal<T>(method, params, timeoutMs)
    const next = this.queue.then(run, run)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    const ttl = this.cfg.idleTimeoutMs ?? DEFAULT_PLUGIN_IDLE_TIMEOUT_MS
    if (ttl <= 0) return
    this.idleTimer = setTimeout(() => {
      void this.dispose()
    }, ttl)
    this.idleTimer.unref?.()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private ensureAliveProcess(): SpawnedChildHandle {
    const env = buildBrokerPluginEnv(this.cfg.pluginDir, this.cfg.cacheDir, this.cfg.extraEnv)
    const { argv, absPath } = resolveBrokerPluginCommand(
      this.cfg.pluginDir,
      this.cfg.entry,
      this.cfg.runtime ?? 'auto',
      env,
    )
    const currentMtime = getFileMtimeMs(absPath)
    if (this.spawnedMtimeMs > 0 && currentMtime !== this.spawnedMtimeMs) {
      // Hot-reload: plugin entry mutated on disk! Tear down stale child immediately.
      this.oneShotDetected = false
      this.killProcessOnly()
    }
    if (this.handle && !this.handle.hasExited && this.handle.proc.exitCode === null) {
      return this.handle
    }

    const [file, ...args] = argv
    this.initialized = false
    this.initInFlight = null
    this.spawnedMtimeMs = currentMtime

    const child = spawn(file!, args, {
      cwd: this.cfg.pluginDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const handle: SpawnedChildHandle = {
      proc: child,
      pending: new Map<number, PendingCall>(),
      stderr: '',
      exitedCode: null,
      hasExited: false,
    }
    this.handle = handle

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (line) => {
        if (Buffer.byteLength(line, 'utf8') > MAX_PLUGIN_LINE_BYTES) return
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) return
        let obj: Record<string, unknown>
        try {
          obj = JSON.parse(trimmed) as Record<string, unknown>
        } catch {
          return
        }

        // Push event
        if (obj['event'] === 'connectionState' && obj['data'] && typeof obj['data'] === 'object') {
          this.cfg.onConnectionState?.(obj['data'] as BrokerConnectionStateEvent)
          return
        }

        if (typeof obj['ok'] !== 'boolean') return
        const resp = obj as unknown as BrokerPluginResponse
        const targetId = typeof resp.id === 'number'
          ? resp.id
          : (handle.pending.size === 1 ? Array.from(handle.pending.keys())[0] : undefined)
        if (targetId === undefined) return
        const call = handle.pending.get(targetId)
        if (!call) return
        handle.pending.delete(targetId)
        clearTimeout(call.timer)
        if (resp.ok) {
          call.resolve(resp.data)
        } else {
          call.reject(toBrokerError(resp))
        }
      })
    }

    child.stderr?.on('data', (chunk: Buffer) => {
      handle.stderr = appendCappedTail(handle.stderr, chunk, MAX_PLUGIN_STDERR_BYTES)
    })

    const onExit = (reason: string, code: number | null) => {
      handle.hasExited = true
      handle.exitedCode = code
      if (this.handle === handle) {
        this.handle = null
        this.initialized = false
        this.initInFlight = null
      }
      if (handle.pending.size > 0) {
        const stderrLine = handle.stderr.trim().split(/\r?\n/).find((l) => l.trim().length > 0)
        const err = Object.assign(
          new BrokerError(
            'NETWORK',
            `Broker plugin process exited (${reason})${stderrLine ? `: ${stderrLine}` : ''}`,
          ),
          { exitedCleanZero: code === 0 && !stderrLine },
        )
        for (const [, call] of handle.pending) {
          clearTimeout(call.timer)
          call.reject(err)
        }
        handle.pending.clear()
      }
    }

    child.once('error', (err) => onExit(err.message, null))
    child.once('exit', (code) => {
      handle.hasExited = true
      handle.exitedCode = code
    })
    child.once('close', (code) => onExit(`code ${code ?? 'null'}`, code))
    return handle
  }

  private sendRaw<T>(method: BrokerPluginMethod, params: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    const handle = this.ensureAliveProcess()
    const child = handle.proc
    const id = this.nextId++
    const boundedTimeout = Math.max(
      MIN_PLUGIN_TIMEOUT_MS,
      Math.min(MAX_PLUGIN_TIMEOUT_MS, timeoutMs ?? this.cfg.defaultTimeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS),
    )

    const req: BrokerPluginRequest = {
      protocol: BROKER_PLUGIN_PROTOCOL_VERSION,
      id,
      method,
      params,
    }

    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        handle.pending.delete(id)
        if (this.handle === handle) {
          this.killProcessOnly()
        }
        rejectPromise(new BrokerError('NETWORK', `Broker plugin ${method} timed out after ${boundedTimeout}ms`))
      }, boundedTimeout)

      handle.pending.set(id, {
        id,
        method,
        resolve: (d) => resolvePromise(d as T),
        reject: rejectPromise,
        timer,
      })

      try {
        child.stdin?.write(JSON.stringify(req) + '\n', 'utf8')
      } catch (err) {
        clearTimeout(timer)
        handle.pending.delete(id)
        if (this.handle === handle) {
          this.killProcessOnly()
        }
        rejectPromise(BrokerError.from(err, 'NETWORK'))
      }
    })
  }

  private async invokeOneShotFallback<T>(
    method: BrokerPluginMethod,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T> {
    const res = await runBrokerPluginOneShot({
      pluginDir: this.cfg.pluginDir,
      entry: this.cfg.entry,
      cacheDir: this.cfg.cacheDir,
      method,
      params: {
        ...this.cfg.initParams,
        ...params,
        _context: this.cfg.initParams,
      },
      runtime: this.cfg.runtime,
      timeoutMs: timeoutMs ?? this.cfg.defaultTimeoutMs,
      extraEnv: this.cfg.extraEnv,
    })
    return res.data as T
  }

  private async invokeInternal<T>(
    method: BrokerPluginMethod,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T> {
    if (this.closed) {
      throw new BrokerError('NETWORK', `Broker plugin session "${this.cfg.sessionKey}" is closed`)
    }
    this.clearIdleTimer()
    try {
      const env = buildBrokerPluginEnv(this.cfg.pluginDir, this.cfg.cacheDir, this.cfg.extraEnv)
      const { absPath } = resolveBrokerPluginCommand(
        this.cfg.pluginDir,
        this.cfg.entry,
        this.cfg.runtime ?? 'auto',
        env,
      )
      const currentMtime = getFileMtimeMs(absPath)
      if (this.spawnedMtimeMs > 0 && currentMtime !== this.spawnedMtimeMs) {
        this.oneShotDetected = false
        this.killProcessOnly()
      }

      if (this.oneShotDetected && method !== 'close') {
        this.spawnedMtimeMs = currentMtime
        return await this.invokeOneShotFallback<T>(method, params, timeoutMs)
      }

      let justInitialized = false
      this.ensureAliveProcess()
      if (!this.initialized && method !== 'init' && method !== 'describe' && method !== 'close') {
        if (!this.initInFlight) {
          this.initInFlight = this.sendRaw('init', this.cfg.initParams, timeoutMs).then(() => {
            this.initialized = true
          }).finally(() => {
            this.initInFlight = null
          })
        }
        await this.initInFlight
        justInitialized = true
      }
      if (method === 'init') {
        const res = await this.sendRaw<T>('init', { ...this.cfg.initParams, ...params }, timeoutMs)
        this.initialized = true
        return res
      }
      // Include init context inside params._context as well so simple stateless scripts work without tracking init.
      const mergedParams = {
        ...params,
        _context: this.cfg.initParams,
      }
      try {
        return await this.sendRaw<T>(method, mergedParams, timeoutMs)
      } catch (err) {
        if (justInitialized && (err as { exitedCleanZero?: boolean })?.exitedCleanZero) {
          this.oneShotDetected = true
          return await this.invokeOneShotFallback<T>(method, params, timeoutMs)
        }
        throw err
      }
    } finally {
      if (!this.closed && this.handle) {
        this.resetIdleTimer()
      }
    }
  }

  private killProcessOnly(): void {
    const handle = this.handle
    this.handle = null
    this.initialized = false
    this.initInFlight = null
    if (!handle) return
    const child = handle.proc
    try { child.stdin?.end() } catch { /* ignore */ }
    if (child.pid !== undefined) {
      void terminateProcessTree(child.pid).catch(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      })
    } else {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }
  }

  async dispose(): Promise<void> {
    this.clearIdleTimer()
    const handle = this.handle
    if (!handle) return
    try {
      await this.sendRaw('close', {}, 2_500).catch(() => {})
    } finally {
      this.killProcessOnly()
    }
  }

  async closePermanently(): Promise<void> {
    this.closed = true
    await this.dispose()
  }
}

export class BrokerPluginSessionPool {
  private sessions = new Map<string, EphemeralPluginProcess>()

  getOrCreateSession(cfg: SessionConfig): EphemeralPluginProcess {
    let session = this.sessions.get(cfg.sessionKey)
    if (!session) {
      session = new EphemeralPluginProcess(cfg)
      this.sessions.set(cfg.sessionKey, session)
    }
    return session
  }

  async dropSession(sessionKey: string): Promise<void> {
    const session = this.sessions.get(sessionKey)
    if (!session) return
    this.sessions.delete(sessionKey)
    await session.closePermanently()
  }

  async closeAll(): Promise<void> {
    const all = Array.from(this.sessions.values())
    this.sessions.clear()
    await Promise.allSettled(all.map((s) => s.closePermanently()))
  }
}
