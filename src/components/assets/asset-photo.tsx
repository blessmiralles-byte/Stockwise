'use client'

import { useRef, useState } from 'react'
import { Building2, Camera, Loader2, Trash2, X, AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'

/**
 * A tool's photo on its card, and the dialog to add, change or remove it.
 * Storage and permissions are on the server (/api/assets/:id/photo,
 * lib/tool-photos); this only shrinks the picture before sending it.
 */

/** Longest side, in pixels, of what is uploaded. Plenty for "which drill is this". */
const MAX_SIDE = 1600

/** A phone photo is often 4–8 MB; re-encode it as a JPEG no wider than MAX_SIDE. */
async function shrink(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('That file could not be read as a picture.'))
      i.src = url
    })
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.naturalWidth * scale)
    canvas.height = Math.round(img.naturalHeight * scale)
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not prepare the photo.'))), 'image/jpeg', 0.85))
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function AssetPhoto({ asset, canEdit, onChanged }: {
  asset: { id: string; name: string; photo_url?: string | null }
  canEdit: boolean
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement | null>(null)
  const photo = asset.photo_url ?? null

  const upload = async (file: File | undefined) => {
    if (!file) return
    setBusy('upload'); setError('')
    try {
      const blob = await shrink(file)
      const form = new FormData()
      form.append('file', new File([blob], 'photo.jpg', { type: 'image/jpeg' }))
      const res = await fetch(`/api/assets/${asset.id}/photo`, { method: 'POST', body: form })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(json.error ?? 'Could not save the photo.'); return }
      onChanged()
      setOpen(false)
    } catch (e: any) {
      setError(e?.message ?? 'Could not save the photo.')
    } finally {
      setBusy(null)
      if (input.current) input.current.value = ''
    }
  }

  const remove = async () => {
    setBusy('remove'); setError('')
    try {
      const res = await fetch(`/api/assets/${asset.id}/photo`, { method: 'DELETE' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(json.error ?? 'Could not remove the photo.'); return }
      onChanged()
      setOpen(false)
    } finally {
      setBusy(null)
    }
  }

  // Nothing to show and nothing they may do: the plain icon, as before.
  if (!photo && !canEdit) {
    return (
      <div className="w-10 h-10 rounded-lg bg-purple-50 flex items-center justify-center flex-shrink-0">
        <Building2 className="w-5 h-5 text-purple-600" />
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={() => { setError(''); setOpen(true) }}
        title={photo ? 'View photo' : 'Add a photo'}
        aria-label={photo ? `Photo of ${asset.name}` : `Add a photo of ${asset.name}`}
        className="relative w-10 h-10 rounded-lg flex-shrink-0 overflow-hidden bg-purple-50 flex items-center justify-center group focus:outline-none focus:ring-2 focus:ring-indigo-500"
      >
        {photo
          // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link; next/image would cache it past expiry
          ? <img src={photo} alt="" className="w-full h-full object-cover" />
          : <Building2 className="w-5 h-5 text-purple-600 group-hover:opacity-30" />}
        {!photo && <Camera className="w-4 h-4 text-indigo-600 absolute opacity-0 group-hover:opacity-100" />}
      </button>

      {open && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => !busy && setOpen(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6 space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2 min-w-0">
                <Camera className="w-4 h-4 text-indigo-600 flex-shrink-0" />
                <span className="truncate">Photo — {asset.name}</span>
              </h2>
              <Button variant="ghost" size="icon" onClick={() => setOpen(false)} disabled={!!busy}><X className="w-4 h-4" /></Button>
            </div>

            {photo ? (
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link
              <img src={photo} alt={asset.name} className="w-full max-h-[60vh] object-contain rounded-lg bg-slate-50" />
            ) : (
              <div className="w-full aspect-[4/3] rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 flex flex-col items-center justify-center gap-2 text-slate-400">
                <Camera className="w-8 h-8" />
                <p className="text-sm">No photo yet</p>
              </div>
            )}

            {error && (
              <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
              </p>
            )}

            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <input
                  ref={input} type="file" accept="image/*" capture="environment" className="hidden"
                  onChange={e => upload(e.target.files?.[0])}
                />
                <Button className="gap-2" onClick={() => input.current?.click()} disabled={!!busy}>
                  {busy === 'upload' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
                  {photo ? 'Change photo' : 'Take or choose photo'}
                </Button>
                {photo && (
                  <Button variant="outline" className="gap-2 text-red-600 hover:text-red-700" onClick={remove} disabled={!!busy}>
                    {busy === 'remove' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    Remove
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
