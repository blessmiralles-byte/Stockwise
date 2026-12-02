// Tool photos, signed in, through the real routes.
//
//   node scripts/test-tool-photos.js [baseUrl]      (default http://localhost:3005)
//
// Needs scripts/migrate-tool-photos.sql to have been run. Before that it
// checks only that the asset list still works and that an upload says photos
// aren't switched on (503), then stops.
//
// Two throwaway companies; one tool in company A. Checks: upload, the signed
// link serves the picture, list carries photo_url, replacing removes the old
// file, a viewer and another company can't touch it, remove, and that
// purging the company deletes its files. Both companies are always purged.
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const { createClient } = require(path.join(process.cwd(), 'node_modules', '@supabase', 'supabase-js'))
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter(l => /^[A-Z_]+=/.test(l))
  .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')] }))
const o = { auth: { persistSession: false }, realtime: { transport: class NoSocket {} } }
const svc = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, o)
const BASE = (process.argv[2] || 'http://localhost:3005').replace(/\/$/, '')
const BUCKET = 'tool-photos'

let fails = 0
const ok = (c, m) => { console.log(c ? '  PASS ' : '  FAIL ', m); if (!c) fails++ }
const users = {}, orgs = []

// A valid 1×1 JPEG.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')

const mk = async (key, meta) => {
  const email = `photos-${key}-${Date.now()}@example.com`, password = crypto.randomBytes(12).toString('base64url')
  const { data, error } = await svc.auth.admin.createUser({ email, password, email_confirm: true,
    user_metadata: { full_name: `Photos ${key} (delete me)`, onboarding_complete: true, ...meta } })
  if (error) throw new Error(`${key}: ${error.message}`)
  const a = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, o)
  const { data: s } = await a.auth.signInWithPassword({ email, password })
  const { data: p } = await svc.from('user_profiles').select('org_id').eq('id', data.user.id).single()
  users[key] = { id: data.user.id, token: s.session.access_token, orgId: p.org_id }
  return users[key]
}
const upload = async (who, assetId, buf = JPEG, type = 'image/jpeg') => {
  const form = new FormData()
  form.append('file', new Blob([buf], { type }), 'photo.jpg')
  const r = await fetch(`${BASE}/api/assets/${assetId}/photo`, { method: 'POST', headers: { Authorization: 'Bearer ' + users[who].token }, body: form })
  return { s: r.status, b: await r.json().catch(() => null) }
}
const call = async (who, method, url) => {
  const r = await fetch(BASE + url, { method, headers: { Authorization: 'Bearer ' + users[who].token } })
  return { s: r.status, b: await r.json().catch(() => null) }
}
const filesOf = async (prefix) => (await svc.storage.from(BUCKET).list(prefix, { limit: 100 })).data ?? []

;(async () => {
  try {
    console.log(`Tool photos against ${BASE}\n`)
    const a = await mk('a', { company_name: 'Photos A (delete me)' }); orgs.push(a.orgId)
    await mk('viewer', { org_id: a.orgId, role: 'viewer' })
    const b = await mk('b', { company_name: 'Photos B (delete me)' }); orgs.push(b.orgId)
    const { data: asset, error } = await svc.from('fixed_assets')
      .insert({ org_id: a.orgId, name: 'Photo drill', asset_tag: `PH-${crypto.randomBytes(2).toString('hex')}`, status: 'active',
        purchase_date: new Date().toISOString().slice(0, 10), purchase_cost: 100, current_value: 100 })
      .select('id').single()
    if (error) throw error

    const list0 = await call('a', 'GET', '/api/assets')
    ok(list0.s === 200 && list0.b?.data?.length === 1, `asset list works (${list0.s})`)

    const first = await upload('a', asset.id)
    if (first.s === 503) {
      ok(/migrate-tool-photos\.sql/.test(first.b?.error ?? ''), `before the migration an upload says what to run (${first.b?.error})`)
      console.log('\nPhotos are not set up in this database yet — run scripts/migrate-tool-photos.sql, then this again.')
      return
    }
    ok(first.s === 201 && first.b?.data?.photo_url, `upload (${first.s} ${first.b?.error ?? ''})`)

    const img = await fetch(first.b.data.photo_url)
    ok(img.ok && /image\/jpeg/.test(img.headers.get('content-type') ?? ''), `signed link serves the picture (${img.status} ${img.headers.get('content-type')})`)

    const list1 = await call('a', 'GET', '/api/assets')
    ok(!!list1.b?.data?.[0]?.photo_url, 'asset list carries a photo link')

    const { data: row1 } = await svc.from('fixed_assets').select('photo_path').eq('id', asset.id).single()
    ok(row1.photo_path?.startsWith(`${a.orgId}/${asset.id}/`), 'stored under the company and asset')

    const second = await upload('a', asset.id)
    const files = await filesOf(`${a.orgId}/${asset.id}`)
    ok(second.s === 201 && files.length === 1, `replacing leaves one file, not two (${files.length})`)

    ok((await upload('a', asset.id, Buffer.from('<svg/>'), 'image/svg+xml')).s === 400, 'an SVG is refused')
    ok((await upload('viewer', asset.id)).s === 403, 'a view-only member cannot upload')
    ok((await upload('b', asset.id)).s === 404, 'another company cannot upload to it')
    ok((await call('b', 'DELETE', `/api/assets/${asset.id}/photo`)).s === 404, 'another company cannot remove it')
    const listB = await call('b', 'GET', '/api/assets')
    ok((listB.b?.data ?? []).length === 0, 'another company does not see it')

    const del = await call('a', 'DELETE', `/api/assets/${asset.id}/photo`)
    ok(del.s === 200 && (await filesOf(`${a.orgId}/${asset.id}`)).length === 0, `remove deletes the file (${del.s})`)

    await upload('a', asset.id)   // leave one for the purge check
  } catch (e) {
    console.log('ERROR', e.message); fails++
  } finally {
    // The app's own purge (lib/org-purge) also clears Storage; here the
    // script does the same so nothing is left behind either way.
    for (const orgId of orgs) {
      const folders = (await svc.storage.from(BUCKET).list(orgId, { limit: 100 })).data ?? []
      for (const f of folders) {
        const names = ((await svc.storage.from(BUCKET).list(`${orgId}/${f.name}`)).data ?? []).map(x => `${orgId}/${f.name}/${x.name}`)
        if (names.length) await svc.storage.from(BUCKET).remove(names)
      }
      await svc.rpc('purge_organization', { p_org_id: orgId })
      const left = (await svc.storage.from(BUCKET).list(orgId)).data ?? []
      if (left.length) { console.log('  FAIL  photos left behind for', orgId); fails++ }
    }
    for (const u of Object.values(users)) await svc.auth.admin.deleteUser(u.id).catch(() => {})
    console.log(`\n${fails ? `${fails} FAILED` : 'ALL PASSED'} (test companies removed)`)
    process.exit(fails ? 1 : 0)
  }
})()
