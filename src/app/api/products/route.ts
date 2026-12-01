import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAuth, requireAnyRole } from '@/lib/api-auth'
import { generateItemCode, normaliseItemCode, validateItemCode } from '@/lib/item-code'
import { getOrgTimeZone } from '@/lib/org-timezone'
import { findCodeHolder, clashedField, clashMessage } from '@/lib/item-code-server'
import { selectAll } from '@/lib/fetch-paged'

export async function GET(req: NextRequest) {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  const { searchParams } = req.nextUrl
  const search = searchParams.get('q') ?? ''

  const supabase = createServiceClient()

  const base = () => supabase
    .from('products')
    .select('id, sku, barcode, name, unit_of_measure, cost_method, attributes, track_expiry, reorder_point, keep_in_stock, needs_review, category:categories(id, name)')
    .eq('org_id', auth.orgId)
    .eq('is_active', true)

  // A search (pickers as you type) returns the best 100 matches. Without one the
  // caller wants the whole list (Setup → Products, count and PO pickers): every
  // active item, paged. It used to stop at 100 whatever `?limit=` asked for.
  const { data, error } = search
    ? await base()
        .or(`name.ilike.%${search}%,sku.ilike.%${search}%`)
        .order('name').order('id')
        .limit(100)
    : await selectAll(() => base().order('name').order('id')).then(r => ({ data: r.rows, error: r.error }))
  if (error) {
    console.error('[GET /api/products]', error)
    return NextResponse.json({ error: 'Failed to fetch products' }, { status: 500 })
  }

  return NextResponse.json({ data: data ?? [] })
}

export async function POST(req: NextRequest) {
  const auth = await requireAnyRole('owner', 'operations', 'procurement', 'manager')
  if (auth.error) return auth.error

  let body: any
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { barcode, name, category_id, unit_of_measure, cost_method, reorder_point, attributes, track_expiry, keep_in_stock } = body
  let { sku } = body

  if (!name?.trim()) {
    return NextResponse.json({ error: 'name is required' }, { status: 422 })
  }

  // Their own code if they gave one; otherwise a placeholder they can replace
  // later from the product list.
  sku = normaliseItemCode(sku) || generateItemCode(new Date(), Math.random, await getOrgTimeZone(createServiceClient(), auth.orgId))
  const invalidCode = validateItemCode(sku)
  if (invalidCode) return NextResponse.json({ error: invalidCode }, { status: 422 })

  // M-2 style: basic field validation
  if (reorder_point != null && (!Number.isInteger(reorder_point) || reorder_point < 0)) {
    return NextResponse.json({ error: 'reorder_point must be a non-negative integer' }, { status: 422 })
  }

  const validMethods = ['average', 'fifo']
  if (cost_method && !validMethods.includes(cost_method)) {
    return NextResponse.json({ error: `cost_method must be one of: ${validMethods.join(', ')}` }, { status: 422 })
  }

  const supabase = createServiceClient()

  const { data, error } = await supabase
    .from('products')
    .insert({
      org_id:          auth.orgId,
      sku,
      barcode:         barcode ?? null,
      name:            name.trim(),
      category_id:     category_id ?? null,
      unit_of_measure: unit_of_measure ?? 'pc',
      cost_method:     cost_method ?? 'average',
      reorder_point:   reorder_point ?? 0,
      // Stocked items are the ones procurement gets alerted about.
      keep_in_stock:   keep_in_stock === true || (reorder_point ?? 0) > 0,
      attributes:      attributes ?? {},
      track_expiry:    track_expiry ?? false,
      is_active:       true,
    })
    .select()
    .single()

  if (error) {
    if (error.code === '23505') {
      // This used to blame the SKU for every clash, barcode included — and
      // before codes were per company, for clashes with other companies' items.
      const field = clashedField(error)
      const value = field === 'barcode' ? barcode : sku
      const holder = field && value ? await findCodeHolder(supabase, auth.orgId, field, String(value).trim()) : null
      return NextResponse.json({ error: clashMessage(field, holder?.name), field }, { status: 409 })
    }
    console.error('[POST /api/products]', error)
    return NextResponse.json({ error: 'Failed to create product' }, { status: 500 })
  }

  return NextResponse.json({ data }, { status: 201 })
}
