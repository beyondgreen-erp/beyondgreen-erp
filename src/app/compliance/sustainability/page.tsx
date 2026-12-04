'use client'
export const dynamic = 'force-dynamic'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useState } from 'react'
import { ResponsiveContainer, BarChart, Bar, LineChart, Line, ComposedChart, XAxis, YAxis, Tooltip, CartesianGrid, Legend, PieChart, Pie, Cell } from 'recharts'
import { createSupabaseBrowserClient } from '@/lib/supabase'
import { SKU_KEYS, SusMonth, Settings, ErpMonth, computeTotals, periodsAvailable, inPeriod, missingFor, fmt, skuField, mergeWalmartFromErp, plantTotals } from '@/lib/sustainability'

const sb = createSupabaseBrowserClient()
const GREEN = '#00753A', DARK = '#0B3D2E', INK = '#1A1D2E', MUTED = '#6B7280'
const SKU_COLORS: Record<string, string> = { A24: '#0B3D2E', A48: '#00753A', F24: '#00A84F', F48: '#5CC97A', K48: '#B9E2C4', S24: '#1E5EFF', S48: '#7AA2FF' }
const legendText = (v: any) => <span style={{ color: INK }}>{v}</span>

function Tile({ label, value, sub, icon, tone }: { label: string; value: string; sub?: string; icon: string; tone?: 'good' | 'warn' | 'bad' }) {
  const color = tone === 'bad' ? '#C8102E' : tone === 'warn' ? '#B45309' : tone === 'good' ? GREEN : INK
  return (
    <div className="bg-white rounded-xl border border-[#E4E6EE] p-4">
      <div className="flex items-center gap-2 text-xs text-gray-500"><i className={`ti ${icon} text-base`} style={{ color }} />{label}</div>
      <div className="text-2xl font-bold mt-1.5" style={{ color }}>{value}</div>
      {sub && <div className="text-[11px] text-gray-500 mt-0.5 leading-snug">{sub}</div>}
    </div>
  )
}
function Card({ title, sub, children, right }: { title: string; sub?: string; children: any; right?: any }) {
  return (
    <div className="bg-white rounded-2xl border border-[#E4E6EE] p-4">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div><h2 className="font-semibold text-[#1A1D2E]">{title}</h2>{sub && <p className="text-xs text-gray-500">{sub}</p>}</div>
        {right}
      </div>
      {children}
    </div>
  )
}
function Bench({ label, ours, oursText, lowText, highText, pct, good }: { label: string; ours: string; oursText?: string; lowText: string; highText: string; pct: number; good: boolean }) {
  const p = Math.max(0, Math.min(100, pct))
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm"><span className="font-medium text-[#1A1D2E]">{label}</span><span className="font-bold" style={{ color: good ? GREEN : '#B45309' }}>{ours}</span></div>
      <div className="relative h-2 rounded-full bg-gradient-to-r from-[#B9E2C4] via-[#FDE68A] to-[#FCA5A5] mt-1.5">
        <div className="absolute -top-1 h-4 w-1.5 rounded-full bg-[#1A1D2E]" style={{ left: `calc(${p}% - 3px)` }} />
      </div>
      <div className="flex justify-between text-[10px] text-gray-400 mt-1"><span>{lowText}</span><span>{highText}</span></div>
      {oursText && <p className="text-[11px] text-gray-500 mt-0.5">{oursText}</p>}
    </div>
  )
}

const NUM_FIELDS: { key: keyof SusMonth; label: string; hint: string }[] = [
  { key: 'kwh', label: 'Grid electricity (kWh)', hint: 'SCE bill' },
  { key: 'water_ccf', label: 'Water (CCF)', hint: 'Utility bill, leave blank if no bill' },
  { key: 'propane_gal', label: 'Propane (gallons)', hint: 'Supplier invoice' },
  { key: 'propane_usd', label: 'Propane spend ($)', hint: 'If gallons unknown' },
  { key: 'resin_ia_lb', label: 'IA resin received (lb)', hint: 'Purchase records' },
  { key: 'resin_pla_lb', label: 'PLA resin received (lb)', hint: 'Purchase records' },
  { key: 'bottles_avoided', label: 'Bottles avoided (RO filter)', hint: 'Count' },
  { key: 'food_waste_lb', label: 'Food waste composted (lb)', hint: 'lb per day x days' },
  { key: 'corrugate_recycled_mt', label: 'Corrugate recycled off site (MT)', hint: 'Hauler ticket' },
  { key: 'mixed_recycling_mt', label: 'Mixed recycling off site (MT)', hint: 'Hauler ticket' },
]

export default function SustainabilityPage() {
  const [rawMonths, setRawMonths] = useState<SusMonth[]>([])
  const [erp, setErp] = useState<ErpMonth[]>([])
  const [settings, setSettings] = useState<Settings>({})
  const [requests, setRequests] = useState<any[]>([])
  const [period, setPeriod] = useState<string>('')
  const [err, setErr] = useState('')
  const [me, setMe] = useState('')
  const [form, setForm] = useState<Partial<SusMonth> | null>(null)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const [msg, setMsg] = useState('')

  async function load() {
    setErr('')
    const [a, b, c, u] = await Promise.all([
      sb.from('sus_months').select('*').order('month'),
      sb.from('sus_settings').select('key,value,note'),
      sb.from('sus_requests').select('*').order('sent_at', { ascending: false }).limit(12),
      sb.auth.getUser(),
    ])
    if (a.error) { setErr(a.error.message); return }
    setRawMonths((a.data || []) as SusMonth[])
    const s: Settings = {}; for (const r of (b.data || []) as any[]) s[r.key] = r.value
    setSettings(s)
    setRequests(c.data || [])
    setMe(u.data.user?.email || '')
    const start = (s.erp?.movements_start as string) || '2026-08-01'
    const end = new Date(); end.setUTCMonth(end.getUTCMonth() + 1)
    const { data: e } = await sb.rpc('sus_erp_months', { p_start: start, p_end: end.toISOString().slice(0, 10) })
    setErp(((e as ErpMonth[]) || []).filter(x => x.lines || x.walmart || x.ship))
  }
  useEffect(() => { load() }, [])

  const merged = useMemo(() => mergeWalmartFromErp(rawMonths, erp, (settings.erp?.walmart_entries_start as string) || '2026-10-19'), [rawMonths, erp, settings])
  const months = merged.months
  const periods = useMemo(() => periodsAvailable(months), [months])
  const cur = useMemo(() => periods.find(p => p.label === period) || periods.find(p => p.label === (settings.period?.label || '').slice(0, 6)) || periods[0], [periods, period, settings])
  const pm = useMemo(() => cur ? months.filter(m => inPeriod(m, cur)) : [], [months, cur])
  const t = useMemo(() => computeTotals(pm, settings), [pm, settings])
  const erpPm = useMemo(() => cur ? erp.filter(e => e.month >= cur.start && e.month <= cur.end) : [], [erp, cur])
  const plant = useMemo(() => plantTotals(erpPm, settings), [erpPm, settings])
  const erpCoverage = erpPm.filter(e => e.lines && e.lines.length).map(e => e.month)
  const prevLabel = cur ? `FY${Number(cur.label.slice(2)) - 1}` : ''
  const prev = settings.prior_years?.[prevLabel]
  const prevMonths = useMemo(() => { if (!cur) return []; const p = { start: `${Number(cur.start.slice(0, 4)) - 1}-10-01`, end: `${Number(cur.end.slice(0, 4)) - 1}-09-30` }; return months.filter(m => inPeriod(m, p)) }, [months, cur])
  const tPrev = useMemo(() => prevMonths.length ? computeTotals(prevMonths, settings) : null, [prevMonths, settings])
  const prevKwh = tPrev?.kwh || prev?.kwh, prevS2 = tPrev?.scope2Location || prev?.scope2_location, prevFiber = tPrev?.paperMt || prev?.fiber_mt, prevS1 = tPrev?.scope1 || prev?.scope1
  const lastMonth = useMemo(() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 10) }, [])
  const lastRow = months.find(m => m.month === lastMonth)
  const missing = missingFor(lastRow)
  const bm = settings.benchmarks || {}; const cm = settings.carbon_market || {}
  const openItems: { text: string; done?: boolean }[] = settings.open_items || []

  const monthly = pm.map(m => ({ name: fmt.month(m.month), ...Object.fromEntries(SKU_KEYS.map(k => [k, m[skuField(k)]])), total: m.srps_total, kwh: m.kwh || 0, perSrp: m.srps_total && m.kwh ? Math.round((m.kwh / m.srps_total) * 100) / 100 : null, water: m.water_ccf || 0 }))
  const scopeData = [
    { name: 'Scope 1', value: t.scope1, fill: '#B45309' },
    { name: 'Scope 2 (location)', value: t.scope2Location, fill: '#1E5EFF' },
    { name: 'Scope 3 Cat 1 resin', value: t.cat1Ia + t.cat1Pla, fill: DARK },
    { name: 'Scope 3 Cat 1 paper', value: t.cat1Paper, fill: '#00A84F' },
    { name: 'Scope 3 Cat 3', value: t.scope3Cat3, fill: '#9CA3AF' },
  ]
  const fiberPie = [{ name: 'Recycled fiber', value: t.recycledMt, fill: GREEN }, { name: 'FSC virgin fiber', value: t.fscMt, fill: '#B9E2C4' }, { name: 'Non-certified virgin', value: Math.max(0, t.virginMt - t.fscMt), fill: '#FCA5A5' }].filter(x => x.value > 0.001)
  const compare = [
    { name: 'beyondGREEN (IA + PLA)', value: t.ourResinMt, fill: GREEN },
    { name: 'Same cutlery in PP', value: t.ppMt, fill: '#9CA3AF' },
    { name: 'Same cutlery in PS', value: t.psMt, fill: '#6B7280' },
  ]
  const yoy = [
    { name: 'Electricity (MWh)', prev: prevKwh ? prevKwh / 1000 : 0, cur: t.kwh / 1000 },
    { name: 'Scope 1 (MT)', prev: prevS1 || 0, cur: t.scope1 },
    { name: 'Scope 2 (MT)', prev: prevS2 || 0, cur: t.scope2Location },
    { name: 'Paper (MT)', prev: prevFiber || 0, cur: t.paperMt },
  ]
  const molLow = Number(bm.molding_kwh_per_kg_low || 1.5), molHigh = Number(bm.molding_kwh_per_kg_high || 3.5)

  function openForm(month?: string) {
    const m = month || lastMonth
    const row = months.find(x => x.month === m)
    setForm(row ? { ...row } : { month: m } as any)
  }
  async function saveForm() {
    if (!form?.month) return
    setSaving(true); setMsg('')
    const row: any = { ...form, entered_by: me, updated_at: new Date().toISOString() }
    delete row.srps_total
    for (const k of Object.keys(row)) if (row[k] === '') row[k] = null
    const { error } = await sb.from('sus_months').upsert(row, { onConflict: 'month' })
    setSaving(false)
    if (error) { setMsg('Could not save: ' + error.message); return }
    setForm(null); setMsg(`Saved ${fmt.month(form.month)}.`); load()
  }
  async function toggleItem(i: number) {
    const items = openItems.map((x, j) => j === i ? { ...x, done: !x.done } : x)
    setSettings({ ...settings, open_items: items })
    await sb.from('sus_settings').upsert({ key: 'open_items', value: items, updated_at: new Date().toISOString() })
  }
  async function sendRequest(preview: boolean) {
    setSending(true); setMsg('')
    try {
      const r = await fetch('/api/sustainability/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ preview }) })
      const j = await r.json()
      setMsg(j.error ? 'Could not send: ' + j.error : preview ? `Preview sent to ${me}.` : `Request sent to ${j.to} (cc ${(j.cc || []).join(', ')}).`)
      load()
    } finally { setSending(false) }
  }

  if (err) return <div className="p-6 text-sm text-red-600">Could not load sustainability data: {err}</div>
  if (!cur) return <div className="p-6 text-sm text-gray-400">Loading sustainability data…</div>

  return (
    <div className="min-h-screen pb-10" style={{ background: '#F5F6FA' }}>
      <div className="rounded-2xl p-5 sm:p-6 mb-4 text-white" style={{ background: 'linear-gradient(135deg,#0B3D2E 0%,#00753A 55%,#00A84F 100%)' }}>
        <div className="flex flex-col md:flex-row md:items-start gap-4">
          <div className="flex-1 min-w-0">
            <p className="text-xs uppercase tracking-widest text-white/70">Compliance · Sustainability portal · Walmart Project Gigaton</p>
            <h1 className="text-2xl sm:text-3xl font-bold mt-1">{fmt.int(t.srps)} shelf-ready cases, {fmt.n1(t.scope12)} MT CO2e, 0 MT plastic packaging</h1>
            <p className="text-sm text-white/85 mt-1">{cur.label}: {fmt.month(cur.start)} to {fmt.month(cur.end)} · {pm.filter(m => m.srps_total > 0).length} of 12 months with production data · {fmt.int(t.packs)} consumer packs · {fmt.n1(t.paperMt)} MT fiber packaging, {fmt.pct(t.recycledShare)} recycled{merged.erpMonths.size ? ` · ${merged.erpMonths.size} month${merged.erpMonths.size > 1 ? 's' : ''} of SRPs read live from the ERP Walmart board` : ''}</p>
            <div className="flex flex-wrap gap-2 mt-3 items-center">
              <select value={cur.label} onChange={e => setPeriod(e.target.value)} className="text-xs font-semibold bg-white/15 hover:bg-white/25 px-3 py-1.5 rounded-lg text-white outline-none">
                {periods.map(p => <option key={p.label} value={p.label} className="text-black">{p.label} ({fmt.month(p.start)} to {fmt.month(p.end)})</option>)}
              </select>
              <button onClick={() => openForm()} className="text-xs font-semibold bg-white text-[#0B3D2E] px-3 py-1.5 rounded-lg">+ Enter monthly data</button>
              <button onClick={() => sendRequest(false)} disabled={sending} className="text-xs font-semibold bg-white/15 hover:bg-white/25 px-3 py-1.5 rounded-lg">{sending ? 'Sending…' : 'Send data request to Dhanush now'}</button>
              <button onClick={() => sendRequest(true)} disabled={sending} className="text-xs font-semibold bg-white/15 hover:bg-white/25 px-3 py-1.5 rounded-lg">Preview request to me</button>
              <button onClick={load} className="text-xs font-semibold bg-white/15 hover:bg-white/25 px-3 py-1.5 rounded-lg"><i className="ti ti-refresh" /> Refresh</button>
            </div>
            {msg && <p className="text-xs mt-2 bg-white/15 inline-block px-2 py-1 rounded">{msg}</p>}
          </div>
          <div className="bg-white/10 rounded-xl p-3 text-xs md:w-72">
            <p className="font-semibold">Last month ({fmt.month(lastMonth)}): {missing.length ? `${missing.length} inputs still missing` : 'complete'}</p>
            {missing.length > 0 && <ul className="mt-1 space-y-0.5 text-white/85 list-disc pl-4">{missing.slice(0, 4).map(x => <li key={x}>{x}</li>)}{missing.length > 4 && <li>and {missing.length - 4} more</li>}</ul>}
            <p className="mt-2 text-white/70">The ERP emails Dhanush on the 1st of each month (cc Finance, Rudy, Veejay) with this list.</p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-4">
        <Tile icon="ti-box" label="SRPs produced" value={fmt.int(t.srps)} sub={`${fmt.int(t.packs)} consumer packs · ${fmt.int(t.pieces / 1e6)}M pieces`} />
        <Tile icon="ti-bolt" label="Grid electricity" value={`${fmt.int(t.kwh / 1000)} MWh`} sub={`${fmt.n2(t.kwhPerSrp)} kWh per SRP${prevKwh ? ` · ${t.kwh >= prevKwh ? '+' : ''}${Math.round((t.kwh / prevKwh - 1) * 100)}% vs ${prevLabel}` : ''}`} tone={prevKwh && t.kwh > prevKwh * 1.1 ? 'warn' : undefined} />
        <Tile icon="ti-flame" label="Scope 1 + 2" value={`${fmt.n1(t.scope12)} MT`} sub={`Scope 1 ${fmt.n2(t.scope1)} · Scope 2 ${fmt.n1(t.scope2Location)} location / ${fmt.n1(t.scope2Market)} market · site-wide, all customers`} />
        <Tile icon="ti-recycle" label="Recycled content" value={fmt.pct(t.recycledShare)} sub={`${fmt.n1(t.recycledMt)} of ${fmt.n1(t.paperMt)} MT fiber · 0 MT plastic`} tone="good" />
        <Tile icon="ti-droplet" label="Water" value={`${fmt.int(t.waterGal / 1000)}k gal`} sub={`${fmt.n1(t.waterCcf)} CCF metered`} />
        <Tile icon="ti-leaf" label="Avoided vs plastic" value={`${fmt.int(t.avoidedVsPp)} to ${fmt.int(t.avoidedVsPs)} MT`} sub="CO2e avoided vs PP and PS cutlery, estimate" tone="good" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 mb-4">
        <Card title="Monthly production by SKU" sub="Shelf-ready cases (SRPs). Source: monday.com dashboards and shift boards until the ERP Walmart board is the system of record.">
          <div style={{ height: 260 }}>
            <ResponsiveContainer><BarChart data={monthly}><CartesianGrid strokeDasharray="3 3" stroke="#EEF0F4" /><XAxis dataKey="name" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} /><Tooltip /><Legend wrapperStyle={{ fontSize: 11 }} itemSorter={null} formatter={legendText} />
              {SKU_KEYS.map(k => <Bar key={k} dataKey={k} stackId="a" fill={SKU_COLORS[k]} />)}
            </BarChart></ResponsiveContainer>
          </div>
        </Card>
        <Card title="Electricity and energy intensity" sub="kWh from the SCE bill and kWh per SRP. Intensity falls when production is steady and rises in low-volume months.">
          <div style={{ height: 260 }}>
            <ResponsiveContainer><ComposedChart data={monthly}><CartesianGrid strokeDasharray="3 3" stroke="#EEF0F4" /><XAxis dataKey="name" tick={{ fontSize: 11 }} /><YAxis yAxisId="l" tick={{ fontSize: 11 }} /><YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11 }} /><Tooltip /><Legend wrapperStyle={{ fontSize: 11 }} itemSorter={null} formatter={legendText} />
              <Bar yAxisId="l" dataKey="kwh" name="kWh" fill="#1E5EFF" radius={[4, 4, 0, 0]} /><Line yAxisId="r" dataKey="perSrp" name="kWh per SRP" stroke="#B45309" strokeWidth={2} dot={{ r: 3 }} connectNulls />
            </ComposedChart></ResponsiveContainer>
          </div>
        </Card>
        <Card title="Greenhouse gas footprint" sub={`MT CO2e for ${cur.label}. Scope 2 uses EPA eGRID CAMX; Scope 3 Cat 1 covers purchased resin and fiber packaging (IA factor provisional).`}>
          <div style={{ height: 240 }}>
            <ResponsiveContainer><BarChart data={scopeData} layout="vertical" margin={{ left: 40 }}><CartesianGrid strokeDasharray="3 3" stroke="#EEF0F4" /><XAxis type="number" tick={{ fontSize: 11 }} /><YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 11 }} /><Tooltip formatter={(v: any) => `${fmt.n1(Number(v))} MT`} />
              <Bar dataKey="value" name="MT CO2e" radius={[0, 4, 4, 0]}>{scopeData.map((d, i) => <Cell key={i} fill={d.fill} />)}</Bar>
            </BarChart></ResponsiveContainer>
          </div>
          <p className="text-xs text-gray-500">Total {fmt.n1(t.total)} MT CO2e: Scope 1 + 2 {fmt.n1(t.scope12)}, Scope 3 {fmt.n1(t.scope3Cat1 + t.scope3Cat3)}. Per SRP: {fmt.n2(t.co2PerSrpKg)} kg (Scope 1 + 2).</p>
        </Card>
        <Card title="Fiber packaging" sub="Where the paper comes from. Walmart asks for recycled share and FSC Chain of Custody on virgin fiber.">
          <div className="flex items-center gap-4">
            <div style={{ height: 200, width: 200 }}>
              <ResponsiveContainer><PieChart><Pie data={fiberPie} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={2}>{fiberPie.map((d, i) => <Cell key={i} fill={d.fill} />)}</Pie><Tooltip formatter={(v: any) => `${fmt.n1(Number(v))} MT`} /></PieChart></ResponsiveContainer>
            </div>
            <div className="text-sm space-y-1.5 flex-1">
              <div className="flex justify-between"><span className="text-gray-600">Consumer packs (paperboard)</span><b>{fmt.n1(t.packMt)} MT</b></div>
              <div className="flex justify-between"><span className="text-gray-600">SRP corrugated cases</span><b>{fmt.n1(t.caseMt)} MT</b></div>
              <div className="flex justify-between"><span className="text-gray-600">Recycled fiber</span><b style={{ color: GREEN }}>{fmt.n1(t.recycledMt)} MT ({fmt.pct(t.recycledShare)})</b></div>
              <div className="flex justify-between"><span className="text-gray-600">FSC virgin fiber</span><b>{fmt.n1(t.fscMt)} MT</b></div>
              <div className="flex justify-between"><span className="text-gray-600">Plastic packaging</span><b style={{ color: GREEN }}>0 MT</b></div>
              <div className="flex justify-between"><span className="text-gray-600">Recyclable</span><b>100%</b></div>
            </div>
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 mb-4">
        <Card title="Where we stand in the market" sub="beyondGREEN against conventional plastic cutlery and industry ranges. Benchmarks are approximate and listed in Settings.">
          <div className="space-y-4">
            <Bench label="Resin footprint per period" ours={`${fmt.int(t.ourResinMt)} MT CO2e`} oursText={`Same ${fmt.int(t.resinMt)} MT of cutlery in PP: ${fmt.int(t.ppMt)} MT, in PS: ${fmt.int(t.psMt)} MT`} lowText="Compostable" highText="Polystyrene" pct={t.psMt ? (t.ourResinMt / t.psMt) * 100 : 0} good />
            <Bench label="Molding energy" ours={`${fmt.n2(t.kwhPerKgResin)} kWh per kg`} oursText={`Injection molding industry range ${molLow} to ${molHigh} kWh per kg`} lowText={`${molLow}`} highText={`${molHigh}`} pct={((t.kwhPerKgResin - molLow) / (molHigh - molLow)) * 100} good={t.kwhPerKgResin <= (molLow + molHigh) / 2} />
            <Bench label="Recycled content in packaging" ours={fmt.pct(t.recycledShare)} oursText={`Industry average corrugate about ${fmt.pct(Number(bm.industry_corrugate_recycled || 0.5))}, paperboard about ${fmt.pct(Number(bm.industry_paperboard_recycled || 0.35))}`} lowText="100%" highText="0%" pct={(1 - t.recycledShare) * 100} good={t.recycledShare >= 0.5} />
            <Bench label="Plastic in packaging" ours="0 g per pack" oursText={`A typical plastic cutlery pack carries about ${bm.plastic_cutlery_pack_plastic_g || 4} g of film or clamshell: ${fmt.n1(t.plasticPackAvoidedMt)} MT avoided this period`} lowText="0 g" highText={`${bm.plastic_cutlery_pack_plastic_g || 4} g`} pct={0} good />
          </div>
        </Card>
        <Card title="Carbon credits: what the numbers are worth" sub={`Reference prices as of ${cm.as_of || 'today'}: avoidance credits about $${cm.avoidance_usd_per_t || 7}/t, high-quality removals about $${cm.removal_usd_per_t || 26}/t, RECs about $${cm.rec_usd_per_mwh || 4}/MWh.`}>
          <div className="space-y-3 text-sm">
            <div className="rounded-xl bg-[#E9F5EE] p-3">
              <p className="text-xs text-gray-600">Emissions avoided by making cutlery from IA and PLA instead of plastic</p>
              <p className="text-xl font-bold" style={{ color: DARK }}>{fmt.int(t.avoidedVsPp)} to {fmt.int(t.avoidedVsPs)} MT CO2e per year</p>
              <p className="text-xs text-gray-600">Credit-equivalent value {fmt.usd(t.creditValueLow)} (avoidance price) to {fmt.usd(t.creditValueHigh)} (removal price)</p>
            </div>
            <div className="rounded-xl bg-[#EEF4FF] p-3">
              <p className="text-xs text-gray-600">Cost to make Scope 1 + 2 neutral this period</p>
              <p className="text-xl font-bold" style={{ color: '#1E5EFF' }}>{fmt.usd(t.neutralCost)}</p>
              <p className="text-xs text-gray-600">RECs for {fmt.int(t.kwh / 1000)} MWh ({fmt.usd(t.recCost)}) takes market-based Scope 2 to about 0 and answers Walmart Nature Q5 Yes; offsets for {fmt.n2(t.scope1)} MT Scope 1 ({fmt.usd(t.offsetScope1Cost)}).</p>
            </div>
            <p className="text-[11px] text-gray-500">Avoided emissions from product substitution are a sales and reporting claim, not issuable credits: a registered methodology and third-party verification would be needed to sell them. Figures scale with the resin volume entered each month.</p>
          </div>
        </Card>
        <Card title={`Year over year: ${prevLabel} to ${cur.label}`} sub={tPrev ? 'Both periods from monthly data in the ERP.' : `${prevLabel} from the Walmart portal Last Year values; earlier years had reporting errors that were corrected this cycle.`}>
          <div style={{ height: 220 }}>
            <ResponsiveContainer><BarChart data={yoy}><CartesianGrid strokeDasharray="3 3" stroke="#EEF0F4" /><XAxis dataKey="name" tick={{ fontSize: 10 }} /><YAxis tick={{ fontSize: 11 }} /><Tooltip formatter={(v: any) => fmt.n1(Number(v))} /><Legend wrapperStyle={{ fontSize: 11 }} itemSorter={null} formatter={legendText} />
              <Bar dataKey="prev" name={prevLabel} fill="#B9E2C4" radius={[4, 4, 0, 0]} /><Bar dataKey="cur" name={cur.label} fill={GREEN} radius={[4, 4, 0, 0]} />
            </BarChart></ResponsiveContainer>
          </div>
          <p className="text-xs text-gray-500">Electricity {prevKwh ? `${t.kwh >= prevKwh ? '+' : ''}${Math.round((t.kwh / prevKwh - 1) * 100)}%` : 'n/a'} · Scope 2 {prevS2 ? `${t.scope2Location >= prevS2 ? '+' : ''}${Math.round((t.scope2Location / prevS2 - 1) * 100)}%` : 'n/a'} · Paper {prevFiber ? `${Math.round((t.paperMt / prevFiber - 1) * 100)}%` : 'n/a'}</p>
        </Card>
      </div>

      {/* Whole plant from the ERP */}
      <div className="bg-white rounded-2xl border border-[#E4E6EE] p-4 mb-4">
        <div className="mb-3">
          <h2 className="font-semibold text-[#1A1D2E]">Whole plant, straight from the ERP (all customers)</h2>
          <p className="text-xs text-gray-500">Every production posting (bags, straws, cutlery for every customer, molding) turned into kilograms with the piece weights and BOM recipes, plus shipped value by customer. Covers {erpCoverage.length ? `${fmt.month(erpCoverage[0])} to ${fmt.month(erpCoverage[erpCoverage.length - 1])}` : 'no months yet'} of {cur.label}; months before the ERP went live are only in the Walmart dashboards above.</p>
        </div>
        {!erpPm.length ? <p className="text-sm text-gray-400">No ERP postings in this period.</p> : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-4">
              <Tile icon="ti-weight" label="Finished goods made" value={`${fmt.n1(plant.fgKg / 1000)} MT`} sub={`${plant.lines.length} product lines`} />
              <Tile icon="ti-droplet-half-2" label="Resin in those goods" value={`${fmt.n1(plant.resinKg / 1000)} MT`} sub={`${fmt.pct(plant.recycledShare)} regrind (recycled)`} tone="good" />
              <Tile icon="ti-cloud" label="Scope 3 Cat 1, plant" value={`${fmt.n1(plant.scope3Cat1)} MT CO2e`} sub="Resin by family x factor" />
              <Tile icon="ti-building-store" label="Walmart share of sales" value={fmt.pct(plant.wmShare)} sub={`${fmt.usd(plant.wmValue)} of ${fmt.usd(plant.totalValue)} shipped · Climate Footprint Q4`} tone="good" />
              <Tile icon="ti-truck" label="Shipments" value={fmt.int(plant.shipments)} sub={`${plant.customers.length}+ customers`} />
              <Tile icon="ti-alert-circle" label="SKUs missing a weight" value={String(plant.lines.reduce((a, l) => a + l.missing.length, 0))} sub="Add the weight on the Inventory board" tone={plant.lines.some(l => l.missing.length) ? 'warn' : 'good'} />
            </div>
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
              <div>
                <p className="text-sm font-semibold text-[#1A1D2E] mb-1">Production by line (kg per month)</p>
                <div style={{ height: 220 }}>
                  <ResponsiveContainer><BarChart data={erpPm.map(e => ({ name: fmt.month(e.month), ...Object.fromEntries((e.lines || []).map(l => [l.line, l.kg])) }))}><CartesianGrid strokeDasharray="3 3" stroke="#EEF0F4" /><XAxis dataKey="name" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} /><Tooltip formatter={(v: any) => `${fmt.int(Number(v))} kg`} /><Legend wrapperStyle={{ fontSize: 10 }} itemSorter={null} formatter={legendText} />
                    {plant.lines.map((l, i) => <Bar key={l.line} dataKey={l.line} stackId="a" fill={['#0B3D2E', '#00A84F', '#1E5EFF', '#B45309', '#7AA2FF', '#9CA3AF'][i % 6]} />)}
                  </BarChart></ResponsiveContainer>
                </div>
              </div>
              <div>
                <p className="text-sm font-semibold text-[#1A1D2E] mb-1">Resin by family (kg per month, from the BOM)</p>
                <div style={{ height: 220 }}>
                  <ResponsiveContainer><BarChart data={erpPm.map(e => ({ name: fmt.month(e.month), ...Object.fromEntries((e.resin || []).map(r => [r.family, r.kg])) }))}><CartesianGrid strokeDasharray="3 3" stroke="#EEF0F4" /><XAxis dataKey="name" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} /><Tooltip formatter={(v: any) => `${fmt.int(Number(v))} kg`} /><Legend wrapperStyle={{ fontSize: 10 }} itemSorter={null} formatter={legendText} />
                    {plant.resinRows.map((r, i) => <Bar key={r.family} dataKey={r.family} stackId="a" fill={['#0B3D2E', '#00753A', '#5CC97A', '#B9E2C4', '#1E5EFF', '#B45309', '#9CA3AF'][i % 7]} />)}
                  </BarChart></ResponsiveContainer>
                </div>
              </div>
              <div className="text-xs">
                <p className="text-sm font-semibold text-[#1A1D2E] mb-1">Shipped value by customer, {cur.label}</p>
                <table className="w-full"><tbody>
                  {plant.customers.map(c => <tr key={c.name} className="border-b border-[#F3F4F8]"><td className="py-1 pr-2 truncate max-w-[200px]">{c.name}</td><td className="py-1 text-right font-semibold">{fmt.usd(c.value)}</td><td className="py-1 pl-2 text-right text-gray-500">{fmt.pct(plant.totalValue ? c.value / plant.totalValue : 0)}</td></tr>)}
                </tbody></table>
                <p className="text-sm font-semibold text-[#1A1D2E] mt-3 mb-1">Components consumed, {cur.label}</p>
                <table className="w-full"><tbody>
                  {plant.packaging.map(p => <tr key={p.kind} className="border-b border-[#F3F4F8]"><td className="py-1 pr-2">{p.kind}</td><td className="py-1 text-right font-semibold">{fmt.int(p.units)}</td></tr>)}
                </tbody></table>
                {plant.lines.some(l => l.missing.length) && <p className="mt-2 text-amber-700">No piece weight yet: {plant.lines.flatMap(l => l.missing).join(', ')}. These count in units and pieces but not in kilograms until a weight is added on the Inventory board.</p>}
              </div>
            </div>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-gray-500 text-left border-b border-[#EEF0F4]"><th className="py-1.5 pr-2">Line</th><th className="pr-2 text-right">Units</th><th className="pr-2 text-right">Pieces</th><th className="pr-2 text-right">kg</th><th className="pr-2 text-right">Share of mass</th></tr></thead>
                <tbody>{plant.lines.map(l => <tr key={l.line} className="border-b border-[#F3F4F8]"><td className="py-1.5 pr-2 font-semibold">{l.line}</td><td className="pr-2 text-right">{fmt.int(l.units)}</td><td className="pr-2 text-right">{fmt.int(l.pieces)}</td><td className="pr-2 text-right">{fmt.int(l.kg)}</td><td className="pr-2 text-right">{fmt.pct(plant.fgKg ? l.kg / plant.fgKg : 0)}</td></tr>)}</tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 mb-4">
        <Card title="Water" sub="Metered use by bill month (CCF). Bills are irregular; the closed-loop process water is not metered yet.">
          <div style={{ height: 200 }}>
            <ResponsiveContainer><BarChart data={monthly.filter(m => m.water)}><CartesianGrid strokeDasharray="3 3" stroke="#EEF0F4" /><XAxis dataKey="name" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} /><Tooltip /><Bar dataKey="water" name="CCF" fill="#1E5EFF" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer>
          </div>
          <p className="text-xs text-gray-500">{fmt.n1(t.waterCcf)} CCF = {fmt.int(t.waterGal)} gallons this period{prev?.water_ccf ? ` vs ${prev.water_ccf} CCF in ${prevLabel}` : ''}.</p>
        </Card>
        <Card title="Waste diverted and avoided" sub="Entries for the Walmart waste calculators. Only on-site activity with records is claimed.">
          <div className="text-sm space-y-2">
            <div className="flex justify-between"><span className="text-gray-600">Single-use bottles avoided (RO filter)</span><b>{fmt.int(t.bottles)} = {fmt.n2(t.bottlesMt)} MT plastic</b></div>
            <div className="flex justify-between"><span className="text-gray-600">Food waste composted on site</span><b>{fmt.n2(t.foodWasteMt)} MT</b></div>
            <div className="flex justify-between"><span className="text-gray-600">Corrugate recycled off site (inbound boxes)</span><b>{t.corrugateRecycledMt ? `${fmt.n2(t.corrugateRecycledMt)} MT` : 'needs hauler records'}</b></div>
            <div className="flex justify-between"><span className="text-gray-600">Mixed recycling off site</span><b>{t.mixedRecyclingMt ? `${fmt.n2(t.mixedRecyclingMt)} MT` : 'needs hauler records'}</b></div>
            <div className="flex justify-between"><span className="text-gray-600">Packaging recycled content (Nature Q9)</span><b>{fmt.n1(t.recycledMt)} MT</b></div>
            <p className="text-[11px] text-gray-500 pt-1">Do not enter the {fmt.n1(t.caseMt)} MT of outbound SRP cases as recycled waste; they are already credited as recycled content.</p>
          </div>
        </Card>
        <Card title="Walmart submission checklist" sub="Open items from the 2026 reporting summary. Tick them off as they are settled.">
          <ul className="space-y-1.5 text-sm">
            {openItems.map((it, i) => (
              <li key={i} className="flex gap-2 items-start"><input type="checkbox" checked={!!it.done} onChange={() => toggleItem(i)} className="mt-1" /><span className={it.done ? 'line-through text-gray-400' : 'text-[#1A1D2E]'}>{it.text}</span></li>
            ))}
            {!openItems.length && <li className="text-gray-400">No open items.</li>}
          </ul>
        </Card>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2">
          <Card title="Monthly data" sub="Click a month to edit. Period totals feed every chart above." right={<button onClick={() => openForm()} className="text-xs font-semibold text-white px-3 py-1.5 rounded-lg" style={{ background: GREEN }}>+ Enter monthly data</button>}>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-gray-500 text-left border-b border-[#EEF0F4]"><th className="py-1.5 pr-2">Month</th><th className="pr-2 text-right">SRPs</th><th className="pr-2 text-right">kWh</th><th className="pr-2 text-right">Water CCF</th><th className="pr-2 text-right">Propane</th><th className="pr-2 text-right">IA lb</th><th className="pr-2 text-right">PLA lb</th><th className="pr-2 text-right">Bottles</th><th className="pr-2 text-right">Food lb</th><th className="pr-2">Source</th><th>By</th></tr></thead>
                <tbody>
                  {pm.map(m => (
                    <tr key={m.month} onClick={() => openForm(m.month)} className="border-b border-[#F3F4F8] hover:bg-[#F5F6FA] cursor-pointer">
                      <td className="py-1.5 pr-2 font-semibold">{fmt.month(m.month)}{merged.erpMonths.has(m.month) && <span className="ml-1 text-[9px] font-bold px-1 rounded bg-[#E9F5EE] text-[#00753A]" title="SRPs come from the ERP Walmart board">ERP{merged.partial.has(m.month) ? " partial" : ""}</span>}</td><td className="pr-2 text-right">{fmt.int(m.srps_total)}</td><td className="pr-2 text-right">{m.kwh == null ? <span className="text-red-500">missing</span> : fmt.int(m.kwh)}</td><td className="pr-2 text-right">{m.water_ccf == null ? '-' : m.water_ccf}</td><td className="pr-2 text-right">{m.propane_gal != null ? `${fmt.n1(m.propane_gal)} gal` : m.propane_usd != null ? fmt.usd(m.propane_usd) : '-'}</td><td className="pr-2 text-right">{m.resin_ia_lb == null ? '-' : fmt.int(m.resin_ia_lb)}</td><td className="pr-2 text-right">{m.resin_pla_lb == null ? '-' : fmt.int(m.resin_pla_lb)}</td><td className="pr-2 text-right">{m.bottles_avoided ?? '-'}</td><td className="pr-2 text-right">{m.food_waste_lb ?? '-'}</td><td className="pr-2 text-gray-500 max-w-[180px] truncate">{m.production_source || ''}</td><td className="text-gray-500">{(m.entered_by || '').split('@')[0]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
        <Card title="Monthly data requests" sub="Sent by the ERP from erp@beyondgreenbiotech.com on the 1st of each month.">
          <ul className="text-xs space-y-1.5">
            {requests.map(r => <li key={r.id} className="flex justify-between gap-2"><span className="text-gray-600">{new Date(r.sent_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · for {r.for_month ? fmt.month(r.for_month) : '-'}</span><span className={r.status === 'sent' ? 'text-[#00753A] font-semibold' : 'text-red-500'}>{r.status}{r.note ? ` · ${r.note}` : ''}</span></li>)}
            {!requests.length && <li className="text-gray-400">No requests sent yet.</li>}
          </ul>
          <p className="text-[11px] text-gray-500 mt-3">To: {settings.contacts?.to} · Cc: {(settings.contacts?.cc || []).join(', ')}</p>
        </Card>
      </div>

      <p className="text-[11px] text-gray-400 mt-4">Method: GHG Protocol. Scope 2 location-based EPA eGRID2023 CAMX {settings.factors?.grid_lb_per_mwh_location} lb CO2e/MWh; market-based SCE 2025 Power Content Label {settings.factors?.grid_lb_per_mwh_market} lb/MWh; propane {settings.factors?.propane_kg_co2_per_gal} kg CO2/gal (EPA Emission Factors Hub). Resin factors: IA {settings.factors?.resin_ia_kgco2e_per_kg} (provisional), PLA {settings.factors?.resin_pla_kgco2e_per_kg}, paper {settings.factors?.paper_kgco2e_per_kg} kg CO2e per kg. Plastic baselines PP {bm.pp_resin_kgco2e_per_kg}, PS {bm.ps_resin_kgco2e_per_kg} kg CO2e per kg (published eco-profiles, cradle to gate). Carbon prices: {cm.source}.</p>

      {form && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4" onClick={() => setForm(null)}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl p-5 max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-bold text-lg text-[#1A1D2E]">Monthly sustainability data</h2>
              <input type="month" value={String(form.month || '').slice(0, 7)} onChange={e => setForm({ ...(months.find(m => m.month === e.target.value + '-01') || {}), month: e.target.value + '-01' } as any)} className="border rounded-lg px-2 py-1 text-sm" />
            </div>
            <p className="text-xs text-gray-500 mb-3">SRPs are shelf-ready cases by Walmart SKU. Leave a field blank if the number is not known yet; the charts treat blank as missing, not zero.</p>
            <div className="grid grid-cols-4 sm:grid-cols-7 gap-2 mb-3">
              {SKU_KEYS.map(k => <label key={k} className="text-xs"><span className="block text-gray-500 font-semibold">{k} SRPs</span><input type="number" value={(form as any)[skuField(k)] ?? ''} onChange={e => setForm({ ...form, [skuField(k)]: e.target.value === '' ? 0 : Number(e.target.value) })} className="w-full border rounded-lg px-2 py-1.5" /></label>)}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-3">
              {NUM_FIELDS.map(f => <label key={String(f.key)} className="text-xs"><span className="block text-gray-500 font-semibold">{f.label}</span><input type="number" step="any" value={(form as any)[f.key] ?? ''} onChange={e => setForm({ ...form, [f.key]: e.target.value === '' ? null : Number(e.target.value) })} className="w-full border rounded-lg px-2 py-1.5" /><span className="text-[10px] text-gray-400">{f.hint}</span></label>)}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
              <label className="text-xs"><span className="block text-gray-500 font-semibold">Production source</span><input value={form.production_source ?? ''} onChange={e => setForm({ ...form, production_source: e.target.value })} placeholder="e.g. ERP Walmart board, shift board" className="w-full border rounded-lg px-2 py-1.5" /></label>
              <label className="text-xs"><span className="block text-gray-500 font-semibold">Notes</span><input value={form.notes ?? ''} onChange={e => setForm({ ...form, notes: e.target.value })} className="w-full border rounded-lg px-2 py-1.5" /></label>
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setForm(null)} className="px-4 py-2 text-sm rounded-lg border border-gray-200">Cancel</button>
              <button onClick={saveForm} disabled={saving} className="px-4 py-2 text-sm rounded-lg text-white font-semibold" style={{ background: GREEN }}>{saving ? 'Saving…' : 'Save month'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
