import { describe, expect, it, vi } from 'vitest'
import type { EngineContext } from '../../core/types.js'
import { createMarketRoutes } from './market.js'

function makeMarketContext(overrides: {
  provider?: string
  equityClient?: Record<string, unknown>
} = {}): EngineContext {
  return {
    config: {
      marketData: {
        hub: { enabled: false, baseUrl: '' },
        providers: {
          equity: overrides.provider ?? 'yfinance',
        },
      },
    },
    equityClient: {
      getProfile: vi.fn().mockResolvedValue([{ symbol: 'NVDA', name: 'NVIDIA Corp.' }]),
      getKeyMetrics: vi.fn().mockResolvedValue([{ symbol: 'NVDA', pe_ratio: 48.2 }]),
      getFinancialRatios: vi.fn().mockResolvedValue([]),
      getBalanceSheet: vi.fn().mockResolvedValue([]),
      getIncomeStatement: vi.fn().mockResolvedValue([]),
      getCashFlow: vi.fn().mockResolvedValue([]),
      ...overrides.equityClient,
    },
    marketSearch: {},
  } as unknown as EngineContext
}

describe('createMarketRoutes /equity/:endpoint', () => {
  it('returns 200 with { results: [], provider, unsupported: true } when the active provider does not implement ratios', async () => {
    const ctx = makeMarketContext({
      provider: 'yfinance',
      equityClient: {
        getFinancialRatios: vi
          .fn()
          .mockRejectedValue(
            new Error("Fetcher not found for model 'FinancialRatios' in provider 'yfinance'."),
          ),
      },
    })
    const app = createMarketRoutes(ctx)

    const res = await app.request('/equity/ratios?symbol=NVDA')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      results: [],
      provider: 'yfinance',
      unsupported: true,
    })
  })

  it('returns 200 with unsupported: true when an endpoint lacks an optional provider credential or provider binding', async () => {
    const missingCredCtx = makeMarketContext({
      provider: 'fmp',
      equityClient: {
        getFinancialRatios: vi
          .fn()
          .mockRejectedValue(
            new Error("Missing credential 'fmp_api_key'. Check https://financialmodelingprep.com to get it."),
          ),
      },
    })
    const app1 = createMarketRoutes(missingCredCtx)
    const res1 = await app1.request('/equity/ratios?symbol=NVDA')
    expect(res1.status).toBe(200)
    expect(await res1.json()).toEqual({
      results: [],
      provider: 'fmp',
      unsupported: true,
    })

    const noProviderCtx = makeMarketContext({
      provider: 'yfinance',
      equityClient: {
        getFinancialRatios: vi
          .fn()
          .mockRejectedValue(new Error('No provider specified for: /equity/fundamental/ratios')),
      },
    })
    const app2 = createMarketRoutes(noProviderCtx)
    const res2 = await app2.request('/equity/ratios?symbol=NVDA')
    expect(res2.status).toBe(200)
    expect(await res2.json()).toEqual({
      results: [],
      provider: 'yfinance',
      unsupported: true,
    })
  })

  it('returns 200 with results on supported equity endpoints', async () => {
    const ctx = makeMarketContext({
      provider: 'yfinance',
      equityClient: {
        getKeyMetrics: vi.fn().mockResolvedValue([{ symbol: 'NVDA', market_cap: 3_200_000_000_000 }]),
      },
    })
    const app = createMarketRoutes(ctx)

    const res = await app.request('/equity/metrics?symbol=NVDA')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      results: [{ symbol: 'NVDA', market_cap: 3_200_000_000_000 }],
      provider: 'yfinance',
    })
  })

  it('keeps 502 Bad Gateway for genuine upstream failures on supported endpoints', async () => {
    const ctx = makeMarketContext({
      provider: 'yfinance',
      equityClient: {
        getKeyMetrics: vi
          .fn()
          .mockRejectedValue(new Error('Request timed out after 15000ms: https://query2.finance.yahoo.com')),
      },
    })
    const app = createMarketRoutes(ctx)

    const res = await app.request('/equity/metrics?symbol=NVDA')
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: 'Request timed out after 15000ms: https://query2.finance.yahoo.com',
    })
  })

  it('validates unknown endpoint (404) and missing symbol (400)', async () => {
    const app = createMarketRoutes(makeMarketContext())

    const unknown = await app.request('/equity/unknown?symbol=NVDA')
    expect(unknown.status).toBe(404)

    const missingSymbol = await app.request('/equity/ratios')
    expect(missingSymbol.status).toBe(400)
  })
})
