-- Photos on tools / fixed assets (HANDOFF Step 8). Safe to run more than once.
--
-- One photo per asset, in a PRIVATE storage bucket. No storage policies are
-- created on purpose: with none, only the server (service role) can read or
-- write the bucket, and it always works inside one organization's folder
-- (<org_id>/<asset_id>/...). Browsers only ever get short-lived signed links.
-- See src/lib/tool-photos.ts.

-- 1. Where an asset's photo is stored (path inside the bucket).
alter table public.fixed_assets
  add column if not exists photo_path text;

-- 2. The bucket: private, 4 MB per file, photos only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tool-photos', 'tool-photos', false, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 3. Check: should return one row, public = false.
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'tool-photos';
