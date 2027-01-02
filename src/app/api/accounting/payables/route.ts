import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { dayRangeInZone, isIsoDay } from '@/lib/dates'
import { getOrgTimeZone } from '@/lib/org-timezone'
import { requireAuth } from '@/lib/api-auth'
import { apiKeyFromHeader } from '@/lib/api-keys'
import { authenticateApiKey } from '@/lib/api-keys-server'
import { selectAll } from '@/lib/fetch-paged'
import { settlementMethodOf, PAYABLE_TO } from '@/lib/settlement'
import { loadUnlinkedReceipts } from '@/lib/receipt-settlements'

/**
 * GET /api/accounting/payables
 *
 * Accounts Payable feed — open and partially-received purchase orders
 * with three-way match status: PO ordered vs GRN received vs AP invoice.
 *
 * Auth: session cookie OR a per-organization API key (Settings → API keys,
 * scope "accounting"): Authorization: Bearer stk_accounting_…
 *
 * Query params:
 *   status   all | open | matched | disputed   (default: all)
 *   from     YYYY-MM-DD  optional
 *   to       YYYY-MM-DD  optional
 *
 * Match status definitions:
 *   pending    — no GRN yet
 *   partial    — GRN received but not fully matched to invoice
 *   matched    — PO qty = GRN qty = invoice amount (within tolerance)
 *   over       — invoice amount > GRN value (over-invoiced)
 *   under      — invoice amount < GRN value (under-invoiced)
 *   no_invoice — goods received but no invoice recorded yet
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization')
  let orgId: string | null = null

  if (apiKeyFromHeader(authHeader)) {
    // The key decides the company; the plan must include the accounting feed.
    const key = await authenticateApiKey(authHeader, 'accounting', req.nextUrl.searchParams.get('org_id'))
    if (!key.ok) return key.error
    orgId = key.orgId
  } else {
    const auth = await requireAuth()
    if (auth.error) return auth.error
    if (!['owner', 'finance', 'procurement', 'admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Finance or Owner role required' }, { status: 403 })
    }
    orgId = auth.orgId
  }

  const { searchParams } = req.nextUrl
  const statusFilter = searchParams.get('status') ?? 'all'
  const from = searchParams.get('from')
  const to   = searchParams.get('to')

  const supabase = createServiceClient()
  const tz = await getOrgTimeZone(supabase, orgId)

  // Every purchase order in the range. It used to take the newest 200, so the
  // summary totals (PO value, received, invoiced) understated anything bigger.
  const { rows: pos } = await selectAll(() => {
    let query = supabase
      .from('purchase_orders')
      .select(`
        id, po_number, status, created_at, expected_date, notes,
        supplier_invoice_no, supplier_invoice_date, supplier_invoice_amount,
        settlement_method, settled_to,
        supplier:suppliers(id, name, email),
        lines:purchase_order_lines(
          id, quantity_ordered, quantity_received, unit_cost,
          product:products(id, sku, name, unit_of_measure)
        )
      `)
      .eq('org_id', orgId)
      .not('status', 'eq', 'cancelled')
    if (isIsoDay(from)) query = query.gte('created_at', dayRangeInZone(from, from, tz).fromTs)
    if (isIsoDay(to))   query = query.lte('created_at', dayRangeInZone(to, to, tz).toTs)
    return query.order('created_at', { ascending: false }).order('id')
  })

  const result = (pos ?? []).map((po: any) => {
    const lines       = (po.lines ?? []) as any[]
    const totalOrdered  = lines.reduce((s: number, l: any) => s + l.quantity_ordered * l.unit_cost, 0)
    const totalReceived = lines.reduce((s: number, l: any) => s + l.quantity_received * l.unit_cost, 0)
    const qtyOrdered    = lines.reduce((s: number, l: any) => s + l.quantity_ordered, 0)
    const qtyReceived   = lines.reduce((s: number, l: any) => s + l.quantity_received, 0)
    const invoiceAmt    = po.supplier_invoice_amount ?? null

    // Three-way match status
    let matchStatus: string
    const TOLERANCE = 0.01 // 1 cent tolerance for floating point

    if (qtyReceived === 0) {
      matchStatus = 'pending'
    } else if (invoiceAmt === null) {
      matchStatus = 'no_invoice'
    } else {
      const diff = Math.abs(invoiceAmt - totalReceived)
      if (diff <= TOLERANCE) {
        matchStatus = 'matched'
      } else if (invoiceAmt > totalReceived + TOLERANCE) {
        matchStatus = 'over_invoiced'
      } else {
        matchStatus = 'under_invoiced'
      }
    }

    return {
      id:                     po.id,
      po_number:              po.po_number,
      po_status:              po.status,
      created_at:             po.created_at,
      expected_date:          po.expected_date,
      supplier:               po.supplier ? { id: po.supplier.id, name: po.supplier.name, email: po.supplier.email } : null,

      // PO amounts
      po_amount:              totalOrdered,
      po_qty:                 qtyOrdered,

      // GRN amounts
      grn_amount:             totalReceived,
      grn_qty:                qtyReceived,

      // AP invoice — or, when no invoice is coming, how it was paid (lib/settlement).
      // Only settlement_method 'invoice' is a bill owed to the vendor.
      invoice_no:             po.supplier_invoice_no   ?? null,
      invoice_date:           po.supplier_invoice_date ?? null,
      invoice_amount:         invoiceAmt,
      settlement_method:      invoiceAmt === null ? null : settlementMethodOf(po),
      settled_to:             invoiceAmt === null ? null : (po.settled_to ?? null),
      payable_to:             invoiceAmt === null ? null : PAYABLE_TO[settlementMethodOf(po)],

      // Variance
      variance:               invoiceAmt !== null ? invoiceAmt - totalReceived : null,
      variance_pct:           invoiceAmt !== null && totalReceived > 0
                                ? ((invoiceAmt - totalReceived) / totalReceived) * 100
                                : null,

      // Match result
      match_status:           matchStatus,

      // Line detail
      lines: lines.map((l: any) => ({
        id:                l.id,
        product_sku:       l.product?.sku,
        product_name:      l.product?.name,
        unit:              l.product?.unit_of_measure,
        qty_ordered:       l.quantity_ordered,
        qty_received:      l.quantity_received,
        qty_outstanding:   l.quantity_ordered - l.quantity_received,
        unit_cost:         l.unit_cost,
        ordered_value:     l.quantity_ordered  * l.unit_cost,
        received_value:    l.quantity_received * l.unit_cost,
      })),
    }
  })

  // Apply match status filter
  const filtered = statusFilter === 'all'
    ? result
    : result.filter(r => {
        if (statusFilter === 'open')     return ['pending', 'no_invoice', 'partial'].includes(r.match_status)
        if (statusFilter === 'matched')  return r.match_status === 'matched'
        if (statusFilter === 'disputed') return ['over_invoiced', 'under_invoiced'].includes(r.match_status)
        return true
      })

  // Summary totals
  const summary = {
    total_pos:         filtered.length,
    total_po_value:    filtered.reduce((s, r) => s + r.po_amount, 0),
    total_grn_value:   filtered.reduce((s, r) => s + r.grn_amount, 0),
    total_invoiced:    filtered.reduce((s, r) => s + (r.invoice_amount ?? 0), 0),
    // Of that, settled without a vendor invoice (reimbursed, card, cash, other).
    total_paid_otherwise: filtered.reduce((s, r) => s + (r.settlement_method && r.settlement_method !== 'invoice' ? (r.invoice_amount ?? 0) : 0), 0),
    by_status: {
      pending:         filtered.filter(r => r.match_status === 'pending').length,
      no_invoice:      filtered.filter(r => r.match_status === 'no_invoice').length,
      matched:         filtered.filter(r => r.match_status === 'matched').length,
      over_invoiced:   filtered.filter(r => r.match_status === 'over_invoiced').length,
      under_invoiced:  filtered.filter(r => r.match_status === 'under_invoiced').length,
    },
  }

  // Goods received with NO purchase order (lib/receipt-settlements), listed
  // apart so integrations reading `data` as purchase orders are unaffected.
  // payable_to says whether it's a vendor bill, owed to staff, on the card, or paid.
  const since = isIsoDay(from) ? dayRangeInZone(from, from, tz).fromTs : new Date(Date.now() - 730 * 86_400_000).toISOString()
  const { rows: unlinked } = await loadUnlinkedReceipts(supabase, orgId!, since)
  const receipts = unlinked
    .filter(r => !isIsoDay(to) || r.created_at <= dayRangeInZone(to, to, tz).toTs)
    .map(r => ({
      transaction_id:    r.id,
      received_at:       r.created_at,
      reference:         r.reference_no,
      product_sku:       r.product?.sku ?? null,
      product_name:      r.product?.name ?? null,
      quantity:          r.quantity,
      received_value:    r.value,
      settlement_method: r.settlement?.method ?? null,
      settled_to:        r.settlement?.settled_to ?? null,
      settled_on:        r.settlement?.settled_on ?? null,
      settled_amount:    r.settlement?.amount ?? null,
      settlement_reference: r.settlement?.reference ?? null,
      payable_to:        r.settlement ? PAYABLE_TO[r.settlement.method] : null,
      match_status:      r.settlement ? 'settled' : 'no_invoice',
    }))

  return NextResponse.json({ data: filtered, receipts, summary }, { headers: { 'Cache-Control': 'no-store' } })
}
