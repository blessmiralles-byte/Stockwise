import { describe, it, expect } from 'vitest'
import { buildLedger } from '@/lib/ledger'

const p = { id: 'p1' }
const mv = (type: string, quantity: number, unit_cost = 2) =>
  ({ transaction_type: type, quantity, unit_cost, total_cost: quantity * unit_cost, product: p })

describe('stock ledger', () => {
  it('running balance and totals cover the whole history, beyond the old 500-row cap', () => {
    // 600 receipts of 1, then 100 issues of 1: on hand 500.
    const history = [
      ...Array.from({ length: 600 }, () => mv('purchase', 1)),
      ...Array.from({ length: 100 }, () => mv('consumption', 1)),
    ]
    const { rows, totals, totalsByType } = buildLedger(history)
    expect(rows).toHaveLength(700)
    expect(rows[699].running_balance).toBe(500)
    expect(rows[699].running_value).toBe(1000)
    expect(totals).toEqual({ qty_in: 600, qty_out: 100, value_in: 1200, value_out: 200, movements: 700 })
    expect(totalsByType.purchase.qty_in).toBe(600)
    expect(totalsByType.consumption.qty_out).toBe(100)
    // What the old route returned: the first 500 rows only — balance 500, no issues at all.
    const old = buildLedger(history.slice(0, 500))
    expect(old.rows.at(-1)!.running_balance).toBe(500)
    expect(old.totals.qty_out).toBe(0)
  })

  it('transfers move nothing; adjustments count by sign; value never goes negative', () => {
    const { rows, totals } = buildLedger([
      mv('purchase', 10, 5),
      mv('transfer', 4, 5),
      mv('adjustment', -3, 5),
      mv('adjustment', 1, 5),
    ])
    expect(rows.map(r => r.running_balance)).toEqual([10, 10, 7, 8])
    expect(totals.qty_in).toBe(11)
    expect(totals.qty_out).toBe(3)
    expect(rows.every(r => r.running_value >= 0)).toBe(true)
  })
})
