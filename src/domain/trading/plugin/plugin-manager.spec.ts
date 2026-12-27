import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createScriptBrokerManager, type ScriptBrokerManager } from './plugin-manager.js'

const REPO_BUILTIN_BROKERS = resolve(process.cwd(), 'default/brokers')

describe('ScriptBrokerManager & PluginBroker (Stdio NDJSON v1)', () => {
  let tempRoot = ''
  let wsDir = ''
  let manager: ScriptBrokerManager

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'broker-plugin-spec-'))
    wsDir = join(tempRoot, 'ws-alpha')
    await mkdir(wsDir, { recursive: true })
    manager = createScriptBrokerManager({
      filePath: join(tempRoot, 'data', 'brokers.json'),
      builtinDir: REPO_BUILTIN_BROKERS,
      stageRootDir: join(tempRoot, 'data', 'uta-brokers'),
      cacheRootDir: join(tempRoot, 'data', 'cache', 'uta-brokers'),
      resolveWorkspace: (id) => (id === 'ws-alpha' ? { id: 'ws-alpha', dir: wsDir, tag: 'alpha' } : null),
    })
    await manager.reload()
  })

  afterEach(async () => {
    await manager.closeAll()
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('discovers all 5 official built-in broker plugins without network calls', () => {
    const catalog = manager.listCatalog()
    const ids = catalog.map((p) => p.id).sort()
    expect(ids).toEqual(['alpaca', 'ccxt', 'ibkr', 'leverup', 'longbridge'])

    const alpaca = catalog.find((p) => p.id === 'alpaca')!
    expect(alpaca.origin).toBe('builtin')
    expect(alpaca.dependencyStatus.requiresInstall).toBe(false)
    expect(alpaca.status).toBe('active')

    const ibkr = catalog.find((p) => p.id === 'ibkr')!
    expect(ibkr.origin).toBe('builtin')
    expect(ibkr.status).toBe('active')
  })

  it('registers a custom stateful plugin, pools warm sessions, hot-reloads on mtime edit, and executes round-trip RPCs', async () => {
    const pluginFolder = join(wsDir, 'brokers', 'demo-venue')
    await mkdir(pluginFolder, { recursive: true })
    const scriptPath = join(pluginFolder, 'index.mjs')

    const makePluginSource = (versionLabel: string, cashValue: string) => `
import readline from 'node:readline'

let pidTag = \`\${process.pid}-${versionLabel}\`
let accountId = ''

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const req = JSON.parse(line)
  if (req.method === 'describe') {
    process.stdout.write(JSON.stringify({
      id: req.id,
      ok: true,
      data: {
        id: 'demo-venue',
        displayName: 'Demo Venue (${versionLabel})',
        description: 'Custom test venue',
        idleTimeoutMs: 60000,
        capabilities: { supportedSecTypes: ['STK'], supportedOrderTypes: ['MKT', 'LMT'] },
        presets: [{
          id: 'demo-venue-live',
          label: 'Demo Venue Live',
          description: 'Custom preset',
          category: 'recommended',
          defaultName: 'Demo Venue',
          badge: 'DV',
          badgeColor: 'text-info',
          guardCategory: 'securities',
          subtitleFields: [],
          fingerprintFields: ['accountCode'],
          schema: {
            type: 'object',
            properties: { accountCode: { type: 'string', title: 'Account Code' } },
            required: ['accountCode'],
          },
        }],
      },
    }) + '\\n')
    return
  }
  if (req.method === 'init') {
    accountId = req.params.accountId
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { initialized: true } }) + '\\n')
    return
  }
  if (req.method === 'getAccount') {
    process.stdout.write(JSON.stringify({
      id: req.id,
      ok: true,
      data: {
        baseCurrency: 'USD',
        netLiquidation: '${cashValue}',
        totalCashValue: '${cashValue}',
        unrealizedPnL: '0',
        buyingPower: pidTag,
      },
    }) + '\\n')
    return
  }
  if (req.method === 'getPositions') {
    process.stdout.write(JSON.stringify({
      id: req.id,
      ok: true,
      data: [{
        contract: { aliceId: \`\${accountId}|AAPL|STK\`, symbol: 'AAPL', secType: 'STK', currency: 'USD', exchange: 'NASDAQ' },
        currency: 'USD',
        side: 'long',
        quantity: '10',
        avgCost: '180.50',
        marketPrice: '200.00',
        marketValue: '2000.00',
        unrealizedPnL: '195.00',
        realizedPnL: '0',
      }],
    }) + '\\n')
    return
  }
  if (req.method === 'close') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: {} }) + '\\n')
    process.exit(0)
  }
  process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: [] }) + '\\n')
})
`

    await writeFile(scriptPath, makePluginSource('v1', '50000.00'), 'utf8')

    const reg = await manager.registerPlugin({
      id: 'demo-venue',
      workspaceId: 'ws-alpha',
      entry: 'brokers/demo-venue/index.mjs',
    })
    expect(reg.verify.ok).toBe(true)
    expect(manager.listPresets().some((p) => p.id === 'demo-venue-live')).toBe(true)

    const broker = await manager.createBroker({
      id: 'demo-acc-1',
      label: 'Demo Acc',
      presetId: 'demo-venue-live',
      enabled: true,
      guards: [],
      presetConfig: { accountCode: 'ACC01' },
      keyless: false,
      readOnly: false,
      asVendor: true,
      editable: true,
    })

    // Consecutive calls reuse the same warm process pidTag
    const acc1 = await broker.getAccount()
    const acc2 = await broker.getAccount()
    expect(acc1.netLiquidation).toBe('50000.00')
    expect(acc1.buyingPower).toBe(acc2.buyingPower)
    expect(acc1.buyingPower).toContain('-v1')

    // Positions hydrate Decimal values cleanly
    const positions = await broker.getPositions()
    expect(positions).toHaveLength(1)
    expect(positions[0]!.contract.symbol).toBe('AAPL')
    expect(positions[0]!.quantity.toString()).toBe('10')
    expect(positions[0]!.marketValue).toBe('2000.00')

    // Hot-edit script on disk (advance mtime) -> next call auto-respawns!
    await writeFile(scriptPath, makePluginSource('v2', '75000.00'), 'utf8')
    const future = new Date(Date.now() + 5_000)
    await utimes(scriptPath, future, future)

    const accAfterEdit = await broker.getAccount()
    expect(accAfterEdit.netLiquidation).toBe('75000.00')
    expect(accAfterEdit.buyingPower).toContain('-v2')
    expect(accAfterEdit.buyingPower).not.toBe(acc1.buyingPower)
  })

  it('supports stateless one-shot executable binaries (e.g. Rust/Go/shell style) that exit after one line', async () => {
    const binPath = join(wsDir, 'brokers', 'oneshot-bin')
    await mkdir(join(wsDir, 'brokers'), { recursive: true })
    await writeFile(
      binPath,
      [
        '#!/usr/bin/env node',
        'let buf = ""',
        'process.stdin.setEncoding("utf8")',
        'process.stdin.on("data", (c) => { buf += c; const nl = buf.indexOf("\\n"); if (nl >= 0) handle(JSON.parse(buf.slice(0, nl))) })',
        'function handle(req) {',
        '  if (req.method === "describe") {',
        '    process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { id: "oneshot", displayName: "OneShot Bin", capabilities: { supportedSecTypes: ["CRYPTO"], supportedOrderTypes: ["MKT"] }, presets: [{ id: "oneshot", label: "OneShot", description: "One-shot binary", category: "crypto", defaultName: "OneShot", badge: "OS", badgeColor: "text-success", guardCategory: "crypto", subtitleFields: [], fingerprintFields: ["tag"], schema: { type: "object", properties: { tag: { type: "string" } } } }] } }) + "\\n")',
        '  } else if (req.method === "getMarketClock") {',
        '    process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { isOpen: true } }) + "\\n")',
        '  } else {',
        '    process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: {} }) + "\\n")',
        '  }',
        '  process.exit(0)',
        '}',
      ].join('\n'),
      'utf8',
    )
    await chmod(binPath, 0o755)

    await manager.registerPlugin({
      id: 'oneshot',
      workspaceId: 'ws-alpha',
      entry: 'brokers/oneshot-bin',
      runtime: 'binary',
    })

    const broker = await manager.createBroker({
      id: 'os-1',
      presetId: 'oneshot',
      enabled: true,
      guards: [],
      presetConfig: { tag: 'a' },
      keyless: false,
      readOnly: true,
      asVendor: false,
      editable: true,
    })

    const clock1 = await broker.getMarketClock()
    const clock2 = await broker.getMarketClock()
    expect(clock1.isOpen).toBe(true)
    expect(clock2.isOpen).toBe(true)
  })

  it('forks an official built-in plugin into a Workspace and restores the official version cleanly', async () => {
    const forked = await manager.forkBuiltin({
      pluginId: 'alpaca',
      workspaceId: 'ws-alpha',
    })
    expect(forked.targetEntry).toBe('brokers/alpaca/index.ts')
    expect(forked.verify.ok).toBe(true)

    const statusAfterFork = manager.getPluginStatus('alpaca')!
    expect(statusAfterFork.origin).toBe('forked')
    expect(statusAfterFork.workspaceId).toBe('ws-alpha')

    const restored = await manager.restoreBuiltin('alpaca')
    expect(restored.origin).toBe('builtin')
  })

  it('deduplicates concurrent installPlugin(pluginId) calls via inFlightInstalls', async () => {
    const synthBuiltins = join(tempRoot, 'synth-builtins')
    const venueDir = join(synthBuiltins, 'dedupe-venue')
    await mkdir(venueDir, { recursive: true })
    await writeFile(
      join(venueDir, 'package.json'),
      JSON.stringify({ name: 'dedupe-venue', private: true, dependencies: { 'fake-dedupe-dep': '^1.0.0' } }),
      'utf8',
    )
    await writeFile(
      join(venueDir, 'plugin.json'),
      JSON.stringify({
        id: 'dedupe-venue',
        displayName: 'Dedupe Venue',
        description: 'Synthetic SDK plugin',
        capabilities: { supportedSecTypes: ['CRYPTO'], supportedOrderTypes: ['MKT'] },
        presets: [
          {
            id: 'dedupe-spot',
            label: 'Dedupe Spot',
            description: 'Spot',
            category: 'crypto',
            defaultName: 'Dedupe',
            badge: 'DD',
            badgeColor: 'text-info',
            guardCategory: 'crypto',
            subtitleFields: [],
            fingerprintFields: [],
            schema: { type: 'object', properties: {} },
          },
        ],
      }),
      'utf8',
    )
    await writeFile(join(venueDir, 'index.mjs'), 'export {}\n', 'utf8')

    let installerCalls = 0
    let releaseBarrier!: () => void
    const barrier = new Promise<void>((r) => {
      releaseBarrier = r
    })

    const dedupeManager = createScriptBrokerManager({
      filePath: join(tempRoot, 'dedupe-data', 'brokers.json'),
      builtinDir: synthBuiltins,
      stageRootDir: join(tempRoot, 'dedupe-data', 'uta-brokers'),
      cacheRootDir: join(tempRoot, 'dedupe-data', 'cache', 'uta-brokers'),
      resolveWorkspace: () => null,
      installDependencies: async ({ targetDir }) => {
        installerCalls += 1
        await barrier
        const depDir = join(targetDir, 'node_modules', 'fake-dedupe-dep')
        await mkdir(depDir, { recursive: true })
        await writeFile(join(depDir, 'package.json'), JSON.stringify({ name: 'fake-dedupe-dep', main: 'index.js' }))
        await writeFile(join(depDir, 'index.js'), 'module.exports = {}\n')
        return { requiresInstall: true, installed: true, missingPackages: [], stagedDir: targetDir }
      },
    })
    await dedupeManager.reload()
    expect(dedupeManager.getPluginStatus('dedupe-venue')?.status).toBe('needs-install')

    const call1 = dedupeManager.installPlugin('dedupe-venue')
    const call2 = dedupeManager.installPlugin('dedupe-venue')
    const call3 = dedupeManager.installPlugin('dedupe-venue')
    releaseBarrier()

    const [res1, res2, res3] = await Promise.all([call1, call2, call3])
    expect(installerCalls).toBe(1)
    expect(res1.status).toBe('active')
    expect(res2.status).toBe('active')
    expect(res3.status).toBe('active')
    await dedupeManager.closeAll()
  })

  it('ensurePluginsInstalledForPresets installs only active uninstalled plugins and captures failures without throwing', async () => {
    const synthBuiltins = join(tempRoot, 'autoheal-builtins')
    const makeManifest = (id: string, presetIds: string[]) => ({
      id,
      displayName: id,
      description: id,
      capabilities: { supportedSecTypes: ['CRYPTO'], supportedOrderTypes: ['MKT'] },
      presets: presetIds.map((pid) => ({
        id: pid,
        label: pid,
        description: pid,
        category: 'crypto',
        defaultName: pid,
        badge: 'AH',
        badgeColor: 'text-info',
        guardCategory: 'crypto',
        subtitleFields: [],
        fingerprintFields: [],
        schema: { type: 'object', properties: {} },
      })),
    })

    // 1. Zero-dep plugin (should be skipped)
    const zeroDepDir = join(synthBuiltins, 'zero-venue')
    await mkdir(zeroDepDir, { recursive: true })
    await writeFile(join(zeroDepDir, 'plugin.json'), JSON.stringify(makeManifest('zero-venue', ['zero-spot'])))
    await writeFile(join(zeroDepDir, 'index.mjs'), 'export {}\n')

    // 2. Needs-install SDK plugin with 2 presets (should install once)
    const okSdkDir = join(synthBuiltins, 'ok-sdk')
    await mkdir(okSdkDir, { recursive: true })
    await writeFile(
      join(okSdkDir, 'package.json'),
      JSON.stringify({ name: 'ok-sdk', private: true, dependencies: { 'fake-ok-dep': '^1.0.0' } }),
    )
    await writeFile(join(okSdkDir, 'plugin.json'), JSON.stringify(makeManifest('ok-sdk', ['ok-preset-a', 'ok-preset-b'])))
    await writeFile(join(okSdkDir, 'index.mjs'), 'export {}\n')

    // 3. Disabled SDK plugin (should be skipped)
    const disabledSdkDir = join(synthBuiltins, 'disabled-sdk')
    await mkdir(disabledSdkDir, { recursive: true })
    await writeFile(
      join(disabledSdkDir, 'package.json'),
      JSON.stringify({ name: 'disabled-sdk', private: true, dependencies: { 'fake-disabled-dep': '^1.0.0' } }),
    )
    await writeFile(join(disabledSdkDir, 'plugin.json'), JSON.stringify(makeManifest('disabled-sdk', ['disabled-preset'])))
    await writeFile(join(disabledSdkDir, 'index.mjs'), 'export {}\n')

    // 4. Failing SDK plugin (should be reported in `failed` without throwing)
    const brokenSdkDir = join(synthBuiltins, 'broken-sdk')
    await mkdir(brokenSdkDir, { recursive: true })
    await writeFile(
      join(brokenSdkDir, 'package.json'),
      JSON.stringify({ name: 'broken-sdk', private: true, dependencies: { 'fake-broken-dep': '^1.0.0' } }),
    )
    await writeFile(join(brokenSdkDir, 'plugin.json'), JSON.stringify(makeManifest('broken-sdk', ['broken-preset'])))
    await writeFile(join(brokenSdkDir, 'index.mjs'), 'export {}\n')

    const installedTargets: string[] = []
    const healManager = createScriptBrokerManager({
      filePath: join(tempRoot, 'heal-data', 'brokers.json'),
      builtinDir: synthBuiltins,
      stageRootDir: join(tempRoot, 'heal-data', 'uta-brokers'),
      cacheRootDir: join(tempRoot, 'heal-data', 'cache', 'uta-brokers'),
      resolveWorkspace: () => null,
      installDependencies: async ({ sourceDir, targetDir }) => {
        installedTargets.push(sourceDir)
        if (sourceDir.endsWith('broken-sdk')) {
          throw new Error('registry offline (simulated)')
        }
        const depDir = join(targetDir, 'node_modules', 'fake-ok-dep')
        await mkdir(depDir, { recursive: true })
        await writeFile(join(depDir, 'package.json'), JSON.stringify({ name: 'fake-ok-dep', main: 'index.js' }))
        await writeFile(join(depDir, 'index.js'), 'module.exports = {}\n')
        return { requiresInstall: true, installed: true, missingPackages: [], stagedDir: targetDir }
      },
    })
    await healManager.reload()
    await healManager.setPluginEnabled('disabled-sdk', false)

    const result = await healManager.ensurePluginsInstalledForPresets([
      'mock',
      'non-existent-preset',
      'zero-spot',
      'disabled-preset',
      'ok-preset-a',
      'ok-preset-b',
      'broken-preset',
    ])

    expect(result).toEqual({
      installed: ['ok-sdk'],
      failed: [{ pluginId: 'broken-sdk', error: 'registry offline (simulated)' }],
    })
    expect(installedTargets).toHaveLength(2)
    expect(healManager.getPluginStatus('ok-sdk')?.status).toBe('active')

    // Second pass skips `ok-sdk` because it is now already installed
    const secondPass = await healManager.ensurePluginsInstalledForPresets(['ok-preset-a'])
    expect(secondPass).toEqual({ installed: [], failed: [] })

    await healManager.closeAll()
  })
})
