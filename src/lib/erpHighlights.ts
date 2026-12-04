/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Live business highlights for investors, pulled from the ERP (sales orders and customers).
 * Only good news is shown: every metric is checked and left out when it is flat, down or too thin.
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

export async function erpHighlights() {
  const today = new Date()
  const d90 = new Date(today.getTime() - 90 * 86400000), d180 = new Date(today.getTime() - 180 * 86400000)
  const yStart = `${today.getUTCFullYear()}-01-01`
  const lyStart = `${today.getUTCFullYear() - 1}-01-01`, lyToday = iso(new Date(Date.UTC(today.getUTCFullYear() - 1, today.getUTCMonth(), today.getUTCDate())))

  const [{ data: orders }, { data: custs }] = await Promise.all([
    db().from('sales_orders').select('id,customer_id,order_date,status,total,total_amount,total_value,subtotal,archived').gte('order_date', iso(d180)).limit(5000),
    db().from('customers').select('id,first_shipment_date,customer_status,is_merged').gte('first_shipment_date', lyStart).limit(5000),
  ])
  const live = ((orders || []) as any[]).filter(o => !o.archived && !DONE.test(o.status || '') && /^\d{4}-\d{2}-\d{2}$/.test(String(o.order_date || '')))
  const val = (o: any) => Number(o.total ?? o.total_amount ?? o.total_value ?? o.subtotal ?? 0) || 0
  const last90 = live.filter(o => o.order_date >= iso(d90)), prev90 = live.filter(o => o.order_date < iso(d90))
  const booked90 = last90.reduce((s, o) => s + val(o), 0), bookedPrev = prev90.reduce((s, o) => s + val(o), 0)
  const cust90 = new Set(last90.map(o => o.customer_id).filter(Boolean)).size, custPrev = new Set(prev90.map(o => o.customer_id).filter(Boolean)).size

  // Orders booked by month (last 6 full and current month).
  const byMonth: Record<string, { value: number; orders: number }> = {}
  for (const o of live) { const k = String(o.order_date).slice(0, 7); (byMonth[k] ||= { value: 0, orders: 0 }); byMonth[k].value += val(o); byMonth[k].orders++ }
  const months = Object.keys(byMonth).sort().slice(-6).map(k => ({ month: k, label: new Date(k + '-01T12:00:00Z').toLocaleDateString('en-US', { month: 'short' }), value: Math.round(byMonth[k].value), orders: byMonth[k].orders }))

  // Product lines over the last 90 days, by order value.
  const ids = last90.map(o => o.id)
  const lineTotals: Record<string, number> = {}
  for (let i = 0; i < ids.length; i += 200) {
    const { data: ls } = await db().from('sales_order_lines').select('sales_order_id,order_id,description,sku,quantity,qty,unit_price').in('sales_order_id', ids.slice(i, i + 200))
    for (const l of (ls || []) as any[]) {
      const name = lineOf(`${l.sku || ''} ${l.description || ''}`)
      if (!name) continue
      lineTotals[name] = (lineTotals[name] || 0) + (Number(l.quantity ?? l.qty ?? 0) * Number(l.unit_price ?? 0) || 0)
    }
  }
  const lineSum = Object.values(lineTotals).reduce((s, v) => s + v, 0)
  const product_lines = Object.entries(lineTotals).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([name, v]) => ({ name, value: Math.round(v), share: lineSum ? v / lineSum : 0 }))

  // New customers: first shipment this year vs the same stretch last year.
  const cs = ((custs || []) as any[]).filter(c => !c.is_merged)
  const newYtd = cs.filter(c => c.first_shipment_date >= yStart).length
  const newPrev = cs.filter(c => c.first_shipment_date >= lyStart && c.first_shipment_date <= lyToday).length
  const new90 = cs.filter(c => c.first_shipment_date >= iso(d90)).length

  // Open order book: orders received and not yet shipped.
  const open = live.filter(o => !/shipped|closed|complete/i.test(o.status || '') || /partial/i.test(o.status || ''))
  const backlog = open.reduce((s, o) => s + val(o), 0)

  const items: { key: string; value: string; label: string; sub?: string }[] = []
  const usdK = (v: number) => v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1000).toLocaleString('en-US')}K`
  const up = (a: number, b: number) => (b > 0 && a > b ? `Up ${Math.round(((a - b) / b) * 100)}% on the prior 90 days` : undefined)
  if (booked90 > 0 && booked90 >= bookedPrev) items.push({ key: 'booked', value: usdK(booked90), label: 'Orders booked, last 90 days', sub: up(booked90, bookedPrev) })
  if (newYtd > 0 && newYtd >= newPrev) items.push({ key: 'new', value: String(newYtd), label: `New customers in ${today.getUTCFullYear()}`, sub: newPrev > 0 && newYtd > newPrev ? `Up from ${newPrev} at this point last year` : new90 > 0 ? `${new90} in the last 90 days` : undefined })
  if (cust90 > 0 && cust90 >= custPrev) items.push({ key: 'active', value: String(cust90), label: 'Customers ordering, last 90 days', sub: up(cust90, custPrev) })
  if (backlog > 25000) items.push({ key: 'backlog', value: usdK(backlog), label: 'Open orders in production or awaiting shipment' })

  // Only show the order trend if the latest full month is at or above the first month shown.
  const full = months.filter(m => m.month < iso(today).slice(0, 7))
  const trendOk = full.length >= 3 && full[full.length - 1].value >= full[0].value
  return { as_of: iso(today), items, product_lines, orders_by_month: trendOk ? months : [] }
}
