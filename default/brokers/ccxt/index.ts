/**
 * CCXT Multi-Exchange Official UTA Broker Plugin.
 *
 * `describe` runs zero-dependency so presets (`binance`, `okx`, `bybit`, `bitget`,
 * `hyperliquid`, `ccxt-custom`) are immediately discoverable before `ccxt` is
 * locally installed on demand.
 */

import { PluginBrokerError, serveWrappedBrokerClass, type LegacyBrokerLike } from '../_sdk.ts'

const CCXT_AUTH_ERROR_NAMES = new Set([
  'AuthenticationError',
  'PermissionDenied',
  'AccountNotEnabled',
  'AccountSuspended',
])

const CCXT_AUTH_MESSAGE_RE =
  /\b(?:authentication\s*error|permission\s*denied|account\s*not\s*enabled|account\s*suspended)\b|api[-_\s]?key\s+(?:has\s+)?expired|expired\s+api[-_\s]?key|invalid\s+api[-_\s]?key|api[-_\s]?key\s+(?:is\s+)?invalid|api[-_\s]?key\s+format\s+invalid|api[-_\s]?key\s+does(?:n't|\s+not)\s+exist|invalid\s+(?:ok-access-key|access[-_\s]?key|passphrase|signature)|"retCode"\s*:\s*"?(?:10003|10004|10005|33004)"?\b|\bretCode\b[^0-9]{0,8}(?:10003|10004|10005|33004)\b|"code"\s*:\s*(?:-2014|-2015|-1022)\b|"s?code"\s*:\s*"?(?:50111|50113|50119)"?\b/i

function hasCcxtAuthErrorName(obj: object): boolean {
  const ownName = (obj as { name?: unknown }).name
  if (typeof ownName === 'string' && CCXT_AUTH_ERROR_NAMES.has(ownName)) return true
  let proto: unknown = obj
  for (let depth = 0; depth < 8 && proto && typeof proto === 'object'; depth++) {
    const ctorName = (proto as { constructor?: { name?: unknown } }).constructor?.name
    if (typeof ctorName === 'string' && CCXT_AUTH_ERROR_NAMES.has(ctorName)) return true
    if (proto === Error.prototype || proto === Object.prototype) break
    proto = Object.getPrototypeOf(proto)
  }
  return false
}

export function isCcxtAuthError(err: unknown): boolean {
  const seen = new Set<unknown>()
  let cur: unknown = err
  for (let depth = 0; depth < 8 && cur != null && !seen.has(cur); depth++) {
    seen.add(cur)
    if (typeof cur === 'object') {
      if ((cur as { code?: unknown }).code === 'AUTH') return true
      if (hasCcxtAuthErrorName(cur)) return true
      const retCode = (cur as { retCode?: unknown }).retCode
      if (
        retCode === 10003 ||
        retCode === 10004 ||
        retCode === 10005 ||
        retCode === 33004 ||
        retCode === '10003' ||
        retCode === '10004' ||
        retCode === '10005' ||
        retCode === '33004'
      ) {
        return true
      }
      const msg = cur instanceof Error
        ? cur.message
        : typeof (cur as { message?: unknown }).message === 'string'
          ? (cur as { message: string }).message
          : ''
      if (msg && CCXT_AUTH_MESSAGE_RE.test(msg)) return true
      cur = (cur as { cause?: unknown }).cause
      continue
    }
    if (typeof cur === 'string' && CCXT_AUTH_MESSAGE_RE.test(cur)) return true
    break
  }
  return false
}

export function normalizeCcxtBrokerError(err: unknown, capturedAuthErr?: unknown): unknown {
  if (isCcxtAuthError(err)) {
    if (err instanceof PluginBrokerError && err.code === 'AUTH') return err
    const msg = err instanceof Error ? err.message : String(err)
    const authErr = new PluginBrokerError('AUTH', msg)
    if (err instanceof Error) authErr.cause = err
    return authErr
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (capturedAuthErr && /no wallet balance readable/i.test(msg) && isCcxtAuthError(capturedAuthErr)) {
    const authMsg = capturedAuthErr instanceof Error ? capturedAuthErr.message : String(capturedAuthErr)
    const authErr = new PluginBrokerError('AUTH', authMsg)
    if (capturedAuthErr instanceof Error) authErr.cause = capturedAuthErr
    return authErr
  }
  return err
}

export function wrapCcxtBrokerForAuth<T extends object>(rawBroker: T): T {
  let recentExchangeAuthError: unknown = null
  const maybeExchange = (rawBroker as { exchange?: Record<string, unknown> }).exchange
  if (maybeExchange && typeof maybeExchange['fetchBalance'] === 'function') {
    const origFetchBalance = (maybeExchange['fetchBalance'] as (...args: unknown[]) => Promise<unknown>).bind(maybeExchange)
    maybeExchange['fetchBalance'] = async (...args: unknown[]) => {
      try {
        return await origFetchBalance(...args)
      } catch (err) {
        if (isCcxtAuthError(err)) recentExchangeAuthError = err
        throw err
      }
    }
  }

  return new Proxy(rawBroker, {
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver)
      if (typeof val !== 'function') return val
      return (...args: unknown[]) => {
        recentExchangeAuthError = null
        try {
          const out = val.apply(target, args)
          if (out && typeof (out as PromiseLike<unknown>).then === 'function') {
            return (out as Promise<unknown>).catch((err: unknown) => {
              const captured = recentExchangeAuthError
              recentExchangeAuthError = null
              throw normalizeCcxtBrokerError(err, captured)
            })
          }
          return out
        } catch (err) {
          const captured = recentExchangeAuthError
          recentExchangeAuthError = null
          throw normalizeCcxtBrokerError(err, captured)
        }
      }
    },
  })
}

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

if (!process.env['VITEST'] || process.env['OPENALICE_BROKER_PROTOCOL']) {
  serveWrappedBrokerClass({
    describe: () => CCXT_DESCRIBE,
    createInstance: async ({ accountId, label, keyless, config }) => {
      const [{ CcxtBroker }, { hydrateWireOrder }, { default: Decimal }] = await Promise.all([
        import('./CcxtBroker.ts'),
        import('../_shared.ts'),
        import('decimal.js'),
      ])
      const rawBroker = CcxtBroker.fromConfig({
        id: accountId,
        label,
        brokerConfig: { ...config, keyless: Boolean(keyless) },
      }) as unknown as LegacyBrokerLike
      const broker = wrapCcxtBrokerForAuth(rawBroker)
      return {
        broker,
        hydrateOrder: (raw) => hydrateWireOrder(raw) as unknown as Record<string, unknown>,
        hydrateQuantity: (raw) => new Decimal(raw),
      }
    },
  })
}
