/**
 * What the billing screen should say about a Lemon Squeezy subscription, and
 * which of Cancel / Resume it may offer. Pure: the route passes in the
 * subscription's attributes as Lemon Squeezy returns them.
 */

export interface SubscriptionState {
  status: string
  /** Cancelled, but still running until `ends_at`. */
  cancelled: boolean
  /** Next charge, while it is set to renew. */
  renews_at: string | null
  /** When access stops, once cancelled. */
  ends_at: string | null
  can_cancel: boolean
  can_resume: boolean
}

/** States in which there is still something to cancel. */
const RUNNING = new Set(['active', 'on_trial', 'past_due', 'paused'])

export function subscriptionState(attrs: Record<string, any> | null | undefined, now: Date = new Date()): SubscriptionState {
  const status    = String(attrs?.status ?? 'unknown')
  const cancelled = attrs?.cancelled === true || status === 'cancelled'
  const endsAt    = attrs?.ends_at ? String(attrs.ends_at) : null
  const stillPaid = !endsAt || Date.parse(endsAt) > now.getTime()

  return {
    status,
    cancelled,
    renews_at: cancelled ? null : (attrs?.renews_at ? String(attrs.renews_at) : null),
    ends_at:   cancelled ? endsAt : null,
    can_cancel: !cancelled && RUNNING.has(status),
    // Lemon Squeezy only takes a cancellation back before the period runs out.
    can_resume: cancelled && status === 'cancelled' && stillPaid,
  }
}
