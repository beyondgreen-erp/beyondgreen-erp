/* eslint-disable @typescript-eslint/no-explicit-any */
// Shipment notice emails for sales orders (every customer, portal or not).
//
// The database queues a row in order_ship_notices whenever an order moves to Shipped / Partially
// Shipped or a shipment record is saved (see supabase/migrations/20261218d_order_ship_notices.sql),
// so every path to Shipped is covered. /api/orders/ship-notice sends from that queue.
// The customer gets one branded email; the team gets its own separate internal copy (never a CC).
import type { SupabaseClient } from '@supabase/supabase-js'
import { shell, eyebrow, button, esc, FROM_EMAIL, CLIENT_REPLY_TO, PORTAL_URL, RESEND_API_KEY, SITE } from '@/lib/portalServer'

export type ShipNoticeSettings = {
  mode: 'off' | 'live'
  team_emails: string[]
  delay_minutes: number
  include_retailers: boolean
  live_since: string | null
}

export const SHIPPED_STATUSES = ['Shipped', 'Partially Shipped', 'Delivered', 'Completed', 'Closed', 'Ready for Invoice']
// Big retailers run shipments through their own vendor systems; kept out unless switched on.
const RETAILER_RE = /^\s*(walmart|chewy)\b/i
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i
const G = '#0b8a4f'

export async function loadSettings(admin: SupabaseClient): Promise<ShipNoticeSettings> {
  const { data } = await admin.from('ship_notice_settings').select('*').eq('id', 1).maybeSingle()
  const d = (data || {}) as any
  return {
    mode: d.mode === 'live' ? 'live' : 'off',
    team_emails: Array.isArray(d.team_emails) ? d.team_emails : [],
    delay_minutes: Number(d.delay_minutes) || 10,
    include_retailers: !!d.include_retailers,
    live_since: d.live_since || null,
  }
}

export function emailsFrom(...vals: Array<string | null | undefined>): string[] {
  const out: string[] = []
  for (const v of vals) {
    for (const part of String(v || '').split(/[,;\s]+/)) {
      const e = part.trim().replace(/^mailto:/i, '').toLowerCase()
      if (EMAIL_RE.test(e) && !out.includes(e)) out.push(e)
    }
  }
  return out
}

export function trackingUrl(carrier: string | null, tracking: string | null): string | null {
  const t = (tracking || '').trim()
  if (!t || !/\d{6,}/.test(t)) return null
  const enc = encodeURIComponent(t.replace(/\s+/g, ''))
  const c = (carrier || '').toLowerCase()
  if (/^1Z[0-9A-Z]{16}$/i.test(t) || c.includes('ups')) return `https://www.ups.com/track?loc=en_US&tracknum=${enc}`
  if (c.includes('fedex') || c.includes('fed ex')) return `https://www.fedex.com/fedextrack/?trknbr=${enc}`
  if (c.includes('usps') || c.includes('postal')) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${enc}`
  if (c.includes('dhl')) return `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${enc}`
  if (c.includes('xpo')) return `https://www.xpo.com/track/?pro=${enc}`
  if (c.includes('r+l') || c.includes('r&l') || c.includes('rl carriers')) return `https://www2.rlcarriers.com/freight/shipping/shipment-tracing?pro=${enc}`
  if (c.includes('aaa cooper')) return `https://www.aaacooper.com/pwb/Transit/ProTrackResults.aspx?ProNum=${enc}`
  if (c.includes('estes')) return `https://www.estes-express.com/myestes/shipment-tracking/?query=${enc}`
  if (c.includes('saia')) return `https://www.saia.com/track/details;pro=${enc}`
  if (c.includes('old dominion') || c.includes('odfl')) return `https://www.odfl.com/us/en/tools/trace-track-ltl-freight/trace.html?proTrackingNumbers=${enc}`
  if (/^(94|93|92|95|420)\d{15,26}$/.test(t)) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${enc}`
  if (/^\d{12}$|^\d{15}$/.test(t)) return `https://www.fedex.com/fedextrack/?trknbr=${enc}`
  return null
}

// PO fields often hold internal notes ("email - Massey 12/15"); only show real PO numbers to customers.
export function realPo(po: string | null | undefined): string | null {
  const p = String(po || '').trim()
  if (!p) return null
  if (/\b(email|e-mail|text|call|phone|verbal|sample)\b/i.test(p)) return null
  return p
}

function fmtDate(v: string | null | undefined): string {
  if (!v) return ''
  const s = String(v)
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00:00') : new Date(s)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })
}

const fmtQty = (n: number) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })

export type BuiltNotice =
  | { skip: string }
  | {
      skip?: undefined
      order: any
      customer: any
      shipment: any | null
      customerTo: string[]
      subject: string
      inner: string          // customer email body (inside the branded shell)
      teamInner: string      // internal copy body
      orderRef: string
      partial: boolean
    }

// Builds the email for one queued row (or for a test, with row = null and a forced order id).
export async function buildNotice(admin: SupabaseClient, settings: ShipNoticeSettings, row: { id?: string; sales_order_id: string; shipment_id: string | null } , opts: { test?: boolean } = {}): Promise<BuiltNotice> {
  const { data: so } = await admin.from('sales_orders')
    .select('id, order_number, po_number, status, customer_id, customer_email, carrier, tracking_number, bol, ship_date, shipping_address, client_portal_visible, archived, is_active')
    .eq('id', row.sales_order_id).maybeSingle()
  if (!so) return { skip: 'Order no longer exists' }
  const order = so as any
  if (!opts.test && !SHIPPED_STATUSES.includes(order.status)) return { skip: `Order is no longer marked shipped (now ${order.status || 'blank'})` }

  const { data: cust } = order.customer_id
    ? await admin.from('customers').select('id, company_name, contact_name, email, ship_notice_opt_out').eq('id', order.customer_id).maybeSingle()
    : { data: null }
  const customer = (cust || {}) as any
  if (customer.ship_notice_opt_out) return { skip: 'Customer is set to not get shipment emails' }
  if (!settings.include_retailers && RETAILER_RE.test(customer.company_name || '')) return { skip: 'Retailer account (Walmart / Chewy) is left out' }

  // Which shipment is this email about?
  let shipment: any = null
  const { data: sentRows } = await admin.from('order_ship_notices').select('id, shipment_id, sent_at').eq('sales_order_id', order.id).eq('status', 'sent')
  const sent = (sentRows || []) as any[]
  const sentShipIds = new Set(sent.map(r => r.shipment_id).filter(Boolean))
  if (row.shipment_id) {
    if (!opts.test && sentShipIds.has(row.shipment_id)) return { skip: 'This shipment was already emailed' }
    const { data } = await admin.from('shipments').select('*').eq('id', row.shipment_id).maybeSingle()
    shipment = data || null
  }
  if (!shipment) {
    const { data } = await admin.from('shipments').select('*').eq('sales_order_id', order.id).order('created_at', { ascending: false }).limit(10)
    shipment = ((data || []) as any[]).find(s => !s.archived && !/cancel/i.test(s.status || '') && (opts.test || !sentShipIds.has(s.id))) || null
  }
  if (!opts.test && !shipment && sent.length) return { skip: 'No new shipment since the last email for this order' }
  if (shipment && /cancel/i.test(shipment.status || '')) return { skip: 'Shipment was cancelled' }

  const carrier = String(shipment?.carrier || order.carrier || '').trim()
  const tracking = String(shipment?.tracking_number || order.tracking_number || '').trim()
  const bol = String(shipment?.bol_number || order.bol || '').trim()
  const shipDate = fmtDate(shipment?.ship_date || shipment?.shipped_at || order.ship_date) || fmtDate(new Date().toISOString())
  const shipTo = String(shipment?.ship_to_address || order.shipping_address || '').trim()
  const partial = /partial/i.test(String(shipment?.status || '')) || order.status === 'Partially Shipped'
  const willCall = /will\s*call|pick\s*-?\s*up|picked\s*up/i.test(carrier + ' ' + tracking) && !trackingUrl(carrier, tracking)

  // Items: the shipment's own lines first, then the order lines.
  const { data: soLines } = await admin.from('sales_order_lines')
    .select('id, sku, description, quantity, qty, quantity_shipped, stock_qty, unit_of_measure, line_number, product_id')
    .eq('sales_order_id', order.id).order('line_number', { ascending: true })
  const lineById: Record<string, any> = {}
  for (const l of (soLines || []) as any[]) lineById[l.id] = l
  let items: Array<{ name: string; sku: string; qty: number; uom: string }> = []
  if (shipment) {
    const { data: sl } = await admin.from('shipment_lines').select('order_line_id, sku, product_name, qty_shipped').eq('shipment_id', shipment.id)
    items = ((sl || []) as any[]).filter(l => Number(l.qty_shipped) > 0).map(l => {
      const ol = l.order_line_id ? lineById[l.order_line_id] : null
      return { name: String(l.product_name || ol?.description || ''), sku: String(l.sku || ol?.sku || ''), qty: Number(l.qty_shipped), uom: String(ol?.unit_of_measure || '') }
    })
  }
  if (!items.length && !(partial && shipment)) {
    items = ((soLines || []) as any[]).map(l => {
      const ordered = Number(l.quantity ?? l.qty ?? 0) - Number(l.stock_qty || 0)
      const shipped = Number(l.quantity_shipped || 0)
      const q = partial ? shipped : (shipped > 0 ? shipped : ordered)
      return { name: String(l.description || ''), sku: String(l.sku || ''), qty: q, uom: String(l.unit_of_measure || '') }
    }).filter(i => i.qty > 0)
  }
  // Product names for lines that only carry a SKU.
  const missing = items.filter(i => !i.name && i.sku).map(i => i.sku)
  if (missing.length) {
    const { data: prods } = await admin.from('products').select('sku, product_name').in('sku', missing)
    const bySku: Record<string, string> = {}
    for (const p of (prods || []) as any[]) bySku[p.sku] = p.product_name
    items = items.map(i => (!i.name && bySku[i.sku] ? { ...i, name: bySku[i.sku] } : i))
  }

  // Who gets it: the order's contact, then the portal account, then the customer record.
  let portalEmail: string | null = null
  if (order.customer_id) {
    const { data: pc } = await admin.from('portal_clients').select('email, is_active').eq('customer_id', order.customer_id).eq('is_active', true).limit(1)
    portalEmail = ((pc || []) as any[])[0]?.email || null
  }
  const customerTo = emailsFrom(order.customer_email).length
    ? emailsFrom(order.customer_email)
    : (emailsFrom(portalEmail).length ? emailsFrom(portalEmail) : emailsFrom(customer.email))

  const po = realPo(order.po_number)
  const orderRef = po ? `PO ${po}` : `Order #${order.order_number || ''}`.trim()
  const subject = willCall
    ? `Your beyondGREEN Order Was Picked Up (${orderRef})`
    : partial ? `Part of Your beyondGREEN Order Has Shipped (${orderRef})` : `Your beyondGREEN Order Has Shipped (${orderRef})`

  const firstName = String(customer.contact_name || '').trim().split(/\s+/)[0] || ''
  const greet = firstName && /^[A-Za-z][A-Za-z'.-]{1,30}$/.test(firstName) ? `Hi ${esc(firstName)},` : 'Hello,'
  const trackUrl = trackingUrl(carrier, tracking)

  const row2 = (label: string, value: string, raw = false) => value
    ? `<tr><td style="padding:7px 0;color:#6b7280;width:130px;vertical-align:top;font-size:14px">${esc(label)}</td><td style="padding:7px 0;font-weight:600;font-size:14px;color:#16231c">${raw ? value : esc(value)}</td></tr>`
    : ''
  const trackingCell = tracking
    ? (trackUrl ? `<a href="${esc(trackUrl)}" style="color:${G};text-decoration:underline;font-family:monospace">${esc(tracking)}</a>` : `<span style="font-family:monospace">${esc(tracking)}</span>`)
    : ''
  const details = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:6px 0 4px;border-top:1px solid #e3eee7;border-bottom:1px solid #e3eee7">`
    + row2('PO number', po || '')
    + row2('Order number', order.order_number ? `#${order.order_number}` : '')
    + row2(willCall ? 'Picked up' : 'Ship date', shipDate)
    + row2('Carrier', willCall ? '' : carrier)
    + row2('Tracking #', willCall ? '' : trackingCell, true)
    + row2('BOL #', bol)
    + row2('Ship to', willCall ? '' : esc(shipTo).replace(/\n+/g, '<br>'), true)
    + `</table>`

  const itemRows = items.map(i => `<tr>`
    + `<td style="padding:8px 10px;border-top:1px solid #eef2ef;font-size:13px">${esc(i.name || i.sku || 'Item')}</td>`
    + `<td style="padding:8px 10px;border-top:1px solid #eef2ef;font-size:13px;font-family:monospace;color:#5b6b62;white-space:nowrap">${esc(i.sku || '')}</td>`
    + `<td style="padding:8px 10px;border-top:1px solid #eef2ef;font-size:13px;text-align:right;font-weight:600;white-space:nowrap">${fmtQty(i.qty)}${i.uom ? ' ' + esc(i.uom) : ''}</td></tr>`).join('')
  const itemsTable = items.length
    ? `<div style="font-weight:700;font-size:14px;margin:22px 0 6px">${partial ? 'Items in this shipment' : 'Items shipped'}</div>`
      + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f7faf8;border:1px solid #e3eee7;border-radius:10px">`
      + `<tr><th align="left" style="padding:8px 10px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#6b7280">Item</th><th align="left" style="padding:8px 10px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#6b7280">SKU</th><th align="right" style="padding:8px 10px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#6b7280">Qty</th></tr>`
      + itemRows + `</table>`
    : ''

  const headline = willCall ? 'Your order was picked up' : partial ? 'Part of your order is on its way' : 'Your order is on its way'
  const introRef = po ? `for PO ${esc(po)}` : (order.order_number ? `#${esc(order.order_number)}` : '')
  const intro = willCall
    ? `Thank you for your order! Your beyondGREEN order ${introRef} was picked up on ${esc(shipDate)}.`
    : `Thank you for your order! Your beyondGREEN order ${introRef} shipped on ${esc(shipDate)}. Here are the details.`
  const inner = eyebrow(willCall ? 'Pickup notice' : 'Shipment notice')
    + `<div style="font-size:22px;font-weight:800;color:#06512f;margin:0 0 12px">${headline}</div>`
    + `<p style="margin:0 0 12px">${greet}</p>`
    + `<p style="margin:0 0 14px">${intro}</p>`
    + details
    + (trackUrl && !willCall ? button(trackUrl, 'Track your shipment') : '')
    + itemsTable
    + (partial ? `<p style="margin:18px 0 0">This is a partial shipment. We will let you know as soon as the rest of your order ships.</p>` : '')
    + (portalEmail ? `<p style="margin:16px 0 0">You can also follow this order anytime on your <a href="${PORTAL_URL}/portal/orders" style="color:${G}">beyondGREEN client portal</a>.</p>` : '')
    + `<p style="margin:16px 0 0">If you have any questions, please reply to this email and our team will be happy to help.</p>`
    + `<p style="margin:16px 0 0">Thank you,<br><strong>The beyondGREEN Team</strong></p>`

  const erpLink = `${SITE}/sales/orders?item=${order.id}`
  const banner = `<div style="margin:0 0 22px;padding:12px 16px;border:2px solid #d97706;background:#fffbeb;border-radius:10px;color:#92400e;font-size:13px;line-height:1.55">`
    + `<strong>INTERNAL COPY. DO NOT RESPOND.</strong><br>`
    + (customerTo.length
      ? `This shipment email was sent to the customer (${esc(customerTo.join(', '))}).`
      : `No customer email is on file for this order, so the customer was not emailed. Add one to the order or customer record so future shipments email them.`)
    + `<br>Customer: ${esc(customer.company_name || 'Not linked')} &middot; <a href="${esc(erpLink)}" style="color:#92400e">Open order #${esc(order.order_number || '')} in the ERP</a></div>`
  const teamInner = banner + inner

  return { order, customer, shipment, customerTo, subject, inner, teamInner, orderRef, partial }
}

export async function resendSend(payload: { to: string[]; subject: string; html: string; replyTo?: string }): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!RESEND_API_KEY) return { ok: false, error: 'Email service is not configured' }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `beyondGREEN <${FROM_EMAIL}>`, to: payload.to, reply_to: [payload.replyTo || CLIENT_REPLY_TO], subject: payload.subject, html: payload.html }),
    })
    const j = await res.json().catch(() => ({})) as any
    return res.ok ? { ok: true, id: j?.id } : { ok: false, error: String(j?.message || res.status) }
  } catch (e) { return { ok: false, error: String((e as Error)?.message || e) } }
}

export function customerHtml(n: Exclude<BuiltNotice, { skip: string }>, preheader?: string) {
  return shell(n.inner, { preheader: preheader || `${n.orderRef} has shipped. Tracking and details inside.` })
}
export function teamHtml(n: Exclude<BuiltNotice, { skip: string }>) {
  return shell(n.teamInner, { preheader: 'Internal copy of a customer shipment email. For reference only.' })
}
export function testHtml(n: Exclude<BuiltNotice, { skip: string }>) {
  const note = `<div style="margin:0 0 22px;padding:12px 16px;border:2px dashed ${G};background:#eaf7f0;border-radius:10px;color:#06512f;font-size:13px;line-height:1.55">`
    + `<strong>TEST EMAIL.</strong> This is what the customer would get for order #${esc(n.order.order_number || '')}`
    + (n.customerTo.length ? ` (it would go to ${esc(n.customerTo.join(', '))}).` : '. No customer email is on file for this order, so in live mode only the team copy would go out.')
    + ` Nothing was sent to the customer.</div>`
  return shell(note + n.inner, { preheader: `Test: ${n.orderRef} shipment email` })
}
