'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'
import ClientPortalOps, { usePortalOpsCounts } from '@/components/portal/ClientPortalOps'
import PortalNdaAdmin from '@/components/portal/PortalNdaAdmin'
import PortalCatalogAdmin from '@/components/portal/PortalCatalogAdmin'
import PortalSampleSettings from '@/components/portal/PortalSampleSettings'

const GREEN = '#037f4c'
const PORTAL_URL = 'https://portal.byndgrn.com/portal'
const fmtWhen = (d: string | null) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'

interface Client { id: string; customer_id: string | null; name: string | null; company_name: string | null; email: string; is_active: boolean; last_login_at: string | null; created_at: string; notify_emails?: string[] | null }
interface Msg { id: string; portal_client_id: string; author_name: string | null; author_email: string | null; content: string; record_label: string | null; is_read: boolean; created_at: string; customer_id: string | null }
const DEFAULT_NOTIFY = 'rudyp@beyondgreenbiotech.com'
interface Customer { id: string; company_name: string }

/* ── Account modal ── */
function ClientModal({ open, onClose, onSaved, sb, me, editing }: { open: boolean; onClose: () => void; onSaved: () => void; sb: ReturnType<typeof createSupabaseBrowserClient>; me: string; editing: Client | null }) {
  const [form, setForm] = useState<any>({ name: '', company_name: '', email: '', customer_id: '', password: '' })
  const [custQ, setCustQ] = useState(''); const [custResults, setCustResults] = useState<Customer[]>([]); const [custOpen, setCustOpen] = useState(false)
  const [saving, setSaving] = useState(false); const [error, setError] = useState('')
  const [staff, setStaff] = useState<{ email: string; name: string }[]>([])
  const [notify, setNotify] = useState<string[]>([])
  useEffect(() => { if (!open) return; sb.from('user_profiles').select('email, full_name').eq('is_active', true).order('full_name').then(({ data }) => setStaff(((data as any[]) || []).filter(u => u.email).map(u => ({ email: String(u.email).toLowerCase(), name: u.full_name || u.email })))) }, [open, sb])

  useEffect(() => {
    if (!open) return; setError('')
    if (editing) { setForm({ name: editing.name || '', company_name: editing.company_name || '', email: editing.email, customer_id: editing.customer_id || '', password: '' }); setCustQ(editing.company_name || ''); setNotify((editing.notify_emails && editing.notify_emails.length ? editing.notify_emails : [DEFAULT_NOTIFY]).map(e => e.toLowerCase())) }
    else { setForm({ name: '', company_name: '', email: '', customer_id: '', password: '' }); setCustQ(''); setNotify([DEFAULT_NOTIFY]) }
  }, [open, editing])

  useEffect(() => {
    if (!custOpen || custQ.trim().length < 2) { setCustResults([]); return }
    let alive = true
    sb.from('customers').select('id, company_name').ilike('company_name', `%${custQ.trim()}%`).order('company_name').limit(20).then(({ data }) => { if (alive) setCustResults((data as Customer[]) || []) })
    return () => { alive = false }
  }, [custQ, custOpen, sb])

  async function save(e: React.FormEvent) {
    e.preventDefault(); setError('')
    if (!form.customer_id) { setError('Link a customer — the portal mirrors that customer’s shared orders and quotes.'); return }
    if (!form.email.trim()) { setError('Email is required.'); return }
    if (!notify.length) { setError('Pick at least one team member to notify about this client\u2019s messages.'); return }
    if (!editing) {
      // New clients are invited: the account is linked + approved and they set their own password from the email.
      setSaving(true)
      try {
        const r = await fetch('/api/portal/self/staff-invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: form.customer_id, email: form.email.trim(), name: form.name.trim() }) })
        const j = await r.json().catch(() => ({}))
        if (!r.ok) { setError(j.error || 'Could not send the invitation.'); return }
        if (j.clientId) await sb.from('portal_clients').update({ notify_emails: notify }).eq('id', j.clientId)
        onClose(); onSaved()
      } finally { setSaving(false) }
      return
    }
    if (form.password && form.password.length < 6) { setError('Password must be at least 6 characters.'); return }
    setSaving(true)
    try {
      let id = editing?.id
      const row = { name: form.name.trim() || null, company_name: form.company_name.trim() || null, email: form.email.trim(), customer_id: form.customer_id || null, notify_emails: notify }
      if (editing) { const { error } = await sb.from('portal_clients').update({ ...row, updated_at: new Date().toISOString() }).eq('id', editing.id); if (error) { setError(error.message); return } }
      else { const { data, error } = await sb.from('portal_clients').insert({ ...row, created_by: me, signup_source: 'staff', approved_at: new Date().toISOString(), approved_by: me || 'staff' }).select('id').single(); if (error) { setError(error.message.includes('duplicate') ? 'An account with that email already exists.' : error.message); return } id = (data as any).id }
      if (form.password.trim() && id) { const { error: pe } = await sb.rpc('portal_set_password', { p_id: id, p_password: form.password }); if (pe) { setError('Saved, but password could not be set: ' + pe.message); return } }
      onClose(); onSaved()
    } finally { setSaving(false) }
  }

  if (!open) return null
  const inp = 'w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#037f4c]/40'
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: 'rgba(26,32,53,0.5)' }} >
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 text-white rounded-t-2xl" style={{ background: GREEN }}>
          <h2 className="font-bold text-lg">{editing ? 'Edit client account' : 'Invite a client'}</h2>
          <button onClick={onClose} className="text-white/80 hover:text-white text-2xl leading-none">&times;</button>
        </div>
        <form onSubmit={save} className="p-6 space-y-4">
          {error && <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-2 rounded text-sm">{error}</div>}
          <label className="block relative"><span className="text-xs font-medium text-gray-600">Customer *</span>
            <input className={inp} value={custQ || (form.customer_id ? '(linked)' : '')} placeholder="Search customers…"
              onChange={e => { setCustQ(e.target.value); setCustOpen(true); setForm((f: any) => ({ ...f, customer_id: '' })) }}
              onFocus={() => setCustOpen(true)} onBlur={() => setTimeout(() => setCustOpen(false), 150)} />
            {form.customer_id && <span className="absolute right-3 top-8 text-[11px] font-semibold text-emerald-600">linked ✓</span>}
            {custOpen && custResults.length > 0 && (
              <div className="absolute z-20 mt-1 left-0 right-0 max-h-52 overflow-auto bg-white border border-[#E4E6EE] rounded-lg shadow-lg">
                {custResults.map(c => (<button type="button" key={c.id} onMouseDown={e => e.preventDefault()} onClick={() => { setForm((f: any) => ({ ...f, customer_id: c.id, company_name: f.company_name || c.company_name })); setCustQ(c.company_name); setCustOpen(false) }} className="block w-full text-left px-3 py-2 text-sm hover:bg-gray-50 truncate">{c.company_name}</button>))}
              </div>
            )}
            <span className="text-[11px] text-gray-400">The portal shows only the orders/quotes you toggle on for this customer.</span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="text-xs font-medium text-gray-600">Company (portal header)</span><input className={inp} value={form.company_name} onChange={e => setForm((f: any) => ({ ...f, company_name: e.target.value }))} placeholder="Acme Foods" /></label>
            <label className="block"><span className="text-xs font-medium text-gray-600">Contact name</span><input className={inp} value={form.name} onChange={e => setForm((f: any) => ({ ...f, name: e.target.value }))} placeholder="Jane Doe" /></label>
          </div>
          <label className="block"><span className="text-xs font-medium text-gray-600">Login email *</span><input type="email" className={inp} value={form.email} onChange={e => setForm((f: any) => ({ ...f, email: e.target.value }))} placeholder="jane@acme.com" /></label>
          {editing ? <label className="block"><span className="text-xs font-medium text-gray-600">{editing ? 'Reset password (leave blank to keep)' : 'Password *'}</span><input className={inp} value={form.password} onChange={e => setForm((f: any) => ({ ...f, password: e.target.value }))} placeholder={editing ? '••••••••' : 'Set a password'} /></label> : <p className="text-[12px] text-gray-500 bg-[#F0FBF5] border border-[#CDE9DA] rounded-lg px-3 py-2">They get an invitation email with a secure link to set their own password (valid 7 days). Only invite current clients.</p>}
          <div className="block">
            <span className="text-xs font-medium text-gray-600">Team members notified of this client&rsquo;s messages</span>
            <p className="text-[11px] text-gray-400 mb-1.5">They get an email for every message or comment this client sends, with a button to reply. Clients never see these names.</p>
            <div className="max-h-44 overflow-y-auto border border-[#E4E6EE] rounded-lg divide-y divide-[#F1F2F6]">
              {Array.from(new Set([...staff.map(s => s.email), ...notify])).map(email => {
                const st = staff.find(s => s.email === email)
                const on = notify.includes(email)
                return (
                  <label key={email} className="flex items-center gap-2.5 px-3 py-1.5 text-sm cursor-pointer hover:bg-gray-50">
                    <input type="checkbox" checked={on} onChange={() => setNotify(n => on ? n.filter(x => x !== email) : [...n, email])} className="accent-[#037f4c]" />
                    <span className="font-medium text-[#1A1D2E]">{st?.name || email}</span><span className="text-gray-400 text-xs truncate">{email}</span>
                  </label>
                )
              })}
            </div>
          </div>
          <div className="flex gap-2 pt-2 border-t border-gray-100">
            <button type="submit" disabled={saving} className="flex-1 text-white font-semibold py-2 rounded-lg disabled:opacity-50" style={{ background: GREEN }}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Send invitation'}</button>
            <button type="button" onClick={onClose} className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-800 font-medium py-2 rounded-lg">Cancel</button>
          </div>
        </form>
      </div>
    </div>
  )
}

/* ── Page ── */
export default function ClientPortalsAdmin() {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [clients, setClients] = useState<Client[]>([])
  const [messages, setMessages] = useState<Msg[]>([])
  const [custMap, setCustMap] = useState<Record<string, string>>({})
  const [sharedByCust, setSharedByCust] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [me, setMe] = useState('')
  const [tab, setTab] = useState<'clients' | 'messages' | 'signups' | 'orders' | 'calls' | 'docs' | 'ndas' | 'catalog' | 'samples'>('clients')
  const opsCounts = usePortalOpsCounts()
  useEffect(() => { const t = new URLSearchParams(window.location.search).get('tab'); if (t && ['clients', 'messages', 'signups', 'orders', 'calls', 'docs', 'ndas', 'catalog', 'samples'].includes(t)) setTab(t as any) }, [])
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<Client | null>(null)
  const [copied, setCopied] = useState(false)
  const [sending, setSending] = useState<string | null>(null)
  const [toast, setToast] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const [{ data: cl }, { data: ms }, { data: vso }, { data: vq }] = await Promise.all([
      sb.from('portal_clients').select('id, customer_id, name, company_name, email, is_active, last_login_at, created_at, notify_emails').order('created_at', { ascending: false }),
      sb.from('portal_conversation').select('id, portal_client_id, author_name, author_email, content, record_label, is_read, created_at, customer_id').eq('direction', 'in').order('created_at', { ascending: false }).limit(200),
      sb.from('sales_orders').select('customer_id').eq('client_portal_visible', true),
      sb.from('quotations').select('customer_id').eq('client_portal_visible', true).eq('is_active', true),
    ])
    setClients((cl as Client[]) || [])
    setMessages((ms as Msg[]) || [])
    const sc: Record<string, number> = {}
    ;[...((vso as any[]) || []), ...((vq as any[]) || [])].forEach(r => { if (r.customer_id) sc[r.customer_id] = (sc[r.customer_id] || 0) + 1 })
    setSharedByCust(sc)
    const cids = Array.from(new Set([...((cl as Client[]) || []).map(c => c.customer_id), ...((ms as Msg[]) || []).map(m => m.customer_id)].filter(Boolean))) as string[]
    if (cids.length) { const { data: cs } = await sb.from('customers').select('id, company_name').in('id', cids); const m: Record<string, string> = {}; (cs || []).forEach((c: any) => { m[c.id] = c.company_name }); setCustMap(m) }
    setLoading(false)
  }, [sb])
  useEffect(() => { load(); sb.auth.getUser().then(({ data }) => setMe(data.user?.email || '')) }, [load, sb])

  const unread = messages.filter(m => !m.is_read).length
  async function toggleActive(c: Client) { await sb.from('portal_clients').update({ is_active: !c.is_active, updated_at: new Date().toISOString() }).eq('id', c.id); setClients(cs => cs.map(x => x.id === c.id ? { ...x, is_active: !c.is_active } : x)) }
  async function del(c: Client) { if (!confirm(`Delete the portal account for ${c.company_name || c.email}? Their login is removed (the linked orders/quotes are not affected).`)) return; await sb.from('portal_clients').delete().eq('id', c.id); setClients(cs => cs.filter(x => x.id !== c.id)) }
  async function markRead(m: Msg) { await sb.from('portal_conversation').update({ is_read: true }).eq('id', m.id); setMessages(ms => ms.map(x => x.id === m.id ? { ...x, is_read: true } : x)) }
  async function markAllRead() { await sb.from('portal_conversation').update({ is_read: true }).eq('direction', 'in').eq('is_read', false); setMessages(ms => ms.map(x => ({ ...x, is_read: true }))) }
  function copyLink() { navigator.clipboard?.writeText(PORTAL_URL); setCopied(true); setTimeout(() => setCopied(false), 2000) }
  async function sendAccess(c: Client) {
    if (!c.email) { setToast('This client has no email on file.'); setTimeout(() => setToast(''), 4000); return }
    if (!confirm(`Email portal access to ${c.email}?\n\nThey'll get a secure link to set their password. You get a blind copy.`)) return
    setSending(c.id)
    try {
      const res = await fetch('/api/portal/send-access', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: c.id }) })
      const data = await res.json().catch(() => ({}))
      setToast(res.ok ? `Access email sent to ${c.email}` : (data.error || 'Could not send the email.'))
    } catch { setToast('Could not send the email.') } finally { setSending(null); setTimeout(() => setToast(''), 4000) }
  }
  function openAccount(c: Client | null) { setEditing(c); setModalOpen(true) }
  function closeModal() { setModalOpen(false); setTimeout(() => setEditing(null), 200); load() }

  return (
    <div className="min-h-screen mon-page p-4 sm:p-6 lg:p-8">
      {toast && <div className="fixed top-4 right-4 z-[70] bg-[#1A1D2E] text-white text-sm font-medium px-4 py-2.5 rounded-lg shadow-lg">{toast}</div>}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-3">
        <div>
          <span className="mon-tag" style={{ background: '#037f4c22', color: GREEN }}>🔑 Client Portals</span>
          <h1 className="text-2xl font-bold text-[#1A1D2E] mt-1.5">Client Portals</h1>
          <p className="text-gray-500 text-sm mt-0.5">{loading ? 'Loading…' : `${clients.length} client account${clients.length === 1 ? '' : 's'}`}</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={copyLink} className="text-sm font-semibold rounded-lg px-3 py-2 border border-[#E4E6EE] text-gray-600 hover:bg-gray-50">{copied ? 'Copied ✓' : 'Copy portal link'}</button>
          {clients.length > 0 && <a href={`/api/portal/impersonate?clientId=${(clients.find(c => c.is_active) || clients[0]).id}`} target="_blank" rel="noreferrer" className="font-semibold rounded-lg px-4 py-2 text-sm border border-[#E4E6EE] bg-white mr-2 hover:bg-gray-50" style={{ color: GREEN }} title="Open the portal as any client, read-only, and switch between accounts">Master view ↗</a>}
          <button onClick={() => openAccount(null)} className="text-white font-semibold rounded-lg px-4 py-2 text-sm shadow-sm hover:opacity-90" style={{ background: GREEN }}>+ Invite client</button>
        </div>
      </div>

      <div className="bg-[#F0FBF5] border border-[#CDE9DA] rounded-lg px-4 py-2.5 mb-4 text-[13px] text-[#0F5132]">
        To share a project, open a <strong>Sales Order</strong> or <strong>Quote</strong>, turn on <strong>&ldquo;Show in client portal,&rdquo;</strong> and click <strong>Save changes</strong>. It mirrors to that customer&rsquo;s portal automatically — clients see the status and a progress timeline, never pricing or internal notes. Click <strong>Send access</strong> to email a client a secure sign-in link, and <strong>View portal</strong> to see it exactly as they do. Clients are auto-emailed on key milestones (In Production, Shipped, Delivered). The portal is invite-only: use <strong>+ Invite client</strong> or approve an <strong>Access request</strong>. Client emails never show team names; replies go to info@byndgrn.com and you get a blind copy.
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <button onClick={() => setTab('clients')} className={`text-sm font-semibold rounded-lg px-3 py-1.5 ${tab === 'clients' ? 'text-white' : 'text-gray-500 bg-white border border-[#E4E6EE]'}`} style={tab === 'clients' ? { background: GREEN } : {}}>Accounts</button>
        <button onClick={() => setTab('messages')} className={`text-sm font-semibold rounded-lg px-3 py-1.5 flex items-center gap-1.5 ${tab === 'messages' ? 'text-white' : 'text-gray-500 bg-white border border-[#E4E6EE]'}`} style={tab === 'messages' ? { background: GREEN } : {}}>Messages {unread > 0 && <span className="bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{unread}</span>}</button>
        {([['signups', 'Access requests', opsCounts.signups], ['orders', 'Portal orders', opsCounts.orders], ['calls', 'Calls', opsCounts.calls], ['docs', 'Client documents', 0], ['ndas', 'NDAs', 0], ['catalog', 'Product catalog', 0], ['samples', 'Sample requests', 0]] as const).map(([k, label, n]) => (
          <button key={k} onClick={() => setTab(k)} className={`text-sm font-semibold rounded-lg px-3 py-1.5 flex items-center gap-1.5 ${tab === k ? 'text-white' : 'text-gray-500 bg-white border border-[#E4E6EE]'}`} style={tab === k ? { background: GREEN } : {}}>{label} {n > 0 && <span className="bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{n}</span>}</button>
        ))}
      </div>

      {tab === 'ndas' ? (
        <PortalNdaAdmin />
      ) : tab === 'catalog' ? (
        <PortalCatalogAdmin />
      ) : tab === 'samples' ? (
        <PortalSampleSettings />
      ) : (tab === 'signups' || tab === 'orders' || tab === 'calls' || tab === 'docs') ? (
        <ClientPortalOps view={tab} me={me} />
      ) : tab === 'clients' ? (
        <div className="bg-white rounded-xl border border-[#ECEEF3] overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[860px]">
              <thead><tr className="text-[11px] uppercase text-gray-400 border-b border-[#EEF0F4]">
                <th className="text-left px-4 py-2.5 font-semibold">Company</th>
                <th className="text-left px-3 py-2.5 font-semibold">Contact</th>
                <th className="text-left px-3 py-2.5 font-semibold">Login email</th>
                <th className="text-left px-3 py-2.5 font-semibold">Shared items</th>
                <th className="text-left px-3 py-2.5 font-semibold">Last sign-in</th>
                <th className="text-left px-3 py-2.5 font-semibold">Status</th>
                <th className="text-right px-4 py-2.5 font-semibold">Actions</th>
              </tr></thead>
              <tbody>
                {clients.map((c, i) => {
                  const shared = c.customer_id ? (sharedByCust[c.customer_id] || 0) : 0
                  return (
                    <tr key={c.id} className={i % 2 ? 'bg-[#F8FAFC]' : 'bg-white'}>
                      <td className="px-4 py-2.5 font-semibold text-[#1A1D2E]">{c.company_name || (c.customer_id ? custMap[c.customer_id] : '') || '—'}</td>
                      <td className="px-3 py-2.5 text-gray-600">{c.name || '—'}</td>
                      <td className="px-3 py-2.5 text-gray-600">{c.email}</td>
                      <td className="px-3 py-2.5">{c.customer_id ? <span className="text-gray-700 font-medium">{shared}</span> : <span className="text-amber-600 text-xs">not linked</span>}</td>
                      <td className="px-3 py-2.5 text-gray-500">{fmtWhen(c.last_login_at)}</td>
                      <td className="px-3 py-2.5"><span className={`text-[11px] font-semibold rounded-full px-2 py-0.5 ${c.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-200 text-gray-500'}`}>{c.is_active ? 'Active' : 'Disabled'}</span></td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button onClick={() => sendAccess(c)} disabled={sending === c.id} className="text-xs font-semibold text-[#037f4c] hover:underline mr-3 disabled:opacity-50">{sending === c.id ? 'Sending…' : 'Send access'}</button>
                        <a href={`/api/portal/impersonate?clientId=${c.id}`} target="_blank" rel="noreferrer" className="text-xs font-semibold text-[#037f4c] hover:underline mr-3">View portal ↗</a>
                        <a href={`/bizdev/client-portals/reply/${c.id}`} className="text-xs font-semibold text-[#037f4c] hover:underline mr-3" title={`Notified: ${(c.notify_emails && c.notify_emails.length ? c.notify_emails : [DEFAULT_NOTIFY]).join(', ')}`}>Messages</a>
                        <button onClick={() => openAccount(c)} className="text-xs font-semibold text-gray-500 hover:underline mr-3">Edit</button>
                        <button onClick={() => toggleActive(c)} className="text-xs font-semibold text-gray-500 hover:underline mr-3">{c.is_active ? 'Disable' : 'Enable'}</button>
                        <button onClick={() => del(c)} className="text-xs font-semibold text-red-500 hover:underline">Delete</button>
                      </td>
                    </tr>
                  )
                })}
                {!loading && clients.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">No client accounts yet. Create one linked to a customer, then share their orders/quotes from the boards.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {unread > 0 && <div className="flex justify-end"><button onClick={markAllRead} className="text-xs font-semibold" style={{ color: GREEN }}>Mark all read</button></div>}
          {messages.map(m => (
            <div key={m.id} className={`bg-white rounded-xl border p-4 ${m.is_read ? 'border-[#ECEEF3]' : 'border-[#037f4c]/40'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><p className="text-sm font-semibold text-[#1A1D2E]">{m.author_name || m.author_email || 'Client'}{m.customer_id && custMap[m.customer_id] && <span className="text-gray-400 font-normal"> · {custMap[m.customer_id]}</span>}{m.record_label && <span className="ml-1.5 text-[11px] font-semibold rounded-full px-2 py-0.5 bg-[#E9F5EE] text-[#037f4c]">{m.record_label}</span>}</p><p className="text-[11px] text-gray-400">{m.author_email} · {fmtWhen(m.created_at)}</p></div>
                {!m.is_read && <button onClick={() => markRead(m)} className="text-xs font-semibold shrink-0" style={{ color: GREEN }}>Mark read</button>}
              </div>
              <p className="text-sm text-gray-700 mt-2 whitespace-pre-wrap">{m.content}</p>
              <a href={`/bizdev/client-portals/reply/${m.portal_client_id}`} className="inline-block mt-2 text-xs font-semibold" style={{ color: GREEN }}>Open conversation &amp; reply →</a>
            </div>
          ))}
          {!loading && messages.length === 0 && <div className="bg-white rounded-xl border border-[#ECEEF3] p-10 text-center text-gray-400 text-sm">No messages from clients yet.</div>}
        </div>
      )}

      <ClientModal open={modalOpen} onClose={closeModal} onSaved={load} sb={sb} me={me} editing={editing} />
    </div>
  )
}
