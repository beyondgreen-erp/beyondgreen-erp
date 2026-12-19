/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Settings and log for the internal team copy of customer emails.
 *
 * Every email the ERP, the client portal or the website sends to someone outside the company
 * also goes, as a SEPARATE email, to the team list below (never a CC/BCC on the customer's
 * email). The list lives in customer_email_copy_settings and is edited at
 * /settings/customer-email-copies. The actual send is sendTeamCopy() in portalServer.
 */
import { createSupabaseAdminClient } from '@/lib/supabaseAdmin'

export const INTERNAL_DOMAINS = ['beyondgreenbiotech.com', 'byndgrn.com']

// Used only if the settings row can't be read.
const FALLBACK = (process.env.TEAM_COPY_EMAILS || 'rudyp@beyondgreenbiotech.com,robert@beyondgreenbiotech.com,finance@beyondgreenbiotech.com,veejay.patell@byndgrn.com,shea@beyondgreenbiotech.com')
  .split(',').map(s => s.trim()).filter(Boolean)

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i

export function emailsFrom(v: string | string[] | null | undefined): string[] {
  const raw = Array.isArray(v) ? v.join(',') : String(v || '')
  const out: string[] = []
  for (const part of raw.split(/[,;\s]+/)) {
    const m = part.trim().replace(/^.*</, '').replace(/>.*$/, '').toLowerCase()
    if (EMAIL_RE.test(m) && !out.includes(m)) out.push(m)
  }
  return out
}

export function isInternal(email: string): boolean {
  const d = String(email || '').split('@')[1]?.trim().toLowerCase() || ''
  return INTERNAL_DOMAINS.includes(d)
}

/** Recipients outside the company (customers, leads, partners). */
export function externalOf(...lists: (string | string[] | null | undefined)[]): string[] {
  const all: string[] = []
  for (const l of lists) for (const e of emailsFrom(l)) if (!isInternal(e) && !all.includes(e)) all.push(e)
  return all
}

export type TeamCopySettings = { enabled: boolean; team_emails: string[] }
let cache: { at: number; v: TeamCopySettings } | null = null

export async function loadTeamCopySettings(fresh = false): Promise<TeamCopySettings> {
  if (!fresh && cache && Date.now() - cache.at < 60_000) return cache.v
  let v: TeamCopySettings = { enabled: true, team_emails: FALLBACK }
  try {
    const { data, error } = await createSupabaseAdminClient().from('customer_email_copy_settings').select('enabled, team_emails').eq('id', 1).maybeSingle()
    if (!error && data) v = { enabled: data.enabled !== false, team_emails: emailsFrom((data as any).team_emails || []) }
  } catch { /* keep the fallback */ }
  cache = { at: Date.now(), v }
  return v
}

export function clearTeamCopyCache() { cache = null }

export async function logTeamCopy(row: { source?: string; customer_to: string[]; subject: string; team_to: string[]; ok: boolean; error?: string | null }) {
  try {
    await createSupabaseAdminClient().from('customer_email_copy_log').insert({
      source: row.source || null, customer_to: row.customer_to, subject: String(row.subject || '').slice(0, 300),
      team_to: row.team_to, ok: row.ok, error: row.error ? String(row.error).slice(0, 400) : null,
    })
  } catch { /* logging never blocks an email */ }
}

/**
 * Links a teammate must never use from the copy: sign-in, set-password, verify and proof-approval
 * links act as the customer. Signed file downloads (Supabase storage) stay, so the team can open
 * the same file the customer got (for example a compliance pack).
 */
export function stripCustomerOnlyLinks(html: string): string {
  const risky = (u: string) => !/\/storage\/v1\/object\/sign\//i.test(u) && (
    /[?&#;](token|t)=/i.test(u) || /\/(set-password|reset|verify)(\b|\/|\?|#)/i.test(u) || /\/proof\/approve\//i.test(u) || /\/proof\/[A-Za-z0-9_-]{16,}/i.test(u))
  return String(html || '')
    .replace(/href="([^"]*)"/gi, (m, u) => (risky(u) ? 'href="#"' : m))
    .replace(/https?:\/\/[^\s"'<>]+/gi, u => (risky(u) ? '[link removed in the internal copy]' : u))
}
