// Shared server helpers for the client portal self-service features
// (sign-up, onboarding, order requests, projects, quotes, bookings, documents).
// The original /api/portal/[action] route keeps its own copies of the basics; this module
// is used by /api/portal/self/[action] so the two can evolve without stepping on each other.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'
import { randomUUID } from 'crypto'
import { loadTeamCopySettings, logTeamCopy, externalOf, stripCustomerOnlyLinks } from '@/lib/teamCopy'

export const STAFF_DOMAINS = ['beyondgreenbiotech.com', 'byndgrn.com']
export const COOKIE = 'bg_portal'
export const SITE = process.env.NEXT_PUBLIC_SITE_URL || 'https://beyondgreen-erp.vercel.app'
export const PORTAL_URL = 'https://portal.byndgrn.com'
export const RESEND_API_KEY = process.env.RESEND_API_KEY
export const FROM_EMAIL = process.env.FROM_EMAIL || 'erp@beyondgreenbiotech.com'
export const NOTIFY = 'Rudyp@beyondgreenbiotech.com'
// Who hears about what. Orders also go to the person who enters orders in the ERP.
export const NOTIFY_ORDERS = (process.env.PORTAL_NOTIFY_ORDERS || 'Rudyp@beyondgreenbiotech.com,manish@beyondgreenbiotech.com').split(',').map(s => s.trim()).filter(Boolean)
export const NOTIFY_PROJECTS = (process.env.PORTAL_NOTIFY_PROJECTS || 'Rudyp@beyondgreenbiotech.com').split(',').map(s => s.trim()).filter(Boolean)
export const NOTIFY_SIGNUPS = (process.env.PORTAL_NOTIFY_SIGNUPS || 'Rudyp@beyondgreenbiotech.com').split(',').map(s => s.trim()).filter(Boolean)
export const BUCKET = 'erp-files'

// Exact, case-insensitive match for ilike (escape the LIKE wildcards).
export const likeExact = (v: string) => String(v || '').replace(/[\\%_]/g, m => '\\' + m)
export const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

export interface PortalAccount {
  id: string
  customer_id: string | null
  name: string | null
  company_name: string | null
  email: string
  phone: string | null
  title: string | null
  signup_source: string | null
  email_verified_at: string | null
  approved_at: string | null
  onboarding: any
  onboarding_submitted_at: string | null
  nda_signed_at?: string | null
  nda_waived_at?: string | null
  preview_by?: string | null
}

const ACCOUNT_COLS = 'id, customer_id, name, company_name, email, phone, title, signup_source, email_verified_at, approved_at, onboarding, onboarding_submitted_at, is_active, nda_signed_at, nda_waived_at'

export async function accountFromRequest(req: NextRequest): Promise<PortalAccount | null> {
  const token = req.cookies.get(COOKIE)?.value
  if (!token) return null
  const { data: sess } = await admin.from('portal_sessions').select('portal_client_id, expires_at, preview_by').eq('token', token).maybeSingle()
  if (!sess) return null
  if (new Date((sess as any).expires_at).getTime() < Date.now()) return null
  const { data: c } = await admin.from('portal_clients').select(ACCOUNT_COLS).eq('id', (sess as any).portal_client_id).maybeSingle()
  if (!c) return null
  const preview_by = ((sess as any).preview_by as string | null) || null
  // Staff preview may open any account read-only; clients must be active, approved and linked.
  if (!preview_by && (!(c as any).is_active || !(c as any).approved_at || !(c as any).customer_id)) return null
  return { ...(c as any), preview_by }
}

export async function staffEmail(req: NextRequest): Promise<string | null> {
  const supa = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll() { return req.cookies.getAll() }, setAll() {} },
  })
  const { data: { user } } = await supa.auth.getUser()
  const domain = user?.email?.split('@')[1]?.toLowerCase() || ''
  if (!user || !STAFF_DOMAINS.includes(domain)) return null
  return user.email || null
}

export function token(): string {
  return (randomUUID() + randomUUID()).replace(/-/g, '')
}

// ── Email ────────────────────────────────────────────────────
const EMAIL_ASSETS = 'https://portal.byndgrn.com/portal'
const G = '#0b8a4f'      // brand green
const GD = '#06512f'     // deep green
const GL = '#eaf7f0'     // mint

export type ShellOpts = { preheader?: string; hero?: boolean }

export function shell(inner: string, opts: ShellOpts = {}): string {
  const font = `font-family:'Segoe UI',Helvetica,Arial,sans-serif`
  const pre = opts.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(opts.preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>`
    : ''
  const hero = opts.hero
    ? `<tr><td style="padding:0"><img src="${EMAIL_ASSETS}/email-hero.jpg" width="600" alt="beyondGREEN compostable products" style="display:block;width:100%;max-width:600px;height:auto;border:0"></td></tr>`
    : ''
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>`
    + `<body style="margin:0;padding:0;background:#f2f5f3">${pre}`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f5f3;${font}"><tr><td align="center" style="padding:28px 12px">`
    + `<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 2px 10px rgba(6,81,47,.08)">`
    // brand stripe + logo
    + `<tr><td style="height:6px;line-height:6px;font-size:0;background:${G};background-image:linear-gradient(90deg,${GD},${G},#6cc24a)">&nbsp;</td></tr>`
    + `<tr><td align="center" style="padding:26px 24px 18px"><a href="https://byndgrn.com" style="text-decoration:none"><img src="${EMAIL_ASSETS}/logo.png" width="170" alt="beyondGREEN biotech" style="display:block;width:170px;height:auto;border:0"></a></td></tr>`
    + hero
    // content
    + `<tr><td style="padding:30px 36px 8px;color:#16231c;font-size:15px;line-height:1.65">${inner}</td></tr>`
    // trust strip
    + `<tr><td style="padding:18px 36px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${GL};border-radius:12px"><tr>`
    + `<td style="padding:14px 18px;font-size:12px;color:${GD};line-height:1.5"><strong>Made in Santa Ana, California.</strong> Plant-based, compostable products that are BPI certified, T&Uuml;V Austria certified and USDA BioPreferred.</td>`
    + `</tr></table></td></tr>`
    // footer
    + `<tr><td style="background:${GD};padding:22px 36px;color:#cfe9da;font-size:12px;line-height:1.7">`
    + `<div style="color:#ffffff;font-weight:700;font-size:13px;margin-bottom:4px">beyondGREEN biotech</div>`
    + `1202 E. Wakeham Ave., Santa Ana, CA 92705<br>`
    + `<a href="https://byndgrn.com" style="color:#ffffff;text-decoration:none">byndgrn.com</a> &nbsp;&middot;&nbsp; <a href="tel:+18663649466" style="color:#ffffff;text-decoration:none">(866) 364-9466</a> &nbsp;&middot;&nbsp; <a href="https://portal.byndgrn.com" style="color:#ffffff;text-decoration:none">Client portal</a><br>`
    + `<span style="color:#9cc9b0">Questions? Just reply to this email and our team will help.</span>`
    + `</td></tr>`
    + `</table></td></tr></table></body></html>`
}

export function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0"><tr><td style="border-radius:999px;background:${G};box-shadow:0 4px 12px rgba(11,138,79,.28)">`
    + `<a href="${esc(href)}" style="display:inline-block;padding:14px 30px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:700;border-radius:999px">${esc(label)} &rarr;</a></td></tr></table>`
}

// Small "what you can do" grid used in welcome emails.
export function featureGrid(items: Array<[string, string, string]>): string {
  const cell = ([icon, title, text]: [string, string, string]) =>
    `<td width="50%" valign="top" style="padding:6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7faf8;border:1px solid #e3eee7;border-radius:12px"><tr><td style="padding:14px 14px 12px">`
    + (icon ? `<div style="font-size:22px;line-height:1">${icon}</div>` : `<div style="width:28px;height:4px;border-radius:2px;background:${G}"></div>`)
    + `<div style="font-weight:700;font-size:14px;color:#16231c;margin:8px 0 2px">${esc(title)}</div>`
    + `<div style="font-size:12.5px;color:#5b6b62;line-height:1.5">${esc(text)}</div></td></tr></table></td>`
  let rows = ''
  for (let i = 0; i < items.length; i += 2) rows += `<tr>${cell(items[i])}${items[i + 1] ? cell(items[i + 1]) : '<td></td>'}</tr>`
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px -6px 4px">${rows}</table>`
}

export function eyebrow(text: string): string {
  return `<div style="display:inline-block;background:${GL};color:${G};font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;padding:5px 12px;border-radius:999px;margin-bottom:12px">${esc(text)}</div>`
}

export const CLIENT_REPLY_TO = process.env.PORTAL_REPLY_TO || 'info@byndgrn.com'

// Internal team copy of customer emails. The customer's email never carries a CC/BCC to the team;
// the team gets its own separate copy with a banner on top, so nobody replies to the customer from
// it by mistake. Who gets it (and an on/off switch) lives in customer_email_copy_settings,
// edited at /settings/customer-email-copies (see src/lib/teamCopy.ts).
export function internalBanner(customerTo: string): string {
  return `<div style="margin:0 0 22px;padding:12px 16px;border:2px solid #d97706;background:#fffbeb;border-radius:10px;color:#92400e;font-size:13px;line-height:1.55;font-family:'Segoe UI',Helvetica,Arial,sans-serif">`
    + `<strong>INTERNAL NOTIFICATION. DO NOT RESPOND.</strong><br>This is a copy of the email sent to the customer (${esc(customerTo)}). For reference only.</div>`
}
// Sign-in, set-password and approval links are never usable from the team copy.
export function stripTokenLinks(html: string): string {
  return stripCustomerOnlyLinks(html)
}
export async function sendTeamCopy(customerTo: string | string[], subject: string, html: string, opts: { shell?: boolean | ShellOpts; attachments?: unknown[]; from?: string; source?: string } = {}): Promise<boolean> {
  const settings = await loadTeamCopySettings()
  const team = settings.team_emails
  const toList = Array.isArray(customerTo) ? customerTo : [customerTo]
  if (!settings.enabled || !team.length) return false
  if (!RESEND_API_KEY) { await logTeamCopy({ source: opts.source, customer_to: toList, subject, team_to: team, ok: false, error: 'RESEND_API_KEY missing' }); return false }
  const who = toList.join(', ')
  const inner = internalBanner(who) + stripTokenLinks(html)
  const shellOpts: ShellOpts = { preheader: 'Internal copy of a customer email. Do not respond. For reference only.', ...(typeof opts.shell === 'object' ? opts.shell : {}) }
  let ok = false, err: string | null = null
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: opts.from || `beyondGREEN <${FROM_EMAIL}>`,
        to: team,
        reply_to: [team[0]],
        subject: `[Internal copy] ${subject}`,
        html: opts.shell === false ? inner : shell(inner, shellOpts),
        attachments: Array.isArray(opts.attachments) && opts.attachments.length ? opts.attachments : undefined,
      }),
    })
    ok = res.ok
    if (!ok) err = `Resend ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`
  } catch (e) { err = String((e as Error)?.message || e) }
  await logTeamCopy({ source: opts.source, customer_to: toList, subject, team_to: team, ok, error: err })
  return ok
}
export async function sendEmail(opts: { to: string[]; subject: string; html: string; replyTo?: string | null; cc?: string[]; bcc?: string[]; shell?: ShellOpts; teamCopy?: boolean; source?: string }): Promise<boolean> {
  if (!RESEND_API_KEY || !opts.to.length) return false
  let ok = false
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `beyondGREEN <${FROM_EMAIL}>`,
        to: opts.to,
        cc: opts.cc && opts.cc.length ? opts.cc : undefined,
        bcc: opts.bcc && opts.bcc.length ? opts.bcc : undefined,
        reply_to: opts.replyTo ? [opts.replyTo] : [NOTIFY],
        subject: opts.subject,
        html: shell(opts.html, opts.shell),
      }),
    })
    ok = res.ok
  } catch { ok = false }
  // Anything that reached someone outside the company gets a separate internal copy.
  const outside = externalOf(opts.to, opts.cc, opts.bcc)
  if (ok && opts.teamCopy !== false && outside.length) await sendTeamCopy(outside, opts.subject, opts.html, { shell: opts.shell || true, source: opts.source || 'Website / client portal' }).catch(() => false)
  return ok
}

// Client-facing email: no team names. Replies go to the shared inbox; the team gets a separate internal copy.
export async function emailClient(to: string, subject: string, inner: string, opts: ShellOpts = {}): Promise<boolean> {
  // sendEmail sends the separate internal copy.
  return sendEmail({ to: [to], replyTo: CLIENT_REPLY_TO, subject, html: inner, shell: opts, source: 'Client portal' })
}

// ERP bell notification + email to the team.
export async function notifyTeam(opts: { to: string[]; from: string; subject: string; message: string; html: string; contextPath: string; replyTo?: string | null }) {
  for (const r of opts.to) {
    await admin.from('notifications').insert({
      recipient_email: r, sender_email: opts.from || 'client-portal', message: opts.message.slice(0, 400),
      page: 'Client Portal', is_read: false, context_url: `${SITE}${opts.contextPath}`,
    }).then(() => {}, () => {})
  }
  await sendEmail({ to: opts.to, subject: opts.subject, html: opts.html + button(`${SITE}${opts.contextPath}`, 'Open in the ERP'), replyTo: opts.replyTo || undefined })
}

export async function companyOf(acct: PortalAccount): Promise<string> {
  if (acct.company_name) return acct.company_name
  if (acct.customer_id) {
    const { data } = await admin.from('customers').select('company_name').eq('id', acct.customer_id).maybeSingle()
    if ((data as any)?.company_name) return (data as any).company_name
  }
  return acct.name || acct.email
}

const FREE_MAIL = new Set(['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'aol.com', 'live.com', 'msn.com', 'me.com', 'proton.me', 'protonmail.com', 'comcast.net', 'att.net', 'sbcglobal.net'])

// Called after a self sign-up sets their password through the emailed link.
// Marks the email verified, then links (or creates) the ERP customer:
//  - exact email match to a customer on the Customer/Leads board -> link; auto-approve if Active Customer
//  - otherwise create a Lead on Customer/Leads (lead_source 'Client portal')
//  - same company email domain as an existing customer -> flag it for staff to merge
export async function finalizeVerification(email: string): Promise<void> {
  const { data: c } = await admin.from('portal_clients').select(ACCOUNT_COLS).ilike('email', likeExact(email)).maybeSingle()
  const acct = c as any
  if (!acct) return
  const patch: any = { updated_at: new Date().toISOString() }
  if (!acct.email_verified_at) patch.email_verified_at = new Date().toISOString()

  if (!acct.customer_id) {
    const { data: hits } = await admin.from('customers')
      .select('id, company_name, customer_status, board')
      .ilike('email', likeExact(email)).eq('board', 'customer').not('is_merged', 'is', true).limit(5)
    const list = (hits || []) as any[]
    const exact = list.find(h => h.customer_status === 'Active Customer') || list[0]
    if (exact) {
      patch.customer_id = exact.id
      if (exact.customer_status === 'Active Customer' && !acct.approved_at) { patch.approved_at = new Date().toISOString(); patch.approved_by = 'auto: email matches active customer' }
    } else {
      const ob = acct.onboarding || {}
      const { data: created } = await admin.from('customers').insert({
        company_name: acct.company_name || ob.legal_name || email,
        contact_name: acct.name || null,
        email,
        phone: acct.phone || null,
        website: ob.website || null,
        board: 'customer',
        customer_status: 'Lead',
        lead_source: 'Client portal',
        industry: ob.business_type || null,
        is_active: true,
        is_scraped_lead: false,
        notes: 'Created by client portal sign-up.',
      }).select('id').single()
      if (created) patch.customer_id = (created as any).id
      // Same company domain as an existing customer? Suggest a merge to staff.
      const domain = email.split('@')[1]?.toLowerCase() || ''
      if (domain && !FREE_MAIL.has(domain)) {
        const { data: sib } = await admin.from('customers').select('id, company_name').ilike('email', `%@${likeExact(domain)}`).eq('board', 'customer').neq('id', (created as any)?.id || '00000000-0000-0000-0000-000000000000').not('is_merged', 'is', true).limit(1)
        if (sib && sib.length) patch.onboarding = { ...(acct.onboarding || {}), suggested_customer_id: (sib[0] as any).id, suggested_customer_name: (sib[0] as any).company_name }
      }
    }
  }
  await admin.from('portal_clients').update(patch).eq('id', acct.id)
}

// ── Storage ──────────────────────────────────────────────────
const ALLOWED_EXT = /\.(pdf|png|jpe?g|webp|gif|heic|ai|eps|svg|psd|zip|dxf|dwg|step|stp|stl|igs|iges|xlsx?|csv|docx?|txt)$/i
export function safeFileName(name: string): string | null {
  const base = String(name || '').split(/[\\/]/).pop() || ''
  if (!ALLOWED_EXT.test(base)) return null
  return base.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120)
}

export async function signedUpload(path: string): Promise<{ url: string; path: string } | null> {
  const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path)
  if (error || !data) return null
  return { url: (data as any).signedUrl, path }
}

export async function signedDownload(path: string, seconds = 3600, downloadName?: string): Promise<string | null> {
  // With downloadName the link saves the file (Content-Disposition: attachment) instead of opening it.
  const { data } = await admin.storage.from(BUCKET).createSignedUrl(path, seconds, downloadName ? { download: downloadName } : undefined)
  return data?.signedUrl || null
}

export async function objectExists(path: string): Promise<boolean> {
  const dir = path.split('/').slice(0, -1).join('/')
  const file = path.split('/').pop() || ''
  const { data } = await admin.storage.from(BUCKET).list(dir, { search: file, limit: 5 })
  return !!(data || []).find((o: any) => o.name === file)
}
