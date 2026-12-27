#!/usr/bin/env node
/**
 * Headless Component Fixture Screenshot Runner (`pnpm fixtures:shot`).
 *
 * Inspired by Orca's `fixtures:shot` workflow, implemented with zero extra npm
 * dependencies by speaking raw Chrome DevTools Protocol (CDP) over `ws` to an
 * installed headless Chromium / Chrome / Edge binary (`--headless=new`, never
 * opening a window or stealing desktop focus).
 *
 * Usage:
 *   pnpm fixtures:shot --list
 *   pnpm fixtures:shot market/overview/MarketOverview --theme both
 *   pnpm fixtures:shot market/overview/MarketOverview:wall --theme dark --scale 2
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import WebSocket from 'ws'

function parseArgs(argv) {
  const opts = {
    query: '',
    list: false,
    theme: 'dark', // 'dark' | 'light' | 'both'
    scale: 2,
    width: null,
    height: null,
    outDir: resolve(process.cwd(), '.cache', 'fixtures'),
    baseUrl: process.env.OPENALICE_FIXTURES_URL || '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--list') opts.list = true
    else if (arg === '--theme') opts.theme = argv[++i] || 'dark'
    else if (arg === '--scale') opts.scale = Number(argv[++i] || 2)
    else if (arg === '--width') opts.width = Number(argv[++i])
    else if (arg === '--height') opts.height = Number(argv[++i])
    else if (arg === '--out') opts.outDir = resolve(process.cwd(), argv[++i])
    else if (arg === '--url') opts.baseUrl = argv[++i]
    else if (!arg.startsWith('-') && !opts.query) opts.query = arg
  }
  return opts
}

function findHeadlessBrowser() {
  const envPath = process.env.OPENALICE_FIXTURES_BROWSER || process.env.ORCA_FIXTURES_BROWSER
  if (envPath && existsSync(envPath)) return envPath

  const candidates = process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      ]
    : process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
        ]

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    'No local Chrome/Chromium/Edge binary found. Set OPENALICE_FIXTURES_BROWSER=/path/to/chrome.',
  )
}

function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}

async function probeFixtureServer(url) {
  try {
    const res = await fetch(`${url}/__fixtures?worker=1`, { signal: AbortSignal.timeout(1200) })
    return res.ok
  } catch {
    return false
  }
}

async function ensureViteFixtureServer(preferredUrl) {
  if (preferredUrl && await probeFixtureServer(preferredUrl)) {
    return { baseUrl: preferredUrl.replace(/\/$/, ''), stop: async () => {} }
  }
  for (const candidate of ['http://127.0.0.1:5174', 'http://127.0.0.1:5173']) {
    if (await probeFixtureServer(candidate)) {
      return { baseUrl: candidate, stop: async () => {} }
    }
  }

  const port = await findFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const child = spawn('pnpm', ['--dir', 'ui', 'exec', 'vp', 'dev', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: process.cwd(),
    env: { ...process.env, OPENALICE_UI_PORT: String(port) },
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'ignore', 'ignore'],
  })

  const killServer = () => {
    try {
      if (process.platform !== 'win32' && child.pid) {
        process.kill(-child.pid, 'SIGTERM')
      } else {
        child.kill('SIGTERM')
      }
    } catch {
      // ignore already-exited process
    }
  }

  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Vite fixture server exited prematurely (code ${child.exitCode})`)
    }
    if (await probeFixtureServer(baseUrl)) {
      return {
        baseUrl,
        stop: async () => {
          killServer()
        },
      }
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  killServer()
  throw new Error('Timed out waiting for Vite fixture server to start')
}

async function launchHeadlessCdp() {
  const browserBin = findHeadlessBrowser()
  const userDataDir = await mkdtemp(join(tmpdir(), 'oa-fixtures-cdp-'))
  const child = spawn(
    browserBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )

  const wsUrl = await new Promise((resolveWs, rejectWs) => {
    let stderrBuf = ''
    const timer = setTimeout(() => rejectWs(new Error(`Timed out waiting for CDP endpoint: ${stderrBuf}`)), 15_000)
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8')
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf)
      if (match) {
        clearTimeout(timer)
        resolveWs(match[1])
      }
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      rejectWs(new Error(`Headless browser exited early (${code}): ${stderrBuf}`))
    })
  })

  const portMatch = /:(\d+)\//.exec(wsUrl)
  const debugPort = portMatch ? Number(portMatch[1]) : 0
  const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  const targets = await targetsRes.json()
  const pageTarget = targets.find((t) => t.type === 'page')
  if (!pageTarget?.webSocketDebuggerUrl) {
    child.kill('SIGKILL')
    await rm(userDataDir, { recursive: true, force: true })
    throw new Error('Could not find CDP page target')
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.once('open', res)
    ws.once('error', rej)
  })

  let nextId = 1
  const pending = new Map()
  const consoleErrors = []

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf8'))
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)))
      else res(msg.result)
      return
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const text = msg.params?.exceptionDetails?.exception?.description
        || msg.params?.exceptionDetails?.text
        || 'Uncaught exception'
      consoleErrors.push(text)
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
      if (text && !text.includes('favicon')) consoleErrors.push(text)
    }
  })

  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = nextId++
      pending.set(id, { resolve: res, reject: rej })
      ws.send(JSON.stringify({ id, method, params }))
    })

  await send('Page.enable')
  await send('Runtime.enable')

  return {
    send,
    consoleErrors,
    close: async () => {
      try { ws.close() } catch { /* ignore */ }
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 100))
      await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
    },
  }
}

async function evalJson(send, expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation error')
  }
  return res.result?.value
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const server = await ensureViteFixtureServer(opts.baseUrl)
  const cdp = await launchHeadlessCdp()

  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: opts.width || 1400,
      height: opts.height || 900,
      deviceScaleFactor: opts.scale,
      mobile: false,
    })
    await cdp.send('Page.navigate', { url: `${server.baseUrl}/__fixtures?worker=1` })

    const waitDeadline = Date.now() + 20_000
    let hostReady = false
    while (Date.now() < waitDeadline) {
      hostReady = Boolean(await evalJson(cdp.send, 'Boolean(window.__openaliceFixtureHost)'))
      if (hostReady) break
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!hostReady) {
      throw new Error(`Fixture host did not initialize at ${server.baseUrl}/__fixtures?worker=1`)
    }

    const allFixtures = await evalJson(cdp.send, 'window.__openaliceFixtureHost.list()')
    if (opts.list) {
      for (const f of allFixtures) {
        console.log(`${f.id}\t(${f.file})`)
      }
      return
    }

    if (!opts.query) {
      throw new Error('Pass a fixture id/prefix or --list (e.g. `pnpm fixtures:shot MarketOverview --theme both`)')
    }

    const matched = allFixtures.filter(
      (f) => f.id === opts.query || f.id.startsWith(`${opts.query}:`) || f.id.toLowerCase().includes(opts.query.toLowerCase()),
    )
    if (matched.length === 0) {
      throw new Error(`No fixtures matched "${opts.query}". Known: ${allFixtures.map((f) => f.id).join(', ') || 'none'}`)
    }

    const themes = opts.theme === 'both' ? ['dark', 'light'] : [opts.theme === 'light' ? 'light' : 'dark']
    let failed = false

    for (const entry of matched) {
      for (const theme of themes) {
        cdp.consoleErrors.length = 0
        const targetW = opts.width || entry.width || 1400
        const targetH = opts.height || entry.height || 900
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: targetW,
          height: targetH,
          deviceScaleFactor: opts.scale,
          mobile: false,
        })

        const rect = await evalJson(
          cdp.send,
          `window.__openaliceFixtureHost.render(${JSON.stringify(entry.id)}, ${JSON.stringify(theme)})`,
        )
        // Give canvas charts 120ms after RAF to flush crisp DPR pixels
        await new Promise((r) => setTimeout(r, 120))

        const clipW = opts.width || rect?.width || targetW
        const clipH = opts.height || rect?.height || targetH
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: clipW,
          height: clipH,
          deviceScaleFactor: opts.scale,
          mobile: false,
        })
        await new Promise((r) => setTimeout(r, 60))

        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { x: 0, y: 0, width: clipW, height: clipH, scale: 1 },
        })

        const safeName = entry.id.replace(/[:/\\]/g, '__')
        const outPath = join(opts.outDir, `${safeName}.${theme}.png`)
        await mkdir(dirname(outPath), { recursive: true })
        await writeFile(outPath, Buffer.from(shot.data, 'base64'))
        console.log(outPath)

        if (cdp.consoleErrors.length > 0) {
          failed = true
          console.error(`[fixtures:shot] console errors in ${entry.id} (${theme}):\n  ${cdp.consoleErrors.join('\n  ')}`)
        }
      }
    }

    if (failed) process.exitCode = 1
  } finally {
    await cdp.close()
    await server.stop()
  }
}

main()
  .then(() => {
    process.exit(process.exitCode ?? 0)
  })
  .catch((err) => {
    console.error(`[fixtures:shot] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
