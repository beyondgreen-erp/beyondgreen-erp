'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Walmart Production — Order Forecast tab (reference only).
 *
 * Shows the Sales and Order Forecast workbooks Walmart / ISG (Cora) send, exactly as they came.
 * The workbooks themselves live in the Document Repository under Customer Documents › Walmart;
 * this tab reads the newest one (or any earlier one picked from the list), opens the original
 * file and lays out its two forecast sheets:
 *   • Order Forecast — order_each_quantity by Thursday order date (per DC in the workbook)
 *   • Sales Forecast — final_forecast_each_quantity by Walmart calendar week (per DC)
 * All figures are units (packs), never SRPs. Nothing here changes orders, work orders,
 * production or the weekly report.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ensureFolder, uploadDocuments } from '@/lib/docRepo'

const FOLDER_PATH = ['Customer Documents', 'Walmart']
const ACCENT = '#0071ce'
const ITEM_ORDER: Record<string, number> = { 658819594: 1, 658820866: 2, 658819677: 3, 658820878: 4, 658819910: 5, 658819720: 6, 658819907: 7 }

type Doc = { id: string; title: string; description: string | null; created_at: string; owner: string | null; file: { name: string; path: string; size: number } | null }
type OrderRow = { dc: number; type: string; item: number; desc: string; date: string; qty: number }
type SalesRow = { item: number; desc: string; dc: number; week: number; qty: number }
type Parsed = { orders: OrderRow[]; sales: SalesRow[]; meta: any[][]; sheets: string[] }

const num = (v: any) => { const n = Number(String(v ?? '').replace(/[,\s]/g, '')); return Number.isFinite(n) ? n : 0 }
const n0 = (v: number) => Math.round(v).toLocaleString('en-US')
const pad = (n: number) => String(n).padStart(2, '0')
const toIso = (v: any, XLSX?: any): string | null => {
  if (typeof v === 'number' && XLSX) { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : null }
  if (v instanceof Date && !isNaN(v.getTime())) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`
  const s = String(v ?? '').trim(); const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}
const md = (iso: string) => { const [, m, d] = iso.split('-'); return `${Number(m)}/${Number(d)}` }
const mdy = (iso: string) => { const [y, m, d] = iso.split('-'); return `${Number(m)}/${Number(d)}/${y.slice(2)}` }
// Walmart calendar week YYYYWW: WK 1 starts on the Sunday on or before Feb 1 of year YYYY.
const wkStart = (week: number) => {
  const y = Math.floor(week / 100), w = week % 100
  const feb1 = Date.UTC(y, 1, 1); const back = new Date(feb1).getUTCDay()
  const d = new Date(feb1 - back * 86400000 + (w - 1) * 7 * 86400000)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}
const wkLabel = (week: number) => `${Math.floor(week / 100)} WK ${week % 100}`
const shortItem = (desc: string) => desc.replace(/^GV COMP\s*/i, '').replace(/\s+/g, ' ').trim()
const when = (s: string) => new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

function parseWorkbook(XLSX: any, buf: ArrayBuffer): Parsed {
  // Dates stay as Excel serial numbers and are converted without time zones, so a PST browser can't shift a day.
  const wb = XLSX.read(buf, { type: 'array' })
  const sheetOf = (re: RegExp) => wb.SheetNames.find((n: string) => re.test(n))
  const rowsOf = (name?: string) => name ? (XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null, raw: true }) as any[][]) : []
  // The data sits in the first columns with its own header row; Walmart's pivot sits to the right.
  const pick = (rows: any[][], cols: string[]) => {
    const head = (rows[0] || []).map((h: any) => String(h ?? '').trim().toLowerCase())
    const idx = cols.map(c => head.indexOf(c))
    return { idx, body: rows.slice(1) }
  }
  const orders: OrderRow[] = []
  {
    const { idx, body } = pick(rowsOf(sheetOf(/^order/i)), ['store_dc_nbr', 'store_dc_type', 'prime_item_number', 'prime_item_description', 'order_place_dt', 'order_each_quantity'])
    if (idx.every(i => i >= 0)) for (const r of body) {
      const item = num(r[idx[2]]); const date = toIso(r[idx[4]], XLSX)
      if (!item || !date) continue
      orders.push({ dc: num(r[idx[0]]), type: String(r[idx[1]] ?? ''), item, desc: String(r[idx[3]] ?? ''), date, qty: num(r[idx[5]]) })
    }
  }
  const sales: SalesRow[] = []
  {
    const { idx, body } = pick(rowsOf(sheetOf(/^sales/i)), ['all_links_item_nbr', 'all_links_item_desc_1', 'distribution_center_number', 'walmart_calendar_week', 'final_forecast_each_quantity'])
    if (idx.every(i => i >= 0)) for (const r of body) {
      const item = num(r[idx[0]]); const week = num(r[idx[3]])
      if (!item || !week) continue
      sales.push({ item, desc: String(r[idx[1]] ?? ''), dc: num(r[idx[2]]), week, qty: num(r[idx[4]]) })
    }
  }
  const metaName = sheetOf(/^meta/i)
  const meta = rowsOf(metaName).filter(r => r.some(c => c != null && String(c).trim() !== ''))
  return { orders, sales, meta, sheets: wb.SheetNames }
}

type Pivot = { cols: (string | number)[]; rows: { key: number; label: string; cells: Record<string, number>; total: number }[]; colTotals: Record<string, number>; total: number }
function pivot<T>(rows: T[], rowKey: (r: T) => number, rowLabel: (r: T) => string, colKey: (r: T) => string | number, qty: (r: T) => number, order?: (k: number) => number): Pivot {
  const cols = new Set<string | number>(); const byRow = new Map<number, { label: string; cells: Record<string, number>; total: number }>()
  const colTotals: Record<string, number> = {}; let total = 0
  for (const r of rows) {
    const k = rowKey(r); const c = colKey(r); const q = qty(r)
    cols.add(c)
    if (!byRow.has(k)) byRow.set(k, { label: rowLabel(r), cells: {}, total: 0 })
    const row = byRow.get(k)!
    row.cells[String(c)] = (row.cells[String(c)] || 0) + q; row.total += q
    colTotals[String(c)] = (colTotals[String(c)] || 0) + q; total += q
  }
  const sortedCols = Array.from(cols).sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }))
  const out = Array.from(byRow.entries()).map(([key, v]) => ({ key, ...v }))
  out.sort((a, b) => order ? (order(a.key) - order(b.key)) || a.key - b.key : a.key - b.key)
  return { cols: sortedCols, rows: out, colTotals, total }
}

function PivotTable({ p, colHead, firstHead, unitNote }: { p: Pivot; colHead: (c: string | number) => React.ReactNode; firstHead: string; unitNote: string }) {
  if (!p.rows.length) return <div className="text-sm text-gray-500 py-6 text-center">No rows in this sheet.</div>
  return (
    <div className="overflow-x-auto rounded-xl border border-[#E4E6EE] bg-white">
      <table className="text-[12px] whitespace-nowrap border-collapse">
        <thead>
          <tr className="bg-[#F5F6F8] text-gray-600">
            <th className="sticky left-0 z-10 bg-[#F5F6F8] text-left font-semibold px-3 py-2 border-b border-r border-[#E4E6EE] min-w-[170px]">{firstHead}</th>
            {p.cols.map(c => <th key={String(c)} className="text-right font-semibold px-2.5 py-2 border-b border-[#E4E6EE] align-bottom">{colHead(c)}</th>)}
            <th className="text-right font-bold px-3 py-2 border-b border-l border-[#E4E6EE] bg-[#EEF0F4] text-[#1A1D2E]">Total</th>
          </tr>
        </thead>
        <tbody>
          {p.rows.map(r => (
            <tr key={r.key} className="hover:bg-[#F8FAFF]">
              <td className="sticky left-0 z-10 bg-white text-left px-3 py-1.5 border-b border-r border-[#E4E6EE] font-medium text-[#1A1D2E]">{r.label}</td>
              {p.cols.map(c => { const v = r.cells[String(c)]; return <td key={String(c)} className="text-right px-2.5 py-1.5 border-b border-[#F0F1F4] tabular-nums">{v ? n0(v) : <span className="text-gray-300">–</span>}</td> })}
              <td className="text-right px-3 py-1.5 border-b border-l border-[#E4E6EE] font-semibold tabular-nums bg-[#FAFBFC]">{n0(r.total)}</td>
            </tr>
          ))}
          <tr className="bg-[#EEF0F4] font-bold text-[#1A1D2E]">
            <td className="sticky left-0 z-10 bg-[#EEF0F4] text-left px-3 py-2 border-r border-[#E4E6EE]">Grand total</td>
            {p.cols.map(c => <td key={String(c)} className="text-right px-2.5 py-2 tabular-nums">{n0(p.colTotals[String(c)] || 0)}</td>)}
            <td className="text-right px-3 py-2 border-l border-[#E4E6EE] tabular-nums">{n0(p.total)}</td>
          </tr>
        </tbody>
      </table>
      <div className="px-3 py-2 text-[11px] text-gray-500 border-t border-[#E4E6EE]">{unitNote}</div>
    </div>
  )
}

export default function WalmartForecastTab({ sb, canEdit, userEmail }: { sb: any; canEdit: boolean; userEmail: string }) {
  const [docs, setDocs] = useState<Doc[] | null>(null)
  const [selId, setSelId] = useState<string>('')
  const [parsed, setParsed] = useState<Parsed | null>(null)
  const [err, setErr] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<'orders' | 'sales'>('orders')
  const [byDc, setByDc] = useState(false)
  const [item, setItem] = useState<number>(0)
  const [showUpload, setShowUpload] = useState(false)
  const [upFrom, setUpFrom] = useState('Cora Cochran (Innovative Sales Group)')
  const [upDate, setUpDate] = useState(() => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` })
  const [upMsg, setUpMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const loadDocs = useCallback(async () => {
    setErr('')
    const { data: root } = await sb.from('document_folders').select('id').eq('name', FOLDER_PATH[0]).is('parent_id', null).limit(1)
    const rootId = root?.[0]?.id
    const { data: fol } = rootId ? await sb.from('document_folders').select('id').eq('name', FOLDER_PATH[1]).eq('parent_id', rootId).limit(1) : { data: [] }
    const folderId = fol?.[0]?.id
    if (!folderId) { setDocs([]); return }
    const { data: ds, error } = await sb.from('documents').select('id,title,description,created_at,owner,is_active')
      .eq('folder_id', folderId).ilike('title', '%forecast%').order('created_at', { ascending: false }).limit(60)
    if (error) { setErr(error.message); setDocs([]); return }
    const live = (ds || []).filter((d: any) => d.is_active !== false)
    const ids = live.map((d: any) => d.id)
    const { data: fa } = ids.length ? await sb.from('file_attachments').select('record_id,file_name,storage_path,file_size,created_at')
      .eq('record_type', 'documents').in('record_id', ids).order('created_at', { ascending: false }) : { data: [] }
    const fileBy = new Map<string, any>()
    for (const f of fa || []) if (/\.xls[xm]?$/i.test(f.file_name || '') && !fileBy.has(f.record_id)) fileBy.set(f.record_id, f)
    const out: Doc[] = live.filter((d: any) => fileBy.has(d.id)).map((d: any) => {
      const f = fileBy.get(d.id)
      return { id: d.id, title: d.title, description: d.description, created_at: d.created_at, owner: d.owner, file: { name: f.file_name, path: f.storage_path, size: f.file_size } }
    })
    setDocs(out)
    setSelId(prev => prev && out.some(d => d.id === prev) ? prev : (out[0]?.id || ''))
  }, [sb])
  useEffect(() => { loadDocs() }, [loadDocs])

  const sel = useMemo(() => docs?.find(d => d.id === selId) || null, [docs, selId])

  useEffect(() => {
    let off = false
    setParsed(null)
    if (!sel?.file) return
    ;(async () => {
      setBusy(true); setErr('')
      try {
        const { data, error } = await sb.storage.from('erp-files').download(sel.file!.path)
        if (error || !data) throw new Error(error?.message || 'Could not open the workbook')
        const XLSX = await import('xlsx')
        const p = parseWorkbook(XLSX, await data.arrayBuffer())
        if (!off) { setParsed(p); setItem(0) }
      } catch (e) { if (!off) setErr((e as Error).message) } finally { if (!off) setBusy(false) }
    })()
    return () => { off = true }
  }, [sb, sel])

  const items = useMemo(() => {
    const m = new Map<number, string>()
    for (const r of parsed?.orders || []) m.set(r.item, shortItem(r.desc))
    for (const r of parsed?.sales || []) if (!m.has(r.item)) m.set(r.item, shortItem(r.desc))
    return Array.from(m.entries()).sort((a, b) => (ITEM_ORDER[a[0]] || 99) - (ITEM_ORDER[b[0]] || 99))
  }, [parsed])
  useEffect(() => { if (byDc && !item && items.length) setItem(items[0][0]) }, [byDc, item, items])

  const orderPivot = useMemo(() => {
    const rows = (parsed?.orders || []).filter(r => !byDc || r.item === item)
    return byDc
      ? pivot(rows, r => r.dc, r => `DC ${r.dc}`, r => r.date, r => r.qty)
      : pivot(rows, r => r.item, r => `${shortItem(r.desc)} · ${r.item}`, r => r.date, r => r.qty, k => ITEM_ORDER[k] || 99)
  }, [parsed, byDc, item])
  const salesPivot = useMemo(() => {
    const rows = (parsed?.sales || []).filter(r => !byDc || r.item === item)
    return byDc
      ? pivot(rows, r => r.dc, r => `DC ${r.dc}`, r => r.week, r => r.qty)
      : pivot(rows, r => r.item, r => `${shortItem(r.desc)} · ${r.item}`, r => r.week, r => r.qty, k => ITEM_ORDER[k] || 99)
  }, [parsed, byDc, item])

  const download = async () => {
    if (!sel?.file) return
    const { data } = await sb.storage.from('erp-files').createSignedUrl(sel.file.path, 600, { download: sel.file.name })
    if (data?.signedUrl) window.open(data.signedUrl, '_blank')
  }

  const upload = async () => {
    const f = fileRef.current?.files?.[0]
    if (!f) { setUpMsg('Pick the forecast workbook first.'); return }
    if (!/\.xls[xm]?$/i.test(f.name)) { setUpMsg('That is not an Excel workbook.'); return }
    setUpMsg('Uploading…')
    try {
      const XLSX = await import('xlsx')
      const p = parseWorkbook(XLSX, await f.arrayBuffer())
      if (!p.orders.length && !p.sales.length) throw new Error('No Order Forecast or Sales Forecast rows found in that workbook.')
      const folderId = await ensureFolder(sb, FOLDER_PATH)
      let failed = ''
      const ids = await uploadDocuments(sb, [f], { category: 'Customer Document', folderId, userEmail, onStatus: (_i, s, e) => { if (s === 'error') failed = e || 'Upload failed' } })
      if (!ids.length) throw new Error(failed || 'Upload failed')
      const desc = `Walmart Sales and Order Forecast received ${when(upDate + 'T12:00:00')} from ${upFrom.trim() || 'Walmart / ISG'}. Reference only (units/packs). Shown on Walmart Production › Order Forecast.`
      await sb.from('documents').update({ description: desc, effective_date: upDate, tags: 'Walmart, forecast' }).eq('id', ids[0])
      setUpMsg(''); setShowUpload(false); if (fileRef.current) fileRef.current.value = ''
      await loadDocs(); setSelId(ids[0])
    } catch (e) { setUpMsg('⚠ ' + (e as Error).message) }
  }

  const metaLine = useMemo(() => {
    const m = parsed?.meta || []; if (m.length < 2) return ''
    const head = m[0].map((h: any) => String(h ?? ''))
    const v = (k: string) => { const i = head.indexOf(k); return i >= 0 ? m[1][i] : null }
    const bits = [v('Last Execution Time') && `Walmart report run ${v('Last Execution Time')}`, v('Filters') && `filter: ${String(v('Filters')).replace(/;\s*$/, '')}`].filter(Boolean)
    return bits.join(' · ')
  }, [parsed])

  const firstOrder = parsed?.orders.length ? parsed.orders.reduce((a, r) => r.date < a ? r.date : a, '9999') : ''
  const lastOrder = parsed?.orders.length ? parsed.orders.reduce((a, r) => r.date > a ? r.date : a, '') : ''

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-[#E4E6EE] bg-white p-3 sm:p-4">
        <div className="flex flex-col sm:flex-row sm:items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[10px] uppercase tracking-wide text-gray-400">Walmart order forecast · reference only</div>
            {docs === null ? <div className="text-sm text-gray-500 mt-1">Loading forecasts…</div> : !docs.length ? (
              <div className="text-sm text-gray-600 mt-1">No forecast workbook is filed yet. Forecasts are kept in Documents › Customer Documents › Walmart.</div>
            ) : (
              <>
                <div className="text-base font-bold text-[#1A1D2E] mt-0.5 break-words">{sel?.title}</div>
                {sel?.description && <div className="text-[13px] text-gray-600 mt-0.5">{sel.description}</div>}
                <div className="text-[12px] text-gray-500 mt-1">
                  Filed {sel ? when(sel.created_at) : ''}{metaLine ? ` · ${metaLine}` : ''}{parsed ? ` · sheets: ${parsed.sheets.join(', ')}` : ''}
                </div>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2 sm:justify-end">
            {docs && docs.length > 1 && (
              <select value={selId} onChange={e => setSelId(e.target.value)} className="h-9 rounded-lg border border-[#E4E6EE] bg-white px-2 text-sm max-w-[260px]" data-ro-ok aria-label="Forecast version">
                {docs.map((d, i) => <option key={d.id} value={d.id}>{i === 0 ? 'Latest: ' : ''}{d.title} ({when(d.created_at)})</option>)}
              </select>
            )}
            {sel?.file && <button onClick={download} data-ro-ok className="h-9 px-3 rounded-lg text-sm font-semibold border border-[#E4E6EE] bg-white text-[#1A1D2E]">⬇ Original workbook</button>}
            {canEdit && <button onClick={() => setShowUpload(s => !s)} className="h-9 px-3 rounded-lg text-sm font-semibold text-white" style={{ background: ACCENT }}>+ Add forecast file</button>}
          </div>
        </div>
        {showUpload && canEdit && (
          <div className="mt-3 rounded-lg border border-dashed border-[#B8C2D6] bg-[#F8FAFF] p-3 space-y-2">
            <div className="text-[12px] text-gray-600">Files the workbook in Documents › Customer Documents › Walmart and shows it here. It does not change orders, work orders, production or the weekly report.</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls" aria-label="Forecast workbook" className="text-sm flex-1" />
              <input value={upFrom} onChange={e => setUpFrom(e.target.value)} placeholder="Received from" aria-label="Received from" className="h-9 rounded-lg border border-[#E4E6EE] px-2 text-sm sm:w-64" />
              <input type="date" value={upDate} onChange={e => setUpDate(e.target.value)} aria-label="Date received" className="h-9 rounded-lg border border-[#E4E6EE] px-2 text-sm" />
              <button onClick={upload} className="h-9 px-4 rounded-lg text-sm font-semibold text-white" style={{ background: ACCENT }}>Upload</button>
            </div>
            {upMsg && <div className="text-[12px] text-gray-700">{upMsg}</div>}
          </div>
        )}
      </div>

      {err && <div className="rounded-xl border border-amber-300 bg-amber-50 text-amber-900 text-sm px-4 py-3">⚠ {err}</div>}
      {busy && <div className="text-sm text-gray-500 px-1">Opening the workbook…</div>}

      {parsed && (
        <>
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="flex gap-1 p-1 rounded-xl bg-[#EEF0F4] w-full sm:w-auto sm:inline-flex">
              {([['orders', 'Order Forecast'], ['sales', 'Sales Forecast']] as const).map(([k, l]) => (
                <button key={k} onClick={() => setView(k)} data-ro-ok className={`flex-1 sm:flex-none h-9 px-4 rounded-lg text-sm font-semibold ${view === k ? 'bg-white shadow-sm text-[#1A1D2E]' : 'text-gray-500'}`}>{l}</button>
              ))}
            </div>
            <div className="flex gap-2 items-center flex-wrap">
              <label className="flex items-center gap-1.5 text-sm text-gray-700" data-ro-ok>
                <input type="checkbox" checked={byDc} onChange={e => setByDc(e.target.checked)} data-ro-ok /> By DC
              </label>
              {byDc && (
                <select value={item} onChange={e => setItem(Number(e.target.value))} className="h-9 rounded-lg border border-[#E4E6EE] bg-white px-2 text-sm" data-ro-ok aria-label="Item">
                  {items.map(([k, l]) => <option key={k} value={k}>{l} · {k}</option>)}
                </select>
              )}
            </div>
          </div>

          {view === 'orders' ? (
            <Fragment>
              <div className="text-[12px] text-gray-500 px-1">Walmart order quantity in units (packs) by Thursday order date{firstOrder ? `, ${mdy(firstOrder)} to ${mdy(lastOrder)}` : ''}. {parsed.orders.length.toLocaleString()} DC rows in the sheet.</div>
              <PivotTable p={orderPivot} firstHead={byDc ? 'DC' : 'Item'} colHead={c => <span>{md(String(c))}</span>} unitNote="Order each quantity from the Order Forecast sheet, in units (packs). Same totals as the pivot in Walmart's workbook." />
            </Fragment>
          ) : (
            <Fragment>
              <div className="text-[12px] text-gray-500 px-1">Walmart sales forecast in units (packs) by Walmart calendar week. {parsed.sales.length.toLocaleString()} DC rows in the sheet. Rounded to whole units here; the workbook keeps decimals.</div>
              <PivotTable p={salesPivot} firstHead={byDc ? 'DC' : 'Item'} colHead={c => <span className="flex flex-col items-end leading-tight"><span>{wkLabel(Number(c))}</span><span className="text-[10px] font-normal text-gray-400">wk of {md(wkStart(Number(c)))}</span></span>} unitNote="Final forecast each quantity from the Sales Forecast sheet, in units (packs)." />
            </Fragment>
          )}
        </>
      )}
    </div>
  )
}
