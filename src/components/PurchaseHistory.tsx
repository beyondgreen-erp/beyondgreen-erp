'use client'
import { useEffect, useMemo, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'

type Line = { id: string; source: string; doc_type: string; doc_number: string | null; doc_date: string | null; item_code: string | null; item_description: string | null; qty: number | null; uom: string | null; unit_price: number | null; amount: number | null }
type Item = { id: string; item_code: string | null; item_description: string | null; uom: string | null; qb_qty: number; qb_revenue: number; erp_qty: number; erp_revenue: number; total_qty: number; total_revenue: number; qb_invoice_count: number | null; erp_order_count: number | null; first_purchase_date: string | null; last_purchase_date: string | null; last_unit_price: number | null }

const money = (n: number | null | undefined, cents = false) => n == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: cents ? 2 : 0 }).format(n)
const num = (n: number | null | undefined) => n == null ? '—' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n)
const fmtD = (d: string | null) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'

export default function PurchaseHistory({ customerId }: { customerId: string }) {
  const sb = createSupabaseBrowserClient()
  const [view, setView] = useState<'documents' | 'items'>('documents')
  const [lines, setLines] = useState<Line[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState<Record<string, boolean>>({})

  useEffect(() => {
    let alive = true
    setLoading(true)
    Promise.all([
      sb.from('customer_purchase_history').select('id, source, doc_type, doc_number, doc_date, item_code, item_description, qty, uom, unit_price, amount').eq('customer_id', customerId).order('doc_date', { ascending: false }).order('doc_number').limit(5000),
      sb.from('customer_products').select('id, item_code, item_description, uom, qb_qty, qb_revenue, erp_qty, erp_revenue, total_qty, total_revenue, qb_invoice_count, erp_order_count, first_purchase_date, last_purchase_date, last_unit_price').eq('customer_id', customerId).order('total_revenue', { ascending: false }).limit(500),
    ]).then(([l, i]) => {
      if (!alive) return
      setLines(((l.data || []) as Line[]))
      setItems(((i.data || []) as Item[]).filter(x => Number(x.total_revenue || 0) !== 0 || Number(x.total_qty || 0) !== 0))
      setLoading(false)
    })
    return () => { alive = false }
  }, [customerId]) // eslint-disable-line

  const docs = useMemo(() => {
    const m = new Map<string, { key: string; doc_type: string; doc_number: string | null; doc_date: string | null; total: number; lines: Line[] }>()
    for (const l of lines) {
      const key = l.doc_type + '|' + (l.doc_number || '') + '|' + (l.doc_date || '')
      const d = m.get(key) || { key, doc_type: l.doc_type, doc_number: l.doc_number, doc_date: l.doc_date, total: 0, lines: [] }
      d.total += Number(l.amount || 0); d.lines.push(l); m.set(key, d)
    }
    return Array.from(m.values())
  }, [lines])

  const invoiced = docs.filter(d => d.doc_type === 'Invoice').reduce((s, d) => s + d.total, 0)
  const credits = docs.filter(d => d.doc_type !== 'Invoice').reduce((s, d) => s + d.total, 0)
  const first = lines.length ? lines[lines.length - 1].doc_date : null
  const last = lines.length ? lines[0].doc_date : null

  if (loading) return <div className="flex justify-center py-8"><svg className="w-5 h-5 animate-spin text-gray-600" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg></div>

  return (
    <div className="px-6 py-5">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        {[['Invoiced (QuickBooks)', money(invoiced)], ['Credits', money(credits)], ['Documents', String(docs.length)], ['Period', first && last ? fmtD(first) + ' to ' + fmtD(last) : '—']].map(([k, v]) => (
          <div key={k} className="bg-[#F0F2F7] border border-[#E4E6EE] rounded-lg px-4 py-3"><p className="text-[11px] uppercase tracking-wide text-gray-500">{k}</p><p className="text-sm font-semibold text-[#1A1D2E] mt-0.5">{v}</p></div>
        ))}
      </div>
      <div className="flex items-center justify-between mb-3">
        <div className="flex gap-1 bg-[#F0F2F7] p-1 rounded-lg w-fit">
          {(['documents', 'items'] as const).map(t => (
            <button key={t} onClick={() => setView(t)} className={`text-xs px-3 py-1.5 rounded-md transition-colors capitalize ${view === t ? 'bg-[#1A1D2E] text-white' : 'text-gray-500 hover:text-gray-700'}`}>{t === 'documents' ? 'Invoices & credits' : 'Products bought'}</button>
          ))}
        </div>
        <p className="text-[11px] text-gray-400">History from QuickBooks. Reference only, not an ERP invoice or order.</p>
      </div>

      {view === 'documents' && (docs.length === 0 ? <p className="text-sm text-gray-500 italic">No purchase history loaded for this customer.</p> : (
        <div className="space-y-1.5">
          {docs.map(d => (
            <div key={d.key} className="bg-[#F0F2F7] border border-[#E4E6EE] rounded-lg">
              <button onClick={() => setOpen(o => ({ ...o, [d.key]: !o[d.key] }))} className="w-full flex items-center justify-between px-4 py-2.5 text-left">
                <div className="flex items-center gap-3">
                  <span className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${d.doc_type === 'Invoice' ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-700'}`}>{d.doc_type}</span>
                  <p className="text-sm text-[#1A1D2E] font-medium font-mono">{d.doc_number || '—'}</p>
                  <p className="text-xs text-gray-500">{fmtD(d.doc_date)}</p>
                </div>
                <div className="flex items-center gap-3"><span className="text-xs text-gray-400">{d.lines.length} line{d.lines.length === 1 ? '' : 's'}</span><span className="text-sm text-gray-700 font-medium">{money(d.total, true)}</span><span className="text-gray-400 text-xs">{open[d.key] ? '▾' : '▸'}</span></div>
              </button>
              {open[d.key] && (
                <table className="w-full text-xs border-t border-[#E4E6EE]">
                  <thead><tr className="text-gray-400 uppercase text-[10px]"><th className="text-left px-4 py-1.5 font-medium">Item</th><th className="text-right px-2 py-1.5 font-medium">Qty</th><th className="text-left px-2 py-1.5 font-medium">UOM</th><th className="text-right px-2 py-1.5 font-medium">Price</th><th className="text-right px-4 py-1.5 font-medium">Amount</th></tr></thead>
                  <tbody>
                    {d.lines.map(l => (
                      <tr key={l.id} className="border-t border-[#E4E6EE]/70">
                        <td className="px-4 py-1.5 text-gray-700"><span className="font-mono text-[#1A1D2E]">{l.item_code || ''}</span>{l.item_code ? ' · ' : ''}<span className="text-gray-500">{l.item_description}</span></td>
                        <td className="px-2 py-1.5 text-right text-gray-700">{num(l.qty)}</td>
                        <td className="px-2 py-1.5 text-gray-500">{l.uom || ''}</td>
                        <td className="px-2 py-1.5 text-right text-gray-700">{money(l.unit_price, true)}</td>
                        <td className="px-4 py-1.5 text-right text-gray-700 font-medium">{money(l.amount, true)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      ))}

      {view === 'items' && (items.length === 0 ? <p className="text-sm text-gray-500 italic">No products on record yet.</p> : (
        <div className="overflow-x-auto border border-[#E4E6EE] rounded-lg">
          <table className="w-full text-xs">
            <thead className="bg-[#F0F2F7] text-gray-500 uppercase text-[10px]"><tr>
              <th className="text-left px-3 py-2 font-medium">Product</th><th className="text-right px-2 py-2 font-medium">Qty (all time)</th><th className="text-right px-2 py-2 font-medium">Revenue</th><th className="text-right px-2 py-2 font-medium">Orders</th><th className="text-right px-2 py-2 font-medium">Last price</th><th className="text-left px-2 py-2 font-medium">First</th><th className="text-left px-3 py-2 font-medium">Last</th>
            </tr></thead>
            <tbody>
              {items.map(i => (
                <tr key={i.id} className="border-t border-[#E4E6EE]">
                  <td className="px-3 py-2"><span className="font-mono text-[#1A1D2E]">{i.item_code || ''}</span>{i.item_code ? ' · ' : ''}<span className="text-gray-500">{i.item_description}</span>{i.uom ? <span className="text-gray-400"> ({i.uom})</span> : null}</td>
                  <td className="px-2 py-2 text-right text-gray-700">{num(i.total_qty)}</td>
                  <td className="px-2 py-2 text-right text-gray-700 font-medium">{money(i.total_revenue)}</td>
                  <td className="px-2 py-2 text-right text-gray-500">{(i.qb_invoice_count || 0) + (i.erp_order_count || 0)}</td>
                  <td className="px-2 py-2 text-right text-gray-700">{money(i.last_unit_price, true)}</td>
                  <td className="px-2 py-2 text-gray-500 whitespace-nowrap">{fmtD(i.first_purchase_date)}</td>
                  <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{fmtD(i.last_purchase_date)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  )
}
