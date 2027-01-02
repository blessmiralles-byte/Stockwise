import { describe, it, expect } from 'vitest'
import { isOpeningStock } from '@/lib/opening-stock'
import { summariseReceipts, describeReceiptSettlement, type UnlinkedReceipt } from '@/lib/receipt-settlements'
import { inventoryPosting, ACCOUNTS, postingReference } from '@/lib/journal-mapping'

describe('opening stock', () => {
  it('is recognised by the references the app writes', () => {
    expect(isOpeningStock({ transaction_type: 'purchase', reference_no: 'Opening stock' })).toBe(true)
    expect(isOpeningStock({ transaction_type: 'purchase', reference_no: 'SAMPLE-OPENING' })).toBe(true)
    expect(isOpeningStock({ transaction_type: 'purchase', reference_no: ' opening STOCK ' })).toBe(true)
  })
  it('an ordinary purchase is not', () => {
    expect(isOpeningStock({ transaction_type: 'purchase', reference_no: 'R-1043' })).toBe(false)
    expect(isOpeningStock({ transaction_type: 'purchase', reference_no: null })).toBe(false)
    expect(isOpeningStock({ transaction_type: 'consumption', reference_no: 'Opening stock' })).toBe(false)
  })
  it('posts to Opening Balance Equity, not GR/IR (nobody will invoice it)', () => {
    const p = inventoryPosting({ transaction_type: 'purchase', quantity: 5, reference_no: 'Opening stock' })
    expect(p).toEqual({ type: 'Opening Stock', debit_account: ACCOUNTS.inventory, credit_account: 'Opening Balance Equity' })
  })
  it('a store purchase still goes to GR/IR until it is invoiced or paid', () => {
    expect(inventoryPosting({ transaction_type: 'purchase', quantity: 5, reference_no: 'R-1' }).credit_account).toBe(ACCOUNTS.grIrClearing)
  })
})

describe('receipts without a purchase order', () => {
  const r = (id: string, value: number, settled = false): UnlinkedReceipt => ({
    id, created_at: '2027-01-02T00:00:00Z', reference_no: null, notes: null, quantity: 1, unit_cost: value, value,
    product: null, location: null,
    settlement: settled ? { transaction_id: id, method: 'cash', settled_to: null, reference: 'R-9', settled_on: '2027-01-02', amount: value } : null,
  })
  it('adds up what is still waiting to be invoiced or paid', () => {
    expect(summariseReceipts([r('a', 40), r('b', 60.5), r('c', 100, true)])).toEqual({
      receipts_waiting: 2, receipts_to_accrue: 100.5, receipts_settled: 1,
    })
  })
  it('describes a settlement the same way as on a purchase order', () => {
    expect(describeReceiptSettlement({ transaction_id: 'x', method: 'reimbursement', settled_to: 'Maria', reference: 'R-12', settled_on: '2027-01-02', amount: 5 }))
      .toBe('Reimbursement to Maria · R-12')
    expect(describeReceiptSettlement(null)).toBe(null)
  })
  it('the accounting guide lists opening stock', () => {
    expect(postingReference().map(p => p.event)).toContain('Opening Stock')
  })
})
