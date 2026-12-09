// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '../i18n'
import { useWorkspace } from '../tabs/store'
import { getFocusedTab } from '../tabs/types'
import { useDatafeedCatalogStore } from '../live/datafeed-catalog'
import { MarketDatafeedsPage } from './MarketDatafeedsPage'

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  toggleSource: vi.fn(),
  forkBuiltin: vi.fn(),
  restoreBuiltin: vi.fn(),
  verifySource: vi.fn(),
  unregisterSource: vi.fn(),
  unbindAsset: vi.fn(),
  listWorkspaces: vi.fn(),
}))

vi.mock('../api/datafeed', () => ({
  datafeedApi: {
    catalog: mocks.catalog,
    toggleSource: mocks.toggleSource,
    forkBuiltin: mocks.forkBuiltin,
    restoreBuiltin: mocks.restoreBuiltin,
    verifySource: mocks.verifySource,
    unregisterSource: mocks.unregisterSource,
    unbindAsset: mocks.unbindAsset,
  },
}))

vi.mock('../components/workspace/api', () => ({
  listWorkspaces: mocks.listWorkspaces,
}))

const SAMPLE_CATALOG = {
  sources: [
    {
      id: 'yfinance',
      origin: 'builtin' as const,
      kind: 'vendor' as const,
      displayName: 'Yahoo Finance',
      description: 'Global equities, ETFs, indices, crypto, FX, and commodities',
      enabled: true,
      active: true,
      overridden: false,
      barCapability: 'delayed',
      supportedResolutions: ['1D', '1W'],
      defaultSampleSymbol: 'AAPL',
      entry: 'yfinance.ts',
      health: { status: 'healthy' as const, consecutiveFailures: 0, lastDurationMs: 145 },
      boundAssets: [],
    },
    {
      id: 'eastmoney',
      origin: 'builtin' as const,
      kind: 'custom' as const,
      displayName: 'Eastmoney (东方财富)',
      description: 'China A-share discovery and front-adjusted K-lines',
      enabled: true,
      active: true,
      overridden: true,
      barCapability: 'delayed',
      supportedResolutions: ['1D'],
      defaultSampleSymbol: '1.600519',
      entry: 'datafeeds/eastmoney.ts',
      workspaceId: 'ws-cn',
      workspaceTag: 'CN Desk',
      workspaceMissing: false,
      health: {
        status: 'broken' as const,
        consecutiveFailures: 2,
        lastError: { method: 'getBars', message: 'HTTP 403', stderr: 'blocked by waf', at: '2026-12-09T00:00:00Z' },
      },
      boundAssets: [],
    },
    {
      id: 'eastmoney-custom',
      origin: 'workspace' as const,
      kind: 'custom' as const,
      displayName: 'Eastmoney Custom',
      enabled: true,
      active: true,
      overridden: false,
      barCapability: 'free',
      supportedResolutions: ['1D'],
      defaultSampleSymbol: '1.600519',
      entry: 'datafeeds/eastmoney.ts',
      workspaceId: 'ws-cn',
      workspaceTag: 'CN Desk',
      workspaceMissing: false,
      health: { status: 'healthy' as const, consecutiveFailures: 0, lastDurationMs: 210 },
      boundAssets: [
        {
          assetKey: 'equity:600519.sh',
          assetClass: 'equity' as const,
          symbol: '600519.SH',
          sourceId: 'eastmoney-custom',
          nativeSymbol: '1.600519',
          displayName: '贵州茅台',
          barId: 'eastmoney-custom|1.600519',
          updatedAt: '2026-12-09T00:00:00Z',
          sourceOrigin: 'workspace' as const,
          sourceDisplayName: 'Eastmoney Custom',
          workspaceId: 'ws-cn',
          workspaceTag: 'CN Desk',
          workspaceMissing: false,
          health: { status: 'healthy' as const, consecutiveFailures: 0, lastDurationMs: 210 },
        },
      ],
    },
    {
      id: 'alpaca-paper',
      origin: 'uta' as const,
      kind: 'uta' as const,
      displayName: 'Alpaca Paper',
      enabled: true,
      active: true,
      overridden: false,
      barCapability: 'iex',
      supportedResolutions: ['1', '1D'],
      health: { status: 'unknown' as const, consecutiveFailures: 0 },
      boundAssets: [],
    },
  ],
  bindings: [],
}

beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage('en')
  useWorkspace.setState({
    tabs: {},
    tree: { kind: 'leaf', group: { id: 'g1', tabIds: [], activeTabId: null } },
    focusedGroupId: 'g1',
    selectedSidebar: null,
  })
  useDatafeedCatalogStore.setState({
    sources: [],
    bindings: [],
    loading: false,
    loaded: false,
    error: null,
    lastFetchedAt: 0,
  })
  mocks.catalog.mockResolvedValue(SAMPLE_CATALOG)
  mocks.toggleSource.mockResolvedValue({ ok: true, id: 'yfinance', enabled: false })
  mocks.forkBuiltin.mockResolvedValue({ ok: true, entry: 'datafeeds/yfinance.ts', absPath: '/ws/datafeeds/yfinance.ts' })
  mocks.restoreBuiltin.mockResolvedValue({ ok: true, id: 'eastmoney', restored: true, hadOverride: true })
  mocks.verifySource.mockResolvedValue({
    ok: true,
    report: { passed: true, entry: 'yfinance.ts', symbol: 'AAPL', resolution: '1D', durationMs: 120, barCount: 30, checks: [], errors: [], warnings: [], stderr: '' },
  })
  mocks.listWorkspaces.mockResolvedValue([
    { id: 'ws-cn', tag: 'CN Desk', displayName: 'CN Desk', template: 'chat', dir: '/ws', sessions: [] },
  ])
})

afterEach(cleanup)

describe('MarketDatafeedsPage', () => {
  it('renders unified Script Datafeeds (Built-in, Modified, Workspace-only) and Broker UTA sections with filters and bound assets', async () => {
    render(<MarketDatafeedsPage />)

    expect(await screen.findByText('Yahoo Finance')).toBeTruthy()
    expect(screen.getByText('Eastmoney Custom')).toBeTruthy()
    expect(screen.getByText('Alpaca Paper')).toBeTruthy()
    expect(screen.getByText('145ms')).toBeTruthy()
    expect(screen.getByText(/Modified · CN Desk/)).toBeTruthy()
    expect(screen.getByText(/Workspace · CN Desk/)).toBeTruthy()
    expect(screen.getByText(/getBars failed: HTTP 403/)).toBeTruthy()

    // Filter to Workspace scripts (shows both overridden built-in and workspace-only, hides stock built-in)
    fireEvent.click(screen.getByRole('button', { name: /Workspace \(2\)/ }))
    expect(screen.queryByText('Yahoo Finance')).toBeNull()
    expect(screen.getByText('Eastmoney (东方财富)')).toBeTruthy()
    expect(screen.getByText('Eastmoney Custom')).toBeTruthy()

    // Back to All
    fireEvent.click(screen.getByRole('button', { name: /All \(3\)/ }))
    expect(screen.getByText('Yahoo Finance')).toBeTruthy()

    // Clicking a bound asset chip navigates straight to market-detail with barId source
    fireEvent.click(screen.getByRole('button', { name: /^600519\.SH/ }))
    expect(getFocusedTab(useWorkspace.getState())?.spec).toEqual({
      kind: 'market-detail',
      params: {
        assetClass: 'equity',
        symbol: '600519.SH',
        source: 'eastmoney-custom|1.600519',
      },
    })
  })

  it('supports toggling, forking, and resetting built-in scripts to stock', async () => {
    render(<MarketDatafeedsPage />)
    await screen.findByText('Yahoo Finance')

    // Toggle Yahoo Finance OFF
    const toggle = screen.getByRole('switch', { name: 'Yahoo Finance enabled' })
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(mocks.toggleSource).toHaveBeenCalledWith('yfinance', false)
    })

    // Reset modified Eastmoney back to built-in baseline
    fireEvent.click(screen.getByRole('button', { name: 'Reset to built-in' }))
    await waitFor(() => {
      expect(mocks.restoreBuiltin).toHaveBeenCalledWith('eastmoney')
    })

    // Fork Yahoo Finance via modal
    fireEvent.click(screen.getByRole('button', { name: 'Fork & customize' }))
    expect(await screen.findByText('Fork Yahoo Finance into a Workspace')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fork only' }))
    await waitFor(() => {
      expect(mocks.forkBuiltin).toHaveBeenCalledWith('yfinance', 'ws-cn', { entry: 'datafeeds/yfinance.ts' })
    })
  })
})
