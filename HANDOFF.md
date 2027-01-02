# Stocked — handoff and pre-launch fix list (2026-11-12)

Paste one step at a time into a new session opened in `C:\Users\Bless Miralles\stockwise`.
Each step is written so it can be run on its own. Do them in order; steps 1–2 are the
only ones blocking anything.

## Where things stand

- Web app: this folder. Next.js 16 (read `AGENTS.md` first), Supabase, Vercel deploys from `main`.
- Mobile app: `C:\dev\stocked-mobile` (Expo, branch `master`).
- Everything is pushed to `main` (up to `3626c63`).
- All SQL scripts have been run in Supabase, including `scripts/migrate-returns.sql`.
- **Step 1 is DONE (2026-11-12)**: returns tested signed in against the real database, all 11 checks passed, no fixes needed.
- **Step 2 is DONE (2026-11-12)**: every role tested signed in; fixes in `src/lib/permissions.ts` (the single place for who-may-do-what). Rerun after any permission change: start the dev server, then `node scripts/test-roles.js setup`, `node scripts/test-roles.js run`, `node scripts/test-roles.js remove`.
- **Step 3 is DONE (2026-11-12)**: a location with an open count (open/counting/reviewing) takes no stock movements; rule in `src/lib/count-freeze.ts`, applied at every path that moves stock. Tested live. Start at Step 4.
- If the dev server starts answering every dynamic API route (`/api/x/[id]`) with an HTML 404, it is a stuck dev server, not the code: stop and start it again.
- 838 unit tests pass; `npm run build` passes (2026-11-17, at `b333bcf`).
- **Step 4 is PARTLY done (2026-11-16)**: all 12 test-mode checkouts open with the right product and price. Not yet done: one paid test checkout → webhook → plan change, then upgrade, downgrade, cancel, expiry. The owner pays with the Lemon Squeezy test card; the throwaway company is in the session scratchpad (`walk-creds.json`) and must be purged at the end.
- Also shipped 2026-11-16: sign-up rejects an already-registered email; reset-password email works from any browser (Supabase template now links to `/auth/confirm?token_hash=…`, copy in `docs/email-templates/reset-password.html`); the paywall offers Stocked Tools free or paid (`/api/billing/tools-free`); Add Tool hides Category and adds locations inline for Tools plans; a tool's current certificate can be entered when scheduling an inspection or calibration.
- **A launch-readiness audit was run 2026-11-17. Its findings are the "Launch audit" section below.**
- **A1 is DONE (2026-11-17)**: `scripts/migrate-rls-lockdown.sql` was run in Supabase. Signed-in users can only read their own company's rows and write nothing directly; anon reaches nothing; only the policy helper functions are callable with the public key. `node scripts/test-rls.js` passes (it failed 39 checks before). **Rerun it after any database change**, and give any new table an `org_read` policy (the script's step 4 pattern). Functions created later are not callable with the public key unless granted. `scripts/test-roles.js` was fixed for the one-open-count-per-location rule and passes; to rerun use `remove`, `setup`, `run`, `remove`.
- **A2 is DONE (2026-11-17)**: `next` and `eslint-config-next` 16.2.6 → 16.4.6, `@sentry/nextjs` → 10.78.0 and `zod` patched via `npm audit fix`, `xlsx` 0.18.5 → 0.20.3 installed from the SheetJS CDN tarball (npm's copy is abandoned; `package.json` now points at `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`). `npm audit --omit=dev`: 0 critical, 0 high, 5 moderate, all inside Sentry's build-time sourcemap uploader (`glob`/`minimatch`); clearing them needs the Sentry 11 major, left for later. Build + 838 tests pass; signed-in check on the new versions: pages load with no console errors, Excel and CSV import, full account Excel export.
- **A3 is DONE (2026-11-17)**: per-organization API keys (`api_keys` table, `scripts/migrate-api-keys.sql`, run). Keys are created, shown once and revoked in Settings → API keys (owner, full Stocked). POS and JobLedger keys need Enterprise, accounting keys need Pro. `POS_API_KEY`, `ACCOUNTING_API_KEY` and `JOBLEDGER_API_KEY` are no longer read; the owner deletes them from Vercel. JobLedger needs no code change: paste a JobLedger key into its `STOCKWISE_API_KEY`. Test: `node scripts/test-api-keys.js [baseUrl]` (36 checks, purges its companies).
- Fixed alongside A3: `/settings` and `/setup` never started (dead page, "Viewer" in the top bar) when opened directly, refreshed, or returned to from Lemon Squeezy checkout; their `<Suspense>` + `useSearchParams` boundary never hydrated. They now read the URL after mount. Also `next.config.ts` pins `turbopack.root`: a `package-lock.json` in the home folder made `next dev` watch the whole home folder and reload pages in a loop.
- **A4 is DONE (2026-11-17)**: `src/app/robots.ts` and `sitemap.ts`; `/api/health` is public (exempt in `proxy.ts`) and no longer returns database error text; `next.config.ts` sends a Content-Security-Policy, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy` and `Permissions-Policy` (camera for self only) and drops `X-Powered-By`; unknown URLs reach `src/app/not-found.tsx` instead of the login page (signed-in prefixes live in `src/lib/route-access.ts`, and `tests/route-access.test.ts` fails if a new `(dashboard)`/`(field)` folder is missing from it); `(dashboard)/error.tsx` and `global-error.tsx` report to Sentry; `/one-pager`, `/luxury-preview` and the default `public/` SVGs are removed. **If a new page needs another outside host (fonts, images, an iframe, an analytics script), add it to the CSP in `next.config.ts` or the browser will block it.** If `npm run build` fails locally on `.next/dev/types` naming a deleted page, delete `.next/dev/types` (stale dev-server output). Start at A5.
- **A5–A8 are DONE (2026-11-18)**, see each item below. A8 left the legal entity details **pending from the owner** (`src/lib/legal.ts`). A9 code done 2026-11-18 (admin metrics leak closed; owner sets `PLATFORM_ADMIN_EMAILS` and reads `/api/admin/config-check`). A10 DONE 2026-11-26 (lint is now part of `npm run build`). The launch audit is finished; remaining work is the owner items listed under A5, A8, A9 and Step 4, then Steps 5-8.

## Rules for whoever runs these steps

- `npm run build` runs the tests then the build. Both must pass before any push.
- Every database query in an API route must be scoped with `.eq('org_id', auth.orgId)`.
- Database changes: write a script in `scripts/`, the owner pastes it into the Supabase SQL editor. Never assume it has been run.
- On this Windows machine, do not put scripts or commit messages in shell heredocs. Write them to a file, then `node file.js` or `git commit -F file.txt`.
- Never tell the owner something works unless it was exercised through a real route while signed in.

### How to test as a signed-in user (used in several steps)

1. Create a throwaway company with the Supabase service role: `auth.admin.createUser` with
   `email_confirm: true` and metadata `onboarding_complete: true`, then its organization and
   owner profile. Mark the names "(delete me)".
2. Start the dev server (port 3005), sign in at `http://localhost:3005/login`.
3. Call the real routes with `fetch` from the page and check balances and reports after each call.
4. Delete the company afterwards with the `purge_organization` database function, then delete the login.

---

## Launch audit (2026-11-17) — fix list, most serious first

Each item says what was observed, where, and how to prove the fix. Items marked **BLOCKER**
must be done before any real customer signs up. Nothing here depends on Lemon Squeezy going
live or on business registration.

### A1 — DONE 2026-11-17 (kept for the record): any signed-in customer could read and change other companies' data

> Also found while fixing: company A could edit and delete company B's rows, move its own
> login into company B by updating its own `user_profiles` row, and stock functions
> (`record_inventory_movement`, `deduct_inventory_balance`, `upsert_inventory_balance`,
> `fifo_consume_batches`, `recompute_fifo_balance_cost`, `next_ref_number`,
> `record_migration`) could be called with no login. All closed by the lockdown script.

> Observed: signed in as a throwaway owner with only the public anon key, a direct Supabase
> query (`supabase.from('products').select('*')`, no API route) returned other organizations'
> rows from: `products`, `inventory_transactions`, `inventory_balances`, `inventory_batches`,
> `fixed_assets`, `asset_depreciation_log`, `maintenance_schedules`, `locations`, `categories`,
> `suppliers`, `accountable_persons`, `requisitions`, `requisition_items`, `audit_log`,
> `user_profiles` (other customers' names and emails) and `job_codes`. `job_codes` is also
> readable with no login at all. The anon key ships in the browser and in the mobile app, so
> any customer can do this from the browser console.
>
> Cause: `supabase-schema.sql` lines 150–159 create `"Authenticated users full access" … for
> all using (auth.role() = 'authenticated')`, which also allows insert, update and delete.
> Later scripts (`migrate-multitenancy.sql`, `migrate-rls-sod.sql`) add org-scoped policies but
> policies are OR'd, so the open ones still win. `migrate-job-codes.sql` has a fallback
> `job_codes_open … USING (true)`.
>
> Do: (1) give the owner this query to run and paste back, so the fix is written against the
> real state: `select tablename, policyname, cmd, roles, qual, with_check from pg_policies
> where schemaname = 'public' order by 1, 2;` plus `select relname, relrowsecurity from pg_class
> where relnamespace = 'public'::regnamespace and relkind = 'r';`
> (2) Write `scripts/migrate-rls-lockdown.sql`: drop every policy that is not org-scoped, and
> leave one read policy per table of the form `org_id = current_user_org_id()` (child tables
> with no `org_id`, e.g. `requisition_items`, `purchase_order_lines`, `stock_count_lines`, go
> through their parent). Web writes all go through API routes with the service role, so
> authenticated users need **no** direct write policy. Check before removing writes: the mobile
> app (`C:\dev\stocked-mobile\app\(tabs)\index.tsx`, `log.tsx`, `_layout.tsx`) reads
> `products`, `locations`, `suppliers`, `user_profiles`, `inventory_transactions` directly, so
> org-scoped reads must keep working; grep it for direct writes too.
> (3) Commit the read-only probe as `scripts/test-rls.js` (the audit's version: for every table
> in the REST schema, count rows visible to anon and rows with a foreign `org_id` visible to a
> signed-in throwaway owner; also try an anon insert and a cross-org update on a second
> throwaway company, never on real rows). It must print zero anon-readable tables and zero
> foreign rows. Add it to the "rerun after any database change" notes.
> (4) After the owner runs the SQL: rerun the probe, rerun `scripts/test-roles.js`, and open the
> mobile log screen signed in to confirm products and locations still load.

### A2 — BLOCKER: update packages with known security holes

> `npm audit --omit=dev` reports 2 critical and 8 high. Direct ones: `next` 16.2.6 (critical,
> fixed in 16.4.6; also clears `postcss` and `sharp`), `@sentry/nextjs` (critical, fix
> available), `zod` (high, `npm audit fix`), `xlsx` 0.18.5 (high, **no fix on npm**).
> Do: bump `next` to the patched 16.x and read the upgrade notes in `node_modules/next/dist/docs/`
> first (AGENTS.md); bump Sentry; `npm audit fix` for the rest. For `xlsx`: it parses customer
> uploads in `src/app/api/import/[entity]/route.ts` and `src/components/inventory/recode-dialog.tsx`;
> either install the maintained build from the SheetJS CDN tarball or switch the import path to
> `exceljs`, and keep the existing upload size and row caps. Then `npm run build`, a signed-in
> smoke test (login, dashboard, one import, one export), and push.

### A3 — BLOCKER (already Step 5.1): shared API keys reach every company

> `POS_API_KEY` (`src/app/api/pos/sale/route.ts`) is one key for all customers and takes the
> company from the `location_id` in the request, so whoever holds it can sell stock out of any
> company. Same shape as `ACCOUNTING_API_KEY` and `JOBLEDGER_API_KEY` in Step 5.1. Fold POS
> into that work: one key per organization, stored hashed, created and revoked in Settings.
> Until then none of the three keys may be given to a customer.

### A4 — Site basics missing on the live site

> Checked on https://www.stocked.tech:
> 1. `/robots.txt` and `/sitemap.xml` return 404, though `proxy.ts` lists them as public. Add
>    `src/app/robots.ts` and `src/app/sitemap.ts` (home, `/tools`, `/getting-started`,
>    `/privacy`, `/terms`, `/register`, `/login`; disallow `/api/` and the app pages).
> 2. `/api/health` returns 401, so no uptime monitor can use it. Add it to `API_EXEMPT_PATHS`
>    in `src/proxy.ts`; also stop returning the raw database error text to anonymous callers.
> 3. No security headers except HSTS, and `X-Powered-By: Next.js` is sent. In `next.config.ts`
>    set `poweredByHeader: false` and add headers: `X-Content-Type-Options: nosniff`,
>    `X-Frame-Options: DENY` (or CSP `frame-ancestors 'none'`), `Referrer-Policy:
>    strict-origin-when-cross-origin`, `Permissions-Policy` (camera allowed for self, since the
>    scanner uses it), and a Content-Security-Policy that still allows Supabase, Sentry, Lemon
>    Squeezy checkout and inline Next scripts. Verify the scanner, checkout redirect and
>    support chat still work with the CSP on.
> 4. Any unknown URL redirects to `/login` (e.g. `/nonexistent-page`). Add `src/app/not-found.tsx`
>    and have `proxy.ts` let unmatched public URLs reach it.
> 5. There is no `error.tsx` outside `(field)`. Add `src/app/global-error.tsx` and
>    `src/app/(dashboard)/error.tsx` with a plain message, a retry button, and a Sentry capture.
> 6. `/one-pager` is public and `/luxury-preview` still exists (Step 5.2). Remove both, and
>    remove `/one-pager` from `PUBLIC_PATHS`.
> 7. `public/` holds only the default Next/Vercel SVGs. Remove them; confirm the favicon, app
>    icon and Open Graph image render (they come from `src/app`).

### A5 — Email links

**Part 1 DONE 2026-11-18 (code); owner to paste templates.**
- `docs/email-templates/` now has confirm-signup (changed to `token_hash&type=email&next=/dashboard`),
  invite, magic-link and change-email, all linking to `/auth/confirm` like reset-password.
  The app's own invite and resent-invite emails already used `/auth/confirm`; the Supabase Invite
  template is only a fallback when RESEND_API_KEY is unset. The app never sends magic-link or
  change-email emails; those templates are there in case one is sent from the dashboard.
- `/auth/confirm` failure now says which link failed: `confirm_link_invalid` (sign-up / magic link)
  gets its own sign-in banner ("already confirmed? just sign in" + resend).
- New "Resend the confirmation email" (`src/components/auth/resend-confirmation.tsx`) on the
  "Check your email" screen and on sign-in when Supabase says "Email not confirmed". Before, a
  customer whose link expired was stuck.
- `node scripts/test-email-links.js [baseUrl]` checks every link type opened with no session
  (= another device): lands where it should, signs in, new account goes to onboarding, second
  click explained, off-site `next` refused. The change-email link to the NEW address can't be
  made by `generateLink` (always "expired"), so only the current-address half is checked.
- Owner: paste confirm-signup, invite, magic-link and change-email into Supabase → Authentication
  → Emails (subjects are in each file's top comment). Parts 2 and 3 below are still open.

> 1. `docs/email-templates/confirm-signup.html` still uses `{{ .ConfirmationURL }}`: a new
>    customer who opens the confirmation on a different device lands on the sign-in page with
>    an error. Change it to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/dashboard`
>    (same fix as the reset email), verify `/auth/confirm` handles `type=email` and that the
>    onboarding gate still runs, then give the owner the file to paste into Supabase →
>    Authentication → Emails → Confirm signup. Do the same check for the Invite, Magic Link and
>    Change Email templates and put a copy of each in `docs/email-templates/`.
> 2. Not yet proven: that a brand-new sign-up email arrives. The last real one was 2026-10-21.
>    A probe to an `@example.com` address returned "Error sending confirmation email" (likely
>    just the undeliverable address). Ask the owner to sign up with a `+test` alias and confirm
>    arrival; if it fails, check Supabase → Authentication → SMTP settings (custom SMTP through
>    Resend with the stocked.tech domain; the built-in sender is limited to a few emails an hour
>    and must not be used in production).
> 3. Step 8's "check each notification email arrives" is still open.

### A6 — Dates use UTC, not the customer's day (extends Step 5.3)

**DONE 2026-11-18; migration run; `node scripts/test-timezone.js <url>` ALL PASSED live.** Also closes Step 5.3.
- `src/lib/dates.ts`: `localToday()`/`localDay()` for the browser, `todayInZone()`,
  `dayRangeInZone()` for the server; `src/lib/org-timezone.ts`: `getOrgTimeZone()`, `orgToday()`.
- New `organizations.timezone` (IANA). Filled in automatically by the first browser that opens
  the app (`TimeZoneSync` → `POST /api/org/timezone`, only while empty); owner can change it in
  Settings → General → Time zone. Missing column or empty value = UTC (old behaviour), never an
  error: every read of the column is separate and tolerant.
- Browser forms and report pickers use the device's date (also fixed "This month" on cost
  analysis / accounting export starting on the last day of the previous month east of UTC).
  "Due in N days" labels count calendar days. Server: default dates, document-number dates,
  dashboard due/overdue, batch expiry, tool-certificate check at check-out, reminder emails, and
  every report range (parseRange, expenses, cost analysis, valuation, journal, roll-forward,
  accounting journal/payables, audit log, tool check-outs) use the company's day.
- Checked on a production build: a page drawn on the server with a different date shows the
  browser's date after loading, with no console errors, and requests the browser's range.
- Guard: `tests/dates.test.ts` fails if `toISOString().slice(0, 10)` (or split('T')[0]) comes back
  outside lib/dates and the date-only arithmetic files.
- Left alone on purpose: depreciation, recurrence, forecast, lead-time and trial-day arithmetic
  (date to date, no "today" involved).

> Seen live: at 01:00 in Manila the Schedule Maintenance form defaulted to yesterday's date.
> 56 places build "today" with `new Date().toISOString().split('T')[0]` (or `.slice(0, 10)`).
> Add one helper for "today in the organization's time zone" (the browser's local date on
> client forms; the org time zone on the server) and replace them all, together with the report
> ranges in Step 5.3. Includes `completed_date` in the Mark as Done dialog, which is also shown
> as a disabled field the user cannot correct.

### A7 — Stocked Tools gaps found while testing the free plan

**DONE 2026-11-18 (items 1-4 on a local production build; item 5 on the live site, see below).**
1. Tools sidebar has Locations. The page is names-only for Tools (code made automatically by
   `src/lib/location-code.ts`, shared with Add Tool's inline "new location"); no stock figures;
   edit/delete buttons visible on touch screens. Delete wording now says what it does (hides it;
   records keep the name) for every plan.
2. Add Tool → Maintenance: Type (maintenance / inspection / calibration), certificate no. and
   valid-until for the two that carry one, "Next inspection due" label. Checked: saved row has
   kind, certificate_no and certified_until, and shows on Tool Compliance as "In date".
3. `/api/billing/tools-free` on an account already on Tools Free returns 200 `{ already: true }`
   (the paywall then just goes to Tools) instead of the "cancel your plan" 409.
4. Walked Tools, Locations, Maintenance, Reports + the four tool reports, Audit Log, Settings,
   Scan at 375px (Tools Free) and desktop (paid Tools): no link to a closed page. Fixed on the way:
   - Phones: the sidebar is now a slide-in menu (top bar ☰ button, `MobileNavButton`, also on
     Requisitions, the one page without the top bar); it was always open and took most of
     the screen on every plan.
   - Maintenance filters and search wrap; Settings tabs scroll; Tools page buttons wrap;
     Help button sits under dialogs (was covering their Save button).
   - Scan for Tools: wording and legend are tools and locations only, the lookup no longer
     returns products/POs/requisitions/counts or the global catalog to a Tools account, and the
     result card drops Category/Cost/Book value (a Tools account can't enter them).
5. Live (`node scripts/test-tools-free.js https://www.stocked.tech`, ALL PASSED): an ended trial
   switches, a second click is harmless, tools open, purchase orders 403, scan finds a location
   but not a leftover product, and an active paid plan is refused with its plan unchanged.
   Not done: clicking the paywall button itself on the live site (needs a real sign-in there);
   the same button was clicked on a local copy earlier.

> 1. Tools accounts can add locations (inline, on Add Tool) but cannot rename or remove one:
>    `/locations` is allowed by `TOOLS_PAGES_ALLOWED` in `src/lib/entitlements.ts` but is not in
>    their sidebar. Add a simple Locations entry to the Tools sidebar (names only, no codes).
> 2. Add Tool → Maintenance tab only schedules plain maintenance. Let it choose Inspection or
>    Calibration and take the current certificate, reusing the fields added to `ScheduleDialog`
>    in `src/app/(dashboard)/maintenance/page.tsx`.
> 3. After switching to Tools Free from the paywall, the 409 a second call gets says "active
>    plan … cancel it" even when the account is already on Tools Free; give that case its own
>    message in `src/app/api/billing/tools-free/route.ts`.
> 4. Walk every page a Tools Free and a paid Tools account can reach (Tools, Maintenance,
>    Reports, Audit Log, Settings, Scan) at phone width and desktop: no field or report may ask
>    for data the plan gives no way to enter, and no link may lead to a blocked page.
> 5. The paywall's switch to Tools Free was tested on a local copy only. Repeat it once on the
>    live site with a throwaway company.

### A8 — Privacy policy and terms

**DONE 2026-11-18 (code); registration details PENDING FROM OWNER.** Privacy now lists Sentry
(error reports, no session replay: the client config has no replay integration and no
`setUser`), Anthropic (support chat only, not stored) and Upstash (rate-limit counters keyed by
user id or IP), with a paragraph each. The entity lives in **`src/lib/legal.ts`**
(`LEGAL_ENTITY.name`, `address`, `governingLaw`, `venue`, plus `LEGAL_EFFECTIVE_DATE`); while
they are null the pages read "Stocked" and "the jurisdiction in which Stocked is incorporated".
Also fixed: §10 said "STOCKWISE"; §4 said an ended trial becomes "read-only" (it is paused,
with export and the Tools Free switch). **If a new outside service receives customer data, add
it to the sub-processor table in `src/app/privacy/page.tsx` and bump `LEGAL_EFFECTIVE_DATE`.**

> **Pending from owner — business registration.** When registered, send: registered name,
> registered address (one line), governing law (e.g. "the Republic of the Philippines") and
> the court venue (e.g. "the courts of Makati City"). Fill them in `src/lib/legal.ts`, bump
> `LEGAL_EFFECTIVE_DATE`, push. The same registration also unblocks Lemon Squeezy live mode
> and Google Play verification.

> 1. `src/app/privacy/page.tsx` lists Supabase, Vercel, Resend and Lemon Squeezy but not Sentry
>    (error reports), Anthropic (the support chat sends the customer's messages there) or
>    Upstash (rate limiting, if configured). Add them.
> 2. `src/app/terms/page.tsx` §13 says "the jurisdiction in which Stocked is incorporated".
>    Leave a clearly marked constant for the legal entity name, address and governing law so
>    the owner fills one place once registration is done (owner checklist item).

### A9 — Vercel environment variables to confirm (owner reads them off, Opus compares)

**Code DONE 2026-11-18; owner steps pending.** Every variable the code reads is in
`src/lib/env-vars.json` (required / recommended / optional / obsolete), and
`tests/env-vars.test.ts` fails if the code reads one that is not listed. Check a file with
`node scripts/check-env.js [file] [--production]`; check the live site at
`https://www.stocked.tech/api/admin/config-check` (names, set/unset, public values only).
**Found and fixed: `/api/admin/metrics` was open to any customer** (every sign-up is an owner)
and returned every company's name, plan and owner email; proven live before the fix.
`/api/admin/*` now needs `src/lib/platform-admin.ts` → `PLATFORM_ADMIN_EMAILS` (404 for
everyone else; enforced by a test). Check: `node scripts/test-admin-gate.js <url>` (add
`--admin` only against a local server started with
`PLATFORM_ADMIN_EMAILS=platform-admin-test@example.com`). Also: the fake "Notification Email"
field in Settings (disabled, told customers to edit `.env.local`) is replaced by a line saying
alerts go to the company's owners; `.env.example` rewritten and now tracked; `.env.local` lost
its five unused lines; the billing.ts Stripe comment fixed (account-export's `stripe` column
filter stays as a safety net).

**2026-11-30, Sentry was never running:** `instrumentation.ts` and `sentry.*.config.ts` sat in
the project root, but with a `src/` folder Next.js only loads `src/instrumentation*.ts`, and
Turbopack never loads `sentry.client.config.ts`. Replaced by `src/instrumentation.ts` (server,
with `onRequestError`) and `src/instrumentation-client.ts` (browser, no replay). Proven locally
against a fake ingest: the server test error arrived as an event, the browser client starts with
the DSN, traces ~1 in 10. `/api/admin/sentry-test` (platform admins only) throws on purpose so
the owner can see an issue arrive in Sentry. Owner progress: PLATFORM_ADMIN_EMAILS set,
TRIAL_HASH_PEPPER set (never change it), leftovers deleted; Sentry set and PROVEN LIVE
(2026-11-30: owner opened /api/admin/sentry-test, issue JAVASCRIPT-NEXTJS-1 arrived with release
tag and Users 0; live chunks carry debug IDs, so source maps upload). Upstash: owner says added.

**2026-11-30, two retention bugs found while checking the crons (fixed):**
1. Reactivating (webhook back to active, or the Tools Free switch) never cleared
   `inactive_since` / `retention_emails`. A later cancellation then reused the old start date
   and the old "warnings sent" record, so data could be purged early and without fresh
   warnings. ABC Corporation (pro, active) still carried inactive_since 2026-10-30; XYZ Co
   (tools_free) a leftover warn_first. Fix: `RETENTION_RESET` / `isLive` / `needsRetentionReset`
   in `lib/retention.ts`, applied in the webhook and tools-free routes, plus a self-repair pass
   at the start of every retention run (reported as `reset`). Proven: local signed-webhook test
   `node scripts/test-retention-reset.js http://localhost:3007` (server started with
   `LEMONSQUEEZY_WEBHOOK_SECRET=local-webhook-test LEMONSQUEEZY_VARIANT_PRO_STANDARD=999001`),
   7/7; admin dry run lists ABC Corporation and XYZ Co under `reset`.
2. `POST /api/notifications/retention` (dry run) was open to any company owner and listed other
   companies' names (proven live with a fresh account). Now platform admins only; test guard in
   `tests/env-vars.test.ts`.
3. Rate limits never used Upstash: the pipeline reply `[{result:n},…]` was parsed as `[[_, n]]`,
   threw every time and fell back to per-instance memory; all limiters also shared one key per
   user. Fixed `91517d5` (keys `rl:<name>:<id>`; config-check now pings Upstash and reports
   `rate_limits`). Live 2026-11-30 after deploy: 70 sequential requests → blocked at 61 (limiter
   works), 80 concurrent → all 200, so Upstash is still not in effect in Production (owner to
   read `rate_limits` in config-check).
   **Resolved 2026-12-01:** Production had first a wrong token, then the READ-ONLY one (answers
   PING, refuses INCR). config-check now probes with a real INCR and shows the endpoint host plus
   token prefix/length (`40587ff`). With the standard token: config-check `ok: true`,
   `rate_limits: upstash`, and 80 concurrent requests → 60 × 200, 20 × 429. **A9 DONE.**
Cron evidence from the database: the trial job wrote welcome timestamps on 2026-11-27 02:22
UTC; retention acted 10-17 / 10-25 / 10-27. Owner to confirm all five in Vercel → Cron Jobs.

> **Owner to do in Vercel (Production):** add `PLATFORM_ADMIN_EMAILS` = your sign-in email,
> redeploy, open `/api/admin/config-check` signed in, and fix whatever `problems` lists
> (delete leftovers such as `POS_API_KEY`, `ACCOUNTING_API_KEY`, `JOBLEDGER_API_KEY`, any
> `STRIPE_*`). Then Vercel → Project → Settings → Cron Jobs (or Logs filtered to
> `/api/notifications`): confirm each of the five jobs ran last night with status 200.

> Used by the code: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
> `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL` (must be `https://www.stocked.tech`),
> `CRON_SECRET` (all five crons in `vercel.json` return 401 without it), `RESEND_API_KEY`,
> `RESEND_FROM_EMAIL`, `TRIAL_HASH_PEPPER` (one trial per email), `ANTHROPIC_API_KEY` (support
> chat), `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (without them rate limits are
> per server instance and do little on Vercel), `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG`,
> `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN`, `LEMONSQUEEZY_API_KEY`, `LEMONSQUEEZY_STORE_ID`,
> `LEMONSQUEEZY_WEBHOOK_SECRET`, the 12 `LEMONSQUEEZY_VARIANT_*` ids, optional
> `LEMONSQUEEZY_VARIANT_ENTERPRISE`, `UPCITEMDB_API_KEY`, `RETENTION_PURGE`.
> Do: add a `scripts/check-env.js` that lists which are missing, and a signed-in owner-only
> `/api/admin/config-check` that reports set/unset (never values) so this can be checked on
> the live site. `.env.local` still has unused `STRIPE_SECRET_KEY`, `BUSINESS_NAME`,
> `NOTIFICATION_EMAIL`; `src/lib/billing.ts` and `src/lib/account-export.ts` still mention
> Stripe. Clean up. Confirm in the Vercel dashboard that each cron ran last night.

### A10 — Code health (not blocking)

**DONE 2026-11-26.** `npm run build` now runs `eslint --quiet` between the tests and
`next build` (errors fail the build, on Vercel too; warnings don't). `npm run lint` still shows
warnings. Config (`eslint.config.mjs`): `no-explicit-any` is a warning (~780 left);
`no-unescaped-entities` only flags `>` and `}`; `scripts/**/*.js` may use `require`.
Real fixes: `lib/use-api.ts` works out `loading` from the last finished request instead of
resetting state in its effect (every page rendered twice per fetch; `loading` is now true on
the first render); `ThreeWayMatch` on the PO page was declared inside the page, so any page
re-render wiped a half-typed invoice — moved to module level; `Date.now()` in render →
`lib/use-now.ts`; the phone menu closes on navigation without an effect; the barcode scanner's
unmount cleanup no longer refers to a function declared after it; Locations tree prop renamed
`children` → `tree`; billing redirects use `location.assign`. The 14 remaining
"setState in effect" sites were reviewed one by one (URL / localStorage read after mount for
the dead-page bug, load-on-open, clearing search results) and carry an `eslint-disable-next-line`
with the reason. Walked on a local production build: PO invoice recorded through Three-Way
Match, nested locations, Settings, Billing tab via `?tab=`, Scan, Setup, Tools, phone menu; no
console errors.

> `npx eslint src` reports 767 errors and is not part of the build: 718 `no-explicit-any`, 19
> unescaped entities, and about 25 React hook errors (`set-state-in-effect`, `purity`,
> `immutability`, `static-components`) that can be real bugs, starting with
> `src/lib/use-api.ts`. Fix the hook errors, downgrade `no-explicit-any` to a warning, then add
> lint to `npm run build`.

### Checked and found fine (no action)

- Build and 838 tests pass. All 107 API routes have an auth check; the six without a session
  helper are the health probe, the public pricing region, and the key-protected POS and
  JobLedger routes.
- Anonymous calls are refused on the live site: webhook, all five cron routes, accounting,
  POS, support chat, `/api/products`, `/dashboard`.
- With no login, the public key reads nothing except `job_codes` (A1), and an anonymous insert
  into `organizations` is refused.
- Tools plans are blocked server-side from non-Tools API routes (`toolsApiBlock` in
  `src/lib/api-auth.ts`), not just hidden in the menu.
- Sign-up is open, email confirmation is required, only the email provider is enabled.
- `stocked.tech` redirects to `www`; HSTS is on.

---

## Step 1 — Test returns for real, then push

> Test the returns feature end to end on a throwaway company, as a signed-in owner, using the
> method in HANDOFF.md. Code: `src/app/api/returns/route.ts`, `src/lib/returns.ts`,
> `src/lib/stock-direction.ts`, screen `src/app/(dashboard)/transactions/new/page.tsx`.
>
> Set up: two locations, one item, a vendor, a job code and a cost center. Create a purchase
> order for 100, approve, send, receive all 100. Issue 10 to the job.
>
> Check each of these and report pass or fail with the numbers:
> 1. `GET /api/returns?product_id=…` lists the job with 10 out, and the purchase order with 100 received.
> 2. Return 4 from the job: stock goes up 4; Expenses and Cost Analysis reports show the job at 6 units; the unit cost matches the issue.
> 3. Return 7 more from the job is refused (only 6 left). Return from a job the item never went to is refused.
> 4. Return 10 to the vendor as "replacement": stock down 10, the order shows 90 received and status `partial`, and the 10 can be received again.
> 5. Return 5 to the vendor as "credit": stock down 5, the line shows ordered and received both reduced by 5, status `received`.
> 6. Return to vendor more than was received is refused. Return more than is on hand is refused with a plain message, not a 500.
> 7. Stock valuation report: closing value equals opening + purchases − issues ± adjustments, with returns netted.
> 8. Item ledger running balance equals the on-hand balance.
> 9. Accounting export shows "Return from Job" and "Return to Vendor" lines with the right accounts.
> 10. Repeat 2 and 4 with an item whose costing method is FIFO.
> 11. Use the New Transaction screen once for each kind of return, by clicking, not by fetch.
>
> Fix anything that fails, add a unit test for it, run `npm run build`, delete the test company,
> then push `main`.

## Step 2 — Role-by-role permission test

> All testing so far was done as the owner. Create one throwaway company with one user per role
> (owner, operations, procurement, finance, receiver, viewer, and a field role if one exists;
> roles are in `src/lib/api-auth.ts`). Sign in as each and check:
> - A procurement user cannot approve their own purchase order, and cannot set a draft order to approved, sent or received (`src/lib/po-status.ts`).
> - Only receiver or owner can receive goods.
> - A viewer cannot post any stock movement, return, adjustment or stock count approval.
> - The person who created a stock count cannot approve it when another approver exists.
> - Each role's sidebar only shows pages it can actually load (no page that 403s).
> Report a table of role × action × expected × actual. Fix mismatches, add tests, build.

## Step 3 — Freeze stock during an open count

> If stock is issued at a location while a stock count is open there, approving the count posts
> the wrong adjustment. Block stock movements at a location while a count for it is in
> `counting` or `reviewing` status, with a plain message naming the count number. Apply it in
> `src/app/api/inventory/route.ts`, `src/app/api/returns/route.ts`,
> `src/app/api/purchase-orders/[id]/receive/route.ts`, transfers, and requisition fulfilment
> (`src/lib/requisition-fulfilment.ts`). Put the rule in one pure function with unit tests.
> Then test it signed in.

## Step 4 — Billing end to end (Lemon Squeezy test mode)

> Walk billing in Lemon Squeezy test mode on a throwaway company: trial → subscribe to Starter,
> Pro and Stocked Tools (monthly and annual, standard and ASEAN price) → webhook updates the
> plan → upgrade → downgrade → cancel → expiry. Plans and prices are in `src/lib/plan-config.ts`
> and `src/lib/entitlements.ts`. Confirm each plan unlocks and locks the right features and that
> a Tools plan is held to 20 tools on the free tier. List every env var that must be set in
> Vercel for live mode. Do not enter any real card; use Lemon Squeezy's published test card.

Owner tasks for this step: create the "Stocked Tools" product in Lemon Squeezy with four
variants ($25/mo and $250/yr standard; $20/mo and $200/yr ASEAN) and set
`LEMONSQUEEZY_VARIANT_TOOLS_STANDARD`, `_ASEAN`, `_STANDARD_ANNUAL`, `_ASEAN_ANNUAL` in Vercel.

## Step 5 — Close the remaining safety gaps

> Do these as separate small commits:
> 1. `ACCOUNTING_API_KEY` and `JOBLEDGER_API_KEY` are shared keys and the caller supplies the
>    org id (`src/app/api/accounting/journal/route.ts`, `src/app/api/jobledger/*`). Replace with
>    a key per organization, stored hashed, so one customer's key cannot read another's data.
> 2. Remove or protect the public pages `/one-pager` and `/luxury-preview`.
> 3. Report date ranges use UTC day boundaries, so a Philippine user's early-morning entries
>    land on the previous day. Use the organization's time zone in `src/lib/report-data.ts`
>    (`parseRange`) and in the expenses, cost-analysis, valuation and journal routes.
> **Status 2026-12-01:** 5.1 done in A3, 5.2 in A4, 5.3 in A6. **5.4 DONE** (`368a083`): the
> ledger pages through the whole history (`lib/ledger.ts` + `fetchAllPaged`), returns the newest
> 1,000 rows plus totals overall and per type; live before/after with
> `node scripts/test-ledger.js <url>` (1,200 movements: before, top row #500 and balance 500;
> after, top row #1200, balance 800, 8/8). **5.5 DONE** (`d3efaf1` + `2bd0766`): Supabase caps an
> unpaged select at 1,000 rows with no error (measured). `lib/fetch-paged` gained `selectAll()` and
> `selectAllIn()` (chunks long id lists). Paged ~35 reads: journals, roll-forward, depreciation run
> (also batched: 1,100 assets in 12s local / 51s live instead of a 300s timeout that left 975
> posted), dashboard, stock/batches/items (items `?limit=` was ignored: always 100)/tools lists,
> locations, stock counts (snapshot, lines, approve), reorder, payables (was 200), tools out (was
> 200), requisitions, POs, maintenance, account export (was 1,000 per table), approval trails,
> JobLedger feeds (latest PO price was arbitrary), admin metrics, and ALL five nightly jobs (they
> read across every company and stopped at 1,000 rows platform-wide). Guard:
> `tests/paged-selects.test.ts` (normalises CRLF: the first version passed on Windows and failed
> the Vercel build). Live before/after: `node scripts/test-paging.js <url>` (1,100 of everything):
> 11 FAILED before, 13/13 after. `BASE_URL=… node scripts/test-roles.js run` now takes a server.
>
> **Region fixed 2026-12-01 (`cfb1b5e`):** Supabase is in Singapore; functions ran in `iad1`.
> `vercel.json` now has `"regions": ["sin1"]`. Measured live: one-query endpoint median 610 ms →
> 182 ms; depreciation of 1,100 assets 51 s → 7 s; test-paging 13/13 after the move. Privacy
> policy now says Supabase Singapore, Vercel app servers Singapore (effective December 1, 2026).
> **Still open (owner):** Upstash is in us-east-1, so each rate-limited request crosses the Pacific
> (the no-DB pricing endpoint is now slower than the DB one, 303 ms). Recreate the Upstash Redis
> database in ap-southeast-1 (Singapore), put its REST URL + standard token in Vercel, redeploy,
> then change the privacy policy's Upstash row to Singapore.
>
> 4. `src/app/api/inventory/ledger/route.ts` reads only the first 500 rows, oldest first, so the
>    running balance is wrong for a busy item. Page it with `src/lib/fetch-paged.ts`.
> 5. Search every API route for selects with no `.range()` or `.limit()` that feed a total, and
>    page them the same way.

## Step 6 — Automated tests that sign in — DONE 2026-12-01

`npm run test:flow -- <baseUrl>` (default http://localhost:3005), i.e. `scripts/test-flow.js`.
Owner + procurement + operations in a throwaway Pro company; 51 checks covering stock per
location after every step, approval and segregation-of-duties refusals, over-issue/over-return
refusals, the count freeze, then ledger, valuation (purchases 180, issues 50, adjustments −20,
closing 110) and a balanced journal. Passed locally and against www.stocked.tech; a forced
failure still purges the company and its logins. Run it after any change to movements,
returns, transfers, counts or the reports.

Original brief:

> There are no tests that exercise a route with a session and the database together; every real
> bug this month was found by hand that way. Add a small suite (separate command, not part of
> the Vercel build) that creates a throwaway company, signs in, and runs: purchase order →
> approve → receive → issue to job → return from job → return to vendor → transfer → stock
> count with a shortage → approve. Assert balances and report totals after each step, and
> always purge the company at the end, even on failure.

## Step 7 — Mobile app — code DONE 2026-12-02, phone test waiting on the owner

Mobile `579d51b` (stocked-mobile): Return from Job / Return to Vendor on the Log screen, two
home quick actions, labels in Recent Activity, quantities signed by direction; eas.json
`preview` now builds an installable APK. Web field page `5aef04e`: the same two types, plus two
existing bugs fixed (quantity + button off-screen at 375px; "Log Another" stuck on "Saving…").
Field page checked in the browser against a throwaway local company. The phone app was
type-checked and bundled (`npx expo export --platform android`) but not run, since it signs in
against the live database. EAS preview build 5789c121 (see expo.dev, project stocked-mobile).

Original brief:

> In `C:\dev\stocked-mobile`: add the two return types to `app/(tabs)/log.tsx` (they post to
> `/api/returns`, see the web screen for the fields) and add labels for `return` and
> `vendor_return` in `app/(tabs)/index.tsx`. Also add the same two types to the web field page
> `src/app/(field)/field/log/page.tsx`. Then produce a new Android build with EAS.

Owner task: install the build on a phone and run receive, issue, return, tool check-out and check-in.
APK (build 5789c121, finished 2026-12-02):
https://expo.dev/artifacts/eas/u8N8BDyB2aVxc3Gpsqx9IETKKtY7pecdXr_I6pXn6UM.apk

## Step 8 — Smaller follow-ups — code DONE 2026-12-02

- Forecasting nets job returns (`371b689`): lib/forecast `netUsageByDay`; also stopped counting drafts.
- Vendor performance counts returns per vendor, with a return rate (`371b689`).
  `npm run test:flow` now checks both (56 checks).
- In-app Cancel / Resume subscription in Settings → Billing (`0b5f61c`), /api/billing/subscription.
  Guards checked locally; **the real cancel/resume still needs a test-mode subscription (Step 4).**
- Photos on tools (`3d526be`): one per asset, private bucket `tool-photos`, signed links.
  Migration run by the owner 2026-12-02. Verified: `node scripts/test-tool-photos.js https://www.stocked.tech`
  12/12, test-rls ALL PASSED, bucket refuses direct customer access (download/list/upload/delete/
  sign/public URL), and the screen (add via dialog, 3000×2000 shrunk to a 1600×1067 JPEG of 23 KB,
  remove). Phone app has no photo screen yet.
- Notification emails arriving: owner check (same as A5).

Original list:

- Forecasting (`src/app/api/forecasting/route.ts`) counts gross issues; subtract job returns.
- Vendor performance report (`src/lib/procurement-reports.ts`) should count returns per vendor.
- Photos on tools (needs Supabase Storage).
- An in-app Cancel subscription button.
- Check that each notification email actually arrives (approval, overdue tools, low stock).

## Report alignment — DONE 2027-01-02 (`0543c1e`)

Every dashboard figure now uses the same rule as the page it links to (lib/maintenance-status, lib/reorder,
OPEN_PO_STATUSES, WARRANTY_WARNING_DAYS, END_OF_LIFE_STATUSES), counts are real counts (not 5/10-row
previews), and reports read posted movements only (tests/posted-only.test.ts guards it).
`node scripts/test-alignment.js <url>` checks dashboard = linked page = report for every figure (25/25 local
and live). Run it after touching any report.

## Settling a PO without a vendor invoice — DONE 2027-01-02 (`68b2e48`)

PO Three-Way Match → "How was this paid?": Vendor invoice, Reimbursement (to whom), Company card, Cash /
petty cash, Other. lib/settlement; migration `scripts/migrate-settlement.sql` run by the owner. Journals clear
GR/IR to AP / Reimbursements Payable / Company Card Payable / Cash / Other Payments; payables feed carries
`payable_to`; settled orders leave Received, Not Invoiced. test-flow step 8a checks it (live: pass).

## Settling goods received WITHOUT a PO; opening stock to equity — DONE 2027-01-02 (`85e52b5`)

Received, Not Invoiced → "Receipts without a purchase order" → Record invoice or payment (same choices, shared
components/purchasing/settlement-form). Table `receipt_settlements` (server-only, migration run by the owner);
POST/DELETE /api/accounting/receipts/[txId]. Journals clear each settled receipt's GR/IR; summary.accrual =
whole GR/IR balance; payables feed has a `receipts` list. Opening stock (reference "Opening stock" /
"SAMPLE-OPENING") posts to Opening Balance Equity and is never listed; zero-value receipts aren't listed.
test-flow step 9 checks it (live: pass).

## Owner-only checklist before launch

- [ ] Lemon Squeezy switched to live, with live variant ids in Vercel
- [ ] Google Play developer verification
- [ ] Email forwarding for the stocked.tech addresses
- [ ] Supabase backups confirmed on (and one restore tried)
- [ ] Error monitoring and uptime alerts set up
- [ ] Legal entity name and address on the site
- [ ] Decide whether to turn on `RETENTION_PURGE=on`
- [ ] Never give `ACCOUNTING_API_KEY` or `JOBLEDGER_API_KEY` to a customer until Step 5.1 is done
