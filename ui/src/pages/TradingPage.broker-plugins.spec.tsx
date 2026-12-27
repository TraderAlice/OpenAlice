// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrokerPluginCatalogEntry } from '../api/broker'

const brokerApiMocks = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  reload: vi.fn(),
  verify: vi.fn(),
  install: vi.fn(),
  setEnabled: vi.fn(),
  fork: vi.fn(),
  restore: vi.fn(),
  unregister: vi.fn(),
}))

const tradingApiMocks = vi.hoisted(() => ({
  installBrokerPack: vi.fn(),
  getBrokerPresets: vi.fn(),
  status: vi.fn(),
  equity: vi.fn(),
}))

const workspaceApiMocks = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
}))

const tabMocks = vi.hoisted(() => ({
  openOrFocus: vi.fn(),
  setSidebar: vi.fn(),
}))

vi.mock('../api/broker', () => ({
  brokerApi: brokerApiMocks,
}))

vi.mock('../api', () => ({
  api: {
    trading: tradingApiMocks,
    broker: brokerApiMocks,
  },
}))

vi.mock('../components/workspace/api', () => ({
  listWorkspaces: workspaceApiMocks.listWorkspaces,
}))

vi.mock('../hooks/useTradingConfig', () => ({
  useTradingConfig: () => ({
    utas: [],
    loading: false,
    error: null,
    refresh: vi.fn(),
    createUTA: vi.fn(),
    saveUTA: vi.fn(),
    deleteUTA: vi.fn(),
    reconnectUTA: vi.fn(),
  }),
}))

vi.mock('../hooks/useAccountHealth', () => ({
  useAccountHealth: () => ({}),
}))

vi.mock('../hooks/useBrokerPackReadiness', () => ({
  useBrokerPackReadiness: () => ({
    data: { packs: [], accounts: [] },
    loading: false,
    error: null,
    installingEngine: null,
    install: vi.fn(),
    refresh: vi.fn(),
    forAccount: () => ({
      accountId: 'main',
      label: 'Main',
      presetId: 'alpaca',
      configuredEnabled: true,
      engine: 'alpaca',
      state: 'ready',
      operational: true,
    }),
  }),
  deriveAccountInteractionPolicy: () => ({
    canRead: true,
    canReconnect: true,
    canTrade: true,
  }),
}))

vi.mock('../tabs/store', () => ({
  useWorkspace: (selector: (s: typeof tabMocks) => unknown) => selector(tabMocks),
}))

import { TradingPage } from './TradingPage'

const sampleCatalog: BrokerPluginCatalogEntry[] = [
  {
    id: 'alpaca',
    origin: 'builtin',
    hasBuiltin: true,
    displayName: 'Alpaca',
    description: 'Zero-dependency native fetch plugin for Alpaca.',
    pluginDir: 'default/brokers/alpaca',
    entry: 'index.ts',
    runtime: 'auto',
    enabled: true,
    active: true,
    status: 'active',
    dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
    presets: [],
    capabilities: { supportedSecTypes: ['STK', 'OPT', 'CRYPTO'], supportedOrderTypes: ['MKT', 'LMT'] },
  },
  {
    id: 'ccxt',
    origin: 'builtin',
    hasBuiltin: true,
    displayName: 'CCXT Crypto Exchanges',
    description: 'Binance, OKX, Bybit, Bitget, Hyperliquid.',
    pluginDir: 'default/brokers/ccxt',
    entry: 'index.ts',
    runtime: 'auto',
    enabled: true,
    active: false,
    status: 'needs-install',
    dependencyStatus: { requiresInstall: true, installed: false, missingPackages: ['ccxt'] },
    presets: [],
    capabilities: { supportedSecTypes: ['CRYPTO'], supportedOrderTypes: ['MKT', 'LMT'] },
  },
  {
    id: 'ibkr',
    origin: 'forked',
    hasBuiltin: true,
    displayName: 'Interactive Brokers',
    description: 'Workspace override of IBKR socket plugin.',
    workspaceId: 'ws-quant',
    workspaceTag: 'quant-desk',
    pluginDir: '/tmp/ws-quant',
    entry: 'brokers/ibkr/index.ts',
    runtime: 'auto',
    enabled: true,
    active: true,
    status: 'active',
    dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
    presets: [],
    capabilities: { supportedSecTypes: ['STK', 'OPT', 'FUT'], supportedOrderTypes: ['MKT', 'LMT'] },
  },
]

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    trading: { observeExternalOrdersEvery: '15m', keylessDataSources: [] },
  }), { status: 200, headers: { 'content-type': 'application/json' } })))
  tradingApiMocks.getBrokerPresets.mockResolvedValue({ presets: [] })
  workspaceApiMocks.listWorkspaces.mockResolvedValue([
    { id: 'ws-quant', tag: 'quant-desk', displayName: 'Quant Desk' },
  ])
  brokerApiMocks.getCatalog.mockResolvedValue({ plugins: sampleCatalog, presets: [] })
  brokerApiMocks.verify.mockResolvedValue({
    ok: true,
    pluginId: 'alpaca',
    displayName: 'Alpaca',
    resolvedRuntime: 'node',
    durationMs: 28,
    capabilities: { supportedSecTypes: ['STK'], supportedOrderTypes: ['MKT'] },
    presets: [{ id: 'alpaca', label: 'Alpaca' }],
    dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
  })
  brokerApiMocks.install.mockResolvedValue({
    ok: true,
    plugin: { ...sampleCatalog[1]!, status: 'active', active: true, dependencyStatus: { requiresInstall: true, installed: true, missingPackages: [] } },
  })
  brokerApiMocks.restore.mockResolvedValue({
    ok: true,
    plugin: { ...sampleCatalog[2]!, origin: 'builtin', entry: 'index.ts' },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('TradingPage — Broker Plugins tab', () => {
  it('switches to Plugins view, installs on-demand dependencies, verifies contracts, and restores forked plugins', async () => {
    render(<TradingPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Plugins' }))

    expect(await screen.findByText('UTA Broker Plugins')).toBeTruthy()
    expect(screen.getByText('Alpaca')).toBeTruthy()
    expect(screen.getByText('CCXT Crypto Exchanges')).toBeTruthy()
    expect(screen.getByText('Forked override')).toBeTruthy()

    // Install missing ccxt dependencies
    fireEvent.click(screen.getByRole('button', { name: 'Install dependencies for CCXT Crypto Exchanges' }))
    await waitFor(() => expect(brokerApiMocks.install).toHaveBeenCalledWith('ccxt'))

    // Verify Alpaca plugin contract
    fireEvent.click(screen.getByRole('button', { name: 'Verify Alpaca' }))
    await waitFor(() => expect(brokerApiMocks.verify).toHaveBeenCalledWith({ pluginId: 'alpaca' }))
    expect(await screen.findByText(/Contract verified via/i)).toBeTruthy()

    // Restore forked IBKR override back to official built-in
    fireEvent.click(screen.getByRole('button', { name: 'Restore Interactive Brokers' }))
    await waitFor(() => expect(brokerApiMocks.restore).toHaveBeenCalledWith('ibkr'))
  })
})
