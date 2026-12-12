'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// ERP admin for client portal sample requests: the shipping we cover per request (shown to every
// client) and who gets notified when a request comes in. Requests land on Operations > Samples.
import { useCallback, useEffect, useState } from 'react'

const GREEN = '#037f4c'
const post = async (body: any = {}) => {
  const r = await fetch('/api/portal/self/staff-sample-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: r.ok, data: await r.json().catch(() => ({})) }
}
const inputCls = 'w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#037f4c]/30'

export default function PortalSampleSettings() {
  const [d, setD] = useState<any>(null)
  const [cap, setCap] = useState('')
  const [notify, setNotify] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { ok, data } = await post()
    if (!ok) { setMsg(data.error || 'Could not load the settings.'); return }
    setD(data); setCap(data.cap == null ? '' : String(data.cap)); setNotify(data.notify || '')
  }, [])
  useEffect(() => { load() }, [load])

  async function save() {
    setBusy(true); setMsg('')
    const { ok, data } = await post({ save: true, cap, notify })
    setBusy(false)
    if (!ok) { setMsg(data.error || 'Could not save.'); return }
    setD(data); setMsg('Saved. Every client portal now shows the new wording.')
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-[#ECEEF3] shadow-sm">
        <div className="px-4 py-3 border-b border-[#EEF0F4]">
          <p className="text-sm font-bold text-[#1A1D2E]">Sample request settings</p>
          <p className="text-xs text-gray-500">Clients request samples from the Samples page in their portal. Each request lands on Operations &gt; Samples under Pending Sample Shipments.</p>
        </div>
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1">Sample shipping we cover per client each month (USD)</label>
            <input value={cap} onChange={e => setCap(e.target.value)} placeholder="Not set" inputMode="decimal" className={inputCls} />
            <p className="text-[11px] text-gray-400 mt-1">Shipping cost only. It counts the ship cost entered on each Samples board card this month. Blank: clients are told the team will confirm shipping. 0: all sample shipping is billed.</p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1">Tag these people on new requests</label>
            <input value={notify} onChange={e => setNotify(e.target.value)} placeholder="name@beyondgreenbiotech.com, ..." className={inputCls} />
            <p className="text-[11px] text-gray-400 mt-1">Comma separated. Now tagging: {(d?.notify_effective || []).join(', ') || '…'}</p>
          </div>
        </div>
        {d && <div className="px-4 pb-3"><p className="text-xs text-gray-500"><span className="font-semibold text-gray-600">Clients currently see:</span> {d.shipping_note}</p></div>}
        <div className="px-4 pb-4 flex items-center gap-3">
          <button onClick={save} disabled={busy} className="rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ background: GREEN }}>{busy ? 'Saving…' : 'Save'}</button>
          {msg && <p className="text-xs text-gray-600">{msg}</p>}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-[#ECEEF3] shadow-sm">
        <div className="px-4 py-3 border-b border-[#EEF0F4] flex items-center"><p className="text-sm font-bold text-[#1A1D2E] flex-1">Recent portal sample requests</p><a href="/operations/samples" className="text-xs font-semibold hover:underline" style={{ color: GREEN }}>Open Samples board</a></div>
        {!d ? <p className="p-6 text-sm text-gray-400 text-center">Loading...</p> : (d.recent || []).length === 0 ? <p className="p-6 text-sm text-gray-400 text-center">No sample requests from the portal yet.</p> : (
          <div className="divide-y divide-[#F1F3F9]">{d.recent.map((r: any) => (
            <div key={r.id} className="px-4 py-2 flex items-center gap-3">
              <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-[#1A1D2E] truncate">{r.name}</p><p className="text-[11px] text-gray-400 truncate">{r.product}</p></div>
              <span className="text-[11px] text-gray-500 whitespace-nowrap">{r.status || r.group_name}</span>
              <span className="text-[11px] text-gray-400 whitespace-nowrap">{new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
            </div>
          ))}</div>
        )}
      </div>
    </div>
  )
}
