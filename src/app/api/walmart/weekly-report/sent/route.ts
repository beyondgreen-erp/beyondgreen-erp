/* eslint-disable @typescript-eslint/no-explicit-any */
// GET /api/walmart/weekly-report/sent?q=bG Weekly Update&top=10&full=1
// Lists the signed-in user's own sent "bG Weekly Update" emails (and any in the inbox from the
// team) via their connected Outlook, so the tab can show when the last update actually went out.
import { NextRequest, NextResponse } from 'next/server'
import { getOutlookAccessToken } from '@/lib/outlook'
import { isResp, requireUser } from '../_auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SELECT = '$select=id,subject,from,toRecipients,ccRecipients,sentDateTime,receivedDateTime,hasAttachments,webLink,bodyPreview'

export async function GET(req: NextRequest) {
  const u = await requireUser(); if (isResp(u)) return u
  const token = await getOutlookAccessToken(u.email)
  if (!token) return NextResponse.json({ error: 'Outlook is not connected for ' + u.email }, { status: 400 })
  const sp = req.nextUrl.searchParams
  const q = (sp.get('q') || 'bG Weekly Update').replace(/"/g, '')
  // raw=1: q is passed to Graph as-is (KQL, e.g. "from:cora@ivcsr.com AND received>=2026-12-09") instead of a subject match.
  const raw = sp.get('raw') === '1'
  const top = Math.min(50, Math.max(1, Number(sp.get('top') || 10)))
  const full = sp.get('full') === '1'
  const headers = { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"', ConsistencyLevel: 'eventual' }
  const get = async (folder: string) => {
    const url = `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages?$search=${encodeURIComponent(raw ? `"${q}"` : `"subject:${q}"`)}&$top=${top}&${SELECT}${full ? ',body' : ''}`
    const r = await fetch(url, { headers })
    if (!r.ok) return { error: `${folder}: ${r.status} ${await r.text().catch(() => '')}`.slice(0, 300), items: [] as any[] }
    const j = await r.json()
    return { items: (j.value || []) as any[] }
  }
  const brief = sp.get('brief') === '1'
  const since = sp.get('since') || ''
  const maxChars = Math.min(20000, Math.max(200, Number(sp.get('max') || 2500)))
  // Own text of a message: everything before the first quoted header or separator, minus the signature block.
  const own = (s: string) => {
    let b = (s || '').replace(/\r/g, '')
    const cut = b.search(/\n(From|Sent|Date|On) [^\n]*\n|\n_{8,}|\n-{5,} ?Original Message/)
    if (cut > 0) b = b.slice(0, cut)
    b = b.replace(/\[beyondGREEN\][\s\S]*$/, '').replace(/beyondGREEN biotech \| beyondGREEN Professional[\s\S]*$/, '')
    return b.replace(/\n{2,}/g, '\n').trim()
  }
  const [sent, inbox] = await Promise.all([get('sentitems'), get('inbox')])
  const shape = (m: any, box: string) => ({
    box, id: m.id, subject: m.subject, from: m.from?.emailAddress?.address || null,
    to: (m.toRecipients || []).map((r: any) => r.emailAddress?.address), cc: (m.ccRecipients || []).map((r: any) => r.emailAddress?.address),
    sent: m.sentDateTime, hasAttachments: !!m.hasAttachments, webLink: brief ? undefined : m.webLink,
    preview: brief ? undefined : m.bodyPreview,
    body: full ? (brief ? own(m.body?.content || '').slice(0, maxChars) : (m.body?.content || null)) : undefined,
  })
  const items = [...sent.items.map(m => shape(m, 'sent')), ...inbox.items.map(m => shape(m, 'inbox'))]
    .filter(m => !since || String(m.sent) >= since)
    .sort((a, b) => String(b.sent).localeCompare(String(a.sent)))
  return NextResponse.json({ q, errors: [sent.error, inbox.error].filter(Boolean), items })
}
