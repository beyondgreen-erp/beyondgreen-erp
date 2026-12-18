'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'

/**
 * BOM Check (Dec 2026, Robert's request): pull up a BOM, for a finished good or for a
 * whole sales order, and see for every line what is on hand, what is already spoken for,
 * what is on order with a supplier and what has only been requested. Each open request is
 * listed with its PO #, status, dock date and sales order, and opens on the board.
 *
 * Read only. It changes nothing in inventory or on the board.
 */

const CLOSED = ['received', 'po canceled', 'po cancelled', 'cancelled', 'canceled', 'return']
// A request counts as "on order" once a supplier has it: it has a PO number, or its status
// says it was placed, is being made or is on its way.
const ORDERED_STATUSES = [
  'po issued', 'order placed', 'in making', 'awaiting shipment', 'vendor shipped', 'in transit - ocean / air',
  'in transit - domestic road', 'partial received', 'arrived at port', 'released awaiting to ship',
  'ready for pick-up', 'awaiting release', 'delayed', 'po merged with export invoice', 'short ship',
]
// Sales orders that are finished. An automatic request still tied to one of these is
// left out of the totals, because the order it was raised for no longer needs it.
const DONE_ORDER = ['shipped', 'cancelled', 'canceled', 'closed', 'completed', 'delivered']

const num = (v: any) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n }
const up = (v: any) => String(v ?? '').trim().toUpperCase()
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })
const fmtDate = (d: string | null) => d ? new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''

async function fetchAll(sb: any, table: string, select: string): Promise<any[]> {
  const out: any[] = []
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await sb.from(table).select(select).range(from, from + 999)
    if (error || !data) break
    out.push(...data)
    if (data.length < 1000) break
  }
  return out
}

export type OpenReq = {
  req: any
  line: any | null
  qtyOpen: number
  ordered: boolean
  soRef: string
}

type Node = {
  key: string
  depth: number
  sku: string
  name: string
  uom: string
  perUnit: number | null
  need: number
  onHand: number
  allocated: number
  onOrder: number
  requested: number
  hasBom: boolean
  inInventory: boolean
  reqs: OpenReq[]
}

export default function BomCheck({
  rows,
  items,
  soLabel,
  onOpenRequest,
}: {
  rows: any[]
  items: any[]
  soLabel: (r: any) => string
  onOpenRequest: (r: any) => void
}) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [loading, setLoading] = useState(true)
  const [products, setProducts] = useState<any[]>([])
  const [bom, setBom] = useState<any[]>([])
  const [alloc, setAlloc] = useState<Record<string, number>>({})
  const [orders, setOrders] = useState<any[]>([])
  const [mode, setMode] = useState<'fg' | 'so'>('fg')
  const [term, setTerm] = useState('')
  const [qty, setQty] = useState('1')
  const [soLines, setSoLines] = useState<any[] | null>(null)
  const [soErr, setSoErr] = useState('')

  useEffect(() => {
    let alive = true
    ;(async () => {
      const [prods, b, so, comp, man, fg] = await Promise.all([
        fetchAll(sb, 'products', 'id,sku,product_name,unit_of_measure,on_hand_qty,weight_per_unit_grams,case_qty'),
        fetchAll(sb, 'product_bom', 'finished_good_sku,component_sku,uom_type,qty_value,percentage,is_case_level'),
        fetchAll(sb, 'sales_orders', 'id,order_number,status,archived'),
        sb.from('v_component_allocation_totals').select('component_sku, allocated_qty'),
        sb.from('v_manual_allocation_totals').select('sku, allocated_qty'),
        sb.from('v_fg_allocation_totals').select('sku_key, allocated_qty'),
      ])
      if (!alive) return
      const a: Record<string, number> = {}
      const add = (k: any, q: any) => { const kk = up(k); if (kk) a[kk] = (a[kk] || 0) + (Number(q) || 0) }
      for (const r of ((comp as any).data || [])) add(r.component_sku, r.allocated_qty)
      for (const r of ((man as any).data || [])) add(r.sku, r.allocated_qty)
      for (const r of ((fg as any).data || [])) add(r.sku_key, r.allocated_qty)
      setProducts(prods); setBom(b); setOrders(so); setAlloc(a)
      setLoading(false)
    })()
    return () => { alive = false }
  }, [sb])

  const prodBySku = useMemo(() => { const m: Record<string, any> = {}; for (const p of products) if (p.sku) m[up(p.sku)] = p; return m }, [products])
  const bomByFg = useMemo(() => { const m: Record<string, any[]> = {}; for (const b of bom) { const k = up(b.finished_good_sku); if (k) (m[k] ||= []).push(b) } return m }, [bom])
  const orderById = useMemo(() => { const m: Record<string, any> = {}; for (const o of orders) m[o.id] = o; return m }, [orders])
  const orderByNumber = useMemo(() => { const m: Record<string, any> = {}; for (const o of orders) if (o.order_number) m[up(o.order_number)] = o; return m }, [orders])

  // Every open request line, keyed by part number.
  const openBySku = useMemo(() => {
    const m: Record<string, OpenReq[]> = {}
    const linesByParent: Record<string, any[]> = {}
    for (const it of items) (linesByParent[it.parent_id] ||= []).push(it)
    for (const r of rows) {
      if (r.is_active === false) continue
      const st = String(r.status ?? '').trim().toLowerCase()
      if (CLOSED.includes(st)) continue
      // Skip automatic requests whose sales order has already shipped or been cancelled.
      if (r.source === 'auto' && r.source_sales_order_id) {
        const o = orderById[r.source_sales_order_id]
        if (o && (o.archived || DONE_ORDER.includes(String(o.status ?? '').toLowerCase()))) continue
      }
      const ordered = !!String(r.po_number ?? '').trim() || ORDERED_STATUSES.includes(st)
      const lines = linesByParent[r.id] || []
      if (lines.length) {
        for (const l of lines) {
          const k = up(l.part_number)
          if (!k) continue
          const open = Math.max(0, num(l.qty_ordered) - num(l.total_received))
          if (num(l.qty_ordered) > 0 && open <= 0) continue
          ;(m[k] ||= []).push({ req: r, line: l, qtyOpen: open, ordered, soRef: String(l.sales_order_ref ?? '').trim() || soLabel(r) })
        }
      } else {
        const k = up(r.supplier_pn)
        if (!k) continue
        const open = Math.max(0, num(r.qty_ordered) - num(r.qty_received))
        if (num(r.qty_ordered) > 0 && open <= 0) continue
        ;(m[k] ||= []).push({ req: r, line: null, qtyOpen: open, ordered, soRef: soLabel(r) })
      }
    }
    return m
  }, [rows, items, orderById, soLabel])

  const fgOptions = useMemo(() => Object.keys(bomByFg).sort(), [bomByFg])

  // Load the lines of the sales order typed in.
  useEffect(() => {
    if (mode !== 'so') return
    const o = orderByNumber[up(term)]
    setSoErr('')
    if (!o) { setSoLines(null); return }
    let alive = true
    sb.from('sales_order_lines').select('sku,description,quantity,qty,quantity_shipped').eq('sales_order_id', o.id).then(({ data, error }: any) => {
      if (!alive) return
      if (error) { setSoErr(error.message); setSoLines([]); return }
      setSoLines(data || [])
    })
    return () => { alive = false }
  }, [mode, term, orderByNumber, sb])

  function perUnitOf(b: any, parent: any): number {
    if (b.uom_type === 'percentage') return ((Number(b.qty_value ?? b.percentage) || 0) / 100) * (Number(parent?.weight_per_unit_grams) || 0) / 453.592
    if (b.is_case_level) { const cq = Number(parent?.case_qty) || 0; return cq > 0 ? (Number(b.qty_value) || 0) / cq : 0 }
    return Number(b.qty_value) || 0
  }

  function nodeFor(sku: string, need: number, depth: number, perUnit: number | null, key: string, fallbackName?: string): Node {
    const k = up(sku)
    const p = prodBySku[k]
    const reqs = openBySku[k] || []
    return {
      key, depth, sku: p?.sku || sku, name: p?.product_name || fallbackName || sku, uom: p?.unit_of_measure || '',
      perUnit, need, onHand: Number(p?.on_hand_qty) || 0, allocated: alloc[k] || 0,
      onOrder: reqs.filter(r => r.ordered).reduce((s, r) => s + r.qtyOpen, 0),
      requested: reqs.filter(r => !r.ordered).reduce((s, r) => s + r.qtyOpen, 0),
      hasBom: !!bomByFg[k]?.length, inInventory: !!p, reqs,
    }
  }

  // Explode a BOM level by level (child part -> parent component -> finished good).
  function explode(sku: string, qtyNeeded: number, depth: number, keyBase: string, seen: Set<string>, out: Node[]) {
    const k = up(sku)
    const parent = prodBySku[k]
    const lines = bomByFg[k] || []
    lines.forEach((b, i) => {
      const cs = up(b.component_sku)
      if (!cs) return
      const per = perUnitOf(b, parent)
      const key = `${keyBase}/${i}-${cs}`
      out.push(nodeFor(cs, per * qtyNeeded, depth, per, key))
      if (bomByFg[cs]?.length && !seen.has(cs) && depth < 5) {
        const s2 = new Set(seen); s2.add(cs)
        explode(cs, per * qtyNeeded, depth + 1, key, s2, out)
      }
    })
  }

  const tree: Node[] = useMemo(() => {
    const out: Node[] = []
    if (loading) return out
    if (mode === 'fg') {
      const k = up(term)
      if (!k || !prodBySku[k] && !bomByFg[k]) return out
      const q = num(qty) || 0
      out.push(nodeFor(k, q, 0, null, 'root'))
      explode(k, q, 1, 'root', new Set([k]), out)
    } else {
      for (const [i, l] of (soLines || []).entries()) {
        const k = up(l.sku)
        if (!k) continue
        const remaining = Math.max(0, num(l.quantity ?? l.qty) - num(l.quantity_shipped))
        out.push(nodeFor(k, remaining, 0, null, `so${i}`, l.description))
        explode(k, remaining, 1, `so${i}`, new Set([k]), out)
      }
    }
    return out
  }, [loading, mode, term, qty, soLines, prodBySku, bomByFg, openBySku, alloc]) // eslint-disable-line react-hooks/exhaustive-deps

  const order = mode === 'so' ? orderByNumber[up(term)] : null
  const th = 'text-left px-2.5 py-2 font-semibold whitespace-nowrap'
  const td = 'px-2.5 py-2 align-top'

  return (
    <div className="bg-white rounded-xl shadow-sm border border-[#ECEEF3] p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:flex-wrap">
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">Look up by</label>
          <div className="inline-flex rounded-lg border border-[#E4E6EE] overflow-hidden text-sm">
            <button onClick={() => { setMode('fg'); setTerm('') }} className={`px-3 py-2 ${mode === 'fg' ? 'bg-[#3B6FE0] text-white font-semibold' : 'bg-white text-gray-600'}`}>BOM part #</button>
            <button onClick={() => { setMode('so'); setTerm('') }} className={`px-3 py-2 ${mode === 'so' ? 'bg-[#3B6FE0] text-white font-semibold' : 'bg-white text-gray-600'}`}>Sales order #</button>
          </div>
        </div>
        <div className="flex-1 min-w-[220px]">
          <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">{mode === 'fg' ? 'Finished good or part # with a BOM' : 'Sales order #'}</label>
          <input list={mode === 'fg' ? 'bomcheck-fg' : 'bomcheck-so'} value={term} onChange={e => setTerm(e.target.value)}
            placeholder={mode === 'fg' ? 'e.g. 22GVF24' : 'e.g. 31926'}
            className="w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#3B6FE0]/40" />
          <datalist id="bomcheck-fg">{fgOptions.map(s => <option key={s} value={s}>{prodBySku[s]?.product_name || ''}</option>)}</datalist>
          <datalist id="bomcheck-so">{orders.filter(o => o.order_number && !o.archived && !DONE_ORDER.includes(String(o.status ?? '').toLowerCase())).slice(0, 800).map(o => <option key={o.id} value={o.order_number}>{o.status || ''}</option>)}</datalist>
        </div>
        {mode === 'fg' && (
          <div className="w-32">
            <label className="block text-[10px] uppercase tracking-wide text-gray-400 mb-1">Qty to build</label>
            <input inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} className="w-full bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm text-right focus:outline-none focus:ring-2 focus:ring-[#3B6FE0]/40" />
          </div>
        )}
      </div>

      <p className="text-[11px] text-gray-500 mt-3">
        <b>Available</b> = on hand minus what open orders already have allocated. <b>On order</b> = open requests a supplier has (PO # or an ordered status). <b>Requested</b> = open requests with no PO yet. <b>Short</b> = needed minus on hand minus on order.
      </p>

      {loading ? <p className="text-sm text-gray-400 py-8 text-center">Loading BOMs and inventory…</p>
        : !term.trim() ? <p className="text-sm text-gray-400 py-8 text-center">{mode === 'fg' ? 'Pick a finished good or BOM part # to see its components.' : 'Type a sales order # to see every BOM line it needs.'}</p>
        : mode === 'so' && !order ? <p className="text-sm text-amber-700 py-8 text-center">No sales order {term} found.</p>
        : soErr ? <p className="text-sm text-red-600 py-6 text-center">{soErr}</p>
        : tree.length === 0 ? <p className="text-sm text-gray-400 py-8 text-center">{mode === 'fg' ? `Nothing found for ${term}.` : 'This order has no lines with a SKU.'}</p>
        : (
          <div className="overflow-x-auto mt-3">
            {order && <p className="text-sm mb-2"><b>Order {order.order_number}</b> <span className="text-gray-500">· {order.status || 'No status'} · quantities are what is still left to ship</span></p>}
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase text-gray-400 border-b border-[#EEF0F4] bg-[#FBFCFE]">
                  <th className={th}>Part #</th>
                  <th className={th}>Item</th>
                  <th className={th + ' text-right'}>Qty per</th>
                  <th className={th + ' text-right'}>Needed</th>
                  <th className={th + ' text-right'}>On hand</th>
                  <th className={th + ' text-right'}>Available</th>
                  <th className={th + ' text-right'}>On order</th>
                  <th className={th + ' text-right'}>Requested</th>
                  <th className={th + ' text-right'}>Short</th>
                  <th className={th}>Open requests</th>
                </tr>
              </thead>
              <tbody>
                {tree.map(n => {
                  const avail = n.onHand - n.allocated
                  const short = Math.max(0, n.need - n.onHand - n.onOrder)
                  const top = n.depth === 0
                  return (
                    <tr key={n.key} className={`border-b border-[#F1F2F6] ${top ? 'bg-[#F4F7FF]' : ''}`}>
                      <td className={td + ' font-mono font-semibold whitespace-nowrap'} style={{ paddingLeft: 10 + n.depth * 18 }}>
                        {n.depth > 0 && <span className="text-gray-300 mr-1">└</span>}{n.sku}
                        {n.hasBom && !top && <span className="ml-1 text-[9px] font-semibold uppercase text-[#3B6FE0]">BOM</span>}
                      </td>
                      <td className={td}>
                        {n.name}
                        {!n.inInventory && <span className="block text-[10px] text-amber-600">Not on the Inventory board</span>}
                      </td>
                      <td className={td + ' text-right text-gray-500'}>{n.perUnit == null ? '' : fmt(n.perUnit)}</td>
                      <td className={td + ' text-right font-semibold'}>{fmt(n.need)} <span className="text-[10px] text-gray-400">{n.uom}</span></td>
                      <td className={td + ' text-right'}>{fmt(n.onHand)}</td>
                      <td className={td + ` text-right ${avail < 0 ? 'text-red-600 font-semibold' : 'text-emerald-700'}`} title={`Allocated to open orders: ${fmt(n.allocated)}`}>{fmt(avail)}</td>
                      <td className={td + ' text-right text-[#3B6FE0]'}>{n.onOrder ? fmt(n.onOrder) : '—'}</td>
                      <td className={td + ' text-right text-gray-600'}>{n.requested ? fmt(n.requested) : '—'}</td>
                      <td className={td + ` text-right font-semibold ${short > 0 ? 'text-red-600' : 'text-emerald-600'}`}>{short > 0 ? fmt(short) : 'OK'}</td>
                      <td className={td}>
                        {n.reqs.length === 0 ? <span className="text-gray-300">—</span> : (
                          <div className="flex flex-wrap gap-1 max-w-[420px]">
                            {n.reqs.slice(0, 6).map((o, i) => (
                              <button key={i} onClick={() => onOpenRequest(o.req)}
                                title={`${o.req.custom_name || o.req.name || ''}\nOpen qty ${fmt(o.qtyOpen)}`}
                                className={`text-[10px] font-semibold rounded-full px-2 py-0.5 border whitespace-nowrap hover:underline ${o.ordered ? 'bg-blue-50 border-blue-200 text-blue-700' : 'bg-gray-50 border-gray-200 text-gray-600'}`}>
                                {o.req.po_number ? `PO ${o.req.po_number}` : 'No PO'} · {o.req.status || 'No status'}
                                {o.req.estimated_dock_date ? ` · dock ${fmtDate(o.req.estimated_dock_date)}` : ''}
                                {o.soRef ? ` · SO ${o.soRef}` : ''}
                              </button>
                            ))}
                            {n.reqs.length > 6 && <span className="text-[10px] text-gray-500">+{n.reqs.length - 6} more (search {n.sku} on the board)</span>}
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
    </div>
  )
}
