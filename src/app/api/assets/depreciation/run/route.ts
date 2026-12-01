import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { logAudit } from '@/lib/audit'
import { computePeriodDepreciation, type DepreciableAsset } from '@/lib/depreciation'
import { selectAll } from '@/lib/fetch-paged'

/**
 * POST /api/assets/depreciation/run
 * Calculates and posts depreciation for all active, depreciable assets
 * for a given period.
 *
 * Body:
 *   period_start  string  YYYY-MM-DD  (first day of the period)
 *   period_end    string  YYYY-MM-DD  (last day of the period)
 *   dry_run?      boolean             If true, returns what WOULD be posted without saving
 */
export async function POST(req: NextRequest) {
  const auth = await requireAnyRole('owner', 'finance')
  if (auth.error) return auth.error

  let body: any
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { period_start, period_end, dry_run = false } = body
  if (!period_start || !period_end) {
    return NextResponse.json({ error: 'period_start and period_end are required (YYYY-MM-DD)' }, { status: 400 })
  }

  const startDate = new Date(period_start)
  const endDate   = new Date(period_end)
  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
    return NextResponse.json({ error: 'Invalid date format' }, { status: 400 })
  }
  if (startDate > endDate) {
    return NextResponse.json({ error: 'period_start must be before period_end' }, { status: 400 })
  }

  const periodDays = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24) + 1

  const supabase = createServiceClient()

  // Load ALL active depreciable assets. Unpaged, Supabase returned at most
  // 1,000 and the rest were silently never depreciated.
  const { rows: assets, error: assetErr } = await selectAll(() => supabase
    .from('fixed_assets')
    .select('id, asset_tag, name, depreciation_method, useful_life_years, salvage_value, purchase_cost, current_value, purchase_date')
    .eq('org_id', auth.orgId)
    .eq('status', 'active')
    .not('depreciation_method', 'eq', 'none')
    .not('depreciation_method', 'is', null)
    .order('id'))

  if (assetErr) {
    return NextResponse.json({ error: 'Failed to load assets' }, { status: 500 })
  }

  // Check for already-posted entries in this period (idempotency guard). It
  // must see every row, and if it cannot be read we stop: carrying on would
  // post this period a second time.
  const { rows: existing, error: existingErr } = await selectAll(() => supabase
    .from('asset_depreciation_log')
    .select('id, asset_id')
    .eq('org_id', auth.orgId)
    .eq('period_start', period_start)
    .eq('period_end',   period_end)
    .order('id'))
  if (existingErr) {
    console.error('[depreciation/run] could not read already-posted entries', existingErr)
    return NextResponse.json({ error: 'Could not check what was already posted for this period. Nothing was posted; please try again.' }, { status: 500 })
  }

  const alreadyPosted = new Set(existing.map((r: any) => r.asset_id))

  type DepreciationLine = {
    asset_id:            string
    asset_tag:           string
    name:                string
    method:              string
    book_value_before:   number
    depreciation_amount: number
    book_value_after:    number
    skipped_reason?:     string
  }

  const lines:   DepreciationLine[] = []
  const skipped: DepreciationLine[] = []

  for (const asset of (assets ?? []) as any[]) {
    if (alreadyPosted.has(asset.id)) {
      skipped.push({ ...asset, book_value_before: 0, depreciation_amount: 0, book_value_after: 0, skipped_reason: 'Already posted for this period' })
      continue
    }

    // Shared math (also used by the disposal catch-up) — keeps the two in sync
    const result = computePeriodDepreciation(asset as DepreciableAsset, startDate, endDate)

    if (result.skipped_reason) {
      skipped.push({ ...asset, book_value_before: result.bookBefore, depreciation_amount: 0, book_value_after: result.bookBefore, skipped_reason: result.skipped_reason })
      continue
    }
    if (result.amount <= 0) continue

    lines.push({
      asset_id:            asset.id,
      asset_tag:           asset.asset_tag,
      name:                asset.name,
      method:              result.method,
      book_value_before:   result.bookBefore,
      depreciation_amount: result.amount,
      book_value_after:    result.bookAfter,
    })
  }

  if (dry_run) {
    return NextResponse.json({
      data: {
        dry_run: true,
        period: { period_start, period_end, days: periodDays },
        lines,
        skipped,
        total_depreciation: lines.reduce((s, l) => s + l.depreciation_amount, 0),
      },
    })
  }

  // Post to asset_depreciation_log and update current_value. Log rows go in
  // batches and value updates run a few at a time: one asset after another was
  // two round trips each, which for a thousand assets outran the function's
  // time limit and left the period half posted.
  const errors: string[] = []
  const LOG_BATCH = 500, UPDATE_CONCURRENCY = 20
  const posted: DepreciationLine[] = []

  for (let i = 0; i < lines.length; i += LOG_BATCH) {
    const batch = lines.slice(i, i + LOG_BATCH)
    const { error: logErr } = await supabase
      .from('asset_depreciation_log')
      .insert(batch.map(line => ({
        org_id:              auth.orgId,
        asset_id:            line.asset_id,
        period_start,
        period_end,
        method:              line.method,
        depreciation_amount: line.depreciation_amount,
        book_value_before:   line.book_value_before,
        book_value_after:    line.book_value_after,
        run_by:              auth.userId,
        notes:               `Period: ${period_start} to ${period_end}`,
      })))
    if (logErr) {
      // The batch is one statement: none of it was posted. Name the assets so
      // the run can simply be repeated (posted ones are skipped next time).
      for (const line of batch) errors.push(`${line.asset_tag}: ${logErr.message}`)
      continue
    }
    posted.push(...batch)
  }

  for (let i = 0; i < posted.length; i += UPDATE_CONCURRENCY) {
    await Promise.all(posted.slice(i, i + UPDATE_CONCURRENCY).map(async line => {
      const { error: updateErr } = await supabase
        .from('fixed_assets')
        .update({ current_value: line.book_value_after })
        .eq('id', line.asset_id)
        .eq('org_id', auth.orgId)
      if (updateErr) errors.push(`${line.asset_tag} (value update): ${updateErr.message}`)
    }))
  }

  const totalDepreciation = lines.reduce((s, l) => s + l.depreciation_amount, 0)

  await logAudit({
    actorId:   auth.userId,
    orgId:     auth.orgId,
    action:    'asset.depreciation_run',
    tableName: 'asset_depreciation_log',
    recordId:  undefined,
    newValue:  {
      period_start,
      period_end,
      assets_depreciated: posted.length,
      total_depreciation:  totalDepreciation,
    },
  })

  return NextResponse.json({
    data: {
      period: { period_start, period_end, days: periodDays },
      assets_posted:      posted.length,
      total_depreciation: totalDepreciation,
      lines,
      skipped,
      errors: errors.length > 0 ? errors : undefined,
    },
  })
}

/** GET /api/assets/depreciation/run — depreciation history */
export async function GET(req: NextRequest) {
  const auth = await requireAnyRole('owner', 'finance')
  if (auth.error) return auth.error

  const { searchParams } = req.nextUrl
  const assetId = searchParams.get('asset_id')

  const supabase = createServiceClient()
  let query = supabase
    .from('asset_depreciation_log')
    .select(`
      id, period_start, period_end, method,
      depreciation_amount, book_value_before, book_value_after, run_at, notes,
      asset:fixed_assets(id, asset_tag, name),
      run_by:user_profiles!run_by(id, full_name)
    `)
    .eq('org_id', auth.orgId)
    .order('run_at', { ascending: false })
    .limit(200)

  if (assetId) query = query.eq('asset_id', assetId)

  const { data, error } = await query
  if (error) return NextResponse.json({ error: 'Failed to fetch depreciation history' }, { status: 500 })
  return NextResponse.json({ data: data ?? [] })
}
