#!/usr/bin/env node
/**
 * Universal zero-dependency ACP launcher & one-shot headless turn runner.
 *
 * Modes:
 *   1. `bridge --pkg <pkg> --ver <ver> [--cli-env <VAR> --cli <bin>]`
 *      Ensures the npm ACP adapter is installed under `<OPENALICE_HOME>/runtime/acp-bridges/`
 *      and pipes stdio transparently to it.
 *   2. `headless [--pkg <pkg> --ver <ver> --cli-env <VAR> --cli <bin> | --cmd <bin> --arg <a>...]
 *                --cwd <dir> [--resume <sessionId>] [--model <id>] --prompt <text>`
 *      Drives a complete one-shot ACP turn (`initialize` -> `session/new` or
 *      `session/load` with in-memory OpenAlice `mcpServers` -> `session/prompt`),
 *      emitting standard JSONL events on stdout (`session`, `tool_execution_start`,
 *      `tool_execution_end`, `message_end`) and exiting cleanly at turn end.
 */

import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const mcpStdioBridgePath = join(__dirname, 'openalice-mcp-stdio.mjs')

function parseArgs(argv) {
  const mode = argv[0]
  const opts = {
    mode,
    pkg: null,
    ver: null,
    cliEnv: null,
    cli: null,
    cmd: null,
    cmdArgs: [],
    cwd: process.cwd(),
    resume: null,
    model: null,
    prompt: '',
  }
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i]
    const next = () => argv[++i] ?? ''
    if (flag === '--pkg') opts.pkg = next()
    else if (flag === '--ver') opts.ver = next()
    else if (flag === '--cli-env') opts.cliEnv = next()
    else if (flag === '--cli') opts.cli = next()
    else if (flag === '--cmd') opts.cmd = next()
    else if (flag === '--arg') opts.cmdArgs.push(next())
    else if (flag === '--cwd') opts.cwd = next()
    else if (flag === '--resume') opts.resume = next()
    else if (flag === '--model') opts.model = next()
    else if (flag === '--prompt') opts.prompt = next()
  }
  return opts
}

function findOnPath(name) {
  if (!name) return null
  if (name.includes('/') || name.includes('\\')) return existsSync(name) ? name : null
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com', ''] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${name}${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function resolveBridgeEntry(installDir, packageName) {
  const pkgRoot = join(installDir, 'node_modules', ...packageName.split('/'))
  const pkgJsonPath = join(pkgRoot, 'package.json')
  if (!existsSync(pkgJsonPath)) return null
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
    if (typeof pkg.bin === 'string') {
      const p = resolve(pkgRoot, pkg.bin)
      return existsSync(p) ? p : null
    }
    if (pkg.bin && typeof pkg.bin === 'object') {
      const first = Object.values(pkg.bin).find((v) => typeof v === 'string' && v.length > 0)
      if (first) {
        const p = resolve(pkgRoot, first)
        if (existsSync(p)) return p
      }
    }
    if (typeof pkg.main === 'string') {
      const p = resolve(pkgRoot, pkg.main)
      return existsSync(p) ? p : null
    }
  } catch {
    return null
  }
  return null
}

async function ensureBridge(packageName, version) {
  const home = process.env.OPENALICE_HOME?.trim() || resolve(homedir(), '.openalice')
  const bridgesRoot = resolve(home, 'runtime', 'acp-bridges')
  const dirName = `${packageName.replace(/^@/, '').replaceAll('/', '__')}@${version}`
  const installDir = join(bridgesRoot, dirName)

  const cached = resolveBridgeEntry(installDir, packageName)
  if (cached) return cached

  process.stderr.write(`[openalice-acp] installing ${packageName}@${version}...\n`)
  const tmpDir = `${installDir}.tmp-${process.pid}-${Date.now()}`
  mkdirSync(tmpDir, { recursive: true })
  try {
    writeFileSync(
      join(tmpDir, 'package.json'),
      JSON.stringify({
        name: 'openalice-acp-bridge-host',
        private: true,
        dependencies: { [packageName]: version },
      }, null, 2) + '\n',
    )
    const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun'
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    let ok = false
    for (const [bin, args] of [
      [bunCmd, ['install', '--production', '--no-save', '--ignore-scripts']],
      [npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts']],
    ]) {
      try {
        await execFileAsync(bin, args, {
          cwd: tmpDir,
          env: process.env,
          timeout: 120_000,
          windowsHide: true,
          shell: process.platform === 'win32' && bin.endsWith('.cmd'),
        })
        if (resolveBridgeEntry(tmpDir, packageName)) {
          ok = true
          break
        }
      } catch {
        // fallback to next package manager
      }
    }
    if (!ok) {
      throw new Error(`Failed to install ${packageName}@${version}; install bun or npm on PATH.`)
    }
    mkdirSync(dirname(installDir), { recursive: true })
    rmSync(installDir, { recursive: true, force: true })
    const { renameSync } = await import('node:fs')
    renameSync(tmpDir, installDir)
    const entry = resolveBridgeEntry(installDir, packageName)
    if (!entry) throw new Error(`Cannot locate entry point in ${packageName}@${version}`)
    return entry
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

async function resolveChildTarget(opts) {
  const extraEnv = {}
  if (opts.pkg && opts.ver) {
    const entry = await ensureBridge(opts.pkg, opts.ver)
    if (opts.cliEnv && opts.cli) {
      const foundCli = findOnPath(opts.cli)
      if (foundCli) extraEnv[opts.cliEnv] = foundCli
    }
    return {
      command: process.execPath,
      args: [entry],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...extraEnv },
    }
  }
  if (!opts.cmd) {
    throw new Error('ACP runner requires either --pkg/--ver or --cmd')
  }
  return {
    command: opts.cmd,
    args: opts.cmdArgs,
    env: { ...process.env },
  }
}

function buildMcpServers(supportsHttp) {
  const mcpBase = process.env.OPENALICE_MCP_URL?.trim()
  if (!mcpBase) return []
  const globalUrl = mcpBase.replace(/\/+$/, '')
  const wsId = process.env.AQ_WS_ID?.trim()
  const wsUrl = wsId ? `${globalUrl}/${encodeURIComponent(wsId)}` : null

  if (supportsHttp) {
    return [
      { type: 'http', name: 'openalice', url: globalUrl, headers: [] },
      ...(wsUrl ? [{ type: 'http', name: 'openalice-workspace', url: wsUrl, headers: [] }] : []),
    ]
  }
  const envEntries = [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }]
  return [
    { name: 'openalice', command: process.execPath, args: [mcpStdioBridgePath, globalUrl], env: envEntries },
    ...(wsUrl
      ? [{ name: 'openalice-workspace', command: process.execPath, args: [mcpStdioBridgePath, wsUrl], env: envEntries }]
      : []),
  ]
}

async function runBridge(opts) {
  const target = await resolveChildTarget(opts)
  const child = spawn(target.command, target.args, {
    cwd: opts.cwd,
    env: target.env,
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(target.command),
  })
  process.stdin.pipe(child.stdin)
  child.stdout.pipe(process.stdout)
  child.on('error', (err) => {
    process.stderr.write(`[openalice-acp] failed to start ACP bridge: ${err.message}\n`)
    process.exit(1)
  })
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    process.exit(code ?? 0)
  })
}

async function runHeadless(opts) {
  const target = await resolveChildTarget(opts)
  const child = spawn(target.command, target.args, {
    cwd: opts.cwd,
    env: target.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(target.command),
  })
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))

  let nextId = 1
  const pending = new Map()
  const assistantChunks = []

  const send = (payload) => {
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  const request = (method, params) => new Promise((resolveReq, rejectReq) => {
    const id = nextId++
    pending.set(id, { resolve: resolveReq, reject: rejectReq })
    send({ jsonrpc: '2.0', id, method, params })
  })

  const emitLine = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`)
  }

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
  rl.on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return

    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else entry.resolve(msg.result)
      return
    }

    if (msg.id !== undefined && msg.method === 'session/request_permission') {
      const options = Array.isArray(msg.params?.options) ? msg.params.options : []
      const allowOpt = options.find((o) => o?.kind === 'allow_once' || o?.kind === 'allow_always') ?? options[0]
      const optionId = allowOpt?.optionId ?? 'allow'
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: { outcome: { outcome: 'selected', optionId } },
      })
      return
    }

    if (msg.method === 'session/update' && msg.params?.update) {
      const u = msg.params.update
      if (u.sessionUpdate === 'agent_message_chunk') {
        const text = u.content?.type === 'text' ? (u.content.text ?? '') : ''
        if (text) assistantChunks.push(text)
      } else if (u.sessionUpdate === 'tool_call' && typeof u.toolCallId === 'string') {
        emitLine({
          type: 'tool_execution_start',
          toolCallId: u.toolCallId,
          toolName: u.title || u.kind || 'tool',
          ...(u.rawInput !== undefined ? { args: u.rawInput } : {}),
        })
      } else if (u.sessionUpdate === 'tool_call_update' && typeof u.toolCallId === 'string') {
        if (u.status === 'completed' || u.status === 'failed') {
          emitLine({
            type: 'tool_execution_end',
            toolCallId: u.toolCallId,
            ...(u.title ? { toolName: u.title } : {}),
            ...(u.rawOutput !== undefined ? { result: u.rawOutput } : {}),
            ...(u.status === 'failed' ? { isError: true } : {}),
          })
        }
      }
    }
  })

  child.on('exit', (code) => {
    for (const [, p] of pending) p.reject(new Error(`ACP process exited (${code ?? 'null'})`))
    pending.clear()
  })

  try {
    const init = await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'openalice', title: 'OpenAlice', version: '1' },
    })
    const supportsHttp = init?.agentCapabilities?.mcpCapabilities?.http === true
    const canLoad = init?.agentCapabilities?.loadSession === true
    const mcpServers = buildMcpServers(supportsHttp)

    let sessionId = opts.resume
    if (sessionId && canLoad) {
      await request('session/load', { sessionId, cwd: opts.cwd, mcpServers })
    } else {
      const created = await request('session/new', { cwd: opts.cwd, mcpServers })
      sessionId = created?.sessionId ?? null
    }
    if (!sessionId) throw new Error('ACP session/new returned no sessionId')

    emitLine({ type: 'session', id: sessionId })

    if (opts.model) {
      await request('session/set_model', { sessionId, modelId: opts.model }).catch(() => undefined)
    }

    await request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: opts.prompt }],
    })

    emitLine({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: assistantChunks.join('') }],
      },
    })
    child.kill('SIGTERM')
    process.exit(0)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    emitLine({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: message,
        content: [],
      },
    })
    process.stderr.write(`[openalice-acp] ${message}\n`)
    child.kill('SIGTERM')
    process.exit(1)
  }
}

const parsed = parseArgs(process.argv.slice(2))
if (parsed.mode === 'bridge') {
  runBridge(parsed).catch((err) => {
    process.stderr.write(`[openalice-acp] ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
} else if (parsed.mode === 'headless') {
  runHeadless(parsed).catch((err) => {
    process.stderr.write(`[openalice-acp] ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
} else {
  process.stderr.write(`Unknown openalice-acp-runner mode: ${String(parsed.mode)}\n`)
  process.exit(1)
}
