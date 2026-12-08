import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runDatafeedScript, ScriptExecError } from './script-runner.js'
import { verifyDatafeedScript } from './script-verifier.js'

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
})
