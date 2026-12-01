'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
// Product catalog from byndgrn.com. No prices: every product has "Request a quote", which opens
// a short form and lands as a quote request in the ERP Quotes board.
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import PortalShell, { api, usePortal, GREEN, INK, cardCls, inputCls, labelCls, btnCls, btnGhostCls } from '@/components/portal/PortalShell'

const UNITS = ['cases', 'pieces', 'packs', 'rolls', 'pallets']
const FREQ = ['One time', 'Monthly', 'Quarterly', 'Not sure yet']

function short(t: string, n = 150) { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '...' : s }

function QuoteForm({ p, onClose }: { p: any; onClose: () => void }) {
  const { customer } = usePortal()
  const [sel, setSel] = useState<Record<string, string>>(() => Object.fromEntries((p.options || []).map((o: any) => [o.name, o.values?.length === 1 ? o.values[0] : ''])))
  const [f, setF] = useState<any>({ quantity: '', unit: 'cases', frequency: '', custom_print: false, print_notes: '', target_date: '', ship_to: customer?.shipping_address || '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState<string>('')
  const [img, setImg] = useState(0)
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }))
  const images: string[] = (p.images && p.images.length ? p.images : [p.image_url]).filter(Boolean)

  async function submit() {
    setErr('')
    if (!(Number(String(f.quantity).replace(/[^0-9.]/g, '')) > 0)) { setErr('Enter the quantity you need.'); return }
    setBusy(true)
    try {
      const { ok, data } = await api('catalog-quote', { shopify_id: p.shopify_id, selections: sel, ...f })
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
            <p className="text-sm text-gray-600 max-w-md mx-auto">Thank you. We received your request for <strong>{p.title}</strong> ({done}). Your quote will appear in your portal, usually within one business day.</p>
            <div className="flex gap-2 justify-center pt-2"><Link href="/portal/projects" className={btnCls} style={{ background: GREEN }}>Track your request</Link><button onClick={onClose} className={btnGhostCls}>Keep browsing</button></div>
          </div>
        ) : (
          <div className="grid sm:grid-cols-[260px_1fr] gap-5 p-5">
            <div>
              <div className="aspect-square rounded-xl bg-[#F6F8F7] overflow-hidden grid place-items-center">{images[img] && <img src={images[img]} alt={p.title} className="w-full h-full object-contain" />}</div>
              {images.length > 1 && <div className="flex gap-1.5 mt-2 overflow-x-auto">{images.map((src, i) => <button key={src} onClick={() => setImg(i)} className={`w-12 h-12 shrink-0 rounded-lg overflow-hidden border ${i === img ? 'border-[#037f4c]' : 'border-[#E8EAEF]'}`}><img src={src} alt="" className="w-full h-full object-cover" /></button>)}</div>}
              <p className="text-base font-bold mt-3 leading-snug" style={{ color: INK }}>{p.title}</p>
              <p className="text-xs text-gray-500 mt-1 whitespace-pre-line line-clamp-[10]">{short(p.description, 520)}</p>
            </div>
            <div className="space-y-3">
              {(p.options || []).map((o: any) => (
                <label key={o.name} className="block"><span className={labelCls}>{o.name}</span>
                  <select className={inputCls} value={sel[o.name] || ''} onChange={e => setSel(s => ({ ...s, [o.name]: e.target.value }))}>
                    <option value="">Choose {o.name.toLowerCase()}</option>{o.values.map((v: string) => <option key={v}>{v}</option>)}
                  </select>
                </label>
              ))}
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
              <label className="block"><span className={labelCls}>Anything else</span><textarea rows={2} className={inputCls} value={f.notes} onChange={e => set('notes', e.target.value)} placeholder="Questions, current supplier, samples needed" /></label>
              {err && <p className="text-sm text-red-600">{err}</p>}
              <div className="flex gap-2 pt-1"><button disabled={busy} onClick={submit} className={btnCls} style={{ background: GREEN }}>{busy ? 'Sending...' : 'Request a quote'}</button><button onClick={onClose} className={btnGhostCls}>Cancel</button></div>
              <p className="text-[11px] text-gray-400">No prices are shown here because pricing depends on volume and options. Your quote comes to this portal.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Catalog() {
  const [data, setData] = useState<{ items: any[]; families: any[]; can_quote: boolean } | null>(null)
  const [fam, setFam] = useState('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<any>(null)
  useEffect(() => { api('catalog').then(r => setData(r.ok ? r.data : { items: [], families: [], can_quote: false })) }, [])
  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (data?.items || []).filter(p => (fam === 'all' || p.family === fam) && (!t || `${p.title} ${p.product_type} ${p.description}`.toLowerCase().includes(t)))
  }, [data, fam, q])
  if (!data) return <div className={`${cardCls} p-8 text-center text-sm text-gray-400`}>Loading products...</div>

  return (
    <div className="space-y-4">
      <div className="rounded-2xl p-5 sm:p-6 text-white" style={{ background: 'linear-gradient(120deg,#025f39,#037f4c 55%,#2fa36b)' }}>
        <p className="text-xs font-bold uppercase tracking-wider text-white/70">Made in Santa Ana, California</p>
        <p className="text-xl sm:text-2xl font-bold mt-1">Our product catalog</p>
        <p className="text-sm text-white/85 mt-1 max-w-2xl">Certified compostable cutlery, straws, bags, liners and paper goods. Pick a product and request a quote. Pricing depends on volume, printing and options, so every quote is built for you.</p>
      </div>
      <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
        <div className="flex gap-1.5 overflow-x-auto pb-1 flex-1">
          {[{ key: 'all', label: 'All products' }, ...data.families].map(f => (
            <button key={f.key} onClick={() => setFam(f.key)} className={`whitespace-nowrap text-[13px] font-semibold rounded-full px-3.5 py-1.5 border ${fam === f.key ? 'text-white border-transparent' : 'text-gray-600 bg-white border-[#E4E6EE] hover:bg-gray-50'}`} style={fam === f.key ? { background: GREEN } : {}}>{f.label}</button>
          ))}
        </div>
        <input className={`${inputCls} sm:w-60`} value={q} onChange={e => setQ(e.target.value)} placeholder="Search products" />
      </div>
      {list.length === 0 ? <div className={`${cardCls} p-8 text-center text-sm text-gray-500`}>No products match. Try another filter, or <Link href="/portal/projects" className="font-semibold" style={{ color: GREEN }}>start a custom project</Link>.</div> : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {list.map(p => (
            <div key={p.shopify_id} className={`${cardCls} overflow-hidden flex flex-col`}>
              <button onClick={() => setOpen(p)} className="aspect-[4/3] bg-[#F6F8F7] grid place-items-center overflow-hidden">{p.image_url && <img src={p.image_url} alt={p.title} loading="lazy" className="w-full h-full object-contain hover:scale-[1.03] transition-transform" />}</button>
              <div className="p-4 flex-1 flex flex-col">
                <p className="text-[11px] font-bold uppercase tracking-wide text-gray-400">{p.product_type}</p>
                <p className="text-sm font-bold mt-0.5 leading-snug" style={{ color: INK }}>{p.title}</p>
                <p className="text-xs text-gray-500 mt-1.5 flex-1">{short(p.description)}</p>
                {(p.options || []).length > 0 && <p className="text-[11px] text-gray-400 mt-2">{p.options.map((o: any) => `${o.values.length} ${o.name.toLowerCase()} option${o.values.length === 1 ? '' : 's'}`).join(' · ')}</p>}
                <button onClick={() => setOpen(p)} className={`${btnCls} mt-3 w-full`} style={{ background: GREEN }}>Request a quote</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className={`${cardCls} p-4 flex flex-col sm:flex-row sm:items-center gap-3`}>
        <div className="flex-1"><p className="text-sm font-bold" style={{ color: INK }}>Need something that is not listed?</p><p className="text-xs text-gray-500">Custom sizes, private label, new molds and printed packaging. Tell us what you need.</p></div>
        <Link href="/portal/projects" className={btnGhostCls}>Start a custom project</Link>
      </div>
      {open && <QuoteForm p={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

export default function ProductsPage() {
  return <PortalShell title="Products" subtitle="Browse our catalog and request a quote."><Catalog /></PortalShell>
}
