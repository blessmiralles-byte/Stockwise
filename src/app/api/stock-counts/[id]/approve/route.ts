import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { logAudit } from '@/lib/audit'
import { movementRefusal } from '@/lib/movement-errors'
import { selectAll } from '@/lib/fetch-paged'

/**
 * POST /api/stock-counts/:id/approve
 * Posts adjustment transactions for all non-zero variances, then marks approved.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // SOD: receiver cannot approve their own counts — only operations manager or owner
  const auth = await requireAnyRole('owner', 'operations')
  if (auth.error) return auth.error

  const { id } = await params
  const supabase = createServiceClient()

  const { data: sc, error: scErr } = await supabase
    .from('stock_counts')
    .select('*')
    .eq('id', id)
    .eq('org_id', auth.orgId)
    .single()

  if (scErr || !sc) {
    return NextResponse.json({ error: 'Stock count not found' }, { status: 404 })
  }

  if (sc.status !== 'reviewing') {
    return NextResponse.json({ error: 'Can only approve a count in "reviewing" status' }, { status: 400 })
  }

  // M-2: SOD — the person who created the count cannot also approve it…
  // …unless there is nobody else who could. The rule had no exception, so a
  // one-person company could start a count and never finish it. When the
  // creator is the only person able to approve, they may — and the audit
  // entry says that is what happened.
  let soleApprover = false
  if (sc.created_by === auth.userId) {
    const { count: others } = await supabase
      .from('user_profiles')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', auth.orgId)
      .in('role', ['owner', 'admin', 'operations'])
      .neq('is_active', false)
      .neq('id', auth.userId)
    if (others) {
      return NextResponse.json(
        { error: 'Segregation of duties: you cannot approve a stock count you created. Ask another owner or operations manager to approve it.' },
        { status: 403 }
      )
    }
    soleApprover = true
  }

  // Every line of the count, read directly and paged (a big count has well
  // over 1,000 lines).
  const { rows: lines, error: linesErr } = await selectAll(() => supabase
    .from('stock_count_lines')
    .select('*')
    .eq('stock_count_id', id)
    .order('id'))
  if (linesErr) {
    console.error('[stock-counts/approve] lines', linesErr)
    return NextResponse.json({ error: 'Could not read the count lines. Nothing was posted; please try again.' }, { status: 500 })
  }
  const variantLines = lines.filter((l: any) => l.counted_qty !== null && Number(l.variance) !== 0)

  // Adjustments are posted one at a time. If one fails the count stays in
  // review, and approving again used to post the earlier ones a second time —
  // doubling them. So find what this count has already posted and skip it.
  // This must see every posted row, and if it can't be read we stop.
  const { rows: posted, error: postedErr } = await selectAll(() => supabase
    .from('inventory_transactions')
    .select('id, product_id, to_location_id, from_location_id')
    .eq('org_id', auth.orgId)
    .eq('transaction_type', 'adjustment')
    .eq('reference_no', sc.count_number)
    .order('id'))
  if (postedErr) {
    console.error('[stock-counts/approve] posted check', postedErr)
    return NextResponse.json({ error: 'Could not check what this count already posted. Nothing was posted; please try again.' }, { status: 500 })
  }
  const done = new Set(posted.map((t: any) => `${t.product_id}|${t.to_location_id ?? t.from_location_id}`))

  const errors: string[] = []

  for (const line of variantLines) {
    const variance = Number(line.variance)
    if (variance === 0) continue
    if (done.has(`${line.product_id}|${line.location_id}`)) continue

    // The RPC's adjustment branch takes a SIGNED quantity at a single location —
    // a shortage (negative variance) must decrease stock, not add it back.
    const { error: txErr } = await supabase.rpc('record_inventory_movement', {
      p_transaction_type: 'adjustment',
      p_product_id: line.product_id,
      p_from_location_id: null,
      p_to_location_id: line.location_id,
      p_quantity: variance,
      p_unit_cost: 0,   // 0 → RPC values the variance at the balance's book avg_cost
      p_reference_no: sc.count_number,
      p_batch_no: null,
      p_expiration_date: null,
      p_notes: `Stock count adjustment: ${sc.count_number}`,
      p_customer_id: null,
      p_created_by: auth.userId,
      p_job_order_id: null,
      p_cost_center_id: null,
      p_job_code: null,
      p_org_id: auth.orgId,
    })

    if (txErr) {
      console.error('[stock count approve]', sc.count_number, line.product_id, txErr.message)
      errors.push(movementRefusal(txErr.message ?? '')?.error ?? 'an adjustment could not be posted')
    }
  }

  if (errors.length > 0) {
    // Whatever did post stays posted and is skipped next time, so approving
    // again finishes the job rather than repeating it.
    return NextResponse.json(
      { error: `${errors.length} adjustment${errors.length > 1 ? 's' : ''} could not be posted (${[...new Set(errors)].join('; ')}). The count is still in review — approve again once resolved.` },
      { status: 409 },
    )
  }

  const { data, error: approveErr } = await supabase
    .from('stock_counts')
    .update({
      status: 'approved',
      approved_by: auth.userId,
      approved_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('org_id', auth.orgId)
    .select()
    .single()

  if (approveErr) {
    return NextResponse.json({ error: 'Failed to mark as approved' }, { status: 500 })
  }

  // M-4: Audit log — stock count approvals affect inventory balances
  await logAudit({
    actorId:   auth.userId,
    orgId:     auth.orgId,
    action:    'stock_count.approve',
    tableName: 'stock_counts',
    recordId:  id,
    newValue:  {
      count_number:       sc.count_number,
      adjustments_posted: variantLines.length,
      approved_at:        new Date().toISOString(),
      // No second person existed to approve it.
      ...(soleApprover ? { approved_by_creator: true } : {}),
    },
  })

  return NextResponse.json({
    data: { ...data, adjustments_posted: variantLines.length },
  })
}
