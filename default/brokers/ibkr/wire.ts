/**
 * Dynamic IBKR TWS wire loader:
 * - In packaged releases (Electron / Bun standalone CLI), loads `./vendor/ibkr-wire.mjs`
 *   pre-bundled during `prebuild` so zero external `node_modules` are needed on disk.
 * - In source/dev checkouts before `prebuild`, falls back directly to `@traderalice/ibkr`
 *   and `decimal.js` from the workspace.
 */

import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import type * as IbkrTypes from '@traderalice/ibkr'
import type DecimalType from 'decimal.js'

type IbkrWireModule = typeof IbkrTypes & { Decimal: typeof DecimalType }

const vendorPath = join(dirname(fileURLToPath(import.meta.url)), 'vendor', 'ibkr-wire.mjs')

const mod: IbkrWireModule = existsSync(vendorPath)
  ? ((await import(pathToFileURL(vendorPath).href)) as unknown as IbkrWireModule)
  : {
      ...(await import('@traderalice/ibkr')),
      Decimal: (await import('decimal.js')).default,
    }

export type Decimal = DecimalType
export type EClient = IbkrTypes.EClient
export type Contract = IbkrTypes.Contract
export type ContractDescription = IbkrTypes.ContractDescription
export type ContractDetails = IbkrTypes.ContractDetails
export type Order = IbkrTypes.Order
export type OrderState = IbkrTypes.OrderState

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
