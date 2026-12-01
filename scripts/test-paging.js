// Routes that must see more than Supabase's 1,000-row cap (Step 5.5).
//
//   node scripts/test-paging.js [baseUrl]      (default http://localhost:3005)
//
// One throwaway company with 1,100 items (2 on hand each at cost 3, one
// location) and 1,100 active straight-line assets, then through the real routes:
// items list, stock list, dashboard stock value, location totals, starting a
// stock count, depreciation run (twice: the second must post nothing), tools
// list, and the full data export. Removed at the end.
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const { createClient } = require(path.join(process.cwd(), 'node_modules', '@supabase', 'supabase-js'))
const XLSX = require(path.join(process.cwd(), 'node_modules', 'xlsx'))
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter(l => /^[A-Z_]+=/.test(l))
  .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')] }))
const o = { auth: { persistSession: false }, realtime: { transport: class NoSocket {} } }
const svc = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, o)
const BASE = (process.argv[2] || 'http://localhost:3005').replace(/\/$/, '')
const N = 1100

let fails = 0
const ok = (c, m) => { console.log(c ? '  PASS ' : '  FAIL ', m); if (!c) fails++ }
let made

async function insertAll(table, rows, select) {
  const out = []
  for (let i = 0; i < rows.length; i += 500) {
    const q = svc.from(table).insert(rows.slice(i, i + 500))
    const { data, error } = select ? await q.select(select) : await q
    if (error) throw new Error(`${table}: ${error.message}`)
    if (data) out.push(...data)
  }
  return out
}

;(async () => {
  try {
    console.log(`Paging past 1,000 rows against ${BASE}\n`)
    const email = `paging-${Date.now()}@example.com`, password = crypto.randomBytes(12).toString('base64url')
    const { data: u, error: uErr } = await svc.auth.admin.createUser({ email, password, email_confirm: true,
      user_metadata: { full_name: 'Paging (delete me)', company_name: 'Paging (delete me)', onboarding_complete: true } })
    if (uErr) throw uErr
    const { data: p } = await svc.from('user_profiles').select('org_id').eq('id', u.user.id).single()
    const orgId = p.org_id
    made = { userId: u.user.id, orgId }

    const { data: loc, error: lErr } = await svc.from('locations').insert({ org_id: orgId, name: 'Main Yard', code: 'YARD', type: 'warehouse' }).select('id').single()
    if (lErr) throw lErr
    const tag = crypto.randomBytes(2).toString('hex')
    const products = await insertAll('products', Array.from({ length: N }, (_, i) => ({
      org_id: orgId, name: `Item ${String(i).padStart(4, '0')}`, sku: `PG-${tag}-${i}`, unit_of_measure: 'pcs', is_active: true,
    })), 'id')
    await insertAll('inventory_balances', products.map(pr => ({ org_id: orgId, product_id: pr.id, location_id: loc.id, quantity: 2, avg_cost: 3 })))
    await insertAll('fixed_assets', Array.from({ length: N }, (_, i) => ({
      org_id: orgId, name: `Tool ${i}`, asset_tag: `PG-${tag}-T${i}`, status: 'active',
      purchase_date: '2026-01-01', purchase_cost: 1200, current_value: 1200,
      depreciation_method: 'straight_line', useful_life_years: 10, salvage_value: 0,
    })))
    console.log(`  (seeded ${N} items, ${N} stock lines, ${N} assets)\n`)

    const a = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, o)
    const { data: s } = await a.auth.signInWithPassword({ email, password })
    const H = { Authorization: `Bearer ${s.session.access_token}`, 'Content-Type': 'application/json' }
    const get = async p2 => { const r = await fetch(BASE + p2, { headers: H }); return { status: r.status, json: await r.json().catch(() => ({})) } }
    const post = async (p2, b) => { const r = await fetch(BASE + p2, { method: 'POST', headers: H, body: JSON.stringify(b) }); return { status: r.status, json: await r.json().catch(() => ({})) } }

    const prodList = await get('/api/products')
    ok(prodList.json.data?.length === N, `items list has all ${N} (got ${prodList.json.data?.length})`)
    const search = await get('/api/products?q=Item%2000')
    ok(search.json.data?.length === 100, `a search still returns the top 100 (got ${search.json.data?.length})`)

    const inv = await get('/api/inventory')
    ok(inv.json.data?.length === N, `stock list has all ${N} lines (got ${inv.json.data?.length})`)

    const dash = await get('/api/dashboard')
    ok(Math.round(dash.json.total_inventory_value ?? dash.json.data?.total_inventory_value ?? -1) === N * 6,
      `dashboard stock value ${N * 6} (got ${dash.json.total_inventory_value ?? dash.json.data?.total_inventory_value})`)

    const locs = await get('/api/locations')
    const yard = (locs.json.data ?? []).find(l => l.id === loc.id)
    ok(yard?.items === N * 2, `location shows ${N * 2} items on hand (got ${yard?.items})`)

    const assets = await get('/api/assets')
    ok(assets.json.data?.length === N, `tools list has all ${N} (got ${assets.json.data?.length})`)

    const sc = await post('/api/stock-counts', { location_id: loc.id, external_attendees: ['Test counter'] })
    ok(sc.status === 201, `stock count started (got ${sc.status} ${sc.json.error ?? ''})`)
    if (sc.json.data?.id) {
      const lines = await get(`/api/stock-counts/${sc.json.data.id}`)
      ok(lines.json.data?.lines?.length === N, `count covers all ${N} items (got ${lines.json.data?.lines?.length})`)
      await svc.from('stock_count_lines').delete().eq('stock_count_id', sc.json.data.id)
      await svc.from('stock_counts').delete().eq('id', sc.json.data.id)
    }

    const period = { period_start: '2026-11-01', period_end: '2026-11-30' }
    const t0 = Date.now()
    const run1 = await post('/api/assets/depreciation/run', period)
    ok(run1.status === 200 && run1.json.data?.assets_posted === N,
      `depreciation posts all ${N} assets (got ${run1.status} ${run1.json.data?.assets_posted ?? run1.json.error}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    const run2 = await post('/api/assets/depreciation/run', period)
    ok(run2.status === 200 && run2.json.data?.assets_posted === 0, `running it again posts nothing (got ${run2.json.data?.assets_posted ?? run2.json.error})`)
    const { count: logs } = await svc.from('asset_depreciation_log').select('id', { count: 'exact', head: true }).eq('org_id', orgId)
    ok(logs === N, `exactly ${N} depreciation entries in the log (got ${logs})`)

    const exp = await fetch(BASE + '/api/account/export', { headers: H })
    if (exp.ok) {
      const book = XLSX.read(Buffer.from(await exp.arrayBuffer()), { type: 'buffer' })
      const sheetRows = name => { const ws = book.Sheets[name]; return ws ? XLSX.utils.sheet_to_json(ws).length : -1 }
      const prodSheet = book.SheetNames.find(n => /item|product/i.test(n))
      const assetSheet = book.SheetNames.find(n => /asset|tool/i.test(n) && !/check|incid|maint|depre/i.test(n))
      ok(sheetRows(prodSheet) === N, `data export has all ${N} items in "${prodSheet}" (got ${sheetRows(prodSheet)})`)
      ok(sheetRows(assetSheet) === N, `data export has all ${N} assets in "${assetSheet}" (got ${sheetRows(assetSheet)})`)
    } else {
      ok(false, `data export downloads (got ${exp.status})`)
    }
  } catch (e) {
    console.log('ERROR', e.message); fails++
  } finally {
    if (made) { await svc.rpc('purge_organization', { p_org_id: made.orgId }); await svc.auth.admin.deleteUser(made.userId).catch(() => {}) }
    console.log(`\n${fails ? `${fails} FAILED` : 'ALL PASSED'} (test company removed)`)
    process.exit(fails ? 1 : 0)
  }
})()
