import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspaceToolCenter } from '../core/workspace-tool-center.js'
import { createDatafeedRegistry, createScriptDatafeedManager } from '../domain/market-data/datafeed/index.js'
import { datafeedToolFactories } from './datafeed-tools.js'

const VALID_TS_SCRIPT = `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getBars') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      bars: [
        { time: 1704067200000, open: 10, high: 12, low: 9.5, close: 11.5, volume: 300 },
      ],
      noData: false,
    },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`

describe('workspace-scoped datafeed tools (alice datafeed)', () => {
  let rootDir: string
  let wsDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'oa-df-tools-'))
    wsDir = join(rootDir, 'ws-quant')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(wsDir, 'datafeeds'), { recursive: true })
    await writeFile(join(wsDir, 'datafeeds', 'custom.ts'), VALID_TS_SCRIPT, 'utf8')
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('verifies, registers, binds, lists, and unbinds using server-injected workspaceId', async () => {
    const registry = createDatafeedRegistry()
    const manager = createScriptDatafeedManager({
      filePath: join(rootDir, 'datafeeds.json'),
      datafeedRegistry: registry,
      resolveWorkspace: (id) => id === 'ws-quant' ? { id: 'ws-quant', dir: wsDir, tag: 'Quant Desk' } : null,
    })

    const center = new WorkspaceToolCenter()
    for (const f of datafeedToolFactories) center.register(f)
    const tools = center.build({
      workspaceId: 'ws-quant',
      workspaceLabel: 'Quant Desk',
      inboxStore: {} as never,
      entityStore: {} as never,
      scriptDatafeedManager: manager,
    })

    const exec = async (name: string, input: Record<string, unknown>) => {
      const t = tools[name]!
      return (t.execute as (args: Record<string, unknown>, opts: unknown) => Promise<Record<string, unknown>>)(input, {})
    }

    const verifyRes = await exec('datafeed_verify', { entry: 'datafeeds/custom.ts', symbol: 'MYASSET' })
    expect(verifyRes['ok']).toBe(true)

    const regRes = await exec('datafeed_register', {
      id: 'quant-feed',
      entry: 'datafeeds/custom.ts',
      displayName: 'Quant Custom',
    })
    expect(regRes['ok']).toBe(true)
    expect((regRes['source'] as { workspaceId: string }).workspaceId).toBe('ws-quant')

    const bindRes = await exec('datafeed_bind', {
      assetClass: 'equity',
      symbol: 'MYASSET',
      source: 'quant-feed',
      displayName: 'My Asset Name',
    })
    expect(bindRes['ok']).toBe(true)
    expect(bindRes['barId']).toBe('quant-feed|MYASSET')
    expect((bindRes['binding'] as { displayName?: string }).displayName).toBe('My Asset Name')

    const listRes = await exec('datafeed_list', {})
    expect(listRes['ok']).toBe(true)
    expect((listRes['sources'] as unknown[]).length).toBe(1)
    expect((listRes['bindings'] as unknown[]).length).toBe(1)

    const unbindRes = await exec('datafeed_unbind', { assetClass: 'equity', symbol: 'MYASSET' })
    expect(unbindRes['removed']).toBe(true)

    const unregRes = await exec('datafeed_unregister', { id: 'quant-feed' })
    expect(unregRes['removed']).toBe(true)
  })

  it('forks an official built-in script into the workspace and restores it cleanly', async () => {
    const builtinDir = join(rootDir, 'official')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(builtinDir, { recursive: true })
    await writeFile(join(builtinDir, 'eastmoney.ts'), VALID_TS_SCRIPT, 'utf8')

    const registry = createDatafeedRegistry()
    const manager = createScriptDatafeedManager({
      filePath: join(rootDir, 'datafeeds.json'),
      builtinDir,
      datafeedRegistry: registry,
      resolveWorkspace: (id) => id === 'ws-quant' ? { id: 'ws-quant', dir: wsDir, tag: 'Quant Desk' } : null,
    })

    const center = new WorkspaceToolCenter()
    for (const f of datafeedToolFactories) center.register(f)
    const tools = center.build({
      workspaceId: 'ws-quant',
      workspaceLabel: 'Quant Desk',
      inboxStore: {} as never,
      entityStore: {} as never,
      scriptDatafeedManager: manager,
    })
    const exec = async (name: string, input: Record<string, unknown>) => {
      const t = tools[name]!
      return (t.execute as (args: Record<string, unknown>, opts: unknown) => Promise<Record<string, unknown>>)(input, {})
    }

    const forkRes = await exec('datafeed_fork', { id: 'eastmoney' })
    expect(forkRes['ok']).toBe(true)
    expect(forkRes['entry']).toBe('datafeeds/eastmoney.ts')

    const catalogAfterFork = await manager.getUnifiedCatalog()
    expect(catalogAfterFork.sources.find((s) => s.id === 'eastmoney')?.overridden).toBe(true)

    const restoreRes = await exec('datafeed_restore', { id: 'eastmoney' })
    expect(restoreRes['ok']).toBe(true)
    expect(restoreRes['hadOverride']).toBe(true)

    const catalogAfterRestore = await manager.getUnifiedCatalog()
    expect(catalogAfterRestore.sources.find((s) => s.id === 'eastmoney')?.overridden).toBe(false)
  })
})
