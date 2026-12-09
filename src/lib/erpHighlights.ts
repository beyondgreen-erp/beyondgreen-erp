/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Live business highlights for investors, for the whole of this year, from the ERP:
 * the daily ship report (carried over from Monday.com, every day since January), Walmart PO
 * history, customers, and sales orders. Only good news is shown: a metric is left out when it
 * is flat, down or too thin.
 */
import { db } from '@/lib/dataroom'

const LINES: [RegExp, string][] = [
  [/^22GV|great value|walmart|cutlery|fork|spoon|knife|knives|spork|utensil/i, 'Compostable cutlery'],
  [/straw/i, 'Compostable straws'],
  [/cup|lid/i, 'Compostable cups and lids'],
  [/litter|dog|pet|waste|disposal|poop|tissue box style/i, 'Pet waste and litter bags'],
  [/take ?out|handle bag|shopper|produce|grocery|bag/i, 'Compostable bags'],
  [/film|roll extruded|roll/i, 'Films and rolls'],
]
const lineOf = (s: string) => { for (const [re, l] of LINES) if (re.test(s)) return l; return null }
const iso = (d: Date) => d.toISOString().slice(0, 10)
const DONE = /cancel/i
const CHANNELS: [string, string][] = [['b2b', 'Wholesale and retail (B2B)'], ['chewy', 'Chewy'], ['amazon', 'Amazon'], ['shopify', 'Online store'], ['faire', 'Faire']]
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export async function erpHighlights() {
  const today = new Date()
  const Y = today.getUTCFullYear()
  const yStart = `${Y}-01-01`, lyStart = `${Y - 1}-01-01`
  const lyToday = iso(new Date(Date.UTC(Y - 1, today.getUTCMonth(), today.getUTCDate())))

  // Leads counted from the start of last month, so the tile matches the monthly report it sits under.
  const leadsFrom = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
  const since30 = leadsFrom.toISOString()
  const [{ data: ship }, { data: wmpo }, { data: orders }, { data: custs }, { count: served }, { count: active }, { count: leads30 }] = await Promise.all([
    db().from('daily_ship_report').select('ship_date,amazon,shopify,faire,chewy,b2b').gte('ship_date', yStart).limit(2000),
    db().from('wm_po_history').select('po_number,order_date,ship_date,units_shipped').gte('order_date', yStart).limit(5000),
    db().from('sales_orders').select('id,customer_id,order_date,status,total,total_amount,total_value,subtotal,archived,customers(company_name)').gte('order_date', yStart).limit(5000),
    db().from('customers').select('id,first_shipment_date,is_merged').gte('first_shipment_date', lyStart).limit(5000),
    db().from('customers').select('id', { count: 'exact', head: true }).not('is_merged', 'is', true).or('lifetime_spend.gt.0,qb_baseline_spend.gt.0,total_shipments.gt.0'),
    db().from('customers').select('id', { count: 'exact', head: true }).not('is_merged', 'is', true).eq('customer_status', 'Active Customer'),
    db().from('customers').select('id', { count: 'exact', head: true }).not('is_merged', 'is', true).eq('customer_status', 'Lead').gte('created_at', since30),
  ])

  // Shipped value this year, by month and by channel (daily ship report).
  const monthTot: number[] = Array(12).fill(0)
  const chan: Record<string, number> = {}
  for (const r of (ship || []) as any[]) {
    const m = Number(String(r.ship_date).slice(5, 7)) - 1
    for (const [k] of CHANNELS) { const v = Number(r[k] || 0); chan[k] = (chan[k] || 0) + v; if (m >= 0) monthTot[m] += v }
  }
  const shippedYtd = monthTot.reduce((s, v) => s + v, 0)
  let run = 0
  const curM = today.getUTCMonth()
  const cumulative = monthTot.slice(0, curM + 1).map((v, i) => { run += v; return { label: MON[i], value: Math.round(run) } })
  const channelTotal = Object.values(chan).reduce((s, v) => s + v, 0)
  const channels = CHANNELS.map(([k, name]) => ({ name, value: Math.round(chan[k] || 0), share: channelTotal ? (chan[k] || 0) / channelTotal : 0 })).filter(c => c.value > 0).sort((a, b) => b.value - a.value)
  const halves = { h1: monthTot.slice(0, 6).reduce((s, v) => s + v, 0), recent: monthTot.slice(6, Math.max(6, curM)).reduce((s, v) => s + v, 0), recentMonths: Math.max(0, curM - 6) }

  // Walmart this year.
  const wm = (wmpo || []) as any[]
  const wmUnits = wm.reduce((s, p) => s + (Number(p.units_shipped) || 0), 0)

  // New customers: first shipment this year vs the same stretch last year.
  const cs = ((custs || []) as any[]).filter(c => !c.is_merged)
  const newYtd = cs.filter(c => c.first_shipment_date >= yStart).length
  const newPrev = cs.filter(c => c.first_shipment_date >= lyStart && c.first_shipment_date <= lyToday).length

  // Product lines this year, by order value; open order book.
  const live = ((orders || []) as any[]).filter(o => !o.archived && !DONE.test(o.status || '') && /^\d{4}-\d{2}-\d{2}$/.test(String(o.order_date || '')))
  const val = (o: any) => Number(o.total ?? o.total_amount ?? o.total_value ?? o.subtotal ?? 0) || 0
  const ids = live.map(o => o.id)
  const lineTotals: Record<string, number> = {}
  for (let i = 0; i < ids.length; i += 200) {
    const { data: ls } = await db().from('sales_order_lines').select('sales_order_id,description,sku,quantity,qty,unit_price').in('sales_order_id', ids.slice(i, i + 200))
    for (const l of (ls || []) as any[]) {
      const name = lineOf(`${l.sku || ''} ${l.description || ''}`)
      if (name) lineTotals[name] = (lineTotals[name] || 0) + (Number(l.quantity ?? l.qty ?? 0) * Number(l.unit_price ?? 0) || 0)
    }
  }
  const lineSum = Object.values(lineTotals).reduce((s, v) => s + v, 0)
  const product_lines = Object.entries(lineTotals).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, v]) => ({ name, value: Math.round(v), share: lineSum ? v / lineSum : 0 }))
  const open = live.filter(o => !/shipped|closed|complete/i.test(o.status || '') || /partial/i.test(o.status || ''))
  const backlog = open.reduce((s, o) => s + val(o), 0)
  const wmOpen = open.filter(o => /walmart/i.test(String(o.customers?.company_name || ''))).reduce((s, o) => s + val(o), 0)
  const openCustomers = new Set(open.map(o => o.customer_id).filter(Boolean)).size

  // Purchase orders received by month, by order date, all customers. Starts Oct 2026, the first month every
  // channel (Walmart, Chewy, B2B) was booked in the ERP; earlier months are incomplete there.
  const ORDERS_FROM = '2026-10-01'
  const om: Record<string, { value: number; walmart: number; count: number }> = {}
  for (const o of live) {
    const d = String(o.order_date)
    if (d < ORDERS_FROM || d > iso(today)) continue
    const k = d.slice(0, 7)
    om[k] = om[k] || { value: 0, walmart: 0, count: 0 }
    om[k].value += val(o); om[k].count += 1
    if (/walmart/i.test(String(o.customers?.company_name || ''))) om[k].walmart += val(o)
  }
  const orders_monthly = Object.keys(om).sort().map(k => ({ key: k, label: MON[Number(k.slice(5, 7)) - 1], year: Number(k.slice(0, 4)), value: Math.round(om[k].value), walmart: Math.round(om[k].walmart), count: om[k].count }))

  const usdM = (v: number) => v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1000).toLocaleString('en-US')}K`
  const items: { key: string; value: string; label: string; sub?: string }[] = []
  if (shippedYtd > 0) items.push({ key: 'shipped', value: usdM(shippedYtd), label: `Product shipped in ${Y}`, sub: halves.recentMonths > 0 && halves.recent / halves.recentMonths > halves.h1 / 6 ? `Monthly average up ${Math.round(((halves.recent / halves.recentMonths) / (halves.h1 / 6) - 1) * 100)}% since July` : undefined })
  if ((served || 0) > 0) items.push({ key: 'served', value: (served as number).toLocaleString('en-US'), label: 'Customers served', sub: active ? `${active} active accounts` : undefined })
  if (newYtd > 0 && newYtd >= newPrev) items.push({ key: 'new', value: String(newYtd), label: `New customers in ${Y}`, sub: newPrev > 0 && newYtd > newPrev ? `Up from ${newPrev} at this point last year` : undefined })
  if (wmUnits > 0) items.push({ key: 'walmart', value: wmUnits.toLocaleString('en-US'), label: `Walmart units shipped in ${Y}`, sub: `${wm.length} purchase orders` })
  if (backlog > 25000) items.push({ key: 'backlog', value: usdM(backlog), label: 'Open orders in production or awaiting shipment', sub: `${open.length} orders from ${openCustomers} customers${wmOpen > 25000 ? `, incl. ${usdM(wmOpen)} Walmart` : ''}` })
  if ((leads30 || 0) >= 10) items.push({ key: 'leads', value: (leads30 as number).toLocaleString('en-US'), label: `New sales leads since ${MON[leadsFrom.getUTCMonth()]} ${leadsFrom.getUTCDate()}`, sub: 'Distributors, private label and website inquiries' })

  return {
    as_of: iso(today), year: Y, items, product_lines, channels, orders_monthly,
    // Running total shipped this year (always rises, month by month; the current month is to date).
    shipped_cumulative: cumulative.length >= 3 ? cumulative : [],
  }
}
