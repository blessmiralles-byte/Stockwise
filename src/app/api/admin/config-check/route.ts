import { NextResponse } from 'next/server'
import { requirePlatformAdmin } from '@/lib/platform-admin'
import { checkEnv } from '@/lib/env-check'
import { rateLimitBackend, upstashFingerprint } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

/**
 * GET /api/admin/config-check — which environment variables this deployment
 * has, for the people in PLATFORM_ADMIN_EMAILS only (404 for everyone else).
 * Reports set / not set; secret values are never returned.
 */
export async function GET() {
  const admin = await requirePlatformAdmin()
  if (admin.error) return admin.error

  const production = process.env.VERCEL_ENV === 'production'
  const { vars, problems } = checkEnv(process.env, { production })
  // Live checks, not just "is the variable set".
  const rateLimits = await rateLimitBackend()
  // Skip only when the two variables are simply missing (already listed).
  if (rateLimits !== 'upstash' && !problems.some(p => /^UPSTASH_REDIS_REST_(URL|TOKEN): Missing/.test(p))) {
    problems.unshift(`Rate limits: ${rateLimits}`)
  }
  return NextResponse.json(
    {
      environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
      ok: problems.length === 0,
      rate_limits: rateLimits,
      // Compare with the Upstash database page (REST API section).
      upstash: upstashFingerprint(),
      sentry: process.env.NEXT_PUBLIC_SENTRY_DSN ? 'configured' : 'not configured',
      problems,
      vars,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
