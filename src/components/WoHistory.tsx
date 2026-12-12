'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * WORK ORDER HISTORY — the History tab on every production board.
 *
 * Lists the board's closed work orders (Complete / Completed / Closed / Cancelled), newest first,
 * with search. Opening one shows everything recorded on it: header and status, dates, approvals,
 * job details, targets vs made by SKU, where it went (POs, loads, shipments), loose ends, who did
 * the work, materials, the full production log (voided entries included), releases and claims,
 * stage entries, machine runs, set-ups, operations, operators, scrap, lot codes, QC, files,
 * comments and activity.
 *
 * READ ONLY. This component only selects rows and calls the read-only (STABLE) summary RPCs.
 * It never inserts, updates or deletes anything. The PDF button downloads to the device only.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { buildSummaryPdf, type SummaryKind } from '@/components/WalmartWoSummary'
import { getFileUrl, formatFileSize } from '@/lib/fileHelpers'

export const WO_CLOSED = ['Complete', 'Completed', 'Closed', 'Cancelled']

interface Props {
  sb: any
  kind: SummaryKind
  /** work_orders.form_type for this board: walmart_weekly, straw_po, pb_<board key> */
  formType: string
  accent: string
  boardLabel: string
  /** the unit the board counts in (SRPs, cases, units) */
  unit: string
}

const KIND_TABLES = {
  walmart: { prog: 'v_walmart_wo_progress', entries: 'walmart_production_entries', releases: 'walmart_releases', activity: 'walmart_activity', stages: null, rpc: 'walmart_wo_summary' },
  straw: { prog: 'v_straw_wo_progress', entries: 'straw_production_entries', releases: 'straw_releases', activity: 'straw_activity', stages: 'straw_stage_entries', rpc: 'straw_wo_summary' },
  pb: { prog: 'v_pb_wo_progress', entries: 'pb_production_entries', releases: 'pb_releases', activity: 'pb_activity', stages: 'pb_stage_entries', rpc: 'pb_wo_summary' },
} as const

const n = (v: any) => Number(v) || 0
const fmt = (v: any) => (v == null || v === '' ? '—' : n(v).toLocaleString('en-US', { maximumFractionDigits: 2 }))
const day = (v: any) => (v ? new Date(String(v).length <= 10 ? v + 'T12:00:00' : v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const stamp = (v: any) => (v ? new Date(v).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—')
const who = (e?: string | null) => (e ? String(e).split('@')[0] : '—')
const txt = (v: any) => (v == null || v === '' ? '—' : String(v))
const label = (k: string) => k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())

interface ListRow {
  id: string; wo_code: string | null; status: string | null; start_date: string | null; due_date: string | null
  completed_at: string | null; updated_at: string | null; machine_id: string | null
  target: number; made: number; skus: string[]; orders: string[]
}

export default function WoHistory({ sb, kind, formType, accent, boardLabel, unit }: Props) {
  const T = KIND_TABLES[kind]
  const [rows, setRows] = useState<ListRow[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'closed' | 'complete' | 'cancelled'>('closed')
  const [open, setOpen] = useState<string | null>(null)
  const [limit, setLimit] = useState(25)

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    const { data: w, error } = await sb.from('work_orders')
      .select('id,wo_code,status,start_date,due_date,completed_at,updated_at,machine_id')
      .eq('form_type', formType).in('status', WO_CLOSED)
      .order('completed_at', { ascending: false, nullsFirst: false }).order('updated_at', { ascending: false }).limit(1000)
    if (error) { setErr(error.message); setLoading(false); return }
    const list = (w as any[]) || []
    const ids = list.map(x => x.id)
    const prog: any[] = []
    const ord: Record<string, string[]> = {}
    if (ids.length) {
      const chunks: string[][] = []
      for (let i = 0; i < ids.length; i += 150) chunks.push(ids.slice(i, i + 150))
      for (const c of chunks) {
        const [p, o] = await Promise.all([
          sb.from(T.prog).select('work_order_id,sku,target_qty,made_qty').in('work_order_id', c),
          kind === 'walmart'
            ? sb.from('walmart_wo_orders').select('work_order_id,walmart_board_orders(po_number,load_number)').in('work_order_id', c)
            : sb.from(kind === 'straw' ? 'straw_wo_orders' : 'pb_wo_orders').select('work_order_id,sales_orders(order_number,po_number,customers(company_name))').in('work_order_id', c),
        ])
        prog.push(...(((p as any).data as any[]) || []))
        for (const r of (((o as any).data as any[]) || [])) {
          const a = (ord[r.work_order_id] ||= [])
          if (kind === 'walmart') { const b = r.walmart_board_orders; if (b?.po_number) a.push(`PO ${b.po_number}${b.load_number ? ' · Load ' + b.load_number : ''}`) }
          else { const s = r.sales_orders; if (s) a.push([s.customers?.company_name, s.order_number ? 'SO ' + s.order_number : '', s.po_number ? 'PO ' + s.po_number : ''].filter(Boolean).join(' · ')) }
        }
      }
    }
    setRows(list.map(x => {
      const p = prog.filter(r => r.work_order_id === x.id)
      return { ...x, target: p.reduce((t, r) => t + n(r.target_qty), 0), made: p.reduce((t, r) => t + n(r.made_qty), 0), skus: Array.from(new Set(p.map(r => String(r.sku)))).sort(), orders: ord[x.id] || [] }
    }))
    setLoading(false)
  }, [sb, formType, kind, T.prog])
  useEffect(() => { load() }, [load])

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return rows.filter(r => {
      if (status === 'complete' && r.status === 'Cancelled') return false
      if (status === 'cancelled' && r.status !== 'Cancelled') return false
      if (!s) return true
      return [r.wo_code, r.status, ...r.skus, ...r.orders, r.start_date, r.completed_at ? day(r.completed_at) : ''].join(' ').toLowerCase().includes(s)
    })
  }, [rows, q, status])

  const card = 'bg-white rounded-xl shadow-sm border border-[#ECEEF3]'
  const openRow = rows.find(r => r.id === open)

  return (
    <div>
      <div className={card + ' p-3 mb-3 flex flex-col sm:flex-row gap-2 sm:items-center'}>
        <input value={q} onChange={e => { setQ(e.target.value); setLimit(25) }} placeholder="Search work order #, PO, customer, SKU, load…" data-ro-ok
          className="flex-1 h-10 rounded-lg border border-[#E4E6EE] px-3 text-sm" />
        <div className="flex gap-1 bg-[#F2F4F8] rounded-lg p-1">
          {([['closed', 'All closed'], ['complete', 'Completed'], ['cancelled', 'Cancelled']] as const).map(([k, l]) =>
            <button key={k} onClick={() => setStatus(k)} data-ro-ok className={`h-8 px-3 rounded-md text-xs font-semibold ${status === k ? 'bg-white shadow-sm text-[#1A1D2E]' : 'text-gray-500'}`}>{l}</button>)}
        </div>
      </div>
      <p className="text-xs text-gray-500 mb-2">{loading ? 'Loading…' : `${shown.length} closed work order${shown.length === 1 ? '' : 's'} on ${boardLabel}, newest first. Tap one to open every detail (view only).`}</p>
      {err && <div className="mb-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3">Could not load the history: {err}</div>}
      <div className="space-y-2">
        {shown.slice(0, limit).map(r => {
          const pct = r.target ? Math.min(100, (r.made / r.target) * 100) : 0
          const cancelled = r.status === 'Cancelled'
          return (
            <button key={r.id} onClick={() => setOpen(r.id)} data-ro-ok className={card + ' w-full text-left p-3 sm:p-4 hover:shadow-md transition-shadow'} style={{ borderLeft: `5px solid ${cancelled ? '#9699a6' : accent}` }}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[#1A1D2E]">{r.wo_code || 'Work order'}</span>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full" style={{ background: cancelled ? '#ECEEF3' : accent + '1A', color: cancelled ? '#676879' : accent }}>{r.status}</span>
                <span className="text-[11px] text-gray-500">{cancelled ? 'Cancelled' : 'Closed'} {day(r.completed_at || r.updated_at)}</span>
                <span className="ml-auto text-xs font-semibold" style={{ color: accent }}>Open ›</span>
              </div>
              {r.orders.length > 0 && <p className="text-[11px] text-[#3A4A6B] mt-1 break-words">{r.orders.slice(0, 4).join('  |  ')}{r.orders.length > 4 ? `  |  +${r.orders.length - 4} more` : ''}</p>}
              {r.skus.length > 0 && <p className="text-[11px] text-gray-400 mt-0.5 font-mono break-words">{r.skus.join(', ')}</p>}
              <div className="flex items-center gap-3 mt-2">
                <div className="flex-1 h-2 bg-[#F0F2F6] rounded-full overflow-hidden"><div className="h-full rounded-full" style={{ width: pct + '%', background: r.target && r.made >= r.target ? '#00c875' : accent }} /></div>
                <span className="text-xs text-gray-600 shrink-0"><b>{fmt(r.made)}</b> / {fmt(r.target)} {unit} made</span>
              </div>
            </button>)
        })}
        {!loading && shown.length === 0 && <div className={card + ' p-8 text-center text-sm text-gray-500'}>{q ? 'No closed work orders match that search.' : 'No closed work orders on this board yet.'}</div>}
        {shown.length > limit && <button onClick={() => setLimit(limit + 25)} data-ro-ok className="w-full h-10 rounded-lg border border-[#E4E6EE] bg-white text-sm font-semibold text-gray-600">Show more ({shown.length - limit} left)</button>}
      </div>
      {open && <WoHistoryDetail sb={sb} kind={kind} woId={open} code={openRow?.wo_code || null} accent={accent} boardLabel={boardLabel} unit={unit} onClose={() => setOpen(null)} />}
    </div>
  )
}

/* ───────────────────────────── detail (read only) ───────────────────────────── */

interface Col { k: string; l: string; f?: (v: any, row: any) => React.ReactNode; right?: boolean }

function Grid({ rows, cols, struck }: { rows: any[]; cols: Col[]; struck?: (r: any) => boolean }) {
  const th = 'text-left text-[10px] uppercase tracking-wide text-gray-400 font-semibold px-2 py-1.5'
  const td = 'px-2 py-1.5 text-[12px] border-t border-[#F0F2F6] align-top'
  const val = (c: Col, r: any) => (c.f ? c.f(r[c.k], r) : txt(r[c.k]))
  return (
    <>
      <div className="hidden sm:block overflow-x-auto">
        <table className="w-full">
          <thead><tr>{cols.map(c => <th key={c.k + c.l} className={th + (c.right ? ' text-right' : '')}>{c.l}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={r.id || i} className={struck?.(r) ? 'opacity-50 line-through' : ''}>{cols.map(c => <td key={c.k + c.l} className={td + (c.right ? ' text-right' : '')}>{val(c, r)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="sm:hidden space-y-2">
        {rows.map((r, i) => (
          <div key={r.id || i} className={`rounded-lg border border-[#F0F2F6] p-2 ${struck?.(r) ? 'opacity-60' : ''}`}>
            {cols.map(c => <div key={c.k + c.l} className="flex gap-2 text-[12px] py-0.5"><span className="w-28 shrink-0 text-gray-400">{c.l}</span><span className={`flex-1 min-w-0 break-words text-[#1A1D2E] ${struck?.(r) ? 'line-through' : ''}`}>{val(c, r)}</span></div>)}
          </div>))}
      </div>
    </>
  )
}

function Section({ title, count, children, defaultOpen = true, accent }: { title: string; count?: number; children: React.ReactNode; defaultOpen?: boolean; accent: string }) {
  const [o, setO] = useState(defaultOpen)
  return (
    <div className="bg-white rounded-xl border border-[#ECEEF3] mb-3 overflow-hidden">
      <button onClick={() => setO(!o)} data-ro-ok className="w-full flex items-center gap-2 px-4 py-3 text-left">
        <span className="w-1.5 h-5 rounded-full" style={{ background: accent }} />
        <span className="font-bold text-sm text-[#1A1D2E] flex-1">{title}</span>
        {count != null && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#F2F4F8] text-gray-600">{count}</span>}
        <span className="text-gray-400 text-sm">{o ? '▾' : '▸'}</span>
      </button>
      {o && <div className="px-4 pb-4">{children}</div>}
    </div>
  )
}

function Facts({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-1.5">
      {items.map(([k, v]) => <div key={k} className="flex sm:block gap-2 text-[12px]"><p className="w-32 sm:w-auto shrink-0 text-[10px] uppercase tracking-wide text-gray-400">{k}</p><p className="text-[#1A1D2E] font-medium break-words">{v}</p></div>)}
    </div>
  )
}

function WoHistoryDetail({ sb, kind, woId, code, accent, boardLabel, unit, onClose }: { sb: any; kind: SummaryKind; woId: string; code: string | null; accent: string; boardLabel: string; unit: string; onClose: () => void }) {
  const T = KIND_TABLES[kind]
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    let live = true
    ;(async () => {
      const q = (t: string, col = 'work_order_id', sel = '*') => sb.from(t).select(sel).eq(col, woId)
      const ordersQ = kind === 'walmart'
        ? sb.from('walmart_wo_orders').select('walmart_order_id,walmart_board_orders(id,po_number,name,group_name,status,load_number,ship_due_date,bol_date,carrier,trailer_no,seal_number,pallets,facility,archived)').eq('work_order_id', woId)
        : sb.from(kind === 'straw' ? 'straw_wo_orders' : 'pb_wo_orders').select('added_at,added_by,sales_orders(id,order_number,po_number,status,order_date,required_ship_date,ship_date,carrier,tracking_number,customers(company_name))').eq('work_order_id', woId)
      const res = await Promise.all([
        sb.from('work_orders').select('*').eq('id', woId).maybeSingle(),
        sb.rpc(T.rpc, { p_wo: woId }),
        q(T.prog),
        ordersQ,
        q(T.entries).order('created_at', { ascending: true }),
        q(T.releases).order(kind === 'walmart' ? 'released_at' : 'released_at', { ascending: true }),
        T.stages ? q(T.stages).order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
        q(T.activity).order('at', { ascending: true }).limit(2000),
        kind === 'walmart' ? q('walmart_machine_runs').order('run_date') : Promise.resolve({ data: [] }),
        kind === 'walmart' ? q('walmart_pack_runs').order('run_date') : Promise.resolve({ data: [] }),
        q('machine_run_log').order('created_at'),
        q('machine_setup_log').order('started_at'),
        q('wo_run_logs', 'wo_id').order('logged_at'),
        q('work_order_operations').order('seq'),
        q('work_order_operators', 'work_order_id', 'role,assigned_at,assigned_by,employees(name)'),
        q('wo_scrap_entries').order('created_at'),
        q('lot_codes').order('produced_date'),
        q('qc_inspections').order('inspection_date'),
        sb.from('file_attachments').select('*').eq('record_type', 'work_order').eq('record_id', woId).order('created_at'),
        sb.from('comments').select('id,author_email,content,created_at,is_edited,parent_id').eq('record_type', 'work_order').eq('record_id', woId).order('created_at'),
        sb.from('activity_log').select('id,created_at,actor_email,action,record_label,changes').eq('table_name', 'work_orders').eq('record_id', woId).order('created_at').limit(1000),
        q('wo_machines'),
      ])
      if (!live) return
      const [wo, sum, prog, ords, ents, rels, stg, act, mruns, pruns, mlog, setup, runlogs, ops, oprs, scrap, lots, qc, files, comments, alog, wom] = res.map((r: any) => r)
      if (wo.error || !wo.data) { setErr(wo.error?.message || 'Work order not found'); return }
      // segments for operations, machine names, Walmart order labels for releases
      const opIds = ((ops.data as any[]) || []).map(o => o.id)
      const segs = opIds.length ? await sb.from('work_order_run_segments').select('*').in('operation_id', opIds).order('started_at') : { data: [] }
      const mIds = Array.from(new Set([wo.data.machine_id, ...((ops.data as any[]) || []).map(o => o.machine_id), ...((mruns.data as any[]) || []).map(o => o.machine_id), ...((mlog.data as any[]) || []).map(o => o.machine_id), ...((setup.data as any[]) || []).map(o => o.machine_id), ...((wom.data as any[]) || []).map(o => o.machine_id), ...((stg.data as any[]) || []).map(o => o.machine_id)].filter(Boolean)))
      const machines = mIds.length ? await sb.from('machines').select('id,machine_code,name').in('id', mIds) : { data: [] }
      let woOrders: Record<string, any> = {}
      if (kind === 'walmart') {
        const relOrderIds = Array.from(new Set(((rels.data as any[]) || []).map(r => r.walmart_order_id).filter(Boolean)))
        const known = new Set(((ords.data as any[]) || []).map(o => o.walmart_order_id))
        const missing = relOrderIds.filter(x => !known.has(x))
        const extra = missing.length ? await sb.from('walmart_board_orders').select('id,po_number,load_number').in('id', missing) : { data: [] }
        for (const o of ((ords.data as any[]) || [])) if (o.walmart_board_orders) woOrders[o.walmart_order_id] = o.walmart_board_orders
        for (const o of (((extra as any).data as any[]) || [])) woOrders[o.id] = o
      } else {
        const soIds = Array.from(new Set(((rels.data as any[]) || []).map(r => r.sales_order_id).filter(Boolean)))
        const so = soIds.length ? await sb.from('sales_orders').select('id,order_number,po_number').in('id', soIds) : { data: [] }
        woOrders = Object.fromEntries((((so as any).data as any[]) || []).map(o => [o.id, o]))
      }
      if (!live) return
      setD({
        wo: wo.data, sum: sum.data, sumErr: sum.error?.message, prog: prog.data || [], ords: ords.data || [], ents: ents.data || [], rels: rels.data || [], stg: stg.data || [],
        act: act.data || [], mruns: mruns.data || [], pruns: pruns.data || [], mlog: mlog.data || [], setup: setup.data || [], runlogs: runlogs.data || [], ops: ops.data || [],
        segs: (segs as any).data || [], oprs: oprs.data || [], scrap: scrap.data || [], lots: lots.data || [], qc: qc.data || [], files: files.data || [], comments: comments.data || [],
        alog: alog.data || [], wom: wom.data || [],
        machines: Object.fromEntries((((machines as any).data as any[]) || []).map(m => [m.id, m])), woOrders,
      })
    })().catch(e => { if (live) setErr(String(e?.message || e)) })
    return () => { live = false }
  }, [sb, woId, kind, T])

  const mName = (id: any) => { const m = d?.machines?.[id]; return m ? `${m.machine_code}${m.name ? ' · ' + m.name : ''}` : (id ? 'Machine' : '—') }
  const orderOf = (id: any) => { const o = d?.woOrders?.[id]; return o ? (kind === 'walmart' ? `PO ${o.po_number || '—'}${o.load_number ? ' · Load ' + o.load_number : ''}` : `SO ${o.order_number || '—'}${o.po_number ? ' · PO ' + o.po_number : ''}`) : '—' }
  async function openFile(f: any) {
    const url = await getFileUrl(sb, f.storage_path)
    if (url) window.open(url, '_blank', 'noopener')
  }
  function pdf() { if (d?.sum) buildSummaryPdf(d.sum, kind).save(`${d.sum.wo?.code || code || 'work-order'}_History_Summary.pdf`) }

  const wo = d?.wo
  const s = d?.sum
  const details = wo?.spec?.wo_details
  const voided = (r: any) => !!r.voided_at || !!r.cancelled_at

  const body = (
    <div className="fixed inset-0 z-[90] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div className="bg-[#F7F8FA] w-full sm:max-w-5xl h-[96vh] sm:h-[92vh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 sm:px-5 py-3 border-b border-[#ECEEF3] bg-white rounded-t-2xl flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-[10px] uppercase tracking-wide font-semibold" style={{ color: accent }}>Work order history · {boardLabel} · view only</p>
            <h2 className="text-lg font-bold text-[#1A1D2E] truncate">{wo?.wo_code || code || 'Work order'} {wo && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full align-middle" style={{ background: accent + '1A', color: accent }}>{wo.status}</span>}</h2>
          </div>
          {s && <button onClick={pdf} data-ro-ok className="h-9 px-3 rounded-lg border border-[#E4E6EE] bg-white text-xs font-semibold text-gray-600 shrink-0">⬇ PDF</button>}
          <button onClick={onClose} data-ro-ok className="text-gray-400 text-2xl leading-none px-1" aria-label="Close">&times;</button>
        </div>
        <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4">
          {err && <div className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3">{err}</div>}
          {!d && !err && <p className="text-sm text-gray-500">Loading every detail…</p>}
          {d && <>
            <Section title="Work order" accent={accent}>
              <Facts items={[
                ['Status', txt(wo.status)],
                ['Approval', [wo.approval_state, wo.approved_by ? 'by ' + who(wo.approved_by) : '', wo.approved_at ? stamp(wo.approved_at) : ''].filter(Boolean).join(' ') || '—'],
                ['Priority', txt(wo.priority)],
                [kind === 'walmart' ? 'Week of' : 'Start date', day(wo.start_date)],
                ['Due', day(wo.due_date)],
                ['Scheduled', [wo.scheduled_date ? day(wo.scheduled_date) : '', wo.scheduled_start ? String(wo.scheduled_start).slice(0, 5) : '', wo.scheduled_hours ? wo.scheduled_hours + ' h' : ''].filter(Boolean).join(' · ') || '—'],
                ['Created', stamp(wo.created_at)],
                ['Started', stamp(wo.started_at)],
                [wo.status === 'Cancelled' ? 'Cancelled' : 'Closed', stamp(wo.completed_at)],
                ['Machine', mName(wo.machine_id)],
                ['Other machines', d.wom.filter((m: any) => m.machine_id !== wo.machine_id).map((m: any) => mName(m.machine_id)).join(', ') || '—'],
                ['Operator', txt(wo.assigned_operator)],
                ['Qty ordered', fmt(wo.qty_ordered ?? wo.qty_required)],
                ['Qty completed', fmt(wo.qty_completed ?? wo.qty_produced)],
                ['QC status', txt(wo.qc_status)],
                ['Item / part #', txt(wo.item_part_number)],
                ['UOM', txt(wo.uom)],
                ['Created from', txt(wo.connected_from || wo.auto_reason)],
                ['Weeks open', txt(s?.wo?.weeks_open)],
                ['First log', day(s?.wo?.first_log)],
                ['Last log', day(s?.wo?.last_log)],
              ]} />
              {wo.notes && <p className="mt-3 text-[12px] text-[#1A1D2E] whitespace-pre-wrap"><span className="text-[10px] uppercase tracking-wide text-gray-400 block">Notes</span>{wo.notes}</p>}
            </Section>

            {details && (Object.keys(details.wo || {}).length > 0 || Object.keys(details.skus || {}).length > 0) && (
              <Section title="Job details (as set on the work order)" accent={accent}>
                {Object.keys(details.wo || {}).length > 0 && <Facts items={Object.entries(details.wo).filter(([, v]) => v != null && v !== '').map(([k, v]) => [label(k), String(v)])} />}
                {Object.entries(details.skus || {}).map(([sku, f]: any) => {
                  const items = Object.entries(f || {}).filter(([k, v]) => k !== 'bom' && v != null && v !== '').map(([k, v]) => [label(k), String(v)] as [string, string])
                  const bom = Object.entries(f?.bom || {}).filter(([, v]) => v != null && v !== '')
                  return items.length || bom.length ? <div key={sku} className="mt-3 pt-3 border-t border-[#F0F2F6]"><p className="font-mono text-[12px] font-bold mb-1.5">{sku}</p><Facts items={items} />{bom.length > 0 && <p className="mt-1.5 text-[11px] text-gray-600">Material overrides: {bom.map(([k, v]) => `${k} ${v}`).join(', ')}</p>}</div> : null
                })}
              </Section>)}

            {d.sumErr && <div className="mb-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-3">The close-out summary could not load: {d.sumErr}</div>}

            <Section title="Targets vs made by SKU" count={(s?.skus || d.prog).length} accent={accent}>
              <Grid rows={s?.skus || d.prog.map((p: any) => ({ sku: p.sku, name: p.product_name, target: p.target_qty, made: p.made_qty, diff: n(p.made_qty) - n(p.target_qty) }))} cols={[
                { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> }, { k: 'name', l: 'Product' },
                { k: 'target', l: `Target (${unit})`, f: fmt, right: true }, { k: 'made', l: `Made (${unit})`, f: fmt, right: true },
                { k: 'diff', l: 'Over / under', right: true, f: v => n(v) === 0 ? 'On target' : <span className={n(v) < 0 ? 'text-red-600' : 'text-emerald-700'}>{n(v) > 0 ? '+' : ''}{fmt(v)}</span> },
              ]} />
              {kind === 'straw' && d.prog.some((p: any) => p.made_pcs != null) && <div className="mt-3"><p className="text-[11px] text-gray-500 mb-1">In pieces and packs</p><Grid rows={d.prog} cols={[
                { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> }, { k: 'target_pcs', l: 'Target pcs', f: fmt, right: true }, { k: 'made_pcs', l: 'Made pcs', f: fmt, right: true },
                { k: 'target_packs', l: 'Target packs', f: fmt, right: true }, { k: 'made_packs', l: 'Made packs', f: fmt, right: true }, { k: 'pack_pcs', l: 'Pcs per pack', f: fmt, right: true }]} /></div>}
            </Section>

            <Section title={kind === 'walmart' ? 'POs and loads on this work order' : 'Sales orders on this work order'} count={d.ords.length} accent={accent}>
              {kind === 'walmart'
                ? <Grid rows={d.ords.map((o: any) => ({ ...(o.walmart_board_orders || {}), id: o.walmart_order_id }))} cols={[
                  { k: 'po_number', l: 'PO' }, { k: 'name', l: 'Order' }, { k: 'load_number', l: 'Load' }, { k: 'group_name', l: 'Group' }, { k: 'status', l: 'Status' },
                  { k: 'ship_due_date', l: 'Ship due', f: day }, { k: 'bol_date', l: 'BOL date', f: day }, { k: 'carrier', l: 'Carrier' }, { k: 'trailer_no', l: 'Trailer' }, { k: 'seal_number', l: 'Seal' }, { k: 'pallets', l: 'Pallets', f: fmt, right: true }]} />
                : <Grid rows={d.ords.map((o: any) => ({ ...(o.sales_orders || {}), customer: o.sales_orders?.customers?.company_name, added_at: o.added_at, added_by: o.added_by }))} cols={[
                  { k: 'customer', l: 'Customer' }, { k: 'order_number', l: 'SO', f: (v, r) => r.id ? <a href={`/sales/orders?item=${r.id}`} className="underline" style={{ color: accent }}>{txt(v)}</a> : txt(v) }, { k: 'po_number', l: 'PO' }, { k: 'status', l: 'Status' },
                  { k: 'required_ship_date', l: 'Ship by', f: day }, { k: 'ship_date', l: 'Shipped', f: day }, { k: 'carrier', l: 'Carrier' }, { k: 'tracking_number', l: 'Tracking' }, { k: 'added_by', l: 'Added by', f: who }]} />}
              {d.ords.length === 0 && <p className="text-sm text-gray-400">No orders linked{kind !== 'walmart' ? ' (stock build)' : ''}.</p>}
            </Section>

            {s && <Section title={kind === 'walmart' ? 'Where it went: by load and PO' : 'Where it went: by sales order'} count={(s.pos || []).length} accent={accent}>
              <Grid rows={s.pos || []} cols={[
                { k: 'load', l: kind === 'walmart' ? 'Load' : 'Order' }, { k: 'po', l: 'PO' }, { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> },
                { k: 'ordered', l: 'Ordered', f: fmt, right: true }, { k: 'released', l: 'Released', f: fmt, right: true }, { k: 'claimed', l: kind === 'walmart' ? 'Claimed' : 'Built', f: fmt, right: true },
                { k: 'shipped', l: 'Status', f: (v, r) => v ? 'Shipped' : txt(r.status || r.group) },
                { k: 'flag', l: 'Flag', f: (_, p) => p.shipped && n(p.released) < n(p.ordered) ? <span className="text-red-600">Short {fmt(n(p.ordered) - n(p.released))}</span> : !p.shipped && n(p.released) < n(p.ordered) ? <span className="text-amber-700">{fmt(n(p.ordered) - n(p.released))} open</span> : '' },
              ]} />
              {(s.pos || []).length === 0 && <p className="text-sm text-gray-400">Nothing released to an order.</p>}
            </Section>}

            {s && (() => {
              const loose: any[] = []
              for (const k of (s.skus || []).filter((k: any) => n(k.diff) < 0)) loose.push({ t: 'Under target', i: k.sku, x: `${fmt(-n(k.diff))} ${unit} short of ${fmt(k.target)}` })
              for (const u2 of s.unreleased || []) loose.push({ t: 'Made, not released', i: u2.sku, x: `${fmt(u2.available)} ${unit} unreleased` })
              for (const p of (s.pos || []).filter((p: any) => !p.shipped && n(p.released) < n(p.ordered))) loose.push({ t: 'PO still open', i: `${p.po} · ${p.sku}`, x: `${fmt(n(p.ordered) - n(p.released))} of ${fmt(p.ordered)} not released` })
              for (const p of (s.pos || []).filter((p: any) => p.shipped && n(p.released) < n(p.ordered))) loose.push({ t: 'Shipped short', i: `${p.po} · ${p.sku}`, x: `${fmt(n(p.ordered) - n(p.released))} short` })
              for (const w of s.writeoffs || []) loose.push({ t: 'Written off', i: `${w.po} · ${w.sku}`, x: w.note || '' })
              return <Section title="Loose ends at close" count={loose.length} accent={accent} defaultOpen={loose.length > 0}>
                {loose.length ? <Grid rows={loose} cols={[{ k: 't', l: 'Type' }, { k: 'i', l: 'Item' }, { k: 'x', l: 'Detail' }]} /> : <p className="text-sm text-gray-400">None.</p>}
              </Section>
            })()}

            {s && <Section title="Who did the work" count={(s.people || []).length} accent={accent}>
              <Grid rows={s.people || []} cols={[{ k: 'who', l: 'Person' }, { k: 'logs', l: 'Logs', f: fmt, right: true }, { k: 'qty', l: `${unit} logged`, f: fmt, right: true }, { k: 'days', l: 'Days', f: fmt, right: true }]} />
            </Section>}

            <Section title="Production log (every entry, removed ones struck through)" count={d.ents.length} accent={accent} defaultOpen={d.ents.length <= 60}>
              <Grid rows={d.ents} struck={voided} cols={[
                { k: 'production_date', l: 'Date', f: day }, { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> }, { k: 'qty', l: 'Qty', f: fmt, right: true },
                ...(kind === 'straw' ? [{ k: 'pack_pcs', l: 'Pcs/pack', f: fmt, right: true } as Col] : []), ...(kind !== 'walmart' ? [{ k: 'kind', l: 'Kind' } as Col] : []),
                { k: 'lot_number', l: 'Lot' }, { k: 'entered_by', l: 'By', f: who }, { k: 'created_at', l: 'Logged', f: stamp }, { k: 'note', l: 'Note' },
                { k: 'voided_at', l: 'Removed', f: (v, r) => v ? `${stamp(v)} by ${who(r.voided_by)}: ${r.void_reason || ''}` : '' }]} />
              {d.ents.length === 0 && <p className="text-sm text-gray-400">No production logged.</p>}
            </Section>

            {d.stg.length > 0 && <Section title="Stage entries" count={d.stg.length} accent={accent} defaultOpen={d.stg.length <= 60}>
              <Grid rows={d.stg} struck={voided} cols={[
                { k: 'production_date', l: 'Date', f: day }, { k: 'stage', l: 'Stage', f: v => label(String(v || '')) }, { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> },
                { k: 'pcs', l: 'Pieces', f: fmt, right: true }, ...(kind === 'pb' ? [{ k: 'meters', l: 'Meters', f: fmt, right: true } as Col] : [{ k: 'machine_id', l: 'Machine', f: mName } as Col]),
                { k: 'entered_by', l: 'By', f: who }, { k: 'note', l: 'Note' }, { k: 'voided_at', l: 'Removed', f: (v, r) => v ? `${stamp(v)} by ${who(r.voided_by)}: ${r.void_reason || ''}` : '' }]} />
            </Section>}

            <Section title={kind === 'walmart' ? 'Releases and claims' : 'Releases to orders'} count={d.rels.length} accent={accent} defaultOpen={d.rels.length <= 60}>
              {kind === 'walmart'
                ? <Grid rows={d.rels} cols={[
                  { k: 'walmart_order_id', l: 'PO / load', f: orderOf }, { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> }, { k: 'qty', l: 'Qty', f: fmt, right: true }, { k: 'status', l: 'Status' },
                  { k: 'released_by', l: 'Released by', f: who }, { k: 'released_at', l: 'Released', f: stamp }, { k: 'claimed_by', l: 'Claimed by', f: who }, { k: 'claimed_at', l: 'Claimed', f: stamp }, { k: 'note', l: 'Note' }]} />
                : <Grid rows={d.rels} struck={voided} cols={[
                  { k: 'sales_order_id', l: 'Order', f: orderOf }, { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> }, { k: 'qty', l: 'Qty', f: fmt, right: true }, { k: 'status', l: 'Status' }, { k: 'source', l: 'Source' },
                  { k: 'released_by', l: 'By', f: who }, { k: 'released_at', l: 'Released', f: stamp }, { k: 'note', l: 'Note' }, { k: 'cancelled_at', l: 'Undone', f: (v, r) => v ? `${stamp(v)} by ${who(r.cancelled_by)}: ${r.cancel_reason || ''}` : '' }]} />}
              {d.rels.length === 0 && <p className="text-sm text-gray-400">No releases.</p>}
            </Section>

            {s && (s.materials || []).length > 0 && <Section title="Materials used (net of removed logs)" count={s.materials.length} accent={accent}>
              <Grid rows={s.materials} cols={[{ k: 'sku', l: 'Item', f: v => <span className="font-mono">{v}</span> }, { k: 'name', l: 'Description' }, { k: 'uom', l: 'UOM' }, { k: 'used', l: 'Used', f: fmt, right: true }]} />
            </Section>}

            {(d.mruns.length > 0 || d.pruns.length > 0) && <Section title="Planned machine and pack runs" count={d.mruns.length + d.pruns.length} accent={accent} defaultOpen={false}>
              {d.mruns.length > 0 && <Grid rows={d.mruns} cols={[{ k: 'run_date', l: 'Date', f: day }, { k: 'machine_id', l: 'Machine', f: mName }, { k: 'piece', l: 'Piece' }, { k: 'skus', l: 'SKUs', f: v => (v || []).join(', ') }, { k: 'target_pcs', l: 'Target pcs', f: fmt, right: true }, { k: 'hours', l: 'Hours', f: fmt, right: true }, { k: 'operator', l: 'Operator' }, { k: 'notes', l: 'Notes' }]} />}
              {d.pruns.length > 0 && <div className="mt-3"><p className="text-[11px] text-gray-500 mb-1">Pack runs</p><Grid rows={d.pruns} cols={[{ k: 'run_date', l: 'Date', f: day }, { k: 'shift', l: 'Shift' }, { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> }, { k: 'srps', l: 'SRPs', f: fmt, right: true }, { k: 'people', l: 'People', f: fmt, right: true }, { k: 'hours', l: 'Hours', f: fmt, right: true }, { k: 'notes', l: 'Notes' }]} /></div>}
            </Section>}

            {(d.mlog.length > 0 || d.setup.length > 0 || d.runlogs.length > 0) && <Section title="Machine run logs and set-ups" count={d.mlog.length + d.setup.length + d.runlogs.length} accent={accent}>
              {d.mlog.length > 0 && <Grid rows={d.mlog} cols={[{ k: 'created_at', l: 'Logged', f: stamp }, { k: 'machine_id', l: 'Machine', f: mName }, { k: 'child_sku', l: 'SKU' }, { k: 'run_hours', l: 'Run h', f: fmt, right: true }, { k: 'setup_hours', l: 'Set-up h', f: fmt, right: true }, { k: 'downtime_hours', l: 'Down h', f: fmt, right: true }, { k: 'pause_count', l: 'Pauses', f: fmt, right: true }, { k: 'actual_pcs', l: 'Actual pcs', f: fmt, right: true }, { k: 'est_pcs', l: 'Est pcs', f: fmt, right: true }, { k: 'actual_pph', l: 'Pcs/h', f: fmt, right: true }, { k: 'operator', l: 'Operator' }, { k: 'note', l: 'Note' }]} />}
              {d.setup.length > 0 && <div className="mt-3"><p className="text-[11px] text-gray-500 mb-1">Set-ups</p><Grid rows={d.setup} cols={[{ k: 'machine_id', l: 'Machine', f: mName }, { k: 'started_at', l: 'Started', f: stamp }, { k: 'ended_at', l: 'Ended', f: stamp }, { k: 'minutes', l: 'Minutes', f: fmt, right: true }, { k: 'operator', l: 'Operator' }, { k: 'note', l: 'Note' }]} /></div>}
              {d.runlogs.length > 0 && <div className="mt-3"><p className="text-[11px] text-gray-500 mb-1">Run logs</p><Grid rows={d.runlogs} cols={[{ k: 'logged_at', l: 'Logged', f: stamp }, { k: 'output_qty', l: 'Output', f: fmt, right: true }, { k: 'unit', l: 'Unit' }, { k: 'running_status', l: 'Status' }, { k: 'operator', l: 'Operator' }, { k: 'note', l: 'Note' }]} /></div>}
            </Section>}

            {d.ops.length > 0 && <Section title="Operations" count={d.ops.length} accent={accent}>
              <Grid rows={d.ops} cols={[{ k: 'seq', l: '#' }, { k: 'operation', l: 'Operation' }, { k: 'machine_id', l: 'Machine', f: mName }, { k: 'status', l: 'Status' }, { k: 'qty_planned', l: 'Planned', f: fmt, right: true }, { k: 'qty_produced', l: 'Produced', f: fmt, right: true }, { k: 'qty_uom', l: 'UOM' }, { k: 'started_at', l: 'Started', f: stamp }, { k: 'completed_at', l: 'Done', f: stamp }, { k: 'setup_minutes_actual', l: 'Set-up min', f: fmt, right: true }, { k: 'manual_run_hours', l: 'Run h', f: fmt, right: true }, { k: 'notes', l: 'Notes' }]} />
              {d.segs.length > 0 && <div className="mt-3"><p className="text-[11px] text-gray-500 mb-1">Run segments</p><Grid rows={d.segs} cols={[{ k: 'operation_id', l: 'Operation', f: v => txt(d.ops.find((o: any) => o.id === v)?.operation) }, { k: 'started_at', l: 'Started', f: stamp }, { k: 'ended_at', l: 'Ended', f: stamp }, { k: 'stop_reason', l: 'Stop reason' }]} /></div>}
            </Section>}

            {d.oprs.length > 0 && <Section title="Operators assigned" count={d.oprs.length} accent={accent}>
              <Grid rows={d.oprs} cols={[{ k: 'employees', l: 'Name', f: v => txt(v?.name) }, { k: 'role', l: 'Role' }, { k: 'assigned_by', l: 'Assigned by', f: who }, { k: 'assigned_at', l: 'Assigned', f: stamp }]} />
            </Section>}

            {d.scrap.length > 0 && <Section title="Scrap" count={d.scrap.length} accent={accent}>
              <Grid rows={d.scrap} struck={voided} cols={[{ k: 'created_at', l: 'Logged', f: stamp }, { k: 'scrap_type', l: 'Type' }, { k: 'basis', l: 'Basis' }, { k: 'sku', l: 'SKU' }, { k: 'lbs', l: 'Lbs', f: fmt, right: true }, { k: 'entered_by', l: 'By', f: who }, { k: 'note', l: 'Note' }, { k: 'voided_at', l: 'Removed', f: (v, r) => v ? `${stamp(v)} by ${who(r.voided_by)}: ${r.void_reason || ''}` : '' }]} />
            </Section>}

            {d.lots.length > 0 && <Section title="Lot codes" count={d.lots.length} accent={accent} defaultOpen={d.lots.length <= 40}>
              <Grid rows={d.lots} cols={[{ k: 'lot_number', l: 'Lot' }, { k: 'sku', l: 'SKU', f: v => <span className="font-mono">{v}</span> }, { k: 'produced_date', l: 'Produced', f: day }, { k: 'qty_produced', l: 'Qty', f: fmt, right: true }, { k: 'qty_remaining', l: 'Remaining', f: fmt, right: true }, { k: 'machine', l: 'Machine' }, { k: 'operator', l: 'Operator' }, { k: 'status', l: 'Status' }, { k: 'expiry_date', l: 'Expires', f: day }]} />
            </Section>}

            {d.qc.length > 0 && <Section title="QC inspections" count={d.qc.length} accent={accent}>
              <Grid rows={d.qc} cols={[{ k: 'inspection_date', l: 'Date', f: day }, { k: 'inspection_type', l: 'Type' }, { k: 'sku', l: 'SKU' }, { k: 'lot_number', l: 'Lot' }, { k: 'qty_inspected', l: 'Inspected', f: fmt, right: true }, { k: 'qty_passed', l: 'Passed', f: fmt, right: true }, { k: 'qty_failed', l: 'Failed', f: fmt, right: true }, { k: 'overall_result', l: 'Result' }, { k: 'inspector_email', l: 'Inspector', f: who }, { k: 'notes', l: 'Notes' }]} />
            </Section>}

            <Section title="Files" count={d.files.length} accent={accent}>
              {d.files.length ? <div className="space-y-1.5">{d.files.map((f: any) => (
                <div key={f.id} className="flex items-center gap-2 text-[12px] border border-[#F0F2F6] rounded-lg px-3 py-2">
                  <span className="flex-1 min-w-0 break-words font-medium text-[#1A1D2E]">{f.file_name}</span>
                  <span className="text-gray-400 shrink-0 hidden sm:inline">{f.file_size ? formatFileSize(f.file_size) : ''} · {who(f.uploaded_by)} · {day(f.created_at)}</span>
                  <button onClick={() => openFile(f)} data-ro-ok className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-xs font-semibold text-gray-600 shrink-0">View</button>
                </div>))}</div> : <p className="text-sm text-gray-400">No files on this work order.</p>}
            </Section>

            <Section title="Comments" count={d.comments.length} accent={accent}>
              {d.comments.length ? <div className="space-y-2">{d.comments.map((c: any) => (
                <div key={c.id} className={`text-[12px] border border-[#F0F2F6] rounded-lg px-3 py-2 ${c.parent_id ? 'ml-4' : ''}`}>
                  <p className="text-[11px] text-gray-400 mb-0.5">{who(c.author_email)} · {stamp(c.created_at)}{c.is_edited ? ' · edited' : ''}</p>
                  <div className="text-[#1A1D2E] break-words whitespace-pre-wrap">{String(c.content || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+\n/g, '\n').trim()}</div>
                </div>))}</div> : <p className="text-sm text-gray-400">No comments.</p>}
            </Section>

            <Section title="Activity" count={d.act.length + d.alog.length} accent={accent} defaultOpen={false}>
              <Grid rows={[
                ...d.act.map((a: any) => ({ id: 'b' + a.id, at: a.at, actor: a.actor, action: label(String(a.action || '')), item: [a.sku, a.qty != null ? fmt(a.qty) : '', a.po_number ? 'PO ' + a.po_number : '', a.load_number ? 'Load ' + a.load_number : ''].filter(Boolean).join(' · '), detail: a.detail || (a.details ? JSON.stringify(a.details) : '') })),
                ...d.alog.map((a: any) => ({ id: 'l' + a.id, at: a.created_at, actor: a.actor_email, action: label(String(a.action || '')), item: a.record_label || '', detail: a.changes ? Object.entries(a.changes).map(([k, v]: any) => `${k}: ${v && typeof v === 'object' && ('old' in v || 'new' in v) ? `${txt(v.old)} → ${txt(v.new)}` : JSON.stringify(v)}`).join('; ') : '' })),
              ].sort((a, b) => String(a.at).localeCompare(String(b.at)))} cols={[{ k: 'at', l: 'When', f: stamp }, { k: 'actor', l: 'Who', f: who }, { k: 'action', l: 'Action' }, { k: 'item', l: 'Item' }, { k: 'detail', l: 'Detail', f: v => <span className="break-all">{txt(v)}</span> }]} />
              {d.act.length + d.alog.length === 0 && <p className="text-sm text-gray-400">No activity recorded.</p>}
            </Section>
          </>}
        </div>
      </div>
    </div>
  )
  if (typeof document === 'undefined') return null
  return createPortal(body, document.body)
}
