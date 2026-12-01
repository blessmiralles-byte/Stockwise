import { describe, it, expect } from 'vitest'
import { subscriptionState } from '@/lib/subscription-state'

const NOW = new Date('2026-12-02T00:00:00Z')

describe('what the billing screen offers', () => {
  it('a running subscription can be cancelled and shows its renewal date', () => {
    const s = subscriptionState({ status: 'active', cancelled: false, renews_at: '2027-01-01T00:00:00Z', ends_at: null }, NOW)
    expect(s).toMatchObject({ cancelled: false, can_cancel: true, can_resume: false, renews_at: '2027-01-01T00:00:00Z', ends_at: null })
  })

  it('a cancelled one still in its paid period can be resumed, and says when it ends', () => {
    const s = subscriptionState({ status: 'cancelled', cancelled: true, renews_at: '2027-01-01T00:00:00Z', ends_at: '2027-01-01T00:00:00Z' }, NOW)
    expect(s).toMatchObject({ cancelled: true, can_cancel: false, can_resume: true, ends_at: '2027-01-01T00:00:00Z' })
    expect(s.renews_at).toBe(null)   // it won't renew, whatever the field still says
  })

  it('a cancelled one past its end date cannot be resumed', () => {
    const s = subscriptionState({ status: 'cancelled', cancelled: true, ends_at: '2026-11-30T00:00:00Z' }, NOW)
    expect(s).toMatchObject({ can_cancel: false, can_resume: false })
  })

  it('an expired one offers neither', () => {
    const s = subscriptionState({ status: 'expired', cancelled: true, ends_at: '2026-11-01T00:00:00Z' }, NOW)
    expect(s).toMatchObject({ can_cancel: false, can_resume: false })
  })

  it('a subscription behind on payment can still be cancelled', () => {
    expect(subscriptionState({ status: 'past_due', cancelled: false }, NOW).can_cancel).toBe(true)
  })

  it('treats a missing answer as nothing to act on', () => {
    expect(subscriptionState(null, NOW)).toMatchObject({ status: 'unknown', can_cancel: false, can_resume: false })
  })
})
