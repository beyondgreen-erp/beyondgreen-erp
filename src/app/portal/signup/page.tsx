'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// Request access. The portal is invite-only for current clients: this form sends a request to the
// team, who match it to the client's ERP account and send an invitation. No account is created here.
export const dynamic = 'force-dynamic'
import { useEffect, useState } from 'react'
import AuthShell, { AuthLink } from '@/components/portal/AuthShell'

export default function RequestAccessPage() {
  const [f, setF] = useState<any>({ company: '', name: '', title: '', email: '', phone: '', account_ref: '', message: '', website_url: '' })
  const [t0, setT0] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)
  useEffect(() => { setT0(Date.now()) }, [])
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }))

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr('')
    if (!f.company.trim() || !f.name.trim() || !f.email.trim()) { setErr('Company, your name and work email are required.'); return }
    setBusy(true)
    try {
      const r = await fetch('/api/portal/self/request-access', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, t: t0 }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || 'Something went wrong. Please try again.'); return }
      setDone(true)
    } finally { setBusy(false) }
  }

  if (done) {
    return (
      <AuthShell eyebrow="Request received" title={<>Thank you. <span className="pa-grad">We will be in touch.</span></>}
        subtitle={<>We will confirm <strong>{f.company}</strong> as a current client and send an invitation to <strong>{f.email}</strong>, usually within one business day.</>}
        below={<>Already invited? <AuthLink href="/portal">Sign in</AuthLink></>}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span style={{ width: 52, height: 52, borderRadius: 16, background: '#E4F7EE', color: '#0E9C45', display: 'grid', placeItems: 'center', fontSize: 24, fontWeight: 800, flexShrink: 0 }}>✓</span>
          <div style={{ fontSize: 14, color: '#3D5446', lineHeight: 1.55 }}>The invitation comes from beyondGREEN with a link to set your password. Questions? Email <a className="pa-link" href="mailto:info@byndgrn.com">info@byndgrn.com</a>.</div>
        </div>
        <a href="/portal" className="pa-ghost" style={{ marginTop: 20 }}>Back to sign in</a>
      </AuthShell>
    )
  }

  return (
    <AuthShell eyebrow="Request access" title={<>For current <span className="pa-grad">beyondGREEN clients.</span></>}
      subtitle="The client portal is by invitation. Tell us who you are and we will match you to your account and send you an invite."
      below={<>Already invited? <AuthLink href="/portal">Sign in</AuthLink> · Not a client yet? <a className="pa-link" href="https://byndgrn.com">Contact sales</a></>}>
      <form onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
        {err && <div className="pa-err">{err}</div>}
        <label><span className="pa-lbl">Company *</span><input className="pa-in" value={f.company} onChange={e => set('company', e.target.value)} autoComplete="organization" /></label>
        <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
          <label><span className="pa-lbl">Your name *</span><input className="pa-in" value={f.name} onChange={e => set('name', e.target.value)} autoComplete="name" /></label>
          <label><span className="pa-lbl">Title</span><input className="pa-in" value={f.title} onChange={e => set('title', e.target.value)} autoComplete="organization-title" /></label>
          <label><span className="pa-lbl">Work email *</span><input type="email" className="pa-in" value={f.email} onChange={e => set('email', e.target.value)} autoComplete="email" /></label>
          <label><span className="pa-lbl">Phone</span><input type="tel" className="pa-in" value={f.phone} onChange={e => set('phone', e.target.value)} autoComplete="tel" /></label>
        </div>
        <label><span className="pa-lbl">Recent PO, invoice or sales order number</span><input className="pa-in" value={f.account_ref} onChange={e => set('account_ref', e.target.value)} placeholder="Helps us find your account faster" /></label>
        <label><span className="pa-lbl">Anything else we should know?</span><textarea className="pa-in" rows={3} value={f.message} onChange={e => set('message', e.target.value)} /></label>
        <input tabIndex={-1} autoComplete="off" value={f.website_url} onChange={e => set('website_url', e.target.value)} style={{ display: 'none' }} aria-hidden="true" />
        <button className="pa-btn" disabled={busy} style={{ marginTop: 4 }}>{busy ? 'Sending…' : 'Request access  →'}</button>
        <p style={{ margin: 0, fontSize: 12, color: '#6B7F71', textAlign: 'center' }}>Access is reviewed by our team. Nothing is shared until your account is confirmed.</p>
      </form>
    </AuthShell>
  )
}
