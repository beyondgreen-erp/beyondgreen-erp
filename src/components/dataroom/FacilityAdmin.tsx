'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ERP side of the private credit line dashboards (Finance > Data Room > Credit lines).
 * Keep the ledger here; the people you give access see the same numbers at portal.byndgrn.com/dataroom.
 */
import { useCallback, useEffect, useState } from 'react'

const G = '#037f4c'
const card = 'bg-white rounded-2xl border border-[#ECEEF3] shadow-sm'
const inp = 'h-10 border border-[#E4E6EE] rounded-lg px-3 text-sm w-full bg-white'
const th = 'px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500 whitespace-nowrap text-left'
const td = 'px-3 py-2.5 text-[13px] border-t border-[#F0F2F6] align-top'
const usd = (n: number) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (d?: string | null) => d ? new Date(d.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'
const KIND: Record<string, string> = { advance: 'Advance', repayment: 'Repayment', fee_payment: 'Fee payment' }
const get = async (a: string) => { const r = await fetch(`/api/dr-admin/${a}`, { cache: 'no-store' }); return { ok: r.ok, ...(await r.json().catch(() => ({}))) } }
const post = async (a: string, body: any) => { const r = await fetch(`/api/dr-admin/${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { ok: r.ok, ...(await r.json().catch(() => ({}))) } }

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]"><h3 className="font-semibold text-[16px]">{title}</h3><button onClick={onClose} className="text-gray-400 hover:text-gray-700"><i className="ti ti-x text-[20px]" /></button></div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

export default function FacilityAdmin({ viewers, flash, reloadAll }: { viewers: any[]; flash: (m: string) => void; reloadAll: () => void }) {
  const [d, setD] = useState<any>(null)
  const [editFac, setEditFac] = useState<any>(null)
  const [editEntry, setEditEntry] = useState<any>(null)
  const [grant, setGrant] = useState<any>(null)
  const load = useCallback(async () => { const r = await get('facilities'); if (r.ok) setD(r); else flash(r.error || 'Could not load') }, [flash])
  useEffect(() => { load() }, [load])
  if (!d) return <p className="text-sm text-gray-500">Loading credit lines…</p>

  async function saveFac(e: React.FormEvent) {
    e.preventDefault()
    const r = await post('facility-save', editFac)
    if (!r.ok) return flash(r.error)
    setEditFac(null); flash('Credit line saved.'); load()
  }
  async function saveEntry(e: React.FormEvent) {
    e.preventDefault()
    const r = await post('facility-entry-save', editEntry)
    if (!r.ok) return flash(r.error)
    setEditEntry(null); flash('Entry saved. Everyone with access sees it the next time they open the page.'); load()
  }
  async function removeEntry(x: any) {
    if (!window.confirm(`Remove this ${KIND[x.kind].toLowerCase()} of ${usd(x.amount)}?`)) return
    const r = await post('facility-entry-remove', { id: x.id }); if (r.ok) { flash('Entry removed.'); load() } else flash(r.error)
  }
  async function access(viewer_id: string, facility_id: string, on: boolean, show_documents?: boolean) {
    const r = await post('facility-access', { viewer_id, facility_id, grant: on, show_documents })
    if (r.ok) { flash(on ? 'Access given.' : 'Access removed.'); setGrant(null); load(); reloadAll() } else flash(r.error)
  }
  async function preview(id: string) { const r = await post('preview', { id }); if (r.ok) window.open('/dataroom', '_blank'); else flash(r.error) }
  async function shareLink(v: any) {
    const r = await post('preview-link-create', { viewer_id: v.id, hours: 72 })
    if (!r.ok) return flash(r.error)
    try { await navigator.clipboard.writeText(r.url); flash('Preview link copied. Opens without sign-in for 72 hours.') } catch { window.prompt('Preview link (opens without sign-in for 72 hours):', r.url) }
  }
  async function invite(v: any) {
    if (!window.confirm(`Email ${v.email} their sign-in link now?`)) return
    const r = await post('viewer-invite', { id: v.id }); if (r.ok) { flash('Invitation sent.'); load(); reloadAll() } else flash(r.error)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-gray-600 max-w-3xl">A private dashboard for an investor or board member funding a credit line: every advance, repayment and fee payment you enter here, with the balance and fees worked out automatically. They sign in the same way as the data room. You choose whether they also see the documents.</p>
        <button onClick={() => setEditFac({ name: 'Revolving trade advance facility', fee_pct: 4, fee_period_months: 3, limit_amount: '' })} className="h-10 px-4 rounded-lg text-white text-[13px] font-semibold" style={{ background: G }}><i className="ti ti-plus mr-1" />New credit line</button>
      </div>
      {d.facilities.length === 0 && <div className={`${card} p-8 text-sm text-gray-500 text-center`}>No credit lines yet.</div>}
      {d.facilities.map((f: any) => {
        const s = f.summary
        return (
          <section key={f.id} className={card}>
            <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 border-b border-[#EEF0F4]">
              <div><p className="font-semibold text-[16px]">{f.name}</p><p className="text-[12.5px] text-gray-500">{f.lender_name || 'No provider name'} · Limit {usd(f.limit_amount)} · {Number(f.fee_pct)}% per {f.fee_period_months} months or part</p></div>
              <div className="flex gap-2">
                <button onClick={() => setEditEntry({ facility_id: f.id, kind: 'advance', entry_date: new Date().toISOString().slice(0, 10), amount: '' })} className="h-9 px-3 rounded-lg text-white text-[13px] font-semibold" style={{ background: G }}><i className="ti ti-plus mr-1" />Add entry</button>
                <button onClick={() => setEditFac({ ...f })} className="h-9 px-3 rounded-lg border border-[#E4E6EE] text-[13px]"><i className="ti ti-pencil mr-1" />Terms</button>
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3 px-5 py-4">
              {[['Total owed', s.total_owed], ['Principal open', s.principal_outstanding], ['Fees owed', s.fees_owed], ['Fees charged to date', s.fees_charged], ['Available', s.available]].map(([l, v]) => (
                <div key={l as string}><p className="text-[11.5px] text-gray-500">{l}</p><p className="text-[17px] font-bold tabular-nums">{usd(v as number)}</p></div>
              ))}
            </div>
            {s.next_fee && <p className="px-5 -mt-1 pb-3 text-[12.5px] text-gray-600">Next fee: {usd(s.next_fee.fee)} on {day(s.next_fee.date)} if the {day(s.next_fee.tranche)} advance is still open.</p>}
            <div className="overflow-x-auto">
              <table className="w-full"><thead><tr><th className={th}>Date</th><th className={th}>Type</th><th className={th}>Memo</th><th className={th}>Reference</th><th className={th + ' text-right'}>Amount</th><th className={th} /></tr></thead>
                <tbody>
                  {f.entries.length === 0 && <tr><td colSpan={6} className={td + ' text-center text-gray-500'}>No entries yet.</td></tr>}
                  {[...f.entries].reverse().map((x: any) => (
                    <tr key={x.id}><td className={td}>{day(x.entry_date)}</td><td className={td}>{KIND[x.kind]}</td><td className={td}>{x.memo || '—'}</td><td className={td}>{x.reference || '—'}</td><td className={td + ' text-right tabular-nums font-semibold'}>{usd(x.amount)}</td>
                      <td className={td + ' text-right whitespace-nowrap'}><button onClick={() => setEditEntry({ ...x })} className="text-gray-500 hover:text-gray-800 px-1"><i className="ti ti-pencil" /></button><button onClick={() => removeEntry(x)} className="text-gray-400 hover:text-red-600 px-1"><i className="ti ti-trash" /></button></td></tr>
                  ))}
                </tbody></table>
            </div>
            <div className="px-5 py-4 border-t border-[#EEF0F4]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2"><p className="font-semibold text-[14px]">Who can see this dashboard</p><button onClick={() => setGrant({ facility_id: f.id, viewer_id: '', show_documents: false })} className="text-[13px] font-semibold" style={{ color: G }}><i className="ti ti-user-plus mr-1" />Give access</button></div>
              {f.viewers.length === 0 ? <p className="text-[13px] text-gray-500">Nobody yet. Add the person under People &amp; access first, then give them access here.</p> : (
                <ul className="divide-y divide-[#F0F2F6]">
                  {f.viewers.map((v: any) => (
                    <li key={v.id} className="py-2.5 flex flex-wrap items-center gap-3 text-[13px]">
                      <div className="flex-1 min-w-[200px]"><p className="font-semibold">{v.name || v.email}</p><p className="text-gray-500 text-[12px]">{v.email} · {v.show_documents === false ? 'Dashboard only' : 'Dashboard and data room documents'} · {v.invited_at ? 'Invited ' + day(v.invited_at) : 'Not invited yet'}{v.last_login_at ? ' · Last sign-in ' + day(v.last_login_at) : ''}{!v.is_active ? ' · Access off' : ''}</p></div>
                      <label className="flex items-center gap-1.5 text-[12.5px] text-gray-600"><input type="checkbox" checked={v.show_documents !== false} onChange={e => access(v.id, f.id, true, e.target.checked)} />Also show documents</label>
                      <button onClick={() => preview(v.id)} className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px]"><i className="ti ti-eye mr-1" />Preview</button>
                      <button onClick={() => shareLink(v)} className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px]"><i className="ti ti-link mr-1" />Preview link</button>
                      <button onClick={() => invite(v)} className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px]"><i className="ti ti-mail mr-1" />{v.invited_at ? 'Resend invite' : 'Send invite'}</button>
                      <button onClick={() => access(v.id, f.id, false)} className="h-8 px-3 rounded-lg text-[12.5px] text-red-600 hover:bg-red-50">Remove</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )
      })}

      {editFac && (
        <Modal title={editFac.id ? 'Credit line terms' : 'New credit line'} onClose={() => setEditFac(null)}>
          <form onSubmit={saveFac} className="space-y-3 text-[13px]">
            <label className="block">Name<input className={inp + ' mt-1'} value={editFac.name || ''} onChange={e => setEditFac({ ...editFac, name: e.target.value })} required /></label>
            <label className="block">Provided by (shown on the page)<input className={inp + ' mt-1'} value={editFac.lender_name || ''} onChange={e => setEditFac({ ...editFac, lender_name: e.target.value })} /></label>
            <div className="grid grid-cols-3 gap-3">
              <label className="block">Limit ($)<input className={inp + ' mt-1'} inputMode="decimal" value={editFac.limit_amount ?? ''} onChange={e => setEditFac({ ...editFac, limit_amount: e.target.value })} required /></label>
              <label className="block">Fee %<input className={inp + ' mt-1'} inputMode="decimal" value={editFac.fee_pct ?? ''} onChange={e => setEditFac({ ...editFac, fee_pct: e.target.value })} required /></label>
              <label className="block">Every (months)<input className={inp + ' mt-1'} inputMode="numeric" value={editFac.fee_period_months ?? ''} onChange={e => setEditFac({ ...editFac, fee_period_months: e.target.value })} required /></label>
            </div>
            <label className="block">Advance rate % (optional)<input className={inp + ' mt-1'} inputMode="decimal" value={editFac.advance_rate_pct ?? ''} onChange={e => setEditFac({ ...editFac, advance_rate_pct: e.target.value })} /></label>
            <label className="block">Repayment terms (shown on the page)<textarea className={inp + ' mt-1 h-24 py-2'} value={editFac.repayment_terms || ''} onChange={e => setEditFac({ ...editFac, repayment_terms: e.target.value })} /></label>
            <label className="block">Note at the top of the page (optional)<textarea className={inp + ' mt-1 h-20 py-2'} value={editFac.note_to_viewer || ''} onChange={e => setEditFac({ ...editFac, note_to_viewer: e.target.value })} /></label>
            <button className="h-10 px-5 rounded-lg text-white font-semibold" style={{ background: G }}>Save</button>
          </form>
        </Modal>
      )}

      {editEntry && (
        <Modal title={editEntry.id ? 'Edit entry' : 'Add entry'} onClose={() => setEditEntry(null)}>
          <form onSubmit={saveEntry} className="space-y-3 text-[13px]">
            <div className="grid grid-cols-3 gap-2">
              {(['advance', 'repayment', 'fee_payment'] as const).map(k => (
                <button type="button" key={k} onClick={() => setEditEntry({ ...editEntry, kind: k })} className={`h-10 rounded-lg border text-[13px] ${editEntry.kind === k ? 'border-[#037f4c] bg-[#E7F3EC] font-semibold text-[#037f4c]' : 'border-[#E4E6EE]'}`}>{KIND[k]}</button>
              ))}
            </div>
            <p className="text-[12px] text-gray-500">{editEntry.kind === 'advance' ? 'Money advanced to us on the line.' : editEntry.kind === 'repayment' ? 'Principal we paid back. It pays down the oldest advance first.' : 'Fees we paid the lender (not principal).'}</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">Date<input type="date" className={inp + ' mt-1'} value={editEntry.entry_date || ''} onChange={e => setEditEntry({ ...editEntry, entry_date: e.target.value })} required /></label>
              <label className="block">Amount ($)<input className={inp + ' mt-1'} inputMode="decimal" value={editEntry.amount ?? ''} onChange={e => setEditEntry({ ...editEntry, amount: e.target.value })} required /></label>
            </div>
            <label className="block">Memo (shown on their page)<input className={inp + ' mt-1'} value={editEntry.memo || ''} onChange={e => setEditEntry({ ...editEntry, memo: e.target.value })} placeholder="e.g. Materials for the Walmart 120ct launch" /></label>
            <label className="block">Reference (wire or check number, optional)<input className={inp + ' mt-1'} value={editEntry.reference || ''} onChange={e => setEditEntry({ ...editEntry, reference: e.target.value })} /></label>
            <button className="h-10 px-5 rounded-lg text-white font-semibold" style={{ background: G }}>Save</button>
          </form>
        </Modal>
      )}

      {grant && (
        <Modal title="Give access to this dashboard" onClose={() => setGrant(null)}>
          <div className="space-y-3 text-[13px]">
            <label className="block">Person<select className={inp + ' mt-1'} value={grant.viewer_id} onChange={e => setGrant({ ...grant, viewer_id: e.target.value })}>
              <option value="">Choose…</option>
              {viewers.filter(v => v.is_active).map(v => <option key={v.id} value={v.id}>{v.name || v.email} ({v.email})</option>)}
            </select></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={grant.show_documents} onChange={e => setGrant({ ...grant, show_documents: e.target.checked })} />Also show the data room documents</label>
            <p className="text-[12px] text-gray-500">Not listed? Add them under People &amp; access first. Nothing is emailed until you press Send invite.</p>
            <button disabled={!grant.viewer_id} onClick={() => access(grant.viewer_id, grant.facility_id, true, grant.show_documents)} className="h-10 px-5 rounded-lg text-white font-semibold disabled:opacity-50" style={{ background: G }}>Give access</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
