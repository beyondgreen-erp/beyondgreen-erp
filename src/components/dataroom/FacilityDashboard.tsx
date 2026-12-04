'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Private credit line dashboard shown inside the data room to the investors and board members given access to it.
 * Figures are worked out on the server from the ledger the beyondGREEN team keeps in the ERP.
 */
import { Fragment, useEffect, useState } from 'react'

const G = '#0b6b3f'
const card = 'bg-white rounded-2xl border border-[#E3E8E5] shadow-sm'
const usd = (n: number, cents = false) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 })
const day = (d?: string | null) => d ? new Date(d.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '-'
const KIND: Record<string, { label: string; tone: string }> = {
  advance: { label: 'Advance', tone: 'bg-amber-50 text-amber-800' },
  repayment: { label: 'Repayment', tone: 'bg-emerald-50 text-emerald-800' },
  fee_payment: { label: 'Fee payment', tone: 'bg-blue-50 text-blue-800' },
}

export default function FacilityDashboard({ onExpired, preview }: { onExpired: () => void; preview?: boolean }) {
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    (async () => {
      const r = await fetch('/api/dataroom/facility', { cache: 'no-store' })
      if (r.status === 401) return onExpired()
      const j = await r.json().catch(() => ({}))
      if (!r.ok) return setErr(j.error || 'Could not load the credit line.')
      setD(j)
    })()
  }, [onExpired])

  if (err) return <div className={`${card} p-6 text-sm text-red-600`}>{err}</div>
  if (!d) return <div className={`${card} p-8 text-sm text-gray-500`}>Loading your credit line…</div>
  if (!d.facilities.length) return null
  return <>{d.facilities.map((x: any) => <One key={x.facility.id} x={x} preview={preview} />)}</>
}

function One({ x, preview }: { x: any; preview?: boolean }) {
  const f = x.facility, s = x.summary
  const [open, setOpen] = useState<string | null>(null)
  const used = Math.min(100, s.utilization_pct)
  const tiles: [string, string, string][] = [
    ['Total owed today', usd(s.total_owed, true), 'Principal plus fees owed'],
    ['Principal outstanding', usd(s.principal_outstanding, true), `${usd(s.advanced)} advanced, ${usd(s.repaid)} repaid`],
    ['Fees owed', usd(s.fees_owed, true), `${usd(s.fees_charged, true)} charged, ${usd(s.fees_paid, true)} paid`],
    ['Available to draw', usd(s.available), `of the ${usd(s.limit)} limit`],
  ]
  return (
    <section className="mb-10">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">PRIVATE CREDIT LINE</p>
          <h2 className="text-[22px] font-bold">{f.name}</h2>
          <p className="text-[13px] text-gray-500">{f.lender_name ? f.lender_name + ' · ' : ''}As of {day(s.as_of)}{x.updated_at ? ' · Last updated ' + new Date(x.updated_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}</p>
        </div>
        {preview && <span className="text-[12px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">Preview: this is what they see</span>}
      </div>
      {f.note_to_viewer && <div className={`${card} px-5 py-4 mb-4 text-[14px] leading-relaxed text-gray-700 whitespace-pre-wrap`}>{f.note_to_viewer}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map(([l, v, sub], i) => (
          <div key={l} className={`${card} px-5 py-4`}>
            <p className="text-[12px] font-semibold text-gray-500">{l}</p>
            <p className="text-[24px] font-bold mt-1 tabular-nums" style={i === 0 ? { color: G } : undefined}>{v}</p>
            <p className="text-[12px] text-gray-500 mt-0.5">{sub}</p>
          </div>
        ))}
      </div>

      <div className={`${card} px-5 py-4 mt-3`}>
        <div className="flex flex-wrap justify-between gap-2 text-[13px]"><span className="font-semibold">Limit used: {s.utilization_pct.toFixed(1)}%</span><span className="text-gray-500 tabular-nums">{usd(s.principal_outstanding)} of {usd(s.limit)}</span></div>
        <div className="h-3 rounded-full bg-[#EEF2EF] mt-2 overflow-hidden" role="meter" aria-valuenow={used} aria-valuemin={0} aria-valuemax={100} aria-label="Limit used"><div className="h-full rounded-full" style={{ width: used + '%', background: G }} /></div>
        {s.next_fee
          ? <p className="text-[13px] text-gray-600 mt-3"><i className="ti ti-calendar-event mr-1" />Next fee period starts <b>{day(s.next_fee.date)}</b>: {usd(s.next_fee.fee, true)} ({Number(f.fee_pct)}% of the principal still open from the {day(s.next_fee.tranche)} advance), unless it is repaid before then.</p>
          : <p className="text-[13px] text-gray-600 mt-3"><i className="ti ti-circle-check mr-1" />No principal outstanding, so no further fees are accruing.</p>}
      </div>

      <div className="grid lg:grid-cols-[1fr_340px] gap-4 mt-4 items-start">
        <div className={card}>
          <div className="px-5 py-3 border-b border-[#EEF1EF]"><p className="font-semibold text-[15px]">Advances</p><p className="text-[12px] text-gray-500">Each advance and the fees charged on it. Repayments go to the oldest advance first.</p></div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500 text-left"><th className="px-5 py-2">Date</th><th className="px-3 py-2 text-right">Advanced</th><th className="px-3 py-2 text-right">Still open</th><th className="px-3 py-2 text-right">Fees charged</th><th className="px-3 py-2">Status</th><th /></tr></thead>
              <tbody>
                {s.tranches.length === 0 && <tr><td colSpan={6} className="px-5 py-6 text-center text-gray-500">No advances yet.</td></tr>}
                {s.tranches.map((t: any) => (
                  <Fragment key={t.id}>
                    <tr className="border-t border-[#F0F2F1]">
                      <td className="px-5 py-2.5 whitespace-nowrap">{day(t.date)}{t.memo && <p className="text-[11.5px] text-gray-500">{t.memo}</p>}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{usd(t.amount, true)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-semibold">{usd(t.outstanding, true)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{usd(t.fees_total, true)}</td>
                      <td className="px-3 py-2.5">{t.outstanding > 0 ? <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800">Open</span> : <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800">Repaid {day(t.repaid_on)}</span>}</td>
                      <td className="px-3 py-2.5 text-right"><button onClick={() => setOpen(open === t.id ? null : t.id)} className="text-[12px] font-semibold" style={{ color: G }}>{open === t.id ? 'Hide fees' : 'Fees'}</button></td>
                    </tr>
                    {open === t.id && (
                      <tr className="bg-[#FAFBFA]"><td colSpan={6} className="px-5 py-3">
                        <table className="text-[12.5px]"><thead><tr className="text-gray-500"><th className="pr-6 text-left font-semibold">Period</th><th className="pr-6 text-left font-semibold">Starts</th><th className="pr-6 text-right font-semibold">On principal of</th><th className="text-right font-semibold">Fee</th></tr></thead>
                          <tbody>{t.fees.map((fe: any) => <tr key={fe.period}><td className="pr-6">{fe.period}</td><td className="pr-6">{day(fe.date)}</td><td className="pr-6 text-right tabular-nums">{usd(fe.base, true)}</td><td className="text-right tabular-nums">{usd(fe.fee, true)}</td></tr>)}</tbody></table>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <aside className={`${card} px-5 py-4 text-[13px] leading-relaxed`}>
          <p className="font-semibold text-[15px] mb-2">Terms</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-gray-500">Limit</dt><dd className="tabular-nums">{usd(s.limit)}</dd>
            <dt className="text-gray-500">Fee</dt><dd>{Number(f.fee_pct)}% of drawn principal per {f.fee_period_months} months, or part of that period</dd>
            {f.advance_rate_pct != null && <><dt className="text-gray-500">Advance rate</dt><dd>Up to {Number(f.advance_rate_pct)}% of confirmed POs or delivered invoices</dd></>}
          </dl>
          {f.repayment_terms && <p className="mt-3 text-gray-700 whitespace-pre-wrap">{f.repayment_terms}</p>}
        </aside>
      </div>

      <div className={`${card} mt-4`}>
        <div className="px-5 py-3 border-b border-[#EEF1EF]"><p className="font-semibold text-[15px]">Activity</p><p className="text-[12px] text-gray-500">Every advance, repayment and fee payment on the line.</p></div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500 text-left"><th className="px-5 py-2">Date</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Details</th><th className="px-3 py-2 text-right">Amount</th></tr></thead>
            <tbody>
              {s.ledger.length === 0 && <tr><td colSpan={4} className="px-5 py-6 text-center text-gray-500">No activity yet.</td></tr>}
              {[...s.ledger].reverse().map((e: any) => (
                <tr key={e.id} className="border-t border-[#F0F2F1]">
                  <td className="px-5 py-2.5 whitespace-nowrap">{day(e.entry_date)}</td>
                  <td className="px-3 py-2.5"><span className={`text-[11.5px] px-2 py-0.5 rounded-full ${KIND[e.kind]?.tone}`}>{KIND[e.kind]?.label || e.kind}</span></td>
                  <td className="px-3 py-2.5 text-gray-700">{[e.memo, e.reference ? 'Ref ' + e.reference : null].filter(Boolean).join(' · ') || '-'}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums font-semibold">{e.kind === 'advance' ? '' : '-'}{usd(e.amount, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="mt-3 text-[12px] text-gray-500">Fees are worked out from the ledger: {Number(f.fee_pct)}% of the principal open on each advance when it is drawn, then again at the start of every later {f.fee_period_months}-month period while it is still open. Please contact Rudy Patel with any question about an entry.</p>
    </section>
  )
}
