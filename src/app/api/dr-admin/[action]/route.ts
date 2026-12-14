/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Data room - admin side (ERP only, never reachable from the portal host).
 * Caller must be (1) a signed-in ERP user, (2) on dr_admins, and (3) on a session that passed the
 * ERP's emailed 2-step check. Every change is written to the append-only audit log.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase'
import {
  db, json, esc, sha, newToken, logEvent, emailShell, sendMail, settings, revokeSessions, setSessionCookie,
  DR_BUCKET, DR_URL, ndaPdf,
} from '@/lib/dataroom'
import { computeFacility } from '@/lib/facility'
import { parseQuickBooksPL } from '@/lib/finreport'
import { featuredCustomers, customerSuggestions, refreshNews, logoFor } from '@/lib/showcase'
import * as XLSX from 'xlsx'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const str = (v: any, n = 200) => String(v ?? '').trim().slice(0, n)
const KINDS = ['Investor', 'Lender', 'Advisor', 'Board', 'Other']
// Internal viewer record used only for staff previews. It is never invited, cannot sign in, and is hidden from People & access.
const STAFF_PREVIEW_EMAIL = 'staff-preview@beyondgreenbiotech.com'

function sessionIdOf(token?: string | null): string | null {
  try {
    const p = JSON.parse(Buffer.from((token || '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
    return typeof p.session_id === 'string' ? p.session_id : null
  } catch { return null }
}

// Finance-team managers ("credit" scope) keep only the credit lines and investor reports.
const CREDIT_GET = ['overview', 'facilities', 'fin-overview', 'showcase-overview']
const CREDIT_POST = ['facility-save', 'facility-entry-save', 'facility-entry-remove', 'facility-access', 'fin-months-save', 'fin-parse', 'fin-report-save', 'fin-report-publish', 'fin-report-remove', 'fin-access', 'upload-url', 'preview', 'viewer-invite', 'featured-save', 'featured-remove', 'news-refresh', 'news-set', 'news-add', 'preview-link-create', 'preview-link-revoke']

async function gate(): Promise<{ email: string; scope: string } | NextResponse> {
  const sb = await createSupabaseServerClient()
  const { data: u } = await sb.auth.getUser()
  const email = (u.user?.email || '').toLowerCase()
  if (!email) return json({ error: 'Sign in to the ERP first.' }, 401)
  const { data: m } = await db().from('dr_admins').select('email,scope').eq('email', email).maybeSingle()
  if (!m) return json({ error: 'The data room is private. Ask Rudy for access.', admin: false }, 403)
  const { data: setting } = await db().from('erp_settings').select('value').eq('key', 'staff_2fa').maybeSingle()
  const twoStep = String((setting as any)?.value ?? 'on').replace(/"/g, '').trim() !== 'off'
  if (twoStep) {
    const { data: s } = await sb.auth.getSession()
    const sid = sessionIdOf(s.session?.access_token)
    const { data: ok } = sid ? await db().from('staff_verified_sessions').select('session_id').eq('session_id', sid).is('revoked_at', null).maybeSingle() : { data: null }
    if (!ok) return json({ error: 'Confirm this device with your ERP sign-in code first (sign out and back in).' }, 401)
  }
  return { email, scope: String((m as any).scope || 'full') }
}

const audit = (actor: string, event: string, details: any, req: NextRequest, extra: any = {}) =>
  logEvent({ event: 'admin_' + event, actor, details, ...extra }, req)

export async function GET(req: NextRequest, { params }: { params: { action: string } }) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const a = params.action
  const limited = g.scope !== 'full'
  if (limited && !CREDIT_GET.includes(a)) return json({ error: 'Not available for your access level.' }, 403)

  if (a === 'overview' && limited) {
    const [st, vw] = await Promise.all([settings(), db().from('dr_viewers').select('id,email,name,company,kind,is_active,facility_ids,show_documents,show_financials,invited_at,last_login_at').neq('email', STAFF_PREVIEW_EMAIL).order('name')])
    return json({ me: g.email, scope: g.scope, settings: st, folders: [], files: [], viewers: (vw.data || []).map((v: any) => ({ ...v, stats: { views: 0, downloads: 0, logins: 0, last: null } })) })
  }

  if (a === 'fin-overview') {
    const [{ data: months }, { data: reports }, { data: vw }] = await Promise.all([
      db().from('dr_fin_months').select('*').order('month'),
      db().from('dr_fin_reports').select('*').eq('is_active', true).order('period_end', { ascending: false }),
      db().from('dr_viewers').select('id,email,name,is_active,show_financials,invited_at,last_login_at').eq('show_financials', true),
    ])
    return json({ months: months || [], reports: reports || [], viewers: vw || [] })
  }

  if (a === 'showcase-overview') {
    const [featured, suggestions, { data: news }] = await Promise.all([
      featuredCustomers(true), customerSuggestions().catch(() => []),
      db().from('dr_news').select('*').order('status').order('published_at', { ascending: false, nullsFirst: false }).limit(200),
    ])
    const taken = new Set((featured as any[]).map(f => f.customer_id).filter(Boolean))
    return json({ featured, suggestions: (suggestions as any[]).filter(x => !taken.has(x.customer_id)).map(x => ({ ...x, logo: x.domain ? logoFor(x.domain) : null })), news: news || [] })
  }

  if (a === 'overview') {
    const [st, fo, fi, vw, ev] = await Promise.all([
      settings(),
      db().from('dr_folders').select('*').eq('is_active', true).order('sort').order('name'),
      db().from('dr_files').select('*').eq('is_active', true).order('sort').order('name'),
      db().from('dr_viewers').select('id,email,name,company,kind,folder_ids,can_download,expires_at,is_active,totp_enabled_at,nda_accepted_at,nda_version,nda_name,locked_until,invited_at,invited_by,last_login_at,notes,created_at,facility_ids,show_documents,show_financials').order('created_at', { ascending: false }),
      db().from('dr_events').select('viewer_id,event,file_id,created_at').in('event', ['view', 'download', 'login']).order('created_at', { ascending: false }).limit(5000),
    ])
    const stats: Record<string, { views: number; downloads: number; last: string | null; viewers: Set<string> }> = {}
    const vstats: Record<string, { views: number; downloads: number; logins: number; last: string | null }> = {}
    for (const e of (ev.data || []) as any[]) {
      if (e.file_id) {
        const x = (stats[e.file_id] ||= { views: 0, downloads: 0, last: null, viewers: new Set() })
        if (e.event === 'view') x.views++
        if (e.event === 'download') x.downloads++
        if (!x.last) x.last = e.created_at
        if (e.viewer_id) x.viewers.add(e.viewer_id)
      }
      if (e.viewer_id) {
        const y = (vstats[e.viewer_id] ||= { views: 0, downloads: 0, logins: 0, last: null })
        if (e.event === 'view') y.views++
        if (e.event === 'download') y.downloads++
        if (e.event === 'login') y.logins++
        if (!y.last) y.last = e.created_at
      }
    }
    const files = ((fi.data || []) as any[]).map(f => ({ ...f, storage_path: undefined, stats: stats[f.id] ? { views: stats[f.id].views, downloads: stats[f.id].downloads, last: stats[f.id].last, people: stats[f.id].viewers.size } : { views: 0, downloads: 0, last: null, people: 0 } }))
    const viewers = ((vw.data || []) as any[]).filter(v => v.email !== STAFF_PREVIEW_EMAIL).map(v => ({ ...v, nda_current: !!v.nda_accepted_at && (v.nda_version || 0) >= st.nda_version, stats: vstats[v.id] || { views: 0, downloads: 0, logins: 0, last: null } }))
    return json({ me: g.email, scope: g.scope, settings: st, folders: fo.data || [], files, viewers })
  }

  if (a === 'facilities') {
    const [{ data: fac }, { data: ent }, { data: vw }] = await Promise.all([
      db().from('dr_facilities').select('*').eq('is_active', true).order('created_at'),
      db().from('dr_facility_entries').select('*').eq('is_active', true).order('entry_date'),
      db().from('dr_viewers').select('id,email,name,company,is_active,facility_ids,show_documents,invited_at,last_login_at').neq('email', STAFF_PREVIEW_EMAIL),
    ])
    const facilities = ((fac || []) as any[]).map(f => {
      const e = ((ent || []) as any[]).filter(x => x.facility_id === f.id)
      return { ...f, entries: e, summary: computeFacility(f, e), viewers: ((vw || []) as any[]).filter(v => (v.facility_ids || []).includes(f.id)) }
    })
    return json({ facilities })
  }

  if (a === 'events') {
    const q = req.nextUrl.searchParams
    let query = db().from('dr_events').select('id,viewer_id,email,event,file_id,file_name,ip,ua,details,actor,created_at').order('created_at', { ascending: false }).limit(Math.min(Number(q.get('limit')) || 500, 5000))
    const viewer = q.get('viewer'), file = q.get('file'), type = q.get('type')
    if (viewer && UUID.test(viewer)) query = query.eq('viewer_id', viewer)
    if (file && UUID.test(file)) query = query.eq('file_id', file)
    if (type === 'access') query = query.in('event', ['view', 'download', 'denied'])
    if (type === 'security') query = query.in('event', ['login', 'logout', 'code_sent', 'start_refused', 'failed_email_code', 'failed_authenticator', 'locked', 'nda_accepted', 'email_code_ok'])
    if (type === 'admin') query = query.like('event', 'admin_%')
    const { data } = await query
    if (q.get('format') === 'csv') {
      const rows = [['Time (UTC)', 'Event', 'Person', 'File', 'IP', 'Device', 'By', 'Details']]
      for (const e of (data || []) as any[]) rows.push([e.created_at, e.event, e.email || '', e.file_name || '', e.ip || '', e.ua || '', e.actor || '', e.details ? JSON.stringify(e.details) : ''])
      const csv = rows.map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n')
      await audit(g.email, 'exported_log', { rows: rows.length - 1 }, req)
      return new NextResponse(csv, { headers: { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="data-room-activity-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' } })
    }
    return json({ events: data || [] })
  }

  if (a === 'nda-pdf') {
    const id = req.nextUrl.searchParams.get('id') || ''
    if (!UUID.test(id)) return json({ error: 'Not found.' }, 404)
    const { data: v } = await db().from('dr_viewers').select('*').eq('id', id).maybeSingle()
    if (!(v as any)?.nda_accepted_at) return json({ error: 'This person has not accepted the NDA yet.' }, 404)
    const bytes = await ndaPdf(v)
    await audit(g.email, 'downloaded_signed_nda', {}, req, { viewer_id: id, email: (v as any).email })
    return new NextResponse(Buffer.from(bytes), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="NDA-${String((v as any).email).replace(/[^a-z0-9.@_-]/gi, '')}.pdf"`, 'Cache-Control': 'no-store' } })
  }

  if (a === 'file-open') {
    // Staff opening the original (not watermarked) file. Logged.
    const id = req.nextUrl.searchParams.get('id') || ''
    if (!UUID.test(id)) return json({ error: 'Not found.' }, 404)
    const { data: f } = await db().from('dr_files').select('id,name,storage_path').eq('id', id).maybeSingle()
    if (!f) return json({ error: 'Not found.' }, 404)
    const { data: s } = await db().storage.from(DR_BUCKET).createSignedUrl((f as any).storage_path, 60)
    await audit(g.email, 'opened_original', { name: (f as any).name }, req, { file_id: id, file_name: (f as any).name })
    return s?.signedUrl ? NextResponse.redirect(s.signedUrl, 302) : json({ error: 'Could not open.' }, 500)
  }

  return json({ error: 'Not found.' }, 404)
}

export async function POST(req: NextRequest, { params }: { params: { action: string } }) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const me = g.email
  if (g.scope !== 'full' && !CREDIT_POST.includes(params.action)) return json({ error: 'Not available for your access level.' }, 403)
  const a = params.action
  const b = await req.json().catch(() => ({} as any))

  if (a === 'folder-save') {
    const name = str(b.name, 120)
    if (!name) return json({ error: 'Name the folder.' }, 400)
    const parent = b.parent_id && UUID.test(b.parent_id) ? b.parent_id : null
    if (b.id && UUID.test(b.id)) {
      if (parent === b.id) return json({ error: 'A folder cannot sit inside itself.' }, 400)
      await db().from('dr_folders').update({ name, parent_id: parent, sort: Number(b.sort) || 0 }).eq('id', b.id)
      await audit(me, 'folder_saved', { name }, req, { folder_id: b.id })
      return json({ ok: true })
    }
    const { data } = await db().from('dr_folders').insert({ name, parent_id: parent, sort: Number(b.sort) || 0, created_by: me }).select('id').single()
    await audit(me, 'folder_created', { name }, req, { folder_id: (data as any)?.id })
    return json({ ok: true, id: (data as any)?.id })
  }

  if (a === 'folder-remove') {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    const [{ count: files }, { count: subs }] = await Promise.all([
      db().from('dr_files').select('id', { count: 'exact', head: true }).eq('folder_id', b.id).eq('is_active', true),
      db().from('dr_folders').select('id', { count: 'exact', head: true }).eq('parent_id', b.id).eq('is_active', true),
    ])
    if ((files || 0) + (subs || 0) > 0) return json({ error: 'Move or remove the files and subfolders in it first.' }, 400)
    await db().from('dr_folders').update({ is_active: false }).eq('id', b.id)
    await audit(me, 'folder_removed', {}, req, { folder_id: b.id })
    return json({ ok: true })
  }

  // Step 1 of an upload: a one-time upload link straight to the private bucket (no size limit from our server).
  if (a === 'upload-url') {
    const name = str(b.name, 200).replace(/[\\/]/g, '-')
    if (!name) return json({ error: 'No file name.' }, 400)
    const ext = (name.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] || '').toLowerCase()
    const path = `files/${new Date().toISOString().slice(0, 7)}/${newToken().slice(0, 24)}${ext}`
    const { data, error } = await db().storage.from(DR_BUCKET).createSignedUploadUrl(path)
    if (error || !data) return json({ error: 'Could not start the upload.' }, 500)
    return json({ path, token: data.token })
  }

  // Step 2: record the uploaded file.
  if (a === 'file-register') {
    const path = str(b.path, 300)
    if (!/^files\/\d{4}-\d{2}\/[A-Za-z0-9_-]{24}(\.[a-z0-9]{1,8})?$/.test(path)) return json({ error: 'Bad upload.' }, 400)
    const folder = b.folder_id && UUID.test(b.folder_id) ? b.folder_id : null
    const row = { folder_id: folder, name: str(b.name, 200), storage_path: path, size_bytes: Number(b.size) || null, mime: str(b.mime, 120) || null, allow_download: !!b.allow_download, watermark: b.watermark !== false, description: str(b.description, 500) || null, uploaded_by: me }
    const { data, error } = await db().from('dr_files').insert(row).select('id').single()
    if (error) return json({ error: error.message }, 500)
    await audit(me, 'file_uploaded', { name: row.name, size: row.size_bytes, download: row.allow_download }, req, { file_id: (data as any).id, file_name: row.name, folder_id: folder })
    return json({ ok: true, id: (data as any).id })
  }

  if (a === 'file-update') {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    const patch: any = {}
    if ('name' in b) patch.name = str(b.name, 200)
    if ('folder_id' in b) patch.folder_id = b.folder_id && UUID.test(b.folder_id) ? b.folder_id : null
    if ('allow_download' in b) patch.allow_download = !!b.allow_download
    if ('watermark' in b) patch.watermark = !!b.watermark
    if ('description' in b) patch.description = str(b.description, 500) || null
    await db().from('dr_files').update(patch).eq('id', b.id)
    await audit(me, 'file_updated', patch, req, { file_id: b.id, file_name: patch.name || null })
    return json({ ok: true })
  }

  if (a === 'file-remove') {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    // Hidden from everyone at once. The stored copy is kept so the audit trail still points to what was shared.
    const { data: f } = await db().from('dr_files').select('name').eq('id', b.id).maybeSingle()
    await db().from('dr_files').update({ is_active: false }).eq('id', b.id)
    await audit(me, 'file_removed', {}, req, { file_id: b.id, file_name: (f as any)?.name || null })
    return json({ ok: true })
  }

  if (a === 'preview-link-create') {
    // Read-only preview of one person's page that opens without signing in. Expires; can be turned off.
    if (!UUID.test(b.viewer_id || '')) return json({ error: 'Pick who to preview.' }, 400)
    const { data: v } = await db().from('dr_viewers').select('id,email,facility_ids,show_financials').eq('id', b.viewer_id).maybeSingle()
    const vv = v as any
    if (!vv) return json({ error: 'Not found.' }, 404)
    if (g.scope !== 'full' && !((vv.facility_ids || []).length || vv.show_financials)) return json({ error: 'Not available for your access level.' }, 403)
    const hours = Math.min(168, Math.max(1, Number(b.hours) || 72))
    const t = newToken()
    const expires = new Date(Date.now() + hours * 3600000).toISOString()
    await db().from('dr_preview_links').insert({ token_hash: sha(t), viewer_id: vv.id, report_id: UUID.test(b.report_id || '') ? b.report_id : null, expires_at: expires, created_by: me })
    await audit(me, 'preview_link_created', { hours }, req, { viewer_id: vv.id, email: vv.email })
    return json({ ok: true, url: DR_URL.replace(/\/dataroom$/, '') + '/api/dataroom/preview-link?t=' + t, expires_at: expires })
  }
  if (a === 'preview-link-revoke') {
    await db().from('dr_preview_links').update({ revoked_at: new Date().toISOString() }).is('revoked_at', null).eq(UUID.test(b.id || '') ? 'id' : 'viewer_id', UUID.test(b.id || '') ? b.id : b.viewer_id)
    await audit(me, 'preview_links_revoked', { id: b.id || null, viewer_id: b.viewer_id || null }, req)
    return json({ ok: true })
  }

  if (a === 'featured-save') {
    const name = str(b.name, 120)
    if (!name) return json({ error: 'Enter the customer name.' }, 400)
    const domain = str(b.domain, 120).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '') || null
    const logo = str(b.logo_url, 500)
    if (logo && !/^https:\/\//.test(logo)) return json({ error: 'The logo link must start with https://' }, 400)
    const row: any = { name, domain, logo_url: logo || null, blurb: str(b.blurb, 160) || null, since: /^\d{4}-\d{2}-\d{2}$/.test(String(b.since || '')) ? b.since : null, customer_id: UUID.test(b.customer_id || '') ? b.customer_id : null, is_shown: b.is_shown !== false, sort: Number(b.sort) || 0, updated_at: new Date().toISOString() }
    if (b.id && UUID.test(b.id)) { await db().from('dr_featured_customers').update(row).eq('id', b.id) } else { await db().from('dr_featured_customers').insert({ ...row, created_by: me }) }
    await audit(me, 'featured_customer_saved', { name }, req)
    return json({ ok: true })
  }
  if (a === 'featured-remove') {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    await db().from('dr_featured_customers').delete().eq('id', b.id)
    await audit(me, 'featured_customer_removed', { id: b.id }, req)
    return json({ ok: true })
  }
  if (a === 'news-refresh') {
    const r = await refreshNews()
    await audit(me, 'news_refreshed', r, req)
    return json({ ok: true, ...r })
  }
  if (a === 'news-set') {
    if (!UUID.test(b.id || '') || !['shown', 'hidden', 'pending'].includes(b.status)) return json({ error: 'Not found.' }, 400)
    await db().from('dr_news').update({ status: b.status, updated_at: new Date().toISOString() }).eq('id', b.id)
    await audit(me, 'news_' + b.status, { id: b.id }, req)
    return json({ ok: true })
  }
  if (a === 'news-add') {
    const url = str(b.url, 600), title = str(b.title, 300)
    if (!/^https:\/\//.test(url) || !title) return json({ error: 'Enter the article link (https://) and its title.' }, 400)
    const { error } = await db().from('dr_news').upsert({ url, title, source: str(b.source, 120) || null, published_at: /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? b.date : null, status: 'shown', added_by: me, updated_at: new Date().toISOString() }, { onConflict: 'url' })
    if (error) return json({ error: error.message }, 400)
    await audit(me, 'news_added', { url }, req)
    return json({ ok: true })
  }

  if (a === 'fin-months-save') {
    const rows = Array.isArray(b.rows) ? b.rows.slice(0, 60) : []
    const num = (v: any) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null }
    const clean = rows.filter((r: any) => /^\d{4}-\d{2}-01$/.test(String(r.month || ''))).map((r: any) => ({
      month: r.month, revenue: num(r.revenue), cogs: num(r.cogs), opex: num(r.opex), other_income: num(r.other_income) ?? 0, net_income: num(r.net_income),
      source: str(b.source || r.source, 200) || null, updated_by: me, updated_at: new Date().toISOString(),
    }))
    if (!clean.length) return json({ error: 'Nothing to save.' }, 400)
    const { error } = await db().from('dr_fin_months').upsert(clean, { onConflict: 'month' })
    if (error) return json({ error: error.message }, 400)
    await audit(me, 'fin_months_saved', { months: clean.map((r: any) => r.month), source: clean[0].source }, req)
    return json({ ok: true, saved: clean.length })
  }

  if (a === 'fin-parse') {
    // Read an uploaded QuickBooks P&L (xlsx/csv) and return the months found. Nothing is saved here.
    const path = str(b.path, 300)
    if (!/^files\/\d{4}-\d{2}\/[A-Za-z0-9_-]{24}\.(xlsx|xls|csv)$/.test(path)) return json({ error: 'Upload the QuickBooks Profit & Loss as Excel (.xlsx) or CSV.' }, 400)
    const { data: blob, error } = await db().storage.from(DR_BUCKET).download(path)
    if (error || !blob) return json({ error: 'Could not read the upload.' }, 500)
    try {
      const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: 'array', cellDates: true })
      const ws = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, blankrows: false }) as any[][]
      const out = parseQuickBooksPL(rows)
      await db().storage.from(DR_BUCKET).remove([path])
      return json({ ok: true, ...out })
    } catch { return json({ error: 'Could not read that file. Export the P&L from QuickBooks to Excel and try again.' }, 400) }
  }

  if (a === 'fin-report-save') {
    if (!/^\d{4}-\d{2}-01$/.test(String(b.period_end || ''))) return json({ error: 'Pick the last month this report covers.' }, 400)
    const row: any = { period_end: b.period_end, title: str(b.title, 160) || null, note: str(b.note, 6000) || null, wins: str(b.wins, 4000) || null, updated_at: new Date().toISOString() }
    if (b.file_path) {
      if (!/^files\/\d{4}-\d{2}\/[A-Za-z0-9_-]{24}(\.[a-z0-9]{1,8})?$/.test(String(b.file_path))) return json({ error: 'Bad upload.' }, 400)
      Object.assign(row, { file_path: b.file_path, file_name: str(b.file_name, 200) || null, file_mime: str(b.file_mime, 120) || null, file_size: Number(b.file_size) || null })
    }
    if (b.remove_file) Object.assign(row, { file_path: null, file_name: null, file_mime: null, file_size: null })
    if (b.id && UUID.test(b.id)) {
      const { error } = await db().from('dr_fin_reports').update(row).eq('id', b.id)
      if (error) return json({ error: error.message }, 400)
      await audit(me, 'report_updated', { id: b.id, period_end: row.period_end }, req)
      return json({ ok: true, id: b.id })
    }
    const { data, error } = await db().from('dr_fin_reports').insert({ ...row, created_by: me }).select('id').single()
    if (error) return json({ error: error.message }, 400)
    await audit(me, 'report_added', { period_end: row.period_end }, req)
    return json({ ok: true, id: (data as any).id })
  }

  if (a === 'fin-report-publish') {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    const on = b.publish !== false
    await db().from('dr_fin_reports').update(on ? { status: 'published', published_at: new Date().toISOString(), published_by: me } : { status: 'draft' }).eq('id', b.id)
    await audit(me, on ? 'report_published' : 'report_unpublished', { id: b.id }, req)
    return json({ ok: true })
  }

  if (a === 'fin-report-remove') {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    await db().from('dr_fin_reports').update({ is_active: false, status: 'draft' }).eq('id', b.id)
    await audit(me, 'report_removed', { id: b.id }, req)
    return json({ ok: true })
  }

  if (a === 'fin-access') {
    if (!UUID.test(b.viewer_id || '')) return json({ error: 'Not found.' }, 400)
    const { data: v } = await db().from('dr_viewers').select('id,email').eq('id', b.viewer_id).maybeSingle()
    if (!v) return json({ error: 'Not found.' }, 404)
    await db().from('dr_viewers').update({ show_financials: b.show_financials !== false }).eq('id', b.viewer_id)
    await audit(me, b.show_financials !== false ? 'reports_access_given' : 'reports_access_removed', {}, req, { viewer_id: b.viewer_id, email: (v as any).email })
    return json({ ok: true })
  }

  if (a === 'facility-save') {
    const num = (v: any, d: number | null = null) => { const n = Number(String(v ?? '').replace(/[$,%\s]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : d }
    const row: any = {
      name: str(b.name, 120) || 'Line of credit', lender_name: str(b.lender_name, 160) || null,
      limit_amount: Math.max(0, num(b.limit_amount, 0) as number), fee_pct: Math.max(0, num(b.fee_pct, 4) as number),
      fee_period_months: Math.min(24, Math.max(1, Math.round(num(b.fee_period_months, 3) as number))),
      advance_rate_pct: num(b.advance_rate_pct), repayment_terms: str(b.repayment_terms, 2000) || null,
      note_to_viewer: str(b.note_to_viewer, 2000) || null, updated_at: new Date().toISOString(), updated_by: me,
    }
    if (b.id && UUID.test(b.id)) {
      const { error } = await db().from('dr_facilities').update(row).eq('id', b.id)
      if (error) return json({ error: error.message }, 400)
      await audit(me, 'facility_updated', row, req)
      return json({ ok: true, id: b.id })
    }
    const { data, error } = await db().from('dr_facilities').insert({ ...row, created_by: me }).select('id').single()
    if (error) return json({ error: error.message }, 400)
    await audit(me, 'facility_added', row, req)
    return json({ ok: true, id: (data as any).id })
  }

  if (a === 'facility-entry-save') {
    if (!UUID.test(b.facility_id || '')) return json({ error: 'Pick the credit line.' }, 400)
    const kind = ['advance', 'repayment', 'fee_payment'].includes(b.kind) ? b.kind : null
    const amount = Number(String(b.amount ?? '').replace(/[$,\s]/g, ''))
    if (!kind) return json({ error: 'Pick advance, repayment or fee payment.' }, 400)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.entry_date || ''))) return json({ error: 'Enter the date.' }, 400)
    if (!(amount > 0)) return json({ error: 'Enter an amount above zero.' }, 400)
    const row: any = { facility_id: b.facility_id, kind, amount: Math.round(amount * 100) / 100, entry_date: b.entry_date, memo: str(b.memo, 300) || null, reference: str(b.reference, 120) || null, updated_at: new Date().toISOString(), updated_by: me }
    if (b.id && UUID.test(b.id)) {
      const { error } = await db().from('dr_facility_entries').update(row).eq('id', b.id)
      if (error) return json({ error: error.message }, 400)
      await audit(me, 'facility_entry_updated', { ...row, id: b.id }, req)
      return json({ ok: true })
    }
    const { error } = await db().from('dr_facility_entries').insert({ ...row, created_by: me })
    if (error) return json({ error: error.message }, 400)
    await audit(me, 'facility_entry_added', row, req)
    return json({ ok: true })
  }

  if (a === 'facility-entry-remove') {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    await db().from('dr_facility_entries').update({ is_active: false, updated_at: new Date().toISOString(), updated_by: me }).eq('id', b.id)
    await audit(me, 'facility_entry_removed', { id: b.id }, req)
    return json({ ok: true })
  }

  if (a === 'facility-access') {
    // Give or take away one person's view of a credit line, and choose whether they also see the documents.
    if (!UUID.test(b.viewer_id || '') || !UUID.test(b.facility_id || '')) return json({ error: 'Not found.' }, 400)
    const { data: v } = await db().from('dr_viewers').select('id,email,facility_ids').eq('id', b.viewer_id).maybeSingle()
    if (!v) return json({ error: 'Not found.' }, 404)
    const cur = new Set<string>(((v as any).facility_ids || []) as string[])
    if (b.grant === false) cur.delete(b.facility_id); else cur.add(b.facility_id)
    const upd: any = { facility_ids: cur.size ? Array.from(cur) : null }
    if (typeof b.show_documents === 'boolean') upd.show_documents = b.show_documents
    await db().from('dr_viewers').update(upd).eq('id', b.viewer_id)
    await audit(me, b.grant === false ? 'facility_access_removed' : 'facility_access_given', { facility_id: b.facility_id, show_documents: upd.show_documents }, req, { viewer_id: b.viewer_id, email: (v as any).email })
    return json({ ok: true })
  }

  if (a === 'viewer-save') {
    const email = str(b.email, 200).toLowerCase()
    if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email.' }, 400)
    const folders = Array.isArray(b.folder_ids) ? b.folder_ids.filter((x: any) => UUID.test(String(x))) : []
    const row: any = {
      email, name: str(b.name, 120) || null, company: str(b.company, 160) || null,
      kind: KINDS.includes(b.kind) ? b.kind : 'Investor',
      folder_ids: folders.length ? folders : null, can_download: b.can_download !== false,
      expires_at: b.expires_at ? new Date(b.expires_at).toISOString() : null,
      notes: str(b.notes, 1000) || null,
    }
    if (b.id && UUID.test(b.id)) {
      const { data: before } = await db().from('dr_viewers').select('email').eq('id', b.id).maybeSingle()
      if ((before as any)?.email && (before as any).email.toLowerCase() !== email) {
        // A new email is a new person: their old authenticator and sessions no longer apply.
        row.totp_secret_enc = null; row.totp_enabled_at = null; row.totp_last_step = null
        await revokeSessions(b.id)
      }
      const { error } = await db().from('dr_viewers').update(row).eq('id', b.id)
      if (error) return json({ error: /duplicate|unique/i.test(error.message) ? 'That email already has access.' : error.message }, 400)
      await audit(me, 'viewer_updated', { ...row }, req, { viewer_id: b.id, email })
      return json({ ok: true, id: b.id })
    }
    const { data, error } = await db().from('dr_viewers').insert({ ...row, created_by: me }).select('id').single()
    if (error) return json({ error: /duplicate|unique/i.test(error.message) ? 'That email already has access.' : error.message }, 400)
    await audit(me, 'viewer_added', row, req, { viewer_id: (data as any).id, email })
    return json({ ok: true, id: (data as any).id })
  }

  if (a === 'preview' && b.sample) {
    // Preview the room as a generic investor without creating or inviting anyone. Uses an internal, never-invited record.
    let { data: pv } = await db().from('dr_viewers').select('id,email,is_active').eq('email', STAFF_PREVIEW_EMAIL).maybeSingle()
    if (!pv) {
      const ins = await db().from('dr_viewers').insert({ email: STAFF_PREVIEW_EMAIL, name: 'Sample investor (staff preview)', company: 'beyondGREEN staff preview', kind: 'Other', can_download: true, notes: 'Internal record for staff previews. Never invite; it cannot sign in.', created_by: me }).select('id,email,is_active').single()
      if (ins.error) return json({ error: ins.error.message }, 500)
      pv = ins.data
    }
    const token = newToken()
    await db().from('dr_sessions').insert({ token_hash: sha(token), viewer_id: (pv as any).id, stage: 'full', preview_by: me, expires_at: new Date(Date.now() + 2 * 3600000).toISOString() })
    await audit(me, 'preview_started', { sample: true }, req, { viewer_id: (pv as any).id, email: STAFF_PREVIEW_EMAIL })
    return setSessionCookie(json({ ok: true, url: '/dataroom' }), token)
  }

  if (['viewer-invite', 'viewer-revoke', 'viewer-restore', 'viewer-reset-2fa', 'viewer-unlock', 'viewer-end-sessions', 'preview'].includes(a)) {
    if (!UUID.test(b.id || '')) return json({ error: 'Not found.' }, 400)
    const { data: v } = await db().from('dr_viewers').select('*').eq('id', b.id).maybeSingle()
    const vv = v as any
    if (!vv) return json({ error: 'Not found.' }, 404)
    if (g.scope !== 'full' && !((vv.facility_ids || []).length || vv.show_financials)) return json({ error: 'Not available for your access level.' }, 403)

    if (a === 'viewer-invite') {
      if (!vv.is_active) return json({ error: 'Restore this person first.' }, 400)
      const st = await settings()
      const first = esc((vv.name || '').split(' ')[0] || 'there')
      const dashOnly = vv.show_documents === false && ((vv.facility_ids || []).length > 0 || !!vv.show_financials)
      if (dashOnly) {
        const first0 = esc((vv.name || '').split(' ')[0] || 'there')
        const html0 = emailShell('Your private beyondGREEN dashboard', `<p style="font-size:14px;line-height:1.6;margin:0 0 12px">Hi ${first0}, as promised, you now have a private page where you can ${(vv.facility_ids || []).length ? 'follow the credit line in real time: every advance, repayment and fee, the balance owed today and what is still available' : 'see our latest results'}.${vv.show_financials ? ' Our monthly financials and business highlights are posted there as well, so you can review them whenever suits.' : ''}</p>
<p style="font-size:14px;line-height:1.6;margin:0 0 6px"><b>How sign-in works (every visit):</b></p>
<ol style="font-size:14px;line-height:1.7;margin:0 0 14px;padding-left:20px"><li>Enter this email address. We email you a one-time code.</li>${st.require_authenticator ? '<li>Enter the code from your authenticator app. The first time, you scan a QR code to set it up.</li>' : '<li>Enter the code. That is all; there is nothing to install.</li>'}</ol>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0"><tr><td style="border-radius:999px;background:#0b8a4f"><a href="${DR_URL}" style="display:inline-block;padding:13px 28px;color:#fff;text-decoration:none;font-size:15px;font-weight:700">Open my dashboard &rarr;</a></td></tr></table>
<p style="font-size:12.5px;line-height:1.6;margin:0;color:#6b7a71">Access is personal to you and every sign-in is recorded.</p>`)
        const ok0 = await sendMail([vv.email], 'Your private beyondGREEN dashboard', html0)
        if (!ok0) return json({ error: 'The invitation email could not be sent. Please try again.' }, 502)
        await db().from('dr_viewers').update({ invited_at: new Date().toISOString(), invited_by: me }).eq('id', vv.id)
        await audit(me, 'viewer_invited', { dashboard_only: true }, req, { viewer_id: vv.id, email: vv.email })
        return json({ ok: true })
      }
      const html = emailShell(`You have access to the ${st.room_name}`, `<p style="font-size:14px;line-height:1.6;margin:0 0 12px">Hi ${first}, beyondGREEN biotech has given you secure access to its data room${vv.company ? ' for ' + esc(vv.company) : ''}.</p>
<p style="font-size:14px;line-height:1.6;margin:0 0 6px"><b>How sign-in works (every visit):</b></p>
<ol style="font-size:14px;line-height:1.7;margin:0 0 14px;padding-left:20px"><li>Enter this email address. We email you a one-time code.</li>${st.require_authenticator ? '<li>Enter the code from your authenticator app (Google Authenticator, Microsoft Authenticator, Authy or 1Password). The first time, you scan a QR code to set it up.</li>' : '<li>Enter the code. That is all; there is nothing to install.</li>'}<li>The first time, you also accept the confidentiality terms.</li></ol>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0"><tr><td style="border-radius:999px;background:#0b8a4f"><a href="${DR_URL}" style="display:inline-block;padding:13px 28px;color:#fff;text-decoration:none;font-size:15px;font-weight:700">Open the data room &rarr;</a></td></tr></table>
<p style="font-size:12.5px;line-height:1.6;margin:0;color:#6b7a71">Access is personal to you. Every view and download is recorded, and documents carry a watermark with your name and email.${vv.expires_at ? ' Your access ends on ' + esc(new Date(vv.expires_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })) + '.' : ''}</p>`)
      const ok = await sendMail([vv.email], `Your access to the ${st.room_name}`, html)
      if (!ok) return json({ error: 'The invitation email could not be sent. Please try again.' }, 502)
      await db().from('dr_viewers').update({ invited_at: new Date().toISOString(), invited_by: me }).eq('id', vv.id)
      await audit(me, 'viewer_invited', {}, req, { viewer_id: vv.id, email: vv.email })
      return json({ ok: true })
    }
    if (a === 'viewer-revoke') {
      await db().from('dr_viewers').update({ is_active: false }).eq('id', vv.id)
      await revokeSessions(vv.id)
      await audit(me, 'viewer_revoked', {}, req, { viewer_id: vv.id, email: vv.email })
      return json({ ok: true })
    }
    if (a === 'viewer-restore') {
      await db().from('dr_viewers').update({ is_active: true, locked_until: null, failed_count: 0 }).eq('id', vv.id)
      await audit(me, 'viewer_restored', {}, req, { viewer_id: vv.id, email: vv.email })
      return json({ ok: true })
    }
    if (a === 'viewer-reset-2fa') {
      await db().from('dr_viewers').update({ totp_secret_enc: null, totp_enabled_at: null, totp_last_step: null }).eq('id', vv.id)
      await revokeSessions(vv.id)
      await audit(me, 'viewer_authenticator_reset', {}, req, { viewer_id: vv.id, email: vv.email })
      return json({ ok: true })
    }
    if (a === 'viewer-unlock') {
      await db().from('dr_viewers').update({ locked_until: null, failed_count: 0 }).eq('id', vv.id)
      await audit(me, 'viewer_unlocked', {}, req, { viewer_id: vv.id, email: vv.email })
      return json({ ok: true })
    }
    if (a === 'viewer-end-sessions') {
      await revokeSessions(vv.id)
      await audit(me, 'viewer_sessions_ended', {}, req, { viewer_id: vv.id, email: vv.email })
      return json({ ok: true })
    }
    if (a === 'preview') {
      // See exactly what this person sees. Staff previews are labeled in the log and skip the NDA.
      const token = newToken()
      await db().from('dr_sessions').insert({ token_hash: sha(token), viewer_id: vv.id, stage: 'full', preview_by: me, expires_at: new Date(Date.now() + 2 * 3600000).toISOString() })
      await audit(me, 'preview_started', {}, req, { viewer_id: vv.id, email: vv.email })
      return setSessionCookie(json({ ok: true, url: '/dataroom' }), token)
    }
  }

  if (a === 'settings-save') {
    const st = await settings()
    const name = str(b.room_name, 120) || st.room_name
    const nda = String(b.nda_text ?? st.nda_text).slice(0, 20000)
    const changed = nda.trim() !== st.nda_text.trim()
    const requireAuth = typeof b.require_authenticator === 'boolean' ? b.require_authenticator : st.require_authenticator
    const now = new Date().toISOString()
    await db().from('dr_settings').upsert([
      { key: 'room_name', value: name, updated_by: me, updated_at: now },
      { key: 'nda_text', value: nda, updated_by: me, updated_at: now },
      { key: 'nda_version', value: changed ? st.nda_version + 1 : st.nda_version, updated_by: me, updated_at: now },
      { key: 'require_authenticator', value: requireAuth ? 'on' : 'off', updated_by: me, updated_at: now },
    ])
    await audit(me, 'settings_saved', { room_name: name, nda_changed: changed, nda_version: changed ? st.nda_version + 1 : st.nda_version, require_authenticator: requireAuth }, req)
    return json({ ok: true, nda_version: changed ? st.nda_version + 1 : st.nda_version })
  }

  if (a === 'admin-add') {
    const email = str(b.email, 200).toLowerCase()
    if (!/@(beyondgreenbiotech|byndgrn)\.com$/.test(email)) return json({ error: 'Only beyondGREEN staff emails can manage the data room.' }, 400)
    await db().from('dr_admins').upsert({ email, name: str(b.name, 80) || null, scope: b.scope === 'credit' ? 'credit' : 'full' })
    await audit(me, 'manager_added', { email }, req)
    return json({ ok: true })
  }

  return json({ error: 'Not found.' }, 404)
}

