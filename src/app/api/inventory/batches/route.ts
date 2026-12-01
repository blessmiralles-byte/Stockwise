import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAuth } from '@/lib/api-auth'
import { todayInZone, addDays } from '@/lib/dates'
import { getOrgTimeZone } from '@/lib/org-timezone'
import { selectAll } from '@/lib/fetch-paged'

export async function GET(req: NextRequest) {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  const { searchParams } = req.nextUrl
  const productId     = searchParams.get('product_id')
  const expiringDays  = parseInt(searchParams.get('expiring_within_days') ?? '0')

  const supabase = createServiceClient()

  // The company's calendar day, so "expires today" flips at their midnight.
  const todayStr = todayInZone(await getOrgTimeZone(supabase, auth.orgId))

  // Every open batch (unpaged, the list stopped at 1,000).
  const { rows: data, error } = await selectAll(() => {
    let query = supabase
      .from('inventory_batches')
      .select(`
        id, purchase_date, quantity_remaining, unit_cost,
        reference_no, batch_no, expiration_date,
        product:products(id, name, sku, unit_of_measure, track_expiry),
        location:locations(id, name)
      `)
      .eq('org_id', auth.orgId)
      .gt('quantity_remaining', 0)
    if (productId) query = query.eq('product_id', productId)
    if (expiringDays > 0) {
      query = query.lte('expiration_date', addDays(todayStr, expiringDays))
      query = query.not('expiration_date', 'is', null)
    }
    return query
      .order('expiration_date', { ascending: true, nullsFirst: false })
      .order('purchase_date', { ascending: true })
      .order('id')
  })
  if (error) {
    console.error('[GET /api/inventory/batches]', error)
    return NextResponse.json({ error: 'Failed to fetch batches' }, { status: 500 })
  }

  const todayMs = Date.parse(todayStr + 'T00:00:00Z')

  const rows = (data ?? []).map((b: any) => {
    if (!b.expiration_date) return { ...b, expiry_status: 'none' }
    const daysLeft = Math.round((Date.parse(String(b.expiration_date).slice(0, 10) + 'T00:00:00Z') - todayMs) / 86_400_000)
    const expiry_status =
      daysLeft < 0   ? 'expired'  :
      daysLeft <= 7  ? 'critical' :
      daysLeft <= 30 ? 'soon'     : 'ok'
    return { ...b, days_until_expiry: daysLeft, expiry_status }
  })

  return NextResponse.json({ data: rows, count: rows.length })
}
