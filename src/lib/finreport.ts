/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Investor report math, in the same shape as the Growth Report workbook sent to investors
 * (summary, month over month, this year vs last year by month, quarterly, year to date).
 * Input: one row per month from the QuickBooks P&L (dr_fin_months). Nothing is estimated.
 */

export type Month = { month: string; revenue: number | null; cogs: number | null; opex: number | null; other_income: number | null; net_income: number | null }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const n = (v: any) => (v == null || v === '' ? null : Number(v))
const sum = (rows: Month[], k: keyof Month) => { let t = 0, any = false; for (const r of rows) { const v = n(r[k]); if (v != null) { t += v; any = true } } return any ? Math.round(t * 100) / 100 : null }
const gp = (r: Month) => (n(r.revenue) != null && n(r.cogs) != null ? (n(r.revenue) as number) - (n(r.cogs) as number) : null)
const key = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}-01`

function block(rows: Month[]) {
  const revenue = sum(rows, 'revenue'), cogs = sum(rows, 'cogs'), opex = sum(rows, 'opex'), net = sum(rows, 'net_income')
  const gross = revenue != null && cogs != null ? Math.round((revenue - cogs) * 100) / 100 : null
  return { revenue, cogs, gross_profit: gross, gross_margin: gross != null && revenue ? gross / revenue : null, opex, net_income: net, months: rows.length }
}
const change = (a: number | null, b: number | null) => (a == null || b == null || a === 0 ? null : (b - a) / Math.abs(a))

export function buildReport(all: Month[], periodEnd: string) {
  const end = new Date(periodEnd.slice(0, 10) + 'T00:00:00Z')
  const Y = end.getUTCFullYear(), M = end.getUTCMonth()
  const by = new Map(all.map(r => [String(r.month).slice(0, 10), { ...r, month: String(r.month).slice(0, 10) }]))
  const get = (y: number, m: number) => by.get(key(y, m)) || null
  const range = (y: number, m0: number, m1: number) => { const out: Month[] = []; for (let m = m0; m <= m1; m++) { const r = get(y, m); if (r) out.push(r) } return out }

  const ytd = block(range(Y, 0, M)), ytdPrev = block(range(Y - 1, 0, M))
  const lastTwoStart = Math.max(0, M - 1)
  const recent = block(range(Y, lastTwoStart, M)), recentPrev = block(range(Y - 1, lastTwoStart, M))
  const fyPrev = block(range(Y - 1, 0, 11))

  const monthly = MON.slice(0, M + 1).map((label, m) => {
    const a = get(Y - 1, m), b = get(Y, m)
    return {
      label, prev_revenue: n(a?.revenue), revenue: n(b?.revenue), prev_net: n(a?.net_income), net: n(b?.net_income),
      gross_profit: b ? gp(b) : null, gross_margin: b && gp(b) != null && n(b.revenue) ? (gp(b) as number) / (n(b.revenue) as number) : null,
      opex: n(b?.opex), revenue_change: change(n(a?.revenue), n(b?.revenue)),
    }
  })
  const mom = monthly.map((r, i) => ({ ...r, mom: i === 0 ? null : change(monthly[i - 1].revenue, r.revenue) }))

  const quarters = [0, 1, 2, 3].filter(q => q * 3 <= M).map(q => {
    const m1 = Math.min(q * 3 + 2, M)
    const a = block(range(Y - 1, q * 3, m1)), b = block(range(Y, q * 3, m1))
    return { label: `Q${q + 1}${m1 < q * 3 + 2 ? ` to date (${MON[q * 3]}-${MON[m1]})` : ` (${MON[q * 3]}-${MON[q * 3 + 2]})`}`, prev: a, cur: b, revenue_change: change(a.revenue, b.revenue) }
  })

  // Best months and streaks worth pointing out (only good news is surfaced).
  const withRev = monthly.filter(r => r.revenue != null)
  const best = [...withRev].sort((a, b) => (b.revenue as number) - (a.revenue as number))[0] || null
  const profitable = monthly.filter(r => (r.net ?? -1) > 0).map(r => r.label)
  const avgMonthly = ytd.revenue != null && ytd.months ? ytd.revenue / ytd.months : null
  const avgPrevYear = fyPrev.revenue != null && fyPrev.months ? fyPrev.revenue / fyPrev.months : null

  return {
    year: Y, period_label: `${MON[0]}-${MON[M]} ${Y}`, prev_label: `${MON[0]}-${MON[M]} ${Y - 1}`, last_month_label: `${MON[M]} ${Y}`,
    recent_label: lastTwoStart === M ? `${MON[M]}` : `${MON[lastTwoStart]}-${MON[M]}`,
    ytd, ytd_prev: ytdPrev, recent, recent_prev: recentPrev, fy_prev: fyPrev,
    changes: {
      revenue: change(ytdPrev.revenue, ytd.revenue), gross_profit: change(ytdPrev.gross_profit, ytd.gross_profit),
      opex: change(ytdPrev.opex, ytd.opex), net_income: change(ytdPrev.net_income, ytd.net_income),
      margin_pts: ytd.gross_margin != null && ytdPrev.gross_margin != null ? (ytd.gross_margin - ytdPrev.gross_margin) * 100 : null,
      recent_revenue: change(recentPrev.revenue, recent.revenue), vs_full_prev_year: change(fyPrev.revenue, ytd.revenue),
    },
    monthly: mom, quarters, best_month: best ? { label: best.label, revenue: best.revenue } : null, profitable_months: profitable,
    avg_monthly: avgMonthly, avg_monthly_prev_year: avgPrevYear,
    complete: monthly.every(r => r.revenue != null),
  }
}

/**
 * Reads a QuickBooks "Profit & Loss" export (by month, or a single month) and returns one row per month.
 * Looks for the standard total rows (Total Income, Total COGS, Gross Profit, Total Expense, Net Other Income,
 * Net Income) and the month header row (e.g. "Nov 26", "Nov 2026", "November 2026").
 */
export function parseQuickBooksPL(rows: any[][]): { months: Month[]; warnings: string[] } {
  const warnings: string[] = []
  const txt = (v: any) => String(v ?? '').trim()
  const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11, january: 0, february: 1, march: 2, april: 3, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 }
  const asMonth = (v: any): string | null => {
    if (v instanceof Date) return key(v.getUTCFullYear(), v.getUTCMonth())
    const s = txt(v).toLowerCase().replace(/[,.]/g, '')
    const m = s.match(/^([a-z]+)\s*'?(\d{2}|\d{4})$/)
    if (!m || MONTHS[m[1]] == null) return null
    const y = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2])
    return key(y, MONTHS[m[1]])
  }
  // Header row: the row with the most month-looking cells.
  let hdr = -1, cols: { c: number; month: string }[] = []
  rows.slice(0, 25).forEach((r, i) => {
    const found = (r || []).map((v: any, c: number) => ({ c, month: asMonth(v) })).filter(x => x.month) as { c: number; month: string }[]
    if (found.length > cols.length) { cols = found; hdr = i }
  })
  if (hdr < 0 || !cols.length) {
    const range = rows.slice(0, 8).map(r => (r || []).map(txt).join(' ')).join(' ')
    warnings.push(/through|-\s*[a-z]{3}/i.test(range) ? 'This looks like a multi-month total, not a by-month report. In QuickBooks, run Profit & Loss with "Columns: Month" (or one month at a time) and upload that.' : 'Could not find the month columns.')
    return { months: [], warnings }
  }
  const find = (re: RegExp) => rows.findIndex((r, i) => i > hdr && (r || []).some((v: any) => re.test(txt(v))))
  const idx = {
    revenue: find(/^total\s+income$/i), cogs: find(/^total\s+(cost of goods sold|cogs)$/i), gross: find(/^gross\s+profit$/i),
    opex: find(/^total\s+expense(s)?$/i), other: find(/^net\s+other\s+income$/i), net: find(/^net\s+income$/i),
  }
  if (idx.revenue < 0) warnings.push('No "Total Income" row found.')
  if (idx.net < 0) warnings.push('No "Net Income" row found.')
  if (idx.cogs < 0) idx.cogs = find(/^cost of goods sold$/i)
  if (idx.cogs < 0 && idx.gross >= 0) warnings.push('Cost of goods was worked out from Gross Profit.')
  const val = (ri: number, c: number) => { if (ri < 0) return null; const v = rows[ri]?.[c]; const x = typeof v === 'number' ? v : Number(txt(v).replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1')); return Number.isFinite(x) ? Math.round(x * 100) / 100 : null }
  const months = cols.map(({ c, month }) => {
    const revenue = val(idx.revenue, c), gross = val(idx.gross, c)
    let cogs = val(idx.cogs, c)
    if (cogs == null && revenue != null && gross != null) cogs = Math.round((revenue - gross) * 100) / 100
    return { month, revenue, cogs, opex: val(idx.opex, c), other_income: val(idx.other, c) ?? 0, net_income: val(idx.net, c) }
  }).filter(m => m.revenue != null || m.net_income != null)
  return { months, warnings }
}
