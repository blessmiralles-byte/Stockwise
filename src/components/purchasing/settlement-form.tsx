'use client'

import { useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  SETTLEMENT_METHODS, SETTLEMENT_LABEL, SETTLEMENT_FIELDS, settlementRefusal, type SettlementMethod,
} from '@/lib/settlement'

export interface SettlementValues {
  method: SettlementMethod
  reference: string
  date: string
  amount: string
  settledTo: string
}

/**
 * "How was this paid?" — a vendor invoice, or reimbursement / company card /
 * cash / other when no invoice will come (lib/settlement). Used on a purchase
 * order's Three-Way Match and for goods received without an order.
 * `onSave` returns an error message, or null when saved.
 */
export function SettlementForm({ initial, receivedValue, onSave, onCancel, invoiceNote }: {
  initial?: Partial<SettlementValues>
  receivedValue: number
  onSave: (v: SettlementValues) => Promise<string | null>
  onCancel: () => void
  /** What happens with a vendor invoice here (the PO page explains three-way match). */
  invoiceNote?: string
}) {
  const [v, setV] = useState<SettlementValues>({
    method: initial?.method ?? 'invoice',
    reference: initial?.reference ?? '',
    date: initial?.date ?? '',
    amount: initial?.amount ?? '',
    settledTo: initial?.settledTo ?? '',
  })
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const f = SETTLEMENT_FIELDS[v.method]
  const set = (patch: Partial<SettlementValues>) => setV(cur => ({ ...cur, ...patch }))

  // Paying without an invoice usually happens for what arrived: start at the received value.
  const pick = (m: SettlementMethod) => {
    setErr('')
    set({ method: m, ...(m !== 'invoice' && !v.amount && receivedValue > 0 ? { amount: String(Math.round(receivedValue * 100) / 100) } : {}) })
  }

  const save = async () => {
    const refused = settlementRefusal({ method: v.method, reference: v.reference, date: v.date, amount: v.amount, settledTo: v.settledTo })
    if (refused) { setErr(refused); return }
    setSaving(true); setErr('')
    const e = await onSave(v)
    setSaving(false)
    if (e) setErr(e)
  }

  return (
    <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50">
      <div>
        <p className="text-xs font-semibold text-slate-700 mb-2">How was this paid?</p>
        <div className="flex flex-wrap gap-1.5">
          {SETTLEMENT_METHODS.map(m => (
            <button key={m} type="button" onClick={() => pick(m)}
              className={`text-xs px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                v.method === m ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'}`}>
              {SETTLEMENT_LABEL[m]}
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-500 mt-2">
          {v.method === 'invoice' ? (invoiceNote ?? 'The vendor\u2019s bill: booked to Accounts Payable.')
            : <>No vendor invoice will come. It leaves &quot;Received, not invoiced&quot; and
              {v.method === 'reimbursement' ? ' is booked as owed to the person who paid (Reimbursements Payable).'
                : v.method === 'company_card' ? ' is booked to Company Card Payable, cleared when the card bill is paid.'
                : v.method === 'cash' ? ' is booked as paid from Cash.'
                : ' is booked to Other Payments for your accountant to reclassify.'}</>}
        </p>
      </div>
      {f.settledTo && (
        <div>
          <label className="text-xs font-medium text-slate-500 block mb-1">{f.settledTo}</label>
          <Input value={v.settledTo} onChange={e => set({ settledTo: e.target.value })} autoFocus
            placeholder={v.method === 'reimbursement' ? 'Who paid — e.g. Maria Santos' : v.method === 'company_card' ? 'e.g. Visa •••• 4421' : 'e.g. Bank transfer from the owner'} />
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="text-xs font-medium text-slate-500 block mb-1">{f.reference}</label>
          <Input value={v.reference} onChange={e => set({ reference: e.target.value })} placeholder={v.method === 'invoice' ? 'INV-2026-001' : 'Receipt no.'} />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-500 block mb-1">{f.date}</label>
          <Input type="date" value={v.date} onChange={e => set({ date: e.target.value })} />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-500 block mb-1">{f.amount}</label>
          <Input type="number" min="0" step="0.01" value={v.amount} onChange={e => set({ amount: e.target.value })} placeholder="0.00" />
        </div>
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}
      <div className="flex gap-2 justify-end">
        <Button variant="outline" size="sm" onClick={onCancel} disabled={saving}>Cancel</Button>
        <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          {v.method === 'invoice' ? 'Save Invoice' : 'Save Payment'}
        </Button>
      </div>
    </div>
  )
}
