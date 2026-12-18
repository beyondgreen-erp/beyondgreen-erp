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
export function placeSignature(body: string, signature: string): { html: string; how: 'marker' | 'above-quote' | 'end' | 'already' } {
  const html = String(body || '')
  if (html.includes(SIG_ID) && !MARKER_RE.test(html)) return { html, how: 'already' }
  if (MARKER_BLOCK_RE.test(html)) return { html: html.replace(MARKER_BLOCK_RE, signature), how: 'marker' }
  if (MARKER_RE.test(html)) return { html: html.replace(MARKER_RE, signature), how: 'marker' }
  // No marker: put it above the quoted original of a reply/forward, else at the end of the body.
  const quote = html.search(/<div\b[^>]*id=["']?(?:appendonsend|divRplyFwdMsg)\b|<hr\b[^>]*>\s*<div\b[^>]*id=["']?divRplyFwdMsg/i)
  if (quote >= 0) return { html: html.slice(0, quote) + signature + html.slice(quote), how: 'above-quote' }
  const end = html.search(/<\/body>/i)
  if (end >= 0) return { html: html.slice(0, end) + signature + html.slice(end), how: 'end' }
  return { html: html + signature, how: 'end' }
}

class GraphError extends Error { status = 0 }

async function graphOnce(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(GRAPH + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Prefer: PREFER, 'Content-Type': 'application/json', ...(init.headers || {}) },
    cache: 'no-store',
  })
  const text = await r.text()
  let j: any = {}
  try { j = text ? JSON.parse(text) : {} } catch { /* empty */ }
  if (!r.ok) {
    const e = new GraphError(String(j?.error?.message || `Microsoft request failed (${r.status})`).slice(0, 300))
    e.status = r.status
    throw e
  }
  return j
}

// A token Microsoft has only just issued is sometimes refused as "Invalid token lifetime." (401). Wait and try the
// same call again, then once more with a newly refreshed token, before giving up.
async function graph(ctx: { token: string; mailbox: string }, path: string, init: RequestInit = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await graphOnce(ctx.token, path, init)
    } catch (e) {
      const err = e as GraphError
      if (err.status !== 401 || attempt >= 3) throw err
      console.warn(`[mail-signature] Graph 401 on try ${attempt + 1} for ${path.split('?')[0]}: ${err.message}`)
      await new Promise((r) => setTimeout(r, 3000))
      if (attempt === 1) {
        const fresh = await getOutlookAccessTokenWithScope(ctx.mailbox, 'Mail.ReadWrite', { forceRefresh: true })
        if (fresh) ctx.token = fresh
      }
    }
  }
}

/** Stamps the signature onto one draft. Throws with a plain reason when it can't. */
export async function stampDraft(admin: any, mailbox: string, draftId: string): Promise<{ how: string }> {
  const { data: sigRow } = await admin.from('user_email_signatures').select('signature_html').ilike('user_email', mailbox).maybeSingle()
  const signature = String(sigRow?.signature_html || '')
  if (!signature) throw new Error(`No signature is saved for ${mailbox}.`)
  const token = await getOutlookAccessTokenWithScope(mailbox, 'Mail.ReadWrite')
  if (!token) throw new Error(`The ERP's Outlook connection for ${mailbox} can't edit drafts yet. Reconnect the mailbox once under Settings (it then asks for "read and write mail").`)
  const ctx = { token, mailbox }
  const id = encodeURIComponent(draftId)
  const msg = await graph(ctx, `/me/messages/${id}?$select=isDraft,body`)
  if (!msg?.isDraft) throw new Error('That message is not an unsent draft, so it was left alone.')
  const placed = placeSignature(String(msg?.body?.content || ''), signature)
  if (placed.how !== 'already') {
    await graph(ctx, `/me/messages/${id}`, { method: 'PATCH', body: JSON.stringify({ body: { contentType: 'HTML', content: placed.html } }) })
  }
  return { how: placed.how }
}

/**
 * Attaches one file from ERP storage (bucket erp-files) to an unsent Outlook draft. The connector Claude drafts
 * with can't add files, so Claude queues a mail_signature_jobs row with kind 'attach' and the file's storage path.
 * Safety: drafts only, adds one file, never sends; skips if a file with the same name is already on the draft.
 */
export async function attachToDraft(admin: any, mailbox: string, draftId: string, storagePath: string, fileName: string, contentType: string): Promise<{ how: string }> {
  if (!storagePath || !fileName) throw new Error('No file was named for this draft.')
  const token = await getOutlookAccessTokenWithScope(mailbox, 'Mail.ReadWrite')
  if (!token) throw new Error(`The ERP's Outlook connection for ${mailbox} can't edit drafts yet. Reconnect the mailbox once under Settings (it then asks for "read and write mail").`)
  const ctx = { token, mailbox }
  const id = encodeURIComponent(draftId)
  const msg = await graph(ctx, `/me/messages/${id}?$select=isDraft`)
  if (!msg?.isDraft) throw new Error('That message is not an unsent draft, so it was left alone.')
  const have = await graph(ctx, `/me/messages/${id}/attachments?$select=name`)
  if ((have?.value || []).some((a: any) => String(a?.name || '').toLowerCase() === fileName.toLowerCase())) return { how: 'already' }
  const { data: blob, error } = await admin.storage.from('erp-files').download(storagePath)
  if (error || !blob) throw new Error(`Could not read the file from ERP storage: ${error?.message || 'not found'}`)
  const buf = Buffer.from(await blob.arrayBuffer())
  // Graph takes files up to 3 MB in one request; bigger ones need an upload session.
  if (buf.length > 3 * 1024 * 1024) throw new Error('The file is over 3 MB, which this attach step does not handle yet.')
  await graph(ctx, `/me/messages/${id}/attachments`, {
    method: 'POST',
    body: JSON.stringify({ '@odata.type': '#microsoft.graph.fileAttachment', name: fileName, contentType: contentType || 'application/octet-stream', contentBytes: buf.toString('base64') }),
  })
  return { how: 'attached' }
}
