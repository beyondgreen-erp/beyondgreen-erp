/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Shipment notice emails for sales orders.
 *
 * GET  (Vercel cron, every 5 minutes): works through order_ship_notices. Only queued rows are ever
 *      handled, so calling it by hand just runs the queue sooner. With the switch off, due rows are
 *      closed as skipped and nothing is emailed.
 * POST (signed-in staff):
 *      { action: 'settings' }                          -> settings, opted-out customers, recent log
 *      { action: 'save', mode?, team_emails?, include_retailers?, delay_minutes? }   (admins only)
 *      { action: 'opt-out', customer_id, value }      -> leave a customer in or out   (admins only)
 *      { action: 'preview', order }                    -> HTML of the customer email for an order
 *      { action: 'test', order, to? }                  -> sends that email to a staff address only
 */
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabaseAdmin'
import { staffEmail, STAFF_DOMAINS } from '@/lib/portalServer'
import { loadSettings, buildNotice, resendSend, customerHtml, teamHtml, testHtml, emailsFrom } from '@/lib/shipNotice'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const STALE_CLAIM_MIN = 5
const MAX_TRIES = 5
const MAX_AGE_DAYS = 3

export async function GET() {
  const admin = createSupabaseAdminClient()
  const settings = await loadSettings(admin)
  const now = new Date()
  const stale = new Date(now.getTime() - STALE_CLAIM_MIN * 60000).toISOString()
  const { data: rows, error } = await admin.from('order_ship_notices').select('*')
    .or(`and(status.eq.pending,process_after.lte.${now.toISOString()}),and(status.eq.working,claimed_at.lt.${stale})`)
    .order('created_at', { ascending: true }).limit(25)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const out: any[] = []
  for (const r of (rows || []) as any[]) {
    const { data: claimed } = await admin.from('order_ship_notices')
      .update({ status: 'working', claimed_at: new Date().toISOString(), tries: (r.tries || 0) + 1 })
      .eq('id', r.id).eq('status', r.status).select('id')
    if (!claimed?.length) continue
    const close = (patch: Record<string, unknown>) => admin.from('order_ship_notices').update(patch).eq('id', r.id)

    if (settings.mode !== 'live') { await close({ status: 'skipped', skip_reason: 'Shipment emails were switched off' }); out.push({ id: r.id, skipped: 'off' }); continue }
    if (Date.now() - new Date(r.created_at).getTime() > MAX_AGE_DAYS * 86400000) { await close({ status: 'skipped', skip_reason: `Queued more than ${MAX_AGE_DAYS} days ago` }); continue }
    if (settings.live_since && new Date(r.created_at) < new Date(settings.live_since)) { await close({ status: 'skipped', skip_reason: 'Shipped before shipment emails went live' }); continue }

    try {
      const n = await buildNotice(admin, settings, r)
      if ('skip' in n && n.skip) { await close({ status: 'skipped', skip_reason: n.skip }); out.push({ id: r.id, skipped: n.skip }); continue }
      const built = n as Exclude<typeof n, { skip: string }>
      let customerSent = false
      if (built.customerTo.length) {
        const res = await resendSend({ to: built.customerTo, subject: built.subject, html: customerHtml(built) })
        if (!res.ok) throw new Error('Customer email failed: ' + res.error)
        customerSent = true
      }
      const team = emailsFrom(settings.team_emails.join(','))
      if (team.length) await resendSend({ to: team, subject: `[Internal copy] ${built.subject}`, html: teamHtml(built), replyTo: team[0] })
      await close({ status: 'sent', sent_at: new Date().toISOString(), shipment_id: built.shipment?.id || r.shipment_id || null, customer_to: built.customerTo, team_to: team, subject: built.subject, error: null })
      // Log what we told the customer on their customer record.
      if (built.order.customer_id) {
        await admin.from('customer_conversations').insert({
          customer_id: built.order.customer_id, logged_by: 'ERP (automatic)', conversation_type: 'Email',
          subject: `Shipment email: ${built.orderRef}`.slice(0, 200),
          content: customerSent
            ? `Shipment notice for order #${built.order.order_number} emailed to ${built.customerTo.join(', ')}${built.partial ? ' (partial shipment)' : ''}. The team got a separate internal copy.`
            : `Order #${built.order.order_number} shipped, but no customer email was on file, so only the team copy went out.`,
          contact_name: built.customerTo[0] || null,
        }).then(() => {}, () => {})
      }
      out.push({ id: r.id, sent: built.customerTo, team: team.length })
    } catch (e) {
      const msg = String((e as Error)?.message || e).slice(0, 400)
      const giveUp = (r.tries || 0) + 1 >= MAX_TRIES
      await close({ status: giveUp ? 'failed' : 'pending', error: msg, process_after: new Date(Date.now() + 5 * 60000).toISOString() })
      out.push({ id: r.id, error: msg })
    }
  }
  return NextResponse.json({ ok: true, mode: settings.mode, processed: out.length, results: out })
}

async function findOrder(admin: ReturnType<typeof createSupabaseAdminClient>, ref: string): Promise<string | null> {
  const v = String(ref || '').trim().replace(/^#/, '')
  if (!v) return null
  if (/^[0-9a-f-]{36}$/i.test(v)) return v
  const { data } = await admin.from('sales_orders').select('id').eq('order_number', v).limit(1)
  return ((data || []) as any[])[0]?.id || null
}

export async function POST(req: NextRequest) {
  const staff = await staffEmail(req)
  if (!staff) return NextResponse.json({ error: 'Please sign in to the ERP.' }, { status: 401 })
  const admin = createSupabaseAdminClient()
  const body = await req.json().catch(() => ({})) as any
  const action = String(body.action || '')
  const { data: isAdmin } = await admin.rpc('erp_is_admin', { p_email: staff })

  if (action === 'settings') {
    const settings = await loadSettings(admin)
    const { data: optedOut } = await admin.from('customers').select('id, company_name, email').eq('ship_notice_opt_out', true).order('company_name')
    const { data: log } = await admin.from('order_ship_notices')
      .select('id, sales_order_id, status, created_at, sent_at, customer_to, skip_reason, error, subject, sales_orders(order_number, po_number, customers(company_name))')
      .order('created_at', { ascending: false }).limit(50)
    return NextResponse.json({ settings, isAdmin: !!isAdmin, me: staff, optedOut: optedOut || [], log: log || [] })
  }

  if (action === 'save') {
    if (!isAdmin) return NextResponse.json({ error: 'Only an ERP admin can change these settings.' }, { status: 403 })
    const cur = await loadSettings(admin)
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: staff }
    if (body.mode === 'live' || body.mode === 'off') {
      patch.mode = body.mode
      if (body.mode === 'live' && cur.mode !== 'live') patch.live_since = new Date().toISOString()
    }
    if (Array.isArray(body.team_emails) || typeof body.team_emails === 'string') {
      const list = emailsFrom(Array.isArray(body.team_emails) ? body.team_emails.join(',') : body.team_emails)
      patch.team_emails = list
    }
    if (typeof body.include_retailers === 'boolean') patch.include_retailers = body.include_retailers
    if (body.delay_minutes != null) patch.delay_minutes = Math.max(1, Math.min(240, Number(body.delay_minutes) || 10))
    const { error } = await admin.from('ship_notice_settings').update(patch).eq('id', 1)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, settings: await loadSettings(admin) })
  }

  if (action === 'opt-out') {
    if (!isAdmin) return NextResponse.json({ error: 'Only an ERP admin can change these settings.' }, { status: 403 })
    const id = String(body.customer_id || '')
    if (!id) return NextResponse.json({ error: 'Pick a customer.' }, { status: 400 })
    const { error } = await admin.from('customers').update({ ship_notice_opt_out: !!body.value }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'preview' || action === 'test') {
    const soId = await findOrder(admin, body.order)
    if (!soId) return NextResponse.json({ error: 'Order not found.' }, { status: 404 })
    const settings = await loadSettings(admin)
    const n = await buildNotice(admin, { ...settings, include_retailers: true }, { sales_order_id: soId, shipment_id: null }, { test: true })
    if ('skip' in n && n.skip) return NextResponse.json({ error: n.skip }, { status: 400 })
    const built = n as Exclude<typeof n, { skip: string }>
    if (action === 'preview') return NextResponse.json({ ok: true, subject: built.subject, customerTo: built.customerTo, html: customerHtml(built), teamHtml: teamHtml(built) })
    // Test sends only ever go to a staff address, never to the customer.
    const to = emailsFrom(body.to || staff).filter(e => STAFF_DOMAINS.includes(e.split('@')[1] || ''))
    if (!to.length) return NextResponse.json({ error: 'Test emails can only go to a beyondGREEN address.' }, { status: 400 })
    const res = await resendSend({ to, subject: `[TEST] ${built.subject}`, html: testHtml(built), replyTo: staff })
    if (!res.ok) return NextResponse.json({ error: 'Could not send: ' + res.error }, { status: 502 })
    return NextResponse.json({ ok: true, sentTo: to, subject: `[TEST] ${built.subject}`, customerTo: built.customerTo })
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
