'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// Staff views for the client portal self-service features, shown as tabs on
// Bizdev > Client Portals: Sign-ups & approvals, Portal orders, Calls, Shared documents.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'

// Save a file instead of opening it: the signed link already asks the browser to download.
function saveUrl(url: string) { const a = document.createElement('a'); a.href = url; a.rel = 'noreferrer'; document.body.appendChild(a); a.click(); a.remove() }
function dlName(name: string, path: string): string {
  const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(String(path || '')) || [])[1]
  const base = String(name || 'file').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'file'
  return ext && !base.toLowerCase().endsWith('.' + ext.toLowerCase()) ? `${base}.${ext}` : base
}

const GREEN = '#037f4c'
const fmt = (d: string | null) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
const fmtDay = (d: string | null) => d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'
const inp = 'w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#037f4c]/40'
const card = 'bg-white rounded-xl border border-[#ECEEF3] shadow-sm'
async function post(path: string, body: any) {
  const r = await fetch(`/api/portal/self/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: r.ok, data: await r.json().catch(() => ({})) }
}

type Sb = ReturnType<typeof createSupabaseBrowserClient>

function CustomerPicker({ sb, onPick }: { sb: Sb; onPick: (c: { id: string; company_name: string }) => void }) {
  const [q, setQ] = useState(''); const [res, setRes] = useState<any[]>([])
  useEffect(() => {
    if (q.trim().length < 2) { setRes([]); return }
    let alive = true
    sb.from('customers').select('id, company_name, customer_status').eq('board', 'customer').not('is_merged', 'is', true).ilike('company_name', `%${q.trim()}%`).order('company_name').limit(15).then(({ data }) => { if (alive) setRes(data || []) })
    return () => { alive = false }
  }, [q, sb])
  return (
    <div className="relative">
      <input className={inp} placeholder="Search customers to link…" value={q} onChange={e => setQ(e.target.value)} />
      {res.length > 0 && <div className="absolute z-20 mt-1 left-0 right-0 max-h-56 overflow-auto bg-white border border-[#E4E6EE] rounded-lg shadow-lg">{res.map(c => <button key={c.id} onClick={() => { onPick(c); setQ(''); setRes([]) }} className="block w-full text-left px-3 py-2 text-sm hover:bg-gray-50">{c.company_name} <span className="text-[11px] text-gray-400">{c.customer_status}</span></button>)}</div>}
    </div>
  )
}

const OB_LABELS: [string, string][] = [
  ['legal_name', 'Legal name'], ['dba', 'DBA'], ['website', 'Website'], ['main_phone', 'Main phone'], ['business_type', 'Business type'], ['locations', 'Locations'], ['years_in_business', 'Years in business'], ['est_annual_spend', 'Est. annual spend'],
  ['ap_name', 'AP contact'], ['ap_email', 'AP email'], ['ap_phone', 'AP phone'], ['receiving_name', 'Receiving contact'], ['receiving_email', 'Receiving email'], ['receiving_phone', 'Receiving phone'],
  ['billing_address', 'Billing address'], ['shipping_address', 'Ship-to'], ['receiving_hours', 'Receiving hours'], ['freight_account', 'Freight account'],
  ['tax_status', 'Sales tax'], ['resale_number', 'Resale / exemption #'], ['payment_method', 'Payment method'], ['terms_requested', 'Terms requested'], ['bank_name', 'Bank'], ['bank_contact', 'Bank contact'], ['bank_phone', 'Bank phone'],
  ['interest', 'Interested in'], ['how_heard', 'How heard'], ['signature', 'Signed by'], ['signer_title', 'Signer title'],
]


// Access requests from the public "Request access" form. Nothing exists in the portal until staff
// match the request to a customer (pick one, or quick add it as a Lead / Active Customer) and send the invitation.
function AccessRequests({ sb, toast }: { sb: Sb; toast: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([])
  const [pick, setPick] = useState<Record<string, any>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [dupes, setDupes] = useState<Record<string, { as: 'lead' | 'customer'; list: any[] }>>({})
  const load = useCallback(async () => {
    const q = sb.from('portal_access_requests').select('*').order('created_at', { ascending: false }).limit(200)
    const { data } = showAll ? await q : await q.eq('status', 'Pending')
    const list = (data || []) as any[]
    setRows(list)
    // Suggest a customer by exact email, then by company email domain.
    const sug: Record<string, any> = {}
    // A request already linked to a customer (quick add, or linked by hand) shows that customer.
    const linkedIds = Array.from(new Set(list.filter(x => x.status === 'Pending' && x.customer_id).map(x => x.customer_id)))
    if (linkedIds.length) {
      const { data: lc } = await sb.from('customers').select('id, company_name, customer_status').in('id', linkedIds).not('is_merged', 'is', true)
      const byId = new Map(((lc || []) as any[]).map(c => [c.id, c]))
      for (const r of list) if (r.status === 'Pending' && r.customer_id && byId.has(r.customer_id)) sug[r.id] = byId.get(r.customer_id)
    }
    for (const r of list.filter(x => x.status === 'Pending' && !sug[x.id])) {
      const { data: byEmail } = await sb.from('customers').select('id, company_name, customer_status').eq('board', 'customer').not('is_merged', 'is', true).ilike('email', r.email).limit(1)
      if (byEmail && byEmail.length) { sug[r.id] = byEmail[0]; continue }
      const dom = String(r.email).split('@')[1] || ''
      if (dom && !/^(gmail|yahoo|hotmail|outlook|icloud|aol|live|msn|me)\./i.test(dom)) {
        const { data: byDom } = await sb.from('customers').select('id, company_name, customer_status').eq('board', 'customer').not('is_merged', 'is', true).ilike('email', `%@${dom}`).limit(1)
        if (byDom && byDom.length) sug[r.id] = byDom[0]
      }
    }
    setPick(p => ({ ...sug, ...p }))
  }, [sb, showAll])
  useEffect(() => { load() }, [load])

  async function invite(r: any) {
    const c = pick[r.id]
    if (!c) { toast('Pick the customer, or add them as a lead or customer, first.'); return }
    if (!confirm(`Invite ${r.email} to the portal for ${c.company_name}?\n\nOnly do this for a current client.`)) return
    setBusy(r.id)
    const { ok, data } = await post('staff-invite', { requestId: r.id, customerId: c.id, email: r.email, name: r.name })
    setBusy(null); toast(ok ? `Invitation sent to ${r.email}.` : (data.error || 'Could not send the invitation.')); if (ok) load()
  }
  // Quick add: create the Lead or Active Customer from the request and link it. No email goes out.
  async function quickAdd(r: any, as: 'lead' | 'customer', force = false) {
    setBusy(r.id)
    const { ok, data } = await post('staff-request-quick-add', { requestId: r.id, as, force })
    setBusy(null)
    if (data?.duplicates?.length) { setDupes(d => ({ ...d, [r.id]: { as, list: data.duplicates } })); return }
    if (!ok || !data?.customer) { toast(data?.error || 'Could not add the customer.'); return }
    setDupes(d => { const n = { ...d }; delete n[r.id]; return n })
    setPick(p => ({ ...p, [r.id]: data.customer }))
    toast(data.created ? `${data.customer.company_name} added as ${data.customer.customer_status}. Approve and send invite when ready.` : `Linked to ${data.customer.company_name}.`)
  }
  async function linkExisting(r: any, c: any) {
    setBusy(r.id)
    const { ok, data } = await post('staff-request-quick-add', { requestId: r.id, mode: 'link', customerId: c.id })
    setBusy(null)
    if (!ok) { toast(data?.error || 'Could not link.'); return }
    setDupes(d => { const n = { ...d }; delete n[r.id]; return n })
    setPick(p => ({ ...p, [r.id]: data.customer || c }))
    toast(`Linked to ${c.company_name}.`)
  }
  async function decline(r: any) {
    const notify = confirm(`Decline the request from ${r.company}?\n\nOK = decline and email them a polite note.\nCancel = keep it.`)
    if (!notify) return
    setBusy(r.id)
    const { ok, data } = await post('staff-request-decline', { requestId: r.id, notify: true })
    setBusy(null); toast(ok ? 'Request declined.' : (data.error || 'Could not update.')); if (ok) load()
  }

  return (
    <div className="space-y-3 mb-8">
      <div className="flex items-center justify-between">
        <h3 className="font-bold text-[#1A1D2E]">Access requests</h3>
        <button onClick={() => setShowAll(v => !v)} className="text-xs font-semibold" style={{ color: GREEN }}>{showAll ? 'Show pending only' : 'Show all'}</button>
      </div>
      {rows.length === 0 && <div className={`${card} p-6 text-center text-sm text-gray-400`}>No access requests waiting. Requests from the portal sign-in page show up here.</div>}
      {rows.map(r => (
        <div key={r.id} className={`${card} p-4`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-bold text-[#1A1D2E]">{r.company}</p>
              <p className="text-xs text-gray-500">{r.name}{r.title ? ` · ${r.title}` : ''} · {r.email}{r.phone ? ` · ${r.phone}` : ''}</p>
              {r.account_ref && <p className="text-xs text-gray-600 mt-1">Reference: <b>{r.account_ref}</b></p>}
              {r.message && <p className="text-xs text-gray-600 mt-1 whitespace-pre-wrap">{r.message}</p>}
              <p className="text-[11px] text-gray-400 mt-1">{fmt(r.created_at)}{r.status !== 'Pending' ? ` · ${r.status}${r.reviewed_by ? ' by ' + r.reviewed_by : ''}` : ''}</p>
            </div>
            {r.status === 'Pending' && (
              <div className="w-full sm:w-80 space-y-2">
                {pick[r.id]
                  ? <div className="text-xs flex items-center justify-between gap-2 rounded-lg border border-[#CDE9DA] bg-[#F0FBF5] px-3 py-2"><span>Customer: <a href={`/sales/customers?item=${pick[r.id].id}`} target="_blank" rel="noreferrer" className="font-bold" style={{ color: GREEN }}>{pick[r.id].company_name}</a> <span className="text-gray-400">{pick[r.id].customer_status}</span></span><button onClick={() => setPick(p => { const n = { ...p }; delete n[r.id]; return n })} className="text-gray-400 hover:text-gray-600">Change</button></div>
                  : <>
                    <CustomerPicker sb={sb} onPick={c => setPick(p => ({ ...p, [r.id]: c }))} />
                    {dupes[r.id]
                      ? <div className="text-xs rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 space-y-1.5">
                          <p className="font-semibold text-amber-800">Possible match already in the ERP:</p>
                          {dupes[r.id].list.map(c => (
                            <div key={c.id} className="flex items-center justify-between gap-2">
                              <span className="min-w-0 truncate">{c.company_name} <span className="text-gray-400">{c.customer_status}{c.email ? ` · ${c.email}` : ''}</span></span>
                              <button disabled={busy === r.id} onClick={() => linkExisting(r, c)} className="shrink-0 font-semibold underline" style={{ color: GREEN }}>Use this</button>
                            </div>
                          ))}
                          <div className="flex gap-3 pt-1">
                            <button disabled={busy === r.id} onClick={() => quickAdd(r, dupes[r.id].as, true)} className="font-semibold text-amber-800 underline">Create new {dupes[r.id].as === 'customer' ? 'customer' : 'lead'} anyway</button>
                            <button onClick={() => setDupes(d => { const n = { ...d }; delete n[r.id]; return n })} className="text-gray-500">Cancel</button>
                          </div>
                        </div>
                      : <div className="flex gap-2">
                          <button disabled={busy === r.id} onClick={() => quickAdd(r, 'lead')} className="flex-1 text-xs font-semibold rounded-lg px-3 py-2 border disabled:opacity-40" style={{ borderColor: GREEN, color: GREEN }}>+ Add as lead</button>
                          <button disabled={busy === r.id} onClick={() => quickAdd(r, 'customer')} className="flex-1 text-xs font-semibold rounded-lg px-3 py-2 border disabled:opacity-40" style={{ borderColor: GREEN, color: GREEN }}>+ Add as customer</button>
                        </div>}
                  </>}
                <div className="flex gap-2">
                  <button disabled={busy === r.id || !pick[r.id]} onClick={() => invite(r)} className="flex-1 text-xs font-semibold rounded-lg px-3 py-2 text-white disabled:opacity-40" style={{ background: GREEN }}>Approve and send invite</button>
                  <button disabled={busy === r.id} onClick={() => decline(r)} className="text-xs font-semibold rounded-lg px-3 py-2 border border-[#E4E6EE] text-gray-600">Decline</button>
                </div>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

function Signups({ sb, toast }: { sb: Sb; toast: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([])
  const [custMap, setCustMap] = useState<Record<string, any>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [filter, setFilter] = useState<'pending' | 'all'>('pending')
  const load = useCallback(async () => {
    const { data } = await sb.from('portal_clients').select('id, customer_id, name, company_name, email, phone, title, signup_source, email_verified_at, approved_at, approved_by, onboarding, onboarding_submitted_at, created_at, is_active').order('created_at', { ascending: false }).limit(300)
    const list = (data || []) as any[]
    setRows(list)
    const ids = Array.from(new Set(list.map(r => r.customer_id).filter(Boolean)))
    if (ids.length) { const { data: cs } = await sb.from('customers').select('id, company_name, customer_status, lead_source').in('id', ids); const m: any = {}; (cs || []).forEach((c: any) => { m[c.id] = c }); setCustMap(m) }
  }, [sb])
  useEffect(() => { load() }, [load])
  // Invite-only: old self sign-ups are switched off and moved to Access requests, so only show live accounts.
  const shown = rows.filter(r => r.is_active && (filter === 'all' || !r.approved_at))

  async function approve(r: any, yes = true) {
    setBusy(r.id); const { ok, data } = await post('staff-approve', { clientId: r.id, approve: yes }); setBusy(null)
    toast(ok ? (yes ? `Approved ${r.company_name || r.email}. They were emailed.` : 'Approval removed.') : (data.error || 'Could not update.')); if (ok) load()
  }
  async function link(r: any, c: any) {
    setBusy(r.id); const { ok, data } = await post('staff-link', { clientId: r.id, customerId: c.id }); setBusy(null)
    toast(ok ? `Linked to ${c.company_name}.` : (data.error || 'Could not link.')); if (ok) load()
  }
  async function openFile(path: string) {
    const { data } = await sb.storage.from('erp-files').createSignedUrl(path, 600)
    if (data?.signedUrl) window.open(data.signedUrl, '_blank')
  }

  return (
    <div className="space-y-3">
      <AccessRequests sb={sb} toast={toast} />
      <h3 className="font-bold text-[#1A1D2E]">Portal accounts</h3>
      <div className="flex gap-2">{(['pending', 'all'] as const).map(f => <button key={f} onClick={() => setFilter(f)} className={`text-xs font-semibold rounded-lg px-3 py-1.5 ${filter === f ? 'text-white' : 'bg-white border border-[#E4E6EE] text-gray-500'}`} style={filter === f ? { background: GREEN } : {}}>{f === 'pending' ? `Needs approval (${rows.filter(r => r.is_active && !r.approved_at).length})` : `All active accounts (${rows.filter(r => r.is_active).length})`}</button>)}</div>
      {shown.length === 0 && <div className={`${card} p-8 text-center text-sm text-gray-400`}>No accounts waiting for approval.</div>}
      {shown.map(r => {
        const c = r.customer_id ? custMap[r.customer_id] : null
        const ob = r.onboarding || {}
        return (
          <div key={r.id} className={`${card} p-4`}>
            <div className="flex flex-wrap items-start gap-3 justify-between">
              <div className="min-w-0">
                <p className="font-bold text-[#1A1D2E]">{r.company_name || c?.company_name || r.email}</p>
                <p className="text-xs text-gray-500">{r.name}{r.title ? ` · ${r.title}` : ''} · {r.email}{r.phone ? ` · ${r.phone}` : ''}</p>
                <div className="flex flex-wrap gap-1.5 mt-1.5 text-[11px] font-semibold">
                  <span className={`rounded-full px-2 py-0.5 ${r.signup_source === 'self' ? 'bg-blue-50 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>{r.signup_source === 'self' ? 'Self sign-up' : 'Staff created'} · {fmtDay(r.created_at)}</span>
                  <span className={`rounded-full px-2 py-0.5 ${r.email_verified_at ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{r.email_verified_at ? 'Email confirmed' : 'Email not confirmed'}</span>
                  <span className={`rounded-full px-2 py-0.5 ${r.onboarding_submitted_at ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-500'}`}>{r.onboarding_submitted_at ? `Onboarding ${fmtDay(r.onboarding_submitted_at)}` : 'Onboarding not sent'}</span>
                  <span className={`rounded-full px-2 py-0.5 ${r.approved_at ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>{r.approved_at ? `Approved${r.approved_by ? ' · ' + r.approved_by : ''}` : 'Pending approval'}</span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setOpen(open === r.id ? null : r.id)} className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] text-gray-600">{open === r.id ? 'Hide details' : 'Review'}</button>
                {r.approved_at ? <button disabled={busy === r.id} onClick={() => approve(r, false)} className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] text-gray-500">Unapprove</button>
                  : <button disabled={busy === r.id || !r.customer_id} onClick={() => approve(r)} className="text-xs font-semibold rounded-lg px-3 py-1.5 text-white disabled:opacity-40" style={{ background: GREEN }} title={r.customer_id ? '' : 'Link a customer first'}>Approve ordering</button>}
                <a href={`/api/portal/impersonate?clientId=${r.id}`} target="_blank" rel="noreferrer" className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE]" style={{ color: GREEN }}>View portal ↗</a>
              </div>
            </div>
            <div className="mt-3 grid sm:grid-cols-[1fr_280px] gap-3 items-start">
              <p className="text-xs text-gray-600">ERP customer: {c ? <><a href={`/sales/customers?item=${r.customer_id}`} className="font-semibold" style={{ color: GREEN }}>{c.company_name}</a> <span className="text-gray-400">({c.customer_status}{c.lead_source === 'Client portal' ? ', created by sign-up' : ''})</span></> : <span className="text-amber-700 font-semibold">not linked yet</span>}
                {ob.suggested_customer_id && <><br /><span className="text-blue-700">Same email domain as existing customer <b>{ob.suggested_customer_name}</b>.</span> <button onClick={() => link(r, { id: ob.suggested_customer_id, company_name: ob.suggested_customer_name })} className="font-semibold underline" style={{ color: GREEN }}>Link to it</button></>}
              </p>
              <CustomerPicker sb={sb} onPick={cu => link(r, cu)} />
            </div>
            {open === r.id && (
              <div className="mt-3 border-t border-[#F1F3F9] pt-3">
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5 text-xs">
                  {OB_LABELS.filter(([k]) => ob[k] && (!Array.isArray(ob[k]) || ob[k].length)).map(([k, l]) => <div key={k}><span className="text-gray-400">{l}</span><br /><span className="text-gray-800 whitespace-pre-wrap">{Array.isArray(ob[k]) ? ob[k].join(', ') : String(ob[k])}</span></div>)}
                  {(['liftgate', 'appointment', 'residential', 'will_call'] as const).filter(k => ob[k]).length > 0 && <div><span className="text-gray-400">Delivery</span><br />{(['liftgate', 'appointment', 'residential', 'will_call'] as const).filter(k => ob[k]).map(k => ({ liftgate: 'Liftgate', appointment: 'Appointment', residential: 'Residential', will_call: 'Will call' } as any)[k]).join(', ')}</div>}
                </div>
                {(ob.trade_refs || []).filter((t: any) => t.company).length > 0 && <div className="mt-3 text-xs"><p className="text-gray-400">Trade references</p>{ob.trade_refs.filter((t: any) => t.company).map((t: any, i: number) => <p key={i}>{t.company} · {t.contact} · {t.phone} · {t.email}</p>)}</div>}
                {(ob.files || []).length > 0 && <div className="mt-3 text-xs"><p className="text-gray-400">Documents</p>{ob.files.map((f: any) => <p key={f.path}><button onClick={() => openFile(f.path)} className="font-semibold hover:underline" style={{ color: GREEN }}> {f.slot}: {f.name}</button></p>)}</div>}
                {!Object.keys(ob).length && <p className="text-xs text-gray-400">No onboarding details yet.</p>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function Orders({ sb, toast }: { sb: Sb; toast: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState<'Submitted' | 'all'>('Submitted')
  const [busy, setBusy] = useState<string | null>(null)
  const load = useCallback(async () => {
    let q = sb.from('portal_order_requests').select('*').order('created_at', { ascending: false }).limit(200)
    if (filter !== 'all') q = q.eq('status', filter)
    const { data } = await q
    const list = (data || []) as any[]; setRows(list)
    const ids = Array.from(new Set(list.map(r => r.customer_id).filter(Boolean)))
    if (ids.length) { const { data: cs } = await sb.from('customers').select('id, company_name').in('id', ids); const m: any = {}; (cs || []).forEach((c: any) => { m[c.id] = c.company_name }); setNames(m) }
  }, [sb, filter])
  useEffect(() => { load() }, [load])
  async function convert(r: any) {
    if (!confirm(`Create a sales order from ${r.request_number}? It lands in the order pipeline as "New Order" with the PO attached.`)) return
    setBusy(r.id); const { ok, data } = await post('order-convert', { id: r.id }); setBusy(null)
    toast(ok ? `Created SO ${data.order_number}. The client was emailed.` : (data.error || 'Could not convert.')); if (ok) load()
  }
  async function decline(r: any) {
    const reason = prompt('Tell the client what needs to change (they will be emailed):') ; if (reason === null) return
    setBusy(r.id); const { ok, data } = await post('order-decline', { id: r.id, reason }); setBusy(null)
    toast(ok ? 'Declined and client notified.' : (data.error || 'Could not decline.')); if (ok) load()
  }
  async function openPo(path: string) { const { data } = await sb.storage.from('erp-files').createSignedUrl(path, 600); if (data?.signedUrl) window.open(data.signedUrl, '_blank') }
  async function downloadPo(r: any) { const n = dlName(r.po_file_name || `PO ${r.request_number}`, r.po_storage_path); const { data } = await sb.storage.from('erp-files').createSignedUrl(r.po_storage_path, 600, { download: n }); if (data?.signedUrl) saveUrl(data.signedUrl); else toast('Could not download the file.') }
  return (
    <div className="space-y-3">
      <div className="flex gap-2">{(['Submitted', 'all'] as const).map(f => <button key={f} onClick={() => setFilter(f)} className={`text-xs font-semibold rounded-lg px-3 py-1.5 ${filter === f ? 'text-white' : 'bg-white border border-[#E4E6EE] text-gray-500'}`} style={filter === f ? { background: GREEN } : {}}>{f === 'Submitted' ? 'To process' : 'All'}</button>)}</div>
      {rows.length === 0 && <div className={`${card} p-8 text-center text-sm text-gray-400`}>{filter === 'Submitted' ? 'No portal orders waiting.' : 'No portal orders yet.'}</div>}
      {rows.map(r => (
        <div key={r.id} className={`${card} p-4`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-bold text-[#1A1D2E]">{names[r.customer_id] || 'Customer'} · {r.request_number}{r.po_number ? ` · PO ${r.po_number}` : ''}</p>
              <p className="text-xs text-gray-500">Placed {fmt(r.created_at)}{r.requested_ship_date ? ` · ship by ${fmtDay(r.requested_ship_date)}` : ''} · <b>{r.status}</b>{r.converted_by ? ` by ${r.converted_by}` : ''}</p>
            </div>
            <div className="flex gap-2">
              {r.po_storage_path && <button onClick={() => openPo(r.po_storage_path)} className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE]" style={{ color: GREEN }}> Open PO</button>}
              {r.po_storage_path && <button onClick={() => downloadPo(r)} className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE]" style={{ color: GREEN }}>Download PO</button>}
              {r.status === 'Submitted' && <><button disabled={busy === r.id} onClick={() => decline(r)} className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] text-gray-500">Decline</button>
                <button disabled={busy === r.id} onClick={() => convert(r)} className="text-xs font-semibold rounded-lg px-3 py-1.5 text-white" style={{ background: GREEN }}>{busy === r.id ? 'Creating…' : 'Create sales order'}</button></>}
              {r.sales_order_id && <a href={`/sales/orders?item=${r.sales_order_id}`} className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE]" style={{ color: GREEN }}>Open SO</a>}
            </div>
          </div>
          {(r.lines || []).length > 0 && <table className="w-full text-xs mt-3"><tbody>{r.lines.map((l: any, i: number) => <tr key={i} className="border-t border-[#F3F4F8]"><td className="py-1 font-semibold w-28">{l.sku}</td><td>{l.description}</td><td className="text-right">{Number(l.quantity).toLocaleString('en-US')} {l.unit || ''}</td><td className="text-right text-gray-400 w-24">{l.last_price != null ? '$' + Number(l.last_price).toFixed(4).replace(/0{1,2}$/, '') + ' last' : ''}</td></tr>)}</tbody></table>}
          {(r.ship_to || r.delivery_notes || r.notes) && <p className="text-xs text-gray-600 mt-2 whitespace-pre-wrap">{r.ship_to ? `Ship to: ${r.ship_to}\n` : ''}{r.delivery_notes ? `Delivery: ${r.delivery_notes}\n` : ''}{r.notes || ''}</p>}
        </div>
      ))}
    </div>
  )
}

function Calls({ sb, toast }: { sb: Sb; toast: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const load = useCallback(async () => {
    const { data } = await sb.from('portal_bookings').select('*').neq('status', 'Cancelled').or(`start_at.gte.${new Date(Date.now() - 86400000).toISOString()},start_at.is.null`).order('start_at', { ascending: true, nullsFirst: true }).limit(200)
    const list = (data || []) as any[]; setRows(list)
    const ids = Array.from(new Set(list.map(r => r.portal_client_id)))
    if (ids.length) { const { data: cs } = await sb.from('portal_clients').select('id, company_name, name, email').in('id', ids); const m: any = {}; (cs || []).forEach((c: any) => { m[c.id] = `${c.company_name || c.email} (${c.name || c.email})` }); setNames(m) }
  }, [sb])
  useEffect(() => { load() }, [load])
  async function confirmTime(r: any, start: string) {
    const { ok, data } = await post('booking-confirm', { id: r.id, start })
    toast(ok ? `Confirmed. ${data.invite_sent ? 'Outlook invite sent.' : 'Calendar not connected: the client was emailed; add it to your calendar.'}` : (data.error || 'Could not confirm.')); if (ok) load()
  }
  return (
    <div className="space-y-3">
      {rows.length === 0 && <div className={`${card} p-8 text-center text-sm text-gray-400`}>No upcoming calls.</div>}
      {rows.map(r => (
        <div key={r.id} className={`${card} p-4`}>
          <div className="flex flex-wrap justify-between gap-2">
            <div><p className="font-bold text-[#1A1D2E]">{r.topic}</p><p className="text-xs text-gray-500">{names[r.portal_client_id] || 'Client'}</p></div>
            <span className={`text-[11px] font-semibold rounded-full px-2 py-0.5 h-fit ${r.status === 'Confirmed' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>{r.status}</span>
          </div>
          {r.status === 'Confirmed' ? (
            <p className="text-sm mt-2">{fmt(r.start_at)} {r.zoom_join_url && <a href={r.zoom_join_url} target="_blank" rel="noreferrer" className="ml-2 font-semibold" style={{ color: GREEN }}>Zoom</a>} {!r.outlook_event_id && <span className="text-xs text-amber-700 ml-2">not on Outlook calendar</span>}</p>
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">{(r.preferred_times || []).map((t: string) => <button key={t} onClick={() => confirmTime(r, t)} className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] hover:border-[#037f4c]">Confirm {fmt(t)}</button>)}</div>
          )}
          {r.notes && <p className="text-xs text-gray-600 mt-2 whitespace-pre-wrap">{r.notes}</p>}
        </div>
      ))}
    </div>
  )
}

function Docs({ sb, toast, me }: { sb: Sb; toast: (m: string) => void; me: string }) {
  // Documents are per customer: each client sees only what we shared with them and what they uploaded.
  const [rows, setRows] = useState<any[]>([])
  const [accounts, setAccounts] = useState<{ customer_id: string; label: string }[]>([])
  const [filter, setFilter] = useState('')
  const [f, setF] = useState<any>({ customer_id: '', name: '', category: 'Company', description: '', url: '' })
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const [{ data: d }, { data: pc }] = await Promise.all([
      sb.from('portal_shared_documents').select('*').not('customer_id', 'is', null).order('created_at', { ascending: false }),
      sb.from('portal_clients').select('customer_id, company_name, name, is_active').not('customer_id', 'is', null),
    ])
    setRows(d || [])
    const seen = new Map<string, string>()
    ;((pc as any[]) || []).forEach(c => { if (!seen.has(c.customer_id)) seen.set(c.customer_id, c.company_name || c.name || 'Client') })
    setAccounts(Array.from(seen, ([customer_id, label]) => ({ customer_id, label })).sort((x, y) => x.label.localeCompare(y.label)))
  }, [sb])
  useEffect(() => { load() }, [load])
  const labelOf = (id: string) => accounts.find(a => a.customer_id === id)?.label || 'Client'
  async function add() {
    if (!f.customer_id) { toast('Pick the client this document is for.'); return }
    if (!f.name.trim() || (!file && !f.url.trim())) { toast('Add a name and a file or link.'); return }
    setBusy(true)
    try {
      let storage_path: string | null = null
      if (file) {
        storage_path = `portal-shared/${f.customer_id}/${Date.now()}_${file.name.replace(/[^A-Za-z0-9._-]+/g, '_')}`
        const { error } = await sb.storage.from('erp-files').upload(storage_path, file, { upsert: false, contentType: file.type || 'application/octet-stream' })
        if (error) { toast('Upload failed: ' + error.message); return }
      }
      const { error } = await sb.from('portal_shared_documents').insert({ customer_id: f.customer_id, name: f.name.trim(), category: f.category, description: f.description.trim() || null, url: file ? null : f.url.trim(), storage_path, created_by: me, sort: 100 })
      if (error) { toast(error.message); return }
      toast(`Shared with ${labelOf(f.customer_id)} only.`)
      setF({ ...f, name: '', description: '', url: '' }); setFile(null); load()
    } finally { setBusy(false) }
  }
  async function toggle(d: any) { await sb.from('portal_shared_documents').update({ is_active: !d.is_active }).eq('id', d.id); load() }
  async function open(d: any) {
    if (d.url) { window.open(d.url, '_blank'); return }
    const { data } = await sb.storage.from('erp-files').createSignedUrl(d.storage_path, 600)
    if (data?.signedUrl) window.open(data.signedUrl, '_blank'); else toast('Could not open the file.')
  }
  async function download(d: any) {
    if (d.url) { window.open(d.url, '_blank'); return }
    const { data } = await sb.storage.from('erp-files').createSignedUrl(d.storage_path, 600, { download: dlName(d.name, d.storage_path) })
    if (data?.signedUrl) saveUrl(data.signedUrl); else toast('Could not download the file.')
  }
  const shown = rows.filter(r => !filter || r.customer_id === filter)
  return (
    <div className="space-y-3">
      <div className={`${card} p-4 space-y-2`}>
        <p className="text-sm font-bold text-[#1A1D2E]">Share a document with one client</p>
        <p className="text-xs text-gray-500">Only that client sees it in their portal. Nothing here is shared with every client.</p>
        <div className="grid sm:grid-cols-3 gap-2">
          <select className={inp} value={f.customer_id} onChange={e => setF({ ...f, customer_id: e.target.value })}><option value="">Client…</option>{accounts.map(a => <option key={a.customer_id} value={a.customer_id}>{a.label}</option>)}</select>
          <input className={inp} placeholder="Name (e.g. Signed price agreement)" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
          <select className={inp} value={f.category} onChange={e => setF({ ...f, category: e.target.value })}>{['Company', 'Certifications', 'Spec sheets', 'Forms', 'Agreements', 'Artwork'].map(c => <option key={c}>{c}</option>)}</select>
          <input className={inp} placeholder="Short description" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
          <input type="file" className="text-xs" onChange={e => setFile(e.target.files?.[0] || null)} />
          <input className={inp} placeholder="…or a link" value={f.url} onChange={e => setF({ ...f, url: e.target.value })} disabled={!!file} />
        </div>
        <div className="flex justify-end"><button onClick={add} disabled={busy} className="text-sm font-semibold rounded-lg px-4 py-2 text-white disabled:opacity-50" style={{ background: GREEN }}>{busy ? 'Saving…' : 'Share with client'}</button></div>
      </div>
      <div className="flex items-center gap-2"><span className="text-xs text-gray-500">Show</span><select className={`${inp} max-w-xs`} value={filter} onChange={e => setFilter(e.target.value)}><option value="">All clients</option>{accounts.map(a => <option key={a.customer_id} value={a.customer_id}>{a.label}</option>)}</select></div>
      <div className={`${card} divide-y divide-[#F1F3F9]`}>
        {shown.map(d => (
          <div key={d.id} className="flex items-center gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <p className={`text-sm font-semibold ${d.is_active ? 'text-[#1A1D2E]' : 'text-gray-400 line-through'}`}>{d.name}</p>
              <p className="text-[11px] text-gray-400">{labelOf(d.customer_id)} · {d.uploaded_by_client ? <span className="text-amber-600 font-semibold">uploaded by client</span> : 'shared by us'} · {d.category}{d.description ? ' · ' + d.description : ''}</p>
            </div>
            <button onClick={() => open(d)} className="text-xs font-semibold hover:underline" style={{ color: GREEN }}>Open</button>
            <button onClick={() => download(d)} className="text-xs font-semibold hover:underline" style={{ color: GREEN }}>Download</button>
            <button onClick={() => toggle(d)} className="text-xs font-semibold text-gray-500 hover:underline">{d.is_active ? 'Hide' : 'Show'}</button>
          </div>
        ))}
        {shown.length === 0 && <p className="px-4 py-6 text-center text-sm text-gray-400">No documents yet.</p>}
      </div>
    </div>
  )
}

export default function ClientPortalOps({ view, me }: { view: 'signups' | 'orders' | 'calls' | 'docs'; me: string }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [msg, setMsg] = useState('')
  const toast = useCallback((m: string) => { setMsg(m); setTimeout(() => setMsg(''), 5000) }, [])
  return (
    <div>
      {msg && <div className="fixed top-4 right-4 z-[70] bg-[#1A1D2E] text-white text-sm font-medium px-4 py-2.5 rounded-lg shadow-lg max-w-sm">{msg}</div>}
      {view === 'signups' && <Signups sb={sb} toast={toast} />}
      {view === 'orders' && <Orders sb={sb} toast={toast} />}
      {view === 'calls' && <Calls sb={sb} toast={toast} />}
      {view === 'docs' && <Docs sb={sb} toast={toast} me={me} />}
    </div>
  )
}

// Counts for tab badges
export function usePortalOpsCounts() {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [c, setC] = useState({ signups: 0, orders: 0, calls: 0 })
  useEffect(() => {
    Promise.all([
      sb.from('portal_access_requests').select('id', { count: 'exact', head: true }).eq('status', 'Pending'),
      sb.from('portal_order_requests').select('id', { count: 'exact', head: true }).eq('status', 'Submitted'),
      sb.from('portal_bookings').select('id', { count: 'exact', head: true }).eq('status', 'Requested'),
    ]).then(([a, b, d]) => setC({ signups: a.count || 0, orders: b.count || 0, calls: d.count || 0 }))
  }, [sb])
  return c
}
