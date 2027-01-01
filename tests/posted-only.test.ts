import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * A draft stock movement hasn't happened: it moves no stock and costs nothing
 * until it is posted. Reports that read inventory_transactions without
 * `.eq('status', 'posted')` counted drafts anyway — found 2027-01-01 when the
 * valuation report's closing value came out at 259 against 160 on the shelf
 * (a 99-unit draft), and the journals, cost reports and item ledger did the same.
 *
 * This fails when a read of inventory_transactions has no posted-only filter
 * and isn't listed below with a reason. Writes (insert/update/delete) are skipped.
 */

/** file → why reading drafts too is right there. Think before adding. */
const ALLOWED: Record<string, string> = {
  'app/api/transactions/route.ts': 'the Transactions list shows drafts on purpose, to review and post them',
  'app/api/transactions/[id]/route.ts': 'opens one transaction, draft or posted, to review or post it',
  'app/api/onboarding/status/route.ts': '"has anything been recorded yet" — a draft counts as getting started',
  'app/api/notifications/trial/route.ts': 'trial emails ask whether the company has started using it; a draft counts',
  'app/api/stock-counts/[id]/approve/route.ts': 'finds the adjustments this count posted itself (always posted, by the RPC)',
}

const SRC = join(process.cwd(), 'src')
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(e => {
    const f = join(dir, e)
    return statSync(f).isDirectory() ? files(f) : /\.tsx?$/.test(e) ? [f] : []
  })
}

/** The query that starts at `i`: up to where its chain ends. */
function statementAt(src: string, i: number): string {
  const rest = src.slice(i, i + 1500)
  const end = rest.search(/\.range\([^)]*\)|\.single\(\)|\.maybeSingle\(\)|\.limit\(\d+\)\s*[,)\n]|\n\s*\n/)
  return end > 0 ? rest.slice(0, end + 40) : rest
}

describe('reports count posted stock movements only', () => {
  it('every read of inventory_transactions filters to posted rows', () => {
    const offenders: string[] = []
    for (const f of files(SRC)) {
      const rel = relative(SRC, f).replace(/\\/g, '/')
      if (ALLOWED[rel]) continue
      const src = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')   // Windows checkout vs Linux build
      let i = -1
      while ((i = src.indexOf("from('inventory_transactions')", i + 1)) !== -1) {
        const stmt = statementAt(src, i)
        if (/\.(insert|update|delete|upsert)\(/.test(stmt.slice(0, 160))) continue
        if (/\.eq\(\s*'status'\s*,\s*'posted'\s*\)/.test(stmt)) continue
        offenders.push(`${rel}:${src.slice(0, i).split('\n').length}`)
      }
    }
    expect(offenders, "add .eq('status', 'posted'), or list the file in ALLOWED with a reason").toEqual([])
  })

  it('every allowed file still reads the table (no stale entries)', () => {
    for (const rel of Object.keys(ALLOWED)) {
      const src = readFileSync(join(SRC, rel), 'utf8')
      expect(src.includes("from('inventory_transactions')"), rel).toBe(true)
    }
  })
})
