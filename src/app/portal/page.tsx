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


// Prospect view: an account with quotes but no orders yet (a quoted lead). Their quote comes first,
// then a clearly labelled preview of what live clients see, to show what working with us looks like.
function ExampleTag() { return <span className="text-[10px] font-bold uppercase tracking-wider rounded-full px-2 py-0.5 bg-amber-50 text-amber-700 border border-amber-200">Example</span> }

function ProspectOverview({ quotes }: { quotes: any[] }) {
  const open = quotes.filter(q => q.can_accept)
  const steps = [
    { t: quotes.length ? 'Review your quote' : 'Request your first quote', d: quotes.length ? 'Pricing, quantities and terms, all in one place.' : 'Pick a product and tell us the quantity you need.', done: quotes.length > 0, href: quotes.length ? undefined : '/portal/products' },
    { t: 'Accept it online', d: 'One click, with your PO number if you have one.', done: quotes.some(q => ['Accepted', 'Converted'].includes(q.status)) },
    { t: 'Complete your company profile', d: 'Billing, shipping and tax details for your account.', href: '/portal/account' },
    { t: 'Browse the product catalog', d: 'See everything we make and request a quote on any item.', href: '/portal/products' },
    { t: 'Track your first order live', d: 'From confirmation to production to delivery.' },
  ]
  const impact = [{ m: 'Jan', v: 38 }, { m: 'Feb', v: 52 }, { m: 'Mar', v: 61 }, { m: 'Apr', v: 74 }, { m: 'May', v: 88 }, { m: 'Jun', v: 100 }]
  return (
    <div className="space-y-6">
      <section className="rounded-2xl p-6 text-white shadow-sm" style={{ background: 'linear-gradient(120deg,#06512f,#0b8a4f 60%,#5fb84a)' }}>
        <p className="text-[11px] font-bold uppercase tracking-[.14em] text-white/70">Welcome to beyondGREEN</p>
        <h2 className="text-2xl font-extrabold mt-1">{open.length ? (open.length > 1 ? `You have ${open.length} quotes ready for review` : 'Your quote is ready for review') : quotes.length ? 'Your quotes are in one place' : 'Your account is ready'}</h2>
        <p className="text-sm text-white/85 mt-1 max-w-2xl">{quotes.length ? 'Everything about your project lives here: your quotes today, and live order tracking, impact reports and easy reordering once you place your first order.' : 'Browse our products and request a quote, or tell us about a custom project. Your quotes, orders, tracking and impact reports will all live here.'}</p>
        <div className="flex flex-wrap gap-2 mt-4">
          {quotes.length
            ? <Link href="/portal/quotes" className="inline-flex items-center rounded-lg px-4 py-2 text-sm font-bold bg-white" style={{ color: '#06512f' }}>{open.length ? (open.length > 1 ? 'Review your quotes →' : 'Review and accept your quote →') : 'View your quotes →'}</Link>
            : <Link href="/portal/products" className="inline-flex items-center rounded-lg px-4 py-2 text-sm font-bold bg-white" style={{ color: '#06512f' }}>Browse products and request a quote →</Link>}
          <Link href="/portal/book" className="inline-flex items-center rounded-lg px-4 py-2 text-sm font-semibold border border-white/40 text-white hover:bg-white/10">Book a call with us</Link>
        </div>
      </section>

      <div className="grid lg:grid-cols-[1fr_320px] gap-6 items-start">
        <div className="space-y-6">
          <section className={cardCls}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]">
              <h2 className="font-semibold text-[15px]" style={{ color: INK }}>Your quotes</h2>
              <Link href="/portal/quotes" className="text-[13px] font-semibold" style={{ color: GREEN }}>Open quotes</Link>
            </div>
            {quotes.length === 0 ? <p className="px-5 py-6 text-[13px] text-gray-500">No quotes yet. Request one from the <Link href="/portal/products" className="font-semibold" style={{ color: GREEN }}>Products</Link> page and it will appear here.</p> : (
              <div className="divide-y divide-[#F1F3F6]">
                {quotes.slice(0, 6).map(q => (
                  <Link key={q.id} href="/portal/quotes" className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FAFBFC]">
                    <div className="min-w-0"><p className="text-[14px] font-semibold truncate" style={{ color: INK }}>{q.name || `Quote ${q.number}`}</p><p className="text-[12px] text-gray-500">Quote {q.number} · {fmtDate(q.date)}{q.expires ? ` · valid until ${fmtDate(q.expires)}` : ''}{q.total ? ` · ${money(q.total)}` : ''}</p></div>
                    <div className="flex items-center gap-2"><Pill tone={q.stage?.tone}>{q.stage?.label}</Pill>{q.can_accept && <span className="text-[12px] font-bold" style={{ color: GREEN }}>Review →</span>}</div>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className={cardCls}>
            <div className="px-5 py-4 border-b border-[#EEF0F4]">
              <h2 className="font-semibold text-[15px]" style={{ color: INK }}>What you get as a beyondGREEN client</h2>
              <p className="text-[12px] text-gray-500 mt-0.5">A preview of your account once your first order is placed. The figures below are examples.</p>
            </div>
            <div className="p-5 grid md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-[#EEF0F4] p-4">
                <div className="flex items-center justify-between mb-3"><p className="text-[13px] font-semibold" style={{ color: INK }}>Live order tracking</p><ExampleTag /></div>
                <p className="text-[12px] text-gray-500 mb-2">SO 12345 · 120 cases · ship by Mar 14</p>
                <Journey label="In Production" />
                <p className="text-[11px] text-gray-400 mt-2">Every order, step by step, with email updates at each milestone.</p>
              </div>
              <div className="rounded-xl border border-[#EEF0F4] p-4">
                <div className="flex items-center justify-between mb-3"><p className="text-[13px] font-semibold" style={{ color: INK }}>Your impact report</p><ExampleTag /></div>
                <div className="flex items-end gap-1.5 h-20">
                  {impact.map(b => <div key={b.m} className="flex-1 flex flex-col items-center gap-1"><div className="w-full rounded-t-md" style={{ height: `${b.v * 0.7}px`, background: 'linear-gradient(180deg,#5fb84a,#0b8a4f)' }} /><span className="text-[10px] text-gray-400">{b.m}</span></div>)}
                </div>
                <p className="text-[11px] text-gray-400 mt-2">Pounds of plastic kept out of landfill by your orders, ready to share with your customers.</p>
              </div>
              <div className="rounded-xl border border-[#EEF0F4] p-4">
                <div className="flex items-center justify-between mb-3"><p className="text-[13px] font-semibold" style={{ color: INK }}>One-click reorders</p><ExampleTag /></div>
                <div className="flex items-center justify-between rounded-lg bg-[#F7FAF8] px-3 py-2"><div><p className="text-[13px] font-semibold" style={{ color: INK }}>SO 12301</p><p className="text-[11px] text-gray-500">Shipped Feb 2</p></div><span className="text-[12px] font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] bg-white" style={{ color: GREEN }}>Reorder</span></div>
                <p className="text-[11px] text-gray-400 mt-2">Your products and pricing saved, so reordering takes seconds.</p>
              </div>
              <div className="rounded-xl border border-[#EEF0F4] p-4">
                <div className="flex items-center justify-between mb-3"><p className="text-[13px] font-semibold" style={{ color: INK }}>Invoices and documents</p><ExampleTag /></div>
                <div className="flex items-center justify-between text-[13px]"><span style={{ color: INK }}>Invoice 30112</span><span className="text-[11px] text-emerald-700 font-semibold">Paid</span></div>
                <div className="flex items-center justify-between text-[13px] mt-1.5"><span style={{ color: INK }}>Invoice 30188</span><span className="text-[11px] text-amber-700 font-semibold">Due Mar 30</span></div>
                <p className="text-[11px] text-gray-400 mt-2">Every invoice, PO and certificate for your account, always downloadable.</p>
              </div>
            </div>
          </section>
        </div>

        <div className="space-y-6">
          <section className={`${cardCls} p-5`}>
            <h2 className="font-semibold text-[15px] mb-3" style={{ color: INK }}>Getting started</h2>
            <ol className="space-y-3">
              {steps.map((s, i) => (
                <li key={s.t} className="flex gap-3">
                  <span className={`w-6 h-6 shrink-0 rounded-full grid place-items-center text-[12px] font-bold ${s.done ? 'text-white' : 'text-gray-500 bg-gray-100'}`} style={s.done ? { background: GREEN } : {}}>{s.done ? '✓' : i + 1}</span>
                  <div className="min-w-0">{s.href ? <Link href={s.href} className="text-[13px] font-semibold hover:underline" style={{ color: INK }}>{s.t}</Link> : <p className="text-[13px] font-semibold" style={{ color: INK }}>{s.t}</p>}<p className="text-[12px] text-gray-500">{s.d}</p></div>
                </li>
              ))}
            </ol>
          </section>
          <section className={`${cardCls} p-5`}>
            <h2 className="font-semibold text-[15px] mb-2" style={{ color: INK }}>Why teams choose us</h2>
            <ul className="space-y-2 text-[13px] text-gray-600">
              <li>Plant-based, compostable products made in Santa Ana, California</li>
              <li>BPI certified, T&Uuml;V Austria certified and USDA BioPreferred</li>
              <li>Order status from confirmation to delivery, live</li>
              <li>A dedicated team, one message away</li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  )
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
  // Older shipments imported from QuickBooks (no ERP order behind them). They make an account a client too.
  const past: any[] = orders?.past_shipments || []

  if (loading) return <div className={`${cardCls} p-10 text-center text-sm text-gray-400`}>Loading your account…</div>
  // A quoted lead: no orders, invoices or order requests yet.
  if (all.length === 0 && invoices.length === 0 && past.length === 0 && (orders?.requests || []).length === 0) return <ProspectOverview quotes={quotes} />

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border-2 border-[#037f4c] bg-[#E9F5EE] px-5 py-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-bold text-[15px]" style={{ color: INK }}>Need another order or have a question?</p>
          <p className="text-[13px] text-gray-600">Place an order here, with or without a PO, or send us a message right from the portal. We reply within one business day.</p>
        </div>
        <button onClick={() => window.dispatchEvent(new Event('portal:message'))} className={btnGhostCls}>Message us</button>
        <Link href="/portal/orders?new=1" className={btnCls} style={{ background: GREEN }}>Place an order</Link>
      </div>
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
                          <td className="px-5 py-3"><Link href={`/portal/orders#${o.id}`} className="font-semibold" style={{ color: INK }}>SO {o.number}</Link>{o.po && <span className="block text-[12px] text-gray-500">PO {o.po}</span>}{o.summary && <span className="block text-[12px] font-semibold text-[#1D4ED8]">{o.summary}</span>}</td>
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

          {recentShipped.length === 0 && past.length > 0 && (
            <section className={cardCls}>
              <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]">
                <h2 className="font-semibold text-[15px]" style={{ color: INK }}>Recent shipments</h2>
                <Link href="/portal/orders" className="text-[13px] font-semibold" style={{ color: GREEN }}>Order history</Link>
              </div>
              <div className="divide-y divide-[#F1F3F6]">
                {past.slice(0, 5).map((p, i) => (
                  <div key={i} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                    <div className="min-w-0"><p className="text-[14px] font-semibold" style={{ color: INK }}>{p.date ? `Shipped ${fmtDate(p.date)}` : 'Shipment'}{p.po ? <span className="text-gray-500 font-normal"> · PO {p.po}</span> : null}</p><p className="text-[12px] text-gray-500">{[p.carrier, p.total ? money(p.total) : null].filter(Boolean).join(' · ') || 'Delivered'}</p></div>
                    <div className="flex items-center gap-2"><Pill tone="green">Shipped</Pill><Link href="/portal/orders?new=1" className="text-[12px] font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] hover:bg-gray-50" style={{ color: GREEN }}>Order again</Link></div>
                  </div>
                ))}
              </div>
            </section>
          )}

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
