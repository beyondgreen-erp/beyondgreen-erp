'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Monthly investor report inside the data room: the Growth Report format (year to date vs last year,
 * month by month, quarterly), the team's note and wins, the original file, and live ERP highlights.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend, LineChart, Line, AreaChart, Area } from 'recharts'

const G = '#0b6b3f', GREEN = '#2ABF06', GRAY = '#C5CBD3', INK = '#1F2937', GRID = '#E8EBEF'
const card = 'bg-white rounded-2xl border border-[#E3E8E5] shadow-sm'
const usd = (v: number | null | undefined, d = 0) => v == null ? '-' : (v < 0 ? '(' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) + (v < 0 ? ')' : '')
const kM = (v: number) => Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1e3).toLocaleString('en-US')}K`
const pct = (v: number | null | undefined, d = 1) => v == null ? '-' : `${(v * 100).toFixed(d)}%`
const tip = { borderRadius: 10, border: '1px solid #E3E8E5', fontSize: 12 }
const legendText = (value: any) => <span style={{ color: INK }}>{value}</span>
const monthName = (d: string) => new Date(d.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })

function Tile({ value, label, sub, accent }: { value: string; label: string; sub?: string; accent?: boolean }) {
  return (
    <div className={`rounded-2xl border px-4 py-3.5 ${accent ? 'bg-[#0b6b3f] border-[#0b6b3f] text-white' : 'bg-white border-[#E3E8E5]'}`}>
      <p className={`text-[22px] font-bold leading-tight tabular-nums ${accent ? 'text-white' : 'text-[#16261d]'}`}>{value}</p>
      <p className={`text-[12px] mt-1 ${accent ? 'text-white/85' : 'text-gray-600'}`}>{label}</p>
      {sub && <p className={`text-[11.5px] mt-0.5 font-semibold ${accent ? 'text-[#BDF5AE]' : 'text-[#1E8A05]'}`}>{sub}</p>}
    </div>
  )
}

export default function InvestorReport({ onExpired }: { onExpired: () => void }) {
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')
  const load = useCallback(async (id?: string) => {
    const q = id || (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('report') : '') || ''
    const r = await fetch('/api/dataroom/financials' + (q ? '?report=' + encodeURIComponent(q) : ''), { cache: 'no-store' })
    if (r.status === 401) return onExpired()
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setErr(j.error || 'Could not load the report.')
    setD(j)
  }, [onExpired])
  useEffect(() => { load() }, [load])

  if (err) return <div className={`${card} p-6 text-sm text-red-600`}>{err}</div>
  if (!d) return <div className={`${card} p-8 text-sm text-gray-500`}>Loading the latest results…</div>
  if (!d.report) return <section className="mb-10"><p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">MONTHLY RESULTS</p><div className={`${card} p-6 mt-2 text-[14px] text-gray-600`}>The next monthly report will appear here as soon as it is posted.</div></section>
  return <Report d={d} onPick={(id: string) => { setD(null); load(id) }} />
}

function Report({ d, onPick }: { d: any; onPick: (id: string) => void }) {
  const rep = d.report, R = rep.data, c = R.changes, erp = d.erp
  const monthly = useMemo(() => R.monthly.map((m: any) => ({ ...m, gm: m.gross_margin != null ? Math.round(m.gross_margin * 1000) / 10 : null })), [R])
  const prevY = R.year - 1

  // Only good news gets a headline; the full tables below show every number.
  const tiles: { value: string; label: string; sub?: string; accent?: boolean }[] = []
  if (R.ytd.revenue != null) tiles.push({ value: kM(R.ytd.revenue), label: `Revenue, ${R.period_label}`, sub: c.revenue > 0 ? `Up ${pct(c.revenue)} on ${R.prev_label}` : undefined, accent: true })
  if (R.ytd.gross_margin != null) tiles.push({ value: pct(R.ytd.gross_margin), label: 'Gross margin, year to date', sub: c.margin_pts > 0 ? `Up ${c.margin_pts.toFixed(1)} points on last year` : undefined })
  if (R.ytd.gross_profit != null) tiles.push({ value: kM(R.ytd.gross_profit), label: 'Gross profit, year to date', sub: c.gross_profit > 0 ? `Up ${pct(c.gross_profit, 0)} on last year` : undefined })
  if (R.ytd.net_income != null) {
    if (R.ytd.net_income > 0) tiles.push({ value: kM(R.ytd.net_income), label: 'Net income, year to date' })
    else if (R.ytd_prev.net_income != null && R.ytd.net_income > R.ytd_prev.net_income) tiles.push({ value: pct((R.ytd.net_income - R.ytd_prev.net_income) / Math.abs(R.ytd_prev.net_income), 0), label: 'Smaller net loss than last year', sub: `${kM(R.ytd.net_income - R.ytd_prev.net_income)} better year to date` })
  }
  if (c.opex != null && c.opex < 0) tiles.push({ value: pct(-c.opex, 0), label: 'Lower operating expense than last year', sub: `${kM((R.ytd_prev.opex || 0) - (R.ytd.opex || 0))} saved year to date` })

  const points: string[] = []
  if (c.vs_full_prev_year != null && c.vs_full_prev_year > 0) points.push(`Revenue so far this year is already ${pct(c.vs_full_prev_year)} ahead of all of ${prevY}.`)
  if (R.avg_monthly != null && R.avg_monthly_prev_year != null && R.avg_monthly > R.avg_monthly_prev_year) points.push(`Average monthly revenue is ${usd(R.avg_monthly)}, up from ${usd(R.avg_monthly_prev_year)} in ${prevY}.`)
  if (c.recent_revenue != null && c.recent_revenue > 0) points.push(`${R.recent_label} revenue is up ${pct(c.recent_revenue)} on the same ${R.recent_label === R.last_month_label.split(' ')[0] ? 'month' : 'months'} of ${prevY}.`)
  if (R.best_month) points.push(`${R.best_month.label} ${R.year} was the strongest month of the year at ${usd(R.best_month.revenue)}.`)
  if (R.profitable_months.length) points.push(`Profitable month${R.profitable_months.length > 1 ? 's' : ''} this year: ${R.profitable_months.join(', ')}.`)
  const ordersVsRev = ((erp?.orders_monthly || []) as any[]).map((o: any) => {
    const m = o.year === R.year ? R.monthly.find((x: any) => x.label === o.label) : null
    return { key: o.key, label: o.label, year: o.year, orders: o.value, walmart: o.walmart, revenue: m?.revenue ?? null }
  })
  const wins = String(rep.wins || '').split('\n').map((s: string) => s.replace(/^[\s•\-*]+/, '').trim()).filter(Boolean)

  return (
    <section className="mb-10">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">MONTHLY RESULTS</p>
          <h2 className="text-[22px] font-bold">{rep.title || `Results through ${monthName(rep.period_end)}`}</h2>
          <p className="text-[13px] text-gray-500">Unaudited, from the monthly QuickBooks profit and loss statements (accrual basis).{rep.status !== 'published' ? ' Draft: not visible to investors yet.' : ''}</p>
        </div>
        <div className="flex items-center gap-2">
          {d.reports.length > 1 && (
            <select value={rep.id} onChange={e => onPick(e.target.value)} className="h-10 rounded-xl border border-[#D7DED9] bg-white px-3 text-[14px]">
              {d.reports.map((r: any) => <option key={r.id} value={r.id}>{monthName(r.period_end)}</option>)}
            </select>
          )}
          {rep.file_name && <a href={`/api/dataroom/report-file?id=${rep.id}`} className="h-10 px-4 rounded-xl border border-[#D7DED9] bg-white text-[14px] inline-flex items-center"><i className="ti ti-download mr-1" />{/xls/i.test(rep.file_name) ? 'Excel file' : 'Download'}</a>}
        </div>
      </div>

      {rep.note && <div className={`${card} px-5 py-4 mb-4 text-[14px] leading-relaxed text-gray-800 whitespace-pre-wrap`}>{rep.note}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">{tiles.map(t => <Tile key={t.label} {...t} />)}</div>

      {points.length > 0 && (
        <div className={`${card} px-5 py-4 mt-3`}>
          <p className="font-semibold text-[15px] mb-2">What stands out</p>
          <ul className="space-y-1.5 text-[14px] text-gray-800">{points.map(p => <li key={p} className="flex gap-2"><i className="ti ti-trending-up text-[#1E8A05] mt-0.5" />{p}</li>)}</ul>
        </div>
      )}

      {ordersVsRev.length >= 3 && (
        <div className={`${card} p-4 sm:p-5 mt-4`}>
          <p className="font-semibold text-[15px]">Purchase orders received against revenue shipped</p>
          <p className="text-[12px] text-gray-500 mb-2">Revenue is recorded when an order ships, so it lags the orders we receive. Orders are live from the ERP by order date; {ordersVsRev[ordersVsRev.length - 1].label} orders are to date.</p>
          <div className="h-[280px]"><ResponsiveContainer>
            <BarChart data={ordersVsRev} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
              <CartesianGrid stroke={GRID} vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={kM} tick={{ fontSize: 11 }} width={56} />
              <Tooltip formatter={(v: any) => usd(Number(v))} contentStyle={tip} /><Legend itemSorter={null as any} />
              <Bar dataKey="orders" name="Purchase orders received" fill={G} radius={[4, 4, 0, 0]} /><Bar dataKey="revenue" name="Revenue shipped (P&L)" fill={GREEN} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer></div>
          <div className="overflow-x-auto mt-3"><table className="w-full text-[13px] min-w-[560px]">
            <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500"><th className="px-3 py-2 text-left">Month</th><th className="px-3 py-2 text-right">Orders received</th><th className="px-3 py-2 text-right">of which Walmart</th><th className="px-3 py-2 text-right">Revenue shipped</th></tr></thead>
            <tbody>{ordersVsRev.map((r: any) => <tr key={r.key} className="border-t border-[#F0F2F1]"><td className="px-3 py-2 font-medium">{r.label} {r.year}</td><td className="px-3 py-2 text-right tabular-nums font-semibold">{usd(r.orders)}</td><td className="px-3 py-2 text-right tabular-nums">{usd(r.walmart)}</td><td className="px-3 py-2 text-right tabular-nums">{r.revenue == null ? 'Month in progress' : usd(r.revenue)}</td></tr>)}</tbody>
            <tfoot><tr className="border-t border-[#E3E8E5] font-semibold"><td className="px-3 py-2">Total</td><td className="px-3 py-2 text-right tabular-nums">{usd(ordersVsRev.reduce((s: number, r: any) => s + r.orders, 0))}</td><td className="px-3 py-2 text-right tabular-nums">{usd(ordersVsRev.reduce((s: number, r: any) => s + r.walmart, 0))}</td><td className="px-3 py-2 text-right tabular-nums">{usd(ordersVsRev.reduce((s: number, r: any) => s + (r.revenue || 0), 0))}</td></tr></tfoot>
          </table></div>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        <div className={`${card} p-4 sm:p-5`}>
          <p className="font-semibold text-[15px]">Revenue by month</p><p className="text-[12px] text-gray-500 mb-2">{R.year} against the same month of {prevY}</p>
          <div className="h-[260px]"><ResponsiveContainer>
            <BarChart data={monthly} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
              <CartesianGrid stroke={GRID} vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={kM} tick={{ fontSize: 11 }} width={56} />
              <Tooltip formatter={(v: any) => usd(Number(v))} contentStyle={tip} /><Legend formatter={legendText} itemSorter={null as any} />
              <Bar dataKey="prev_revenue" name={String(prevY)} fill={GRAY} radius={[4, 4, 0, 0]} /><Bar dataKey="revenue" name={String(R.year)} fill={GREEN} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer></div>
        </div>
        <div className={`${card} p-4 sm:p-5`}>
          <p className="font-semibold text-[15px]">Gross margin by month</p><p className="text-[12px] text-gray-500 mb-2">{R.year}, {pct(R.ytd.gross_margin)} year to date</p>
          <div className="h-[260px]"><ResponsiveContainer>
            <LineChart data={monthly} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid stroke={GRID} vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={(v: any) => v + '%'} tick={{ fontSize: 11 }} width={44} domain={[0, 'auto']} />
              <Tooltip formatter={(v: any) => v + '%'} contentStyle={tip} />
              <Line type="monotone" dataKey="gm" name="Gross margin" stroke={G} strokeWidth={2} dot={{ r: 3 }} connectNulls />
            </LineChart>
          </ResponsiveContainer></div>
        </div>
      </div>

      <div className={`${card} mt-4`}>
        <div className="px-5 py-3 border-b border-[#EEF1EF]"><p className="font-semibold text-[15px]">Year to date: {R.period_label} against {R.prev_label}</p></div>
        <div className="overflow-x-auto"><table className="w-full text-[13px]">
          <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500"><th className="px-5 py-2 text-left">Line</th><th className="px-3 py-2 text-right">{R.prev_label}</th><th className="px-3 py-2 text-right">{R.period_label}</th><th className="px-3 py-2 text-right">Change</th></tr></thead>
          <tbody>
            {([['Revenue', 'revenue'], ['Cost of goods sold', 'cogs'], ['Gross profit', 'gross_profit'], ['Operating expense', 'opex'], ['Net income', 'net_income']] as const).map(([l, k]) => {
              const a = R.ytd_prev[k], b = R.ytd[k]
              return <tr key={k} className="border-t border-[#F0F2F1]"><td className="px-5 py-2.5 font-medium">{l}</td><td className="px-3 py-2.5 text-right tabular-nums">{usd(a)}</td><td className="px-3 py-2.5 text-right tabular-nums font-semibold">{usd(b)}</td><td className="px-3 py-2.5 text-right tabular-nums">{a != null && b != null ? usd(b - a) : '-'}</td></tr>
            })}
            <tr className="border-t border-[#F0F2F1]"><td className="px-5 py-2.5 font-medium">Gross margin</td><td className="px-3 py-2.5 text-right tabular-nums">{pct(R.ytd_prev.gross_margin)}</td><td className="px-3 py-2.5 text-right tabular-nums font-semibold">{pct(R.ytd.gross_margin)}</td><td className="px-3 py-2.5 text-right tabular-nums">{c.margin_pts != null ? `${c.margin_pts > 0 ? '+' : ''}${c.margin_pts.toFixed(1)} pts` : '-'}</td></tr>
          </tbody>
        </table></div>
      </div>

      <div className={`${card} mt-4`}>
        <div className="px-5 py-3 border-b border-[#EEF1EF]"><p className="font-semibold text-[15px]">Month by month, {R.year}</p></div>
        <div className="overflow-x-auto"><table className="w-full text-[13px] min-w-[640px]">
          <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500"><th className="px-5 py-2 text-left">Month</th><th className="px-3 py-2 text-right">Revenue</th><th className="px-3 py-2 text-right">Same month {prevY}</th><th className="px-3 py-2 text-right">Gross profit</th><th className="px-3 py-2 text-right">Margin</th><th className="px-3 py-2 text-right">Net income</th></tr></thead>
          <tbody>{R.monthly.map((m: any) => (
            <tr key={m.label} className="border-t border-[#F0F2F1]"><td className="px-5 py-2.5 font-medium">{m.label}</td><td className="px-3 py-2.5 text-right tabular-nums font-semibold">{usd(m.revenue)}</td><td className="px-3 py-2.5 text-right tabular-nums text-gray-500">{usd(m.prev_revenue)}</td><td className="px-3 py-2.5 text-right tabular-nums">{usd(m.gross_profit)}</td><td className="px-3 py-2.5 text-right tabular-nums">{pct(m.gross_margin)}</td><td className="px-3 py-2.5 text-right tabular-nums">{usd(m.net)}</td></tr>
          ))}</tbody>
        </table></div>
      </div>

      {R.quarters.length > 0 && (
        <div className={`${card} mt-4`}>
          <div className="px-5 py-3 border-b border-[#EEF1EF]"><p className="font-semibold text-[15px]">Quarterly revenue</p></div>
          <div className="overflow-x-auto"><table className="w-full text-[13px]">
            <thead><tr className="text-[11px] uppercase tracking-wide text-gray-500"><th className="px-5 py-2 text-left">Quarter</th><th className="px-3 py-2 text-right">{prevY}</th><th className="px-3 py-2 text-right">{R.year}</th><th className="px-3 py-2 text-right">Change</th></tr></thead>
            <tbody>{R.quarters.map((q: any) => <tr key={q.label} className="border-t border-[#F0F2F1]"><td className="px-5 py-2.5 font-medium">{q.label}</td><td className="px-3 py-2.5 text-right tabular-nums">{usd(q.prev.revenue)}</td><td className="px-3 py-2.5 text-right tabular-nums font-semibold">{usd(q.cur.revenue)}</td><td className="px-3 py-2.5 text-right tabular-nums">{pct(q.revenue_change)}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}

      {wins.length > 0 && (
        <div className={`${card} px-5 py-4 mt-4`}>
          <p className="font-semibold text-[15px] mb-2">Wins this month</p>
          <ul className="space-y-1.5 text-[14px] text-gray-800">{wins.map(w => <li key={w} className="flex gap-2"><i className="ti ti-circle-check text-[#1E8A05] mt-0.5" />{w}</li>)}</ul>
        </div>
      )}

      {erp && (erp.items.length > 0 || erp.product_lines.length > 0 || erp.shipped_cumulative?.length > 0) && (
        <div className="mt-6">
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">LIVE FROM OUR OPERATIONS</p>
          <h3 className="text-[18px] font-bold mb-3">Business highlights</h3>
          {erp.items.length > 0 && <div className={`grid grid-cols-2 gap-3 ${erp.items.length === 6 ? 'lg:grid-cols-3' : 'lg:grid-cols-5'}`}>{erp.items.map((t: any) => <Tile key={t.key} value={t.value} label={t.label} sub={t.sub} />)}</div>}
          <div className="grid lg:grid-cols-3 gap-4 mt-3">
            {erp.product_lines.length > 0 && (
              <div className={`${card} p-4 sm:p-5`}>
                <p className="font-semibold text-[15px]">Top product lines, {erp.year}</p><p className="text-[12px] text-gray-500 mb-3">Share of orders booked in the ERP</p>
                <ul className="space-y-3">{erp.product_lines.map((p: any) => (
                  <li key={p.name}><div className="flex justify-between text-[13px]"><span className="font-medium">{p.name}</span><span className="tabular-nums text-gray-600">{pct(p.share, 0)}</span></div>
                    <div className="h-2.5 rounded-full bg-[#EEF2EF] mt-1 overflow-hidden"><div className="h-full rounded-full" style={{ width: Math.max(3, p.share * 100) + '%', background: GREEN }} /></div></li>
                ))}</ul>
              </div>
            )}
            {erp.shipped_cumulative?.length > 0 && (
              <div className={`${card} p-4 sm:p-5`}>
                <p className="font-semibold text-[15px]">Shipped so far in {erp.year}</p><p className="text-[12px] text-gray-500 mb-2">Running total of product shipped, all channels</p>
                <div className="h-[220px]"><ResponsiveContainer>
                  <AreaChart data={erp.shipped_cumulative} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <defs><linearGradient id="shipFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={GREEN} stopOpacity={0.45} /><stop offset="100%" stopColor={GREEN} stopOpacity={0.05} /></linearGradient></defs>
                    <CartesianGrid stroke={GRID} vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={kM} tick={{ fontSize: 11 }} width={56} />
                    <Tooltip formatter={(v: any) => usd(Number(v))} contentStyle={tip} /><Area type="monotone" dataKey="value" name="Shipped to date" stroke={G} strokeWidth={2} fill="url(#shipFill)" />
                  </AreaChart>
                </ResponsiveContainer></div>
              </div>
            )}
            {erp.channels?.length > 1 && (
              <div className={`${card} p-4 sm:p-5`}>
                <p className="font-semibold text-[15px]">Where it sells, {erp.year}</p><p className="text-[12px] text-gray-500 mb-3">Product shipped by sales channel</p>
                <ul className="space-y-3">{erp.channels.map((p: any) => (
                  <li key={p.name}><div className="flex justify-between text-[13px]"><span className="font-medium">{p.name}</span><span className="tabular-nums text-gray-600">{kM(p.value)}</span></div>
                    <div className="h-2.5 rounded-full bg-[#EEF2EF] mt-1 overflow-hidden"><div className="h-full rounded-full" style={{ width: Math.max(3, p.share * 100) + '%', background: G }} /></div></li>
                ))}</ul>
              </div>
            )}
          </div>
          <p className="text-[12px] text-gray-500 mt-2">Updated live from the beyondGREEN ERP: daily ship report, Walmart purchase orders, customers and sales orders. The current month is to date.</p>
        </div>
      )}
    </section>
  )
}
