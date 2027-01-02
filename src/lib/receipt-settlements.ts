import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllPaged, selectAll, selectAllIn } from '@/lib/fetch-paged'
import { describeSettlement, type SettlementMethod } from '@/lib/settlement'
import { isOpeningStock } from '@/lib/opening-stock'

/**
 * Goods received WITHOUT a purchase order, and how each was paid.
 *
 * A receipt against an order is settled on the order (invoice, reimbursement…,
 * lib/settlement). A receipt with no order — a store run logged as a plain
 * "Purchase" — had nowhere to say so and sat in GR/IR Clearing for ever. Its
 * settlement lives in receipt_settlements (scripts/migrate-receipt-settlements.sql).
 *
 * Opening stock is also recorded as a purchase, but nobody is owed for it:
 * it is posted to Opening Balance Equity (lib/journal-mapping) and is never
 * listed here as waiting for payment.
 */

export { isOpeningStock }

export interface ReceiptSettlement {
  transaction_id: string
  method: SettlementMethod
  settled_to: string | null
  reference: string | null
  settled_on: string
  amount: number
}

export interface UnlinkedReceipt {
  id: string
  created_at: string
  reference_no: string | null
  notes: string | null
  quantity: number
  unit_cost: number
  /** Value received, at the cost it was recorded at. */
  value: number
  product: { id: string; sku: string | null; name: string | null; unit_of_measure: string | null } | null
  location: string | null
  settlement: ReceiptSettlement | null
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Posted goods receipts since `since` that belong to no purchase order and
 * aren't opening stock, each with its settlement (if any).
 *
 * A receipt belongs to an order when it carries related_po_id, or its
 * reference is one of the company's PO numbers (the receiving screen writes
 * the PO number there).
 */
export async function loadUnlinkedReceipts(
  supabase: SupabaseClient, orgId: string, since: string,
): Promise<{ rows: UnlinkedReceipt[]; truncated: boolean; error: unknown; settlementsReady: boolean }> {
  const [txRes, poRes] = await Promise.all([
    fetchAllPaged<any>((from, to) => supabase
      .from('inventory_transactions')
      .select(`
        id, created_at, reference_no, notes, quantity, unit_cost, total_cost, related_po_id,
        product:products(id, sku, name, unit_of_measure),
        to_location:locations!inventory_transactions_to_location_id_fkey(name)
      `)
      .eq('org_id', orgId)
      .eq('status', 'posted')
      .eq('transaction_type', 'purchase')
      .is('related_po_id', null)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)),
    selectAll(() => supabase.from('purchase_orders').select('po_number').eq('org_id', orgId).order('id')),
  ])
  if (txRes.error) return { rows: [], truncated: false, error: txRes.error, settlementsReady: true }

  const poNumbers = new Set((poRes.rows as { po_number: string }[]).map(p => p.po_number))
  const candidates = txRes.rows.filter((t: any) =>
    !(t.reference_no && poNumbers.has(t.reference_no)) && !isOpeningStock({ reference_no: t.reference_no }))

  // Their settlements. Before the migration the table is missing: report
  // everything as unsettled rather than failing the page.
  const { rows: settled, error: sErr } = await selectAllIn<any>(candidates.map((t: any) => t.id), c => supabase
    .from('receipt_settlements')
    .select('transaction_id, method, settled_to, reference, settled_on, amount')
    .eq('org_id', orgId)
    .in('transaction_id', c)
    .order('id'))
  const byTx = new Map((sErr ? [] : settled).map((s: any) => [s.transaction_id, { ...s, amount: Number(s.amount) } as ReceiptSettlement]))

  const rows: UnlinkedReceipt[] = candidates.map((t: any) => {
    const qty = Math.abs(Number(t.quantity)) || 0
    const cost = Number(t.unit_cost ?? 0)
    return {
      id: t.id, created_at: t.created_at, reference_no: t.reference_no ?? null, notes: t.notes ?? null,
      quantity: qty, unit_cost: cost,
      value: round2(Math.abs(Number(t.total_cost ?? qty * cost))),
      product: t.product ?? null,
      location: t.to_location?.name ?? null,
      settlement: byTx.get(t.id) ?? null,
    }
  })
  // A receipt at no cost put nothing into GR/IR, so there is nothing to clear:
  // listing it as "waiting" would only be clutter (unless someone settled it anyway).
  return { rows: rows.filter(r => r.value > 0 || r.settlement), truncated: txRes.truncated, error: null, settlementsReady: !sErr }
}

export interface SettledReceipt {
  settlement_id: string
  transaction_id: string
  date: string
  method: SettlementMethod
  description: string
  reference: string
  /** What was received, at the cost recorded — the GR/IR amount to clear. */
  received: number
  /** What was paid. */
  paid: number
  product_name: string | null
  product_sku: string | null
}

/**
 * Settlements of receipts-without-an-order dated within [from, to] (days), for
 * the journals: each clears its receipt's GR/IR into the account for how it
 * was paid. Empty (not an error) before the migration has been run.
 */
export async function loadSettledReceipts(
  supabase: SupabaseClient, orgId: string, from: string, to: string,
): Promise<SettledReceipt[]> {
  const { rows, error } = await selectAll(() => supabase
    .from('receipt_settlements')
    .select(`
      id, transaction_id, method, settled_to, reference, settled_on, amount,
      tx:inventory_transactions!inner(quantity, unit_cost, total_cost, reference_no, status, product:products(sku, name))
    `)
    .eq('org_id', orgId)
    .gte('settled_on', from)
    .lte('settled_on', to)
    .order('settled_on')
    .order('id'))
  if (error) return []
  return (rows as any[])
    .filter(r => r.tx?.status === 'posted')
    .map(r => {
      const qty = Math.abs(Number(r.tx.quantity)) || 0
      const s: ReceiptSettlement = { transaction_id: r.transaction_id, method: r.method, settled_to: r.settled_to, reference: r.reference, settled_on: r.settled_on, amount: Number(r.amount) }
      return {
        settlement_id: r.id,
        transaction_id: r.transaction_id,
        date: String(r.settled_on).slice(0, 10),
        method: r.method,
        description: describeReceiptSettlement(s) ?? '',
        reference: r.reference || r.tx.reference_no || 'Receipt',
        received: round2(Math.abs(Number(r.tx.total_cost ?? qty * Number(r.tx.unit_cost ?? 0)))),
        paid: round2(Number(r.amount)),
        product_name: r.tx.product?.name ?? null,
        product_sku: r.tx.product?.sku ?? null,
      }
    })
}

/** "Reimbursement to Maria · R-12" for a receipt's settlement (same wording as a PO's). */
export function describeReceiptSettlement(s: ReceiptSettlement | null): string | null {
  if (!s) return null
  return describeSettlement({ settlement_method: s.method, settled_to: s.settled_to, supplier_invoice_no: s.reference })
}

/** Split into waiting / settled, with what is still to accrue. Pure. */
export function summariseReceipts(rows: UnlinkedReceipt[]) {
  const waiting = rows.filter(r => !r.settlement)
  return {
    receipts_waiting: waiting.length,
    receipts_to_accrue: round2(waiting.reduce((s, r) => s + r.value, 0)),
    receipts_settled: rows.length - waiting.length,
  }
}
