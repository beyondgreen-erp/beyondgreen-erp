/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * GET /api/dr-notify/facility  (Vercel cron, every 5 minutes, see vercel.json)
 * Emails the people in dr_settings.facility_notify_to when anything on a credit line they can see changes
 * (Finance > Data Room > Credit lines: the line's terms, or any advance, repayment or fee payment added,
 * edited or removed). Changes are recorded by a database trigger into dr_facility_changes.
 *
 * Batching: a burst of edits goes out as one email, sent once nothing has changed for QUIET_MIN minutes
 * (or MAX_WAIT_MIN after the first change, whichever comes first).
 * Settings (dr_settings): facility_notify_mode = live | log | off; facility_notify_test_to = an address that
 * gets every alert instead of the real recipients (testing). Amounts are not put in the email; the numbers
 * stay behind the data room sign-in.
 */
import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { db, esc, emailShell, sendMail, logEvent, DR_URL } from '@/lib/dataroom'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const QUIET_MIN = 5
const MAX_WAIT_MIN = 30
const STALE_CLAIM_MIN = 10
const KIND: Record<string, string> = { advance: 'Advance', repayment: 'Repayment', fee_payment: 'Fee payment' }

function isCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET
  if (secret) return (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') === secret || req.headers.get('x-cron-secret') === secret
  return (req.headers.get('user-agent') || '').toLowerCase().includes('vercel-cron')
}

const clean = (v: any) => String(v ?? '').replace(/"/g, '').trim()
const fmtDay = (d?: string | null) => d ? new Date(d.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''
const fmtWhen = (t: string) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' }) + ' PT'

function describe(c: any): string {
  const fields = (c.fields || []).length ? ` (${(c.fields as string[]).join(', ')})` : ''
  if (c.target === 'facility') {
    if (c.action === 'added') return 'Credit line set up'
    if (c.action === 'removed') return 'Credit line closed'
    return `Credit line terms updated${fields}`
  }
  const what = `${KIND[c.kind] || 'Entry'}${c.entry_date ? ' dated ' + fmtDay(c.entry_date) : ''}`
  if (c.action === 'added') return `${what} added`
  if (c.action === 'removed') return `${what} removed`
  return `${what} updated${fields}`
}

function alertEmail(firstName: string, facilityName: string, rows: { text: string; by: string; when: string }[]) {
  const items = rows.map(r => `<tr><td style="padding:9px 0;border-bottom:1px solid #EEF0F2;font-size:14px;color:#1F2937"><b>${esc(r.text)}</b><br><span style="font-size:12px;color:#6B7280">${esc(r.by)} &middot; ${esc(r.when)}</span></td></tr>`).join('')
  const inner = `<p style="margin:0 0 12px;font-size:14px;line-height:1.55">Hi ${esc(firstName)},</p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.55">The <b>${esc(facilityName)}</b> was just updated in the beyondGREEN data room:</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px">${items}</table>
<p style="margin:0 0 18px"><a href="${DR_URL}" style="display:inline-block;background:#2ABF06;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:11px 20px;border-radius:6px">Open the data room</a></p>
<p style="margin:0 0 6px;font-size:12.5px;line-height:1.5;color:#6B7280">Sign in with your emailed code to see the updated balance and ledger.</p>`
  return emailShell('Credit line update', inner)
}

export async function GET(req: NextRequest) {
  if (!isCron(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const now = Date.now()

  // Free batches left claimed by a run that never finished.
  await db().from('dr_facility_changes').update({ claim: null, claimed_at: null }).is('notified_at', null).lt('claimed_at', new Date(now - STALE_CLAIM_MIN * 60000).toISOString())

  const { data: pending } = await db().from('dr_facility_changes').select('id,changed_at').is('notified_at', null).is('claim', null).order('changed_at')
  const p = (pending || []) as any[]
  if (!p.length) return NextResponse.json({ ok: true, pending: 0 })
  const oldest = new Date(p[0].changed_at).getTime(), newest = new Date(p[p.length - 1].changed_at).getTime()
  if (now - newest < QUIET_MIN * 60000 && now - oldest < MAX_WAIT_MIN * 60000) return NextResponse.json({ ok: true, pending: p.length, waiting: true })

  const claim = randomUUID()
  const { data: mine } = await db().from('dr_facility_changes').update({ claim, claimed_at: new Date().toISOString() })
    .in('id', p.map(x => x.id)).is('claim', null).is('notified_at', null).select('*')
  const changes = ((mine || []) as any[]).sort((a, b) => a.changed_at.localeCompare(b.changed_at))
  if (!changes.length) return NextResponse.json({ ok: true, pending: 0 })

  const { data: st } = await db().from('dr_settings').select('key,value').in('key', ['facility_notify_to', 'facility_notify_mode', 'facility_notify_test_to'])
  const m: Record<string, any> = {}
  for (const r of (st || []) as any[]) m[r.key] = r.value
  const mode = clean(m.facility_notify_mode || 'off').toLowerCase()
  const testTo = clean(m.facility_notify_test_to)
  const to = (Array.isArray(m.facility_notify_to) ? m.facility_notify_to : []).map((x: any) => clean(x).toLowerCase()).filter(Boolean)

  const done = async (ids: string[], note: string, sentTo: string[] | null = null) => {
    if (ids.length) await db().from('dr_facility_changes').update({ notified_at: new Date().toISOString(), notify_note: note, notified_to: sentTo }).in('id', ids).eq('claim', claim)
  }

  if (mode !== 'live' && mode !== 'log') { await done(changes.map(c => c.id), 'alerts off'); return NextResponse.json({ ok: true, mode, skipped: changes.length }) }

  // Recipients must be active data room viewers; each hears only about the credit lines they can open.
  const { data: vw } = to.length ? await db().from('dr_viewers').select('id,email,name,is_active,expires_at,facility_ids').in('email', to) : { data: [] }
  const viewers = ((vw || []) as any[]).filter(v => v.is_active && (!v.expires_at || new Date(v.expires_at).getTime() > now))

  const actors = Array.from(new Set(changes.map(c => (c.changed_by || '').toLowerCase()).filter(Boolean)))
  const { data: emp } = actors.length ? await db().from('employees').select('email,name').in('email', actors) : { data: [] }
  const nameOf: Record<string, string> = {}
  for (const e of (emp || []) as any[]) if (e.email && e.name) nameOf[String(e.email).toLowerCase()] = e.name
  const byLabel = (c: any) => { const e = (c.changed_by || '').toLowerCase(); return e ? (nameOf[e] || e) : 'beyondGREEN team' }

  const sentFor: Record<string, string[]> = {}
  const results: any[] = []
  for (const v of viewers) {
    const ids = new Set<string>((v.facility_ids || []) as string[])
    const theirs = changes.filter(c => ids.has(c.facility_id))
    const byFac: Record<string, any[]> = {}
    for (const c of theirs) (byFac[c.facility_id] ||= []).push(c)
    for (const [fid, list] of Object.entries(byFac)) {
      const { data: f } = await db().from('dr_facilities').select('name').eq('id', fid).maybeSingle()
      const facName = (f as any)?.name || list[list.length - 1].facility_name || 'credit line'
      const first = String(v.name || '').trim().split(/\s+/)[0] || 'there'
      const html = alertEmail(first, facName, list.map(c => ({ text: describe(c), by: byLabel(c), when: fmtWhen(c.changed_at) })))
      const subject = (testTo ? '[TEST for ' + v.email + '] ' : '') + `Credit Line Update: ${facName}`
      const target = testTo ? [testTo] : [v.email]
      let ok = true
      if (mode === 'live') ok = await sendMail(target, subject, html)
      await logEvent({ viewer_id: v.id, email: v.email, event: mode === 'live' ? (ok ? 'facility_alert_sent' : 'facility_alert_failed') : 'facility_alert_logged', actor: 'system', details: { to: target, subject, changes: list.length, facility_id: fid, ...(mode === 'log' ? { html } : {}) } })
      results.push({ to: target, subject, changes: list.length, ok, mode })
      if (ok) for (const c of list) (sentFor[c.id] ||= []).push(target.join(','))
    }
  }

  const failedIds = new Set(results.filter(r => !r.ok).length ? changes.filter(c => !sentFor[c.id] && viewers.some(v => (v.facility_ids || []).includes(c.facility_id))).map(c => c.id) : [])
  for (const c of changes) {
    if (failedIds.has(c.id)) continue
    await done([c.id], sentFor[c.id] ? (mode === 'live' ? 'sent' : 'logged') : 'no recipient for this credit line', sentFor[c.id] || null)
  }
  // A failed send is released so the next run tries again.
  if (failedIds.size) await db().from('dr_facility_changes').update({ claim: null, claimed_at: null }).in('id', Array.from(failedIds)).eq('claim', claim)
  return NextResponse.json({ ok: true, mode, changes: changes.length, emails: results })
}
