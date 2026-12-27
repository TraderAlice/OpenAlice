// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const marketMocks = vi.hoisted(() => ({
  metrics: vi.fn(),
  ratios: vi.fn(),
}))

vi.mock('../../api/market', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/market')>()
  return {
    ...actual,
    marketApi: {
      ...actual.marketApi,
      equity: {
        ...actual.marketApi.equity,
        metrics: marketMocks.metrics,
        ratios: marketMocks.ratios,
      },
    },
  }
})

import { KeyMetricsPanel } from './KeyMetricsPanel'

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(cleanup)

describe('KeyMetricsPanel resilience', () => {
  it('renders yfinance key metrics cleanly when /api/market/equity/ratios fails with 502', async () => {
    marketMocks.metrics.mockResolvedValue({
      provider: 'yfinance',
      results: [
        {
          symbol: 'NVDA',
          price_to_earnings: 52.4,
          peg_ratio_ttm: 1.38,
          price_to_book: 44.1,
          ev_to_ebitda: 41.2,
          return_on_equity: 1.154,
          gross_profit_margin: 0.752,
          market_cap: 3_480_000_000_000,
          enterprise_value: 3_450_000_000_000,
        },
      ],
    })
    marketMocks.ratios.mockRejectedValue(new Error('HTTP 502: No fetcher for ratios on yfinance'))

    render(<KeyMetricsPanel symbol="NVDA" />)

    await waitFor(() => {
      expect(screen.getByText('52.40')).toBeTruthy()
    })
    expect(screen.getByText('1.38')).toBeTruthy()
    expect(screen.getByText('75.20%')).toBeTruthy()
    expect(screen.getByText('3.48T')).toBeTruthy()
    expect(screen.queryByText(/502/)).toBeNull()
  })

  it('renders yfinance key metrics cleanly when /api/market/equity/ratios returns empty results', async () => {
    marketMocks.metrics.mockResolvedValue({
      provider: 'yfinance',
      results: [
        {
          symbol: 'AAPL',
          price_to_earnings: 34.15,
          peg_ratio: 2.1,
          market_cap: 3_620_000_000_000,
        },
      ],
    })
    marketMocks.ratios.mockResolvedValue({
      provider: 'yfinance',
      results: [],
    })

    render(<KeyMetricsPanel symbol="AAPL" />)

    await waitFor(() => {
      expect(screen.getByText('34.15')).toBeTruthy()
    })
    expect(screen.getByText('2.10')).toBeTruthy()
    expect(screen.getByText('3.62T')).toBeTruthy()
    expect(screen.queryByText('No data')).toBeNull()
  })

  it('preserves non-null values from ratios when metrics contains null placeholder keys', async () => {
    marketMocks.metrics.mockResolvedValue({
      provider: 'fmp',
      results: [
        {
          symbol: 'AAPL',
          price_to_earnings: null,
          marketCap: 3_500_000_000_000,
        },
      ],
    })
    marketMocks.ratios.mockResolvedValue({
      provider: 'fmp',
      results: [
        {
          symbol: 'AAPL',
          price_to_earnings: 37.45,
          priceToEarningsGrowthRatioTTM: 1.29,
        },
      ],
    })

    render(<KeyMetricsPanel symbol="AAPL" />)

    await waitFor(() => {
      expect(screen.getByText('37.45')).toBeTruthy()
    })
    expect(screen.getByText('1.29')).toBeTruthy()
    expect(screen.getByText('3.50T')).toBeTruthy()
  })
})
