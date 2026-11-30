// A company that pays again must lose any old retention countdown.
//
//   node scripts/test-retention-reset.js <baseUrl>
//
// LOCAL SERVER ONLY: start it with LEMONSQUEEZY_WEBHOOK_SECRET=local-webhook-test
// and LEMONSQUEEZY_VARIANT_PRO_STANDARD=999001, because the webhooks here are
// signed with that test secret. Checks:
//   1. expired → plan cancelled, countdown kept;
//   2. resumed (active) → countdown cleared (start date and "warnings sent");
//   3. Tools Free switch from a lapsed trial with warnings → cleared.
// Throwaway companies, removed at the end.
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const { createClient } = require(path.join(process.cwd(), 'node_modules', '@supabase', 'supabase-js'))
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter(l => /^[A-Z_]+=/.test(l))
  .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')] }))
const o = { auth: { persistSession: false }, realtime: { transport: class NoSocket {} } }
const svc = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, o)
const BASE = (process.argv[2] || 'http://localhost:3007').replace(/\/$/, '')
const SECRET = 'local-webhook-test', VARIANT = '999001'
if (!/localhost|127\.0\.0\.1/.test(BASE)) { console.error('Local server only (test webhook secret).'); process.exit(2) }

let fails = 0
const ok = (c, m) => { console.log(c ? '  PASS ' : '  FAIL ', m); if (!c) fails++ }
const made = []
const OLD = { inactive_since: '2026-10-01T00:00:00Z', retention_emails: { warn_first: '2026-10-20T00:00:00Z', warn_final: '2026-10-28T00:00:00Z' } }

async function company(tag, fields) {
  const email = `retention-${tag}-${Date.now()}@example.com`, password = crypto.randomBytes(12).toString('base64url')
  const { data, error } = await svc.auth.admin.createUser({ email, password, email_confirm: true,
    user_metadata: { full_name: `Retention ${tag} (delete me)`, company_name: `Retention ${tag} (delete me)`, onboarding_complete: true } })
  if (error) throw error
  const { data: p } = await svc.from('user_profiles').select('org_id').eq('id', data.user.id).single()
  made.push({ userId: data.user.id, orgId: p.org_id })
  const { error: uErr } = await svc.from('organizations').update(fields).eq('id', p.org_id)
  if (uErr) throw uErr
  return { orgId: p.org_id, email, password }
}
const read = async id => (await svc.from('organizations').select('plan, plan_status, inactive_since, retention_emails').eq('id', id).single()).data
async function webhook(event, orgId, status) {
  const body = JSON.stringify({
    meta: { event_name: event, custom_data: { org_id: orgId } },
    data: { id: `sub-test-${orgId.slice(0, 8)}`, attributes: { status, variant_id: Number(VARIANT), customer_id: 1 } },
  })
  const sig = crypto.createHmac('sha256', SECRET).update(body, 'utf8').digest('hex')
  const r = await fetch(`${BASE}/api/billing/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': sig }, body })
  return r.status
}

;(async () => {
  try {
    console.log(`Retention reset against ${BASE}\n`)

    console.log('Paid company that lapses, then pays again')
    const A = await company('paid', { plan: 'pro', plan_status: 'active', ...OLD })
    ok(await webhook('subscription_expired', A.orgId, 'expired') === 200, 'expired webhook accepted')
    let a = await read(A.orgId)
    ok(a.plan_status === 'cancelled' && a.inactive_since && Object.keys(a.retention_emails ?? {}).length === 2,
      `while lapsed the countdown is kept (${a.plan_status}, since ${a.inactive_since?.slice(0, 10)})`)
    ok(await webhook('subscription_resumed', A.orgId, 'active') === 200, 'resumed webhook accepted')
    a = await read(A.orgId)
    ok(a.plan === 'pro' && a.plan_status === 'active', `active on Pro again (${a.plan}/${a.plan_status})`)
    ok(a.inactive_since === null && Object.keys(a.retention_emails ?? {}).length === 0,
      `countdown cleared (since ${a.inactive_since}, emails ${JSON.stringify(a.retention_emails)})`)

    console.log('\nLapsed trial with warnings switches to Tools Free')
    const B = await company('trial', { plan: 'trial', plan_status: 'active', trial_ends_at: '2026-09-01T00:00:00Z', ...OLD, inactive_since: null })
    const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, o)
    const { data: s } = await anon.auth.signInWithPassword({ email: B.email, password: B.password })
    const r = await fetch(`${BASE}/api/billing/tools-free`, { method: 'POST', headers: { Authorization: `Bearer ${s.session.access_token}` } })
    ok(r.status === 200, `switch accepted (got ${r.status})`)
    const b = await read(B.orgId)
    ok(b.plan === 'tools_free' && Object.keys(b.retention_emails ?? {}).length === 0,
      `on Tools Free with no warnings carried over (${b.plan}, ${JSON.stringify(b.retention_emails)})`)
  } catch (e) {
    console.log('ERROR', e.message); fails++
  } finally {
    for (const m of made) { await svc.rpc('purge_organization', { p_org_id: m.orgId }); await svc.auth.admin.deleteUser(m.userId).catch(() => {}) }
    console.log(`\n${fails ? `${fails} FAILED` : 'ALL PASSED'} (${made.length} test companies removed)`)
    process.exit(fails ? 1 : 0)
  }
})()
