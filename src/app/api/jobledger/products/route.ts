import { NextRequest, NextResponse } from 'next/server'
import { authenticateApiKey } from '@/lib/api-keys-server'
import { createServiceClient } from '@/lib/supabase/service'
import { selectAllIn } from '@/lib/fetch-paged'

/**
 * GET /api/jobledger/products?org_id=xxx[&q=search][&limit=50]
 *
 * Product catalog enriched with last PO price + supplier info.
 * Used by JobLedger's BOM (Bill of Materials) planning screen.
 *
 * Response shape matches StockedProduct in JobLedger's stockedClient.ts.
 * Auth: per-organization API key (Settings → API keys, scope "jobledger"):
 *   Authorization: Bearer stk_jobledger_…   org_id is optional; if sent it must match the key.
 */
export async function GET(req: NextRequest) {
  // Per-organization API key: the key decides the company.
  const { searchParams } = req.nextUrl
  const key = await authenticateApiKey(req.headers.get('authorization'), 'jobledger', searchParams.get('org_id'))
  if (!key.ok) return key.error
  const orgId  = key.orgId
  const search = searchParams.get('q')?.trim()
  const limit  = Math.min(Number(searchParams.get('limit') ?? '50'), 200)

  const supabase = createServiceClient()

  // ── 1. Fetch products ────────────────────────────────────────────────────────
  let prodQ = supabase
    .from('products')
    .select('id, name, sku, unit_of_measure')
    .eq('org_id', orgId)
    .eq('is_active', true)
    .order('name')
    .limit(limit)

  if (search) prodQ = prodQ.or(`name.ilike.%${search}%,sku.ilike.%${search}%`)

  const { data: products, error: prodErr } = await prodQ
  if (prodErr) {
    console.error('[GET /api/jobledger/products] products', prodErr)
    return NextResponse.json({ error: 'Failed to fetch products' }, { status: 500 })
  }
  if (!products || products.length === 0) {
    return NextResponse.json({ products: [] })
  }

  const productIds = products.map((p: any) => p.id as string)

  // ── 2. Fetch latest PO line per product (with supplier) ──────────────────────
  // Every PO line for these products (paged; a busy item has hundreds). The
  // newest is chosen below by the PO's date: ordering on the embedded
  // purchase_orders only sorted inside the embed, never the lines themselves.
  const { rows: poLines, error: poErr } = await selectAllIn(productIds, chunk => supabase
    .from('purchase_order_lines')
    .select(`
      id,
      product_id,
      unit_cost,
      purchase_order:purchase_orders(
        created_at,
        supplier:suppliers(name, lead_time_days, payment_terms)
      )
    `)
    .eq('org_id', orgId)
    .in('product_id', chunk)
    .order('id'))

  if (poErr) {
    console.error('[GET /api/jobledger/products] po lines', poErr)
    // Non-fatal — return products without pricing
  }

  // Build latest-PO map per product
  const poMap = new Map<string, {
    unitCost:       number
    supplierName:   string | null
    leadTimeDays:   number | null
    paymentTerms:   string | null
  }>()

  const poDate = (line: any) => {
    const po = Array.isArray(line.purchase_order) ? line.purchase_order[0] : line.purchase_order
    return String(po?.created_at ?? '')
  }
  // Newest purchase order first, so the first line seen per product is the latest price.
  const newestFirst = [...(poLines as any[])].sort((a, b) => poDate(b).localeCompare(poDate(a)))
  for (const line of newestFirst) {
    const pid = line.product_id as string
    if (poMap.has(pid)) continue   // already captured most recent
    const po       = Array.isArray(line.purchase_order) ? line.purchase_order[0] : line.purchase_order
    const supplier = po ? (Array.isArray(po.supplier) ? po.supplier[0] : po.supplier) : null
    poMap.set(pid, {
      unitCost:     Number(line.unit_cost),
      supplierName: supplier?.name          ?? null,
      leadTimeDays: supplier?.lead_time_days ?? null,
      paymentTerms: supplier?.payment_terms  ?? null,
    })
  }

  // ── 3. Combine ────────────────────────────────────────────────────────────────
  const result = (products as any[]).map(p => {
    const po = poMap.get(p.id)
    return {
      productId:       p.id,
      productName:     p.name,
      sku:             p.sku,
      unitOfMeasure:   p.unit_of_measure,
      lastPoPrice:     po?.unitCost       ?? null,
      supplierName:    po?.supplierName   ?? null,
      leadTimeDays:    po?.leadTimeDays   ?? null,
      paymentTerms:    po?.paymentTerms   ?? null,   // string e.g. "Net 30"
    }
  })

  return NextResponse.json({ products: result }, { headers: { 'Cache-Control': 'no-store' } })
}
