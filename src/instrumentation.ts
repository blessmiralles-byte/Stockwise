import * as Sentry from '@sentry/nextjs'

/**
 * Server-side Sentry (Node and edge). Next.js only loads this file from src/
 * when the app lives in src/ — it used to sit in the project root, where it
 * was never run, so no server error was ever reported.
 *
 * Off unless NEXT_PUBLIC_SENTRY_DSN is set and this is a production build.
 * No user identity is attached (see the privacy policy).
 */
export function register() {
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    tracesSampleRate: 0.1,
    enabled: process.env.NODE_ENV === 'production' && !!process.env.NEXT_PUBLIC_SENTRY_DSN,
    sendDefaultPii: false,
  })
}

/** Errors thrown in pages, route handlers and the proxy. */
export const onRequestError = Sentry.captureRequestError
