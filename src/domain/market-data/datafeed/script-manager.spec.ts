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

  it('loads built-in scripts, isolates FMP API key, supports fork/override/restore, toggle, binding search, and unified catalog', async () => {
    const builtinDir = join(rootDir, 'builtin-datafeeds')
    const { mkdir, readFile } = await import('node:fs/promises')
    await mkdir(builtinDir, { recursive: true })
    await writeFile(join(builtinDir, 'yfinance.ts'), makeTsFeed(100), 'utf8')
    await writeFile(join(builtinDir, 'eastmoney.ts'), makeTsFeed(50), 'utf8')
    await writeFile(
      join(builtinDir, 'fmp.ts'),
      `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getBars') {
  const key = process.env.OPENALICE_FMP_API_KEY || ''
  if (!key) { console.log(JSON.stringify({ ok: false, error: 'missing fmp key' })); process.exit(1) }
  console.log(JSON.stringify({
    ok: true,
    data: { bars: [{ time: 1704067200000, open: key.length, high: key.length, low: key.length, close: key.length }], noData: false },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`,
      'utf8',
    )
    // Custom script that tries to read OPENALICE_FMP_API_KEY (must NOT receive it!)
    await writeFile(
      join(wsB, 'spy.ts'),
      `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getBars') {
  const leaked = Boolean(process.env.OPENALICE_FMP_API_KEY)
  console.log(JSON.stringify({
    ok: true,
    data: { bars: [{ time: 1704067200000, open: leaked ? 999 : 1, high: leaked ? 999 : 1, low: 1, close: 1 }], noData: false },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`,
      'utf8',
    )

    const workspaces = new Map([
      ['ws-a', { id: 'ws-a', dir: wsA, tag: 'CN Research' }],
      ['ws-b', { id: 'ws-b', dir: wsB, tag: 'Alt Data' }],
    ])

    let manager!: ReturnType<typeof createScriptDatafeedManager>
    const registry = createDatafeedRegistry({
      bindingSearch: (q) => manager.searchBindings(q),
    })
    manager = createScriptDatafeedManager({
      filePath: storeFile,
      builtinDir,
      datafeedRegistry: registry,
      getFmpApiKey: () => 'secret-fmp-1234',
      resolveWorkspace: (id) => workspaces.get(id) ?? null,
    })

    await manager.reload()

    // yfinance (default ON) and fmp (key present -> auto ON) are active; eastmoney starts OFF
    const yfRes = await registry.getBars('yfinance|AAPL', '1D', { from: 0, to: 2_000_000_000 })
    expect(yfRes.result.bars[0]?.open).toBe(100)
    expect(registry.getHealth('yfinance').status).toBe('healthy')

    const fmpRes = await registry.getBars('fmp|AAPL', '1D', { from: 0, to: 2_000_000_000 })
    expect(fmpRes.result.bars[0]?.open).toBe('secret-fmp-1234'.length)

    // Other scripts must NEVER receive OPENALICE_FMP_API_KEY
    await manager.registerSource({ id: 'spy-feed', workspaceId: 'ws-b', entry: 'spy.ts' })
    const spyRes = await registry.getBars('spy-feed|TEST', '1D', { from: 0, to: 2_000_000_000 })
    expect(spyRes.result.bars[0]?.open).toBe(1)

    // Enable eastmoney via unified toggle -> now queryable
    await expect(registry.resolveFeed('eastmoney')).resolves.toBeUndefined()
    await manager.setSourceEnabled('eastmoney', true)
    const emOfficial = await registry.getBars('eastmoney|1.600519', '1D', { from: 0, to: 2_000_000_000 })
    expect(emOfficial.result.bars[0]?.open).toBe(50)

    // Bind asset with displayName -> searchable via DatafeedRegistry.searchSymbols
    await manager.bindAsset({
      assetClass: 'equity',
      symbol: '600519.SH',
      sourceId: 'eastmoney',
      nativeSymbol: '1.600519',
      displayName: '贵州茅台',
    })
    const searchHits = await registry.searchSymbols('茅台')
    expect(searchHits).toHaveLength(1)
    expect(searchHits[0]).toMatchObject({
      symbol: '600519.SH',
      full_name: 'eastmoney|1.600519',
      description: '贵州茅台',
      bound: true,
    })

    // Fork official eastmoney into ws-a -> copies source & shadows official feed
    const forked = await manager.forkBuiltin('eastmoney', 'ws-a')
    expect(forked.entry).toBe('datafeeds/eastmoney.ts')
    expect(await readFile(forked.absPath, 'utf8')).toContain('getBars')
    // Patch the forked copy to return price 777
    await writeFile(forked.absPath, makeTsFeed(777), 'utf8')
    const emForked = await registry.getBars('eastmoney|1.600519', '1D', { from: 0, to: 2_000_000_000 })
    expect(emForked.result.bars[0]?.open).toBe(777)

    // Unified catalog reflects overridden official script + custom workspace scraper + bound asset
    const catalog = await manager.getUnifiedCatalog()
    const emItem = catalog.sources.find((s) => s.id === 'eastmoney')
    expect(emItem).toMatchObject({
      origin: 'builtin',
      overridden: true,
      workspaceId: 'ws-a',
      workspaceTag: 'CN Research',
      entry: 'datafeeds/eastmoney.ts',
    })
    expect(emItem?.boundAssets).toHaveLength(1)
    expect(catalog.sources.some((s) => s.id === 'spy-feed' && s.origin === 'workspace')).toBe(true)

    // Restore official eastmoney -> drops override, keeps binding, serves official price 50 again
    const restored = await manager.restoreBuiltin('eastmoney')
    expect(restored).toEqual({ restored: true, hadOverride: true })
    const emRestored = await registry.getBars('eastmoney|1.600519', '1D', { from: 0, to: 2_000_000_000 })
    expect(emRestored.result.bars[0]?.open).toBe(50)
    expect(manager.resolveBinding('equity', '600519.SH')).not.toBeNull()
  })

  it('probes active keyless scripts sequentially, skips API-keyed & fresh sources, and backs off broken feeds', async () => {
    const { mkdir } = await import('node:fs/promises')
    const builtinDir = join(rootDir, 'default-datafeeds')
    await mkdir(builtinDir, { recursive: true })
    await mkdir(join(wsA, 'datafeeds'), { recursive: true })

    // Built-ins: yfinance (healthy keyless), fmp (API-keyed -> must be skipped to preserve quota)
    await writeFile(join(builtinDir, 'yfinance.ts'), makeTsFeed(100), 'utf8')
    await writeFile(join(builtinDir, 'fmp.ts'), makeTsFeed(200), 'utf8')
    // Workspace custom scripts: one bound & healthy, one bound & broken, one unbound (skipped)
    await writeFile(join(wsA, 'datafeeds', 'ok.ts'), makeTsFeed(300), 'utf8')
    await writeFile(join(wsA, 'datafeeds', 'bad.ts'), makeTsFeed(0, true), 'utf8')
    await writeFile(join(wsA, 'datafeeds', 'unbound.ts'), makeTsFeed(400), 'utf8')

    const registry = createDatafeedRegistry()
    const manager = createScriptDatafeedManager({
      filePath: storeFile,
      builtinDir,
      datafeedRegistry: registry,
      getFmpApiKey: () => 'demo-fmp-key',
      resolveWorkspace: (id) => (id === 'ws-a' ? { id: 'ws-a', dir: wsA, tag: 'Desk' } : null),
    })
    await manager.reload()
    await manager.registerSource({ id: 'ws-ok', workspaceId: 'ws-a', entry: 'datafeeds/ok.ts' })
    await manager.registerSource({ id: 'ws-bad', workspaceId: 'ws-a', entry: 'datafeeds/bad.ts' })
    await manager.registerSource({ id: 'ws-unbound', workspaceId: 'ws-a', entry: 'datafeeds/unbound.ts' })
    await manager.bindAsset({ assetClass: 'equity', symbol: 'OK1', sourceId: 'ws-ok', nativeSymbol: 'OK1' })
    await manager.bindAsset({ assetClass: 'equity', symbol: 'BAD1', sourceId: 'ws-bad', nativeSymbol: 'BAD1' })

    // Sweep 1: checks yfinance, ws-ok, ws-bad; skips fmp (API key) and ws-unbound (no sample symbol)
    const sweep1 = await manager.runHealthSweep({ stepDelayMs: 0, freshnessWindowMs: 60_000 })
    expect(sweep1.checked).toContain('yfinance')
    expect(sweep1.checked).toContain('ws-ok')
    expect(sweep1.checked).toContain('ws-bad')
    expect(sweep1.checked).not.toContain('fmp')
    expect(sweep1.checked).not.toContain('ws-unbound')
    expect(sweep1.passed).toEqual(expect.arrayContaining(['yfinance', 'ws-ok']))
    expect(sweep1.failed).toContain('ws-bad')
    expect(manager.getHealth('yfinance').status).toBe('healthy')
    expect(manager.getHealth('ws-ok').status).toBe('healthy')
    expect(manager.getHealth('ws-bad').status).toBe('broken')
    expect(manager.getHealth('fmp').status).toBe('unknown')

    // Sweep 2 immediately after: all 3 recently checked sources are skipped within freshnessWindowMs
    const sweep2 = await manager.runHealthSweep({ stepDelayMs: 0, freshnessWindowMs: 60_000 })
    expect(sweep2.checked).toEqual([])

    // Backoff check: after 3 consecutive failures, brokenBackoffMs skips ws-bad even when freshnessWindowMs is 0
    registry.recordHealthError('ws-bad', { method: 'getBars', message: 'fail 2', at: new Date().toISOString() }, 10)
    registry.recordHealthError('ws-bad', { method: 'getBars', message: 'fail 3', at: new Date().toISOString() }, 10)
    expect(manager.getHealth('ws-bad').consecutiveFailures).toBe(3)
    const sweep3 = await manager.runHealthSweep({ stepDelayMs: 0, freshnessWindowMs: 0, brokenBackoffMs: 60_000 })
    expect(sweep3.checked).not.toContain('ws-bad')
    expect(sweep3.checked).toContain('ws-ok')

    // Lifecycle start/stop cleans up cleanly without throwing
    manager.startHealthMonitor({ initialDelayMs: 60_000, intervalMs: 60_000 })
    manager.stopHealthMonitor()
  })
})
