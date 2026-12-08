import { describe, expect, it, vi } from 'vitest'
import type {
  CommodityClientLike,
  CryptoClientLike,
  CurrencyClientLike,
  EquityClientLike,
} from '../../client/types.js'
import { createVendorDatafeed, type VendorDatafeedDeps } from './vendor-datafeed.js'

function makeVendorDeps(): VendorDatafeedDeps {
  return {
    marketSearch: {
      symbolIndex: { search: () => [{ symbol: 'AAPL', name: 'Apple Inc.' }] },
      equityVendors: ['yfinance', 'eastmoney'],
      equityClient: { search: async () => [] },
      cryptoClient: { search: async () => [] },
      currencyClient: { search: async () => [] },
      commodityCatalog: { search: () => [] },
    } as never,
    equityClient: {
      getHistorical: vi.fn(async () => [
        { date: '2025-01-02', open: 100, high: 105, low: 99, close: 104, volume: 1000 },
        { date: '2025-01-03', open: 104, high: 108, low: 103, close: 107, volume: 1200 },
      ]),
    } as unknown as EquityClientLike,
    cryptoClient: { getHistorical: vi.fn(async () => []) } as unknown as CryptoClientLike,
    currencyClient: { getHistorical: vi.fn(async () => []) } as unknown as CurrencyClientLike,
    commodityClient: { getSpotPrices: vi.fn(async () => []) } as unknown as CommodityClientLike,
    vendorProviders: { equity: 'yfinance', crypto: 'yfinance', currency: 'yfinance', commodity: 'yfinance' },
  }
}

describe('VendorDatafeed adapter', () => {
  it('declares vendor-specific session, timezone, and supported_resolutions in resolveSymbol', async () => {
    const deps = makeVendorDeps()
    const eastmoney = createVendorDatafeed('eastmoney', deps)
    const fmp = createVendorDatafeed('fmp', deps)

    const emSymbol = await eastmoney.resolveSymbol('1.600519', { assetClass: 'equity' })
    expect(emSymbol).toMatchObject({
      sourceId: 'eastmoney',
      nativeSymbol: '1.600519',
      timezone: 'Asia/Shanghai',
      session: '0930-1130,1300-1500',
      has_daily: true,
      has_weekly_and_monthly: true,
    })
    expect(emSymbol.supported_resolutions).not.toContain('240')

    const fmpSymbol = await fmp.resolveSymbol('AAPL', { assetClass: 'equity' })
    expect(fmpSymbol.supported_resolutions).toContain('240')
    expect(fmpSymbol.supported_resolutions).not.toContain('1W')
  })

  it('enforces vendor resolution limits inside getBars (yfinance 4h, fmp 1W, commodity intraday)', async () => {
    const deps = makeVendorDeps()
    const yf = createVendorDatafeed('yfinance', deps)
    const fmp = createVendorDatafeed('fmp', deps)

    const yfEq = await yf.resolveSymbol('AAPL', { assetClass: 'equity' })
    await expect(yf.getBars(yfEq, '240', { from: 1_735_689_600, to: 1_736_000_000 }))
      .rejects.toThrow(/does not supply 4h/)

    const fmpEq = await fmp.resolveSymbol('AAPL', { assetClass: 'equity' })
    await expect(fmp.getBars(fmpEq, '1W', { from: 1_735_689_600, to: 1_736_000_000 }))
      .rejects.toThrow(/does not supply 1w/)

    const commodity = await yf.resolveSymbol('gold', { assetClass: 'commodity' })
    expect(commodity.supported_resolutions).toEqual(['1D'])
    await expect(yf.getBars(commodity, '60', { from: 1_735_689_600, to: 1_736_000_000 }))
      .rejects.toThrow(/only 1d/)
  })

  it('returns sorted DatafeedBar rows with unix-ms timestamps and quality audit', async () => {
    const deps = makeVendorDeps()
    const yf = createVendorDatafeed('yfinance', deps)
    const info = await yf.resolveSymbol('AAPL', { assetClass: 'equity' })
    const res = await yf.getBars(info, '1D', {
      from: Math.floor(Date.parse('2025-01-01T00:00:00Z') / 1000),
      to: Math.floor(Date.parse('2025-01-05T00:00:00Z') / 1000),
    })

    expect(res.noData).toBe(false)
    expect(res.bars).toEqual([
      { time: Date.parse('2025-01-02T00:00:00.000Z'), date: '2025-01-02', open: 100, high: 105, low: 99, close: 104, volume: 1000 },
      { time: Date.parse('2025-01-03T00:00:00.000Z'), date: '2025-01-03', open: 104, high: 108, low: 103, close: 107, volume: 1200 },
    ])
    expect(res.quality).toMatchObject({ inspectedRows: 2, excludedRows: 0 })
  })
})
