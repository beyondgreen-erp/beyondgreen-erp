/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Credit line math for the private lender dashboard (data room).
 *
 * Fee rule (per the lender's terms): fee_pct of drawn principal for every fee period (default 3 months)
 * or fraction thereof. Each advance is its own tranche. A tranche is charged one fee when it is drawn,
 * then one more at the start of every later period while principal is still outstanding, on the
 * principal outstanding at that moment. Repayments pay down the oldest tranche first.
 */

export type Facility = {
  id: string; name: string; lender_name: string | null; limit_amount: number; fee_pct: number; fee_period_months: number
  advance_rate_pct: number | null; repayment_terms: string | null; note_to_viewer: string | null
}
export type Entry = { id: string; entry_date: string; kind: 'advance' | 'repayment' | 'fee_payment'; amount: number; memo: string | null; reference: string | null }

const r2 = (n: number) => Math.round(n * 100) / 100
const parse = (d: string) => { const [y, m, dd] = d.slice(0, 10).split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)) }
const iso = (d: Date) => d.toISOString().slice(0, 10)
function addMonths(d: Date, n: number) {
  const day = d.getUTCDate()
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1))
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate()
  x.setUTCDate(Math.min(day, last))
  return x
}

export function computeFacility(f: Facility, entries: Entry[], asOfStr?: string) {
  // Today in California, where the books are kept (the server runs on UTC).
  const asOf = parse(asOfStr || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }))
  const pct = Number(f.fee_pct) / 100
  const per = Math.max(1, Number(f.fee_period_months) || 3)
  const list = entries.filter(e => parse(e.entry_date) <= asOf).sort((a, b) => a.entry_date.localeCompare(b.entry_date) || (a.kind === 'advance' ? -1 : 1))

  type Tr = { id: string; date: Date; amount: number; open: number; memo: string | null; fees: { date: string; base: number; fee: number; period: number }[]; repaid_on: string | null }
  const tr: Tr[] = []
  let feesPaid = 0, repaidTotal = 0, unapplied = 0

  // Walk day by day through events: fee steps and ledger entries, in date order.
  const steps: { date: Date; t: Tr; period: number }[] = []
  const charge = (t: Tr, d: Date, period: number) => {
    if (t.open <= 0.004) return
    const fee = r2(t.open * pct)
    t.fees.push({ date: iso(d), base: r2(t.open), fee, period })
  }
  const flushSteps = (until: Date, inclusive: boolean) => {
    steps.sort((a, b) => a.date.getTime() - b.date.getTime())
    while (steps.length && (inclusive ? steps[0].date <= until : steps[0].date < until)) {
      const s = steps.shift()!
      charge(s.t, s.date, s.period)
      if (s.t.open > 0.004) {
        const next = addMonths(s.t.date, per * s.period)
        steps.push({ date: next, t: s.t, period: s.period + 1 })
        steps.sort((a, b) => a.date.getTime() - b.date.getTime())
      }
    }
  }

  for (const e of list) {
    const d = parse(e.entry_date)
    // Fee steps that start before this entry's day are charged first; a repayment on the step day stops that step.
    flushSteps(d, e.kind !== 'repayment')
    const amt = Number(e.amount)
    if (e.kind === 'advance') {
      const t: Tr = { id: e.id, date: d, amount: amt, open: amt, memo: e.memo, fees: [], repaid_on: null }
      tr.push(t)
      charge(t, d, 1)
      steps.push({ date: addMonths(d, per), t, period: 2 })
    } else if (e.kind === 'repayment') {
      let left = amt
      repaidTotal += amt
      for (const t of tr) {
        if (left <= 0.004) break
        const pay = Math.min(t.open, left)
        t.open = r2(t.open - pay); left = r2(left - pay)
        if (t.open <= 0.004) t.repaid_on = iso(d)
      }
      unapplied = r2(unapplied + left)
    } else {
      feesPaid += amt
    }
  }
  flushSteps(asOf, true)

  const principal = r2(tr.reduce((s, t) => s + t.open, 0))
  const advanced = r2(tr.reduce((s, t) => s + t.amount, 0))
  const feesCharged = r2(tr.reduce((s, t) => s + t.fees.reduce((x, y) => x + y.fee, 0), 0))
  const feesOwed = r2(Math.max(0, feesCharged - feesPaid))
  const open = tr.filter(t => t.open > 0.004)
  const nextFee = open.map(t => {
    let k = 1; let d = addMonths(t.date, per)
    while (d <= asOf) { k++; d = addMonths(t.date, per * k) }
    return { date: iso(d), fee: r2(t.open * pct), tranche: iso(t.date) }
  }).sort((a, b) => a.date.localeCompare(b.date))[0] || null

  // Running balance table for the ledger (principal + fees owed after each line).
  const ledger = list.map(e => ({ ...e, amount: Number(e.amount) }))

  return {
    as_of: iso(asOf),
    limit: Number(f.limit_amount),
    advanced, repaid: r2(repaidTotal), principal_outstanding: principal,
    fees_charged: feesCharged, fees_paid: r2(feesPaid), fees_owed: feesOwed,
    total_owed: r2(principal + feesOwed),
    available: r2(Math.max(0, Number(f.limit_amount) - principal)),
    utilization_pct: Number(f.limit_amount) > 0 ? r2((principal / Number(f.limit_amount)) * 100) : 0,
    overpaid: unapplied,
    next_fee: nextFee,
    tranches: tr.map(t => ({ id: t.id, date: iso(t.date), amount: t.amount, outstanding: t.open, memo: t.memo, repaid_on: t.repaid_on, fees: t.fees, fees_total: r2(t.fees.reduce((s, x) => s + x.fee, 0)) })),
    ledger,
  }
}
