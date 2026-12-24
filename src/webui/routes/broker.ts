/**
 * `/api/broker/*` REST routes for hot-reloadable UTA Broker Plugins.
 *
 * Mirrors `/api/datafeed/*` and `/api/newsfeed/*` so users and Alice Agents
 * can list, verify, install local dependencies, fork built-in plugins into a
 * Coding Workspace, register custom TS/Python/Rust plugins, toggle, and restore.
 */

import { Hono } from 'hono'
import type { EngineContext } from '../../core/types.js'
import type { BrokerPluginRuntimeKind } from '../../domain/trading/plugin/index.js'

export function createBrokerPluginRoutes(ctx: EngineContext): Hono {
  const app = new Hono()

  const requireManager = () => {
    if (!ctx.scriptBrokerManager) {
      throw new Error('ScriptBrokerManager is not initialized')
    }
    return ctx.scriptBrokerManager
  }

  app.get('/catalog', (c) => {
    try {
      const mgr = requireManager()
      return c.json({
        plugins: mgr.listCatalog(),
        presets: mgr.listPresets(),
      })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/reload', async (c) => {
    try {
      const mgr = requireManager()
      await mgr.reload()
      return c.json({
        ok: true,
        plugins: mgr.listCatalog(),
        presets: mgr.listPresets(),
      })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/verify', async (c) => {
    try {
      const mgr = requireManager()
      const body = (await c.req.json().catch(() => ({}))) as {
        pluginId?: string
        workspaceId?: string
        entry?: string
        runtime?: BrokerPluginRuntimeKind
      }
      const result = await mgr.verifyPlugin(body)
      return c.json(result)
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  app.post('/register', async (c) => {
    try {
      const mgr = requireManager()
      const body = (await c.req.json()) as {
        id: string
        workspaceId: string
        entry: string
        displayName?: string
        description?: string
        runtime?: BrokerPluginRuntimeKind
        timeoutMs?: number
        idleTimeoutMs?: number
        override?: boolean
        enabled?: boolean
      }
      const result = await mgr.registerPlugin(body)
      return c.json(result, 201)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  app.delete('/plugins/:id', async (c) => {
    try {
      const mgr = requireManager()
      const id = c.req.param('id')
      const removed = await mgr.unregisterPlugin(id)
      if (!removed) {
        return c.json({ error: `Custom broker plugin "${id}" not found` }, 404)
      }
      return c.json({ ok: true, id })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  app.patch('/plugins/:id', async (c) => {
    try {
      const mgr = requireManager()
      const id = c.req.param('id')
      const body = (await c.req.json()) as { enabled?: boolean }
      if (typeof body.enabled !== 'boolean') {
        return c.json({ error: '`enabled` boolean is required' }, 400)
      }
      const plugin = await mgr.setPluginEnabled(id, body.enabled)
      return c.json({ ok: true, plugin })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  app.post('/plugins/:id/install', async (c) => {
    try {
      const mgr = requireManager()
      const id = c.req.param('id')
      const plugin = await mgr.installPlugin(id)
      return c.json({ ok: true, plugin })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  app.post('/plugins/:id/fork', async (c) => {
    try {
      const mgr = requireManager()
      const id = c.req.param('id')
      const body = (await c.req.json()) as {
        workspaceId: string
        targetDir?: string
        overwrite?: boolean
      }
      if (!body.workspaceId) {
        return c.json({ error: '`workspaceId` is required' }, 400)
      }
      const result = await mgr.forkBuiltin({
        pluginId: id,
        workspaceId: body.workspaceId,
        targetDir: body.targetDir,
        overwrite: body.overwrite,
      })
      return c.json({ ok: true, ...result }, 201)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  app.post('/plugins/:id/restore', async (c) => {
    try {
      const mgr = requireManager()
      const id = c.req.param('id')
      const plugin = await mgr.restoreBuiltin(id)
      return c.json({ ok: true, plugin })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  return app
}
