'use client'
// "Adopt your signature" dialog, DocuSign style: pick a typed style or draw it, then Adopt and Sign.
// Returns a transparent PNG (data URL) that is stamped on the agreement and the signed PDF.
import { useEffect, useRef, useState } from 'react'
import { Dancing_Script, Great_Vibes, Caveat } from 'next/font/google'

const f1 = Dancing_Script({ subsets: ['latin'], weight: ['600'], display: 'swap' })
const f2 = Great_Vibes({ subsets: ['latin'], weight: ['400'], display: 'swap' })
const f3 = Caveat({ subsets: ['latin'], weight: ['600'], display: 'swap' })
const STYLES = [f1, f2, f3].map(f => ({ className: f.className, family: f.style.fontFamily }))

export type Adopted = { png: string; method: 'typed' | 'drawn'; name: string }

function typedPng(name: string, family: string): string {
  const c = document.createElement('canvas')
  const ctx = c.getContext('2d')!
  const size = 72
  ctx.font = `${size}px ${family}`
  const w = Math.ceil(ctx.measureText(name).width) + 40
  c.width = Math.max(200, Math.min(w, 1400)); c.height = 120
  ctx.font = `${size}px ${family}`
  ctx.fillStyle = '#0f1f5c'; ctx.textBaseline = 'middle'
  ctx.fillText(name, 20, 62)
  return c.toDataURL('image/png')
}

export default function AdoptSignature({ open, name: initialName, onClose, onAdopt, accent = '#037f4c' }: { open: boolean; name: string; onClose: () => void; onAdopt: (a: Adopted) => void; accent?: string }) {
  const [tab, setTab] = useState<'type' | 'draw'>('type')
  const [name, setName] = useState(initialName)
  const [style, setStyle] = useState(0)
  const [drawn, setDrawn] = useState(false)
  const cv = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  useEffect(() => { if (open) { setName(initialName); setDrawn(false) } }, [open, initialName])
  useEffect(() => {
    if (!open || tab !== 'draw') return
    const c = cv.current; if (!c) return
    const r = c.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1
    c.width = r.width * dpr; c.height = r.height * dpr
    const ctx = c.getContext('2d')!; ctx.scale(dpr, dpr); ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0f1f5c'
    setDrawn(false)
  }, [open, tab])
  if (!open) return null

  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => { e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; const ctx = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y) }
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => { if (!drawing.current) return; const ctx = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); setDrawn(true) }
  const up = () => { drawing.current = false }
  const clear = () => { const c = cv.current; if (!c) return; c.getContext('2d')!.clearRect(0, 0, c.width, c.height); setDrawn(false) }

  async function adopt() {
    if (tab === 'type') {
      const fam = STYLES[style].family
      try { await document.fonts?.load(`72px ${fam}`) } catch { /* use what is loaded */ }
      onAdopt({ png: typedPng(name.trim(), fam), method: 'typed', name: name.trim() })
    } else {
      const c = cv.current; if (!c) return
      onAdopt({ png: c.toDataURL('image/png'), method: 'drawn', name: name.trim() })
    }
  }
  const ok = name.trim().length >= 3 && (tab === 'type' || drawn)

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[#0F1A14]/50" onClick={onClose} />
      <div className="relative w-full max-w-xl bg-white rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 pt-5 pb-3 border-b border-[#ECEEF3] flex items-start justify-between">
          <div><p className="text-lg font-bold text-[#1A1D2E]">Adopt your signature</p><p className="text-xs text-gray-500 mt-0.5">Confirm your name and choose how your signature looks.</p></div>
          <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-xl leading-none" aria-label="Close">×</button>
        </div>
        <div className="px-6 py-4 space-y-4">
          <label className="block"><span className="block text-xs font-semibold text-gray-600 mb-1">Full name</span>
            <input value={name} onChange={e => setName(e.target.value)} className="w-full border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#037f4c]/30" /></label>
          <div className="flex gap-5 border-b border-[#ECEEF3] text-sm font-semibold">
            {(['type', 'draw'] as const).map(t => <button key={t} onClick={() => setTab(t)} className={`pb-2 -mb-px border-b-2 ${tab === t ? 'text-[#1A1D2E]' : 'border-transparent text-gray-400'}`} style={tab === t ? { borderColor: accent } : {}}>{t === 'type' ? 'Select style' : 'Draw'}</button>)}
          </div>
          {tab === 'type' ? (
            <div className="space-y-2">
              {STYLES.map((s, i) => (
                <button key={i} onClick={() => setStyle(i)} className={`w-full text-left rounded-xl border px-4 py-3 flex items-center gap-3 ${style === i ? 'bg-[#F4FAF6]' : 'border-[#E4E6EE] hover:bg-gray-50'}`} style={style === i ? { borderColor: accent } : {}}>
                  <span className={`w-4 h-4 rounded-full border-2 shrink-0 ${style === i ? '' : 'border-gray-300'}`} style={style === i ? { borderColor: accent, background: `radial-gradient(${accent} 45%, transparent 50%)` } : {}} />
                  <span className={`${s.className} text-[34px] leading-none text-[#0f1f5c] truncate`}>{name.trim() || 'Your name'}</span>
                </button>
              ))}
            </div>
          ) : (
            <div>
              <div className="relative rounded-xl border-2 border-dashed border-[#D9DEE8] bg-[#FBFCFD]">
                <canvas ref={cv} className="w-full h-40 touch-none cursor-crosshair block" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
                {!drawn && <span className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-gray-400">Draw your signature here</span>}
                <span className="pointer-events-none absolute left-6 right-6 bottom-8 border-b border-gray-300" />
              </div>
              <button onClick={clear} className="mt-2 text-xs font-semibold text-gray-500 hover:text-gray-800">Clear</button>
            </div>
          )}
          <p className="text-[11px] leading-relaxed text-gray-500">By selecting Adopt and Sign, I agree that this signature is the electronic representation of my signature for all purposes when I use it on this agreement, just the same as a pen-and-paper signature.</p>
        </div>
        <div className="px-6 py-4 bg-[#FAFBFC] border-t border-[#ECEEF3] flex justify-end gap-2">
          <button onClick={onClose} className="text-sm font-semibold rounded-lg px-4 py-2 border border-[#E4E6EE] text-gray-600 bg-white">Cancel</button>
          <button onClick={adopt} disabled={!ok} className="text-sm font-bold rounded-lg px-5 py-2 text-white disabled:opacity-40" style={{ background: accent }}>Adopt and Sign</button>
        </div>
      </div>
    </div>
  )
}
