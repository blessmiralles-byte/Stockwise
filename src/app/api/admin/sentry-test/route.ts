import { requirePlatformAdmin } from '@/lib/platform-admin'

export const dynamic = 'force-dynamic'

/**
 * GET /api/admin/sentry-test — throws on purpose so a platform admin can see a
 * server error arrive in Sentry Issues. 404 for everyone else.
 */
export async function GET() {
  const admin = await requirePlatformAdmin()
  if (admin.error) return admin.error
  throw new Error(`Sentry test error (requested ${new Date().toISOString()})`)
}
