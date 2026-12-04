'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ERP side of the investor reports (Finance > Data Room > Investor reports).
 * Each month: upload the QuickBooks P&L by month, check the figures, write a short note and wins,
 * attach the file if wanted, preview, then publish. Investors see published reports only.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'

const G = '#037f4c'
const card = 'bg-white rounded-2xl border border-[#ECEEF3] shadow-sm'
const inp = 'h-10 border border-[#E4E6EE] rounded-lg px-3 text-sm w-full bg-white'
const cellInp = 'h-8 w-full min-w-[96px] border border-[#E4E6EE] rounded-md px-2 text-[12.5px] text-right tabular-nums bg-white'
const th = 'px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500 whitespace-nowrap text-left'
const td = 'px-3 py-2 text-[13px] border-t border-[#F0F2F6] align-middle'
const FIELDS: [string, string][] = [['revenue', 'Revenue'], ['cogs', 'Cost of goods'], ['opex', 'Operating expense'], ['other_income', 'Other income'], ['net_income', 'Net income']]
const usd = (v: any) => v == null || v === '' ? '—' : (Number(v) < 0 ? '(' : '') + '$' + Math.abs(Number(v)).toLocaleString('en-US', { maximumFractionDigits: 0 }) + (Number(v) < 0 ? ')' : '')
const mLabel = (d: string) => new Date(String(d).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
const get = async (a: string) => { const r = await fetch(`/api/dr-admin/${a}`, { cache: 'no-store' }); return { ok: r.ok, ...(await r.json().catch(() => ({}))) } }
const post = async (a: string, body: any) => { const r = await fetch(`/api/dr-admin/${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { ok: r.ok, ...(await r.json().catch(() => ({}))) } }

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={onClose}>
      <div className={`bg-white rounded-2xl shadow-xl w-full ${wide ? 'max-w-4xl' : 'max-w-xl'} max-h-[90vh] overflow-y-auto`} onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]"><h3 className="font-semibold text-[16px]">{title}</h3><button onClick={onClose} className="text-gray-400 hover:text-gray-700"><i className="ti ti-x text-[20px]" /></button></div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

async function uploadToRoom(file: File): Promise<{ path: string } | { error: string }> {
  const u = await post('upload-url', { name: file.name })
  if (!u.ok) return { error: u.error || 'Upload failed' }
  const { error } = await createSupabaseBrowserClient().storage.from('dataroom').uploadToSignedUrl(u.path, u.token, file, { contentType: file.type || 'application/octet-stream' })
  if (error) return { error: error.message }
  return { path: u.path }
}

export default function ReportsAdmin({ viewers, flash, reloadAll }: { viewers: any[]; flash: (m: string) => void; reloadAll: () => void }) {
  const [d, setD] = useState<any>(null)
  const [edit, setEdit] = useState<any>(null)
  const [parsed, setParsed] = useState<any>(null)
  const [rows, setRows] = useState<Record<string, any>>({})
  const [busy, setBusy] = useState('')
  const [addViewer, setAddViewer] = useState('')
  const pick = useRef<HTMLInputElement>(null)
  const flashRef = useRef(flash); flashRef.current = flash

  const load = useCallback(async () => {
    const r = await get('fin-overview')
    if (!r.ok) return flashRef.current(r.error || 'Could not load')
    setD(r)
    const m: Record<string, any> = {}
    for (const x of r.months) m[String(x.month).slice(0, 10)] = { ...x }
    setRows(m)
  }, [])
  useEffect(() => { load() }, [load])
  if (!d) return <p className="text-sm text-gray-500">Loading investor reports…</p>

  const monthsShown = Object.keys(rows).sort().reverse()
  const dirty = monthsShown.filter(k => { const a = rows[k], b = d.months.find((x: any) => String(x.month).slice(0, 10) === k); return !b || FIELDS.some(([f]) => String(a[f] ?? '') !== String(b[f] ?? '')) })

  async function saveMonths(list: any[], source: string) {
    const r = await post('fin-months-save', { rows: list, source })
    if (!r.ok) return flash(r.error)
    flash(`${r.saved} month${r.saved === 1 ? '' : 's'} saved.`); setParsed(null); load()
  }
  async function onPL(files: FileList | null) {
    const f = files?.[0]; if (!f) return
    setBusy('Reading ' + f.name + '…')
    const up = await uploadToRoom(f)
    if ('error' in up) { setBusy(''); return flash(up.error) }
    const r = await post('fin-parse', { path: up.path })
    setBusy(''); if (pick.current) pick.current.value = ''
    if (!r.ok) return flash(r.error)
    setParsed({ ...r, source: f.name })
  }
  function addMonth() {
    const latest = monthsShown[0]
    const next = latest ? (() => { const x = new Date(latest + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + 1); return x.toISOString().slice(0, 10) })() : new Date().toISOString().slice(0, 7) + '-01'
    setRows({ ...rows, [next]: { month: next } })
  }
  async function saveReport(e: React.FormEvent) {
    e.preventDefault()
    let file: any = {}
    if (edit._file) {
      setBusy('Uploading the file…')
      const up = await uploadToRoom(edit._file)
      setBusy('')
      if ('error' in up) return flash(up.error)
      file = { file_path: up.path, file_name: edit._file.name, file_mime: edit._file.type, file_size: edit._file.size }
    }
    const r = await post('fin-report-save', { id: edit.id, period_end: edit.period_end, title: edit.title, note: edit.note, wins: edit.wins, remove_file: edit._remove, ...file })
    if (!r.ok) return flash(r.error)
    setEdit(null); flash('Report saved as ' + (edit.status === 'published' ? 'published.' : 'a draft. Preview it, then publish.')); load()
  }
  async function publish(x: any, on: boolean) {
    if (on && !window.confirm(`Publish the ${mLabel(x.period_end)} report? Everyone with report access will see it.`)) return
    const r = await post('fin-report-publish', { id: x.id, publish: on }); if (r.ok) { flash(on ? 'Published.' : 'Back to draft.'); load() } else flash(r.error)
  }
  async function remove(x: any) { if (!window.confirm('Remove this report?')) return; const r = await post('fin-report-remove', { id: x.id }); if (r.ok) { flash('Removed.'); load() } else flash(r.error) }
  async function preview(x?: any) {
    const v = d.viewers[0]
    if (!v) return flash('Give someone report access first, then preview as them.')
    const r = await post('preview', { id: v.id })
    if (!r.ok) return flash(r.error)
    window.open('/dataroom' + (x ? '?report=' + x.id : ''), '_blank')
  }
  async function access(id: string, on: boolean) { const r = await post('fin-access', { viewer_id: id, show_financials: on }); if (r.ok) { flash(on ? 'Report access given.' : 'Report access removed.'); setAddViewer(''); load(); reloadAll() } else flash(r.error) }

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-gray-600 max-w-3xl">Post the monthly results here instead of emailing a spreadsheet. Upload the QuickBooks Profit &amp; Loss (by month), check the figures, write a short note, then publish. Investors with report access see it on their private page, in the same format as the Growth Report, with live highlights from the ERP. Drafts are only visible to you.</p>

      {/* reports */}
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-[#EEF0F4]">
          <div><p className="font-semibold text-[16px]">Reports</p><p className="text-[12.5px] text-gray-500">One per month. The newest published report opens first.</p></div>
          <button onClick={() => setEdit({ period_end: monthsShown[0] || new Date().toISOString().slice(0, 7) + '-01', status: 'draft' })} className="h-9 px-3 rounded-lg text-white text-[13px] font-semibold" style={{ background: G }}><i className="ti ti-plus mr-1" />New report</button>
        </div>
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><th className={th}>Covers through</th><th className={th}>Title</th><th className={th}>File</th><th className={th}>Status</th><th className={th} /></tr></thead>
          <tbody>
            {d.reports.length === 0 && <tr><td colSpan={5} className={td + ' text-center text-gray-500'}>No reports yet.</td></tr>}
            {d.reports.map((x: any) => (
              <tr key={x.id}>
                <td className={td + ' font-semibold whitespace-nowrap'}>{mLabel(x.period_end)}</td>
                <td className={td}>{x.title || <span className="text-gray-400">Results through {mLabel(x.period_end)}</span>}</td>
                <td className={td}>{x.file_name || '—'}</td>
                <td className={td}>{x.status === 'published' ? <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">Published</span> : <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800">Draft</span>}</td>
                <td className={td + ' text-right whitespace-nowrap'}>
                  <button onClick={() => preview(x)} className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px] mr-1"><i className="ti ti-eye mr-1" />Preview</button>
                  <button onClick={() => setEdit({ ...x })} className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px] mr-1"><i className="ti ti-pencil" /></button>
                  {x.status === 'published' ? <button onClick={() => publish(x, false)} className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px] mr-1">Unpublish</button> : <button onClick={() => publish(x, true)} className="h-8 px-3 rounded-lg text-white text-[12.5px] font-semibold mr-1" style={{ background: G }}>Publish</button>}
                  <button onClick={() => remove(x)} className="h-8 px-2 rounded-lg text-gray-400 hover:text-red-600"><i className="ti ti-trash" /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>

      {/* monthly figures */}
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-[#EEF0F4]">
          <div><p className="font-semibold text-[16px]">Monthly figures</p><p className="text-[12.5px] text-gray-500">From the QuickBooks P&amp;L, accrual basis. Reports are worked out from these. Uploading again replaces the months in the file.</p></div>
          <div className="flex flex-wrap gap-2">
            <input ref={pick} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => onPL(e.target.files)} />
            <button onClick={() => pick.current?.click()} className="h-9 px-3 rounded-lg text-white text-[13px] font-semibold" style={{ background: G }} disabled={!!busy}><i className="ti ti-file-spreadsheet mr-1" />{busy || 'Upload QuickBooks P&L'}</button>
            <button onClick={addMonth} className="h-9 px-3 rounded-lg border border-[#E4E6EE] text-[13px]"><i className="ti ti-plus mr-1" />Add month by hand</button>
            {dirty.length > 0 && <button onClick={() => saveMonths(dirty.map(k => rows[k]), 'Entered in the ERP')} className="h-9 px-3 rounded-lg text-white text-[13px] font-semibold bg-amber-600">Save {dirty.length} change{dirty.length === 1 ? '' : 's'}</button>}
          </div>
        </div>
        <p className="px-5 pt-3 text-[12px] text-gray-500">In QuickBooks: Reports &gt; Profit &amp; Loss, set the dates, choose <b>Display columns by: Month</b>, then Export to Excel.</p>
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><th className={th}>Month</th>{FIELDS.map(([, l]) => <th key={l} className={th + ' text-right'}>{l}</th>)}<th className={th + ' text-right'}>Margin</th><th className={th}>Source</th></tr></thead>
          <tbody>
            {monthsShown.length === 0 && <tr><td colSpan={8} className={td + ' text-center text-gray-500'}>No months yet.</td></tr>}
            {monthsShown.map(k => {
              const r = rows[k], rev = Number(r.revenue), cg = Number(r.cogs)
              return (
                <tr key={k} className={dirty.includes(k) ? 'bg-amber-50/40' : ''}>
                  <td className={td + ' font-semibold whitespace-nowrap'}>{mLabel(k)}</td>
                  {FIELDS.map(([f]) => <td key={f} className={td}><input className={cellInp} inputMode="decimal" value={r[f] ?? ''} onChange={e => setRows({ ...rows, [k]: { ...r, [f]: e.target.value } })} /></td>)}
                  <td className={td + ' text-right tabular-nums'}>{rev && !isNaN(cg) && r.cogs !== '' && r.cogs != null ? ((rev - cg) / rev * 100).toFixed(1) + '%' : '—'}</td>
                  <td className={td + ' text-[12px] text-gray-500 max-w-[220px] truncate'} title={r.source || ''}>{r.source || '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table></div>
      </section>

      {/* access */}
      <section className={`${card} px-5 py-4`}>
        <p className="font-semibold text-[15px] mb-2">Who sees the investor reports</p>
        {d.viewers.length === 0 ? <p className="text-[13px] text-gray-500 mb-2">Nobody yet.</p> : (
          <ul className="divide-y divide-[#F0F2F6] mb-3">{d.viewers.map((v: any) => (
            <li key={v.id} className="py-2 flex flex-wrap items-center gap-3 text-[13px]"><div className="flex-1"><b>{v.name || v.email}</b> <span className="text-gray-500">{v.email}{v.last_login_at ? ' · last sign-in ' + new Date(v.last_login_at).toLocaleDateString('en-US') : ''}</span></div><button onClick={() => access(v.id, false)} className="text-[12.5px] text-red-600">Remove</button></li>
          ))}</ul>
        )}
        <div className="flex flex-wrap gap-2 items-center">
          <select className={inp + ' max-w-sm'} value={addViewer} onChange={e => setAddViewer(e.target.value)}>
            <option value="">Add someone from People &amp; access…</option>
            {viewers.filter(v => v.is_active && !v.show_financials).map(v => <option key={v.id} value={v.id}>{v.name || v.email} ({v.email})</option>)}
          </select>
          <button disabled={!addViewer} onClick={() => access(addViewer, true)} className="h-10 px-4 rounded-lg text-white text-[13px] font-semibold disabled:opacity-50" style={{ background: G }}>Give report access</button>
        </div>
      </section>

      {parsed && (
        <Modal wide title={`Figures found in ${parsed.source}`} onClose={() => setParsed(null)}>
          {parsed.warnings?.length > 0 && <div className="mb-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[13px] text-amber-900">{parsed.warnings.map((w: string) => <p key={w}>{w}</p>)}</div>}
          {parsed.months.length === 0 ? <p className="text-[13px] text-gray-600">No monthly figures could be read from this file.</p> : (
            <>
              <div className="overflow-x-auto"><table className="w-full">
                <thead><tr><th className={th}>Month</th>{FIELDS.map(([, l]) => <th key={l} className={th + ' text-right'}>{l}</th>)}<th className={th}>Already saved?</th></tr></thead>
                <tbody>{parsed.months.map((m: any) => (
                  <tr key={m.month}><td className={td + ' font-semibold'}>{mLabel(m.month)}</td>{FIELDS.map(([f]) => <td key={f} className={td + ' text-right tabular-nums'}>{usd(m[f])}</td>)}<td className={td + ' text-[12px]'}>{rows[m.month] ? <span className="text-amber-700">Will replace</span> : 'New'}</td></tr>
                ))}</tbody>
              </table></div>
              <p className="text-[12px] text-gray-500 mt-3">Check these against the QuickBooks report before saving.</p>
              <button onClick={() => saveMonths(parsed.months, parsed.source)} className="mt-3 h-10 px-5 rounded-lg text-white font-semibold" style={{ background: G }}>Save {parsed.months.length} month{parsed.months.length === 1 ? '' : 's'}</button>
            </>
          )}
        </Modal>
      )}

      {edit && (
        <Modal title={edit.id ? 'Edit report' : 'New report'} onClose={() => setEdit(null)}>
          <form onSubmit={saveReport} className="space-y-3 text-[13px]">
            <label className="block">Covers through (last month in the report)
              <input type="month" className={inp + ' mt-1'} value={String(edit.period_end || '').slice(0, 7)} onChange={e => setEdit({ ...edit, period_end: e.target.value + '-01' })} required /></label>
            <label className="block">Title (optional)<input className={inp + ' mt-1'} value={edit.title || ''} onChange={e => setEdit({ ...edit, title: e.target.value })} placeholder={`Results through ${edit.period_end ? mLabel(edit.period_end) : ''}`} /></label>
            <label className="block">Note to investors (shown at the top)<textarea className={inp + ' mt-1 h-32 py-2'} value={edit.note || ''} onChange={e => setEdit({ ...edit, note: e.target.value })} placeholder="The short version of the month, in your words." /></label>
            <label className="block">Wins this month (one per line)<textarea className={inp + ' mt-1 h-24 py-2'} value={edit.wins || ''} onChange={e => setEdit({ ...edit, wins: e.target.value })} placeholder={'Walmart approved all four new SKUs\nNew customer: ...'} /></label>
            <div>
              <p>File for investors to download (optional)</p>
              {edit.file_name && !edit._remove && !edit._file && <p className="mt-1 text-gray-600"><i className="ti ti-paperclip" /> {edit.file_name} <button type="button" onClick={() => setEdit({ ...edit, _remove: true })} className="text-red-600 ml-2">Remove</button></p>}
              <input type="file" className="mt-1 text-[12.5px]" onChange={e => setEdit({ ...edit, _file: e.target.files?.[0] || null, _remove: false })} />
            </div>
            <button className="h-10 px-5 rounded-lg text-white font-semibold" style={{ background: G }} disabled={!!busy}>{busy || 'Save'}</button>
          </form>
        </Modal>
      )}
    </div>
  )
}
