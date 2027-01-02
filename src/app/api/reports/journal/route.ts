import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAnyRole } from '@/lib/api-auth'
import { dayRangeInZone, isIsoDay } from '@/lib/dates'
import { getOrgTimeZone } from '@/lib/org-timezone'
import { selectAll } from '@/lib/fetch-paged'
import { settlementMethodOf, describeSettlement } from '@/lib/settlement'
import { loadSettledReceipts } from '@/lib/receipt-settlements'
import {
  inventoryPosting, depreciationPosting, assetPurchasePosting,
  invoiceReceiptPosting, ppvPosting, computeDisposal, disposalLegs, JOURNAL_SCOPE,
} from '@/lib/journal-mapping'

/**
 * GET /api/reports/journal
 *
 * Returns inventory and fixed-asset activity formatted as double-entry
 * journal entries suitable for import into accounting systems
 * (QuickBooks, Xero, MYOB, Wave, etc.)
 *
 * SCOPE (read before importing):
 *   • Entries cover INVENTORY and FIXED ASSETS only. No revenue entries are
 *     produced — sales revenue is invoiced and journaled in JobLedger.
 *   • Purchases use a GR/IR clearing account: goods receipt credits GR/IR
 *     Clearing, and recording the vendor invoice debits GR/IR and credits
 *     Accounts Payable. A residual GR/IR balance = received not yet invoiced.
 *   • No sales tax / VAT is computed or accrued anywhere in these entries.
 *   • Disposals: catch-up depreciation is posted through the disposal date at
 *     status change, and recorded sale proceeds (sale_price) are journaled to
 *     Undeposited Funds against Gain/Loss on Asset Disposal.
 *
 * Query params:
 *   from   YYYY-MM-DD  required
 *   to     YYYY-MM-DD  required
 *   types  comma-separated: purchase,sale,consumption,adjustment,transfer,
 *          depreciation,asset_purchase,asset_disposal,invoice_receipt,ppv
 *          — defaults to all
 *   format json (default) | csv
 *
 * Journal entry mapping:
 *   purchase        → Dr Inventory Asset         / Cr GR/IR Clearing
 *   invoice_receipt → Dr GR/IR Clearing          / Cr Accounts Payable
 *   sale           → Dr Cost of Goods Sold       / Cr Inventory Asset   (COGS side only)
 *   consumption    → Dr Operating Expense        / Cr Inventory Asset   (job/cost-center dimensions included)
 *   adjustment+    → Dr Inventory Asset          / Cr Inventory Shrinkage
 *   adjustment-    → Dr Inventory Shrinkage      / Cr Inventory Asset
 *   transfer       → Dr Inventory (to-loc)       / Cr Inventory (from-loc)
 *   depreciation   → Dr Depreciation Expense     / Cr Accumulated Depreciation
 *   asset_purchase → Dr Fixed Assets             / Cr Accounts Payable
 *   asset_disposal → Dr Accumulated Depreciation / Cr Fixed Assets (accum. portion)
 *                    Dr Gain/Loss on Asset Disposal / Cr Fixed Assets (remaining book value)
 *                    Dr Undeposited Funds        / Cr Gain/Loss on Asset Disposal (sale proceeds)
 *   ppv            → Dr Purchase Price Variance  / Cr Accounts Payable (invoice > GRN)
 *                    Dr Accounts Payable         / Cr Purchase Price Variance (invoice < GRN)
 */
export async function GET(req: NextRequest) {
  const auth = await requireAnyRole('owner', 'finance')
  if (auth.error) return auth.error

  const { searchParams } = req.nextUrl
  const from   = searchParams.get('from')
  const to     = searchParams.get('to')
  const types  = searchParams.get('types')?.split(',').filter(Boolean) ?? []
  const format = searchParams.get('format') ?? 'json'

  if (!from || !to) {
    return NextResponse.json({ error: 'from and to params are required (YYYY-MM-DD)' }, { status: 400 })
  }

  // Days are the company's: midnight to midnight on their clock, not UTC's.
  const range    = isIsoDay(from) && isIsoDay(to)
    ? dayRangeInZone(from, to, await getOrgTimeZone(createServiceClient(), auth.orgId))
    : null
  const fromDate = new Date(range?.fromTs ?? NaN)
  const toDate   = new Date(range?.toTs ?? NaN)

  if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
    return NextResponse.json({ error: 'Invalid date format' }, { status: 400 })
  }

  const supabase = createServiceClient()
  const entries: JournalEntry[] = []

  const includeAll  = types.length === 0
  const include     = (t: string) => includeAll || types.includes(t)

  // ── Inventory transactions ──────────────────────────────────────────────────
  if (include('purchase') || include('sale') || include('consumption') || include('adjustment') || include('transfer') || include('return') || include('vendor_return')) {
    const txTypes: string[] = []
    if (include('purchase'))    txTypes.push('purchase')
    if (include('sale'))        txTypes.push('sale')
    if (include('consumption')) txTypes.push('consumption')
    if (include('adjustment'))  txTypes.push('adjustment')
    if (include('transfer'))    txTypes.push('transfer')
    if (include('return'))        txTypes.push('return')
    if (include('vendor_return')) txTypes.push('vendor_return')

    // Every movement in the period: an unpaged select stops at 1,000 rows.
    const { rows: txs } = await selectAll(() => supabase
      .from('inventory_transactions')
      .select(`
        id, transaction_type, reference_no, quantity, unit_cost, total_cost, notes, created_at,
        job_order_id, job_code,
        cost_center:cost_centers(code, name),
        product:products(name, sku, category:categories(name)),
        from_location:locations!inventory_transactions_from_location_id_fkey(name),
        to_location:locations!inventory_transactions_to_location_id_fkey(name)
      `)
      .eq('org_id', auth.orgId)
      .eq('status', 'posted')   // a draft hasn't happened: never journal it
      .in('transaction_type', txTypes)
      .gte('created_at', fromDate.toISOString())
      .lte('created_at', toDate.toISOString())
      .order('created_at').order('id'))

    for (const tx of txs ?? []) {
      const t          = tx as any
      // total_cost is signed (quantity × unit_cost; adjustments carry negative
      // quantity). Direction is expressed by the debit/credit accounts, so the
      // journal amount must always be the magnitude — a signed amount imported
      // into QuickBooks/Xero would reverse the entry.
      const amount     = Math.abs(Number(t.total_cost ?? (Number(t.quantity) * Number(t.unit_cost ?? 0))))
      const productRef = t.product?.sku ? `${t.product.sku} — ${t.product?.name}` : (t.product?.name ?? '')
      const category   = t.product?.category?.name ?? ''
      const ref        = t.reference_no ?? t.id.slice(0, 8).toUpperCase()
      const date       = t.created_at.slice(0, 10)
      const notes      = t.notes ?? ''
      // Job-costing dimensions so consumption can be reclassified to WIP /
      // job cost by the accountant (and reconciled to JobLedger)
      const dims = {
        job_order:   t.job_order_id ?? '',
        job_code:    t.job_code ?? '',
        cost_center: t.cost_center ? `${t.cost_center.code} — ${t.cost_center.name}` : '',
      }

      const posting = inventoryPosting(t)

      // Route-specific description text (accounts + type label come from the
      // shared journal-mapping module so the two feeds never diverge).
      let description: string
      switch (t.transaction_type) {
        case 'sale':
          description = `COGS — ${productRef}`; break
        case 'consumption':
          description = `Consumption — ${productRef}`; break
        case 'adjustment':
          description = t.quantity >= 0
            ? `Inventory adjustment (increase) — ${productRef}`
            : `Inventory adjustment (decrease) — ${productRef}`
          break
        case 'transfer':
          description = `Stock transfer — ${productRef} · ${t.from_location?.name ?? '?'} → ${t.to_location?.name ?? '?'}`
          break
        default:
          description = `${posting.type} — ${productRef}`
      }

      entries.push({
        date, reference: ref, type: posting.type,
        description,
        debit_account:  posting.debit_account,
        credit_account: posting.credit_account,
        amount, product: productRef, category, notes, ...dims,
      })
    }
  }

  // ── Asset depreciation ──────────────────────────────────────────────────────
  if (include('depreciation')) {
    const { rows: deps } = await selectAll(() => supabase
      .from('asset_depreciation_log')
      .select(`
        id, period_start, depreciation_amount, notes,
        asset:fixed_assets(name, asset_tag, category:categories(name))
      `)
      .eq('org_id', auth.orgId)
      .gte('period_start', from)
      .lte('period_start', to)
      .order('period_start').order('id'))

    const depPosting = depreciationPosting()
    for (const d of deps ?? []) {
      const dep = d as any
      const assetRef = dep.asset?.asset_tag ? `${dep.asset.asset_tag} — ${dep.asset?.name}` : (dep.asset?.name ?? '')
      entries.push({
        date:           dep.period_start.slice(0, 10),
        reference:      dep.id.slice(0, 8).toUpperCase(),
        type:           depPosting.type,
        description:    `Depreciation — ${assetRef}`,
        debit_account:  depPosting.debit_account,
        credit_account: depPosting.credit_account,
        amount:         Number(dep.depreciation_amount ?? 0),
        product:        assetRef,
        category:       dep.asset?.category?.name ?? '',
        notes:          dep.notes ?? '',
      })
    }
  }

  // ── Fixed-asset acquisitions ────────────────────────────────────────────────
  if (include('asset_purchase')) {
    const { rows: acquired } = await selectAll(() => supabase
      .from('fixed_assets')
      .select('id, asset_tag, name, purchase_date, purchase_cost, category:categories(name)')
      .eq('org_id', auth.orgId)
      .gte('purchase_date', from)
      .lte('purchase_date', to)
      .gt('purchase_cost', 0)
      .order('purchase_date').order('id'))

    const apPosting = assetPurchasePosting()
    for (const a of (acquired ?? []) as any[]) {
      const assetRef = a.asset_tag ? `${a.asset_tag} — ${a.name}` : (a.name ?? '')
      entries.push({
        date:           a.purchase_date.slice(0, 10),
        reference:      a.asset_tag ?? a.id.slice(0, 8).toUpperCase(),
        type:           apPosting.type,
        description:    `Asset acquisition — ${assetRef}`,
        debit_account:  apPosting.debit_account,
        credit_account: apPosting.credit_account,
        amount:         Number(a.purchase_cost),
        product:        assetRef,
        category:       a.category?.name ?? '',
        notes:          '',
      })
    }
  }

  // ── Fixed-asset disposals / retirements / sales ─────────────────────────────
  // Removes the asset at cost. Accumulated depreciation (complete to the
  // disposal date via catch-up posting) is relieved, remaining book value goes
  // to Gain/Loss on Asset Disposal, and recorded sale proceeds are debited to
  // Undeposited Funds against the same gain/loss account — its net balance is
  // the gain or loss on the sale.
  if (include('asset_disposal')) {
    const { rows: assets } = await selectAll(() => supabase
      .from('fixed_assets')
      .select('id, asset_tag, name, status, purchase_cost, current_value, sale_price, disposed_at, retired_at, sold_at, category:categories(name)')
      .eq('org_id', auth.orgId)
      .in('status', ['disposed', 'retired', 'sold'])
      .order('id'))

    for (const a of (assets ?? []) as any[]) {
      const when = a.disposed_at ?? a.retired_at ?? a.sold_at
      if (!when) continue
      const date = String(when).slice(0, 10)
      if (date < from || date > to) continue

      const { cost, book, accum, proceeds } = computeDisposal(a)
      if (cost <= 0) continue

      const assetRef = a.asset_tag ? `${a.asset_tag} — ${a.name}` : (a.name ?? '')
      const ref      = a.asset_tag ?? a.id.slice(0, 8).toUpperCase()
      const category = a.category?.name ?? ''
      const note = a.status === 'sold'
        ? (proceeds != null
            ? `Sold for ${proceeds.toFixed(2)}; net gain/(loss) = ${(proceeds - book).toFixed(2)}`
            : 'Asset marked sold but no sale price recorded — book the proceeds against Gain/Loss on Asset Disposal manually.')
        : ''

      for (const leg of disposalLegs({ cost, book, accum, proceeds })) {
        entries.push({
          date, reference: ref, type: 'Asset Disposal',
          description:    `Disposal — ${assetRef} (${leg.description_suffix})`,
          debit_account:  leg.debit_account,
          credit_account: leg.credit_account,
          amount:         leg.amount,
          product:        assetRef, category, notes: note,
        })
      }
    }
  }

  // ── Vendor invoice recorded: clear GR/IR into AP, plus any price variance ───
  if (include('invoice_receipt') || include('ppv')) {
    const { rows: matchedPos } = await selectAll(() => supabase
      .from('purchase_orders')
      .select(`
        id, po_number, supplier_invoice_no, supplier_invoice_date, supplier_invoice_amount,
        settlement_method, settled_to,
        lines:purchase_order_lines(quantity_received, unit_cost)
      `)
      .eq('org_id', auth.orgId)
      .not('supplier_invoice_amount', 'is', null)
      .gte('supplier_invoice_date', from)
      .lte('supplier_invoice_date', to)
      .order('supplier_invoice_date').order('id'))

    for (const p of (matchedPos ?? []) as any[]) {
      // Vendor invoice → Accounts Payable; reimbursement, card, cash or other
      // → their own account (lib/settlement, lib/journal-mapping).
      const method   = settlementMethodOf(p)
      const invRec   = invoiceReceiptPosting(method)
      const what     = describeSettlement(p)
      const grn      = ((p.lines ?? []) as any[]).reduce((s, l) => s + l.quantity_received * l.unit_cost, 0)
      const variance = Number(p.supplier_invoice_amount) - grn
      const invDate  = String(p.supplier_invoice_date).slice(0, 10)
      const invRef   = p.supplier_invoice_no ?? p.po_number

      // Relieve the GR/IR accrual raised at goods receipt, at receipt value.
      if (include('invoice_receipt') && grn > 0) {
        entries.push({
          date: invDate, reference: invRef, type: invRec.type,
          description:    `${what} on ${p.po_number} — clear GR/IR to ${invRec.credit_account}`,
          debit_account:  invRec.debit_account,
          credit_account: invRec.credit_account,
          amount:         grn,
          product:        p.po_number,
          category:       '',
          notes:          `Goods received ${grn.toFixed(2)}; ${method === 'invoice' ? 'invoice' : 'paid'} ${Number(p.supplier_invoice_amount).toFixed(2)}`,
        })
      }

      if (!include('ppv') || Math.abs(variance) <= 0.01) continue   // matched — no variance entry

      const over = variance > 0
      const ppv  = ppvPosting(over, method)
      entries.push({
        date:           String(p.supplier_invoice_date).slice(0, 10),
        reference:      p.supplier_invoice_no ?? p.po_number,
        type:           ppv.type,
        description:    `${what} vs goods received on ${p.po_number} — ${over ? 'paid more' : 'paid less'} than received`,
        debit_account:  ppv.debit_account,
        credit_account: ppv.credit_account,
        amount:         Math.abs(variance),
        product:        p.po_number,
        category:       '',
        notes:          `Invoice ${Number(p.supplier_invoice_amount).toFixed(2)} vs received ${grn.toFixed(2)}`,
      })
    }

    // Goods received with no purchase order, settled afterwards (lib/receipt-settlements).
    for (const r of await loadSettledReceipts(supabase, auth.orgId, from, to)) {
      const posting = invoiceReceiptPosting(r.method)
      if (include('invoice_receipt') && r.received > 0) {
        entries.push({
          date: r.date, reference: r.reference, type: posting.type,
          description:    `${r.description} for goods received without a PO — clear GR/IR to ${posting.credit_account}`,
          debit_account:  posting.debit_account,
          credit_account: posting.credit_account,
          amount:         r.received,
          product:        r.product_name ?? '',
          category:       '',
          notes:          `Received ${r.received.toFixed(2)}; paid ${r.paid.toFixed(2)}`,
        })
      }
      const diff = Math.round((r.paid - r.received) * 100) / 100
      if (!include('ppv') || Math.abs(diff) <= 0.01) continue
      const ppv = ppvPosting(diff > 0, r.method)
      entries.push({
        date: r.date, reference: r.reference, type: ppv.type,
        description:    `${r.description} vs goods received without a PO — ${diff > 0 ? 'paid more' : 'paid less'} than received`,
        debit_account:  ppv.debit_account,
        credit_account: ppv.credit_account,
        amount:         Math.abs(diff),
        product:        r.product_name ?? '',
        category:       '',
        notes:          `Paid ${r.paid.toFixed(2)} vs received ${r.received.toFixed(2)}`,
      })
    }
  }

  // Sort all entries by date
  entries.sort((a, b) => a.date.localeCompare(b.date))

  // ── CSV output ──────────────────────────────────────────────────────────────
  if (format === 'csv') {
    const headers = ['Date','Reference','Type','Description','Debit Account','Credit Account','Amount','Product / Asset','Category','Job Order','Job Code','Cost Center','Notes']
    const rows    = entries.map(e => [
      e.date, e.reference, e.type, e.description,
      e.debit_account, e.credit_account,
      e.amount.toFixed(2),
      e.product, e.category,
      e.job_order ?? '', e.job_code ?? '', e.cost_center ?? '',
      e.notes,
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))

    // "Notes for your accountant" — leading comment lines that travel with the
    // file. Prefixed with '#'; most importers skip them, and a bookkeeper who
    // opens the CSV in a spreadsheet first sees the scope up front. Delete these
    // rows if your import tool does not skip comment lines.
    const noteLines = [
      `# Stocked general journal — ${from} to ${to}`,
      ...JOURNAL_SCOPE.map(s => `# ${s.replace(/\s+/g, ' ')}`),
      '#',
    ]
    const csv = [...noteLines, headers.join(','), ...rows].join('\r\n')
    return new NextResponse(csv, {
      headers: {
        'Content-Type':        'text/csv',
        'Content-Disposition': `attachment; filename="journal-${from}-to-${to}.csv"`,
      },
    })
  }

  // ── JSON output ─────────────────────────────────────────────────────────────
  const totalDebit  = entries.reduce((s, e) => s + e.amount, 0)
  const totalCredit = totalDebit // always balanced

  return NextResponse.json({
    data:         entries,
    count:        entries.length,
    total_debit:  totalDebit,
    total_credit: totalCredit,
    period:       { from, to },
  })
}

interface JournalEntry {
  date:           string
  reference:      string
  type:           string
  description:    string
  debit_account:  string
  credit_account: string
  amount:         number
  product:        string
  category:       string
  notes:          string
  // Job-costing dimensions (inventory transactions only)
  job_order?:     string
  job_code?:      string
  cost_center?:   string
}
