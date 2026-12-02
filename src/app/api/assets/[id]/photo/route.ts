import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { isReadOnly } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAuth } from '@/lib/api-auth'
import { PHOTO_BUCKET, PHOTO_LINK_SECONDS, ownsPath, photoPath, photoRefusal } from '@/lib/tool-photos'

/**
 * POST   /api/assets/:id/photo   multipart form, field "file" → { data: { photo_url } }
 * DELETE /api/assets/:id/photo
 *
 * One photo per tool/asset (lib/tool-photos). Anyone who can edit assets may
 * set it; view-only roles can't. Replacing a photo removes the old file.
 */

const NOT_SET_UP = 'Photos aren’t switched on for this database yet. Run scripts/migrate-tool-photos.sql in Supabase.'

async function loadAsset(supabase: ReturnType<typeof createServiceClient>, orgId: string, id: string) {
  return supabase.from('fixed_assets').select('id, photo_path').eq('id', id).eq('org_id', orgId).maybeSingle()
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  if (isReadOnly(auth.role)) return NextResponse.json({ error: 'Your role is view-only.' }, { status: 403 })

  const { id } = await params
  let file: File | null = null
  try {
    const form = await req.formData()
    const f = form.get('file')
    file = f instanceof File ? f : null
  } catch {
    return NextResponse.json({ error: 'Send the photo as a form upload.' }, { status: 400 })
  }
  const refused = photoRefusal(file)
  if (refused) return NextResponse.json({ error: refused }, { status: 400 })

  const supabase = createServiceClient()
  const { data: asset, error: aErr } = await loadAsset(supabase, auth.orgId, id)
  if (aErr) {
    if (/photo_path/.test(aErr.message ?? '')) return NextResponse.json({ error: NOT_SET_UP }, { status: 503 })
    console.error('[POST /api/assets/:id/photo] asset', aErr.message)
    return NextResponse.json({ error: 'Could not load that asset.' }, { status: 500 })
  }
  if (!asset) return NextResponse.json({ error: 'Asset not found' }, { status: 404 })

  const path = photoPath(auth.orgId, id, file!.type, crypto.randomBytes(8).toString('hex'))
  const bucket = supabase.storage.from(PHOTO_BUCKET)
  const { error: upErr } = await bucket.upload(path, Buffer.from(await file!.arrayBuffer()), {
    contentType: file!.type, upsert: false,
  })
  if (upErr) {
    if (/bucket not found/i.test(upErr.message ?? '')) return NextResponse.json({ error: NOT_SET_UP }, { status: 503 })
    console.error('[POST /api/assets/:id/photo] upload', upErr.message)
    return NextResponse.json({ error: 'Could not save the photo. Please try again.' }, { status: 500 })
  }

  const { error: updErr } = await supabase.from('fixed_assets')
    .update({ photo_path: path }).eq('id', id).eq('org_id', auth.orgId)
  if (updErr) {
    await bucket.remove([path])   // don't leave an orphan behind
    console.error('[POST /api/assets/:id/photo] update', updErr.message)
    return NextResponse.json({ error: 'Could not save the photo. Please try again.' }, { status: 500 })
  }

  // The old file, now unused. Only ever one of this org's own.
  const old = (asset as any).photo_path as string | null
  if (old && old !== path && ownsPath(old, auth.orgId, id)) await bucket.remove([old])

  const { data: signed } = await bucket.createSignedUrl(path, PHOTO_LINK_SECONDS)
  return NextResponse.json({ data: { photo_url: signed?.signedUrl ?? null } }, { status: 201 })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  if (isReadOnly(auth.role)) return NextResponse.json({ error: 'Your role is view-only.' }, { status: 403 })

  const { id } = await params
  const supabase = createServiceClient()
  const { data: asset, error: aErr } = await loadAsset(supabase, auth.orgId, id)
  if (aErr) {
    if (/photo_path/.test(aErr.message ?? '')) return NextResponse.json({ error: NOT_SET_UP }, { status: 503 })
    return NextResponse.json({ error: 'Could not load that asset.' }, { status: 500 })
  }
  if (!asset) return NextResponse.json({ error: 'Asset not found' }, { status: 404 })

  const old = (asset as any).photo_path as string | null
  if (!old) return NextResponse.json({ data: { photo_url: null } })

  const { error: updErr } = await supabase.from('fixed_assets')
    .update({ photo_path: null }).eq('id', id).eq('org_id', auth.orgId)
  if (updErr) return NextResponse.json({ error: 'Could not remove the photo. Please try again.' }, { status: 500 })
  if (ownsPath(old, auth.orgId, id)) await supabase.storage.from(PHOTO_BUCKET).remove([old])

  return NextResponse.json({ data: { photo_url: null } })
}
