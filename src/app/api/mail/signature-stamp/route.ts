/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * GET /api/mail/signature-stamp  (Vercel cron, every minute, see vercel.json)
 * Works through mail_signature_jobs: each row names a mailbox and an unsent Outlook draft that needs the
 * mailbox's designed signature, or (kind 'attach') a file from ERP storage to attach (see src/lib/mailSignature.ts). It only touches drafts already queued in that
 * table and never sends mail, so calling it by hand just runs the queue sooner.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { stampDraft, attachToDraft } from '@/lib/mailSignature'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const STALE_CLAIM_MIN = 5
const MAX_TRIES = 5

export async function GET() {
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  const stale = new Date(Date.now() - STALE_CLAIM_MIN * 60000).toISOString()
  const { data: jobs, error } = await admin
    .from('mail_signature_jobs')
    .select('*')
    .or(`status.eq.pending,and(status.eq.working,claimed_at.lt.${stale})`)
    .order('created_at', { ascending: true })
    .limit(20)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const out: any[] = []
  for (const j of jobs || []) {
    // Claim the row so two runs never stamp the same draft at once.
    const { data: claimed } = await admin
      .from('mail_signature_jobs')
      .update({ status: 'working', claimed_at: new Date().toISOString(), tries: (j.tries || 0) + 1 })
      .eq('id', j.id)
      .eq('status', j.status)
      .select('id')
    if (!claimed?.length) continue
    try {
      const r = j.kind === 'attach'
        ? await attachToDraft(admin, String(j.mailbox), String(j.draft_id), String(j.attach_storage_path || ''), String(j.attach_file_name || ''), String(j.attach_content_type || ''))
        : await stampDraft(admin, String(j.mailbox), String(j.draft_id))
      await admin.from('mail_signature_jobs').update({ status: 'done', result: r.how, error: null, done_at: new Date().toISOString() }).eq('id', j.id)
      out.push({ id: j.id, status: 'done', how: r.how })
    } catch (e) {
      const msg = String((e as Error)?.message || e).slice(0, 400)
      const giveUp = (j.tries || 0) + 1 >= MAX_TRIES || /not an unsent draft|No signature|Reconnect|No file was named|over 3 MB/i.test(msg)
      await admin.from('mail_signature_jobs').update({ status: giveUp ? 'failed' : 'pending', error: msg }).eq('id', j.id)
      out.push({ id: j.id, status: giveUp ? 'failed' : 'retry', error: msg })
    }
  }
  // Details stay in the table; the public answer is only counts.
  return NextResponse.json({ ok: true, processed: out.length, done: out.filter((o) => o.status === 'done').length, failed: out.filter((o) => o.status !== 'done').length })
}
