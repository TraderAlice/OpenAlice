import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildScriptEnv,
  resolveScriptCommand,
  runDatafeedScript,
  ScriptExecError,
} from './script-runner.js'
import { verifyDatafeedScript } from './script-verifier.js'
import { runBrokerPluginOneShot } from '../../trading/plugin/plugin-runner.js'

const REPO_DATAFEEDS_DIR = resolve(process.cwd(), 'default', 'datafeeds')
const REPO_IBKR_PLUGIN_DIR = resolve(process.cwd(), 'default', 'brokers', 'ibkr')

const TS_SCRAPER = `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getConfig') {
  console.log(JSON.stringify({ ok: true, data: { supported_resolutions: ['1D', '60'], supports_search: true } }))
} else if (req.method === 'getBars') {
  const cwd = process.cwd()
  console.error('debug: fetching for ' + req.params.symbol + ' in ' + cwd)
  console.log(JSON.stringify({
    ok: true,
    data: {
      bars: [
        { time: 1704067200000, open: 100, high: 105, low: 99, close: 104, volume: 1200 },
        { time: 1704153600000, open: 104, high: 108, low: 103, close: 107, volume: 1500 },
      ],
      noData: false,
    },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`

const PY_SCRAPER = `
import json, sys
req = json.load(sys.stdin)
method = req.get("method")
if method == "getBars":
    sys.stderr.write("py-scraper stderr trace\\n")
    print(json.dumps({
        "ok": True,
        "data": {
            "bars": [
                {"time": 1704067200000, "open": 50.0, "high": 55.0, "low": 49.0, "close": 54.0, "volume": 500},
                {"time": 1704153600000, "open": 54.0, "high": 58.0, "low": 53.5, "close": 57.0, "volume": 800},
            ],
            "noData": False,
        },
    }))
else:
    print(json.dumps({"ok": False, "error": "unsupported", "unsupported": True}))
`

const BAD_SECONDS_TS = `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getBars') {
  console.log(JSON.stringify({
    ok: true,
    data: { bars: [{ time: 1704067200, open: 10, high: 12, low: 9, close: 11, volume: 10 }] },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`

const SLOW_TS = `
setTimeout(() => console.log(JSON.stringify({ ok: true, data: { bars: [] } })), 5000)
`

describe('script-runner & script-verifier (TS + Python)', () => {
  let wsDir: string

  beforeEach(async () => {
    wsDir = await mkdtemp(join(tmpdir(), 'oa-script-runner-'))
  })

  afterEach(async () => {
    await rm(wsDir, { recursive: true, force: true })
  })

  it('executes and verifies a TypeScript scraper inside workspace cwd', async () => {
    await writeFile(join(wsDir, 'feed.ts'), TS_SCRAPER, 'utf8')

    const report = await verifyDatafeedScript({
      workspaceDir: wsDir,
      entry: 'feed.ts',
      symbol: '600519',
      resolution: '1D',
    })

    expect(report.passed).toBe(true)
    expect(report.barCount).toBe(2)
    expect(report.errors).toEqual([])
    expect(report.stderr).toContain('fetching for 600519')
  })

  it('executes and verifies a Python scraper (getBars-only with unsupported fallback)', async () => {
    await writeFile(join(wsDir, 'feed.py'), PY_SCRAPER, 'utf8')

    const report = await verifyDatafeedScript({
      workspaceDir: wsDir,
      entry: 'feed.py',
      symbol: 'POLY-YES',
      resolution: '1D',
    })

    expect(report.passed).toBe(true)
    expect(report.barCount).toBe(2)
    expect(report.checks.find((c) => c.name === 'getConfig')?.status).toBe('skip')
    expect(report.checks.find((c) => c.name === 'getBars')?.status).toBe('pass')
    expect(report.stderr).toContain('py-scraper stderr trace')
  })

  it('catches Unix-seconds timestamp bug in contract verifier', async () => {
    await writeFile(join(wsDir, 'bad-seconds.ts'), BAD_SECONDS_TS, 'utf8')

    const report = await verifyDatafeedScript({
      workspaceDir: wsDir,
      entry: 'bad-seconds.ts',
      symbol: 'TEST',
    })

    expect(report.passed).toBe(false)
    expect(report.errors[0]).toMatch(/Unix milliseconds/)
  })

  it('kills timed-out scripts cleanly and reports timedOut diagnostic', async () => {
    await writeFile(join(wsDir, 'slow.ts'), SLOW_TS, 'utf8')

    await expect(runDatafeedScript({
      workspaceDir: wsDir,
      entry: 'slow.ts',
      method: 'getBars',
      params: { symbol: 'SLOW' },
      timeoutMs: 1_000,
    })).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ScriptExecError)
      const se = err as ScriptExecError
      expect(se.diagnostic.timedOut).toBe(true)
      return true
    })
  })

  it('sets ELECTRON_RUN_AS_NODE=1 and BUN_BE_BUN=1 in buildScriptEnv before applying extraEnv', () => {
    const g = globalThis as { __OPENALICE_BUN_STANDALONE__?: boolean }
    const origStandalone = g.__OPENALICE_BUN_STANDALONE__
    const origElectronDesc = Object.getOwnPropertyDescriptor(process.versions, 'electron')

    try {
      Object.defineProperty(process.versions, 'electron', {
        value: '39.8.10',
        configurable: true,
      })
      g.__OPENALICE_BUN_STANDALONE__ = true

      const env = buildScriptEnv(wsDir)
      expect(env['ELECTRON_RUN_AS_NODE']).toBe('1')
      expect(env['BUN_BE_BUN']).toBe('1')

      const overridden = buildScriptEnv(wsDir, {
        ELECTRON_RUN_AS_NODE: '0',
        BUN_BE_BUN: '0',
      })
      expect(overridden['ELECTRON_RUN_AS_NODE']).toBe('0')
      expect(overridden['BUN_BE_BUN']).toBe('0')
    } finally {
      if (origStandalone === undefined) {
        delete g.__OPENALICE_BUN_STANDALONE__
      } else {
        g.__OPENALICE_BUN_STANDALONE__ = origStandalone
      }
      if (origElectronDesc) {
        Object.defineProperty(process.versions, 'electron', origElectronDesc)
      } else {
        Reflect.deleteProperty(process.versions, 'electron')
      }
    }
  })

  it('resolves standalone Bun executables consistently across auto, bun, and node runtimes', async () => {
    const tsFile = join(wsDir, 'standalone-check.ts')
    const jsFile = join(wsDir, 'standalone-check.mjs')
    await writeFile(tsFile, 'export {}\n', 'utf8')
    await writeFile(jsFile, 'export {}\n', 'utf8')

    const g = globalThis as { __OPENALICE_BUN_STANDALONE__?: boolean }
    const origStandalone = g.__OPENALICE_BUN_STANDALONE__

    try {
      g.__OPENALICE_BUN_STANDALONE__ = true

      const autoTs = resolveScriptCommand(wsDir, 'standalone-check.ts', 'auto', { PATH: '' })
      expect(autoTs).toEqual({
        argv: [process.execPath, 'run', tsFile],
        resolvedRuntime: 'bun',
        absPath: tsFile,
      })

      const autoJs = resolveScriptCommand(wsDir, 'standalone-check.mjs', 'auto', { PATH: '' })
      expect(autoJs).toEqual({
        argv: [process.execPath, 'run', jsFile],
        resolvedRuntime: 'bun',
        absPath: jsFile,
      })

      const explicitBun = resolveScriptCommand(wsDir, 'standalone-check.ts', 'bun', { PATH: '' })
      expect(explicitBun).toEqual({
        argv: [process.execPath, 'run', tsFile],
        resolvedRuntime: 'bun',
        absPath: tsFile,
      })

      const explicitNode = resolveScriptCommand(wsDir, 'standalone-check.mjs', 'node', { PATH: '' })
      expect(explicitNode.argv).toEqual(['node', jsFile])
      expect(explicitNode.resolvedRuntime).toBe('node')

      // Workspace-local tsx still takes precedence in `auto` mode when present.
      const binDir = join(wsDir, 'node_modules', '.bin')
      await mkdir(binDir, { recursive: true })
      const localTsx = join(binDir, process.platform === 'win32' ? 'tsx.cmd' : 'tsx')
      await writeFile(localTsx, '#!/bin/sh\n', 'utf8')
      if (process.platform !== 'win32') await chmod(localTsx, 0o755)

      const autoWithLocalTsx = resolveScriptCommand(wsDir, 'standalone-check.ts', 'auto', { PATH: '' })
      expect(autoWithLocalTsx).toEqual({
        argv: [localTsx, tsFile],
        resolvedRuntime: 'tsx',
        absPath: tsFile,
      })
    } finally {
      if (origStandalone === undefined) {
        delete g.__OPENALICE_BUN_STANDALONE__
      } else {
        g.__OPENALICE_BUN_STANDALONE__ = origStandalone
      }
    }
  })

  it('executes built-in default/datafeeds/yfinance.ts and default/brokers/ibkr/index.ts natively with PATH=""', async () => {
    const yfRes = await runDatafeedScript({
      workspaceDir: REPO_DATAFEEDS_DIR,
      entry: 'yfinance.ts',
      method: 'resolveSymbol',
      params: { symbol: 'AAPL', assetClass: 'equity' },
      extraEnv: { PATH: '' },
    })
    expect(yfRes.command[0]).toBe(process.execPath)
    expect(yfRes.data).toMatchObject({
      name: 'AAPL',
      timezone: 'America/New_York',
    })

    const cacheDir = join(wsDir, 'ibkr-cache')
    await mkdir(cacheDir, { recursive: true })
    const ibkrRes = await runBrokerPluginOneShot({
      pluginDir: REPO_IBKR_PLUGIN_DIR,
      entry: 'index.ts',
      cacheDir,
      method: 'describe',
      extraEnv: { PATH: '' },
    })
    expect(ibkrRes.data).toMatchObject({
      id: 'ibkr',
      presets: [expect.objectContaining({ id: 'ibkr-tws' })],
    })
  })
})
