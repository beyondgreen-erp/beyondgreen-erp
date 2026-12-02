'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
// Reply to a client from the link in the "New message from <client>" email.
// Shows only the client conversation (never internal ERP comments). A reply is emailed
// to the client and appears in their portal as "beyondGREEN".
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { createSupabaseBrowserClient } from '@/lib/supabase'

const GREEN = '#037f4c'
const when = (d: string) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

interface Row { id: string; direction: 'in' | 'out'; author_email: string | null; author_name: string | null; content: string; record_label: string | null; created_at: string; is_read: boolean }

export default function ReplyToClient({ params }: { params: { clientId: string } }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [client, setClient] = useState<any>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(true)
  const end = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const [{ data: c }, { data: r }] = await Promise.all([
      sb.from('portal_clients').select('id, name, company_name, email, is_active, notify_emails').eq('id', params.clientId).maybeSingle(),
      sb.from('portal_conversation').select('id, direction, author_email, author_name, content, record_label, created_at, is_read').eq('portal_client_id', params.clientId).order('created_at', { ascending: true }).limit(500),
    ])
    setClient(c); setRows((r as Row[]) || []); setLoading(false)
    setTimeout(() => end.current?.scrollIntoView({ block: 'end' }), 50)
  }, [sb, params.clientId])
  useEffect(() => { load() }, [load])

  const lastIn = [...rows].reverse().find(r => r.direction === 'in')

  async function send() {
    if (!text.trim()) return
    setSending(true); setNote('')
    try {
      const res = await fetch('/api/portal/staff-reply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: params.clientId, content: text.trim(), replyTo: lastIn?.id || null }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setNote(d.error || 'Could not send the reply.'); return }
      setText(''); setNote(d.sent ? 'Reply sent. The client was emailed and can see it in their portal.' : 'Reply saved to their portal. No email was sent because the account is inactive or has no email.')
      await load()
    } finally { setSending(false) }
  }

  return (
    <div className="min-h-screen mon-page p-4 sm:p-6 lg:p-8">
      <div className="max-w-3xl mx-auto">
        <Link href="/bizdev/client-portals?tab=messages" className="text-sm font-semibold" style={{ color: GREEN }}>← Client Portals</Link>
        <div className="mt-3 bg-white rounded-2xl border border-[#ECEEF3] shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-[#ECEEF3]">
            <p className="text-[11px] uppercase tracking-wider font-semibold text-gray-400">Conversation with client</p>
            <h1 className="text-xl font-bold text-[#1A1D2E]">{client ? (client.company_name || client.email) : loading ? 'Loading…' : 'Client not found'}</h1>
            {client && <p className="text-sm text-gray-500">{client.name ? client.name + ' · ' : ''}{client.email}{!client.is_active && <span className="ml-2 text-amber-600 font-semibold">inactive</span>}</p>}
            {client && <p className="text-[12px] text-gray-400 mt-1">Notified of this client&rsquo;s messages: {(client.notify_emails && client.notify_emails.length ? client.notify_emails : ['rudyp@beyondgreenbiotech.com']).join(', ')}</p>}
          </div>
          <div className="p-5 space-y-3 bg-[#FAFBFC] max-h-[60vh] overflow-y-auto">
            {rows.length === 0 && !loading && <p className="text-sm text-gray-400 text-center py-8">No messages yet.</p>}
            {rows.map(m => (
              <div key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 shadow-sm ${m.direction === 'out' ? 'text-white' : 'bg-white border border-[#ECEEF3] text-[#1A1D2E]'}`} style={m.direction === 'out' ? { background: GREEN } : {}}>
                  <p className={`text-[11px] font-semibold mb-0.5 ${m.direction === 'out' ? 'text-white/80' : 'text-gray-500'}`}>
                    {m.direction === 'out' ? `Reply by ${m.author_email || 'team'} · client sees "beyondGREEN"` : (m.author_name || m.author_email || 'Client')}
                    {m.record_label && <span className={`ml-1.5 rounded-full px-2 py-0.5 ${m.direction === 'out' ? 'bg-white/20' : 'bg-[#E9F5EE] text-[#037f4c]'}`}>{m.record_label}</span>}
                  </p>
                  <p className="text-sm whitespace-pre-wrap">{m.content}</p>
                  <p className={`text-[10px] mt-1 ${m.direction === 'out' ? 'text-white/70' : 'text-gray-400'}`}>{when(m.created_at)}</p>
                </div>
              </div>
            ))}
            <div ref={end} />
          </div>
          <div className="p-4 border-t border-[#ECEEF3]">
            <textarea value={text} onChange={e => setText(e.target.value)} rows={4} placeholder={client ? `Write your reply to ${client.name || client.company_name || 'the client'}…` : ''}
              className="w-full rounded-xl border border-[#E4E6EE] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#037f4c]/30" />
            <div className="flex items-center justify-between gap-3 mt-2">
              <p className="text-[12px] text-gray-500">Emailed to the client and shown in their portal as &ldquo;beyondGREEN&rdquo;. Internal ERP comments are never shared.</p>
              <button onClick={send} disabled={sending || !text.trim() || !client} className="shrink-0 text-white font-semibold rounded-lg px-4 py-2 text-sm disabled:opacity-50" style={{ background: GREEN }}>{sending ? 'Sending…' : 'Send reply'}</button>
            </div>
            {note && <p className="text-[13px] mt-2 font-medium" style={{ color: note.startsWith('Reply sent') ? GREEN : '#b45309' }}>{note}</p>}
          </div>
        </div>
      </div>
    </div>
  )
}
