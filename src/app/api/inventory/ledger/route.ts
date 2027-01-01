import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { fetchAllPaged } from '@/lib/fetch-paged'
import { buildLedger, LEDGER_DISPLAY_LIMIT } from '@/lib/ledger'

/**
 * GET /api/inventory/ledger?product_id=…
 *
 * Reads the item's whole movement history a page at a time (it used to read
 * only the OLDEST 500 rows, so a busy item's recent movements were missing and
 * its running balance stopped partway). Balances and totals cover everything;
 * only the newest LEDGER_DISPLAY_LIMIT rows are sent back for display.
 */
export async function GET(req: NextRequest) {
  // H-4: Ledger is sensitive financial data — restrict to finance/operations and above
  const auth = await requireAnyRole('owner', 'finance', 'operations', 'procurement')
  if (auth.error) return auth.error

  const productId = req.nextUrl.searchParams.get('product_id')
  const supabase = createServiceClient()

  const { rows: raw, truncated, error } = await fetchAllPaged<any>((from, to) => {
    let q = supabase
      .from('inventory_transactions')
      .select(`
        id, transaction_type, reference_no, quantity, unit_cost, total_cost, notes, created_at, created_by,
        product:products(id, name, sku, unit_of_measure, cost_method),
        from_location:locations!inventory_transactions_from_location_id_fkey(id, name),
        to_location:locations!inventory_transactions_to_location_id_fkey(id, name)
      `)
      .eq('org_id', auth.orgId)
      .eq('status', 'posted')   // drafts don't move stock, so they aren't in its history
      // Deterministic order for paging: time, then id as the tiebreak.
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
    if (productId) q = q.eq('product_id', productId)
    return q.range(from, to)
  })

  if (error) {
    console.error('[GET /api/inventory/ledger]', error)
    return NextResponse.json({ error: 'Failed to fetch ledger' }, { status: 500 })
  }

  const { rows, totals, totalsByType } = buildLedger(raw)
  const newest = rows.slice(-LEDGER_DISPLAY_LIMIT).reverse()

  return NextResponse.json({
    data:           newest,
    count:          rows.length,     // movements in the history
    shown:          newest.length,   // rows in `data`
    truncated,                       // history itself hit the paging ceiling
    totals,
    totals_by_type: totalsByType,
  })
}
