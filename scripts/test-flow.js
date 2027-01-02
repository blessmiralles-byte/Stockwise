// End-to-end stock cycle, signed in, through the real routes (HANDOFF Step 6).
//
//   node scripts/test-flow.js [baseUrl]      (default http://localhost:3005)
//
// Not part of `npm run build`: it needs a running server and the real database.
// Creates a throwaway company (owner + procurement + operations), then:
//
//   purchase order 20 @ 10 → submit → approve → receive into Main
//   → issue 8 to job J-100 → return 3 from the job → return 2 to the vendor (credit)
//   → transfer 4 Main → Site (received 3, then 1) → count Main: 9 on the shelf, 7 counted
//   → approve the count
//
// After each step it checks the stock on hand per location, and at the end the
// ledger, the valuation report, the journal, the demand forecast (net of the job
// return) and vendor performance (the vendor return). The company is always purged,
// even when a step fails.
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
const users = {}            // role → { id, email, password, token }
let orgId

const call = async (role, method, url, body) => {
  const r = await fetch(BASE + url, {
    method,
    headers: { Authorization: 'Bearer ' + users[role].token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  let b = null
  try { b = await r.json() } catch {}
  return { s: r.status, b }
}
/** A call the flow depends on: a failure stops the run (and still purges). */
const must = async (role, method, url, body, label) => {
  const r = await call(role, method, url, body)
  ok(r.s < 300, `${label} (${r.s}${r.s >= 300 ? ' ' + JSON.stringify(r.b?.error ?? r.b) : ''})`)
  if (r.s >= 300) throw new Error(`stopped at: ${label}`)
  return r.b
}

/** Stock on hand per location id, read the way the app reads it. */
const stock = async () => {
  const r = await call('owner', 'GET', '/api/inventory')
  const m = {}
  for (const b of r.b?.data ?? []) if (b.product?.id === P) m[b.location?.id] = Number(b.quantity)
  return m
}
const expectStock = async (want, label) => {
  const have = await stock()
  const got = Object.fromEntries(Object.entries(want).map(([k]) => [k, have[LOC[k]] ?? 0]))
  ok(Object.entries(want).every(([k, v]) => got[k] === v), `${label}: ${Object.entries(got).map(([k, v]) => `${k} ${v}`).join(', ')}`)
}

let P, V, LOC = {}

;(async () => {
  try {
    console.log(`Stock cycle against ${BASE}`)

    // ── A company with three people ───────────────────────────────────────────
    const stamp = Date.now()
    const mk = async (role, meta) => {
      const email = `flow-${role}-${stamp}@example.com`, password = crypto.randomBytes(12).toString('base64url')
      const { data, error } = await svc.auth.admin.createUser({ email, password, email_confirm: true,
        user_metadata: { full_name: `Flow ${role} (delete me)`, onboarding_complete: true, ...meta } })
      if (error) throw new Error(`${role}: ${error.message}`)
      users[role] = { id: data.user.id, email, password }
    }
    await mk('owner', { company_name: 'Flow test (delete me)' })
    const { data: op } = await svc.from('user_profiles').select('org_id').eq('id', users.owner.id).single()
    orgId = op.org_id
    await mk('procurement', { org_id: orgId, role: 'procurement' })
    await mk('operations', { org_id: orgId, role: 'operations' })
    const { data: profs } = await svc.from('user_profiles').select('id, role, org_id').in('id', Object.values(users).map(u => u.id))
    if (profs.length !== 3 || profs.some(p => p.org_id !== orgId)) throw new Error('team members did not land in the test company')

    // Pro, so purchase orders go through the approval chain.
    { const { error } = await svc.from('organizations').update({ plan: 'pro' }).eq('id', orgId); if (error) throw error }

    for (const role of Object.keys(users)) {
      const a = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, o)
      const { data, error } = await a.auth.signInWithPassword({ email: users[role].email, password: users[role].password })
      if (error) throw new Error(`sign in ${role}: ${error.message}`)
      users[role].token = data.session.access_token
    }

    // Master data straight into the database: the routes under test are the movements.
    const ins = async (table, row) => {
      const { data, error } = await svc.from(table).insert({ org_id: orgId, ...row }).select('id').single()
      if (error) throw new Error(`${table}: ${error.message}`)
      return data.id
    }
    LOC.Main = await ins('locations', { name: 'Main', code: 'MAIN' })
    LOC.Site = await ins('locations', { name: 'Site', code: 'SITE' })
    V = await ins('suppliers', { name: 'Flow Vendor' })
    P = await ins('products', { name: 'Flow widget', sku: `FLOW-${crypto.randomBytes(2).toString('hex')}`, unit_of_measure: 'pcs', is_active: true })

    // ── 1. Purchase order → approval ──────────────────────────────────────────
    step('1. Purchase order 20 @ 10, submitted by procurement, approved by the owner')
    const po = (await must('procurement', 'POST', '/api/purchase-orders',
      { supplier_id: V, lines: [{ product_id: P, quantity_ordered: 20, unit_cost: 10 }] }, 'procurement creates the order')).data
    await must('procurement', 'PATCH', `/api/purchase-orders/${po.id}`, { status: 'pending_approval' }, 'procurement submits it')
    {
      const g = await call('owner', 'GET', `/api/purchase-orders/${po.id}`)
      ok(g.b?.data?.status === 'pending_approval', `waiting for approval (status ${g.b?.data?.status})`)
      const line = g.b?.data?.lines?.[0]
      const early = await call('owner', 'POST', `/api/purchase-orders/${po.id}/receive`, { lines: [{ line_id: line.id, quantity_received: 1, to_location_id: LOC.Main }] })
      ok(early.s === 400, `nothing can be received before approval (${early.s})`)
      const self = await call('procurement', 'PATCH', `/api/purchase-orders/${po.id}`, { status: 'approved' })
      ok(self.s >= 400 && self.s < 500, `procurement cannot approve its own order (${self.s})`)
      po.line = line.id
    }
    await must('owner', 'PATCH', `/api/purchase-orders/${po.id}`, { status: 'approved' }, 'owner approves')
    await expectStock({ Main: 0, Site: 0 }, 'nothing in stock yet')

    // ── 2. Receive ─────────────────────────────────────────────────────────────
    step('2. Receive all 20 into Main')
    {
      const sod = await call('procurement', 'POST', `/api/purchase-orders/${po.id}/receive`, { lines: [{ line_id: po.line, quantity_received: 20, to_location_id: LOC.Main }] })
      ok(sod.s === 403, `procurement cannot receive its own order (${sod.s})`)
    }
    const rec = await must('owner', 'POST', `/api/purchase-orders/${po.id}/receive`,
      { lines: [{ line_id: po.line, quantity_received: 20, to_location_id: LOC.Main }] }, 'owner receives 20')
    ok(rec.data?.new_status === 'received', `order is received (${rec.data?.new_status})`)
    await expectStock({ Main: 20, Site: 0 }, 'after receiving')

    // ── 3. Issue to a job ──────────────────────────────────────────────────────
    step('3. Issue 8 to job J-100')
    await must('owner', 'POST', '/api/inventory',
      { transaction_type: 'consumption', product_id: P, quantity: 8, from_location_id: LOC.Main, job_code: 'J-100' }, 'issue 8')
    {
      const over = await call('owner', 'POST', '/api/inventory',
        { transaction_type: 'consumption', product_id: P, quantity: 500, from_location_id: LOC.Main, job_code: 'J-100' })
      ok(over.s >= 400 && over.s < 500, `issuing more than is on the shelf is refused (${over.s})`)
    }
    await expectStock({ Main: 12, Site: 0 }, 'after the issue')

    // ── 4. Return from the job ─────────────────────────────────────────────────
    step('4. Return 3 from job J-100')
    {
      const g = await call('owner', 'GET', `/api/returns?product_id=${P}`)
      const job = g.b?.data?.from_jobs?.find(j => j.job_code === 'J-100')
      ok(job?.net_qty === 8, `J-100 shows 8 out on the job (${job?.net_qty})`)
    }
    const jr = await must('owner', 'POST', '/api/returns',
      { kind: 'job', product_id: P, quantity: 3, location_id: LOC.Main, job_code: 'J-100' }, 'return 3')
    ok(jr.credited === 30, `job credited 30 (${jr.credited})`)
    {
      const over = await call('owner', 'POST', '/api/returns', { kind: 'job', product_id: P, quantity: 6, location_id: LOC.Main, job_code: 'J-100' })
      ok(over.s === 409, `returning more than is still out (5) is refused (${over.s})`)
    }
    await expectStock({ Main: 15, Site: 0 }, 'after the job return')

    // ── 5. Return to the vendor ────────────────────────────────────────────────
    step('5. Return 2 to the vendor against the order, for credit')
    await must('owner', 'POST', '/api/returns',
      { kind: 'vendor', product_id: P, quantity: 2, location_id: LOC.Main, purchase_order_id: po.id, outcome: 'credit' }, 'vendor return 2')
    {
      const g = await call('owner', 'GET', `/api/purchase-orders/${po.id}`)
      const l = g.b?.data?.lines?.[0]
      ok(Number(l?.quantity_ordered) === 18 && Number(l?.quantity_received) === 18,
        `order line now 18 ordered / 18 received (${l?.quantity_ordered} / ${l?.quantity_received})`)
      ok(g.b?.data?.status === 'received', `order still received (${g.b?.data?.status})`)
    }
    await expectStock({ Main: 13, Site: 0 }, 'after the vendor return')

    // ── 6. Transfer ────────────────────────────────────────────────────────────
    step('6. Transfer 4 from Main to Site, delivered 3 then 1')
    const tr = (await must('owner', 'POST', '/api/transfers',
      { product_id: P, quantity: 4, from_location_id: LOC.Main, to_location_id: LOC.Site }, 'ship 4')).data
    await expectStock({ Main: 9, Site: 0 }, 'while in transit')
    {
      const r1 = await must('owner', 'POST', `/api/transfers/${tr.id}/receive`, { quantity_received: 3 }, 'receive 3 at Site')
      ok(r1.short === true && r1.fully_received === false, 'marked short, 1 still in transit')
      const over = await call('owner', 'POST', `/api/transfers/${tr.id}/receive`, { quantity_received: 2 })
      ok(over.s === 422, `receiving 2 when 1 is left is refused (${over.s})`)
      const r2 = await must('owner', 'POST', `/api/transfers/${tr.id}/receive`, { quantity_received: 1 }, 'receive the last 1')
      ok(r2.fully_received === true, 'delivery complete')
    }
    await expectStock({ Main: 9, Site: 4 }, 'after the transfer')

    // ── 7. Stock count with a shortage ─────────────────────────────────────────
    step('7. Count Main: 9 on the books, 7 counted')
    const sc = (await must('operations', 'POST', '/api/stock-counts',
      { location_id: LOC.Main, external_attendees: ['Flow auditor'], counts: [{ product_id: P, counted_qty: 7 }] }, 'operations starts the count')).data
    {
      const frozen = await call('owner', 'POST', '/api/inventory',
        { transaction_type: 'consumption', product_id: P, quantity: 1, from_location_id: LOC.Main, job_code: 'J-100' })
      ok(frozen.s >= 400 && frozen.s < 500, `Main is frozen while counted (${frozen.s})`)
      const d = await call('operations', 'GET', `/api/stock-counts/${sc.id}`)
      const lines = d.b?.data?.lines ?? d.b?.lines ?? []
      const l = lines.find(x => x.product_id === P || x.product?.id === P)
      ok(Number(l?.system_qty) === 9 && Number(l?.counted_qty) === 7, `count line: system ${l?.system_qty}, counted ${l?.counted_qty}`)
    }
    await must('operations', 'PATCH', `/api/stock-counts/${sc.id}`, { status: 'reviewing' }, 'sent for review')
    {
      const sod = await call('operations', 'POST', `/api/stock-counts/${sc.id}/approve`)
      ok(sod.s === 403, `the person who counted cannot approve it (${sod.s})`)
    }
    const ap = await must('owner', 'POST', `/api/stock-counts/${sc.id}/approve`, null, 'owner approves the count')
    ok(ap.data?.adjustments_posted === 1, `one adjustment posted (${ap.data?.adjustments_posted})`)
    {
      const again = await call('owner', 'POST', `/api/stock-counts/${sc.id}/approve`)
      ok(again.s === 400, `approving twice is refused (${again.s})`)
    }
    await expectStock({ Main: 7, Site: 4 }, 'after the count')

    // ── 8. Reports ─────────────────────────────────────────────────────────────
    step('8. Reports agree with the shelf')
    {
      const l = await call('owner', 'GET', `/api/inventory/ledger?product_id=${P}`)
      ok(l.s === 200, `ledger opens (${l.s})`)
      ok(l.b?.data?.[0]?.running_balance === 11, `ledger closing balance 11 (${l.b?.data?.[0]?.running_balance})`)
      const t = l.b?.totals
      ok(t?.qty_in - t?.qty_out === 11, `ledger in − out = 11 (in ${t?.qty_in}, out ${t?.qty_out})`)
    }
    const day = d => new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10)
    const from = day(-1), to = day(1)

    // ── No vendor invoice: reimbursed instead ──────────────────────────────────
    step('8a. No invoice will come: the order is settled as a reimbursement')
    {
      const rni0 = (await call('owner', 'GET', '/api/reports/received-not-invoiced')).b
      ok(rni0?.data?.some(r => r.id === po.id && r.state === 'not_invoiced'), 'before: the order is waiting for an invoice')
      const bad = await call('owner', 'POST', `/api/accounting/match/${po.id}`, { method: 'reimbursement', invoice_date: day(0), invoice_amount: 180 })
      ok(bad.s === 400, `a reimbursement without a name is refused (${bad.s})`)
      await must('owner', 'POST', `/api/accounting/match/${po.id}`,
        { method: 'reimbursement', settled_to: 'Flow Staffer', invoice_no: 'R-1', invoice_date: day(0), invoice_amount: 180 }, 'reimbursed 180 to Flow Staffer')
      const rni = (await call('owner', 'GET', '/api/reports/received-not-invoiced')).b
      ok(!rni?.data?.some(r => r.id === po.id), 'it leaves "Received, not invoiced"')
      const all = (await call('owner', 'GET', '/api/reports/received-not-invoiced?all=1')).b?.data?.find(r => r.id === po.id)
      ok(all?.settlement === 'Reimbursement to Flow Staffer · R-1', `shown as "${all?.settlement}"`)
      const pay = (await call('owner', 'GET', '/api/accounting/payables')).b?.data?.find(r => r.id === po.id)
      ok(pay?.settlement_method === 'reimbursement' && pay?.payable_to === 'staff', `payables feed: owed to staff, not the vendor (${pay?.payable_to})`)
      const jr = (await call('owner', 'GET', `/api/reports/journal?from=${from}&to=${to}`)).b
      const e = (jr?.data ?? []).find(x => x.product === po.po_number && x.type === 'Reimbursement')
      ok(e?.credit_account === 'Reimbursements Payable' && e?.debit_account === 'GR/IR Clearing' && Math.round(e?.amount) === 180,
        `journal: GR/IR → Reimbursements Payable 180 (${e?.debit_account} → ${e?.credit_account} ${e?.amount})`)
      ok(!(jr?.data ?? []).some(x => x.product === po.po_number && x.credit_account === 'Accounts Payable'), 'nothing raised in Accounts Payable for it')
    }
    {
      const v = await call('owner', 'GET', `/api/reports/valuation?from=${from}&to=${to}`)
      const s = v.b?.data?.summary
      ok(v.s === 200, `valuation opens (${v.s})`)
      ok(s?.purchases_value === 180, `purchases 200 less 20 returned = 180 (${s?.purchases_value})`)
      ok(s?.issues_value === 50, `issues 80 less 30 returned = 50 (${s?.issues_value})`)
      ok(s?.adjustments_value === -20, `count shortage −20 (${s?.adjustments_value})`)
      ok(s?.closing_value === 110, `closing value 110 = 11 × 10 (${s?.closing_value})`)
      const line = v.b?.data?.lines?.find(x => x.product?.id === P)
      ok(line?.closing_qty === 11, `closing quantity 11 (${line?.closing_qty})`)
    }
    {
      const j = await call('owner', 'GET', `/api/reports/journal?from=${from}&to=${to}`)
      ok(j.s === 200, `journal opens (${j.s})`)
      const d = Math.round((j.b?.total_debit ?? NaN) * 100), c = Math.round((j.b?.total_credit ?? NaN) * 100)
      ok(d === c && d > 0, `journal balances: debit ${j.b?.total_debit}, credit ${j.b?.total_credit}`)
    }
    {
      const f = await call('owner', 'GET', '/api/forecasting?days_back=30')
      const row = f.b?.data?.find(r => r.product?.id === P)
      ok(f.s === 200, `forecast opens (${f.s})`)
      ok(row?.total_consumed === 5, `forecast uses 8 issued less 3 returned = 5 (${row?.total_consumed})`)
    }
    {
      const v = await call('owner', 'GET', `/api/reports/vendor-performance?from=${from}&to=${to}`)
      const row = v.b?.data?.find(r => r.vendor_id === V)
      ok(v.s === 200, `vendor performance opens (${v.s})`)
      ok(row?.returns === 1 && row?.returned_value === 20, `vendor shows 1 return worth 20 (${row?.returns}, ${row?.returned_value})`)
      ok(row?.return_rate_pct === 10, `return rate 20 of 200 delivered = 10% (${row?.return_rate_pct})`)
    }

    // ── Goods received with NO purchase order ──────────────────────────────────
    // Last, so the stock and report totals checked above are unaffected.
    step('9. A store purchase with no PO, settled as cash; opening stock needs nothing')
    {
      const store = await must('owner', 'POST', '/api/inventory',
        { transaction_type: 'purchase', product_id: P, quantity: 2, unit_cost: 15, to_location_id: LOC.Site, reference_no: 'STORE-1' }, 'store run: 2 @ 15 into Site, no PO')
      const opening = await must('owner', 'POST', '/api/inventory',
        { transaction_type: 'purchase', product_id: P, quantity: 1, unit_cost: 9, to_location_id: LOC.Site, reference_no: 'Opening stock' }, 'opening stock: 1 @ 9')
      const storeId = store.transaction_id, openingId = opening.transaction_id
      ok(!!storeId && !!openingId, 'the movements return their ids')

      const r0 = (await call('owner', 'GET', '/api/reports/received-not-invoiced')).b
      const waiting = (r0?.receipts ?? []).find(r => r.id === storeId)
      ok(waiting && !waiting.settlement && waiting.value === 30, `listed under receipts without a PO, waiting, value 30 (${waiting?.value})`)
      ok(!(r0?.receipts ?? []).some(r => r.id === openingId), 'opening stock is not listed: nothing is owed')
      const accrualBefore = r0?.summary?.accrual

      const onOpening = await call('owner', 'POST', `/api/accounting/receipts/${openingId}`, { method: 'cash', date: day(0), amount: 9 })
      ok(onOpening.s === 409, `settling opening stock is refused (${onOpening.s})`)
      const noDate = await call('owner', 'POST', `/api/accounting/receipts/${storeId}`, { method: 'cash', amount: 30 })
      ok(noDate.s === 400, `a payment without a date is refused (${noDate.s})`)
      const paid = await must('owner', 'POST', `/api/accounting/receipts/${storeId}`,
        { method: 'cash', reference: 'RCPT-77', date: day(0), amount: 31 }, 'paid 31 in cash (1 more than received)')
      ok(paid.data?.variance === 1, `variance 1 (${paid.data?.variance})`)

      const r1 = (await call('owner', 'GET', '/api/reports/received-not-invoiced')).b
      ok(!(r1?.receipts ?? []).some(r => r.id === storeId), 'it leaves the list')
      ok(Math.round((accrualBefore - r1?.summary?.accrual) * 100) / 100 === 30, `the accrual drops by 30 (${accrualBefore} → ${r1?.summary?.accrual})`)

      const jr = (await call('owner', 'GET', `/api/reports/journal?from=${from}&to=${to}`)).b
      const cash = (jr?.data ?? []).find(x => x.reference === 'RCPT-77' && x.type === 'Cash Purchase')
      ok(cash?.debit_account === 'GR/IR Clearing' && cash?.credit_account === 'Cash' && cash?.amount === 30, `journal: GR/IR → Cash 30 (${cash?.debit_account} → ${cash?.credit_account} ${cash?.amount})`)
      const ppv = (jr?.data ?? []).find(x => x.reference === 'RCPT-77' && x.type === 'Purchase Price Variance')
      ok(ppv?.credit_account === 'Cash' && ppv?.amount === 1, `the extra 1 is a price variance against Cash (${ppv?.amount})`)
      const op = (jr?.data ?? []).find(x => x.type === 'Opening Stock')
      ok(op?.credit_account === 'Opening Balance Equity' && op?.amount === 9, `opening stock → Opening Balance Equity 9 (${op?.credit_account} ${op?.amount})`)
      ok(Math.round(jr?.total_debit * 100) === Math.round(jr?.total_credit * 100), `journal still balances (${jr?.total_debit} / ${jr?.total_credit})`)
      const pay = (await call('owner', 'GET', '/api/accounting/payables')).b
      const pr = (pay?.receipts ?? []).find(r => r.transaction_id === storeId)
      ok(pr?.settlement_method === 'cash' && pr?.payable_to === 'none', `payables feed: paid in cash, nothing owed (${pr?.payable_to})`)
    }
  } catch (e) {
    console.log('\nERROR', e.message); fails++
  } finally {
    if (orgId) {
      const { error } = await svc.rpc('purge_organization', { p_org_id: orgId })
      if (error) { console.log('PURGE FAILED', error.message); fails++ }
    }
    for (const u of Object.values(users)) await svc.auth.admin.deleteUser(u.id).catch(() => {})
    console.log(`\n${fails ? `${fails} FAILED` : 'ALL PASSED'} (test company removed)`)
    process.exit(fails ? 1 : 0)
  }
})()
