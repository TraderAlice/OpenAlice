/**
 * LeverUp (Monad) Official UTA Broker Plugin.
 *
 * `describe` runs zero-dependency; `LeverupBroker` (using `viem` + `decimal.js`)
 * loads lazily on `init`.
 */

import { serveWrappedBrokerClass, type LegacyBrokerLike } from '../_sdk.ts'

const LEVERUP_DESCRIBE = {
  id: 'leverup',
  displayName: 'LeverUp (Monad Perp DEX)',
  description: 'EIP-712 signed perp DEX orders relayed via LeverUp One-Click Trading on Monad.',
  version: '1.0.0',
  idleTimeoutMs: 60_000,
  defaultAssetClass: 'crypto',
  capabilities: {
    supportedSecTypes: ['CRYPTO_PERP'],
    supportedOrderTypes: ['MKT', 'LMT'],
  },
  presets: [
    {
      id: 'leverup-monad',
      label: 'LeverUp (Monad)',
      description: 'LeverUp perp DEX on Monad. EIP-712 signed orders relayed via One-Click Trading; relayer pays gas + Pyth oracle fees.',
      category: 'crypto',
      hint: 'Setup at app.leverup.xyz before filling this form:\n\n1. Approve USDC spending to the LeverUp contract (one-time, required to open positions)\n2. Authorize the wallet you\'ll paste below as a **Trader Agent** on the OneClickAgent contract\n\nPaste the **private key of the authorized wallet** below.',
      defaultName: 'leverup-main',
      badge: 'LU',
      badgeColor: 'text-primary',
      guardCategory: 'crypto',
      modes: [
        { id: 'live', label: 'Mainnet' },
        { id: 'testnet', label: 'Testnet' },
      ],
      schema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            default: 'testnet',
            description: 'Network',
            oneOf: [
              { const: 'live', title: 'Mainnet' },
              { const: 'testnet', title: 'Testnet' },
            ],
          },
          privateKey: {
            type: 'string',
            pattern: '^0x[a-fA-F0-9]{64}$',
            description: 'Wallet Private Key',
            writeOnly: true,
          },
        },
        required: ['privateKey'],
      },
      subtitleFields: [{ field: 'mode', prefix: 'LeverUp · ' }],
      writeOnlyFields: ['privateKey'],
      fingerprintFields: ['mode', 'privateKey'],
      paperModes: ['testnet'],
    },
  ],
}

serveWrappedBrokerClass({
  describe: () => LEVERUP_DESCRIBE,
  createInstance: async ({ accountId, label, config }) => {
    const [{ LeverupBroker }, { hydrateWireOrder }, { default: Decimal }] = await Promise.all([
      import('./LeverupBroker.ts'),
      import('../_shared.ts'),
      import('decimal.js'),
    ])
    const broker = LeverupBroker.fromConfig({
      id: accountId,
      label,
      brokerConfig: config,
    }) as unknown as LegacyBrokerLike
    return {
      broker,
      hydrateOrder: (raw) => hydrateWireOrder(raw) as unknown as Record<string, unknown>,
      hydrateQuantity: (raw) => new Decimal(raw),
    }
  },
})
