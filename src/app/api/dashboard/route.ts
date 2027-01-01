import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAuth } from '@/lib/api-auth'
import { todayInZone, addDays } from '@/lib/dates'
import { getOrgTimeZone } from '@/lib/org-timezone'
import { selectAll } from '@/lib/fetch-paged'
import { belowReorderPoint, type StockLine } from '@/lib/reorder'
import { overdueFilter, daysUntil } from '@/lib/maintenance-status'
import { OPEN_PO_STATUSES } from '@/lib/po-status'
import { WARRANTY_WARNING_DAYS, END_OF_LIFE_STATUSES } from '@/lib/asset-compliance'

/** selectAll in the { data, error } shape the Promise.all below destructures. */
const allRows = (build: Parameters<typeof selectAll>[0]) =>
  selectAll(build).then(r => ({ data: r.rows as any[], error: r.error }))

/**
 * The dashboard's figures. Each one is worked out by the SAME rule as the page
 * it links to, so clicking a number shows that many things:
 *
 *   Low stock / out of stock  lib/reorder (the Reorder page): per item, summed
 *                             across locations, items kept in stock only.
 *   Overdue maintenance       lib/maintenance-status (the Maintenance page).
 *   Open purchase orders      OPEN_PO_STATUSES (the PO list's Open filter and
 *                             the Open Purchase Orders report).
 *   Expiring warranties       WARRANTY_WARNING_DAYS (the Assets page banner).
 *
 * Counts are real counts. They used to be the length of a short preview list
 * (5 or 10 rows), so the dashboard could never show more than 5 overdue jobs.
 */
export async function GET() {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  const supabase  = createServiceClient()
  // "Today" is the company's calendar day, not the server's (UTC).
  const todayStr  = todayInZone(await getOrgTimeZone(supabase, auth.orgId))
  const in30Str   = addDays(todayStr, 30)
  const warrantyTo = addDays(todayStr, WARRANTY_WARNING_DAYS)
  const liveAsset = `(${END_OF_LIFE_STATUSES.map(s => `"${s}"`).join(',')})`

  const [
    { data: balances },
    { count: totalProducts },
    { data: assets },
    { data: recentTx },
    { data: upcomingMaint },
    { data: pendingReqs, count: pendingReqCount },
    { data: openPos, count: openPoCount },
    { data: expiringWarranties, count: expiringWarrantyCount },
    { data: overdueMaintenanceRaw, count: overdueMaintCount },
  ] = await Promise.all([
    // Stock value and low-stock counts need every balance, not the first 1,000.
    allRows(() => supabase
      .from('inventory_balances')
      .select('id, product_id, quantity, avg_cost, product:products(id, name, reorder_point, keep_in_stock, is_active)')
      .eq('org_id', auth.orgId)
      .order('id')),

    supabase
      .from('products')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', auth.orgId)
      .eq('is_active', true),

    allRows(() => supabase
      .from('fixed_assets')
      .select('id, status')
      .eq('org_id', auth.orgId)
      .order('id')),

    // Recent activity: posted movements only — a draft hasn't happened yet.
    supabase
      .from('inventory_transactions')
      .select(`
        id, transaction_type, quantity, unit_cost, created_at, reference_no,
        product:products(name),
        from_location:locations!inventory_transactions_from_location_id_fkey(name),
        to_location:locations!inventory_transactions_to_location_id_fkey(name)
      `)
      .eq('org_id', auth.orgId)
      .eq('status', 'posted')
      .order('created_at', { ascending: false })
      .limit(5),

    // Upcoming maintenance (next 30 days, not yet overdue)
    supabase
      .from('maintenance_schedules')
      .select('id, title, scheduled_date, status, asset:fixed_assets(asset_tag, name)')
      .eq('org_id', auth.orgId)
      .eq('status', 'scheduled')
      .gte('scheduled_date', todayStr)
      .lte('scheduled_date', in30Str)
      .order('scheduled_date', { ascending: true })
      .limit(5),

    // Pending requisitions awaiting approval (first 10 listed, all counted)
    supabase
      .from('requisitions')
      .select('id, req_number, type, created_at, requested_by:user_profiles!requested_by(full_name)', { count: 'exact' })
      .eq('org_id', auth.orgId)
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(10),

    // Open purchase orders: placed and not fully in
    supabase
      .from('purchase_orders')
      .select('id, po_number, status, created_at, supplier:suppliers(name)', { count: 'exact' })
      .eq('org_id', auth.orgId)
      .in('status', OPEN_PO_STATUSES as unknown as string[])
      .order('created_at', { ascending: false })
      .limit(5),

    // Warranties running out soon, on assets still in the business
    supabase
      .from('fixed_assets')
      .select('id, asset_tag, name, warranty_expires, warranty_provider', { count: 'exact' })
      .eq('org_id', auth.orgId)
      .not('status', 'in', liveAsset)
      .not('warranty_expires', 'is', null)
      .lte('warranty_expires', warrantyTo)
      .gte('warranty_expires', todayStr)
      .order('warranty_expires', { ascending: true })
      .limit(5),

    // Overdue maintenance: a reported problem, or a scheduled job past its date
    supabase
      .from('maintenance_schedules')
      .select('id, title, scheduled_date, status, asset:fixed_assets(asset_tag, name)', { count: 'exact' })
      .eq('org_id', auth.orgId)
      .or(overdueFilter(todayStr))
      .order('scheduled_date', { ascending: true })
      .limit(5),
  ])

  // Inventory value: every balance, at its average cost (the valuation
  // report's closing value is built from the same movements).
  const totalValue = (balances ?? []).reduce((s, b: any) => s + Number(b.quantity) * Number(b.avg_cost ?? 0), 0)

  // Low / out of stock exactly as the Reorder page counts them.
  const reorder = belowReorderPoint((balances ?? []) as StockLine[])
  const lowStockCount   = reorder.length
  const outOfStockCount = reorder.filter(r => r.quantity <= 0).length

  // Assets still in the business (retired, sold and disposed ones are history).
  const liveAssets          = (assets ?? []).filter((a: any) => !(END_OF_LIFE_STATUSES as readonly string[]).includes(a.status))
  const assetsInMaintenance = liveAssets.filter((a: any) => a.status === 'maintenance').length

  const maintWithDays = (upcomingMaint ?? []).map((m: any) => ({
    ...m,
    daysLeft: daysUntil(m.scheduled_date, todayStr) ?? 0,
  }))
  const overdueMaint = (overdueMaintenanceRaw ?? []).map((m: any) => ({
    ...m,
    daysOverdue: Math.max(0, -(daysUntil(m.scheduled_date, todayStr) ?? 0)),
  }))

  return NextResponse.json({
    // inventory
    total_products:        totalProducts ?? 0,
    total_inventory_value: Math.round(totalValue * 100) / 100,
    low_stock_count:       lowStockCount,
    out_of_stock_count:    outOfStockCount,
    // assets
    total_assets:          liveAssets.length,
    assets_in_maintenance: assetsInMaintenance,
    // actions needed
    pending_requisitions:  pendingReqs ?? [],
    pending_req_count:     pendingReqCount ?? (pendingReqs ?? []).length,
    open_pos:              openPos ?? [],
    open_po_count:         openPoCount ?? (openPos ?? []).length,
    overdue_maintenance:   overdueMaint,
    overdue_maint_count:   overdueMaintCount ?? overdueMaint.length,
    expiring_warranties:   expiringWarranties ?? [],
    expiring_warranty_count: expiringWarrantyCount ?? (expiringWarranties ?? []).length,
    warranty_warning_days: WARRANTY_WARNING_DAYS,
    // lists
    recent_transactions:   recentTx ?? [],
    upcoming_maintenance:  maintWithDays,
  })
}
