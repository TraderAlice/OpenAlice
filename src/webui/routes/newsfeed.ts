/**
 * HTTP routes for managing Script Newsfeeds and zero-code RSS feeds — `/api/newsfeed/*`.
 */

import { Hono } from 'hono'
import type { EngineContext } from '../../core/types.js'
import type {
  ScriptNewsfeedMode,
  ScriptRuntimeKind,
} from '../../domain/news/newsfeed/index.js'

export function createNewsfeedRoutes(ctx: Pick<EngineContext, 'scriptNewsfeedManager'>): Hono {
  const app = new Hono()

  const requireManager = () => {
    if (!ctx.scriptNewsfeedManager) {
      throw new Error('Script newsfeed manager is unavailable in this runtime')
    }
    return ctx.scriptNewsfeedManager
  }

  // GET /api/newsfeed/catalog → unified catalog of Official scripts, Workspace scrapers, and RSS feeds
  app.get('/catalog', (c) => {
    if (!ctx.scriptNewsfeedManager) {
      return c.json({
        enabled: false,
        intervalMinutes: 10,
        retentionDays: 7,
        maxInMemory: 2000,
        sources: [],
        rssFeeds: [],
      })
    }
    return c.json(ctx.scriptNewsfeedManager.getUnifiedCatalog())
  })

  // POST /api/newsfeed/settings → update master collection switch, RSS interval, or retention days (hot-applied)
  app.post('/settings', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        enabled?: boolean
        intervalMinutes?: number
        retentionDays?: number
        maxInMemory?: number
      }>()
      const updated = await manager.updateNewsSettings({
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.intervalMinutes === 'number' && body.intervalMinutes >= 1
          ? { intervalMinutes: Math.trunc(body.intervalMinutes) }
          : {}),
        ...(typeof body.retentionDays === 'number' && body.retentionDays >= 1
          ? { retentionDays: Math.trunc(body.retentionDays) }
          : {}),
        ...(typeof body.maxInMemory === 'number' && body.maxInMemory >= 100
          ? { maxInMemory: Math.trunc(body.maxInMemory) }
          : {}),
      })
      return c.json({ ok: true, settings: updated })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/sources/:id/toggle → enable/disable any official script, custom script, or rss:<source>
  app.post('/sources/:id/toggle', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const body = await c.req.json<{ enabled?: boolean }>()
      if (typeof body.enabled !== 'boolean') {
        return c.json({ ok: false, error: 'enabled (boolean) is required' }, 400)
      }
      const res = await manager.setSourceEnabled(id, body.enabled)
      return c.json({ ok: true, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/sources/:id/fork → fork an official script into a Workspace with override=true
  app.post('/sources/:id/fork', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const body = await c.req.json<{ workspaceId?: string; entry?: string; force?: boolean }>()
      if (!body.workspaceId?.trim()) {
        return c.json({ ok: false, error: 'workspaceId is required' }, 400)
      }
      const res = await manager.forkBuiltin(id, body.workspaceId.trim(), {
        ...(body.entry?.trim() ? { entry: body.entry.trim() } : {}),
        ...(body.force ? { force: true } : {}),
      })
      return c.json({ ok: true, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/sources/:id/restore → drop Workspace override and restore official built-in script
  app.post('/sources/:id/restore', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const res = await manager.restoreBuiltin(id)
      return c.json({ ok: true, id, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/sources/:id/verify → run contract verifier against any official or custom source
  app.post('/sources/:id/verify', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const body = await c.req.json<{
        symbol?: string
        keyword?: string
        limit?: number
        timeoutMs?: number
        allowEmpty?: boolean
        checkSearch?: boolean
      }>().catch(() => ({} as Record<string, never>))
      const report = await manager.verifySource(id, body)
      return c.json({ ok: report.passed, report })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/sources/:id/pull → trigger an immediate fetch & ingest for a script or rss:<source>
  app.post('/sources/:id/pull', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const res = await manager.pullSource(id)
      return c.json({ ok: true, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/pull-all → trigger an immediate fetch across all active sources
  app.post('/pull-all', async (c) => {
    try {
      const manager = requireManager()
      const res = await manager.pullAll()
      return c.json({ ok: true, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // POST /api/newsfeed/search → on-demand symbol/keyword search across supportsSearch script sources
  app.post('/search', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        symbol?: string
        keyword?: string
        sourceId?: string
        limit?: number
      }>()
      const res = await manager.searchNews(body)
      return c.json({ ok: true, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/custom/verify → verify a Workspace script before registering
  app.post('/custom/verify', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        workspaceId?: string
        entry?: string
        symbol?: string
        keyword?: string
        limit?: number
        runtime?: ScriptRuntimeKind
        timeoutMs?: number
        allowEmpty?: boolean
        checkSearch?: boolean
      }>()
      if (!body.workspaceId?.trim() || !body.entry?.trim()) {
        return c.json({ ok: false, error: 'workspaceId and entry are required' }, 400)
      }
      const report = await manager.verifyScript(body.workspaceId.trim(), {
        entry: body.entry.trim(),
        ...(body.symbol?.trim() ? { symbol: body.symbol.trim() } : {}),
        ...(body.keyword?.trim() ? { keyword: body.keyword.trim() } : {}),
        ...(body.limit !== undefined ? { limit: body.limit } : {}),
        ...(body.runtime ? { runtime: body.runtime } : {}),
        ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.allowEmpty ? { allowEmpty: true } : {}),
        ...(body.checkSearch ? { checkSearch: true } : {}),
      })
      return c.json({ ok: report.passed, report })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/custom/sources → register or update a custom Workspace script source
  app.post('/custom/sources', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        id?: string
        workspaceId?: string
        entry?: string
        displayName?: string
        description?: string
        mode?: ScriptNewsfeedMode
        pollIntervalMs?: number
        runtime?: ScriptRuntimeKind
        timeoutMs?: number
        override?: boolean
        enabled?: boolean
      }>()
      if (!body.id?.trim() || !body.workspaceId?.trim() || !body.entry?.trim()) {
        return c.json({ ok: false, error: 'id, workspaceId, and entry are required' }, 400)
      }
      const source = await manager.registerSource({
        id: body.id.trim(),
        workspaceId: body.workspaceId.trim(),
        entry: body.entry.trim(),
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(body.description ? { description: body.description } : {}),
        ...(body.mode ? { mode: body.mode } : {}),
        ...(body.pollIntervalMs !== undefined ? { pollIntervalMs: body.pollIntervalMs } : {}),
        ...(body.runtime ? { runtime: body.runtime } : {}),
        ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.override !== undefined ? { override: body.override } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      })
      return c.json({ ok: true, source })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // DELETE /api/newsfeed/custom/sources/:id
  app.delete('/custom/sources/:id', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const res = await manager.unregisterSource(id)
      return c.json({ ok: true, id, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/newsfeed/custom/reload → reload newsfeeds.json from disk and reconcile workers
  app.post('/custom/reload', async (c) => {
    try {
      const manager = requireManager()
      const summary = await manager.reload()
      return c.json({ ok: true, ...summary })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // POST /api/newsfeed/rss → add or update a zero-code RSS/Atom feed subscription (hot-applied)
  app.post('/rss', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        name?: string
        url?: string
        source?: string
        categories?: string[]
        description?: string
        enabled?: boolean
      }>()
      if (!body.name?.trim() || !body.url?.trim() || !body.source?.trim()) {
        return c.json({ ok: false, error: 'name, url, and source are required' }, 400)
      }
      const feed = await manager.upsertRssFeed({
        name: body.name.trim(),
        url: body.url.trim(),
        source: body.source.trim(),
        ...(Array.isArray(body.categories) ? { categories: body.categories } : {}),
        ...(body.description?.trim() ? { description: body.description.trim() } : {}),
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      })
      return c.json({ ok: true, feed })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // DELETE /api/newsfeed/rss/:source → remove an RSS/Atom feed subscription (hot-applied)
  app.delete('/rss/:source', async (c) => {
    try {
      const manager = requireManager()
      const source = c.req.param('source')
      const res = await manager.removeRssFeed(source)
      return c.json({ ok: true, source, ...res })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  return app
}
