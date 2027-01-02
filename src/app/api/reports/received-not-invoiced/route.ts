import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { loadPurchaseOrders, loadReceiptDates } from '@/lib/report-data'
import { receivedNotInvoiced } from '@/lib/procurement-reports'
import { loadUnlinkedReceipts, summariseReceipts, describeReceiptSettlement } from '@/lib/receipt-settlements'

/** Orders older than this are assumed settled one way or another. */
const LOOKBACK_DAYS = 730

/**
 * GET /api/reports/received-not-invoiced?all=1
 *
 * Goods that have arrived with no vendor invoice or payment recorded — the
 * GR/IR accrual to book at period end — plus invoices that don't match what
 * was received. Two parts:
 *
 *   data      purchase orders (settled on the order, lib/settlement)
 *   receipts  goods received with NO purchase order (lib/receipt-settlements)
 *
 * summary.accrual covers both, so it is the whole GR/IR balance. Settled rows
 * are left out unless ?all=1. Scoped to the caller's org_id.
 */
export async function GET(req: NextRequest) {
  const auth = await requireAnyRole('owner', 'finance', 'procurement')
  if (auth.error) return auth.error

  const supabase = createServiceClient()
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000).toISOString()

  const [poRes, recRes] = await Promise.all([
    loadPurchaseOrders(supabase, auth.orgId, { statuses: ['approved', 'sent', 'partial', 'received'], createdFrom: since }),
    loadUnlinkedReceipts(supabase, auth.orgId, since),
  ])
  if (poRes.error || recRes.error) {
    console.error('[GET /api/reports/received-not-invoiced]', poRes.error ?? recRes.error)
    return NextResponse.json({ error: 'Failed to load receipts' }, { status: 500 })
  }

  const receiptDates = await loadReceiptDates(supabase, auth.orgId, poRes.rows, since)
  const { rows, summary } = receivedNotInvoiced(poRes.rows, receiptDates, new Date())
  const showAll = req.nextUrl.searchParams.get('all') === '1'

  const rec = summariseReceipts(recRes.rows)
  const receipts = recRes.rows
    .filter(r => showAll || !r.settlement)
    .map(r => ({ ...r, settlement_text: describeReceiptSettlement(r.settlement) }))

  return NextResponse.json({
    data: showAll ? rows : rows.filter(r => r.state !== 'matched'),
    receipts,
    summary: {
      ...summary,
      matched: rows.filter(r => r.state === 'matched').length,
      // Orders and order-less receipts together: the whole GR/IR balance.
      po_accrual: summary.accrual,
      accrual: Math.round((summary.accrual + rec.receipts_to_accrue) * 100) / 100,
      ...rec,
    },
    // Receipts can't be settled until scripts/migrate-receipt-settlements.sql has run.
    receipts_settleable: recRes.settlementsReady,
    truncated: poRes.truncated || recRes.truncated || undefined,
  })
}
