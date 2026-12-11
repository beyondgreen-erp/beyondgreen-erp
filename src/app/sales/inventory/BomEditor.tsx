'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'

// ── Types ──────────────────────────────────────────────────────────────────
interface ProductProp {
  sku: string
  product_name: string
  category: string | null
  weight_per_unit_grams: number | null
  bom_cost: number | null
  distribution_price: number | null
  wholesale_price: number | null
  msrp: number | null
  imap: number | null
  map_price: number | null
  case_qty: number | null
  case_cost: number | null
  [key: string]: any
}

import { conversionFactor, describeLadder } from '@/lib/uom'
import { rolledCostMap } from '@/lib/bomRollup'

type Basis = 'percentage' | 'pcs_unit' | 'pcs_pack' | 'pcs_case'

/**
 * The row label the production team's build sheet uses. It is presentation only: every cost in
 * this editor is driven by `basis`, so relabelling a row never moves a number.
 */
type Role = 'rm' | 'color' | 'ink' | 'pack' | 'case' | 'print_plate' | 'paper_core' | 'label' | 'component' | 'other'

interface BomRow {
  id: string
  component_sku: string
  product_name: string
  category: string | null
  unit_cost: number
  rolled: boolean   // true when unit_cost came from the component's own BOM, not its stored cost
  basis: Basis
  qty_value: number  // percentage (0-100) or pcs count
  linked: boolean    // component_sku resolves to a live Inventory product (Ultron)
  role: Role         // stored label, or the auto-classified one when the row has none yet
  roleAuto: boolean  // true while the label is still a guess the user has not confirmed
  notes: string      // free text, same field the collection spreadsheet asks for
}

interface SearchResult {
  sku: string
  product_name: string
  category: string | null
  unit_cost: number | null
}

interface Props {
  product: ProductProp
  onClose: () => void
  onUpdate?: () => void
}

// ── Constants ──────────────────────────────────────────────────────────────
const TIERS = [
  { key: 'distribution_price', label: 'Distribution', mult: 2.5 },
  { key: 'wholesale_price',    label: 'Wholesale',    mult: 4   },
  { key: 'msrp',               label: 'MSRP',         mult: 8   },
  { key: 'imap',               label: 'IMAP',         mult: 6   },
  { key: 'map_price',          label: 'MAP',          mult: 5   },
] as const

const PKG_CATEGORIES = ['Packaging', 'Print Plates']
const defaultBasis = (cat: string | null): Basis =>
  cat && PKG_CATEGORIES.includes(cat) ? 'pcs_unit' : 'percentage'

/**
 * Basis labels carrying this product's real pack and case counts, so whoever picks "pcs / case"
 * can see they are entering a number that gets divided by 12 and not guess at it.
 */
function basisOptions(packQty: number, caseQty: number) {
  return [
    { v: 'percentage' as Basis, label: '% by weight' },
    { v: 'pcs_unit' as Basis,   label: 'pcs / unit' },
    { v: 'pcs_pack' as Basis,   label: packQty > 1 ? `pcs / pack (${packQty})` : 'pcs / pack' },
    { v: 'pcs_case' as Basis,   label: caseQty > 1 ? `pcs / case (${caseQty})` : 'pcs / case' },
  ]
}

/** The stocking UOM and pack/case ladder, written out the way the warehouse states it. */
function uomSummary(p: ProductProp, packQty: number, caseQty: number): string {
  const bits: string[] = []
  const uom = String(p.unit_of_measure ?? '').trim()
  if (uom) bits.push(`UOM: ${uom}`)
  const pcsPack = Number(p.pieces_per_pack ?? 0)
  const packsCase = Number(p.packs_per_case ?? 0)
  if (pcsPack > 0) bits.push(`${pcsPack.toLocaleString()} pcs/pack`)
  else if (packQty > 1) bits.push(`${packQty.toLocaleString()} per pack`)
  if (packsCase > 0) bits.push(`${packsCase.toLocaleString()} packs/case`)
  bits.push(`Case = ${caseQty.toLocaleString()} ${uom || 'unit'}${!uom && caseQty !== 1 ? 's' : ''}`)
  return bits.join('  \u00b7  ')
}

const BASIS_LABEL: Record<Basis, string> = {
  percentage: '% by weight',
  pcs_unit: 'pcs / unit',
  pcs_pack: 'pcs / pack',
  pcs_case: 'pcs / case',
}

// ── Build-sheet roles ───────────────────────────────────────────────────────
// Listed in the order the production team fills them in, so the components table reads down the
// page the same way their sheet does: resins first, then colour and ink, then what it is packed
// into, then the tooling and consumables.
const ROLES: { key: Role; label: string }[] = [
  { key: 'rm',          label: 'RM (KG/LB)' },
  { key: 'color',       label: 'Color' },
  { key: 'ink',         label: 'INK' },
  { key: 'pack',        label: 'Packs' },
  { key: 'case',        label: 'Cases' },
  { key: 'print_plate', label: 'Print Plate' },
  { key: 'paper_core',  label: 'Paper Core' },
  { key: 'label',       label: 'Custom Labels' },
  { key: 'component',   label: 'Component' },
  { key: 'other',       label: 'Other' },
]
const ROLE_ORDER = Object.fromEntries(ROLES.map((r, i) => [r.key, i])) as Record<Role, number>

/**
 * What the 100% of unit weight is made of: the resins and the colour. Ink is costed by weight the
 * same way, but it is laid on top of a finished part rather than blended into it, so counting it
 * would push the blend over 100 and force whoever is entering it to fudge the figure down.
 */
const countsTowardWeight = (role: Role, basis: Basis) => basis === 'percentage' && role !== 'ink'

/**
 * The blank rows every finished good starts with, in the order and the quantity the collection
 * spreadsheet lays them out - two resin lines, then colour, ink, and what it is packed into.
 * A slot disappears as soon as a component is filed under it, so a product that only needs one
 * resin is never nagged about the second. Nothing here is stored: these are prompts, not data.
 */
const SLOT_TEMPLATE: Role[] = ['rm', 'rm', 'color', 'ink', 'pack', 'case', 'print_plate', 'paper_core', 'label']

/**
 * Best guess at a row's label from what Inventory already knows.
 *
 * The component's category settles most of it, but a colour masterbatch, an ink and a resin are
 * all filed under Raw Material or Additives, so the name and SKU are checked for the words the
 * team actually uses first. Whatever this returns is only a default — the row's own dropdown
 * overrides it and that choice is what gets saved.
 */
const CONTENT_CATEGORIES = ['Finished Goods', 'WIP', 'Component', 'Composter Components', 'Molded Fiber', 'Mold']

function classifyRole(sku: string, name: string, category: string | null, basis: Basis): Role {
  const hay = `${sku} ${name}`.toLowerCase()
  if (/\bink\b|\bink[- ]/.test(hay)) return 'ink'
  if (/colou?r|masterbatch|master batch|pigment|\bmb\b/.test(hay)) return 'color'
  if (/paper\s*core|\bcore\b/.test(hay)) return 'paper_core'
  if (/label/.test(hay)) return 'label'
  if (/print\s*plate|\bplate\b|cylinder/.test(hay)) return 'print_plate'
  if (category === 'Print Plates') return 'print_plate'
  if (category === 'Raw Material' || category === 'Additives') return 'rm'
  // A sub-assembly is the contents, not what it is packed into — a kit built from loose cutlery
  // is counted per case but is nobody's idea of a "Case" row, so it lands in Other until labelled.
  if (CONTENT_CATEGORIES.includes(category ?? '')) return 'other'
  if (basis === 'pcs_case') return 'case'
  if (basis === 'pcs_pack') return 'pack'
  if (category === 'Packaging') return 'pack'
  return 'other'
}
const isRole = (v: unknown): v is Role => typeof v === 'string' && v in ROLE_ORDER

const CAT_COLORS: Record<string, { bg: string; fg: string }> = {
  'Raw Material':         { bg: '#FEF3C7', fg: '#92400E' },
  'Packaging':            { bg: '#DBEAFE', fg: '#1E40AF' },
  'Additives':            { bg: '#FCE7F3', fg: '#9D174D' },
  'WIP':                  { bg: '#CFFAFE', fg: '#155E75' },
  'Print Plates':         { bg: '#EDE9FE', fg: '#5B21B6' },
  'Composter Components': { bg: '#CCFBF1', fg: '#115E59' },
  'Component':            { bg: '#F1F3F7', fg: '#4B5563' },
}
const catStyle = (c: string | null) => (c && CAT_COLORS[c]) || { bg: '#F1F3F7', fg: '#4B5563' }

const fmt2 = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0)
const fmt4 = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(n || 0)

const GRAMS_PER_LB = 453.592
const inp = 'bg-white border border-[#E4E6EE] text-[#1A1D2E] rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#00863F]/40 transition'


/**
 * One blank build-sheet line. It carries its own SKU search so a row can be filled where it sits,
 * the way the team fills a cell on the sheet, instead of scrolling to the add bar for every part.
 * The row only writes once a SKU and a quantity are both in hand.
 */
function SlotRow({ slotKey, role, label, excludeSku, badge, onAdd, onDismiss, packQty, caseQty, register }: {
  slotKey: string
  role: Role
  label: string
  excludeSku: string
  badge: (c: string | null) => React.ReactNode
  onAdd: (sku: string, basis: Basis, qty: number, notes: string) => Promise<string | null>
  onDismiss: () => void
  packQty: number
  caseQty: number
  register: (key: string, flush: (() => Promise<void>) | null) => void
}) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<SearchResult | null>(null)
  const [basis, setBasis] = useState<Basis>(role === 'rm' || role === 'color' || role === 'ink' ? 'percentage' : role === 'case' ? 'pcs_case' : (role === 'pack' || role === 'paper_core') && packQty > 1 ? 'pcs_pack' : 'pcs_unit')
  const [qty, setQty] = useState('')
  const [notes, setNotes] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)
  const qtyRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    function h(e: MouseEvent) { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  useEffect(() => {
    if (q.length < 2) { setResults([]); setOpen(false); return }
    const t = setTimeout(async () => {
      const { data } = await sb.from('products')
        .select('sku,product_name,category,unit_cost')
        .or(`sku.ilike.%${q}%,product_name.ilike.%${q}%`)
        .neq('sku', excludeSku)
        .order('sku').limit(40)
      // category <> 'Finished Goods' in SQL also drops items with no category (NULL), which hid
      // print plates and other components. Filter finished goods out here instead.
      setResults(((data ?? []) as SearchResult[]).filter(r => r.category !== 'Finished Goods').slice(0, 8)); setOpen(true)
    }, 180)
    return () => clearTimeout(t)
  }, [q, sb, excludeSku])

  function pick(r: SearchResult) {
    setPicked(r); setBasis(defaultBasis(r.category)); setQ(''); setOpen(false)
    setTimeout(() => qtyRef.current?.focus(), 50)
  }

  // One in-flight write at a time. Without this an auto-save on blur and a click on the tick can
  // both fire for the same line and file the component twice.
  const sending = useRef(false)
  async function commit() {
    const n = parseFloat(qty)
    if (!picked || !n || n <= 0 || sending.current) return
    sending.current = true
    setBusy(true); setErr('')
    const e = await onAdd(picked.sku, basis, n, notes.trim())
    sending.current = false
    setBusy(false)
    if (e) { setErr(e); return }
    setPicked(null); setQty(''); setNotes('')
  }

  const ready = !!picked && !!parseFloat(qty)

  // The line saves itself the moment it has a SKU and a quantity and you move on, so nobody has to
  // find a button. The parent also holds a handle to it, so "Save BOM" can flush a half-typed row.
  const commitRef = useRef(commit)
  commitRef.current = commit
  const rowKey = `${excludeSku}::${slotKey}`
  useEffect(() => {
    register(rowKey, async () => { await commitRef.current() })
    return () => register(rowKey, null)
  }, [register, rowKey])
  const autoSave = () => { if (ready && !sending.current) setTimeout(() => commitRef.current(), 120) }

  return (
    <tr className="bg-[#FCFCFD]">
      <td className="px-2.5 py-2 align-top">
        <span className="inline-block text-[11px] font-semibold text-gray-400 border border-dashed border-[#D7DAE3] rounded-lg px-2 py-1 w-full min-w-[136px] whitespace-nowrap">{label}</span>
      </td>
      <td className="px-2.5 py-2 align-top">
        <div className="relative" ref={boxRef}>
          {picked ? (
            <div className="flex items-center gap-1.5">
              <span className="font-mono font-semibold text-[#0F7A4E] text-[12px]">{picked.sku}</span>
              {badge(picked.category)}
              <button onClick={() => setPicked(null)} title="Clear" className="text-gray-400 hover:text-gray-700 ml-auto">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
              </button>
            </div>
          ) : (
            <input value={q} onChange={e => setQ(e.target.value)} onFocus={() => q.length >= 2 && setOpen(true)}
              placeholder="Search SKU..." className={inp + ' w-full !py-1 !px-1.5 text-[11px] !bg-transparent border-dashed'} />
          )}
          {picked && <div className="text-gray-500 leading-snug break-words mt-0.5">{picked.product_name}</div>}
          {open && results.length > 0 && !picked && (
            <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-[#E4E6EE] rounded-lg shadow-xl z-30 overflow-hidden max-h-52 overflow-y-auto min-w-[240px]">
              {results.map(r => (
                <button key={r.sku} onMouseDown={() => pick(r)} className="w-full text-left px-3 py-2 border-b border-[#F1F3F7] last:border-0 hover:bg-[#F2F6FF]">
                  <div className="flex items-center gap-2"><span className="text-[#0F7A4E] font-mono font-bold text-xs">{r.sku}</span>{badge(r.category)}</div>
                  <div className="flex items-center justify-between mt-0.5"><p className="text-gray-600 truncate text-xs">{r.product_name}</p>{r.unit_cost != null && <p className="text-gray-400 text-xs ml-2 whitespace-nowrap">{fmt2(r.unit_cost)}</p>}</div>
                </button>
              ))}
            </div>
          )}
          {err && <p className="text-red-600 text-[10px] mt-0.5">{err}</p>}
        </div>
      </td>
      <td className="px-2 py-2 align-top">
        <select value={basis} onChange={ev => setBasis(ev.target.value as Basis)} className={inp + ' w-full !min-w-[124px] !py-1 !px-1.5 text-[11px] cursor-pointer !bg-transparent border-dashed'}>
          {basisOptions(packQty, caseQty).map(o => <option key={o.v} value={o.v}>{o.label}</option>)}
        </select>
      </td>
      <td className="px-2 py-2 align-top">
        <input ref={qtyRef} type="number" min="0" step="0.01" value={qty} onChange={e => setQty(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && commit()} onBlur={autoSave} placeholder={basis === 'percentage' ? '%' : 'pcs'}
          className={inp + ' w-full !min-w-[52px] text-right !py-1 !px-1.5 text-[11px] !bg-transparent border-dashed'} />
      </td>
      <td className="px-2 py-2 text-right text-gray-300 align-top">{picked?.unit_cost != null ? fmt2(picked.unit_cost) : '—'}</td>
      <td className="px-2.5 py-2 text-right text-gray-300 align-top">&#8212;</td>
      <td className="px-2 py-2 align-top">
        <input value={notes} onChange={e => setNotes(e.target.value)} onKeyDown={e => e.key === 'Enter' && commit()} onBlur={autoSave}
          placeholder="&#8212;" className={inp + ' w-full !min-w-[96px] !py-1 !px-1.5 text-[11px] !bg-transparent border-dashed'} />
      </td>
      <td className="px-1 py-2 text-center align-top">
        {picked || q.length > 0 ? (
          <button onClick={commit} disabled={!ready || busy} title={ready ? 'Save this line' : 'Pick a SKU and a quantity'}
            className="text-[#00863F] disabled:text-gray-200 hover:bg-emerald-50 rounded p-0.5">
            {busy ? <span className="text-[10px]">...</span> : <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7"/></svg>}
          </button>
        ) : (
          <button onClick={onDismiss} title="Remove this blank line"
            className="text-gray-300 hover:text-red-500 hover:bg-red-50 rounded p-1.5">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        )}
      </td>
    </tr>
  )
}

// ── Component ────────────────────────────────────────────────────────────────
export default function BomEditor({ product, onClose, onUpdate }: Props) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])

  const [components, setComponents] = useState<BomRow[]>([])
  // Build-sheet slots the user has waved off this session, counted per role. A deleted component
  // whose role is on the template would otherwise be replaced by a blank prompt instantly; this is
  // how that blank is suppressed, and how a user clears template rows they do not need.
  const [dismissed, setDismissed] = useState<Record<string, number>>({})
  const [weightGrams, setWeightGrams] = useState(String(product.weight_per_unit_grams ?? ''))
  const [productionCost, setProductionCost] = useState('0')
  // Total cost per stocking unit from Veejay's costing sheet (products.unit_cost). The BOM builds
  // material bottom-up; the gap between the two is what production (labor, overhead) costs.
  const [sheetCost, setSheetCost] = useState(0)
  const [loading, setLoading] = useState(true)

  const [addQuery, setAddQuery] = useState('')
  const [addSku, setAddSku] = useState('')
  const [addSkuName, setAddSkuName] = useState('')
  const [addSkuCat, setAddSkuCat] = useState<string | null>(null)
  const [addBasis, setAddBasis] = useState<Basis>('percentage')
  const [addRole, setAddRole] = useState<Role>('rm')
  const [addQty, setAddQty] = useState('')
  const [addNotes, setAddNotes] = useState('')
  const [addErr, setAddErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [showDrop, setShowDrop] = useState(false)
  const dropRef = useRef<HTMLDivElement>(null)
  const addQtyRef = useRef<HTMLInputElement>(null)

  const [savingWeight, setSavingWeight] = useState(false)
  const [savingProdCost, setSavingProdCost] = useState(false)
  const [savingTier, setSavingTier] = useState<string | null>(null)
  const [savingAll, setSavingAll] = useState(false)
  const [savingCase, setSavingCase] = useState(false)
  const [msg, setMsg] = useState('')
  // Duplicate-BOM-to-another-SKU: pick a target product, then this BOM overwrites (or becomes) theirs.
  const [dupOpen, setDupOpen] = useState(false)
  const [dupQuery, setDupQuery] = useState('')
  const [dupResults, setDupResults] = useState<{ sku: string; product_name: string; category: string | null }[]>([])
  const [dupTarget, setDupTarget] = useState<{ sku: string; product_name: string } | null>(null)
  const [dupTargetBomCount, setDupTargetBomCount] = useState<number | null>(null)
  const [dupBusy, setDupBusy] = useState(false)
  const [dupErr, setDupErr] = useState('')

  // ── Load ──────────────────────────────────────────────────────────────────
  const loadBom = useCallback(async () => {
    setLoading(true)
    let bomRows: any[] = []
    const { data: d1, error: e1 } = await sb.from('product_bom').select('*').eq('finished_good_sku', product.sku)
    if (!e1) bomRows = d1 ?? []
    else { const { data: d2 } = await sb.from('product_bom').select('*').eq('sku', product.sku); bomRows = d2 ?? [] }

    const { data: pd } = await sb.from('products').select('production_cost,unit_cost').eq('sku', product.sku).maybeSingle()
    if (pd?.production_cost != null) setProductionCost(String(pd.production_cost))
    setSheetCost(Number(pd?.unit_cost) || 0)

    if (!bomRows.length) { setComponents([]); setLoading(false); return }

    const compSkus = Array.from(new Set(bomRows.map((r: any) => r.component_sku).filter(Boolean))) as string[]
    const { data: prods } = await sb.from('products').select('sku,product_name,category,unit_cost').in('sku', compSkus)
    const pm: Record<string, any> = {}
    for (const p of (prods ?? []) as any[]) pm[p.sku] = p
    // A component can be a child SKU with a BOM of its own. Where it has one, cost it at
    // what that BOM comes to rather than the flat number typed on the product, so a resin
    // price change reaches the finished good instead of stopping one level short.
    const rolled = await rolledCostMap(sb, compSkus)

    const rows: BomRow[] = bomRows.map((r: any) => {
      const comp = pm[r.component_sku]
      const linked = !!comp
      const cat = comp?.category ?? null
      const uom = r.uom_type === 'percentage' ? 'percentage' : (r.uom_type === 'pcs' || r.uom_type === 'pcs_pack') ? 'pcs' : (defaultBasis(cat) === 'percentage' ? 'percentage' : 'pcs')
      const basis: Basis = uom === 'percentage'
        ? 'percentage'
        : r.is_case_level ? 'pcs_case'
        : r.uom_type === 'pcs_pack' ? 'pcs_pack'
        : 'pcs_unit'
      const name = comp?.product_name ?? ''
      return {
        id: r.id,
        component_sku: r.component_sku,
        product_name: comp?.product_name ?? '— (not in inventory)',
        category: cat,
        unit_cost: rolled[r.component_sku] ?? Number(comp?.unit_cost ?? 0),
      rolled: rolled[r.component_sku] !== undefined,
        basis,
        qty_value: r.qty_value != null ? Number(r.qty_value) : Number(r.percentage ?? 0),
        linked,
        role: isRole(r.role) ? r.role : classifyRole(r.component_sku, name, cat, basis),
        roleAuto: !isRole(r.role),
        notes: r.notes ?? '',
      }
    })
    rows.sort((a, b) => (ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) || a.component_sku.localeCompare(b.component_sku))
    setComponents(rows)
    setLoading(false)
  }, [sb, product.sku])

  useEffect(() => { loadBom() }, [loadBom])

  useEffect(() => {
    function h(e: MouseEvent) { if (dropRef.current && !dropRef.current.contains(e.target as Node)) setShowDrop(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  // ── Derived ─────────────────────────────────────────────────────────────────
  const wG = parseFloat(weightGrams) || 0
  // Every line is costed per STOCKING UNIT (the pack, case, roll or piece the SKU is sold in), the
  // same unit stock is deducted in. "pcs / unit" means per stocking unit. Unit weight is entered per
  // piece (one bag, straw, fork), so % by weight is scaled up by the pieces in a stocking unit.
  // Per-piece costs are shown alongside so a $0.16 core reads as $0.0008 per bag.
  const stockUom = String(product.unit_of_measure ?? '').trim().toUpperCase()
  const stockIsCase = /^(CASE|CASES|CS|CTN|CARTON)$/.test(stockUom)
  // Stocking units in one shipping case (case_qty is kept in stocking units).
  const caseQty = stockIsCase ? 1 : (product.case_qty || 1)
  // Pieces in one stocking unit: 200 for a PKS of 200 bags, 1 for PCS/EA/ROLLS.
  const pcsPerStock = useMemo(() => {
    const f = conversionFactor(product, 'PCS')
    return f.known && f.factor > 0 && f.factor < 1 ? Math.round(1 / f.factor) : 1
  }, [product])
  const packQty = Math.max(1, Number(product.pieces_per_pack) || (stockIsCase ? 1 : pcsPerStock))

  const extOf = useCallback((c: { basis: Basis; qty_value: number; unit_cost: number }) => {
    if (c.basis === 'percentage') return (c.qty_value / 100) * wG * pcsPerStock * (c.unit_cost / GRAMS_PER_LB)
    if (c.basis === 'pcs_unit') return c.qty_value * c.unit_cost
    if (c.basis === 'pcs_pack') return (c.qty_value * c.unit_cost) * (pcsPerStock / packQty) // packs in a stocking unit
    return (c.qty_value * c.unit_cost) / caseQty // stocking units in a shipping case
  }, [wG, packQty, pcsPerStock, caseQty])

  const computedRows = useMemo(() => components.map(c => ({ ...c, extended_cost: extOf(c) })), [components, extOf])

  /**
   * The build-sheet slots this product has not filled yet. Each template entry is cancelled out by
   * one saved component of the same role, so the blanks on screen are exactly the ones still owed.
   */
  const emptySlots = useMemo(() => {
    const left: Record<string, number> = {}
    for (const r of SLOT_TEMPLATE) left[r] = (left[r] ?? 0) + 1
    for (const c of components) if (left[c.role] > 0) left[c.role] -= 1
    for (const [r, n] of Object.entries(dismissed)) left[r] = Math.max(0, (left[r] ?? 0) - n)
    const out: { role: Role; label: string; key: string }[] = []
    for (const r of ROLES) {
      for (let i = 0; i < (left[r.key] ?? 0); i++) out.push({ role: r.key, label: r.label, key: r.key + '-' + i })
    }
    return out
  }, [components, dismissed])

  /** Save a filled-in slot. Returns an error message, or null when the row went in. */
  // Handles onto the blank rows, so "Save BOM" can file a line someone typed but never tabbed out of.
  const slotFlush = useRef<Map<string, () => Promise<void>>>(new Map())
  const registerSlot = useCallback((key: string, flush: (() => Promise<void>) | null) => {
    if (flush) slotFlush.current.set(key, flush)
    else slotFlush.current.delete(key)
  }, [])
  const [savingBom, setSavingBom] = useState(false)
  async function saveBom() {
    setSavingBom(true)
    for (const f of Array.from(slotFlush.current.values())) { try { await f() } catch { /* row shows its own error */ } }
    // A component typed into the "+ Add component" row and not yet added counts too —
    // "Save BOM" used to report success while silently leaving it out.
    if (addSku && addQty) await addComponent()
    await loadBom()
    setSavingBom(false)
    flash('BOM saved.')
  }

  const addFromSlot = useCallback(async (role: Role, sku: string, basis: Basis, qty: number, notes: string) => {
    const pctSoFar = components.filter(c => countsTowardWeight(c.role, c.basis)).reduce((t, c) => t + c.qty_value, 0)
    if (countsTowardWeight(role, basis) && pctSoFar + qty > 100.001) return 'Total % would be ' + (pctSoFar + qty).toFixed(2) + ' (max 100)'
    const { error } = await sb.from('product_bom').insert({
      finished_good_sku: product.sku, component_sku: sku,
      percentage: basis === 'percentage' ? qty : 0, qty_value: qty, role, notes: notes || null,
      uom_type: basis === 'percentage' ? 'percentage' : basis === 'pcs_pack' ? 'pcs_pack' : 'pcs',
      is_case_level: basis === 'pcs_case',
    })
    if (error) return error.message
    loadBom()
    return null
  }, [sb, product.sku, components, loadBom])

  const totals = useMemo(() => {
    let rawMat = 0, unitPkg = 0, casePkg = 0
    for (const c of computedRows) {
      if (c.basis === 'percentage') rawMat += c.extended_cost
      else if (c.basis === 'pcs_unit' || c.basis === 'pcs_pack') unitPkg += c.extended_cost
      else casePkg += c.extended_cost
    }
    const totalMat = rawMat + unitPkg + casePkg
    return { rawMat, unitPkg, casePkg, totalMat, perPiece: totalMat / Math.max(1, pcsPerStock) }
  }, [computedRows, pcsPerStock])

  const totalPct = computedRows.filter(c => countsTowardWeight(c.role, c.basis)).reduce((s, c) => s + c.qty_value, 0)
  const anyPct = computedRows.some(c => countsTowardWeight(c.role, c.basis))
  const missingCost = computedRows.filter(c => (c.unit_cost || 0) === 0)
  const prodCostNum = parseFloat(productionCost) || 0
  const totalCost = totals.totalMat + prodCostNum
  const caseCostTotal = totalCost * caseQty
  // Production cost implied by the costing sheet: sheet total minus what the BOM's materials cost.
  const impliedProd = sheetCost > 0 ? sheetCost - totals.totalMat : 0
  const lbsPerStock = (wG * pcsPerStock) / GRAMS_PER_LB
  // Prices follow the costing sheet when there is one, so they match what finance signed off on.
  const priceBase = sheetCost > 0 ? sheetCost : totalCost
  const suggested: Record<string, number> = {}
  for (const t of TIERS) suggested[t.key] = priceBase * t.mult

  // ── Search (Ultron: live inventory products) ───────────────────────────────
  useEffect(() => {
    if (addQuery.length < 2) { setSearchResults([]); setShowDrop(false); return }
    const t = setTimeout(async () => {
      const { data } = await sb.from('products')
        .select('sku,product_name,category,unit_cost')
        .or(`sku.ilike.%${addQuery}%,product_name.ilike.%${addQuery}%`)
        .neq('sku', product.sku)
        .order('sku').limit(40)
      // category <> 'Finished Goods' in SQL also drops items with no category (NULL), which hid
      // print plates and other components. Filter finished goods out here instead.
      setSearchResults(((data ?? []) as SearchResult[]).filter(r => r.category !== 'Finished Goods').slice(0, 8)); setShowDrop(true)
    }, 180)
    return () => clearTimeout(t)
  }, [addQuery, sb, product.sku])

  function selectResult(r: SearchResult) {
    const basis = defaultBasis(r.category)
    setAddSku(r.sku); setAddSkuName(r.product_name); setAddSkuCat(r.category)
    setAddBasis(basis)
    setAddRole(classifyRole(r.sku, r.product_name, r.category, basis))
    setAddQuery(''); setShowDrop(false)
    setTimeout(() => addQtyRef.current?.focus(), 50)
  }

  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 3000) }

  // ── Duplicate BOM to another SKU ───────────────────────────────────────────
  useEffect(() => {
    if (!dupOpen) return
    const t = setTimeout(async () => {
      const q = dupQuery.trim()
      let query = sb.from('products').select('sku,product_name,category').neq('sku', product.sku).order('sku').limit(25)
      if (q.length >= 1) query = sb.from('products').select('sku,product_name,category').or(`sku.ilike.%${q}%,product_name.ilike.%${q}%`).neq('sku', product.sku).order('sku').limit(25)
      const { data } = await query
      setDupResults((data ?? []) as any)
    }, 180)
    return () => clearTimeout(t)
  }, [dupQuery, dupOpen, sb, product.sku])

  async function pickDupTarget(r: { sku: string; product_name: string }) {
    setDupTarget(r); setDupErr(''); setDupTargetBomCount(null)
    const { count } = await sb.from('product_bom').select('id', { count: 'exact', head: true }).eq('finished_good_sku', r.sku)
    setDupTargetBomCount(count ?? 0)
  }

  async function doDuplicate() {
    if (!dupTarget || dupBusy) return
    if (!components.length) { setDupErr('This BOM has no components to copy.'); return }
    setDupBusy(true); setDupErr('')
    // Copy the raw source rows verbatim so every field (basis, qty, role, notes) carries over exactly.
    const { data: src, error: se } = await sb.from('product_bom').select('*').eq('finished_good_sku', product.sku)
    if (se) { setDupErr('Could not read this BOM: ' + se.message); setDupBusy(false); return }
    const rows = src ?? []
    if (!rows.length) { setDupErr('No BOM rows found to copy.'); setDupBusy(false); return }
    // Overwrite the target's current BOM (if any), then write the copies.
    const { error: de } = await sb.from('product_bom').delete().eq('finished_good_sku', dupTarget.sku)
    if (de) { setDupErr('Could not clear the target BOM: ' + de.message); setDupBusy(false); return }
    const copies = rows.map((r: any) => {
      const c: any = { ...r }
      delete c.id; delete c.created_at; delete c.updated_at
      c.finished_good_sku = dupTarget.sku
      return c
    })
    const { error: ie } = await sb.from('product_bom').insert(copies)
    if (ie) { setDupErr('Could not copy the BOM: ' + ie.message); setDupBusy(false); return }
    setDupBusy(false); setDupOpen(false)
    flash(`BOM copied to ${dupTarget.sku} (${copies.length} component${copies.length === 1 ? '' : 's'}).`)
    setDupTarget(null); setDupQuery(''); setDupResults([]); setDupTargetBomCount(null)
    onUpdate?.()
  }

  // ── Persistence helpers ─────────────────────────────────────────────────────
  const basisToDb = (b: Basis) => ({
    uom_type: b === 'percentage' ? 'percentage' : b === 'pcs_pack' ? 'pcs_pack' : 'pcs',
    is_case_level: b === 'pcs_case',
  })

  async function saveWeight() {
    setSavingWeight(true)
    const { error } = await sb.from('products').update({ weight_per_unit_grams: wG || null }).eq('sku', product.sku)
    setSavingWeight(false); error ? flash('Error: ' + error.message) : (flash('Weight saved'), loadBom())
  }
  async function saveProdCost() {
    setSavingProdCost(true)
    const { error } = await sb.from('products').update({ production_cost: prodCostNum || 0 }).eq('sku', product.sku)
    setSavingProdCost(false); flash(error ? 'Error: ' + error.message : 'Production cost saved')
  }
  async function saveTier(key: string, val: number) {
    setSavingTier(key)
    const { error } = await sb.from('products').update({ [key]: val || null }).eq('sku', product.sku)
    setSavingTier(null); flash(error ? 'Error: ' + error.message : 'Saved')
  }
  async function saveAll() {
    setSavingAll(true)
    const patch: Record<string, any> = { weight_per_unit_grams: wG || null, bom_cost: totalCost || null, production_cost: prodCostNum || 0, case_cost: caseCostTotal || null }
    for (const t of TIERS) patch[t.key] = suggested[t.key] || null
    const { error } = await sb.from('products').update(patch).eq('sku', product.sku)
    setSavingAll(false); flash(error ? 'Error: ' + error.message : 'All pricing saved')
    if (!error && onUpdate) onUpdate()
  }
  async function saveCaseCost() {
    setSavingCase(true)
    const { error } = await sb.from('products').update({ case_cost: caseCostTotal || null }).eq('sku', product.sku)
    setSavingCase(false); flash(error ? 'Error: ' + error.message : 'Case cost saved')
  }

  /**
   * Walks down from startSku through product_bom looking for targetSku, and returns the
   * path that reaches it, or null. Now that a component carries its own BOM this is what
   * stops A -> B -> A. It is depth-capped and never revisits a SKU, so a loop already
   * sitting in the data cannot hang the editor.
   */
  async function bomPathTo(startSku: string, targetSku: string): Promise<string[] | null> {
    const seen = new Set<string>([startSku])
    let frontier: { sku: string; path: string[] }[] = [{ sku: startSku, path: [startSku] }]
    for (let depth = 0; depth < 12 && frontier.length; depth++) {
      const { data } = await sb.from('product_bom')
        .select('finished_good_sku,component_sku')
        .in('finished_good_sku', frontier.map(f => f.sku))
      const next: { sku: string; path: string[] }[] = []
      for (const r of ((data || []) as { finished_good_sku: string; component_sku: string }[])) {
        const parent = frontier.find(f => f.sku === r.finished_good_sku)
        if (!parent) continue
        const path = [...parent.path, r.component_sku]
        if (r.component_sku === targetSku) return path
        if (seen.has(r.component_sku)) continue
        seen.add(r.component_sku)
        next.push({ sku: r.component_sku, path })
      }
      frontier = next
    }
    return null
  }

  async function addComponent() {
    setAddErr('')
    if (!addSku) { setAddErr('Pick a component from search'); return }
    const qty = parseFloat(addQty)
    if (!qty || qty <= 0) { setAddErr('Enter a value greater than 0'); return }
    if (countsTowardWeight(addRole, addBasis) && totalPct + qty > 100.001) { setAddErr(`Total % would be ${(totalPct + qty).toFixed(2)} (max 100)`); return }
    if (addSku === product.sku) { setAddErr('A SKU cannot be a component of itself'); return }
    setAdding(true)
    const loop = await bomPathTo(addSku, product.sku)
    if (loop) {
      setAddErr('Circular BOM: ' + loop.join(' -> ') + ' already leads back to ' + product.sku + '.')
      setAdding(false); return
    }
    const db = basisToDb(addBasis)
    const { error } = await sb.from('product_bom').insert({
      finished_good_sku: product.sku, component_sku: addSku,
      percentage: addBasis === 'percentage' ? qty : 0, qty_value: qty, role: addRole, notes: addNotes.trim() || null, ...db,
    })
    if (error) { setAddErr(error.message); setAdding(false); return }
    setAddSku(''); setAddSkuName(''); setAddSkuCat(null); setAddQuery(''); setAddQty(''); setAddNotes(''); setAddBasis('percentage'); setAddRole('rm'); setAdding(false)
    loadBom()
  }
  async function deleteRow(id: string) {
    const row = components.find(c => c.id === id)
    const { error } = await sb.from('product_bom').delete().eq('id', id)
    if (error) { flash('Could not remove component: ' + error.message); return }
    setComponents(cs => cs.filter(c => c.id !== id))
    // Without this, a deleted component whose role is on the build sheet is replaced instantly by a
    // blank prompt of the same role, so the line looks like it never left. Suppress one slot of that
    // role; "+ Add component" below brings the line back if the delete was a mistake.
    if (row && SLOT_TEMPLATE.includes(row.role)) {
      setDismissed(d => ({ ...d, [row.role]: (d[row.role] ?? 0) + 1 }))
    }
    flash('Component removed.')
    onUpdate?.()
  }
  async function updateBasis(id: string, b: Basis) {
    setComponents(cs => cs.map(c => c.id === id ? { ...c, basis: b } : c))
    await sb.from('product_bom').update(basisToDb(b)).eq('id', id)
  }
  /** Pin a row's build-sheet label. Costs are untouched — only how the row is filed changes. */
  async function updateRole(id: string, role: Role) {
    setComponents(cs => {
      const next = cs.map(c => c.id === id ? { ...c, role, roleAuto: false } : c)
      next.sort((a, b) => (ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) || a.component_sku.localeCompare(b.component_sku))
      return next
    })
    const { error } = await sb.from('product_bom').update({ role }).eq('id', id)
    if (error) flash('Error: ' + error.message)
  }

  /** Free-text note on a component — matches the Notes column on the collection spreadsheet. */
  async function updateNotes(id: string, text: string) {
    setComponents(cs => cs.map(c => c.id === id ? { ...c, notes: text } : c))
    const { error } = await sb.from('product_bom').update({ notes: text || null }).eq('id', id)
    if (error) flash('Error: ' + error.message)
  }

  async function updateQtyValue(id: string, rawVal: string) {
    const v = parseFloat(rawVal)
    if (isNaN(v) || v < 0) return
    setComponents(cs => cs.map(c => c.id === id ? { ...c, qty_value: v } : c))
    const row = components.find(c => c.id === id)
    const patch: Record<string, any> = { qty_value: v }
    if (row?.basis === 'percentage') patch.percentage = v
    await sb.from('product_bom').update(patch).eq('id', id)
  }

  const CatBadge = ({ c }: { c: string | null }) => c ? (() => { const s = catStyle(c); return <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full whitespace-nowrap" style={{ background: s.bg, color: s.fg }}>{c}</span> })() : null

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 sm:p-6" onClick={onClose}>
      <div onClick={e => e.stopPropagation()}
        // Widened from 1000px when the Material column was added, so the components table still
        // shows every field without the horizontal scrollbar kicking in on a laptop screen.
        className="bg-[#F7F8FB] rounded-2xl w-full max-w-[1380px] max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-[#E4E6EE] bg-white shrink-0">
          <div className="min-w-0">
            <span className="text-[11px] text-[#7A3FB0] font-bold uppercase tracking-wider">BOM Editor</span>
            <h2 className="text-[#1A1D2E] font-semibold text-sm mt-0.5 truncate">
              <span className="text-[#0F7A4E] font-mono">{product.sku}</span>
              <span className="text-gray-400 mx-1.5">·</span>{product.product_name}
            </h2>
          </div>
          <div className="flex items-center gap-2 shrink-0 ml-4">
            <button onClick={() => { setDupOpen(true); setDupTarget(null); setDupQuery(''); setDupResults([]); setDupErr(''); setDupTargetBomCount(null) }}
              disabled={loading || !components.length}
              title={components.length ? 'Copy this BOM to another SKU' : 'Add components before copying'}
              className="text-xs px-3 py-1.5 rounded-lg bg-[#EFE7FB] hover:bg-[#E3D5F8] text-[#7A3FB0] font-medium disabled:opacity-50 whitespace-nowrap">Duplicate BOM &rarr;</button>
            <button onClick={onClose} className="text-gray-400 hover:text-gray-700 p-1 rounded-lg hover:bg-gray-100">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </div>
        </div>

        <div className="flex-1 flex overflow-hidden min-h-0">
          {/* LEFT: components */}
          <div className="flex flex-col overflow-hidden border-r border-[#E4E6EE]" style={{ width: '65%' }}>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {/* Weight */}
              <div className="flex items-center gap-2 flex-wrap">
                <label className="text-xs text-gray-500 whitespace-nowrap font-medium">Unit weight (g)</label>
                <input type="number" min="0" step="0.001" value={weightGrams} onChange={e => setWeightGrams(e.target.value)} className={inp + ' w-28'} />
                <button onClick={saveWeight} disabled={savingWeight} className="text-xs px-2.5 py-1.5 bg-[#EEF0F4] hover:bg-[#E2E6EE] text-gray-600 rounded-lg disabled:opacity-50">{savingWeight ? '…' : 'Save'}</button>
                <span className="text-xs text-gray-400">per piece</span>
                <span className="text-xs text-gray-500 ml-auto font-medium" title={describeLadder(product) || 'No pack/case conversions set on this product.'}>
                    {uomSummary(product, packQty, caseQty)}
                </span>
              </div>

              <StrawSpecs sb={sb} sku={product.sku} onSaved={m => { flash(m); if (onUpdate) onUpdate() }} />

              {/* Warnings */}
              {anyPct && Math.abs(totalPct - 100) > 0.1 && (
                <div className="text-[11px] rounded-lg px-3 py-2 bg-amber-50 border border-amber-200 text-amber-800">
                  Raw-material % adds up to <b>{totalPct.toFixed(2)}%</b> — should be 100% for an accurate per-unit material cost.
                </div>
              )}
              {missingCost.length > 0 && (
                <div className="text-[11px] rounded-lg px-3 py-2 bg-amber-50 border border-amber-200 text-amber-800">
                  {missingCost.length} component{missingCost.length === 1 ? '' : 's'} have no unit cost in Inventory ({missingCost.map(c => c.component_sku).join(', ')}) — set their cost so the BOM totals are complete.
                </div>
              )}

              {/* Components table */}
              <div className="bg-white border border-[#ECEEF3] rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs min-w-[760px]">
                    <thead>
                      <tr className="bg-[#FBFCFE] border-b border-[#EEF0F4] text-[10px] uppercase tracking-wide text-gray-400">
                        <th className="text-left font-semibold px-2.5 py-2 w-[116px]">Material</th>
                        <th className="text-left font-semibold px-2.5 py-2">Component</th>
                        <th className="text-left font-semibold px-2 py-2 w-[128px]">Basis</th>
                        <th className="text-right font-semibold px-2 py-2 w-[70px]">Qty</th>
                        <th className="text-right font-semibold px-2 py-2 w-[92px]">Unit cost</th>
                        <th className="text-right font-semibold px-2.5 py-2 w-[96px]">{pcsPerStock > 1 ? `Ext / ${stockUom}` : 'Ext / unit'}</th>
                        <th className="text-left font-semibold px-2 py-2 w-[130px]">Notes</th>
                        <th className="w-8 px-1 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3F4F8]">
                      {loading && <tr><td colSpan={8} className="px-3 py-5 text-center text-gray-400">Loading…</td></tr>}
                      {!loading && computedRows.map((c, i) => (
                        // A line above each change of material type bands the rows into the same
                        // groups the build sheet uses, without spending a whole row on a heading.
                        <tr key={c.id} className={'hover:bg-[#FBFCFE]' + (i > 0 && computedRows[i - 1].role !== c.role ? ' border-t-2 border-t-[#E4E6EE]' : '')}>
                          <td className="px-2.5 py-2 align-top">
                            <select
                              value={c.role}
                              onChange={e => updateRole(c.id, e.target.value as Role)}
                              title={c.roleAuto ? 'Worked out from the component’s category — pick one to confirm it' : 'Material type on the build sheet'}
                              className={inp + ' w-full !min-w-[136px] !py-1 !px-1.5 text-[11px] cursor-pointer' + (c.roleAuto ? ' !text-gray-400 italic' : ' font-semibold')}
                            >
                              {ROLES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                            </select>
                          </td>
                          <td className="px-2.5 py-2">
                            <div className="flex items-center gap-1.5">
                              <span title={c.linked ? 'Connected to Inventory item' : 'Not found in Inventory — link it'} className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: c.linked ? '#10B981' : '#F59E0B', boxShadow: c.linked ? '0 0 0 2px rgba(16,185,129,0.2)' : 'none' }} />
                              <span className="font-mono font-semibold text-[#0F7A4E] text-[12px]">{c.component_sku}</span>
                            </div>
                            <div className="flex items-start gap-1.5 mt-0.5 pl-3.5">
                              <span title={c.product_name} className="text-gray-500 leading-snug break-words min-w-0">{c.product_name}</span>
                              <CatBadge c={c.category} />
                            </div>
                          </td>
                          <td className="px-2 py-2">
                            <select value={c.basis} onChange={e => updateBasis(c.id, e.target.value as Basis)} className={inp + ' w-full !min-w-[100px] !py-1 !px-1.5 text-[11px] cursor-pointer'}>
                              <option value="percentage">% by weight</option>
                              <option value="pcs_unit">{pcsPerStock > 1 ? `pcs / ${stockUom}` : 'pcs / unit'}</option>
                              <option value="pcs_pack">{packQty > 1 ? `pcs / pack (${packQty})` : 'pcs / pack'}</option>
                              <option value="pcs_case">{caseQty > 1 ? `pcs / case (${caseQty.toLocaleString()} ${stockUom || 'units'})` : 'pcs / case'}</option>
                            </select>
                          </td>
                          <td className="px-2 py-2">
                            <input type="number" min="0" step="0.01" defaultValue={c.qty_value} key={c.id + c.basis + '-q'} onBlur={e => updateQtyValue(c.id, e.target.value)} className={inp + ' w-full !min-w-[52px] text-right !py-1 !px-1.5 text-[11px]'} />
                          </td>
                          <td className="px-2 py-2 text-right text-gray-500 whitespace-nowrap">
                            {c.basis === 'percentage' ? <span>{fmt2(c.unit_cost)}<span className="text-gray-300">/lb</span></span> : <span>{fmt2(c.unit_cost)}<span className="text-gray-300">/ea</span>{c.rolled ? <span className="text-gray-300" title="Worked out from this component's own BOM, not the unit cost stored on it"> BOM</span> : null}</span>}
                          </td>
                          <td className="px-2.5 py-2 text-right font-semibold text-[#1A1D2E] whitespace-nowrap" title={pcsPerStock > 1 ? `${fmt4(c.extended_cost / pcsPerStock)} per piece` : undefined}>{fmt4(c.extended_cost)}{pcsPerStock > 1 && <span className="block text-[10px] text-gray-400 font-normal">{fmt4(c.extended_cost / pcsPerStock)}/pc</span>}</td>
                          <td className="px-2 py-2">
                            <input defaultValue={c.notes} key={c.id + '-n'} onBlur={e => updateNotes(c.id, e.target.value)}
                              placeholder="—" title={c.notes || 'Note for this component'}
                              className={inp + ' w-full !min-w-[96px] !py-1 !px-1.5 text-[11px]'} />
                          </td>
                          <td className="px-1 py-2 text-center">
                            <button onClick={() => deleteRow(c.id)} title="Remove this component" className="text-red-400 hover:text-red-600 p-1.5 rounded hover:bg-red-50"><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg></button>
                          </td>
                        </tr>
                      ))}
                      {!loading && emptySlots.map(sl => (
                        <SlotRow key={sl.key} slotKey={sl.key} role={sl.role} label={sl.label} excludeSku={product.sku} badge={c => <CatBadge c={c} />}
                          packQty={packQty} caseQty={caseQty} register={registerSlot}
                          onDismiss={() => setDismissed(d => ({ ...d, [sl.role]: (d[sl.role] ?? 0) + 1 }))}
                          onAdd={(sku, basis, qty, notes) => addFromSlot(sl.role, sku, basis, qty, notes)} />
                      ))}
                      {!loading && computedRows.length > 0 && (
                        <tr className="bg-[#FBFCFE] border-t border-[#EEF0F4]">
                          <td className="px-2.5 py-2 text-right text-gray-500" colSpan={3}>Material total →</td>
                          <td className={`px-2 py-2 text-right font-bold ${anyPct && Math.abs(totalPct - 100) > 0.1 ? 'text-amber-600' : 'text-emerald-600'}`}>{anyPct ? totalPct.toFixed(1) + '%' : ''}</td>
                          <td />
                          <td className="px-2.5 py-2 text-right font-bold text-[#1A1D2E]">{fmt4(totals.totalMat)}</td>
                          <td />
                          <td />
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Add component */}
            <div className="shrink-0 px-4 py-3 border-t border-[#E4E6EE] bg-white">
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-2">+ Add component (from Inventory)</p>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 min-w-[180px]" ref={dropRef}>
                  {addSku ? (
                    <div className="flex items-center gap-1.5 bg-[#F0FDF4] border border-emerald-300 rounded-lg px-2 py-1.5 text-xs">
                      <span className="text-[#0F7A4E] font-mono font-bold">{addSku}</span>
                      <span className="text-gray-500 truncate max-w-[110px]">{addSkuName}</span>
                      <CatBadge c={addSkuCat} />
                      <button onClick={() => { setAddSku(''); setAddSkuName(''); setAddSkuCat(null) }} className="ml-auto text-gray-400 hover:text-gray-700"><svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg></button>
                    </div>
                  ) : (
                    <input value={addQuery} onChange={e => setAddQuery(e.target.value)} onFocus={() => addQuery.length >= 2 && setShowDrop(true)} placeholder="Search SKU or name (min 2 chars)…" className={inp + ' w-full'} />
                  )}
                  {showDrop && searchResults.length > 0 && !addSku && (
                    <div className="absolute bottom-full left-0 right-0 mb-1 bg-white border border-[#E4E6EE] rounded-lg shadow-xl z-20 overflow-hidden max-h-52 overflow-y-auto">
                      {searchResults.map(r => (
                        <button key={r.sku} onMouseDown={() => selectResult(r)} className="w-full text-left px-3 py-2 border-b border-[#F1F3F7] last:border-0 hover:bg-[#F2F6FF]">
                          <div className="flex items-center gap-2"><span className="text-[#0F7A4E] font-mono font-bold text-xs">{r.sku}</span><CatBadge c={r.category} /></div>
                          <div className="flex items-center justify-between mt-0.5"><p className="text-gray-600 truncate text-xs">{r.product_name}</p>{r.unit_cost != null && <p className="text-gray-400 text-xs ml-2 whitespace-nowrap">{fmt2(r.unit_cost)}</p>}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <select value={addRole} onChange={e => setAddRole(e.target.value as Role)} title="Material type on the build sheet" className={inp + ' cursor-pointer'}>
                  {ROLES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                </select>
                <select value={addBasis} onChange={e => setAddBasis(e.target.value as Basis)} className={inp + ' cursor-pointer'}>
                  <option value="percentage">% by weight</option>
                  <option value="pcs_unit">{pcsPerStock > 1 ? `pcs / ${stockUom}` : 'pcs / unit'}</option>
                  <option value="pcs_pack">{packQty > 1 ? `pcs / pack (${packQty})` : 'pcs / pack'}</option>
                  <option value="pcs_case">{caseQty > 1 ? `pcs / case (${caseQty.toLocaleString()} ${stockUom || 'units'})` : 'pcs / case'}</option>
                </select>
                <input ref={addQtyRef} type="number" min="0" step="0.01" value={addQty} onChange={e => setAddQty(e.target.value)} onKeyDown={e => e.key === 'Enter' && addComponent()} placeholder={addBasis === 'percentage' ? '%' : 'pcs'} className={inp + ' w-20 text-right'} />
                <input value={addNotes} onChange={e => setAddNotes(e.target.value)} onKeyDown={e => e.key === 'Enter' && addComponent()} placeholder="Notes (optional)" className={inp + ' w-36'} />
                <button onClick={addComponent} disabled={adding || !addSku || !addQty} className="px-3 py-1.5 bg-[#00863F] hover:bg-[#0b7a3d] disabled:bg-gray-200 disabled:text-gray-400 text-white rounded-lg text-xs font-semibold whitespace-nowrap">{adding ? '…' : '+ Add'}</button>
              </div>
              <div className="flex items-center gap-2 mt-2.5 pt-2.5 border-t border-[#F1F3F7]">
                <span className="text-[11px] text-gray-400">Lines save as you fill them in.</span>
                <button onClick={saveBom} disabled={savingBom}
                  title="File every line that has a component and a quantity, then reload the BOM"
                  className="ml-auto px-3 py-1.5 bg-[#00863F] hover:bg-[#0b7a3d] disabled:bg-gray-200 disabled:text-gray-400 text-white rounded-lg text-xs font-semibold whitespace-nowrap">
                  {savingBom ? 'Saving…' : 'Save BOM'}
                </button>
              </div>
              {addErr && <p className="text-red-600 text-xs mt-1.5">{addErr}</p>}
              {addBasis === 'percentage' && anyPct && totalPct < 100 && <p className="text-[11px] text-gray-400 mt-1">{(100 - totalPct).toFixed(2)}% of weight remaining.</p>}
            </div>
          </div>

          {/* RIGHT: cost summary + pricing */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {/* Cost summary */}
            <div className="bg-white border border-[#ECEEF3] rounded-xl p-4">
              <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">Cost Summary{pcsPerStock > 1 ? ` · per ${stockUom} (${pcsPerStock.toLocaleString()} pcs)` : ''}</p>
              {[
                ['Raw material', totals.rawMat],
                ['Unit packaging', totals.unitPkg],
                ['Case packaging (÷ case)', totals.casePkg],
              ].map(([l, v]) => (
                <div key={l as string} className="flex items-center justify-between py-1 text-sm"><span className="text-gray-500">{l}</span><span className="text-[#1A1D2E] font-medium">{fmt4(v as number)}</span></div>
              ))}
              <div className="flex items-center justify-between py-1.5 text-sm border-t border-[#EEF0F4] mt-1"><span className="text-gray-600 font-semibold">Total material</span><span className="text-[#1A1D2E] font-bold">{fmt4(totals.totalMat)}</span></div>
              <div className="flex items-center justify-between gap-2 py-2 border-t border-[#EEF0F4] mt-1">
                <span className="text-gray-500 text-sm">Production</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-gray-400 text-sm">$</span>
                  <input type="number" min="0" step="0.0001" value={productionCost} onChange={e => setProductionCost(e.target.value)} className={inp + ' w-24 text-right !py-1'} />
                  <button onClick={saveProdCost} disabled={savingProdCost} className="text-xs px-2 py-1 bg-[#EEF0F4] hover:bg-[#E2E6EE] text-gray-600 rounded disabled:opacity-50">{savingProdCost ? '…' : 'Save'}</button>
                </div>
              </div>
              <div className="flex items-center justify-between py-2 border-t border-[#EEF0F4] mt-1"><span className="text-[#1A1D2E] font-bold text-sm">Total cost / {pcsPerStock > 1 ? stockUom : 'unit'}</span><span className="text-[#00863F] font-extrabold text-lg">{fmt4(totalCost)}</span></div>
              {pcsPerStock > 1 && <div className="flex items-center justify-between text-xs text-gray-500"><span>Material per piece</span><span className="font-mono">{fmt4(totals.perPiece)}</span></div>}
            </div>

            {/* Costing sheet vs BOM */}
            {sheetCost > 0 && (
              <div className="bg-white border border-[#ECEEF3] rounded-xl p-4">
                <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">Costing sheet vs BOM{pcsPerStock > 1 ? ` · per ${stockUom}` : ''}</p>
                <div className="flex items-center justify-between py-1 text-sm"><span className="text-gray-500">Costing sheet cost</span><span className="text-[#1A1D2E] font-semibold font-mono">{fmt4(sheetCost)}</span></div>
                <div className="flex items-center justify-between py-1 text-sm"><span className="text-gray-500">BOM material</span><span className="text-[#1A1D2E] font-medium font-mono">{fmt4(totals.totalMat)}</span></div>
                <div className="flex items-center justify-between py-1.5 text-sm border-t border-[#EEF0F4] mt-1">
                  <span className="text-gray-700 font-semibold">Production (labor/overhead)</span>
                  <span className={'font-bold font-mono ' + (impliedProd < 0 ? 'text-red-600' : 'text-[#7A3FB0]')}>{fmt4(impliedProd)}</span>
                </div>
                <div className="text-[11px] text-gray-500 space-y-0.5 mt-1">
                  <p>{(impliedProd / sheetCost * 100).toFixed(0)}% of the sheet cost{totals.totalMat > 0 ? ` · ${(impliedProd / totals.totalMat).toFixed(2)}× material` : ''}</p>
                  {pcsPerStock > 1 && <p>{fmt4(impliedProd / pcsPerStock)} per piece</p>}
                  {lbsPerStock > 0 && <p>{fmt2(impliedProd / lbsPerStock)} per lb of resin ({lbsPerStock.toFixed(2)} lb per {pcsPerStock > 1 ? stockUom : 'unit'})</p>}
                  {impliedProd < 0 && <p className="text-red-600">Materials cost more than the sheet total. Check the BOM quantities or the sheet.</p>}
                </div>
                {impliedProd > 0 && Math.abs(impliedProd - prodCostNum) > 0.00005 && (
                  <button onClick={() => setProductionCost(impliedProd.toFixed(4))} className="mt-2 w-full text-xs px-3 py-1.5 rounded-lg bg-[#EFE7FB] hover:bg-[#E3D5F8] text-[#7A3FB0] font-semibold">Use {fmt4(impliedProd)} as production cost (then Save)</button>
                )}
              </div>
            )}

            {/* Pricing */}
            <div className="bg-white border border-[#ECEEF3] rounded-xl p-4">
              <div className="flex items-center justify-between mb-2">
                <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Pricing{sheetCost > 0 ? <span className="normal-case font-normal tracking-normal"> · from sheet cost {fmt4(sheetCost)}</span> : null}</p>
                <button onClick={saveAll} disabled={savingAll} className="text-xs px-3 py-1 rounded-lg bg-[#7A3FB0] hover:bg-[#6a35a0] text-white font-semibold disabled:opacity-50">{savingAll ? '…' : 'Save Prices'}</button>
              </div>
              <table className="w-full text-xs">
                <thead><tr className="text-[10px] uppercase tracking-wide text-gray-400"><th className="text-left font-semibold py-1">Tier</th><th className="text-right font-semibold py-1">Suggested</th><th className="text-right font-semibold py-1">Current</th><th className="w-[52px]" /></tr></thead>
                <tbody>
                  {TIERS.map(t => (
                    <tr key={t.key} className="border-t border-[#F3F4F8]">
                      <td className="py-1.5 text-gray-600 font-medium whitespace-nowrap">{t.label}<span className="text-gray-400 font-normal ml-1">&times;{t.mult}</span></td>
                      <td className="py-1.5 text-right text-emerald-600 font-semibold font-mono">{fmt2(suggested[t.key])}</td>
                      <td className="py-1.5 text-right text-gray-400 font-mono">{product[t.key] != null ? fmt2(Number(product[t.key])) : '—'}</td>
                      <td className="py-1.5 text-right"><button onClick={() => saveTier(t.key, suggested[t.key])} disabled={savingTier === t.key} className="text-xs px-1.5 py-0.5 rounded bg-[#EFE7FB] hover:bg-[#E3D5F8] text-[#7A3FB0] disabled:opacity-50">{savingTier === t.key ? '…' : 'Save'}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Case cost */}
            {totalCost > 0 && (
              <div className="bg-white border border-[#ECEEF3] rounded-xl p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Case Cost</p>
                  <p className="text-[#1A1D2E] font-extrabold text-lg mt-0.5 font-mono">{fmt2(caseCostTotal)}</p>
                  <p className="text-[11px] text-gray-400 mt-0.5">{fmt4(totalCost)} × {caseQty} unit{caseQty === 1 ? '' : 's'}</p>
                </div>
                <button onClick={saveCaseCost} disabled={savingCase} className="text-xs px-3 py-1.5 bg-[#EEF0F4] hover:bg-[#E2E6EE] text-gray-600 rounded-lg disabled:opacity-50 whitespace-nowrap">{savingCase ? '…' : 'Save Case Cost'}</button>
              </div>
            )}

            {msg && <p className={`text-xs text-center py-2 rounded-lg ${msg.startsWith('Error') ? 'text-red-600 bg-red-50' : 'text-emerald-700 bg-emerald-50'}`}>{msg}</p>}
          </div>
        </div>
      </div>
      </div>

      {dupOpen && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" onClick={() => !dupBusy && setDupOpen(false)}>
          <div onClick={e => e.stopPropagation()} className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#E4E6EE]">
              <div>
                <h3 className="text-sm font-semibold text-[#1A1D2E]">Duplicate BOM to another SKU</h3>
                <p className="text-[11px] text-gray-500 mt-0.5">Copying from <span className="font-mono text-[#0F7A4E]">{product.sku}</span> &middot; {components.length} component{components.length === 1 ? '' : 's'}</p>
              </div>
              <button onClick={() => !dupBusy && setDupOpen(false)} className="text-gray-400 hover:text-gray-700 p-1 rounded-lg hover:bg-gray-100">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
              </button>
            </div>
            <div className="p-5 space-y-3 overflow-y-auto">
              <label className="block text-xs font-medium text-gray-500">Assign this BOM to which SKU?</label>
              <input autoFocus value={dupTarget ? (dupTarget.sku + ' — ' + dupTarget.product_name) : dupQuery}
                onChange={e => { setDupTarget(null); setDupTargetBomCount(null); setDupQuery(e.target.value) }}
                placeholder="Search by SKU or product name…" className={inp + ' w-full'} />
              {!dupTarget && (
                <div className="border border-[#E4E6EE] rounded-xl overflow-hidden max-h-60 overflow-y-auto divide-y divide-[#F1F3F7]">
                  {dupResults.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-gray-400">{dupQuery.trim() ? 'No matching SKUs.' : 'Type to search, or pick from the list.'}</div>
                  ) : dupResults.map(r => (
                    <button key={r.sku} type="button" onClick={() => pickDupTarget(r)} className="w-full text-left px-3 py-2 hover:bg-[#F2F6FF]">
                      <div className="flex items-center gap-2"><span className="font-mono font-bold text-[#0F7A4E] text-xs">{r.sku}</span>{r.category && <CatBadge c={r.category} />}</div>
                      <div className="text-xs text-gray-600 truncate">{r.product_name}</div>
                    </button>
                  ))}
                </div>
              )}
              {dupTarget && (
                <div className={`rounded-xl px-3 py-2.5 text-xs border ${dupTargetBomCount && dupTargetBomCount > 0 ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`}>
                  {dupTargetBomCount === null ? 'Checking target…'
                    : dupTargetBomCount > 0
                      ? <span><b>{dupTarget.sku}</b> already has a BOM with {dupTargetBomCount} component{dupTargetBomCount === 1 ? '' : 's'}. Continuing will <b>overwrite</b> it with this one.</span>
                      : <span><b>{dupTarget.sku}</b> has no BOM yet — this will become its BOM.</span>}
                </div>
              )}
              {dupErr && <p className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2">{dupErr}</p>}
            </div>
            <div className="px-5 py-3.5 border-t border-[#E4E6EE] flex gap-2">
              <button onClick={() => !dupBusy && setDupOpen(false)} className="flex-1 text-xs px-3 py-2 rounded-lg border border-[#E4E6EE] text-gray-500 hover:text-gray-700">Cancel</button>
              <button onClick={doDuplicate} disabled={!dupTarget || dupBusy || dupTargetBomCount === null} className="flex-1 text-xs px-3 py-2 rounded-lg bg-[#7A3FB0] hover:bg-[#6A35A0] text-white font-medium disabled:opacity-50">
                {dupBusy ? 'Copying…' : dupTargetBomCount && dupTargetBomCount > 0 ? 'Copy & overwrite' : 'Copy BOM'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}


/**
 * Work order specs for straws: the values every straw work order starts with (color, wrapper,
 * print, size, case, pallet, UPC). Saved on the product; a work order can still override any of
 * them for one job. Blank fields fall back to what the BOM implies (shown as the placeholder).
 */
const SPEC_FIELDS: { key: string; label: string; def?: string; num?: boolean; wide?: boolean }[] = [
  { key: 'product_color', label: 'Straw color' },
  { key: 'wrapper_print', label: 'Wrapper print', def: 'wrapper_print' },
  { key: 'print_color', label: 'Print color' },
  { key: 'print_plate', label: 'Print plate', def: 'print_plate' },
  { key: 'inner_diameter_mm', label: 'Inner diameter (mm)', num: true },
  { key: 'wall_thickness_mm', label: 'Wall thickness (mm)', num: true, def: 'wall' },
  { key: 'straw_length_in', label: 'Straw length (in)', num: true, def: 'len' },
  { key: 'case_size', label: 'Case size', def: 'case_box' },
  { key: 'case_weight', label: 'Case weight (lb)' },
  { key: 'cases_per_pallet', label: 'Cases per pallet', num: true },
  { key: 'customer_part_number', label: 'Customer part #' },
  { key: 'upc_gtin', label: 'UPC / GTIN' },
  { key: 'special_instructions', label: 'Special instructions', wide: true },
]

function StrawSpecs({ sb, sku, onSaved }: { sb: any; sku: string; onSaved: (msg: string) => void }) {
  const [isStraw, setIsStraw] = useState(false)
  const [open, setOpen] = useState(false)
  const [base, setBase] = useState<Record<string, string>>({})
  const [vals, setVals] = useState<Record<string, string>>({})
  const [defs, setDefs] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    ;(async () => {
      const { data: p } = await sb.from('products').select(['production_line', ...SPEC_FIELDS.map(f => f.key)].join(',')).eq('sku', sku).maybeSingle()
      if (!live || !p) return
      const straw = p.production_line === 'straw'
      setIsStraw(straw)
      if (!straw) return
      const b = Object.fromEntries(SPEC_FIELDS.map(f => [f.key, p[f.key] == null ? '' : String(p[f.key])]))
      setBase(b); setVals(b)
      const { data: d } = await sb.rpc('straw_spec_defaults', { p_sku: sku })
      const r = Array.isArray(d) ? d[0] : d
      if (live && r) setDefs(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v == null ? '' : String(v)])))
    })()
    return () => { live = false }
  }, [sb, sku])
  if (!isStraw) return null
  const dirty = SPEC_FIELDS.some(f => (vals[f.key] ?? '').trim() !== (base[f.key] ?? ''))
  const filled = SPEC_FIELDS.filter(f => (vals[f.key] ?? '').trim() || (f.def && defs[f.def])).length
  async function save() {
    setErr(''); setBusy(true)
    const patch: Record<string, any> = {}
    for (const f of SPEC_FIELDS) {
      const v = (vals[f.key] ?? '').trim()
      if (v === (base[f.key] ?? '')) continue
      if (f.num && v !== '' && isNaN(Number(v))) { setErr(`${f.label} must be a number`); setBusy(false); return }
      patch[f.key] = v === '' ? null : f.num ? Number(v) : v
    }
    const { error } = await sb.from('products').update(patch).eq('sku', sku)
    setBusy(false)
    if (error) { setErr(error.message); return }
    setBase(Object.fromEntries(SPEC_FIELDS.map(f => [f.key, (vals[f.key] ?? '').trim()])))
    onSaved('Work order specs saved. New straw work orders start with these values.')
  }
  return (
    <div className="rounded-xl border border-[#E4E6EE] bg-white">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between px-3 py-2 text-left">
        <span>
          <span className="text-xs font-semibold text-[#1A1D2E]">Work order specs</span>
          <span className="text-[11px] text-gray-500 ml-2">{filled} of {SPEC_FIELDS.length} set · fill every new straw work order (a work order can override)</span>
        </span>
        <span className="text-gray-400 text-xs">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="px-3 pb-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {SPEC_FIELDS.map(f => {
              const ph = f.def && defs[f.def] ? `From BOM: ${defs[f.def]}` : ''
              const ch = (vals[f.key] ?? '').trim() !== (base[f.key] ?? '')
              return (
                <label key={f.key} className={f.wide ? 'col-span-2 sm:col-span-3 block' : 'block'}>
                  <span className="text-[11px] text-gray-500">{f.label}</span>
                  {f.wide
                    ? <textarea rows={2} value={vals[f.key] ?? ''} onChange={e => setVals(v => ({ ...v, [f.key]: e.target.value }))} className={inp + ' w-full' + (ch ? ' border-amber-400 bg-amber-50' : '')} />
                    : <input value={vals[f.key] ?? ''} placeholder={ph} inputMode={f.num ? 'decimal' : undefined} onChange={e => setVals(v => ({ ...v, [f.key]: e.target.value }))} className={inp + ' w-full' + (ch ? ' border-amber-400 bg-amber-50' : '')} />}
                </label>)
            })}
          </div>
          <p className="text-[11px] text-gray-400 mt-2">Straw weight comes from Unit weight (g) above. Wrapped / unwrapped comes from the product name. Blank fields use what the BOM shows in grey.</p>
          {err && <p className="text-xs text-red-600 mt-1">{err}</p>}
          <div className="flex justify-end mt-2">
            <button type="button" onClick={save} disabled={busy || !dirty} className="text-xs px-3 py-1.5 rounded-lg bg-[#00863F] text-white font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Save specs'}</button>
          </div>
        </div>)}
    </div>)
}
