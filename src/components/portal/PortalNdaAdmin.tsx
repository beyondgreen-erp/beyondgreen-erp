'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// Bizdev > Client Portals > NDAs: every NDA clients signed in the portal. Open, download,
// countersign for beyondGREEN, and mark accounts that already have an NDA on file (no prompt).
import { useCallback, useEffect, useMemo, useState } from 'react'
import AdoptSignature, { type Adopted } from '@/components/esign/AdoptSignature'

const GREEN = '#037f4c'
const card = 'bg-white rounded-xl border border-[#ECEEF3] shadow-sm'
const inp = 'w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#037f4c]/40'
const fmt = (d: string | null) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
async function post(path: string, body: any) {
  const r = await fetch(`/api/portal/self/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: r.ok, data: await r.json().catch(() => ({})) }
}

export default function PortalNdaAdmin() {
  const [d, setD] = useState<any>(null)
  const [msg, setMsg] = useState('')
  const [cs, setCs] = useState<any>(null)            // agreement being countersigned
  const [form, setForm] = useState({ name: 'Veejay C Patell', title: 'President' })
  const [sig, setSig] = useState<Adopted | null>(null)
  const [adopt, setAdopt] = useState(false)
  const [busy, setBusy] = useState(false)
  const toast = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 5000) }
  const load = useCallback(async () => { const r = await post('staff-nda-list', {}); if (r.ok) setD(r.data); else toast(r.data.error || 'Could not load NDAs.') }, [])
  useEffect(() => { load() }, [load])

  const pending = useMemo(() => (d?.accounts || []).filter((a: any) => a.is_active && !a.nda_signed_at && !a.nda_waived_at), [d])
  const waived = useMemo(() => (d?.accounts || []).filter((a: any) => a.nda_waived_at), [d])

  async function countersign() {
    if (!cs || !sig) return
    setBusy(true)
    const r = await post('staff-nda-countersign', { id: cs.id, name: form.name, title: form.title, signature_png: sig.png })
    setBusy(false)
    if (!r.ok) { toast(r.data.error || 'Could not countersign.'); return }
    toast('Countersigned. The client was emailed the fully signed copy.'); setCs(null); setSig(null); load()
  }
  async function waive(a: any, on: boolean) {
    if (on && !confirm(`Mark ${a.company_name || a.email} as having an NDA on file? They will not be asked to sign in the portal.`)) return
    const r = await post('staff-nda-waive', { portal_client_id: a.id, on })
    if (r.ok) { toast(on ? 'Marked as NDA on file.' : 'They will be asked to sign at their next sign-in.'); load() } else toast(r.data.error || 'Could not save.')
  }

  if (!d) return <div className={`${card} p-8 text-center text-sm text-gray-400`}>Loading…</div>
  const sigs: any[] = d.signatures || []
  return (
    <div className="space-y-4">
      {msg && <div className="fixed top-4 right-4 z-[70] bg-[#1A1D2E] text-white text-sm font-medium px-4 py-2.5 rounded-lg shadow-lg max-w-sm">{msg}</div>}
      <div className="bg-[#F0FBF5] border border-[#CDE9DA] rounded-lg px-4 py-2.5 text-[13px] text-[#0F5132]">
        Every client signs the beyondGREEN NDA (Document Repository &gt; Contracts &amp; Legal &gt; beyondGREEN_NDA) the first time they sign in, before the portal opens. The signed PDF, with a certificate of completion, is saved to the client&rsquo;s Documents. Countersign here and the client is emailed the fully signed copy.
      </div>

      <div className={card}>
        <div className="px-4 py-3 border-b border-[#F1F3F9] flex items-center justify-between"><p className="text-sm font-bold text-[#1A1D2E]">Signed NDAs</p><span className="text-xs text-gray-400">{sigs.length}</span></div>
        {sigs.length === 0 && <p className="px-4 py-6 text-center text-sm text-gray-400">No NDAs signed in the portal yet.</p>}
        <div className="divide-y divide-[#F1F3F9]">
          {sigs.map(s => (
            <div key={s.id} className="px-4 py-3 flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[#1A1D2E]">{s.company || 'Client'} <span className="text-gray-400 font-normal">· {s.signer_name}, {s.signer_title}</span></p>
                <p className="text-[11px] text-gray-500">Signed {fmt(s.signed_at)} · {s.signer_email} · IP {s.ip || 'unknown'} · Envelope {s.envelope_id}{s.countersigned_at ? ` · Countersigned ${fmt(s.countersigned_at)} by ${s.counter_name}` : ''}</p>
              </div>
              <span className={`text-[11px] font-bold rounded-full px-2.5 py-0.5 ${s.countersigned_at ? 'bg-[#E4F7EE] text-[#037f4c]' : 'bg-[#FEF3E2] text-[#B45309]'}`}>{s.countersigned_at ? 'Completed' : 'Awaiting countersignature'}</span>
              {s.url && <a href={s.url} target="_blank" rel="noreferrer" className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE]" style={{ color: GREEN }}>Open</a>}
              {s.download && <a href={s.download} download className="text-xs font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE]" style={{ color: GREEN }}>Download</a>}
              {!s.countersigned_at && <button onClick={() => { setCs(s); setSig(null) }} className="text-xs font-bold rounded-lg px-3 py-1.5 text-white" style={{ background: GREEN }}>Countersign</button>}
            </div>
          ))}
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div className={card}>
          <div className="px-4 py-3 border-b border-[#F1F3F9]"><p className="text-sm font-bold text-[#1A1D2E]">Not signed yet</p><p className="text-[11px] text-gray-500">Asked to sign at their next sign-in. Mark &ldquo;NDA on file&rdquo; for clients who already signed one outside the portal.</p></div>
          <div className="divide-y divide-[#F1F3F9] max-h-80 overflow-y-auto">
            {pending.map((a: any) => (
              <div key={a.id} className="px-4 py-2.5 flex items-center gap-3">
                <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-[#1A1D2E] truncate">{a.company_name || 'No company'}</p><p className="text-[11px] text-gray-500 truncate">{a.name || ''} · {a.email}{a.last_login_at ? '' : ' · never signed in'}</p></div>
                <button onClick={() => waive(a, true)} className="text-xs font-semibold text-gray-600 rounded-lg px-2.5 py-1 border border-[#E4E6EE]">NDA on file</button>
              </div>
            ))}
            {pending.length === 0 && <p className="px-4 py-6 text-center text-sm text-gray-400">Everyone has signed.</p>}
          </div>
        </div>
        <div className={card}>
          <div className="px-4 py-3 border-b border-[#F1F3F9]"><p className="text-sm font-bold text-[#1A1D2E]">NDA on file (not asked)</p></div>
          <div className="divide-y divide-[#F1F3F9] max-h-80 overflow-y-auto">
            {waived.map((a: any) => (
              <div key={a.id} className="px-4 py-2.5 flex items-center gap-3">
                <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-[#1A1D2E] truncate">{a.company_name || 'No company'}</p><p className="text-[11px] text-gray-500 truncate">{a.email} · marked {fmt(a.nda_waived_at)} by {a.nda_waived_by}</p></div>
                <button onClick={() => waive(a, false)} className="text-xs font-semibold text-gray-600 rounded-lg px-2.5 py-1 border border-[#E4E6EE]">Ask to sign</button>
              </div>
            ))}
            {waived.length === 0 && <p className="px-4 py-6 text-center text-sm text-gray-400">None.</p>}
          </div>
        </div>
      </div>

      {cs && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => setCs(null)} />
          <div className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl p-6 space-y-3">
            <p className="text-lg font-bold text-[#1A1D2E]">Countersign for beyondGREEN</p>
            <p className="text-xs text-gray-500">{cs.company} · signed by {cs.signer_name} on {fmt(cs.signed_at)}. Only sign if you are authorized to sign agreements for beyondGREEN biotech.</p>
            <input className={inp} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Signer name" />
            <input className={inp} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Title" />
            <div className="h-20 rounded-lg border-2 border-dashed border-[#D9DEE8] grid place-items-center">
              {sig ? <img src={sig.png} alt="Signature" className="h-16 w-auto" /> : <button onClick={() => setAdopt(true)} className="text-xs font-bold rounded-md px-4 py-1.5" style={{ background: '#FFF6CC', border: '2px solid #E9C400', color: '#6b5600' }}>✍ Sign</button>}
            </div>
            {sig && <button onClick={() => setAdopt(true)} className="text-xs font-semibold text-gray-500">Change signature</button>}
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setCs(null)} className="text-sm font-semibold rounded-lg px-4 py-2 border border-[#E4E6EE] text-gray-600">Cancel</button>
              <button onClick={countersign} disabled={!sig || busy || form.name.trim().length < 3 || !form.title.trim()} className="text-sm font-bold rounded-lg px-4 py-2 text-white disabled:opacity-40" style={{ background: GREEN }}>{busy ? 'Signing…' : 'Countersign and send'}</button>
            </div>
          </div>
          <AdoptSignature open={adopt} name={form.name} onClose={() => setAdopt(false)} onAdopt={a => { setSig(a); setAdopt(false); if (a.name) setForm(f => ({ ...f, name: a.name })) }} />
        </div>
      )}
    </div>
  )
}
