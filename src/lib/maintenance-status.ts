/**
 * Where a maintenance / inspection / calibration job stands — ONE definition
 * for the dashboard, the Maintenance page, the field app, the nightly alert
 * email and the compliance report.
 *
 * The saved `status` is not enough on its own. A job is saved as 'scheduled'
 * and nothing changes it when its date passes, while 'overdue' is only saved
 * for a problem a field worker reports. Reading the column alone, the
 * dashboard (which looked at dates) counted 3 overdue while the Maintenance
 * page's Overdue filter (which looked at the column) showed none, and the
 * alert email stopped mentioning a job the day it became late.
 *
 *   completed / cancelled          → as saved (done with)
 *   reported as a problem           → overdue, from the moment it is reported
 *   scheduled, date before today    → overdue
 *   scheduled, today or later       → scheduled
 *
 * `today` is the company's calendar day ('YYYY-MM-DD'). Pure.
 */

export type MaintenanceState = 'scheduled' | 'overdue' | 'completed' | 'cancelled'

export interface MaintenanceLike {
  status?: string | null
  scheduled_date?: string | null
}

export function maintenanceState(s: MaintenanceLike, today: string): MaintenanceState {
  const status = String(s.status ?? 'scheduled')
  if (status === 'completed') return 'completed'
  if (status === 'cancelled') return 'cancelled'
  if (status === 'overdue') return 'overdue'
  const day = s.scheduled_date ? String(s.scheduled_date).slice(0, 10) : null
  return day && day < today ? 'overdue' : 'scheduled'
}

export const isOverdueMaintenance = (s: MaintenanceLike, today: string) => maintenanceState(s, today) === 'overdue'

/** Whole days from today to the job's date; negative once it is late. Null with no date. */
export function daysUntil(date: string | null | undefined, today: string): number | null {
  if (!date) return null
  return Math.round((Date.parse(String(date).slice(0, 10) + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000)
}

/**
 * The same rule as a PostgREST filter, for counting in the database:
 *   status = overdue, or (status = scheduled and the date has passed).
 * Use with `.or(overdueFilter(today))`.
 */
export function overdueFilter(today: string): string {
  return `status.eq.overdue,and(status.eq.scheduled,scheduled_date.lt.${today})`
}

/** 'YYYY-MM' of a date or timestamp — for "completed this month". */
export const monthOf = (d: string | null | undefined) => (d ? String(d).slice(0, 7) : null)
