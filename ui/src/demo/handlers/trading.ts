import { http, HttpResponse } from 'msw'
import {
  demoTradingAccounts,
  demoUTASummaries,
  demoAccountByUTA,
  demoAccountInfo,
  demoPositionsByUTA,
  demoSubAccountsByUTA,
  demoCryptoAccountBySub,
  demoCryptoPositionsBySub,
  DEMO_UTA_PAPER,
  DEMO_UTA_IBKR,
  DEMO_UTA_CRYPTO,
  demoUTAConfigs,
  demoUTAConfig,
  demoEquityCurve,
  demoEquityCurveByUTA,
  demoSnapshotsByUTA,
  demoOrderHistoryByUTA,
  demoTradeHistoryByUTA,
} from '../fixtures/trading'

function totals() {
  const accounts = demoTradingAccounts.map((a) => ({
    id: a.id,
    label: a.label,
    equity: demoAccountByUTA[a.id]!.netLiquidation,
    cash: demoAccountByUTA[a.id]!.totalCashValue,
  }))
  const sum = (key: 'netLiquidation' | 'totalCashValue' | 'unrealizedPnL' | 'realizedPnL') =>
    demoTradingAccounts
      .reduce((acc, a) => acc + Number(demoAccountByUTA[a.id]![key] ?? 0), 0)
      .toFixed(2)
  return {
    totalEquity: sum('netLiquidation'),
    totalCash: sum('totalCashValue'),
    totalUnrealizedPnL: sum('unrealizedPnL'),
    totalRealizedPnL: sum('realizedPnL'),
    accounts,
  }
}

function utaId(params: { id?: string | readonly string[] }): string {
  const v = params.id
  return Array.isArray(v) ? v[0] ?? '' : String(v ?? '')
}

type DemoOrderAction = 'placeOrder' | 'closePosition' | 'cancelOrder'

async function simulateOrderPush(request: Request, action: DemoOrderAction) {
  const body = await request.json() as { message?: unknown; orderId?: unknown }
  const message = typeof body.message === 'string' && body.message.trim()
    ? body.message.trim()
    : `Demo ${action}`
  const orderId = action === 'cancelOrder' && typeof body.orderId === 'string'
    ? body.orderId
    : `demo-${action}-order`

  return HttpResponse.json({
    hash: `demo-${action}-commit`,
    message,
    operationCount: 1,
    submitted: [{ action, success: true, orderId, status: 'Simulated' }],
    rejected: [],
    simulated: true,
  })
}

const demoBrokerPresets = [
  {
    id: 'alpaca', label: 'Alpaca', description: 'US equities with paper-trading support.',
    category: 'recommended', defaultName: 'Alpaca', badge: 'AP', badgeColor: 'text-success',
    engine: 'alpaca', guardCategory: 'securities', subtitleFields: [],
    schema: {
      type: 'object',
      properties: {
        keyId: { type: 'string', title: 'API key', writeOnly: true },
        secretKey: { type: 'string', title: 'API secret', writeOnly: true },
        paper: { type: 'boolean', title: 'Paper account', default: true },
      },
      required: ['keyId', 'secretKey'],
    },
  },
  {
    id: 'okx', label: 'OKX', description: 'OKX Unified Trading Account.',
    category: 'crypto', defaultName: 'OKX', badge: 'OK', badgeColor: 'text-info',
    engine: 'ccxt', guardCategory: 'crypto', subtitleFields: [],
    schema: {
      type: 'object',
      properties: {
        apiKey: { type: 'string', title: 'API key', writeOnly: true },
        secret: { type: 'string', title: 'Secret', writeOnly: true },
        password: { type: 'string', title: 'Passphrase', writeOnly: true },
      },
      required: ['apiKey', 'secret', 'password'],
    },
  },
]

export const tradingHandlers = [
  http.get('/api/trading/status', () =>
    HttpResponse.json({
      available: true,
      state: 'available',
      mode: 'pro',
      modeSource: 'auto',
      envLocked: false,
      hasUTAConfig: true,
      hint: 'Demo trading service is available.',
      utas: demoUTASummaries.length,
    }),
  ),
  http.get('/api/trading/uta', () =>
    HttpResponse.json({ utas: demoUTASummaries, summaries: demoUTASummaries }),
  ),
  http.get('/api/trading/equity', () => HttpResponse.json(totals())),
  http.get('/api/trading/fx-rates', () =>
    HttpResponse.json({
      rates: [
        { currency: 'USDT', rate: 1.0, source: 'demo', updatedAt: new Date().toISOString() },
        { currency: 'EUR', rate: 1.08, source: 'demo', updatedAt: new Date().toISOString() },
      ],
    }),
  ),

  http.post('/api/trading/uta/:id/reconnect', () =>
    HttpResponse.json({ success: true, message: 'Demo mode — reconnect is a no-op.' }),
  ),

  http.get('/api/trading/uta/:id/subaccounts', ({ params }) =>
    HttpResponse.json({ subAccounts: demoSubAccountsByUTA[utaId(params)] ?? [{ id: 'default', label: 'Account', kind: 'unified' }] }),
  ),
  http.get('/api/trading/uta/:id/account', ({ params, request }) => {
    const id = utaId(params)
    const sub = new URL(request.url).searchParams.get('subAccountId')
    if (id === DEMO_UTA_CRYPTO && sub && demoCryptoAccountBySub[sub]) {
      return HttpResponse.json(demoCryptoAccountBySub[sub])
    }
    return HttpResponse.json(demoAccountByUTA[id] ?? demoAccountInfo)
  }),
  http.get('/api/trading/uta/:id/positions', ({ params, request }) => {
    const id = utaId(params)
    const sub = new URL(request.url).searchParams.get('subAccountId')
    if (id === DEMO_UTA_CRYPTO && sub && demoCryptoPositionsBySub[sub]) {
      return HttpResponse.json({ positions: demoCryptoPositionsBySub[sub] })
    }
    return HttpResponse.json({ positions: demoPositionsByUTA[id] ?? [] })
  }),
  http.get('/api/trading/uta/:id/orders', () => HttpResponse.json({ orders: [] })),
  http.get('/api/trading/uta/:id/order-history', ({ params }) =>
    HttpResponse.json({ orders: demoOrderHistoryByUTA[utaId(params)] ?? [] }),
  ),
  http.get('/api/trading/uta/:id/trade-history', ({ params }) =>
    HttpResponse.json({ trades: demoTradeHistoryByUTA[utaId(params)] ?? [] }),
  ),
  http.get('/api/trading/uta/:id/market-clock', ({ params }) => {
    if (utaId(params) === DEMO_UTA_CRYPTO) {
      return HttpResponse.json({ isOpen: true })
    }
    return HttpResponse.json({
      isOpen: false,
      nextOpen: new Date(Date.now() + 3600_000).toISOString(),
      nextClose: new Date(Date.now() + 7 * 3600_000).toISOString(),
    })
  }),

  http.get('/api/trading/uta/:id/wallet/status', () =>
    HttpResponse.json({ staged: [], pendingMessage: null, head: null, commitCount: 0 }),
  ),
  http.get('/api/trading/uta/:id/wallet/log', () => HttpResponse.json({ commits: [] })),
  http.get('/api/trading/uta/:id/wallet/show/:hash', () =>
    HttpResponse.json({ error: 'not found' }, { status: 404 }),
  ),
  http.post('/api/trading/uta/:id/wallet/reject', () =>
    HttpResponse.json({ hash: 'demo', message: 'rejected', operationCount: 0 }),
  ),
  http.post('/api/trading/uta/:id/wallet/push', () =>
    HttpResponse.json({
      hash: 'demo',
      message: 'demo push',
      operationCount: 0,
      submitted: [],
      rejected: [],
    }),
  ),
  http.post('/api/trading/uta/:id/wallet/place-order', ({ request }) =>
    simulateOrderPush(request, 'placeOrder'),
  ),
  http.post('/api/trading/uta/:id/wallet/close-position', ({ request }) =>
    simulateOrderPush(request, 'closePosition'),
  ),
  http.post('/api/trading/uta/:id/wallet/cancel-order', ({ request }) =>
    simulateOrderPush(request, 'cancelOrder'),
  ),

  http.get('/api/trading/config/broker-presets', () => HttpResponse.json({ presets: demoBrokerPresets })),
  http.get('/api/trading/config/broker-packs', () => HttpResponse.json({
    packs: [
      { engine: 'mock', installed: true, source: 'builtin', version: 'demo', updateAvailable: false, requiredBy: [] },
      { engine: 'ccxt', installed: true, source: 'workspace', version: 'demo', updateAvailable: false, requiredBy: [] },
      { engine: 'alpaca', installed: false, source: 'missing', requiredBy: [] },
      { engine: 'ibkr', installed: false, source: 'missing', requiredBy: [] },
      { engine: 'leverup', installed: false, source: 'missing', requiredBy: [] },
      { engine: 'longbridge', installed: false, source: 'missing', requiredBy: [] },
    ],
    accounts: [
      { accountId: DEMO_UTA_PAPER, label: 'Alpaca Paper', presetId: 'alpaca-paper', configuredEnabled: true, engine: 'alpaca', state: 'needs-install', operational: false, action: 'install' },
      { accountId: DEMO_UTA_IBKR, label: 'IBKR Demo', presetId: 'ibkr', configuredEnabled: true, engine: 'ibkr', state: 'needs-install', operational: false, action: 'install' },
      { accountId: DEMO_UTA_CRYPTO, label: 'Binance', presetId: 'ccxt', configuredEnabled: true, engine: 'ccxt', state: 'ready', operational: true },
    ],
  })),
  http.post('/api/trading/config/broker-packs/:engine/install', ({ params }) => HttpResponse.json({
    engine: String(params.engine), installed: true, source: 'downloaded', version: 'demo', updateAvailable: false, requiredBy: [],
  })),
  http.get('/api/trading/config', () => HttpResponse.json({ utas: demoUTAConfigs })),
  http.post('/api/trading/config/uta', () => HttpResponse.json(demoUTAConfig, { status: 201 })),
  http.put('/api/trading/config/uta/:id', () => HttpResponse.json(demoUTAConfig)),
  http.delete('/api/trading/config/uta/:id', () => HttpResponse.json({ ok: true })),
  http.post('/api/trading/config/test-connection', () =>
    HttpResponse.json({ success: true, account: demoAccountInfo }),
  ),

  http.get('/api/trading/uta/:id/snapshots', ({ params }) =>
    HttpResponse.json({ snapshots: demoSnapshotsByUTA[utaId(params)] ?? [] }),
  ),
  http.delete('/api/trading/uta/:id/snapshots/:timestamp', () =>
    HttpResponse.json({ success: true }),
  ),
  http.get('/api/trading/snapshots/equity-curve', ({ request }) => {
    const id = new URL(request.url).searchParams.get('utaId')
    const points = id ? demoEquityCurveByUTA[id] ?? [] : demoEquityCurve
    return HttpResponse.json({ points })
  }),

  http.get('/api/trading/contracts/search', () =>
    HttpResponse.json({ results: [], count: 0, utasConfigured: demoTradingAccounts.length }),
  ),

  // ==================== Pluggable Broker Plugins (/api/broker/*) ====================
  http.get('/api/broker/catalog', () =>
    HttpResponse.json({
      plugins: [
        {
          id: 'alpaca',
          origin: 'builtin',
          hasBuiltin: true,
          displayName: 'Alpaca',
          description: 'Zero-dependency native fetch plugin for Alpaca US Equities, Options, and Crypto.',
          pluginDir: 'default/brokers/alpaca',
          entry: 'index.ts',
          runtime: 'auto',
          enabled: true,
          active: true,
          status: 'active',
          dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
          presets: demoBrokerPresets.filter((p) => p.engine === 'alpaca'),
          capabilities: { supportedSecTypes: ['STK', 'OPT', 'CRYPTO'], supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT'] },
        },
        {
          id: 'ccxt',
          origin: 'builtin',
          hasBuiltin: true,
          displayName: 'CCXT Crypto Exchanges',
          description: 'Binance, OKX, Bybit, Bitget, Hyperliquid, and 100+ CCXT exchanges.',
          pluginDir: 'default/brokers/ccxt',
          entry: 'index.ts',
          runtime: 'auto',
          enabled: true,
          active: true,
          status: 'active',
          dependencyStatus: { requiresInstall: true, installed: true, missingPackages: [] },
          presets: demoBrokerPresets.filter((p) => p.engine === 'ccxt'),
          capabilities: { supportedSecTypes: ['CRYPTO'], supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT'] },
        },
        {
          id: 'ibkr',
          origin: 'builtin',
          hasBuiltin: true,
          displayName: 'Interactive Brokers',
          description: 'TWS / IB Gateway TCP socket plugin with ephemeral idle session pooling.',
          pluginDir: 'default/brokers/ibkr',
          entry: 'index.ts',
          runtime: 'auto',
          enabled: true,
          active: true,
          status: 'active',
          dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
          presets: [],
          capabilities: { supportedSecTypes: ['STK', 'OPT', 'FUT', 'CASH'], supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT'] },
        },
      ],
      presets: demoBrokerPresets,
    }),
  ),
  http.post('/api/broker/reload', () =>
    HttpResponse.json({ ok: true, plugins: [], presets: demoBrokerPresets }),
  ),
  http.post('/api/broker/verify', async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as { pluginId?: string }
    const id = body.pluginId ?? 'alpaca'
    return HttpResponse.json({
      ok: true,
      pluginId: id,
      displayName: id.toUpperCase(),
      resolvedRuntime: 'node',
      durationMs: 42,
      capabilities: { supportedSecTypes: ['STK', 'CRYPTO'], supportedOrderTypes: ['MKT', 'LMT'] },
      presets: [],
      dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
    })
  }),
  http.post('/api/broker/plugins/:id/install', ({ params }) =>
    HttpResponse.json({
      ok: true,
      plugin: {
        id: String(params.id),
        origin: 'builtin',
        hasBuiltin: true,
        displayName: String(params.id).toUpperCase(),
        description: 'Installed in demo mode.',
        pluginDir: `default/brokers/${String(params.id)}`,
        entry: 'index.ts',
        runtime: 'auto',
        enabled: true,
        active: true,
        status: 'active',
        dependencyStatus: { requiresInstall: true, installed: true, missingPackages: [] },
        presets: [],
        capabilities: { supportedSecTypes: ['CRYPTO'], supportedOrderTypes: ['MKT', 'LMT'] },
      },
    }),
  ),
  http.patch('/api/broker/plugins/:id', async ({ params, request }) => {
    const body = (await request.json().catch(() => ({}))) as { enabled?: boolean }
    const enabled = body.enabled !== false
    return HttpResponse.json({
      ok: true,
      plugin: {
        id: String(params.id),
        origin: 'builtin',
        hasBuiltin: true,
        displayName: String(params.id),
        description: '',
        pluginDir: `default/brokers/${String(params.id)}`,
        entry: 'index.ts',
        runtime: 'auto',
        enabled,
        active: enabled,
        status: enabled ? 'active' : 'disabled',
        dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
        presets: [],
        capabilities: { supportedSecTypes: [], supportedOrderTypes: [] },
      },
    })
  }),
  http.post('/api/broker/plugins/:id/fork', ({ params }) =>
    HttpResponse.json({
      ok: true,
      workspaceId: 'demo-ws',
      workspaceDir: '/demo/workspace',
      targetEntry: `brokers/${String(params.id)}/index.ts`,
      targetAbsPath: `/demo/workspace/brokers/${String(params.id)}/index.ts`,
      verify: {
        ok: true,
        pluginId: String(params.id),
        displayName: String(params.id),
        resolvedRuntime: 'node',
        durationMs: 35,
        capabilities: { supportedSecTypes: [], supportedOrderTypes: [] },
        presets: [],
        dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
      },
    }, { status: 201 }),
  ),
  http.post('/api/broker/plugins/:id/restore', ({ params }) =>
    HttpResponse.json({
      ok: true,
      plugin: {
        id: String(params.id),
        origin: 'builtin',
        hasBuiltin: true,
        displayName: String(params.id),
        description: '',
        pluginDir: `default/brokers/${String(params.id)}`,
        entry: 'index.ts',
        runtime: 'auto',
        enabled: true,
        active: true,
        status: 'active',
        dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
        presets: [],
        capabilities: { supportedSecTypes: [], supportedOrderTypes: [] },
      },
    }),
  ),
  http.delete('/api/broker/plugins/:id', ({ params }) =>
    HttpResponse.json({ ok: true, id: String(params.id) }),
  ),
]
