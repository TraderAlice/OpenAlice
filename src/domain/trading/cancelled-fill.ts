import Decimal from 'decimal.js'
import type { OperationResult } from './git/types.js'

/** Cancellation ends the order, but doesn't undo an execution reported at sync. */
export function hasCancelledFill(result: OperationResult): boolean {
  if (result.action !== 'syncOrders' || result.status !== 'cancelled' || !result.success) return false
  if (!result.filledQty || !result.filledPrice) return false
  try {
    const qty = new Decimal(result.filledQty)
    const price = new Decimal(result.filledPrice)
    return qty.isFinite() && qty.gt(0) && price.isFinite() && price.gt(0)
  } catch {
    // An invalid decimal on a cancellation isn't evidence of an execution.
    return false
  }
}
