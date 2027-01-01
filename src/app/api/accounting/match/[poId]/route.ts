import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { isSettlementMethod, settlementRefusal, settlementMethodOf, PAYABLE_TO, type SettlementMethod } from '@/lib/settlement'

/**
 * POST /api/accounting/match/[poId]
 *
 * Record how a purchase order was paid, for three-way match.
 * Body: { method?, invoice_no, invoice_date, invoice_amount, settled_to? }
 *
 *   method        'invoice' (default) | 'reimbursement' | 'company_card' | 'cash' | 'other'
 *   invoice_no    the vendor's invoice number — or, for the other methods, the
 *                 receipt number (optional)
 *   invoice_date  invoice date, or the day it was paid
 *   invoice_amount
 *   settled_to    who is reimbursed (reimbursement), which card (company_card),
 *                 how it was paid (other)
 *
 * Not every purchase gets a vendor invoice (lib/settlement): without the other
 * methods such an order stayed "received, not invoiced" for ever.
 *
 * Restricted to: owner, finance, procurement
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ poId: string }> }) {
  const auth = await requireAnyRole('owner', 'finance', 'procurement')
  if (auth.error) return auth.error

  const { poId } = await params
  let body: any
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const method: SettlementMethod = body.method == null ? 'invoice' : body.method
  if (!isSettlementMethod(method)) return NextResponse.json({ error: 'Choose how this was paid.' }, { status: 400 })
  const refused = settlementRefusal({
    method, reference: body.invoice_no, date: body.invoice_date, amount: body.invoice_amount, settledTo: body.settled_to,
  })
  if (refused) return NextResponse.json({ error: refused }, { status: 400 })

  const supabase = createServiceClient()

  const { data, error } = await supabase
    .from('purchase_orders')
    .update({
      supplier_invoice_no:     String(body.invoice_no ?? '').trim() || null,
      supplier_invoice_date:   body.invoice_date,
      supplier_invoice_amount: Number(body.invoice_amount),
      settlement_method:       method,
      settled_to:              method === 'invoice' || method === 'cash' ? null : (String(body.settled_to ?? '').trim() || null),
    })
    .eq('id', poId)
    .eq('org_id', auth.orgId)
    .select(`
      id, po_number, status,
      supplier_invoice_no, supplier_invoice_date, supplier_invoice_amount, settlement_method, settled_to,
      lines:purchase_order_lines(quantity_ordered, quantity_received, unit_cost)
    `)
    .single()

  if (error || !data) {
    if (error && /settlement_method|settled_to/.test(error.message ?? '')) {
      return NextResponse.json({ error: 'Payment methods other than an invoice aren’t switched on yet. Run scripts/migrate-settlement.sql in Supabase.' }, { status: 503 })
    }
    return NextResponse.json({ error: 'Purchase order not found' }, { status: 404 })
  }

  // Compute match status
  const po = data as any
  const lines = (po.lines ?? []) as any[]
  const grn_amount = lines.reduce((s: number, l: any) => s + l.quantity_received * l.unit_cost, 0)
  const variance   = po.supplier_invoice_amount - grn_amount
  const matched    = Math.abs(variance) <= 0.01

  return NextResponse.json({
    data: {
      po_number:      po.po_number,
      method:         settlementMethodOf(po),
      settled_to:     po.settled_to,
      payable_to:     PAYABLE_TO[settlementMethodOf(po)],
      invoice_no:     po.supplier_invoice_no,
      invoice_date:   po.supplier_invoice_date,
      invoice_amount: po.supplier_invoice_amount,
      grn_amount,
      variance,
      match_status:   matched ? 'matched' : variance > 0 ? 'over_invoiced' : 'under_invoiced',
    },
  })
}

/**
 * DELETE /api/accounting/match/[poId]
 * Remove the recorded invoice / payment from a PO (e.g. entered by mistake).
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ poId: string }> }) {
  const auth = await requireAnyRole('owner', 'finance', 'procurement')
  if (auth.error) return auth.error

  const { poId } = await params
  const supabase  = createServiceClient()

  const { error } = await supabase
    .from('purchase_orders')
    .update({ supplier_invoice_no: null, supplier_invoice_date: null, supplier_invoice_amount: null, settlement_method: null, settled_to: null })
    .eq('id', poId)
    .eq('org_id', auth.orgId)

  if (error) return NextResponse.json({ error: 'Failed to clear invoice' }, { status: 500 })
  return NextResponse.json({ success: true })
}
