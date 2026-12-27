import { describe, it, expect } from 'vitest'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createDatafeedRegistry } from './registry.js'
import { runDatafeedScript, ScriptExecError } from './script-runner.js'
import { verifyDatafeedScript } from './script-verifier.js'
import type { Datafeed, QuoteData } from './types.js'

const BUILTIN_DIR = resolve(process.cwd(), 'default', 'datafeeds')

describe('shipped official datafeed scripts (default/datafeeds/*.ts)', () => {
  it.each([
    {
      entry: 'yfinance.ts',
      expectedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
      supportsOptions: true,
      supportsQuotes: true,
      supportsScanner: true,
      scannerPresets: [
        'active',
        'gainers',
        'losers',
        'growth_tech',
        'small_caps',
        'undervalued_growth',
        'undervalued_large',
        'crypto_top',
      ],
    },
    {
      entry: 'deribit.ts',
      expectedResolutions: ['1', '5', '15', '30', '60', '240', '1D'],
      supportsOptions: true,
      supportsQuotes: false,
    },
    {
      entry: 'eastmoney.ts',
      expectedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
      supportsOptions: false,
      supportsQuotes: true,
      supportsScanner: true,
      scannerPresets: ['gainers', 'losers', 'active'],
    },
    {
      entry: 'twse.ts',
      expectedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'],
      supportsOptions: false,
      supportsQuotes: false,
    },
    {
      entry: 'fmp.ts',
      expectedResolutions: ['1', '5', '15', '30', '60', '240', '1D'],
      supportsOptions: false,
      supportsQuotes: false,
    },
  ])(
    '$entry implements getConfig over Stdio JSON v1',
    async ({ entry, expectedResolutions, supportsOptions, supportsQuotes, supportsScanner, scannerPresets }) => {
      const res = await runDatafeedScript({
        workspaceDir: BUILTIN_DIR,
        entry,
        method: 'getConfig',
      })
      expect(res.data).toMatchObject({
        supported_resolutions: expectedResolutions,
        supports_search: true,
        supports_quotes: supportsQuotes,
        ...(supportsOptions ? { supports_options: true } : {}),
        ...(supportsScanner ? { supports_scanner: true, scanner_presets: scannerPresets } : {}),
      })
    },
  )

  it('yfinance.ts resolves equities, indices, crypto, currency, and commodities accurately', async () => {
    const eq = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'yfinance.ts',
      method: 'resolveSymbol',
      params: { symbol: '^GSPC', assetClass: 'equity' },
    })
    expect(eq.data).toMatchObject({
      name: '^GSPC',
      type: 'index',
      timezone: 'America/New_York',
      session: '0930-1600',
    })

    const crypto = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'yfinance.ts',
      method: 'resolveSymbol',
      params: { symbol: 'BTC', assetClass: 'crypto' },
    })
    expect(crypto.data).toMatchObject({
      type: 'crypto',
      timezone: 'Etc/UTC',
      session: '24x7',
      pricescale: 10000,
    })

    const commodity = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'yfinance.ts',
      method: 'resolveSymbol',
      params: { symbol: 'gold', assetClass: 'commodity' },
    })
    expect(commodity.data).toMatchObject({
      type: 'commodity',
      supported_resolutions: ['1D'],
      has_intraday: false,
    })

    const option = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'yfinance.ts',
      method: 'resolveSymbol',
      params: { symbol: 'AAPL261218C00250000' },
    })
    expect(option.data).toMatchObject({
      name: 'AAPL261218C00250000',
      type: 'option',
    })

    const deribitOpt = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'deribit.ts',
      method: 'resolveSymbol',
      params: { symbol: 'BTC-18DEC26-100000-C' },
    })
    expect(deribitOpt.data).toMatchObject({
      name: 'BTC-18DEC26-100000-C',
      type: 'option',
      timezone: 'Etc/UTC',
      session: '24x7',
    })
  })

  it('eastmoney.ts and twse.ts return Asia/Shanghai and Asia/Taipei sessions', async () => {
    const em = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'eastmoney.ts',
      method: 'resolveSymbol',
      params: { symbol: '1.600519', assetClass: 'equity' },
    })
    expect(em.data).toMatchObject({
      name: '1.600519',
      timezone: 'Asia/Shanghai',
      session: '0930-1130,1300-1500',
    })

    const tw = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'twse.ts',
      method: 'resolveSymbol',
      params: { symbol: '2330.TW', assetClass: 'equity' },
    })
    expect(tw.data).toMatchObject({
      name: '2330.TW',
      timezone: 'Asia/Taipei',
      session: '0900-1330',
    })
  })

  it('rejects unsupported resolutions with structured error envelopes', async () => {
    await expect(
      runDatafeedScript({
        workspaceDir: BUILTIN_DIR,
        entry: 'yfinance.ts',
        method: 'getBars',
        params: { symbol: 'AAPL', resolution: '240', from: 1700000000, to: 1700100000 },
      }),
    ).rejects.toThrow(/does not support resolution "240"/i)

    await expect(
      runDatafeedScript({
        workspaceDir: BUILTIN_DIR,
        entry: 'eastmoney.ts',
        method: 'getBars',
        params: { symbol: '1.600519', resolution: '240', from: 1700000000, to: 1700100000 },
      }),
    ).rejects.toThrow(/does not support resolution "240"/i)

    await expect(
      runDatafeedScript({
        workspaceDir: BUILTIN_DIR,
        entry: 'twse.ts',
        method: 'getBars',
        params: { symbol: '2330.TW', resolution: '240', from: 1700000000, to: 1700100000 },
      }),
    ).rejects.toThrow(/does not support resolution "240"/i)
  })

  it('fmp.ts guards missing OPENALICE_FMP_API_KEY and returns [] for empty search', async () => {
    const emptySearch = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry: 'fmp.ts',
      method: 'searchSymbols',
      params: { query: '' },
    })
    expect(emptySearch.data).toEqual([])

    await expect(
      runDatafeedScript({
        workspaceDir: BUILTIN_DIR,
        entry: 'fmp.ts',
        method: 'getBars',
        params: { symbol: 'AAPL', resolution: '1D', from: 1700000000, to: 1700100000 },
      }),
    ).rejects.toThrow(/FMP API key is not configured/i)
  })

  it('reports unsupported: true for unimplemented optional methods (getDepth)', async () => {
    try {
      await runDatafeedScript({
        workspaceDir: BUILTIN_DIR,
        entry: 'eastmoney.ts',
        method: 'getDepth',
        params: { symbol: '1.600519' },
      })
      expect.unreachable('should have thrown unsupported error')
    } catch (err) {
      expect(err).toBeInstanceOf(ScriptExecError)
      expect((err as ScriptExecError).unsupported).toBe(true)
    }
  })

  it('verifyDatafeedScript automatically verifies scan when getConfig advertises supports_scanner: true', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oa-verify-scan-'))
    try {
      await writeFile(
        join(dir, 'scanner.ts'),
        `
import { readFileSync } from 'node:fs'
const req = JSON.parse(readFileSync(0, 'utf8'))
if (req.method === 'getConfig') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      supported_resolutions: ['1D'],
      supports_search: true,
      supports_scanner: true,
      scanner_presets: ['gainers'],
    },
  }))
} else if (req.method === 'getBars') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      bars: [{ time: 1704067200000, open: 100, high: 105, low: 99, close: 104, volume: 1000 }],
      noData: false,
    },
  }))
} else if (req.method === 'scan') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      preset: req.params?.preset ?? 'gainers',
      asOf: '2026-12-25T00:00:00.000Z',
      rows: [
        {
          symbol: 'NVDA',
          nativeSymbol: 'NVDA',
          name: 'NVIDIA Corp.',
          assetClass: 'equity',
          price: 142.5,
          change: 10.2,
          changePct: 7.71,
          volume: 150000000,
          dollarVolume: 21375000000,
          relativeVolume: 1.85,
        },
      ],
    },
  }))
} else {
  console.log(JSON.stringify({ ok: false, error: 'unsupported', unsupported: true }))
}
`,
        'utf8',
      )

      const report = await verifyDatafeedScript({
        workspaceDir: dir,
        entry: 'scanner.ts',
        symbol: 'NVDA',
      })
      expect(report.passed).toBe(true)
      expect(report.checks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'scan', status: 'pass' }),
        ]),
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('eastmoney.ts getQuotes accepts all A-share symbol formats and preserves exact requested symbol strings through registry.getQuotes', async () => {
    const requestedSecids: string[] = []
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      requestedSecids.push(url.searchParams.get('secids') ?? '')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          data: {
            diff: [
              {
                f2: 128.5,
                f3: 2.15,
                f4: 2.7,
                f5: 185000,
                f6: 2377250000,
                f8: 0.48,
                f10: 1.12,
                f12: '000858',
                f13: 0,
                f14: '五 粮 液',
                f15: 129.2,
                f16: 126.1,
                f17: 126.5,
                f18: 125.8,
                f20: 498000000000,
              },
              {
                f2: 1531.49,
                f3: 1.05,
                f4: 15.9,
                f5: 32000,
                f6: 4900768000,
                f8: 0.25,
                f10: 0.95,
                f12: '600519',
                f13: 1,
                f14: '贵州茅台',
                f15: 1540.0,
                f16: 1518.0,
                f17: 1520.0,
                f18: 1515.59,
                f20: 1923000000000,
              },
              {
                f2: 18.62,
                f3: -0.85,
                f4: -0.16,
                f5: 45000,
                f6: 83790000,
                f8: 1.72,
                f10: 1.3,
                f12: '430047',
                f13: 0,
                f14: '诺思兰德',
                f15: 19.0,
                f16: 18.4,
                f17: 18.8,
                f18: 18.78,
                f20: 4800000000,
              },
            ],
          },
        }),
      )
    })

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const mockUlistUrl = `http://127.0.0.1:${port}/api/qt/ulist.np/get`

    try {
      const inputFormats = [
        '000858.SZ',
        '600519.SH',
        '600519.SS',
        '430047.BJ',
        '0.000858',
        '1.600519',
        '000858',
        '600519',
      ]

      const direct = await runDatafeedScript({
        workspaceDir: BUILTIN_DIR,
        entry: 'eastmoney.ts',
        method: 'getQuotes',
        params: { symbols: inputFormats },
        extraEnv: { OPENALICE_EASTMONEY_ULIST_URL: mockUlistUrl },
      })
      const directQuotes = direct.data as QuoteData[]
      expect(directQuotes).toHaveLength(inputFormats.length)
      expect(directQuotes.map((q) => q.n)).toEqual(inputFormats)
      for (const q of directQuotes) {
        expect(q.s).toBe('ok')
      }
      expect(directQuotes[0]!.v).toMatchObject({
        lp: 128.5,
        chp: 2.15,
        short_name: '000858.SZ',
        description: '五粮液',
        exchange: 'SZSE',
      })
      expect(directQuotes[1]!.v).toMatchObject({
        lp: 1531.49,
        short_name: '600519.SH',
        description: '贵州茅台',
        exchange: 'SSE',
      })
      expect(directQuotes[3]!.v).toMatchObject({
        lp: 18.62,
        short_name: '430047.BJ',
        description: '诺思兰德',
        exchange: 'BSE',
      })
      expect(requestedSecids[0]).toBe('0.000858,1.600519,0.430047')

      // Verify end-to-end round-trip through DatafeedRegistry.getQuotes
      const registry = createDatafeedRegistry()
      const eastmoneyFeed: Datafeed = {
        id: 'eastmoney',
        kind: 'custom',
        displayName: 'Eastmoney',
        getConfig: async () => ({
          supported_resolutions: ['1D'],
          supports_search: true,
          supports_quotes: true,
        }),
        searchSymbols: async () => [],
        resolveSymbol: async (sym) => ({
          name: sym,
          full_name: `eastmoney|${sym}`,
          ticker: `eastmoney|${sym}`,
          description: sym,
          type: 'stock',
          session: '0930-1500',
          timezone: 'Asia/Shanghai',
          exchange: 'eastmoney',
          listed_exchange: 'eastmoney',
          minmov: 1,
          pricescale: 100,
          has_intraday: true,
          has_daily: true,
          has_weekly_and_monthly: true,
          supported_resolutions: ['1D'],
          sourceId: 'eastmoney',
          nativeSymbol: sym,
          sourceKind: 'custom',
        }),
        getBars: async () => ({ bars: [], noData: true }),
        getQuotes: async (symbols) => {
          const r = await runDatafeedScript({
            workspaceDir: BUILTIN_DIR,
            entry: 'eastmoney.ts',
            method: 'getQuotes',
            params: { symbols },
            extraEnv: { OPENALICE_EASTMONEY_ULIST_URL: mockUlistUrl },
          })
          return r.data as QuoteData[]
        },
      }
      registry.register(eastmoneyFeed)

      const roundTrip1 = await registry.getQuotes(['eastmoney|000858.SZ', 'eastmoney|600519.SH'])
      expect(roundTrip1.map((q) => ({ s: q.s, n: q.n, lp: q.v.lp }))).toEqual([
        { s: 'ok', n: 'eastmoney|000858.SZ', lp: 128.5 },
        { s: 'ok', n: 'eastmoney|600519.SH', lp: 1531.49 },
      ])

      const roundTrip2 = await registry.getQuotes(['eastmoney|0.000858'])
      expect(roundTrip2.map((q) => ({ s: q.s, n: q.n, lp: q.v.lp }))).toEqual([
        { s: 'ok', n: 'eastmoney|0.000858', lp: 128.5 },
      ])
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    }
  })
})
