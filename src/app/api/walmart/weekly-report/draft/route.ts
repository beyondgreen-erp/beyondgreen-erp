import { NextRequest, NextResponse } from 'next/server'
import { requireUser, isResp } from '../_auth'
import { loadSettings } from '@/lib/walmartWeekly/data'
import { loadAssets, saveDraftViaGraph, ReportRow } from '@/lib/walmartWeekly/service'
import { getOutlookAccessTokenWithScope } from '@/lib/outlook'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Saves the generated email (charts inline, workbook attached) to the signed-in user's Outlook Drafts.
export async function POST(req: NextRequest) {
  const a = await requireUser(); if (isResp(a)) return a
  try {
    const { id, to, cc } = await req.json()
    const { data: row } = await a.admin.from('wm_weekly_reports').select('*').eq('id', id).maybeSingle()
    if (!row) return NextResponse.json({ error: 'Report not found.' }, { status: 404 })
    const token = await getOutlookAccessTokenWithScope(a.email, 'Mail.ReadWrite')
    if (!token) return NextResponse.json({ error: `Saving drafts needs the "read and write mail" permission on your Outlook connection (${a.email}). Please reconnect your mailbox under Settings once, then try again.` }, { status: 400 })
    const settings = await loadSettings(a.admin)
    const assets = await loadAssets(a.admin, row as ReportRow)
    const rec = { to: Array.isArray(to) && to.length ? to : settings.recipients.to, cc: Array.isArray(cc) ? cc : settings.recipients.cc }
    const d = await saveDraftViaGraph(token, row as ReportRow, settings, assets, rec)
    return NextResponse.json({ ok: true, draft: d, to: rec })
  } catch (e) {
    console.error('[walmart weekly] draft', e)
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
