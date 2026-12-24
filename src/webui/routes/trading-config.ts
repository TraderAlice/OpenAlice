import { Hono } from 'hono'
import type { EngineContext } from '../../core/types.js'
import {
  readUTAsConfig,
  writeUTAsConfig,
  utaConfigSchema,
  wipeUTATradingData,
  loadConfig,
} from '../../core/config.js'
import {
  BUILTIN_BROKER_PRESETS,
  deriveUtaId,
  getBrokerPreset,
  mintInstanceId,
} from '@traderalice/uta-protocol'
import { describeTradingMode } from '../../services/trading-mode.js'
import { createBroker } from '../../domain/trading/brokers/factory.js'

// ==================== Credential helpers ====================

function mask(value: string): string {
  if (value.length <= 4) return '****'
  return '****' + value.slice(-4)
}

const SENSITIVE = /key|secret|password|token/i

function maskSecrets<T extends Record<string, unknown>>(obj: T): T {
  const result = { ...obj }
  for (const [k, v] of Object.entries(result)) {
    if (typeof v === 'string' && v.length > 0 && SENSITIVE.test(k)) {
      ;(result as Record<string, unknown>)[k] = mask(v)
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      ;(result as Record<string, unknown>)[k] = maskSecrets(v as Record<string, unknown>)
    }
  }
  return result
}

function unmaskSecrets(
  body: Record<string, unknown>,
  existing: Record<string, unknown>,
): void {
  for (const [k, v] of Object.entries(body)) {
    if (typeof v === 'string' && v.startsWith('****') && typeof existing[k] === 'string') {
      body[k] = existing[k]
    } else if (v && typeof v === 'object' && !Array.isArray(v) && existing[k] && typeof existing[k] === 'object') {
      unmaskSecrets(v as Record<string, unknown>, existing[k] as Record<string, unknown>)
    }
  }
}

export function createTradingConfigRoutes(ctx: EngineContext) {
  const app = new Hono()

  const resolvePresetDef = (presetId: string) => {
    if (ctx.scriptBrokerManager) {
      return ctx.scriptBrokerManager.resolvePreset(presetId)
    }
    const def = getBrokerPreset(presetId)
    return { pluginId: def.engine, def }
  }

  // ==================== Broker presets (dynamic + built-in) ====================

  app.get('/broker-presets', (c) => {
    const presets = ctx.scriptBrokerManager
      ? ctx.scriptBrokerManager.listPresets()
      : BUILTIN_BROKER_PRESETS
    return c.json({ presets })
  })

  // ==================== Broker plugin readiness (projected onto /broker-packs for wizard/card compatibility) ====================

  app.get('/broker-packs', async (c) => {
    try {
      const [accounts, config] = await Promise.all([
        readUTAsConfig(),
        loadConfig(),
      ])
      const catalog = ctx.scriptBrokerManager?.listCatalog() ?? []
      const statuses = [
        {
          engine: 'mock',
          installed: true,
          source: 'builtin' as const,
          version: '1.0.0',
        },
        ...catalog.map((plugin) => ({
          engine: plugin.id,
          installed: plugin.enabled && !plugin.error && (!plugin.dependencyStatus.requiresInstall || plugin.dependencyStatus.installed),
          source: plugin.error
            ? ('broken' as const)
            : (!plugin.dependencyStatus.requiresInstall || plugin.dependencyStatus.installed)
              ? (plugin.origin === 'builtin' ? ('builtin' as const) : ('workspace' as const))
              : ('missing' as const),
          version: plugin.version ?? '1.0.0',
          ...(plugin.error
            ? { reason: plugin.error }
            : plugin.dependencyStatus.reason
              ? { reason: plugin.dependencyStatus.reason }
              : !plugin.enabled
                ? { reason: `Broker plugin "${plugin.id}" is disabled.` }
                : {}),
        })),
      ]
      // If scriptBrokerManager isn't injected (e.g. isolated route unit tests), synthesize ready statuses for known engines.
      if (!ctx.scriptBrokerManager) {
        for (const eng of ['ccxt', 'alpaca', 'ibkr', 'leverup', 'longbridge']) {
          statuses.push({ engine: eng, installed: true, source: 'builtin', version: '1.0.0' })
        }
      }

      const requiredBy = new Map<string, string[]>()
      const statusByEngine = new Map(statuses.map((s) => [s.engine, s]))

      const accountReadiness = accounts.map((account) => {
        const label = account.label ?? account.id
        try {
          const { pluginId: engine } = resolvePresetDef(account.presetId)
          const status = statusByEngine.get(engine)
          if (account.enabled !== false) {
            const rows = requiredBy.get(engine) ?? []
            rows.push(label)
            requiredBy.set(engine, rows)
          }
          const operational = status?.installed === true && status.source !== 'broken'
          return {
            accountId: account.id,
            label,
            presetId: account.presetId,
            configuredEnabled: account.enabled !== false,
            engine,
            state: operational
              ? ('ready' as const)
              : status?.source === 'broken'
                ? ('needs-repair' as const)
                : ('needs-install' as const),
            operational,
            ...(status?.source === 'broken'
              ? { action: 'repair' as const }
              : !operational
                ? { action: 'install' as const }
                : {}),
            ...(status?.reason ? { reason: status.reason } : {}),
          }
        } catch {
          return {
            accountId: account.id,
            label,
            presetId: account.presetId,
            configuredEnabled: account.enabled !== false,
            state: 'unsupported-preset' as const,
            operational: false,
            reason: `Unknown broker preset: ${account.presetId}`,
          }
        }
      })

      if (config.trading.keylessDataSources.length > 0) {
        const rows = requiredBy.get('ccxt') ?? []
        rows.push(...config.trading.keylessDataSources.map((source) => `${source} K-line vendor`))
        requiredBy.set('ccxt', rows)
      }

      return c.json({
        packs: statuses.map((s) => ({ ...s, requiredBy: requiredBy.get(s.engine) ?? [] })),
        accounts: accountReadiness,
      })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/broker-packs/:engine/install', async (c) => {
    const rawEngine = c.req.param('engine')
    if (!ctx.scriptBrokerManager) {
      return c.json({ engine: rawEngine, installed: true, source: 'builtin', version: '1.0.0' })
    }
    try {
      const plugin = await ctx.scriptBrokerManager.installPlugin(rawEngine)
      const installed = plugin.active
      return c.json({
        engine: plugin.id,
        installed,
        source: plugin.origin === 'builtin' ? 'builtin' : 'workspace',
        version: plugin.version ?? '1.0.0',
        ...(plugin.dependencyStatus.reason ? { reason: plugin.dependencyStatus.reason } : {}),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/Unknown broker plugin/i.test(msg)) {
        return c.json({ error: msg }, 404)
      }
      return c.json({ error: msg }, 400)
    }
  })

  // ==================== Read all ====================

  app.get('/', async (c) => {
    try {
      const utas = await readUTAsConfig()
      const maskedUTAs = utas.map((a) => maskSecrets({ ...a }))
      return c.json({ utas: maskedUTAs })
    } catch (err) {
      return c.json({ error: String(err) }, 500)
    }
  })

  // ==================== UTA CRUD (zero-restart in-process sync) ====================

  app.post('/uta', async (c) => {
    try {
      const body = await c.req.json() as Record<string, unknown>
      if (!body.presetId || typeof body.presetId !== 'string') {
        return c.json({ error: 'presetId is required' }, 400)
      }

      let preset
      try {
        preset = resolvePresetDef(body.presetId).def
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
      }

      const presetConfig = { ...(body.presetConfig as Record<string, unknown> | undefined ?? {}) }
      if (preset.engine === 'mock' && !presetConfig._instanceId) {
        presetConfig._instanceId = mintInstanceId()
      }

      const id = deriveUtaId(preset, presetConfig)
      const accounts = await readUTAsConfig()
      const existing = accounts.find((a) => a.id === id)
      if (existing) {
        return c.json({
          error: 'A UTA already exists for this broker identity',
          existing: {
            id: existing.id,
            label: existing.label ?? existing.id,
            presetId: existing.presetId,
          },
        }, 409)
      }

      const candidate = {
        id,
        label: typeof body.label === 'string' && body.label ? body.label : id,
        presetId: preset.id,
        enabled: body.enabled !== false,
        guards: Array.isArray(body.guards) ? body.guards : [],
        presetConfig,
        readOnly: body.readOnly === true,
        asVendor: body.asVendor !== false,
        ...(body.ephemeral === true ? { ephemeral: true as const } : {}),
      }
      const validated = utaConfigSchema.parse(candidate)
      accounts.push(validated)
      await writeUTAsConfig(accounts)

      if (ctx.inProcessUtaManager) {
        await ctx.inProcessUtaManager.upsertUTAFromConfig(validated).catch(() => {})
      } else {
        ctx.utaManager.reconnectUTA(id).catch(() => {})
      }

      return c.json(maskSecrets({ ...validated }), 201)
    } catch (err) {
      if (err instanceof Error && err.name === 'ZodError') {
        return c.json({ error: 'Validation failed', details: JSON.parse(err.message) }, 400)
      }
      return c.json({ error: String(err) }, 500)
    }
  })

  app.put('/uta/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const body = await c.req.json()
      if (body.id !== id) {
        return c.json({ error: 'Body id must match URL id' }, 400)
      }

      const accounts = await readUTAsConfig()
      const existing = accounts.find((a) => a.id === id)
      if (!existing) {
        return c.json({
          error: `UTA "${id}" not found. Use POST /uta to create a new account.`,
        }, 422)
      }

      unmaskSecrets(body, existing as unknown as Record<string, unknown>)

      const validated = utaConfigSchema.parse(body)
      const idx = accounts.findIndex((a) => a.id === id)
      accounts[idx] = validated
      await writeUTAsConfig(accounts)

      if (ctx.inProcessUtaManager) {
        await ctx.inProcessUtaManager.upsertUTAFromConfig(validated).catch(() => {})
      } else {
        const wasEnabled = existing.enabled !== false
        const nowEnabled = validated.enabled !== false
        if (wasEnabled && !nowEnabled) {
          await ctx.utaManager.removeUTA(id)
        } else {
          ctx.utaManager.reconnectUTA(id).catch(() => {})
        }
      }

      return c.json(maskSecrets({ ...validated }))
    } catch (err) {
      if (err instanceof Error && err.name === 'ZodError') {
        return c.json({ error: 'Validation failed', details: JSON.parse(err.message) }, 400)
      }
      return c.json({ error: String(err) }, 500)
    }
  })

  app.delete('/uta/:id', async (c) => {
    try {
      const id = c.req.param('id')
      const accounts = await readUTAsConfig()
      const target = accounts.find((a) => a.id === id)
      if (!target) {
        return c.json({ error: `Account "${id}" not found` }, 404)
      }
      const filtered = accounts.filter((a) => a.id !== id)
      await writeUTAsConfig(filtered)
      if (ctx.inProcessUtaManager) {
        await ctx.inProcessUtaManager.removeUTA(id)
      } else {
        await ctx.utaManager.removeUTA(id)
      }
      if (target.ephemeral) {
        await wipeUTATradingData(id)
      }
      return c.json({ success: true, ephemeral: target.ephemeral === true })
    } catch (err) {
      return c.json({ error: String(err) }, 500)
    }
  })

  // ==================== Test Connection (in-process via ScriptBrokerManager) ====================

  app.post('/test-connection', async (c) => {
    const policy = ctx.tradingModePolicy()
    if (policy.mode === 'lite') {
      return c.json({ success: false, error: describeTradingMode('lite') }, 503)
    }
    let broker: Awaited<ReturnType<typeof createBroker>> | null = null
    try {
      const body = await c.req.json()
      const utaConfig = utaConfigSchema.parse({ ...body, id: body.id ?? '__test__' })
      broker = await createBroker(utaConfig, {
        scriptBrokerManager: ctx.scriptBrokerManager,
      })
      await broker.init()
      const [account, positions] = await Promise.all([broker.getAccount(), broker.getPositions()])
      return c.json({ success: true, account, positions })
    } catch (err) {
      return c.json({ success: false, error: err instanceof Error ? err.message : String(err) }, 400)
    } finally {
      try { await broker?.close() } catch { /* best-effort */ }
    }
  })

  return app
}
