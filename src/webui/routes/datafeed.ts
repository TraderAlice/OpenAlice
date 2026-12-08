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
 *   - GET /api/datafeed/sources   (OpenAlice feed inventory inspection)
 */

import { Hono } from 'hono'
import type { EngineContext } from '../../core/types.js'
import type { AssetClass } from '../../domain/market-data/aggregate-search.js'
import {
  parseResolution,
  toUdfHistoryResponse,
  toUdfSymbolInfo,
  type PeriodParams,
} from '../../domain/market-data/datafeed/index.js'

const VALID_ASSET_CLASSES = new Set<AssetClass>(['equity', 'crypto', 'currency', 'commodity'])

function parseAssetClassHint(raw: string | undefined): AssetClass | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().toLowerCase() as AssetClass
  return VALID_ASSET_CLASSES.has(trimmed) ? trimmed : undefined
}

export function createDatafeedRoutes(ctx: Pick<EngineContext, 'datafeedRegistry'>): Hono {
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
    return c.json({ sources, count: sources.length })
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

  return app
}
