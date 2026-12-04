'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Data Room manager (ERP). Upload financials, decide who sees what, and see every login, view
 * and download. Private: only people on dr_admins, on a 2-step-verified ERP session.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'
import FacilityAdmin from '@/components/dataroom/FacilityAdmin'
import ReportsAdmin from '@/components/dataroom/ReportsAdmin'
import ShowcaseAdmin from '@/components/dataroom/ShowcaseAdmin'

const G = '#037f4c'
const card = 'bg-white rounded-2xl border border-[#ECEEF3] shadow-sm'
const inp = 'h-10 border border-[#E4E6EE] rounded-lg px-3 text-sm w-full bg-white'
const th = 'px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500 whitespace-nowrap text-left'
const td = 'px-3 py-2.5 text-[13px] border-t border-[#F0F2F6] align-top'
const KINDS = ['Investor', 'Lender', 'Advisor', 'Board', 'Other']
const VIEWER_URL = 'https://portal.byndgrn.com/dataroom'

const get = async (a: string, qs = '') => { const r = await fetch(`/api/dr-admin/${a}${qs}`, { cache: 'no-store' }); return { ok: r.ok, status: r.status, ...(await r.json().catch(() => ({}))) } }
const post = async (a: string, body: any) => { const r = await fetch(`/api/dr-admin/${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { ok: r.ok, status: r.status, ...(await r.json().catch(() => ({}))) } }
const when = (d?: string | null) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
const size = (n?: number | null) => !n ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'
const EVENT_LABEL: Record<string, string> = {
  view: 'Viewed', download: 'Downloaded', denied: 'Blocked', login: 'Signed in', logout: 'Signed out', code_sent: 'Email code sent',
  email_code_ok: 'Email code accepted', start_refused: 'Refused (not invited / off)', failed_email_code: 'Wrong email code',
  failed_authenticator: 'Wrong authenticator code', locked: 'Locked out', nda_accepted: 'Accepted NDA', room_opened: 'Opened room',
}
const evLabel = (e: string) => EVENT_LABEL[e] || e.replace(/^admin_/, 'Staff: ').replace(/_/g, ' ')
const evTone = (e: string) => e === 'download' ? 'bg-blue-50 text-blue-700' : e === 'view' ? 'bg-emerald-50 text-emerald-700' : /fail|lock|denied|refused/.test(e) ? 'bg-red-50 text-red-700' : e.startsWith('admin_') ? 'bg-gray-100 text-gray-600' : 'bg-violet-50 text-violet-700'

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={onClose}>
      <div className={`bg-white rounded-2xl shadow-xl w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} max-h-[90vh] overflow-y-auto`} onMouseDown={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#EEF0F4]"><h3 className="font-semibold text-[16px]">{title}</h3><button onClick={onClose} className="text-gray-400 hover:text-gray-700"><i className="ti ti-x text-[20px]" /></button></div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

export default function DataRoomAdmin() {
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')
  const [tab, setTab] = useState<'docs' | 'people' | 'credit' | 'reports' | 'activity' | 'settings'>(() => {
    if (typeof window === 'undefined') return 'docs'
    const t = new URLSearchParams(window.location.search).get('tab')
    return (['docs', 'people', 'credit', 'reports', 'activity', 'settings'].includes(t || '') ? t : 'docs') as any
  })
  const [toast, setToast] = useState('')
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3500) }

  const load = useCallback(async () => {
    const r = await get('overview')
    if (!r.ok) { setErr(r.error || 'Could not load.'); return }
    setErr(''); setD(r)
    if (r.scope !== 'full') setTab(t => (t === 'credit' || t === 'reports' ? t : 'credit'))
  }, [])
  useEffect(() => { load() }, [load])

  // Shareable staff preview link: /finance/data-room?preview=<viewer id>[&report=<report id>]
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const v = q.get('preview'), rep = q.get('report')
    if (!v) return
    post('preview', { id: v }).then(r => {
      if (r.ok) window.location.replace('/dataroom' + (rep ? '?report=' + encodeURIComponent(rep) : ''))
      else setErr(r.error || 'Could not open the preview.')
    })
  }, [])

  if (err) return <div className="p-10"><div className={`${card} p-8 max-w-lg`}><i className="ti ti-lock text-[28px] text-gray-400" /><h1 className="text-lg font-semibold mt-2">Data Room</h1><p className="text-sm text-gray-600 mt-1">{err}</p></div></div>
  if (!d) return <div className="p-10 text-sm text-gray-500">Loading the data room…</div>

  const active = d.viewers.filter((v: any) => v.is_active)
  const limited = d.scope && d.scope !== 'full'
  const TABS = ([['docs', 'Documents', 'ti-files'], ['people', 'People & access', 'ti-users'], ['credit', 'Credit lines', 'ti-building-bank'], ['reports', 'Investor reports', 'ti-report-money'], ['activity', 'Activity log', 'ti-history'], ['settings', 'NDA & settings', 'ti-settings']] as const).filter(([k]) => !limited || k === 'credit' || k === 'reports')
  return (
    <div className="px-6 py-6 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-[22px] font-bold flex items-center gap-2"><i className="ti ti-shield-lock" style={{ color: G }} />Data Room</h1>
          <p className="text-[13px] text-gray-500">Investors and lenders sign in at <a href={VIEWER_URL} target="_blank" rel="noreferrer" className="underline">{VIEWER_URL.replace('https://', '')}</a> {d.settings.require_authenticator ? ' with an emailed code plus an authenticator app, every time.' : ' with a one-time code emailed to them, every time.'}</p>
        </div>
        {!limited && <div className="grid grid-cols-4 gap-2 text-center">
          {[['Documents', d.files.length], ['People with access', active.length], ['Views', d.files.reduce((t: number, f: any) => t + f.stats.views, 0)], ['Downloads', d.files.reduce((t: number, f: any) => t + f.stats.downloads, 0)]].map(([l, n]) => (
            <div key={l as string} className={`${card} px-4 py-2`}><p className="text-[18px] font-bold">{n as number}</p><p className="text-[11px] text-gray-500">{l}</p></div>
          ))}
        </div>}
      </div>
      <div className="flex gap-1 mb-4 border-b border-[#E4E6EE]">
        {TABS.map(([k, l, i]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-4 py-2.5 text-[14px] -mb-px border-b-2 ${tab === k ? 'border-[#037f4c] text-[#037f4c] font-semibold' : 'border-transparent text-gray-500 hover:text-gray-800'}`}><i className={`ti ${i} mr-1`} />{l}</button>
        ))}
      </div>
      {tab === 'docs' && !limited && <Docs d={d} reload={load} flash={flash} />}
      {tab === 'people' && !limited && <People d={d} reload={load} flash={flash} />}
      {tab === 'credit' && <FacilityAdmin viewers={d.viewers} flash={flash} reloadAll={load} />}
      {tab === 'reports' && <><ReportsAdmin viewers={d.viewers} flash={flash} reloadAll={load} /><ShowcaseAdmin flash={flash} /></>}
      {tab === 'activity' && !limited && <Activity d={d} />}
      {tab === 'settings' && !limited && <Settings d={d} reload={load} flash={flash} />}
      {toast && <div className="fixed bottom-6 right-6 z-50 bg-[#1A1D2E] text-white text-[13px] px-4 py-3 rounded-xl shadow-lg">{toast}</div>}
    </div>
  )
}

/* ───────────── documents ───────────── */
function Docs({ d, reload, flash }: { d: any; reload: () => void; flash: (m: string) => void }) {
  const [folder, setFolder] = useState<string>('all')
  const [busy, setBusy] = useState('')
  const [editFolder, setEditFolder] = useState<any>(null)
  const [editFile, setEditFile] = useState<any>(null)
  const [fileLog, setFileLog] = useState<any>(null)
  const [dl, setDl] = useState(false)
  const pick = useRef<HTMLInputElement>(null)
  const byParent = useMemo(() => { const m: Record<string, any[]> = {}; for (const f of d.folders) (m[f.parent_id || 'root'] ||= []).push(f); return m }, [d.folders])
  const path = (id: string | null) => { const out: string[] = []; let f = d.folders.find((x: any) => x.id === id); while (f) { out.unshift(f.name); f = d.folders.find((x: any) => x.id === f.parent_id) } return out.join(' / ') }
  const files = folder === 'all' ? d.files : folder === 'none' ? d.files.filter((f: any) => !f.folder_id) : d.files.filter((f: any) => f.folder_id === folder)

  async function upload(list: FileList | null) {
    if (!list || !list.length) return
    const sb = createSupabaseBrowserClient()
    let n = 0
    for (const file of Array.from(list)) {
      setBusy(`Uploading ${file.name}…`)
      const u = await post('upload-url', { name: file.name })
      if (!u.ok) { flash(u.error || 'Upload failed'); continue }
      const { error } = await sb.storage.from('dataroom').uploadToSignedUrl(u.path, u.token, file, { contentType: file.type || 'application/octet-stream' })
      if (error) { flash(`${file.name}: ${error.message}`); continue }
      const r = await post('file-register', { path: u.path, name: file.name, size: file.size, mime: file.type, folder_id: folder === 'all' || folder === 'none' ? null : folder, allow_download: dl, watermark: true })
      if (r.ok) n++; else flash(r.error || 'Could not save ' + file.name)
    }
    setBusy(''); if (pick.current) pick.current.value = ''
    flash(`${n} file${n === 1 ? '' : 's'} added${dl ? ' (download allowed)' : ' (view only)'}.`); reload()
  }
  async function patch(id: string, p: any, m?: string) { const r = await post('file-update', { id, ...p }); if (r.ok) { if (m) flash(m); reload() } else flash(r.error) }
  async function previewSample() { const r = await post('preview', { sample: true }); if (r.ok) { flash('Opening the investor view in a new tab (staff preview, logged).'); window.open('/dataroom', '_blank') } else flash(r.error || 'Could not start the preview') }

  const tree = (parent: string, depth: number): React.ReactNode => (byParent[parent] || []).map((f: any) => (
    <div key={f.id}>
      <div className={`group flex items-center rounded-lg ${folder === f.id ? 'bg-[#E7F3EC]' : 'hover:bg-gray-50'}`}>
        <button onClick={() => setFolder(f.id)} className={`flex-1 text-left py-2 text-[13.5px] flex items-center gap-2 ${folder === f.id ? 'font-semibold text-[#037f4c]' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}><i className="ti ti-folder" />{f.name}<span className="text-[11px] text-gray-400">{d.files.filter((x: any) => x.folder_id === f.id).length}</span></button>
        <button onClick={() => setEditFolder(f)} className="opacity-0 group-hover:opacity-100 px-2 text-gray-400 hover:text-gray-700"><i className="ti ti-pencil" /></button>
      </div>
      {tree(f.id, depth + 1)}
    </div>
  ))

  return (
    <div className="grid lg:grid-cols-[260px_1fr] gap-5 items-start">
      <aside className={`${card} p-2`}>
        <button onClick={() => setFolder('all')} className={`w-full text-left rounded-lg px-2.5 py-2 text-[13.5px] ${folder === 'all' ? 'bg-[#E7F3EC] font-semibold text-[#037f4c]' : 'hover:bg-gray-50'}`}><i className="ti ti-files mr-2" />All documents</button>
        {tree('root', 0)}
        {d.files.some((f: any) => !f.folder_id) && <button onClick={() => setFolder('none')} className={`w-full text-left rounded-lg px-2.5 py-2 text-[13.5px] ${folder === 'none' ? 'bg-[#E7F3EC] font-semibold' : 'hover:bg-gray-50 text-gray-500'}`}><i className="ti ti-folder-off mr-2" />Not in a folder</button>}
        <button onClick={() => setEditFolder({ parent_id: folder !== 'all' && folder !== 'none' ? folder : null })} className="w-full mt-2 text-left rounded-lg px-2.5 py-2 text-[13px] font-semibold" style={{ color: G }}><i className="ti ti-folder-plus mr-2" />New folder</button>
      </aside>
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#EEF0F4]">
          <p className="font-semibold text-[14px]">{folder === 'all' ? 'All documents' : folder === 'none' ? 'Not in a folder' : path(folder)}</p>
          <div className="flex items-center gap-3">
            <label className="text-[12.5px] text-gray-600 flex items-center gap-1.5"><input type="checkbox" checked={dl} onChange={e => setDl(e.target.checked)} />Allow download for new uploads</label>
            <input ref={pick} type="file" multiple className="hidden" onChange={e => upload(e.target.files)} />
            <button onClick={previewSample} title="Open the room exactly as an invited investor sees it, without creating or inviting anyone" className="h-9 px-4 rounded-lg border border-[#D7DED9] bg-white text-[13px] font-semibold text-[#037f4c]"><i className="ti ti-eye mr-1" />Preview as investor</button>
            <button disabled={!!busy} onClick={() => pick.current?.click()} className="h-9 px-4 rounded-lg text-white text-[13px] font-semibold disabled:opacity-50" style={{ background: G }}><i className="ti ti-upload mr-1" />{busy || 'Upload files'}</button>
          </div>
        </div>
        {files.length === 0 ? <p className="p-10 text-center text-sm text-gray-500">No documents here yet. Upload PDFs for view-only files with a watermark; Excel and Word files can only be downloaded.</p> : (
          <div className="overflow-x-auto"><table className="w-full min-w-[860px]">
            <thead><tr><th className={th}>Document</th><th className={th}>Access</th><th className={th}>Watermark</th><th className={th}>Views</th><th className={th}>Downloads</th><th className={th}>Last opened</th><th className={th}></th></tr></thead>
            <tbody>{files.map((f: any) => {
              const pdf = /pdf/i.test(f.mime || f.name)
              return (
                <tr key={f.id}>
                  <td className={td}><p className="font-semibold">{f.name}</p><p className="text-[11.5px] text-gray-500">{[folder === 'all' ? path(f.folder_id) : null, size(f.size_bytes), 'Added ' + when(f.created_at)].filter(Boolean).join(' · ')}</p>{!pdf && !f.allow_download && !/^image\//.test(f.mime || '') && <p className="text-[11.5px] text-amber-700">Not viewable in the browser. Allow download or upload a PDF.</p>}</td>
                  <td className={td}><select value={f.allow_download ? 'dl' : 'view'} onChange={e => patch(f.id, { allow_download: e.target.value === 'dl' }, 'Saved')} className="h-8 border border-[#E4E6EE] rounded-lg px-2 text-[12.5px] bg-white"><option value="view">View only</option><option value="dl">View + download</option></select></td>
                  <td className={td}>{pdf ? <label className="flex items-center gap-1.5 text-[12.5px]"><input type="checkbox" checked={f.watermark} onChange={e => patch(f.id, { watermark: e.target.checked }, 'Saved')} />On</label> : <span className="text-[12px] text-gray-400">PDF only</span>}</td>
                  <td className={td}>{f.stats.views}</td>
                  <td className={td}>{f.stats.downloads}</td>
                  <td className={td}>{f.stats.last ? <>{when(f.stats.last)}<span className="block text-[11px] text-gray-500">{f.stats.people} {f.stats.people === 1 ? 'person' : 'people'}</span></> : <span className="text-gray-400">Never</span>}</td>
                  <td className={td + ' whitespace-nowrap text-right'}>
                    <button onClick={() => setFileLog(f)} className="text-[12.5px] font-semibold mr-3" style={{ color: G }}>Who opened it</button>
                    <a href={`/api/dr-admin/file-open?id=${f.id}`} target="_blank" rel="noreferrer" className="text-[12.5px] text-gray-600 mr-3">Open</a>
                    <button onClick={() => setEditFile(f)} className="text-[12.5px] text-gray-600">Edit</button>
                  </td>
                </tr>
              )
            })}</tbody>
          </table></div>
        )}
      </section>
      {editFolder && <FolderModal f={editFolder} folders={d.folders} onClose={() => setEditFolder(null)} onSaved={() => { setEditFolder(null); reload() }} flash={flash} />}
      {editFile && <FileModal f={editFile} folders={d.folders} path={path} onClose={() => setEditFile(null)} onSaved={() => { setEditFile(null); reload() }} flash={flash} />}
      {fileLog && <Modal wide title={`Activity: ${fileLog.name}`} onClose={() => setFileLog(null)}><EventList qs={`?file=${fileLog.id}`} /></Modal>}
    </div>
  )
}

function FolderModal({ f, folders, onClose, onSaved, flash }: any) {
  const [name, setName] = useState(f.name || '')
  const [parent, setParent] = useState(f.parent_id || '')
  async function save() { const r = await post('folder-save', { id: f.id, name, parent_id: parent || null, sort: f.sort || 0 }); if (r.ok) { flash('Folder saved'); onSaved() } else flash(r.error) }
  async function remove() { if (!confirm('Remove this empty folder?')) return; const r = await post('folder-remove', { id: f.id }); if (r.ok) { flash('Folder removed'); onSaved() } else flash(r.error) }
  return (
    <Modal title={f.id ? 'Edit folder' : 'New folder'} onClose={onClose}>
      <label className="block text-[13px] font-semibold mb-3">Name<input className={inp + ' mt-1'} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Financial Statements" autoFocus /></label>
      <label className="block text-[13px] font-semibold mb-4">Inside<select className={inp + ' mt-1'} value={parent} onChange={e => setParent(e.target.value)}><option value="">Top level</option>{folders.filter((x: any) => x.id !== f.id).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <div className="flex justify-between"><div>{f.id && <button onClick={remove} className="text-[13px] text-red-600">Remove folder</button>}</div><button onClick={save} disabled={!name.trim()} className="h-10 px-5 rounded-lg text-white text-[14px] font-semibold disabled:opacity-50" style={{ background: G }}>Save</button></div>
    </Modal>
  )
}

function FileModal({ f, folders, path, onClose, onSaved, flash }: any) {
  const [x, setX] = useState({ name: f.name, folder_id: f.folder_id || '', description: f.description || '', allow_download: f.allow_download, watermark: f.watermark })
  async function save() { const r = await post('file-update', { id: f.id, ...x, folder_id: x.folder_id || null }); if (r.ok) { flash('Saved'); onSaved() } else flash(r.error) }
  async function remove() { if (!confirm(`Remove "${f.name}" from the data room? Everyone loses access to it right away. The activity history is kept.`)) return; const r = await post('file-remove', { id: f.id }); if (r.ok) { flash('Removed'); onSaved() } else flash(r.error) }
  return (
    <Modal title="Edit document" onClose={onClose}>
      <label className="block text-[13px] font-semibold mb-3">Name shown to viewers<input className={inp + ' mt-1'} value={x.name} onChange={e => setX({ ...x, name: e.target.value })} /></label>
      <label className="block text-[13px] font-semibold mb-3">Folder<select className={inp + ' mt-1'} value={x.folder_id} onChange={e => setX({ ...x, folder_id: e.target.value })}><option value="">Not in a folder</option>{folders.map((o: any) => <option key={o.id} value={o.id}>{path(o.id)}</option>)}</select></label>
      <label className="block text-[13px] font-semibold mb-3">Note for viewers<textarea className={inp + ' mt-1 h-20 py-2'} value={x.description} onChange={e => setX({ ...x, description: e.target.value })} placeholder="e.g. Audited, FY2025" /></label>
      <label className="flex items-center gap-2 text-[13px] mb-2"><input type="checkbox" checked={x.allow_download} onChange={e => setX({ ...x, allow_download: e.target.checked })} />Allow download</label>
      <label className="flex items-center gap-2 text-[13px] mb-5"><input type="checkbox" checked={x.watermark} onChange={e => setX({ ...x, watermark: e.target.checked })} />Watermark PDFs with the viewer&apos;s name, email, time and IP</label>
      <div className="flex justify-between"><button onClick={remove} className="text-[13px] text-red-600">Remove from data room</button><button onClick={save} className="h-10 px-5 rounded-lg text-white text-[14px] font-semibold" style={{ background: G }}>Save</button></div>
    </Modal>
  )
}

/* ───────────── people ───────────── */
function People({ d, reload, flash }: { d: any; reload: () => void; flash: (m: string) => void }) {
  const [edit, setEdit] = useState<any>(null)
  const [log, setLog] = useState<any>(null)
  const [preview, setPreview] = useState('')
  async function act(a: string, v: any, ok: string, ask?: string) {
    if (ask && !confirm(ask)) return
    const r = await post(a, { id: v.id })
    if (r.ok) { flash(ok); reload() } else flash(r.error || 'Failed')
  }
  async function doPreview(v: any) {
    const r = await post('preview', { id: v.id })
    if (r.ok) { setPreview(v.name || v.email); window.open('/dataroom', '_blank') } else flash(r.error)
  }
  const status = (v: any) => !v.is_active ? ['Access off', 'bg-gray-100 text-gray-600'] : v.expires_at && new Date(v.expires_at) < new Date() ? ['Expired', 'bg-gray-100 text-gray-600'] : v.locked_until && new Date(v.locked_until) > new Date() ? ['Locked', 'bg-red-50 text-red-700'] : !v.invited_at ? ['Not invited yet: press Send invite', 'bg-amber-50 text-amber-800'] : !v.last_login_at ? ['Invited, not signed in', 'bg-amber-50 text-amber-800'] : ['Active', 'bg-emerald-50 text-emerald-700']
  const folderNames = (ids: string[] | null) => !ids || !ids.length ? 'All folders' : ids.map(id => d.folders.find((f: any) => f.id === id)?.name).filter(Boolean).join(', ')
  return (
    <div className={card}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-[#EEF0F4]">
        <p className="text-[13px] text-gray-600">Only people listed here can get a sign-in code. <b>Add person</b> emails the invitation in the same step unless you untick it; <b>Send invite</b> on a row sends it again.</p>
        <button onClick={() => setEdit({ kind: 'Investor', can_download: true })} className="h-9 px-4 rounded-lg text-white text-[13px] font-semibold" style={{ background: G }}><i className="ti ti-user-plus mr-1" />Add person</button>
      </div>
      {preview && <p className="px-4 py-2 text-[12.5px] bg-amber-50 text-amber-900">Preview as {preview} opened in a new tab (staff preview, read-only, logged).</p>}
      {d.viewers.length === 0 ? <p className="p-10 text-center text-sm text-gray-500">No one has access yet.</p> : (
        <div className="overflow-x-auto"><table className="w-full min-w-[1100px]">
          <thead><tr><th className={th}>Person</th><th className={th}>Status</th><th className={th}>Can see</th>{d.settings.require_authenticator && <th className={th}>Authenticator</th>}<th className={th}>NDA</th><th className={th}>Last sign-in</th><th className={th}>Views / downloads</th><th className={th}></th></tr></thead>
          <tbody>{d.viewers.map((v: any) => {
            const [s, cls] = status(v)
            return (
              <tr key={v.id} className={v.is_active ? '' : 'opacity-60'}>
                <td className={td}><p className="font-semibold">{v.name || v.email}</p><p className="text-[11.5px] text-gray-500">{v.email}{v.company ? ' · ' + v.company : ''} · {v.kind}</p>{v.expires_at && <p className="text-[11.5px] text-gray-500">Access ends {when(v.expires_at)}</p>}</td>
                <td className={td}><span className={`px-2 py-0.5 rounded-full text-[11.5px] font-semibold ${cls}`}>{s}</span>{v.invited_at && <p className="text-[11px] text-gray-500 mt-1">Invited {when(v.invited_at)}</p>}</td>
                <td className={td}><p className="text-[12.5px]">{folderNames(v.folder_ids)}</p><p className="text-[11.5px] text-gray-500">{v.can_download ? 'Downloads allowed where the file allows' : 'View only, no downloads'}</p></td>
                {d.settings.require_authenticator && <td className={td}>{v.totp_enabled_at ? <span className="text-emerald-700 text-[12.5px]"><i className="ti ti-check" /> Set up {when(v.totp_enabled_at)}</span> : <span className="text-gray-400 text-[12.5px]">Not yet</span>}</td>}
                <td className={td}>{v.nda_accepted_at ? <span className={v.nda_current ? 'text-emerald-700 text-[12.5px]' : 'text-amber-700 text-[12.5px]'}>{v.nda_current ? 'Accepted' : 'Old version'} {when(v.nda_accepted_at)}<span className="block text-[11px] text-gray-500">Signed as {v.nda_name}</span><a href={`/api/dr-admin/nda-pdf?id=${v.id}`} target="_blank" rel="noreferrer" className="block text-[11.5px] font-semibold underline" style={{ color: G }}>Signed NDA (PDF)</a></span> : <span className="text-gray-400 text-[12.5px]">Not yet</span>}</td>
                <td className={td}>{when(v.last_login_at)}<span className="block text-[11px] text-gray-500">{v.stats.logins} sign-ins</span></td>
                <td className={td}>{v.stats.views} / {v.stats.downloads}</td>
                <td className={td + ' text-right whitespace-nowrap'}>
                  <button onClick={() => setLog(v)} className="text-[12.5px] font-semibold mr-3" style={{ color: G }}>Activity</button>
                  {v.is_active && <button onClick={() => act('viewer-invite', v, 'Invitation sent to ' + v.email, `Email an invitation to ${v.email} now?`)} className="text-[12.5px] text-gray-700 mr-3">{v.invited_at ? 'Resend invite' : 'Send invite'}</button>}
                  <Menu items={[
                    ['Edit access', () => setEdit(v)],
                    ['Preview as this person', () => doPreview(v)],
                    ...(v.locked_until && new Date(v.locked_until) > new Date() ? [['Unlock', () => act('viewer-unlock', v, 'Unlocked')] as [string, () => void]] : []),
                    ...(d.settings.require_authenticator ? [['Reset authenticator', () => act('viewer-reset-2fa', v, 'Authenticator reset. They set it up again at next sign-in.', `Reset the authenticator for ${v.email}? Use this if they lost their phone. They will scan a new QR code at next sign-in.`)] as [string, () => void]] : []),
                    ['Sign them out everywhere', () => act('viewer-end-sessions', v, 'All their sessions ended')],
                    v.is_active ? ['Turn off access', () => act('viewer-revoke', v, 'Access turned off', `Turn off access for ${v.email}? They are signed out immediately.`)] : ['Turn access back on', () => act('viewer-restore', v, 'Access restored')],
                  ]} />
                </td>
              </tr>
            )
          })}</tbody>
        </table></div>
      )}
      {edit && <ViewerModal v={edit} folders={d.folders} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload() }} flash={flash} />}
      {log && <Modal wide title={`Activity: ${log.name || log.email}`} onClose={() => setLog(null)}><EventList qs={`?viewer=${log.id}`} /></Modal>}
    </div>
  )
}

function Menu({ items }: { items: [string, () => void][] }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="relative inline-block">
      <button onClick={() => setOpen(!open)} className="text-gray-500 hover:text-gray-800 px-1"><i className="ti ti-dots" /></button>
      {open && <>
        <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
        <div className="absolute right-0 z-20 mt-1 w-56 bg-white border border-[#E4E6EE] rounded-xl shadow-lg py-1 text-left">
          {items.map(([l, fn]) => <button key={l} onClick={() => { setOpen(false); fn() }} className={`w-full text-left px-3 py-2 text-[13px] hover:bg-gray-50 ${/off|Reset/.test(l) ? 'text-red-600' : ''}`}>{l}</button>)}
        </div>
      </>}
    </span>
  )
}

function ViewerModal({ v, folders, onClose, onSaved, flash }: any) {
  const [x, setX] = useState({ email: v.email || '', name: v.name || '', company: v.company || '', kind: v.kind || 'Investor', folder_ids: (v.folder_ids || []) as string[], can_download: v.can_download !== false, expires_at: v.expires_at ? String(v.expires_at).slice(0, 10) : '', notes: v.notes || '' })
  const [all, setAll] = useState(!v.folder_ids || !v.folder_ids.length)
  const [inviteNow, setInviteNow] = useState(!v.id)   // new people: email the invitation in the same step
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const r = await post('viewer-save', { id: v.id, ...x, folder_ids: all ? [] : x.folder_ids, expires_at: x.expires_at ? x.expires_at + 'T23:59:59' : null })
    if (!r.ok) { setBusy(false); flash(r.error); return }
    if (!v.id && inviteNow && r.id) {
      const i = await post('viewer-invite', { id: r.id })
      flash(i.ok ? 'Added and invitation emailed to ' + x.email.trim() : 'Added, but the invitation email could not be sent. Use Send invite on their row to try again.')
    } else flash(v.id ? 'Saved' : 'Added. Nothing has been emailed yet; use Send invite on their row when you are ready.')
    setBusy(false)
    onSaved()
  }
  const toggle = (id: string) => setX({ ...x, folder_ids: x.folder_ids.includes(id) ? x.folder_ids.filter(i => i !== id) : [...x.folder_ids, id] })
  return (
    <Modal title={v.id ? 'Edit access' : 'Give someone access'} onClose={onClose}>
      <div className="grid grid-cols-2 gap-3">
        <label className="col-span-2 block text-[13px] font-semibold">Email (they sign in with this)<input className={inp + ' mt-1'} type="email" value={x.email} onChange={e => setX({ ...x, email: e.target.value })} /></label>
        <label className="block text-[13px] font-semibold">Name<input className={inp + ' mt-1'} value={x.name} onChange={e => setX({ ...x, name: e.target.value })} /></label>
        <label className="block text-[13px] font-semibold">Company<input className={inp + ' mt-1'} value={x.company} onChange={e => setX({ ...x, company: e.target.value })} /></label>
        <label className="block text-[13px] font-semibold">Type<select className={inp + ' mt-1'} value={x.kind} onChange={e => setX({ ...x, kind: e.target.value })}>{KINDS.map(k => <option key={k}>{k}</option>)}</select></label>
        <label className="block text-[13px] font-semibold">Access ends (optional)<input className={inp + ' mt-1'} type="date" value={x.expires_at} onChange={e => setX({ ...x, expires_at: e.target.value })} /></label>
      </div>
      <p className="text-[13px] font-semibold mt-4 mb-1">Folders they can see</p>
      <label className="flex items-center gap-2 text-[13px] mb-1"><input type="radio" checked={all} onChange={() => setAll(true)} />All folders</label>
      <label className="flex items-center gap-2 text-[13px] mb-1"><input type="radio" checked={!all} onChange={() => setAll(false)} />Only these folders (and their subfolders)</label>
      {!all && <div className="ml-6 mt-1 max-h-40 overflow-y-auto border border-[#EEF0F4] rounded-lg p-2">{folders.length === 0 ? <p className="text-[12px] text-gray-500">Create folders on the Documents tab first.</p> : folders.map((f: any) => <label key={f.id} className="flex items-center gap-2 text-[13px] py-0.5"><input type="checkbox" checked={x.folder_ids.includes(f.id)} onChange={() => toggle(f.id)} />{f.name}</label>)}</div>}
      <label className="flex items-center gap-2 text-[13px] mt-4"><input type="checkbox" checked={x.can_download} onChange={e => setX({ ...x, can_download: e.target.checked })} />Allow downloads (only on files set to View + download)</label>
      <label className="block text-[13px] font-semibold mt-4">Private note (staff only)<textarea className={inp + ' mt-1 h-16 py-2'} value={x.notes} onChange={e => setX({ ...x, notes: e.target.value })} /></label>
      {!v.id && <label className="flex items-start gap-2 text-[13px] mt-4 p-3 rounded-lg bg-[#F3FAF4] border border-[#D7EBDD]"><input type="checkbox" className="mt-0.5" checked={inviteNow} onChange={e => setInviteNow(e.target.checked)} /><span><b>Email the invitation now</b><span className="block text-[12px] text-gray-600">Sends the sign-in instructions and the data room link as soon as you add them. Untick to add them quietly and send the invite later from their row.</span></span></label>}
      <div className="flex justify-end mt-5"><button onClick={save} disabled={busy || !x.email.includes('@') || (!all && !x.folder_ids.length)} className="h-10 px-5 rounded-lg text-white text-[14px] font-semibold disabled:opacity-50" style={{ background: G }}>{busy ? 'Working...' : v.id ? 'Save' : inviteNow ? 'Add and send invite' : 'Add person'}</button></div>
    </Modal>
  )
}

/* ───────────── activity ───────────── */
function EventList({ qs, type }: { qs: string; type?: string }) {
  const [ev, setEv] = useState<any[] | null>(null)
  useEffect(() => { setEv(null); get('events', qs + (type ? (qs ? '&' : '?') + 'type=' + type : '')).then(r => setEv(r.events || [])) }, [qs, type])
  if (!ev) return <p className="text-sm text-gray-500 p-4">Loading…</p>
  if (!ev.length) return <p className="text-sm text-gray-500 p-4">No activity yet.</p>
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[820px]">
      <thead><tr><th className={th}>When</th><th className={th}>What</th><th className={th}>Who</th><th className={th}>Document</th><th className={th}>IP</th><th className={th}>Device</th></tr></thead>
      <tbody>{ev.map(e => (
        <tr key={e.id}>
          <td className={td + ' whitespace-nowrap'}>{when(e.created_at)}</td>
          <td className={td}><span className={`px-2 py-0.5 rounded-full text-[11.5px] font-semibold ${evTone(e.event)}`}>{evLabel(e.event)}</span>{e.actor && <span className="block text-[11px] text-gray-500 mt-0.5">{e.actor}</span>}</td>
          <td className={td}>{e.email || '—'}</td>
          <td className={td}>{e.file_name || (e.details?.name ? e.details.name : '—')}</td>
          <td className={td + ' font-mono text-[12px]'}>{e.ip || '—'}</td>
          <td className={td + ' text-[11.5px] text-gray-500 max-w-[260px] truncate'} title={e.ua || ''}>{e.ua ? e.ua.replace(/\(([^)]{0,60}).*?\)/, '($1)').slice(0, 70) : '—'}</td>
        </tr>
      ))}</tbody>
    </table></div>
  )
}

function Activity({ d }: { d: any }) {
  const [type, setType] = useState('access')
  const [viewer, setViewer] = useState('')
  const qs = viewer ? `?viewer=${viewer}` : ''
  return (
    <div className={card}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-[#EEF0F4]">
        <div className="flex gap-1">{[['access', 'Views & downloads'], ['security', 'Sign-ins & security'], ['admin', 'Staff changes'], ['', 'Everything']].map(([k, l]) => <button key={k} onClick={() => setType(k)} className={`h-8 px-3 rounded-lg text-[12.5px] ${type === k ? 'bg-[#E7F3EC] text-[#037f4c] font-semibold' : 'text-gray-600 hover:bg-gray-50'}`}>{l}</button>)}</div>
        <select value={viewer} onChange={e => setViewer(e.target.value)} className="h-8 border border-[#E4E6EE] rounded-lg px-2 text-[12.5px] bg-white"><option value="">Everyone</option>{d.viewers.map((v: any) => <option key={v.id} value={v.id}>{v.name || v.email}</option>)}</select>
        <a href={`/api/dr-admin/events${qs}${qs ? '&' : '?'}format=csv&limit=5000${type ? '&type=' + type : ''}`} className="ml-auto h-8 px-3 rounded-lg border border-[#E4E6EE] text-[12.5px] inline-flex items-center"><i className="ti ti-download mr-1" />Export CSV</a>
      </div>
      <EventList qs={qs} type={type} />
      <p className="px-4 py-3 text-[11.5px] text-gray-500 border-t border-[#EEF0F4]">The log cannot be edited or deleted, including by staff.</p>
    </div>
  )
}

/* ───────────── settings ───────────── */
function Settings({ d, reload, flash }: { d: any; reload: () => void; flash: (m: string) => void }) {
  const [name, setName] = useState(d.settings.room_name)
  const [nda, setNda] = useState(d.settings.nda_text)
  const [reqAuth, setReqAuth] = useState(!!d.settings.require_authenticator)
  const [mgr, setMgr] = useState('')
  async function save() {
    const changed = nda.trim() !== d.settings.nda_text.trim()
    if (changed && !confirm('The NDA text changed. Everyone will be asked to accept the new version at their next sign-in. Continue?')) return
    const r = await post('settings-save', { room_name: name, nda_text: nda, require_authenticator: reqAuth })
    if (r.ok) { flash(changed ? `Saved. NDA is now version ${r.nda_version}.` : 'Saved'); reload() } else flash(r.error)
  }
  async function addMgr() { const r = await post('admin-add', { email: mgr }); if (r.ok) { flash('Added as a data room manager'); setMgr('') } else flash(r.error) }
  return (
    <div className="grid lg:grid-cols-[1fr_340px] gap-5 items-start">
      <div className={`${card} p-5`}>
        <label className="block text-[13px] font-semibold mb-4">Data room name<input className={inp + ' mt-1'} value={name} onChange={e => setName(e.target.value)} /></label>
        <div className="mb-4 p-3 rounded-lg border border-[#E4E6EE] bg-[#FAFBFA]">
          <p className="text-[13px] font-semibold">How people sign in</p>
          <label className="flex items-start gap-2 text-[13px] mt-2"><input type="radio" className="mt-0.5" checked={!reqAuth} onChange={() => setReqAuth(false)} /><span><b>Emailed code only</b><span className="block text-[12px] text-gray-600">A one-time code to their email every visit. Nothing to install. Fastest for lenders and investors.</span></span></label>
          <label className="flex items-start gap-2 text-[13px] mt-2"><input type="radio" className="mt-0.5" checked={reqAuth} onChange={() => setReqAuth(true)} /><span><b>Emailed code plus authenticator app</b><span className="block text-[12px] text-gray-600">Adds a Google or Microsoft Authenticator code after the emailed code. Stronger, but people must set up the app at first sign-in.</span></span></label>
        </div>
        <label className="block text-[13px] font-semibold">Confidentiality terms (NDA) viewers must accept <span className="font-normal text-gray-500">· version {d.settings.nda_version}</span>
          <textarea className="w-full border border-[#E4E6EE] rounded-lg p-3 text-[13px] leading-relaxed mt-1 h-[420px] font-mono" value={nda} onChange={e => setNda(e.target.value)} /></label>
        <p className="text-[12px] text-gray-500 mt-2">This is a starting template. Please have your attorney review it. If you change it, everyone re-accepts the new version.</p>
        <div className="flex justify-end mt-4"><button onClick={save} className="h-10 px-5 rounded-lg text-white text-[14px] font-semibold" style={{ background: G }}>Save</button></div>
      </div>
      <div className="space-y-5">
        <div className={`${card} p-5`}>
          <h3 className="font-semibold text-[14px] mb-2">Who can manage the data room</h3>
          <p className="text-[12.5px] text-gray-600 mb-3">Signed in as {d.me}. Managers can upload, invite and see the full log.</p>
          <div className="flex gap-2"><input className={inp} placeholder="name@beyondgreenbiotech.com" value={mgr} onChange={e => setMgr(e.target.value)} /><button onClick={addMgr} className="h-10 px-3 rounded-lg border border-[#E4E6EE] text-[13px]">Add</button></div>
        </div>
        <div className={`${card} p-5 text-[12.5px] text-gray-600 leading-relaxed`}>
          <h3 className="font-semibold text-[14px] text-gray-900 mb-2">How it is protected</h3>
          <ul className="list-disc pl-4 space-y-1">
            <li>Invite only. Unknown emails get no code and no hint they are unknown.</li>
            <li>Every sign-in: a one-time code emailed to them (10 minutes){d.settings.require_authenticator ? ', then their authenticator app code' : ''}. Only an invited address gets a code.</li>
            <li>8 wrong codes lock the account for 30 minutes and email you.</li>
            <li>Sessions end after 30 minutes idle or 8 hours total.</li>
            <li>Files sit in a private store. Each open uses a link that dies in 60 seconds.</li>
            <li>PDFs are stamped with the viewer&apos;s name, email, time and IP.</li>
            <li>Every view, download, sign-in and staff change is logged and cannot be edited.</li>
          </ul>
          <p className="mt-2">Nothing stops someone from photographing a screen, so the watermark and log are what deter leaks.</p>
        </div>
      </div>
    </div>
  )
}
