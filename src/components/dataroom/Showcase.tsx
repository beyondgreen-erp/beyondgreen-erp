'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Investor showcase: where we ship (US heat map), newest customers with logos, news about
 * beyondGREEN (approved by the team first) and certifications.
 */
import { useEffect, useMemo, useState } from 'react'
import { ComposableMap, Geographies, Geography } from 'react-simple-maps'

const GEO = 'https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/states-10m.json'
const card = 'bg-white rounded-2xl border border-[#E3E8E5] shadow-sm'
const RAMP = ['#E8F5E1', '#BFE6AD', '#8FD173', '#5DB93F', '#2E9A1C', '#0B6B3F']
const day = (d?: string | null) => d ? new Date(d.length === 10 ? d + 'T12:00:00Z' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
const monthYear = (d?: string | null) => d ? new Date(d.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : ''

function Tile({ value, label }: { value: string; label: string }) {
  return <div className={`${card} px-4 py-3.5`}><p className="text-[22px] font-bold tabular-nums text-[#16261d]">{value}</p><p className="text-[12px] text-gray-600 mt-1">{label}</p></div>
}

function Logo({ name, src }: { name: string; src?: string | null }) {
  const [bad, setBad] = useState(!src)
  const initials = name.replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase()
  return bad
    ? <div className="w-14 h-14 rounded-xl bg-[#E7F3EC] text-[#0b6b3f] font-bold text-[18px] flex items-center justify-center">{initials || '•'}</div>
    // eslint-disable-next-line @next/next/no-img-element
    : <img src={src as string} alt={name} className="w-14 h-14 rounded-xl object-contain bg-white border border-[#EEF1EF] p-1.5" onError={() => setBad(true)} />
}

export default function Showcase({ onExpired }: { onExpired: () => void }) {
  const [d, setD] = useState<any>(null)
  const [hover, setHover] = useState<string>('')
  useEffect(() => {
    (async () => {
      const r = await fetch('/api/dataroom/showcase', { cache: 'no-store' })
      if (r.status === 401) return onExpired()
      if (r.ok) setD(await r.json())
    })()
  }, [onExpired])

  const ship = d?.shipping
  const max = useMemo(() => ship ? Math.max(1, ...Object.values(ship.states as Record<string, number>)) : 1, [ship])
  const colorFor = (n: number) => !n ? '#EEF1EF' : RAMP[Math.min(RAMP.length - 1, Math.floor((Math.log(n + 1) / Math.log(max + 1)) * (RAMP.length - 1) + 0.0001))]
  if (!d) return null

  return (
    <section className="mb-10 space-y-8">
      {ship && (
        <div>
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">WHERE WE SHIP</p>
          <h3 className="text-[18px] font-bold mb-3">Shipping footprint, {new Date().getFullYear()}</h3>
          <div className="grid grid-cols-3 gap-3 mb-3">
            <Tile value={String(Math.max(ship.states_served || 0, ship.state_count))} label="States served" />
            <Tile value={ship.places.toLocaleString('en-US')} label="Ship-to cities and distribution centers" />
            <Tile value={ship.shipments.toLocaleString('en-US')} label={`Shipments in ${new Date().getFullYear()}`} />
          </div>
          <div className="grid lg:grid-cols-[1fr_260px] gap-4 items-start">
            <div className={`${card} p-3 sm:p-4`}>
              <div className="relative">
                <ComposableMap projection="geoAlbersUsa" width={900} height={520} style={{ width: '100%', height: 'auto' }}>
                  <Geographies geography={GEO}>
                    {({ geographies }: any) => geographies.map((geo: any) => {
                      const name = geo.properties.name as string
                      const code = Object.keys(ship.states).find(c => STATE_NAMES[c] === name) || ''
                      const n = code ? ship.states[code] : 0
                      return (
                        <Geography key={geo.rsmKey} geography={geo} fill={colorFor(n)} stroke="#FFFFFF" strokeWidth={0.8}
                          onMouseEnter={() => setHover(`${name}: ${n ? n.toLocaleString('en-US') + ' shipment' + (n === 1 ? '' : 's') : 'no shipments yet'}`)} onMouseLeave={() => setHover('')}
                          style={{ default: { outline: 'none' }, hover: { outline: 'none', fill: n ? '#064d2c' : '#DDE3DF' }, pressed: { outline: 'none' } }} />
                      )
                    })}
                  </Geographies>
                </ComposableMap>
                {hover && <div className="absolute top-2 left-2 bg-white/95 border border-[#E3E8E5] rounded-lg px-3 py-1.5 text-[12.5px] shadow-sm">{hover}</div>}
              </div>
              <div className="flex items-center gap-2 text-[11.5px] text-gray-500 mt-1 px-1"><span>Fewer</span>{RAMP.map(c => <span key={c} className="w-6 h-2.5 rounded-sm" style={{ background: c }} />)}<span>More shipments</span></div>
            </div>
            <div className={`${card} px-4 py-3`}>
              <p className="font-semibold text-[14px] mb-2">Top states</p>
              <ul className="space-y-2">{ship.top.map((t: any) => (
                <li key={t.code} className="text-[13px]"><div className="flex justify-between"><span>{t.name}</span><span className="tabular-nums text-gray-600">{t.shipments.toLocaleString('en-US')}</span></div>
                  <div className="h-1.5 rounded-full bg-[#EEF2EF] mt-1"><div className="h-full rounded-full bg-[#2ABF06]" style={{ width: (t.shipments / ship.top[0].shipments) * 100 + '%' }} /></div></li>
              ))}</ul>
            </div>
          </div>
          <p className="text-[12px] text-gray-500 mt-2">Map: shipments this year by ship-to address (ERP orders and Walmart distribution centers). States served also counts where our customers are based.</p>
        </div>
      )}

      {d.featured.length > 0 && (
        <div>
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">NEW CUSTOMERS</p>
          <h3 className="text-[18px] font-bold mb-3">Recently added customers</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {d.featured.map((f: any) => (
              <div key={f.id} className={`${card} p-4 flex items-center gap-3 min-w-0`}>
                <Logo name={f.name} src={f.logo} />
                <div className="min-w-0"><p className="font-semibold text-[14px] leading-snug">{f.name}</p>{f.blurb && <p className="text-[12px] text-gray-600 leading-snug">{f.blurb}</p>}{f.since && <p className="text-[11.5px] text-[#1E8A05] font-semibold mt-0.5">Since {monthYear(f.since)}</p>}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {d.news.length > 0 && (
        <div>
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">IN THE NEWS</p>
          <h3 className="text-[18px] font-bold mb-3">beyondGREEN in the news</h3>
          <div className={`${card} divide-y divide-[#EEF1EF]`}>
            {d.news.map((n: any) => (
              <a key={n.id} href={n.url} target="_blank" rel="noreferrer noopener" className="flex items-start gap-3 px-5 py-3.5 hover:bg-[#FAFBFA]">
                <i className="ti ti-news text-[20px] text-[#0b6b3f] mt-0.5" />
                <div className="min-w-0"><p className="font-semibold text-[14px] leading-snug">{n.title}</p><p className="text-[12px] text-gray-500">{[n.source, day(n.published_at)].filter(Boolean).join(' · ')}</p></div>
                <i className="ti ti-external-link text-gray-400 ml-auto mt-0.5" />
              </a>
            ))}
          </div>
        </div>
      )}

      {d.certifications?.length > 0 && (
        <div>
          <p className="text-[11px] font-bold tracking-[0.15em] text-[#2ABF06]">CERTIFIED</p>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-2">
            {d.certifications.map((c: any) => (
              <div key={c.name} className={`${card} px-4 py-3 flex items-center gap-3`}><i className="ti ti-rosette-discount-check text-[26px] text-[#2ABF06]" /><div><p className="font-semibold text-[13.5px]">{c.name}</p><p className="text-[12px] text-gray-500">{c.note}</p></div></div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

const STATE_NAMES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine',
  MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
}
