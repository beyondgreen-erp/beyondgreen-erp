'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// Shared frame for the client portal workspace pages (orders, projects, quotes, calls,
// documents, account). Loads the account and redirects to sign-in when there is no session.
// Left sidebar navigation, account block, and one message channel to the beyondGREEN team.
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import NdaSign from '@/components/portal/NdaSign'

export const GREEN = '#037f4c'
export const INK = '#1A1D2E'
export const inputCls = 'w-full bg-white border border-[#E4E6EE] rounded-xl px-3.5 py-2.5 text-sm text-[#1A1D2E] placeholder-[#9CA3AF] focus:outline-none focus:ring-2 focus:ring-[#037f4c]/30 focus:border-[#037f4c]'
export const labelCls = 'block text-xs font-semibold text-gray-600 mb-1'
export const cardCls = 'bg-white rounded-xl border border-[#E8EAEF] shadow-[0_1px_2px_rgba(16,24,40,0.04)]'
export const btnCls = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 hover:opacity-95'
export const btnGhostCls = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold border border-[#E4E6EE] text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50'

export const fmtDate = (d: string | null | undefined) => d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
export const money = (n: number | null | undefined) => n == null ? '' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const qty = (n: number | null | undefined) => n == null ? '' : Number(n).toLocaleString('en-US')

export async function api(path: string, body?: any): Promise<{ ok: boolean; status: number; data: any }> {
  const r = await fetch(`/api/portal/self/${path}`, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await r.json().catch(() => ({}))
  return { ok: r.ok, status: r.status, data }
}

// Upload straight to storage with a one-time signed URL (no size limit from the app server).
export async function uploadFile(kind: 'onboarding' | 'po' | 'project' | 'document', file: File): Promise<{ path: string; name: string }> {
  const { ok, data } = await api('upload-url', { kind, name: file.name, size: file.size })
  if (!ok) throw new Error(data.error || 'Upload failed.')
  const form = new FormData()
  form.append('cacheControl', '3600')
  form.append('', file)
  const headers: Record<string, string> = { 'x-upsert': 'false' }
  if (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) headers.apikey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const r = await fetch(data.url, { method: 'PUT', body: form, headers })
  if (!r.ok) throw new Error('Upload failed. Please try again.')
  return { path: data.path, name: file.name }
}

export interface PortalCtx { account: any; customer: any; counts: any; reload: () => Promise<void> }
const Ctx = createContext<PortalCtx | null>(null)
export const usePortal = () => useContext(Ctx) as PortalCtx

type NavItem = { href: string; label: string; icon: string }
const NAV: NavItem[] = [
  { href: '/portal', label: 'Overview', icon: 'M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10' },
  { href: '/portal/orders', label: 'Orders', icon: 'M3 7l9-4 9 4-9 4-9-4zm0 0v10l9 4 9-4V7M12 11v10' },
  { href: '/portal/products', label: 'Products', icon: 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10' },
  { href: '/portal/quotes', label: 'Quotes', icon: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6' },
  { href: '/portal/projects', label: 'Projects', icon: 'M4 6h16M4 12h16M4 18h10' },
  { href: '/portal/samples', label: 'Samples', icon: 'M4 8l8-4 8 4-8 4-8-4zm0 0v8l8 4 8-4V8M9 6.5l8 4' },
  { href: '/portal/documents', label: 'Documents', icon: 'M4 5h6l2 2h8v12H4zM4 9h16' },
  { href: '/portal/reports', label: 'Impact reports', icon: 'M5 20V10M12 20V4M19 20v-7' },
  { href: '/portal/book', label: 'Book a call', icon: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5' },
  { href: '/portal/account', label: 'Account', icon: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6' },
]
const Icon = ({ d, size = 18 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
)
const isOn = (href: string, active: string) => href === '/portal' ? active === '/portal' : active.startsWith(href)

// Kept for older pages that still render a strip of links.
export function PortalNav({ active }: { active: string }) {
  return (
    <nav className="flex gap-1 overflow-x-auto -mx-1 px-1 pb-1" style={{ scrollbarWidth: 'none' }}>
      {NAV.map(n => <Link key={n.href} href={n.href} className={`whitespace-nowrap text-[13px] font-semibold rounded-full px-3.5 py-1.5 ${isOn(n.href, active) ? 'bg-white text-[#037f4c]' : 'text-white/85 hover:bg-white/15'}`}>{n.label}</Link>)}
    </nav>
  )
}

// Conversation with the beyondGREEN team as a whole. No individual staff names are shown.
export function MessagePanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [msgs, setMsgs] = useState<any[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const load = useCallback(async () => {
    const r = await fetch('/api/portal/thread', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'group' }) })
    if (r.ok) { const j = await r.json().catch(() => ({})); setMsgs(j.messages || []) }
  }, [])
  useEffect(() => {
    if (!open) return
    setLoading(true); load().finally(() => setLoading(false))
    const id = setInterval(load, 10000)
    return () => clearInterval(id)
  }, [open, load])
  async function send() {
    if (!text.trim()) return
    setBusy(true)
    try {
      const r = await fetch('/api/portal/message-user', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'group', content: text.trim() }) })
      if (r.ok) { setText(''); await load() } else alert('Could not send. Please try again.')
    } finally { setBusy(false) }
  }
  if (!open) return null
  return (
    <div className="fixed inset-0 z-[70] flex justify-end">
      <div className="absolute inset-0 bg-[#0F1A14]/40" onClick={onClose} />
      <aside className="relative w-full max-w-md h-full bg-white shadow-2xl flex flex-col">
        <div className="px-5 py-4 border-b border-[#ECEEF3] flex items-center justify-between">
          <div><p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Messages</p><p className="font-bold text-[15px]" style={{ color: INK }}>beyondGREEN client team</p></div>
          <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-xl leading-none" aria-label="Close">×</button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3 bg-[#FAFBFC]">
          {loading ? <p className="text-sm text-gray-400 text-center py-6">Loading…</p>
            : msgs.length === 0 ? <p className="text-sm text-gray-500 text-center py-8">Questions about an order, a quote or your account? Send us a message. We reply within one business day.</p>
            : msgs.map(m => (
              <div key={m.id} className={`flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm ${m.mine ? 'text-white' : 'bg-white border border-[#ECEEF3] text-[#1A1D2E]'}`} style={m.mine ? { background: GREEN } : {}}>
                  <p className="text-[10px] font-semibold mb-0.5 opacity-70">{m.mine ? 'You' : 'beyondGREEN'}</p>
                  <p className="whitespace-pre-wrap break-words">{m.content}</p>
                  <p className="text-[10px] opacity-60 mt-1">{m.date ? new Date(m.date).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}</p>
                </div>
              </div>
            ))}
        </div>
        <div className="p-3 border-t border-[#ECEEF3] flex gap-2">
          <textarea value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} rows={2} placeholder="Write a message…" className={`${inputCls} resize-none`} />
          <button onClick={send} disabled={busy || !text.trim()} className={btnCls} style={{ background: GREEN }}>{busy ? '…' : 'Send'}</button>
        </div>
      </aside>
    </div>
  )
}

// Staff preview bar: shows when a staff member opened this account from the ERP.
// Read-only, with a switcher to jump between every portal account.
function PreviewBar() {
  const [info, setInfo] = useState<{ staff: string; current: string; accounts: Array<{ id: string; company: string | null; name: string | null; email: string; status: string; last_login_at: string | null }> } | null>(null)
  useEffect(() => {
    fetch('/api/portal/self/preview', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(d => { if (d?.preview) setInfo(d) }).catch(() => {})
  }, [])
  if (!info) return null
  async function exit() { await fetch('/api/portal/logout', { method: 'POST' }).catch(() => {}); window.location.href = '/bizdev/client-portals' }
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[80] w-[min(760px,calc(100%-24px))] rounded-2xl shadow-2xl px-4 py-3 flex flex-wrap items-center gap-3" style={{ background: '#10231A', color: '#fff' }}>
      <span className="text-[11px] font-bold uppercase tracking-wider rounded-full px-2.5 py-1" style={{ background: '#F5B400', color: '#10231A' }}>Staff preview</span>
      <span className="text-[13px] text-white/80">Read-only. Viewing as</span>
      <select value={info.current} onChange={e => { window.location.href = `/api/portal/impersonate?clientId=${e.target.value}` }}
        className="flex-1 min-w-[200px] text-[13px] font-semibold rounded-lg px-2.5 py-1.5 bg-white/10 border border-white/20 text-white">
        {info.accounts.map(a => <option key={a.id} value={a.id} style={{ color: '#10231A' }}>{(a.company || 'No company') + ' · ' + (a.name || a.email) + (a.status !== 'Active' ? ' (' + a.status + ')' : '') + (a.last_login_at ? '' : ' · never signed in')}</option>)}
      </select>
      <button onClick={exit} className="text-[13px] font-semibold rounded-lg px-3 py-1.5 bg-white text-[#10231A]">Exit preview</button>
    </div>
  )
}

export function PortalFrame({ company, userName, userEmail, children }: { company?: string; userName?: string; userEmail?: string; children: React.ReactNode }) {
  const pathname = usePathname() || '/portal'
  const [menu, setMenu] = useState(false)
  const [msgOpen, setMsgOpen] = useState(false)
  // Any page can open the message drawer with window.dispatchEvent(new Event('portal:message')).
  useEffect(() => { const h = () => setMsgOpen(true); window.addEventListener('portal:message', h); return () => window.removeEventListener('portal:message', h) }, [])
  async function logout() { await fetch('/api/portal/logout', { method: 'POST' }).catch(() => {}); window.location.href = '/portal' }
  // First sign-in: the NDA has to be signed before the portal opens.
  const [nda, setNda] = useState<'check' | 'sign' | 'ok'>('check')
  useEffect(() => {
    // Staff can see the signing screen from a preview with ?nda=preview (read-only, nothing is signed).
    const force = new URLSearchParams(window.location.search).get('nda') === 'preview'
    fetch('/api/portal/self/nda-status', { cache: 'no-store' }).then(r => r.ok ? r.json() : { required: false }).then(j => setNda(j?.required || force ? 'sign' : 'ok')).catch(() => setNda('ok'))
  }, [])
  if (nda === 'check') return <div className="min-h-screen grid place-items-center text-gray-400 bg-[#F6F7F9]">Loading…</div>
  if (nda === 'sign') return <NdaSign onDone={() => { window.location.href = '/portal' }} />
  const side = (
    <div className="flex flex-col h-full">
      <div className="px-5 pt-5 pb-4">
        <Link href="/portal" className="block"><img src="/portal/logo.png" alt="beyondGREEN" className="h-9 w-auto" /></Link>
      </div>
      <div className="mx-4 mb-4 rounded-xl bg-[#F4F8F5] border border-[#E3EEE6] px-3.5 py-3">
        <p className="text-[10px] uppercase tracking-wider font-semibold text-[#6B7F71]">Account</p>
        <p className="text-[14px] font-bold leading-snug truncate" style={{ color: INK }}>{company || '…'}</p>
      </div>
      <nav className="flex-1 px-3 space-y-0.5 overflow-y-auto">
        {NAV.map(n => {
          const on = isOn(n.href, pathname)
          return (
            <Link key={n.href} href={n.href} onClick={() => setMenu(false)} className={`flex items-center gap-3 rounded-lg px-3 py-2 text-[14px] font-medium transition-colors ${on ? 'bg-[#E9F5EE] text-[#037f4c]' : 'text-[#3D4A42] hover:bg-gray-50'}`}>
              <span className={on ? 'text-[#037f4c]' : 'text-[#8A988F]'}><Icon d={n.icon} /></span>{n.label}
            </Link>
          )
        })}
      </nav>
      <div className="p-3">
        <button onClick={() => { setMsgOpen(true); setMenu(false) }} className="w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-[14px] font-semibold text-white" style={{ background: GREEN }}>
          <Icon d="M4 5h16v11H8l-4 4z" />Message beyondGREEN
        </button>
      </div>
      <div className="border-t border-[#ECEEF3] px-4 py-3 flex items-center gap-3">
        <span className="w-8 h-8 rounded-full bg-[#E9F5EE] text-[#037f4c] grid place-items-center text-xs font-bold shrink-0">{(userName || userEmail || '?').trim().charAt(0).toUpperCase()}</span>
        <div className="min-w-0 flex-1"><p className="text-[13px] font-semibold truncate" style={{ color: INK }}>{userName || 'Signed in'}</p><p className="text-[11px] text-gray-500 truncate">{userEmail}</p></div>
        <button onClick={logout} className="text-[12px] font-semibold text-gray-500 hover:text-gray-800">Sign out</button>
      </div>
    </div>
  )
  return (
    <div className="min-h-screen bg-[#F6F7F9]" style={{ fontFamily: 'Inter, system-ui, -apple-system, sans-serif' }}>
      <PreviewBar />
      <aside className="hidden lg:block fixed inset-y-0 left-0 w-64 bg-white border-r border-[#ECEEF3] z-30">{side}</aside>
      {menu && <div className="lg:hidden fixed inset-0 z-50"><div className="absolute inset-0 bg-black/30" onClick={() => setMenu(false)} /><aside className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl">{side}</aside></div>}
      <header className="lg:hidden sticky top-0 z-40 bg-white border-b border-[#ECEEF3] px-4 h-14 flex items-center justify-between">
        <button onClick={() => setMenu(true)} className="w-9 h-9 -ml-1 grid place-items-center rounded-lg hover:bg-gray-50 text-gray-600" aria-label="Menu"><Icon d="M4 7h16M4 12h16M4 17h16" /></button>
        <img src="/portal/logo.png" alt="beyondGREEN" className="h-7 w-auto" />
        <button onClick={() => setMsgOpen(true)} className="w-9 h-9 grid place-items-center rounded-lg hover:bg-gray-50" style={{ color: GREEN }} aria-label="Messages"><Icon d="M4 5h16v11H8l-4 4z" /></button>
      </header>
      <div className="lg:pl-64">
        <div className="mx-auto max-w-6xl px-4 sm:px-8 py-6 sm:py-8">{children}</div>
        <footer className="mx-auto max-w-6xl px-4 sm:px-8 pb-8 text-[11px] text-gray-400 flex flex-wrap gap-x-4 gap-y-1">
          <span>© beyondGREEN biotech · Santa Ana, California</span>
          <a href="mailto:info@byndgrn.com" className="hover:text-gray-600">info@byndgrn.com</a>
          <a href="tel:+18663649466" className="hover:text-gray-600">(866) 364-9466</a>
        </footer>
      </div>
      <MessagePanel open={msgOpen} onClose={() => setMsgOpen(false)} />
    </div>
  )
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-6">
      <div>
        <h1 className="text-[26px] font-bold tracking-tight" style={{ color: INK }}>{title}</h1>
        {subtitle && <p className="text-sm text-gray-500 mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export default function PortalShell({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const pathname = usePathname() || '/portal'
  const [state, setState] = useState<{ phase: 'loading' | 'ready'; account?: any; customer?: any; counts?: any }>({ phase: 'loading' })

  const reload = useCallback(async () => {
    const { ok, status, data } = await api('account')
    if (!ok) { if (status === 401) window.location.href = '/portal?next=' + encodeURIComponent(pathname); return }
    setState({ phase: 'ready', account: data.account, customer: data.customer, counts: data.counts })
  }, [pathname])
  useEffect(() => { reload() }, [reload])

  const a = state.account
  return (
    <PortalFrame company={a?.company} userName={a?.name} userEmail={a?.email}>
      <PageHeader title={title} subtitle={subtitle} actions={actions} />
      {state.phase === 'loading'
        ? <div className={`${cardCls} p-10 text-center text-sm text-gray-400`}>Loading…</div>
        : <Ctx.Provider value={{ account: state.account, customer: state.customer, counts: state.counts, reload }}>{children}</Ctx.Provider>}
    </PortalFrame>
  )
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className={`${cardCls} p-8 text-center text-sm text-gray-500`}>{children}</div>
}

export function Pill({ tone, children }: { tone?: string; children: React.ReactNode }) {
  const T: Record<string, [string, string]> = { green: ['#E4F7EE', '#037f4c'], blue: ['#E8F0FE', '#1D4ED8'], amber: ['#FEF3E2', '#B45309'], red: ['#FDECEC', '#C0341D'], violet: ['#F1EAFB', '#6D28D9'], gray: ['#EEF0F4', '#5A6E8A'] }
  const [bg, fg] = T[tone || 'gray'] || T.gray
  return <span className="inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold" style={{ background: bg, color: fg }}>{children}</span>
}

export function FileDrop({ kind, onUploaded, label, multiple = true, accept }: { kind: 'onboarding' | 'po' | 'project'; onUploaded: (f: { path: string; name: string }) => void; label?: string; multiple?: boolean; accept?: string }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  async function handle(files: FileList | null) {
    if (!files || !files.length) return
    setErr(''); setBusy(true)
    try { for (const f of Array.from(files)) onUploaded(await uploadFile(kind, f)) }
    catch (e: any) { setErr(e?.message || 'Upload failed.') }
    finally { setBusy(false) }
  }
  return (
    <div>
      <label className="flex flex-col items-center justify-center gap-1 border-2 border-dashed border-[#D9DEE8] rounded-xl px-4 py-5 text-center cursor-pointer hover:border-[#037f4c] hover:bg-[#F7FBF9]"
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); handle(e.dataTransfer.files) }}>
        <span className="text-sm font-semibold" style={{ color: GREEN }}>{busy ? 'Uploading…' : (label || 'Drop files or tap to upload')}</span>
        <span className="text-[11px] text-gray-400">PDF, images, AI/EPS/SVG, CAD, Office or ZIP · up to 50 MB</span>
        <input type="file" className="hidden" multiple={multiple} accept={accept} onChange={e => { handle(e.target.files); e.currentTarget.value = '' }} disabled={busy} />
      </label>
      {err && <p className="text-xs text-red-600 mt-1">{err}</p>}
    </div>
  )
}
