import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * Supabase answers a select with no .range()/.limit() with AT MOST 1,000 rows
 * and no error. Measured on this project (2026-12-01): 1,500 rows inserted, an
 * unpaged select returned 1,000. Totals, ledgers, exports and nightly jobs built
 * on such a select are silently wrong once a company (or, for the nightly jobs,
 * the whole platform) passes 1,000 rows.
 *
 * This fails when a select on a table that grows without bound is neither
 * paged (selectAll / selectAllIn / fetchAllPaged), nor bounded (.limit, .range,
 * .single, .maybeSingle, head:true count), nor listed below with a reason.
 */

const BIG_TABLES = new Set([
  'inventory_transactions', 'inventory_balances', 'inventory_batches',
  'asset_depreciation_log', 'asset_checkouts', 'fixed_assets', 'maintenance_schedules',
  'stock_count_lines', 'approval_steps', 'purchase_orders', 'purchase_order_lines',
  'requisitions', 'requisition_items', 'products', 'reorder_alerts', 'audit_log',
  'organizations',
])

/** file:table → why an unpaged read is fine there. Think before adding. */
const ALLOWED: Record<string, string> = {
  'app/api/pos/sale/route.ts:products': 'looks up the items on one sale (a basket), by id list',
  'app/api/reports/purchase-spend/route.ts:purchase_orders': 'by an id list already taken from a paged read',
  'app/api/purchase-orders/[id]/receive/route.ts:purchase_order_lines': 'the lines of one purchase order',
  'app/api/jobledger/readiness/route.ts:suppliers': 'inside fetchAllPaged further up (supplier pricing)',
  'app/api/products/route.ts:products': 'shared base query: the search path is .limit(100), the full list goes through selectAll',
  'lib/approval-chain.ts:approval_steps': 'steps() reads the steps of ONE document (the other two reads are paged)',
  'app/api/assets/checkouts/route.ts:asset_checkouts': 'build() is run through selectAll (pending/out/overdue) or .limit(HISTORY_LIMIT) (history)',
}

const SRC = join(process.cwd(), 'src')
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(e => {
    const f = join(dir, e)
    return statSync(f).isDirectory() ? files(f) : /\.tsx?$/.test(e) ? [f] : []
  })
}

function unpagedBigSelects(): string[] {
  const out: string[] = []
  for (const f of [...files(join(SRC, 'app', 'api')), ...files(join(SRC, 'lib'))]) {
    const rel = relative(SRC, f).replaceAll('\\', '/')
    if (rel === 'lib/fetch-paged.ts') continue
    // Normalise line endings: on Windows checkouts (CRLF) a blank line is
    // "\r\n\r\n", the chain below never ends at it and the scan read on into
    // later code — passing locally while failing on Vercel's Linux build.
    const src = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
    const re = /\.from\(\s*['"]([a-z_]+)['"]\s*\)\s*\.select\(/g
    let m: RegExpExecArray | null
    while ((m = re.exec(src))) {
      const table = m[1]
      if (!BIG_TABLES.has(table)) continue
      const start = m.index
      let end = src.indexOf('\n\n', start)
      if (end < 0) end = src.length
      const chain = src.slice(start, Math.min(end, start + 1500))
      if (/\.(range|limit|single|maybeSingle)\(/.test(chain)) continue
      if (/head:\s*true/.test(chain)) continue
      const before = src.slice(Math.max(0, start - 300), start)
      if (/selectAll(In)?(<[^>]*>)?\(|fetchAllPaged|allRows\(/.test(before)) continue
      if (ALLOWED[`${rel}:${table}`]) continue
      const line = src.slice(0, start).split('\n').length
      out.push(`${rel}:${line} ${table}`)
    }
  }
  return out
}

describe('large tables are read in pages', () => {
  it('no unpaged select on a table that grows without bound', () => {
    expect(unpagedBigSelects(), 'wrap in selectAll()/selectAllIn() from lib/fetch-paged, bound it, or add to ALLOWED with a reason').toEqual([])
  })
})
