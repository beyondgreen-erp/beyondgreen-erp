'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ERP side of the investor showcase: pick the new customers whose logos investors see, and approve
 * news articles before they appear. The shipping map is automatic.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

const G = '#037f4c'
const card = 'bg-white rounded-2xl border border-[#ECEEF3] shadow-sm'
const inp = 'h-10 border border-[#E4E6EE] rounded-lg px-3 text-sm w-full bg-white'
const day = (d?: string | null) => d ? new Date(d.length === 10 ? d + 'T12:00:00Z' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'
const usd = (v: number) => '$' + Math.round(v).toLocaleString('en-US')
const get = async (a: string) => { const r = await fetch(`/api/dr-admin/${a}`, { cache: 'no-store' }); return { ok: r.ok, ...(await r.json().catch(() => ({}))) } }
const post = async (a: string, body: any) => { const r = await fetch(`/api/dr-admin/${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { ok: r.ok, ...(await r.json().catch(() => ({}))) } }

function Img({ src, name }: { src?: string | null; name: string }) {
  const [bad, setBad] = useState(!src)
  // eslint-disable-next-line @next/next/no-img-element
  return bad ? <div className="w-10 h-10 rounded-lg bg-[#E7F3EC] text-[#037f4c] font-bold flex items-center justify-center text-[13px]">{name.slice(0, 2).toUpperCase()}</div> : <img src={src as string} alt="" className="w-10 h-10 rounded-lg object-contain border border-[#EEF1EF] p-1" onError={() => setBad(true)} />
}

export default function ShowcaseAdmin({ flash }: { flash: (m: string) => void }) {
  const [d, setD] = useState<any>(null)
  const [edit, setEdit] = useState<any>(null)
  const [addNews, setAddNews] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const flashRef = useRef(flash); flashRef.current = flash
  const load = useCallback(async () => { const r = await get('showcase-overview'); if (r.ok) setD(r); else flashRef.current(r.error || 'Could not load') }, [])
  useEffect(() => { load() }, [load])
  if (!d) return <p className="text-sm text-gray-500">Loading the showcase…</p>

  async function save(x: any) { const r = await post('featured-save', x); if (r.ok) { setEdit(null); flash('Saved.'); load() } else flash(r.error) }
  async function removeF(x: any) { const r = await post('featured-remove', { id: x.id }); if (r.ok) { flash('Removed.'); load() } else flash(r.error) }
  async function refresh() { setBusy(true); const r = await post('news-refresh', {}); setBusy(false); if (r.ok) { flash(`${r.found} article${r.found === 1 ? '' : 's'} found, ${r.added} new to review.`); load() } else flash(r.error) }
  async function setNews(x: any, status: string) { const r = await post('news-set', { id: x.id, status }); if (r.ok) load(); else flash(r.error) }
  async function saveNews(e: React.FormEvent) { e.preventDefault(); const r = await post('news-add', addNews); if (r.ok) { setAddNews(null); flash('Article added and shown.'); load() } else flash(r.error) }

  const pending = d.news.filter((n: any) => n.status === 'pending'), shown = d.news.filter((n: any) => n.status === 'shown')

  return (
    <div className="space-y-6 mt-6">
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-[#EEF0F4]">
          <div><p className="font-semibold text-[16px]">New customers shown to investors</p><p className="text-[12.5px] text-gray-500">Logos come from each customer&apos;s website. Only the customers you add here are shown.</p></div>
          <button onClick={() => setEdit({ is_shown: true })} className="h-9 px-3 rounded-lg border border-[#E4E6EE] text-[13px]"><i className="ti ti-plus mr-1" />Add by hand</button>
        </div>
        <div className="px-5 py-4">
          {d.featured.length === 0 ? <p className="text-[13px] text-gray-500">None yet. Add from the suggestions below.</p> : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">{d.featured.map((f: any) => (
              <div key={f.id} className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${f.is_shown ? 'border-[#E4E6EE]' : 'border-dashed border-gray-300 opacity-60'}`}>
                <Img src={f.logo} name={f.name} />
                <div className="min-w-0 flex-1"><p className="font-semibold text-[13.5px] truncate">{f.name}</p><p className="text-[12px] text-gray-500 truncate">{f.blurb || f.domain || '—'}{f.since ? ' · since ' + day(f.since) : ''}</p></div>
                <button onClick={() => setEdit({ ...f })} className="text-gray-500 hover:text-gray-800 px-1"><i className="ti ti-pencil" /></button>
                <button onClick={() => removeF(f)} className="text-gray-400 hover:text-red-600 px-1"><i className="ti ti-trash" /></button>
              </div>
            ))}</div>
          )}
          {d.suggestions.length > 0 && (
            <>
              <p className="font-semibold text-[13.5px] mt-5 mb-2">Suggestions: newest customers in the ERP, biggest first</p>
              <div className="overflow-x-auto"><table className="w-full text-[13px]">
                <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500 text-left"><th className="px-2 py-1.5" /><th className="px-2 py-1.5">Customer</th><th className="px-2 py-1.5">Website</th><th className="px-2 py-1.5">First order</th><th className="px-2 py-1.5 text-right">Orders so far</th><th /></tr></thead>
                <tbody>{d.suggestions.map((x: any) => (
                  <tr key={x.customer_id} className="border-t border-[#F0F2F6]">
                    <td className="px-2 py-1.5"><Img src={x.logo} name={x.name} /></td><td className="px-2 py-1.5 font-medium">{x.name}</td><td className="px-2 py-1.5 text-gray-500">{x.domain || '—'}</td><td className="px-2 py-1.5">{day(x.since)}</td><td className="px-2 py-1.5 text-right tabular-nums">{usd(x.value)}</td>
                    <td className="px-2 py-1.5 text-right"><button onClick={() => setEdit({ customer_id: x.customer_id, name: x.name, domain: x.domain, since: x.since, is_shown: true })} className="h-8 px-3 rounded-lg text-white text-[12.5px] font-semibold" style={{ background: G }}>Feature</button></td>
                  </tr>
                ))}</tbody>
              </table></div>
            </>
          )}
        </div>
      </section>

      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-[#EEF0F4]">
          <div><p className="font-semibold text-[16px]">News about beyondGREEN</p><p className="text-[12.5px] text-gray-500">Found articles wait here for approval. Nothing is shown to investors until you press Show.</p></div>
          <div className="flex gap-2">
            <button onClick={refresh} disabled={busy} className="h-9 px-3 rounded-lg text-white text-[13px] font-semibold disabled:opacity-50" style={{ background: G }}><i className="ti ti-refresh mr-1" />{busy ? 'Searching…' : 'Find new articles'}</button>
            <button onClick={() => setAddNews({ url: '', title: '', source: '', date: '' })} className="h-9 px-3 rounded-lg border border-[#E4E6EE] text-[13px]"><i className="ti ti-plus mr-1" />Add a link</button>
          </div>
        </div>
        <div className="divide-y divide-[#F0F2F6]">
          {[...pending, ...shown].length === 0 && <p className="px-5 py-4 text-[13px] text-gray-500">No articles yet. Press Find new articles, or add a link (an award, a press mention, a podcast).</p>}
          {[...pending, ...shown].map((n: any) => (
            <div key={n.id} className="px-5 py-3 flex flex-wrap items-center gap-3 text-[13px]">
              <span className={`text-[11px] px-2 py-0.5 rounded-full ${n.status === 'shown' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>{n.status === 'shown' ? 'Shown' : 'To review'}</span>
              <a href={n.url} target="_blank" rel="noreferrer" className="flex-1 min-w-[220px] hover:underline"><b>{n.title}</b> <span className="text-gray-500">{[n.source, day(n.published_at)].filter(Boolean).join(' · ')}</span></a>
              {n.status !== 'shown' && <button onClick={() => setNews(n, 'shown')} className="h-8 px-3 rounded-lg text-white text-[12.5px] font-semibold" style={{ background: G }}>Show</button>}
              <button onClick={() => setNews(n, 'hidden')} className="h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px]">{n.status === 'shown' ? 'Hide' : 'Not relevant'}</button>
            </div>
          ))}
        </div>
      </section>

      {edit && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={() => setEdit(null)}>
          <form onMouseDown={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); save(edit) }} className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 space-y-3 text-[13px]">
            <p className="font-semibold text-[16px]">{edit.id ? 'Edit featured customer' : 'Feature a customer'}</p>
            <label className="block">Name shown<input className={inp + ' mt-1'} value={edit.name || ''} onChange={e => setEdit({ ...edit, name: e.target.value })} required /></label>
            <label className="block">Website (for the logo)<input className={inp + ' mt-1'} value={edit.domain || ''} onChange={e => setEdit({ ...edit, domain: e.target.value })} placeholder="choicejuicery.com" /></label>
            <label className="block">Logo link (optional, overrides the website logo)<input className={inp + ' mt-1'} value={edit.logo_url || ''} onChange={e => setEdit({ ...edit, logo_url: e.target.value })} placeholder="https://..." /></label>
            <label className="block">One line about them (optional)<input className={inp + ' mt-1'} value={edit.blurb || ''} onChange={e => setEdit({ ...edit, blurb: e.target.value })} placeholder="Custom printed compostable cold cups" /></label>
            <label className="block">Customer since<input type="date" className={inp + ' mt-1'} value={edit.since || ''} onChange={e => setEdit({ ...edit, since: e.target.value })} /></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={edit.is_shown !== false} onChange={e => setEdit({ ...edit, is_shown: e.target.checked })} />Show to investors</label>
            <div className="flex gap-2"><button className="h-10 px-5 rounded-lg text-white font-semibold" style={{ background: G }}>Save</button><button type="button" onClick={() => setEdit(null)} className="h-10 px-4 rounded-lg border border-[#E4E6EE]">Cancel</button></div>
          </form>
        </div>
      )}
      {addNews && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={() => setAddNews(null)}>
          <form onMouseDown={e => e.stopPropagation()} onSubmit={saveNews} className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 space-y-3 text-[13px]">
            <p className="font-semibold text-[16px]">Add an article or mention</p>
            <label className="block">Link<input className={inp + ' mt-1'} value={addNews.url} onChange={e => setAddNews({ ...addNews, url: e.target.value })} placeholder="https://..." required /></label>
            <label className="block">Title<input className={inp + ' mt-1'} value={addNews.title} onChange={e => setAddNews({ ...addNews, title: e.target.value })} required /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">Source<input className={inp + ' mt-1'} value={addNews.source} onChange={e => setAddNews({ ...addNews, source: e.target.value })} placeholder="Business Elite Awards" /></label>
              <label className="block">Date<input type="date" className={inp + ' mt-1'} value={addNews.date} onChange={e => setAddNews({ ...addNews, date: e.target.value })} /></label>
            </div>
            <div className="flex gap-2"><button className="h-10 px-5 rounded-lg text-white font-semibold" style={{ background: G }}>Add and show</button><button type="button" onClick={() => setAddNews(null)} className="h-10 px-4 rounded-lg border border-[#E4E6EE]">Cancel</button></div>
          </form>
        </div>
      )}
    </div>
  )
}
