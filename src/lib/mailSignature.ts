/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Puts a mailbox's full designed email signature (logo, colors, catalog button) into an Outlook draft.
 *
 * Why: drafts that Claude writes through the Microsoft 365 connector can only carry plain formatting (no
 * images, colors or styles), so they can't carry Rudy's designed signature. Claude writes the draft with the
 * connector and puts the marker [[bG-SIGNATURE]] where the signature goes, then queues the draft in
 * mail_signature_jobs. The cron at /api/mail/signature-stamp swaps the marker for the signature saved in
 * user_email_signatures, through Microsoft Graph with the mailbox's own ERP Outlook connection.
 *
 * Safety: this only edits messages that Graph reports as unsent drafts, only their body, and never sends.
 */
import { getOutlookAccessTokenWithScope } from '@/lib/outlook'

export const SIG_MARKER = '[[bG-SIGNATURE]]'
const SIG_ID = 'bG-signature'
const GRAPH = 'https://graph.microsoft.com/v1.0'
// The connector hands out immutable ids, so ask Graph to read and answer in that format too.
const PREFER = 'IdType="ImmutableId"'

const MARKER_RE = /\[\[\s*bG-SIGNATURE\s*\]\]/i
// The paragraph (or div) that holds only the marker, with any inline wrappers Outlook adds around it.
const MARKER_BLOCK_RE = /<(p|div)\b[^>]*>(?:\s|&nbsp;|<(?!\/?(?:p|div)\b)[^>]+>)*\[\[\s*bG-SIGNATURE\s*\]\](?:\s|&nbsp;|<(?!\/?(?:p|div)\b)[^>]+>)*<\/\1>/i

/** Returns the draft body with the signature in place of the marker (or above the quoted thread if no marker). */
export function placeSignature(body: string, signature: string): { html: string; how: 'marker' | 'replaced-plain' | 'above-quote' | 'end' | 'already' } {
  const html = String(body || '')
  if (html.includes(SIG_ID) && !MARKER_RE.test(html)) return { html, how: 'already' }
  if (MARKER_BLOCK_RE.test(html)) return { html: html.replace(MARKER_BLOCK_RE, signature), how: 'marker' }
  // A draft that already carries the plain text version of the signature (the most the connector allows):
  // swap that block for the designed one. Only the part above the quoted thread is searched, so a signature
  // inside the quoted original is never touched.
  const plain = replacePlainSignature(html, signature)
  if (plain) return { html: plain, how: 'replaced-plain' }
  if (MARKER_RE.test(html)) return { html: html.replace(MARKER_RE, signature), how: 'marker' }
  // No marker: put it above the quoted original of a reply/forward, else at the end of the body.
  const quote = html.search(/<div\b[^>]*id=["']?(?:appendonsend|divRplyFwdMsg)\b|<hr\b[^>]*>\s*<div\b[^>]*id=["']?divRplyFwdMsg/i)
  if (quote >= 0) return { html: html.slice(0, quote) + signature + html.slice(quote), how: 'above-quote' }
  const end = html.search(/<\/body>/i)
  if (end >= 0) return { html: html.slice(0, end) + signature + html.slice(end), how: 'end' }
  return { html: html + signature, how: 'end' }
}

const QUOTE_RE = /<hr\b[^>]*>\s*<div\b[^>]*id=["']?divRplyFwdMsg|<div\b[^>]*id=["']?(?:appendonsend|divRplyFwdMsg)\b/i
const PLAIN_START_RE = /beyondGREEN biotech(?:\s|&nbsp;|<\/?b>)*\|(?:\s|&nbsp;|<\/?b>)*beyondGREEN Professional/i
const PLAIN_END = 'intended solely for the addressee.'

/** Replaces the plain text signature block above the quoted thread, or returns null when there isn't one. */
export function replacePlainSignature(html: string, signature: string): string | null {
  const q = html.search(QUOTE_RE)
  const head = q >= 0 ? html.slice(0, q) : html
  const m = PLAIN_START_RE.exec(head)
  if (!m) return null
  const endText = head.indexOf(PLAIN_END, m.index)
  if (endText < 0) return null
  // Start at the opening tag of the paragraph (or div) holding the company line.
  const before = head.slice(0, m.index)
  const open = Math.max(before.lastIndexOf('<p'), before.lastIndexOf('<div'))
  if (open < 0) return null
  // End after the closing tag of the block holding the confidentiality line.
  const after = head.slice(endText)
  const close = after.search(/<\/(?:p|div)>/i)
  if (close < 0) return null
  const end = endText + close + after.slice(close).indexOf('>') + 1
  return html.slice(0, open) + signature + html.slice(end)
}

async function graph(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(GRAPH + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Prefer: PREFER, 'Content-Type': 'application/json', ...(init.headers || {}) },
    cache: 'no-store',
  })
  const text = await r.text()
  let j: any = {}
  try { j = text ? JSON.parse(text) : {} } catch { /* empty */ }
  if (!r.ok) throw new Error(String(j?.error?.message || `Microsoft request failed (${r.status})`).slice(0, 300))
  return j
}

/** Stamps the signature onto one draft. Throws with a plain reason when it can't. */
export async function stampDraft(admin: any, mailbox: string, draftId: string): Promise<{ how: string }> {
  const { data: sigRow } = await admin.from('user_email_signatures').select('signature_html').ilike('user_email', mailbox).maybeSingle()
  const signature = String(sigRow?.signature_html || '')
  if (!signature) throw new Error(`No signature is saved for ${mailbox}.`)
  const token = await getOutlookAccessTokenWithScope(mailbox, 'Mail.ReadWrite')
  if (!token) throw new Error(`The ERP's Outlook connection for ${mailbox} can't edit drafts yet. Reconnect the mailbox once under Settings (it then asks for "read and write mail").`)
  const id = encodeURIComponent(draftId)
  const msg = await graph(token, `/me/messages/${id}?$select=isDraft,body`)
  if (!msg?.isDraft) throw new Error('That message is not an unsent draft, so it was left alone.')
  const placed = placeSignature(String(msg?.body?.content || ''), signature)
  if (placed.how !== 'already') {
    await graph(token, `/me/messages/${id}`, { method: 'PATCH', body: JSON.stringify({ body: { contentType: 'HTML', content: placed.html } }) })
  }
  return { how: placed.how }
}
