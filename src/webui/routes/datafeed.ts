/**
 * Standard TradingView UDF (Universal Data Feed) HTTP routes — `/api/datafeed/*`.
 *
 * Exposes the federated `DatafeedRegistry` directly over TradingView's standard
 * UDF wire protocol:
 *   - GET /api/datafeed/config
 *   - GET /api/datafeed/search?query=&type=&exchange=&limit=
 *   - GET /api/datafeed/symbols?symbol=&assetClass=
 *   - GET /api/datafeed/history?symbol=&resolution=&from=&to=&countback=&assetClass=
 *   - GET /api/datafeed/time
 *   - GET /api/datafeed/quotes?symbols=
 *   - GET /api/datafeed/scan?sourceId=&preset=&assetClass=&sortBy=&sortOrder=&limit=
 *   - GET /api/datafeed/options?symbol=&assetClass=&sourceId=&expiration=
 *   - GET /api/datafeed/sources   (OpenAlice feed inventory inspection)
 */

import { Hono } from 'hono'
import type { EngineContext } from '../../core/types.js'
import type { AssetClass } from '../../domain/market-data/aggregate-search.js'
import {
  parseResolution,
  toUdfHistoryResponse,
  toUdfSymbolInfo,
  type DatafeedScanSortBy,
  type PeriodParams,
  type ScriptRuntimeKind,
} from '../../domain/market-data/datafeed/index.js'

const VALID_ASSET_CLASSES = new Set<AssetClass>(['equity', 'crypto', 'currency', 'commodity'])
const VALID_SCAN_SORT_BY = new Set<DatafeedScanSortBy>([
  'change_pct',
  'dollar_volume',
  'volume',
  'relative_volume',
  'market_cap',
  'price',
])

function parseAssetClassHint(raw: string | undefined): AssetClass | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().toLowerCase() as AssetClass
  return VALID_ASSET_CLASSES.has(trimmed) ? trimmed : undefined
}

export function createDatafeedRoutes(ctx: Pick<EngineContext, 'datafeedRegistry' | 'scriptDatafeedManager'>): Hono {
  const app = new Hono()

  // GET /api/datafeed/config → TradingView DatafeedConfiguration
  app.get('/config', async (c) => {
    const config = await ctx.datafeedRegistry.getConfig()
    return c.json(config)
  })

  // GET /api/datafeed/time → plain-text Unix timestamp in seconds
  app.get('/time', (c) => {
    return c.text(String(Math.floor(Date.now() / 1000)))
  })

  // GET /api/datafeed/sources → OpenAlice active Datafeed inventory
  app.get('/sources', async (c) => {
    const sources = await ctx.datafeedRegistry.listSources()
    const customById = new Map(
      (ctx.scriptDatafeedManager?.getInventory().sources ?? []).map((item) => [item.source.id, item]),
    )
    const enriched = sources.map((src) => {
      const custom = customById.get(src.id)
      if (!custom) return src
      return {
        ...src,
        workspaceId: custom.source.workspaceId,
        ...(custom.workspaceTag ? { workspaceTag: custom.workspaceTag } : {}),
        entry: custom.source.entry,
        workspaceMissing: custom.workspaceMissing,
        health: custom.health,
      }
    })
    return c.json({ sources: enriched, count: enriched.length })
  })

  // GET /api/datafeed/search?query=&type=&exchange=&limit=
  app.get('/search', async (c) => {
    const query = (c.req.query('query') ?? '').trim()
    const type = c.req.query('type')?.trim() || undefined
    const exchange = c.req.query('exchange')?.trim() || undefined
    const requestedLimit = Number(c.req.query('limit') ?? 30)
    const limit = Math.max(1, Math.min(100, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 30))
    if (!query) return c.json([])
    const items = await ctx.datafeedRegistry.searchSymbols(query, {
      ...(type ? { type } : {}),
      ...(exchange ? { exchange } : {}),
      limit,
    })
    return c.json(items)
  })

  // GET /api/datafeed/symbols?symbol=&assetClass=
  app.get('/symbols', async (c) => {
    const symbol = (c.req.query('symbol') ?? '').trim()
    if (!symbol) return c.json({ s: 'error', errmsg: 'symbol parameter is required' }, 400)
    const assetClass = parseAssetClassHint(c.req.query('assetClass'))
    try {
      const info = await ctx.datafeedRegistry.resolveSymbol(
        symbol,
        assetClass ? { assetClass } : undefined,
      )
      return c.json(toUdfSymbolInfo(info))
    } catch (err) {
      return c.json(
        { s: 'error', errmsg: err instanceof Error ? err.message : String(err) },
        404,
      )
    }
  })

  // GET /api/datafeed/history?symbol=&resolution=&from=&to=&countback=&assetClass=
  app.get('/history', async (c) => {
    const symbol = (c.req.query('symbol') ?? '').trim()
    const rawResolution = (c.req.query('resolution') ?? '').trim()
    const rawFrom = c.req.query('from')
    const rawTo = c.req.query('to')
    const rawCountBack = c.req.query('countback')
    const assetClass = parseAssetClassHint(c.req.query('assetClass'))

    if (!symbol || !rawResolution) {
      return c.json({ s: 'error', errmsg: 'symbol and resolution parameters are required' }, 400)
    }

    let resolution
    try {
      resolution = parseResolution(rawResolution)
    } catch (err) {
      return c.json({ s: 'error', errmsg: err instanceof Error ? err.message : String(err) }, 400)
    }

    const from = rawFrom != null ? Number(rawFrom) : Number.NaN
    const to = rawTo != null ? Number(rawTo) : Math.floor(Date.now() / 1000)
    const countBack = rawCountBack != null ? Number(rawCountBack) : undefined

    if (!Number.isFinite(from) || from < 0) {
      return c.json({ s: 'error', errmsg: 'from must be a valid Unix timestamp in seconds' }, 400)
    }
    if (!Number.isFinite(to) || to < from) {
      return c.json({ s: 'error', errmsg: 'to must be a valid Unix timestamp >= from' }, 400)
    }
    if (countBack !== undefined && (!Number.isInteger(countBack) || countBack < 1 || countBack > 5000)) {
      return c.json({ s: 'error', errmsg: 'countback must be an integer between 1 and 5000' }, 400)
    }

    const periodParams: PeriodParams = {
      from: Math.floor(from),
      to: Math.floor(to),
      ...(countBack != null ? { countBack } : {}),
    }

    try {
      const { result } = await ctx.datafeedRegistry.getBars(
        symbol,
        resolution,
        periodParams,
        assetClass ? { assetClass } : undefined,
      )
      return c.json(toUdfHistoryResponse(result))
    } catch (err) {
      return c.json({ s: 'error', errmsg: err instanceof Error ? err.message : String(err) })
    }
  })

  // GET /api/datafeed/quotes?symbols=a|b,c|d
  app.get('/quotes', async (c) => {
    const raw = (c.req.query('symbols') ?? '').trim()
    if (!raw) return c.json({ s: 'error', errmsg: 'symbols parameter is required' }, 400)
    const symbols = raw.split(',').map((s) => s.trim()).filter(Boolean)
    if (symbols.length === 0) return c.json({ s: 'error', errmsg: 'symbols parameter is required' }, 400)
    const d = await ctx.datafeedRegistry.getQuotes(symbols)
    return c.json({ s: 'ok', d })
  })

  // GET /api/datafeed/scan?sourceId=&preset=&assetClass=&sortBy=&sortOrder=&limit=
  app.get('/scan', async (c) => {
    const sourceId = c.req.query('sourceId')?.trim() || undefined
    const preset = c.req.query('preset')?.trim() || 'active'

    const rawAssetClass = c.req.query('assetClass')?.trim()
    let assetClass: AssetClass | undefined
    if (rawAssetClass) {
      assetClass = parseAssetClassHint(rawAssetClass)
      if (!assetClass) {
        return c.json({ ok: false, error: `Invalid assetClass "${rawAssetClass}"` }, 400)
      }
    }

    const rawSortBy = c.req.query('sortBy')?.trim()
    let sortBy: DatafeedScanSortBy | undefined
    if (rawSortBy) {
      if (!VALID_SCAN_SORT_BY.has(rawSortBy as DatafeedScanSortBy)) {
        return c.json({ ok: false, error: `Invalid sortBy "${rawSortBy}"` }, 400)
      }
      sortBy = rawSortBy as DatafeedScanSortBy
    }

    const rawSortOrder = c.req.query('sortOrder')?.trim().toLowerCase()
    let sortOrder: 'asc' | 'desc' | undefined
    if (rawSortOrder) {
      if (rawSortOrder !== 'asc' && rawSortOrder !== 'desc') {
        return c.json({ ok: false, error: `Invalid sortOrder "${rawSortOrder}" (expected "asc" or "desc")` }, 400)
      }
      sortOrder = rawSortOrder
    }

    const rawLimit = c.req.query('limit')?.trim()
    let limit: number | undefined
    if (rawLimit) {
      const parsed = Number(rawLimit)
      if (!Number.isFinite(parsed) || parsed < 1) {
        return c.json({ ok: false, error: 'limit must be a positive number' }, 400)
      }
      limit = Math.min(100, Math.floor(parsed))
    }

    try {
      const result = await ctx.datafeedRegistry.scan({
        ...(sourceId ? { sourceId } : {}),
        preset,
        ...(assetClass ? { assetClass } : {}),
        ...(sortBy ? { sortBy } : {}),
        ...(sortOrder ? { sortOrder } : {}),
        ...(limit !== undefined ? { limit } : {}),
      })
      return c.json({ ok: true, ...result })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const isNotFound = /unknown datafeed|does not support scanner|no active datafeed supports scanner/i.test(message)
      return c.json({ ok: false, error: message }, isNotFound ? 404 : 502)
    }
  })

  // GET /api/datafeed/options?symbol=&assetClass=&sourceId=&expiration=
  app.get('/options', async (c) => {
    const symbol = (c.req.query('symbol') ?? '').trim()
    if (!symbol) return c.json({ ok: false, error: 'symbol parameter is required' }, 400)
    const assetClass = parseAssetClassHint(c.req.query('assetClass'))
    const sourceId = c.req.query('sourceId')?.trim() || undefined
    const expiration = c.req.query('expiration')?.trim() || undefined
    try {
      const chain = await ctx.datafeedRegistry.getOptionChain(symbol, {
        ...(assetClass ? { assetClass } : {}),
        ...(sourceId ? { sourceId } : {}),
        ...(expiration ? { expiration } : {}),
      })
      return c.json({ ok: true, chain })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 404)
    }
  })

  // ==================== Custom Workspace Script Datafeed Management ====================

  const requireManager = () => {
    if (!ctx.scriptDatafeedManager) {
      throw new Error('Custom script datafeed manager is unavailable')
    }
    return ctx.scriptDatafeedManager
  }

  // GET /api/datafeed/catalog → unified catalog of Official scripts, Workspace scrapers, and UTA feeds
  app.get('/catalog', async (c) => {
    if (!ctx.scriptDatafeedManager) {
      const live = await ctx.datafeedRegistry.listSources()
      return c.json({
        sources: live.map((d) => ({
          id: d.id,
          origin: d.kind === 'uta' ? 'uta' : d.kind === 'vendor' ? 'builtin' : 'workspace',
          kind: d.kind,
          displayName: d.displayName,
          enabled: true,
          active: true,
          overridden: false,
          ...(d.barCapability ? { barCapability: d.barCapability } : {}),
          supportedResolutions: d.supported_resolutions,
          supportsQuotes: d.supports_quotes,
          supportsOptions: d.supports_options,
          supportsScanner: d.supports_scanner,
          ...(d.scanner_presets && d.scanner_presets.length > 0 ? { scannerPresets: d.scanner_presets } : {}),
          health: d.health ?? ctx.datafeedRegistry.getHealth(d.id),
          boundAssets: [],
        })),
        bindings: [],
      })
    }
    return c.json(await ctx.scriptDatafeedManager.getUnifiedCatalog())
  })

  // POST /api/datafeed/sources/:id/toggle → enable/disable any official or custom script source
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

  // POST /api/datafeed/sources/:id/fork → fork an official script into a Workspace with override=true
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

  // POST /api/datafeed/sources/:id/restore → drop Workspace override and restore official built-in script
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

  // POST /api/datafeed/sources/:id/verify → run contract verifier against any official or custom source
  app.post('/sources/:id/verify', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const body = await c.req.json<{
        symbol?: string
        resolution?: string
        countBack?: number
        timeoutMs?: number
        allowEmpty?: boolean
        checkQuotes?: boolean
        checkDepth?: boolean
        checkScan?: boolean
      }>().catch(() => ({} as Record<string, never>))
      const report = await manager.verifySource(id, body)
      return c.json({ ok: report.passed, report })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // GET /api/datafeed/custom → registered Workspace scripts (with health) + asset bindings
  app.get('/custom', (c) => {
    if (!ctx.scriptDatafeedManager) return c.json({ sources: [], bindings: [] })
    return c.json(ctx.scriptDatafeedManager.getInventory())
  })

  // GET /api/datafeed/bindings/resolve?assetClass=&symbol=
  app.get('/bindings/resolve', (c) => {
    const assetClass = parseAssetClassHint(c.req.query('assetClass'))
    const symbol = (c.req.query('symbol') ?? '').trim()
    if (!assetClass || !symbol) {
      return c.json({ error: 'assetClass and symbol parameters are required' }, 400)
    }
    const resolved = ctx.scriptDatafeedManager?.resolveBinding(assetClass, symbol) ?? null
    return c.json({ binding: resolved })
  })

  // POST /api/datafeed/custom/verify → run contract verifier against a Workspace script
  app.post('/custom/verify', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        workspaceId?: string
        entry?: string
        symbol?: string
        resolution?: string
        from?: number
        to?: number
        countBack?: number
        runtime?: ScriptRuntimeKind
        timeoutMs?: number
        allowEmpty?: boolean
        checkQuotes?: boolean
        checkDepth?: boolean
        checkScan?: boolean
      }>()
      if (!body.workspaceId?.trim() || !body.entry?.trim() || !body.symbol?.trim()) {
        return c.json({ error: 'workspaceId, entry, and symbol are required' }, 400)
      }
      const report = await manager.verifyScript(body.workspaceId.trim(), {
        entry: body.entry.trim(),
        symbol: body.symbol.trim(),
        ...(body.resolution ? { resolution: body.resolution } : {}),
        ...(body.from !== undefined ? { from: body.from } : {}),
        ...(body.to !== undefined ? { to: body.to } : {}),
        ...(body.countBack !== undefined ? { countBack: body.countBack } : {}),
        ...(body.runtime ? { runtime: body.runtime } : {}),
        ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.allowEmpty ? { allowEmpty: true } : {}),
        ...(body.checkQuotes ? { checkQuotes: true } : {}),
        ...(body.checkDepth ? { checkDepth: true } : {}),
        ...(body.checkScan !== undefined ? { checkScan: body.checkScan } : {}),
      })
      return c.json({ ok: report.passed, report })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/datafeed/custom/sources → register or update a custom Workspace script source
  app.post('/custom/sources', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        id?: string
        workspaceId?: string
        entry?: string
        displayName?: string
        runtime?: ScriptRuntimeKind
        timeoutMs?: number
        override?: boolean
        enabled?: boolean
      }>()
      if (!body.id?.trim() || !body.workspaceId?.trim() || !body.entry?.trim()) {
        return c.json({ error: 'id, workspaceId, and entry are required' }, 400)
      }
      const source = await manager.registerSource({
        id: body.id.trim(),
        workspaceId: body.workspaceId.trim(),
        entry: body.entry.trim(),
        ...(body.displayName ? { displayName: body.displayName } : {}),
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

  // DELETE /api/datafeed/custom/sources/:id?removeBindings=true
  app.delete('/custom/sources/:id', async (c) => {
    try {
      const manager = requireManager()
      const id = c.req.param('id')
      const removeBindings = c.req.query('removeBindings') === 'true' || c.req.query('removeBindings') === '1'
      const result = await manager.unregisterSource(id, { removeBindings })
      return c.json({ ok: true, id, ...result })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // POST /api/datafeed/custom/reload → reload store from disk & refresh DatafeedRegistry
  app.post('/custom/reload', async (c) => {
    try {
      const manager = requireManager()
      const summary = await manager.reload()
      return c.json({ ok: true, ...summary })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // PUT /api/datafeed/bindings → bind an asset to a sourceId + nativeSymbol
  app.put('/bindings', async (c) => {
    try {
      const manager = requireManager()
      const body = await c.req.json<{
        assetClass?: string
        symbol?: string
        sourceId?: string
        nativeSymbol?: string
        displayName?: string
      }>()
      const assetClass = parseAssetClassHint(body.assetClass)
      if (!assetClass || !body.symbol?.trim() || !body.sourceId?.trim()) {
        return c.json({ error: 'assetClass, symbol, and sourceId are required' }, 400)
      }
      const binding = await manager.bindAsset({
        assetClass,
        symbol: body.symbol.trim(),
        sourceId: body.sourceId.trim(),
        ...(body.nativeSymbol?.trim() ? { nativeSymbol: body.nativeSymbol.trim() } : {}),
        ...(body.displayName?.trim() ? { displayName: body.displayName.trim() } : {}),
      })
      return c.json({ ok: true, binding, barId: `${binding.sourceId}|${binding.nativeSymbol}` })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  // DELETE /api/datafeed/bindings?assetClass=&symbol=
  app.delete('/bindings', async (c) => {
    try {
      const manager = requireManager()
      const assetClass = parseAssetClassHint(c.req.query('assetClass'))
      const symbol = (c.req.query('symbol') ?? '').trim()
      if (!assetClass || !symbol) {
        return c.json({ error: 'assetClass and symbol parameters are required' }, 400)
      }
      const removed = await manager.unbindAsset(assetClass, symbol)
      return c.json({ ok: true, assetClass, symbol, removed })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  return app
}
