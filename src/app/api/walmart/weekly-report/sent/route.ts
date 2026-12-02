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
  const top = Math.min(50, Math.max(1, Number(sp.get('top') || 10)))
  const full = sp.get('full') === '1'
  const headers = { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"', ConsistencyLevel: 'eventual' }
  const get = async (folder: string) => {
    const url = `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages?$search=${encodeURIComponent(`"subject:${q}"`)}&$top=${top}&${SELECT}${full ? ',body' : ''}`
    const r = await fetch(url, { headers })
    if (!r.ok) return { error: `${folder}: ${r.status} ${await r.text().catch(() => '')}`.slice(0, 300), items: [] as any[] }
    const j = await r.json()
    return { items: (j.value || []) as any[] }
  }
  const [sent, inbox] = await Promise.all([get('sentitems'), get('inbox')])
  const shape = (m: any, box: string) => ({
    box, id: m.id, subject: m.subject, from: m.from?.emailAddress?.address || null,
    to: (m.toRecipients || []).map((r: any) => r.emailAddress?.address), cc: (m.ccRecipients || []).map((r: any) => r.emailAddress?.address),
    sent: m.sentDateTime, hasAttachments: !!m.hasAttachments, webLink: m.webLink,
    preview: m.bodyPreview, body: full ? (m.body?.content || null) : undefined,
  })
  const items = [...sent.items.map(m => shape(m, 'sent')), ...inbox.items.map(m => shape(m, 'inbox'))]
    .sort((a, b) => String(b.sent).localeCompare(String(a.sent)))
  return NextResponse.json({ q, errors: [sent.error, inbox.error].filter(Boolean), items })
}
