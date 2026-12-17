'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// First sign-in: the client reviews and e-signs beyondGREEN's NDA before the portal opens.
// DocuSign-style flow: consent to e-sign, yellow tags walk the signer through each field,
// adopt a signature, Finish, then open or download the signed copy.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import AdoptSignature, { type Adopted } from '@/components/esign/AdoptSignature'

const GREEN = '#037f4c'
const INK = '#1A1D2E'
const TAG = '#F5C518'
type Key = 'company' | 'entity' | 'address' | 'signature' | 'signer_name' | 'signer_title'
const ORDER: Key[] = ['company', 'entity', 'address', 'signature', 'signer_name', 'signer_title']
const LABEL: Record<Key, string> = { company: 'Company name', entity: 'Type of entity', address: 'Company address', signature: 'Sign', signer_name: 'Your name', signer_title: 'Your title' }

function Field({ k, value, onChange, disabled, regRef, wide }: { k: Key; value: string; onChange: (v: string) => void; disabled: boolean; regRef: (el: HTMLElement | null) => void; wide?: boolean }) {
  const empty = !value.trim()
  return (
    <input ref={regRef as any} value={value} disabled={disabled} onChange={e => onChange(e.target.value)} placeholder={LABEL[k]} aria-label={LABEL[k]}
      size={Math.max(wide ? 28 : 14, Math.min(60, value.length + 2))}
      className={`inline-block align-baseline mx-0.5 px-1.5 py-0.5 rounded-[3px] text-[14px] font-semibold border focus:outline-none focus:ring-2 focus:ring-amber-300 disabled:cursor-not-allowed ${empty ? 'bg-[#FFF6CC] border-[#E9C400] text-[#6b5600] placeholder-[#a08a2a]' : 'bg-[#FFFBE8] border-[#F1DC7A] text-[#1A1D2E]'}`}
      style={{ maxWidth: '100%' }} />
  )
}

export default function NdaSign({ onDone }: { onDone: () => void }) {
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')
  const [consent, setConsent] = useState(false)
  const [started, setStarted] = useState(false)
  const [v, setV] = useState<Record<string, string>>({})
  const [sig, setSig] = useState<Adopted | null>(null)
  const [adoptOpen, setAdoptOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<any>(null)
  const refs = useRef<Partial<Record<Key, HTMLElement | null>>>({})
  const page = useRef<HTMLDivElement>(null)
  const [tagTop, setTagTop] = useState<number | null>(null)

  useEffect(() => {
    fetch('/api/portal/self/nda', { cache: 'no-store' }).then(r => r.json()).then(j => {
      setD(j); setV({ company: j.prefill?.company || '', entity: j.prefill?.entity || '', address: j.prefill?.address || '', signer_name: j.prefill?.signer_name || '', signer_title: j.prefill?.signer_title || '' })
    }).catch(() => setErr('Could not load the agreement. Please refresh the page.'))
  }, [])

  const filled = useCallback((k: Key) => k === 'signature' ? !!sig : !!String(v[k] || '').trim(), [v, sig])
  const next = useMemo(() => ORDER.find(k => !filled(k)) || null, [filled])
  const left = ORDER.filter(k => !filled(k)).length

  // Keep the yellow guide tag beside the next field to complete.
  useLayoutEffect(() => {
    const place = () => {
      const el = next ? refs.current[next] : null
      if (!el || !page.current) { setTagTop(null); return }
      setTagTop(el.getBoundingClientRect().top - page.current.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 - 16)
    }
    place(); window.addEventListener('resize', place); return () => window.removeEventListener('resize', place)
  }, [next, v, sig, d, started])

  function go() {
    const el = next ? refs.current[next] : null
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    if (next === 'signature') setTimeout(() => setAdoptOpen(true), 350); else setTimeout(() => (el as HTMLInputElement).focus?.(), 350)
  }

  async function start() {
    if (!consent) return
    setErr('')
    const r = await fetch('/api/portal/self/nda-start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ consent: true }) })
    if (!r.ok) { const j = await r.json().catch(() => ({})); setErr(j.error || 'Please try again.'); return }
    setStarted(true)
    setTimeout(() => { const first = ORDER.find(k => !filled(k)); const el = first ? refs.current[first] : null; el?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }, 50)
  }

  async function finish() {
    if (left || !sig) { go(); return }
    setBusy(true); setErr('')
    try {
      const r = await fetch('/api/portal/self/nda-sign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ consent: true, fields: v, signature_png: sig.png, method: sig.method }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || 'Could not finish. Please try again.'); return }
      setDone(j); window.scrollTo({ top: 0 })
    } finally { setBusy(false) }
  }

  const today = d?.prefill?.date || ''
  const reg = (k: Key) => (el: HTMLElement | null) => { refs.current[k] = el }
  const set = (k: Key) => (val: string) => setV(p => ({ ...p, [k]: val }))
  const off = !started

  // Paragraph text with {{field}} markers turned into fill-in fields.
  function renderPara(p: string, i: number) {
    const parts = p.split(/(\{\{\w+\}\})/g)
    const numbered = /^(\d+)\.\s+([^.]+\.)\s*(.*)$/.exec(p)
    if (numbered && !p.includes('{{')) return <p key={i} className="mb-3.5"><b>{numbered[1]}. {numbered[2]}</b> {numbered[3]}</p>
    return (
      <p key={i} className="mb-3.5">
        {parts.map((t, j) => {
          const m = /^\{\{(\w+)\}\}$/.exec(t)
          if (!m) return <span key={j}>{t}</span>
          const k = m[1]
          if (k === 'date') return <span key={j} className="inline-block px-1.5 rounded-[3px] bg-[#EEF5F0] font-semibold">{today}</span>
          return <Field key={j} k={k as Key} value={v[k] || ''} onChange={set(k as Key)} disabled={off} regRef={reg(k as Key)} wide={k === 'address'} />
        })}
      </p>
    )
  }

  if (err && !d) return <Screen><p className="text-center text-sm text-red-600 py-20">{err}</p></Screen>
  if (!d) return <Screen><p className="text-center text-sm text-gray-400 py-20">Loading your agreement…</p></Screen>
  if (!d.template) return <Screen><div className="max-w-lg mx-auto bg-white rounded-xl border p-8 mt-16 text-center"><p className="font-bold text-lg" style={{ color: INK }}>Your agreement is being prepared</p><p className="text-sm text-gray-500 mt-2">We could not load the NDA right now. Please message us at info@byndgrn.com and we will help you right away.</p></div></Screen>

  if (done) return (
    <Screen>
      <div className="max-w-xl mx-auto mt-10 sm:mt-16 bg-white rounded-2xl border border-[#E8EAEF] shadow-sm overflow-hidden">
        <div className="px-8 pt-10 pb-6 text-center">
          <div className="w-16 h-16 rounded-full mx-auto grid place-items-center text-white text-3xl" style={{ background: GREEN }}>✓</div>
          <p className="text-2xl font-extrabold mt-4" style={{ color: INK }}>You are done signing</p>
          <p className="text-sm text-gray-500 mt-2">Thank you. We emailed you a confirmation, and we will email you again when beyondGREEN countersigns. Your copy is always under Documents.</p>
          <p className="text-[11px] text-gray-400 mt-3">Envelope {done.envelope_id}</p>
        </div>
        <div className="px-8 pb-8 flex flex-wrap justify-center gap-2">
          {done.url && <a href={done.url} target="_blank" rel="noreferrer" className="text-sm font-semibold rounded-lg px-4 py-2.5 border border-[#E4E6EE] bg-white" style={{ color: GREEN }}>Open</a>}
          {done.download && <a href={done.download} download className="text-sm font-semibold rounded-lg px-4 py-2.5 border border-[#E4E6EE] bg-white" style={{ color: GREEN }}>Download PDF</a>}
          <button onClick={onDone} className="text-sm font-bold rounded-lg px-5 py-2.5 text-white" style={{ background: GREEN }}>Continue to your portal →</button>
        </div>
      </div>
    </Screen>
  )

  return (
    <Screen
      bar={
        <div className="flex items-center gap-3">
          <span className="hidden sm:inline text-[13px] text-white/80">{started ? (left ? `${left} required field${left > 1 ? 's' : ''} left` : 'All set. Click Finish.') : 'Review the agreement, then start'}</span>
          {started && <button onClick={finish} disabled={busy} className="text-sm font-bold rounded-md px-5 py-2 disabled:opacity-60" style={{ background: left ? '#ffffff' : TAG, color: '#10231A' }}>{busy ? 'Finishing…' : 'Finish'}</button>}
        </div>
      }>
      {!started && (
        <div className="max-w-[860px] mx-auto mb-4 rounded-xl border border-[#E8EAEF] bg-white shadow-sm px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1">
            <p className="text-[15px] font-bold" style={{ color: INK }}>Please review and sign the Non-Disclosure Agreement</p>
            <p className="text-[13px] text-gray-500 mt-0.5">We sign an NDA with every client before sharing pricing, specifications and order details. It takes about a minute.</p>
            <label className="mt-2.5 flex items-start gap-2 text-[13px] text-gray-700 cursor-pointer">
              <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5 w-4 h-4 accent-[#037f4c]" />
              <span>I agree to use electronic records and signatures, and I am authorized to sign for my company.</span>
            </label>
          </div>
          <button onClick={start} disabled={!consent} className="shrink-0 text-sm font-bold rounded-lg px-6 py-2.5 disabled:opacity-40" style={{ background: TAG, color: '#10231A' }}>Continue</button>
        </div>
      )}
      {err && <p className="max-w-[860px] mx-auto mb-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-2">{err}</p>}

      <div className="relative max-w-[860px] mx-auto">
        {started && tagTop != null && next && (
          <button onClick={go} className="hidden md:flex absolute -left-[92px] z-10 items-center font-bold text-[12px] text-[#10231A] h-8 pl-3 pr-2 rounded-l-md shadow" style={{ top: tagTop, background: TAG, clipPath: 'polygon(0 0, 82% 0, 100% 50%, 82% 100%, 0 100%)', width: 86 }}>
            {next === 'signature' ? 'Sign' : 'Fill In'}
          </button>
        )}
        <div ref={page} className={`relative bg-white shadow-[0_2px_14px_rgba(16,24,40,0.10)] border border-[#E3E6EC] px-6 sm:px-14 py-10 transition-opacity ${off ? 'opacity-70' : ''}`} style={{ fontFamily: 'Georgia, "Times New Roman", serif', color: '#1f2937' }}>
          <div className="flex items-start justify-between gap-4 pb-4 mb-8 border-b-2" style={{ borderColor: '#2abf06' }}>
            <img src="/portal/logo.png" alt="beyondGREEN" className="h-10 w-auto" />
            <div className="text-right text-[11px] leading-tight" style={{ fontFamily: 'Arial, sans-serif' }}>
              <p className="font-bold text-[12px]" style={{ color: INK }}>BEYONDGREEN BIOTECH, INC.</p>
              <p className="text-gray-500">1202 E. Wakeham Avenue</p><p className="text-gray-500">Santa Ana, California 92705</p><p style={{ color: '#2abf06' }}>beyondgreenbiotech.com</p>
            </div>
          </div>
          <h1 className="text-center text-[22px] font-bold mb-6" style={{ color: INK }}>{d.template.heading}</h1>
          <div className="text-[14px] leading-[1.75] text-justify">{d.template.paragraphs.map(renderPara)}</div>

          <div className="grid sm:grid-cols-2 gap-10 mt-10 text-[14px]">
            <div>
              <p className="font-bold mb-3">BEYONDGREEN, BIOTECH INC.</p>
              <div className="h-16 flex items-end border-b border-gray-700 pb-1"><span className="text-[12px] text-gray-400 italic" style={{ fontFamily: 'Arial, sans-serif' }}>beyondGREEN countersigns after you finish</span></div>
              <p className="mt-2">{d.template.counter_name}</p><p>{d.template.counter_title}</p>
            </div>
            <div>
              <p className="font-bold mb-3 uppercase">{v.company || 'Your company'}</p>
              <div ref={reg('signature') as any} className="h-16 flex items-end border-b border-gray-700 pb-1">
                {sig
                  ? <button disabled={off} onClick={() => setAdoptOpen(true)} title="Change signature" className="text-left"><img src={sig.png} alt="Your signature" className="h-14 w-auto" /></button>
                  : <button disabled={off} onClick={() => setAdoptOpen(true)} className="mb-1 flex flex-col items-center justify-center rounded-md border-2 font-bold text-[12px] px-5 py-1.5 disabled:opacity-60" style={{ background: '#FFF6CC', borderColor: '#E9C400', color: '#6b5600', fontFamily: 'Arial, sans-serif' }}>
                      <span className="text-[16px] leading-none">✍</span>Sign
                    </button>}
              </div>
              {sig && <p className="text-[10px] mt-0.5" style={{ color: GREEN, fontFamily: 'Arial, sans-serif' }}>Signed electronically</p>}
              <div className="mt-2 space-y-1.5" style={{ fontFamily: 'Arial, sans-serif' }}>
                <div><Field k="signer_name" value={v.signer_name || ''} onChange={set('signer_name')} disabled={off} regRef={reg('signer_name')} /></div>
                <div><Field k="signer_title" value={v.signer_title || ''} onChange={set('signer_title')} disabled={off} regRef={reg('signer_title')} /></div>
                <p className="text-[13px] text-gray-500 pl-1">Date: {new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</p>
              </div>
            </div>
          </div>
        </div>
        {started && (
          <div className="flex justify-end mt-4">
            <button onClick={finish} disabled={busy} className="text-sm font-bold rounded-lg px-6 py-2.5 disabled:opacity-60" style={{ background: left ? '#E5E7EB' : TAG, color: '#10231A' }}>{busy ? 'Finishing…' : left ? `Next required field (${left} left)` : 'Finish'}</button>
          </div>
        )}
      </div>
      <AdoptSignature open={adoptOpen} name={v.signer_name || ''} onClose={() => setAdoptOpen(false)} onAdopt={a => { setSig(a); setAdoptOpen(false); if (a.name && !v.signer_name) setV(p => ({ ...p, signer_name: a.name })) }} />
    </Screen>
  )
}

function Screen({ children, bar }: { children: React.ReactNode; bar?: React.ReactNode }) {
  async function logout() { await fetch('/api/portal/logout', { method: 'POST' }).catch(() => {}); window.location.href = '/portal' }
  return (
    <div className="min-h-screen bg-[#EEF0F3]" style={{ fontFamily: 'Inter, system-ui, -apple-system, sans-serif' }}>
      <header className="sticky top-0 z-40 h-14 px-4 sm:px-6 flex items-center justify-between gap-3" style={{ background: '#10231A' }}>
        <div className="flex items-center gap-3 min-w-0">
          <span className="bg-white rounded-md px-2 py-1"><img src="/portal/logo.png" alt="beyondGREEN" className="h-6 w-auto" /></span>
          <span className="text-white font-semibold text-[14px] truncate">Non-Disclosure Agreement</span>
        </div>
        <div className="flex items-center gap-3">{bar}<button onClick={logout} className="text-[12px] font-semibold text-white/70 hover:text-white">Sign out</button></div>
      </header>
      <main className="px-3 sm:px-8 py-6 sm:py-8">{children}</main>
    </div>
  )
}
