'use client'

import { useMoney } from '@/lib/use-currency'
import { useState, useCallback, useEffect } from 'react'
import { Topbar } from '@/components/layout/topbar'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useApi } from '@/lib/use-api'
import { usePlan } from '@/lib/use-plan'
import { UpgradePrompt } from '@/components/billing/upgrade-prompt'
import { formatDate } from '@/lib/utils'
import {
  Search, Plus, Wrench, Bell, CheckCircle2, Clock,
  AlertCircle, Calendar, Loader2, X, Repeat, UserCheck, ShieldCheck,
} from 'lucide-react'
import { RECURRENCE_PRESETS, describeRecurrence } from '@/lib/maintenance-recurrence'
import { SCHEDULE_KINDS, KIND_LABEL, producesCertificate, certificateState, isScheduleKind, type ScheduleKind } from '@/lib/asset-compliance'
import { localToday, daysFromLocalToday } from '@/lib/dates'
import { monthOf } from '@/lib/maintenance-status'

const statusConfig: Record<string, { label: string; variant: any; icon: any; color: string }> = {
  scheduled: { label: 'Scheduled', variant: 'default',     icon: Clock,        color: 'text-indigo-600 bg-indigo-50' },
  overdue:   { label: 'Overdue',   variant: 'destructive', icon: AlertCircle,  color: 'text-red-600 bg-red-50'       },
  completed: { label: 'Completed', variant: 'success',     icon: CheckCircle2, color: 'text-green-600 bg-green-50'   },
  cancelled: { label: 'Cancelled', variant: 'secondary',   icon: X,            color: 'text-slate-500 bg-slate-100'  },
}

// ── Schedule Maintenance Dialog ───────────────────────────────────────────────
function ScheduleDialog({ onClose, onSaved, initialKind = 'maintenance' }: {
  onClose: () => void; onSaved: () => void; initialKind?: ScheduleKind
}) {
  const { data: assetsData } = useApi<{ data: any[] }>('/api/assets')
  const assets = (assetsData?.data ?? []).filter((a: any) => a.status !== 'disposed')

  const [kind,           setKind]           = useState<ScheduleKind>(initialKind)
  const [assetId,        setAssetId]        = useState('')
  const [title,          setTitle]          = useState('')
  const [description,    setDescription]    = useState('')
  const [scheduledDate,  setScheduledDate]  = useState(localToday())
  const [notifyBefore,   setNotifyBefore]   = useState('3')
  // A tool usually arrives with a certificate already (new, or inspected last
  // month). Recording it here is what the compliance report reads; otherwise
  // the only way in was to finish a check first.
  const [certNo,         setCertNo]         = useState('')
  const [certUntil,      setCertUntil]      = useState('')
  const needsCert = producesCertificate(kind)
  const [recurrenceIdx,  setRecurrenceIdx]  = useState(0)   // index into RECURRENCE_PRESETS
  const canRepeat = usePlan().has('recurring_maintenance')
  const [saving,         setSaving]         = useState(false)
  const [error,          setError]          = useState('')

  // Suggestions follow the kind of check being scheduled.
  const PRESETS_BY_KIND: Record<ScheduleKind, string[]> = {
    maintenance: ['Oil change', 'Filter replacement', 'Brake inspection', 'Tyre rotation',
                  'Lubrication', 'Battery check', 'Belt/hose inspection', 'Annual service'],
    inspection:  ['Annual safety inspection', 'Harness / lanyard inspection', 'Ladder inspection',
                  'PAT test', 'Lifting gear (LOLER) examination', 'Pressure vessel inspection'],
    calibration: ['Torque wrench calibration', 'Test meter calibration', 'Gas detector calibration',
                  'Scale calibration', 'Laser level calibration'],
  }
  const TASK_PRESETS = PRESETS_BY_KIND[kind]

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!assetId)       { setError('Please select an asset'); return }
    if (!title.trim())  { setError('Please enter a task title'); return }
    if (!scheduledDate) { setError('Please set a scheduled date'); return }

    setSaving(true); setError('')
    try {
      const res = await fetch('/api/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset_id:           assetId,
          kind,
          title:              title.trim(),
          description:        description.trim() || undefined,
          scheduled_date:     scheduledDate,
          notify_days_before: Number(notifyBefore) || 3,
          status:             'scheduled',
          // Preventive maintenance — the next occurrence is created automatically
          // when this one is completed.
          recurrence_every:   RECURRENCE_PRESETS[recurrenceIdx].every || undefined,
          recurrence_unit:    RECURRENCE_PRESETS[recurrenceIdx].unit  || undefined,
          certificate_no:     needsCert ? (certNo.trim() || undefined) : undefined,
          certified_until:    needsCert ? (certUntil     || undefined) : undefined,
        }),
      })
      const json = await res.json()
      if (!res.ok) { setError(json.error ?? 'Failed to schedule maintenance'); return }
      onSaved()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">

        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            {kind === 'maintenance' ? 'Schedule Maintenance' : `Schedule ${KIND_LABEL[kind]}`}
          </h2>
          <Button variant="ghost" size="icon" onClick={onClose}><X className="w-4 h-4" /></Button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">

          {/* What kind of check: first, because it changes the rest of the form */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
            <div className="grid grid-cols-3 gap-2">
              {SCHEDULE_KINDS.map(k => (
                <button
                  key={k.value}
                  type="button"
                  onClick={() => setKind(k.value)}
                  className={`rounded-lg border px-2 py-2 text-left transition-colors ${
                    kind === k.value ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:border-slate-300'}`}
                >
                  <span className="block text-xs font-semibold text-slate-800">{k.label}</span>
                  <span className="block text-[10px] text-slate-500 leading-tight mt-0.5">{k.blurb}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Asset */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Asset / Equipment <span className="text-red-500">*</span>
            </label>
            <select
              value={assetId}
              onChange={e => setAssetId(e.target.value)}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              required
            >
              <option value="">Select an asset…</option>
              {assets.map((a: any) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.asset_tag}){a.status === 'maintenance' ? ' — In Maintenance' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Title with quick-select presets */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Task Title <span className="text-red-500">*</span>
            </label>
            <Input
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="e.g. Oil change, Annual inspection…"
              required
            />
            <div className="flex flex-wrap gap-1.5 mt-2">
              {TASK_PRESETS.map(p => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setTitle(p)}
                  className="text-xs px-2 py-1 rounded-full border border-slate-200 text-slate-500 hover:border-indigo-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          {/* Scheduled date */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {needsCert ? `Next ${kind} due` : 'Scheduled Date'} <span className="text-red-500">*</span>
            </label>
            <Input
              type="date"
              value={scheduledDate}
              onChange={e => setScheduledDate(e.target.value)}
              required
            />
          </div>

          {/* Description */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Instructions / Notes
            </label>
            <textarea
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Checklist, parts needed, procedures…"
              rows={3}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
            />
          </div>

          {/* Notify days before */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1 flex items-center gap-1">
              <Bell className="w-3.5 h-3.5" /> Notify how many days before?
            </label>
            <div className="flex gap-2">
              {['1', '3', '5', '7', '14'].map(d => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setNotifyBefore(d)}
                  className={`flex-1 py-2 rounded-lg border text-sm font-medium transition-colors ${
                    notifyBefore === d
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                      : 'border-slate-200 text-slate-500 hover:bg-slate-50'
                  }`}
                >
                  {d}d
                </button>
              ))}
            </div>
          </div>

          {needsCert && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div>
                <p className="text-xs font-semibold text-slate-700">Current certificate</p>
                <p className="text-[11px] text-slate-500">
                  If this tool already has one, enter it so the compliance report shows it as valid.
                  Leave blank if it has never been {kind === 'calibration' ? 'calibrated' : 'inspected'}.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Certificate no.</label>
                  <Input value={certNo} onChange={e => setCertNo(e.target.value)}
                    placeholder={kind === 'calibration' ? 'e.g. CAL-2026-014' : 'e.g. INS-2026-031'} className="bg-white" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Valid until</label>
                  <Input type="date" value={certUntil} onChange={e => setCertUntil(e.target.value)} className="bg-white" />
                </div>
              </div>
            </div>
          )}

          {/* Repeat (preventive maintenance) */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1 flex items-center gap-1">
              <Repeat className="w-3.5 h-3.5" /> Repeat
            </label>
            <select
              value={recurrenceIdx}
              onChange={e => setRecurrenceIdx(Number(e.target.value))}
              disabled={!canRepeat}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
            >
              {RECURRENCE_PRESETS.map((p, i) => (
                <option key={p.label} value={i}>{p.label}</option>
              ))}
            </select>
            {!canRepeat && <div className="mt-2"><UpgradePrompt feature="recurring_maintenance" compact /></div>}
            {recurrenceIdx > 0 && (
              <p className="text-xs text-slate-400 mt-1">
                When you mark this done, the next one is scheduled automatically.
              </p>
            )}
          </div>

          {error && (
            <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm text-red-700">
              <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving} className="gap-2">
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {saving ? 'Scheduling…' : 'Schedule'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ── Mark Done Dialog ──────────────────────────────────────────────────────────
function MarkDoneDialog({
  schedule,
  onClose,
  onSaved,
}: {
  schedule: any
  onClose: () => void
  /** `nextOccurrence` is the date of the auto-created next occurrence, if recurring. */
  onSaved: (nextOccurrence: string | null) => void
}) {
  const [performedBy, setPerformedBy] = useState('')
  const [certNo,      setCertNo]      = useState('')
  const [certUntil,   setCertUntil]   = useState('')
  const needsCert = producesCertificate(schedule.kind)
  const [notes,       setNotes]       = useState('')
  const [cost,        setCost]        = useState('')
  const [saving,      setSaving]      = useState(false)
  const [error,       setError]       = useState('')

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true); setError('')
    try {
      const res = await fetch(`/api/maintenance/${schedule.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status:         'completed',
          completed_date: localToday(),
          performed_by:   performedBy.trim() || undefined,
          certificate_no:  needsCert ? (certNo.trim() || undefined)  : undefined,
          certified_until: needsCert ? (certUntil     || undefined)  : undefined,
          notes:          notes.trim()       || undefined,
          cost:           cost               ? Number(cost) : undefined,
        }),
      })
      const j = await res.json()
      if (!res.ok) { setError(j.error ?? 'Failed'); return }
      onSaved(j.next_occurrence ?? null)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Mark as Done</h2>
          <Button variant="ghost" size="icon" onClick={onClose}><X className="w-4 h-4" /></Button>
        </div>

        <div className="bg-slate-50 rounded-lg px-3 py-2.5 text-sm">
          <p className="font-medium text-slate-900">{schedule.title}</p>
          <p className="text-xs text-slate-500 mt-0.5">{schedule.asset?.name} ({schedule.asset?.asset_tag})</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Performed By
              <span className="ml-1 font-normal text-slate-400">— who did the work</span>
            </label>
            <Input value={performedBy} onChange={e => setPerformedBy(e.target.value)} placeholder="Technician, crew, or vendor…" />
          </div>

          {needsCert && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Certificate no.</label>
                <Input value={certNo} onChange={e => setCertNo(e.target.value)} placeholder="e.g. CAL-2026-014" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Valid until</label>
                <Input type="date" value={certUntil} onChange={e => setCertUntil(e.target.value)} />
              </div>
            </div>
          )}

          {/* Sign-off is recorded from the session, not typed */}
          <div className="flex items-start gap-2 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5 text-xs text-slate-500">
            <UserCheck className="w-4 h-4 flex-shrink-0 mt-0.5 text-slate-400" />
            <span>
              Completing this records <span className="font-medium text-slate-700">your name and the time</span> as
              the sign-off on this maintenance log. That is separate from “Performed By” above, and cannot be edited.
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Cost</label>
              <Input type="number" min="0" step="0.01" placeholder="0.00" value={cost} onChange={e => setCost(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Completed Date</label>
              <Input type="date" defaultValue={localToday()} disabled className="bg-slate-50" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Notes</label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="What was done, parts replaced, observations…"
              rows={3}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
            />
          </div>
          {error && <p className="text-red-500 text-xs">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving} className="gap-2 bg-green-600 hover:bg-green-700">
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <CheckCircle2 className="w-3.5 h-3.5" />
              {saving ? 'Saving…' : 'Confirm Complete'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────
export default function MaintenancePage() {
  const { money } = useMoney()
  const [search,       setSearch]       = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [kindFilter,   setKindFilter]   = useState('all')
  // Set after completing a recurring task, to confirm the next one was created.
  const [nextScheduled, setNextScheduled] = useState<string | null>(null)
  const [showSchedule, setShowSchedule] = useState(false)
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>('maintenance')
  const [markingDone,  setMarkingDone]  = useState<any | null>(null)

  // /maintenance?schedule=inspection (from the compliance report) opens the
  // form ready for that kind of check.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const k = params.get('schedule')
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the URL after mount (no useSearchParams: dead-page bug)
    if (isScheduleKind(k)) { setScheduleKind(k); setShowSchedule(true) }
    // /maintenance?status=overdue (the dashboard's link) opens on that filter.
    const st = params.get('status')
    if (st === 'scheduled' || st === 'overdue' || st === 'completed') setStatusFilter(st)
  }, [])

  const { data, loading, error, refetch } = useApi<{ data: any[]; today?: string }>('/api/maintenance')
  const schedules = data?.data ?? []

  // `state` comes from the server (lib/maintenance-status): a scheduled job
  // whose date has passed is overdue, the same as on the dashboard. The saved
  // `status` alone said it was still "scheduled".
  const withDays = schedules.map((s: any) => ({
    ...s,
    status:   s.state ?? s.status,
    daysLeft: s.days_left ?? daysFromLocalToday(s.scheduled_date),
  }))

  const filtered = withDays.filter((s: any) => {
    const matchKind = kindFilter === 'all' || (s.kind ?? 'maintenance') === kindFilter
    const matchSearch =
      (s.asset?.name ?? '').toLowerCase().includes(search.toLowerCase()) ||
      (s.title ?? '').toLowerCase().includes(search.toLowerCase())
    const matchStatus = statusFilter === 'all' || s.status === statusFilter
    return matchSearch && matchStatus && matchKind
  })

  const countByStatus = (st: string) => withDays.filter((s: any) => s.status === st).length
  // This month on the company's calendar; completed_date is the day the work was done.
  const thisMonth = monthOf(data?.today ?? localToday())
  const completedThisMonth = withDays.filter((s: any) =>
    s.status === 'completed' && monthOf(s.completed_date ?? s.completed_at) === thisMonth).length

  const summaryStats = [
    { label: 'Scheduled',            count: countByStatus('scheduled'), icon: Clock,        color: 'bg-indigo-50 text-indigo-600', filter: 'scheduled' },
    { label: 'Overdue',              count: countByStatus('overdue'),   icon: AlertCircle,  color: 'bg-red-50 text-red-600',       filter: 'overdue'   },
    { label: 'Completed this month', count: completedThisMonth,         icon: CheckCircle2, color: 'bg-green-50 text-green-600',   filter: 'completed' },
  ]

  return (
    <div>
      <Topbar title="Maintenance" />
      <div className="p-6 space-y-5">

        <div className="grid grid-cols-3 gap-4">
          {summaryStats.map(s => (
            <Card key={s.label} onClick={() => setStatusFilter(s.filter)}
              className={`cursor-pointer transition-shadow hover:shadow-md ${statusFilter === s.filter ? 'ring-2 ring-indigo-500' : ''}`}>
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${s.color}`}>
                    <s.icon className="w-4 h-4" />
                  </div>
                  <div>
                    {loading
                      ? <Skeleton className="h-6 w-8 mb-1" />
                      : <p className="text-xl font-bold text-slate-900">{s.count}</p>}
                    <p className="text-xs text-slate-500">{s.label}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap flex-1">
            {nextScheduled && (
              <div className="w-full flex items-center gap-2 bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2 text-sm text-indigo-800 mb-1">
                <Repeat className="w-4 h-4 flex-shrink-0" />
                <span>Next occurrence scheduled for <span className="font-semibold">{formatDate(nextScheduled)}</span>.</span>
                <button onClick={() => setNextScheduled(null)} className="ml-auto text-indigo-400 hover:text-indigo-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="relative flex-1 min-w-0 w-full sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                placeholder="Search by tool, asset or task…"
                className="pl-9"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
            <div className="flex gap-1 flex-wrap">
              {(['all', 'maintenance', 'inspection', 'calibration'] as const).map(k => (
                <Button key={k} size="sm" variant={kindFilter === k ? 'default' : 'outline'}
                  onClick={() => setKindFilter(k)} className="text-xs">
                  {k === 'all' ? 'All types' : KIND_LABEL[k]}
                </Button>
              ))}
            </div>
            <div className="flex gap-1 flex-wrap">
              {['all', 'scheduled', 'overdue', 'completed'].map(s => (
                <Button key={s} size="sm" variant={statusFilter === s ? 'default' : 'outline'}
                  onClick={() => setStatusFilter(s)} className="capitalize text-xs">
                  {s === 'all' ? 'All' : statusConfig[s]?.label ?? s}
                </Button>
              ))}
            </div>
          </div>
          <Button className="gap-2" onClick={() => { setScheduleKind('maintenance'); setShowSchedule(true) }}>
            <Plus className="w-4 h-4" /> Schedule
          </Button>
        </div>

        {error && <p className="text-red-500 text-sm">{error}</p>}

        <div className="space-y-3">
          {loading
            ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 w-full rounded-xl" />)
            : filtered.map((schedule: any) => {
              const cfg = statusConfig[schedule.status] ?? statusConfig.scheduled
              const StatusIcon = cfg.icon
              return (
                <Card key={schedule.id} className={schedule.status === 'overdue' ? 'border-red-200' : ''}>
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${cfg.color}`}>
                          <StatusIcon className="w-4 h-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="font-semibold text-slate-900">{schedule.title}</h3>
                            <Badge variant={cfg.variant}>{cfg.label}</Badge>
                            {schedule.status === 'scheduled' && schedule.daysLeft <= 5 && schedule.daysLeft >= 0 && (
                              <Badge variant="destructive">Urgent — {schedule.daysLeft}d left</Badge>
                            )}
                          </div>
                          <p className="text-sm text-slate-500 mt-0.5">
                            {schedule.asset?.name} ({schedule.asset?.asset_tag})
                          </p>
                          {schedule.description && (
                            <p className="text-xs text-slate-400 mt-1 line-clamp-2">{schedule.description}</p>
                          )}
                          <div className="flex flex-wrap items-center gap-3 mt-2 text-xs text-slate-400">
                            <span className="flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              {formatDate(schedule.scheduled_date)}
                            </span>
                            {schedule.completed_date && (
                              <span className="flex items-center gap-1 text-green-600">
                                <CheckCircle2 className="w-3 h-3" />
                                Done {formatDate(schedule.completed_date)}
                              </span>
                            )}
                            {schedule.performed_by && (
                              <span className="flex items-center gap-1">
                                <Wrench className="w-3 h-3" />{schedule.performed_by}
                              </span>
                            )}
                            {schedule.signed_off_by && (
                              <span
                                className="flex items-center gap-1 text-slate-500"
                                title={
                                  `Signed off by ${schedule.signed_off_by.full_name ?? schedule.signed_off_by.email}` +
                                  (schedule.completed_at ? ` on ${formatDate(schedule.completed_at)}` : '')
                                }
                              >
                                <UserCheck className="w-3 h-3" />
                                Signed off by {schedule.signed_off_by.full_name ?? schedule.signed_off_by.email}
                              </span>
                            )}
                            {schedule.cost > 0 && (
                              <span className="font-medium text-slate-600">{money(schedule.cost)}</span>
                            )}
                            <span className="flex items-center gap-1">
                              <Bell className="w-3 h-3" />
                              Notify {schedule.notify_days_before}d before
                            </span>
                            {schedule.kind && schedule.kind !== 'maintenance' && (
                              <span className="flex items-center gap-1 font-medium text-indigo-600">
                                <ShieldCheck className="w-3 h-3" />
                                {KIND_LABEL[schedule.kind as 'inspection']}
                              </span>
                            )}
                            {schedule.certified_until && (
                              <span className={
                                certificateState(schedule.certified_until) === 'expired' ? 'flex items-center gap-1 font-medium text-red-600'
                                : certificateState(schedule.certified_until) === 'expiring' ? 'flex items-center gap-1 font-medium text-amber-600'
                                : 'flex items-center gap-1 text-slate-500'
                              }>
                                Cert {schedule.certificate_no ? schedule.certificate_no + ' · ' : ''}
                                {certificateState(schedule.certified_until) === 'expired' ? 'expired ' : 'valid to '}
                                {formatDate(schedule.certified_until)}
                              </span>
                            )}
                            {schedule.recurrence_every > 0 && schedule.recurrence_unit && (
                              <span className="flex items-center gap-1 text-indigo-600 font-medium">
                                <Repeat className="w-3 h-3" />
                                {describeRecurrence(schedule.recurrence_every, schedule.recurrence_unit)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex gap-2 flex-shrink-0">
                        {schedule.status !== 'completed' && (
                          <Button
                            size="sm"
                            variant={schedule.status === 'overdue' ? 'default' : 'outline'}
                            className={`text-xs gap-1.5 ${schedule.status === 'overdue' ? 'bg-red-600 hover:bg-red-700' : ''}`}
                            onClick={() => setMarkingDone(schedule)}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            {schedule.status === 'overdue' ? 'Resolve' : 'Mark Done'}
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )
            })
          }
          {!loading && filtered.length === 0 && (
            <p className="text-center py-12 text-slate-400">No maintenance schedules found</p>
          )}
        </div>
      </div>

      {showSchedule && (
        <ScheduleDialog
          initialKind={scheduleKind}
          onClose={() => setShowSchedule(false)}
          onSaved={() => { setShowSchedule(false); refetch?.() }}
        />
      )}

      {markingDone && (
        <MarkDoneDialog
          schedule={markingDone}
          onClose={() => setMarkingDone(null)}
          onSaved={(next) => {
            setMarkingDone(null)
            setNextScheduled(next)
            refetch?.()
          }}
        />
      )}
    </div>
  )
}
