'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
// ERP admin for the portal catalog: refresh from byndgrn.com and choose what clients see.
import { useCallback, useEffect, useState } from 'react'

const GREEN = '#037f4c'
const post = async (action: string, body: any = {}) => {
  const r = await fetch(`/api/portal/self/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: r.ok, data: await r.json().catch(() => ({})) }
}

export default function PortalCatalogAdmin() {
  const [items, setItems] = useState<any[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => { const { data } = await post('staff-catalog-list'); setItems(data.items || []) }, [])
  useEffect(() => { load() }, [load])

  async function sync() {
    setBusy(true); setMsg('')
    const { ok, data } = await post('staff-catalog-sync')
    setMsg(ok ? `Refreshed ${data.count} products from byndgrn.com${data.removed ? `, ${data.removed} no longer on the site` : ''}.` : (data.error || 'Refresh failed.'))
    await load(); setBusy(false)
  }
  async function toggle(p: any) {
    setItems(list => (list || []).map(x => x.shopify_id === p.shopify_id ? { ...x, is_visible: !p.is_visible } : x))
    const { ok } = await post('staff-catalog-toggle', { shopify_id: p.shopify_id, visible: !p.is_visible })
    if (!ok) { setMsg('Could not save. Please try again.'); load() }
  }

  const live = (items || []).filter(p => !p.removed_from_site)
  const shown = live.filter(p => p.is_visible).length
  const last = (items || []).reduce((m, p) => p.synced_at > m ? p.synced_at : m, '')

  return (
    <div className="bg-white rounded-xl border border-[#ECEEF3] shadow-sm">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-[#EEF0F4]">
        <div className="flex-1 min-w-[220px]">
          <p className="text-sm font-bold text-[#1A1D2E]">Portal product catalog</p>
          <p className="text-xs text-gray-500">Pulled from byndgrn.com. Clients and quoted leads see these on their Products page with Request a quote; no prices are shown. {items ? `${shown} of ${live.length} shown.` : ''} {last ? `Last refresh ${new Date(last).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` : ''}</p>
        </div>
        <button disabled={busy} onClick={sync} className="text-sm font-semibold rounded-lg px-3 py-1.5 text-white disabled:opacity-50" style={{ background: GREEN }}>{busy ? 'Refreshing...' : 'Refresh from website'}</button>
      </div>
      {msg && <p className="px-4 py-2 text-xs text-gray-600 bg-[#F7FBF9] border-b border-[#EEF0F4]">{msg}</p>}
      {!items ? <p className="p-6 text-sm text-gray-400 text-center">Loading...</p> : items.length === 0 ? <p className="p-6 text-sm text-gray-500 text-center">No products yet. Click Refresh from website.</p> : (
        <div className="divide-y divide-[#F1F3F9]">
          {items.map(p => (
            <div key={p.shopify_id} className={`flex items-center gap-3 px-4 py-2 ${p.removed_from_site ? 'opacity-50' : ''}`}>
              <div className="w-11 h-11 rounded-lg bg-[#F6F8F7] overflow-hidden shrink-0">{p.image_url && <img src={p.image_url} alt="" className="w-full h-full object-cover" />}</div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[#1A1D2E] truncate">{p.title}</p>
                <p className="text-[11px] text-gray-400">{p.product_type || 'No type'}{p.removed_from_site ? ' · no longer on the website' : ''} · <a href={p.url} target="_blank" rel="noreferrer" className="hover:underline">view on site</a></p>
              </div>
              {!p.removed_from_site && (
                <button onClick={() => toggle(p)} className={`text-xs font-semibold rounded-full px-3 py-1 border ${p.is_visible ? 'text-white border-transparent' : 'text-gray-500 bg-white border-[#E4E6EE]'}`} style={p.is_visible ? { background: GREEN } : {}}>{p.is_visible ? 'Shown in portal' : 'Hidden'}</button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
