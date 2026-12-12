import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase'
import { createSupabaseAdminClient } from '@/lib/supabaseAdmin'
import { TRAINING } from '@/lib/training'

async function currentUser() {
  const s = await createSupabaseServerClient()
  const { data } = await s.auth.getUser()
  return data.user?.email?.toLowerCase() || null
}

// GET ?module=slug : my own completion, plus the team list when I am an admin.
export async function GET(req: NextRequest) {
  const email = await currentUser()
  if (!email) return NextResponse.json({ error: 'Please sign in.' }, { status: 401 })
  const slug = req.nextUrl.searchParams.get('module') || ''
  if (!TRAINING[slug]) return NextResponse.json({ error: 'Unknown training.' }, { status: 404 })
  const admin = createSupabaseAdminClient()
  const { data: mine } = await admin.from('training_completions')
    .select('completed_at').eq('module', slug).eq('user_email', email).maybeSingle()
  const { data: prof } = await admin.from('user_profiles').select('is_admin').ilike('email', email).maybeSingle()
  let team: { email: string; name: string; completed_at: string | null; attempts: number | null }[] | null = null
  if (prof?.is_admin) {
    const [{ data: people }, { data: done }] = await Promise.all([
      admin.from('user_profiles').select('email, full_name').eq('is_active', true),
      admin.from('training_completions').select('user_email, completed_at, attempts').eq('module', slug),
    ])
    const byEmail = new Map((done || []).map(d => [String(d.user_email).toLowerCase(), d]))
    team = (people || []).filter(p => p.email).map(p => {
      const d = byEmail.get(String(p.email).toLowerCase())
      return { email: p.email, name: p.full_name || p.email, completed_at: d?.completed_at || null, attempts: d?.attempts ?? null }
    }).sort((a, b) => (a.completed_at ? 1 : 0) - (b.completed_at ? 1 : 0) || a.name.localeCompare(b.name))
  }
  return NextResponse.json({ completed_at: mine?.completed_at || null, team })
}

// POST { module, answers, attempts, watched_seconds } : records a passed check for the signed-in user.
export async function POST(req: NextRequest) {
  const email = await currentUser()
  if (!email) return NextResponse.json({ error: 'Please sign in.' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const mod = TRAINING[body.module]
  if (!mod) return NextResponse.json({ error: 'Unknown training.' }, { status: 404 })
  const answers = (body.answers || {}) as Record<string, number>
  const allRight = mod.questions.every(q => Number(answers[q.id]) === q.answer)
  if (!allRight) return NextResponse.json({ error: 'Not all answers are correct.' }, { status: 400 })
  const admin = createSupabaseAdminClient()
  const { data: prof } = await admin.from('user_profiles').select('full_name').ilike('email', email).maybeSingle()
  const { error } = await admin.from('training_completions').upsert({
    module: mod.slug,
    user_email: email,
    user_name: prof?.full_name || null,
    answers,
    attempts: Math.max(1, Number(body.attempts) || 1),
    watched_seconds: Number(body.watched_seconds) || null,
    completed_at: new Date().toISOString(),
  }, { onConflict: 'module,user_email' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
