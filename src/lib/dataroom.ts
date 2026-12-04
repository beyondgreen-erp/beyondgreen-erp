/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Secure data room (investors and lenders) - shared server helpers.
 *
 * Security model
 * - Every dr_* table has RLS on with no policies: only this server code (service role) can read it.
 * - Files live in the private "dataroom" bucket. Nobody gets a permanent link; each view or download
 *   is checked, logged, watermarked (PDFs) and served through a signed URL that expires in 60 seconds.
 * - Sign-in is two factors every time: a one-time code emailed to the invited address, then a
 *   6-digit code from an authenticator app (set up on first sign-in). Sessions end after 30 minutes
 *   idle or 8 hours total. 8 wrong codes lock the account for 30 minutes.
 * - The audit log (dr_events) is append-only at the database level.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto'
import { createSupabaseAdminClient } from '@/lib/supabaseAdmin'
import { letterheadDocument, LH } from '@/lib/letterhead'

export const DR_COOKIE = 'bg_dr'
export const DR_BUCKET = 'dataroom'
export const IDLE_MIN = 30
export const MAX_HOURS = 8
export const CODE_MIN = 10
export const MAX_FAILS = 8
export const LOCK_MIN = 30
export const DR_URL = 'https://portal.byndgrn.com/dataroom'
export const RESEND_API_KEY = process.env.RESEND_API_KEY
export const FROM_EMAIL = process.env.FROM_EMAIL || 'erp@beyondgreenbiotech.com'
export const ALERT_TO = 'rudyp@beyondgreenbiotech.com'

export const db = () => createSupabaseAdminClient()
const secret = () => process.env.SUPABASE_SERVICE_ROLE_KEY || ''

export const json = (d: any, status = 200) => {
  const r = NextResponse.json(d, { status })
  r.headers.set('Cache-Control', 'no-store')
  r.headers.set('X-Robots-Tag', 'noindex, nofollow')
  return r
}
export const ipOf = (req: NextRequest) => (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null
export const uaOf = (req: NextRequest) => (req.headers.get('user-agent') || '').slice(0, 300) || null
export const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const hmac = (s: string) => createHmac('sha256', 'dr:' + secret()).update(s).digest('hex')
export const newToken = () => randomBytes(32).toString('base64url')
export const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
export function safeEq(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// ── authenticator secret, encrypted at rest (AES-256-GCM) ────────────────────
const encKey = () => createHash('sha256').update('dr-totp-v1:' + secret()).digest()
export function encrypt(plain: string) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', encKey(), iv)
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return [iv, c.getAuthTag(), body].map(b => b.toString('base64url')).join('.')
}
export function decrypt(blob: string) {
  const [iv, tag, body] = blob.split('.').map(s => Buffer.from(s, 'base64url'))
  const d = createDecipheriv('aes-256-gcm', encKey(), iv)
  d.setAuthTag(tag)
  return Buffer.concat([d.update(body), d.final()]).toString('utf8')
}

// ── TOTP (RFC 6238, SHA-1, 30 s, 6 digits) ────────────────────────────────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function base32(buf: Buffer) {
  let bits = 0, val = 0, out = ''
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5 } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31]
  return out
}
export function unbase32(s: string) {
  const clean = s.replace(/=+$/, '').replace(/\s/g, '').toUpperCase()
  let bits = 0, val = 0
  const out: number[] = []
  for (const ch of clean) { const i = B32.indexOf(ch); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8 } }
  return Buffer.from(out)
}
export function hotp(key: Buffer, counter: number) {
  const msg = Buffer.alloc(8)
  msg.writeUInt32BE(Math.floor(counter / 2 ** 32), 0)
  msg.writeUInt32BE(counter >>> 0, 4)
  const h = createHmac('sha1', key).update(msg).digest()
  const o = h[h.length - 1] & 15
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
  return String(n % 1_000_000).padStart(6, '0')
}
export const newTotpSecret = () => base32(randomBytes(20))
/** Returns the matched time step (to block replays) or null. Allows one step of clock drift. */
export function checkTotp(secretB32: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  const c = String(code || '').replace(/\D/g, '')
  if (c.length !== 6) return null
  const key = unbase32(secretB32)
  const step = Math.floor(now / 30000)
  for (const s of [step, step - 1, step + 1]) {
    if (lastStep != null && s <= lastStep) continue
    if (safeEq(hotp(key, s), c)) return s
  }
  return null
}
export const otpauthUrl = (secretB32: string, email: string) =>
  `otpauth://totp/${encodeURIComponent('beyondGREEN Data Room:' + email)}?secret=${secretB32}&issuer=${encodeURIComponent('beyondGREEN Data Room')}&algorithm=SHA1&digits=6&period=30`

// ── audit log ─────────────────────────────────────────────────────────────────
export async function logEvent(e: { viewer_id?: string | null; email?: string | null; event: string; file_id?: string | null; file_name?: string | null; folder_id?: string | null; details?: any; actor?: string | null }, req?: NextRequest) {
  try {
    await db().from('dr_events').insert({ ...e, ip: req ? ipOf(req) : null, ua: req ? uaOf(req) : null })
  } catch { /* logging must never break the request */ }
}

// ── email ─────────────────────────────────────────────────────────────────────
export function emailShell(title: string, inner: string) {
  const logo = 'https://portal.byndgrn.com/letterhead-logo.png'
  return `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:Arial,Helvetica,sans-serif;color:#1F2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="580" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:6px;border:1px solid #e3e8e5">
<tr><td style="padding:24px 32px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td valign="top"><img src="${logo}" width="150" alt="beyondGREEN biotech" style="display:block;width:150px;height:auto;border:0"></td>
<td valign="top" align="right" style="font-size:11px;line-height:1.55;color:#6B7280"><b style="color:#1F2937;letter-spacing:1.5px;font-size:11.5px">${LH.name}</b><br>${LH.street}<br>${LH.city}<br><span style="color:#2ABF06">${LH.web}</span></td>
</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px"><tr><td width="49%" style="border-top:3px solid #2ABF06;font-size:0;line-height:0">&nbsp;</td><td width="2%"></td><td width="49%" style="border-top:1px solid #D1D5DB;font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>
<tr><td style="padding:24px 32px 8px"><p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:1.5px;color:#2ABF06">SECURE DATA ROOM</p><h1 style="margin:0 0 14px;font-size:21px;color:#1F2937">${esc(title)}</h1>${inner}</td></tr>
<tr><td style="padding:10px 32px 4px;font-size:11.5px;color:#7b877f;line-height:1.5">Never share your codes with anyone, including beyondGREEN staff. If you did not expect this message, you can ignore it.</td></tr>
<tr><td style="padding:14px 32px 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="border-top:1px solid #E5E7EB;padding-top:12px;font-size:10px;color:#6B7280;text-align:center;letter-spacing:.5px"><b style="color:#1F2937;letter-spacing:1.5px">${LH.name}</b> &nbsp;&nbsp; ${LH.street}, ${LH.cityShort} &nbsp;&nbsp; <span style="color:#2ABF06">${LH.web}</span></td></tr></table></td></tr>
</table></td></tr></table></body></html>`
}
export async function sendMail(to: string[], subject: string, html: string): Promise<boolean> {
  if (!RESEND_API_KEY || !to.length) return false
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `beyondGREEN Data Room <${FROM_EMAIL}>`, to, subject, html }),
    })
    return r.ok
  } catch { return false }
}

// ── settings ──────────────────────────────────────────────────────────────────
export async function settings() {
  const { data } = await db().from('dr_settings').select('key,value')
  const m: Record<string, any> = {}
  for (const r of (data || []) as any[]) m[r.key] = r.value
  // require_authenticator: "on" adds the authenticator-app step after the emailed code; "off" (default) signs people in with the emailed code only.
  const auth = String(m.require_authenticator ?? 'off').replace(/"/g, '').trim().toLowerCase() === 'on'
  return { room_name: String(m.room_name || 'beyondGREEN Data Room'), nda_text: String(m.nda_text || ''), nda_version: Number(m.nda_version || 1), require_authenticator: auth }
}

// ── viewer session ────────────────────────────────────────────────────────────
export type Viewer = {
  id: string; email: string; name: string | null; company: string | null; kind: string | null
  folder_ids: string[] | null; can_download: boolean; expires_at: string | null; is_active: boolean
  totp_secret_enc: string | null; totp_enabled_at: string | null; totp_last_step: number | null
  nda_accepted_at: string | null; nda_version: number | null; failed_count: number; locked_until: string | null
  last_login_at?: string | null
  facility_ids?: string[] | null; show_documents?: boolean; show_financials?: boolean
}
export type Session = { id: string; viewer_id: string; stage: string; pending_totp_enc: string | null; preview_by: string | null; created_at: string; last_seen_at: string; expires_at: string }
const V_COLS = 'id,email,name,company,kind,folder_ids,can_download,expires_at,is_active,totp_secret_enc,totp_enabled_at,totp_last_step,nda_accepted_at,nda_version,failed_count,locked_until,last_login_at,facility_ids,show_documents,show_financials'

export function viewerBlocked(v: Viewer | null): string | null {
  if (!v || !v.is_active) return 'no-access'
  if (v.expires_at && new Date(v.expires_at).getTime() < Date.now()) return 'expired'
  if (v.locked_until && new Date(v.locked_until).getTime() > Date.now()) return 'locked'
  return null
}

export async function loadSession(req: NextRequest): Promise<{ s: Session; v: Viewer } | null> {
  const tok = req.cookies.get(DR_COOKIE)?.value
  if (!tok || tok.length < 30) return null
  const { data: s } = await db().from('dr_sessions').select('id,viewer_id,stage,pending_totp_enc,preview_by,created_at,last_seen_at,expires_at,revoked_at').eq('token_hash', sha(tok)).maybeSingle()
  const ss = s as any
  if (!ss || ss.revoked_at) return null
  const now = Date.now()
  if (new Date(ss.expires_at).getTime() < now) return null
  if (now - new Date(ss.last_seen_at).getTime() > IDLE_MIN * 60000) return null
  const { data: v } = await db().from('dr_viewers').select(V_COLS).eq('id', ss.viewer_id).maybeSingle()
  const vv = v as any as Viewer
  if (!ss.preview_by && viewerBlocked(vv)) return null
  if (now - new Date(ss.last_seen_at).getTime() > 60000) await db().from('dr_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', ss.id)
  return { s: ss, v: vv }
}

export function setSessionCookie(res: NextResponse, token: string | null) {
  if (token) res.cookies.set(DR_COOKIE, token, { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: MAX_HOURS * 3600 })
  else res.cookies.set(DR_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 0 })
  return res
}

export async function revokeSessions(viewerId: string) {
  await db().from('dr_sessions').update({ revoked_at: new Date().toISOString() }).eq('viewer_id', viewerId).is('revoked_at', null)
}

/** Counts a failed code. Locks the account (and ends its sessions) at MAX_FAILS. */
export async function failAttempt(v: Viewer, req: NextRequest, what: string) {
  const n = (v.failed_count || 0) + 1
  const lock = n >= MAX_FAILS
  await db().from('dr_viewers').update({ failed_count: lock ? 0 : n, locked_until: lock ? new Date(Date.now() + LOCK_MIN * 60000).toISOString() : v.locked_until }).eq('id', v.id)
  await logEvent({ viewer_id: v.id, email: v.email, event: lock ? 'locked' : 'failed_' + what, details: { attempts: n } }, req)
  if (lock) {
    await revokeSessions(v.id)
    await sendMail([ALERT_TO], `Data room: ${v.email} locked after ${MAX_FAILS} wrong codes`, emailShell('Account locked', `<p style="font-size:14px;line-height:1.6;margin:0 0 10px"><b>${esc(v.name || v.email)}</b> (${esc(v.email)}) entered ${MAX_FAILS} wrong codes. Their access is locked for ${LOCK_MIN} minutes and all their sessions were ended.</p><p style="font-size:14px;line-height:1.6;margin:0">IP: ${esc(ipOf(req) || 'unknown')}. If this was not them, deactivate the viewer in the ERP data room.</p>`))
  }
  return lock
}

/** Folders a viewer may open (null = all). */
export async function allowedFolderIds(v: Viewer): Promise<Set<string> | null> {
  if (!v.folder_ids || !v.folder_ids.length) return null
  // Access to a folder includes its subfolders.
  const { data } = await db().from('dr_folders').select('id,parent_id').eq('is_active', true)
  const kids: Record<string, string[]> = {}
  for (const f of (data || []) as any[]) if (f.parent_id) (kids[f.parent_id] ||= []).push(f.id)
  const out = new Set<string>()
  const walk = (id: string) => { if (out.has(id)) return; out.add(id); (kids[id] || []).forEach(walk) }
  v.folder_ids.forEach(walk)
  return out
}

// ── signed NDA on letterhead ──────────────────────────────────────────────────
export async function ndaPdf(v: any): Promise<Uint8Array> {
  const st = await settings()
  const text = String(v.nda_text_snapshot || st.nda_text)
  const when = v.nda_accepted_at ? new Date(v.nda_accepted_at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : ''
  const doc = await letterheadDocument([
    { text: 'CONFIDENTIALITY AGREEMENT - DATA ROOM ACCESS', bold: true, size: 13, gapAfter: 4 },
    { text: `Version ${v.nda_version || st.nda_version}`, size: 8.5, color: LH.gray, gapAfter: 14 },
    { text: text.replace(/^CONFIDENTIALITY AGREEMENT\s*\n+/i, ''), size: 9.5, gapAfter: 18 },
    { text: 'ACCEPTED ELECTRONICALLY', bold: true, size: 9, color: LH.green, gapAfter: 4 },
    { text: `Signed by (typed name): ${v.nda_name || '-'}`, size: 10, gapAfter: 0 },
    { text: `Email: ${v.email}`, size: 10, gapAfter: 0 },
    { text: `Company: ${v.company || '-'}`, size: 10, gapAfter: 0 },
    { text: `Date and time: ${when}`, size: 10, gapAfter: 0 },
    { text: `IP address: ${v.nda_ip || 'unknown'}`, size: 10, gapAfter: 10 },
    { text: 'The signer verified their email with a one-time code and their identity with an authenticator app before accepting. This record was generated by the beyondGREEN data room.', size: 8, color: LH.gray },
  ], `Signed electronically by ${v.nda_name || v.email} (${v.email}) on ${when}.`)
  doc.setTitle('beyondGREEN Data Room - Signed Confidentiality Agreement')
  doc.setAuthor('beyondGREEN biotech, Inc.')
  return doc.save()
}
