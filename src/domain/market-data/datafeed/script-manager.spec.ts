import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDatafeedRegistry } from './registry.js'
import { createScriptDatafeedManager } from './script-manager.js'
import { ScriptExecError } from './script-runner.js'

function makeTsFeed(price: number, broken = false): string {
  if (broken) {
    return `
console.error('HTTP 403 upstream blocked')
console.log(JSON.stringify({ ok: false, error: 'HTTP 403: cookie expired' }))
`
  }
  return `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getBars') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      bars: [
        { time: 1704067200000, open: ${price}, high: ${price + 2}, low: ${price - 1}, close: ${price + 1}, volume: 100 },
      ],
      noData: false,
    },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`
}

const PY_FEED = `
import json, sys
req = json.load(sys.stdin)
if req.get("method") == "getBars":
    print(json.dumps({
        "ok": True,
        "data": {
            "bars": [
                {"time": 1704067200000, "open": 0.42, "high": 0.55, "low": 0.40, "close": 0.51, "volume": 900},
            ],
            "noData": False,
        },
    }))
else:
    print(json.dumps({"ok": False, "error": "unsupported", "unsupported": True}))
`

describe('ScriptDatafeedManager (multi-workspace + hot repair + health)', () => {
  let rootDir: string
  let wsA: string
  let wsB: string
  let storeFile: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'oa-script-mgr-'))
    wsA = join(rootDir, 'ws-a')
    wsB = join(rootDir, 'ws-b')
    storeFile = join(rootDir, 'datafeeds.json')
    await mkdtemp(join(tmpdir(), 'oa-noop-')).then((d) => rm(d, { recursive: true, force: true }))
    const { mkdir } = await import('node:fs/promises')
    await mkdir(wsA, { recursive: true })
    await mkdir(wsB, { recursive: true })
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('registers TS and Python feeds from two different workspaces, supports hot edit and tracks health', async () => {
    await writeFile(join(wsA, 'a-share.ts'), makeTsFeed(100), 'utf8')
    await writeFile(join(wsB, 'poly.py'), PY_FEED, 'utf8')

    const workspaces = new Map([
      ['ws-a', { id: 'ws-a', dir: wsA, tag: 'A-Share Desk' }],
      ['ws-b', { id: 'ws-b', dir: wsB, tag: 'Prediction Desk' }],
    ])

    const registry = createDatafeedRegistry()
    const manager = createScriptDatafeedManager({
      filePath: storeFile,
      datafeedRegistry: registry,
      resolveWorkspace: (id) => workspaces.get(id) ?? null,
    })

    await manager.registerSource({ id: 'ashare-custom', workspaceId: 'ws-a', entry: 'a-share.ts' })
    await manager.registerSource({ id: 'poly-custom', workspaceId: 'ws-b', entry: 'poly.py' })
    await manager.bindAsset({
      assetClass: 'equity',
      symbol: '600519.SH',
      sourceId: 'ashare-custom',
      nativeSymbol: '1.600519',
    })

    // Query both feeds through DatafeedRegistry
    const resA1 = await registry.getBars('ashare-custom|1.600519', '1D', { from: 0, to: 2_000_000_000 })
    expect(resA1.result.bars[0]?.open).toBe(100)
    expect(manager.getHealth('ashare-custom').status).toBe('healthy')

    const resB = await registry.getBars('poly-custom|TRUMP-YES', '1D', { from: 0, to: 2_000_000_000 })
    expect(resB.result.bars[0]?.close).toBe(0.51)
    expect(manager.getHealth('poly-custom').status).toBe('healthy')

    // Break wsA script -> verify diagnostic + broken health
    await writeFile(join(wsA, 'a-share.ts'), makeTsFeed(100, true), 'utf8')
    await expect(
      registry.getBars('ashare-custom|1.600519', '1D', { from: 0, to: 2_000_000_000 }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ScriptExecError)
      const se = err as ScriptExecError
      expect(se.diagnostic.workspaceId).toBe('ws-a')
      expect(se.diagnostic.entry).toBe('a-share.ts')
      expect(se.diagnostic.stderr).toContain('HTTP 403 upstream blocked')
      return true
    })
    expect(manager.getHealth('ashare-custom')).toMatchObject({
      status: 'broken',
      consecutiveFailures: 1,
    })

    // Hot-repair wsA script in-place (NO reload needed!) -> immediately recovers with updated price
    await writeFile(join(wsA, 'a-share.ts'), makeTsFeed(250), 'utf8')
    const resA2 = await registry.getBars('ashare-custom|1.600519', '1D', { from: 0, to: 2_000_000_000 })
    expect(resA2.result.bars[0]?.open).toBe(250)
    expect(manager.getHealth('ashare-custom').status).toBe('healthy')

    // Binding resolves cleanly with provenance
    const bound = manager.resolveBinding('equity', '600519.SH')
    expect(bound).toMatchObject({
      barId: 'ashare-custom|1.600519',
      workspaceTag: 'A-Share Desk',
      workspaceMissing: false,
    })

    // Workspace deletion surfaces cleanly without crashing inventory
    workspaces.delete('ws-a')
    expect(manager.resolveBinding('equity', '600519.SH')?.workspaceMissing).toBe(true)
    await expect(
      registry.getBars('ashare-custom|1.600519', '1D', { from: 0, to: 2_000_000_000 }),
    ).rejects.toThrow(/unavailable/)
  })
})
