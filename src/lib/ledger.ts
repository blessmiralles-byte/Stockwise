import { movementEffect } from '@/lib/stock-direction'

/**
 * The stock ledger for one item (or a company): every movement oldest-first,
 * each with the running quantity and value after it, plus debit/credit totals.
 *
 * It must see the WHOLE history: a running balance built from part of it is
 * wrong from the first missing row on. The route reads every row a page at a
 * time and then shows only the newest ones; the balances and totals here are
 * always computed over everything it read.
 */

export interface LedgerInputRow {
  transaction_type: string
  quantity: number
  unit_cost?: number | null
  total_cost?: number | null
  product?: { id?: string } | null
  [k: string]: unknown
}

export interface LedgerTotals { qty_in: number; qty_out: number; value_in: number; value_out: number; movements: number }

export type LedgerRow<T> = T & {
  qty_in: number; qty_out: number; value_in: number; value_out: number
  running_balance: number; running_value: number
}

const zero = (): LedgerTotals => ({ qty_in: 0, qty_out: 0, value_in: 0, value_out: 0, movements: 0 })

/** Rows sent to the browser. Balances and totals still cover the full history. */
export const LEDGER_DISPLAY_LIMIT = 1000

export function buildLedger<T extends LedgerInputRow>(oldestFirst: T[]): {
  rows: LedgerRow<T>[]
  totals: LedgerTotals
  totalsByType: Record<string, LedgerTotals>
} {
  const runningBalance: Record<string, number> = {}
  const runningValue: Record<string, number> = {}
  const totals = zero()
  const totalsByType: Record<string, LedgerTotals> = {}

  const rows = oldestFirst.map(t => {
    const pid = t.product?.id ?? 'unknown'
    // In, out or neither comes from one place (lib/stock-direction). A transfer
    // moves stock between locations and leaves the item's total where it was.
    const eff = movementEffect(t.transaction_type, t.quantity)
    const isOut = eff.stock < 0
    const isIn  = eff.stock > 0
    const absQty = Math.abs(t.quantity)
    // total_cost is signed (quantity * unit_cost) and quantity can be negative
    // for adjustments — take the magnitude so an outbound never *adds* value.
    const txValue = Math.abs(Number(t.total_cost ?? (t.quantity * (t.unit_cost ?? 0))))
    runningBalance[pid] = (runningBalance[pid] ?? 0) + eff.stock * absQty
    runningValue[pid] = Math.max(0, (runningValue[pid] ?? 0) + eff.stock * txValue)

    const line = {
      qty_in:    isIn ? absQty : 0,
      qty_out:   isOut ? absQty : 0,
      value_in:  isIn ? txValue : 0,
      value_out: isOut ? txValue : 0,
    }
    const byType = (totalsByType[t.transaction_type] ??= zero())
    for (const k of Object.keys(line) as (keyof typeof line)[]) { totals[k] += line[k]; byType[k] += line[k] }
    totals.movements++; byType.movements++

    return { ...t, ...line, running_balance: runningBalance[pid], running_value: runningValue[pid] }
  })

  return { rows, totals, totalsByType }
}
