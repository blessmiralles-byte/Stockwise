import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { getSubscription, cancelSubscription, resumeSubscription } from '@/lib/lemonsqueezy'
import { subscriptionState } from '@/lib/subscription-state'
import { logAudit } from '@/lib/audit'

/**
 * GET  /api/billing/subscription            → { data: SubscriptionState }
 * POST /api/billing/subscription { action } → 'cancel' | 'resume'
 *
 * Cancel takes effect at the end of the period already paid for; until then
 * the company keeps its plan and can resume. The webhook records the outcome
 * on the organization, as it does for a cancellation made in the portal.
 * Owner only.
 */

async function loadSubId(orgId: string): Promise<string | null> {
  const { data } = await createServiceClient()
    .from('organizations')
    .select('ls_subscription_id')
    .eq('id', orgId)
    .single()
  return (data as any)?.ls_subscription_id ?? null
}

export async function GET() {
  const auth = await requireAnyRole('owner')
  if (auth.error) return auth.error

  const subId = await loadSubId(auth.orgId)
  if (!subId) return NextResponse.json({ error: 'No subscription on this account.' }, { status: 404 })

  try {
    const sub = await getSubscription(subId)
    return NextResponse.json({ data: subscriptionState(sub?.data?.attributes) })
  } catch (err: any) {
    console.error('[GET /api/billing/subscription]', err.message)
    return NextResponse.json({ error: 'Could not reach the billing provider. Please try again.' }, { status: 502 })
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAnyRole('owner')
  if (auth.error) return auth.error

  let action: unknown
  try { action = (await req.json())?.action } catch { /* handled below */ }
  if (action !== 'cancel' && action !== 'resume') {
    return NextResponse.json({ error: 'action must be "cancel" or "resume"' }, { status: 400 })
  }

  const subId = await loadSubId(auth.orgId)
  if (!subId) return NextResponse.json({ error: 'No subscription on this account.' }, { status: 404 })

  try {
    // Checked against Lemon Squeezy's own record, not a stale screen.
    const before = subscriptionState((await getSubscription(subId))?.data?.attributes)
    if (action === 'cancel' && !before.can_cancel) {
      return NextResponse.json({ error: before.cancelled ? 'This subscription is already cancelled.' : 'This subscription can’t be cancelled in its current state.' }, { status: 409 })
    }
    if (action === 'resume' && !before.can_resume) {
      return NextResponse.json({ error: 'This subscription has ended and can’t be resumed. Choose a plan to subscribe again.' }, { status: 409 })
    }

    const res = action === 'cancel' ? await cancelSubscription(subId) : await resumeSubscription(subId)
    const after = subscriptionState(res?.data?.attributes)

    await logAudit({
      actorId: auth.userId, orgId: auth.orgId,
      action: action === 'cancel' ? 'billing.cancel' : 'billing.resume',
      tableName: 'organizations', recordId: auth.orgId,
      newValue: { ls_subscription_id: subId, status: after.status, ends_at: after.ends_at, renews_at: after.renews_at },
    })

    return NextResponse.json({ data: after })
  } catch (err: any) {
    console.error('[POST /api/billing/subscription]', action, err.message)
    return NextResponse.json({ error: 'Could not reach the billing provider. Nothing was changed; please try again.' }, { status: 502 })
  }
}
