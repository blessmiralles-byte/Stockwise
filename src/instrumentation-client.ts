import * as Sentry from '@sentry/nextjs'

/**
 * Browser-side Sentry. This replaces sentry.client.config.ts, which only the
 * old webpack build picked up; with Turbopack it was never loaded.
 *
 * Errors and a 10% sample of performance traces. No session replay: the
 * privacy policy says screens and sessions are not recorded.
 */
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: 0.1,
  enabled: process.env.NODE_ENV === 'production' && !!process.env.NEXT_PUBLIC_SENTRY_DSN,
  sendDefaultPii: false,
})

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart
