import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { isSettlementMethod, settlementRefusal, PAYABLE_TO, type SettlementMethod } from '@/lib/settlement'
import { isOpeningStock } from '@/lib/opening-stock'

/**
 * POST   /api/accounting/receipts/[txId]   record how goods received WITHOUT a PO were paid
 * DELETE /api/accounting/receipts/[txId]   take it back (entered by mistake)
 *
 * Body: { method, reference?, date, amount, settled_to? } — the same choices
 * as on a purchase order (lib/settlement). Only for a posted goods receipt of
 * this company that belongs to no order and isn't opening stock.
 *
 * Restricted to: owner, finance, procurement (as recording a PO invoice).
 */

const NOT_SET_UP = 'This isn’t switched on yet. Run scripts/migrate-receipt-settlements.sql in Supabase.'

async function loadReceipt(supabase: ReturnType<typeof createServiceClient>, orgId: string, txId: string) {
  const { data: tx } = await supabase
    .from('inventory_transactions')
    .select('id, transaction_type, status, reference_no, related_po_id, quantity, unit_cost, total_cost')
    .eq('id', txId)
    .eq('org_id', orgId)
    .eq('status', 'posted')   // a draft hasn't received anything yet
    .maybeSingle()
  if (!tx) return { error: NextResponse.json({ error: 'Receipt not found (only posted receipts can be settled).' }, { status: 404 }) }
  if (tx.transaction_type !== 'purchase') {
    return { error: NextResponse.json({ error: 'Only a goods receipt can be settled.' }, { status: 409 }) }
  }
  if (isOpeningStock(tx)) {
    return { error: NextResponse.json({ error: 'That is opening stock — nothing is owed for it.' }, { status: 409 }) }
  }
  // On an order: settle it on the purchase order instead.
  let onOrder = !!tx.related_po_id
  if (!onOrder && tx.reference_no) {
    const { count } = await supabase.from('purchase_orders').select('id', { count: 'exact', head: true })
      .eq('org_id', orgId).eq('po_number', tx.reference_no)
    onOrder = !!count
  }
  if (onOrder) {
    return { error: NextResponse.json({ error: 'This receipt is on a purchase order — record the invoice or payment on the order.' }, { status: 409 }) }
  }
  return { tx }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ txId: string }> }) {
  const auth = await requireAnyRole('owner', 'finance', 'procurement')
  if (auth.error) return auth.error

  const { txId } = await params
  let body: any
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const method: SettlementMethod = body.method
  if (!isSettlementMethod(method)) return NextResponse.json({ error: 'Choose how this was paid.' }, { status: 400 })
  const refused = settlementRefusal({ method, reference: body.reference, date: body.date, amount: body.amount, settledTo: body.settled_to })
  if (refused) return NextResponse.json({ error: refused }, { status: 400 })

  const supabase = createServiceClient()
  const found = await loadReceipt(supabase, auth.orgId, txId)
  if (found.error) return found.error

  const row = {
    org_id:         auth.orgId,
    transaction_id: txId,
    method,
    settled_to:     method === 'invoice' || method === 'cash' ? null : (String(body.settled_to ?? '').trim() || null),
    reference:      String(body.reference ?? '').trim() || null,
    settled_on:     String(body.date).slice(0, 10),
    amount:         Math.round(Number(body.amount) * 100) / 100,
    created_by:     auth.userId,
  }
  const { data, error } = await supabase
    .from('receipt_settlements')
    .upsert(row, { onConflict: 'transaction_id' })
    .select('transaction_id, method, settled_to, reference, settled_on, amount')
    .single()
  if (error) {
    if (/receipt_settlements|relation .* does not exist|schema cache/i.test(error.message ?? '')) {
      return NextResponse.json({ error: NOT_SET_UP }, { status: 503 })
    }
    console.error('[POST /api/accounting/receipts/:txId]', error.message)
    return NextResponse.json({ error: 'Could not save. Please try again.' }, { status: 500 })
  }

  const tx = found.tx as any
  const received = Math.round(Math.abs(Number(tx.total_cost ?? Number(tx.quantity) * Number(tx.unit_cost ?? 0))) * 100) / 100
  return NextResponse.json({
    data: { ...data, amount: Number(data.amount), received, variance: Math.round((Number(data.amount) - received) * 100) / 100, payable_to: PAYABLE_TO[method] },
  })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ txId: string }> }) {
  const auth = await requireAnyRole('owner', 'finance', 'procurement')
  if (auth.error) return auth.error

  const { txId } = await params
  const supabase = createServiceClient()
  const { error } = await supabase.from('receipt_settlements').delete().eq('transaction_id', txId).eq('org_id', auth.orgId)
  if (error) return NextResponse.json({ error: 'Could not remove it. Please try again.' }, { status: 500 })
  return NextResponse.json({ success: true })
}
