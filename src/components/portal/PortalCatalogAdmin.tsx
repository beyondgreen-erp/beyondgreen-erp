'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// ERP admin for the portal catalog (from the beyondGREEN Biotech Catalog 2026): choose what clients see.
import { useCallback, useEffect, useState } from 'react'

const GREEN = '#037f4c'
const post = async (action: string, body: any = {}) => {
  const r = await fetch(`/api/portal/self/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: r.ok, data: await r.json().catch(() => ({})) }
}

export default function PortalCatalogAdmin() {
  const [items, setItems] = useState<any[] | null>(null)
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => { const { data } = await post('staff-catalog-list'); setItems(data.items || []) }, [])
  useEffect(() => { load() }, [load])

  async function toggle(p: any) {
    setItems(list => (list || []).map(x => x.id === p.id ? { ...x, is_visible: !p.is_visible } : x))
    const { ok } = await post('staff-catalog-toggle', { id: p.id, visible: !p.is_visible })
    if (!ok) { setMsg('Could not save. Please try again.'); load() }
  }

  async function bulk(cat: string, visible: boolean) {
    const ids = (items || []).filter(p => p.category === cat).map(p => p.id)
    setItems(list => (list || []).map(x => x.category === cat ? { ...x, is_visible: visible } : x))
    const { ok } = await post('staff-catalog-toggle', { ids, visible })
    if (!ok) { setMsg('Could not save. Please try again.'); load() }
  }

  const shown = (items || []).filter(p => p.is_visible).length
  const cats = Array.from(new Set((items || []).map(p => p.category)))

  return (
    <div className="bg-white rounded-xl border border-[#ECEEF3] shadow-sm">
      <div className="px-4 py-3 border-b border-[#EEF0F4]">
        <p className="text-sm font-bold text-[#1A1D2E]">Portal product catalog</p>
        <p className="text-xs text-gray-500">From the beyondGREEN biotech Catalog 2026. Clients and quoted leads see these on their Products page with Request a quote; no prices are shown. {items ? `${shown} of ${items.length} shown.` : ''}</p>
      </div>
      {msg && <p className="px-4 py-2 text-xs text-gray-600 bg-[#F7FBF9] border-b border-[#EEF0F4]">{msg}</p>}
      {!items ? <p className="p-6 text-sm text-gray-400 text-center">Loading...</p> : cats.map(c => (
        <div key={c}>
          <div className="flex items-center gap-3 px-4 pt-3 pb-1"><p className="text-[11px] font-bold uppercase text-gray-400 flex-1">{c} · {items.filter(p => p.category === c && p.is_visible).length} of {items.filter(p => p.category === c).length} shown</p><button onClick={() => bulk(c, true)} className="text-[11px] font-semibold text-[#037f4c] hover:underline">Show all</button><button onClick={() => bulk(c, false)} className="text-[11px] font-semibold text-gray-400 hover:underline">Hide all</button></div>
          <div className="divide-y divide-[#F1F3F9]">
            {items.filter(p => p.category === c).map(p => (
              <div key={p.id} className="flex items-center gap-3 px-4 py-2">
                <div className="w-10 h-10 rounded-lg bg-[#F6F8F7] overflow-hidden shrink-0">{p.image_url && <img src={p.image_url} alt="" className="w-full h-full object-cover" />}</div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[#1A1D2E] truncate"><span style={{ color: GREEN }}>{p.sku}</span> · {p.name}</p>
                  <p className="text-[11px] text-gray-400 truncate">{[p.specs, p.pack].filter(Boolean).join(' · ')}</p>
                </div>
                <button onClick={() => toggle(p)} className={`text-xs font-semibold rounded-full px-3 py-1 border ${p.is_visible ? 'text-white border-transparent' : 'text-gray-500 bg-white border-[#E4E6EE]'}`} style={p.is_visible ? { background: GREEN } : {}}>{p.is_visible ? 'Shown in portal' : 'Hidden'}</button>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
