/**
 * Dynamic IBKR TWS wire loader:
 * - In packaged releases (Electron / Bun standalone CLI), loads `./vendor/ibkr-wire.mjs`
 *   pre-bundled during `prebuild` so zero external `node_modules` are needed on disk.
 * - In source/dev checkouts before `prebuild`, falls back directly to `@traderalice/ibkr`
 *   and `decimal.js` from the workspace.
 */

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const vendorPath = join(dirname(fileURLToPath(import.meta.url)), 'vendor', 'ibkr-wire.mjs')

const mod = existsSync(vendorPath)
  ? await import('./vendor/ibkr-wire.mjs')
  : {
      ...(await import('@traderalice/ibkr')),
      Decimal: (await import('decimal.js')).default,
    }

export const Decimal = mod.Decimal
export const EClient = mod.EClient
export const DefaultEWrapper = mod.DefaultEWrapper
export const NO_VALID_ID = mod.NO_VALID_ID
export const TickTypeEnum = mod.TickTypeEnum
export const Contract = mod.Contract
export const ComboLeg = mod.ComboLeg
export const DeltaNeutralContract = mod.DeltaNeutralContract
export const Order = mod.Order
export const OrderCancel = mod.OrderCancel
export const OrderState = mod.OrderState
export const ContractDescription = mod.ContractDescription
export const ContractDetails = mod.ContractDetails
export const UNSET_DOUBLE = mod.UNSET_DOUBLE
export const UNSET_INTEGER = mod.UNSET_INTEGER
export const UNSET_DECIMAL = mod.UNSET_DECIMAL
