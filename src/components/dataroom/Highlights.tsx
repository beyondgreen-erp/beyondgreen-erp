'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Data room highlights: the financial story as charts and tiles, shown to investors and lenders
 * above the document list. Figures come from src/lib/drHighlights.ts, generated from the same
 * data as the PDFs in the Financials folder, so the two always agree.
 */
import { useMemo } from 'react'
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ComposedChart, Line, Cell, ReferenceLine, LabelList, Legend } from 'recharts'
import { DR_HIGHLIGHTS as H } from '@/lib/drHighlights'

const GREEN = '#2ABF06', GREEN_DK = '#1E8A05', INK = '#1F2937', GRAY = '#6B7280', G1 = '#C5CBD3', G2 = '#8E97A3', GRID = '#E8EBEF'
const card = 'bg-white rounded-2xl border border-[#E3E8E5] shadow-sm'
const M = (v: number, d = 1) => `$${(v / 1e6).toFixed(d)}M`
const K = (v: number) => `$${Math.round(v / 1e3).toLocaleString()}K`
const pct = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`
const money = (v: number) => (v < 0 ? '(' : '') + '$' + Math.abs(Math.round(v)).toLocaleString() + (v < 0 ? ')' : '')
const axisK = (v: number) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`)
const tipStyle = { borderRadius: 10, border: '1px solid #E3E8E5', fontSize: 12, boxShadow: '0 4px 14px rgba(0,0,0,0.06)' }
// recharts 3 sorts legend items alphabetically by default; itemSorter={null} keeps the bar order. Labels in ink so the light-gray series stay readable.
const legendText = (value: any) => <span style={{ color: INK }}>{value}</span>

function Tile({ value, label, sub, accent }: { value: string; label: string; sub?: string; accent?: boolean }) {
  return (
    <div className={`rounded-2xl border px-4 py-3.5 ${accent ? 'bg-[#0b6b3f] border-[#0b6b3f] text-white' : 'bg-white border-[#E3E8E5]'}`}>
      <p className={`text-[24px] font-bold leading-tight ${accent ? 'text-white' : 'text-[#16261d]'}`}>{value}</p>
      <p className={`text-[12px] mt-1 ${accent ? 'text-white/85' : 'text-gray-600'}`}>{label}</p>
      {sub && <p className={`text-[11.5px] mt-0.5 font-semibold ${accent ? 'text-[#BDF5AE]' : 'text-[#1E8A05]'}`}>{sub}</p>}
    </div>
  )
}

function Panel({ title, sub, children, className = '' }: { title: string; sub?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`${card} p-4 sm:p-5 ${className}`}>
      <h3 className="text-[14.5px] font-bold text-[#16261d]">{title}</h3>
      {sub && <p className="text-[12px] text-gray-500 mt-0.5 mb-2">{sub}</p>}
      {children}
    </section>
  )
}

export default function Highlights({ onDocuments }: { onDocuments?: () => void }) {
  const t = H.tiles
  const monthly = useMemo(() => H.monthly.map(m => ({ ...m, month: m.label.replace('-', ' 20'), netK: m.net == null ? null : m.net })), [])
  const forecast = useMemo(() => [
    { label: '2026E', downside: H.annual[5].revenue, mid: H.annual[5].revenue, management: H.annual[5].revenue },
    ...H.forecast.map(f => ({ label: f.label, downside: f.downside, mid: f.mid, management: f.management })),
  ], [])
  const arTotal = H.ar.reduce((s, b) => s + b.value, 0)

  return (
    <div className="space-y-5">
      {/* headline */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">HIGHLIGHTS</p>
          <h2 className="text-[20px] font-bold text-[#16261d]">beyondGREEN biotech at a glance</h2>
          <p className="text-[13px] text-gray-600">A one-plant US manufacturer of alternatives to petroleum-based plastics, through its reset and into its recovery. Figures as of {H.as_of}; sources and reconciliations are in the Financial Overview below.</p>
        </div>
        {onDocuments && <button onClick={onDocuments} className="h-10 px-4 rounded-xl border border-[#D7DED9] bg-white text-[13.5px] font-semibold text-[#0b6b3f]"><i className="ti ti-files mr-1" />Go to documents</button>}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Tile accent value={M(t.rev26, 2)} label="Revenue, January to October 2026" sub={`+${Math.round(t.rev26_vs_fy25 * 100)}% vs. full-year 2025, in ten months`} />
        <Tile accent value={pct(t.gm26)} label="Gross margin, 2026 year to date" sub={`from ${pct(t.gm25)} in 2025 and ${pct(t.gm24)} in 2024`} />
        <Tile accent value={'+' + K(t.sep_profit)} label="September 2026 net result before D&A" sub="first profitable month in the period" />
        <Tile value={M(t.paid_in, 1)} label="Paid-in capital at Dec 31, 2025" sub={`${M(t.nol, 1)} of federal NOL carryforwards`} />
        <Tile value={M(t.fixed, 2)} label="Fixed assets at cost" sub="production equipment owned outright" />
        <Tile value={M(t.f27_mid, 1)} label="2027 revenue, Mid case forecast" sub={`${M(t.f27_down, 1)} Downside to ${M(t.f27_mgmt, 1)} Management`} />
      </div>

      {/* revenue history + forecast */}
      <div className="grid lg:grid-cols-2 gap-5">
        <Panel title="Revenue by fiscal year" sub="2021 to 2025 per the federal returns; 2026E is ten months of actuals plus two months estimated.">
          <div style={{ height: 230 }}>
            <ResponsiveContainer>
              <BarChart data={H.annual as any[]} margin={{ top: 18, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: INK }} axisLine={{ stroke: '#B8BEC6' }} tickLine={false} />
                <YAxis tickFormatter={axisK} tick={{ fontSize: 11, fill: GRAY }} axisLine={false} tickLine={false} width={52} />
                <Tooltip formatter={(v: any) => [money(Number(v)), 'Revenue']} contentStyle={tipStyle} cursor={{ fill: '#F3FAF4' }} />
                <Bar dataKey="revenue" radius={[6, 6, 0, 0]} maxBarSize={56}>
                  {H.annual.map((a, i) => <Cell key={i} fill={a.label === '2026E' ? GREEN : a.label === '2024' || a.label === '2025' ? G2 : G1} />)}
                  <LabelList dataKey="revenue" position="top" formatter={(v: any) => M(Number(v), 2)} style={{ fontSize: 11, fill: INK, fontWeight: 700 }} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[11.5px] text-gray-500 mt-1">2021 to 2024: 2.7x in three years. 2025: retail program paused and the Texas plant consolidated into Santa Ana. 2026: recovery on one plant.</p>
        </Panel>
        <Panel title="Forecast, 2027 and 2028: three cases" sub="Walmart program delivered at 60% / 83% / 100% of forecast; other customers growing 6.4% / 16% / 40.5% a year. Management projections.">
          <div style={{ height: 230 }}>
            <ResponsiveContainer>
              <BarChart data={forecast} margin={{ top: 18, right: 8, left: 0, bottom: 0 }} barGap={3}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: INK }} axisLine={{ stroke: '#B8BEC6' }} tickLine={false} />
                <YAxis tickFormatter={axisK} tick={{ fontSize: 11, fill: GRAY }} axisLine={false} tickLine={false} width={52} />
                <Tooltip formatter={(v: any, n: any) => [money(Number(v)), String(n)]} contentStyle={tipStyle} cursor={{ fill: '#F3FAF4' }} />
                <Legend wrapperStyle={{ fontSize: 11.5 }} itemSorter={null} formatter={legendText} />
                <Bar name="Downside" dataKey="downside" fill={G1} radius={[5, 5, 0, 0]} maxBarSize={30} />
                <Bar name="Mid" dataKey="mid" fill={GREEN} radius={[5, 5, 0, 0]} maxBarSize={30}>
                  <LabelList dataKey="mid" position="top" formatter={(v: any) => M(Number(v), 1)} style={{ fontSize: 11, fill: INK, fontWeight: 700 }} />
                </Bar>
                <Bar name="Management" dataKey="management" fill={INK} radius={[5, 5, 0, 0]} maxBarSize={30} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[11.5px] text-gray-500 mt-1">Mid case EBITDA: {M(H.forecast[0].ebitda_mid, 2)} in 2027 and {M(H.forecast[1].ebitda_mid, 2)} in 2028. The three 2026E bars are the same estimate; the cases diverge from 2027.</p>
        </Panel>
      </div>

      {/* monthly */}
      <Panel title="Month by month: revenue and net result before D&A, January 2025 to October 2026" sub="Management accounts. The line shows the 2026 monthly net result; September 2026 crossed into profit.">
        <div style={{ height: 270 }}>
          <ResponsiveContainer>
            <ComposedChart data={monthly} margin={{ top: 14, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis dataKey="month" tick={{ fontSize: 10.5, fill: INK }} axisLine={{ stroke: '#B8BEC6' }} tickLine={false} interval={1} />
              <YAxis yAxisId="rev" tickFormatter={axisK} tick={{ fontSize: 11, fill: GRAY }} axisLine={false} tickLine={false} width={52} />
              <YAxis yAxisId="net" orientation="right" tickFormatter={axisK} tick={{ fontSize: 11, fill: GRAY }} axisLine={false} tickLine={false} width={56} domain={[-200000, 100000]} />
              <Tooltip formatter={(v: any, n: any) => [money(Number(v)), n === 'netK' ? 'Net result before D&A' : 'Revenue']} labelStyle={{ fontWeight: 700 }} contentStyle={tipStyle} cursor={{ fill: '#F3FAF4' }} />
              <ReferenceLine yAxisId="net" y={0} stroke={GREEN_DK} strokeDasharray="4 3" />
              <Bar yAxisId="rev" dataKey="revenue" radius={[4, 4, 0, 0]} maxBarSize={26}>
                {monthly.map((m, i) => <Cell key={i} fill={m.label.endsWith('26') ? GREEN : G2} />)}
              </Bar>
              <Line yAxisId="net" type="monotone" dataKey="netK" stroke={INK} strokeWidth={2} dot={{ r: 3, fill: INK }} connectNulls={false} activeDot={{ r: 5 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="grid sm:grid-cols-3 gap-3 mt-3">
          <div className="rounded-xl bg-[#F3FAF4] px-4 py-3"><p className="text-[18px] font-bold">{K(t.jul_oct_avg)} a month</p><p className="text-[12px] text-gray-600">July to October 2026 average revenue, {(t.jul_oct_avg / t.avg25).toFixed(1)}x the 2025 monthly average of {K(t.avg25)}</p></div>
          <div className="rounded-xl bg-[#F3FAF4] px-4 py-3"><p className="text-[18px] font-bold">{K(t.loss_mo_26)} a month</p><p className="text-[12px] text-gray-600">average net loss before D&A in 2026, down from {K(t.loss_mo_24)} a month in 2024</p></div>
          <div className="rounded-xl bg-[#F3FAF4] px-4 py-3"><p className="text-[18px] font-bold">+{money(t.sep_profit)}</p><p className="text-[12px] text-gray-600">September 2026 net result before D&A, the first profitable month in the 22 shown</p></div>
        </div>
      </Panel>

      {/* run-rate reset */}
      <Panel title="The cost base was reset: 2024 vs 2025 vs 2026 year to date" sub="Same management ledger in all three periods, before depreciation and amortization. Monthly averages.">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {([
            ['Gross margin', H.runrate.gm, (v: number) => pct(v, 1)],
            ['Rent per month', H.runrate.rent, (v: number) => K(v)],
            ['Interest per month', H.runrate.interest, (v: number) => K(v)],
            ['Net loss before D&A per month', H.runrate.loss, (v: number) => K(v)],
          ] as [string, { label: string; value: number }[], (v: number) => string][]).map(([title, data, fmt]) => (
            <div key={title}>
              <p className="text-[12.5px] font-semibold text-[#16261d] mb-1">{title}</p>
              <div style={{ height: 150 }}>
                <ResponsiveContainer>
                  <BarChart data={data} margin={{ top: 18, right: 4, left: 4, bottom: 0 }}>
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: INK }} axisLine={{ stroke: '#B8BEC6' }} tickLine={false} />
                    <YAxis hide domain={[0, (max: number) => max * 1.25]} />
                    <Tooltip formatter={(v: any) => [fmt(Number(v)), title]} contentStyle={tipStyle} cursor={{ fill: '#F3FAF4' }} />
                    <Bar dataKey="value" radius={[6, 6, 0, 0]} maxBarSize={44}>
                      {data.map((d, i) => <Cell key={i} fill={i === 0 ? G1 : i === 1 ? G2 : GREEN} />)}
                      <LabelList dataKey="value" position="top" formatter={(v: any) => fmt(Number(v))} style={{ fontSize: 11, fill: INK, fontWeight: 700 }} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      {/* capital + receivables */}
      <div className="grid lg:grid-cols-[1.4fr_1fr] gap-5">
        <Panel title="Capital invested, assets built and losses absorbed" sub="Per the federal returns, December 31 of each year. Paid-in capital funded the plant and the losses; the equipment is owned outright.">
          <div style={{ height: 220 }}>
            <ResponsiveContainer>
              <BarChart data={H.paid_in as any[]} margin={{ top: 16, right: 8, left: 0, bottom: 0 }} barGap={2}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: INK }} axisLine={{ stroke: '#B8BEC6' }} tickLine={false} />
                <YAxis tickFormatter={axisK} tick={{ fontSize: 11, fill: GRAY }} axisLine={false} tickLine={false} width={52} />
                <Tooltip formatter={(v: any, n: any) => [money(Number(v)), String(n)]} contentStyle={tipStyle} cursor={{ fill: '#F3FAF4' }} />
                <Legend wrapperStyle={{ fontSize: 11.5 }} itemSorter={null} formatter={legendText} />
                <Bar name="Paid-in capital" dataKey="paid_in" fill={GREEN} radius={[5, 5, 0, 0]} maxBarSize={26} />
                <Bar name="Fixed assets at cost" dataKey="fixed" fill={G1} radius={[5, 5, 0, 0]} maxBarSize={26} />
                <Bar name="Accumulated deficit" dataKey="deficit" fill={G2} radius={[5, 5, 0, 0]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Receivables are clean" sub={`$${arTotal.toLocaleString()} at November 20, 2026, about 29 days of 2026 sales.`}>
          <div className="space-y-2 mt-2">
            {H.ar.map((b, i) => (
              <div key={b.label} className="flex items-center gap-3 text-[12.5px]">
                <span className="w-24 text-gray-600">{b.label}</span>
                <div className="flex-1 h-5 bg-[#F3F6F4] rounded-md overflow-hidden"><div className="h-full rounded-md" style={{ width: `${Math.max(1.5, (b.value / arTotal) * 100)}%`, background: i < 2 ? GREEN : i < 4 ? G2 : G1 }} /></div>
                <span className="w-24 text-right font-semibold">{K(b.value)} <span className="text-gray-500 font-normal">({Math.round((b.value / arTotal) * 100)}%)</span></span>
              </div>
            ))}
          </div>
          <div className="rounded-xl bg-[#F3FAF4] px-4 py-3 mt-4"><p className="text-[18px] font-bold">{pct(t.ar_le30, 0)}</p><p className="text-[12px] text-gray-600">of receivables are current or under 30 days old. The two largest balances are national retail accounts that pay in 20 to 30 days.</p></div>
        </Panel>
      </div>

      {/* story */}
      <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-4">
        {H.story.map((s, i) => (
          <div key={s.k} className={`${card} p-4 border-t-4`} style={{ borderTopColor: i === 2 ? GREEN : i === 3 ? INK : G2 }}>
            <p className="text-[11px] font-bold tracking-[0.12em] text-[#1E8A05] uppercase">Chapter {i + 1}</p>
            <p className="text-[14.5px] font-bold mt-0.5">{s.k}</p>
            <p className="text-[12.5px] text-gray-700 mt-1.5 leading-relaxed">{s.t}</p>
          </div>
        ))}
      </div>
      <p className="text-[11.5px] text-gray-500">Historical figures are unaudited except where a filed federal return is cited; 2026 management figures are before depreciation and amortization. The 2027 and 2028 figures are management projections and forward-looking; see the Financial Forecast document for every assumption. Nothing on this page is an offer of securities or a commitment to lend or borrow.</p>
    </div>
  )
}
