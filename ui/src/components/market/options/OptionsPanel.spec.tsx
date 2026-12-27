// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OptionsPanel } from './OptionsPanel'
import type { OptionChainSnapshot } from '../../../api/datafeed'

const optionChainMock = vi.fn()

vi.mock('../../../api/datafeed', async () => {
  const actual = await vi.importActual<typeof import('../../../api/datafeed')>('../../../api/datafeed')
  return {
    ...actual,
    datafeedApi: {
      ...actual.datafeedApi,
      optionChain: (...args: unknown[]) => optionChainMock(...args),
    },
  }
})

vi.mock('../KlinePanel', () => ({
  KlinePanel: ({ source, displayTitle }: { source?: string; displayTitle?: string }) => (
    <div data-testid="mock-contract-kline" data-source={source}>
      kline:{displayTitle}
    </div>
  ),
}))

const SAMPLE_CHAIN: OptionChainSnapshot = {
  sourceId: 'yfinance',
  underlyingSymbol: 'AAPL',
  underlyingPrice: 200,
  currency: 'USD',
  expirations: ['2027-01-15', '2027-02-19'],
  selectedExpiration: '2027-01-15',
  asOf: '2026-12-09T12:00:00.000Z',
  contracts: [
    ...[185, 190, 195, 200, 205, 210, 215].flatMap((strike) => [
      {
        contractSymbol: `AAPL270115C00${strike}000`,
        barId: `yfinance|AAPL270115C00${strike}000`,
        underlyingSymbol: 'AAPL',
        expiration: '2027-01-15',
        strike,
        optionType: 'call' as const,
        contractSize: 100,
        currency: 'USD',
        bid: Math.max(0.5, Number((200 - strike + 6).toFixed(2))),
        ask: Math.max(0.7, Number((200 - strike + 6.4).toFixed(2))),
        last: Math.max(0.6, Number((200 - strike + 6.2).toFixed(2))),
        volume: 320,
        openInterest: 1500,
        impliedVolatility: 0.32,
        inTheMoney: strike < 200,
      },
      {
        contractSymbol: `AAPL270115P00${strike}000`,
        barId: `yfinance|AAPL270115P00${strike}000`,
        underlyingSymbol: 'AAPL',
        expiration: '2027-01-15',
        strike,
        optionType: 'put' as const,
        contractSize: 100,
        currency: 'USD',
        bid: Math.max(0.5, Number((strike - 200 + 6).toFixed(2))),
        ask: Math.max(0.7, Number((strike - 200 + 6.4).toFixed(2))),
        last: Math.max(0.6, Number((strike - 200 + 6.2).toFixed(2))),
        volume: 280,
        openInterest: 1400,
        impliedVolatility: 0.34,
        inTheMoney: strike > 200,
      },
    ]),
  ],
}

beforeEach(() => {
  optionChainMock.mockReset()
  optionChainMock.mockResolvedValue({ ok: true, chain: SAMPLE_CHAIN })
})

afterEach(cleanup)

describe('OptionsPanel (TradingView-style Option Chain & Strategy Builder)', () => {
  it('renders T-table with Spot divider, builds Iron Condor preset, and opens Contract K-line modal', async () => {
    render(<OptionsPanel symbol="AAPL" assetClass="equity" />)

    // Wait for chain load and verify T-table + Spot ATM divider render
    await waitFor(() => {
      expect(screen.getByTestId('atm-spot-divider')).toBeTruthy()
    })
    expect(screen.getByText('yfinance · 100×')).toBeTruthy()
    expect(screen.getByText('200')).toBeTruthy()

    // Click Iron Condor preset -> builds 4 legs + SVG Payoff Diagram
    fireEvent.click(screen.getByRole('button', { name: /Iron Condor|market\.optionsPresetIronCondor/i }))

    await waitFor(() => {
      expect(screen.getByRole('img', { name: 'Options strategy payoff diagram' })).toBeTruthy()
    })
    const legRows = screen.getAllByTestId(/^strategy-leg-/)
    expect(legRows.length).toBe(4)

    // Adjust What-If IV shift slider -> Reset button appears
    const ivSlider = screen.getByLabelText(/IV shift|market\.optionsIvShift/i)
    fireEvent.change(ivSlider, { target: { value: '10' } })
    expect(screen.getByText('+10%')).toBeTruthy()

    // Click Chart icon on 200 Call -> native <dialog> opens with KlinePanel bound to contract barId
    fireEvent.click(screen.getByRole('button', { name: 'Chart AAPL270115C00200000' }))
    await waitFor(() => {
      const kline = screen.getByTestId('mock-contract-kline')
      expect(kline.getAttribute('data-source')).toBe('yfinance|AAPL270115C00200000')
      expect(kline.textContent).toContain('AAPL270115C00200000')
    })
  })

  it('adds Buy/Sell legs from T-table quick buttons and increments quantity on repeat click', async () => {
    render(<OptionsPanel symbol="AAPL" assetClass="equity" />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy AAPL270115C00200000' })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Buy AAPL270115C00200000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Buy AAPL270115C00200000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sell AAPL270115C00205000' }))

    expect(screen.getByTestId('strategy-leg-AAPL270115C00200000')).toBeTruthy()
    expect(screen.getByTestId('strategy-leg-AAPL270115C00205000')).toBeTruthy()
    expect(screen.getByText('+2')).toBeTruthy()
    expect(screen.getByText('-1')).toBeTruthy()
  })
})
