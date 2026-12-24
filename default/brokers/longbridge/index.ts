/**
 * Longbridge (HK / US / CN / SG) Official UTA Broker Plugin.
 *
 * `describe` runs zero-dependency; `LongbridgeBroker` (using `longbridge` SDK)
 * loads lazily on `init` once dependencies are installed locally on demand.
 */

import { serveWrappedBrokerClass, type LegacyBrokerLike } from '../_sdk.ts'

const LONGBRIDGE_DESCRIBE = {
  id: 'longbridge',
  displayName: 'Longbridge (HK / US / CN / SG)',
  description: 'Longbridge OpenAPI multi-region securities broker.',
  version: '1.0.0',
  idleTimeoutMs: 90_000,
  defaultAssetClass: 'equity',
  capabilities: {
    supportedSecTypes: ['STK', 'OPT', 'WAR'],
    supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT', 'TRAIL', 'TRAIL LIMIT'],
  },
  presets: [
    {
      id: 'longbridge',
      label: 'Longbridge (HK / US / CN / SG)',
      description: 'Longbridge OpenAPI — multi-region broker for HK, US, CN A-shares (via Stock Connect), and SG equities under one account.',
      category: 'recommended',
      defaultName: 'longbridge-main',
      badge: 'LB',
      badgeColor: 'text-primary',
      guardCategory: 'securities',
      modes: [
        { id: 'live', label: 'Live Trading' },
        { id: 'paper', label: 'Paper Trading' },
      ],
      schema: {},
      subtitleFields: [{ field: 'mode', prefix: 'Longbridge · ' }],
      writeOnlyFields: ['appKey', 'appSecret', 'accessToken'],
      fingerprintFields: ['mode', 'appKey'],
    },
  ],
}

serveWrappedBrokerClass({
  describe: () => LONGBRIDGE_DESCRIBE,
  createInstance: async ({ accountId, label, config }) => {
    const [{ LongbridgeBroker }, { hydrateWireOrder }, { default: Decimal }] = await Promise.all([
      import('./LongbridgeBroker.ts'),
      import('../_shared.ts'),
      import('decimal.js'),
    ])
    const lb = LongbridgeBroker.fromConfig({
      id: accountId,
      label,
      brokerConfig: config,
    })
    let latestRates: Record<string, string> = { USD: '1' }
    lb.setFxService({
      convertToUsd: async (amount: string, currency: string) => {
        const rate = latestRates[currency.toUpperCase()] ?? (currency.toUpperCase() === 'HKD' ? '0.1282' : '1')
        return { usd: new Decimal(amount).mul(new Decimal(rate)).toString() }
      },
    })
    return {
      broker: lb as unknown as LegacyBrokerLike,
      hydrateOrder: (raw) => hydrateWireOrder(raw) as unknown as Record<string, unknown>,
      hydrateQuantity: (raw) => new Decimal(raw),
      setUsdRates: (rates) => {
        latestRates = { ...latestRates, ...rates }
      },
    }
  },
})
