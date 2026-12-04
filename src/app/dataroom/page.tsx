'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * beyondGREEN data room - investor / lender sign-in and document room.
 * Every visit: emailed one-time code (plus the authenticator app code when that step is switched on in the ERP).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Highlights from '@/components/dataroom/Highlights'
import FacilityDashboard from '@/components/dataroom/FacilityDashboard'
import InvestorReport from '@/components/dataroom/InvestorReport'
import Showcase from '@/components/dataroom/Showcase'

const G = '#0b6b3f'
const card = 'bg-white rounded-2xl border border-[#E3E8E5] shadow-sm'
const inp = 'w-full h-12 rounded-xl border border-[#D7DED9] px-4 text-[15px] outline-none focus:border-[#0b8a4f] focus:ring-2 focus:ring-[#0b8a4f]/15'
const btn = 'h-12 w-full rounded-xl text-white text-[15px] font-semibold disabled:opacity-50'
const call = async (action: string, body?: any) => {
  const r = await fetch('/api/dataroom/' + action, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const j = await r.json().catch(() => ({}))
  return { ok: r.ok, status: r.status, ...j }
}
const size = (n: number | null) => !n ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'
const day = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const icon = (f: any) => /pdf/i.test(f.mime || f.name) ? 'ti-file-type-pdf' : /sheet|excel|csv|xls/i.test(f.mime || f.name) ? 'ti-file-spreadsheet' : /word|doc/i.test(f.mime || f.name) ? 'ti-file-text' : /image/i.test(f.mime || '') ? 'ti-photo' : 'ti-file'

function Shell({ title, sub, children, wide }: { title?: string; sub?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-screen bg-[#F3F6F4] text-[#16261d]" onContextMenu={e => e.preventDefault()}>
      <header className="bg-white">
        <div className={`${wide ? 'max-w-6xl' : 'max-w-2xl'} mx-auto px-5 pt-5`}>
          <div className="flex items-start justify-between gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/api/dataroom/logo" alt="beyondGREEN biotech" className="h-12 w-auto" />
            <div className="text-right leading-snug hidden sm:block" style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}>
              <p className="text-[11.5px] font-bold tracking-[0.15em] text-[#1F2937]">BEYONDGREEN BIOTECH, INC.</p>
              <p className="text-[11px] text-[#6B7280]">1202 E. Wakeham Avenue</p>
              <p className="text-[11px] text-[#6B7280]">Santa Ana, California 92705</p>
              <p className="text-[11px] text-[#2ABF06]">beyondgreenbiotech.com</p>
            </div>
          </div>
          <div className="flex gap-3 mt-3"><div className="flex-1 h-[3px] bg-[#2ABF06]" /><div className="flex-1 h-px bg-[#D1D5DB] mt-[1px]" /></div>
          <p className="mt-2 text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">SECURE DATA ROOM</p>
        </div>
      </header>
      <main className={`${wide ? 'max-w-6xl' : 'max-w-md'} mx-auto px-5 py-8`}>
        {title && <h1 className="text-[22px] font-bold mb-1">{title}</h1>}
        {sub && <p className="text-[14px] text-gray-600 mb-6 leading-relaxed">{sub}</p>}
        {children}
      </main>
      <footer className={`${wide ? 'max-w-6xl' : 'max-w-2xl'} mx-auto px-5 pb-8`} style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}>
        <div className="border-t border-[#E5E7EB] pt-3 text-center text-[10.5px] text-[#6B7280] tracking-wide"><b className="text-[#1F2937] tracking-[0.15em]">BEYONDGREEN BIOTECH, INC.</b><span className="mx-3">1202 E. Wakeham Avenue, Santa Ana, CA 92705</span><span className="text-[#2ABF06]">beyondgreenbiotech.com</span></div>
      </footer>
    </div>
  )
}

export default function DataRoom() {
  const [me, setMe] = useState<any>(null)
  const [step, setStep] = useState<'loading' | 'email' | 'code' | 'setup' | 'totp' | 'nda' | 'room'>('loading')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null)

  const refresh = useCallback(async () => {
    const r = await call('me')
    setMe(r)
    if (r.stage === 'full') setStep(r.nda_required ? 'nda' : 'room')
    else if (r.stage === 'totp') setStep('totp')
    else if (r.stage === 'totp_setup') {
      const s = await call('setup-info', {})
      if (s.ok) { setSetup({ secret: s.secret, qr: s.qr }); setStep('setup') } else setStep('email')
    } else if (r.stage === 'code') setStep('code')
    else setStep('email')
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const restart = useCallback((m?: string) => { setCode(''); setSetup(null); setErr(m || ''); setStep('email') }, [])

  async function start(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('')
    const r = await call('start', { email })
    setBusy(false)
    if (!r.ok) return setErr(r.error || 'Something went wrong.')
    setMsg(r.message); setCode(''); setStep('code')
  }
  async function verifyCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('')
    const r = await call('verify-code', { code })
    setBusy(false); setCode('')
    if (!r.ok) return r.restart ? restart(r.error) : setErr(r.error)
    if (r.next === 'room') refresh()
    else if (r.next === 'setup') { setSetup({ secret: r.secret, qr: r.qr }); setStep('setup') } else setStep('totp')
  }
  async function verifyTotp(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('')
    const r = await call('verify-totp', { code })
    setBusy(false); setCode('')
    if (!r.ok) return r.restart ? restart(r.error) : setErr(r.error)
    setSetup(null); refresh()
  }
  async function logout() { await call('logout', {}); setMe(null); restart('You are signed out.') }
  const expired = useCallback(() => restart('Your session ended. Please sign in again.'), [restart])

  if (step === 'loading') return <Shell><p className="text-sm text-gray-500">Loading…</p></Shell>

  if (step === 'email') return (
    <Shell title="Sign in" sub="This data room is by invitation only. Enter the email address your invitation was sent to and we will email you a one-time code.">
      <form onSubmit={start} className={`${card} p-6 space-y-4`}>
        <label className="block text-[13px] font-semibold text-gray-700">Email address
          <input className={inp + ' mt-1.5'} type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="you@company.com" /></label>
        {err && <p className="text-[13px] text-red-600">{err}</p>}
        <button className={btn} style={{ background: G }} disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button>
      </form>
      <p className="mt-6 text-[12px] text-gray-500 leading-relaxed"><i className="ti ti-lock" /> {me?.require_authenticator ? 'Two-step sign-in every time: a code sent to your email, then a code from your authenticator app.' : 'A one-time code is emailed to you every time you sign in; nothing to install.'} All activity is recorded.</p>
    </Shell>
  )

  if (step === 'code') return (
    <Shell title="Check your email" sub={msg || 'Enter the 6-digit code we emailed you. It expires in 10 minutes.'}>
      <form onSubmit={verifyCode} className={`${card} p-6 space-y-4`}>
        <label className="block text-[13px] font-semibold text-gray-700">Email code
          <input className={inp + ' mt-1.5 tracking-[0.5em] text-center text-[22px] font-bold'} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></label>
        {err && <p className="text-[13px] text-red-600">{err}</p>}
        <button className={btn} style={{ background: G }} disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Continue'}</button>
        <button type="button" onClick={() => restart()} className="w-full text-[13px] text-gray-500 hover:text-gray-800">Use a different email or send a new code</button>
      </form>
    </Shell>
  )

  if (step === 'setup' && setup) return (
    <Shell title="Set up your authenticator" sub="One-time setup. Open an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or 1Password), add an account, and scan this code.">
      <form onSubmit={verifyTotp} className={`${card} p-6 space-y-4`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <div className="flex justify-center"><img src={setup.qr} alt="Authenticator QR code" className="w-[220px] h-[220px] rounded-lg border border-[#E3E8E5]" /></div>
        <p className="text-[12px] text-gray-500 text-center">Can&apos;t scan? Enter this key in the app:<br /><span className="font-mono text-[13px] text-gray-800 break-all select-all">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</span></p>
        <label className="block text-[13px] font-semibold text-gray-700">Then enter the 6-digit code the app shows
          <input className={inp + ' mt-1.5 tracking-[0.5em] text-center text-[22px] font-bold'} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} /></label>
        {err && <p className="text-[13px] text-red-600">{err}</p>}
        <button className={btn} style={{ background: G }} disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Confirm and sign in'}</button>
      </form>
    </Shell>
  )

  if (step === 'totp') return (
    <Shell title="Authenticator code" sub="Open your authenticator app and enter the current 6-digit code for the beyondGREEN Data Room.">
      <form onSubmit={verifyTotp} className={`${card} p-6 space-y-4`}>
        <input className={inp + ' tracking-[0.5em] text-center text-[22px] font-bold'} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
        {err && <p className="text-[13px] text-red-600">{err}</p>}
        <button className={btn} style={{ background: G }} disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Sign in'}</button>
        <p className="text-[12px] text-gray-500 text-center">Lost your phone? Contact beyondGREEN to reset your authenticator.</p>
      </form>
    </Shell>
  )

  if (step === 'nda') return <Nda me={me} onDone={refresh} onLogout={logout} />
  return <Room me={me} onLogout={logout} onExpired={expired} />
}

function Nda({ me, onDone, onLogout }: { me: any; onDone: () => void; onLogout: () => void }) {
  const [name, setName] = useState(me?.viewer?.name || '')
  const [agree, setAgree] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  async function accept(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('')
    const r = await call('nda-accept', { full_name: name, agree })
    setBusy(false)
    if (!r.ok) return setErr(r.error)
    onDone()
  }
  return (
    <Shell wide title="Confidentiality terms" sub="Please read and accept these terms before you open any documents.">
      <form onSubmit={accept} className={`${card} p-6 max-w-3xl`}>
        <div className="max-h-[52vh] overflow-y-auto whitespace-pre-wrap text-[13.5px] leading-relaxed text-gray-800 border border-[#E3E8E5] rounded-xl p-5 bg-[#FAFBFA]">{me?.nda_text}</div>
        <label className="block text-[13px] font-semibold text-gray-700 mt-5">Type your full name to sign
          <input className={inp + ' mt-1.5'} value={name} onChange={e => setName(e.target.value)} required /></label>
        <label className="flex items-start gap-3 mt-4 text-[14px]"><input type="checkbox" className="mt-1 w-4 h-4" checked={agree} onChange={e => setAgree(e.target.checked)} />
          <span>I have read and agree to these confidentiality terms on behalf of myself{me?.viewer?.company ? ' and ' + me.viewer.company : ''}.</span></label>
        {err && <p className="text-[13px] text-red-600 mt-3">{err}</p>}
        <div className="flex gap-3 mt-5">
          <button className="h-11 px-6 rounded-xl text-white text-[14px] font-semibold disabled:opacity-50" style={{ background: G }} disabled={busy || !agree || name.trim().length < 3}>{busy ? 'Saving…' : 'I agree, open the data room'}</button>
          <button type="button" onClick={onLogout} className="h-11 px-5 rounded-xl border border-[#D7DED9] text-[14px]">Sign out</button>
        </div>
        <p className="text-[12px] text-gray-500 mt-4">Your acceptance, the time and your IP address are recorded.</p>
      </form>
    </Shell>
  )
}

function Room({ me, onLogout, onExpired }: { me: any; onLogout: () => void; onExpired: () => void }) {
  const [data, setData] = useState<any>(null)
  const [folder, setFolder] = useState<string>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<any>(null)

  const docs = me?.show_documents !== false
  const load = useCallback(async () => {
    if (!docs) return
    const r = await call('room')
    if (r.status === 401) return onExpired()
    setData(r)
  }, [onExpired, docs])
  useEffect(() => { load() }, [load])
  // Check the session every minute so an expired one ends cleanly.
  useEffect(() => { const t = setInterval(async () => { const r = await call('me'); if (r.stage !== 'full') onExpired() }, 60000); return () => clearInterval(t) }, [onExpired])

  const folders: any[] = useMemo(() => data?.folders || [], [data])
  const byParent = useMemo(() => { const m: Record<string, any[]> = {}; for (const f of folders) (m[f.parent_id || 'root'] ||= []).push(f); return m }, [folders])
  const files: any[] = useMemo(() => {
    let l: any[] = data?.files || []
    if (folder !== 'all') {
      const ids = new Set<string>()
      const walk = (x: string) => { ids.add(x); (byParent[x] || []).forEach(c => walk(c.id)) }
      walk(folder)
      l = l.filter(f => f.folder_id && ids.has(f.folder_id))
    }
    if (q.trim()) l = l.filter(f => (f.name + ' ' + (f.description || '')).toLowerCase().includes(q.trim().toLowerCase()))
    return l
  }, [data, folder, q, byParent])
  const folderName = (id: string | null) => folders.find(f => f.id === id)?.name || ''

  const renderTree = (parent: string, depth: number): React.ReactNode => (byParent[parent] || []).map(f => (
    <div key={f.id}>
      <button onClick={() => setFolder(f.id)} className={`w-full text-left rounded-lg py-2 pr-2 text-[13.5px] flex items-center gap-2 ${folder === f.id ? 'bg-[#E7F3EC] font-semibold text-[#0b6b3f]' : 'hover:bg-gray-50'}`} style={{ paddingLeft: 10 + depth * 14 }}>
        <i className="ti ti-folder text-[16px]" />{f.name}</button>
      {renderTree(f.id, depth + 1)}
    </div>
  ))

  const docsRef = useRef<HTMLDivElement>(null)
  const toDocs = () => docsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  return (
    <Shell wide>
      {me?.preview && <div className="mb-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-[13px] text-amber-900"><b>Staff preview.</b> This is exactly what an invited investor or lender sees after signing in{me.viewer?.name ? ' (previewing as ' + me.viewer.name + ')' : ''}. Activity is logged as a staff preview.</div>}
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div><h1 className="text-[22px] font-bold">{docs ? (data?.room_name || me?.room_name) : 'Welcome' + (me?.viewer?.name ? ', ' + String(me.viewer.name).split(' ')[0] : '')}</h1><p className="text-[13px] text-gray-500">Signed in as {me?.viewer?.name || me?.viewer?.email}{me?.viewer?.company ? ' · ' + me.viewer.company : ''}</p></div>
        <div className="flex items-center gap-2">
          {!me?.preview && docs && <a href="/api/dataroom/nda-pdf" target="_blank" rel="noreferrer" className="h-10 px-4 rounded-xl border border-[#D7DED9] bg-white text-[14px] inline-flex items-center"><i className="ti ti-file-certificate mr-1" />My signed NDA</a>}
          <button onClick={onLogout} className="h-10 px-4 rounded-xl border border-[#D7DED9] bg-white text-[14px]"><i className="ti ti-logout" /> Sign out</button>
        </div>
      </div>
      {me?.has_facility && <FacilityDashboard onExpired={onExpired} preview={!!me?.preview} />}
      {me?.show_financials && <InvestorReport onExpired={onExpired} />}
      {me?.show_financials && <Showcase onExpired={onExpired} />}
      {docs && <>
      <Highlights onDocuments={toDocs} />
      <div ref={docsRef} className="flex flex-wrap items-end justify-between gap-3 mt-10 mb-4 scroll-mt-6">
        <div><p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">DOCUMENTS</p><h2 className="text-[20px] font-bold">Financial statements, returns and source files</h2></div>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search documents" className="h-10 w-56 rounded-xl border border-[#D7DED9] px-3 text-[14px] bg-white" />
      </div>
      <div className="grid md:grid-cols-[240px_1fr] gap-5 items-start">
        <aside className={`${card} p-2`}>
          <button onClick={() => setFolder('all')} className={`w-full text-left rounded-lg px-2.5 py-2 text-[13.5px] flex items-center gap-2 ${folder === 'all' ? 'bg-[#E7F3EC] font-semibold text-[#0b6b3f]' : 'hover:bg-gray-50'}`}><i className="ti ti-files text-[16px]" />All documents</button>
          {renderTree('root', 0)}
        </aside>
        <section className={card}>
          {!data ? <p className="p-8 text-sm text-gray-500">Loading documents…</p> : files.length === 0 ? <p className="p-10 text-center text-sm text-gray-500">No documents here yet.</p> : (
            <ul className="divide-y divide-[#EEF1EF]">
              {files.map(f => (
                <li key={f.id} className="px-5 py-4 flex flex-wrap items-center gap-4">
                  <i className={`ti ${icon(f)} text-[26px] text-[#0b6b3f]`} />
                  <div className="flex-1 min-w-[200px]">
                    <p className="font-semibold text-[14.5px]">{f.name}</p>
                    <p className="text-[12px] text-gray-500">{[folder === 'all' ? folderName(f.folder_id) : null, size(f.size), 'Added ' + day(f.added), f.can_download ? null : 'View only'].filter(Boolean).join(' · ')}</p>
                    {f.description && <p className="text-[12.5px] text-gray-600 mt-0.5">{f.description}</p>}
                  </div>
                  <div className="flex gap-2">
                    {(/pdf/i.test(f.mime || f.name) || /^image\//.test(f.mime || '')) && <button onClick={() => setOpen(f)} className="h-9 px-4 rounded-lg text-white text-[13px] font-semibold" style={{ background: G }}>View</button>}
                    {f.can_download && <a href={`/api/dataroom/file?id=${f.id}&mode=download`} className="h-9 px-4 rounded-lg border border-[#D7DED9] text-[13px] font-semibold inline-flex items-center"><i className="ti ti-download mr-1" />Download</a>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      </>}
      <p className="mt-6 text-[12px] text-gray-500">Confidential. {docs ? 'Every view and download is recorded and PDFs carry a watermark with your name and email. ' : 'Every sign-in is recorded. '}Your session ends after 30 minutes without activity.</p>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/60 flex flex-col" onContextMenu={e => e.preventDefault()}>
          <div className="h-12 bg-white flex items-center justify-between px-4"><p className="font-semibold text-[14px] truncate">{open.name}</p><button onClick={() => setOpen(null)} className="h-8 px-3 rounded-lg border border-[#D7DED9] text-[13px]">Close</button></div>
          <iframe title={open.name} src={`/api/dataroom/file?id=${open.id}&mode=view`} className="flex-1 w-full bg-white" />
        </div>
      )}
    </Shell>
  )
}
