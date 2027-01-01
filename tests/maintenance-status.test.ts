import { describe, it, expect } from 'vitest'
import { maintenanceState, isOverdueMaintenance, daysUntil, overdueFilter, monthOf } from '@/lib/maintenance-status'
import { assetCompliance } from '@/lib/asset-compliance'

const TODAY = '2027-01-01'

describe('where a maintenance job stands', () => {
  it('a scheduled job whose date has passed is overdue (the dashboard/page mismatch)', () => {
    expect(maintenanceState({ status: 'scheduled', scheduled_date: '2026-12-31' }, TODAY)).toBe('overdue')
  })
  it('due today is not overdue yet', () => {
    expect(maintenanceState({ status: 'scheduled', scheduled_date: TODAY }, TODAY)).toBe('scheduled')
  })
  it('a reported problem is overdue at once, whatever its date', () => {
    expect(maintenanceState({ status: 'overdue', scheduled_date: TODAY }, TODAY)).toBe('overdue')
  })
  it('completed and cancelled jobs are never overdue, however old', () => {
    expect(maintenanceState({ status: 'completed', scheduled_date: '2020-01-01' }, TODAY)).toBe('completed')
    expect(maintenanceState({ status: 'cancelled', scheduled_date: '2020-01-01' }, TODAY)).toBe('cancelled')
    expect(isOverdueMaintenance({ status: 'cancelled', scheduled_date: '2020-01-01' }, TODAY)).toBe(false)
  })
  it('reads a timestamp by its day', () => {
    expect(maintenanceState({ status: 'scheduled', scheduled_date: '2026-12-31T23:00:00Z' }, TODAY)).toBe('overdue')
  })
  it('counts days to go, negative once late', () => {
    expect(daysUntil('2027-01-11', TODAY)).toBe(10)
    expect(daysUntil('2026-12-29', TODAY)).toBe(-3)
    expect(daysUntil(null, TODAY)).toBe(null)
  })
  it('the database filter says the same thing', () => {
    expect(overdueFilter(TODAY)).toBe('status.eq.overdue,and(status.eq.scheduled,scheduled_date.lt.2027-01-01)')
  })
  it('puts a completion in its month', () => {
    expect(monthOf('2027-01-15')).toBe('2027-01')
    expect(monthOf('2027-01-15T10:00:00Z')).toBe('2027-01')
    expect(monthOf(null)).toBe(null)
  })
})

describe('the compliance report uses the same rule', () => {
  it('a reported problem on an inspection makes the tool overdue today', () => {
    const c = assetCompliance([{ kind: 'inspection', status: 'overdue', scheduled_date: TODAY }], TODAY)
    expect(c.overdue).toBe(true)
  })
  it('a missed inspection is overdue; a cancelled one is not', () => {
    expect(assetCompliance([{ kind: 'inspection', status: 'scheduled', scheduled_date: '2026-12-01' }], TODAY).overdue).toBe(true)
    expect(assetCompliance([{ kind: 'inspection', status: 'cancelled', scheduled_date: '2026-12-01' }], TODAY).overdue).toBe(false)
  })
})
