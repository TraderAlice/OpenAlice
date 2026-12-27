import { describe, expect, it } from 'vitest'
import { createDatafeedRegistry, type Datafeed } from '../../domain/market-data/datafeed/index.js'
import { createDatafeedRoutes } from './datafeed.js'

function makeTestApp() {
  const registry = createDatafeedRegistry()
  const feed: Datafeed = {
    id: 'demo',
    kind: 'custom',
    displayName: 'Demo Feed',
    barCapability: 'realtime',
    getConfig: async () => ({
      supported_resolutions: ['1', '60', '1D'],
      supports_search: true,
      supports_quotes: true,
      supports_options: true,
      supports_scanner: true,
      scanner_presets: ['active', 'gainers', 'losers'],
    }),
    searchSymbols: async (q) => [
      {
        symbol: 'AAPL',
        full_name: 'demo|AAPL',
        description: `Apple (${q})`,
        exchange: 'demo',
        ticker: 'demo|AAPL',
        type: 'stock',
        assetClass: 'equity',
      },
    ],
    resolveSymbol: async (nativeSymbol) => ({
      name: nativeSymbol,
      ticker: `demo|${nativeSymbol}`,
      full_name: `demo|${nativeSymbol}`,
      description: 'Apple Inc.',
      type: 'stock',
      exchange: 'demo',
      listed_exchange: 'demo',
      timezone: 'America/New_York',
      session: '0930-1600',
      minmov: 1,
      pricescale: 100,
      has_intraday: true,
      has_daily: true,
      has_weekly_and_monthly: false,
      supported_resolutions: ['1', '60', '1D'],
      data_status: 'streaming',
      sourceId: 'demo',
      nativeSymbol,
      assetClass: 'equity',
      barCapability: 'realtime',
      sourceKind: 'custom',
    }),
    getBars: async (_info, _res, period) => {
      if (period.to < 1_700_000_000) {
        return { bars: [], noData: true, nextTime: 1_699_000_000 }
      }
      return {
        bars: [
          { time: 1_704_067_200_000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
          { time: 1_704_153_600_000, open: 11, high: 13, low: 10, close: 12, volume: 200 },
        ],
        noData: false,
      }
    },
    getQuotes: async (symbols) => symbols.map((n) => ({ s: 'ok', n, v: { lp: 185.2 } })),
    getOptionChain: async (underlyingSymbol, opts) => ({
      sourceId: 'demo',
      underlyingSymbol,
      underlyingPrice: 200,
      currency: 'USD',
      expirations: ['2026-12-18', '2027-01-15'],
      selectedExpiration: opts?.expiration ?? '2026-12-18',
      contracts: [
        {
          contractSymbol: 'AAPL261218C00200000',
          underlyingSymbol,
          expiration: opts?.expiration ?? '2026-12-18',
          strike: 200,
          optionType: 'call',
          contractSize: 100,
          bid: 5.1,
          ask: 5.3,
          mark: 5.2,
          impliedVolatility: 0.32,
        },
      ],
      asOf: '2026-12-09T00:00:00Z',
    }),
    scan: async (req) => {
      if (req.preset === 'upstream_boom') {
        throw new Error('Upstream screener timeout')
      }
      return {
        sourceId: 'demo',
        preset: req.preset ?? 'active',
        asOf: '2026-12-25T00:00:00Z',
        totalCount: 2,
        rows: [
          {
            barId: '',
            sourceId: '',
            symbol: 'NVDA',
            nativeSymbol: 'NVDA',
            name: 'NVIDIA Corp.',
            assetClass: 'equity',
            exchange: 'NasdaqGS',
            price: 142.5,
            change: 11.2,
            changePct: 8.53,
            volume: 210_000_000,
            dollarVolume: 29_925_000_000,
            relativeVolume: 2.15,
            marketCap: 3_480_000_000_000,
          },
          {
            barId: '',
            sourceId: '',
            symbol: 'AAPL',
            nativeSymbol: 'AAPL',
            name: 'Apple Inc.',
            assetClass: 'equity',
            exchange: 'NasdaqGS',
            price: 255.1,
            change: 3.4,
            changePct: 1.35,
            volume: 44_000_000,
            dollarVolume: 11_224_400_000,
            relativeVolume: 1.05,
            marketCap: 3_850_000_000_000,
          },
        ],
      }
    },
  }
  registry.register(feed)
  return createDatafeedRoutes({ datafeedRegistry: registry })
}

describe('TradingView UDF /api/datafeed routes', () => {
  it('GET /config and GET /time return standard TradingView UDF payloads', async () => {
    const app = makeTestApp()
    const cfgRes = await app.request('/config')
    expect(cfgRes.status).toBe(200)
    expect(await cfgRes.json()).toMatchObject({
      supported_resolutions: ['1', '60', '1D'],
      supports_search: true,
      supports_time: true,
      supports_quotes: true,
    })

    const timeRes = await app.request('/time')
    expect(timeRes.status).toBe(200)
    expect(Number(await timeRes.text())).toBeGreaterThan(1_700_000_000)
  })

  it('GET /sources lists active registered feeds with capabilities', async () => {
    const app = makeTestApp()
    const res = await app.request('/sources')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      count: 1,
      sources: [expect.objectContaining({ id: 'demo', kind: 'custom', supports_quotes: true })],
    })
  })

  it('GET /search and GET /symbols return UDF symbol search & SymbolInfo', async () => {
    const app = makeTestApp()
    const searchRes = await app.request('/search?query=AAPL&exchange=demo')
    expect(searchRes.status).toBe(200)
    expect(await searchRes.json()).toEqual([
      expect.objectContaining({ symbol: 'AAPL', full_name: 'demo|AAPL', exchange: 'demo' }),
    ])

    const symRes = await app.request('/symbols?symbol=demo%7CAAPL')
    expect(symRes.status).toBe(200)
    expect(await symRes.json()).toMatchObject({
      name: 'AAPL',
      ticker: 'demo|AAPL',
      session: '0930-1600',
      pricescale: 100,
    })

    const missing = await app.request('/symbols')
    expect(missing.status).toBe(400)
  })

  it('GET /history encodes columnar UDF ok / no_data and validates params', async () => {
    const app = makeTestApp()
    const okRes = await app.request('/history?symbol=demo%7CAAPL&resolution=1D&from=1704000000&to=1704200000')
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toEqual({
      s: 'ok',
      t: [1_704_067_200, 1_704_153_600],
      o: [10, 11],
      h: [12, 13],
      l: [9, 10],
      c: [11, 12],
      v: [100, 200],
    })

    const noDataRes = await app.request('/history?symbol=demo%7CAAPL&resolution=1D&from=1600000000&to=1690000000')
    expect(noDataRes.status).toBe(200)
    expect(await noDataRes.json()).toEqual({ s: 'no_data', nextTime: 1_699_000_000 })

    const badRes = await app.request('/history?symbol=demo%7CAAPL&resolution=2h&from=1704000000&to=1704200000')
    expect(badRes.status).toBe(400)
    expect(await badRes.json()).toMatchObject({ s: 'error' })
  })

  it('GET /quotes returns UDF quote envelope', async () => {
    const app = makeTestApp()
    const res = await app.request('/quotes?symbols=demo%7CAAPL')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      s: 'ok',
      d: [{ s: 'ok', n: 'demo|AAPL', v: { lp: 185.2 } }],
    })
  })

  it('GET /scan returns federated scanner rows with barId and validates query parameters', async () => {
    const app = makeTestApp()
    const okRes = await app.request('/scan?preset=gainers&sortBy=change_pct&sortOrder=asc&limit=1')
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toMatchObject({
      ok: true,
      sourceId: 'demo',
      preset: 'gainers',
      totalCount: 2,
      rows: [
        expect.objectContaining({
          barId: 'demo|AAPL',
          sourceId: 'demo',
          symbol: 'AAPL',
          nativeSymbol: 'AAPL',
          changePct: 1.35,
        }),
      ],
    })

    const badSortRes = await app.request('/scan?sortBy=not_a_column')
    expect(badSortRes.status).toBe(400)
    expect(await badSortRes.json()).toMatchObject({ ok: false })

    const badOrderRes = await app.request('/scan?sortOrder=sideways')
    expect(badOrderRes.status).toBe(400)
    expect(await badOrderRes.json()).toMatchObject({ ok: false })

    const badAssetRes = await app.request('/scan?assetClass=realestate')
    expect(badAssetRes.status).toBe(400)
    expect(await badAssetRes.json()).toMatchObject({ ok: false })

    const badLimitRes = await app.request('/scan?limit=0')
    expect(badLimitRes.status).toBe(400)
    expect(await badLimitRes.json()).toMatchObject({ ok: false })

    const missingFeedRes = await app.request('/scan?sourceId=nonexistent')
    expect(missingFeedRes.status).toBe(404)
    expect(await missingFeedRes.json()).toMatchObject({ ok: false })

    const upstreamErrRes = await app.request('/scan?preset=upstream_boom')
    expect(upstreamErrRes.status).toBe(502)
    expect(await upstreamErrRes.json()).toMatchObject({ ok: false, error: 'Upstream screener timeout' })
  })

  it('GET /options returns federated OptionChainSnapshot with barId populated', async () => {
    const app = makeTestApp()
    const res = await app.request('/options?symbol=AAPL&expiration=2027-01-15')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      chain: {
        sourceId: 'demo',
        underlyingSymbol: 'AAPL',
        underlyingPrice: 200,
        selectedExpiration: '2027-01-15',
        contracts: [
          expect.objectContaining({
            contractSymbol: 'AAPL261218C00200000',
            barId: 'demo|AAPL261218C00200000',
            strike: 200,
            optionType: 'call',
          }),
        ],
      },
    })
  })

  it('supports custom script verify, register, bind, resolve, and live UDF history', async () => {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { createScriptDatafeedManager } = await import('../../domain/market-data/datafeed/index.js')

    const dir = await mkdtemp(join(tmpdir(), 'oa-df-route-'))
    try {
      await writeFile(join(dir, 'live.ts'), `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getBars') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      bars: [
        { time: 1704067200000, open: 20, high: 22, low: 19, close: 21, volume: 500 },
      ],
      noData: false,
    },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`, 'utf8')

      const registry = createDatafeedRegistry()
      const manager = createScriptDatafeedManager({
        filePath: join(dir, 'datafeeds.json'),
        datafeedRegistry: registry,
        resolveWorkspace: (id) => id === 'ws-1' ? { id: 'ws-1', dir, tag: 'Main WS' } : null,
      })
      const app = createDatafeedRoutes({ datafeedRegistry: registry, scriptDatafeedManager: manager })

      const verifyRes = await app.request('/custom/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: 'ws-1', entry: 'live.ts', symbol: 'TEST' }),
      })
      expect(verifyRes.status).toBe(200)
      expect(await verifyRes.json()).toMatchObject({ ok: true })

      const regRes = await app.request('/custom/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'live-ts', workspaceId: 'ws-1', entry: 'live.ts' }),
      })
      expect(regRes.status).toBe(200)

      const bindRes = await app.request('/bindings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetClass: 'equity', symbol: 'TEST', sourceId: 'live-ts' }),
      })
      expect(bindRes.status).toBe(200)

      const resolvedRes = await app.request('/bindings/resolve?assetClass=equity&symbol=TEST')
      expect(resolvedRes.status).toBe(200)
      expect(await resolvedRes.json()).toMatchObject({
        binding: {
          barId: 'live-ts|TEST',
          workspaceTag: 'Main WS',
        },
      })

      const histRes = await app.request('/history?symbol=live-ts%7CTEST&resolution=1D&from=1704000000&to=1704200000')
      expect(histRes.status).toBe(200)
      expect(await histRes.json()).toEqual({
        s: 'ok',
        t: [1_704_067_200],
        o: [20],
        h: [22],
        l: [19],
        c: [21],
        v: [500],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('supports unified /catalog, /sources/:id/toggle, /fork, /restore, and /verify routes', async () => {
    const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { createScriptDatafeedManager } = await import('../../domain/market-data/datafeed/index.js')

    const dir = await mkdtemp(join(tmpdir(), 'oa-df-catalog-'))
    const wsDir = join(dir, 'ws')
    const builtinDir = join(dir, 'builtin')
    try {
      await mkdir(wsDir, { recursive: true })
      await mkdir(builtinDir, { recursive: true })
      const script = `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getBars') {
  console.log(JSON.stringify({
    ok: true,
    data: { bars: [{ time: 1704067200000, open: 10, high: 12, low: 9, close: 11, volume: 100 }], noData: false },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`
      await writeFile(join(builtinDir, 'yfinance.ts'), script, 'utf8')
      await writeFile(join(builtinDir, 'eastmoney.ts'), script, 'utf8')

      const registry = createDatafeedRegistry()
      const manager = createScriptDatafeedManager({
        filePath: join(dir, 'datafeeds.json'),
        builtinDir,
        datafeedRegistry: registry,
        resolveWorkspace: (id) => id === 'ws-1' ? { id: 'ws-1', dir: wsDir, tag: 'CN Desk' } : null,
      })
      await manager.reload()
      const app = createDatafeedRoutes({ datafeedRegistry: registry, scriptDatafeedManager: manager })

      // Toggle eastmoney ON
      const toggleRes = await app.request('/sources/eastmoney/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      })
      expect(toggleRes.status).toBe(200)
      expect(await toggleRes.json()).toMatchObject({ ok: true, id: 'eastmoney', enabled: true })

      // Verify official eastmoney directly via /sources/:id/verify
      const verifyRes = await app.request('/sources/eastmoney/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: '1.600519' }),
      })
      expect(verifyRes.status).toBe(200)
      expect(await verifyRes.json()).toMatchObject({ ok: true })

      // Fork eastmoney into ws-1
      const forkRes = await app.request('/sources/eastmoney/fork', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: 'ws-1' }),
      })
      expect(forkRes.status).toBe(200)
      expect(await forkRes.json()).toMatchObject({ ok: true, entry: 'datafeeds/eastmoney.ts' })

      // Catalog shows overridden official eastmoney with healthy status
      const catalogRes = await app.request('/catalog')
      expect(catalogRes.status).toBe(200)
      const catalog = await catalogRes.json() as { sources: Array<Record<string, unknown>> }
      expect(catalog.sources.find((s) => s['id'] === 'eastmoney')).toMatchObject({
        origin: 'builtin',
        overridden: true,
        workspaceId: 'ws-1',
        workspaceTag: 'CN Desk',
      })

      // Restore official eastmoney
      const restoreRes = await app.request('/sources/eastmoney/restore', { method: 'POST' })
      expect(restoreRes.status).toBe(200)
      expect(await restoreRes.json()).toMatchObject({ ok: true, restored: true, hadOverride: true })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
