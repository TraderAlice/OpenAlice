import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineContext } from '../../core/types.js'
import { WorkspaceToolCenter } from '../../core/workspace-tool-center.js'
import { createScriptBrokerManager, type ScriptBrokerManager } from '../../domain/trading/plugin/index.js'
import { brokerWorkspaceToolFactories } from '../../tool/broker-tools.js'
import { createBrokerPluginRoutes } from './broker.js'

const REPO_BUILTIN_BROKERS = resolve(process.cwd(), 'default/brokers')

describe('/api/broker routes & alice broker Workspace tools', () => {
  let tempRoot = ''
  let wsDir = ''
  let manager: ScriptBrokerManager
  let app: Hono

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'broker-routes-spec-'))
    wsDir = join(tempRoot, 'ws-1')
    await mkdir(wsDir, { recursive: true })
    manager = createScriptBrokerManager({
      filePath: join(tempRoot, 'brokers.json'),
      builtinDir: REPO_BUILTIN_BROKERS,
      stageRootDir: join(tempRoot, 'stage'),
      cacheRootDir: join(tempRoot, 'cache'),
      resolveWorkspace: (id) => (id === 'ws-1' ? { id: 'ws-1', dir: wsDir, tag: 'desk-1' } : null),
    })
    await manager.reload()
    app = new Hono()
    app.route('/api/broker', createBrokerPluginRoutes({ scriptBrokerManager: manager } as unknown as EngineContext))
  })

  afterEach(async () => {
    await manager.closeAll()
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('serves GET /api/broker/catalog, POST /verify, PATCH /plugins/:id, POST /fork, and POST /restore', async () => {
    const catRes = await app.request('/api/broker/catalog')
    expect(catRes.status).toBe(200)
    const cat = (await catRes.json()) as { plugins: Array<{ id: string }>; presets: Array<{ id: string }> }
    expect(cat.plugins.map((p) => p.id)).toContain('alpaca')
    expect(cat.presets.map((p) => p.id)).toContain('alpaca')

    const verifyRes = await app.request('/api/broker/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pluginId: 'alpaca' }),
    })
    expect(verifyRes.status).toBe(200)
    expect(((await verifyRes.json()) as { ok: boolean }).ok).toBe(true)

    const forkRes = await app.request('/api/broker/plugins/alpaca/fork', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1' }),
    })
    expect(forkRes.status).toBe(201)
    expect(((await forkRes.json()) as { targetEntry: string }).targetEntry).toBe('brokers/alpaca/index.ts')

    const toggleRes = await app.request('/api/broker/plugins/alpaca', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    expect(toggleRes.status).toBe(200)
    expect(((await toggleRes.json()) as { plugin: { enabled: boolean } }).plugin.enabled).toBe(false)

    const restoreRes = await app.request('/api/broker/plugins/alpaca/restore', { method: 'POST' })
    expect(restoreRes.status).toBe(200)
    const restored = ((await restoreRes.json()) as { plugin: { origin: string; enabled: boolean } }).plugin
    expect(restored.origin).toBe('builtin')
    expect(restored.enabled).toBe(true)
  })

  it('executes Workspace-scoped broker_list, broker_fork, broker_verify, and broker_restore tools', async () => {
    const wtc = new WorkspaceToolCenter()
    for (const f of brokerWorkspaceToolFactories) wtc.register(f)
    const tools = wtc.build({
      workspaceId: 'ws-1',
      workspaceLabel: 'desk-1',
      inboxStore: {} as never,
      entityStore: {} as never,
      scriptBrokerManager: manager,
    })

    const listOut = (await tools['broker_list']!.execute!({}, {} as never)) as { ok: boolean; plugins: Array<{ id: string }> }
    expect(listOut.ok).toBe(true)
    expect(listOut.plugins.some((p) => p.id === 'ibkr')).toBe(true)

    const forkOut = (await tools['broker_fork']!.execute!({ id: 'alpaca' }, {} as never)) as { ok: boolean; targetEntry: string }
    expect(forkOut.ok).toBe(true)
    expect(forkOut.targetEntry).toBe('brokers/alpaca/index.ts')

    const verifyOut = (await tools['broker_verify']!.execute!({ entry: 'brokers/alpaca/index.ts', id: 'alpaca' }, {} as never)) as { ok: boolean }
    expect(verifyOut.ok).toBe(true)

    const restoreOut = (await tools['broker_restore']!.execute!({ id: 'alpaca' }, {} as never)) as { ok: boolean; plugin: { origin: string } }
    expect(restoreOut.ok).toBe(true)
    expect(restoreOut.plugin.origin).toBe('builtin')
  })
})
