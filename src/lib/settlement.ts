/**
 * How a purchase order's goods were paid for.
 *
 * Usually a vendor invoice arrives and is recorded against the order (three-way
 * match). Small businesses often pay some other way and never get an invoice:
 * someone pays and is reimbursed, it goes on the company card, or it comes out
 * of petty cash. Without a way to say so, the order sat in "Received, not
 * invoiced" forever and its GR/IR accrual never cleared.
 *
 * The amount, date and reference are stored in the same three purchase-order
 * columns as an invoice (supplier_invoice_amount / _date / _no), so every
 * report that asks "has this been settled, for how much?" keeps working;
 * `settlement_method` says what kind of settlement it was and therefore which
 * account it clears to. Pure: used by the routes, the journals and the page.
 */

export const SETTLEMENT_METHODS = ['invoice', 'reimbursement', 'company_card', 'cash', 'other'] as const
export type SettlementMethod = typeof SETTLEMENT_METHODS[number]

export const isSettlementMethod = (v: unknown): v is SettlementMethod =>
  typeof v === 'string' && (SETTLEMENT_METHODS as readonly string[]).includes(v)

/** A missing method means an ordinary vendor invoice (every row before this existed). */
export const settlementMethodOf = (po: { settlement_method?: string | null }): SettlementMethod =>
  isSettlementMethod(po.settlement_method) ? po.settlement_method : 'invoice'

export const SETTLEMENT_LABEL: Record<SettlementMethod, string> = {
  invoice:       'Vendor invoice',
  reimbursement: 'Reimbursement',
  company_card:  'Company card',
  cash:          'Cash / petty cash',
  other:         'Other',
}

/** What the screen calls each field for a method. */
export const SETTLEMENT_FIELDS: Record<SettlementMethod, { reference: string; date: string; amount: string; settledTo?: string }> = {
  invoice:       { reference: 'Invoice No.',          date: 'Invoice Date', amount: 'Invoice Amount' },
  reimbursement: { reference: 'Receipt No. (optional)', date: 'Paid on',    amount: 'Amount paid', settledTo: 'Reimburse to' },
  company_card:  { reference: 'Receipt No. (optional)', date: 'Paid on',    amount: 'Amount charged', settledTo: 'Card (optional)' },
  cash:          { reference: 'Receipt No. (optional)', date: 'Paid on',    amount: 'Amount paid' },
  other:         { reference: 'Reference (optional)',   date: 'Paid on',    amount: 'Amount paid', settledTo: 'How it was paid' },
}

/** Who the money is owed to once it's recorded — what an accounting feed should do with it. */
export type PayableTo = 'vendor' | 'staff' | 'card' | 'none'
export const PAYABLE_TO: Record<SettlementMethod, PayableTo> = {
  invoice:       'vendor',   // a bill to pay the vendor
  reimbursement: 'staff',    // the person who paid is owed it
  company_card:  'card',     // cleared when the card statement is paid
  cash:          'none',     // already paid
  other:         'none',
}

export interface SettlementInput {
  method:     SettlementMethod
  reference?: string | null
  date?:      string | null
  amount?:    number | string | null
  settledTo?: string | null
}

/** Why a settlement can't be saved, or null if it can. */
export function settlementRefusal(s: SettlementInput): string | null {
  if (!isSettlementMethod(s.method)) return 'Choose how this was paid.'
  if (s.method === 'invoice' && !String(s.reference ?? '').trim()) return 'Enter the invoice number.'
  if (!s.date || !/^\d{4}-\d{2}-\d{2}/.test(String(s.date))) return s.method === 'invoice' ? 'Enter the invoice date.' : 'Enter the date it was paid.'
  const amount = Number(s.amount)
  if (s.amount === '' || s.amount == null || !Number.isFinite(amount) || amount < 0) return 'Enter the amount.'
  if (s.method === 'reimbursement' && !String(s.settledTo ?? '').trim()) return 'Enter who is being reimbursed.'
  if (s.method === 'other' && !String(s.settledTo ?? '').trim()) return 'Say how it was paid.'
  return null
}

/** One line for journals and lists: "Reimbursement to Maria · R-1043". */
export function describeSettlement(po: { settlement_method?: string | null; settled_to?: string | null; supplier_invoice_no?: string | null }): string {
  const m = settlementMethodOf(po)
  const to = po.settled_to?.trim()
  const ref = po.supplier_invoice_no?.trim()
  const head = m === 'invoice' ? `Vendor invoice${ref ? ` ${ref}` : ''}`
    : m === 'reimbursement' ? `Reimbursement${to ? ` to ${to}` : ''}`
    : m === 'company_card' ? `Company card${to ? ` (${to})` : ''}`
    : m === 'cash' ? 'Cash / petty cash'
    : `Paid: ${to || 'other'}`
  return m !== 'invoice' && ref ? `${head} · ${ref}` : head
}
