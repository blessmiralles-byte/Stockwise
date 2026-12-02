import type { SupabaseClient } from '@supabase/supabase-js'
import { selectAll } from '@/lib/fetch-paged'

/**
 * One photo per tool / fixed asset, in a PRIVATE Supabase Storage bucket.
 *
 * Nothing reads the bucket directly: there are no storage policies, so only
 * the server (service role) can touch it, always scoped by org. Pages get
 * short-lived signed links from the API. Files live at
 *   <org_id>/<asset_id>/<random>.<ext>
 * so a company's photos can be found, and removed, by their prefix.
 *
 * Set up by scripts/migrate-tool-photos.sql (bucket + fixed_assets.photo_path).
 * Until that has been run, reads quietly return no photos and uploads say so.
 */

export const PHOTO_BUCKET = 'tool-photos'
/** Below Vercel's 4.5 MB request limit; the browser shrinks photos well under it first. */
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024
export const PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png':  'png',
  'image/webp': 'webp',
}
/** How long a signed link to a photo stays valid. */
export const PHOTO_LINK_SECONDS = 60 * 60

/** Why a file can't be used as a photo, or null if it can. */
export function photoRefusal(file: { type: string; size: number } | null): string | null {
  if (!file) return 'Choose a photo to upload.'
  if (!PHOTO_TYPES[file.type]) return 'Use a JPEG, PNG or WebP photo.'
  if (file.size <= 0) return 'That file is empty.'
  if (file.size > PHOTO_MAX_BYTES) return 'That photo is too large (4 MB at most).'
  return null
}

export function photoPath(orgId: string, assetId: string, type: string, random: string): string {
  return `${orgId}/${assetId}/${random}.${PHOTO_TYPES[type] ?? 'jpg'}`
}

/** A stored path belongs to this org and asset (never trust one from elsewhere). */
export function ownsPath(path: string | null | undefined, orgId: string, assetId?: string): boolean {
  if (!path) return false
  return assetId ? path.startsWith(`${orgId}/${assetId}/`) : path.startsWith(`${orgId}/`)
}

/** photo_path for each asset of the org that has one. Empty if photos aren't set up yet. */
export async function loadPhotoPaths(supabase: SupabaseClient, orgId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  // Paged: a register of over 1,000 tools would otherwise lose photos past the cap.
  const { rows, error } = await selectAll(() => supabase
    .from('fixed_assets')
    .select('id, photo_path')
    .eq('org_id', orgId)
    .not('photo_path', 'is', null)
    .order('id'))
  if (error) return out   // column not there yet (migration not run)
  for (const r of rows as { id: string; photo_path: string }[]) {
    if (ownsPath(r.photo_path, orgId, r.id)) out.set(r.id, r.photo_path)
  }
  return out
}

/** Signed links for a set of stored paths: path → url. Missing files are left out. */
export async function signPhotos(supabase: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (paths.length === 0) return out
  for (let i = 0; i < paths.length; i += 500) {
    const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths.slice(i, i + 500), PHOTO_LINK_SECONDS)
    if (error) continue
    for (const s of data ?? []) if (s.path && s.signedUrl && !s.error) out.set(s.path, s.signedUrl)
  }
  return out
}

/** Remove every photo a company has. Best effort: used after its data is gone. */
export async function removeOrgPhotos(supabase: SupabaseClient, orgId: string): Promise<void> {
  const bucket = supabase.storage.from(PHOTO_BUCKET)
  const { data: folders, error } = await bucket.list(orgId, { limit: 1000 })
  if (error || !folders) return
  for (const f of folders) {
    const { data: files } = await bucket.list(`${orgId}/${f.name}`, { limit: 1000 })
    const names = (files ?? []).map(x => `${orgId}/${f.name}/${x.name}`)
    if (names.length) await bucket.remove(names)
  }
}
