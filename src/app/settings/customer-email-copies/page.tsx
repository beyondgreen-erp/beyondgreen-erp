'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
import { useCallback, useEffect, useState } from 'react'

const card = 'bg-white border border-[#E4E6EE] rounded-xl p-5 mb-5'
const inp = 'w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500'
const btn = 'text-sm font-medium px-4 py-2 rounded-lg border transition-colors disabled:opacity-50'
const fmtWhen = (v: string | null) => v ? new Date(v).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''

const COVERED = [
  'Client portal emails (welcome and set-password invites, order and quote updates, call bookings, NDAs, sample and release requests, replies from the team)',
  'Website emails (compliance pack requests and approvals, starter kits, Design Center quotes and orders, template library)',
  'Order Received and Sales Order Confirmation emails sent from the Order Pipeline',
  'Sample shipment emails sent from the Samples board',
  'Customer proof approval emails',
  'The daily Odoo order report sent to Civil Doody',
]

async function api(body: any) {
  const res = await fetch('/api/customer-email-copies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j?.error || 'Something went wrong')
  return j
}

export default function CustomerEmailCopiesSettings() {
  const [data, setData] = useState<any>(null)
  const [team, setTeam] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ ok: boolean; msg: string } | null>(null)

  const load = useCallback(async () => {
    try { const j = await api({ action: 'settings' }); setData(j); setTeam(j.settings.team_emails.join(', ')) }
    catch (e: any) { setNotice({ ok: false, msg: e.message }) }
  }, [])
  useEffect(() => { load() }, [load])

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key); setNotice(null)
    try { const m = await fn(); if (m) setNotice({ ok: true, msg: m }) } catch (e: any) { setNotice({ ok: false, msg: e.message }) }
    setBusy('')
  }

  if (!data) return <div className="p-8 text-sm text-gray-500">{notice?.msg || 'Loading…'}</div>
  const on = !!data.settings.enabled
  const isAdmin = !!data.isAdmin

  return (
    <div className="p-4 md:p-8 min-h-screen max-w-3xl mx-auto">
      <div className="mb-6">
        <span className="text-xs font-semibold px-2 py-0.5 rounded-full border bg-emerald-500/10 text-emerald-700 border-emerald-500/30">SETTINGS</span>
        <h1 className="text-2xl font-semibold text-[#1A1D2E] mt-1">Customer Email Copies</h1>
        <p className="text-gray-500 text-sm mt-0.5">Every email the ERP, the client portal or the website sends to a customer also goes to the team as a separate email marked “Internal notification, do not respond.” The customer never sees a CC or BCC. Sign-in and approval links are removed from the copy.</p>
      </div>

      {notice && <div className={`mb-4 text-sm px-3 py-2.5 rounded-lg border ${notice.ok ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}`}>{notice.msg}</div>}

      <div className={card}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-[#1A1D2E]">Internal copies are {on ? <span className="text-emerald-700">ON</span> : <span className="text-gray-500">OFF</span>}</p>
            <p className="text-xs text-gray-500 mt-0.5">{on ? 'The team gets a copy of every customer email.' : 'Customers still get their emails, but the team gets no copy.'}</p>
          </div>
          {isAdmin && (
            <button disabled={!!busy} onClick={() => run('mode', async () => {
              if (on && !confirm('Turn off internal copies? The team will stop getting copies of customer emails.')) return
              await api({ action: 'save', enabled: !on }); await load(); return on ? 'Internal copies are off.' : 'Internal copies are on.'
            })} className={`${btn} ${on ? 'bg-white border-gray-300 text-gray-700' : 'bg-emerald-600 border-emerald-600 text-white'}`}>{on ? 'Turn off' : 'Turn on'}</button>
          )}
        </div>
      </div>

      <div className={card}>
        <p className="text-sm font-semibold text-[#1A1D2E] mb-1">Internal copy goes to</p>
        <p className="text-xs text-gray-500 mb-2">Company addresses only. Separate addresses with commas.</p>
        <textarea className={inp} rows={2} value={team} disabled={!isAdmin} onChange={e => setTeam(e.target.value)} />
        {isAdmin && <button disabled={!!busy} onClick={() => run('team', async () => { await api({ action: 'save', team_emails: team }); await load(); return 'Saved.' })} className={`${btn} mt-3 bg-white border-emerald-600 text-emerald-700`}>{busy === 'team' ? 'Saving…' : 'Save'}</button>}
      </div>

      <div className={card}>
        <p className="text-sm font-semibold text-[#1A1D2E] mb-2">Customer emails that get a copy</p>
        <ul className="list-disc pl-5 text-xs text-gray-600 space-y-1">{COVERED.map(c => <li key={c}>{c}</li>)}</ul>
        <p className="text-xs text-gray-500 mt-3">Shipment notices send their own internal copy, set on <a className="text-emerald-700 underline" href="/settings/shipment-emails">Shipment Emails</a>. Emails sent from your own Outlook (like the Walmart weekly report) are already in your Sent Items.</p>
      </div>

      <div className={card}>
        <p className="text-sm font-semibold text-[#1A1D2E] mb-3">Recent copies</p>
        {(data.log as any[]).length === 0 ? <p className="text-xs text-gray-400">No customer emails have gone out since this was set up.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-xs">
            <thead><tr className="text-gray-400 text-left"><th className="py-1.5 pr-3">When</th><th className="pr-3">From</th><th className="pr-3">Customer</th><th className="pr-3">Subject</th><th>Copy</th></tr></thead>
            <tbody>{(data.log as any[]).map(r => (
              <tr key={r.id} className="border-t border-[#EEF0F4] align-top">
                <td className="py-1.5 pr-3 whitespace-nowrap text-gray-500">{fmtWhen(r.created_at)}</td>
                <td className="pr-3">{r.source || ''}</td>
                <td className="pr-3 break-all">{(r.customer_to || []).join(', ')}</td>
                <td className="pr-3">{r.subject}</td>
                <td>{r.ok ? <span className="px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">sent</span> : <span className="px-2 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-200" title={r.error || ''}>failed</span>}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  )
}
