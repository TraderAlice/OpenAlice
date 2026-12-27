/**
 * CCXT Multi-Exchange Official UTA Broker Plugin.
 *
 * `describe` runs zero-dependency so presets (`binance`, `okx`, `bybit`, `bitget`,
 * `hyperliquid`, `ccxt-custom`) are immediately discoverable before `ccxt` is
 * locally installed on demand.
 */

import { serveWrappedBrokerClass, type LegacyBrokerLike } from '../_sdk.ts'

const CCXT_DESCRIBE = {
  id: 'ccxt',
  displayName: 'CCXT Crypto Exchanges (Binance, OKX, Bybit, Bitget, Hyperliquid, 100+ Venues)',
  description: 'Multi-exchange crypto spot, perpetuals, futures, and options plugin backed by CCXT.',
  version: '1.0.0',
  idleTimeoutMs: 120_000,
  defaultAssetClass: 'crypto',
  capabilities: {
    supportedSecTypes: ['CRYPTO', 'CRYPTO_PERP', 'FUT', 'OPT'],
    supportedOrderTypes: ['MKT', 'LMT'],
    historicalBars: {
      supported: true,
      quality: 'realtime',
      supportedBarSizes: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'],
    },
  },
  presets: [
    {
      id: 'hyperliquid',
      label: 'Hyperliquid',
      description: 'Hyperliquid perp DEX. Uses wallet auth, not API keys.',
      category: 'recommended',
      defaultName: 'hyperliquid-main',
      badge: 'HL',
      badgeColor: 'text-primary',
      guardCategory: 'crypto',
      modes: [
        { id: 'live', label: 'Mainnet' },
        { id: 'testnet', label: 'Testnet' },
      ],
      schema: {},
      subtitleFields: [{ field: 'mode', prefix: 'Hyperliquid · ' }],
      writeOnlyFields: ['privateKey'],
      fingerprintFields: ['mode', 'walletAddress'],
    },
    {
      id: 'binance',
      label: 'Binance',
      description: "Binance — spot, USDⓈ-M & COIN-M futures. The world's largest crypto exchange.",
      category: 'crypto',
      defaultName: 'binance-main',
      badge: 'BN',
      badgeColor: 'text-warning',
      guardCategory: 'crypto',
      modes: [
        { id: 'live', label: 'Live' },
        { id: 'demo', label: 'Demo Trading' },
      ],
      schema: {},
      subtitleFields: [{ field: 'mode', prefix: 'Binance · ' }],
      writeOnlyFields: ['apiKey', 'secret'],
      fingerprintFields: ['mode', 'apiKey'],
    },
    {
      id: 'okx',
      label: 'OKX',
      description: 'OKX Unified Trading Account — spot, perps, futures, options.',
      category: 'crypto',
      defaultName: 'okx-main',
      badge: 'OKX',
      badgeColor: 'text-primary',
      guardCategory: 'crypto',
      modes: [
        { id: 'live', label: 'Live' },
        { id: 'demo', label: 'Demo Trading' },
      ],
      schema: {},
      subtitleFields: [{ field: 'mode', prefix: 'OKX · ' }],
      writeOnlyFields: ['apiKey', 'secret', 'password'],
      fingerprintFields: ['mode', 'apiKey'],
    },
    {
      id: 'bybit',
      label: 'Bybit',
      description: 'Bybit Unified Trading — spot, perps, USDC options.',
      category: 'crypto',
      defaultName: 'bybit-main',
      badge: 'BY',
      badgeColor: 'text-primary',
      guardCategory: 'crypto',
      modes: [
        { id: 'live', label: 'Live' },
        { id: 'testnet', label: 'Testnet (api-testnet.bybit.com)' },
        { id: 'demo', label: 'Demo Trading (real market data, fake fills)' },
      ],
      schema: {},
      subtitleFields: [{ field: 'mode', prefix: 'Bybit · ' }],
      writeOnlyFields: ['apiKey', 'secret'],
      fingerprintFields: ['mode', 'apiKey'],
    },
    {
      id: 'bitget',
      label: 'Bitget',
      description: 'Bitget — spot and USDT-M perpetuals.',
      category: 'crypto',
      defaultName: 'bitget-main',
      badge: 'BG',
      badgeColor: 'text-primary',
      guardCategory: 'crypto',
      modes: [
        { id: 'live', label: 'Live' },
        { id: 'demo', label: 'Demo Trading' },
      ],
      schema: {},
      subtitleFields: [{ field: 'mode', prefix: 'Bitget · ' }],
      writeOnlyFields: ['apiKey', 'secret', 'password'],
      fingerprintFields: ['mode', 'apiKey'],
    },
    {
      id: 'ccxt-custom',
      label: 'CCXT Custom (any exchange)',
      description: "Power-user escape hatch — connect to any of CCXT's 100+ exchanges.",
      category: 'crypto',
      defaultName: 'ccxt-custom',
      badge: 'CC',
      badgeColor: 'text-muted-foreground',
      guardCategory: 'crypto',
      schema: {},
      subtitleFields: [
        { field: 'exchange', prefix: 'CCXT · ' },
        { field: 'sandbox', label: 'Sandbox' },
        { field: 'demoTrading', label: 'Demo' },
      ],
      writeOnlyFields: ['apiKey', 'secret', 'password', 'privateKey'],
      fingerprintFields: ['exchange', 'sandbox', 'demoTrading', 'apiKey', 'walletAddress'],
    },
  ],
}

serveWrappedBrokerClass({
  describe: () => CCXT_DESCRIBE,
  createInstance: async ({ accountId, label, keyless, config }) => {
    const [{ CcxtBroker }, { hydrateWireOrder }, { default: Decimal }] = await Promise.all([
      import('./CcxtBroker.ts'),
      import('../_shared.ts'),
      import('decimal.js'),
    ])
    const broker = CcxtBroker.fromConfig({
      id: accountId,
      label,
      brokerConfig: { ...config, keyless: Boolean(keyless) },
    }) as unknown as LegacyBrokerLike
    return {
      broker,
      hydrateOrder: (raw) => hydrateWireOrder(raw) as unknown as Record<string, unknown>,
      hydrateQuantity: (raw) => new Decimal(raw),
    }
  },
})
