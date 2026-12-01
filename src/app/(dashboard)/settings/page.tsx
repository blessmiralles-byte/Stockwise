'use client'

import { useState, useEffect, useRef, useMemo, Fragment } from 'react'
import { Topbar } from '@/components/layout/topbar'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { useApi } from '@/lib/use-api'
import { usePlan } from '@/lib/use-plan'
import { CURRENCIES, formatMoney, currencySymbol } from '@/lib/currency'
import { deviceTimeZone, todayInZone } from '@/lib/dates'
import { UpgradePrompt, PlanBadge } from '@/components/billing/upgrade-prompt'
import { Settings, Bell, Shield, Key, Send, CheckCircle2, AlertCircle, Loader2,
  ToggleLeft, ToggleRight, Briefcase, CalendarRange, Plus, X, Lock, Unlock, Download,
  UserPlus, Building2, CreditCard, Zap, ExternalLink, Star, Trash2 } from 'lucide-react'
import { PLAN_CONFIG, PAID_PLANS, FREE_TOOL_LIMIT, isPaidPlan, isPricingRegion, monthlyPrice, annualPrice, type PlanKey, type PricingRegion } from '@/lib/plan-config'
import { isToolsPlan } from '@/lib/entitlements'
import { createClient } from '@/lib/supabase/client'
import { ApiKeysSection } from '@/components/settings/api-keys-section'
import type { SubscriptionState } from '@/lib/subscription-state'

// ── Types ─────────────────────────────────────────────────────────────────────
type Role = 'owner' | 'procurement' | 'operations' | 'receiver' | 'finance' | 'viewer'
           | 'admin' | 'manager'  // legacy aliases

type UserProfile = {
  id: string; full_name: string; email: string; role: Role
  is_active: boolean; created_at: string
  job_title?: string | null
  invite_pending?: boolean
  reports_to?: string | null
  requisition_approval_limit?: number | null
  po_approval_limit?: number | null
}

// Compact money label for approval limits (e.g. 5000 → "$5,000", null → "—")
function limitLabel(n?: number | null): string {
  if (n == null) return '—'
  return '$' + Number(n).toLocaleString()
}

// SOD role definitions — shown in the legend and role selector
const ROLE_CFG: Record<string, { label: string; variant: any; description: string; sodNote?: string }> = {
  owner: {
    label: 'Owner',
    variant: 'default',
    description: 'Full access — manage users, assign roles, approve everything',
  },
  procurement: {
    label: 'Procurement',
    variant: 'secondary',
    description: 'Create & send purchase orders, manage vendors, view forecasting',
    sodNote: '⚠ Cannot receive goods (SOD)',
  },
  operations: {
    label: 'Operations',
    variant: 'secondary',
    description: 'Manage stock counts, approve adjustments, record transactions',
    sodNote: '⚠ Cannot create POs (SOD)',
  },
  receiver: {
    label: 'Receiver',
    variant: 'outline',
    description: 'Scan / input goods receipts (GRN), record deliveries',
    sodNote: '⚠ Cannot create POs or approve adjustments (SOD)',
  },
  finance: {
    label: 'Finance / AP',
    variant: 'outline',
    description: 'View valuation report, inventory ledger, PO matching — read-only',
  },
  viewer: {
    label: 'Viewer',
    variant: 'outline',
    description: 'Read-only access to all pages',
  },
  // Legacy aliases
  admin:   { label: 'Owner',      variant: 'default',   description: 'Full access (legacy: admin)' },
  manager: { label: 'Operations', variant: 'secondary', description: 'Operations access (legacy: manager)' },
}

const SOD_ROLES: Role[] = ['owner', 'procurement', 'operations', 'receiver', 'finance', 'viewer']

// ── Invite User form ──────────────────────────────────────────────────────────
function InviteUserForm({ onSuccess, members }: { onSuccess: () => void; members: UserProfile[] }) {
  const [open,      setOpen]      = useState(false)
  const [email,     setEmail]     = useState('')
  const [name,      setName]      = useState('')
  const [role,      setRole]      = useState<Role>('viewer')
  const [jobTitle,  setJobTitle]  = useState('')
  const [reportsTo, setReportsTo] = useState('')
  const [reqLimit,  setReqLimit]  = useState('')
  const approvalsOn = usePlan().has('approvals')
  const [poLimit,   setPoLimit]   = useState('')
  const [loading,   setLoading]   = useState(false)
  const [result,    setResult]    = useState<{ ok: boolean; msg: string } | null>(null)

  const send = async () => {
    if (!email.trim()) return
    setLoading(true); setResult(null)
    const res  = await fetch('/api/users/invite', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        email: email.trim(), role, full_name: name.trim() || undefined,
        job_title: jobTitle.trim() || undefined,
        reports_to: reportsTo || undefined,
        requisition_approval_limit: reqLimit === '' ? undefined : Number(reqLimit),
        po_approval_limit:          poLimit  === '' ? undefined : Number(poLimit),
      }),
    })
    const json = await res.json()
    setLoading(false)
    if (res.ok) {
      setResult({ ok: true, msg: json.message ?? `Invitation sent to ${email}` })
      setEmail(''); setName(''); setJobTitle(''); setRole('viewer'); setReportsTo(''); setReqLimit(''); setPoLimit('')
      onSuccess()
    } else {
      setResult({ ok: false, msg: json.error ?? 'Failed to send invite' })
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 px-3 py-2 rounded-lg border border-indigo-200 text-indigo-600 text-sm font-semibold hover:bg-indigo-50 transition-colors">
        <UserPlus className="w-4 h-4" />
        Invite Team Member
      </button>
    )
  }

  return (
    <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between mb-1">
        <p className="text-sm font-semibold text-slate-800 flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-indigo-600" />
          Invite Team Member
        </p>
        <button onClick={() => { setOpen(false); setResult(null) }}
          className="text-slate-400 hover:text-slate-600">
          <X className="w-4 h-4" />
        </button>
      </div>

      <p className="text-xs text-slate-500 bg-white border border-indigo-100 rounded-lg px-3 py-2 leading-relaxed">
        They&apos;ll get a branded email noting that you (the owner) invited them, with a list of
        everything their selected role can do on Stocked and a link to set up their account.
      </p>

      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <label className="text-xs font-medium text-slate-600 block mb-1">Email *</label>
          <input type="email" value={email} onChange={e => setEmail(e.target.value)}
            placeholder="colleague@company.com"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 block mb-1">Full Name (optional)</label>
          <input type="text" value={name} onChange={e => setName(e.target.value)}
            placeholder="Jane Smith"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 block mb-1">Role</label>
          <select value={role} onChange={e => setRole(e.target.value as Role)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
            {SOD_ROLES.map(r => (
              <option key={r} value={r}>{ROLE_CFG[r]?.label ?? r}</option>
            ))}
          </select>
        </div>
        <div className="col-span-2">
          <label className="text-xs font-medium text-slate-600 block mb-1">Job title (optional)</label>
          <input type="text" value={jobTitle} onChange={e => setJobTitle(e.target.value)} maxLength={80}
            placeholder="e.g. Buyer, Purchasing Officer, Site Supervisor"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div className="col-span-2">
          <label className="text-xs font-medium text-slate-600 block mb-1">Reports to</label>
          <select value={reportsTo} onChange={e => setReportsTo(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
            <option value="">— No manager —</option>
            {members.filter(m => m.is_active !== false).map(m => (
              <option key={m.id} value={m.id}>{m.full_name || m.email}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 block mb-1">Requisition limit ($)</label>
          <input type="number" min="0" value={reqLimit} onChange={e => setReqLimit(e.target.value)}
            placeholder="e.g. 5000"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 block mb-1">PO limit ($)</label>
          <input type="number" min="0" value={poLimit} onChange={e => setPoLimit(e.target.value)}
            placeholder="e.g. 10000"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
      </div>
      {!approvalsOn && <UpgradePrompt feature="approvals" compact />}
      <p className="text-xs text-slate-400">
        Requisitions and purchase orders go to the submitter&apos;s manager first, then up the reporting
        line until someone&apos;s limit covers the amount. Leave a limit blank for no approval authority
        (the owner always has unlimited authority). Job title is shown in the approval trail; access
        is set by role.
      </p>

      {result && (
        <div className={`flex items-center gap-2 text-xs px-3 py-2 rounded-lg border ${
          result.ok
            ? 'bg-green-50 text-green-700 border-green-100'
            : 'bg-red-50 text-red-700 border-red-100'
        }`}>
          {result.ok
            ? <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
            : <AlertCircle   className="w-3.5 h-3.5 flex-shrink-0" />
          }
          {result.msg}
        </div>
      )}

      <div className="flex justify-end">
        <button onClick={send} disabled={loading || !email.trim()}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 transition-colors">
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          Send Invite
        </button>
      </div>
    </div>
  )
}

// ── Per-member approvals editor (reporting line + limits) ──────────────────────
function ApprovalsEditorRow({ user, members, onSaved, onCancel }: {
  user: UserProfile
  members: UserProfile[]
  onSaved: () => void
  onCancel: () => void
}) {
  const [fullName,  setFullName]  = useState(user.full_name ?? '')
  const [jobTitle,  setJobTitle]  = useState(user.job_title ?? '')
  const [reportsTo, setReportsTo] = useState(user.reports_to ?? '')
  const [reqLimit,  setReqLimit]  = useState(user.requisition_approval_limit != null ? String(user.requisition_approval_limit) : '')
  const [poLimit,   setPoLimit]   = useState(user.po_approval_limit != null ? String(user.po_approval_limit) : '')
  const [saving,    setSaving]    = useState(false)
  const approvalsOn = usePlan().has('approvals')

  const save = async () => {
    setSaving(true)
    await fetch(`/api/users/${user.id}`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name:                  fullName.trim() || null,
        job_title:                  jobTitle.trim() || null,
        reports_to:                 reportsTo || null,
        requisition_approval_limit: reqLimit === '' ? null : Number(reqLimit),
        po_approval_limit:          poLimit  === '' ? null : Number(poLimit),
      }),
    })
    setSaving(false)
    onSaved()
  }

  return (
    <tr className="bg-indigo-50/40 border-b border-slate-100">
      <td colSpan={5} className="px-4 py-4">
        {!approvalsOn && <div className="mb-3 max-w-2xl"><UpgradePrompt feature="approvals" compact /></div>}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-3xl">
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">Full name</label>
            <input type="text" value={fullName} onChange={e => setFullName(e.target.value)} maxLength={100}
              placeholder="Jane Smith"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">Job title</label>
            <input type="text" value={jobTitle} onChange={e => setJobTitle(e.target.value)} maxLength={80}
            placeholder="e.g. Buyer"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">Reports to</label>
            <select value={reportsTo} onChange={e => setReportsTo(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
              <option value="">— No manager —</option>
              {members.map(m => <option key={m.id} value={m.id}>{m.full_name || m.email}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">Requisition limit ($)</label>
            <input type="number" min="0" value={reqLimit} onChange={e => setReqLimit(e.target.value)} placeholder="No authority"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">PO limit ($)</label>
            <input type="number" min="0" value={poLimit} onChange={e => setPoLimit(e.target.value)} placeholder="No authority"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
        </div>
        <div className="flex gap-2 mt-3">
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            Save
          </Button>
          <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        </div>
      </td>
    </tr>
  )
}

// ── User Management section ────────────────────────────────────────────────────
function UserManagementSection({ currentUserId }: { currentUserId: string }) {
  const { data, loading, error, refetch } = useApi<{ data: UserProfile[] }>('/api/users')
  const users = data?.data ?? []
  const [saving, setSaving] = useState<string | null>(null)
  const [editId, setEditId] = useState<string | null>(null)
  const [showInactive, setShowInactive] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const byId = Object.fromEntries(users.map(u => [u.id, u])) as Record<string, UserProfile>
  const inactiveCount = users.filter(u => u.is_active === false).length
  const shown = showInactive ? users : users.filter(u => u.is_active !== false)

  async function changeRole(userId: string, role: Role) {
    setSaving(userId)
    await fetch(`/api/users/${userId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    })
    setSaving(null); refetch()
  }

  async function toggleActive(u: UserProfile) {
    const name = u.full_name || u.email
    if (u.is_active && !window.confirm(
      `Deactivate ${name}?\n\nThey can no longer sign in and their seat is freed. Anything waiting on them for approval moves to their manager, and their direct reports will report to their manager. Their name stays on past records, and you can reactivate them later.`,
    )) return
    setSaving(u.id); setNotice(null)
    const res = await fetch(`/api/users/${u.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !u.is_active }),
    })
    const j = await res.json().catch(() => ({}))
    setNotice(res.ok
      ? { ok: true, text: j.message ?? `${name} ${u.is_active ? 'deactivated' : 'reactivated'}.` }
      : { ok: false, text: j.error ?? 'Could not update this member' })
    setSaving(null); refetch()
  }

  async function resendInvite(u: UserProfile) {
    setSaving(u.id); setNotice(null)
    const res = await fetch(`/api/users/${u.id}/resend-invite`, { method: 'POST' })
    const j = await res.json().catch(() => ({}))
    setNotice(res.ok ? { ok: true, text: j.message ?? 'Invite re-sent' } : { ok: false, text: j.error ?? 'Could not resend the invite' })
    setSaving(null)
  }

  return (
    <div className="space-y-4">
      {error && <p className="text-red-500 text-sm">{error}</p>}

      {/* Invite */}
      <InviteUserForm onSuccess={refetch} members={users.filter(m => m.is_active !== false)} />

      {notice && (
        <div className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${
          notice.ok ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
          {notice.ok ? <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" /> : <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />}
          <p className="flex-1">{notice.text}</p>
          <button onClick={() => setNotice(null)} className="opacity-60 hover:opacity-100"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* SOD notice */}
      <div className="bg-amber-50 border border-amber-100 rounded-lg px-4 py-3 text-xs text-amber-800 space-y-1">
        <p className="font-semibold">Segregation of Duties is enforced</p>
        <p>The person who creates a purchase order cannot also receive the goods. The person who counts stock cannot approve the adjustment. These controls are enforced at the API level and cannot be bypassed.</p>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div>{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-16 border-b border-slate-50 animate-pulse bg-slate-50/50" />)}</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold text-slate-600 text-xs uppercase">User</th>
                    <th className="text-center px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Role</th>
                    <th className="text-left px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Approvals</th>
                    <th className="text-center px-4 py-3 font-semibold text-slate-600 text-xs uppercase">Status</th>
                    <th className="w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(u => {
                    const isSelf = u.id === currentUserId
                    const isBusy = saving === u.id
                    const rb = ROLE_CFG[u.role] ?? ROLE_CFG.viewer
                    return (
                      <Fragment key={u.id}>
                      <tr className={`border-b border-slate-50 ${!u.is_active ? 'opacity-50' : ''}`}>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-700 font-semibold text-xs flex-shrink-0">
                              {(u.full_name || u.email || '?').slice(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <p className="font-medium text-slate-900 text-xs">
                                {u.full_name || <span className="text-slate-400 italic">No name</span>}
                                {isSelf && <span className="ml-1 text-indigo-400">(you)</span>}
                              </p>
                              {u.job_title && <p className="text-[11px] text-slate-500">{u.job_title}</p>}
                              <p className="text-xs text-slate-400">{u.email}</p>
                              {u.invite_pending && u.is_active && (
                                <p className="text-[11px] mt-0.5">
                                  <span className="text-amber-600">Invite pending</span>
                                  <button onClick={() => resendInvite(u)} disabled={isBusy}
                                    className="ml-1.5 text-indigo-600 hover:underline disabled:opacity-50">
                                    Resend invite
                                  </button>
                                </p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          {isSelf ? (
                            <Badge variant={rb.variant}>{rb.label}</Badge>
                          ) : (
                            <select
                              value={u.role}
                              onChange={e => changeRole(u.id, e.target.value as Role)}
                              disabled={isBusy}
                              className="border border-slate-200 rounded-md px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
                            >
                              {SOD_ROLES.map(r => (
                                <option key={r} value={r}>{ROLE_CFG[r]?.label ?? r}</option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => setEditId(editId === u.id ? null : u.id)}
                            className="text-left group"
                          >
                            <p className="text-xs text-slate-600">
                              Req {limitLabel(u.requisition_approval_limit)} · PO {limitLabel(u.po_approval_limit)}
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {u.reports_to && byId[u.reports_to]
                                ? `Reports to ${byId[u.reports_to].full_name || byId[u.reports_to].email}`
                                : 'No manager'}
                              <span className="ml-1.5 text-indigo-500 group-hover:underline">{editId === u.id ? 'close' : 'edit'}</span>
                            </p>
                          </button>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <button
                            onClick={() => !isSelf && toggleActive(u)}
                            disabled={isSelf || isBusy}
                            className={`inline-flex items-center gap-1 text-xs font-medium transition-colors ${
                              isSelf ? 'opacity-40 cursor-not-allowed' :
                              u.is_active ? 'text-green-600 hover:text-red-500' : 'text-slate-400 hover:text-green-600'
                            }`}
                          >
                            {u.is_active
                              ? <><ToggleRight className="w-4 h-4" /> Active</>
                              : <><ToggleLeft className="w-4 h-4" /> Inactive</>
                            }
                          </button>
                        </td>
                        <td className="px-2 text-center">
                          {isBusy && <div className="w-3 h-3 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin inline-block" />}
                        </td>
                      </tr>
                      {editId === u.id && (
                        <ApprovalsEditorRow
                          user={u}
                          members={users.filter(m => m.id !== u.id && m.is_active !== false)}
                          onSaved={() => { setEditId(null); refetch() }}
                          onCancel={() => setEditId(null)}
                        />
                      )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {inactiveCount > 0 && (
            <div className="border-t border-slate-100 px-4 py-2.5 text-xs">
              <button onClick={() => setShowInactive(v => !v)} className="text-indigo-600 hover:underline">
                {showInactive ? 'Hide inactive members' : `Show inactive members (${inactiveCount})`}
              </button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Role legend */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Role Permissions</CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0 space-y-3">
          {SOD_ROLES.map(role => {
            const cfg = ROLE_CFG[role]
            return (
              <div key={role} className="flex items-start gap-3">
                <Badge variant={cfg.variant} className="w-24 justify-center flex-shrink-0 mt-0.5 text-xs">{cfg.label}</Badge>
                <div>
                  <p className="text-xs text-slate-600">{cfg.description}</p>
                  {cfg.sodNote && <p className="text-xs text-amber-600 mt-0.5">{cfg.sodNote}</p>}
                </div>
              </div>
            )
          })}
        </CardContent>
      </Card>
    </div>
  )
}

// ── Cost Centers section ───────────────────────────────────────────────────────
function CostCentersSection() {
  const { data, loading, refetch } = useApi<{ data: any[] }>('/api/cost-centers')
  const centers = data?.data ?? []
  const [code, setCode]   = useState('')
  const [name, setName]   = useState('')
  const [saving, setSave] = useState(false)
  const [err, setErr]     = useState('')
  const jobCostingOn = usePlan().has('job_costing')

  const add = async () => {
    if (!code.trim() || !name.trim()) { setErr('Code and name are required'); return }
    setSave(true); setErr('')
    const res = await fetch('/api/cost-centers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.trim(), name: name.trim() }),
    })
    const json = await res.json()
    if (!res.ok) { setErr(json.error ?? 'Failed'); setSave(false); return }
    setCode(''); setName('')
    setSave(false); refetch()
  }

  const toggle = async (c: any) => {
    await fetch(`/api/cost-centers/${c.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !c.is_active }),
    })
    refetch()
  }

  return (
    <div className="space-y-4">
      {!jobCostingOn && <UpgradePrompt feature="job_costing" compact />}
      {/* Add form */}
      <div className="flex gap-2">
        <input value={code} onChange={e => setCode(e.target.value.toUpperCase())}
          placeholder="CODE" maxLength={10}
          className="w-24 px-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono" />
        <input value={name} onChange={e => setName(e.target.value)}
          placeholder="Cost center name"
          className="flex-1 px-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        <button onClick={add} disabled={saving}
          className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 transition-colors">
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
          Add
        </button>
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}

      {/* List */}
      {loading ? <div className="h-24 animate-pulse bg-slate-50 rounded-lg" /> : (
        <div className="space-y-1.5">
          {centers.length === 0 && (
            <p className="text-sm text-slate-400 text-center py-6 border border-dashed rounded-lg">No cost centers yet</p>
          )}
          {centers.map((c: any) => (
            <div key={c.id} className="flex items-center gap-3 px-3 py-2.5 bg-slate-50 rounded-lg border border-slate-100">
              <span className="text-xs font-mono font-semibold text-indigo-700 w-16 flex-shrink-0">{c.code}</span>
              <span className="text-sm text-slate-800 flex-1">{c.name}</span>
              <button onClick={() => toggle(c)}
                className={`text-xs px-2 py-0.5 rounded-full font-medium transition-colors ${c.is_active ? 'bg-green-100 text-green-700 hover:bg-red-50 hover:text-red-600' : 'bg-slate-200 text-slate-500 hover:bg-green-50 hover:text-green-700'}`}>
                {c.is_active ? 'Active' : 'Inactive'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Accounting Periods section ─────────────────────────────────────────────────
function AccountingPeriodsSection() {
  const { data, loading, refetch } = useApi<{ data: any[] }>('/api/periods')
  const periods = data?.data ?? []
  const [pName, setPName]         = useState('')
  const [pStart, setPStart]       = useState('')
  const [pEnd, setPEnd]           = useState('')
  const [saving, setSave]         = useState(false)
  const [err, setErr]             = useState('')
  const [closing, setClosing]     = useState<string | null>(null)

  const add = async () => {
    if (!pName.trim() || !pStart || !pEnd) { setErr('Name, start, and end are required'); return }
    setSave(true); setErr('')
    const res = await fetch('/api/periods', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: pName.trim(), period_start: pStart, period_end: pEnd }),
    })
    const json = await res.json()
    if (!res.ok) { setErr(json.error ?? 'Failed'); setSave(false); return }
    setPName(''); setPStart(''); setPEnd('')
    setSave(false); refetch()
  }

  const close = async (id: string) => {
    setClosing(id)
    await fetch(`/api/periods/${id}/close`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
    setClosing(null); refetch()
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2.5">
        <span className="font-semibold text-amber-800">Closing a period is irreversible.</span>{' '}
        No inventory transactions will be accepted for dates within a closed period.
      </p>

      {/* Add form */}
      <div className="space-y-2">
        <input value={pName} onChange={e => setPName(e.target.value)}
          placeholder="Period name (e.g. May 2026)"
          className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        <div className="flex gap-2">
          <div className="flex-1">
            <label className="text-xs text-slate-500 mb-1 block">Start</label>
            <input type="date" value={pStart} onChange={e => setPStart(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <div className="flex-1">
            <label className="text-xs text-slate-500 mb-1 block">End</label>
            <input type="date" value={pEnd} onChange={e => setPEnd(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <div className="flex items-end">
            <button onClick={add} disabled={saving}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 transition-colors">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Create
            </button>
          </div>
        </div>
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}

      {/* List */}
      {loading ? <div className="h-24 animate-pulse bg-slate-50 rounded-lg" /> : (
        <div className="space-y-1.5">
          {periods.length === 0 && (
            <p className="text-sm text-slate-400 text-center py-6 border border-dashed rounded-lg">No accounting periods defined</p>
          )}
          {periods.map((p: any) => (
            <div key={p.id} className="flex items-center gap-3 px-3 py-2.5 bg-slate-50 rounded-lg border border-slate-100">
              <div className="flex-1">
                <p className="text-sm font-medium text-slate-800">{p.name}</p>
                <p className="text-xs text-slate-400 font-mono">{p.period_start} → {p.period_end}</p>
              </div>
              {p.status === 'closed' ? (
                <span className="flex items-center gap-1 text-xs text-slate-500 bg-slate-200 px-2 py-0.5 rounded-full">
                  <Lock className="w-3 h-3" /> Closed
                </span>
              ) : (
                <button onClick={() => close(p.id)} disabled={closing === p.id}
                  className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-amber-200 text-amber-700 bg-amber-50 hover:bg-amber-100 font-semibold transition-colors">
                  {closing === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Lock className="w-3 h-3" />}
                  Close Period
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Billing section ────────────────────────────────────────────────────────────
function BillingSection() {
  const { data: orgData, loading } = useApi<{ data: any }>('/api/org')
  const org = orgData?.data
  const [upgrading, setUpgrading] = useState<string | null>(null)
  const [portalLoading, setPortalLoading] = useState(false)
  const [billingError, setBillingError] = useState('')
  const [billingInterval, setBillingInterval] = useState<'monthly' | 'annual'>('monthly')
  const [highlightPlan, setHighlightPlan] = useState<string | null>(null)
  const highlightRef = useRef<HTMLDivElement | null>(null)

  // The live subscription (owner only — anyone else gets a 403 and sees nothing).
  const { data: subData, refetch: refetchSub } = useApi<{ data: SubscriptionState }>(
    org?.ls_subscription_id ? '/api/billing/subscription' : null)
  const sub = subData?.data ?? null
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [subBusy, setSubBusy] = useState(false)

  const changeSubscription = async (action: 'cancel' | 'resume') => {
    setSubBusy(true); setBillingError('')
    try {
      const res  = await fetch('/api/billing/subscription', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      })
      const json = await res.json()
      if (!res.ok) { setBillingError(json.error ?? 'Could not change the subscription'); return }
      setConfirmCancel(false)
      refetchSub()
    } catch {
      setBillingError('Network error — please try again.')
    } finally {
      setSubBusy(false)
    }
  }
  const fmtDay = (iso: string | null) => iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : ''

  // Pre-highlight the plan the visitor chose on the marketing site. The landing
  // pricing CTAs pass ?plan=, register stashes it, and we surface it here so the
  // intent isn't lost across the trial signup.
  useEffect(() => {
    const intended = localStorage.getItem('stocked.intended_plan')
    if (isPaidPlan(intended)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the URL / saved plan choice after mount (browser-only)
      setHighlightPlan(intended)
      localStorage.removeItem('stocked.intended_plan')
    }
    const intendedInterval = localStorage.getItem('stocked.intended_interval')
    if (intendedInterval === 'annual' || intendedInterval === 'monthly') {
      setBillingInterval(intendedInterval)
      localStorage.removeItem('stocked.intended_interval')
    }
  }, [])

  // Scroll the highlighted card into view once the billing cards have rendered.
  useEffect(() => {
    if (highlightPlan && highlightRef.current) {
      highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [highlightPlan, loading])

  const checkout = async (plan: string) => {
    setUpgrading(plan); setBillingError('')
    const res  = await fetch('/api/billing/checkout', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ plan, interval: billingInterval }),
    })
    const json = await res.json()
    setUpgrading(null)
    if (!res.ok) { setBillingError(json.error ?? 'Failed to start checkout'); return }
    window.location.href = json.url
  }

  const openPortal = async () => {
    setPortalLoading(true); setBillingError('')
    const res  = await fetch('/api/billing/portal', { method: 'POST' })
    const json = await res.json()
    setPortalLoading(false)
    if (!res.ok) { setBillingError(json.error ?? 'Failed to open billing portal'); return }
    window.location.href = json.url
  }

  const currentPlan = (org?.plan ?? 'trial') as PlanKey
  // Prices shown in the org's locked pricing region (resolved server-side by /api/org).
  const pricingRegion: PricingRegion = isPricingRegion(org?.pricing_region) ? org.pricing_region : 'standard'
  const planStatus  = org?.plan_status ?? 'active'
  const onTools     = isToolsPlan(currentPlan)

  const statusBadge = planStatus === 'active'   ? 'bg-green-100 text-green-700'
                    : planStatus === 'past_due'  ? 'bg-amber-100 text-amber-700'
                    : 'bg-slate-100 text-slate-500'

  return (
    <Section icon={CreditCard} title="Billing & Plan" description="Manage your subscription and payment method">
      <div className="space-y-6">
        {loading ? (
          <div className="h-16 animate-pulse bg-slate-100 rounded-lg" />
        ) : (
          <>
            {/* Current plan card */}
            <div className="flex items-center justify-between p-4 bg-slate-50 rounded-xl border border-slate-100">
              <div>
                <p className="text-sm font-semibold text-slate-800">
                  {PLAN_CONFIG[currentPlan]?.label ?? currentPlan}
                  <span className={`ml-2 text-xs px-2 py-0.5 rounded-full font-medium ${statusBadge}`}>
                    {planStatus === 'active' ? 'Active' : planStatus === 'past_due' ? 'Past Due' : 'Cancelled'}
                  </span>
                </p>
                {currentPlan === 'trial' && org?.trial_ends_at && (
                  <p className="text-xs text-amber-600 mt-0.5">
                    Trial ends {new Date(org.trial_ends_at).toLocaleDateString()}
                  </p>
                )}
                <p className="text-xs text-slate-500 mt-0.5">
                  {org?.max_users} user seats
                </p>
                {sub?.renews_at && (
                  <p className="text-xs text-slate-500 mt-0.5">Renews {fmtDay(sub.renews_at)}</p>
                )}
                {sub?.cancelled && sub.ends_at && (
                  <p className="text-xs text-amber-700 mt-0.5">
                    Cancelled — you keep this plan until {fmtDay(sub.ends_at)}
                  </p>
                )}
              </div>
              {org?.ls_subscription_id && (
                <div className="flex flex-col items-end gap-2">
                  <button onClick={openPortal} disabled={portalLoading}
                    className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 font-medium transition-colors">
                    {portalLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
                    Manage Billing
                  </button>
                  {sub?.can_cancel && !confirmCancel && (
                    <button onClick={() => setConfirmCancel(true)} className="text-xs text-slate-400 hover:text-red-600 transition-colors">
                      Cancel subscription
                    </button>
                  )}
                  {sub?.can_resume && (
                    <button onClick={() => changeSubscription('resume')} disabled={subBusy}
                      className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 font-medium transition-colors disabled:opacity-60">
                      {subBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Resume subscription
                    </button>
                  )}
                </div>
              )}
            </div>

            {confirmCancel && sub?.can_cancel && (
              <div className="p-4 rounded-xl border border-red-200 bg-red-50 space-y-3">
                <p className="text-sm font-semibold text-red-800">Cancel your subscription?</p>
                <ul className="text-sm text-red-700 space-y-1 list-disc pl-5">
                  <li>You won&apos;t be charged again.</li>
                  <li>
                    Everything keeps working until the end of the period you&apos;ve paid for
                    {sub.renews_at ? <> ({fmtDay(sub.renews_at)})</> : null}, and you can resume any time before then.
                  </li>
                  <li>
                    {onTools
                      ? 'After that the account moves to the free Tools plan. Nothing is deleted.'
                      : 'After that the account is paused. Your data is kept for 90 days, and you can download it or reactivate at any point.'}
                  </li>
                </ul>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => changeSubscription('cancel')} disabled={subBusy}
                    className="flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 font-medium transition-colors disabled:opacity-60">
                    {subBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    Cancel at end of period
                  </button>
                  <button onClick={() => setConfirmCancel(false)} disabled={subBusy}
                    className="text-sm px-4 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium transition-colors">
                    Keep my subscription
                  </button>
                </div>
              </div>
            )}

            {billingError && (
              <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" /> {billingError}
              </p>
            )}

            {/* Upgrade cards — trial, starter, and Stocked Tools accounts */}
            {(currentPlan === 'trial' || currentPlan === 'starter' || onTools) && (
              <>
              {/* Monthly / Annual toggle */}
              <div className="flex justify-center">
                <div className="inline-flex items-center bg-slate-100 rounded-lg p-1 text-sm">
                  <button
                    onClick={() => setBillingInterval('monthly')}
                    className={`px-4 py-1.5 rounded-md font-medium transition-colors ${billingInterval === 'monthly' ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}
                  >
                    Monthly
                  </button>
                  <button
                    onClick={() => setBillingInterval('annual')}
                    className={`px-4 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5 ${billingInterval === 'annual' ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}
                  >
                    Annual
                    <span className="text-[10px] font-semibold text-green-600 bg-green-100 rounded-full px-1.5 py-0.5">2 months free</span>
                  </button>
                </div>
              </div>

              {/* Stocked Tools: the paid tool tracker, offered to free Tools accounts */}
              {currentPlan === 'tools_free' && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold text-slate-900">{PLAN_CONFIG.tools.label}</p>
                      <p className="text-xs text-slate-500 mt-0.5">You&apos;re on the free plan — up to {FREE_TOOL_LIMIT} tools.</p>
                    </div>
                    <p className="text-2xl font-bold text-slate-900 whitespace-nowrap">
                      ${billingInterval === 'annual' ? annualPrice('tools', pricingRegion) : monthlyPrice('tools', pricingRegion)}
                      <span className="text-sm font-normal text-slate-500">{billingInterval === 'annual' ? '/yr' : '/mo'}</span>
                    </p>
                  </div>
                  <ul className="grid sm:grid-cols-2 gap-1.5">
                    {PLAN_CONFIG.tools.features.map(f => (
                      <li key={f} className="flex items-center gap-2 text-xs text-slate-600">
                        <CheckCircle2 className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />{f}
                      </li>
                    ))}
                  </ul>
                  <button
                    onClick={() => checkout('tools')}
                    disabled={!!upgrading}
                    className="w-full py-2 rounded-lg text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                  >
                    {upgrading === 'tools'
                      ? <span className="flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Redirecting…</span>
                      : <span className="flex items-center justify-center gap-2"><Zap className="w-3.5 h-3.5" />Upgrade to {PLAN_CONFIG.tools.label}</span>}
                  </button>
                </div>
              )}

              {onTools && (
                <div className="pt-2">
                  <p className="text-sm font-semibold text-slate-800">Need materials and purchasing too?</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Full Stocked adds inventory, purchase orders, receiving, and asset depreciation. Your tools and their history come with you.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {PAID_PLANS.map(plan => {
                  const cfg       = PLAN_CONFIG[plan]
                  const isCurrent = currentPlan === plan
                  const isPro     = plan === 'pro'
                  return (
                    <div
                      key={plan}
                      ref={plan === highlightPlan ? highlightRef : undefined}
                      className={`rounded-xl border p-4 space-y-3 relative transition-shadow ${
                        plan === highlightPlan ? 'ring-2 ring-indigo-400 ring-offset-2' : ''
                      } ${isPro ? 'border-indigo-200 bg-indigo-50' : 'border-slate-200 bg-white'}`}
                    >
                      {isPro && (
                        <span className="absolute -top-2 left-4 bg-indigo-600 text-white text-xs font-semibold px-2 py-0.5 rounded-full flex items-center gap-1">
                          <Star className="w-2.5 h-2.5" /> Recommended
                        </span>
                      )}
                      <div>
                        <p className="font-semibold text-slate-900">{cfg.label}</p>
                        {billingInterval === 'annual' ? (
                          <>
                            <p className="text-2xl font-bold text-slate-900 mt-1">
                              ${annualPrice(plan, pricingRegion)}<span className="text-sm font-normal text-slate-500">/yr</span>
                            </p>
                            <p className="text-xs text-green-600">≈ ${Math.round(annualPrice(plan, pricingRegion) / 12)}/mo · 2 months free</p>
                          </>
                        ) : (
                          <p className="text-2xl font-bold text-slate-900 mt-1">
                            ${monthlyPrice(plan, pricingRegion)}<span className="text-sm font-normal text-slate-500">/mo</span>
                          </p>
                        )}
                      </div>
                      <ul className="space-y-1.5">
                        {cfg.features.map(f => (
                          <li key={f} className="flex items-center gap-2 text-xs text-slate-600">
                            <CheckCircle2 className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                            {f}
                          </li>
                        ))}
                      </ul>
                      <button
                        onClick={() => !isCurrent && checkout(plan)}
                        disabled={isCurrent || !!upgrading}
                        className={`w-full py-2 rounded-lg text-sm font-semibold transition-colors ${
                          isCurrent
                            ? 'bg-slate-100 text-slate-400 cursor-default'
                            : isPro
                            ? 'bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50'
                            : 'bg-slate-800 text-white hover:bg-slate-900 disabled:opacity-50'
                        }`}
                      >
                        {upgrading === plan
                          ? <span className="flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Redirecting…</span>
                          : isCurrent ? 'Current Plan'
                          : <span className="flex items-center justify-center gap-2"><Zap className="w-3.5 h-3.5" />Upgrade to {cfg.label}</span>
                        }
                      </button>
                    </div>
                  )
                })}
              </div>
              </>
            )}

            {/* Larger teams */}
            {currentPlan !== 'enterprise' && (
              <p className="text-xs text-center text-slate-400">
                Need more than 15 users?{' '}
                <a href="mailto:hello@stocked.tech" className="text-indigo-600 hover:underline font-medium">
                  Talk to us
                </a>
              </p>
            )}
          </>
        )}
      </div>
    </Section>
  )
}

// ── Organization Settings section ─────────────────────────────────────────────
function OrgSettingsSection({ isAdmin }: { isAdmin: boolean }) {
  const { data, loading } = useApi<{ data: any }>('/api/org')
  const [orgName,  setOrgName]  = useState('')
  const [saving,   setSaving]   = useState(false)
  const [saved,    setSaved]    = useState(false)
  const [orgError, setOrgError] = useState('')

  // Populate once data loads
  const serverName = data?.data?.name ?? ''
  const displayName = orgName !== '' ? orgName : serverName

  // Tool-checkout approval default (per-tool overrides this)
  const [approvalOverride, setApprovalOverride] = useState<boolean | null>(null)
  const requireApproval = approvalOverride ?? !!data?.data?.require_checkout_approval

  // Require a cost center or job code when consuming stock
  // Refuse check-out of kit whose inspection is overdue or certificate expired
  const [blockOverdueOverride, setBlockOverdueOverride] = useState<boolean | null>(null)

  // Display currency: a label for amounts already recorded, never a conversion.
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null)

  // Who may issue a tool to someone else, and above what value one needs approval
  const [selfOnlyOverride, setSelfOnlyOverride] = useState<boolean | null>(null)
  const [approvalOverOverride, setApprovalOverOverride] = useState<string | null>(null)

  const [costDimOverride, setCostDimOverride] = useState<boolean | null>(null)
  const requireCostDim = costDimOverride ?? !!data?.data?.require_cost_dimension
  const blockOverdue   = blockOverdueOverride ?? !!data?.data?.block_checkout_when_overdue
  const currency       = currencyOverride ?? data?.data?.currency ?? 'USD'
  // Time zone: what "today" and report days mean for this company.
  const [tzOverride, setTzOverride] = useState<string | null>(null)
  const timezone = tzOverride ?? data?.data?.timezone ?? deviceTimeZone() ?? 'UTC'
  const tzOptions = useMemo(() => {
    let all: string[] = []
    try { all = (Intl as any).supportedValuesOf?.('timeZone') ?? [] } catch { /* older browser */ }
    return Array.from(new Set(['UTC', ...all, timezone])).sort()
  }, [timezone])
  const selfOnly       = selfOnlyOverride ?? !!data?.data?.restrict_checkout_to_self
  const approvalOver   = approvalOverOverride ?? (data?.data?.checkout_approval_over != null ? String(data.data.checkout_approval_over) : '')

  // Locked policies can still be switched OFF (e.g. after a downgrade), never ON.
  const { has } = usePlan()
  const approvalLocked = !has('approvals')
  const costDimLocked  = !has('job_costing')

  const saveOrg = async () => {
    const name = displayName.trim()
    if (!name || name.length < 2) { setOrgError('Name must be at least 2 characters'); return }
    setSaving(true); setOrgError(''); setSaved(false)
    const res  = await fetch('/api/org', {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        name,
        require_checkout_approval: requireApproval,
        require_cost_dimension:    requireCostDim,
        block_checkout_when_overdue: blockOverdue,
        restrict_checkout_to_self:   selfOnly,
        checkout_approval_over:      approvalOver === '' ? null : Number(approvalOver),
        currency,
        // Only when there's a zone to keep or change (the automatic fill-in
        // covers the rest), so saving never depends on it.
        ...(tzOverride !== null || data?.data?.timezone ? { timezone } : {}),
      }),
    })
    const json = await res.json()
    setSaving(false)
    if (!res.ok) { setOrgError(json.error ?? 'Failed to save'); return }
    setSaved(true)
    setTimeout(() => setSaved(false), 3000)
  }

  return (
    <Section icon={Building2} title="Organization" description="Your workspace name shown in reports and team invites">
      <div className="space-y-4">
        {loading ? (
          <div className="h-10 animate-pulse bg-slate-100 rounded-lg" />
        ) : (
          <div>
            <label className="text-sm font-medium text-slate-700 block mb-1">Organization Name</label>
            <Input
              value={displayName}
              onChange={e => setOrgName(e.target.value)}
              disabled={!isAdmin}
              maxLength={100}
              placeholder="Your company name"
            />
            {orgError && <p className="text-xs text-red-600 mt-1">{orgError}</p>}
          </div>
        )}

        {data?.data && (
          <div>
            <label className="text-sm font-medium text-slate-700 block mb-1">Currency</label>
            <div className="flex items-center gap-3 flex-wrap">
              <select
                value={currency}
                onChange={e => setCurrencyOverride(e.target.value)}
                disabled={!isAdmin}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              >
                {CURRENCIES.map(c => (
                  <option key={c.code} value={c.code}>{c.code} — {c.name}</option>
                ))}
              </select>
              <span className="text-xs text-slate-500">
                Amounts will show as <span className="font-medium text-slate-700">{formatMoney(1234.5, currency)}</span>
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1.5">
              The currency you buy and sell in. Stocked labels your figures with it — it never
              converts between currencies, so changing this does not restate anything you have
              already recorded. Remember to save.
            </p>
          </div>
        )}

        {data?.data && (
          <div>
            <label className="text-sm font-medium text-slate-700 block mb-1">Time zone</label>
            <div className="flex items-center gap-3 flex-wrap">
              <select
                value={timezone}
                onChange={e => setTzOverride(e.target.value)}
                disabled={!isAdmin}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              >
                {tzOptions.map(z => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
              </select>
              <span className="text-xs text-slate-500">
                Today&apos;s date there: <span className="font-medium text-slate-700">{todayInZone(timezone)}</span>
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1.5">
              Decides when your day starts and ends: default dates, what is due or overdue, and
              which day an entry falls on in reports. Set automatically from your browser.
              Remember to save.
            </p>
          </div>
        )}

        {data?.data && (
          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 p-3">
            <div>
              <p className="text-sm font-medium text-slate-700 flex items-center gap-2">Require approval to check out tools {approvalLocked && <PlanBadge tier="pro" />}</p>
              <p className="text-xs text-slate-400 mt-0.5">
                Default for new tools. You can override this per tool or per category.
              </p>
            </div>
            <button
              type="button"
              disabled={!isAdmin || (approvalLocked && !requireApproval)}
              onClick={() => setApprovalOverride(!requireApproval)}
              className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${requireApproval ? 'bg-indigo-600' : 'bg-slate-300'} ${!isAdmin || (approvalLocked && !requireApproval) ? 'opacity-50' : ''}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${requireApproval ? 'translate-x-5' : ''}`} />
            </button>
          </div>
        )}

        {data?.data && (
          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 p-3">
            <div>
              <p className="text-sm font-medium text-slate-700">Crew can only take tools for themselves</p>
              <p className="text-xs text-slate-400 mt-0.5">
                When on, a crew member checking out a tool is recorded as holding it themselves.
                Owners, supervisors, buyers and the storekeeper can still issue a tool to anyone.
                Remember to save.
              </p>
            </div>
            <button
              type="button"
              disabled={!isAdmin}
              onClick={() => setSelfOnlyOverride(!selfOnly)}
              className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${selfOnly ? 'bg-indigo-600' : 'bg-slate-300'} ${!isAdmin ? 'opacity-50' : ''}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${selfOnly ? 'translate-x-5' : ''}`} />
            </button>
          </div>
        )}

        {data?.data && (
          <div className="rounded-lg border border-slate-200 p-3">
            <label className="text-sm font-medium text-slate-700 block">Approval needed above</label>
            <p className="text-xs text-slate-400 mt-0.5 mb-2">
              Any tool worth more than this needs approving before it leaves, whether or not the
              tool itself is marked that way — so nobody has to remember to tick the box on every
              expensive item. Leave blank for no threshold. Uses the tool&apos;s book value.
            </p>
            <div className="flex items-center gap-2">
              <span className="text-sm text-slate-500">{currencySymbol(currency)}</span>
              <Input
                type="number"
                min="0"
                step="1"
                value={approvalOver}
                onChange={e => setApprovalOverOverride(e.target.value)}
                disabled={!isAdmin}
                placeholder="No threshold"
                className="w-40"
              />
            </div>
          </div>
        )}

        {data?.data && (
          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 p-3">
            <div>
              <p className="text-sm font-medium text-slate-700 flex items-center gap-2">Require a cost center or job code when consuming stock {costDimLocked && <PlanBadge tier="pro" />}</p>
              <p className="text-xs text-slate-400 mt-0.5">
                When on, issuing/consuming stock must be tagged to a cost center or job code, so
                expenses are fully attributed in the Cost Analysis report. Remember to save.
              </p>
            </div>
            <button
              type="button"
              disabled={!isAdmin || (costDimLocked && !requireCostDim)}
              onClick={() => setCostDimOverride(!requireCostDim)}
              className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${requireCostDim ? 'bg-indigo-600' : 'bg-slate-300'} ${!isAdmin || (costDimLocked && !requireCostDim) ? 'opacity-50' : ''}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${requireCostDim ? 'translate-x-5' : ''}`} />
            </button>
          </div>
        )}

        {data?.data && (
          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 p-3">
            <div>
              <p className="text-sm font-medium text-slate-700">Block check-out when a safety check is overdue</p>
              <p className="text-xs text-slate-400 mt-0.5">
                When on, a tool whose inspection or calibration is overdue — or whose certificate has
                expired — can&apos;t be checked out until the check is done. When off, the crew sees a
                warning but can still take it. Remember to save.
              </p>
            </div>
            <button
              type="button"
              disabled={!isAdmin}
              onClick={() => setBlockOverdueOverride(!blockOverdue)}
              className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${blockOverdue ? 'bg-indigo-600' : 'bg-slate-300'} ${!isAdmin ? 'opacity-50' : ''}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${blockOverdue ? 'translate-x-5' : ''}`} />
            </button>
          </div>
        )}

        {data?.data && (
          <div className="text-xs text-slate-400 space-y-0.5">
            <p>Plan: <span className="font-medium text-slate-600 capitalize">{data.data.plan}</span>
              {data.data.plan === 'trial' && data.data.trial_ends_at && (
                <span className="ml-2 text-amber-600">
                  · Trial ends {new Date(data.data.trial_ends_at).toLocaleDateString()}
                </span>
              )}
            </p>
            <p>Max users: <span className="font-medium text-slate-600">{data.data.max_users}</span></p>
          </div>
        )}

        {isAdmin && (
          <Button size="sm" onClick={saveOrg} disabled={saving || loading} className="gap-2">
            {saving
              ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Saving…</>
              : saved
              ? <><CheckCircle2 className="w-3.5 h-3.5 text-green-500" />Saved!</>
              : 'Save Changes'
            }
          </Button>
        )}
      </div>
    </Section>
  )
}

function Section({ icon: Icon, title, description, children }: any) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center">
            <Icon className="w-4 h-4 text-indigo-600" />
          </div>
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            {description && <CardDescription className="text-xs mt-0">{description}</CardDescription>}
          </div>
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

// ── Accountable Persons section ───────────────────────────────────────────────
function AccountablePersonsSection() {
  const { data, loading, refetch } = useApi<{ data: any[] }>('/api/accountable-persons')
  const persons = data?.data ?? []

  const [showForm, setShowForm]   = useState(false)
  const [editing,  setEditing]    = useState<any | null>(null)
  const [name,     setName]       = useState('')
  const [dept,     setDept]       = useState('')
  const [email,    setEmail]      = useState('')
  const [phone,    setPhone]      = useState('')
  const [saving,   setSaving]     = useState(false)
  const [deleting, setDeleting]   = useState<string | null>(null)
  const [error,    setError]      = useState('')

  function openAdd() {
    setEditing(null); setName(''); setDept(''); setEmail(''); setPhone('')
    setError(''); setShowForm(true)
  }

  function openEdit(p: any) {
    setEditing(p); setName(p.name); setDept(p.department ?? ''); setEmail(p.email ?? ''); setPhone(p.phone ?? '')
    setError(''); setShowForm(true)
  }

  async function handleSave() {
    if (!name.trim()) { setError('Name is required'); return }
    setSaving(true); setError('')
    const url    = editing ? `/api/accountable-persons/${editing.id}` : '/api/accountable-persons'
    const method = editing ? 'PATCH' : 'POST'
    const res    = await fetch(url, {
      method, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), department: dept.trim() || null, email: email.trim() || null, phone: phone.trim() || null }),
    })
    const j = await res.json()
    setSaving(false)
    if (!res.ok) { setError(j.error ?? 'Failed to save'); return }
    setShowForm(false); refetch()
  }

  async function handleDelete(id: string) {
    setDeleting(id)
    const res = await fetch(`/api/accountable-persons/${id}`, { method: 'DELETE' })
    const j   = await res.json()
    setDeleting(null)
    if (!res.ok) { alert(j.error ?? 'Failed to delete'); return }
    refetch()
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">
        Accountable persons are employees responsible for assets. They don't need a Stocked account.
      </p>

      {/* Add form */}
      {showForm ? (
        <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50">
          <p className="text-sm font-semibold text-slate-700">{editing ? 'Edit Person' : 'Add Person'}</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-slate-600 block mb-1">Full Name *</label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. John Smith" />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600 block mb-1">Department</label>
              <Input value={dept} onChange={e => setDept(e.target.value)} placeholder="e.g. Operations" />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600 block mb-1">Email</label>
              <Input value={email} onChange={e => setEmail(e.target.value)} placeholder="john@company.com" type="email" />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600 block mb-1">Phone</label>
              <Input value={phone} onChange={e => setPhone(e.target.value)} placeholder="+1 555 0100" />
            </div>
          </div>
          {error && <p className="text-xs text-red-500 flex items-center gap-1"><AlertCircle className="w-3.5 h-3.5" />{error}</p>}
          <div className="flex gap-2">
            <Button size="sm" onClick={handleSave} disabled={saving} className="gap-1.5">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              {editing ? 'Save Changes' : 'Add Person'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" onClick={openAdd} className="gap-2">
          <Plus className="w-3.5 h-3.5" /> Add Person
        </Button>
      )}

      {/* List */}
      {loading ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : persons.length === 0 ? (
        <p className="text-sm text-slate-400 py-4 text-center">No accountable persons yet. Add employees who are responsible for assets.</p>
      ) : (
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          {persons.map((p, i) => (
            <div key={p.id} className={`flex items-center gap-3 px-4 py-3 ${i < persons.length - 1 ? 'border-b border-slate-100' : ''}`}>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-slate-900">{p.name}</p>
                <p className="text-xs text-slate-400">
                  {[p.department, p.email, p.phone].filter(Boolean).join(' · ') || 'No details'}
                </p>
              </div>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => openEdit(p)}>Edit</Button>
              <Button
                size="sm" variant="outline"
                className="h-7 text-xs border-red-200 text-red-600 hover:bg-red-50"
                onClick={() => handleDelete(p.id)}
                disabled={deleting === p.id}
              >
                {deleting === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Thin alias map for the "Your Account" badge
const roleConfig: Record<string, { variant: any; label: string }> = Object.fromEntries(
  Object.entries(ROLE_CFG).map(([k, v]) => [k, { variant: v.variant, label: v.label }])
)

function SettingsInner() {
  // Read ?tab= and ?checkout= after mount rather than with useSearchParams:
  // useSearchParams needs a <Suspense> boundary, and that boundary never
  // hydrated when /settings was opened directly (reload, link, or the return
  // from Lemon Squeezy checkout), leaving a dead page.
  const [activeTab, setActiveTab] = useState('general')
  const [checkoutStatus, setCheckoutStatus] = useState<string | null>(null)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const t = q.get('tab')
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the URL / saved plan choice after mount (browser-only)
    if (t && ['users', 'billing', 'people', 'costcenters', 'periods', 'apikeys'].includes(t)) setActiveTab(t)
    setCheckoutStatus(q.get('checkout'))
  }, [])

  const { data: profile } = useApi<any>('/api/user/profile')
  const isAdmin = profile?.role === 'owner' || profile?.role === 'admin'

  // Notification send state
  const [sending, setSending] = useState(false)
  const [sendResult, setSendResult] = useState<{ ok: boolean; message: string } | null>(null)

  const sendTestNotification = async () => {
    setSending(true)
    setSendResult(null)
    try {
      const res = await fetch('/api/notifications/maintenance', { method: 'POST' })
      const data = await res.json()
      if (res.ok) {
        setSendResult({
          ok: true,
          message: data.sent
            ? `Sent! ${data.alerts} alert${data.alerts !== 1 ? 's' : ''} emailed to ${data.to}`
            : `Nothing to send — ${data.reason}`,
        })
      } else {
        setSendResult({ ok: false, message: data.error ?? 'Failed to send' })
      }
    } catch (e: any) {
      setSendResult({ ok: false, message: e.message })
    } finally {
      setSending(false)
    }
  }

  const isFinance = isAdmin || profile?.role === 'finance' || profile?.role === 'procurement'
  const { plan: orgPlanName } = usePlan()
  const toolsOnly = isToolsPlan(orgPlanName)

  const tabs = [
    { id: 'general',      label: 'General',          icon: Settings      },
    ...(isAdmin   ? [{ id: 'users',       label: 'Team',             icon: Shield        }] : []),
    ...(isAdmin   ? [{ id: 'billing',     label: 'Billing',          icon: CreditCard    }] : []),
    ...(isAdmin   ? [{ id: 'people',      label: 'People',           icon: UserPlus      }] : []),
    // Job costing and period close belong to full Stocked, not Stocked Tools.
    ...(isFinance && !toolsOnly ? [{ id: 'costcenters', label: 'Cost Centers',     icon: Briefcase     }] : []),
    ...(isFinance && !toolsOnly ? [{ id: 'periods',     label: 'Acct. Periods',    icon: CalendarRange }] : []),
    // Integrations (POS, accounting feed, JobLedger) belong to full Stocked.
    ...(isAdmin && !toolsOnly   ? [{ id: 'apikeys',     label: 'API keys',         icon: Key           }] : []),
  ]


  return (
    <div>
      <Topbar title="Settings" />
      <div className="p-6 max-w-2xl">

        {/* Checkout result banners */}
        {checkoutStatus === 'success' && (
          <div className="flex items-center gap-3 mb-5 px-4 py-3 bg-green-50 border border-green-100 rounded-xl text-sm text-green-700">
            <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
            <div>
              <p className="font-semibold">Subscription activated!</p>
              <p className="text-xs text-green-600 mt-0.5">Your plan has been upgraded. Changes take effect immediately.</p>
            </div>
          </div>
        )}
        {checkoutStatus === 'cancelled' && (
          <div className="flex items-center gap-3 mb-5 px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-600">
            <AlertCircle className="w-5 h-5 flex-shrink-0 text-slate-400" />
            Checkout cancelled — your plan was not changed.
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 mb-6 border-b border-slate-100 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
          {tabs.map(t => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`flex-shrink-0 whitespace-nowrap flex items-center gap-2 px-3 sm:px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
                activeTab === t.id
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              <t.icon className="w-4 h-4" />
              {t.label}
            </button>
          ))}
        </div>

        {/* User Management tab — owner only */}
        {activeTab === 'users' && isAdmin && (
          <UserManagementSection currentUserId={profile?.id ?? ''} />
        )}

        {/* People tab — owner only */}
        {activeTab === 'people' && isAdmin && (
          <Section icon={UserPlus} title="Accountable Persons" description="Employees responsible for assets — no system account required">
            <AccountablePersonsSection />
          </Section>
        )}

        {/* Billing tab — owner only */}
        {activeTab === 'billing' && isAdmin && (
          <BillingSection />
        )}

        {/* Cost Centers tab */}
        {activeTab === 'costcenters' && isFinance && (
          <Section icon={Briefcase} title="Cost Centers" description="Define cost centers for expense tracking and reporting">
            <CostCentersSection />
          </Section>
        )}

        {/* Accounting Periods tab */}
        {activeTab === 'periods' && isFinance && (
          <Section icon={CalendarRange} title="Accounting Periods" description="Create and close accounting periods to enforce cut-off controls">
            <AccountingPeriodsSection />
          </Section>
        )}

        {/* API keys tab — owner only */}
        {activeTab === 'apikeys' && isAdmin && !toolsOnly && (
          <Section icon={Key} title="API keys" description="Connect a point of sale, your bookkeeping app or JobLedger">
            <ApiKeysSection />
          </Section>
        )}

        {/* General tab */}
        {activeTab === 'general' && <div className="space-y-5">

        {/* General */}
        <OrgSettingsSection isAdmin={isAdmin} />

        {/* Notifications */}
        <Section
          icon={Bell}
          title="Maintenance Notifications"
          description="Sends email alerts for overdue and upcoming maintenance"
        >
          <div className="space-y-4">
            <p className="text-sm text-slate-600">
              Alerts are emailed once a day to your company&apos;s owners, at the address they
              sign in with.
            </p>

            <div className="flex items-center gap-3">
              <Button
                size="sm"
                variant="outline"
                className="gap-2"
                onClick={sendTestNotification}
                disabled={sending || !isAdmin}
              >
                {sending
                  ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Sending…</>
                  : <><Send className="w-3.5 h-3.5" />Send Now</>
                }
              </Button>
              <p className="text-xs text-slate-400">Checks all overdue + due-soon schedules and emails</p>
            </div>

            {sendResult && (
              <div className={`flex items-start gap-2 text-sm px-3 py-2.5 rounded-lg border ${
                sendResult.ok
                  ? 'bg-green-50 text-green-700 border-green-100'
                  : 'bg-red-50 text-red-700 border-red-100'
              }`}>
                {sendResult.ok
                  ? <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  : <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                }
                {sendResult.message}
              </div>
            )}

            <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-500 space-y-1">
              <p className="font-medium text-slate-700">Daily emails are automatic</p>
              <p>
                A scheduled job runs every morning and emails overdue and upcoming maintenance
                to your organization&apos;s owners and admins. Use <span className="font-medium">Send Now</span> above
                to preview what that email contains right now.
              </p>
            </div>
          </div>
        </Section>

        {/* User info */}
        <Section icon={Shield} title="Your Account">
          <div className="flex items-center gap-4 p-3 bg-slate-50 rounded-lg">
            <div className="w-10 h-10 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-700 font-bold">
              {profile?.full_name?.[0]?.toUpperCase() ?? '?'}
            </div>
            <div>
              <p className="font-medium text-slate-900">{profile?.full_name}</p>
              <p className="text-sm text-slate-500">{profile?.email}</p>
            </div>
            <Badge variant={roleConfig[profile?.role ?? 'viewer']?.variant}>
              {roleConfig[profile?.role ?? 'viewer']?.label}
            </Badge>
          </div>
          {isAdmin && (
            <p className="text-xs text-indigo-600 mt-3 cursor-pointer hover:underline" onClick={() => setActiveTab('users')}>
              → Manage all users
            </p>
          )}
        </Section>

        {/* Danger zone — delete account */}
        <ExportAccountSection role={profile?.role} />

        <DeleteAccountSection role={profile?.role} />

        </div>}  {/* end general tab */}

      </div>
    </div>
  )
}

// ── Your data: download everything ────────────────────────────────────────────
// Sits directly above the delete section on purpose: anyone about to remove
// their account should be one click from keeping a copy first.
function ExportAccountSection({ role }: { role?: string }) {
  const canExport = role === 'owner' || role === 'admin'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const download = async () => {
    setBusy(true); setError('')
    try {
      const res = await fetch('/api/account/export')
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        setError(j.error ?? 'Could not build the export')
        return
      }
      const blob = await res.blob()
      const name = res.headers.get('content-disposition')?.match(/filename="(.+?)"/)?.[1]
        ?? 'stocked-export.xlsx'
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = name; a.click()
      URL.revokeObjectURL(url)
    } catch {
      setError('Network error - please try again.')
    } finally { setBusy(false) }
  }

  if (!canExport) return null

  return (
    <Section icon={Download} title="Your data" description="Download everything in this account as a spreadsheet">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <p className="text-sm text-slate-500 max-w-xl">
          One Excel file with a tab for each part of your account - products, stock, movements,
          purchase orders, assets, maintenance, the audit log and the rest. Yours to keep, whether
          you are moving to another system, backing up, or just want a copy.
        </p>
        <Button onClick={download} disabled={busy} variant="outline" className="gap-2">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          {busy ? 'Building your file…' : 'Download my data'}
        </Button>
      </div>
      {error && <p className="text-xs text-red-600 mt-2">{error}</p>}
    </Section>
  )
}

// ── Danger zone: delete account (Google Play data-deletion requirement) ────────
function DeleteAccountSection({ role }: { role?: string }) {
  const isOwner = role === 'owner' || role === 'admin'
  const [open, setOpen] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  const canDelete = isOwner ? confirmText.trim().toUpperCase() === 'DELETE' : true

  const doDelete = async () => {
    setDeleting(true); setError('')
    try {
      const res = await fetch('/api/account', { method: 'DELETE' })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        setError(j.error ?? 'Failed to delete account'); setDeleting(false); return
      }
      await createClient().auth.signOut().catch(() => {})
      window.location.href = '/'
    } catch {
      setError('Network error — please try again.'); setDeleting(false)
    }
  }

  return (
    <div className="rounded-2xl border border-red-200 bg-red-50/40 p-5">
      <div className="flex items-center gap-2 mb-1">
        <Trash2 className="w-5 h-5 text-red-500" />
        <h3 className="text-base font-semibold text-red-700">Delete account</h3>
      </div>
      <p className="text-sm text-slate-600 mb-4">
        {isOwner
          ? 'Permanently delete your organization and all its data — inventory, assets, vendors, purchase orders, reports, and every team member’s access. This cannot be undone.'
          : 'Permanently delete your own login. Your organization’s data is not affected. This cannot be undone.'}
      </p>

      {!open ? (
        <Button
          variant="outline" size="sm" onClick={() => setOpen(true)}
          className="border-red-300 text-red-600 hover:bg-red-100"
        >
          <Trash2 className="w-4 h-4 mr-1.5" /> Delete account
        </Button>
      ) : (
        <div className="space-y-3">
          {isOwner && (
            <div>
              <label className="text-xs font-medium text-slate-600 block mb-1">
                Type <span className="font-mono font-bold">DELETE</span> to confirm
              </label>
              <Input value={confirmText} onChange={e => setConfirmText(e.target.value)} placeholder="DELETE" className="max-w-xs" />
            </div>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <Button
              size="sm" onClick={doDelete} disabled={!canDelete || deleting}
              className="bg-red-600 text-white hover:bg-red-700"
            >
              {deleting ? <><Loader2 className="w-4 h-4 mr-1.5 animate-spin" />Deleting…</> : 'Permanently delete'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => { setOpen(false); setConfirmText(''); setError('') }}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function SettingsPage() {
  return (
    <SettingsInner />
  )
}
