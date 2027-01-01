// Every dashboard figure against the page it links to, signed in, through the real routes.
//
//   node scripts/test-alignment.js [baseUrl]      (default http://localhost:3005)
//
// A throwaway company is seeded with a known answer for each figure, then the
// dashboard and each linked page / report are asked, and must agree:
//
//   Overdue maintenance   dashboard count = Maintenance ?status=overdue = jobs whose state is overdue
//                         (6 overdue, so a count capped at a 5-row preview shows up)
//   Completed this month  only this month's completions
//   Low / out of stock    dashboard = Reorder page = Inventory ?low_stock lines
//   Open purchase orders  dashboard = PO list ?status=open = Open POs report
//   Expiring warranties   dashboard window = Assets banner window; retired assets left out
//   Fixed assets          dashboard total = assets still in use
//   Pending requisitions  dashboard count (12, past the 10-row preview) = Requisitions pending
//   Inventory value       dashboard = valuation report closing = sum of stock lines
//   Recent activity       no drafts
//
// The company is always purged, even on failure.
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const { createClient } = require(path.join(process.cwd(), 'node_modules', '@supabase', 'supabase-js'))
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter(l => /^[A-Z_]+=/.test(l))
  .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')] }))
const o = { auth: { persistSession: false }, realtime: { transport: class NoSocket {} } }
const svc = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, o)
const BASE = (process.argv[2] || 'http://localhost:3005').replace(/\/$/, '')

let fails = 0
const ok = (c, m) => { console.log(c ? '  PASS ' : '  FAIL ', m); if (!c) fails++ }
const step = t => console.log(`\n${t}`)
let orgId, userId, token

const call = async (url, method = 'GET', body) => {
  const r = await fetch(BASE + url, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { s: r.status, b: await r.json().catch(() => null) }
}
const ins = async (table, rows) => {
  const list = (Array.isArray(rows) ? rows : [rows]).map(r => ({ org_id: orgId, ...r }))
  const { data, error } = await svc.from(table).insert(list).select('id')
  if (error) throw new Error(`${table}: ${error.message}`)
  return Array.isArray(rows) ? data.map(d => d.id) : data[0].id
}
const dayOffset = (today, n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)

;(async () => {
  try {
    console.log(`Dashboard vs pages, against ${BASE}`)
    const email = `align-${Date.now()}@example.com`, password = crypto.randomBytes(12).toString('base64url')
    const { data: u, error } = await svc.auth.admin.createUser({ email, password, email_confirm: true,
      user_metadata: { full_name: 'Align (delete me)', company_name: 'Align (delete me)', onboarding_complete: true } })
    if (error) throw error
    userId = u.user.id
    orgId = (await svc.from('user_profiles').select('org_id').eq('id', userId).single()).data.org_id
    await svc.from('organizations').update({ plan: 'pro' }).eq('id', orgId)
    const a = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, o)
    token = (await a.auth.signInWithPassword({ email, password })).data.session.access_token

    // The company's "today", as the server sees it.
    const today = (await call('/api/maintenance')).b?.today
    if (!today) throw new Error('/api/maintenance did not return today')
    const thisMonth = today.slice(0, 7)

    // ── Seed ───────────────────────────────────────────────────────────────
    const L1 = await ins('locations', { name: 'Main', code: 'MAIN' })
    const L2 = await ins('locations', { name: 'Yard', code: 'YARD' })
    const V  = await ins('suppliers', { name: 'Align Vendor' })
    const sku = () => 'AL-' + crypto.randomBytes(3).toString('hex')
    const [pSplit, pLow, pOut, pLoose] = await ins('products', [
      { name: 'Split (5+5, reorder 8: NOT low)', sku: sku(), unit_of_measure: 'pcs', is_active: true, reorder_point: 8, keep_in_stock: false },
      { name: 'Low (3, reorder 5)',              sku: sku(), unit_of_measure: 'pcs', is_active: true, reorder_point: 5, keep_in_stock: false },
      { name: 'Out (kept in stock, 0)',          sku: sku(), unit_of_measure: 'pcs', is_active: true, reorder_point: 0, keep_in_stock: true },
      { name: 'Loose (not stocked, 0)',          sku: sku(), unit_of_measure: 'pcs', is_active: true, reorder_point: 0, keep_in_stock: false },
    ])
    // Stock through the real movement route, so the valuation has history to read.
    const post = async b => { const r = await call('/api/inventory', 'POST', b); if (r.s >= 300) throw new Error('stock: ' + JSON.stringify(r.b)) }
    await post({ transaction_type: 'purchase', product_id: pSplit, quantity: 5, unit_cost: 10, to_location_id: L1 })
    await post({ transaction_type: 'purchase', product_id: pSplit, quantity: 5, unit_cost: 10, to_location_id: L2 })
    await post({ transaction_type: 'purchase', product_id: pLow,   quantity: 3, unit_cost: 20, to_location_id: L1 })
    await post({ transaction_type: 'purchase', product_id: pOut,   quantity: 2, unit_cost: 7,  to_location_id: L1 })
    await post({ transaction_type: 'consumption', product_id: pOut, quantity: 2, from_location_id: L1 })
    await post({ transaction_type: 'purchase', product_id: pLoose, quantity: 1, unit_cost: 4,  to_location_id: L1 })
    await post({ transaction_type: 'consumption', product_id: pLoose, quantity: 1, from_location_id: L1 })
    // A draft: must not appear in recent activity or move stock.
    await post({ transaction_type: 'purchase', product_id: pLow, quantity: 99, unit_cost: 1, to_location_id: L1, draft: true })

    // Assets: 3 in use (one in maintenance), 2 gone. Warranties: 1 counts.
    const base = { purchase_date: dayOffset(today, -100), purchase_cost: 100, current_value: 100 }
    const tag = () => 'AT-' + crypto.randomBytes(3).toString('hex')
    const [aActive, aMaint] = await ins('fixed_assets', [
      { ...base, name: 'In use, warranty in 10 days', asset_tag: tag(), status: 'active', warranty_expires: dayOffset(today, 10) },
      { ...base, name: 'In maintenance, warranty in 45 days', asset_tag: tag(), status: 'maintenance', warranty_expires: dayOffset(today, 45) },
      { ...base, name: 'In use, no warranty', asset_tag: tag(), status: 'inactive' },
      { ...base, name: 'Retired, warranty in 10 days', asset_tag: tag(), status: 'retired', warranty_expires: dayOffset(today, 10) },
      { ...base, name: 'Sold', asset_tag: tag(), status: 'sold' },
    ])

    // Maintenance: 6 overdue (5 missed + 1 reported), upcoming ones, two old completions.
    const job = (title, status, date, extra = {}) => ({ asset_id: aActive, title, status, scheduled_date: date, ...extra })
    await ins('maintenance_schedules', [
      ...[1, 2, 3, 4, 5].map(n => job(`Missed ${n}`, 'scheduled', dayOffset(today, -n))),
      job('Reported problem', 'overdue', today),
      job('Due in 5 days', 'scheduled', dayOffset(today, 5)),
      job('Due today', 'scheduled', today),
      job('Done this month', 'completed', dayOffset(today, -40), { completed_date: today }),
      job('Done last month', 'completed', dayOffset(today, -60), { completed_date: dayOffset(today, -40).slice(0, 7) === thisMonth ? dayOffset(today, -70) : dayOffset(today, -40) }),
    ])

    // Purchase orders in every state: 3 open (approved, sent, partial).
    const poRows = ['draft', 'pending_approval', 'approved', 'sent', 'partial', 'received', 'cancelled'].map((status, i) => ({
      po_number: `PO-AL-${i}-${crypto.randomBytes(2).toString('hex')}`, status, supplier_id: V, created_by: userId,
    }))
    const poIds = await ins('purchase_orders', poRows)
    await ins('purchase_order_lines', poIds.map((id, i) => ({
      purchase_order_id: id, product_id: pLow, unit_cost: 20, quantity_ordered: 10,
      quantity_received: poRows[i].status === 'partial' ? 4 : poRows[i].status === 'received' ? 10 : 0,
    })))

    // 12 pending requisitions (the dashboard listed 10 and counted the list).
    await ins('requisitions', Array.from({ length: 12 }, (_, i) => ({
      req_number: `REQ-AL-${i}-${crypto.randomBytes(2).toString('hex')}`, type: 'checkout', status: 'pending', requested_by: userId,
    })))

    // ── Ask ────────────────────────────────────────────────────────────────
    const d = (await call('/api/dashboard')).b
    if (!d || d.error) throw new Error('dashboard: ' + JSON.stringify(d))

    step('Maintenance')
    const m = (await call('/api/maintenance')).b?.data ?? []
    const mOver = (await call('/api/maintenance?status=overdue')).b?.data ?? []
    const stateCount = st => m.filter(s => s.state === st).length
    ok(d.overdue_maint_count === 6, `dashboard overdue = 6 (${d.overdue_maint_count}) — more than its 5-row preview`)
    ok(mOver.length === 6, `Maintenance ?status=overdue = 6 (${mOver.length})`)
    ok(stateCount('overdue') === 6, `Maintenance list marks 6 overdue (${stateCount('overdue')})`)
    ok(!mOver.some(s => s.state === 'completed'), 'a completed job is never overdue, however old')
    ok(m.find(s => s.title === 'Due today')?.state === 'scheduled', 'due today is not overdue yet')
    const doneThisMonth = m.filter(s => s.state === 'completed' && String(s.completed_date ?? '').slice(0, 7) === thisMonth).length
    ok(doneThisMonth === 1, `completed this month = 1 of 2 completions (${doneThisMonth})`)
    ok(d.upcoming_maintenance.every(u => u.daysLeft >= 0), 'upcoming list has nothing overdue in it')

    step('Stock')
    const reorder = (await call('/api/reorder')).b
    const lowLines = (await call('/api/inventory?low_stock=true')).b?.data ?? []
    ok(d.low_stock_count === 2 && reorder.count === 2, `low stock: dashboard ${d.low_stock_count} = Reorder page ${reorder.count} = 2`)
    ok(d.out_of_stock_count === 1 && reorder.out_of_stock === 1, `out of stock: dashboard ${d.out_of_stock_count} = Reorder page ${reorder.out_of_stock} = 1`)
    const lowProducts = new Set(lowLines.map(l => l.product?.id))
    ok(lowProducts.size === 2 && lowProducts.has(pLow) && lowProducts.has(pOut), `Inventory ?low_stock covers the same 2 items (${lowProducts.size})`)
    ok(!lowProducts.has(pSplit), 'an item split 5 + 5 over a reorder point of 8 is not low anywhere')

    step('Purchase orders')
    const poOpen = (await call('/api/purchase-orders?status=open')).b?.data ?? []
    const rep = (await call('/api/reports/open-pos')).b
    const repRows = rep?.data ?? rep?.rows ?? []
    ok(d.open_po_count === 3, `dashboard open = 3 (${d.open_po_count})`)
    ok(poOpen.length === 3, `PO list ?status=open = 3 (${poOpen.length})`)
    ok(Array.isArray(repRows) && repRows.length === 3, `Open POs report = 3 (${Array.isArray(repRows) ? repRows.length : JSON.stringify(rep).slice(0, 80)})`)

    step('Assets and warranties')
    ok(d.total_assets === 3, `fixed assets in use = 3 of 5 (${d.total_assets})`)
    ok(d.assets_in_maintenance === 1, `in maintenance = 1 (${d.assets_in_maintenance})`)
    ok(d.expiring_warranty_count === 1, `expiring warranties = 1: not the retired one, not the one in 45 days (${d.expiring_warranty_count})`)
    ok(d.warranty_warning_days === 30, `dashboard window 30 days, same as the Assets banner (${d.warranty_warning_days})`)

    step('Requisitions')
    const reqs = (await call('/api/requisitions')).b?.data ?? []
    ok(d.pending_req_count === 12, `dashboard pending = 12 (${d.pending_req_count}) — more than its 10-row preview`)
    ok(reqs.filter(r => r.status === 'pending').length === 12, `Requisitions page pending = 12 (${reqs.filter(r => r.status === 'pending').length})`)

    step('Value and activity')
    const inv = (await call('/api/inventory')).b?.data ?? []
    const linesValue = Math.round(inv.reduce((s, b) => s + Number(b.quantity) * Number(b.avg_cost), 0) * 100) / 100
    const val = (await call(`/api/reports/valuation?from=${dayOffset(today, -1)}&to=${dayOffset(today, 1)}`)).b?.data?.summary
    ok(d.total_inventory_value === 160, `dashboard value 160 = 10×10 + 3×20 (${d.total_inventory_value})`)
    ok(linesValue === d.total_inventory_value, `= sum of the Inventory page's lines (${linesValue})`)
    ok(Math.round((val?.closing_value ?? NaN) * 100) / 100 === d.total_inventory_value, `= valuation report closing value (${val?.closing_value})`)
    ok(!d.recent_transactions.some(t => Number(t.quantity) === 99), 'recent activity leaves out the draft')
    ok(inv.filter(b => b.product?.id === pLow).reduce((s, b) => s + Number(b.quantity), 0) === 3, 'the draft did not move stock')
  } catch (e) {
    console.log('\nERROR', e.message); fails++
  } finally {
    if (orgId) await svc.rpc('purge_organization', { p_org_id: orgId })
    if (userId) await svc.auth.admin.deleteUser(userId).catch(() => {})
    console.log(`\n${fails ? `${fails} FAILED` : 'ALL PASSED'} (test company removed)`)
    process.exit(fails ? 1 : 0)
  }
})()
