/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Data room - investor / lender side. Sign-in:
 *   1. start        email -> a 6-digit code is emailed (only if the address was invited)
 *   2. verify-code  emailed code -> stage "full" (email code only, the default), or stage "totp" when the
 *                   authenticator step is switched on in NDA & settings
 *   3. verify-totp  authenticator code (first time: scan the QR, then confirm) -> stage "full"
 * Then: nda-accept (first time, and again whenever the NDA text changes), room, file (view/download).
 */
import { NextRequest, NextResponse } from 'next/server'
import QRCode from 'qrcode'
import { PDFDocument, degrees, rgb } from 'pdf-lib'
import { letterheadKit, drawLetterhead, wrap, LH } from '@/lib/letterhead'
import { LETTERHEAD_LOGO_JPG } from '@/lib/letterheadLogo'
import {
  db, json, ipOf, esc, sha, hmac, newToken, sixDigits, safeEq, encrypt, decrypt, newTotpSecret, checkTotp, otpauthUrl,
  logEvent, emailShell, sendMail, settings, loadSession, setSessionCookie, failAttempt, viewerBlocked, allowedFolderIds,
  DR_BUCKET, CODE_MIN, MAX_HOURS, ALERT_TO, ndaPdf, type Viewer,
} from '@/lib/dataroom'
import { computeFacility } from '@/lib/facility'
import { buildReport } from '@/lib/finreport'
import { erpHighlights } from '@/lib/erpHighlights'
import { shippingFootprint, featuredCustomers, shownNews, CERTIFICATIONS } from '@/lib/showcase'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const GENERIC = 'If this email has been invited to the data room, a 6-digit code is on its way. It expires in 10 minutes.'

async function viewerByEmail(email: string): Promise<Viewer | null> {
  const { data } = await db().from('dr_viewers').select('*').ilike('email', email.replace(/[\\%_]/g, m => '\\' + m)).maybeSingle()
  return (data as any) || null
}

async function issueCode(v: Viewer, req: NextRequest) {
  const code = sixDigits()
  await db().from('dr_codes').update({ used_at: new Date().toISOString() }).eq('viewer_id', v.id).is('used_at', null)
  await db().from('dr_codes').insert({ viewer_id: v.id, code_hash: hmac(v.id + ':' + code), expires_at: new Date(Date.now() + CODE_MIN * 60000).toISOString(), ip: ipOf(req) })
  const st = await settings()
  const html = emailShell('Your sign-in code', `<p style="font-size:14px;line-height:1.6;margin:0 0 14px">Hi ${esc((v.name || '').split(' ')[0] || 'there')}, use this code to sign in to the ${esc(st.room_name)}:</p>
<p style="font-size:32px;font-weight:800;letter-spacing:8px;margin:0 0 14px;color:#0b3d24">${code}</p>
<p style="font-size:13px;line-height:1.6;margin:0 0 6px;color:#4b5a51">It expires in ${CODE_MIN} minutes and works once.${st.require_authenticator ? ' After it, you will also enter the code from your authenticator app.' : ''}</p>
<p style="font-size:12px;line-height:1.6;margin:0;color:#7b877f">Requested from IP ${esc(ipOf(req) || 'unknown')}.</p>`)
  return sendMail([v.email], `${code} is your beyondGREEN data room code`, html)
}

// Every copy: a cover page on the beyondGREEN letterhead naming who it was made for, then the
// original pages with a diagonal mark and a footer naming the viewer, time and IP.
async function watermark(bytes: Uint8Array, v: Viewer, ip: string | null, fileName: string) {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const pdf = await PDFDocument.create()
  const k = await letterheadKit(pdf)
  const when = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC'

  // Cover page
  const cover = pdf.addPage([612, 792])
  let y = drawLetterhead(cover, k, `Confidential. Prepared for ${v.email} on ${when}.`)
  const line = (t: string, size = 10, bold = false, color = LH.ink, gap = 6) => {
    for (const l of wrap(t, bold ? k.bold : k.reg, size, 504)) { cover.drawText(l, { x: 54, y: y - size, size, font: bold ? k.bold : k.reg, color }); y -= size * 1.45 }
    y -= gap
  }
  line('CONFIDENTIAL', 9, true, LH.green, 2)
  line(fileName.replace(/\.pdf$/i, ''), 18, true, LH.ink, 18)
  const rows: [string, string][] = [
    ['Prepared for', v.name || v.email], ['Company', v.company || '-'], ['Email', v.email],
    ['Copy made', when], ['IP address', ip || 'unknown'],
  ]
  for (const [a, b] of rows) {
    cover.drawText(a, { x: 54, y: y - 10, size: 9, font: k.bold, color: LH.gray })
    cover.drawText(b, { x: 170, y: y - 10, size: 10, font: k.reg, color: LH.ink })
    y -= 18
  }
  y -= 14
  cover.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 0.5, color: LH.rule }); y -= 18
  line('This document was provided through the beyondGREEN biotech, Inc. secure data room under the confidentiality terms you accepted. It is confidential and for your use only in evaluating an investment in, or financing for, beyondGREEN.', 9.5, false, LH.ink, 8)
  line('This copy is marked to you. Do not copy, forward or share it. Every view and download is recorded. If you received this document in error, please delete it and notify beyondGREEN.', 9.5, false, LH.gray, 0)

  // Original pages, marked
  const pages = await pdf.copyPages(src, src.getPageIndices())
  const big = `CONFIDENTIAL - ${v.email}`
  const foot = `${LH.name}  |  Confidential. Prepared for ${v.name || v.email}${v.company ? ' (' + v.company + ')' : ''}, ${v.email}, ${when}${ip ? ', IP ' + ip : ''}. Do not copy or share.`
  for (const page of pages) {
    pdf.addPage(page)
    const { width, height } = page.getSize()
    const size = Math.max(14, Math.min(34, width / 22))
    const tw = k.bold.widthOfTextAtSize(big, size)
    const ang = Math.atan2(height, width)
    page.drawText(big, {
      x: width / 2 - (tw / 2) * Math.cos(ang), y: height / 2 - (tw / 2) * Math.sin(ang),
      size, font: k.bold, color: rgb(0.75, 0.1, 0.1), opacity: 0.13, rotate: degrees((ang * 180) / Math.PI),
    })
    const fs = 6.5
    let text = foot
    while (k.reg.widthOfTextAtSize(text, fs) > width - 24 && text.length > 20) text = text.slice(0, -2)
    page.drawText(text, { x: 12, y: 8, size: fs, font: k.reg, color: rgb(0.42, 0.45, 0.5), opacity: 0.95 })
  }
  pdf.setTitle(`${fileName} (Confidential - ${v.email})`)
  pdf.setAuthor('beyondGREEN biotech, Inc.')
  pdf.setSubject(`beyondGREEN data room copy for ${v.email} at ${when}`)
  return pdf.save()
}

export async function GET(req: NextRequest, { params }: { params: { action: string } }) {
  const a = params.action
  if (a === 'logo') {
    // Letterhead logo for the sign-in page and emails (kept in code so no binary asset is needed).
    return new NextResponse(Buffer.from(LETTERHEAD_LOGO_JPG, 'base64'), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } })
  }
  if (a === 'preview-link') {
    // A staff-made, time-limited link that opens a read-only preview of one person's page, no sign-in.
    const t = req.nextUrl.searchParams.get('t') || ''
    const bad = () => new NextResponse('This preview link has expired or was turned off. Ask beyondGREEN for a new one.', { status: 410, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } })
    if (t.length < 30) return bad()
    const { data: l } = await db().from('dr_preview_links').select('*').eq('token_hash', sha(t)).maybeSingle()
    const ll = l as any
    if (!ll || ll.revoked_at || new Date(ll.expires_at).getTime() < Date.now()) return bad()
    const token = newToken()
    await db().from('dr_sessions').insert({ token_hash: sha(token), viewer_id: ll.viewer_id, stage: 'full', preview_by: 'preview link by ' + (ll.created_by || 'staff'), expires_at: new Date(Math.min(Date.now() + 2 * 3600000, new Date(ll.expires_at).getTime())).toISOString() })
    await db().from('dr_preview_links').update({ open_count: (ll.open_count || 0) + 1, last_opened_at: new Date().toISOString() }).eq('id', ll.id)
    await logEvent({ viewer_id: ll.viewer_id, event: 'preview_link_opened', details: { link: ll.id }, actor: 'preview link by ' + (ll.created_by || 'staff') }, req)
    const res = NextResponse.redirect(new URL('/dataroom' + (ll.report_id ? '?report=' + ll.report_id : ''), req.url), 302)
    res.headers.set('Cache-Control', 'no-store'); res.headers.set('Referrer-Policy', 'no-referrer')
    return setSessionCookie(res as any, token)
  }

  const sess = await loadSession(req)

  if (a === 'me') {
    const st = await settings()
    if (!sess) return json({ stage: 'signed-out', room_name: st.room_name, require_authenticator: st.require_authenticator })
    const { s, v } = sess
    if (!st.require_authenticator && (s.stage === 'totp' || s.stage === 'totp_setup')) {
      // Their emailed code was already verified; the authenticator step no longer applies.
      const now = new Date()
      await db().from('dr_sessions').update({ stage: 'full', pending_totp_enc: null, last_seen_at: now.toISOString(), expires_at: new Date(now.getTime() + MAX_HOURS * 3600000).toISOString() }).eq('id', s.id)
      await db().from('dr_viewers').update({ failed_count: 0, locked_until: null, last_login_at: now.toISOString() }).eq('id', v.id)
      await logEvent({ viewer_id: v.id, email: v.email, event: 'login', details: { email_code_only: true } }, req)
      s.stage = 'full'
    }
    // People who only see a credit line dashboard (no documents) skip the document NDA.
    const docs = v.show_documents !== false
    const needNda = docs && !s.preview_by && (!v.nda_accepted_at || (v.nda_version || 0) < st.nda_version)
    return json({
      show_documents: docs, has_facility: !!(v.facility_ids && v.facility_ids.length), show_financials: !!v.show_financials,
      stage: s.stage, preview: !!s.preview_by, room_name: st.room_name, require_authenticator: st.require_authenticator,
      viewer: { name: v.name, email: v.email, company: v.company },
      totp_enrolled: !!v.totp_enabled_at,
      nda_required: s.stage === 'full' && needNda, nda_text: s.stage === 'full' && needNda ? st.nda_text : null, nda_version: st.nda_version,
      session_ends: s.expires_at,
    })
  }

  if (!sess || sess.s.stage !== 'full') return json({ error: 'Please sign in.' }, 401)
  const { s, v } = sess
  const st = await settings()
  const docs = v.show_documents !== false
  if (docs && !s.preview_by && (!v.nda_accepted_at || (v.nda_version || 0) < st.nda_version)) return json({ error: 'Please accept the confidentiality terms first.', nda_required: true }, 403)
  const actor = s.preview_by ? 'staff preview: ' + s.preview_by : null

  if (a === 'facility') {
    const ids = (v.facility_ids || []).filter(Boolean)
    if (!ids.length) return json({ facilities: [] })
    const [{ data: fac }, { data: ent }] = await Promise.all([
      db().from('dr_facilities').select('id,name,lender_name,limit_amount,fee_pct,fee_period_months,advance_rate_pct,repayment_terms,note_to_viewer,updated_at').in('id', ids).eq('is_active', true),
      db().from('dr_facility_entries').select('id,facility_id,entry_date,kind,amount,memo,reference,updated_at').in('facility_id', ids).eq('is_active', true).order('entry_date'),
    ])
    const out = ((fac || []) as any[]).map(f => {
      const e = ((ent || []) as any[]).filter(x => x.facility_id === f.id)
      const last = [f.updated_at, ...e.map(x => x.updated_at)].filter(Boolean).sort().pop() || null
      return { facility: f, summary: computeFacility(f, e), updated_at: last }
    })
    await logEvent({ viewer_id: v.id, email: v.email, event: 'facility_opened', actor }, req)
    return json({ facilities: out })
  }

  if (a === 'financials') {
    if (!v.show_financials) return json({ error: 'Not found.' }, 404)
    // Staff previews may open a draft (?report=id); investors only ever see published reports.
    const want = req.nextUrl.searchParams.get('report') || ''
    const { data: reps } = await db().from('dr_fin_reports').select('id,period_end,title,note,wins,status,published_at,file_name,file_size,updated_at').eq('is_active', true).order('period_end', { ascending: false })
    const all = (reps || []) as any[]
    const list = all.filter(r => r.status === 'published' || (s.preview_by && r.id === want))
    const rep = list.find(r => r.id === want) || list.find(r => r.status === 'published') || null
    if (!rep) return json({ reports: [], report: null })
    const { data: months } = await db().from('dr_fin_months').select('month,revenue,cogs,opex,other_income,net_income').order('month')
    const [report, erp] = await Promise.all([Promise.resolve(buildReport((months || []) as any[], rep.period_end)), erpHighlights().catch(() => null)])
    await logEvent({ viewer_id: v.id, email: v.email, event: 'report_opened', details: { report: rep.id, period_end: rep.period_end }, actor }, req)
    return json({ reports: list.map(r => ({ id: r.id, period_end: r.period_end, title: r.title, status: r.status })), report: { ...rep, data: report }, erp })
  }

  if (a === 'showcase') {
    if (!v.show_financials) return json({ error: 'Not found.' }, 404)
    const [ship, featured, news] = await Promise.all([shippingFootprint().catch(() => null), featuredCustomers().catch(() => []), shownNews().catch(() => [])])
    await logEvent({ viewer_id: v.id, email: v.email, event: 'showcase_opened', actor }, req)
    return json({
      shipping: ship && ship.state_count >= 3 ? ship : null,
      featured: (featured as any[]).map(f => ({ id: f.id, name: f.name, logo: f.logo, since: f.since, blurb: f.blurb })),
      news, certifications: CERTIFICATIONS,
    })
  }

  if (a === 'report-file') {
    if (!v.show_financials) return json({ error: 'Not found.' }, 404)
    const id = req.nextUrl.searchParams.get('id') || ''
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Not found.' }, 404)
    const { data: r } = await db().from('dr_fin_reports').select('id,status,file_path,file_name,is_active').eq('id', id).maybeSingle()
    const rr = r as any
    if (!rr || !rr.is_active || !rr.file_path || (rr.status !== 'published' && !s.preview_by)) return json({ error: 'Not found.' }, 404)
    const { data: signed } = await db().storage.from(DR_BUCKET).createSignedUrl(rr.file_path, 60, { download: rr.file_name || 'beyondGREEN report' })
    if (!signed?.signedUrl) return json({ error: 'Could not open the file. Please try again.' }, 500)
    await logEvent({ viewer_id: v.id, email: v.email, event: 'download', file_name: rr.file_name, details: { report: rr.id }, actor }, req)
    const res = NextResponse.redirect(signed.signedUrl, 302)
    res.headers.set('Cache-Control', 'no-store'); res.headers.set('Referrer-Policy', 'no-referrer')
    return res
  }

  if (!docs && a !== 'nda-pdf') return json({ error: 'Not found.' }, 404)

  if (a === 'room') {
    const allowed = await allowedFolderIds(v)
    const [{ data: folders }, { data: files }] = await Promise.all([
      db().from('dr_folders').select('id,name,parent_id,sort').eq('is_active', true).order('sort').order('name'),
      db().from('dr_files').select('id,folder_id,name,size_bytes,mime,allow_download,description,created_at,sort').eq('is_active', true).order('sort').order('name'),
    ])
    const fol = ((folders || []) as any[]).filter(f => !allowed || allowed.has(f.id))
    const ok = new Set(fol.map(f => f.id))
    const fil = ((files || []) as any[]).filter(f => f.folder_id ? ok.has(f.folder_id) : !allowed)
      .map(f => ({ id: f.id, folder_id: f.folder_id, name: f.name, size: f.size_bytes, mime: f.mime, description: f.description, added: f.created_at, can_download: !!(f.allow_download && v.can_download) }))
    await logEvent({ viewer_id: v.id, email: v.email, event: 'room_opened', actor }, req)
    return json({ room_name: st.room_name, folders: fol, files: fil })
  }

  if (a === 'nda-pdf') {
    const { data: full } = await db().from('dr_viewers').select('*').eq('id', v.id).maybeSingle()
    const f = full as any
    if (!f?.nda_accepted_at) return json({ error: 'No signed NDA yet.' }, 404)
    const bytes = await ndaPdf(f)
    await logEvent({ viewer_id: v.id, email: v.email, event: 'nda_downloaded', actor }, req)
    return new NextResponse(Buffer.from(bytes), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="beyondGREEN-NDA-signed.pdf"', 'Cache-Control': 'no-store' } })
  }

  if (a === 'file') {
    const id = req.nextUrl.searchParams.get('id') || ''
    const mode = req.nextUrl.searchParams.get('mode') === 'download' ? 'download' : 'view'
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Not found.' }, 404)
    const { data: f } = await db().from('dr_files').select('id,folder_id,name,storage_path,mime,allow_download,watermark,is_active').eq('id', id).maybeSingle()
    const ff = f as any
    const allowed = await allowedFolderIds(v)
    if (!ff || !ff.is_active || (allowed && (!ff.folder_id || !allowed.has(ff.folder_id)))) {
      await logEvent({ viewer_id: v.id, email: v.email, event: 'denied', file_id: id, details: { mode }, actor }, req)
      return json({ error: 'Not found.' }, 404)
    }
    const isPdf = /pdf/i.test(ff.mime || '') || /\.pdf$/i.test(ff.name)
    const isImg = /^image\//i.test(ff.mime || '')
    if (mode === 'download' && !(ff.allow_download && v.can_download)) {
      await logEvent({ viewer_id: v.id, email: v.email, event: 'denied', file_id: ff.id, file_name: ff.name, folder_id: ff.folder_id, details: { mode, reason: 'view only' }, actor }, req)
      return json({ error: 'This file is view only.' }, 403)
    }
    if (mode === 'view' && !isPdf && !isImg && !(ff.allow_download && v.can_download)) return json({ error: 'This file type cannot be previewed. Ask beyondGREEN for a PDF copy.' }, 415)

    const store = db().storage.from(DR_BUCKET)
    let path = ff.storage_path as string
    if (isPdf && ff.watermark) {
      const { data: blob, error } = await store.download(ff.storage_path)
      if (error || !blob) return json({ error: 'Could not open the file. Please try again.' }, 500)
      let out: Uint8Array
      try { out = await watermark(new Uint8Array(await blob.arrayBuffer()), v, ipOf(req), ff.name) } catch { return json({ error: 'Could not prepare this PDF. Please contact beyondGREEN.' }, 500) }
      // Personal copy in a temp folder; reached only through a 60-second link.
      path = `_wm/${sha(s.id + ff.id + Date.now()).slice(0, 32)}.pdf`
      const up = await store.upload(path, out, { contentType: 'application/pdf', upsert: true })
      if (up.error) return json({ error: 'Could not prepare this PDF. Please try again.' }, 500)
      // Best effort: clear personal copies older than 15 minutes.
      const { data: old } = await store.list('_wm', { limit: 100, sortBy: { column: 'created_at', order: 'asc' } })
      const stale = ((old || []) as any[]).filter(o => o.created_at && Date.now() - new Date(o.created_at).getTime() > 15 * 60000).map(o => '_wm/' + o.name)
      if (stale.length) await store.remove(stale)
    }
    const { data: signed } = await store.createSignedUrl(path, 60, mode === 'download' ? { download: ff.name } : undefined)
    if (!signed?.signedUrl) return json({ error: 'Could not open the file. Please try again.' }, 500)
    await logEvent({ viewer_id: v.id, email: v.email, event: mode === 'download' ? 'download' : 'view', file_id: ff.id, file_name: ff.name, folder_id: ff.folder_id, details: { watermarked: isPdf && ff.watermark }, actor }, req)
    const r = NextResponse.redirect(signed.signedUrl + (mode === 'view' && isPdf ? '#toolbar=0&navpanes=0' : ''), 302)
    r.headers.set('Cache-Control', 'no-store')
    r.headers.set('Referrer-Policy', 'no-referrer')
    return r
  }

  return json({ error: 'Not found.' }, 404)
}

export async function POST(req: NextRequest, { params }: { params: { action: string } }) {
  const a = params.action
  const body = await req.json().catch(() => ({} as any))

  if (a === 'start') {
    const email = String(body.email || '').trim().toLowerCase().slice(0, 200)
    if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address.' }, 400)
    const v = email === 'staff-preview@beyondgreenbiotech.com' ? null : await viewerByEmail(email)   // internal preview record never signs in
    const blocked = viewerBlocked(v)
    if (!v || blocked) {
      await logEvent({ viewer_id: v?.id || null, email, event: 'start_refused', details: { reason: blocked || 'not invited' } }, req)
      // Same answer either way, so nobody can test which emails have access.
      return setSessionCookie(json({ ok: true, message: GENERIC }), null)
    }
    // At most 5 codes per 15 minutes per person.
    const since = new Date(Date.now() - 15 * 60000).toISOString()
    const { count } = await db().from('dr_codes').select('id', { count: 'exact', head: true }).eq('viewer_id', v.id).gte('created_at', since)
    if ((count || 0) >= 5) return json({ error: 'Too many codes were requested. Please wait 15 minutes and try again.' }, 429)
    const token = newToken()
    await db().from('dr_sessions').insert({ token_hash: sha(token), viewer_id: v.id, stage: 'code', ip: ipOf(req), ua: (req.headers.get('user-agent') || '').slice(0, 300), expires_at: new Date(Date.now() + 20 * 60000).toISOString() })
    const sent = await issueCode(v, req)
    await logEvent({ viewer_id: v.id, email: v.email, event: 'code_sent', details: { delivered: sent } }, req)
    return setSessionCookie(json({ ok: true, message: GENERIC }), token)
  }

  if (a === 'logout') {
    const sess = await loadSession(req)
    if (sess) {
      await db().from('dr_sessions').update({ revoked_at: new Date().toISOString() }).eq('id', sess.s.id)
      await logEvent({ viewer_id: sess.v.id, email: sess.v.email, event: 'logout', actor: sess.s.preview_by ? 'staff preview: ' + sess.s.preview_by : null }, req)
    }
    return setSessionCookie(json({ ok: true }), null)
  }

  const sess = await loadSession(req)
  if (!sess) return json({ error: 'Your sign-in expired. Please start again.', restart: true }, 401)
  const { s, v } = sess

  if (a === 'verify-code') {
    if (s.stage !== 'code') return json({ error: 'Please start again.', restart: true }, 400)
    const code = String(body.code || '').replace(/\D/g, '')
    const { data: c } = await db().from('dr_codes').select('id,code_hash,expires_at,used_at,attempts').eq('viewer_id', v.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
    const cc = c as any
    if (!cc || cc.used_at || new Date(cc.expires_at).getTime() < Date.now() || cc.attempts >= 5) return json({ error: 'That code expired. Please request a new one.', restart: true }, 400)
    if (code.length !== 6 || !safeEq(hmac(v.id + ':' + code), cc.code_hash)) {
      await db().from('dr_codes').update({ attempts: cc.attempts + 1 }).eq('id', cc.id)
      const locked = await failAttempt(v, req, 'email_code')
      return json({ error: locked ? 'Too many wrong codes. Access is locked for 30 minutes.' : 'That code is not right. Please check the email and try again.', restart: locked }, 400)
    }
    await db().from('dr_codes').update({ used_at: new Date().toISOString() }).eq('id', cc.id)
    const st = await settings()
    if (!st.require_authenticator) {
      // Email code only: the verified code is the sign-in.
      const now = new Date()
      const first = !v.last_login_at
      await db().from('dr_viewers').update({ failed_count: 0, locked_until: null, last_login_at: now.toISOString() }).eq('id', v.id)
      await db().from('dr_sessions').update({ stage: 'full', pending_totp_enc: null, last_seen_at: now.toISOString(), expires_at: new Date(now.getTime() + MAX_HOURS * 3600000).toISOString() }).eq('id', s.id)
      await logEvent({ viewer_id: v.id, email: v.email, event: 'login', details: { email_code_only: true } }, req)
      if (first) {
        await sendMail([ALERT_TO], `Data room: first sign-in by ${v.name || v.email}`, emailShell('First sign-in', `<p style="font-size:14px;line-height:1.6;margin:0"><b>${esc(v.name || v.email)}</b>${v.company ? ' (' + esc(v.company) + ')' : ''} signed in to the data room for the first time. IP: ${esc(ipOf(req) || 'unknown')}.</p>`))
      }
      return json({ ok: true, next: 'room' })
    }
    if (v.totp_enabled_at && v.totp_secret_enc) {
      await db().from('dr_sessions').update({ stage: 'totp' }).eq('id', s.id)
      await logEvent({ viewer_id: v.id, email: v.email, event: 'email_code_ok' }, req)
      return json({ ok: true, next: 'totp' })
    }
    const secret = newTotpSecret()
    await db().from('dr_sessions').update({ stage: 'totp_setup', pending_totp_enc: encrypt(secret) }).eq('id', s.id)
    await logEvent({ viewer_id: v.id, email: v.email, event: 'email_code_ok', details: { authenticator_setup: true } }, req)
    const url = otpauthUrl(secret, v.email)
    return json({ ok: true, next: 'setup', secret, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) })
  }

  if (a === 'setup-info') {
    if (s.stage !== 'totp_setup' || !s.pending_totp_enc) return json({ error: 'Please start again.', restart: true }, 400)
    const secret = decrypt(s.pending_totp_enc)
    return json({ secret, qr: await QRCode.toDataURL(otpauthUrl(secret, v.email), { margin: 1, width: 220 }) })
  }

  if (a === 'verify-totp') {
    if (s.stage !== 'totp' && s.stage !== 'totp_setup') return json({ error: 'Please start again.', restart: true }, 400)
    const setup = s.stage === 'totp_setup'
    const secret = setup ? (s.pending_totp_enc ? decrypt(s.pending_totp_enc) : '') : (v.totp_secret_enc ? decrypt(v.totp_secret_enc) : '')
    if (!secret) return json({ error: 'Please start again.', restart: true }, 400)
    const step = checkTotp(secret, String(body.code || ''), setup ? null : v.totp_last_step)
    if (step == null) {
      const locked = await failAttempt(v, req, 'authenticator')
      return json({ error: locked ? 'Too many wrong codes. Access is locked for 30 minutes.' : 'That authenticator code is not right. Use the current 6-digit code in your app.', restart: locked }, 400)
    }
    const now = new Date()
    const first = !v.totp_enabled_at
    await db().from('dr_viewers').update({
      ...(setup ? { totp_secret_enc: encrypt(secret), totp_enabled_at: now.toISOString() } : {}),
      totp_last_step: step, failed_count: 0, locked_until: null, last_login_at: now.toISOString(),
    }).eq('id', v.id)
    await db().from('dr_sessions').update({ stage: 'full', pending_totp_enc: null, last_seen_at: now.toISOString(), expires_at: new Date(now.getTime() + MAX_HOURS * 3600000).toISOString() }).eq('id', s.id)
    await logEvent({ viewer_id: v.id, email: v.email, event: 'login', details: { authenticator_setup: setup } }, req)
    if (first) {
      await sendMail([ALERT_TO], `Data room: first sign-in by ${v.name || v.email}`, emailShell('First sign-in', `<p style="font-size:14px;line-height:1.6;margin:0"><b>${esc(v.name || v.email)}</b>${v.company ? ' (' + esc(v.company) + ')' : ''} signed in to the data room for the first time and set up their authenticator. IP: ${esc(ipOf(req) || 'unknown')}.</p>`))
    }
    return json({ ok: true })
  }

  if (a === 'nda-accept') {
    if (s.stage !== 'full') return json({ error: 'Please sign in.' }, 401)
    if (s.preview_by) return json({ ok: true })
    const name = String(body.full_name || '').trim().slice(0, 120)
    if (body.agree !== true || name.length < 3) return json({ error: 'Type your full name and check the box to accept.' }, 400)
    const st = await settings()
    await db().from('dr_viewers').update({ nda_accepted_at: new Date().toISOString(), nda_ip: ipOf(req), nda_version: st.nda_version, nda_name: name, nda_text_snapshot: st.nda_text }).eq('id', v.id)
    await logEvent({ viewer_id: v.id, email: v.email, event: 'nda_accepted', details: { version: st.nda_version, typed_name: name, text_sha256: sha(st.nda_text) } }, req)
    return json({ ok: true })
  }

  return json({ error: 'Not found.' }, 404)
}
