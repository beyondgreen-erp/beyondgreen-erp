export const dynamic = 'force-dynamic'
/**
 * Monthly sustainability data request.
 * GET  — Vercel cron on the 1st of the month (also accepts a signed-in staff call).
 * POST — manual send from the Sustainability page: { preview?: boolean } (preview goes only to the caller).
 * Sends from erp@beyondgreenbiotech.com to Dhanush, cc Finance, Rudy and Veejay, listing the inputs still missing
 * for last month, with a link to the entry form. Every send is logged in sus_requests.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase'
import { createSupabaseAdminClient } from '@/lib/supabaseAdmin'
import { missingFor, fmt, type SusMonth } from '@/lib/sustainability'

const APP_URL = 'https://beyondgreen-erp.vercel.app'
const FROM = 'beyondGREEN ERP <erp@beyondgreenbiotech.com>'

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
const esc = (s: string) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))

async function run(opts: { preview: boolean; previewTo?: string; by?: string }) {
  const admin = createSupabaseAdminClient()
  const { data: settingsRows } = await admin.from('sus_settings').select('key,value')
  const settings: Record<string, any> = {}; for (const r of settingsRows || []) settings[r.key] = r.value
  const contacts = settings.contacts || {}
  const to = opts.preview ? [opts.previewTo!] : [String(contacts.to || 'dhanush.k@beyondgreenbiotech.com')]
  const cc: string[] = opts.preview ? [] : (contacts.cc || [])

  const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1)
  const forMonth = d.toISOString().slice(0, 10)
  const { data: rows } = await admin.from('sus_months').select('*').gte('month', new Date(d.getUTCFullYear(), d.getUTCMonth() - 3, 1).toISOString().slice(0, 10)).order('month')
  const months = (rows || []) as SusMonth[]
  const last = months.find(m => m.month === forMonth)
  const missing = missingFor(last)
  const older = months.filter(m => m.month < forMonth && missingFor(m).length).map(m => fmt.month(m.month))
  const monthName = new Date(forMonth + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const link = `${APP_URL}/compliance/sustainability`

  const items = missing.length ? missing : ['Everything for the month is already entered. Please double check the numbers on the page and reply if anything changed.']
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F5F6FA;font-family:Arial,Helvetica,sans-serif;color:#1A1D2E">
<div style="max-width:620px;margin:32px auto;background:#fff;border:1px solid #E4E6EE;border-radius:14px;overflow:hidden">
  <div style="background:linear-gradient(135deg,#0B3D2E,#00753A);padding:22px 28px;color:#fff">
    <p style="margin:0;font-size:12px;letter-spacing:1px;text-transform:uppercase;opacity:.8">beyondGREEN ERP · Sustainability portal</p>
    <p style="margin:6px 0 0;font-size:19px;font-weight:700">Sustainability data for ${esc(monthName)}</p>
  </div>
  <div style="padding:24px 28px;font-size:14px;line-height:1.55">
    <p style="margin:0 0 12px">Hi Dhanush,</p>
    <p style="margin:0 0 12px">This is the monthly request for the Walmart Sustainability Hub numbers. Could you please enter the figures for <b>${esc(monthName)}</b> on the Sustainability page in the ERP by the 10th? The charts, the Walmart period totals and the year over year comparison update as soon as you save.</p>
    <p style="margin:0 0 6px;font-weight:700">Still needed for ${esc(monthName)}:</p>
    <ul style="margin:0 0 14px;padding-left:20px">${items.map(i => `<li style="margin:3px 0">${esc(i)}</li>`).join('')}</ul>
    ${older.length ? `<p style="margin:0 0 14px;color:#B45309"><b>Earlier months with gaps:</b> ${esc(older.join(', '))}</p>` : ''}
    <p style="margin:0 0 18px"><a href="${link}" style="display:inline-block;background:#00753A;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:9px">Open the Sustainability page</a></p>
    <p style="margin:0 0 12px;font-size:13px;color:#555">On the page, press <b>Enter monthly data</b>, pick the month, fill in what you have and press Save. Blank fields are treated as not yet known, not as zero. If a utility bill has not arrived yet, leave that field blank and it will be on next month's list.</p>
    <p style="margin:0;font-size:13px;color:#555">Finance, Rudy and Veejay are copied so everyone can see what is outstanding.</p>
    <p style="margin:18px 0 0">Thank you,<br>beyondGREEN ERP</p>
  </div>
  <div style="padding:12px 28px;background:#F5F6FA;font-size:11px;color:#888">Sent automatically on the 1st of each month from the beyondGREEN ERP. Reply to this email to reach Rudy.</div>
</div></body></html>`

  const subject = `${opts.preview ? '[Preview] ' : ''}Sustainability data needed for ${monthName} (Walmart reporting)`
  const key = process.env.RESEND_API_KEY
  if (!key) return { ok: false, error: 'RESEND_API_KEY is not set' }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to, cc: cc.length ? cc : undefined, reply_to: 'rudyp@beyondgreenbiotech.com', subject, html }),
  })
  const j: any = await r.json().catch(() => ({}))
  const ok = r.ok && !j.error
  await admin.from('sus_requests').insert({ for_month: forMonth, to_email: to.join(', '), cc_emails: cc, subject, status: ok ? 'sent' : 'failed', resend_id: j.id || null, note: opts.preview ? `preview by ${opts.by || ''}` : (opts.by ? `manual by ${opts.by}` : 'scheduled') + (ok ? '' : `: ${j.error?.message || j.message || r.status}`) })
  return ok ? { ok: true, to: to.join(', '), cc, forMonth, missing } : { ok: false, error: j.error?.message || j.message || `Resend ${r.status}` }
}

export async function GET(req: NextRequest) {
  const staff = await staffEmail()
  if (!staff && !isCron(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const out = await run({ preview: false, by: staff || undefined })
  return NextResponse.json(out, { status: out.ok ? 200 : 500 })
}
export async function POST(req: NextRequest) {
  const staff = await staffEmail()
  if (!staff) return NextResponse.json({ error: 'Sign in to send' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const out = await run({ preview: !!body.preview, previewTo: staff, by: staff })
  return NextResponse.json(out, { status: out.ok ? 200 : 500 })
}
