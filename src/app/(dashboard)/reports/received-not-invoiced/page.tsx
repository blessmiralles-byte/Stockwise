'use client'

import { useState, Fragment } from 'react'
import Link from 'next/link'
import { Topbar } from '@/components/layout/topbar'
import { ExportButtons } from '@/components/reports/export-buttons'
import { Stat, StatGrid, TableCard, th, thR, td, tdR, tr } from '@/components/reports/report-kit'
import { useApi } from '@/lib/use-api'
import { useMoney } from '@/lib/use-currency'
import type { GrniRow, GrniState } from '@/lib/procurement-reports'
import type { UnlinkedReceipt } from '@/lib/receipt-settlements'
import { SETTLEMENT_LABEL, settlementMethodOf } from '@/lib/settlement'
import { SettlementForm, type SettlementValues } from '@/components/purchasing/settlement-form'
import { formatDate } from '@/lib/utils'

type ReceiptRow = UnlinkedReceipt & { settlement_text: string | null }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const STATE: Record<GrniState, { label: string; tone: string }> = {
  not_invoiced:   { label: 'No invoice yet',  tone: 'bg-amber-50 text-amber-700' },
  over_invoiced:  { label: 'Billed too much', tone: 'bg-red-50 text-red-700' },
  under_invoiced: { label: 'Billed too little', tone: 'bg-blue-50 text-blue-700' },
  matched:        { label: 'Matched',         tone: 'bg-green-50 text-green-700' },
}

export default function ReceivedNotInvoicedReport() {
  const { money } = useMoney()
  const [showAll, setShowAll] = useState(false)
  const { data, loading, error, refetch } = useApi<{
    data: GrniRow[]; receipts?: ReceiptRow[]; summary: any; truncated?: boolean; receipts_settleable?: boolean
  }>(`/api/reports/received-not-invoiced${showAll ? '?all=1' : ''}`)
  const rows = data?.data ?? []
  const receipts = data?.receipts ?? []
  const s = data?.summary ?? {}
  const [settling, setSettling] = useState<string | null>(null)

  const settleReceipt = (txId: string) => async (v: SettlementValues): Promise<string | null> => {
    const res = await fetch(`/api/accounting/receipts/${txId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: v.method, reference: v.reference.trim(), date: v.date, amount: Number(v.amount), settled_to: v.settledTo.trim() || null }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return json.error ?? 'Could not save'
    setSettling(null); refetch()
    return null
  }
  const unsettleReceipt = async (txId: string) => {
    await fetch(`/api/accounting/receipts/${txId}`, { method: 'DELETE' })
    refetch()
  }

  const buildSheets = () => [{
    name: 'Received not invoiced',
    rows: [
      ['PO', 'Vendor', 'Status', 'Goods received', 'Settled by', 'Invoice / receipt no', 'Amount', 'Variance', 'Days since receipt'],
      ...rows.map(r => [r.po_number, r.vendor, STATE[r.state].label, r.received_value,
        r.settlement_method ? SETTLEMENT_LABEL[settlementMethodOf(r)] : '', r.invoice_no ?? '', r.invoice_amount ?? '', r.variance ?? '', r.age_days]),
    ],
    notes: [`Received not invoiced — accrual ${s.accrual ?? 0}, net invoice variance ${s.variance ?? 0}`],
  }, {
    name: 'Receipts without a PO',
    rows: [
      ['Received', 'Item', 'Qty', 'Reference', 'Value received', 'Settled by', 'Paid', 'Settlement'],
      ...receipts.map(r => [String(r.created_at).slice(0, 10), r.product?.name ?? '', r.quantity, r.reference_no ?? '', r.value,
        r.settlement ? SETTLEMENT_LABEL[r.settlement.method] : '', r.settlement?.amount ?? '', r.settlement_text ?? '']),
    ],
  }]

  return (
    <div>
      <Topbar title="Received, Not Invoiced" />
      <div className="p-6 space-y-4 max-w-6xl">
        <StatGrid>
          <Stat label="To accrue" value={money(s.accrual ?? 0)} tone="amber"
            hint={`${plural(s.not_invoiced ?? 0, 'order')} + ${plural(s.receipts_waiting ?? 0, 'receipt')} without a PO, not yet invoiced or paid`} />
          <Stat label="Billed too much" value={s.over_invoiced ?? 0} tone={s.over_invoiced ? 'red' : 'slate'} />
          <Stat label="Billed too little" value={s.under_invoiced ?? 0} />
          <Stat label="Net invoice variance" value={money(s.variance ?? 0)} hint="Invoices against goods received" />
        </StatGrid>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} className="rounded border-slate-300" />
            Include settled orders and receipts{s.matched != null ? ` (${(s.matched ?? 0) + (s.receipts_settled ?? 0)})` : ''}
          </label>
          <div className="flex-1" />
          <ExportButtons filename="Received not invoiced" build={buildSheets} disabled={rows.length === 0 && receipts.length === 0} />
        </div>

        <TableCard loading={loading} error={error} isEmpty={rows.length === 0} truncated={data?.truncated}
          empty="Every purchase order received has its invoice or payment recorded.">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100">
                <th className={th}>PO</th><th className={th}>Vendor</th><th className={thR}>Goods received</th>
                <th className={thR}>Invoice / paid</th><th className={thR}>Variance</th><th className={thR}>Age</th><th className={th}>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} className={tr}>
                  <td className={td}>
                    <Link href={`/purchase-orders/${r.id}`} className="font-medium text-indigo-600 hover:underline">{r.po_number}</Link>
                  </td>
                  <td className={td}>{r.vendor}</td>
                  <td className={`${tdR} font-semibold text-slate-900`}>{money(r.received_value)}</td>
                  <td className={tdR}>
                    {r.invoice_amount == null ? <span className="text-slate-300">—</span> : money(r.invoice_amount)}
                    {r.settlement && <p className="text-xs text-slate-400">{r.settlement}</p>}
                  </td>
                  <td className={tdR}>
                    {r.variance == null || r.state === 'matched' ? <span className="text-slate-300">—</span> : (
                      <span className={`font-semibold ${r.variance > 0 ? 'text-red-600' : 'text-blue-700'}`}>
                        {r.variance > 0 ? '+' : ''}{money(r.variance)}
                      </span>
                    )}
                  </td>
                  <td className={tdR}>{r.age_days}d</td>
                  <td className={td}>
                    <span className={`text-xs font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${STATE[r.state].tone}`}>{STATE[r.state].label}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>

        {/* ── Goods received without a purchase order ─────────────────────── */}
        <div className="pt-2">
          <h2 className="text-sm font-semibold text-slate-800">Receipts without a purchase order</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Goods logged as a plain purchase (a store run, a blind receipt). Record the vendor invoice — or how it
            was paid if no invoice will come — to clear it. Opening stock isn&apos;t listed: nothing is owed for it.
          </p>
        </div>
        {data && data.receipts_settleable === false && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            Settling these isn&apos;t switched on yet — run <code>scripts/migrate-receipt-settlements.sql</code> in Supabase.
          </p>
        )}
        <TableCard loading={loading} error={error} isEmpty={receipts.length === 0}
          empty={showAll ? 'No goods were received without a purchase order.' : 'Every receipt without a purchase order has been invoiced or paid.'}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100">
                <th className={th}>Received</th><th className={th}>Item</th><th className={thR}>Qty</th>
                <th className={thR}>Value</th><th className={th}>Invoice / paid</th><th className={th}></th>
              </tr>
            </thead>
            <tbody>
              {receipts.map(r => (
                <Fragment key={r.id}>
                  <tr className={tr}>
                    <td className={td}>
                      {formatDate(r.created_at)}
                      {r.reference_no && <p className="text-xs text-slate-400">{r.reference_no}</p>}
                    </td>
                    <td className={td}>
                      <span className="font-medium text-slate-900">{r.product?.name ?? '—'}</span>
                      {r.location && <p className="text-xs text-slate-400">into {r.location}</p>}
                    </td>
                    <td className={tdR}>{r.quantity} {r.product?.unit_of_measure ?? ''}</td>
                    <td className={`${tdR} font-semibold text-slate-900`}>{money(r.value)}</td>
                    <td className={td}>
                      {r.settlement ? (
                        <>
                          <span className="font-medium text-slate-800">{money(r.settlement.amount)}</span>
                          <p className="text-xs text-slate-400">{r.settlement_text}</p>
                        </>
                      ) : <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">Not invoiced or paid</span>}
                    </td>
                    <td className={`${td} text-right whitespace-nowrap`}>
                      {settling !== r.id && (
                        <button onClick={() => setSettling(r.id)} className="text-xs font-medium text-indigo-600 hover:underline">
                          {r.settlement ? 'Edit' : 'Record invoice or payment'}
                        </button>
                      )}
                      {r.settlement && settling !== r.id && (
                        <button onClick={() => unsettleReceipt(r.id)} className="text-xs text-slate-400 hover:text-red-600 ml-3">Clear</button>
                      )}
                    </td>
                  </tr>
                  {settling === r.id && (
                    <tr>
                      <td colSpan={6} className="px-4 pb-4">
                        <SettlementForm
                          receivedValue={r.value}
                          initial={r.settlement ? {
                            method: r.settlement.method, reference: r.settlement.reference ?? '', date: String(r.settlement.settled_on).slice(0, 10),
                            amount: String(r.settlement.amount), settledTo: r.settlement.settled_to ?? '',
                          } : undefined}
                          onSave={settleReceipt(r.id)}
                          onCancel={() => setSettling(null)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </TableCard>

        <p className="text-xs text-slate-400">
          Goods received are valued at purchase order prices. &quot;To accrue&quot; is what has arrived with no vendor invoice
          recorded — the balance of GR/IR Clearing to book at period end. An order paid without an invoice (reimbursed,
          company card, cash) is settled from its purchase order&apos;s Three-Way Match panel and leaves this list.
          Covers orders from the last two years.
        </p>
      </div>
    </div>
  )
}
