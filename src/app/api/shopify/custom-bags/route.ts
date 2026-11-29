/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * GET /api/shopify/custom-bags — brings byndgrn.com custom printed bag orders into the ERP.
 *
 * Runs every 15 minutes (Vercel cron, see vercel.json). It reads recent Shopify orders and, for
 * every paid order that contains the custom printed kraft bag product (SKU ending in "-CP"),
 * creates one sales order on the Order Pipeline's "Online Custom Bags" tab:
 *  - the customer (matched by email on Customer/Leads, or created as an Active Customer),
 *  - one line per bag size and case count,
 *  - the customer's approved proof and original artwork saved to the order's "Artwork files",
 *  - the approved placement, text, signature and date in Additional comments.
 * Only custom bag orders come over; every other Shopify order stays in Shopify.
 * Safe to run any number of times: an order is skipped once "Shopify #<number>" exists.
 *   ?days=N   look back N days (default 3, max 60). Staff session or cron only.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase'
import { createSupabaseAdminClient } from '@/lib/supabaseAdmin'
import { shopify, shopOn } from '@/lib/siteTemplates'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const SECTION = 'Online Custom Bags'
const NOTIFY = ['rudyp@beyondgreenbiotech.com']

async function staffEmail(): Promise<string | null> {
  try {
    const sb = await createSupabaseServerClient()
    const { data } = await sb.auth.getUser()
    const e = (data.user?.email || '').toLowerCase()
    return /@(beyondgreenbiotech\.com|byndgrn\.com)$/.test(e) ? e : null
  } catch { return null }
}
function isCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET
  if (secret) return (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') === secret || req.headers.get('x-cron-secret') === secret
  return (req.headers.get('user-agent') || '').toLowerCase().includes('vercel-cron')
}

const ORDERS_Q = `query($q: String!, $after: String) {
  orders(first: 50, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt email phone note cancelledAt displayFinancialStatus
      totalPriceSet { shopMoney { amount } }
      customer { firstName lastName email phone }
      shippingAddress { name company address1 address2 city provinceCode zip country phone }
      billingAddress { name company address1 address2 city provinceCode zip country phone }
      lineItems(first: 50) { nodes { title variantTitle sku quantity originalUnitPriceSet { shopMoney { amount } } customAttributes { key value } } }
    }
  }
}`

const addr = (a: any) => a ? [a.name, a.company, a.address1, a.address2, [a.city, a.provinceCode].filter(Boolean).join(', ') + (a.zip ? ' ' + a.zip : ''), a.country && a.country !== 'United States' ? a.country : ''].filter(s => s && String(s).trim()).join(', ') : null
const isCustomLine = (l: any) => /-CP$/i.test(l.sku || '') || /custom printed/i.test(l.title || '')
const attr = (l: any, k: string) => (l.customAttributes || []).find((a: any) => a.key === k)?.value || ''
const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)

async function saveFile(admin: any, url: string, soId: string, name: string, by: string): Promise<string | null> {
  try {
    const r = await fetch(url)
    if (!r.ok) return null
    const buf = Buffer.from(await r.arrayBuffer())
    const type = r.headers.get('content-type') || 'application/octet-stream'
    const path = `sales_order_artwork/${soId}/${Date.now()}_${safe(name)}`
    const { error } = await admin.storage.from('erp-files').upload(path, buf, { contentType: type, upsert: true })
    if (error) return null
    await admin.from('file_attachments').insert({ record_type: 'sales_order_artwork', record_id: soId, file_name: name, file_size: buf.length, file_type: type, storage_path: path, uploaded_by: by })
    return path
  } catch { return null }
}

export async function GET(req: NextRequest) {
  const staff = await staffEmail()
  if (!staff && !isCron(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  console.log('[shopify-custom-bags] run start', staff || 'cron', 'shopify connected:', shopOn())
  if (!shopOn()) return NextResponse.json({ error: 'Shopify is not connected (SHOPIFY_STORE_DOMAIN / SHOPIFY_ADMIN_TOKEN missing)' }, { status: 500 })
  const admin = createSupabaseAdminClient()
  const days = Math.min(60, Math.max(1, Number(req.nextUrl.searchParams.get('days')) || 3))
  const since = new Date(Date.now() - days * 864e5).toISOString()
  const by = staff || 'shopify-sync'
  const out: any = { ok: true, checked: 0, created: [] as string[], skipped: [] as string[], problems: [] as string[] }

  let after: string | null = null
  const orders: any[] = []
  for (let page = 0; page < 6; page++) {
    let d: any
    try { d = await shopify(ORDERS_Q, { q: `created_at:>=${since}`, after }) } catch (e: any) { console.error('[shopify-custom-bags] read failed', e?.message || e); return NextResponse.json({ error: 'Shopify read failed: ' + (e?.message || e) }, { status: 502 }) }
    orders.push(...d.orders.nodes)
    if (!d.orders.pageInfo.hasNextPage) break
    after = d.orders.pageInfo.endCursor
  }

  for (const o of orders) {
    out.checked++
    const lines = (o.lineItems?.nodes || []).filter(isCustomLine)
    if (!lines.length) continue
    const po = `Shopify ${o.name}`
    if (o.cancelledAt) { out.skipped.push(`${po} (cancelled)`); continue }
    if (!['PAID', 'PARTIALLY_PAID', 'AUTHORIZED'].includes(o.displayFinancialStatus)) { out.skipped.push(`${po} (not paid yet)`); continue }
    const { data: exists } = await admin.from('sales_orders').select('id').eq('po_number', po).limit(1)
    if (exists && exists.length) { out.skipped.push(`${po} (already in the ERP)`); continue }

    try {
      // Customer: match by email, else create as an Active Customer.
      const email = (o.email || o.customer?.email || '').toLowerCase()
      const ship = o.shippingAddress || o.billingAddress || {}
      const person = [o.customer?.firstName, o.customer?.lastName].filter(Boolean).join(' ') || ship.name || email
      const company = ship.company || o.billingAddress?.company || person
      let customerId: string | null = null
      if (email) {
        const { data: c } = await admin.from('customers').select('id, customer_status').ilike('email', email).limit(1)
        if (c && c.length) {
          customerId = (c[0] as any).id
          if ((c[0] as any).customer_status === 'Lead') await admin.from('customers').update({ customer_status: 'Active Customer' }).eq('id', customerId)
        }
      }
      if (!customerId) {
        const { data: nc } = await admin.from('customers').insert({ company_name: company, contact_name: person, email: email || null, phone: o.phone || ship.phone || o.customer?.phone || null, board: 'customer', customer_status: 'Active Customer', lead_source: 'Website: custom printed bags', is_active: true, is_scraped_lead: false, shipping_address: addr(o.shippingAddress), billing_address: addr(o.billingAddress) }).select('id').single()
        customerId = (nc as any)?.id || null
      }

      // Design details from the approved proof (line item properties set by the bag designer).
      const design = lines.map((l: any, i: number) => {
        const keys = ['Print', 'Logo placement', 'Text 1', 'Text 2', 'Text 3', 'Approved by', 'Approved on', 'Proof status']
        const rows = keys.map(k => attr(l, k) ? `${k}: ${attr(l, k)}` : '').filter(Boolean)
        return `Line ${i + 1}: ${l.variantTitle || l.title}, ${l.quantity} case(s) of 250 = ${(l.quantity * 250).toLocaleString()} bags\n` + rows.join('\n')
      }).join('\n\n')
      const total = Number(o.totalPriceSet?.shopMoney?.amount || 0)
      const sub = lines.reduce((s: number, l: any) => s + Number(l.originalUnitPriceSet?.shopMoney?.amount || 0) * Number(l.quantity || 0), 0)

      let orderNumber: string | null = null
      try { const { data: n } = await admin.rpc('next_so_number'); if (n) orderNumber = String(n) } catch { /* default sequence */ }
      const insert: any = {
        status: 'Pending', order_section: SECTION, customer_id: customerId, po_number: po,
        order_date: String(o.createdAt).slice(0, 10), customer_email: email || null, customer_phone: o.phone || ship.phone || null,
        shipping_address: addr(o.shippingAddress), billing_address: addr(o.billingAddress),
        notes: company, terms: 'Prepaid', payment_terms: 'Prepaid', fob: 'Santa Ana', sales_rep: 'RP', qc_status: 'Not Required',
        subtotal: Math.round(sub * 100) / 100, total: Math.round(sub * 100) / 100, tax_pct: 0, is_active: true,
        additional_comments: `ONLINE CUSTOM PRINT ORDER (${o.name}), paid on byndgrn.com. Design approved by the customer as final: print exactly as approved, no changes.\n\n${design}\n\nApproved proof and original artwork are under Documents > Artwork files.${o.note ? '\n\nCustomer note: ' + o.note : ''}${total && Math.abs(total - sub) > 0.01 ? `\n\nShopify order total incl. shipping/tax: $${total.toFixed(2)}` : ''}`,
        custom_fields: { source: 'shopify', shopify_order_id: o.id, shopify_order_name: o.name, shopify_total: total },
      }
      if (orderNumber) insert.order_number = orderNumber
      const { data: so, error } = await admin.from('sales_orders').insert(insert).select('id, order_number').single()
      if (error || !so) { out.problems.push(`${po}: ${error?.message || 'could not create the order'}`); continue }
      const soId = (so as any).id

      // Lines: SKU without the "-CP" suffix (how the team keys these bags), unit CS.
      const rows: any[] = []
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]
        const base = String(l.sku || '').replace(/-CP$/i, '')
        let pid: string | null = null
        if (base) { const { data: p } = await admin.from('products').select('id').eq('sku', base).limit(1); pid = (p as any)?.[0]?.id || null }
        const qty = Number(l.quantity) || 0
        rows.push({ sales_order_id: soId, order_id: soId, line_number: i + 1, product_id: pid, sku: base || null,
          description: `Custom Printed Kraft Twisted Handle Paper Bags, ${l.variantTitle || ''}, 250/case, full color, front only${attr(l, 'Approved by') ? ', approved by ' + attr(l, 'Approved by') : ''}`,
          quantity: qty, qty, unit_of_measure: 'CS', unit_price: Number(l.originalUnitPriceSet?.shopMoney?.amount || 0) })
      }
      const { error: le } = await admin.from('sales_order_lines').insert(rows)
      if (le) out.problems.push(`${po}: lines not copied (${le.message})`)

      // Files: approved proof + original artwork, per line.
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]
        const tag = lines.length > 1 ? ` line ${i + 1}` : ''
        const proof = attr(l, 'Approved proof'), art = attr(l, 'Artwork file')
        if (proof) await saveFile(admin, proof, soId, `${o.name.replace('#', '')} APPROVED PROOF${tag}.png`, by)
        if (art) { const ext = (art.split('?')[0].split('.').pop() || 'png').toLowerCase(); await saveFile(admin, art, soId, `${o.name.replace('#', '')} ARTWORK${tag}.${ext}`, by) }
      }

      await admin.from('comments').insert({ record_type: 'sales_order', record_id: soId, author_email: 'shopify-sync@beyondgreenbiotech.com', content: `Created automatically from Shopify order ${o.name}. The customer approved the proof as final on the website; print exactly as approved.` }).then(() => {}, () => {})
      for (const r of NOTIFY) await admin.from('notifications').insert({ recipient_email: r, sender_email: 'shopify-sync', message: `New online custom bag order ${o.name} from ${company}: approved design is on SO ${(so as any).order_number}`, page: 'Sales Orders', is_read: false, context_url: `/sales/orders?view=online&item=${soId}` }).then(() => {}, () => {})
      out.created.push(`${po} -> SO ${(so as any).order_number}`)
    } catch (e: any) { out.problems.push(`${po}: ${e?.message || e}`) }
  }
  console.log('[shopify-custom-bags]', JSON.stringify(out))
  return NextResponse.json(out)
}
