'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
// Product catalog from the beyondGREEN Biotech Catalog 2026. No prices: every item has
// "Request a quote", which lands as a quote request in the ERP Quotes board.
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import PortalShell, { api, usePortal, GREEN, INK, cardCls, inputCls, labelCls, btnCls, btnGhostCls } from '@/components/portal/PortalShell'

const UNITS = ['cases', 'pieces', 'packs', 'pallets']
const FREQ = ['One time', 'Monthly', 'Quarterly', 'Not sure yet']

function QuoteForm({ p, onClose }: { p: any; onClose: () => void }) {
  const { customer } = usePortal()
  const [f, setF] = useState<any>({ quantity: '', unit: 'cases', frequency: '', custom_print: false, print_notes: '', target_date: '', ship_to: customer?.shipping_address || '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState('')
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }))

  async function submit() {
    setErr('')
    if (!(Number(String(f.quantity).replace(/[^0-9.]/g, '')) > 0)) { setErr('Enter the quantity you need.'); return }
    setBusy(true)
    try {
      const { ok, data } = await api('catalog-quote', { id: p.id, ...f })
      if (!ok) { setErr(data.error || 'Could not send the request.'); return }
      setDone(data.number)
    } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-3xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-[#EEF0F4]">
          <p className="text-sm font-bold" style={{ color: INK }}>Request a quote</p>
          <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-xl leading-none" aria-label="Close">×</button>
        </div>
        {done ? (
          <div className="p-8 text-center space-y-3">
            <div className="w-12 h-12 rounded-full mx-auto grid place-items-center text-white text-xl" style={{ background: GREEN }}>✓</div>
            <p className="text-lg font-bold" style={{ color: INK }}>Request sent</p>
            <p className="text-sm text-gray-600 max-w-md mx-auto">Thank you. We received your request for <strong>{p.name}</strong> ({done}). Your quote will appear in your portal, usually within one business day.</p>
            <div className="flex gap-2 justify-center pt-2"><Link href="/portal/projects" className={btnCls} style={{ background: GREEN }}>Track your request</Link><button onClick={onClose} className={btnGhostCls}>Keep browsing</button></div>
          </div>
        ) : (
          <div className="grid sm:grid-cols-[240px_1fr] gap-5 p-5">
            <div>
              <div className="aspect-square rounded-xl bg-[#F6F8F7] overflow-hidden">{p.image_url && <img src={p.image_url} alt={p.name} className="w-full h-full object-contain" />}</div>
              <p className="text-[11px] font-bold uppercase tracking-wide text-gray-400 mt-3">{p.category} · {p.sku}</p>
              <p className="text-base font-bold leading-snug" style={{ color: INK }}>{p.name}</p>
              {p.specs && <p className="text-xs text-gray-600 mt-1">{p.specs}</p>}
              {p.pack && <p className="text-xs text-gray-500 mt-0.5">Pack: {p.pack}</p>}
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-[1fr_120px] gap-2">
                <label className="block"><span className={labelCls}>Quantity *</span><input className={inputCls} inputMode="numeric" value={f.quantity} onChange={e => set('quantity', e.target.value)} placeholder="e.g. 20" /></label>
                <label className="block"><span className={labelCls}>Unit</span><select className={inputCls} value={f.unit} onChange={e => set('unit', e.target.value)}>{UNITS.map(u => <option key={u}>{u}</option>)}</select></label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block"><span className={labelCls}>How often</span><select className={inputCls} value={f.frequency} onChange={e => set('frequency', e.target.value)}><option value="">Choose</option>{FREQ.map(u => <option key={u}>{u}</option>)}</select></label>
                <label className="block"><span className={labelCls}>Needed by</span><input type="date" className={inputCls} value={f.target_date} onChange={e => set('target_date', e.target.value)} /></label>
              </div>
              <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer"><input type="checkbox" className="mt-1 accent-[#037f4c]" checked={f.custom_print} onChange={e => set('custom_print', e.target.checked)} /><span>I would like custom printing or my own brand on this product</span></label>
              {f.custom_print && <textarea rows={2} className={inputCls} value={f.print_notes} onChange={e => set('print_notes', e.target.value)} placeholder="Logo, colors, packaging, anything we should know" />}
              <label className="block"><span className={labelCls}>Ship to</span><input className={inputCls} value={f.ship_to} onChange={e => set('ship_to', e.target.value)} placeholder="City, state or full address" /></label>
              <label className="block"><span className={labelCls}>Anything else</span><textarea rows={2} className={inputCls} value={f.notes} onChange={e => set('notes', e.target.value)} placeholder="Size or color changes, current supplier, samples needed" /></label>
              {err && <p className="text-sm text-red-600">{err}</p>}
              <div className="flex gap-2 pt-1"><button disabled={busy} onClick={submit} className={btnCls} style={{ background: GREEN }}>{busy ? 'Sending...' : 'Request a quote'}</button><button onClick={onClose} className={btnGhostCls}>Cancel</button></div>
              <p className="text-[11px] text-gray-400">Pricing depends on volume, printing and options, so every quote is built for you. Your quote comes to this portal.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Catalog() {
  const [data, setData] = useState<{ items: any[]; categories: any[] } | null>(null)
  const [cat, setCat] = useState('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<any>(null)
  useEffect(() => { api('product-catalog').then(r => setData(r.ok ? r.data : { items: [], categories: [] })) }, [])
  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (data?.items || []).filter(p => (cat === 'all' || p.category === cat) && (!t || `${p.sku} ${p.name} ${p.specs} ${p.category} ${p.subcategory || ''}`.toLowerCase().includes(t)))
  }, [data, cat, q])
  if (!data) return <div className={`${cardCls} p-8 text-center text-sm text-gray-400`}>Loading products...</div>
  const groups = data.categories.filter(c => list.some(p => p.category === c.key))

  return (
    <div className="space-y-4">
      <div className="rounded-2xl p-5 sm:p-6 text-white" style={{ background: 'linear-gradient(120deg,#025f39,#037f4c 55%,#2fa36b)' }}>
        <p className="text-xs font-bold uppercase tracking-wider text-white/70">Product catalog 2026 - 2027</p>
        <p className="text-xl sm:text-2xl font-bold mt-1">Pick a product and request a quote</p>
        <p className="text-sm text-white/85 mt-1 max-w-2xl">Cutlery, straws, cups, bags, liners, food paper, foil, takeout containers, coffee bags and restroom paper, made in the USA and through our partner factories. Every product can be customized in size, material, pack and branding.</p>
      </div>
      <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
        <div className="flex gap-1.5 overflow-x-auto pb-1 flex-1">
          {[{ key: 'all' }, ...data.categories].map((c: any) => (
            <button key={c.key} onClick={() => setCat(c.key)} className={`whitespace-nowrap text-[13px] font-semibold rounded-full px-3.5 py-1.5 border ${cat === c.key ? 'text-white border-transparent' : 'text-gray-600 bg-white border-[#E4E6EE] hover:bg-gray-50'}`} style={cat === c.key ? { background: GREEN } : {}}>{c.key === 'all' ? 'All products' : c.key}</button>
          ))}
        </div>
        <input className={`${inputCls} sm:w-60`} value={q} onChange={e => setQ(e.target.value)} placeholder="Search by name or SKU" />
      </div>
      {groups.length === 0 && <div className={`${cardCls} p-8 text-center text-sm text-gray-500`}>No products match. Try another filter, or <Link href="/portal/projects" className="font-semibold" style={{ color: GREEN }}>start a custom project</Link>.</div>}
      {groups.map(g => (
        <section key={g.key} className="space-y-2">
          <div><h2 className="text-base font-bold" style={{ color: INK }}>{g.key}</h2><p className="text-xs text-gray-500">{g.blurb}</p></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {list.filter(p => p.category === g.key).map(p => (
              <div key={p.id} className={`${cardCls} overflow-hidden flex`}>
                <button onClick={() => setOpen(p)} className="w-28 shrink-0 bg-[#F6F8F7]">{p.image_url && <img src={p.image_url} alt={p.name} loading="lazy" className="w-full h-full object-contain" />}</button>
                <div className="p-3 flex-1 flex flex-col min-w-0">
                  <p className="text-[11px] font-bold tracking-wide" style={{ color: GREEN }}>{p.sku}{p.subcategory ? <span className="text-gray-400 font-semibold"> · {p.subcategory}</span> : null}</p>
                  <p className="text-sm font-bold leading-snug" style={{ color: INK }}>{p.name}</p>
                  {p.specs && <p className="text-xs text-gray-500 mt-0.5">{p.specs}</p>}
                  {p.pack && <p className="text-xs text-gray-400">{p.pack}</p>}
                  <button onClick={() => setOpen(p)} className="mt-2 self-start text-xs font-bold rounded-lg px-3 py-1.5 text-white" style={{ background: GREEN }}>Request a quote</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
      <div className={`${cardCls} p-4 flex flex-col sm:flex-row sm:items-center gap-3`}>
        <div className="flex-1"><p className="text-sm font-bold" style={{ color: INK }}>Need something that is not listed?</p><p className="text-xs text-gray-500">Custom sizes, private label, new molds and printed packaging. Tell us what you need.</p></div>
        <Link href="/portal/projects" className={btnGhostCls}>Start a custom project</Link>
      </div>
      {open && <QuoteForm p={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

export default function ProductsPage() {
  return <PortalShell title="Products" subtitle="Our catalog. Request a quote on any item."><Catalog /></PortalShell>
}
