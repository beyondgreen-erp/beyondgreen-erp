'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
import { useCallback, useEffect, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'

type Settings = { mode: 'off' | 'live'; team_emails: string[]; delay_minutes: number; include_retailers: boolean; live_since: string | null }

const card = 'bg-white border border-[#E4E6EE] rounded-xl p-5 mb-5'
const inp = 'w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500'
const btn = 'text-sm font-medium px-4 py-2 rounded-lg border transition-colors disabled:opacity-50'

const fmtWhen = (v: string | null) => v ? new Date(v).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
const STATUS_TONE: Record<string, string> = {
  sent: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  skipped: 'bg-gray-50 text-gray-500 border-gray-200',
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  working: 'bg-amber-50 text-amber-700 border-amber-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
}

async function api(body: any) {
  const res = await fetch('/api/orders/ship-notice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j?.error || 'Something went wrong')
  return j
}

export default function ShipmentEmailsSettings() {
  const sb = createSupabaseBrowserClient()
  const [data, setData] = useState<any>(null)
  const [team, setTeam] = useState('')
  const [delay, setDelay] = useState(10)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ ok: boolean; msg: string } | null>(null)
  const [order, setOrder] = useState('')
  const [preview, setPreview] = useState<{ subject: string; customerTo: string[]; html: string } | null>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<any[]>([])

  const load = useCallback(async () => {
    try {
      const j = await api({ action: 'settings' })
      setData(j); setTeam((j.settings as Settings).team_emails.join(', ')); setDelay(j.settings.delay_minutes)
    } catch (e: any) { setNotice({ ok: false, msg: e.message }) }
  }, [])
  useEffect(() => { load() }, [load])

  useEffect(() => {
    const t = setTimeout(async () => {
      if (q.trim().length < 2) { setHits([]); return }
      const { data: rows } = await sb.from('customers').select('id, company_name, email, ship_notice_opt_out').ilike('company_name', `%${q.trim()}%`).eq('is_merged', false).order('company_name').limit(8)
      setHits(rows || [])
    }, 250)
    return () => clearTimeout(t)
  }, [q]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key); setNotice(null)
    try { const m = await fn(); if (m) setNotice({ ok: true, msg: m }) } catch (e: any) { setNotice({ ok: false, msg: e.message }) }
    setBusy('')
  }

  if (!data) return <div className="p-8 text-sm text-gray-500">{notice?.msg || 'Loading…'}</div>
  const s: Settings = data.settings
  const isAdmin = !!data.isAdmin
  const live = s.mode === 'live'

  return (
    <div className="p-4 md:p-8 min-h-screen max-w-3xl mx-auto">
      <div className="mb-6">
        <span className="text-xs font-semibold px-2 py-0.5 rounded-full border bg-emerald-500/10 text-emerald-700 border-emerald-500/30">SETTINGS</span>
        <h1 className="text-2xl font-semibold text-[#1A1D2E] mt-1">Shipment Emails</h1>
        <p className="text-gray-500 text-sm mt-0.5">When a sales order moves to Shipped or Partially Shipped (by button, drag or bulk change), the customer gets a shipment notice with the carrier, tracking, BOL and items. The team gets its own separate internal copy, never a CC.</p>
      </div>

      {notice && <div className={`mb-4 text-sm px-3 py-2.5 rounded-lg border ${notice.ok ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}`}>{notice.msg}</div>}

      <div className={card}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-[#1A1D2E]">Customer emails are {live ? <span className="text-emerald-700">ON</span> : <span className="text-gray-500">OFF</span>}</p>
            <p className="text-xs text-gray-500 mt-0.5">{live ? `Live since ${fmtWhen(s.live_since)}. Orders that shipped before then are never emailed.` : 'Nothing is emailed while this is off, to customers or the team. Orders shipped while it is off are not emailed later.'}</p>
          </div>
          {isAdmin && (
            <button disabled={!!busy} onClick={() => run('mode', async () => {
              const next = live ? 'off' : 'live'
              if (next === 'live' && !confirm('Turn on shipment emails? From now on, customers will be emailed automatically when their orders ship.')) return
              await api({ action: 'save', mode: next }); await load(); return next === 'live' ? 'Shipment emails are on.' : 'Shipment emails are off.'
            })} className={`${btn} ${live ? 'bg-white border-gray-300 text-gray-700' : 'bg-emerald-600 border-emerald-600 text-white'}`}>{live ? 'Turn off' : 'Turn on'}</button>
          )}
        </div>
      </div>

      <div className={card}>
        <p className="text-sm font-semibold text-[#1A1D2E] mb-1">Team copy goes to</p>
        <p className="text-xs text-gray-500 mb-2">A separate internal copy of every shipment email, marked do not respond. Separate addresses with commas.</p>
        <textarea className={inp} rows={2} value={team} disabled={!isAdmin} onChange={e => setTeam(e.target.value)} />
        <div className="flex flex-wrap items-center gap-4 mt-3">
          <label className="text-xs text-gray-600 flex items-center gap-2">Wait
            <input type="number" min={1} max={240} className="w-16 border border-[#E4E6EE] rounded px-2 py-1 text-sm" value={delay} disabled={!isAdmin} onChange={e => setDelay(Number(e.target.value))} />
            minutes after an order ships before emailing (so tracking and items are saved first)</label>
        </div>
        <label className="flex items-center gap-2 mt-3 text-sm text-gray-700">
          <input type="checkbox" checked={s.include_retailers} disabled={!isAdmin || !!busy} onChange={e => run('ret', async () => { await api({ action: 'save', include_retailers: e.target.checked }); await load(); return 'Saved.' })} />
          Include Walmart and Chewy orders
        </label>
        {isAdmin && <button disabled={!!busy} onClick={() => run('team', async () => { await api({ action: 'save', team_emails: team, delay_minutes: delay }); await load(); return 'Saved.' })} className={`${btn} mt-4 bg-white border-emerald-600 text-emerald-700`}>{busy === 'team' ? 'Saving…' : 'Save'}</button>}
      </div>

      <div className={card}>
        <p className="text-sm font-semibold text-[#1A1D2E] mb-1">Preview or test an order</p>
        <p className="text-xs text-gray-500 mb-2">Enter an order number. A test only goes to you ({data.me}), never to the customer.</p>
        <div className="flex flex-wrap gap-2">
          <input className={`${inp} max-w-[200px]`} placeholder="Order # e.g. 31918" value={order} onChange={e => setOrder(e.target.value)} />
          <button disabled={!order || !!busy} onClick={() => run('prev', async () => { const j = await api({ action: 'preview', order }); setPreview(j) })} className={`${btn} bg-white border-gray-300 text-gray-700`}>{busy === 'prev' ? 'Loading…' : 'Preview'}</button>
          <button disabled={!order || !!busy} onClick={() => run('test', async () => { const j = await api({ action: 'test', order }); return `Test sent to ${j.sentTo.join(', ')}.` })} className={`${btn} bg-emerald-600 border-emerald-600 text-white`}>{busy === 'test' ? 'Sending…' : 'Send test to me'}</button>
        </div>
        {preview && (
          <div className="mt-4">
            <p className="text-xs text-gray-500">Subject: <span className="font-medium text-gray-800">{preview.subject}</span></p>
            <p className="text-xs text-gray-500 mb-2">Would go to: <span className="font-medium text-gray-800">{preview.customerTo.length ? preview.customerTo.join(', ') : 'No customer email on file (team copy only)'}</span></p>
            <iframe title="Email preview" srcDoc={preview.html} className="w-full h-[640px] border border-[#E4E6EE] rounded-lg bg-white" />
          </div>
        )}
      </div>

      <div className={card}>
        <p className="text-sm font-semibold text-[#1A1D2E] mb-1">Customers left out</p>
        <p className="text-xs text-gray-500 mb-3">These customers never get shipment emails (for example blind-ship accounts).</p>
        {(data.optedOut as any[]).length === 0 && <p className="text-xs text-gray-400">None.</p>}
        <div className="flex flex-wrap gap-2 mb-3">
          {Array.from(new Map((data.optedOut as any[]).map(c => [String(c.company_name || '').toLowerCase(), c])).values()).map((c: any) => (
            <span key={c.id} className="inline-flex items-center gap-1.5 text-xs bg-gray-50 border border-gray-200 rounded-full px-3 py-1">{c.company_name}
              {isAdmin && <button title="Include again" className="text-gray-400 hover:text-red-600" onClick={() => run('in', async () => {
                const same = (data.optedOut as any[]).filter(x => String(x.company_name || '').toLowerCase() === String(c.company_name || '').toLowerCase())
                for (const x of same) await api({ action: 'opt-out', customer_id: x.id, value: false })
                await load(); return `${c.company_name} will get shipment emails.`
              })}>×</button>}
            </span>
          ))}
        </div>
        {isAdmin && <>
          <input className={inp} placeholder="Search a customer to leave out…" value={q} onChange={e => setQ(e.target.value)} />
          {hits.length > 0 && <div className="border border-[#E4E6EE] rounded-lg mt-1 divide-y">
            {hits.map(h => <button key={h.id} disabled={h.ship_notice_opt_out} onClick={() => run('out', async () => { await api({ action: 'opt-out', customer_id: h.id, value: true }); setQ(''); setHits([]); await load(); return `${h.company_name} is left out.` })} className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 disabled:text-gray-400">{h.company_name}{h.email ? <span className="text-xs text-gray-400"> · {h.email}</span> : null}{h.ship_notice_opt_out ? ' (left out)' : ''}</button>)}
          </div>}
        </>}
      </div>

      <div className={card}>
        <p className="text-sm font-semibold text-[#1A1D2E] mb-3">Recent activity</p>
        {(data.log as any[]).length === 0 ? <p className="text-xs text-gray-400">No orders have shipped since this was set up.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-xs">
            <thead><tr className="text-gray-400 text-left"><th className="py-1.5 pr-3">Queued</th><th className="pr-3">Order</th><th className="pr-3">Customer</th><th className="pr-3">Result</th><th>Detail</th></tr></thead>
            <tbody>{(data.log as any[]).map(r => (
              <tr key={r.id} className="border-t border-[#EEF0F4] align-top">
                <td className="py-1.5 pr-3 whitespace-nowrap text-gray-500">{fmtWhen(r.created_at)}</td>
                <td className="pr-3 whitespace-nowrap"><a className="text-emerald-700 underline" href={`/sales/orders?item=${r.sales_order_id}`}>#{r.sales_orders?.order_number}</a></td>
                <td className="pr-3">{r.sales_orders?.customers?.company_name || ''}</td>
                <td className="pr-3"><span className={`px-2 py-0.5 rounded-full border ${STATUS_TONE[r.status] || ''}`}>{r.status}</span></td>
                <td className="text-gray-500">{r.status === 'sent' ? (r.customer_to?.length ? `To ${r.customer_to.join(', ')}` : 'No customer email; team copy only') : (r.skip_reason || r.error || '')}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  )
}
