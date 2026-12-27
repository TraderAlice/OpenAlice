/**
 * IBKR (TWS / IB Gateway) Official UTA Broker Plugin.
 *
 * Maintains a stateful TCP connection to local TWS / IB Gateway (`127.0.0.1:7497/4002`)
 * during active trading bursts and disconnects cleanly when the plugin session idles out.
 */

import { serveWrappedBrokerClass, type LegacyBrokerLike } from '../_sdk.ts'

const IBKR_DESCRIBE = {
  id: 'ibkr',
  displayName: 'Interactive Brokers (TWS / IB Gateway)',
  description: 'Interactive Brokers via local TWS or IB Gateway socket — stocks, options, futures, FX, bonds.',
  version: '1.0.0',
  idleTimeoutMs: 90_000,
  capabilities: {
    supportedSecTypes: ['STK', 'OPT', 'FUT', 'FOP', 'IND', 'CASH', 'BOND', 'CMDTY', 'WAR', 'FUND', 'BAG', 'CFD', 'CRYPTO'],
    supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT', 'TRAIL', 'TRAIL LIMIT'],
    historicalBars: {
      supported: true,
      quality: 'delayed',
      supportedBarSizes: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'],
    },
  },
  presets: [
    {
      id: 'ibkr-tws',
      label: 'IBKR (TWS / IB Gateway)',
      description: 'Interactive Brokers via local TWS or IB Gateway socket — stocks, options, futures, FX, bonds.',
      category: 'recommended',
      defaultName: 'ibkr',
      badge: 'IB',
      badgeColor: 'text-warning',
      guardCategory: 'securities',
      schema: {
        type: 'object',
        properties: {
          host: { type: 'string', default: '127.0.0.1', description: 'Host' },
          port: { type: 'integer', default: 7497, description: 'Port' },
          clientId: { type: 'integer', default: 0, description: 'Client ID' },
          accountId: { type: 'string', description: 'Account ID (auto-detected from TWS if blank)' },
        },
      },
      subtitleFields: [
        { field: 'host', prefix: 'TWS ' },
        { field: 'port' },
      ],
      fingerprintFields: ['host', 'port', 'clientId'],
    },
  ],
}

serveWrappedBrokerClass({
  describe: () => IBKR_DESCRIBE,
  createInstance: async ({ accountId, label, config }) => {
    const [{ IbkrBroker }, { Decimal, Order }] = await Promise.all([
      import('./IbkrBroker.ts'),
      import('./wire.ts'),
    ])
    const broker = IbkrBroker.fromConfig({
      id: accountId,
      label,
      brokerConfig: config,
    }) as unknown as LegacyBrokerLike

    const hydrateIbkrOrder = (raw: Record<string, unknown>) => {
      const o = new Order()
      for (const [k, v] of Object.entries(raw)) {
        if (v === undefined || v === null) continue
        if (
          k === 'totalQuantity' ||
          k === 'lmtPrice' ||
          k === 'auxPrice' ||
          k === 'trailStopPrice' ||
          k === 'trailingPercent' ||
          k === 'cashQty' ||
          k === 'filledQuantity'
        ) {
          try {
            const d = new Decimal(String(v))
            if (d.isFinite()) o[k] = d
          } catch {
            // keep UNSET_DECIMAL
          }
        } else {
          o[k] = v
        }
      }
      return o as Record<string, unknown>
    }

    return {
      broker,
      hydrateOrder: hydrateIbkrOrder,
      hydrateQuantity: (raw) => new Decimal(raw),
    }
  },
})
