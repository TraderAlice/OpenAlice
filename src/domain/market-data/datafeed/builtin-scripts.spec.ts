import { describe, it, expect } from 'vitest'
import { resolve } from 'node:path'
import { runDatafeedScript, ScriptExecError } from './script-runner.js'

const BUILTIN_DIR = resolve(process.cwd(), 'default', 'datafeeds')

describe('shipped official datafeed scripts (default/datafeeds/*.ts)', () => {
  it.each([
    { entry: 'yfinance.ts', expectedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'], supportsOptions: true },
    { entry: 'deribit.ts', expectedResolutions: ['1', '5', '15', '30', '60', '240', '1D'], supportsOptions: true },
    { entry: 'eastmoney.ts', expectedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'], supportsOptions: false },
    { entry: 'twse.ts', expectedResolutions: ['1', '5', '15', '30', '60', '1D', '1W'], supportsOptions: false },
    { entry: 'fmp.ts', expectedResolutions: ['1', '5', '15', '30', '60', '240', '1D'], supportsOptions: false },
  ])('$entry implements getConfig over Stdio JSON v1', async ({ entry, expectedResolutions, supportsOptions }) => {
    const res = await runDatafeedScript({
      workspaceDir: BUILTIN_DIR,
      entry,
      method: 'getConfig',
    })
    expect(res.data).toMatchObject({
      supported_resolutions: expectedResolutions,
      supports_search: true,
      ...(supportsOptions ? { supports_options: true } : {}),
    })
  })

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
})
