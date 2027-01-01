'use client'

import { useMoney } from '@/lib/use-currency'
import { useState, use, useEffect } from 'react'
import { Topbar } from '@/components/layout/topbar'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useApi } from '@/lib/use-api'
import { usePlan } from '@/lib/use-plan'
import { ApprovalTrail, approveLabel } from '@/components/approvals/approval-trail'
import { RequestedVsOrdered } from '@/components/purchase-orders/requested-vs-ordered'
import { formatDate, receivableCap } from '@/lib/utils'
import { PurchaseOrder, Location } from '@/types'
import { ArrowLeft, Truck, CheckCircle2, Send, X, FileText, AlertTriangle, Scale, Loader2, Plus, Trash2, Download, PackagePlus } from 'lucide-react'
import Link from 'next/link'
import {
  SETTLEMENT_METHODS, SETTLEMENT_LABEL, SETTLEMENT_FIELDS, settlementMethodOf, settlementRefusal, describeSettlement,
  type SettlementMethod,
} from '@/lib/settlement'

const STATUS_CFG: Record<string, { label: string; variant: any }> = {
  draft:             { label: 'Draft',              variant: 'secondary'   },
  pending_approval:  { label: 'Pending Approval',   variant: 'warning'     },
  approved:          { label: 'Approved',           variant: 'default'     },
  sent:              { label: 'Sent',               variant: 'warning'     },
  partial:           { label: 'Partial',            variant: 'warning'     },
  received:          { label: 'Received',           variant: 'success'     },
  cancelled:         { label: 'Cancelled',          variant: 'destructive' },
}

// ── GRN Dialog ────────────────────────────────────────────────────────────────
function GRNDialog({
  po,
  locations,
  suppliers,
  onClose,
  onReceived,
}: {
  po: PurchaseOrder
  locations: Location[]
  suppliers: { id: string; name: string }[]
  onClose: () => void
  onReceived: (statusMsg?: string) => void
}) {
  type ReceiveLine = {
    line_id: string
    product_id: string
    product_name: string
    sku: string
    unit: string
    ordered: number
    already: number
    qty: number
    cost: number
    source_type: 'supplier' | 'location'
    from_location_id: string
    to_location_id: string
    batch_no: string
    expiration_date: string
    condition: 'good' | 'damaged' | 'missing'
    condition_notes: string
  }

  type Candidate = {
    po_id: string; po_number: string; order_date: string
    line_id: string; ordered: number; already: number; remaining: number; unit_cost: number
  }

  const [supplierId, setSupplierId] = useState<string>((po as any).supplier_id ?? '')

  const [lines, setLines] = useState<ReceiveLine[]>(
    (po.lines ?? [])
      .filter(l => l.quantity_ordered > l.quantity_received)
      .map(l => ({
        line_id: l.id,
        product_id: (l.product as any)?.id ?? (l as any).product_id ?? '',
        product_name: l.product?.name ?? '—',
        sku: l.product?.sku ?? '',
        unit: l.product?.unit_of_measure ?? '',
        ordered: l.quantity_ordered,
        already: l.quantity_received,
        qty: l.quantity_ordered - l.quantity_received,
        cost: l.unit_cost,
        source_type: 'supplier',
        from_location_id: '',
        to_location_id: '',
        batch_no: '',
        expiration_date: '',
        condition: 'good',
        condition_notes: '',
      }))
  )
  const [saving, setSaving] = useState(false)
  const [error, setError]   = useState('')

  // Older open POs for this supplier + the supplier's over-receipt tolerance
  const [tolerancePct, setTolerancePct] = useState(0)
  const [altByProduct, setAltByProduct] = useState<Record<string, Candidate[]>>({})
  const [capWarning, setCapWarning] = useState<{ name: string; requested: number; max: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/purchase-orders/${po.id}/alternates`)
      .then(r => r.json())
      .then(j => {
        if (cancelled) return
        setTolerancePct(Number(j.tolerance_pct ?? 0))
        setAltByProduct(j.by_product ?? {})
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [po.id])

  const cap = (ordered: number, already: number) => receivableCap(ordered, already, tolerancePct)

  // Combined tolerance-aware max for a line = this PO's remaining plus every
  // other open PO for the same supplier+product. A receipt cascades earliest-first.
  function lineMax(l: ReceiveLine): number {
    const here = cap(l.ordered, l.already)
    const elsewhere = (altByProduct[l.product_id] ?? []).reduce((s, c) => s + cap(c.ordered, c.already), 0)
    return here + elsewhere
  }

  // How many open POs (this one + alternates) the receipt can fill for a line
  function poCount(l: ReceiveLine): number {
    return 1 + (altByProduct[l.product_id]?.length ?? 0)
  }

  function update(id: string, field: keyof ReceiveLine, value: any) {
    setLines(ls => ls.map(l => l.line_id === id ? { ...l, [field]: value } : l))
  }

  async function handleReceive() {
    const supplierLines = lines.filter(l => l.source_type === 'supplier')
    if (supplierLines.length > 0 && !supplierId) { setError('Please select the vendor the goods are received from'); return }
    const missing = lines.find(l => l.qty > 0 && !l.to_location_id && l.condition !== 'missing')
    if (missing) { setError(`Select a destination location for "${missing.product_name}"`); return }
    const missingFrom = lines.find(l => l.qty > 0 && l.source_type === 'location' && !l.from_location_id)
    if (missingFrom) { setError(`Select a source location for "${missingFrom.product_name}"`); return }

    setSaving(true)
    setError('')
    try {
      const payload = lines
        .filter(l => l.qty > 0 || l.condition === 'missing')
        .map(l => ({
          line_id:           l.line_id,
          quantity_received: l.condition === 'missing' ? 0 : l.qty,
          unit_cost:         l.cost,
          source_type:       l.source_type,
          from_location_id:  l.source_type === 'location' ? l.from_location_id : null,
          to_location_id:    l.to_location_id,
          batch_no:          l.batch_no || null,
          expiration_date:   l.expiration_date || null,
          condition:         l.condition,
          condition_notes:   l.condition_notes || null,
        }))

      const res = await fetch(`/api/purchase-orders/${po.id}/receive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines: payload,
          supplier_id:  supplierId || null,
        }),
      })

      if (!res.ok) {
        const j = await res.json()
        setError(j.error ?? 'Receive failed')
        return
      }

      const j = await res.json()
      const newStatus = j.data?.new_status
      const baseMsg = newStatus === 'received'
        ? 'All items received — PO marked as Received.'
        : newStatus === 'partial'
        ? 'Partially received — PO marked as Partial.'
        : ''
      const warnings: string[] = Array.isArray(j.warnings) ? j.warnings : []
      const statusMsg = [baseMsg, ...warnings].filter(Boolean).join(' ')
      if (statusMsg) setError('') // clear errors
      onReceived(statusMsg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <Card className="w-full max-w-3xl max-h-[90vh] overflow-y-auto">
        <CardHeader className="flex flex-row items-center justify-between pb-2 sticky top-0 bg-white border-b z-10">
          <CardTitle className="text-base flex items-center gap-2">
            <Truck className="w-4 h-4 text-indigo-600" />
            Receive Goods — {po.po_number}
          </CardTitle>
          <Button variant="ghost" size="icon" onClick={onClose}><X className="w-4 h-4" /></Button>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          {lines.length === 0 ? (
            <p className="text-center text-slate-400 py-8">All items have already been received.</p>
          ) : (
            <>
              {lines.map(l => (
                <div key={l.line_id} className="border border-slate-100 rounded-lg p-4 space-y-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <p className="font-semibold text-slate-900">{l.product_name}</p>
                      <p className="text-xs text-slate-400">{l.sku} · {l.unit}</p>
                    </div>
                    <p className="text-xs text-slate-500">
                      {l.already}/{l.ordered} already received
                    </p>
                  </div>
                  {/* Source */}
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Received From *</label>
                    <div className="flex gap-1 mb-2">
                      {(['supplier', 'location'] as const).map(t => (
                        <button
                          key={t} type="button"
                          onClick={() => update(l.line_id, 'source_type', t)}
                          className={`flex-1 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                            l.source_type === t
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-400'
                          }`}
                        >
                          {t === 'supplier' ? 'Vendor' : 'Another Location'}
                        </button>
                      ))}
                    </div>
                    {l.source_type === 'supplier' ? (
                      <select
                        className="w-full border border-slate-200 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                        value={supplierId}
                        onChange={e => setSupplierId(e.target.value)}
                      >
                        <option value="">— Select vendor —</option>
                        {suppliers.map(s => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    ) : (
                      <select
                        className="w-full border border-slate-200 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        value={l.from_location_id}
                        onChange={e => update(l.line_id, 'from_location_id', e.target.value)}
                      >
                        <option value="">— Select source location —</option>
                        {locations
                          .filter(loc => loc.id !== l.to_location_id)
                          .map(loc => <option key={loc.id} value={loc.id}>{loc.name}</option>)}
                      </select>
                    )}
                  </div>

                  {/* Cross-PO note — when this supplier has other open POs for this item */}
                  {l.source_type === 'supplier' && (altByProduct[l.product_id]?.length ?? 0) > 0 && (
                    <p className="text-[11px] text-indigo-600 bg-indigo-50 border border-indigo-100 rounded-md px-2.5 py-1.5">
                      This vendor has {poCount(l)} open orders for this item. The quantity fills the
                      earliest order first, then spills into the next.
                    </p>
                  )}

                  {/* Condition */}
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Item Condition</label>
                    <div className="flex gap-1">
                      {(['good', 'damaged', 'missing'] as const).map(c => (
                        <button
                          key={c} type="button"
                          onClick={() => update(l.line_id, 'condition', c)}
                          className={`flex-1 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                            l.condition === c
                              ? c === 'good'    ? 'bg-green-600  text-white border-green-600'
                              : c === 'damaged' ? 'bg-amber-500  text-white border-amber-500'
                              :                   'bg-red-600    text-white border-red-600'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'
                          }`}
                        >
                          {c === 'good' ? '✓ Good' : c === 'damaged' ? '⚠ Damaged' : '✕ Not Received'}
                        </button>
                      ))}
                    </div>
                    {(l.condition === 'damaged' || l.condition === 'missing') && (
                      <Input
                        value={l.condition_notes}
                        onChange={e => update(l.line_id, 'condition_notes', e.target.value)}
                        placeholder={l.condition === 'damaged' ? 'Describe the damage…' : 'Reason not received…'}
                        className="mt-2 h-8 text-sm"
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">
                        Qty to Receive <span className="text-slate-400">(max {lineMax(l)}{poCount(l) > 1 ? ` across ${poCount(l)} POs` : ''}{tolerancePct > 0 ? ` · incl. ${tolerancePct}% over` : ''})</span>
                      </label>
                      <Input
                        type="text"
                        inputMode="numeric"
                        value={l.qty === 0 ? '' : String(l.qty)}
                        placeholder="0"
                        disabled={l.condition === 'missing'}
                        onChange={e => {
                          const max    = lineMax(l)
                          const digits = e.target.value.replace(/\D/g, '')
                          const typed  = digits === '' ? 0 : parseInt(digits, 10)
                          if (typed > max) {
                            setCapWarning({ name: l.product_name, requested: typed, max })
                          }
                          update(l.line_id, 'qty', Math.min(typed, max))
                        }}
                        className="h-8 text-sm disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Batch #</label>
                      <Input
                        value={l.batch_no}
                        onChange={e => update(l.line_id, 'batch_no', e.target.value)}
                        placeholder="Optional"
                        className="h-8 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Expiry Date</label>
                      <Input
                        type="date"
                        value={l.expiration_date}
                        onChange={e => update(l.line_id, 'expiration_date', e.target.value)}
                        className="h-8 text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Receive Into Location *</label>
                    <select
                      className="w-full border border-slate-200 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      value={l.to_location_id}
                      onChange={e => update(l.line_id, 'to_location_id', e.target.value)}
                    >
                      <option value="">— Select location —</option>
                      {locations
                        .filter(loc => loc.id !== l.from_location_id)
                        .map(loc => <option key={loc.id} value={loc.id}>{loc.name}</option>)}
                    </select>
                  </div>
                </div>
              ))}

              {error && <p className="text-red-500 text-xs">{error}</p>}
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={onClose}>Cancel</Button>
                <Button onClick={handleReceive} disabled={saving} className="gap-2">
                  <CheckCircle2 className="w-4 h-4" />
                  {saving ? 'Receiving…' : 'Confirm Receipt'}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Over-cap warning popup */}
      {capWarning && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/40">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-5">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle className="w-5 h-5 text-amber-500" />
              <h3 className="text-sm font-semibold text-slate-900">Exceeds order quantity</h3>
            </div>
            <p className="text-sm text-slate-600 mb-1">
              <span className="font-semibold">{capWarning.name}</span>
            </p>
            <p className="text-sm text-slate-600 mb-3">
              You entered <span className="font-semibold text-red-600">{capWarning.requested}</span>, but only{' '}
              <span className="font-semibold text-slate-900">{capWarning.max}</span> can be received across this vendor&apos;s open orders for this item
              {tolerancePct > 0 ? ` (including the ${tolerancePct}% over-receipt allowance)` : ''}. It was capped at {capWarning.max}.
            </p>
            <p className="text-xs text-slate-400 mb-4">
              To accept more: raise this vendor&apos;s over-receipt tolerance in Setup → Vendors, or add another PO for the shortfall.
            </p>
            <button
              onClick={() => setCapWarning(null)}
              className="w-full px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 transition-colors">
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Quick Create Product Modal ───────────────────────────────────────────────
function QuickCreateProductModal({
  categories,
  onClose,
  onCreated,
}: {
  categories: { id: string; name: string }[]
  onClose: () => void
  onCreated: (product: any) => void
}) {
  const [name, setName]         = useState('')
  const [sku, setSku]           = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [uom, setUom]           = useState('pc')
  const [costMethod, setCostMethod] = useState('average')
  const [reorderPt, setReorderPt]   = useState('')
  const [barcode, setBarcode]   = useState('')
  const [saving, setSaving]     = useState(false)
  const [error, setError]       = useState('')

  async function handleSave() {
    if (!name.trim()) { setError('Item name is required'); return }
    setSaving(true); setError('')
    const res = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name.trim(),
        sku: sku.trim() || undefined,
        barcode: barcode.trim() || undefined,
        category_id: categoryId || undefined,
        unit_of_measure: uom,
        cost_method: costMethod,
        reorder_point: reorderPt ? parseInt(reorderPt) : 0,
      }),
    })
    const json = await res.json()
    setSaving(false)
    if (!res.ok) { setError(json.error ?? 'Failed to create item'); return }
    onCreated(json.data)
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <Card className="w-full max-w-lg" onClick={e => e.stopPropagation()}>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <PackagePlus className="w-4 h-4 text-indigo-600" />
            Quick-create item
          </CardTitle>
          <Button variant="ghost" size="icon" onClick={onClose}><X className="w-4 h-4" /></Button>
        </CardHeader>
        <CardContent className="space-y-3 pt-2">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Item Name *</label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Portland Cement 50kg" autoFocus />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">SKU</label>
              <Input value={sku} onChange={e => setSku(e.target.value)} placeholder="Auto-generated if blank" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Barcode</label>
              <Input value={barcode} onChange={e => setBarcode(e.target.value)} placeholder="Optional" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Category</label>
              <select
                value={categoryId}
                onChange={e => setCategoryId(e.target.value)}
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              >
                <option value="">— None —</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Unit of Measure</label>
              <select
                value={uom}
                onChange={e => setUom(e.target.value)}
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              >
                {['pc', 'kg', 'g', 'lb', 'oz', 'liter', 'ml', 'gal', 'meter', 'ft', 'box', 'bag', 'roll', 'sheet', 'pair', 'set', 'unit'].map(u => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Cost Method</label>
              <select
                value={costMethod}
                onChange={e => setCostMethod(e.target.value)}
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              >
                <option value="average">Weighted Average</option>
                <option value="fifo">FIFO</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Reorder Point</label>
              <Input type="number" min={0} value={reorderPt} onChange={e => setReorderPt(e.target.value)} placeholder="0" />
            </div>
          </div>

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving} className="gap-1.5">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              Create Item
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

// ── Order Lines Card ──────────────────────────────────────────────────────────
function OrderLinesCard({ po, products, categories, poId, onUpdated, onProductCreated }: {
  po: PurchaseOrder; products: any[]; categories: { id: string; name: string }[];
  poId: string; onUpdated: () => void; onProductCreated: (product: any) => void
}) {
  const { money } = useMoney()
  const canEdit = po.status !== 'received' && po.status !== 'cancelled'
  const isDraft = po.status === 'draft'

  const [newProductId, setNewProductId]       = useState('')
  const [newQty,       setNewQty]             = useState('')
  const [newCost,      setNewCost]            = useState('')
  const [adding,       setAdding]             = useState(false)
  const [addErr,       setAddErr]             = useState('')
  const [removingId,   setRemovingId]         = useState<string | null>(null)
  const [showQuickCreate, setShowQuickCreate] = useState(false)

  const total = (po.lines ?? []).reduce((s, l) => s + l.quantity_ordered * l.unit_cost, 0)

  const selectedProduct = products.find(p => p.id === newProductId)

  async function addLine() {
    if (!newProductId) { setAddErr('Select a product'); return }
    const qty = parseInt(newQty)
    if (!qty || qty < 1) { setAddErr('Quantity must be ≥ 1'); return }
    setAdding(true); setAddErr('')
    const res = await fetch(`/api/purchase-orders/${poId}/lines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: newProductId, quantity_ordered: qty, unit_cost: parseFloat(newCost) || 0 }),
    })
    const json = await res.json()
    setAdding(false)
    if (!res.ok) { setAddErr(json.error ?? 'Failed to add item'); return }
    setNewProductId(''); setNewQty(''); setNewCost('')
    onUpdated()
  }

  async function removeLine(lineId: string) {
    if (!confirm('Remove this item from the PO?')) return
    setRemovingId(lineId)
    await fetch(`/api/purchase-orders/${poId}/lines?line_id=${lineId}`, { method: 'DELETE' })
    setRemovingId(null)
    onUpdated()
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Order Lines</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-100">
              <tr>
                <th className="text-left px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Item</th>
                <th className="text-right px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Qty Ordered</th>
                <th className="text-right px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Received</th>
                <th className="text-right px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Outstanding</th>
                <th className="text-right px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Negotiated Price</th>
                <th className="text-right px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Line Total</th>
                {isDraft && <th className="px-3 py-3" />}
              </tr>
            </thead>
            <tbody>
              {(po.lines ?? []).map(l => {
                const outstanding = l.quantity_ordered - l.quantity_received
                return (
                  <tr key={l.id} className="border-b border-slate-50 hover:bg-slate-50/50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{l.product?.name}</p>
                      <p className="text-xs text-slate-400">{l.product?.sku}</p>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{l.quantity_ordered}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-green-600 font-medium">{l.quantity_received}</td>
                    <td className={`px-4 py-3 text-right tabular-nums font-semibold ${outstanding > 0 ? 'text-orange-600' : 'text-slate-400'}`}>
                      {outstanding}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{money(l.unit_cost)}</td>
                    <td className="px-4 py-3 text-right tabular-nums font-semibold">{money(l.quantity_ordered * l.unit_cost)}</td>
                    {isDraft && (
                      <td className="px-3 py-3">
                        {l.quantity_received === 0 && (
                          <button
                            onClick={() => removeLine(l.id)}
                            disabled={removingId === l.id}
                            className="text-slate-300 hover:text-red-500 transition-colors disabled:opacity-40"
                            title="Remove line"
                          >
                            {removingId === l.id
                              ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              : <Trash2 className="w-3.5 h-3.5" />}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                )
              })}

              {/* Add Item row */}
              {canEdit && (
                <tr className="border-t border-dashed border-slate-200 bg-slate-50/60">
                  <td className="px-3 py-2">
                    <div className="flex gap-1.5">
                      <select
                        value={newProductId}
                        onChange={e => {
                          const p = products.find(x => x.id === e.target.value)
                          setNewProductId(e.target.value)
                          if (p) setNewCost(String(p.unit_cost ?? ''))
                          setAddErr('')
                        }}
                        className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                      >
                        <option value="">— Select item —</option>
                        {(() => {
                          const grouped = new Map<string, any[]>()
                          const uncategorized: any[] = []
                          for (const p of products) {
                            const catName = p.category?.name
                            if (catName) {
                              if (!grouped.has(catName)) grouped.set(catName, [])
                              grouped.get(catName)!.push(p)
                            } else {
                              uncategorized.push(p)
                            }
                          }
                          const groups = [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]))
                          return (
                            <>
                              {groups.map(([cat, items]) => (
                                <optgroup key={cat} label={cat}>
                                  {items.map(p => (
                                    <option key={p.id} value={p.id}>{p.name} {p.sku ? `(${p.sku})` : ''}</option>
                                  ))}
                                </optgroup>
                              ))}
                              {uncategorized.length > 0 && (
                                <optgroup label="Uncategorized">
                                  {uncategorized.map(p => (
                                    <option key={p.id} value={p.id}>{p.name} {p.sku ? `(${p.sku})` : ''}</option>
                                  ))}
                                </optgroup>
                              )}
                            </>
                          )
                        })()}
                      </select>
                      <button
                        type="button"
                        onClick={() => setShowQuickCreate(true)}
                        className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-indigo-600 border border-indigo-200 rounded-lg hover:bg-indigo-50 transition-colors whitespace-nowrap"
                        title="Create a new item"
                      >
                        <PackagePlus className="w-3.5 h-3.5" /> New
                      </button>
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <Input
                      type="number" min={1} placeholder="Qty"
                      value={newQty}
                      onChange={e => { setNewQty(e.target.value); setAddErr('') }}
                      className="h-8 text-sm text-right w-24 ml-auto"
                    />
                  </td>
                  <td className="px-2 py-2 text-right text-xs text-slate-400">—</td>
                  <td className="px-2 py-2 text-right text-xs text-slate-400">—</td>
                  <td className="px-2 py-2">
                    <Input
                      type="number" min={0} step="0.01" placeholder="0.00"
                      value={newCost}
                      onChange={e => { setNewCost(e.target.value); setAddErr('') }}
                      className="h-8 text-sm text-right w-28 ml-auto"
                    />
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-sm text-slate-500">
                    {newQty && newCost ? money(parseFloat(newQty) * parseFloat(newCost)) : '—'}
                  </td>
                  <td className="px-3 py-2">
                    <Button size="sm" onClick={addLine} disabled={adding} className="gap-1 h-8 px-2.5">
                      {adding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                      Add
                    </Button>
                  </td>
                </tr>
              )}

              <tr className="border-t-2 border-slate-200 bg-slate-50">
                <td colSpan={isDraft ? 5 : 5} className="px-4 py-3 text-right font-bold text-slate-700">Total</td>
                <td className="px-4 py-3 text-right font-bold text-slate-900">{money(total)}</td>
                {isDraft && <td />}
              </tr>
            </tbody>
          </table>
        </div>
        {addErr && <p className="text-red-500 text-xs px-4 pb-3">{addErr}</p>}
      </CardContent>

      {showQuickCreate && (
        <QuickCreateProductModal
          categories={categories}
          onClose={() => setShowQuickCreate(false)}
          onCreated={(product) => {
            setShowQuickCreate(false)
            onProductCreated(product)
            setNewProductId(product.id)
            setAddErr('')
          }}
        />
      )}
    </Card>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────
// ── Three-way match ─────────────────────────────────────────────────────────
function ThreeWayMatch({ po, onUpdated }: { po: any; onUpdated: () => void }) {
  const { money } = useMoney()
  const lines      = (po.lines ?? []) as any[]
  const poValue    = lines.reduce((s: number, l: any) => s + l.quantity_ordered  * l.unit_cost, 0)
  const grnValue   = lines.reduce((s: number, l: any) => s + l.quantity_received * l.unit_cost, 0)
  const invoiceAmt = po.supplier_invoice_amount ?? null
  // How it was paid: a vendor invoice, or reimbursement / card / cash / other
  // when no invoice will ever come (lib/settlement).
  const savedMethod = settlementMethodOf(po)
  const isInvoice   = invoiceAmt === null || savedMethod === 'invoice'

  const [editing,     setEditing]     = useState(false)
  const [method,      setMethod]      = useState<SettlementMethod>(savedMethod)
  const [invNo,       setInvNo]       = useState(po.supplier_invoice_no     ?? '')
  const [invDate,     setInvDate]     = useState(po.supplier_invoice_date   ?? '')
  const [invAmt,      setInvAmt]      = useState(String(po.supplier_invoice_amount ?? ''))
  const [settledTo,   setSettledTo]   = useState(po.settled_to ?? '')
  const [saving,      setSaving]      = useState(false)
  const [saveErr,     setSaveErr]     = useState('')
  const fields = SETTLEMENT_FIELDS[method]

  const variance  = invoiceAmt !== null ? invoiceAmt - grnValue : null
  const matched   = variance !== null && Math.abs(variance) <= 0.01
  const overInv   = variance !== null && variance > 0.01
  const underInv  = variance !== null && variance < -0.01
  const noInvoice = grnValue > 0 && invoiceAmt === null
  const pending   = grnValue === 0

  const matchColor = matched   ? 'bg-green-50  border-green-200  text-green-700'
                   : overInv   ? 'bg-red-50    border-red-200    text-red-700'
                   : underInv  ? 'bg-amber-50  border-amber-200  text-amber-700'
                   : noInvoice ? 'bg-blue-50   border-blue-200   text-blue-700'
                   :             'bg-slate-50  border-slate-200  text-slate-500'

  const matchLabel = matched   ? (isInvoice ? '✓ Matched' : `✓ ${SETTLEMENT_LABEL[savedMethod]}`)
                   : overInv   ? (isInvoice ? '⚠ Over-invoiced' : '⚠ Paid more than received')
                   : underInv  ? (isInvoice ? '⚠ Under-invoiced' : '⚠ Paid less than received')
                   : noInvoice ? 'Awaiting invoice'
                   :             'Awaiting GRN'

  const save = async () => {
    const refused = settlementRefusal({ method, reference: invNo, date: invDate, amount: invAmt, settledTo })
    if (refused) { setSaveErr(refused); return }
    setSaving(true); setSaveErr('')
    const res  = await fetch(`/api/accounting/match/${po.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method, invoice_no: invNo.trim(), invoice_date: invDate, invoice_amount: Number(invAmt),
        settled_to: settledTo.trim() || null,
      }),
    })
    const json = await res.json()
    setSaving(false)
    if (!res.ok) { setSaveErr(json.error ?? 'Failed'); return }
    setEditing(false); onUpdated()
  }

  const clear = async () => {
    await fetch(`/api/accounting/match/${po.id}`, { method: 'DELETE' })
    setInvNo(''); setInvDate(''); setInvAmt(''); setSettledTo(''); setMethod('invoice'); onUpdated()
  }

  // Paying without an invoice usually happens once the goods are in, for what
  // arrived: start the amount at the received value.
  const pickMethod = (m: SettlementMethod) => {
    setMethod(m); setSaveErr('')
    if (m !== 'invoice' && !invAmt && grnValue > 0) setInvAmt(String(Math.round(grnValue * 100) / 100))
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <Scale className="w-4 h-4 text-indigo-500" />
            Three-Way Match
          </CardTitle>
          <span className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${matchColor}`}>{matchLabel}</span>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Comparison row */}
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: 'PO Amount',       value: poValue,    note: `${lines.reduce((s: number, l: any) => s + l.quantity_ordered, 0)} units ordered`,   color: 'text-slate-900' },
            { label: 'GRN Received',    value: grnValue,   note: `${lines.reduce((s: number, l: any) => s + l.quantity_received, 0)} units received`,  color: 'text-green-700' },
            { label: isInvoice ? 'Vendor Invoice' : 'Paid', value: invoiceAmt, note: invoiceAmt !== null ? (isInvoice ? po.supplier_invoice_no : describeSettlement(po)) : 'Not recorded yet', color: invoiceAmt !== null ? (matched ? 'text-green-700' : overInv ? 'text-red-600' : 'text-amber-600') : 'text-slate-400' },
          ].map(col => (
            <div key={col.label} className="bg-slate-50 rounded-xl p-3 text-center">
              <p className="text-xs text-slate-500 mb-1">{col.label}</p>
              <p className={`text-lg font-bold ${col.color}`}>
                {col.value !== null ? money(col.value) : '—'}
              </p>
              <p className="text-xs text-slate-400 mt-0.5">{col.note}</p>
            </div>
          ))}
        </div>

        {/* Variance */}
        {variance !== null && (
          <div className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border ${matchColor}`}>
            {matched
              ? <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              : <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            }
            {isInvoice
              ? (matched
                  ? 'Invoice matches goods received — cleared for payment.'
                  : `Variance: ${money(Math.abs(variance))} ${overInv ? '(invoice exceeds GRN — query with vendor before paying)' : '(invoice below GRN — partial invoice or credit note expected)'}`)
              : (matched
                  ? `Settled without a vendor invoice — ${describeSettlement(po)}. No bill to pay the vendor.`
                  : `Paid ${money(Math.abs(variance))} ${overInv ? 'more' : 'less'} than the goods received — booked as a price variance.`)
            }
          </div>
        )}

        {/* Invoice recording */}
        {editing ? (
          <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50">
            <div>
              <p className="text-xs font-semibold text-slate-700 mb-2">How was this paid?</p>
              <div className="flex flex-wrap gap-1.5">
                {SETTLEMENT_METHODS.map(m => (
                  <button key={m} type="button" onClick={() => pickMethod(m)}
                    className={`text-xs px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                      method === m ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'}`}>
                    {SETTLEMENT_LABEL[m]}
                  </button>
                ))}
              </div>
              {method !== 'invoice' && (
                <p className="text-xs text-slate-500 mt-2">
                  No vendor invoice will come for this order. It leaves &quot;Received, not invoiced&quot; and
                  {method === 'reimbursement' ? ' is booked as owed to the person who paid (Reimbursements Payable).'
                    : method === 'company_card' ? ' is booked to Company Card Payable, cleared when the card bill is paid.'
                    : method === 'cash' ? ' is booked as paid from Cash.'
                    : ' is booked to Other Payments for your accountant to reclassify.'}
                </p>
              )}
            </div>
            {fields.settledTo && (
              <div>
                <label className="text-xs font-medium text-slate-500 block mb-1">{fields.settledTo}</label>
                <Input value={settledTo} onChange={e => setSettledTo(e.target.value)} autoFocus
                  placeholder={method === 'reimbursement' ? 'Who paid — e.g. Maria Santos' : method === 'company_card' ? 'e.g. Visa •••• 4421' : 'e.g. Bank transfer from the owner'} />
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-medium text-slate-500 block mb-1">{fields.reference}</label>
                <Input value={invNo} onChange={e => setInvNo(e.target.value)} placeholder={method === 'invoice' ? 'INV-2026-001' : 'Receipt no.'} autoFocus={!fields.settledTo} />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-500 block mb-1">{fields.date}</label>
                <Input type="date" value={invDate} onChange={e => setInvDate(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-500 block mb-1">{fields.amount}</label>
                <Input type="number" min="0" step="0.01" value={invAmt} onChange={e => setInvAmt(e.target.value)} placeholder="0.00" />
              </div>
            </div>
            {saveErr && <p className="text-xs text-red-600">{saveErr}</p>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
              <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                {method === 'invoice' ? 'Save Invoice' : 'Save Payment'}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setEditing(true)}>
              <FileText className="w-3.5 h-3.5" />
              {invoiceAmt !== null ? (isInvoice ? 'Edit Invoice' : 'Edit Payment') : 'Record Invoice or Payment'}
            </Button>
            {invoiceAmt !== null && (
              <Button variant="outline" size="sm" className="gap-1.5 text-red-600 hover:text-red-700" onClick={clear}>
                <X className="w-3.5 h-3.5" /> Clear
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export default function PODetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { money } = useMoney()
  const { id } = use(params)
  const [showGRN, setShowGRN]       = useState(false)
  const [grnSuccess, setGrnSuccess] = useState('')
  // Starter has no approval workflow: a draft PO is sent straight to the vendor.
  const approvalsEnabled = usePlan().has('approvals')

  const { data: poData, loading, error, refetch } = useApi<{ data: PurchaseOrder }>(`/api/purchase-orders/${id}`)
  const { data: locData }      = useApi<{ data: Location[] }>('/api/locations')
  const { data: prodData, refetch: refetchProducts } = useApi<{ data: any[] }>('/api/products')
  const { data: supplierData } = useApi<{ data: any[] }>('/api/suppliers')
  const { data: catData }      = useApi<{ data: any[] }>('/api/categories?type=inventory')

  const po         = poData?.data
  const locations  = locData?.data ?? []
  const products   = prodData?.data ?? []
  const suppliers  = supplierData?.data ?? []
  const categories = catData?.data ?? []

  const [statusError, setStatusError] = useState('')
  const [statusMsg,   setStatusMsg]   = useState('')
  const [statusBusy,  setStatusBusy]  = useState(false)

  async function markStatus(status: string, note?: string) {
    setStatusError(''); setStatusMsg(''); setStatusBusy(true)
    try {
      const res = await fetch(`/api/purchase-orders/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(note ? { status, note } : { status }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStatusError(j.error ?? 'Could not update the purchase order')
        return
      }
      if (j.message) setStatusMsg(j.message)
      refetch()
    } finally {
      setStatusBusy(false)
    }
  }

  if (loading) return (
    <div>
      <Topbar title="Purchase Order" />
      <div className="p-6"><div className="h-64 bg-slate-100 rounded-xl animate-pulse" /></div>
    </div>
  )


  if (error || !po) return (
    <div>
      <Topbar title="Purchase Order" />
      <div className="p-6 text-red-500">{error ?? 'Not found'}</div>
    </div>
  )

  const cfg = STATUS_CFG[po.status]
  const total = (po.lines ?? []).reduce((s, l) => s + l.quantity_ordered * l.unit_cost, 0)
  const canReceive = po.status === 'sent' || po.status === 'partial'
  const canCancel  = po.status !== 'received' && po.status !== 'cancelled'

  return (
    <div>
      <Topbar title={po.po_number} />
      <div className="p-6 space-y-5 max-w-4xl">

        {/* Back */}
        <Link href="/purchase-orders" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-indigo-600">
          <ArrowLeft className="w-4 h-4" /> All Purchase Orders
        </Link>

        {/* Header */}
        <Card>
          <CardContent className="p-5">
            <div className="flex items-start justify-between flex-wrap gap-4">
              <div>
                <h1 className="text-xl font-bold text-slate-900">{po.po_number}</h1>
                <div className="flex items-center gap-3 mt-1 flex-wrap">
                  <Badge variant={cfg?.variant ?? 'secondary'}>{cfg?.label}</Badge>
                  {po.supplier && (
                    <span className="text-sm text-slate-500">{po.supplier.name} · {po.supplier.lead_time_days}d lead time</span>
                  )}
                  {po.expected_date && (
                    <span className="text-sm text-slate-500">Expected: {formatDate(po.expected_date)}</span>
                  )}
                </div>
                {po.notes && <p className="text-sm text-slate-500 mt-2">{po.notes}</p>}
              </div>
              <div className="flex gap-2 flex-wrap">
                <a href={`/api/purchase-orders/${id}/pdf`} download={`${po.po_number}.pdf`}>
                  <Button variant="outline" size="sm" className="gap-1">
                    <Download className="w-3.5 h-3.5" /> Download PDF
                  </Button>
                </a>
                {po.status === 'draft' && approvalsEnabled && (
                  <Button size="sm" onClick={() => markStatus('pending_approval')} disabled={statusBusy} className="gap-1">
                    <Send className="w-3.5 h-3.5" /> Submit for Approval
                  </Button>
                )}
                {po.status === 'draft' && !approvalsEnabled && (
                  <Button size="sm" onClick={() => markStatus('sent')} disabled={statusBusy} className="gap-1">
                    <Send className="w-3.5 h-3.5" /> Send to Vendor
                  </Button>
                )}
                {po.status === 'pending_approval' && (po as any).my_action && (
                  <>
                    <Button size="sm" onClick={() => markStatus('approved')} disabled={statusBusy} className="gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> {approveLabel((po as any).my_action)}
                    </Button>
                    <Button variant="outline" size="sm" disabled={statusBusy} className="gap-1 text-red-600 hover:text-red-700"
                      onClick={() => {
                        const reason = window.prompt('Reason for rejecting (sent to the submitter):')
                        if (reason !== null) markStatus('draft', reason.trim() || undefined)
                      }}>
                      <X className="w-3.5 h-3.5" /> Reject
                    </Button>
                  </>
                )}
                {po.status === 'pending_approval' && (po as any).can_withdraw && (
                  <Button variant="outline" size="sm" onClick={() => markStatus('draft')} disabled={statusBusy} className="gap-1">
                    <X className="w-3.5 h-3.5" /> Withdraw
                  </Button>
                )}
                {po.status === 'approved' && (
                  <Button size="sm" onClick={() => markStatus('sent')} disabled={statusBusy} className="gap-1">
                    <Send className="w-3.5 h-3.5" /> Send to Vendor
                  </Button>
                )}
                {canReceive && (
                  <Button size="sm" onClick={() => setShowGRN(true)} className="gap-1">
                    <Truck className="w-3.5 h-3.5" /> Receive Goods
                  </Button>
                )}
                {canCancel && (
                  <Button variant="outline" size="sm" onClick={() => markStatus('cancelled')} disabled={statusBusy} className="gap-1 text-red-600 hover:text-red-700">
                    <X className="w-3.5 h-3.5" /> Cancel
                  </Button>
                )}
              </div>
            </div>

            {statusError && (
              <div className="mt-4 flex items-start gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" /> {statusError}
              </div>
            )}
            {statusMsg && !statusError && (
              <div className="mt-4 flex items-start gap-2 bg-green-50 border border-green-200 rounded-lg px-4 py-3 text-sm text-green-800">
                <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" /> {statusMsg}
              </div>
            )}
            {po.status === 'pending_approval' && !statusError && (
              <div className="mt-4 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-700">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                Awaiting approval — total {money(total)}. It goes through the submitter&apos;s reporting
                line until someone whose PO limit covers the amount approves it.
              </div>
            )}
            {!!(po as any).approval_trail?.length && (
              <div className="mt-4">
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Approval trail</p>
                <ApprovalTrail steps={(po as any).approval_trail} />
              </div>
            )}
          </CardContent>
        </Card>

        {/* What was requested, when this PO came from a requisition */}
        <RequestedVsOrdered po={po} />

        {/* Three-way match */}
        <ThreeWayMatch po={po} onUpdated={refetch} />

        {/* Lines */}
        <OrderLinesCard po={po} products={products} categories={categories} poId={id} onUpdated={refetch} onProductCreated={() => refetchProducts()} />
      </div>

      {grnSuccess && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-green-600 text-white text-sm font-medium px-5 py-3 rounded-xl shadow-lg flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {grnSuccess}
        </div>
      )}

      {showGRN && (
        <GRNDialog
          po={po}
          locations={locations}
          suppliers={suppliers}
          onClose={() => setShowGRN(false)}
          onReceived={(msg) => {
            setShowGRN(false)
            refetch()
            if (msg) { setGrnSuccess(msg); setTimeout(() => setGrnSuccess(''), 4000) }
          }}
        />
      )}
    </div>
  )
}
