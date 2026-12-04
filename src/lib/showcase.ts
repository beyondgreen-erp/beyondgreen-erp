/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Investor showcase: where we ship (by state, from ERP orders and Walmart loads), featured new
 * customers with logos, approved news, and certifications. Only good news is surfaced.
 */
import { db } from '@/lib/dataroom'

export const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine',
  MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
}
const iso = (d: Date) => d.toISOString().slice(0, 10)

/** The two-letter state in an address ("..., Seattle, WA 98115" or "..., SMYRNA, DE 19977 US"). */
export function stateOf(addr?: string | null): string | null {
  if (!addr) return null
  const all = Array.from(String(addr).toUpperCase().matchAll(/\b([A-Z]{2})\b[,\s]+\d{5}(?:-\d{4})?\b/g))
  for (let i = all.length - 1; i >= 0; i--) if (STATES[all[i][1]]) return all[i][1]
  return null
}
const cityOf = (addr?: string | null) => {
  const m = String(addr || '').toUpperCase().match(/([A-Z .'-]+),\s*([A-Z]{2})[,\s]+\d{5}/)
  return m ? `${m[1].trim().split(/\s{2,}|\n/).pop()}, ${m[2]}` : null
}

export async function shippingFootprint() {
  // This year, from January 1 (ERP orders, Walmart DC loads and the Walmart PO history).
  const since = `${new Date().getUTCFullYear()}-01-01`, d90 = iso(new Date(Date.now() - 90 * 86400000))
  const [{ data: so }, { data: wm }, { count: wmPos }, { data: custAddr }] = await Promise.all([
    db().from('sales_orders').select('id,order_date,ship_date,status,shipping_address,archived,customers(state,shipping_address)').gte('order_date', since).or('status.ilike.%shipped%,status.ilike.%closed%').limit(5000),
    db().from('walmart_board_orders').select('id,order_date,ship_to,sales_order_id,archived,status').gte('order_date', since).limit(5000),
    db().from('wm_po_history').select('po_number', { count: 'exact', head: true }).gte('order_date', since),
    db().from('customers').select('state,shipping_address,billing_address,is_merged').or('lifetime_spend.gt.0,qb_baseline_spend.gt.0,total_shipments.gt.0').limit(5000),
  ])
  const byState: Record<string, number> = {}
  const places = new Set<string>()
  let shipments = 0, last90 = 0
  const add = (st: string | null, place: string | null, date: string) => {
    if (!st) return
    byState[st] = (byState[st] || 0) + 1; shipments++
    if (place) places.add(place)
    if (date >= d90) last90++
  }
  const linked = new Set<string>()
  for (const w of (wm || []) as any[]) {
    if (w.archived) continue
    if (w.sales_order_id) linked.add(w.sales_order_id)
    add(stateOf(w.ship_to), cityOf(w.ship_to), String(w.order_date || ''))
  }
  for (const o of (so || []) as any[]) {
    if (o.archived || linked.has(o.id)) continue
    const c = o.customers || {}
    const st = stateOf(o.shipping_address) || stateOf(c.shipping_address) || (STATES[String(c.state || '').toUpperCase()] ? String(c.state).toUpperCase() : null)
    add(st, cityOf(o.shipping_address) || cityOf(c.shipping_address), String(o.ship_date || o.order_date || ''))
  }
  const top = Object.entries(byState).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([code, n]) => ({ code, name: STATES[code], shipments: n }))
  // States served: where we shipped this year plus where our customers are based.
  const served = new Set(Object.keys(byState))
  for (const c of (custAddr || []) as any[]) {
    if (c.is_merged) continue
    const st = stateOf(c.shipping_address) || stateOf(c.billing_address) || (STATES[String(c.state || '').toUpperCase()] ? String(c.state).toUpperCase() : null)
    if (st) served.add(st)
  }
  // Walmart POs before the Walmart board started in the ERP count as shipments too.
  const wmLoads = ((wm || []) as any[]).filter(w => !w.archived).length
  const shipmentsYtd = shipments + Math.max(0, (wmPos || 0) - wmLoads)
  return { since, states: byState, state_count: Object.keys(byState).length, states_served: served.size, places: places.size, shipments: shipmentsYtd, last90, top }
}

export async function featuredCustomers(includeHidden = false) {
  let q = db().from('dr_featured_customers').select('*').order('sort').order('since', { ascending: false })
  if (!includeHidden) q = q.eq('is_shown', true)
  const { data } = await q
  return ((data || []) as any[]).map(f => ({ ...f, logo: f.logo_url || (f.domain ? logoFor(f.domain) : null) }))
}
export const logoFor = (domain: string) => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain.replace(/^https?:\/\//, '').replace(/\/.*$/, ''))}&sz=128`

const FREE = /@(gmail|yahoo|hotmail|outlook|icloud|aol|live|msn|me|comcast|proton|protonmail)\./i
/** Suggestions for the featured list: newest customers by first order, biggest first, with a guessed web domain. */
export async function customerSuggestions() {
  const since = iso(new Date(Date.now() - 240 * 86400000))
  const { data: orders } = await db().from('sales_orders').select('customer_id,order_date,status,total,total_amount,total_value,subtotal,archived').gte('order_date', '2026-01-01').limit(5000)
  const first: Record<string, { fo: string; v: number }> = {}
  for (const o of (orders || []) as any[]) {
    if (!o.customer_id || o.archived || /cancel/i.test(o.status || '')) continue
    const v = Number(o.total ?? o.total_amount ?? o.total_value ?? o.subtotal ?? 0) || 0
    const f = (first[o.customer_id] ||= { fo: o.order_date, v: 0 })
    if (o.order_date < f.fo) f.fo = o.order_date
    f.v += v
  }
  const ids = Object.keys(first)
  const out: any[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const { data: cs } = await db().from('customers').select('id,company_name,website,email,first_shipment_date,qb_first_invoice_date,is_merged').in('id', ids.slice(i, i + 200))
    for (const c of (cs || []) as any[]) {
      if (c.is_merged) continue
      const since0 = [c.qb_first_invoice_date, c.first_shipment_date, first[c.id].fo].filter(Boolean).sort()[0]
      if (!since0 || since0 < since) continue
      const domain = c.website ? String(c.website).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '') : c.email && !FREE.test(c.email) ? String(c.email).split('@')[1] : null
      out.push({ customer_id: c.id, name: c.company_name, domain, since: since0, value: Math.round(first[c.id].v) })
    }
  }
  return out.sort((a, b) => b.value - a.value).slice(0, 30)
}

export async function shownNews() {
  const { data } = await db().from('dr_news').select('id,url,title,source,published_at,snippet').eq('status', 'shown').order('published_at', { ascending: false, nullsFirst: false }).limit(12)
  return data || []
}

/** Looks for new articles about beyondGREEN (Google News). New finds wait for approval; nothing shows automatically. */
export async function refreshNews(): Promise<{ found: number; added: number }> {
  const queries = ['"beyondGREEN biotech"', '"beyondGREEN" compostable', '"beyondGREEN" Walmart cutlery', '"Rudy Patel" beyondGREEN']
  const items: any[] = []
  const dec = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  for (const q of queries) {
    try {
      const r = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, { headers: { 'User-Agent': 'Mozilla/5.0 beyondGREEN ERP' }, cache: 'no-store' })
      if (!r.ok) continue
      const xml = await r.text()
      for (const m of Array.from(xml.matchAll(/<item>([\s\S]*?)<\/item>/g))) {
        const tag = (t: string) => dec((m[1].match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || '')
        const title = tag('title'), link = tag('link'), source = tag('source'), pub = tag('pubDate')
        if (!title || !link || !/beyond\s*green/i.test(title + ' ' + tag('description'))) continue
        items.push({ url: link, title: title.replace(new RegExp(`\\s+-\\s+${source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), ''), source: source || null, published_at: pub ? new Date(pub).toISOString() : null })
      }
    } catch { /* one query failing must not stop the others */ }
  }
  const uniq = Array.from(new Map(items.map(i => [i.url, i])).values())
  if (!uniq.length) return { found: 0, added: 0 }
  const { data: existing } = await db().from('dr_news').select('url').in('url', uniq.map(i => i.url))
  const have = new Set(((existing || []) as any[]).map(e => e.url))
  const fresh = uniq.filter(i => !have.has(i.url))
  if (fresh.length) await db().from('dr_news').insert(fresh.map(i => ({ ...i, status: 'pending' })))
  return { found: uniq.length, added: fresh.length }
}

export const CERTIFICATIONS = [
  { name: 'BPI Certified Compostable', note: 'Commercial compostability' },
  { name: 'TÜV AUSTRIA', note: 'Compostability certification' },
  { name: 'USDA BioPreferred', note: 'Biobased product program' },
  { name: 'Made in California', note: 'Manufactured in Santa Ana' },
]
