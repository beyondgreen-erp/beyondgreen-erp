'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// Client portal entry. Signed out: invite-only sign-in. Signed in: account overview pulled live from
// the ERP (orders, order status, quotes, invoices). Broker accounts get their own overview.
export const dynamic = 'force-dynamic'
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import AuthShell, { AuthLink } from '@/components/portal/AuthShell'
import BrokerHome from '@/components/portal/BrokerHome'
import PortalShell, { api, GREEN, INK, cardCls, btnCls, btnGhostCls, fmtDate, money, Pill } from '@/components/portal/PortalShell'

// Order journey shown on every active order.
const STEPS = ['Order Received', 'Confirmed', 'In Production', 'Ready', 'Shipped']
function stepIndex(label: string): number {
  const l = (label || '').toLowerCase()
  if (l.includes('deliver') || l.includes('complete') || l === 'shipped') return 4
  if (l.includes('partially')) return 3.5
  if (l.includes('ready')) return 3
  if (l.includes('quality') || l.includes('production')) return 2
  if (l.includes('confirm') || l.includes('preparing')) return 1
  return 0
}

function Journey({ label }: { label: string }) {
  const at = stepIndex(label)
  return (
    <div className="flex items-center gap-1.5 w-full max-w-[260px]">
      {STEPS.map((s, i) => (
        <span key={s} title={s} className="h-1.5 flex-1 rounded-full" style={{ background: i <= at ? GREEN : '#E5E8EE', opacity: i <= at ? 1 : 1 }} />
      ))}
    </div>
  )
}

function Stat({ label, value, sub, href }: { label: string; value: React.ReactNode; sub?: string; href?: string }) {
  const body = (
    <div className={`${cardCls} px-5 py-4 h-full hover:border-[#CFE6D8] transition-colors`}>
      <p className="text-[12px] font-medium text-gray-500">{label}</p>
      <p className="text-[28px] font-bold tracking-tight mt-1" style={{ color: INK }}>{value}</p>
      {sub && <p className="text-[12px] text-gray-400 mt-0.5">{sub}</p>}
    </div>
  )
  return href ? <Link href={href} className="block">{body}</Link> : body
}

function Overview() {
  const [orders, setOrders] = useState<any>(null)
  const [quotes, setQuotes] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    const [o, q] = await Promise.all([api('orders'), api('quotes')])
    if (o.ok) setOrders(o.data)
    if (q.ok) setQuotes(q.data.quotes || [])
    setLoading(false)
  }, [])
  useEffect(() => { load(); const id = setInterval(load, 60000); return () => clearInterval(id) }, [load])

  const all: any[] = useMemo(() => orders?.orders || [], [orders])
  const open = useMemo(() => all.filter(o => o.open), [all])
  const inProd = open.filter(o => { const i = stepIndex(o.stage?.label); return i >= 1 && i < 3 })
  const since = Date.now() - 90 * 86400000
  const shipped90 = all.filter(o => !o.open && o.shipped_on && new Date(o.shipped_on).getTime() >= since)
  const awaiting = quotes.filter(q => q.status === 'Sent')
  const invoices: any[] = orders?.invoices || []
  const balance = invoices.reduce((s, i) => s + (Number(i.balance) || 0), 0)
  const requests: any[] = (orders?.requests || []).filter((r: any) => r.status === 'Submitted')
  const recentShipped = all.filter(o => !o.open).slice(0, 5)

  if (loading) return <div className={`${cardCls} p-10 text-center text-sm text-gray-400`}>Loading your account…</div>

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Open orders" value={open.length} sub={requests.length ? `${requests.length} awaiting confirmation` : 'In progress with us'} href="/portal/orders" />
        <Stat label="In production" value={inProd.length} sub="Confirmed and being made" href="/portal/orders" />
        <Stat label="Shipped, last 90 days" value={shipped90.length} sub="Orders completed" href="/portal/orders" />
        {balance > 0
          ? <Stat label="Open balance" value={money(balance)} sub={`${invoices.filter(i => Number(i.balance) > 0).length} open invoices`} href="/portal/documents" />
          : <Stat label="Quotes to review" value={awaiting.length} sub="Ready for your approval" href="/portal/quotes" />}
      </div>

      <div className="grid lg:grid-cols-[1fr_320px] gap-6 items-start">
        <div className="space-y-6">
          <section className={cardCls}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]">
              <h2 className="font-semibold text-[15px]" style={{ color: INK }}>Active orders</h2>
              <Link href="/portal/orders" className="text-[13px] font-semibold" style={{ color: GREEN }}>View all orders</Link>
            </div>
            {requests.length > 0 && (
              <div className="divide-y divide-[#F1F3F6]">
                {requests.map(r => (
                  <div key={r.id} className="px-5 py-3.5 flex flex-wrap items-center gap-3 justify-between bg-[#FBFCFD]">
                    <div className="min-w-0"><p className="text-[14px] font-semibold" style={{ color: INK }}>Order request {r.request_number}{r.po_number ? <span className="text-gray-500 font-normal"> · PO {r.po_number}</span> : null}</p><p className="text-[12px] text-gray-500">Submitted {fmtDate(r.created_at)} · we will confirm it and assign a sales order number</p></div>
                    <Pill tone="amber">Awaiting confirmation</Pill>
                  </div>
                ))}
              </div>
            )}
            {open.length === 0 && requests.length === 0
              ? <div className="px-5 py-10 text-center"><p className="text-sm text-gray-500">No open orders right now.</p><Link href="/portal/orders?new=1" className={`${btnCls} mt-4`} style={{ background: GREEN }}>Place an order</Link></div>
              : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[13px] min-w-[620px]">
                    <thead><tr className="text-left text-[11px] uppercase tracking-wider text-gray-400 border-b border-[#F1F3F6]"><th className="px-5 py-2.5 font-semibold">Order</th><th className="py-2.5 font-semibold">Placed</th><th className="py-2.5 font-semibold">Ship by</th><th className="py-2.5 font-semibold">Progress</th><th className="py-2.5 pr-5 font-semibold text-right">Status</th></tr></thead>
                    <tbody className="divide-y divide-[#F1F3F6]">
                      {open.slice(0, 8).map(o => (
                        <tr key={o.id} className="hover:bg-[#FAFBFC]">
                          <td className="px-5 py-3"><Link href={`/portal/orders#${o.id}`} className="font-semibold" style={{ color: INK }}>SO {o.number}</Link>{o.po && <span className="block text-[12px] text-gray-500">PO {o.po}</span>}</td>
                          <td className="py-3 text-gray-600">{fmtDate(o.date)}</td>
                          <td className="py-3 text-gray-600">{o.ship_by ? fmtDate(o.ship_by) : '—'}</td>
                          <td className="py-3 pr-3"><Journey label={o.stage?.label} /></td>
                          <td className="py-3 pr-5 text-right"><Pill tone={o.stage?.tone}>{o.stage?.label}</Pill></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </section>

          {recentShipped.length > 0 && (
            <section className={cardCls}>
              <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]">
                <h2 className="font-semibold text-[15px]" style={{ color: INK }}>Recently completed</h2>
                <Link href="/portal/orders" className="text-[13px] font-semibold" style={{ color: GREEN }}>Order history</Link>
              </div>
              <div className="divide-y divide-[#F1F3F6]">
                {recentShipped.map(o => (
                  <div key={o.id} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                    <div className="min-w-0"><p className="text-[14px] font-semibold" style={{ color: INK }}>SO {o.number}{o.po ? <span className="text-gray-500 font-normal"> · PO {o.po}</span> : null}</p><p className="text-[12px] text-gray-500">{o.shipped_on ? `Shipped ${fmtDate(o.shipped_on)}` : `Placed ${fmtDate(o.date)}`}{o.total ? ` · ${money(o.total)}` : ''}</p></div>
                    <div className="flex items-center gap-2"><Pill tone={o.stage?.tone}>{o.stage?.label}</Pill>{o.lines?.length > 0 && <Link href={`/portal/orders?reorder=${o.id}`} className="text-[12px] font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] hover:bg-gray-50" style={{ color: GREEN }}>Reorder</Link>}</div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className="space-y-6">
          <section className={`${cardCls} p-5`}>
            <h2 className="font-semibold text-[15px] mb-3" style={{ color: INK }}>Quick actions</h2>
            <div className="grid gap-2">
              <Link href="/portal/orders?new=1" className={`${btnCls} w-full`} style={{ background: GREEN }}>Place an order</Link>
              <Link href="/portal/orders?new=1&po=1" className={`${btnGhostCls} w-full`}>Upload a PO</Link>
              <Link href="/portal/book" className={`${btnGhostCls} w-full`}>Book a call</Link>
            </div>
          </section>

          <section className={cardCls}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]">
              <h2 className="font-semibold text-[15px]" style={{ color: INK }}>Quotes</h2>
              <Link href="/portal/quotes" className="text-[13px] font-semibold" style={{ color: GREEN }}>All quotes</Link>
            </div>
            {quotes.length === 0 ? <p className="px-5 py-6 text-[13px] text-gray-500">No quotes yet.</p> : (
              <div className="divide-y divide-[#F1F3F6]">
                {quotes.slice(0, 4).map(q => (
                  <Link key={q.id} href="/portal/quotes" className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#FAFBFC]">
                    <div className="min-w-0"><p className="text-[13px] font-semibold truncate" style={{ color: INK }}>{q.name || q.number}</p><p className="text-[12px] text-gray-500">{fmtDate(q.date)}{q.total ? ` · ${money(q.total)}` : ''}</p></div>
                    <Pill tone={q.stage?.tone}>{q.stage?.label}</Pill>
                  </Link>
                ))}
              </div>
            )}
          </section>

          {invoices.length > 0 && (
            <section className={cardCls}>
              <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]">
                <h2 className="font-semibold text-[15px]" style={{ color: INK }}>Recent invoices</h2>
                <Link href="/portal/documents" className="text-[13px] font-semibold" style={{ color: GREEN }}>Documents</Link>
              </div>
              <div className="divide-y divide-[#F1F3F6]">
                {invoices.slice(0, 4).map((i, k) => (
                  <div key={k} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0"><p className="text-[13px] font-semibold" style={{ color: INK }}>Invoice {i.number}</p><p className="text-[12px] text-gray-500">{fmtDate(i.date)}{i.due ? ` · due ${fmtDate(i.due)}` : ''}</p></div>
                    <div className="text-right"><p className="text-[13px] font-semibold" style={{ color: INK }}>{money(i.total)}</p>{Number(i.balance) > 0 ? <p className="text-[11px] text-amber-700">{money(i.balance)} open</p> : <p className="text-[11px] text-emerald-700">Paid</p>}</div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

export default function ClientPortalPage() {
  const [phase, setPhase] = useState<'loading' | 'login' | 'broker' | 'app'>('loading')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const check = useCallback(async () => {
    const r = await fetch('/api/portal/me', { cache: 'no-store' })
    if (!r.ok) { setPhase('login'); return }
    const j = await r.json().catch(() => ({}))
    setPhase(j?.broker ? 'broker' : 'app')
  }, [])
  useEffect(() => { check() }, [check])

  async function login(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setBusy(true)
    try {
      const r = await fetch('/api/portal/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || 'Sign in failed.'); return }
      setPassword('')
      const next = new URLSearchParams(window.location.search).get('next')
      if (next && next.startsWith('/portal/')) { window.location.href = next; return }
      await check()
    } finally { setBusy(false) }
  }

  if (phase === 'loading') return <div className="min-h-screen grid place-items-center text-gray-400 bg-[#F6F7F9]">Loading…</div>
  if (phase === 'broker') return <BrokerHome />
  if (phase === 'login') {
    return (
      <AuthShell eyebrow="Client portal" title={<>Welcome <span className="pa-grad">back.</span></>}
        subtitle="Sign in to track your orders, reorder your products, review quotes and download invoices."
        below={<>Access is by invitation for current clients. Need access? <AuthLink href="/portal/signup">Request access</AuthLink></>}>
        <form onSubmit={login} style={{ display: 'grid', gap: 14 }}>
          {err && <div className="pa-err">{err}</div>}
          <label><span className="pa-lbl">Email</span><input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required className="pa-in" /></label>
          <label>
            <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}><span className="pa-lbl">Password</span><AuthLink href="/portal/forgot"><span style={{ fontSize: 12 }}>Forgot password?</span></AuthLink></span>
            <input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required className="pa-in" />
          </label>
          <button type="submit" disabled={busy} className="pa-btn" style={{ marginTop: 4 }}>{busy ? 'Signing in…' : 'Sign in  →'}</button>
        </form>
      </AuthShell>
    )
  }
  return (
    <PortalShell title="Overview" subtitle="Live from your beyondGREEN account">
      <Overview />
    </PortalShell>
  )
}
