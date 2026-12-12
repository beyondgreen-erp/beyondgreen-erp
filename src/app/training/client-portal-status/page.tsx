'use client'
import { useEffect, useRef, useState } from 'react'
import { TRAINING } from '@/lib/training'

const MOD = TRAINING['client-portal-status']
type Row = { email: string; name: string; completed_at: string | null; attempts: number | null }

export default function TrainingPage() {
  const vid = useRef<HTMLVideoElement>(null)
  const furthest = useRef(0)
  const [ended, setEnded] = useState(false)
  const [answers, setAnswers] = useState<Record<string, number>>({})
  const [attempts, setAttempts] = useState(0)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)
  const [doneAt, setDoneAt] = useState<string | null>(null)
  const [team, setTeam] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState(false)

  const load = () => fetch(`/api/training/complete?module=${MOD.slug}`).then(r => r.json()).then(d => {
    setDoneAt(d.completed_at || null); setTeam(d.team || null)
  }).catch(() => {})
  useEffect(() => { load() }, [])

  // No skipping ahead: the questions open only after the whole video has played.
  const onTime = () => { const v = vid.current; if (v && v.currentTime > furthest.current) furthest.current = Math.min(v.currentTime, furthest.current + 2) }
  const onSeeking = () => { const v = vid.current; if (v && v.currentTime > furthest.current + 1) v.currentTime = furthest.current }

  const submit = async () => {
    if (MOD.questions.some(q => answers[q.id] === undefined)) { setMsg({ kind: 'bad', text: 'Please answer both questions.' }); return }
    const n = attempts + 1; setAttempts(n)
    const wrong = MOD.questions.filter(q => answers[q.id] !== q.answer)
    if (wrong.length) {
      setMsg({ kind: 'bad', text: `${wrong.length === 1 ? 'One answer is' : 'Both answers are'} not right yet. Please watch the video again and try once more.` })
      return
    }
    setBusy(true)
    const r = await fetch('/api/training/complete', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ module: MOD.slug, answers, attempts: n, watched_seconds: Math.round(furthest.current) }) })
    setBusy(false)
    if (r.ok) { setMsg({ kind: 'ok', text: 'Thank you! Your training is recorded.' }); load() }
    else { const d = await r.json().catch(() => ({})); setMsg({ kind: 'bad', text: d.error || 'Could not save. Please try again.' }) }
  }

  const green = '#2ba84a'
  const done = team ? team.filter(t => t.completed_at).length : 0
  return (
    <div style={{ maxWidth: 820, margin: '0 auto', padding: '24px 16px 60px' }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: green, letterSpacing: 1, textTransform: 'uppercase' }}>Team training · required</div>
      <h1 style={{ fontSize: 24, fontWeight: 800, margin: '6px 0 8px' }}>{MOD.title}</h1>
      <p style={{ color: '#4b5563', margin: '0 0 16px' }}>{MOD.summary} Please turn your volume up, watch the whole video, then answer the two questions below.</p>

      {doneAt && <div style={{ background: '#ecfdf3', border: `1px solid ${green}`, borderRadius: 8, padding: '10px 14px', marginBottom: 16 }}>
        You completed this training on {new Date(doneAt).toLocaleString()}. Thank you!</div>}

      <video ref={vid} src={MOD.video} controls playsInline preload="metadata"
        onTimeUpdate={onTime} onSeeking={onSeeking}
        onEnded={() => { furthest.current = vid.current?.duration || furthest.current; setEnded(true) }}
        style={{ width: '100%', borderRadius: 10, background: '#000' }} />
      <div style={{ fontSize: 12, color: '#6b7280', marginTop: 6 }}>Length {MOD.length}. The questions open when the video finishes.</div>

      <div style={{ marginTop: 22, opacity: ended || doneAt ? 1 : 0.45, pointerEvents: ended || doneAt ? 'auto' : 'none' }}>
        <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>Two quick questions</h2>
        {MOD.questions.map((q, i) => (
          <div key={q.id} style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 14, marginBottom: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>{i + 1}. {q.q}</div>
            {q.options.map((o, j) => (
              <label key={j} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', cursor: 'pointer' }}>
                <input type="radio" name={q.id} checked={answers[q.id] === j}
                  onChange={() => { setAnswers(a => ({ ...a, [q.id]: j })); setMsg(null) }} />
                {o}
              </label>
            ))}
          </div>
        ))}
        <button onClick={submit} disabled={busy}
          style={{ background: green, color: '#fff', border: 0, borderRadius: 8, padding: '10px 18px', fontWeight: 700, cursor: 'pointer' }}>
          {busy ? 'Saving…' : 'Submit answers'}</button>
        {msg && <div style={{ marginTop: 10, color: msg.kind === 'ok' ? green : '#b91c1c', fontWeight: 600 }}>{msg.text}</div>}
      </div>

      {team && <div style={{ marginTop: 36 }}>
        <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>Who has completed it (admins only)</h2>
        <div style={{ color: '#6b7280', fontSize: 13, marginBottom: 8 }}>{done} of {team.length} active team members</div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead><tr style={{ textAlign: 'left', borderBottom: '2px solid #e5e7eb' }}><th style={{ padding: 6 }}>Name</th><th style={{ padding: 6 }}>Status</th><th style={{ padding: 6 }}>Tries</th></tr></thead>
          <tbody>{team.map(t => (
            <tr key={t.email} style={{ borderBottom: '1px solid #f3f4f6' }}>
              <td style={{ padding: 6 }}>{t.name}<div style={{ fontSize: 11, color: '#9ca3af' }}>{t.email}</div></td>
              <td style={{ padding: 6, color: t.completed_at ? green : '#b45309', fontWeight: 600 }}>
                {t.completed_at ? `Done ${new Date(t.completed_at).toLocaleDateString()}` : 'Not yet'}</td>
              <td style={{ padding: 6 }}>{t.attempts ?? ''}</td>
            </tr>))}</tbody>
        </table>
      </div>}
    </div>
  )
}
