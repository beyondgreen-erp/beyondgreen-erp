'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
import { useCallback, useEffect, useMemo, useState } from 'react'
import PortalShell, { api, GREEN, INK, cardCls, inputCls, labelCls, btnCls, btnGhostCls, fmtDate, money, qty, Pill, Empty } from '@/components/portal/PortalShell'

type Line = { uid: string; source: 'own' | 'catalog' | 'other'; key?: string; id?: number; sku?: string | null; name: string; quantity: number }
type ShipTo = { name: string; company: string; email: string; phone: string; line1: string; line2: string; city: string; state: string; zip: string; country: string }

function trackUrl(carrier: string | null, num: string | null): string | null {
  if (!num) return null
  const c = (carrier || '').toLowerCase()
  if (c.includes('ups') || /^1Z/i.test(num)) return `https://www.ups.com/track?tracknum=${encodeURIComponent(num)}`
  if (c.includes('fedex')) return `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(num)}`
  if (c.includes('usps')) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(num)}`
  return null
}

// Best guess at splitting a saved one-block address into the form fields. The client can edit it.
// Handles "Street, Suite, City, ST 12345", "Street, City, ST, 12345" and one-per-line addresses.
function splitAddress(a: string | null): Partial<ShipTo> {
  const flat = String(a || '').split('\n').map(s => s.trim()).filter(Boolean).join(', ').replace(/,?\s*(USA|US|United States)\s*$/i, '')
  if (!flat) return {}
  const m = /^(.*),\s*([^,]+?),\s*([A-Za-z]{2})[,\s]+(\d{5}(?:-\d{4})?)$/.exec(flat)
  if (!m) return { line1: flat }
  const street = m[1].split(',').map(s => s.trim()).filter(Boolean)
  return { line1: street[0] || '', line2: street.slice(1).join(', '), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] }
}

function SamplesBody() {
  const [data, setData] = useState<any>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [pick, setPick] = useState('')
  const [other, setOther] = useState('')
  const [to, setTo] = useState<ShipTo>({ name: '', company: '', email: '', phone: '', line1: '', line2: '', city: '', state: '', zip: '', country: 'USA' })
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [toast, setToast] = useState('')
  const [form, setForm] = useState(false)

  const load = useCallback(async () => { const { data: d } = await api('samples'); setData(d) }, [])
  useEffect(() => { load() }, [load])

  function fillMyAddress() {
    if (!data) return
    setTo(t => ({ ...t, name: data.contact?.name || '', company: data.contact?.company || '', email: data.contact?.email || '', phone: data.contact?.phone || '', ...splitAddress(data.ship_to) }))
  }

  const options = useMemo(() => {
    if (!data) return []
    const own = (data.own || []).map((i: any) => ({ value: `own|${i.key}`, label: `${i.sku ? i.sku + ' · ' : ''}${i.name || ''}`, group: 'Your products' }))
    const cat = (data.catalog || []).map((c: any) => ({ value: `catalog|${c.id}`, label: `${c.sku ? c.sku + ' · ' : ''}${c.name}`, group: c.category || 'Catalog' }))
    return [...own, ...cat]
  }, [data])
  const groups = useMemo(() => Array.from(new Set(options.map((o: any) => o.group))), [options])

  function add() {
    if (pick) {
      const [src, ref] = pick.split('|')
      if (lines.some(l => `${l.source}|${l.source === 'own' ? l.key : l.id}` === pick)) { setPick(''); return }
      if (src === 'own') { const i = (data.own || []).find((x: any) => x.key === ref); if (i) setLines(ls => [...ls, { uid: pick, source: 'own', key: i.key, sku: i.sku, name: i.name || i.sku, quantity: 1 }]) }
      else { const c = (data.catalog || []).find((x: any) => String(x.id) === ref); if (c) setLines(ls => [...ls, { uid: pick, source: 'catalog', id: c.id, sku: c.sku, name: c.name, quantity: 1 }]) }
      setPick('')
    } else if (other.trim()) {
      setLines(ls => [...ls, { uid: 'o' + Date.now(), source: 'other', name: other.trim(), quantity: 1 }]); setOther('')
    }
  }

  async function submit() {
    setErr('')
    if (!lines.length) { setErr('Add at least one product.'); return }
    if (!to.name || !to.line1 || !to.city || !to.state || !to.zip) { setErr('Please fill in the recipient name and full mailing address.'); return }
    setBusy(true)
    const { ok, data: d } = await api('sample-request', {
      lines: lines.map(l => ({ source: l.source, key: l.key, id: l.id, description: l.source === 'other' ? l.name : undefined, quantity: l.quantity })),
      ship_to: to, notes,
    })
    setBusy(false)
    if (!ok) { setErr(d.error || 'Could not send the request. Please try again.'); return }
    setLines([]); setNotes(''); setForm(false); setToast('Sample request received. We will email you tracking once it ships.')
    load()
  }

  if (!data) return <Empty>Loading…</Empty>
  const set = (k: keyof ShipTo) => (e: any) => setTo(t => ({ ...t, [k]: e.target.value }))

  return (
    <div className="space-y-4">
      {toast && <div className="rounded-xl bg-[#E4F7EE] border border-[#BFE6D0] text-[#0F5132] px-4 py-3 text-sm">{toast}</div>}

      {!form ? (
        <div className="rounded-xl border-2 border-[#037f4c] bg-[#E9F5EE] px-4 py-3 flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-bold text-sm" style={{ color: INK }}>Need samples sent out?</p>
            <p className="text-xs text-gray-600">Pick the products and quantities, add the mailing address, and our team will ship them. {data.shipping_note}</p>
            {data.cap != null && data.cap > 0 && data.used != null && <p className="text-xs font-semibold mt-1" style={{ color: GREEN }}>Shipping covered this month: {money(data.remaining)} left of {money(data.cap)}</p>}
          </div>
          <button onClick={() => { setForm(true); setToast(''); if (!to.line1) fillMyAddress() }} className={btnCls} style={{ background: GREEN }} disabled={!data.approved}>+ Request samples</button>
        </div>
      ) : (
        <div className={`${cardCls} p-4 space-y-4`}>
          <div>
            <p className="font-bold text-sm" style={{ color: INK }}>1. Products</p>
            <div className="flex flex-wrap gap-2 mt-2">
              <select value={pick} onChange={e => setPick(e.target.value)} className={`${inputCls} flex-1 min-w-[220px]`}>
                <option value="">Pick a product…</option>
                {groups.map(g => <optgroup key={g} label={g}>{options.filter((o: any) => o.group === g).map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>)}
              </select>
              <input value={other} onChange={e => setOther(e.target.value)} placeholder="Or type another product" className={`${inputCls} flex-1 min-w-[180px]`} />
              <button onClick={add} className={btnGhostCls}>Add</button>
            </div>
            {lines.length > 0 && (
              <div className="mt-3 divide-y divide-[#F1F3F9] border border-[#EEF0F4] rounded-xl">
                {lines.map(l => (
                  <div key={l.uid} className="flex items-center gap-3 px-3 py-2">
                    <span className="flex-1 min-w-0 text-sm truncate" title={`${l.sku ? l.sku + ' ' : ''}${l.name}`}>{l.sku ? <b>{l.sku} </b> : null}{l.name}</span>
                    <label className="text-xs text-gray-500">Qty</label>
                    <input type="number" min={1} max={500} value={l.quantity} onChange={e => setLines(ls => ls.map(x => x.uid === l.uid ? { ...x, quantity: Math.max(1, Math.min(500, Number(e.target.value) || 1)) } : x))} className={`${inputCls} py-1.5`} style={{ width: 84, flex: 'none' }} />
                    <button onClick={() => setLines(ls => ls.filter(x => x.uid !== l.uid))} className="text-gray-400 hover:text-red-500 text-lg leading-none" aria-label="Remove">×</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center gap-3"><p className="font-bold text-sm flex-1" style={{ color: INK }}>2. Mailing address</p><button onClick={fillMyAddress} className="text-xs font-semibold hover:underline" style={{ color: GREEN }}>Use my company address</button></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
              <div><label className={labelCls}>Recipient name *</label><input value={to.name} onChange={set('name')} className={inputCls} /></div>
              <div><label className={labelCls}>Company</label><input value={to.company} onChange={set('company')} className={inputCls} /></div>
              <div className="sm:col-span-2"><label className={labelCls}>Street address *</label><input value={to.line1} onChange={set('line1')} className={inputCls} /></div>
              <div className="sm:col-span-2"><label className={labelCls}>Suite, unit, floor</label><input value={to.line2} onChange={set('line2')} className={inputCls} /></div>
              <div><label className={labelCls}>City *</label><input value={to.city} onChange={set('city')} className={inputCls} /></div>
              <div className="grid grid-cols-2 gap-3"><div><label className={labelCls}>State *</label><input value={to.state} onChange={set('state')} className={inputCls} /></div><div><label className={labelCls}>ZIP *</label><input value={to.zip} onChange={set('zip')} className={inputCls} /></div></div>
              <div><label className={labelCls}>Recipient email</label><input value={to.email} onChange={set('email')} className={inputCls} /></div>
              <div><label className={labelCls}>Recipient phone</label><input value={to.phone} onChange={set('phone')} className={inputCls} /></div>
            </div>
          </div>

          <div><label className={labelCls}>Notes for our team</label><textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} className={inputCls} placeholder="Anything we should know, like a date you need them by" /></div>
          <p className="text-xs text-gray-500">{data.shipping_note}</p>
          {err && <p className="text-sm text-red-600">{err}</p>}
          <div className="flex gap-2 justify-end">
            <button onClick={() => setForm(false)} className={btnGhostCls}>Cancel</button>
            <button onClick={submit} disabled={busy} className={btnCls} style={{ background: GREEN }}>{busy ? 'Sending…' : 'Send sample request'}</button>
          </div>
        </div>
      )}

      <p className="text-xs font-bold text-gray-500 uppercase pt-1">Your sample requests</p>
      {(data.requests || []).length ? (
        <div className="space-y-2">{data.requests.map((r: any) => {
          const u = trackUrl(r.carrier, r.tracking)
          return (
            <div key={r.id} className={`${cardCls} px-4 py-3`}>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-sm" style={{ color: INK }}>Requested {fmtDate(r.date)}</p>
                  <p className="text-xs text-gray-500">{r.shipped_on ? `Shipped ${fmtDate(r.shipped_on)}` : ''}{r.delivered_on ? ` · delivered ${fmtDate(r.delivered_on)}` : r.eta && r.shipped_on ? ` · expected ${fmtDate(r.eta)}` : ''}{r.tracking ? <> · {r.carrier || 'Tracking'} {u ? <a href={u} target="_blank" rel="noreferrer" className="font-semibold hover:underline" style={{ color: GREEN }}>{r.tracking}</a> : r.tracking}</> : null}</p>
                </div>
                <Pill tone={r.stage?.tone}>{r.stage?.label}</Pill>
              </div>
              <p className="text-xs text-gray-600 mt-2">{(r.lines || []).length ? r.lines.map((l: any) => `${qty(l.quantity)} ${l.sku || l.name}`).join(' · ') : r.product}</p>
              {r.ship_to && <p className="text-[11px] text-gray-400 mt-1 whitespace-pre-line">{String(r.ship_to).split('\n').slice(0, 2).join(', ')}</p>}
            </div>
          )
        })}</div>
      ) : <Empty>Sample requests you send show here with their status and tracking.</Empty>}
    </div>
  )
}

export default function SamplesPage() {
  return <PortalShell title="Samples" subtitle="Request product samples and track them to the door."><SamplesBody /></PortalShell>
}
