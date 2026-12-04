/**
 * Sustainability portal: shared math for the Walmart Sustainability Hub reporting period.
 * Inputs come from sus_months (one row per calendar month) and sus_settings (factors, SKU weights, benchmarks).
 * Everything here is pure so the page, the PDF and the monthly request email agree to the digit.
 */
export const SKU_KEYS = ['A24', 'A48', 'F24', 'F48', 'K48', 'S24', 'S48'] as const
export type SkuKey = typeof SKU_KEYS[number]

export type SusMonth = {
  month: string
  srp_a24: number; srp_a48: number; srp_f24: number; srp_f48: number; srp_k48: number; srp_s24: number; srp_s48: number
  srps_total: number
  kwh: number | null; water_ccf: number | null; propane_usd: number | null; propane_gal: number | null
  resin_ia_lb: number | null; resin_pla_lb: number | null; bottles_avoided: number | null; food_waste_lb: number | null
  corrugate_recycled_mt: number | null; mixed_recycling_mt: number | null
  production_source: string | null; notes: string | null; entered_by: string | null; updated_at: string | null
}
export type Settings = Record<string, any>

export const LB_TO_KG = 0.45359237
export const skuField = (k: SkuKey) => `srp_${k.toLowerCase()}` as keyof SusMonth

/** First day of the Walmart period (1 Oct) that contains the given month. */
export function periodFor(monthIso: string): { label: string; start: string; end: string } {
  const d = new Date(monthIso + 'T00:00:00Z')
  const y = d.getUTCMonth() >= 9 ? d.getUTCFullYear() + 1 : d.getUTCFullYear()
  return { label: `FY${y}`, start: `${y - 1}-10-01`, end: `${y}-09-30` }
}
export function periodsAvailable(months: SusMonth[]): { label: string; start: string; end: string }[] {
  const seen = new Map<string, { label: string; start: string; end: string }>()
  for (const m of months) { const p = periodFor(m.month); seen.set(p.label, p) }
  return Array.from(seen.values()).sort((a, b) => b.start.localeCompare(a.start))
}
export function inPeriod(m: SusMonth, p: { start: string; end: string }) { return m.month >= p.start && m.month <= p.end }

export type Totals = ReturnType<typeof computeTotals>

export function computeTotals(months: SusMonth[], s: Settings) {
  const skus = s.skus || {}; const pk = s.packaging || {}; const f = s.factors || {}; const bm = s.benchmarks || {}; const cm = s.carbon_market || {}
  const packsPerSrp = Number(skus.packs_per_srp || 6)
  const sum = (fn: (m: SusMonth) => number | null | undefined) => months.reduce((a, m) => a + (Number(fn(m)) || 0), 0)

  // Production and packaging
  const bySku = SKU_KEYS.map(k => {
    const srps = sum(m => m[skuField(k)] as number)
    const spec = skus[k] || {}
    const packs = srps * packsPerSrp
    const packKg = packs * Number(spec.pack_g || 0) / 1000
    const caseKg = srps * Number(spec.case_g || 0) / 1000
    const pieces = packs * Number(spec.pieces || 0)
    return { sku: k, srps, packs, packKg, caseKg, paperKg: packKg + caseKg, pieces }
  })
  const srps = bySku.reduce((a, b) => a + b.srps, 0)
  const packs = bySku.reduce((a, b) => a + b.packs, 0)
  const pieces = bySku.reduce((a, b) => a + b.pieces, 0)
  const packMt = bySku.reduce((a, b) => a + b.packKg, 0) / 1000
  const caseMt = bySku.reduce((a, b) => a + b.caseKg, 0) / 1000
  const paperMt = packMt + caseMt
  const recycledMt = packMt * Number(pk.pack_recycled ?? 0.5) + caseMt * Number(pk.case_recycled ?? 0.95)
  const virginMt = paperMt - recycledMt
  const fscMt = virginMt * Number(pk.fsc_share_of_virgin ?? 1)
  const recycledShare = paperMt ? recycledMt / paperMt : 0

  // Energy and emissions
  const kwh = sum(m => m.kwh)
  const monthsWithKwh = months.filter(m => m.kwh != null && Number(m.kwh) > 0).length
  const scope2Location = kwh / 1000 * Number(f.grid_lb_per_mwh_location || 438.203) * LB_TO_KG / 1000
  const scope2Market = kwh / 1000 * Number(f.grid_lb_per_mwh_market || 421) * LB_TO_KG / 1000
  const propaneUsd = sum(m => m.propane_usd)
  const propaneGalEntered = sum(m => m.propane_gal)
  const propaneGal = propaneGalEntered > 0 ? propaneGalEntered : propaneUsd / Number(f.propane_usd_per_gal || 3.95)
  const scope1 = propaneGal * Number(f.propane_kg_co2_per_gal || 5.72) / 1000
  const iaKg = sum(m => m.resin_ia_lb) * LB_TO_KG
  const plaKg = sum(m => m.resin_pla_lb) * LB_TO_KG
  const resinMt = (iaKg + plaKg) / 1000
  const cat1Ia = iaKg * Number(f.resin_ia_kgco2e_per_kg || 1.5) / 1000
  const cat1Pla = plaKg * Number(f.resin_pla_kgco2e_per_kg || 0.5) / 1000
  const cat1Paper = paperMt * Number(f.paper_kgco2e_per_kg || 0.9)
  const scope3Cat1 = cat1Ia + cat1Pla + cat1Paper
  const scope3Cat3 = scope2Location * Number(f.scope3_cat3_share_of_scope2 || 0.05)
  const scope12 = scope1 + scope2Location
  const total = scope12 + scope3Cat1 + scope3Cat3

  // Water, waste
  const waterCcf = sum(m => m.water_ccf)
  const waterGal = waterCcf * Number(f.ccf_to_gal || 748.052)
  const bottles = sum(m => m.bottles_avoided)
  const bottlesMt = bottles * Number(f.bottle_g || 9.25) / 1e6
  const foodWasteMt = sum(m => m.food_waste_lb) * LB_TO_KG / 1000
  const corrugateRecycledMt = sum(m => m.corrugate_recycled_mt)
  const mixedRecyclingMt = sum(m => m.mixed_recycling_mt)

  // Intensities
  const kwhPerSrp = srps ? kwh / srps : 0
  const kwhPerKgResin = resinMt ? kwh / (resinMt * 1000) : 0
  const gPerPiece = pieces ? (resinMt * 1e6) / pieces : 0
  const co2PerSrpKg = srps ? (scope12 * 1000) / srps : 0

  // Market comparison: same resin mass made from conventional plastics
  const ppMt = resinMt * Number(bm.pp_resin_kgco2e_per_kg || 1.9)
  const psMt = resinMt * Number(bm.ps_resin_kgco2e_per_kg || 3.1)
  const ourResinMt = cat1Ia + cat1Pla
  const avoidedVsPp = Math.max(0, ppMt - ourResinMt)
  const avoidedVsPs = Math.max(0, psMt - ourResinMt)
  // Plastic packaging avoided: a typical plastic cutlery pack uses a film/clamshell; we ship 0 MT plastic packaging.
  const plasticPackAvoidedMt = packs * Number(bm.plastic_cutlery_pack_plastic_g || 4) / 1e6

  // Carbon market equivalence (reference only; not issued credits)
  const avoidPrice = Number(cm.avoidance_usd_per_t || 7), removalPrice = Number(cm.removal_usd_per_t || 26), recPrice = Number(cm.rec_usd_per_mwh || 4)
  const creditValueLow = avoidedVsPp * avoidPrice, creditValueHigh = avoidedVsPs * removalPrice
  const recCost = kwh / 1000 * recPrice
  const offsetScope1Cost = scope1 * avoidPrice
  const neutralCost = recCost + offsetScope1Cost

  return {
    srps, packs, pieces, bySku, packMt, caseMt, paperMt, recycledMt, virginMt, fscMt, recycledShare,
    kwh, monthsWithKwh, scope1, scope2Location, scope2Market, scope12, propaneUsd, propaneGal,
    iaKg, plaKg, resinMt, cat1Ia, cat1Pla, cat1Paper, scope3Cat1, scope3Cat3, total,
    waterCcf, waterGal, bottles, bottlesMt, foodWasteMt, corrugateRecycledMt, mixedRecyclingMt,
    kwhPerSrp, kwhPerKgResin, gPerPiece, co2PerSrpKg,
    ppMt, psMt, ourResinMt, avoidedVsPp, avoidedVsPs, plasticPackAvoidedMt,
    avoidPrice, removalPrice, recPrice, creditValueLow, creditValueHigh, recCost, offsetScope1Cost, neutralCost,
  }
}

/** Which inputs are still missing for a month (used by the monthly request email and the form). */
export function missingFor(m: SusMonth | undefined): string[] {
  const out: string[] = []
  if (!m || !m.srps_total) out.push('SRPs produced by SKU (A24, A48, F24, F48, K48, S24, S48)')
  if (!m || m.kwh == null) out.push('Grid electricity (kWh) from the SCE bill')
  if (!m || m.water_ccf == null) out.push('Water usage (CCF) from the utility bill, if a bill arrived that month')
  if (!m || (m.propane_usd == null && m.propane_gal == null)) out.push('Forklift propane: gallons from the supplier invoice (or spend in $)')
  if (!m || (m.resin_ia_lb == null && m.resin_pla_lb == null)) out.push('Resin received (lb): IA and PLA')
  if (!m || m.bottles_avoided == null) out.push('Water bottles avoided by the RO filter (count)')
  if (!m || m.food_waste_lb == null) out.push('Food waste composted on site (lb)')
  if (!m || (m.corrugate_recycled_mt == null && m.mixed_recycling_mt == null)) out.push('Recycling hauled off site (corrugate and mixed, from hauler tickets), if any')
  return out
}

export const fmt = {
  int: (n: number) => Math.round(n).toLocaleString('en-US'),
  n1: (n: number) => (Math.round(n * 10) / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  n2: (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  pct: (n: number) => `${Math.round(n * 100)}%`,
  usd: (n: number) => `$${Math.round(n).toLocaleString('en-US')}`,
  month: (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
}
