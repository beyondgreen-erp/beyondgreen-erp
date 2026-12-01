/* eslint-disable @typescript-eslint/no-explicit-any */
// Per-product compliance packs for the website and the client portal.
// The team maps Documents & Knowledge files to product families in site_compliance_docs
// (with each certificate's expiry). A pack = one ZIP: a cover sheet PDF plus every
// current file for that family. Expired certificates are left out and listed on the cover.
import { createHash } from 'crypto'
import { jsPDF } from 'jspdf'
import { admin, notifyTeam, sendEmail, esc, likeExact, NOTIFY_SIGNUPS } from '@/lib/portalServer'
import { buildZip } from '@/lib/siteTemplates'
import { LEXEND_400, LEXEND_600, LEXEND_700, LOGO_WHITE_PNG, LOGO_WHITE_RATIO } from '@/lib/brandPdfAssets'

const DOC_BUCKET = 'erp-files'
const PACK_BUCKET = 'site-templates'
export const BPI_DIRECTORY = 'https://products.bpiworld.org/companies/beyondgreen-biotech-inc'
const today = () => new Date().toISOString().slice(0, 10)

// ── SKU → family (used by the portal to show packs for what a customer bought) ──
export function familyOfProduct(p: { sku?: string | null; product_name?: string | null; product_category?: string | null; category?: string | null }): string | null {
  const sku = String(p.sku || '').toUpperCase(), name = String(p.product_name || '').toLowerCase(), cat = String(p.product_category || p.category || '').toUpperCase()
  if (/^NK\d/.test(sku) || /kraft|paper bag/.test(name)) return 'kraft-paper-bags'
  if (cat === 'CUTLERY' || /cutlery|fork|knife|spoon|spork/.test(name)) return /kit|set|wrapped|napkin/.test(name) ? 'cutlery-kits' : 'cutlery'
  if (/straw|stirrer/.test(name) || /^STR/.test(sku)) return /bendy|flex/.test(name) ? 'bendy-straws' : 'straws'
  if (/cup|lid/.test(name) || /PCAC|PCLD|PCSLD/.test(sku)) return 'cups'
  if (cat === 'BAGS' || /bag|liner/.test(name)) {
    if (/litter/.test(name)) return 'cat-litter-bags'
    if (/dog|pet|poop|waste pick|doggie/.test(name)) return 'pet-waste-bags'
    if (/liner|trash|gallon|kitchen/.test(name)) return 'trash-liners'
    return 'film-bags'
  }
  return null
}

// Material used for SB 54 / EPR reporting when products.epr_material is blank.
export const FAMILY_MATERIAL: Record<string, string> = {
  cutlery: 'Compostable plastic (BASF ecovio blend)', 'cutlery-kits': 'Compostable plastic (cutlery) with compostable film wrap',
  straws: 'Compostable plastic (BASF ecovio FS 1606)', 'bendy-straws': 'Compostable plastic (BASF ecovio)',
  'film-bags': 'Compostable plastic film (BASF ecovio)', 'trash-liners': 'Compostable plastic film (BASF ecovio)',
  'pet-waste-bags': 'Compostable plastic film (BASF ecovio)', 'cat-litter-bags': 'Compostable plastic film (BASF ecovio)',
  cups: 'Paper, aqueous coated', 'kraft-paper-bags': 'Paper (kraft)',
}

export async function listFamilies(withDocs = true) {
  const { data: fams } = await admin.from('site_compliance_families').select('*').eq('is_active', true).order('sort')
  if (!withDocs) return (fams || []) as any[]
  const { data: docs } = await admin.from('site_compliance_docs').select('family_key, label, kind, covers, expires, sort').eq('is_active', true).order('sort')
  const t = today()
  return ((fams || []) as any[]).map(f => {
    const mine = ((docs || []) as any[]).filter(d => d.family_key === f.key)
    return {
      key: f.key, name: f.name, made_in: f.made_in, covers: f.covers, note: f.note,
      documents: mine.filter(d => !d.expires || d.expires >= t).map(d => ({ label: d.label, kind: d.kind, covers: d.covers, expires: d.expires })),
      on_request: [...mine.filter(d => d.expires && d.expires < t).map(d => `${d.label} (renewal on request)`), ...((f.missing || []) as string[])],
    }
  })
}

async function fileFor(docId: string, sourcePath: string | null): Promise<{ path: string; name: string } | null> {
  const { data: att } = await admin.from('file_attachments').select('storage_path, file_name').eq('record_type', 'documents').eq('record_id', docId).order('created_at', { ascending: false }).limit(1)
  const a = (att || [])[0] as any
  if (a?.storage_path) return { path: a.storage_path, name: a.file_name || a.storage_path.split('/').pop() }
  if (sourcePath) return { path: sourcePath, name: sourcePath.split('/').pop() || 'document.pdf' }
  return null
}
const clean = (s: string) => s.replace(/[^\w .()+-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90)

function coverPdf(f: any, included: any[], onRequest: string[]): Uint8Array {
  // beyondGREEN template: green header band with the white logo, Lexend, light cards, address footer.
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  doc.addFileToVFS('Lexend-400.ttf', LEXEND_400); doc.addFont('Lexend-400.ttf', 'Lexend', 'normal')
  doc.addFileToVFS('Lexend-600.ttf', LEXEND_600); doc.addFont('Lexend-600.ttf', 'Lexend', 'semibold')
  doc.addFileToVFS('Lexend-700.ttf', LEXEND_700); doc.addFont('Lexend-700.ttf', 'Lexend', 'bold')
  const W = 612, H = 792, M = 40, PAD = 14, FOOT = 40
  const GREEN: [number, number, number] = [27, 138, 58], DARK: [number, number, number] = [20, 107, 44], INK: [number, number, number] = [31, 42, 36], MUTED: [number, number, number] = [91, 102, 96]
  const prepared = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  const t = (s: string) => String(s || '').replace(/\u03bc/g, '\u00b5')
  let y = 0
  const header = (first: boolean) => {
    const h = first ? 92 : 60
    doc.setFillColor(...GREEN); doc.rect(0, 0, W, h, 'F'); doc.setFillColor(...DARK); doc.rect(0, h, W, 4, 'F')
    const lh = first ? 40 : 28
    doc.addImage(LOGO_WHITE_PNG, 'PNG', M, (h - lh) / 2, lh / LOGO_WHITE_RATIO, lh)
    doc.setTextColor(255, 255, 255); doc.setFont('Lexend', 'bold'); doc.setFontSize(first ? 17 : 13)
    doc.text(t(`COMPLIANCE PACK: ${String(f.name || '').toUpperCase()}`), W - M, first ? 44 : 34, { align: 'right' })
    if (first) { doc.setFont('Lexend', 'normal'); doc.setFontSize(9.5); doc.text(`Prepared ${prepared}  |  beyondGREEN biotech, Inc.`, W - M, 62, { align: 'right' }) }
    y = h + 22
  }
  const footer = () => {
    doc.setFillColor(...GREEN); doc.rect(0, H - FOOT, W, 3, 'F')
    doc.setTextColor(...MUTED); doc.setFont('Lexend', 'semibold'); doc.setFontSize(8)
    doc.text('beyondGREEN biotech, Inc.', M, H - 17)
    const bw = doc.getTextWidth('beyondGREEN biotech, Inc.  ')
    doc.setFont('Lexend', 'normal'); doc.text('|  1202 E. Wakeham Ave., Santa Ana, CA 92705', M + bw, H - 17)
    doc.text('(866) 364-9466  |  info@byndgrn.com  |  byndgrn.com', W - M, H - 17, { align: 'right' })
  }
  // A card: title + rows of [text, size, weight, color]. Wraps to a new page when it will not fit.
  type Row = { text: string; size?: number; weight?: 'normal' | 'semibold' | 'bold'; color?: [number, number, number]; gap?: number }
  const card = (title: string, rows: Row[]) => {
    const inner = W - 2 * M - 2 * PAD
    const laid = rows.map(r => { doc.setFont('Lexend', r.weight || 'normal'); doc.setFontSize(r.size || 9.5); return { ...r, lines: doc.splitTextToSize(t(r.text), inner) as string[] } })
    const height = PAD + 14 + laid.reduce((a, r) => a + r.lines.length * (r.size || 9.5) * 1.4 + (r.gap ?? 4), 0) + PAD - 4
    if (y + height > H - FOOT - 16) { footer(); doc.addPage(); header(false) }
    doc.setFillColor(250, 251, 250); doc.setDrawColor(227, 232, 228); doc.setLineWidth(0.8)
    doc.roundedRect(M, y, W - 2 * M, height, 7, 7, 'FD')
    let cy = y + PAD + 8
    doc.setTextColor(...GREEN); doc.setFont('Lexend', 'bold'); doc.setFontSize(8.5)
    doc.text(title.toUpperCase(), M + PAD, cy, { charSpace: 0.8 })
    cy += 14
    for (const r of laid) {
      const sz = r.size || 9.5
      doc.setFont('Lexend', r.weight || 'normal'); doc.setFontSize(sz); doc.setTextColor(...(r.color || INK))
      doc.text(r.lines, M + PAD, cy, { lineHeightFactor: 1.4 })
      cy += r.lines.length * sz * 1.4 + (r.gap ?? 4)
    }
    y += height + 10
  }
  const fmt = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

  header(true)
  // One card for the items and the read-first note keeps most packs on a single page.
  card(f.note ? 'Items covered: read first' : 'Items covered', [
    { text: f.covers || f.name, weight: 'semibold', gap: f.note ? 4 : undefined },
    ...(f.note ? [{ text: f.note }] : []),
  ])
  card('In this pack', included.length
    ? included.flatMap((d, i) => [
        { text: `${String(i + 1).padStart(2, '0')}  ${d.label}`, weight: 'semibold' as const, gap: 1 },
        { text: [d.covers ? `Covers: ${d.covers}` : '', d.expires ? `Valid to ${fmt(d.expires)}` : ''].filter(Boolean).join('   |   ') || 'Current document', size: 8.5, color: MUTED, gap: 7 },
      ])
    : [{ text: 'No files are attached yet for this item. Contact us and we will send them.' }])
  if (onRequest.length) card('Available on request', onRequest.map(x => ({ text: `-  ${x}`, gap: 2 })))
  card('How to use these documents', [
    { text: 'A certification applies only to the exact items and SKUs listed on that certificate. Please check the item list on each certificate before you use a certification mark or claim on your packaging, website or bid.' },
    { text: `Verify our BPI listings at ${BPI_DIRECTORY}`, size: 8.5, color: MUTED, gap: 8 },
    { text: 'Questions about this pack: info@byndgrn.com or (866) 364-9466.', size: 8.5, color: MUTED },
  ])
  footer()
  return new Uint8Array(doc.output('arraybuffer') as ArrayBuffer)
}

// Build (or reuse today's) pack ZIP and return a short-lived download link.
export async function packUrl(familyKey: string, ttl = 300): Promise<{ url: string; name: string } | null> {
  const { data: f } = await admin.from('site_compliance_families').select('*').eq('key', familyKey).eq('is_active', true).maybeSingle()
  if (!f) return null
  const { data: rows } = await admin.from('site_compliance_docs').select('document_id, label, kind, covers, expires, sort, documents(title, source_file_path, updated_at, is_active)').eq('family_key', familyKey).eq('is_active', true).order('sort')
  const t = today()
  const current = ((rows || []) as any[]).filter(r => (!r.expires || r.expires >= t) && r.documents && r.documents.is_active !== false)
  const expired = ((rows || []) as any[]).filter(r => r.expires && r.expires < t).map(r => `${r.label} (renewal on request)`)
  const sig = createHash('sha1').update(JSON.stringify([f.updated_at, f.missing, current.map(r => [r.document_id, r.label, r.documents?.updated_at]), expired])).digest('hex').slice(0, 10)
  const zipName = `beyondGREEN-compliance-pack-${familyKey}.zip`
  const path = `compliance-packs/${familyKey}/${t}-${sig}.zip`
  const { data: hit } = await admin.storage.from(PACK_BUCKET).list(`compliance-packs/${familyKey}`, { search: `${t}-${sig}` })
  if (!hit || !hit.length) {
    const files: { name: string; data: Uint8Array }[] = []
    const included: any[] = [], missingFiles: string[] = []
    for (const r of current) {
      const ff = await fileFor(r.document_id, r.documents?.source_file_path || null)
      const dl = ff ? await admin.storage.from(DOC_BUCKET).download(ff.path) : null
      if (!ff || !dl?.data) { missingFiles.push(r.label); continue }
      const ext = (ff.name.match(/\.[a-z0-9]{2,5}$/i)?.[0] || '.pdf').toLowerCase()
      files.push({ name: `${String(included.length + 1).padStart(2, '0')} ${clean(r.label)}${ext}`, data: new Uint8Array(await dl.data.arrayBuffer()) })
      included.push(r)
    }
    const onRequest = [...expired, ...missingFiles, ...((f.missing || []) as string[])]
    files.unshift({ name: '00 Read me first - cover sheet.pdf', data: coverPdf(f, included, onRequest) })
    const zip = buildZip(files)
    const up = await admin.storage.from(PACK_BUCKET).upload(path, zip, { contentType: 'application/zip', upsert: true })
    if (up.error) return null
  }
  const { data: s } = await admin.storage.from(PACK_BUCKET).createSignedUrl(path, ttl, { download: zipName })
  return s?.signedUrl ? { url: s.signedUrl, name: zipName } : null
}

// Every website download or gated view is logged as a lead (same flow as spec sheet requests).
export async function logLead(o: { kind: string; topic: string; email: string; name?: string; company?: string; phone?: string; message: string; details?: any; page?: string; ip?: string; leadSource: string; notify?: boolean }) {
  const email = String(o.email || '').toLowerCase()
  if (!email) return null
  let customerId: string | null = null, created = false
  const { data: hit } = await admin.from('customers').select('id').ilike('email', likeExact(email)).not('is_merged', 'is', true).limit(1)
  if (hit && hit.length) customerId = (hit[0] as any).id
  else {
    const { data: c } = await admin.from('customers').insert({ company_name: o.company || o.name || email, contact_name: o.name || null, email, phone: o.phone || null, board: 'customer', customer_status: 'Lead', lead_source: o.leadSource, is_active: true, is_scraped_lead: false, notes: `${o.topic}: ${o.message}`.slice(0, 900) }).select('id').single()
    customerId = (c as any)?.id || null; created = true
  }
  await admin.from('website_inquiries').insert({ kind: o.kind, topic: o.topic, name: o.name || email, company: o.company || null, email, phone: o.phone || null, message: o.message, details: o.details || {}, page: o.page || null, ip: o.ip || null, customer_id: customerId })
  if (created || o.notify) {
    await notifyTeam({ to: NOTIFY_SIGNUPS, from: email, subject: `Website: ${o.topic} · ${o.company || o.name || email}`, message: `${o.topic} from ${o.name || email}${o.company ? ' at ' + o.company : ''}: ${o.message.slice(0, 200)}`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">${esc(o.topic)}</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6"><strong>${esc(o.name || email)}</strong>${o.company ? ' · ' + esc(o.company) : ''}<br>${esc(email)}${o.phone ? '<br>' + esc(o.phone) : ''}</p><div style="background:#f5f6fa;border-left:3px solid #037f4c;padding:12px 16px;font-size:14px;white-space:pre-wrap;line-height:1.5">${esc(o.message)}</div><p style="font-size:12px;color:#6b7280">${created ? 'New lead added to Customer/Leads.' : 'Linked to an existing customer or lead.'}</p>`, contextPath: customerId ? `/sales/customers?item=${customerId}` : '/bizdev/client-portals', replyTo: email }).catch(() => {})
  }
  return customerId
}

export { sendEmail }

// ── Client portal helpers ──
// Every line this customer bought (optionally within a date range), joined to product data.
export async function customerLines(customerId: string, from?: string | null, to?: string | null) {
  let q = admin.from('sales_orders').select('id, order_number, po_number, order_date, status').eq('customer_id', customerId).not('archived', 'is', true).not('is_active', 'is', false)
  if (from) q = q.gte('order_date', from)
  if (to) q = q.lte('order_date', to)
  const { data: orders } = await q.order('order_date', { ascending: true }).limit(2000)
  const os = ((orders || []) as any[]).filter(o => !['draft', 'cancelled', 'canceled'].includes(String(o.status || '').toLowerCase()))
  if (!os.length) return []
  const ids = os.map(o => o.id)
  const lines: any[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await admin.from('sales_order_lines').select('sales_order_id, order_id, product_id, sku, description, quantity, qty, unit_of_measure, stock_qty, products(id, sku, product_name, category, product_category, unit_of_measure, pieces_per_pack, packs_per_case, weight_per_unit_grams, straw_weight_g, epr_material)').or(`sales_order_id.in.(${ids.slice(i, i + 200).join(',')}),order_id.in.(${ids.slice(i, i + 200).join(',')})`)
    lines.push(...((data || []) as any[]))
  }
  const byId = Object.fromEntries(os.map(o => [o.id, o]))
  return lines.map(l => ({ ...l, order: byId[l.sales_order_id || l.order_id] || null }))
}

// Convert an ordered quantity to pieces when the unit of measure allows it.
export function piecesOf(qty: number, uom: string | null, p: any): number | null {
  const u = String(uom || p?.unit_of_measure || '').toUpperCase().replace(/S$/, '')
  const ppp = Number(p?.pieces_per_pack) || 0, ppc = Number(p?.packs_per_case) || 0
  if (['EA', 'EACH', 'PC', 'PIECE', 'UNIT'].includes(u)) return qty
  if (['PK', 'PACK', 'PKG'].includes(u)) return ppp ? qty * ppp : null
  if (['CASE', 'C', 'CS', 'CTN', 'CARTON'].includes(u)) return ppp && ppc ? qty * ppc * ppp : null
  return null
}
