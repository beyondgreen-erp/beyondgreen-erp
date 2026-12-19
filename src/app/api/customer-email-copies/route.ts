/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Settings for the internal copy of customer emails (see src/lib/teamCopy.ts).
 * POST (signed-in staff):
 *   { action: 'settings' }                         -> settings, isAdmin, recent log
 *   { action: 'save', enabled?, team_emails? }     -> admins only
 */
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabaseAdmin'
import { staffEmail } from '@/lib/portalServer'
import { loadTeamCopySettings, clearTeamCopyCache, emailsFrom, isInternal } from '@/lib/teamCopy'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const staff = await staffEmail(req)
  if (!staff) return NextResponse.json({ error: 'Please sign in to the ERP.' }, { status: 401 })
  const admin = createSupabaseAdminClient()
  const body = await req.json().catch(() => ({})) as any
  const { data: isAdmin } = await admin.rpc('erp_is_admin', { p_email: staff })

  if (body.action === 'settings') {
    const settings = await loadTeamCopySettings(true)
    const { data: log } = await admin.from('customer_email_copy_log').select('id, created_at, source, customer_to, subject, ok, error').order('created_at', { ascending: false }).limit(50)
    return NextResponse.json({ settings, isAdmin: !!isAdmin, me: staff, log: log || [] })
  }

  if (body.action === 'save') {
    if (!isAdmin) return NextResponse.json({ error: 'Only an ERP admin can change these settings.' }, { status: 403 })
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: staff }
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
    if (body.team_emails != null) {
      const list = emailsFrom(body.team_emails)
      if (!list.length) return NextResponse.json({ error: 'Add at least one team address.' }, { status: 400 })
      const outside = list.filter(e => !isInternal(e))
      if (outside.length) return NextResponse.json({ error: `Team copies can only go to company addresses. Remove: ${outside.join(', ')}` }, { status: 400 })
      patch.team_emails = list
    }
    const { error } = await admin.from('customer_email_copy_settings').upsert({ id: 1, ...patch })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    clearTeamCopyCache()
    return NextResponse.json({ ok: true, settings: await loadTeamCopySettings(true) })
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
}
