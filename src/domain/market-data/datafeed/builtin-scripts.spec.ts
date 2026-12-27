import { describe, it, expect } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runDatafeedScript, ScriptExecError } from './script-runner.js'
import { verifyDatafeedScript } from './script-verifier.js'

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
})
