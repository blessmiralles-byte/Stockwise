import { describe, it, expect } from 'vitest'
import { settlementRefusal, settlementMethodOf, describeSettlement, PAYABLE_TO, SETTLEMENT_METHODS } from '@/lib/settlement'
import { invoiceReceiptPosting, ppvPosting, ACCOUNTS, postingReference } from '@/lib/journal-mapping'
import { receivedNotInvoiced, type Po } from '@/lib/procurement-reports'

describe('how a purchase order was paid', () => {
  it('an order with no method recorded is a vendor invoice (every older row)', () => {
    expect(settlementMethodOf({})).toBe('invoice')
    expect(settlementMethodOf({ settlement_method: null })).toBe('invoice')
    expect(settlementMethodOf({ settlement_method: 'nonsense' })).toBe('invoice')
    expect(settlementMethodOf({ settlement_method: 'reimbursement' })).toBe('reimbursement')
  })

  it('a vendor invoice needs its number; the other ways do not', () => {
    expect(settlementRefusal({ method: 'invoice', date: '2027-01-02', amount: 10 })).toMatch(/invoice number/)
    expect(settlementRefusal({ method: 'cash', date: '2027-01-02', amount: 10 })).toBe(null)
    expect(settlementRefusal({ method: 'company_card', date: '2027-01-02', amount: 10 })).toBe(null)
  })

  it('a reimbursement says who is owed; "other" says how it was paid', () => {
    expect(settlementRefusal({ method: 'reimbursement', date: '2027-01-02', amount: 10 })).toMatch(/who is being reimbursed/)
    expect(settlementRefusal({ method: 'reimbursement', date: '2027-01-02', amount: 10, settledTo: 'Maria' })).toBe(null)
    expect(settlementRefusal({ method: 'other', date: '2027-01-02', amount: 10 })).toMatch(/how it was paid/)
  })

  it('every way needs a date and a real amount', () => {
    expect(settlementRefusal({ method: 'cash', amount: 10 })).toMatch(/date/)
    expect(settlementRefusal({ method: 'cash', date: '2027-01-02', amount: '' })).toMatch(/amount/)
    expect(settlementRefusal({ method: 'cash', date: '2027-01-02', amount: -1 })).toMatch(/amount/)
    expect(settlementRefusal({ method: 'cash', date: '2027-01-02', amount: 0 })).toBe(null)   // a free replacement
  })

  it('says who the money is owed to', () => {
    expect(PAYABLE_TO.invoice).toBe('vendor')
    expect(PAYABLE_TO.reimbursement).toBe('staff')
    expect(PAYABLE_TO.company_card).toBe('card')
    expect(PAYABLE_TO.cash).toBe('none')
  })

  it('describes itself in one line', () => {
    expect(describeSettlement({ supplier_invoice_no: 'INV-9' })).toBe('Vendor invoice INV-9')
    expect(describeSettlement({ settlement_method: 'reimbursement', settled_to: 'Maria', supplier_invoice_no: 'R-12' })).toBe('Reimbursement to Maria · R-12')
    expect(describeSettlement({ settlement_method: 'cash' })).toBe('Cash / petty cash')
    expect(describeSettlement({ settlement_method: 'other', settled_to: 'Bank transfer' })).toBe('Paid: Bank transfer')
  })
})

describe('the journal clears GR/IR into the right account', () => {
  it('a vendor invoice still goes to Accounts Payable', () => {
    expect(invoiceReceiptPosting()).toEqual({ type: 'Invoice Receipt', debit_account: ACCOUNTS.grIrClearing, credit_account: ACCOUNTS.accountsPayable })
  })
  it('each other way goes to its own account, never Accounts Payable', () => {
    expect(invoiceReceiptPosting('reimbursement').credit_account).toBe('Reimbursements Payable')
    expect(invoiceReceiptPosting('company_card').credit_account).toBe('Company Card Payable')
    expect(invoiceReceiptPosting('cash').credit_account).toBe('Cash')
    expect(invoiceReceiptPosting('other').credit_account).toBe('Other Payments')
    for (const m of SETTLEMENT_METHODS) expect(invoiceReceiptPosting(m).debit_account).toBe(ACCOUNTS.grIrClearing)
  })
  it('a price difference is booked against the same account as the payment', () => {
    expect(ppvPosting(true, 'reimbursement')).toMatchObject({ debit_account: ACCOUNTS.purchasePriceVariance, credit_account: 'Reimbursements Payable' })
    expect(ppvPosting(false, 'cash')).toMatchObject({ debit_account: 'Cash', credit_account: ACCOUNTS.purchasePriceVariance })
    expect(ppvPosting(true)).toMatchObject({ credit_account: ACCOUNTS.accountsPayable })
  })
  it('the in-app accounting guide lists every way', () => {
    const events = postingReference().map(r => r.event)
    for (const t of ['Invoice Receipt', 'Reimbursement', 'Company Card Purchase', 'Cash Purchase', 'Other Payment']) expect(events).toContain(t)
  })
})

describe('received, not invoiced', () => {
  const po = (o: Partial<Po>): Po => ({
    id: 'a', po_number: 'PO-1', status: 'received', created_at: '2026-12-01T00:00:00Z',
    supplier: { id: 'v', name: 'Hardware Store' }, lines: [{ quantity_ordered: 2, quantity_received: 2, unit_cost: 50 }], ...o,
  })
  it('an order reimbursed instead of invoiced is settled: nothing to accrue', () => {
    const { rows, summary } = receivedNotInvoiced([po({
      supplier_invoice_amount: 100, supplier_invoice_date: '2027-01-02', settlement_method: 'reimbursement', settled_to: 'Maria',
    })], new Map(), '2027-01-02')
    expect(summary.accrual).toBe(0)
    expect(rows[0]).toMatchObject({ state: 'matched', settlement_method: 'reimbursement', settlement: 'Reimbursement to Maria' })
  })
  it('an unsettled order is still accrued', () => {
    const { summary } = receivedNotInvoiced([po({})], new Map(), '2027-01-02')
    expect(summary.accrual).toBe(100)
  })
})
