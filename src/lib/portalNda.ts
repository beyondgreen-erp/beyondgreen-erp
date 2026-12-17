/* eslint-disable @typescript-eslint/no-explicit-any */
// Client portal NDA e-signing (DocuSign-style). The agreement text comes from the NDA template in the
// ERP Document Repository (Contracts & Legal > beyondGREEN_NDA), chosen by portal_config.nda_document_id.
// The client fills the blanks, adopts a signature, signs; beyondGREEN countersigns from the ERP.
// Every signed copy is a PDF on the letterhead with a certificate of completion page.
import { createHash } from 'crypto'
import { PDFDocument, PDFPage, rgb } from 'pdf-lib'
import { admin, BUCKET } from '@/lib/portalServer'
import { LH, letterheadKit, drawLetterhead, wrap, type LhKit } from '@/lib/letterhead'

export const NDA_FIELDS = ['date', 'company', 'entity', 'address'] as const
export type NdaFields = { date: string; company: string; entity: string; address: string; signer_name: string; signer_title: string }

async function cfg(key: string): Promise<string> {
  const { data } = await admin.from('portal_config').select('value').eq('key', key).maybeSingle()
  return String((data as any)?.value ?? '')
}

export async function ndaRequired(): Promise<boolean> { return (await cfg('nda_required')).toLowerCase() !== 'off' }

// Template as paragraphs with {{field}} markers where the blanks are. Letterhead lines at the top and the
// signature block at the bottom are dropped: the portal and the PDF draw those themselves.
export async function ndaTemplate(): Promise<{ id: string | null; title: string; heading: string; paragraphs: string[]; counterName: string; counterTitle: string } | null> {
  const id = await cfg('nda_document_id')
  if (!id) return null
  const { data } = await admin.from('documents').select('id, title, extracted_text').eq('id', id).maybeSingle()
  const raw = String((data as any)?.extracted_text || '').replace(/\r/g, '')
  if (!raw.trim()) return null
  let text = raw
  const h = text.search(/Non-?Disclosure Agreement/i)
  if (h > 0) text = text.slice(h)
  const lines = text.split('\n')
  const heading = (lines.shift() || 'Non-Disclosure Agreement').trim()
  text = lines.join('\n')
  // Signature block: keep everything up to and including the "IN WITNESS WHEREOF" sentence.
  const w = text.search(/IN WITNESS WHEREOF[^\n]*/i)
  let tail = ''
  if (w >= 0) { const m = /IN WITNESS WHEREOF[^\n]*/i.exec(text.slice(w))!; tail = text.slice(w + m[0].length); text = text.slice(0, w + m[0].length) }
  // beyondGREEN signer named in the template (e.g. "Veejay C Patell / President").
  const tl = tail.split('\n').map(s => s.trim()).filter(Boolean)
  const byIdx = tl.findIndex(s => /^By:/i.test(s))
  const counterName = byIdx >= 0 && tl[byIdx + 1] && !/^\(/.test(tl[byIdx + 1]) ? tl[byIdx + 1] : 'Veejay C Patell'
  const counterTitle = byIdx >= 0 && tl[byIdx + 2] && !/^\(/.test(tl[byIdx + 2]) ? tl[byIdx + 2] : 'President'
  // Blanks -> fields.
  text = text
    .replace(/this\s+_{3,}\s+day of\s+_{3,}/i, 'this {{date}}')
    .replace(/and\s+_{3,}\s*\(individually/i, 'and {{company}} (individually')
    .replace(/a California corporation having its registered office at\s+_{3,}/i, '{{entity}} having its registered office at {{address}}')
    .replace(/_{3,}/g, '________')
  const paragraphs = text.split(/\n\s*\n/).map(p => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean)
  return { id: (data as any).id, title: (data as any).title, heading, paragraphs, counterName, counterTitle }
}

// "16th day of December, 2026"
export function agreementDate(d = new Date()): string {
  const day = Number(d.toLocaleString('en-US', { day: 'numeric', timeZone: 'America/Los_Angeles' }))
  const sfx = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'
  return `${day}${sfx} day of ${d.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'America/Los_Angeles' })}`
}

export function fillParagraphs(paragraphs: string[], f: NdaFields): string[] {
  return paragraphs.map(p => p.replace(/\{\{(\w+)\}\}/g, (_, k) => String((f as any)[k] ?? '').trim() || '________'))
}

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

const fmtUtc = (d: string | null | undefined) => d ? new Date(d).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '-'

async function pngFromDataUrl(pdf: PDFDocument, dataUrl: string | null | undefined) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''))
  if (!m) return null
  try { return await pdf.embedPng(Buffer.from(m[1], 'base64')) } catch { return null }
}

// Signed copy: agreement on letterhead, both signature blocks, then a certificate of completion page.
export async function ndaSignedPdf(sig: any): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const k: LhKit = await letterheadKit(pdf)
  const W = 612, H = 792, m = 54, bottom = 64
  const f = sig.fields || {}
  const foot = `Envelope ${sig.envelope_id} · signed electronically through the beyondGREEN client portal`
  let page: PDFPage = pdf.addPage([W, H])
  let y = drawLetterhead(page, k, foot)
  const ensure = (need: number) => { if (y - need < bottom) { page = pdf.addPage([W, H]); y = drawLetterhead(page, k, foot) } }
  const para = (text: string, size = 9.5, bold = false, color = LH.ink, gap = 7) => {
    const font = bold ? k.bold : k.reg, lh = size * 1.45
    for (const line of wrap(text, font, size, W - 2 * m)) { ensure(lh); if (line) page.drawText(line, { x: m, y: y - size, size, font, color }); y -= lh }
    y -= gap
  }
  const heading = String(f.heading || 'Non-Disclosure Agreement')
  ensure(30)
  page.drawText(heading, { x: (W - k.bold.widthOfTextAtSize(heading, 14)) / 2, y: y - 14, size: 14, font: k.bold, color: LH.ink }); y -= 30
  for (const p of String(sig.body_text || '').split('\n\n')) para(p)

  // Signature blocks side by side.
  ensure(170)
  y -= 6
  const colW = (W - 2 * m - 30) / 2
  const cols = [
    { x: m, org: 'BEYONDGREEN, BIOTECH INC.', png: sig.counter_signature_png, name: sig.counter_name || f.counter_name || 'Veejay C Patell', title: sig.counter_title || f.counter_title || 'President', when: sig.countersigned_at, pending: !sig.countersigned_at },
    { x: m + colW + 30, org: String(f.company || '').toUpperCase(), png: sig.signature_png, name: sig.signer_name, title: sig.signer_title, when: sig.signed_at, pending: !sig.signed_at },
  ]
  const top = y
  for (const c of cols) {
    let yy = top
    page.drawText(c.org.slice(0, 48), { x: c.x, y: yy - 10, size: 9.5, font: k.bold, color: LH.ink }); yy -= 22
    const img = await pngFromDataUrl(pdf, c.png)
    const boxH = 46
    if (img) {
      const s = Math.min((colW - 30) / img.width, boxH / img.height)
      page.drawImage(img, { x: c.x + 24, y: yy - boxH + (boxH - img.height * s) / 2, width: img.width * s, height: img.height * s })
    } else if (c.pending) {
      page.drawText('Awaiting signature', { x: c.x + 24, y: yy - 28, size: 9, font: k.reg, color: LH.gray })
    }
    page.drawText('By:', { x: c.x, y: yy - boxH + 2, size: 9.5, font: k.reg, color: LH.ink })
    page.drawLine({ start: { x: c.x + 20, y: yy - boxH }, end: { x: c.x + colW, y: yy - boxH }, thickness: 0.7, color: LH.ink })
    yy -= boxH + 14
    page.drawText(String(c.name || '').slice(0, 50), { x: c.x, y: yy, size: 9.5, font: k.reg, color: LH.ink }); yy -= 13
    page.drawText(String(c.title || '').slice(0, 50), { x: c.x, y: yy, size: 9.5, font: k.reg, color: LH.ink }); yy -= 13
    page.drawText(c.when ? `Date: ${new Date(c.when).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })}` : 'Date:', { x: c.x, y: yy, size: 9, font: k.reg, color: LH.gray })
    if (img) page.drawText(`Signed electronically · ${sig.envelope_id}`, { x: c.x, y: yy - 12, size: 6.5, font: k.reg, color: LH.green })
  }
  y = top - 150

  // Certificate of completion.
  page = pdf.addPage([W, H]); y = drawLetterhead(page, k, foot)
  page.drawText('Certificate of Completion', { x: m, y: y - 15, size: 15, font: k.bold, color: LH.ink }); y -= 24
  page.drawText(sig.countersigned_at ? 'Status: Completed (signed by both parties)' : 'Status: Signed by the client, awaiting beyondGREEN countersignature', { x: m, y: y - 10, size: 9.5, font: k.bold, color: sig.countersigned_at ? LH.green : rgb(0.7, 0.45, 0.05) }); y -= 26
  const rows: [string, string][] = [
    ['Envelope ID', sig.envelope_id],
    ['Document', `${heading} (template: ${sig.template_title || 'beyondGREEN NDA'})`],
    ['Document SHA-256', String(sig.text_sha256 || '')],
    ['', ''],
    ['Signer', `${sig.signer_name} · ${sig.signer_title}`],
    ['Company', String(f.company || '')],
    ['Email', String(sig.signer_email || '')],
    ['Signature adopted', sig.signature_method === 'drawn' ? 'Drawn on screen' : 'Typed, pre-selected style'],
    ['Authentication', 'Signed in to the beyondGREEN client portal with email and password'],
    ['Consent to e-sign', fmtUtc(sig.consent_at)],
    ['Viewed', fmtUtc(sig.viewed_at)],
    ['Signed', fmtUtc(sig.signed_at)],
    ['IP address', String(sig.ip || 'unknown')],
    ['Device', String(sig.user_agent || '').slice(0, 110)],
    ['', ''],
    ['Countersigned by', sig.countersigned_at ? `${sig.counter_name} · ${sig.counter_title} (${sig.counter_by})` : 'Pending'],
    ['Countersigned', fmtUtc(sig.countersigned_at)],
  ]
  for (const [a, b] of rows) {
    if (!a) { y -= 8; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.4, color: LH.rule }); y -= 10; continue }
    const lines = wrap(b, k.reg, 9, W - 2 * m - 140)
    page.drawText(a, { x: m, y: y - 9, size: 9, font: k.bold, color: LH.gray })
    for (const l of lines) { page.drawText(l, { x: m + 140, y: y - 9, size: 9, font: k.reg, color: LH.ink }); y -= 13 }
    y -= 3
  }
  y -= 14
  for (const l of wrap('The parties agreed to do business electronically. Each signature above was applied by the named person through the beyondGREEN client portal and has the same effect as a handwritten signature under the U.S. ESIGN Act and the California Uniform Electronic Transactions Act. The SHA-256 value identifies the exact agreement text that was signed.', k.reg, 8, W - 2 * m)) { page.drawText(l, { x: m, y: y - 8, size: 8, font: k.reg, color: LH.gray }); y -= 11.5 }

  pdf.setTitle(`${heading} - ${f.company || ''} - beyondGREEN`)
  pdf.setAuthor('beyondGREEN biotech, Inc.')
  pdf.setSubject(`Envelope ${sig.envelope_id}`)
  return pdf.save()
}

export const ndaFileName = (company: string) => `beyondGREEN NDA - ${String(company || 'Client').replace(/[\\/:*?"<>|]+/g, ' ').trim()}.pdf`

// Writes the PDF to storage and keeps the client's Documents entry pointing at the latest copy.
export async function storeNdaPdf(sig: any, bytes: Uint8Array): Promise<{ path: string; docId: string | null }> {
  const path = sig.pdf_path || `portal/${sig.portal_client_id}/document/nda_${sig.envelope_id}.pdf`
  await admin.storage.from(BUCKET).upload(path, Buffer.from(bytes), { contentType: 'application/pdf', upsert: true })
  const company = sig.fields?.company || ''
  const done = !!sig.countersigned_at
  const name = done ? 'Non-Disclosure Agreement (fully signed)' : 'Non-Disclosure Agreement (signed by you, awaiting beyondGREEN)'
  const desc = `Envelope ${sig.envelope_id}${company ? ' · ' + company : ''}`
  let docId: string | null = sig.shared_document_id || null
  if (sig.customer_id) {
    if (docId) await admin.from('portal_shared_documents').update({ name, description: desc, storage_path: path, is_active: true }).eq('id', docId)
    else {
      const { data } = await admin.from('portal_shared_documents').insert({ customer_id: sig.customer_id, name, category: 'Agreements', description: desc, storage_path: path, created_by: 'Portal e-sign', sort: 5, is_active: true }).select('id').single()
      docId = (data as any)?.id || null
    }
  }
  return { path, docId }
}
