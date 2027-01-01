import { NextRequest, NextResponse } from 'next/server'
import { isReadOnly } from '@/lib/permissions'
import { requireFeature } from '@/lib/entitlements-server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAuth } from '@/lib/api-auth'
import { orgToday } from '@/lib/org-timezone'
import { isRecurrence } from '@/lib/maintenance-recurrence'
import { isScheduleKind, producesCertificate } from '@/lib/asset-compliance'
import { selectAll } from '@/lib/fetch-paged'
import { maintenanceState, daysUntil, overdueFilter } from '@/lib/maintenance-status'

export async function GET(req: NextRequest) {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  const { searchParams } = req.nextUrl
  const status   = searchParams.get('status')
  const assetId  = searchParams.get('asset_id')
  const kind     = searchParams.get('kind')      // maintenance | inspection | calibration

  const supabase = createServiceClient()
  const today = await orgToday(auth.orgId)

  // Every matching schedule: the list and the Tool Compliance report both read
  // it, and unpaged it stopped at 1,000.
  const { rows: data, error } = await selectAll(() => {
    let query = supabase
      .from('maintenance_schedules')
      .select(`
        id, kind, certificate_no, certified_until,
        title, description, scheduled_date, completed_date, completed_at,
        status, notify_days_before, cost, performed_by, notes, created_at,
        recurrence_every, recurrence_unit,
        asset:fixed_assets(id, asset_tag, name, status),
        signed_off_by:user_profiles!completed_by(id, full_name, email)
      `)
      .eq('org_id', auth.orgId)
    // ?status=overdue means overdue by the shared rule (lib/maintenance-status),
    // not just the rows saved as 'overdue' — a missed scheduled job is overdue too.
    if (status === 'overdue')        query = query.or(overdueFilter(today))
    else if (status === 'scheduled') query = query.eq('status', 'scheduled').gte('scheduled_date', today)
    else if (status)                 query = query.eq('status', status)
    if (assetId) query = query.eq('asset_id', assetId)
    if (kind)    query = query.eq('kind', kind)
    return query.order('scheduled_date', { ascending: true }).order('id')
  })
  if (error) {
    console.error('[GET /api/maintenance]', error)
    return NextResponse.json({ error: 'Failed to fetch maintenance schedules' }, { status: 500 })
  }

  // Where each job stands today, so every screen shows the same thing.
  const rows = (data ?? []).map((s: any) => ({
    ...s,
    state:     maintenanceState(s, today),
    days_left: daysUntil(s.scheduled_date, today),
  }))

  return NextResponse.json({ data: rows, count: rows.length, today })
}

// POST /api/maintenance — log a new issue or schedule (any authenticated user can report)
export async function POST(req: NextRequest) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  if (isReadOnly(auth.role)) return NextResponse.json({ error: 'Your role is view-only.' }, { status: 403 })

  let body: any
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const {
    asset_id, title, description, scheduled_date, notify_days_before, status,
    recurrence_every, recurrence_unit, kind, certificate_no, certified_until,
  } = body

  if (kind != null && !isScheduleKind(kind)) {
    return NextResponse.json(
      { error: 'kind must be maintenance, inspection or calibration' },
      { status: 422 },
    )
  }

  if (!asset_id)  return NextResponse.json({ error: 'asset_id is required' }, { status: 400 })
  if (!title?.trim()) return NextResponse.json({ error: 'title is required' }, { status: 400 })

  const recurs = isRecurrence(recurrence_every, recurrence_unit)
  if ((recurrence_every || recurrence_unit) && !recurs) {
    return NextResponse.json(
      { error: 'recurrence_every must be a positive number and recurrence_unit one of day, week, month, year' },
      { status: 422 },
    )
  }
  if (recurs) {
    const gate = await requireFeature(auth.orgId, 'recurring_maintenance')
    if (gate) return gate
  }

  const supabase = createServiceClient()

  // When a field worker reports an issue, also set the asset to "maintenance" status
  const reportedAsIssue = status === 'overdue' || (!scheduled_date)
  if (reportedAsIssue) {
    await supabase
      .from('fixed_assets')
      .update({ status: 'maintenance' })
      .eq('id', asset_id)
      .eq('org_id', auth.orgId)   // never touch another org's asset
      .eq('status', 'active')     // don't override disposed/retired/sold
  }

  const row: Record<string, any> = {
    org_id: auth.orgId,
    asset_id,
    title: title.trim(),
    description: description?.trim() || null,
    scheduled_date: scheduled_date || (await orgToday(auth.orgId)),
    status: status ?? (scheduled_date ? 'scheduled' : 'overdue'),
    notify_days_before: notify_days_before ?? 1,
    reported_by: auth.userId,
    kind: kind ?? 'maintenance',
  }
  // Inspections and calibration carry the certificate they produced.
  if (producesCertificate(row.kind)) {
    if (certificate_no)  row.certificate_no  = String(certificate_no).trim() || null
    if (certified_until) row.certified_until = certified_until
  }
  // Preventive maintenance: repeat every N days/weeks/months/years. The next
  // occurrence is created when this one is completed. Only sent when actually
  // recurring, so a one-off schedule still works if the recurrence migration
  // hasn't been applied yet.
  if (recurs) {
    row.recurrence_every = Number(recurrence_every)
    row.recurrence_unit  = recurrence_unit
  }

  const { data, error } = await supabase
    .from('maintenance_schedules')
    .insert(row)
    .select(`
      id, title, description, scheduled_date, status,
      asset:fixed_assets(id, asset_tag, name)
    `)
    .single()

  if (error) {
    console.error('[POST /api/maintenance]', error)
    return NextResponse.json(
      { error: `Failed to create maintenance record: ${error.message}` },
      { status: 500 },
    )
  }

  return NextResponse.json({ data }, { status: 201 })
}
