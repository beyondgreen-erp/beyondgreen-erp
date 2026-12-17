'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
// Documents for this account only: files beyondGREEN shared with this customer and files the customer uploaded.
import { useCallback, useEffect, useRef, useState } from 'react'
import PortalShell, { api, uploadFile, GREEN, INK, cardCls, Empty } from '@/components/portal/PortalShell'

const day = (d: string) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''

function List({ title, sub, rows, empty }: { title: string; sub: string; rows: any[]; empty: string }) {
  return (
    <div className={`${cardCls} p-4`}>
      <p className="text-xs font-bold uppercase text-gray-400">{title}</p>
      <p className="text-xs text-gray-500 mb-2">{sub}</p>
      {rows.length === 0 ? <p className="text-sm text-gray-400 py-4 text-center">{empty}</p> : (
        <div className="divide-y divide-[#F1F3F9]">
          {rows.map(d => (
            <div key={d.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold truncate" style={{ color: INK }}>{d.name}</p>
                <p className="text-xs text-gray-500">{[d.category, d.description, day(d.date)].filter(Boolean).join(' · ')}</p>
              </div>
              {d.url ? <div className="shrink-0 flex items-center gap-2">
                <a href={d.url} target="_blank" rel="noreferrer" className="text-sm font-semibold rounded-lg px-3 py-1.5 border border-[#E4E6EE] hover:bg-gray-50" style={{ color: GREEN }}>Open</a>
                <a href={d.download || d.url} download className="text-sm font-semibold rounded-lg px-3 py-1.5 text-white hover:opacity-95" style={{ background: GREEN }}>Download</a>
              </div> : <span className="text-xs text-gray-400">Unavailable</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function DocsBody() {
  const [data, setData] = useState<{ shared: any[]; mine: any[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const load = useCallback(() => api('documents').then(r => setData({ shared: r.data.shared || [], mine: r.data.mine || [] })), [])
  useEffect(() => { load() }, [load])

  async function upload(files: FileList | null) {
    if (!files || !files.length) return
    setBusy(true); setNote('')
    try {
      for (const f of Array.from(files)) {
        const up = await uploadFile('document', f)
        const r = await api('document-add', { path: up.path, name: up.name })
        if (!r.ok) { setNote(r.data?.error || 'Upload failed.'); return }
      }
      setNote('Uploaded. Our team has been notified.')
      await load()
    } catch (e: any) { setNote(e?.message || 'Upload failed.') } finally { setBusy(false); if (input.current) input.current.value = '' }
  }

  if (data === null) return <Empty>Loading…</Empty>
  return (
    <div className="space-y-4">
      <div className={`${cardCls} p-4 flex flex-wrap items-center gap-3`}>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold" style={{ color: INK }}>Share a document with us</p>
          <p className="text-xs text-gray-500">Resale certificate, W-9, artwork, specs or anything for your account. PDF, images, Office files or ZIP, up to 50 MB.</p>
        </div>
        <input ref={input} type="file" multiple className="hidden" onChange={e => upload(e.target.files)} />
        <button onClick={() => input.current?.click()} disabled={busy} className="shrink-0 text-sm font-semibold rounded-lg px-4 py-2 text-white disabled:opacity-50" style={{ background: GREEN }}>{busy ? 'Uploading…' : 'Upload files'}</button>
        {note && <p className="w-full text-xs font-medium" style={{ color: note.startsWith('Uploaded') ? GREEN : '#b45309' }}>{note}</p>}
      </div>
      <List title="From beyondGREEN" sub="Documents our team shared with your account." rows={data.shared} empty="Nothing shared yet. Need a document? Message us and we will post it here." />
      <List title="Uploaded by you" sub="Files you shared with us, including onboarding documents, project files and purchase orders." rows={data.mine} empty="You have not uploaded any files yet." />
    </div>
  )
}

export default function DocumentsPage() {
  return <PortalShell title="Documents" subtitle="Files shared between your team and beyondGREEN."><DocsBody /></PortalShell>
}
