// Client portal self-service API.
//   Client (portal session cookie): account, orders, catalog, product-catalog, projects, quotes, slots, bookings, documents,
//     signup, reset, onboarding-save, upload-url, order-request, order-cancel, project-create,
//     quote-accept, quote-changes, book, booking-cancel
//   Staff (ERP login): staff-approve, staff-link, order-convert, order-decline, booking-confirm
import { NextRequest, NextResponse } from 'next/server'
import { clientStage } from '@/lib/portalStages'
import {
  admin, accountFromRequest, staffEmail, token, emailClient, notifyTeam, companyOf, esc, button, sendEmail,
  NOTIFY, NOTIFY_ORDERS, NOTIFY_PROJECTS, NOTIFY_SIGNUPS, PORTAL_URL, CLIENT_REPLY_TO, safeFileName, signedUpload,
  signedDownload, objectExists, BUCKET, likeExact, type PortalAccount, featureGrid, eyebrow } from '@/lib/portalServer'
import { familyOfProduct, FAMILY_MATERIAL, customerLines, piecesOf, packUrl, listFamilies } from '@/lib/compliancePacks'
import {
  BOOKING_HOST, SLOT_MINUTES, BOOKING_TZ, candidateSlots, outlookBusy, freeSlots, createZoomMeeting,
  createOutlookEvent, cancelOutlookEvent, fmtSlot,
} from '@/lib/portalBooking'
import { manualLineStage } from '@/lib/lineStatus'
import { CATEGORIES, CATALOG_SOURCE, imageUrl } from '@/lib/portalCatalog'
import { ndaRequired, ndaTemplate, agreementDate, fillParagraphs, sha256, ndaSignedPdf, storeNdaPdf, ndaFileName } from '@/lib/portalNda'

export const dynamic = 'force-dynamic'
export const revalidate = 0
/* eslint-disable @typescript-eslint/no-explicit-any */

const J = (body: any, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const bad = (msg: string, status = 400) => J({ error: msg }, status)
const str = (v: any, max = 500) => String(v ?? '').trim().slice(0, max)
const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const isUuid = (v: any) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''))
const CLOSED_SO = new Set(['Shipped', 'Closed', 'Cancelled', 'Completed', 'Delivered'])
// File name for a download: the display name, plus the stored file's extension when the name has none.
function dlName(name: string, path: string): string {
  const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(String(path || '')) || [])[1]
  const base = String(name || 'file').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'file'
  return ext && !base.toLowerCase().endsWith('.' + ext.toLowerCase()) ? `${base}.${ext}` : base
}
const fmtDay = (d: string | null) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''

// Status of one order line as the client sees it. Shipping beats production, production beats the
// order-level status; when the line has nothing of its own it follows the order.
type Buy = { rank: number; eta: string | null }
// Purchasing board status -> how far along the purchase is (0 sourcing .. 4 received).
function buyRank(status: string | null): number {
  const s = String(status || '').toLowerCase()
  if (s.includes('partial')) return 3
  if (s.includes('received')) return 4
  if (s.includes('transit') || s.includes('shipped') || s.includes('merged')) return 2
  if (s.includes('placed') || s.includes('making') || s.includes('ordered')) return 1
  return 0
}
// Several requests for one line: the slowest one sets the stage, the latest open date is the ETA.
function rollBuy(rs: any[]): Buy | null {
  if (!rs.length) return null
  const rank = Math.min(...rs.map(r => buyRank(r.status)))
  const etas = rs.filter(r => buyRank(r.status) < 4 && r.estimated_dock_date).map(r => String(r.estimated_dock_date).slice(0, 10)).sort()
  // Nothing to promise while any piece is still unordered.
  return { rank, eta: rank > 0 && etas.length ? etas[etas.length - 1] : null }
}
function etaDay(d: string): string {
  const t = new Date(d + 'T12:00:00Z')
  return isNaN(t.getTime()) ? d : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function lineStage(l: any, order: { label: string; tone: any }): { label: string; tone: any; detail?: string } {
  const ordered = num(l.quantity), shipped = num(l.shipped)
  const closed = ['Cancelled', 'Completed', 'Delivered'].includes(order.label)
  if (order.label === 'Cancelled') return order
  if (ordered > 0 && shipped >= ordered) return { label: order.label === 'Delivered' ? 'Delivered' : 'Shipped', tone: 'green' }
  if (shipped > 0) return { label: 'Partially Shipped', tone: 'blue', detail: `${shipped.toLocaleString('en-US')} of ${ordered.toLocaleString('en-US')} shipped` }
  if (closed || ['Shipped', 'Ready to Ship', 'Ready for Pickup', 'On Hold'].includes(order.label)) return order
  if (l.stock_item) return { label: 'Ready to Ship', tone: 'blue', detail: 'From stock' }
  // A status the team set on the line wins over everything worked out automatically.
  const manual = manualLineStage(l.production_status)
  if (manual) return manual
  const wo = String(l.wo_status || '').toLowerCase()
  const woStarted = /qc|quality|complete|progress|production|running/.test(wo)
  // A purchase request that was never placed should not read "Sourcing" on an order that is
  // already in production or QC: the order's own stage is the better answer then.
  if (l.buy && (l.buy as Buy).rank === 0 && ['Preparing Production', 'In Production', 'Quality Check'].includes(order.label)) return order
  // Bought-in item (print plate, packaging, resale goods): show where the purchase is.
  if (l.buy) {
    const b = l.buy as Buy
    if (b.rank >= 4) return { label: 'Received', tone: 'blue', detail: 'In our warehouse, preparing to ship' }
    if (b.rank === 3) return { label: 'Partially Received', tone: 'blue', detail: b.eta ? `Balance expected ${etaDay(b.eta)}` : undefined }
    if (b.rank === 2) return { label: 'In Transit to Us', tone: 'blue', detail: b.eta ? `Expected ${etaDay(b.eta)}` : undefined }
    if (b.rank === 1) return { label: 'On Order', tone: 'blue', detail: b.eta ? `Expected ${etaDay(b.eta)}` : 'Ordered, date to be confirmed' }
    return { label: 'Sourcing', tone: 'amber', detail: 'Being ordered' }
  }
  // Made in-house but its materials are still on order: say so before production starts.
  if (l.mats && (l.mats as Buy).rank < 4 && !woStarted) {
    const m = l.mats as Buy
    return { label: 'Waiting on Materials', tone: 'amber', detail: m.eta ? `Materials expected ${etaDay(m.eta)}` : m.rank === 0 ? 'Materials being ordered' : 'Materials on order' }
  }
  if (wo.includes('qc') || wo.includes('quality')) return { label: 'Quality Check', tone: 'violet' }
  if (wo.includes('complete')) return { label: 'Produced', tone: 'blue', detail: 'Preparing to ship' }
  if (wo.includes('progress') || wo.includes('production') || wo.includes('running')) return { label: 'In Production', tone: 'blue' }
  if (wo.includes('queue') || wo.includes('schedul')) return { label: 'Scheduled for Production', tone: 'blue' }
  return order
}

async function nextQuoteNumber(): Promise<string> {
  const year = new Date().getFullYear()
  const { data } = await admin.from('quotations').select('quote_number').ilike('quote_number', `Q-${year}-%`)
  const re = new RegExp(`^Q-${year}-(\\d+)$`)
  let max = 0
  for (const r of (data || []) as any[]) { const m = re.exec(String(r.quote_number || '')); if (m) max = Math.max(max, Number(m[1])) }
  return `Q-${year}-${String(max + 1).padStart(4, '0')}`
}

function ownsPath(acct: PortalAccount, path: string, kind?: string): boolean {
  const p = String(path || '')
  if (p.includes('..')) return false
  return p.startsWith(`portal/${acct.id}/${kind ? kind + '/' : ''}`)
}

// Sales orders that belong to this customer (all of them, not only ones flagged for the portal).
async function customerOrders(customerId: string) {
  const { data } = await admin.from('sales_orders')
    .select('id, order_number, po_number, order_date, required_ship_date, ship_date, status, client_portal_name, client_portal_visible, lead_time_days, total, carrier, tracking_number, created_at, archived, is_active')
    .eq('customer_id', customerId).not('archived', 'is', true).not('is_active', 'is', false)
    .order('created_at', { ascending: false }).limit(200)
  return ((data || []) as any[]).filter(o => String(o.status || '').toLowerCase() !== 'draft')
}


// Products this customer can order in the portal: everything on their sales orders and on quotes
// we sent them. Keyed by SKU (or description), newest price wins.
async function customerItems(customerId: string): Promise<any[]> {
  const items: Record<string, any> = {}
  const orders = await customerOrders(customerId)
  const ids = orders.map(o => o.id)
  const dateBy: Record<string, string> = {}
  orders.forEach(o => { dateBy[o.id] = o.order_date || o.created_at })
  if (ids.length) {
    const { data: lns } = await admin.from('sales_order_lines').select('sales_order_id, sku, description, unit_of_measure, unit_price, product_id, quantity, qty').in('sales_order_id', ids)
    for (const l of (lns || []) as any[]) {
      const key = (l.sku || l.description || '').trim().toUpperCase()
      if (!key || /^(FREIGHT|SHIPPING|SALES TAX|TAX|DEPOSIT)/.test(key)) continue
      const when = dateBy[l.sales_order_id] || ''
      const cur = items[key]
      if (!cur || when > cur.last_ordered) items[key] = { key, sku: l.sku, description: l.description, unit: l.unit_of_measure, last_price: l.unit_price != null ? Number(l.unit_price) : null, product_id: l.product_id, last_qty: num(l.quantity ?? l.qty), last_ordered: when, times: (cur?.times || 0) + 1, source: 'order' }
      else cur.times = (cur.times || 0) + 1
    }
  }
  const { data: qs } = await admin.from('quotations').select('id, quote_date, created_at').eq('customer_id', customerId).neq('type', 'rfq').in('status', ['Sent', 'Accepted', 'Converted', 'Quoted']).not('is_active', 'is', false).order('created_at', { ascending: false }).limit(60)
  const qids = ((qs || []) as any[]).map(q => q.id)
  if (qids.length) {
    const qdate: Record<string, string> = {}; ((qs || []) as any[]).forEach(q => { qdate[q.id] = q.quote_date || q.created_at })
    const { data: ql } = await admin.from('quotation_lines').select('quotation_id, sku, description, product_name, unit_of_measure, unit_price, product_id').in('quotation_id', qids)
    for (const l of (ql || []) as any[]) {
      const key = (l.sku || l.description || l.product_name || '').trim().toUpperCase()
      if (!key || items[key]) continue
      items[key] = { key, sku: l.sku, description: l.description || l.product_name, unit: l.unit_of_measure, last_price: l.unit_price != null ? Number(l.unit_price) : null, product_id: l.product_id, last_qty: 0, last_ordered: '', quoted_on: qdate[l.quotation_id] || '', times: 0, source: 'quote' }
    }
  }
  const pids = Object.values(items).map((i: any) => i.product_id).filter(Boolean)
  if (pids.length) {
    const { data: ps } = await admin.from('products').select('id, product_name, case_qty, product_image_url, is_discontinued').in('id', pids)
    const byId: Record<string, any> = {}; (ps || []).forEach((p: any) => { byId[p.id] = p })
    Object.values(items).forEach((i: any) => { const p = byId[i.product_id]; if (p) { i.name = p.product_name; i.case_qty = p.case_qty; i.image = p.product_image_url; i.discontinued = !!p.is_discontinued } })
  }
  return Object.values(items).filter((i: any) => !i.discontinued).sort((a: any, b: any) => (b.last_ordered || b.quoted_on || '').localeCompare(a.last_ordered || a.quoted_on || ''))
}

// ── Sourcing and samples (shared by every client portal) ──────────────────────
// Settings live in portal_config so staff can change them in the ERP without a deploy.
const SAMPLE_CAP_KEY = 'sample_ship_cap_usd'          // sample shipping we cover per client per calendar month; empty = not decided
const SAMPLE_NOTIFY_KEY = 'sample_notify_emails'      // who is tagged on new portal sample requests (comma separated)
// Tagged on every portal sample request unless staff set a different list (Rudy, Dec 12 2026).
const DEFAULT_SAMPLE_TAGS = ['rudyp@beyondgreenbiotech.com', 'shea@beyondgreenbiotech.com', 'shipping@beyondgreenbiotech.com', 'dhanush.k@beyondgreenbiotech.com']
async function portalSetting(key: string): Promise<string | null> {
  const { data } = await admin.from('portal_config').select('value').eq('key', key).maybeSingle()
  const v = (data as any)?.value
  return v == null || String(v).trim() === '' ? null : String(v).trim()
}
function capOf(v: string | null): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}
async function sampleNotifyList(): Promise<string[]> {
  const v = await portalSetting(SAMPLE_NOTIFY_KEY)
  const list = String(v || '').split(',').map(s => s.trim()).filter(s => EMAIL_RE.test(s))
  return list.length ? list : DEFAULT_SAMPLE_TAGS
}
// The people tagged on the Samples board card, with their names from the ERP user list when known.
async function sampleTags(): Promise<{ name: string | null; email: string }[]> {
  const emails = await sampleNotifyList()
  const { data } = await admin.from('user_profiles').select('email, full_name').in('email', emails.flatMap(e => [e, e.toLowerCase()]))
  const byEmail: Record<string, string> = {}; ((data || []) as any[]).forEach(p => { if (p.email && p.full_name) byEmail[String(p.email).toLowerCase()] = p.full_name })
  const known: Record<string, string> = { 'shipping@beyondgreenbiotech.com': 'Joel Tellez', 'shea@beyondgreenbiotech.com': 'Shea Finn', 'dhanush.k@beyondgreenbiotech.com': 'Dhanush Kenchanna', 'rudyp@beyondgreenbiotech.com': 'Rudy Patel' }
  return emails.map(e => ({ name: byEmail[e.toLowerCase()] || known[e.toLowerCase()] || null, email: e }))
}
const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
// First day of the current month in California, as an ISO timestamp.
function monthStartIso(): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' }).formatToParts(new Date())
  const y = parts.find(p => p.type === 'year')?.value, m = parts.find(p => p.type === 'month')?.value
  return new Date(`${y}-${m}-01T08:00:00Z`).toISOString()
}
// Sample shipping already spent for this customer this month (ship cost the team enters on the Samples board).
async function sampleShipUsed(customerId: string): Promise<number> {
  const { data } = await admin.from('sample_submissions').select('ship_cost, status').eq('customer_id', customerId).gte('created_at', monthStartIso())
  return ((data || []) as any[]).filter(r => !/cancel|unfulfill/i.test(String(r.status || ''))).reduce((t, r) => t + num(r.ship_cost), 0)
}
function shippingNote(cap: number | null): string {
  if (cap == null) return 'Our team will confirm shipping with you before your samples go out.'
  if (cap === 0) return 'Shipping on samples is billed to your account. Our team will confirm the cost with you before your samples go out.'
  return `We cover up to ${usd(cap)} a month in shipping on your sample requests. If shipping goes over that, we will confirm the difference with you before your samples go out, and it is billed to your account.`
}

// Words that identify a customer on the Purchasing board's "Customer / Project" field.
// "Civil Doody LLC" -> "civil doody". Short or generic names are skipped so nothing matches by accident.
const NAME_SUFFIX = /\b(llc|l\.l\.c\.|inc|incorporated|corp|corporation|co|company|ltd|limited|lp|llp|pllc|group|the)\b\.?/gi
function projectKeys(names: string[]): string[] {
  const out = new Set<string>()
  for (const n of names) {
    const k = String(n || '').replace(NAME_SUFFIX, ' ').replace(/[^A-Za-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
    if (k.length >= 5) out.add(k)
  }
  return Array.from(out)
}
function sourcingStage(status: string | null, eta: string | null): { label: string; tone: string; detail?: string } {
  const r = buyRank(status)
  const when = eta ? etaDay(String(eta).slice(0, 10)) : null
  if (r >= 4) return { label: 'Received', tone: 'green', detail: 'In our warehouse' }
  if (r === 3) return { label: 'Partially Received', tone: 'blue', detail: when ? `Balance expected ${when}` : undefined }
  if (r === 2) return { label: 'In Transit to Us', tone: 'blue', detail: when ? `Expected ${when}` : undefined }
  if (r === 1) return { label: 'Ordered', tone: 'blue', detail: when ? `Expected ${when}` : 'Ordered, date to be confirmed' }
  return { label: 'Sourcing', tone: 'amber', detail: 'Being quoted and ordered' }
}

// Items we are sourcing (buying in) for a customer outside of a sales order: Purchasing board
// rows whose Customer / Project names the customer. Items bought for one of their sales orders
// already show on that order's lines, so they are left out here. Supplier, PO numbers and costs
// are never sent to the portal.
async function customerSourcing(customerId: string): Promise<any[]> {
  const { data: cust } = await admin.from('customers').select('company_name, merged_from_names').eq('id', customerId).maybeSingle()
  const keys = projectKeys([(cust as any)?.company_name, ...(((cust as any)?.merged_from_names || []) as string[])])
  if (!keys.length) return []
  const orders = await customerOrders(customerId)
  const orderIds = new Set(orders.map(o => o.id))
  const orderNums = new Set(orders.map(o => String(o.order_number || '').trim()).filter(Boolean))
  const or = keys.map(k => `customer_project.ilike."*${k}*"`).join(',')
  const { data } = await admin.from('purchasing_requests')
    .select('id, name, custom_name, customer_project, status, qty_ordered, qty_received, estimated_dock_date, date_received, source_sales_order_id, order_ref, created_at, updated_at')
    .or(or).not('is_active', 'is', false).not('status', 'in', '("PO Canceled","Cancelled","Canceled")')
    .order('created_at', { ascending: false }).limit(200)
  const cutoff = Date.now() - 1000 * 60 * 60 * 24 * 60
  return ((data || []) as any[])
    .filter(r => {
      if (r.source_sales_order_id && orderIds.has(r.source_sales_order_id)) return false
      if (r.order_ref && orderNums.has(String(r.order_ref).trim())) return false
      const lead = /^\s*(\d{4,})\b/.exec(String(r.customer_project || ''))
      if (lead && orderNums.has(lead[1])) return false
      // Received items stay on the list for 60 days, then drop off.
      if (buyRank(r.status) >= 4) {
        const d = new Date(r.date_received || r.updated_at || r.created_at).getTime()
        if (Number.isFinite(d) && d < cutoff) return false
      }
      return true
    })
    .map(r => {
      const raw = String(r.custom_name || r.name || '').trim()
      // Drop the "SKU — " prefix and any (internal note) in brackets from the board's item name.
      const base = raw.includes(' — ') && !r.custom_name ? raw.split(' — ').slice(1).join(' — ') : raw
      const name = base.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim() || base
      return {
        id: r.id, name, quantity: r.qty_ordered != null ? num(r.qty_ordered) : null, received: r.qty_received != null ? num(r.qty_received) : null,
        stage: sourcingStage(r.status, r.estimated_dock_date), eta: buyRank(r.status) < 4 ? r.estimated_dock_date : null,
        received_on: r.date_received, started: r.created_at, updated: r.updated_at,
      }
    })
}

function sampleStage(r: any): { label: string; tone: string } {
  const s = String(r.status || '').toLowerCase()
  if (s.includes('cancel') || s.includes('unfulfill')) return { label: 'Cancelled', tone: 'red' }
  if (s.includes('deliver')) return { label: 'Delivered', tone: 'green' }
  if (s.includes('ship')) return { label: 'Shipped', tone: 'green' }
  if (s.includes('hold')) return { label: 'On Hold', tone: 'amber' }
  if (s.includes('ready')) return { label: 'Packing', tone: 'blue' }
  if (s.includes('complete')) return { label: 'Completed', tone: 'green' }
  return { label: 'Requested', tone: 'amber' }
}

// ═══════════════════════════════ GET ═══════════════════════════════
export async function GET(req: NextRequest, { params }: { params: { action: string } }) {
  const action = params.action
  const acct = await accountFromRequest(req)
  if (!acct) return bad('unauthorized', 401)
  const company = await companyOf(acct)
  const approved = !!acct.approved_at && !!acct.customer_id
  // First sign-in: the NDA must be signed before anything else in the portal opens.
  const ndaOpen = !acct.preview_by && !acct.nda_signed_at && !acct.nda_waived_at && await ndaRequired()

  if (action === 'nda-status') return J({ required: ndaOpen })
  if (action === 'nda') {
    const t = await ndaTemplate()
    let customer: any = null
    if (acct.customer_id) { const { data } = await admin.from('customers').select('billing_address, shipping_address').eq('id', acct.customer_id).maybeSingle(); customer = data }
    const { data: last } = await admin.from('portal_nda_signatures').select('id, envelope_id, status, signed_at, countersigned_at, pdf_path, fields').eq('portal_client_id', acct.id).not('signed_at', 'is', null).order('signed_at', { ascending: false }).limit(1).maybeSingle()
    const l = last as any
    return J({
      required: ndaOpen, waived: !!acct.nda_waived_at, preview: !!acct.preview_by,
      template: t ? { heading: t.heading, paragraphs: t.paragraphs, counter_name: t.counterName, counter_title: t.counterTitle } : null,
      prefill: { date: agreementDate(), company, entity: 'a California corporation', address: String(customer?.billing_address || customer?.shipping_address || '').replace(/\s*\n\s*/g, ', ').trim(), signer_name: acct.name || '', signer_title: acct.title || '', email: acct.email },
      signed: l ? { envelope_id: l.envelope_id, status: l.status, signed_at: l.signed_at, countersigned_at: l.countersigned_at,
        url: l.pdf_path ? await signedDownload(l.pdf_path, 900) : null, download: l.pdf_path ? await signedDownload(l.pdf_path, 900, ndaFileName(l.fields?.company || company)) : null } : null,
    })
  }
  if (ndaOpen && action !== 'account') return J({ error: 'nda_required' }, 403)

  // Staff preview banner: who is previewing, and every portal account to switch to.
  if (action === 'preview') {
    if (!acct.preview_by) return J({ preview: false })
    const { data: list } = await admin.from('portal_clients').select('id, name, company_name, email, is_active, approved_at, customer_id, last_login_at').order('company_name')
    return J({
      preview: true, staff: acct.preview_by, current: acct.id,
      accounts: ((list || []) as any[]).map(c => ({ id: c.id, company: c.company_name, name: c.name, email: c.email, last_login_at: c.last_login_at,
        status: c.is_active && c.approved_at && c.customer_id ? 'Active' : c.is_active ? 'Not linked' : 'Inactive' })),
    })
  }

  // Product catalog from the beyondGREEN Biotech Catalog 2026, minus anything staff hid.
  if (action === 'product-catalog') {
    const { data } = await admin.from('portal_catalog_items').select('id, sku, category, subcategory, name, specs, pack, image').eq('is_visible', true).order('sort')
    const items = ((data || []) as any[]).map(p => ({ ...p, image_url: imageUrl(p.image) }))
    const categories = CATEGORIES.filter(c => items.some(i => i.category === c.key))
    return J({ items, categories, can_quote: !!acct.customer_id })
  }

  if (action === 'account') {
    let customer: any = null
    if (acct.customer_id) {
      const { data } = await admin.from('customers').select('company_name, billing_address, shipping_address, payment_terms, phone, website, customer_status').eq('id', acct.customer_id).maybeSingle()
      customer = data
    }
    const [{ count: openReq }, { count: upcoming }] = await Promise.all([
      admin.from('portal_order_requests').select('id', { count: 'exact', head: true }).eq('portal_client_id', acct.id).eq('status', 'Submitted'),
      admin.from('portal_bookings').select('id', { count: 'exact', head: true }).eq('portal_client_id', acct.id).in('status', ['Confirmed', 'Requested']).gte('start_at', new Date().toISOString()),
    ])
    return J({
      nda_pending: ndaOpen,
      account: { name: acct.name, email: acct.email, phone: acct.phone, title: acct.title, company, approved, verified: !!acct.email_verified_at, linked: !!acct.customer_id, onboarding: acct.onboarding || {}, onboarding_submitted_at: acct.onboarding_submitted_at },
      customer: customer ? { company_name: customer.company_name, billing_address: customer.billing_address, shipping_address: customer.shipping_address, payment_terms: customer.payment_terms, status: customer.customer_status } : null,
      counts: { open_order_requests: openReq || 0, upcoming_calls: upcoming || 0 },
    })
  }

  if (action === 'orders') {
    const requests = ((await admin.from('portal_order_requests').select('id, request_number, po_number, po_file_name, requested_ship_date, status, lines, notes, decline_reason, sales_order_id, created_at').eq('portal_client_id', acct.id).order('created_at', { ascending: false }).limit(100)).data || []) as any[]
    if (!acct.customer_id) return J({ approved, orders: [], past_shipments: [], invoices: [], requests })
    // Only orders staff allowed on the portal ("Allow data transmitting" on the Sales Order).
    const allOrders = await customerOrders(acct.customer_id)
    const orders = allOrders.filter(o => o.client_portal_visible === true)
    const hiddenIds = new Set(allOrders.filter(o => o.client_portal_visible !== true).map(o => o.id))
    const ids = orders.map(o => o.id)
    const linesBy: Record<string, any[]> = {}, shipsBy: Record<string, any[]> = {}, woBy: Record<string, string> = {}
    let invoices: any[] = []
    if (ids.length) {
      const [{ data: lns }, { data: shs }, { data: inv }, { data: wos }, { data: prs }] = await Promise.all([
        admin.from('sales_order_lines').select('sales_order_id, line_number, sku, description, quantity, qty, quantity_shipped, unit_of_measure, unit_price, product_id, production_status, stock_item').in('sales_order_id', ids).order('line_number', { ascending: true }),
        admin.from('shipments').select('sales_order_id, ship_date, carrier, tracking_number, delivery_status, status, bol_number').in('sales_order_id', ids).order('ship_date', { ascending: false }),
        admin.from('invoices').select('sales_order_id, invoice_number_display, invoice_number, invoice_date, due_date, total_amount, balance_due, status, po_number').eq('customer_id', acct.customer_id).not('is_active', 'is', false).order('invoice_date', { ascending: false }).limit(200),
        admin.from('work_orders').select('sales_order_id, product_id, status').in('sales_order_id', ids).neq('status', 'Cancelled'),
        admin.from('purchasing_requests').select('source_sales_order_id, order_ref, supplier_pn, name, custom_name, status, estimated_dock_date').or(`source_sales_order_id.in.(${ids.join(',')}),order_ref.in.(${orders.map(o => o.order_number).filter((n: any) => n && /^[A-Za-z0-9-]+$/.test(String(n))).map((n: any) => `"${n}"`).join(',') || '"-"'})`).not('is_active', 'is', false).not('status', 'in', '("PO Canceled","Cancelled")'),
      ])
      const idByNumber: Record<string, string> = {}
      for (const o of orders) if (o.order_number) idByNumber[String(o.order_number)] = o.id
      // Purchases raised for each order, keyed by the SKU they buy (supplier_pn, else the "SKU — name" prefix).
      const prBy: Record<string, any[]> = {}
      for (const r of (prs || []) as any[]) {
        // Linked by the autopilot (source order) or typed by purchasing (Order # field).
        const oid = r.source_sales_order_id || idByNumber[String(r.order_ref || '').trim()]
        const k = String(r.supplier_pn || String(r.name || '').split(' — ')[0] || '').trim().toUpperCase()
        if (oid && k) (prBy[`${oid}|${k}`] ||= []).push(r)
      }
      // Bill of materials for the line SKUs, so a made item can see whether its materials are in.
      const skus = Array.from(new Set(((lns || []) as any[]).map(l => String(l.sku || '').trim().toUpperCase()).filter(Boolean)))
      const bomBy: Record<string, string[]> = {}
      if (skus.length && Object.keys(prBy).length) {
        const { data: bom } = await admin.from('product_bom').select('finished_good_sku, component_sku').in('finished_good_sku', skus)
        for (const b of (bom || []) as any[]) (bomBy[String(b.finished_good_sku).trim().toUpperCase()] ||= []).push(String(b.component_sku || '').trim().toUpperCase())
      }
      const purchaseFor = (l: any) => {
        const sku = String(l.sku || '').trim().toUpperCase()
        const comps = bomBy[sku] || []
        const own = prBy[`${l.sales_order_id}|${sku}`] || []
        const mats = comps.flatMap(c => prBy[`${l.sales_order_id}|${c}`] || [])
        return { buy: comps.length ? null : rollBuy(own), mats: rollBuy(mats) }
      }
      for (const w of (wos || []) as any[]) if (w.product_id) woBy[`${w.sales_order_id}|${w.product_id}`] = w.status
      for (const l of (lns || []) as any[]) (linesBy[l.sales_order_id] ||= []).push({ sku: l.sku, description: l.description, quantity: num(l.quantity ?? l.qty), shipped: num(l.quantity_shipped), unit: l.unit_of_measure, unit_price: l.unit_price != null ? Number(l.unit_price) : null, product_id: l.product_id, production_status: l.production_status, stock_item: !!l.stock_item, wo_status: l.product_id ? woBy[`${l.sales_order_id}|${l.product_id}`] || null : null, ...purchaseFor(l) })
      for (const s of (shs || []) as any[]) (shipsBy[s.sales_order_id] ||= []).push({ date: s.ship_date, carrier: s.carrier, tracking: s.tracking_number, status: s.status || s.delivery_status, bol: s.bol_number })
      invoices = ((inv || []) as any[]).filter(i => !i.sales_order_id || !hiddenIds.has(i.sales_order_id)).map(i => ({ number: i.invoice_number_display || (i.invoice_number ? String(i.invoice_number) : ''), date: i.invoice_date, due: i.due_date, total: num(i.total_amount), balance: num(i.balance_due), status: i.status, po: i.po_number, sales_order_id: i.sales_order_id }))
    }
    const mapped = orders.map(o => {
      const st = clientStage('so', o.status)
      const lines = (linesBy[o.id] || []).map(l => ({ sku: l.sku, description: l.description, quantity: l.quantity, shipped: l.shipped, unit: l.unit, unit_price: l.unit_price, product_id: l.product_id, stage: lineStage(l, st) }))
      // Order-level summary built from the items, so a split order reads e.g. "1 of 3 items shipped".
      const shippedN = lines.filter(l => l.stage.label === 'Shipped').length
      const summary = lines.length > 1 && shippedN > 0 && shippedN < lines.length ? `${shippedN} of ${lines.length} items shipped` : null
      return { id: o.id, number: o.order_number, po: o.po_number, name: o.client_portal_name || null, date: o.order_date || o.created_at, received: o.order_date || o.created_at, lead_time_days: o.lead_time_days ?? null, ship_by: o.required_ship_date, shipped_on: o.ship_date, stage: st, summary, open: !CLOSED_SO.has(o.status || ''), total: num(o.total), carrier: o.carrier, tracking: o.tracking_number, lines, shipments: shipsBy[o.id] || [] }
    })
    // Older history imported from QuickBooks lives in shipments with only a customer name.
    let past_shipments: any[] = []
    const { data: cust } = await admin.from('customers').select('company_name, merged_from_names').eq('id', acct.customer_id).maybeSingle()
    const names = [(cust as any)?.company_name, ...(((cust as any)?.merged_from_names || []) as string[])].filter(Boolean)
    if (names.length) {
      // QuickBooks spelled names many ways ("City of X", "City of X, WA", "City of X, Washington"),
      // so match each known name and anything that starts with it followed by a comma.
      const safe = names.map(n => String(n).replace(/[(),"*%\\]/g, ' ').replace(/\s+/g, ' ').trim()).filter(n => n.length >= 5)
      const or = safe.flatMap(n => [`customer_name.ilike."${n}"`, `customer_name.ilike."${n},*"`]).join(',')
      const { data: ps } = or ? await admin.from('shipments').select('ship_date, order_date, po_number, carrier, tracking_number, delivery_status, total_value').is('sales_order_id', null).or(or).order('ship_date', { ascending: false, nullsFirst: false }).limit(150) : { data: [] as any[] }
      past_shipments = ((ps || []) as any[]).map(s => ({ date: s.ship_date || s.order_date, po: s.po_number, carrier: s.carrier, tracking: s.tracking_number, status: s.delivery_status, total: num(s.total_value) }))
    }
    return J({ approved, orders: mapped, past_shipments, invoices, requests })
  }

  if (action === 'catalog') {
    // Clients order only their own products: SKUs they have bought or been quoted, at their prices.
    const q = str(req.nextUrl.searchParams.get('q'), 60).toLowerCase()
    const list = acct.customer_id ? await customerItems(acct.customer_id) : []
    const search = q.length >= 2 ? list.filter((i: any) => `${i.sku || ''} ${i.name || ''} ${i.description || ''}`.toLowerCase().includes(q)).slice(0, 25) : []
    return J({ approved, items: list, search })
  }

  // Items we are sourcing for this customer outside a sales order, with where each one stands.
  if (action === 'sourcing') {
    if (!acct.customer_id) return J({ items: [] })
    return J({ items: await customerSourcing(acct.customer_id) })
  }

  // Sample requests: what they can pick, where it ships by default, our shipping coverage, and past requests.
  if (action === 'samples') {
    const cap = capOf(await portalSetting(SAMPLE_CAP_KEY))
    const own = acct.customer_id ? (await customerItems(acct.customer_id)).map((i: any) => ({ key: i.key, sku: i.sku, name: i.name || i.description, unit: i.unit })) : []
    const { data: cat } = await admin.from('portal_catalog_items').select('id, sku, category, name, pack').eq('is_visible', true).order('sort')
    let ship_to: string | null = null, requests: any[] = []
    if (acct.customer_id) {
      const { data: cu } = await admin.from('customers').select('shipping_address').eq('id', acct.customer_id).maybeSingle()
      ship_to = (cu as any)?.shipping_address || null
      const since = new Date(Date.now() - 1000 * 60 * 60 * 24 * 365).toISOString()
      const { data: ss } = await admin.from('sample_submissions')
        .select('id, product, status, group_name, ship_to_address, shipped_via, tracking_number, shipped_at, delivered_at, estimated_delivery_date, created_at')
        .eq('customer_id', acct.customer_id).gte('created_at', since).order('created_at', { ascending: false }).limit(40)
      const list = (ss || []) as any[]
      const linesBy: Record<string, any[]> = {}
      if (list.length) {
        const { data: ls } = await admin.from('sample_submission_lines').select('sample_id, line_number, name, sku, quantity, uom').in('sample_id', list.map(r => r.id)).order('line_number')
        for (const l of (ls || []) as any[]) (linesBy[l.sample_id] ||= []).push({ name: l.name, sku: l.sku, quantity: num(l.quantity), unit: l.uom })
      }
      requests = list.map(r => ({
        id: r.id, date: r.created_at, stage: sampleStage(r), product: r.product, lines: linesBy[r.id] || [], ship_to: r.ship_to_address,
        carrier: r.shipped_via, tracking: r.tracking_number, shipped_on: r.shipped_at, delivered_on: r.delivered_at, eta: r.estimated_delivery_date,
      }))
    }
    const used = cap != null && acct.customer_id ? await sampleShipUsed(acct.customer_id) : null
    return J({ approved, cap, used, remaining: cap != null && used != null ? Math.max(0, cap - used) : null, shipping_note: shippingNote(cap), own, catalog: (cat || []) as any[], ship_to, contact: { name: acct.name, email: acct.email, phone: acct.phone, company }, requests })
  }

  if (action === 'projects') {
    if (!acct.customer_id) return J({ projects: [] })
    const { data: rfqs } = await admin.from('quotations').select('id, quote_number, client_portal_name, status, notes, created_at, updated_at').eq('customer_id', acct.customer_id).eq('type', 'rfq').not('is_active', 'is', false).order('created_at', { ascending: false }).limit(100)
    const list = (rfqs || []) as any[]
    const ids = list.map(r => r.id)
    const filesBy: Record<string, any[]> = {}, quotesBy: Record<string, any[]> = {}
    if (ids.length) {
      const { data: fa } = await admin.from('file_attachments').select('record_id, file_name, storage_path').eq('record_type', 'quotation_art').in('record_id', ids)
      for (const f of (fa || []) as any[]) (filesBy[f.record_id] ||= []).push({ name: f.file_name, url: await signedDownload(f.storage_path) })
    }
    const { data: hist } = ids.length ? await admin.from('portal_status_history').select('source_id, status, created_at').eq('source_type', 'quotation').in('source_id', ids).order('created_at', { ascending: true }) : { data: [] as any[] }
    const histBy: Record<string, any[]> = {}
    for (const h of (hist || []) as any[]) (histBy[h.source_id] ||= []).push(h)
    // Formal quotes the team issued for this customer after each project was opened
    const { data: qs } = await admin.from('quotations').select('id, quote_number, status, created_at').eq('customer_id', acct.customer_id).neq('type', 'rfq').in('status', ['Sent', 'Accepted', 'Converted']).order('created_at', { ascending: false }).limit(50)
    const formal = (qs || []) as any[]
    for (const r of list) quotesBy[r.id] = formal.filter(q => q.created_at >= r.created_at).map(q => ({ id: q.id, number: q.quote_number, status: q.status }))
    const projects = list.map(r => {
      const projStage = (() => {
        const s = String(r.status || '').toLowerCase()
        if (s.includes('accept') || s.includes('convert') || s.includes('won')) return { label: 'Approved', tone: 'green' }
        if (s.includes('sent') || s.includes('quoted')) return { label: 'Quote Ready', tone: 'blue' }
        if (s.includes('reject') || s.includes('lost') || s.includes('declin')) return { label: 'Closed', tone: 'red' }
        if (s.includes('expire')) return { label: 'Expired', tone: 'gray' }
        return { label: 'In Review', tone: 'amber' }
      })()
      return { id: r.id, number: r.quote_number, name: r.client_portal_name || r.quote_number, stage: projStage, created: r.created_at, updated: r.updated_at, details: r.notes, files: filesBy[r.id] || [], quotes: quotesBy[r.id] || [], history: (histBy[r.id] || []).map(h => ({ status: h.status, date: h.created_at })) }
    })
    return J({ projects })
  }

  if (action === 'quotes') {
    if (!acct.customer_id) return J({ quotes: [] })
    const { data: qs } = await admin.from('quotations')
      .select('id, quote_number, status, quote_date, expiry_date, subtotal, total, total_value, payment_terms, price_term, notes, client_portal_name, client_portal_visible, doc_style, type')
      .eq('customer_id', acct.customer_id).neq('type', 'rfq').not('is_active', 'is', false)
      .order('created_at', { ascending: false }).limit(100)
    // Only quotes that were actually sent (or explicitly shared) — never drafts.
    const list = ((qs || []) as any[]).filter(q => q.client_portal_visible || ['Sent', 'Accepted', 'Converted', 'Expired', 'Rejected', 'Quoted'].includes(q.status))
      .filter(q => !['Draft', 'Quoting'].includes(q.status))
    const ids = list.map(q => q.id)
    const linesBy: Record<string, any[]> = {}
    if (ids.length) {
      const { data: lns } = await admin.from('quotation_lines').select('quotation_id, quote_id, line_number, sku, description, product_name, quantity, qty, unit_of_measure, unit_price, line_total, pcs_per_case, case_price').or(`quotation_id.in.(${ids.join(',')}),quote_id.in.(${ids.join(',')})`).order('line_number', { ascending: true })
      for (const l of (lns || []) as any[]) {
        const k = l.quotation_id || l.quote_id
        const qty = num(l.quantity ?? l.qty)
        ;(linesBy[k] ||= []).push({ sku: l.sku, description: l.description || l.product_name, quantity: qty, unit: l.unit_of_measure, unit_price: l.unit_price != null ? Number(l.unit_price) : null, line_total: l.line_total != null ? Number(l.line_total) : (l.unit_price != null ? qty * Number(l.unit_price) : null), pcs_per_case: l.pcs_per_case, case_price: l.case_price })
      }
    }
    const today = new Date().toISOString().slice(0, 10)
    const quotes = list.map(q => {
      const expired = q.expiry_date && q.expiry_date < today && q.status === 'Sent'
      const isEstimate = q.doc_style === 'estimate'
      return { id: q.id, number: q.quote_number, name: q.client_portal_name, status: expired ? 'Expired' : q.status, stage: clientStage('quote', expired ? 'expired' : q.status), date: q.quote_date, expires: q.expiry_date, total: isEstimate ? null : num(q.total || q.total_value), terms: q.payment_terms, price_term: q.price_term, notes: q.notes, estimate: isEstimate, can_accept: q.status === 'Sent' && !expired && !isEstimate, lines: linesBy[q.id] || [] }
    })
    return J({ quotes })
  }

  if (action === 'slots') {
    const cands = candidateSlots()
    if (!cands.length) return J({ mode: 'request', tz: BOOKING_TZ, slots: [] })
    const busy = await outlookBusy(cands[0].start, cands[cands.length - 1].end)
    // Also remove slots already booked through the portal
    const { data: booked } = await admin.from('portal_bookings').select('start_at, end_at').eq('host_email', BOOKING_HOST).eq('status', 'Confirmed').gte('start_at', cands[0].start.toISOString())
    const portalBusy = ((booked || []) as any[]).map(b => ({ start: Date.parse(b.start_at), end: Date.parse(b.end_at) }))
    const mode = busy ? 'live' : 'request'
    const free = freeSlots(cands, [...(busy || []), ...portalBusy])
    return J({ mode, tz: BOOKING_TZ, minutes: SLOT_MINUTES, slots: free.map(s => s.start.toISOString()) })
  }

  if (action === 'bookings') {
    const { data } = await admin.from('portal_bookings').select('id, topic, start_at, end_at, status, zoom_join_url, preferred_times, notes, created_at').eq('portal_client_id', acct.id).order('start_at', { ascending: false, nullsFirst: true }).limit(50)
    return J({ bookings: data || [] })
  }

  if (action === 'documents') {
    // Only files for this customer: what beyondGREEN shared with them and what they uploaded.
    // No standard (all-client) documents.
    const shared: any[] = []; const mine: any[] = []
    if (acct.customer_id) {
      const { data } = await admin.from('portal_shared_documents').select('id, name, category, description, storage_path, url, uploaded_by_client, created_at').eq('customer_id', acct.customer_id).eq('is_active', true).order('created_at', { ascending: false })
      for (const d of (data || []) as any[]) {
        const row = { id: d.id, name: d.name, category: d.category, description: d.description, date: d.created_at, url: d.url || (d.storage_path ? await signedDownload(d.storage_path, 900) : null), download: d.storage_path ? await signedDownload(d.storage_path, 900, dlName(d.name, d.storage_path)) : null }
        if (d.uploaded_by_client) mine.push(row); else shared.push(row)
      }
    }
    // Files this client attached elsewhere in the portal (onboarding, projects, order POs).
    // Scoped to this customer's own records AND uploaded by this login, so nothing from other accounts can appear.
    const fa: any[] = []
    if (acct.customer_id) {
      const { data: qs } = await admin.from('quotations').select('id').eq('customer_id', acct.customer_id)
      const qIds = ((qs || []) as any[]).map(q => q.id)
      const { data: a1 } = await admin.from('file_attachments').select('id, file_name, storage_path, record_type, created_at').eq('record_type', 'customers').eq('record_id', acct.customer_id).ilike('uploaded_by', likeExact(acct.email)).limit(100)
      fa.push(...((a1 || []) as any[]))
      if (qIds.length) { const { data: a2 } = await admin.from('file_attachments').select('id, file_name, storage_path, record_type, created_at').eq('record_type', 'quotation_art').in('record_id', qIds).ilike('uploaded_by', likeExact(acct.email)).limit(100); fa.push(...((a2 || []) as any[])) }
      fa.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)))
    }
    for (const f of fa) mine.push({ id: f.id, name: f.file_name, category: f.record_type === 'customers' ? 'Onboarding' : 'Project file', date: f.created_at, url: f.storage_path ? await signedDownload(f.storage_path, 900) : null, download: f.storage_path ? await signedDownload(f.storage_path, 900, dlName(f.file_name, f.storage_path)) : null })
    const { data: po } = await admin.from('portal_order_requests').select('id, request_number, po_file_name, po_storage_path, created_at').eq('portal_client_id', acct.id).not('po_storage_path', 'is', null).order('created_at', { ascending: false }).limit(100)
    for (const r of (po || []) as any[]) mine.push({ id: r.id, name: r.po_file_name || 'Purchase order', category: `PO for ${r.request_number}`, date: r.created_at, url: await signedDownload(r.po_storage_path, 900), download: await signedDownload(r.po_storage_path, 900, dlName(r.po_file_name || 'Purchase order', r.po_storage_path)) })
    return J({ shared, mine })
  }

  if (action === 'pack') {
    const family = str(new URL(req.url).searchParams.get('family'), 60)
    const p = await packUrl(family)
    if (!p) return bad('That pack is not available right now. Please message us.', 404)
    await admin.from('site_compliance_downloads').insert({ family_key: family, portal_client_id: acct.id, email: acct.email, source: 'portal' })
    return NextResponse.redirect(p.url, 302)
  }

  // Reports: stock we hold for this customer
  if (action === 'stock-held') {
    if (!acct.customer_id) return J({ rows: [] })
    const { data: cust } = await admin.from('customers').select('email').eq('id', acct.customer_id).maybeSingle()
    const emails = [acct.email, (cust as any)?.email].filter(Boolean).map((e: string) => e.toLowerCase())
    const { data: heads } = await admin.from('private_label_stock').select('id, order_number, status, po_number, customer_id, customer_email, updated_at, notes').eq('status', 'Stocked in Warehouse')
    const mine = ((heads || []) as any[]).filter(h => h.customer_id === acct.customer_id || (h.customer_email && emails.includes(String(h.customer_email).toLowerCase())))
    const rows: any[] = []
    if (mine.length) {
      const { data: lines } = await admin.from('private_label_stock_lines').select('pls_id, sku, quantity, completed_qty, unit_of_measure, product_id, products(product_name)').in('pls_id', mine.map(h => h.id))
      for (const l of (lines || []) as any[]) {
        const h = mine.find(x => x.id === l.pls_id)
        const onHand = Number(l.completed_qty) > 0 ? Number(l.completed_qty) : Number(l.quantity) || 0
        if (onHand > 0) rows.push({ stock_id: l.pls_id, ref: h?.order_number || h?.po_number || '', sku: l.sku, name: l.products?.product_name || l.sku, on_hand: onHand, unit: l.unit_of_measure || 'Packs', updated_at: h?.updated_at })
      }
    }
    return J({ rows })
  }

  // Reports: SB 54 / EPR data (units, material and weight per SKU for a date range)
  if (action === 'epr' || action === 'impact') {
    if (!acct.customer_id) return J({ rows: [], missing: [] })
    const u = new URL(req.url).searchParams
    const from = /^\d{4}-\d{2}-\d{2}$/.test(u.get('from') || '') ? u.get('from') : null
    const to = /^\d{4}-\d{2}-\d{2}$/.test(u.get('to') || '') ? u.get('to') : null
    const agg: Record<string, any> = {}
    for (const l of await customerLines(acct.customer_id, from, to)) {
      const p = l.products || null
      const sku = p?.sku || l.sku || '(no SKU)'
      const q = Number(l.quantity ?? l.qty) || 0
      if (!q) continue
      const fam = familyOfProduct(p || { sku: l.sku, product_name: l.description })
      const a = agg[sku] ||= { sku, name: p?.product_name || l.description || sku, family: fam, ordered: {}, pieces: 0, pieces_known: true, grams_each: Number(p?.weight_per_unit_grams) || Number(p?.straw_weight_g) || null, material: p?.epr_material || (fam ? FAMILY_MATERIAL[fam] : null) || null, orders: new Set<string>() }
      const uom = String(l.unit_of_measure || p?.unit_of_measure || 'units')
      a.ordered[uom] = (a.ordered[uom] || 0) + q
      const pc = piecesOf(q, l.unit_of_measure, p)
      if (pc == null) a.pieces_known = false; else a.pieces += pc
      if (l.order?.order_number) a.orders.add(l.order.order_number)
    }
    const rows = Object.values(agg).map((a: any) => ({ ...a, orders: Array.from(a.orders).length, ordered: Object.entries(a.ordered).map(([k, v]) => `${Number(v).toLocaleString('en-US')} ${k}`).join(', '), total_kg: a.pieces_known && a.grams_each ? Math.round(a.pieces * a.grams_each) / 1000 : null })).sort((x: any, y: any) => String(x.family || 'z').localeCompare(String(y.family || 'z')) || x.sku.localeCompare(y.sku))
    const missing = rows.filter((r: any) => !r.grams_each || !r.material || !r.pieces_known).map((r: any) => ({ sku: r.sku, name: r.name, needs: [!r.grams_each && 'weight per unit', !r.material && 'material type', !r.pieces_known && 'pieces per pack or case'].filter(Boolean) }))
    if (action === 'impact') {
      const fams = await listFamilies(true)
      const byFam: Record<string, any> = {}
      for (const r of rows as any[]) { const k = r.family || 'other'; const b = byFam[k] ||= { key: k, name: fams.find(f => f.key === k)?.name || 'Other items', skus: 0, pieces: 0, pieces_known: true, certs: (fams.find(f => f.key === k)?.documents || []).filter((d: any) => d.kind === 'certificate' || d.kind === 'listing').map((d: any) => d.label) }; b.skus++; if (r.pieces_known) b.pieces += r.pieces; else b.pieces_known = false }
      return J({ from, to, company, categories: Object.values(byFam), rows, missing })
    }
    return J({ from, to, company, rows, missing })
  }

  return bad('not found', 404)
}

// ═══════════════════════════════ POST ══════════════════════════════
// Public website forms (byndgrn.com / beyondgreenbiotech.com / the new site) post here cross-origin.
const FORM_ORIGINS = ['https://byndgrn.com', 'https://www.byndgrn.com', 'https://beyondgreenbiotech.com', 'https://www.beyondgreenbiotech.com', 'https://beyondgreen-site.vercel.app', 'http://localhost:3123']
function corsHeaders(req: NextRequest): Record<string, string> {
  const o = req.headers.get('origin') || ''
  const ok = FORM_ORIGINS.includes(o) || /^https:\/\/beyondgreen-site-[a-z0-9-]+\.vercel\.app$/.test(o)
  return ok ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : {}
}
export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) })
}

const TOPIC_ROUTE: Record<string, string[]> = {}
const SALES_TOPICS = ['Buy for my business', 'Contract manufacturing', 'Private label', 'Custom printing', 'Order support', 'Samples', 'Distributor or reseller', 'Spec sheet request', 'Spork pre-order', 'US cup pre-launch']

// Spam screening for public contact forms. Junk is still stored (status Spam, with the reason in details)
// so it can be reviewed, but it creates no lead, sends no team email and no auto-reply.
const SPAM_RULES: [string, RegExp][] = [
  ['breeder pitch', /\bbreeders?\b|\bpupp(?:y|ies)\b[\s\S]{0,120}\b(?:homes?|families|waitlist|deposit)\b/i],
  ['finance pitch', /\bMCA\b|merchant cash advance|working capital|private capital|business loans?|line of credit|interested in backing|investment opportunit|daily (?:MCA )?pulls/i],
  ['marketing pitch', /guest post|backlink|\bSEO\b|who (?:looks after|manages|runs) the blog|free call to talk|what AI could do|AI companies are paying|outsourced[\s\S]{0,40}sales|lead generation|appointment setting|full.cycle B2B sales|seeking new customers in|marketing department for|radio show|sponsorship (?:package|opportunit)|from first enquiry to quote/i],
  ['fake project', /planning a commercial project and are seeking a qualified company|put together a document that outlines|we need reliable suppliers for|prime contractor for federal|federal agencies buy/i],
  ['event or vendor pitch', /largest B2B event|(?:exhibitor|booth) space|we have over \d+ years of experience in manufacturing|global business division/i],
]
async function spamReason(o: { topic: string; name: string; company: string; email: string; message: string; ip: string; t: number }): Promise<string> {
  if (o.topic === 'Vendor or service pitch') return 'vendor or service pitch'
  if (!o.t) return 'sent without the website form script'
  const text = `${o.name}\n${o.company}\n${o.message}`
  for (const [why, re] of SPAM_RULES) if (re.test(text)) return why
  const links = (o.message.match(/https?:\/\/|www\./gi) || []).length - (o.message.match(/byndgrn\.com/gi) || []).length
  if (links >= 2) return 'several links'
  // Same sender or same text as something already marked Spam.
  const since = new Date(Date.now() - 90 * 86400000).toISOString()
  const { count: byEmail } = await admin.from('website_inquiries').select('id', { count: 'exact', head: true }).eq('status', 'Spam').gte('created_at', since).eq('email', o.email)
  if ((byEmail || 0) > 0) return 'sender already marked spam'
  if (o.ip) {
    const { count: byIp } = await admin.from('website_inquiries').select('id', { count: 'exact', head: true }).eq('status', 'Spam').gte('created_at', new Date(Date.now() - 30 * 86400000).toISOString()).eq('ip', o.ip)
    if ((byIp || 0) > 0) return 'network already marked spam'
  }
  const head = o.message.slice(0, 80)
  if (head.length >= 40) {
    const { count: same } = await admin.from('website_inquiries').select('id', { count: 'exact', head: true }).eq('status', 'Spam').gte('created_at', since).ilike('message', likeExact(head) + '%')
    if ((same || 0) > 0) return 'same text as earlier spam'
  }
  return ''
}

async function websiteForm(req: NextRequest, body: any): Promise<NextResponse> {
  const h = corsHeaders(req)
  const out = (b: any, status = 200) => NextResponse.json(b, { status, headers: { ...h, 'Cache-Control': 'no-store' } })
  if (str(body.website_url)) return out({ ok: true })
  // Internal page-by-page site review notes (review mode on the website). Stored only: no emails, no leads.
  if (body.kind === 'site-review') {
    const key = str(body.review_key, 100)
    const { data: cfg } = await admin.from('portal_config').select('value').eq('key', 'site_review_key').maybeSingle()
    if (!key || !cfg || key !== String((cfg as any).value)) return out({ error: 'Review link expired. Ask Claude for a new one.' }, 403)
    if (body.list) {
      const { data } = await admin.from('website_inquiries').select('id, page, message, details, status, created_at').eq('kind', 'site-review').order('created_at', { ascending: true }).limit(500)
      return out({ ok: true, notes: data || [] })
    }
    // Photo upload from the review panel: one downscaled image per call, stored in the public erp-images bucket.
    if (body.upload) {
      const m = /^data:(image\/(jpeg|png|webp|gif));base64,(.+)$/.exec(String(body.upload || ''))
      if (!m) return out({ error: 'Please pick a JPG, PNG, WebP or GIF photo.' }, 400)
      const buf = Buffer.from(m[3], 'base64')
      if (buf.length > 4_000_000) return out({ error: 'That photo is too large. Please try a smaller one.' }, 413)
      const ext = m[2] === 'jpeg' ? 'jpg' : m[2]
      const base = str(body.filename, 80).replace(/\.[a-z0-9]+$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'photo'
      const path = `site-review/${new Date().toISOString().slice(0, 10)}/${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${base}.${ext}`
      const { error: upErr } = await admin.storage.from('erp-images').upload(path, buf, { contentType: m[1], upsert: false })
      if (upErr) return out({ error: 'Upload failed. Please try again.' }, 500)
      const { data: pub } = admin.storage.from('erp-images').getPublicUrl(path)
      return out({ ok: true, url: pub.publicUrl })
    }
    const message = str(body.message, 5000)
    if (!message && !(Array.isArray(body.changes) && body.changes.length)) return out({ error: 'Add a change first.' }, 400)
    const details: Record<string, string> = {}
    for (const k of ['element', 'status', 'viewport', 'batch', 'tag']) if (str(body[k])) details[k] = str(body[k], 600)
    // A page submission sends several changes at once; each change is its own row (status Submitted) so it can be tracked to Done.
    const items: any[] = Array.isArray(body.changes) ? body.changes.slice(0, 40) : [{ message, element: body.element, tag: body.tag }]
    const rows = items.map((c: any) => ({ kind: 'site-review', topic: 'Site review', name: str(body.name, 120) || 'Rudy Patel', email: 'rudyp@beyondgreenbiotech.com', message: str(c.message, 5000) || message, details: { ...details, element: str(c.element, 600), tag: str(c.tag, 80), ...(Array.isArray(c.photos) && c.photos.length ? { photos: c.photos.map((u: any) => str(u, 400)).filter((u: string) => /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/erp-images\/site-review\//.test(u)).slice(0, 10) } : {}) }, page: str(body.page, 200) || null, status: str(body.status, 20) === 'approved' ? 'Approved' : 'Submitted' }))
    await admin.from('website_inquiries').insert(rows)
    return out({ ok: true })
  }
  if (num(body.t) && Date.now() - num(body.t) < 2500) return out({ ok: true })
  const name = str(body.name, 120), email = str(body.email, 200).toLowerCase(), company = str(body.company, 200)
  const topic = str(body.topic, 80) || str(body.kind, 40) || 'General'
  const message = str(body.message, 5000) || (topic === 'Spork pre-order' ? `Joined the spork launch list (Q1 2027).${str(body.volume) ? ' Estimated volume: ' + str(body.volume, 80) + '.' : ''}` : topic === 'US cup pre-launch' ? `Joined the US cup pre-launch list (Q1 2027).${str(body.item) ? ' Sizes: ' + str(body.item, 80) + '.' : ''}${str(body.volume) ? ' Volume: ' + str(body.volume, 80) + '.' : ''}` : '')
  if (!name) return out({ error: 'Please enter your name.' }, 400)
  if (!EMAIL_RE.test(email)) return out({ error: 'Please enter a valid email.' }, 400)
  if (!message && body.kind !== 'careers') return out({ error: 'Please add a short message.' }, 400)
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
  if (ip) {
    const { count } = await admin.from('website_inquiries').select('id', { count: 'exact', head: true }).eq('ip', ip).gte('created_at', new Date(Date.now() - 3600000).toISOString())
    if ((count || 0) >= 8) return out({ error: 'Too many messages from this network. Please email info@byndgrn.com.' }, 429)
  }
  const extra: Record<string, string> = {}
  for (const k of ['phone', 'role', 'volume', 'products', 'location', 'zip', 'linkedin', 'interest', 'timeline', 'branding', 'service', 'item', 'monthly_cases', 'landed_cost']) if (str(body[k])) extra[k] = str(body[k], 300)
  const spam = await spamReason({ topic, name, company, email, message, ip, t: num(body.t) })
  if (spam) {
    await admin.from('website_inquiries').insert({ kind: str(body.kind, 40) || 'contact', topic, name, company: company || null, email, phone: extra.phone || null, message: message || null, details: { ...extra, spam_reason: spam }, page: str(body.page, 200) || null, ip: ip || null, status: 'Spam' })
    return out({ ok: true })
  }
  // Sales-type inquiries become (or attach to) a Lead on Customer/Leads.
  let customerId: string | null = null
  if (SALES_TOPICS.includes(topic) || body.kind === 'contact') {
    const { data: hit } = await admin.from('customers').select('id').ilike('email', likeExact(email)).not('is_merged', 'is', true).limit(1)
    if (hit && hit.length) customerId = (hit[0] as any).id
    else if (SALES_TOPICS.includes(topic)) {
      const { data: created } = await admin.from('customers').insert({ company_name: company || name, contact_name: name, email, phone: extra.phone || null, board: 'customer', customer_status: 'Lead', lead_source: `Website: ${topic}`, is_active: true, is_scraped_lead: false, notes: `Website inquiry (${topic}): ${message.slice(0, 900)}` }).select('id').single()
      customerId = (created as any)?.id || null
    }
  }
  await admin.from('website_inquiries').insert({ kind: str(body.kind, 40) || 'contact', topic, name, company: company || null, email, phone: extra.phone || null, message: message || null, details: extra, page: str(body.page, 200) || null, ip: ip || null, customer_id: customerId })
  const to = topic === 'Order support' ? NOTIFY_ORDERS : NOTIFY_SIGNUPS
  const rows = Object.entries(extra).map(([k, v]) => `<br><strong>${esc(k)}:</strong> ${esc(v)}`).join('')
  await notifyTeam({ to, from: email, subject: `Website: ${topic} · ${company || name}`, message: `Website inquiry (${topic}) from ${name}${company ? ' at ' + company : ''}: ${message.slice(0, 200)}`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">New website inquiry: ${esc(topic)}</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6"><strong>${esc(name)}</strong>${company ? ' · ' + esc(company) : ''}<br>${esc(email)}${rows}</p>${message ? `<div style="background:#f5f6fa;border-left:3px solid #037f4c;padding:12px 16px;font-size:14px;white-space:pre-wrap;line-height:1.5">${esc(message)}</div>` : ''}<p style="font-size:12px;color:#6b7280">Sent from ${esc(str(body.page, 200) || 'the website')}.${customerId ? ' Linked to Customer/Leads.' : ''}</p>`, contextPath: customerId ? `/sales/customers?item=${customerId}` : '/bizdev/client-portals', replyTo: email })
  await sendEmail({ to: [email], subject: 'We received your message', html: `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Thank you, ${esc(name.split(' ')[0])}</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">We received your message about <strong>${esc(topic)}</strong>. Someone from our team in Santa Ana will reply within one business day.</p><p style="margin:0;font-size:14px;line-height:1.6">If you are a current client, you can request access to our client portal to track orders, reorder and book a call any time.</p>${button(`${PORTAL_URL}/portal/signup`, 'Request portal access')}` })
  void TOPIC_ROUTE
  return out({ ok: true })
}

export async function POST(req: NextRequest, { params }: { params: { action: string } }) {
  const action = params.action
  const body = await req.json().catch(() => ({})) as any

  if (action === 'contact') return websiteForm(req, body)

  // ── Public: request access (current clients only). Creates a request, never an account. ──
  if (action === 'request-access' || action === 'signup') {
    if (str(body.website_url)) return J({ ok: true })                         // honeypot
    if (num(body.t) && Date.now() - num(body.t) < 2500) return J({ ok: true })  // filled in by a bot
    const email = str(body.email, 200).toLowerCase()
    const company = str(body.company, 200)
    const name = str(body.name, 120)
    const accountRef = str(body.account_ref, 160)
    if (!company) return bad('Please enter your company name.')
    if (!name) return bad('Please enter your name.')
    if (!EMAIL_RE.test(email)) return bad('Please enter a valid work email.')
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    if (ip) {
      const { count } = await admin.from('portal_access_requests').select('id', { count: 'exact', head: true }).eq('signup_ip', ip).gte('created_at', new Date(Date.now() - 3600000).toISOString())
      if ((count || 0) >= 5) return bad('Too many requests from this network. Please try again later or email info@byndgrn.com.', 429)
    }
    // One open request per email is enough; answer the same way either way.
    const { data: open } = await admin.from('portal_access_requests').select('id').ilike('email', likeExact(email)).eq('status', 'Pending').limit(1)
    if (!open || !open.length) {
      const { error } = await admin.from('portal_access_requests').insert({ company, name, email, phone: str(body.phone, 40) || null, title: str(body.title, 80) || null, account_ref: accountRef || null, message: str(body.message, 1000) || null, signup_ip: ip || null })
      if (error) return bad('Could not send the request. Please try again.', 500)
      await notifyTeam({ to: NOTIFY_SIGNUPS, from: email, subject: `Portal access request: ${company}`, message: `${company} (${name}, ${email}) asked for client portal access. Match them to a customer and send an invite, or decline.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">Portal access request</p><p style="margin:0;font-size:14px;line-height:1.6"><strong>${esc(company)}</strong><br>${esc(name)}${body.title ? ' · ' + esc(body.title) : ''}<br>${esc(email)}${body.phone ? ' · ' + esc(body.phone) : ''}${accountRef ? '<br>Reference: ' + esc(accountRef) : ''}${body.message ? '<br><br>' + esc(str(body.message, 1000)) : ''}</p><p style="margin:10px 0 0;font-size:13px;color:#6b7280">Nothing is created until you approve it. Only current clients should be invited.</p>`, contextPath: '/bizdev/client-portals?tab=signups', replyTo: email })
      await sendEmail({ to: [email], bcc: [], replyTo: CLIENT_REPLY_TO, subject: 'We received your portal access request', html: `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Thank you, ${esc(name.split(' ')[0])}</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">We received your request for access to the beyondGREEN client portal for <strong>${esc(company)}</strong>. The portal is for current clients. Once we confirm your account, you will receive an invitation by email to set your password.</p><p style="margin:0;font-size:13px;color:#6b7280">If you did not make this request, you can ignore this email.</p>` })
    }
    return J({ ok: true })
  }

  // ── Public: forgot password ──
  if (action === 'reset') {
    const email = str(body.email, 200).toLowerCase()
    if (!EMAIL_RE.test(email)) return bad('Please enter a valid email.')
    const { data: c } = await admin.from('portal_clients').select('id, name, is_active').ilike('email', likeExact(email)).maybeSingle()
    if (c && (c as any).is_active) {
      const t = token()
      await admin.from('portal_password_tokens').insert({ token: t, portal_client_id: (c as any).id, expires_at: new Date(Date.now() + 1000 * 60 * 60 * 2).toISOString() })
      await emailClient(email, 'Reset your beyondGREEN portal password', `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Reset your password</p><p style="margin:0 0 12px;font-size:14px;line-height:1.6">Use the button below to choose a new password. This link expires in 2 hours.</p>${button(`${PORTAL_URL}/portal/set-password?token=${t}`, 'Choose a new password')}`)
    }
    return J({ ok: true })   // same answer either way
  }

  // ── Staff actions ──
  if (action.startsWith('staff-') || action === 'order-convert' || action === 'order-decline' || action === 'booking-confirm') {
    const staff = await staffEmail(req)
    if (!staff) return bad('unauthorized', 401)
    return staffAction(action, body, staff)
  }

  // ── Everything else needs a client session ──
  const acct = await accountFromRequest(req)
  if (!acct) return bad('unauthorized', 401)
  if (acct.preview_by) return bad('Staff preview is read-only. Nothing was saved or sent.', 403)
  const company = await companyOf(acct)
  const approved = !!acct.approved_at && !!acct.customer_id
  const ndaOpen = !acct.nda_signed_at && !acct.nda_waived_at && await ndaRequired()

  // ── NDA e-signing ──
  if (action === 'nda-start') {
    if (!body.consent) return bad('Please agree to use electronic records and signatures to continue.')
    const { data: draft } = await admin.from('portal_nda_signatures').select('id, consent_at').eq('portal_client_id', acct.id).is('signed_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle()
    const now = new Date().toISOString()
    if (draft) await admin.from('portal_nda_signatures').update({ consent_at: (draft as any).consent_at || now }).eq('id', (draft as any).id)
    else await admin.from('portal_nda_signatures').insert({ portal_client_id: acct.id, customer_id: acct.customer_id, body_text: '', status: 'Draft', viewed_at: now, consent_at: now, signer_email: acct.email })
    return J({ ok: true })
  }
  if (action === 'nda-sign') {
    if (!ndaOpen) return bad('Your NDA is already signed.', 409)
    const t = await ndaTemplate()
    if (!t) return bad('The agreement is not available right now. Please message us.', 503)
    const f = body.fields || {}
    const fields = {
      date: agreementDate(), company: str(f.company, 160), entity: str(f.entity, 120) || 'a California corporation', address: str(f.address, 300),
      signer_name: str(f.signer_name, 120), signer_title: str(f.signer_title, 120),
    }
    if (!fields.company) return bad('Please enter your company name.')
    if (!fields.address) return bad('Please enter your company address.')
    if (!fields.signer_name || fields.signer_name.length < 3) return bad('Please enter your full name.')
    if (!fields.signer_title) return bad('Please enter your job title.')
    const png = String(body.signature_png || '')
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png) || png.length > 400000) return bad('Please adopt your signature first.')
    if (!body.consent) return bad('Please agree to use electronic records and signatures.')
    const text = fillParagraphs(t.paragraphs, fields as any).join('\n\n')
    const now = new Date().toISOString()
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null
    const row: any = {
      portal_client_id: acct.id, customer_id: acct.customer_id, template_document_id: t.id, template_title: t.title,
      body_text: text, text_sha256: sha256(t.heading + '\n\n' + text),
      fields: { ...fields, heading: t.heading, counter_name: t.counterName, counter_title: t.counterTitle },
      signer_name: fields.signer_name, signer_title: fields.signer_title, signer_email: acct.email,
      signature_method: body.method === 'drawn' ? 'drawn' : 'typed', signature_png: png,
      signed_at: now, ip, user_agent: str(req.headers.get('user-agent'), 300), status: 'Awaiting countersignature',
    }
    const { data: draft } = await admin.from('portal_nda_signatures').select('id').eq('portal_client_id', acct.id).is('signed_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle()
    let sig: any
    if (draft) { const { data, error } = await admin.from('portal_nda_signatures').update(row).eq('id', (draft as any).id).select('*').single(); if (error) return bad('Could not save your signature. Please try again.', 500); sig = data }
    else { const { data, error } = await admin.from('portal_nda_signatures').insert({ ...row, viewed_at: now, consent_at: now }).select('*').single(); if (error) return bad('Could not save your signature. Please try again.', 500); sig = data }
    const stored = await storeNdaPdf(sig, await ndaSignedPdf(sig))
    await admin.from('portal_nda_signatures').update({ pdf_path: stored.path, shared_document_id: stored.docId }).eq('id', sig.id)
    await admin.from('portal_clients').update({ nda_signed_at: now, nda_signature_id: sig.id, title: acct.title || fields.signer_title, name: acct.name || fields.signer_name }).eq('id', acct.id)
    await emailClient(acct.email, 'You signed the beyondGREEN NDA', `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Thank you, ${esc(fields.signer_name.split(' ')[0])}</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">You signed the Non-Disclosure Agreement between <strong>${esc(fields.company)}</strong> and beyondGREEN biotech (envelope ${esc(sig.envelope_id)}). Your portal is now open.</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">We will countersign shortly and email you when the fully signed copy is ready. You can open or download your copy any time under Documents.</p>${button(`${PORTAL_URL}/portal/documents`, 'Open your documents')}`)
    await notifyTeam({ to: NOTIFY_SIGNUPS, from: acct.email, subject: `NDA signed: ${fields.company} (needs countersignature)`, message: `${fields.signer_name} (${fields.company}) signed the portal NDA. Please countersign.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">NDA signed in the client portal</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6"><strong>${esc(fields.signer_name)}</strong>, ${esc(fields.signer_title)} · ${esc(fields.company)}<br>${esc(acct.email)}<br>Envelope ${esc(sig.envelope_id)}</p><p style="font-size:14px">It needs a beyondGREEN countersignature: Client Portals &gt; NDAs.</p>`, contextPath: '/bizdev/client-portals?tab=ndas' })
    const name = ndaFileName(fields.company)
    return J({ ok: true, envelope_id: sig.envelope_id, url: await signedDownload(stored.path, 900), download: await signedDownload(stored.path, 900, name) })
  }
  if (ndaOpen) return J({ error: 'nda_required' }, 403)

  if (action === 'upload-url') {
    const kind = ['onboarding', 'po', 'project', 'document'].includes(body.kind) ? body.kind : null
    const name = safeFileName(body.name)
    if (!kind) return bad('Unknown upload type.')
    if (!name) return bad('That file type is not supported. Use PDF, images, AI/EPS/SVG, CAD, Office files or ZIP.')
    if (num(body.size) > 50 * 1024 * 1024) return bad('Files must be under 50 MB.')
    const path = `portal/${acct.id}/${kind}/${Date.now()}_${name}`
    const up = await signedUpload(path)
    if (!up) return bad('Upload is unavailable right now. Please try again.', 500)
    return J({ ok: true, url: up.url, path: up.path, name })
  }

  // Client uploads a document to their Documents page. Saved to their customer only; the account's team is emailed.
  if (action === 'document-add') {
    const path = str(body.path, 400); const name = str(body.name, 160) || 'Document'
    if (!acct.customer_id) return bad('Your account is not linked yet.')
    if (!path.startsWith(`portal/${acct.id}/document/`)) return bad('Upload not found.')
    if (!(await objectExists(path))) return bad('Upload not found. Please try again.')
    const { error } = await admin.from('portal_shared_documents').insert({ customer_id: acct.customer_id, name, category: str(body.category, 60) || 'Uploaded by you', description: str(body.description, 300) || null, storage_path: path, uploaded_by_client: true, created_by: acct.email, is_active: true, sort: 100 })
    if (error) return bad('Could not save the document.', 500)
    const { data: pc } = await admin.from('portal_clients').select('notify_emails').eq('id', acct.id).maybeSingle()
    const to = (((pc as any)?.notify_emails || []) as string[]).filter(e => /@/.test(e))
    await notifyTeam({ to: to.length ? to : [NOTIFY], from: acct.email, subject: `Document uploaded: ${company}`, message: `${company} uploaded ${name} in the client portal.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">New document from ${esc(company)}</p><p style="margin:0;font-size:14px">${esc(acct.name || acct.email)} uploaded <strong>${esc(name)}</strong> to their portal Documents.</p>`, contextPath: '/bizdev/client-portals?tab=docs', replyTo: acct.email })
    return J({ ok: true })
  }

  if (action === 'onboarding-save') {
    const ob = body.onboarding && typeof body.onboarding === 'object' ? body.onboarding : {}
    const clean: any = {}
    for (const [k, v] of Object.entries(ob)) {
      if (k === 'files' && Array.isArray(v)) { clean.files = (v as any[]).filter(f => f && ownsPath(acct, f.path, 'onboarding')).slice(0, 20).map(f => ({ slot: str(f.slot, 40), name: str(f.name, 160), path: str(f.path, 400) })); continue }
      if (k === 'trade_refs' && Array.isArray(v)) { clean.trade_refs = (v as any[]).slice(0, 4).map(r => ({ company: str(r?.company, 120), contact: str(r?.contact, 120), phone: str(r?.phone, 40), email: str(r?.email, 160) })); continue }
      if (['suggested_customer_id', 'suggested_customer_name'].includes(k)) continue
      if (typeof v === 'boolean') clean[k] = v
      else if (Array.isArray(v)) clean[k] = v.map(x => str(x, 80)).slice(0, 12)
      else clean[k] = str(v, 1000)
    }
    const merged = { ...(acct.onboarding || {}), ...clean }
    const patch: any = { onboarding: merged, updated_at: new Date().toISOString() }
    if (str(body.phone)) patch.phone = str(body.phone, 40)
    const submit = !!body.submit
    if (submit) {
      if (!merged.agree) return bad('Please confirm the information is accurate to submit.')
      if (!merged.signature) return bad('Please type your name as a signature to submit.')
      patch.onboarding_submitted_at = new Date().toISOString()
    }
    await admin.from('portal_clients').update(patch).eq('id', acct.id)
    if (submit && acct.customer_id) {
      // Fill in blanks on the ERP customer card (never overwrite what the team entered).
      const { data: cust } = await admin.from('customers').select('billing_address, shipping_address, phone, website, contact_name').eq('id', acct.customer_id).maybeSingle()
      const c = (cust || {}) as any
      const cp: any = {}
      if (!c.billing_address && merged.billing_address) cp.billing_address = merged.billing_address
      if (!c.shipping_address && merged.shipping_address) cp.shipping_address = merged.shipping_address
      if (!c.phone && (merged.main_phone || acct.phone)) cp.phone = merged.main_phone || acct.phone
      if (!c.website && merged.website) cp.website = merged.website
      if (!c.contact_name && acct.name) cp.contact_name = acct.name
      if (Object.keys(cp).length) await admin.from('customers').update({ ...cp, updated_at: new Date().toISOString() }).eq('id', acct.customer_id)
      if (merged.ap_email) {
        const { data: hit } = await admin.from('customer_contacts').select('id').eq('customer_id', acct.customer_id).ilike('email', likeExact(merged.ap_email)).limit(1)
        if (!hit || !hit.length) await admin.from('customer_contacts').insert({ customer_id: acct.customer_id, full_name: merged.ap_name || null, title: 'Accounts Payable', email: merged.ap_email, phone: merged.ap_phone || null, is_primary: false }).then(() => {}, () => {})
      }
      for (const f of (merged.files || []) as any[]) {
        const { data: dup } = await admin.from('file_attachments').select('id').eq('record_type', 'customers').eq('record_id', acct.customer_id).eq('storage_path', f.path).limit(1)
        if (!dup || !dup.length) await admin.from('file_attachments').insert({ record_type: 'customers', record_id: acct.customer_id, file_name: `${f.slot ? f.slot + ' - ' : ''}${f.name}`, file_type: f.name.split('.').pop() || null, storage_path: f.path, uploaded_by: acct.email }).then(() => {}, () => {})
      }
      await notifyTeam({ to: NOTIFY_SIGNUPS, from: acct.email, subject: `Onboarding submitted: ${company}`, message: `${company} submitted their onboarding packet${approved ? '' : ' — review and approve to unlock ordering'}.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">Onboarding packet submitted</p><p style="margin:0;font-size:14px;line-height:1.6"><strong>${esc(company)}</strong> (${esc(acct.email)}) submitted company, billing, shipping, tax and credit details${(merged.files || []).length ? ` with ${(merged.files || []).length} document(s)` : ''}. Files are attached to the customer card.</p>`, contextPath: '/bizdev/client-portals', replyTo: acct.email })
    }
    return J({ ok: true, submitted: submit })
  }

  // Release / ship request against stock we hold for the customer (goes to the order request queue)
  if (action === 'stock-release') {
    if (!approved) return bad('Your account is waiting for approval. Please message us to release stock.', 403)
    const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 40).map((l: any) => ({ sku: str(l.sku, 60) || null, description: str(l.name, 300) || null, quantity: num(l.quantity), unit: str(l.unit, 20) || null, stock_id: isUuid(l.stock_id) ? l.stock_id : null })).filter((l: any) => l.quantity > 0 && l.sku)
    if (!lines.length) return bad('Choose at least one item and a quantity to release.')
    const shipDate = /^\d{4}-\d{2}-\d{2}$/.test(str(body.requested_ship_date)) ? str(body.requested_ship_date) : null
    const { data: ins, error } = await admin.from('portal_order_requests').insert({ portal_client_id: acct.id, customer_id: acct.customer_id, po_number: str(body.po_number, 80) || null, requested_ship_date: shipDate, ship_to: str(body.ship_to, 600) || null, delivery_notes: str(body.delivery_notes, 600) || null, lines, notes: `RELEASE FROM STOCK HELD FOR CUSTOMER (no new production). ${str(body.notes, 1500)}`.trim() }).select('id, request_number').single()
    if (error || !ins) return bad('Could not send the release request. Please try again.', 500)
    const r = ins as any
    const rows = lines.map((l: any) => `<tr><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(l.sku || '')}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(l.description || '')}</td><td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${l.quantity.toLocaleString('en-US')} ${esc(l.unit || '')}</td></tr>`).join('')
    const table = `<table style="border-collapse:collapse;font-size:13px;width:100%;margin:8px 0">${rows}</table>`
    await notifyTeam({ to: NOTIFY_ORDERS, from: acct.email, subject: `Stock release request ${r.request_number}: ${company}`, message: `${company} asked to release held stock (${r.request_number}).`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">Release / ship request from held stock</p><p style="margin:0 0 8px;font-size:14px"><strong>${esc(company)}</strong> · ${esc(r.request_number)}${shipDate ? ' · ship by ' + esc(fmtDay(shipDate)) : ''}${body.po_number ? ' · PO ' + esc(str(body.po_number, 80)) : ''}</p>${table}${body.ship_to ? `<p style="margin:6px 0 0;font-size:13px;white-space:pre-wrap">Ship to: ${esc(str(body.ship_to, 600))}</p>` : ''}${body.notes ? `<p style="margin:6px 0 0;font-size:13px;white-space:pre-wrap">${esc(str(body.notes, 1500))}</p>` : ''}`, contextPath: '/bizdev/client-portals?tab=orders', replyTo: acct.email })
    await emailClient(acct.email, `Release request ${r.request_number} received`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Release request received</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">We received your request to ship stock we hold for you. Our team will confirm the ship date, usually within one business day.</p>${table}${button(`${PORTAL_URL}/portal/reports`, 'View your reports')}`)
    return J({ ok: true, request_number: r.request_number })
  }

  if (action === 'order-request') {
    if (!approved) return bad('Your account is waiting for approval. You can still send us your PO by message, or finish onboarding so we can approve you faster.', 403)
    const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 60).map((l: any) => ({ product_id: isUuid(l.product_id) ? l.product_id : null, sku: str(l.sku, 60) || null, description: str(l.description, 300) || null, quantity: num(l.quantity), unit: str(l.unit, 20) || null, last_price: l.last_price != null ? num(l.last_price) : null })).filter((l: any) => l.quantity > 0 && l.quantity <= 10_000_000 && (l.sku || l.description || l.product_id))
    const allowed = new Set((await customerItems(acct.customer_id as string)).map((i: any) => i.key))
    const outside = lines.filter((l: any) => !allowed.has(String(l.sku || l.description || '').trim().toUpperCase()))
    if (outside.length) return bad('One or more items are not on your account. Please message us to add a new product.')
    const poPath = str(body.po_path, 400)
    if (!lines.length && !poPath) return bad('Add at least one item or attach your PO.')
    if (poPath && (!ownsPath(acct, poPath, 'po') || !(await objectExists(poPath)))) return bad('The PO upload did not finish. Please attach it again.')
    const shipDate = /^\d{4}-\d{2}-\d{2}$/.test(str(body.requested_ship_date)) ? str(body.requested_ship_date) : null
    const { data: ins, error } = await admin.from('portal_order_requests').insert({
      portal_client_id: acct.id, customer_id: acct.customer_id, po_number: str(body.po_number, 80) || null, po_storage_path: poPath || null, po_file_name: poPath ? str(body.po_name, 160) : null,
      requested_ship_date: shipDate, ship_to: str(body.ship_to, 600) || null, delivery_notes: str(body.delivery_notes, 600) || null, lines, notes: str(body.notes, 2000) || null,
    }).select('id, request_number').single()
    if (error || !ins) return bad('Could not submit the order. Please try again.', 500)
    const r = ins as any
    const rows = lines.map((l: any) => `<tr><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(l.sku || '')}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(l.description || '')}</td><td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${l.quantity.toLocaleString('en-US')} ${esc(l.unit || '')}</td></tr>`).join('')
    const table = rows ? `<table style="border-collapse:collapse;font-size:13px;width:100%;margin:8px 0">${rows}</table>` : ''
    await notifyTeam({ to: NOTIFY_ORDERS, from: acct.email, subject: `New portal order ${r.request_number}: ${company}${body.po_number ? ' · PO ' + str(body.po_number, 80) : ''}`, message: `${company} placed order ${r.request_number}${body.po_number ? ' (PO ' + str(body.po_number, 80) + ')' : ''} in the portal — convert it to a sales order.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">New order from the client portal</p><p style="margin:0 0 8px;font-size:14px"><strong>${esc(company)}</strong> · ${esc(r.request_number)}${body.po_number ? ' · PO ' + esc(body.po_number) : ''}${shipDate ? ' · ship by ' + esc(fmtDay(shipDate)) : ''}${poPath ? ' · PO file attached' : ''}</p>${table}${body.notes ? `<p style="margin:8px 0 0;font-size:13px;white-space:pre-wrap">${esc(body.notes)}</p>` : ''}`, contextPath: '/bizdev/client-portals?tab=orders', replyTo: acct.email })
    await emailClient(acct.email, `We received your order ${r.request_number}`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Order received</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">Thanks, ${esc(acct.name || company)}. We received order <strong>${esc(r.request_number)}</strong>${body.po_number ? ` (PO ${esc(body.po_number)})` : ''}. Our team will confirm it and send your sales order number, usually within one business day.</p>${table}${button(`${PORTAL_URL}/portal/orders`, 'Track your orders')}`)
    return J({ ok: true, request_number: r.request_number })
  }

  // Sample request: picked products and quantities plus a mailing address. Lands on the ERP
  // Samples board (Pending Sample Shipments) and notifies the samples team.
  if (action === 'sample-request') {
    if (!approved) return bad('Your account is waiting for approval. Please message us and we will send your samples.', 403)
    const since = new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString()
    const { count: today } = await admin.from('sample_submissions').select('id', { count: 'exact', head: true }).eq('created_by', `client-portal:${acct.email}`).gte('created_at', since)
    if ((today || 0) >= 10) return bad('You have sent several sample requests today. Please message us for anything more.', 429)
    const own = await customerItems(acct.customer_id as string)
    const ownBy: Record<string, any> = {}; own.forEach((i: any) => { ownBy[i.key] = i })
    const picked = (Array.isArray(body.lines) ? body.lines : []).slice(0, 15)
    const catIds = picked.filter((l: any) => l.source === 'catalog').map((l: any) => Number(l.id)).filter((n: number) => Number.isFinite(n) && n > 0)
    const catBy: Record<string, any> = {}
    if (catIds.length) { const { data: cs } = await admin.from('portal_catalog_items').select('id, sku, name, is_visible').in('id', catIds); (cs || []).forEach((c: any) => { if (c.is_visible) catBy[String(c.id)] = c }) }
    const lines: any[] = []
    for (const l of picked) {
      const q = Math.floor(num(l.quantity))
      if (q < 1 || q > 500) return bad('Each sample quantity must be between 1 and 500.')
      if (l.source === 'own') {
        const it = ownBy[String(l.key || '').trim().toUpperCase()]
        if (!it) return bad('One of the products is not on your account. Please pick it again.')
        lines.push({ name: it.name || it.description || it.sku, sku: it.sku || null, product_id: isUuid(it.product_id) ? it.product_id : null, quantity: q, uom: it.unit || null })
      } else if (l.source === 'catalog') {
        const c = catBy[String(Number(l.id))]
        if (!c) return bad('One of the products is no longer available. Please pick it again.')
        lines.push({ name: c.name, sku: c.sku || null, product_id: null, quantity: q, uom: null })
      } else {
        const d = str(l.description, 200)
        if (!d) continue
        lines.push({ name: d, sku: null, product_id: null, quantity: q, uom: null })
      }
    }
    if (!lines.length) return bad('Add at least one product.')
    const to = body.ship_to || {}
    const rcpt = { name: str(to.name, 120), company: str(to.company, 160), email: str(to.email, 200).toLowerCase(), phone: str(to.phone, 40), line1: str(to.line1, 200), line2: str(to.line2, 200), city: str(to.city, 100), state: str(to.state, 60), zip: str(to.zip, 20), country: str(to.country, 60) || 'USA' }
    if (!rcpt.name || !rcpt.line1 || !rcpt.city || !rcpt.state || !rcpt.zip) return bad('Please fill in the recipient name and full mailing address.')
    if (rcpt.email && !EMAIL_RE.test(rcpt.email)) return bad('Please enter a valid recipient email, or leave it blank.')
    const address = [rcpt.name, rcpt.company, rcpt.line1, rcpt.line2, `${rcpt.city}, ${rcpt.state} ${rcpt.zip}`, rcpt.country, rcpt.phone ? `Phone: ${rcpt.phone}` : ''].filter(Boolean).join('\n')
    const cap = capOf(await portalSetting(SAMPLE_CAP_KEY))
    const used = cap != null ? await sampleShipUsed(acct.customer_id as string) : null
    const capLine = cap == null ? 'not set (confirm with the client)' : `${usd(cap)} a month; ${usd(used || 0)} used so far this month, ${usd(Math.max(0, cap - (used || 0)))} left`
    const tags = await sampleTags()
    const summary = lines.map(l => `${l.quantity} x ${l.sku ? l.sku + ' ' : ''}${l.name}`).join('; ').slice(0, 500)
    const notes = str(body.notes, 1000)
    const { data: ins, error } = await admin.from('sample_submissions').insert({
      name: `${company}: ${rcpt.name}`.slice(0, 200), requesting_facility: 'bG SACA', requestor: acct.name || acct.email, customer_email: acct.email,
      recipient_email: rcpt.email || null, customer_type: 'Client portal', product: summary, status: 'Pending Shipment', group_name: 'Pending Sample Shipments', tagged_people: tags,
      ship_to_address: address, customer_id: acct.customer_id, is_custom_request: false, attachments: [], created_email_sent_at: new Date().toISOString(),
      note: [`Requested in the client portal by ${acct.name || acct.email} (${acct.email}).`, `Sample shipping coverage: ${capLine}.`, notes].filter(Boolean).join('\n'),
      created_by: `client-portal:${acct.email}`, position: Date.now(),
    }).select('id').single()
    if (error || !ins) return bad('Could not send your sample request. Please try again.', 500)
    const sid = (ins as any).id
    await admin.from('sample_submission_lines').insert(lines.map((l, i) => ({ sample_id: sid, line_number: i + 1, name: l.name, sku: l.sku, quantity: l.quantity, product_id: l.product_id, uom: l.uom })))
    // Tagged people follow the card, so comments on it reach them like any other tagged sample.
    await admin.from('comment_followers').upsert(tags.map(t => ({ record_type: 'sample_submission', record_id: String(sid), user_email: t.email })), { onConflict: 'record_type,record_id,user_email', ignoreDuplicates: true }).then(() => {}, () => {})
    const rows = lines.map(l => `<tr><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(l.sku || '')}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(l.name)}</td><td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${l.quantity.toLocaleString('en-US')}${l.uom ? ' ' + esc(l.uom) : ''}</td></tr>`).join('')
    const table = `<table style="border-collapse:collapse;font-size:13px;width:100%;margin:8px 0">${rows}</table>`
    const addrHtml = `<p style="margin:6px 0 0;font-size:13px;white-space:pre-wrap">${esc(address)}</p>`
    await notifyTeam({ to: tags.map(t => t.email), from: acct.email, subject: `Sample request from the client portal: ${company}`, message: `${company} requested samples in the client portal (${lines.length} item${lines.length === 1 ? '' : 's'}) for ${rcpt.name}.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">New sample request</p><p style="margin:0 0 8px;font-size:14px"><strong>${esc(company)}</strong> · requested by ${esc(acct.name || acct.email)}</p>${table}<p style="margin:8px 0 0;font-size:13px;font-weight:700">Ship to</p>${addrHtml}${notes ? `<p style="margin:8px 0 0;font-size:13px;white-space:pre-wrap">${esc(notes)}</p>` : ''}<p style="margin:10px 0 0;font-size:12px;color:#6b7280">Tagged: ${esc(tags.map(t => t.name || t.email).join(', '))}<br>Sample shipping coverage: ${esc(capLine)}.${cap != null ? ' Anything above is billed to the client. Please enter the ship cost on the card so the monthly total stays right.' : ''}</p>`, contextPath: '/operations/samples', replyTo: acct.email })
    await emailClient(acct.email, `We received your sample request`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Sample request received</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">Thank you, ${esc(acct.name || company)}. We received your sample request and our team will get it packed. You will get an email with tracking once it ships.</p>${table}<p style="margin:8px 0 0;font-size:13px;font-weight:700">Shipping to</p>${addrHtml}<p style="margin:10px 0 0;font-size:13px;line-height:1.6">${esc(shippingNote(cap))}</p>${button(`${PORTAL_URL}/portal/samples`, 'Track your samples')}`)
    return J({ ok: true, id: sid })
  }

  if (action === 'order-cancel') {
    const { data: r } = await admin.from('portal_order_requests').select('id, status, request_number').eq('id', str(body.id, 60)).eq('portal_client_id', acct.id).maybeSingle()
    if (!r) return bad('not found', 404)
    if ((r as any).status !== 'Submitted') return bad('This order is already being processed. Message us to change it.')
    await admin.from('portal_order_requests').update({ status: 'Cancelled', updated_at: new Date().toISOString() }).eq('id', (r as any).id)
    await notifyTeam({ to: NOTIFY_ORDERS, from: acct.email, subject: `Portal order cancelled: ${(r as any).request_number}`, message: `${company} cancelled portal order ${(r as any).request_number} before it was converted.`, html: `<p style="margin:0;font-size:14px">${esc(company)} cancelled order <strong>${esc((r as any).request_number)}</strong> before it was converted.</p>`, contextPath: '/bizdev/client-portals?tab=orders' })
    return J({ ok: true })
  }

  if (action === 'catalog-quote') {
    if (!acct.customer_id) return bad('Your account is still being set up. Please message us and we will quote it.', 409)
    const itemId = Number(body.id)
    if (!Number.isFinite(itemId) || itemId <= 0) return bad('Pick a product.')
    const { data: prod } = await admin.from('portal_catalog_items').select('id, sku, category, name, specs, pack, is_visible').eq('id', itemId).maybeSingle()
    const p = prod as any
    if (!p || !p.is_visible) return bad('That product is no longer available.', 404)
    const title = `${p.name} (${p.sku})`
    const qty = num(String(body.quantity ?? '').replace(/[^0-9.]/g, ''))
    if (qty <= 0) return bad('Enter the quantity you need.')
    const unit = str(body.unit, 20) || 'cases'
    const custom = !!body.custom_print
    const desc = [p.sku, p.name, p.specs, p.pack].filter(Boolean).join(' / ')
    const notes = [
      `Quote requested from the portal catalog by ${acct.name || ''} <${acct.email}>`,
      `Product: ${p.sku} - ${p.name} (${p.category})`,
      `Catalog specs: ${[p.specs, p.pack].filter(Boolean).join(' · ') || '-'}`,
      `Quantity: ${qty.toLocaleString('en-US')} ${unit}`,
      `Frequency: ${str(body.frequency, 60) || '-'}`,
      `Custom printing or private label: ${custom ? 'Yes' : 'No'}${custom && str(body.print_notes, 600) ? ` - ${str(body.print_notes, 600)}` : ''}`,
      `Target date: ${str(body.target_date, 40) || '-'}`,
      `Ship to: ${str(body.ship_to, 300) || '-'}`,
      str(body.notes, 2000) ? `Notes:\n${str(body.notes, 2000)}` : '',
      `Source: ${CATALOG_SOURCE}`,
    ].filter(Boolean).join('\n\n')
    let quote: any = null
    for (let attempt = 0; attempt < 4 && !quote; attempt++) {
      const number = await nextQuoteNumber()
      const qn = attempt ? number.replace(/(\d+)$/, m => String(Number(m) + attempt).padStart(4, '0')) : number
      const { data, error } = await admin.from('quotations').insert({ quote_number: qn, customer_id: acct.customer_id, type: 'rfq', status: 'Quoting', notes, client_portal_visible: true, client_portal_name: `Quote request: ${title}`.slice(0, 140), is_active: true, shipping_address: str(body.ship_to, 300) || null }).select('id, quote_number').single()
      if (!error) quote = data
      else if (!/duplicate|unique/i.test(error.message)) return bad('Could not send the request. Please try again.', 500)
    }
    if (!quote) return bad('Could not send the request. Please try again.', 500)
    await admin.from('quotation_lines').insert({ quotation_id: quote.id, line_number: 1, description: desc.slice(0, 300), quantity: qty, unit_of_measure: unit, unit_price: 0, line_total: 0 }).then(() => {}, () => {})
    const { data: pc } = await admin.from('portal_clients').select('notify_emails').eq('id', acct.id).maybeSingle()
    const to = (((pc as any)?.notify_emails || []) as string[]).filter(e => /@/.test(e))
    await notifyTeam({ to: to.length ? to : NOTIFY_PROJECTS, from: acct.email, subject: `Quote request from ${company}: ${title}`, message: `${company} requested a quote for ${title} (${quote.quote_number}).`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">New quote request from the portal catalog</p><p style="margin:0 0 8px;font-size:14px"><strong>${esc(company)}</strong> · ${esc(title)} · ${esc(quote.quote_number)}</p><div style="background:#f5f6fa;border-left:3px solid #037f4c;padding:12px 16px;border-radius:0 8px 8px 0;font-size:13px;white-space:pre-wrap;line-height:1.5">${esc(notes)}</div>`, contextPath: `/sales/quotations?item=${quote.id}`, replyTo: acct.email })
    await emailClient(acct.email, `Quote request received: ${title}`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">We have your quote request</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">Thank you for asking about <strong>${esc(title)}</strong> (${esc(quote.quote_number)}). Our team will review it and send your quote to your portal, usually within one business day.</p>${button(`${PORTAL_URL}/portal/projects`, 'Track your request')}`)
    return J({ ok: true, id: quote.id, number: quote.quote_number })
  }

  if (action === 'project-create') {
    if (!acct.customer_id) return bad('Your account is still being set up. Please try again in a minute.', 409)
    const name = str(body.name, 140)
    if (!name) return bad('Give your project a name.')
    const description = str(body.description, 4000)
    if (description.length < 10) return bad('Tell us a little about the project.')
    const files = (Array.isArray(body.files) ? body.files : []).filter((f: any) => f && ownsPath(acct, f.path, 'project')).slice(0, 25)
    const products = (Array.isArray(body.products) ? body.products : []).slice(0, 30).map((p: any) => ({ description: str(p.description, 300), quantity: num(p.quantity), unit: str(p.unit, 20) || 'pcs' })).filter((p: any) => p.description)
    const certs = Array.isArray(body.certifications) ? body.certifications.map((x: any) => str(x, 60)).slice(0, 10) : []
    const notes = [
      `Submitted through the client portal by ${acct.name || ''} <${acct.email}>`,
      `Project type: ${str(body.type, 80) || '—'}`,
      `Description:\n${description}`,
      products.length ? `Items:\n${products.map((p: any) => `- ${p.description}${p.quantity ? ` · ${p.quantity.toLocaleString('en-US')} ${p.unit}` : ''}`).join('\n')}` : '',
      `First order quantity: ${str(body.first_qty, 120) || '—'} · Annual volume: ${str(body.annual_qty, 120) || '—'}`,
      `Target price: ${str(body.target_price, 120) || '—'} · Target date: ${str(body.target_date, 40) || '—'}`,
      `Certifications needed: ${certs.join(', ') || '—'}`,
      `Packaging / printing: ${str(body.packaging, 1000) || '—'}`,
      `Ship to: ${str(body.ship_to, 300) || '—'}`,
      body.want_call ? 'Client asked for a kickoff call.' : '',
    ].filter(Boolean).join('\n\n')
    let quote: any = null
    for (let attempt = 0; attempt < 4 && !quote; attempt++) {
      const number = await nextQuoteNumber()
      const qn = attempt ? number.replace(/(\d+)$/, m => String(Number(m) + attempt).padStart(4, '0')) : number
      const { data, error } = await admin.from('quotations').insert({ quote_number: qn, customer_id: acct.customer_id, type: 'rfq', status: 'Quoting', notes, client_portal_visible: true, client_portal_name: name, is_active: true, shipping_address: str(body.ship_to, 300) || null }).select('id, quote_number').single()
      if (!error) quote = data
      else if (!/duplicate|unique/i.test(error.message)) return bad('Could not create the project. Please try again.', 500)
    }
    if (!quote) return bad('Could not create the project. Please try again.', 500)
    if (products.length) await admin.from('quotation_lines').insert(products.map((p: any, i: number) => ({ quotation_id: quote.id, line_number: i + 1, description: p.description, quantity: p.quantity || 0, unit_of_measure: p.unit, unit_price: 0, line_total: 0 }))).then(() => {}, () => {})
    for (const f of files) await admin.from('file_attachments').insert({ record_type: 'quotation_art', record_id: quote.id, file_name: str(f.name, 160), file_type: String(f.name || '').split('.').pop() || null, storage_path: f.path, uploaded_by: acct.email }).then(() => {}, () => {})
    await notifyTeam({ to: NOTIFY_PROJECTS, from: acct.email, subject: `New project from ${company}: ${name}`, message: `${company} started a project in the portal: ${name} (${quote.quote_number}).`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">New project request</p><p style="margin:0 0 8px;font-size:14px"><strong>${esc(company)}</strong> · ${esc(name)} · ${esc(quote.quote_number)}${files.length ? ` · ${files.length} file(s)` : ''}</p><div style="background:#f5f6fa;border-left:3px solid #037f4c;padding:12px 16px;border-radius:0 8px 8px 0;font-size:13px;white-space:pre-wrap;line-height:1.5">${esc(notes)}</div>`, contextPath: `/sales/quotations?item=${quote.id}`, replyTo: acct.email })
    await emailClient(acct.email, `Project received: ${name}`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">We have your project</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">Thanks for sending <strong>${esc(name)}</strong> (${esc(quote.quote_number)}). Our team is reviewing it and will follow up with questions or a quote. You can add files, message us, or book a call from your portal anytime.</p>${button(`${PORTAL_URL}/portal/projects`, 'View your project')}`)
    return J({ ok: true, id: quote.id, number: quote.quote_number })
  }

  if (action === 'quote-accept' || action === 'quote-changes') {
    const id = str(body.id, 60)
    const { data: q } = await admin.from('quotations').select('id, quote_number, status, customer_id, type, expiry_date, doc_style, client_portal_name').eq('id', id).maybeSingle()
    const qq = q as any
    if (!qq || qq.customer_id !== acct.customer_id || qq.type === 'rfq') return bad('not found', 404)
    const label = qq.client_portal_name || qq.quote_number
    if (action === 'quote-changes') {
      const msg = str(body.message, 4000)
      if (!msg) return bad('Tell us what you would like changed.')
      await admin.from('comments').insert({ record_type: 'quotation', record_id: qq.id, author_email: acct.email, content: `Change request from client: ${msg}`, client_visible: false })
      await notifyTeam({ to: NOTIFY_PROJECTS, from: acct.email, subject: `Quote change request: ${label}`, message: `${company} asked for changes to quote ${qq.quote_number}: ${msg.slice(0, 200)}`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">Quote change request</p><p style="margin:0 0 8px;font-size:14px">${esc(company)} · ${esc(qq.quote_number)}</p><div style="background:#f5f6fa;border-left:3px solid #037f4c;padding:12px 16px;font-size:14px;white-space:pre-wrap">${esc(msg)}</div>`, contextPath: `/sales/quotations?item=${qq.id}`, replyTo: acct.email })
      return J({ ok: true })
    }
    if (!approved) return bad('Your account is waiting for approval before quotes can be accepted. Our team has been notified.', 403)
    const today = new Date().toISOString().slice(0, 10)
    if (qq.status !== 'Sent') return bad('This quote can no longer be accepted online. Message us and we will help.')
    if (qq.expiry_date && qq.expiry_date < today) return bad('This quote has expired. Ask us for a refreshed quote.')
    if (qq.doc_style === 'estimate') return bad('This is an estimate. Ask us for an official quote to accept.')
    const po = str(body.po_number, 80)
    const sig = str(body.signature, 120)
    if (!sig) return bad('Type your name to accept.')
    const { error } = await admin.from('quotations').update({ status: 'Accepted', updated_at: new Date().toISOString() }).eq('id', qq.id).eq('status', 'Sent')
    if (error) return bad('Could not accept the quote. Please try again.', 500)
    await admin.from('comments').insert({ record_type: 'quotation', record_id: qq.id, author_email: acct.email, content: `Accepted online by ${sig} (${acct.email}) on ${new Date().toISOString()}${po ? ` · PO ${po}` : ''}.`, client_visible: false })
    await notifyTeam({ to: Array.from(new Set([...NOTIFY_PROJECTS, ...NOTIFY_ORDERS])), from: acct.email, subject: `Quote accepted: ${qq.quote_number} · ${company}`, message: `${company} accepted quote ${qq.quote_number} in the portal${po ? ' (PO ' + po + ')' : ''}. The ERP converts it to a sales order automatically.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">Quote accepted</p><p style="margin:0;font-size:14px;line-height:1.6"><strong>${esc(company)}</strong> accepted <strong>${esc(qq.quote_number)}</strong>${po ? ` with PO ${esc(po)}` : ''}. Signed: ${esc(sig)}. The ERP auto-converts accepted quotes to a sales order; check the quote for any missing details it is waiting on.</p>`, contextPath: `/sales/quotations?item=${qq.id}`, replyTo: acct.email })
    await emailClient(acct.email, `Quote ${qq.quote_number} accepted`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Thank you</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">You accepted quote <strong>${esc(qq.quote_number)}</strong>. We are turning it into an order now and will confirm the schedule shortly.</p>${button(`${PORTAL_URL}/portal/orders`, 'Track your orders')}`)
    return J({ ok: true })
  }

  if (action === 'book') {
    const topic = str(body.topic, 160) || 'Call with beyondGREEN'
    const notes = str(body.notes, 2000)
    const quotationId = isUuid(body.quotation_id) ? body.quotation_id : null
    if (quotationId) {
      const { data: q } = await admin.from('quotations').select('customer_id').eq('id', quotationId).maybeSingle()
      if (!q || (q as any).customer_id !== acct.customer_id) return bad('not found', 404)
    }
    // Request mode: client offers up to 3 times, team confirms
    if (Array.isArray(body.preferred) && body.preferred.length) {
      const prefs = body.preferred.map((x: any) => str(x, 40)).filter((x: string) => !Number.isNaN(Date.parse(x))).slice(0, 3)
      if (!prefs.length) return bad('Pick at least one time that works.')
      const { data: b } = await admin.from('portal_bookings').insert({ portal_client_id: acct.id, customer_id: acct.customer_id, topic, quotation_id: quotationId, preferred_times: prefs, status: 'Requested', host_email: BOOKING_HOST, notes }).select('id').single()
      const list = prefs.map((p: string) => `<li>${esc(fmtSlot(new Date(p)))}</li>`).join('')
      await notifyTeam({ to: [BOOKING_HOST], from: acct.email, subject: `Call request: ${company}`, message: `${company} asked for a call (${topic}). Pick one of their times in Client Portals > Calls.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">Call request</p><p style="margin:0 0 6px;font-size:14px"><strong>${esc(company)}</strong> · ${esc(topic)}</p><ul style="font-size:14px">${list}</ul>${notes ? `<p style="font-size:13px;white-space:pre-wrap">${esc(notes)}</p>` : ''}`, contextPath: '/bizdev/client-portals?tab=calls', replyTo: acct.email })
      return J({ ok: true, id: (b as any)?.id, status: 'Requested' })
    }
    const start = new Date(str(body.start, 40))
    if (Number.isNaN(start.getTime())) return bad('Pick a time.')
    const valid = candidateSlots().some(s => s.start.getTime() === start.getTime())
    if (!valid) return bad('That time is no longer available. Please pick another.')
    const end = new Date(start.getTime() + SLOT_MINUTES * 60000)
    const busy = await outlookBusy(start, end)
    if (busy && busy.some(b => start.getTime() < b.end && b.start < end.getTime())) return bad('That time was just taken. Please pick another.', 409)
    const { data: b, error } = await admin.from('portal_bookings').insert({ portal_client_id: acct.id, customer_id: acct.customer_id, topic, quotation_id: quotationId, start_at: start.toISOString(), end_at: end.toISOString(), status: 'Confirmed', host_email: BOOKING_HOST, notes }).select('id').single()
    if (error) return bad(/duplicate|unique/i.test(error.message) ? 'That time was just taken. Please pick another.' : 'Could not book the call. Please try again.', 409)
    const bookingId = (b as any).id
    const result = await confirmBooking({ id: bookingId, acct, company, topic, notes, start, end })
    return J({ ok: true, id: bookingId, status: 'Confirmed', when: fmtSlot(start), zoom: result.zoom, invite_sent: result.invite })
  }

  if (action === 'booking-cancel') {
    const { data: bk } = await admin.from('portal_bookings').select('id, status, start_at, outlook_event_id, topic').eq('id', str(body.id, 60)).eq('portal_client_id', acct.id).maybeSingle()
    const k = bk as any
    if (!k) return bad('not found', 404)
    if (k.status === 'Cancelled') return J({ ok: true })
    await admin.from('portal_bookings').update({ status: 'Cancelled', updated_at: new Date().toISOString() }).eq('id', k.id)
    if (k.outlook_event_id) await cancelOutlookEvent(k.outlook_event_id, `Cancelled by ${company} in the client portal.`)
    await notifyTeam({ to: [BOOKING_HOST], from: acct.email, subject: `Call cancelled: ${company}`, message: `${company} cancelled their call${k.start_at ? ' on ' + fmtSlot(new Date(k.start_at)) : ''}.`, html: `<p style="margin:0;font-size:14px">${esc(company)} cancelled <strong>${esc(k.topic)}</strong>${k.start_at ? ' on ' + esc(fmtSlot(new Date(k.start_at))) : ''}.</p>`, contextPath: '/bizdev/client-portals?tab=calls' })
    return J({ ok: true })
  }

  return bad('not found', 404)
}

// Create the Zoom meeting + Outlook invite for a confirmed booking, then email the client.
async function confirmBooking(o: { id: string; acct: { email: string; name: string | null }; company: string; topic: string; notes: string; start: Date; end: Date }): Promise<{ zoom: string | null; invite: boolean }> {
  const zoom = await createZoomMeeting(`${o.company} · ${o.topic}`, o.start, SLOT_MINUTES)
  const html = `<p>${esc(o.company)} booked this call from the beyondGREEN client portal.</p><p><strong>Topic:</strong> ${esc(o.topic)}</p>${o.notes ? `<p><strong>Notes:</strong><br>${esc(o.notes).replace(/\n/g, '<br>')}</p>` : ''}${zoom ? `<p><strong>Join Zoom:</strong> <a href="${esc(zoom.join_url)}">${esc(zoom.join_url)}</a></p>` : '<p>A Zoom link will follow.</p>'}`
  const eventId = await createOutlookEvent({ subject: `beyondGREEN x ${o.company}: ${o.topic}`, html, start: o.start, end: o.end, attendee: { email: o.acct.email, name: o.acct.name }, joinUrl: zoom?.join_url || null })
  await admin.from('portal_bookings').update({ zoom_join_url: zoom?.join_url || null, zoom_meeting_id: zoom?.id || null, outlook_event_id: eventId, updated_at: new Date().toISOString() }).eq('id', o.id)
  if (!eventId) {
    // No calendar write: still confirm by email so the client has the time and link.
    await emailClient(o.acct.email, `Call confirmed: ${fmtSlot(o.start)}`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Your call is booked</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6"><strong>${esc(o.topic)}</strong><br>${esc(fmtSlot(o.start))} (${SLOT_MINUTES} min)</p>${zoom ? button(zoom.join_url, 'Join on Zoom') : '<p style="font-size:14px">We will send the Zoom link before the call.</p>'}${button(`${PORTAL_URL}/portal/book`, 'Manage your calls')}`)
  }
  await notifyTeam({ to: [BOOKING_HOST], from: o.acct.email, subject: `Call booked: ${o.company} · ${fmtSlot(o.start)}`, message: `${o.company} booked a call for ${fmtSlot(o.start)}: ${o.topic}.`, html: `<p style="margin:0 0 6px;font-size:16px;font-weight:700">Call booked</p><p style="margin:0;font-size:14px;line-height:1.6"><strong>${esc(o.company)}</strong> · ${esc(o.topic)}<br>${esc(fmtSlot(o.start))}${zoom ? `<br>Zoom: <a href="${esc(zoom.join_url)}">${esc(zoom.join_url)}</a>` : ''}${eventId ? '<br>Added to your Outlook calendar with an invite to the client.' : '<br><strong>Not on your calendar yet</strong> (calendar permission missing): add it manually.'}</p>`, contextPath: '/bizdev/client-portals?tab=calls' })
  return { zoom: zoom?.join_url || null, invite: !!eventId }
}

// ═══════════════════════════ Staff actions ═══════════════════════════
async function staffAction(action: string, body: any, staff: string): Promise<NextResponse> {
  // NDAs signed in the portal: list, countersign, download, and mark "NDA already on file" (skips the prompt).
  if (action === 'staff-nda-list') {
    const [{ data: sigs }, { data: clients }] = await Promise.all([
      admin.from('portal_nda_signatures').select('id, envelope_id, portal_client_id, customer_id, status, signer_name, signer_title, signer_email, signed_at, countersigned_at, counter_name, counter_by, ip, pdf_path, fields, text_sha256').not('signed_at', 'is', null).order('signed_at', { ascending: false }).limit(500),
      admin.from('portal_clients').select('id, name, company_name, email, is_active, approved_at, customer_id, last_login_at, nda_signed_at, nda_waived_at, nda_waived_by').order('company_name'),
    ])
    const rows = []
    for (const r of (sigs || []) as any[]) rows.push({ ...r, company: r.fields?.company || '', url: r.pdf_path ? await signedDownload(r.pdf_path, 900) : null, download: r.pdf_path ? await signedDownload(r.pdf_path, 900, ndaFileName(r.fields?.company)) : null })
    return J({ signatures: rows, accounts: clients || [], required: await ndaRequired() })
  }
  if (action === 'staff-nda-countersign') {
    if (!isUuid(body.id)) return bad('Unknown agreement.')
    const name = str(body.name, 120), title = str(body.title, 120), png = String(body.signature_png || '')
    if (name.length < 3 || !title) return bad('Please enter the signer name and title.')
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png) || png.length > 400000) return bad('Please adopt a signature first.')
    const { data: cur } = await admin.from('portal_nda_signatures').select('*').eq('id', body.id).maybeSingle()
    if (!cur) return bad('Unknown agreement.', 404)
    if ((cur as any).countersigned_at) return bad('This NDA is already countersigned.', 409)
    const { data: sig } = await admin.from('portal_nda_signatures').update({ counter_name: name, counter_title: title, counter_by: staff, counter_signature_png: png, countersigned_at: new Date().toISOString(), status: 'Completed' }).eq('id', body.id).select('*').single()
    const stored = await storeNdaPdf(sig, await ndaSignedPdf(sig))
    await admin.from('portal_nda_signatures').update({ pdf_path: stored.path, shared_document_id: stored.docId }).eq('id', body.id)
    const s2 = sig as any
    if (s2.signer_email) await emailClient(s2.signer_email, 'Your beyondGREEN NDA is fully signed', `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Your NDA is fully signed</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">beyondGREEN biotech countersigned the Non-Disclosure Agreement with <strong>${esc(s2.fields?.company || '')}</strong> (envelope ${esc(s2.envelope_id)}). The fully signed copy is in your portal under Documents, ready to open or download.</p>${button(`${PORTAL_URL}/portal/documents`, 'Open your documents')}`)
    return J({ ok: true })
  }
  if (action === 'staff-nda-waive') {
    if (!isUuid(body.portal_client_id)) return bad('Unknown account.')
    await admin.from('portal_clients').update(body.on ? { nda_waived_at: new Date().toISOString(), nda_waived_by: staff } : { nda_waived_at: null, nda_waived_by: null }).eq('id', body.portal_client_id)
    return J({ ok: true })
  }
  // Portal catalog: list, refresh from byndgrn.com, and show or hide items in every portal.
  if (action === 'staff-catalog-list') {
    const { data } = await admin.from('portal_catalog_items').select('id, sku, category, subcategory, name, specs, pack, image, is_visible, updated_at').order('sort')
    return J({ items: ((data || []) as any[]).map(p => ({ ...p, image_url: imageUrl(p.image) })), source: CATALOG_SOURCE })
  }
  if (action === 'staff-catalog-toggle') {
    const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n) && n > 0).slice(0, 1000)
    if (!ids.length) return bad('Nothing selected.')
    const { error } = await admin.from('portal_catalog_items').update({ is_visible: !!body.visible, updated_at: new Date().toISOString() }).in('id', ids)
    if (error) return bad(error.message, 500)
    return J({ ok: true, by: staff })
  }
  // Sample request settings for every client portal: shipping we cover per request, and who is notified.
  if (action === 'staff-sample-settings') {
    if (body.save) {
      const capRaw = String(body.cap ?? '').trim()
      if (capRaw !== '' && !(Number.isFinite(Number(capRaw)) && Number(capRaw) >= 0 && Number(capRaw) <= 10000)) return bad('Enter a dollar amount from 0 to 10,000, or leave it blank.')
      const emails = String(body.notify ?? '').split(',').map(s => s.trim()).filter(Boolean)
      if (emails.some(e => !EMAIL_RE.test(e))) return bad('One of the notify emails is not valid.')
      const rows = [{ key: SAMPLE_CAP_KEY, value: capRaw === '' ? '' : String(Number(capRaw)) }, { key: SAMPLE_NOTIFY_KEY, value: emails.join(',') }]
      const { error } = await admin.from('portal_config').upsert(rows, { onConflict: 'key' })
      if (error) return bad(error.message, 500)
    }
    const cap = capOf(await portalSetting(SAMPLE_CAP_KEY))
    const notifyRaw = await portalSetting(SAMPLE_NOTIFY_KEY)
    const { data: recent } = await admin.from('sample_submissions').select('id, name, product, status, group_name, created_at').like('created_by', 'client-portal:%').order('created_at', { ascending: false }).limit(25)
    return J({ cap, notify: notifyRaw || '', notify_effective: await sampleNotifyList(), shipping_note: shippingNote(cap), recent: recent || [], by: staff })
  }

  // Invite a current client: link to the ERP customer, approve, and email a set-password link.
  // Used both for direct invites and for approving an access request.
  if (action === 'staff-invite') {
    const customerId = str(body.customerId, 60)
    const email = str(body.email, 200).toLowerCase()
    const name = str(body.name, 120) || null
    const requestId = str(body.requestId, 60)
    if (!isUuid(customerId)) return bad('Pick the ERP customer this contact belongs to.')
    if (!EMAIL_RE.test(email)) return bad('Enter a valid email.')
    const { data: cust } = await admin.from('customers').select('id, company_name, customer_status, board, is_merged').eq('id', customerId).maybeSingle()
    const cu = cust as any
    if (!cu || cu.is_merged) return bad('Customer not found.')
    // Leads can be invited any time. If we already sent them a quote, the email points to it;
    // otherwise it invites them to browse the catalog and request one.
    const isLead = String(cu.board || '').toLowerCase().startsWith('lead') || String(cu.customer_status || '').toLowerCase() === 'lead'
    const { count: soCount } = await admin.from('sales_orders').select('id', { count: 'exact', head: true }).eq('customer_id', customerId)
    let prospect = false, freshLead = false
    if (isLead || !soCount) {
      const { count: qCount } = await admin.from('quotations').select('id', { count: 'exact', head: true }).eq('customer_id', customerId).neq('type', 'rfq').not('is_active', 'is', false).in('status', ['Sent', 'Accepted', 'Converted'])
      prospect = !!qCount
      freshLead = !qCount
    }
    const { data: ex } = await admin.from('portal_clients').select('id, customer_id').ilike('email', likeExact(email)).maybeSingle()
    let clientId = (ex as any)?.id as string | undefined
    const now = new Date().toISOString()
    if (clientId) {
      await admin.from('portal_clients').update({ customer_id: customerId, company_name: cu.company_name, name: name || undefined, is_active: true, approved_at: now, approved_by: staff, updated_at: now }).eq('id', clientId)
    } else {
      const { data: ins, error } = await admin.from('portal_clients').insert({ email, name, company_name: cu.company_name, customer_id: customerId, is_active: true, signup_source: requestId ? 'request' : 'staff', approved_at: now, approved_by: staff, created_by: staff }).select('id').single()
      if (error || !ins) return bad('Could not create the portal account.', 500)
      clientId = (ins as any).id
    }
    const t = token()
    await admin.from('portal_password_tokens').insert({ token: t, portal_client_id: clientId, expires_at: new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString() })
    const link = `${PORTAL_URL}/portal/set-password?token=${t}&welcome=1`
    const first = esc(((name || '').trim().split(/\s+/)[0]) || 'there')
    const sent = await emailClient(email, prospect ? `Your beyondGREEN quote is ready to review` : `Welcome to beyondGREEN, your client portal is ready`,
      eyebrow(prospect ? 'Your quote is ready' : 'Your client portal')
      + `<h1 style="margin:0 0 12px;font-size:26px;line-height:1.25;color:#06512f;font-weight:800">${prospect ? `Hi ${first}, your quote is waiting.` : `Welcome aboard, ${first}!`}</h1>`
      + (prospect
        ? `<p style="margin:0 0 6px">We set up a private beyondGREEN portal for <strong>${esc(cu.company_name)}</strong>. Your quote is inside, ready to review and accept online. Once you order, the same portal gives you:</p>`
        : freshLead
          ? `<p style="margin:0 0 6px">We set up a private beyondGREEN portal for <strong>${esc(cu.company_name)}</strong>. Browse our product catalog and request a quote in a few clicks. Once you order, the same portal gives you:</p>`
          : `<p style="margin:0 0 6px">Your private beyondGREEN portal for <strong>${esc(cu.company_name)}</strong> is ready. Everything about your account now lives in one place:</p>`)
      + featureGrid([
          ['', 'Track every order', 'From confirmation to production to delivery.'],
          ['', 'Reorder in a few clicks', 'Your products and pricing, ready to go.'],
          ['', 'Quotes and invoices', 'Review quotes and download invoices anytime.'],
          ['', 'Book a call', 'Pick a time that works for you.'],
        ])
      + button(link, prospect ? 'Set your password and see your quote' : freshLead ? 'Set your password and browse products' : 'Set your password')
      + `<p style="margin:0;font-size:12.5px;color:#6b7a71">This invitation is just for you and expires in 7 days. Please do not forward it.</p>`,
      { hero: true, preheader: `Your beyondGREEN portal for ${cu.company_name} is ready. Set your password to get started.` })
    if (requestId && isUuid(requestId)) await admin.from('portal_access_requests').update({ status: 'Approved', customer_id: customerId, portal_client_id: clientId, reviewed_by: staff, reviewed_at: now }).eq('id', requestId)
    return J({ ok: true, sent, clientId })
  }

  // Quick add from an access request: create the ERP Lead or Active Customer from what they typed
  // (company, contact, title, email, phone, message, date) and link it to the request, so staff can
  // approve and send the invite. Nothing is emailed here. Possible duplicates come back first
  // (same email, same company name, same company email domain) unless staff choose to create anyway.
  // mode 'link' links the request to an existing customer instead.
  if (action === 'staff-request-quick-add') {
    const id = str(body.requestId, 60)
    if (!isUuid(id)) return bad('not found', 404)
    const { data: r } = await admin.from('portal_access_requests').select('*').eq('id', id).maybeSingle()
    const rq = r as any
    if (!rq) return bad('not found', 404)
    if (rq.status !== 'Pending') return bad('This request was already handled.')
    const COLS = 'id, company_name, customer_status, email, contact_name'
    if (body.mode === 'link') {
      const cid = str(body.customerId, 60)
      if (!isUuid(cid)) return bad('Pick a customer.')
      const { data: cu } = await admin.from('customers').select(COLS).eq('id', cid).eq('board', 'customer').not('is_merged', 'is', true).maybeSingle()
      if (!cu) return bad('Customer not found.')
      await admin.from('portal_access_requests').update({ customer_id: cid }).eq('id', id)
      return J({ ok: true, customer: cu, created: false })
    }
    const status = body.as === 'customer' ? 'Active Customer' : 'Lead'
    const email = str(rq.email, 200).toLowerCase()
    const company = str(rq.company, 200) || str(rq.name, 120) || email
    // Already linked to a live record: nothing to create.
    if (rq.customer_id) {
      const { data: cu } = await admin.from('customers').select(COLS).eq('id', rq.customer_id).not('is_merged', 'is', true).maybeSingle()
      if (cu) return J({ ok: true, customer: cu, created: false })
    }
    if (!body.force) {
      const found = new Map<string, any>()
      const add = (rows: any) => { for (const c of (rows || []) as any[]) if (!found.has(c.id)) found.set(c.id, c) }
      const base = () => admin.from('customers').select(COLS).eq('board', 'customer').not('is_merged', 'is', true)
      if (email) {
        add((await base().ilike('email', likeExact(email)).limit(5)).data)
        const { data: cc } = await admin.from('customer_contacts').select('customer_id').ilike('email', likeExact(email)).limit(5)
        const ids = ((cc || []) as any[]).map(x => x.customer_id).filter(Boolean)
        if (ids.length) add((await base().in('id', ids)).data)
      }
      if (company) add((await base().ilike('company_name', likeExact(company)).limit(5)).data)
      const dom = email.split('@')[1] || ''
      if (dom && !/^(gmail|yahoo|hotmail|outlook|icloud|aol|live|msn|me|comcast|att|verizon|protonmail|ymail)\./i.test(dom)) add((await base().ilike('email', `%@${likeExact(dom)}`).limit(5)).data)
      if (found.size) return J({ ok: false, duplicates: Array.from(found.values()).slice(0, 8) })
    }
    const digits = String(rq.phone || '').replace(/\D/g, '')
    const d10 = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits
    const phone = d10.length === 10 ? `(${d10.slice(0, 3)}) ${d10.slice(3, 6)}-${d10.slice(6)}` : (str(rq.phone, 40) || null)
    const when = rq.created_at ? new Date(rq.created_at).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
    const msg = str(rq.message, 1500)
    const notes = `Requested client portal access${when ? ` on ${when} PT` : ''}. Contact: ${rq.name || '—'}${rq.title ? `, ${rq.title}` : ''}.`
      + (rq.account_ref ? ` Reference: ${str(rq.account_ref, 200)}.` : '')
      + (msg ? `\nMessage: "${msg}"` : '')
      + `\nAdded as ${status} from Client Portals > Access requests by ${staff}.`
    const follow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
    const { data: created, error } = await admin.from('customers').insert({
      company_name: company, contact_name: str(rq.name, 120) || null, email: email || null, phone, title: str(rq.title, 120) || null,
      board: 'customer', customer_status: status, pipeline_stage: status === 'Lead' ? (msg && !/^moved from/i.test(msg) ? 'Quote Requested' : 'New') : 'Active Customer',
      lead_source: 'Website', priority: 'medium', is_active: true, is_scraped_lead: false, account_type: 'standalone', payment_terms: 'Net 30',
      next_follow_up: status === 'Lead' ? follow : null, notes,
    }).select(COLS).single()
    if (error || !created) return bad(error?.message || 'Could not create the customer.', 500)
    const cu = created as any
    if (rq.name || email) await admin.from('customer_contacts').insert({ customer_id: cu.id, full_name: str(rq.name, 120) || null, title: str(rq.title, 120) || null, email: email || null, phone, is_primary: true, notes: 'From portal access request.' })
    await admin.from('portal_access_requests').update({ customer_id: cu.id }).eq('id', id)
    return J({ ok: true, customer: cu, created: true })
  }

  if (action === 'staff-request-decline') {
    const id = str(body.requestId, 60)
    if (!isUuid(id)) return bad('not found', 404)
    const { data: r } = await admin.from('portal_access_requests').select('id, email, name, status').eq('id', id).maybeSingle()
    const rr = r as any
    if (!rr || rr.status !== 'Pending') return bad('This request was already handled.')
    await admin.from('portal_access_requests').update({ status: 'Declined', decline_reason: str(body.reason, 500) || null, reviewed_by: staff, reviewed_at: new Date().toISOString() }).eq('id', id)
    if (body.notify) await emailClient(rr.email, 'Your beyondGREEN portal request', `<p style="margin:0 0 10px;font-size:16px;font-weight:700">Thank you for your interest</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">The client portal is available to current beyondGREEN clients. We could not match your request to an active account. If you would like to work with us, please reply to this email and our team will be glad to help.</p>`)
    return J({ ok: true })
  }

  if (action === 'staff-approve') {
    const id = str(body.clientId, 60)
    const approve = body.approve !== false
    const { data: c } = await admin.from('portal_clients').select('id, email, name, company_name, customer_id').eq('id', id).maybeSingle()
    const cl = c as any
    if (!cl) return bad('not found', 404)
    if (approve && !cl.customer_id) return bad('Link this account to a customer first.')
    await admin.from('portal_clients').update({ approved_at: approve ? new Date().toISOString() : null, approved_by: approve ? staff : null, updated_at: new Date().toISOString() }).eq('id', id)
    if (approve) await emailClient(cl.email, 'Your beyondGREEN account is approved', `<p style="margin:0 0 10px;font-size:17px;font-weight:700">You're all set</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">Hi ${esc(cl.name || cl.company_name || '')}, your account is approved. You can now place orders and upload POs, accept quotes, and see your order history in the portal.</p>${button(`${PORTAL_URL}/portal/orders`, 'Place an order')}`)
    return J({ ok: true })
  }

  if (action === 'staff-link') {
    const id = str(body.clientId, 60), customerId = str(body.customerId, 60)
    if (!isUuid(customerId)) return bad('Pick a customer.')
    const { data: c } = await admin.from('portal_clients').select('id, customer_id, onboarding').eq('id', id).maybeSingle()
    const cl = c as any
    if (!cl) return bad('not found', 404)
    const old = cl.customer_id
    if (old && old !== customerId) {
      // If the old customer was auto-created by the portal sign-up, fold it into the real one.
      const { data: oc } = await admin.from('customers').select('id, lead_source, company_name, customer_status').eq('id', old).maybeSingle()
      const { count: soCount } = await admin.from('sales_orders').select('id', { count: 'exact', head: true }).eq('customer_id', old)
      if ((oc as any)?.lead_source === 'Client portal' && !soCount) {
        await admin.from('quotations').update({ customer_id: customerId }).eq('customer_id', old)
        await admin.from('portal_order_requests').update({ customer_id: customerId }).eq('customer_id', old)
        await admin.from('portal_bookings').update({ customer_id: customerId }).eq('customer_id', old)
        await admin.from('file_attachments').update({ record_id: customerId }).eq('record_type', 'customers').eq('record_id', old)
        await admin.from('customers').update({ is_merged: true, merged_into: customerId, is_active: false, updated_at: new Date().toISOString() }).eq('id', old)
      }
    }
    const ob = { ...(cl.onboarding || {}) }; delete ob.suggested_customer_id; delete ob.suggested_customer_name
    await admin.from('portal_clients').update({ customer_id: customerId, onboarding: ob, updated_at: new Date().toISOString() }).eq('id', id)
    return J({ ok: true })
  }

  if (action === 'order-decline') {
    const { data: r } = await admin.from('portal_order_requests').select('id, request_number, status, portal_client_id').eq('id', str(body.id, 60)).maybeSingle()
    const rr = r as any
    if (!rr || rr.status !== 'Submitted') return bad('Only submitted orders can be declined.')
    const reason = str(body.reason, 1000)
    await admin.from('portal_order_requests').update({ status: 'Declined', decline_reason: reason || null, updated_at: new Date().toISOString(), converted_by: staff }).eq('id', rr.id)
    const { data: c } = await admin.from('portal_clients').select('email, name').eq('id', rr.portal_client_id).maybeSingle()
    if ((c as any)?.email) await emailClient((c as any).email, `Update on order ${rr.request_number}`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">We couldn't process this order as submitted</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">Order <strong>${esc(rr.request_number)}</strong> needs a change before we can confirm it.${reason ? `<br><br>${esc(reason)}` : ''}</p>${button(`${PORTAL_URL}/portal`, 'Message our team')}`)
    return J({ ok: true })
  }

  if (action === 'order-convert') {
    const { data: r } = await admin.from('portal_order_requests').select('*').eq('id', str(body.id, 60)).maybeSingle()
    const rr = r as any
    if (!rr) return bad('not found', 404)
    if (rr.status !== 'Submitted') return bad('This order was already handled.')
    if (!rr.customer_id) return bad('Link the account to a customer first.')
    const { data: cust } = await admin.from('customers').select('company_name, email, phone, billing_address, shipping_address, payment_terms').eq('id', rr.customer_id).maybeSingle()
    const cu = (cust || {}) as any
    const { data: cl } = await admin.from('portal_clients').select('email, phone').eq('id', rr.portal_client_id).maybeSingle()
    let orderNumber: string | null = null
    try { const { data: n } = await admin.rpc('next_so_number'); if (n) orderNumber = String(n) } catch { /* let the default sequence assign it */ }
    let poUrl: string | null = null
    if (rr.po_storage_path) poUrl = await signedDownload(rr.po_storage_path, 60 * 60 * 24 * 365)
    const lines = (rr.lines || []) as any[]
    const prodIds = lines.map(l => l.product_id).filter(Boolean)
    const prodBy: Record<string, any> = {}
    if (prodIds.length) { const { data: ps } = await admin.from('products').select('id, sku, product_name, unit_of_measure, case_price, unit_price').in('id', prodIds); (ps || []).forEach((p: any) => { prodBy[p.id] = p }) }
    const total = lines.reduce((s, l) => s + (l.last_price != null ? Number(l.last_price) * Number(l.quantity || 0) : 0), 0)
    const insert: any = {
      status: 'New Order', customer_id: rr.customer_id, po_number: rr.po_number, required_ship_date: rr.requested_ship_date,
      shipping_address: rr.ship_to || cu.shipping_address || null, billing_address: cu.billing_address || null,
      customer_email: (cl as any)?.email || cu.email || null, customer_phone: (cl as any)?.phone || cu.phone || null,
      payment_terms: cu.payment_terms || undefined, terms: cu.payment_terms || null,
      notes: `Placed in the client portal (${rr.request_number}).${rr.notes ? '\n' + rr.notes : ''}`,
      additional_comments: rr.delivery_notes || null, purchase_order_url: poUrl,
      client_portal_visible: true, client_portal_name: rr.po_number ? `PO ${rr.po_number}` : rr.request_number,
      subtotal: total, total, tax_pct: 0,
    }
    if (orderNumber) insert.order_number = orderNumber
    Object.keys(insert).forEach(k => insert[k] === undefined && delete insert[k])
    const { data: so, error } = await admin.from('sales_orders').insert(insert).select('id, order_number').single()
    if (error || !so) return bad('Could not create the sales order: ' + (error?.message || 'unknown error'), 500)
    const soId = (so as any).id
    if (lines.length) {
      const rows = lines.map((l, i) => {
        const p = l.product_id ? prodBy[l.product_id] : null
        const qty = Number(l.quantity) || 0
        const price = l.last_price != null ? Number(l.last_price) : 0
        return { sales_order_id: soId, order_id: soId, line_number: i + 1, product_id: l.product_id || null, sku: l.sku || p?.sku || null, description: l.description || p?.product_name || null, quantity: qty, qty, unit_of_measure: l.unit || p?.unit_of_measure || null, unit_price: price }
      })
      const { error: le } = await admin.from('sales_order_lines').insert(rows)
      if (le) await admin.from('comments').insert({ record_type: 'sales_order', record_id: soId, author_email: 'client-portal@beyondgreenbiotech.com', content: `Portal order lines could not be copied automatically (${le.message}). See ${rr.request_number} in Client Portals.` }).then(() => {}, () => {})
    }
    if (rr.po_storage_path) await admin.from('file_attachments').insert({ record_type: 'sales_order_po_copy', record_id: soId, file_name: rr.po_file_name || 'Customer PO.pdf', file_type: (rr.po_file_name || '').split('.').pop() || 'pdf', storage_path: rr.po_storage_path, uploaded_by: staff }).then(() => {}, () => {})
    await admin.from('portal_order_requests').update({ status: 'Converted', sales_order_id: soId, converted_at: new Date().toISOString(), converted_by: staff, updated_at: new Date().toISOString() }).eq('id', rr.id)
    const { data: c } = await admin.from('portal_clients').select('email, name').eq('id', rr.portal_client_id).maybeSingle()
    if ((c as any)?.email) await emailClient((c as any).email, `Order confirmed: SO ${(so as any).order_number}`, `<p style="margin:0 0 10px;font-size:17px;font-weight:700">Your order is confirmed</p><p style="margin:0 0 8px;font-size:14px;line-height:1.6">Order ${esc(rr.request_number)}${rr.po_number ? ` (PO ${esc(rr.po_number)})` : ''} is now sales order <strong>${esc((so as any).order_number)}</strong>. You'll get updates as it moves through production and shipping.</p>${button(`${PORTAL_URL}/portal/orders`, 'Track this order')}`)
    return J({ ok: true, sales_order_id: soId, order_number: (so as any).order_number })
  }

  if (action === 'booking-confirm') {
    const { data: bk } = await admin.from('portal_bookings').select('*').eq('id', str(body.id, 60)).maybeSingle()
    const k = bk as any
    if (!k || k.status !== 'Requested') return bad('Only requested calls can be confirmed.')
    const start = new Date(str(body.start, 40))
    if (Number.isNaN(start.getTime())) return bad('Pick a time.')
    const end = new Date(start.getTime() + SLOT_MINUTES * 60000)
    const { error } = await admin.from('portal_bookings').update({ start_at: start.toISOString(), end_at: end.toISOString(), status: 'Confirmed', updated_at: new Date().toISOString() }).eq('id', k.id)
    if (error) return bad(/duplicate|unique/i.test(error.message) ? 'You already have a call at that time.' : 'Could not confirm.', 409)
    const { data: c } = await admin.from('portal_clients').select('id, email, name, company_name, customer_id').eq('id', k.portal_client_id).maybeSingle()
    const cl = c as any
    const company = cl?.company_name || cl?.email || 'Client'
    const res = await confirmBooking({ id: k.id, acct: { email: cl.email, name: cl.name }, company, topic: k.topic, notes: k.notes || '', start, end })
    return J({ ok: true, zoom: res.zoom, invite_sent: res.invite })
  }

  return bad('not found', 404)
}

// Keep the unused import list honest for bundlers that tree-shake aggressively.
void NOTIFY; void BUCKET
