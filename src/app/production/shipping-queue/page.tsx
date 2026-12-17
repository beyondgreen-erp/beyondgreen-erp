'use client'
import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'
import Comments from '@/components/Comments'
import { statusColor } from '@/lib/statusColors'
import { buildCaseLabels, buildBoxLabels, buildPalletLabels, missingUpcSkus, loadBarcodePng, caseContent, type CaseLabel, type PalletLabel, type BoxLabel } from '@/lib/shipping/labels'
import { generatePickTickets, type PickTicketPallet } from '@/lib/labelGenerator'
import { buildBOL, buildMasterBOL, buildPackingList, loadImageDataUrl, type BolLine, type BolData, type PackListCase, type PackListBox } from '@/lib/shipping/bol'
import { normalizeUom } from '@/lib/uom'
import ItemHistory from '@/components/ItemHistory'
import { bomPreview, bomStatus, fmtQty, BOM_STATUS_TEXT, type BomLine, type BomStatus } from '@/lib/bomConsumption'
import { rpcWithSizeCheck } from '@/lib/productionGuard'

const sb = createSupabaseBrowserClient()
const GRAMS_PER_LB = 453.592
// Comparison key for a SKU: ignores case, spaces and punctuation, so "BC-1212 12BAG",
// "bc121212bag" and "BC121212BAG" all resolve to the same inventory product.
const skuKey = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const SHIP_FROM_NAME = 'beyondGREEN biotech, Inc.'
const SHIP_FROM_ADDR = '1202 E Wakeham Ave.,\nSanta Ana, CA 92705 USA'
// Ready orders come first. In Production orders are listed too (last group) so shipping
// can see what is coming and start prep before the order is marked Ready to Ship.
const SHIPPABLE = ['Ready to Ship', 'Prepped & Ready for Dispatch', 'Ready at Will Call', 'Partially Shipped', 'In Production']
const DOC_LABELS: Record<string, string> = { bol: 'BOL', packingList: 'Packing List', palletLabels: 'Pallet Labels', caseLabels: 'Case Labels' }

// Mirrors orderCustomerName() on the order pipeline board: prefer a typed customer
// name stashed in notes, then the linked customer record, and only fall back to the
// bare order number if neither is set — otherwise cards here show as numbers even
// when the pipeline board shows a real name for the same order.
function orderDisplayName(o?: OrderInfo | null): string {
  if (!o) return '—'
  const typed = (o.notes ?? '').trim()
  if (typed) return typed.split('|')[0].trim()
  if (o.customers?.company_name) return o.customers.company_name
  return o.order_number ?? '—'
}

interface OrderInfo {
  order_number: string; po_number?: string | null; shipping_address?: string | null
  total?: number | null; total_amount?: number | null; total_value?: number | null; customer_id?: string
  status?: string | null; order_date?: string | null; required_ship_date?: string | null
  carrier?: string | null; tracking_number?: string | null; additional_comments?: string | null
  ship_prep?: Record<string, boolean> | null; notes?: string | null
  customers?: { company_name: string; shipping_address?: string | null }
}
interface QueueItem { id: string; sales_order_id: string; status: string; sales_orders?: OrderInfo }
interface WInfo { name?: string | null; status?: string | null; po_number?: string | null; ship_to?: string | null; ship_due_date?: string | null; order_date?: string | null; carrier?: string | null; total_value?: number | null }
interface WQueueItem { id: string; status: string; w?: WInfo }
// One physical box/case in a shipment. The last box of a SKU is often a partial
// (fewer units) and can be a different size/weight than the full cases.
interface BoxSpec { units: number; lengthIn: number; widthIn: number; heightIn: number; weightLb: number }
interface PlanRow {
  sku: string; description: string; units: number; unitsPerCase: number; cases: number
  caseWeightLb: number; gramsPerUnit: number; upc: string | null; customerPart: string | null
  gtinImageUrl: string | null; uom: string; packaging: string; done: number
  // What a case label prints as its contents: base units per line-UOM unit + the unit word.
  labelPer?: number; labelWord?: string
  productId: string | null
  // The SKU as Inventory spells it (may differ from the order line's SKU by case/punctuation).
  // GTIN writes go back under this spelling so they land on the real product.
  productSku?: string | null
  // The sales_order_line this row came from, and its price. Both are needed to record
  // what went in the shipment and what that shipment was worth.
  lineId: string | null
  unitPrice: number
  // Actual quantity shipped this shipment (in the UOM) — never more than ordered.
  shippedUnits: number
  // Finished goods lot(s) in this shipment (from the case labels), comma separated. Saved on the
  // shipment line so a recall can trace forward by lot (Dec 17 2026 mock recall CAPA).
  lot?: string
  // Session-only per-case boxes (size in inches, weight in lb). boxes.length === cases.
  boxes: BoxSpec[]
  // When true (default), one size/weight applies to every case (no per-box entry).
  sameBox?: boolean
  // Manually-added line (order had no line items, e.g. a Faire/manual order).
  manual?: boolean
}
// A line moved to inventory stock: still billed on the order, but excluded from the
// shipping plan / completion math so it can't hold the order on the pipeline.
interface StockLine { id: string; sku: string; description: string; qty: number; unitPrice: number; productId: string | null; uom: string | null }
// The ship/stock split now happens on the Sales Order line, where it reduces the line's
// quantity to the ship amount. So the Shipping Queue treats quantity as the ship quantity
// and no longer subtracts anything here (that double-counted and broke ship/label/billing qty).
// eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars
function stockQtyOf(_l: any): number { return 0 }
// Build the per-case box list from a shipped quantity and units-per-case.
// Full cases hold `upc`; the last case holds the remainder. Existing box
// dimensions/weights are preserved by index; new boxes seed their weight from defWt.
// Number box that lets you clear it and retype. A controlled <input type=number> bound straight
// to `parseInt(v) || 1` snaps back to 1 the moment the field is emptied, so "12" became "112".
// Keeps the typed text locally and commits only real numbers; blur restores the last good value.
function NumInput({ value, onCommit, min = 0, className }: { value: number; onCommit: (n: number) => void; min?: number; className?: string }) {
  const [txt, setTxt] = useState(String(value ?? ''))
  const focused = useRef(false)
  useEffect(() => { if (!focused.current) setTxt(String(value ?? '')) }, [value])
  return <input type="text" inputMode="numeric" value={txt} className={className}
    onFocus={e => { focused.current = true; e.currentTarget.select() }}
    onChange={e => { const t = e.target.value.replace(/[^0-9]/g, ''); setTxt(t); if (t !== '') onCommit(Math.max(min, parseInt(t, 10))) }}
    onBlur={() => { focused.current = false; if (txt === '') setTxt(String(value ?? '')) }} />
}

// Case quantities for one SKU line: a one-line summary ("6 x 500 + 1 x 600") and, on demand,
// one box per case so an uneven split can be entered. Shipped follows what is in the cases.
function CaseSplit({ boxes, upc, uom, onUnits, onRemove, onAdd }: { boxes: BoxSpec[]; upc: number; uom?: string; onUnits: (bi: number, n: number) => void; onRemove: (bi: number) => void; onAdd: () => void }) {
  const [open, setOpen] = useState(false)
  const groups: { units: number; n: number }[] = []
  for (const b of boxes) { const g = groups[groups.length - 1]; if (g && g.units === b.units) g.n++; else groups.push({ units: b.units, n: 1 }) }
  const summary = groups.map(g => `${g.n} \u00d7 ${g.units.toLocaleString('en-US')}`).join(' + ')
  const uneven = groups.length > 1
  return (
    <div className="mt-1.5">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="text-gray-500">Cases: <b className={uneven ? 'text-[#1A1D2E]' : 'text-gray-600'}>{summary}</b> {uom || ''}</span>
        <button type="button" onClick={() => setOpen(o => !o)} className="text-[#0086C0] font-semibold hover:underline">{open ? 'Done' : 'Edit case quantities'}</button>
      </div>
      {open && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {boxes.map((b, bi) => (
            <span key={bi} className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-1.5 py-0.5 text-[11px]">
              <span className="text-gray-400">#{bi + 1}</span>
              <NumInput min={0} value={b.units} onCommit={n => onUnits(bi, n)} className="w-14 text-right rounded border border-gray-300 px-1 py-0.5" />
              {boxes.length > 1 && <button type="button" onClick={() => onRemove(bi)} title="Remove this case" className="text-gray-300 hover:text-red-500">{"\u2715"}</button>}
            </span>
          ))}
          <button type="button" onClick={onAdd} className="text-[11px] font-semibold text-[#00A84F] hover:underline">+ Add case</button>
          <span className="text-[10.5px] text-gray-400 w-full">Change a case&apos;s quantity or remove a case for an uneven split, for example 6 cases of {upc.toLocaleString('en-US')} and 1 case of {(upc + 100).toLocaleString('en-US')}. Labels, packing list and BOL follow these cases.</span>
        </div>
      )}
    </div>
  )
}

function makeBoxes(shipped: number, upc: number, prev: BoxSpec[] | undefined, defWt = 0): BoxSpec[] {
  const per = Math.max(1, upc || 1)
  const s = Math.max(0, Math.round(shipped || 0))
  const n = Math.max(1, Math.ceil(s / per))
  const out: BoxSpec[] = []
  let remaining = s
  for (let k = 0; k < n; k++) {
    const u = Math.max(0, Math.min(per, remaining)); remaining -= u
    const p = prev?.[k]
    out.push({ units: u, lengthIn: p?.lengthIn || 0, widthIn: p?.widthIn || 0, heightIn: p?.heightIn || 0, weightLb: p?.weightLb ?? defWt })
  }
  return out
}
const sumBoxUnits = (boxes: BoxSpec[]) => boxes.reduce((a, b) => a + (b.units || 0), 0)
const avgBoxWeight = (boxes: BoxSpec[]) => { const w = boxes.reduce((a, b) => a + (b.weightLb || 0), 0); return boxes.length ? +(w / boxes.length).toFixed(2) : 0 }
// A freight-style pallet configuration: N identical pallets, each with the same dimensions,
// weight, freight attributes, and contents (one or more SKUs — mixed pallets supported).
interface PalletContent { sku: string; casesPerPallet: number }
interface PalletConfig {
  id: number; count: number
  lengthIn: number; widthIn: number; heightIn: number
  weightLb: number; freightClass: string; nmfc: string; stackable: boolean; notes: string
  contents: PalletContent[]
}
// One physical pallet, expanded from a configuration (each config of count N yields N of these).
interface ExpandedPallet {
  number: number; weightLb: number
  lengthIn: number; widthIn: number; heightIn: number
  freightClass: string; nmfc: string; stackable: boolean; notes: string
  lines: { sku: string; cases: number; unitsPerCase: number; description: string; upc: string | null; customerPart: string | null; gtinImageUrl: string | null; caseWeightLb: number }[]
}
const DEFAULT_L = 48, DEFAULT_W = 40
function newConfig(id: number): PalletConfig {
  return { id, count: 1, lengthIn: DEFAULT_L, widthIn: DEFAULT_W, heightIn: 0, weightLb: 0, freightClass: '', nmfc: '', stackable: false, notes: '', contents: [{ sku: '', casesPerPallet: 0 }] }
}
// A parcel box configuration: N identical boxes, each holding one or more items (mixed
// contents supported) counted in UNITS. Mirrors PalletConfig but for small-parcel packing.
interface BoxItem { sku: string; units: number }
interface BoxConfig {
  id: number; count: number
  lengthIn: number; widthIn: number; heightIn: number; weightLb: number
  contents: BoxItem[]
}
function newBoxConfig(id: number): BoxConfig {
  return { id, count: 1, lengthIn: 0, widthIn: 0, heightIn: 0, weightLb: 0, contents: [{ sku: '', units: 0 }] }
}
interface BolRow { id: string; bol_number: string; po_number?: string | null; load_number?: string | null; ship_to_name?: string | null; ship_to_address?: string | null; carrier_name?: string | null; scac?: string | null; freight_terms?: string | null; pallet_qty?: number; case_qty?: number; weight?: number; declared_value?: number; commodity_description?: string | null; status?: string; created_at?: string | null }

// Editable BOL form state (mirrors BolData + editable commodity lines)
interface BolLineForm { palletId: number; handlingQty: number; packageQty: number; weight: number; commodityDescription: string; nmfcNumber: string; freightClass: string }
interface BolForm {
  bolNumber: string; date: string; carrierName: string; scac: string; freightTerms: string
  proNumber: string; trailerNo: string; sealNumber: string
  poNumber: string; puNumber: string; loadNumber: string
  shipFromName: string; shipFromAddress: string; shipToName: string; shipToAddress: string
  specialInstructions: string   // newline-separated in the textarea
  declaredValue: number
  lines: BolLineForm[]
}

// An order with no linked customer record keeps the customer name in notes
// (e.g. "Faire - Gone to the Dogs"). Without this fallback the shipment, the BOL,
// the labels and the finance bill email all go out reading just "Customer".
// Notes sometimes carry a reference after a pipe, so take the part before it.
function partyName(o?: OrderInfo): string {
  const linked = (o?.customers?.company_name ?? '').trim()
  if (linked) return linked
  const fromNotes = String(o?.notes ?? '').split('|')[0].trim()
  return fromNotes || 'Customer'
}
function shipTo(o?: OrderInfo): { name: string; addr: string } {
  return { name: partyName(o), addr: (o?.shipping_address || o?.customers?.shipping_address || '').toString() }
}
function fmtMoney(n?: number | null) { return n != null ? '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2 }) : '—' }

const isWalmartSku = (s: string | null | undefined) => /^22GV[A-Z]\d{2}$/i.test(String(s || '').trim())   // Walmart SKUs ship from Built Inventory (Walmart board), not on-hand
// Service lines (freight, tax, artwork, fees) are billed, never stocked: they must not trip the production gate.
const isServiceLine = (sku: string | null | undefined, desc?: string | null) => /^(freight|shipping|delivery|sales ?tax|tax|artwork|art ?work|set-?up|tooling|plate|deposit|discount|handling|surcharge|fee|fees|pallet fee|rush)\b/i.test(String(sku || '').trim()) || /^(freight|shipping|delivery|sales ?tax|artwork|set-?up|deposit|discount|handling|surcharge)\b/i.test(String(desc || '').trim())

export default function ShippingQueuePage() {
  const [items, setItems] = useState<QueueItem[]>([])
  const [wItems, setWItems] = useState<WQueueItem[]>([])
  const [shipCounts, setShipCounts] = useState<Record<string, number>>({})
  const [openW, setOpenW] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [openId, setOpenId] = useState<string | null>(null)
  const [shipMode, setShipMode] = useState<'full' | 'partial'>('full')
  const [priorShipments, setPriorShipments] = useState(0)
  const [draftMsg, setDraftMsg] = useState('')
  const [plan, setPlan] = useState<PlanRow[]>([])
  // finished goods lots with stock left, per SKU (oldest first), offered in each line's Lot # box
  const [lotOpts, setLotOpts] = useState<Record<string, string[]>>({})
  const lotSkuKey = Array.from(new Set(plan.map(r => String(r.sku || '').trim()).filter(Boolean))).sort().join('|')
  useEffect(() => {
    const skus = lotSkuKey ? lotSkuKey.split('|') : []
    if (!skus.length) { setLotOpts({}); return }
    let live = true
    sb.from('lot_codes').select('sku, lot_number, produced_date, qty_remaining').in('sku', skus).eq('lot_type', 'Finished Goods').order('produced_date', { ascending: true }).limit(500)
      .then(({ data }: any) => {
        if (!live) return
        const m: Record<string, string[]> = {}
        for (const x of (data as any[]) || []) { if (Number(x.qty_remaining) <= 0) continue; const k = String(x.sku).toUpperCase(); (m[k] = m[k] || []).push(x.lot_number) }
        setLotOpts(m)
      })
    return () => { live = false }
  }, [lotSkuKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Persistence of the Line items card. Edits (UOM, units/case, ordered, shipped, box sizes,
  // added/removed lines) used to live only in the browser and vanished on reopen; they are now
  // kept in sales_orders.pack_draft and autosaved a moment after each change.
  const baseSigRef = useRef<Record<string, string> | null>(null)   // signature of the ORDER lines as loaded from the DB
  const packLoadedRef = useRef(false)                              // don't autosave while a pack is still loading
  const [removedLineIds, setRemovedLineIds] = useState<string[]>([])
  const [saveState, setSaveState] = useState<'' | 'saving' | 'saved' | 'error'>('')
  const [stockLines, setStockLines] = useState<StockLine[]>([])
  const [configs, setConfigs] = useState<PalletConfig[]>([])
  const [cfgDraft, setCfgDraft] = useState<PalletConfig | null>(null)   // config being added/edited in the pop-up
  const [boxConfigs, setBoxConfigs] = useState<BoxConfig[]>([])          // parcel: boxes packed by units (mixed contents)
  const [boxDraft, setBoxDraft] = useState<BoxConfig | null>(null)      // box being added/edited in the pop-up
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState('')
  const [missing, setMissing] = useState<string[]>([])
  const [bols, setBols] = useState<BolRow[]>([])
  const [sel, setSel] = useState<Record<string, boolean>>({})
  const [showMaster, setShowMaster] = useState(false)
  const [showMasterForm, setShowMasterForm] = useState(false)
  const [masterForm, setMasterForm] = useState({ shipToAddress: '', locationCode: '', puNumber: '', loadNumber: '', puDate: '', puTime: '', freightTerms: 'Collect', notes: '' })
  function openMasterForm() {
    const chosen = bols.filter(b => sel[b.id])
    if (chosen.length < 2) { alert('Select at least two BOLs to merge.'); return }
    setShowMasterForm(true)
  }
  const [selectedLoad, setSelectedLoad] = useState('')
  const loadOptions = useMemo(() => {
    const m = new Map<string, number>()
    bols.forEach(b => { const l = (b.load_number || '').trim(); if (l) m.set(l, (m.get(l) || 0) + 1) })
    return Array.from(m.entries()).map(([load, count]) => ({ load, count })).sort((a, b) => b.count - a.count || a.load.localeCompare(b.load))
  }, [bols])
  function selectByLoad(load: string) {
    setSelectedLoad(load)
    if (!load) { setSel({}); return }
    const next: Record<string, boolean> = {}
    bols.forEach(b => { if ((b.load_number || '').trim() === load) next[b.id] = true })
    setSel(next)
    setMasterForm(fm => ({ ...fm, loadNumber: load }))
  }
  const [userEmail, setUserEmail] = useState('')
  // Search / filter
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('All')
  // BOL review + gating
  const [parcel, setParcel] = useState(false)
  const [bolForm, setBolForm] = useState<BolForm | null>(null)
  const [finalized, setFinalized] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('')
  const prevUrlRef = useRef('')
  // Closeout / move-to-shipments
  const [shipPrep, setShipPrep] = useState<Record<string, boolean>>({})
  const [closeout, setCloseout] = useState(false)
  const [shortMode, setShortMode] = useState(false)
  const [shortReason, setShortReason] = useState('')
  const [coShipId, setCoShipId] = useState('')
  const [coSlipUrl, setCoSlipUrl] = useState('')
  const [coBolUrl, setCoBolUrl] = useState('')
  const [coPhotos, setCoPhotos] = useState<{ url: string; type: string }[]>([])
  const [coSummary, setCoSummary] = useState('')
  const [shipCarrier, setShipCarrier] = useState('')
  const [shipTracking, setShipTracking] = useState('')
  const [shipCost, setShipCost] = useState('')
  const [shipBrokerCost, setShipBrokerCost] = useState('')
  const [coBusy, setCoBusy] = useState('')
  // Stock guard: lines that would ship more than is on hand. Nothing ships on paper that
  // is not in inventory — the operator records the production that happened, then ships.
  // source: 'line' = taken from a run still on the line (Robert's daily sheet will include it, so
  // the sheet posting nets it out); 'stock' = finished goods that were simply never posted.
  const [stockBlock, setStockBlock] = useState<{ sku: string; productId: string; description: string; need: number; onHand: number; qty: string; lot: string; source: '' | 'line' | 'stock' }[] | null>(null)
  const [stockBusy, setStockBusy] = useState(false)
  const pendingMove = useRef<{ keepOpen: boolean; closeShort: boolean; shortReason: string } | null>(null)
  // Manager stock overrides approved for this shipment, keyed by SKU → stock_ship_overrides.id.
  const overrideIds = useRef<Record<string, string>>({})
  // Production entry from the shipping block: what each line WILL deduct (live preview, keyed by
  // SKU + qty) and, once posted, what actually came off before the shipment continues.
  const [stockPreview, setStockPreview] = useState<Record<string, { qty: number; lines: BomLine[] | null; status: BomStatus | null; error?: string }>>({})
  const [stockDone, setStockDone] = useState<{ sku: string; qty: number; consumed: any[] }[] | null>(null)
  useEffect(() => {
    if (!stockBlock) { setStockPreview({}); return }
    let cancelled = false
    const t = setTimeout(async () => {
      const next: typeof stockPreview = {}
      for (const l of stockBlock) {
        const q = Number(l.qty)
        try {
          const [lines, status] = await Promise.all([bomPreview(sb, l.productId, q > 0 ? q : 0), bomStatus(sb, l.sku)])
          next[l.sku] = { qty: q, lines, status }
        } catch (e) { next[l.sku] = { qty: q, lines: null, status: null, error: (e as Error).message } }
      }
      if (!cancelled) setStockPreview(next)
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [stockBlock])

  useEffect(() => { sb.auth.getUser().then(({ data }) => setUserEmail(data.user?.email || '')) }, [])

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const { data } = await sb.from('sales_orders')
      .select('id, order_number, po_number, shipping_address, total, total_amount, total_value, customer_id, status, order_date, required_ship_date, carrier, tracking_number, additional_comments, ship_prep, notes, customers(company_name, shipping_address)')
      .in('status', SHIPPABLE).eq('archived', false).eq('is_active', true).order('required_ship_date', { ascending: true, nullsFirst: false })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const allRows = (data as any[]) || []
    // Walmart orders ship straight from the Walmart tab on the Order Pipeline:
    // selecting Shipped there writes the shipment itself and stamps the order.
    // They are the only orders allowed to bypass this queue, so keep them off it.
    const { data: wLinks } = await sb.from('walmart_board_orders').select('sales_order_id')
    const walmartIds = new Set(((wLinks as { sales_order_id: string | null }[] | null) || [])
      .map(w => w.sales_order_id).filter(Boolean) as string[])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = allRows.filter((o: any) => !(
      walmartIds.has(o.id) ||
      String(o.order_number || '').replace(/\s+/g, '').toUpperCase().startsWith('WALMART|')
    ))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setItems(rows.map((o: any) => ({ id: o.id, sales_order_id: o.id, status: o.status, sales_orders: o })))
    // Walmart orders are handled entirely on the Walmart board (BOL/packing slip generated there,
    // and marking Shipped creates the shipment directly), so they no longer appear on this queue.
    setWItems([])
    // How many shipments have already gone out per order, so the queue can show
    // "Partial 2 shipped" instead of the order just silently reappearing each time.
    if (rows.length) {
      const ids = rows.map((o: any) => o.id)
      const { data: sh } = await sb.from('shipments').select('sales_order_id, order_id').or(`sales_order_id.in.(${ids.join(',')}),order_id.in.(${ids.join(',')})`)
      const counts: Record<string, number> = {}
      for (const s of ((sh as any[]) || [])) {
        const oid = s.sales_order_id || s.order_id
        if (oid) counts[oid] = (counts[oid] || 0) + 1
      }
      setShipCounts(counts)
    } else {
      setShipCounts({})
    }
    setLoading(false)
  }, [])

  // Every BOL that has been raised and not yet pulled into a Master BOL, newest first.
  // This used to filter on status = 'Draft', which nothing has written since the BOL
  // review step started marking them 'Final' — so the merge list sat empty no matter
  // how many BOLs were generated.
  const loadBols = useCallback(async () => {
    const [{ data }, { data: linked }] = await Promise.all([
      sb.from('bols').select('id, bol_number, po_number, load_number, ship_to_name, ship_to_address, carrier_name, scac, freight_terms, pallet_qty, case_qty, weight, declared_value, commodity_description, status, created_at')
        .order('created_at', { ascending: false }).limit(60),
      sb.from('master_bol_bols').select('bol_id'),
    ])
    const merged = new Set(((linked as { bol_id: string }[]) || []).map(r => r.bol_id))
    setBols(((data as BolRow[]) || []).filter(b => !merged.has(b.id)))
  }, [])

  useEffect(() => { load(); loadBols() }, [load, loadBols])

  // Keep every account in sync in real time: reload when any order or BOL changes,
  // and whenever the tab regains focus. No manual refresh, no per-account drift.
  // A background refresh while a drawer or the close-out modal is open would
  // pull the list out from under whoever is working in it, so hold off.
  const busyRef = useRef(false)
  useEffect(() => {
    busyRef.current = !!openId || closeout || showMaster || showMasterForm
  }, [openId, closeout, showMaster, showMasterForm])

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const bump = () => { if (t) clearTimeout(t); t = setTimeout(() => { if (busyRef.current) return; load(true); loadBols() }, 1200) }
    const ch = sb.channel('shipping-queue-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_orders' }, bump)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bols' }, bump)
      .subscribe()
    const onFocus = () => { if (document.visibilityState !== 'visible' || busyRef.current) return; load(true); loadBols() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => { if (t) clearTimeout(t); sb.removeChannel(ch); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus) }
  }, [load, loadBols])

  function resetPackState() {
    packLoadedRef.current = false; baseSigRef.current = null; setRemovedLineIds([]); setSaveState('')
    setPlan([]); setStockLines([]); setConfigs([]); setCfgDraft(null); setBoxConfigs([]); setBoxDraft(null); setParcel(false)
    setBolForm(null); setFinalized(false); setMissing([]); setNotes('')
    if (prevUrlRef.current) { URL.revokeObjectURL(prevUrlRef.current); prevUrlRef.current = '' }
    setPreviewUrl('')
    setShipPrep({}); setCloseout(false); setCoShipId(''); setCoSlipUrl(''); setCoBolUrl(''); setCoPhotos([]); setCoSummary(''); setCoBusy('')
    setShipCarrier(''); setShipTracking(''); setShipCost(''); setShipBrokerCost('')
    setShipMode('full'); setPriorShipments(0)
  }

  async function openOrder(item: QueueItem) {
    if (openId === item.id) { setOpenId(null); resetPackState(); return }
    setOpenId(item.id); resetPackState(); setBusy('load')
    setShipPrep(item.sales_orders?.ship_prep || {})
    await loadPack(item)
  }

  async function loadPack(item: QueueItem) {
    void sb.from('shipments').select('id', { count: 'exact', head: true }).eq('sales_order_id', item.sales_order_id).then(({ count }) => setPriorShipments(count || 0))
    const { data: lines } = await sb.from('sales_order_lines').select('*').eq('sales_order_id', item.sales_order_id).order('line_number', { ascending: true })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const allLs = (lines as any[]) || []
    // Lines already moved to inventory stock: billed, but out of the shipping plan.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setStockLines(allLs.filter((l: any) => stockQtyOf(l) > 0).map((l: any) => ({ id: l.id, sku: l.sku || '', description: l.description || '', qty: stockQtyOf(l), unitPrice: Number(l.unit_price) || 0, productId: l.product_id || null, uom: l.unit_of_measure || null })))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ls = allLs.filter((l: any) => (Number(l.quantity ?? l.qty ?? 0) - stockQtyOf(l)) > 0)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pids = [...new Set(ls.map((l: any) => l.product_id).filter(Boolean))]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prodMap: Record<string, any> = {}
    const PROD_COLS = 'id, sku, case_qty, packs_per_case, weight_per_unit_grams, upc_gtin, gtin_image_url, customer_part_number, product_name, unit_of_measure'
    if (pids.length) {
      const { data: prods } = await sb.from('products').select(PROD_COLS).in('id', pids)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;((prods as any[]) || []).forEach((p: any) => { prodMap[p.id] = p })
    }
    // Fallback: match products by SKU (case-insensitive). Order lines imported from Monday
    // often carry a product_id that no longer exists, or a SKU cased differently ("bG" vs "BG"),
    // which orphaned the GTIN / UPC lookup. Resolving by SKU recovers those.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prodBySku: Record<string, any> = {}
    const skus = [...new Set(ls.map((l: any) => String(l.sku || '').trim()).filter(Boolean))]
    if (skus.length) {
      const orFilter = skus.map((s: string) => `sku.ilike.${s.replace(/[,()]/g, '')}`).join(',')
      const { data: bySku } = await sb.from('products').select(PROD_COLS).or(orFilter)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;((bySku as any[]) || []).forEach((p: any) => { prodBySku[String(p.sku || '').toUpperCase()] = p })
    }
    // Last resort: a SKU that differs only by punctuation/spacing ("BC1212 BAG", "bc-121212bag")
    // still has to find its product, otherwise the UPC + GTIN barcode silently go missing on the
    // case labels. Product list is small, so one pass builds a normalised index.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prodByNorm: Record<string, any> = {}
    const unmatched = ls.filter((l: any) => !(l.product_id && prodMap[l.product_id]) && !prodBySku[String(l.sku || '').trim().toUpperCase()])
    if (unmatched.length) {
      const { data: allProds } = await sb.from('products').select(PROD_COLS).limit(5000)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;((allProds as any[]) || []).forEach((p: any) => { const k = skuKey(p.sku); if (k && !prodByNorm[k]) prodByNorm[k] = p })
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rowsOut: PlanRow[] = ls.map((l: any) => {
      const prod = (l.product_id && prodMap[l.product_id]) || prodBySku[String(l.sku || '').trim().toUpperCase()] || prodByNorm[skuKey(l.sku)] || null
      // Cases = ordered quantity unless the line explicitly bundles units per case.
      // (product.case_qty is the retail count e.g. "1,000CT" — not a shipping case grouping.)
      const upc = l.qty_per_case || 1
      const units = Math.max(0, (Number(l.quantity ?? l.qty ?? 0)) - stockQtyOf(l))   // shippable = ordered minus units moved to stock
      const gpu = prod?.weight_per_unit_grams || 0
      const done = l.quantity_shipped || l.completed_qty || 0
      const remaining = Math.max(0, units - done)                // ship the remaining qty by default
      const shipped = remaining > 0 ? remaining : units
      const perCaseWt = +(((upc || 1) * gpu) / GRAMS_PER_LB).toFixed(2)
      const boxes = makeBoxes(shipped, upc || 1, undefined, perCaseWt)
      return {
        sku: l.sku || '(no sku)', description: l.description || prod?.product_name || '',
        units, unitsPerCase: upc || 1, cases: boxes.length,
        caseWeightLb: perCaseWt, gramsPerUnit: gpu,
        upc: prod?.upc_gtin || null, customerPart: prod?.customer_part_number || null, gtinImageUrl: prod?.gtin_image_url || null,
        uom: normalizeUom(l.unit_of_measure) || normalizeUom(prod?.unit_of_measure) || 'Case', packaging: l.packaging || '', done,
        productId: prod?.id || l.product_id || null,   // resolved product wins: the line's id can be stale
        ...(() => { const cc = caseContent(l.unit_of_measure || prod?.unit_of_measure, l.uom_factor, prod); return { labelPer: cc.per, labelWord: cc.word } })(),
        productSku: prod?.sku || null,
        lineId: l.id || null, unitPrice: Number(l.unit_price) || 0,
        shippedUnits: shipped, boxes,
      }
    })
    // What the order itself says, before anyone edits the packing. A saved draft is only thrown
    // away when THIS changes (the order was edited) — not because someone changed units/case here.
    const baseSig: Record<string, string> = {}
    for (const r of rowsOut) baseSig[r.lineId || r.sku] = `${r.units}|${r.unitsPerCase}`
    baseSigRef.current = baseSig
    // Apply any saved SKU→GTIN overrides (covers SKUs that aren't in the inventory product list).
    try {
      const skuList = [...new Set(rowsOut.map(r => String(r.sku || '').trim().toUpperCase()).filter(Boolean))]
      if (skuList.length) {
        const { data: ov } = await sb.from('sku_gtin_overrides').select('sku, gtin_image_url')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ovMap: Record<string, string> = {}; ((ov as any[]) || []).forEach((o: any) => { const k = skuKey(o.sku); if (k) ovMap[k] = o.gtin_image_url })
        for (const r of rowsOut) { if (!r.gtinImageUrl) { const u = ovMap[skuKey(r.sku)]; if (u) r.gtinImageUrl = u } }
      }
    } catch { /* ignore */ }
    // Restore a saved draft (pallet configurations, parcel flag, BOL form) if one exists.
    try {
      const { data: od } = await sb.from('sales_orders').select('pack_draft').eq('id', item.sales_order_id).single()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const draft: any = (od as any)?.pack_draft
      if (draft && (Array.isArray(draft.configs) || Array.isArray(draft.lines))) {
        // If the order's quantities / pack sizes changed since this draft was saved, the saved
        // pallet layout + BOL (which bake in case counts) are stale. Don't restore them — start
        // fresh from the live lines so every document reflects the new quantities.
        let stale = false
        if (draft.baseSig && typeof draft.baseSig === 'object') {
          const saved = draft.baseSig as Record<string, string>
          const keys = new Set([...Object.keys(baseSig), ...Object.keys(saved)])
          for (const k of keys) { if (baseSig[k] !== saved[k]) { stale = true; break } }
        } else if (draft.sig && typeof draft.sig === 'object') {
          const liveSig: Record<string, string> = {}
          for (const r of rowsOut) liveSig[r.sku] = `${r.units}|${r.unitsPerCase}`
          const saved = draft.sig as Record<string, string>
          const keys = new Set([...Object.keys(liveSig), ...Object.keys(saved)])
          for (const k of keys) { if (liveSig[k] !== saved[k]) { stale = true; break } }
        }
        if (stale) {
          try { await sb.from('sales_orders').update({ pack_draft: null, ship_docs: null, docs_token: null }).eq('id', item.sales_order_id) } catch { /* */ }
          setPlan(rowsOut)
          setDraftMsg('Order quantities changed — packing was reset to match. Re-lay pallets, then regenerate the BOL & labels.')
          setTimeout(() => setDraftMsg(''), 9000)
          setBusy(''); packLoadedRef.current = true
          return
        }
        if (Array.isArray(draft.configs)) setConfigs(draft.configs as PalletConfig[])
        if (Array.isArray(draft.boxConfigs)) setBoxConfigs(draft.boxConfigs as BoxConfig[])
        if (typeof draft.parcel === 'boolean') setParcel(draft.parcel)
        if (draft.shipMode === 'partial' || draft.shipMode === 'full') setShipMode(draft.shipMode)
        if (draft.bol) setBolForm(draft.bol)
        // Re-apply the saved Line items edits on top of the live order lines.
        let restored = rowsOut
        if (Array.isArray(draft.rows)) {
          const removed: string[] = Array.isArray(draft.removed) ? draft.removed : []
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const savedRows: any[] = draft.rows
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const findSaved = (r: PlanRow) => savedRows.find((s: any) => !s.manual && ((r.lineId && s.lineId === r.lineId) || (!r.lineId && s.sku === r.sku)))
          restored = rowsOut.filter(r => !(r.lineId && removed.includes(r.lineId))).map(r => {
            const sv = findSaved(r)
            if (!sv) return r
            const boxes: BoxSpec[] = Array.isArray(sv.boxes) && sv.boxes.length ? sv.boxes : r.boxes
            return { ...r, uom: sv.uom ?? r.uom, unitsPerCase: Number(sv.unitsPerCase) || r.unitsPerCase, units: Number(sv.units ?? r.units),
              shippedUnits: Number(sv.shippedUnits ?? r.shippedUnits), boxes, cases: boxes.length,
              caseWeightLb: Number(sv.caseWeightLb ?? r.caseWeightLb), sameBox: sv.sameBox ?? r.sameBox,
              description: sv.description || r.description, lot: sv.lot || r.lot || '' }
          })
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          for (const sv of savedRows.filter((x: any) => x.manual)) {
            const boxes: BoxSpec[] = Array.isArray(sv.boxes) && sv.boxes.length ? sv.boxes : makeBoxes(Number(sv.shippedUnits) || 1, Number(sv.unitsPerCase) || 1, undefined, 0)
            restored.push({ sku: sv.sku || '', description: sv.description || '', units: Number(sv.units) || 0, unitsPerCase: Number(sv.unitsPerCase) || 1,
              cases: boxes.length, caseWeightLb: Number(sv.caseWeightLb) || 0, gramsPerUnit: 0, upc: null, customerPart: null, gtinImageUrl: null,
              uom: sv.uom || 'ea', packaging: '', done: 0, productId: null, lineId: null, unitPrice: Number(sv.unitPrice) || 0,
              shippedUnits: Number(sv.shippedUnits) || 0, boxes, sameBox: sv.sameBox !== false, manual: true, lot: sv.lot || '' })
          }
          setRemovedLineIds(removed)
        }
        setPlan(restored)
        if ((Array.isArray(draft.configs) && draft.configs.length) || Array.isArray(draft.rows)) { setDraftMsg('Saved packing restored'); setTimeout(() => setDraftMsg(''), 3000) }
        setBusy(''); packLoadedRef.current = true
        return
      }
    } catch { /* no draft / column — start fresh */ }
    setPlan(rowsOut); setBusy(''); packLoadedRef.current = true
  }

  // Save the current pack/ship progress so it can be resumed later.
  async function saveDraft(opts?: { silent?: boolean }) {
    if (!activeItem || !packLoadedRef.current) return
    const draft = {
      savedAt: new Date().toISOString(),
      parcel,
      shipMode,
      configs,
      boxConfigs,
      // The whole Line items card, so every edit comes back exactly as it was left.
      rows: plan.map(r => ({ lineId: r.lineId, sku: r.sku, description: r.description, manual: !!r.manual, uom: r.uom,
        unitsPerCase: r.unitsPerCase, units: r.units, shippedUnits: r.shippedUnits, boxes: r.boxes, sameBox: r.sameBox,
        caseWeightLb: r.caseWeightLb, unitPrice: r.unitPrice, lot: r.lot || '' })),
      removed: removedLineIds,
      lines: plan.map(r => ({ sku: r.sku, cases: r.cases, unitsPerCase: r.unitsPerCase })),
      baseSig: baseSigRef.current,
      bol: bolForm,
    }
    setSaveState('saving')
    const { error } = await sb.from('sales_orders').update({ pack_draft: draft }).eq('id', activeItem.sales_order_id)
    if (error) {
      setSaveState('error')
      setDraftMsg('Could not save: ' + error.message); setTimeout(() => setDraftMsg(''), 6000)
      return
    }
    setSaveState('saved')
    if (!opts?.silent) { setDraftMsg('Saved ✓'); setTimeout(() => setDraftMsg(''), 2500) }
  }

  // Autosave the packing a moment after any change, so nothing typed here is ever lost.
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!openId || !packLoadedRef.current) return
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
    setSaveState('saving')
    autosaveTimer.current = setTimeout(() => { void saveDraft({ silent: true }) }, 1200)
    return () => { if (autosaveTimer.current) clearTimeout(autosaveTimer.current) }
  }, [plan, configs, boxConfigs, parcel, shipMode, bolForm, removedLineIds]) // eslint-disable-line react-hooks/exhaustive-deps

  // Editing packing after the BOL was reviewed/finalized invalidates it (labels must come from a fresh BOL).
  function invalidateBol() { if (finalized) setFinalized(false); if (bolForm) setBolForm(null) }

  // Manual override: add a line to ship an order that has no line items (Faire / manual orders).
  function addManualLine() {
    setPlan(p => [...p, {
      sku: '', description: '', units: 1, unitsPerCase: 1, cases: 1,
      caseWeightLb: 0, gramsPerUnit: 0, upc: null, customerPart: null, gtinImageUrl: null,
      uom: 'ea', packaging: '', done: 0, productId: null, lineId: null, unitPrice: 0, shippedUnits: 1,
      boxes: makeBoxes(1, 1, undefined, 0), sameBox: true, manual: true,
    }])
    invalidateBol()
  }
  function setLotNo(i: number, v: string) { setPlan(p => p.map((r, idx) => idx === i ? { ...r, lot: v } : r)) }
  function setDesc(i: number, v: string) { setPlan(p => p.map((r, idx) => idx === i ? { ...r, description: v } : r)); invalidateBol() }
  function setSku(i: number, v: string) { setPlan(p => p.map((r, idx) => idx === i ? { ...r, sku: v } : r)); invalidateBol() }

  function removeLine(i: number) {
    const sku = plan[i]?.sku
    const lid = plan[i]?.lineId
    if (lid) setRemovedLineIds(ids => ids.includes(lid) ? ids : [...ids, lid])
    setPlan(p => p.filter((_, idx) => idx !== i))
    if (sku) setConfigs(cs => cs.map(c => ({ ...c, contents: c.contents.filter(ct => ct.sku !== sku) })).filter(c => c.contents.length > 0))
    invalidateBol()
  }
  // Cap a shipped quantity at what's left to ship (ordered − already shipped).
  function shipCap(r: PlanRow) { return Math.max(0, (r.units || 0) - (r.done || 0)) || (r.units || 0) }
  // Setting cases just means "how many boxes" — the shipped qty (never > ordered)
  // still drives the split, so extra boxes only appear if there are units to fill them.
  function setCases(i: number, v: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      const upc = r.unitsPerCase || 1
      const shipped = Math.max(1, v || 1) * upc   // boxes the user asks for; overage allowed
      const boxes = makeBoxes(shipped, upc, r.boxes, r.caseWeightLb)
      // The box list has to change with the count, or labels and the packing list keep the old split.
      return { ...r, boxes, shippedUnits: sumBoxUnits(boxes), cases: boxes.length }
    }))
    invalidateBol()
  }
  function chooseShipMode(mode: 'full' | 'partial') {
    setShipMode(mode)
    if (mode === 'full') {
      setPlan(p => p.map(r => {
        const shipped = shipCap(r)
        const boxes = makeBoxes(shipped, r.unitsPerCase || 1, r.boxes, r.caseWeightLb)
        return { ...r, shippedUnits: sumBoxUnits(boxes), cases: boxes.length }
      }))
      invalidateBol()
    }
  }
  function setUnitsPerCase(i: number, v: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      const upc = Math.max(1, v || 1)
      const perWt = r.gramsPerUnit ? +((upc * r.gramsPerUnit) / GRAMS_PER_LB).toFixed(2) : r.caseWeightLb
      const boxes = makeBoxes(r.shippedUnits, upc, r.boxes, perWt)
      return { ...r, unitsPerCase: upc, cases: boxes.length, boxes, caseWeightLb: avgBoxWeight(boxes) || perWt }
    }))
    invalidateBol()
  }
  // Line-item editors (autosaved).
  function setUom(i: number, v: string) {
    setPlan(p => p.map((r, idx) => idx === i ? { ...r, uom: v } : r)); invalidateBol()
  }
  function setOrdered(i: number, v: number) {
    // Ordered stays the original order quantity; shipped is independent and may exceed it (overages).
    setPlan(p => p.map((r, idx) => idx === i ? { ...r, units: Math.max(0, v || 0) } : r))
    invalidateBol()
  }
  // Set the shipped quantity (in the UOM) — this is the ACTUAL amount shipped and may exceed
  // the ordered qty (overages). Billing, labels, packing slip and BOL all follow this number.
  function setShipped(i: number, v: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      const shipped = Math.max(0, v || 0)
      const boxes = makeBoxes(shipped, r.unitsPerCase || 1, r.boxes, r.caseWeightLb)
      return { ...r, shippedUnits: sumBoxUnits(boxes), cases: boxes.length, boxes }
    }))
    invalidateBol()
  }
  // Per-case box editors.
  function setBoxUnits(i: number, bi: number, v: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      const boxes = r.boxes.map((b, k) => k === bi ? { ...b, units: Math.max(0, v || 0) } : b)
      const shipped = sumBoxUnits(boxes)   // overage allowed — actual boxed quantity
      return { ...r, boxes, shippedUnits: shipped }
    }))
    invalidateBol()
  }
  // Uneven cases (e.g. 6 x 500 + 1 x 600): remove or add a single case; shipped = what is boxed.
  function removeBox(i: number, bi: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i || r.boxes.length <= 1) return r
      const boxes = r.boxes.filter((_, k) => k !== bi)
      return { ...r, boxes, shippedUnits: sumBoxUnits(boxes), cases: boxes.length }
    }))
    invalidateBol()
  }
  function addBox(i: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      const last = r.boxes[r.boxes.length - 1]
      const boxes = [...r.boxes, { units: r.unitsPerCase || 1, lengthIn: last?.lengthIn || 0, widthIn: last?.widthIn || 0, heightIn: last?.heightIn || 0, weightLb: last?.weightLb ?? r.caseWeightLb }]
      return { ...r, boxes, shippedUnits: sumBoxUnits(boxes), cases: boxes.length }
    }))
    invalidateBol()
  }
  function setBoxDim(i: number, bi: number, key: 'lengthIn' | 'widthIn' | 'heightIn', v: number) {
    setPlan(p => p.map((r, idx) => idx === i ? { ...r, boxes: r.boxes.map((b, k) => k === bi ? { ...b, [key]: Math.max(0, v || 0) } : b) } : r)); invalidateBol()
  }
  function setBoxWeight(i: number, bi: number, v: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      const boxes = r.boxes.map((b, k) => k === bi ? { ...b, weightLb: Math.max(0, v || 0) } : b)
      return { ...r, boxes, caseWeightLb: avgBoxWeight(boxes) }
    }))
    invalidateBol()
  }
  // Toggle "all boxes same size"; when turning on, copy case 1's size/weight to every case.
  function setSameBox(i: number, on: boolean) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      let boxes = r.boxes
      if (on && boxes.length) {
        const b0 = boxes[0]
        boxes = boxes.map(b => ({ ...b, lengthIn: b0.lengthIn, widthIn: b0.widthIn, heightIn: b0.heightIn, weightLb: b0.weightLb }))
      }
      return { ...r, sameBox: on, boxes, caseWeightLb: avgBoxWeight(boxes) }
    }))
    invalidateBol()
  }
  // Shared size/weight applied to ALL cases of a line (used in "same size" mode).
  function setUniformDim(i: number, key: 'lengthIn' | 'widthIn' | 'heightIn', v: number) {
    setPlan(p => p.map((r, idx) => idx === i ? { ...r, boxes: r.boxes.map(b => ({ ...b, [key]: Math.max(0, v || 0) })) } : r)); invalidateBol()
  }
  function setUniformWeight(i: number, v: number) {
    setPlan(p => p.map((r, idx) => {
      if (idx !== i) return r
      const boxes = r.boxes.map(b => ({ ...b, weightLb: Math.max(0, v || 0) }))
      return { ...r, boxes, caseWeightLb: avgBoxWeight(boxes) }
    }))
    invalidateBol()
  }
  const boxDimStr = (b: BoxSpec) => dimsStr(b.lengthIn, b.widthIn, b.heightIn) || ''
  // Uniform box size/weight for a line, or null when the cases differ.
  function uniformBox(r: PlanRow): { dims: string; wt: number } | null {
    if (!r.boxes.length) return null
    const d0 = boxDimStr(r.boxes[0]); const w0 = r.boxes[0].weightLb || 0
    const same = r.boxes.every(b => boxDimStr(b) === d0 && (b.weightLb || 0) === w0)
    return same ? { dims: d0, wt: w0 } : null
  }

  const activeItem = items.find(i => i.id === openId)
  async function moveToPipeline() {
    if (!activeItem) return
    if (!confirm('Move this order off the Shipping Queue and back to the pipeline (status \u2192 Production Queue)?')) return
    const { error } = await sb.from('sales_orders').update({ status: 'Production Queue' }).eq('id', activeItem.sales_order_id)
    if (error) { alert('Could not move: ' + error.message); return }
    setOpenId(null); resetPackState(); load()
  }
  async function deleteQueueOrder() {
    if (!activeItem) return
    if (!confirm('Delete this order? It leaves the Shipping Queue and all boards, and is recoverable from the Recycle Bin.')) return
    const { error } = await sb.from('sales_orders').update({ is_active: false }).eq('id', activeItem.sales_order_id)
    if (error) { alert('Could not delete: ' + error.message); return }
    setOpenId(null); resetPackState(); load()
  }
  async function moveLineToStock(lineId: string, maxUnits: number, sku: string, productId: string | null, uom: string | null) {
    if (!activeItem) return
    const unitWord = uom || 'units'
    const ans = window.prompt(`How many ${unitWord} of "${sku || 'this item'}" to move to inventory stock? (up to ${maxUnits})\n\nThose units become positive on-hand inventory and no longer have to ship; the rest still ships. The line stays on the order for billing.`, String(maxUnits))
    if (ans == null) return
    const n = Math.floor(Number(ans))
    if (!(n > 0)) { alert('Enter a quantity greater than 0.'); return }
    const moveN = Math.min(n, maxUnits)
    setBusy('load')
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: cur } = await sb.from('sales_order_lines').select('stock_qty').eq('id', lineId).maybeSingle()
      const curStock = Number((cur as any)?.stock_qty) || 0
      await sb.from('sales_order_lines').update({ stock_qty: curStock + moveN, stock_item: (maxUnits - moveN) <= 0 }).eq('id', lineId)
      try {
        let pid = productId
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (!pid && sku) { const { data: pf } = await sb.from('products').select('id').ilike('sku', sku).limit(1); pid = (pf?.[0] as any)?.id ?? null }
        const { error: pe } = await sb.rpc('inventory_post_movement', { p_product_id: pid, p_sku: sku || null, p_movement_type: 'stock', p_qty: moveN, p_uom: uom || null, p_ref_table: 'sales_order_lines', p_ref_id: lineId, p_note: `Moved ${moveN} ${unitWord} to inventory stock from order ${o?.order_number || ''}`.trim(), p_created_by: userEmail || null })
if (pe) alert('Moved on the order, but stock was not posted: ' + pe.message)
      } catch { /* ledger posting is best-effort */ }
      invalidateBol()
      await loadPack(activeItem)
    } catch (e) { alert('Could not move to stock: ' + (e as Error).message); setBusy('') }
  }
  async function returnLineToOrder(l: StockLine) {
    if (!activeItem) return
    setBusy('load')
    try {
      await sb.from('sales_order_lines').update({ stock_qty: 0, stock_item: false }).eq('id', l.id)
      if (l.qty > 0) {
        try {
          let pid = l.productId
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          if (!pid && l.sku) { const { data: pf } = await sb.from('products').select('id').ilike('sku', l.sku).limit(1); pid = (pf?.[0] as any)?.id ?? null }
          const { error: pe } = await sb.rpc('inventory_post_movement', { p_product_id: pid, p_sku: l.sku || null, p_movement_type: 'stock', p_qty: -l.qty, p_uom: l.uom || null, p_ref_table: 'sales_order_lines', p_ref_id: l.id, p_note: `Returned to order ${o?.order_number || ''} from inventory stock`.trim(), p_created_by: userEmail || null })
if (pe) alert('Returned on the order, but stock was not posted: ' + pe.message)
        } catch { /* best-effort */ }
      }
      invalidateBol()
      await loadPack(activeItem)
    } catch (e) { alert('Could not return to order: ' + (e as Error).message); setBusy('') }
  }
  const activeW = wItems.find(i => i.id === openW)
  const o = activeItem?.sales_orders
  const shipPrefillRef = useRef<string | null>(null)
  useEffect(() => {
    if (!openId) { shipPrefillRef.current = null; return }
    if (shipPrefillRef.current === openId) return
    const ord = items.find(i => i.id === openId)?.sales_orders
    if (!ord) return
    shipPrefillRef.current = openId
    setShipCarrier((ord.carrier as string | null) || '')
    setShipTracking((ord.tracking_number as string | null) || '')
  }, [openId, items])
  const st = o ? shipTo(o) : { name: '', addr: '' }

  // ---- Configurations → expanded pallets -----------------------------------
  const dimsStr = (l: number, w: number, h: number) => (l || w || h) ? `${l || 0}×${w || 0}×${h || 0} in` : ''
  const expanded: ExpandedPallet[] = useMemo(() => {
    const bySku = new Map(plan.map(r => [r.sku, r]))
    const out: ExpandedPallet[] = []
    let n = 0
    for (const cfg of configs) {
      for (let k = 0; k < Math.max(0, cfg.count); k++) {
        n++
        out.push({
          number: n, weightLb: cfg.weightLb, lengthIn: cfg.lengthIn, widthIn: cfg.widthIn, heightIn: cfg.heightIn,
          freightClass: cfg.freightClass, nmfc: cfg.nmfc, stackable: cfg.stackable, notes: cfg.notes,
          lines: cfg.contents.filter(c => (c.casesPerPallet || 0) > 0).map(c => {
            const r = bySku.get(c.sku)
            return { sku: c.sku, cases: c.casesPerPallet, unitsPerCase: r?.unitsPerCase || 1, description: r?.description || c.sku, upc: r?.upc || null, customerPart: r?.customerPart || null, gtinImageUrl: r?.gtinImageUrl || null, caseWeightLb: r?.caseWeightLb || 0 }
          }),
        })
      }
    }
    return out
  }, [configs, plan])

  const assignedBySku = useMemo(() => {
    const m: Record<string, number> = {}
    for (const cfg of configs) for (const c of cfg.contents) m[c.sku] = (m[c.sku] || 0) + Math.max(0, cfg.count) * (c.casesPerPallet || 0)
    return m
  }, [configs])
  const remainingForSku = (sku: string, cases: number) => cases - (assignedBySku[sku] || 0)
  const anyUnallocated = plan.some(r => remainingForSku(r.sku, r.cases) !== 0)

  const totals = {
    cases: expanded.reduce((a, p) => a + p.lines.reduce((s, l) => s + l.cases, 0), 0),
    pallets: expanded.length,
    weight: +(expanded.reduce((a, p) => a + (p.weightLb || 0), 0)).toFixed(0),
  }
  const anyPalletMissingWeight = expanded.some(p => !p.weightLb)

  // ---- Parcel boxes: expand configs, track unit allocation --------------------
  const assignedUnitsBySku = useMemo(() => {
    const m: Record<string, number> = {}
    for (const cfg of boxConfigs) for (const c of cfg.contents) m[c.sku] = (m[c.sku] || 0) + Math.max(1, cfg.count) * (c.units || 0)
    return m
  }, [boxConfigs])
  const remainingUnitsForSku = (sku: string, units: number) => units - (assignedUnitsBySku[sku] || 0)
  const anyUnitsUnallocated = plan.some(r => remainingUnitsForSku(r.sku, r.shippedUnits) !== 0)
  // The real outcome of confirming right now — every line's prior-shipped + what's in this
  // shipment reaching its ordered qty — independent of the Full/Partial toggle picked earlier.
  // The toggle only pre-fills how much to ship; if someone flips it to Partial but then fills
  // in the full remaining balance anyway (or vice versa), this is what actually decides the
  // order's status on submit, so the button should say what will really happen, not the toggle.
  const willCompleteOrder = plan.length > 0 && plan.every(r => r.units <= 0 || (r.done + r.shippedUnits) >= r.units)
  const expandedBoxes = useMemo(() => {
    const bySku = new Map(plan.map(r => [r.sku, r]))
    const out: { number: number; lengthIn: number; widthIn: number; heightIn: number; weightLb: number; lines: { sku: string; description: string; units: number }[] }[] = []
    let n = 0
    for (const cfg of boxConfigs) for (let i = 0; i < Math.max(1, cfg.count); i++) {
      n++
      out.push({ number: n, lengthIn: cfg.lengthIn, widthIn: cfg.widthIn, heightIn: cfg.heightIn, weightLb: cfg.weightLb,
        lines: cfg.contents.filter(c => c.sku && (c.units || 0) > 0).map(c => { const r = bySku.get(c.sku); return { sku: c.sku, description: r?.description || c.sku, units: c.units } }) })
    }
    return out
  }, [boxConfigs, plan])
  const boxTotals = {
    boxes: expandedBoxes.length,
    units: expandedBoxes.reduce((a, b) => a + b.lines.reduce((s, l) => s + l.units, 0), 0),
    weight: Math.round(expandedBoxes.reduce((a, b) => a + (b.weightLb || 0), 0)),
  }
  const anyBoxMissingWeight = expandedBoxes.some(b => !b.weightLb)

  // Config editor (pop-up) helpers
  function openConfig(cfg?: PalletConfig) {
    const nextId = configs.reduce((m, c) => Math.max(m, c.id), 0) + 1
    setCfgDraft(cfg ? { ...cfg, contents: cfg.contents.map(c => ({ ...c })) } : newConfig(nextId))
  }
  function saveConfig() {
    if (!cfgDraft) return
    const cleaned = { ...cfgDraft, count: Math.max(1, cfgDraft.count || 1), contents: cfgDraft.contents.filter(c => c.sku && (c.casesPerPallet || 0) > 0) }
    if (!cleaned.contents.length) { alert('Add at least one SKU with a case count to this pallet.'); return }
    setConfigs(cs => cs.some(c => c.id === cleaned.id) ? cs.map(c => c.id === cleaned.id ? cleaned : c) : [...cs, cleaned])
    setCfgDraft(null); invalidateBol()
  }
  function deleteConfig(id: number) { setConfigs(cs => cs.filter(c => c.id !== id)); invalidateBol() }
  function patchDraft(patch: Partial<PalletConfig>) { setCfgDraft(d => d ? { ...d, ...patch } : d) }
  function addContentRow() { setCfgDraft(d => d ? { ...d, contents: [...d.contents, { sku: plan[0]?.sku || '', casesPerPallet: 0 }] } : d) }
  function patchContent(idx: number, patch: Partial<PalletContent>) { setCfgDraft(d => d ? { ...d, contents: d.contents.map((c, i) => i === idx ? { ...c, ...patch } : c) } : d) }
  function removeContentRow(idx: number) { setCfgDraft(d => d ? { ...d, contents: d.contents.filter((_, i) => i !== idx) } : d) }

  // Box editor (pop-up) helpers — parcel equivalents of the pallet config helpers.
  function openBox(cfg?: BoxConfig) {
    const nextId = boxConfigs.reduce((m, c) => Math.max(m, c.id), 0) + 1
    setBoxDraft(cfg ? { ...cfg, contents: cfg.contents.map(c => ({ ...c })) } : newBoxConfig(nextId))
  }
  function saveBox() {
    if (!boxDraft) return
    const cleaned = { ...boxDraft, count: Math.max(1, boxDraft.count || 1), contents: boxDraft.contents.filter(c => c.sku && (c.units || 0) > 0) }
    if (!cleaned.contents.length) { alert('Add at least one item with a quantity to this box.'); return }
    setBoxConfigs(cs => cs.some(c => c.id === cleaned.id) ? cs.map(c => c.id === cleaned.id ? cleaned : c) : [...cs, cleaned])
    setBoxDraft(null); invalidateBol()
  }
  function deleteBox(id: number) { setBoxConfigs(cs => cs.filter(c => c.id !== id)); invalidateBol() }
  function patchBoxDraft(patch: Partial<BoxConfig>) { setBoxDraft(d => d ? { ...d, ...patch } : d) }
  function addBoxItem() { setBoxDraft(d => d ? { ...d, contents: [...d.contents, { sku: plan[0]?.sku || '', units: 0 }] } : d) }
  function patchBoxItem(idx: number, patch: Partial<BoxItem>) { setBoxDraft(d => d ? { ...d, contents: d.contents.map((c, i) => i === idx ? { ...c, ...patch } : c) } : d) }
  function removeBoxItem(idx: number) { setBoxDraft(d => d ? { ...d, contents: d.contents.filter((_, i) => i !== idx) } : d) }
  // Auto-pack: one box per SKU holding all of its shipped units. User edits from there.
  function autoPackBoxes() {
    let id = 0
    const next: BoxConfig[] = []
    for (const r of plan) { if (!r.sku || r.shippedUnits <= 0) continue; next.push({ ...newBoxConfig(++id), contents: [{ sku: r.sku, units: r.shippedUnits }] }) }
    setBoxConfigs(next); invalidateBol()
  }
  // Everything-in-one-box: a single box containing every SKU's full shipped quantity.
  function packAllInOneBox() {
    const contents = plan.filter(r => r.sku && r.shippedUnits > 0).map(r => ({ sku: r.sku, units: r.shippedUnits }))
    if (!contents.length) return
    setBoxConfigs([{ ...newBoxConfig(1), contents }]); invalidateBol()
  }

  // Auto-pack: one starting configuration per SKU (full pallets + a remainder). User edits from there.
  function autoPack() {
    const AUTO_CPP = 60
    let id = 0
    const next: PalletConfig[] = []
    for (const r of plan) {
      const left = remainingForSku(r.sku, r.cases) + (assignedBySku[r.sku] || 0) // = r.cases
      const total = r.cases
      if (total <= 0) continue
      const full = Math.floor(total / AUTO_CPP)
      const rem = total - full * AUTO_CPP
      if (full > 0) next.push({ ...newConfig(++id), count: full, heightIn: 60, contents: [{ sku: r.sku, casesPerPallet: AUTO_CPP }] })
      if (rem > 0) next.push({ ...newConfig(++id), count: 1, heightIn: 60, contents: [{ sku: r.sku, casesPerPallet: rem }] })
      void left
    }
    setConfigs(next); invalidateBol()
  }

  // ---- BOL review / preview / finalize -------------------------------------
  function buildBolLines(): BolLineForm[] {
    return expanded.map(p => {
      const cases = p.lines.reduce((a, l) => a + l.cases, 0)
      const dims = dimsStr(p.lengthIn, p.widthIn, p.heightIn)
      const body = p.lines.map(l => `${l.description || l.sku} — ${l.unitsPerCase}pcs/cs × ${l.cases}cs`).join('\n') || '(empty pallet)'
      const desc = [dims, body, p.stackable ? '' : 'Do not stack', p.notes].filter(Boolean).join('\n')
      return { palletId: p.number, handlingQty: 1, packageQty: cases, weight: p.weightLb, commodityDescription: desc, nmfcNumber: p.nmfc || '', freightClass: p.freightClass || '' }
    })
  }

  async function reviewBol() {
    if (!activeItem) return
    setBusy('bol')
    const orderValue = o?.total_amount || o?.total || o?.total_value || 0
    let fill = { nmfcNumber: '', freightClass: '', specialInstructions: 'DO NOT STACK' }
    try {
      const res = await fetch('/api/shipping/bol-fill', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productDescriptions: plan.map(p => p.description), totalPallets: totals.pallets, totalCases: totals.cases, totalWeight: totals.weight, orderValue }),
      })
      const j = await res.json(); if (!j.error) fill = { ...fill, ...j }
    } catch { /* fallback to defaults */ }
    const po = o?.po_number || ''
    const bolNumber = `BOL-${(o?.order_number || Date.now().toString()).replace(/[^0-9A-Za-z]/g, '').slice(0, 20)}`
    const si = ''   // blank by default — fill in per shipment
    const lines = buildBolLines().map(l => ({ ...l, nmfcNumber: l.nmfcNumber || fill.nmfcNumber || '', freightClass: l.freightClass || fill.freightClass || '' }))
    setBolForm({
      // Walmart orders never reach this generic Pack & Ship flow (they're handled
      // entirely on the Walmart board), so this default is always for a non-Walmart
      // shipment — Prepaid, per the same Walmart-only-Collect rule used everywhere else.
      bolNumber, date: new Date().toLocaleDateString(), carrierName: o?.carrier || '', scac: '', freightTerms: 'Prepaid',
      proNumber: '', trailerNo: '', sealNumber: '', poNumber: po, puNumber: po, loadNumber: po,
      shipFromName: SHIP_FROM_NAME, shipFromAddress: SHIP_FROM_ADDR, shipToName: st.name, shipToAddress: st.addr,
      specialInstructions: si, declaredValue: orderValue, lines,
    })
    setFinalized(false)
    setBusy('')
  }

  function formToData(f: BolForm): { data: BolData; lines: BolLine[] } {
    const lines: BolLine[] = f.lines.map((l, idx) => ({
      handlingQty: l.handlingQty, handlingType: 'Pallet', packageQty: l.packageQty, packageType: 'Case',
      weight: +(+l.weight).toFixed(0),
      commodityDescription: `Pallet ${idx + 1}: ${l.commodityDescription}`,
      nmfcNumber: l.nmfcNumber, freightClass: l.freightClass,
    }))
    if (f.poNumber) lines.push({ kind: 'note', commodityDescription: `All items listed as part of PO# ${f.poNumber}` })
    const data: BolData = {
      bolNumber: f.bolNumber, date: f.date, shipFromName: f.shipFromName, shipFromAddress: f.shipFromAddress,
      shipToName: f.shipToName, shipToAddress: f.shipToAddress, carrierName: f.carrierName, scac: f.scac, freightTerms: f.freightTerms,
      proNumber: f.proNumber, trailerNo: f.trailerNo, sealNumber: f.sealNumber,
      specialInstructions: f.specialInstructions.split('\n').filter(Boolean),
      totalPallets: f.lines.length, totalCases: f.lines.reduce((a, l) => a + (+l.packageQty || 0), 0),
      totalWeight: f.lines.reduce((a, l) => a + (+l.weight || 0), 0), declaredValue: f.declaredValue,
    }
    return { data, lines }
  }

  // Live PDF preview (debounced) whenever the BOL form changes.
  useEffect(() => {
    if (!bolForm) { if (prevUrlRef.current) { URL.revokeObjectURL(prevUrlRef.current); prevUrlRef.current = '' } setPreviewUrl(''); return }
    let cancelled = false
    const t = setTimeout(async () => {
      const logo = await loadImageDataUrl('/bG-logo-clean.png')
      if (cancelled) return
      const { data, lines } = formToData(bolForm)
      const url = String(buildBOL(data, lines, logo).output('bloburl'))
      if (prevUrlRef.current) URL.revokeObjectURL(prevUrlRef.current)
      prevUrlRef.current = url; setPreviewUrl(url)
    }, 450)
    return () => { cancelled = true; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bolForm])

  function updBolLine(i: number, patch: Partial<BolLineForm>) { setBolForm(f => f ? { ...f, lines: f.lines.map((l, idx) => idx === i ? { ...l, ...patch } : l) } : f) }
  function updBol(patch: Partial<BolForm>) { setBolForm(f => f ? { ...f, ...patch } : f) }

  async function finalizeBol() {
    if (!activeItem || !bolForm) return
    setBusy('finalize')
    const { data, lines } = formToData(bolForm)
    const logo = await loadImageDataUrl('/bG-logo-clean.png')
    buildBOL(data, lines, logo).save(`${bolForm.bolNumber}.pdf`)
    const payload = { configs, plan: plan.map(r => ({ sku: r.sku, description: r.description, cases: r.cases, unitsPerCase: r.unitsPerCase, upc: r.upc, customerPart: r.customerPart })), bol: bolForm }
    await sb.from('bols').insert({
      bol_number: bolForm.bolNumber, sales_order_id: activeItem.sales_order_id, carrier_name: bolForm.carrierName, scac: bolForm.scac,
      ship_from_name: bolForm.shipFromName, ship_from_address: bolForm.shipFromAddress, ship_to_name: bolForm.shipToName, ship_to_address: bolForm.shipToAddress,
      po_number: bolForm.poNumber || null, pu_number: bolForm.puNumber || null, load_number: bolForm.loadNumber || null,
      pro_number: bolForm.proNumber || null, trailer_no: bolForm.trailerNo || null, seal_number: bolForm.sealNumber || null,
      pallet_qty: data.totalPallets, case_qty: data.totalCases, weight: data.totalWeight, declared_value: bolForm.declaredValue,
      freight_terms: bolForm.freightTerms, special_instructions: bolForm.specialInstructions,
      commodity_description: bolForm.lines.map(l => l.commodityDescription).join(' | '),
      nmfc_number: bolForm.lines[0]?.nmfcNumber || null, freight_class: bolForm.lines[0]?.freightClass || null,
      status: 'Final', payload,
    })
    setFinalized(true); setBusy(''); loadBols(); markDoc('bol')
  }

  // ---- Labels (only after BOL finalized, or in parcel mode) -----------------
  const labelsUnlocked = finalized || parcel

  async function genCaseLabels() {
    setBusy('labels')
    const urls = [...new Set(plan.map(r => r.gtinImageUrl).filter(Boolean))] as string[]
    const map: Record<string, string> = {}
    // The GTIN image lives in a PRIVATE storage bucket, so its public URL 404s for the browser.
    // Download it through the authenticated session, then re-encode to PNG so jsPDF can embed it
    // (handles webp/jpeg too). Falls back to a UPC-generated barcode later if this can't be loaded.
    await Promise.all(urls.map(async u => {
      try {
        const m = u.match(/\/erp-images\/(.+)$/)
        let blob: Blob | null = null
        if (m) { const { data } = await sb.storage.from('erp-images').download(decodeURIComponent(m[1])); blob = (data as Blob) || null }
        if (!blob) { const res = await fetch(u); if (res.ok) blob = await res.blob() }
        if (!blob) return
        const obj = URL.createObjectURL(blob)
        const png = await loadBarcodePng(obj)
        URL.revokeObjectURL(obj)
        if (png) map[u] = png
      } catch { /* leave unmapped → barcode fallback */ }
    }))
    // Box-packed parcel → one label per physical box (contents listed; single-SKU boxes still get a barcode).
    if (parcel && boxConfigs.length > 0) {
      const bySku = new Map(plan.map(r => [r.sku, r]))
      const boxLabels: BoxLabel[] = expandedBoxes.map(b => ({
        boxNumber: b.number, totalBoxes: expandedBoxes.length,
        dims: dimsStr(b.lengthIn, b.widthIn, b.heightIn) || undefined,
        weightLb: b.weightLb || undefined,
        lines: b.lines.map(l => { const r = bySku.get(l.sku); return { sku: l.sku, description: l.description, units: l.units, upcGtin: r?.upc || null, gtinImageDataUrl: r?.gtinImageUrl ? (map[r.gtinImageUrl] || null) : null } }),
      }))
      buildBoxLabels({ poNumber: bolForm?.poNumber || o?.po_number || '', shipToName: st.name, shipToAddress: st.addr }, boxLabels).save(`box-labels-${o?.order_number || 'order'}.pdf`)
      setBusy(''); markDoc('caseLabels'); return
    }
    const cases: CaseLabel[] = []
    // Case labels print the FULL ORDER-TOTAL case count per SKU (not the remaining
    // balance) — one label per case in the whole order. Everything else (recorded
    // shipped qty, invoice, ship report, pallet allocation) still uses the actual
    // shipped amount; only the printed labels reflect the order total.
    // A custom split (a case holding more than the standard case qty, e.g. 6 x 500 + 1 x 600)
    // prints exactly the cases entered, each with its own quantity.
    const customSplit = (r: PlanRow) => r.boxes.some(b => (b.units || 0) > (r.unitsPerCase || 1))
    const orderCasesFor = (r: PlanRow) => customSplit(r) ? r.boxes.length : Math.max(r.cases || 0, Math.ceil((r.units || 0) / (r.unitsPerCase || 1)))
    // Number cases per SKU: each SKU restarts at 1 and shows its own order total
    // (e.g. "Case 1 of 2242" for the fork), not a combined grand total.
    for (const r of plan) { const orderCases = orderCasesFor(r); for (let n = 1; n <= orderCases; n++) { cases.push({
      sku: r.sku, description: r.description, upcGtin: r.upc,
      gtinImageDataUrl: r.gtinImageUrl ? map[r.gtinImageUrl] || null : null,
      customerPartNumber: r.customerPart, vendorPartNumber: r.sku, caseNumber: n, totalCases: orderCases, unitsInCase: (((customSplit(r) ? r.boxes[n - 1]?.units : undefined) ?? r.unitsPerCase) || 1) * (r.labelPer || 1), unitLabel: r.labelWord,
    }) } }
    const miss = missingUpcSkus(cases)
    if (miss.length) { setMissing(miss); setBusy(''); return }
    setMissing([])
    buildCaseLabels({ poNumber: bolForm?.poNumber || o?.po_number || '', shipToName: st.name, shipToAddress: st.addr }, cases).save(`case-labels-${o?.order_number || 'order'}.pdf`)
    setBusy(''); markDoc('caseLabels')
  }

  // Upload a GTIN barcode image for a SKU that is missing one. Used immediately for
  // this shipment's case labels AND written back to the Inventory board (products.gtin_image_url).
  async function uploadGtin(sku: string, file: File) {
    setBusy('gtin-' + sku)
    try {
      const safe = sku.replace(/[^A-Za-z0-9_-]/g, '') || 'sku'
      const path = `gtin/${safe}-${Date.now()}.png`
      const { error } = await sb.storage.from('erp-images').upload(path, file, { upsert: true, contentType: file.type || 'image/png' })
      if (error) throw error
      const url = sb.storage.from('erp-images').getPublicUrl(path).data.publicUrl
      // apply to every plan row with this SKU so the case labels can use it now
      setPlan(p => p.map(r => r.sku === sku ? { ...r, gtinImageUrl: url } : r))

      // Write it back so it is there next time. This used to fail silently in three ways at once
      // (stale product_id, order-line SKU spelled differently from Inventory, swallowed error),
      // which is why uploads "didn't save". Every step is now checked and reported.
      const row = plan.find(r => r.sku === sku)
      let productId: string | null = null

      // 1. the id the row resolved to — confirm the product actually exists before trusting it
      if (row?.productId) {
        const { data } = await sb.from('products').select('id').eq('id', row.productId).maybeSingle()
        if (data) productId = (data as { id: string }).id
      }
      // 2. Inventory's own spelling of the SKU, then the order line's
      for (const cand of [row?.productSku, sku]) {
        if (productId || !cand) continue
        const { data } = await sb.from('products').select('id').ilike('sku', String(cand).trim()).limit(1)
        const hit = (data as { id: string }[] | null)?.[0]
        if (hit) productId = hit.id
      }
      // 3. punctuation/space-insensitive match, so "BC1212BAG" still finds "BC121212BAG"-class typos
      if (!productId) {
        const key = skuKey(sku)
        const { data } = await sb.from('products').select('id, sku').limit(5000)
        const hit = ((data as { id: string; sku: string | null }[] | null) || []).find(p => skuKey(p.sku) === key)
        if (hit) productId = hit.id
      }

      let savedToProduct = false
      let productErr = ''
      if (productId) {
        const { data, error: upErr } = await sb.from('products').update({ gtin_image_url: url }).eq('id', productId).select('id')
        if (upErr) productErr = upErr.message
        savedToProduct = ((data as unknown[]) || []).length > 0
      }

      // Always keep the SKU→GTIN fallback in step, so the barcode survives even when this SKU
      // has no inventory product at all. Errors here are surfaced, not swallowed.
      const { error: ovErr } = await sb.from('sku_gtin_overrides')
        .upsert({ sku: sku.trim().toUpperCase(), gtin_image_url: url, updated_at: new Date().toISOString() }, { onConflict: 'sku' })

      setMissing(m => m.filter(s => s !== sku))

      if (!savedToProduct && ovErr) {
        alert(`The barcode is on this shipment's labels, but it could NOT be saved for next time.\n\n`
          + `SKU "${sku}" was not found on the Inventory board${productErr ? ` (${productErr})` : ''}, and the fallback save failed: ${ovErr.message}\n\n`
          + `Add this SKU to Inventory, or send this message to Rudy.`)
      } else if (!savedToProduct) {
        alert(`Saved — this barcode will be used for SKU "${sku}" from now on.\n\n`
          + `Note: "${sku}" is not on the Inventory board${productErr ? ` (${productErr})` : ''}, so it was saved against the SKU instead of the product. `
          + `Adding it to Inventory is still worth doing.`)
      }
    } catch (e) { alert('GTIN upload failed: ' + (e as Error).message) }
    setBusy('')
  }

  async function genPalletLabels() {
    // Save the shipping-docs snapshot and build a QR the pallet labels can carry,
    // so scanning a pallet in the field opens the packing slip + BOL (not the ERP).
    await ensureShipDocs()   // keep the shipping-docs snapshot for /ship-docs; no QR is printed on the label
    const labels: PalletLabel[] = expanded.map(p => ({ palletNumber: p.number, totalPallets: expanded.length, caseCount: p.lines.reduce((a, l) => a + l.cases, 0), weight: p.weightLb, skus: p.lines.map(l => l.sku), dims: dimsStr(p.lengthIn, p.widthIn, p.heightIn) || undefined }))
    buildPalletLabels({ poNumber: bolForm?.poNumber || o?.po_number || '', shipToName: st.name, shipToAddress: st.addr }, labels, null).save(`pallet-labels-${o?.order_number || 'order'}.pdf`)
    markDoc('palletLabels')
  }

  // Save the packed pallet layout (so it can be scanned to completion) and print
  // one QR pick ticket per pallet. Each pallet gets a unique scan token.
  async function genPickTickets() {
    if (!activeItem) return
    const active = expanded.filter(p => p.lines.reduce((a, l) => a + l.cases, 0) > 0)
    if (active.length === 0) { alert('Add at least one pallet configuration (with contents) before printing pick tickets.'); return }
    const soId = activeItem.sales_order_id
    try {
      const totalPallets = active.length
      const { error: dc } = await sb.from('shipment_cases').delete().eq('sales_order_id', soId)
      if (dc) throw dc
      const { error: dp } = await sb.from('shipment_pallets').delete().eq('sales_order_id', soId)
      if (dp) throw dp
      const ticketPallets: PickTicketPallet[] = []
      let idx = 0
      for (const p of active) {
        idx++
        const token = (typeof crypto !== 'undefined' && crypto.randomUUID)
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`
        const pLines = p.lines.map(l => ({ sku: l.sku, productName: l.description || l.sku, cases: l.cases, unitsPerCase: l.unitsPerCase, units: l.cases * l.unitsPerCase }))
        const caseCount = pLines.reduce((s, l) => s + l.cases, 0)
        const totalUnits = pLines.reduce((s, l) => s + l.units, 0)
        const palletId = `PLT-${(o?.order_number || 'ORD').replace(/\s/g, '')}-${String(idx).padStart(2, '0')}`
        const { data: pRow, error: pErr } = await sb.from('shipment_pallets').insert({
          sales_order_id: soId, pallet_number: idx, total_pallets: totalPallets,
          sscc: palletId, case_count: caseCount, weight: Math.round(p.weightLb || 0), pick_token: token,
        }).select('id').single()
        if (pErr) throw pErr
        const palletDbId = (pRow as { id: string } | null)?.id
        if (palletDbId) {
          let caseNo = 1
          for (const l of pLines) {
            const { error: cErr } = await sb.from('shipment_cases').insert({
              sales_order_id: soId, pallet_id: palletDbId, sku: l.sku, description: l.productName,
              case_number: caseNo, total_cases: l.cases, units_in_case: l.unitsPerCase,
            })
            if (cErr) throw cErr
            caseNo += l.cases
          }
        }
        ticketPallets.push({ palletNumber: idx, totalPallets, palletId, token, lines: pLines, totalCases: caseCount, totalUnits })
      }
      generatePickTickets({
        shipTo: { name: st.name, address1: st.addr },
        orderNumber: o?.order_number || undefined,
        poNumber: o?.po_number || undefined,
        scanBaseUrl: window.location.origin,
        pallets: ticketPallets,
      })
    } catch (e) {
      alert('Failed to save pallets: ' + ((e as Error).message || 'unknown error'))
    }
  }

  // Aggregate packing by SKU. Each pallet's manually-entered total weight is
  // allocated to its SKUs by case share, so every line shows a real weight even
  // when per-unit product weights aren't on file. Shared by the packing-list PDF
  // and the public shipping-docs snapshot.
  function buildPackListCases(): PackListCase[] {
    // Per-SKU line facts (UOM, ordered/shipped qty, and the actual per-case boxes)
    // come straight from the plan — this is what the customer ordered vs. what we
    // boxed, independent of how the cases are laid out on pallets.
    const meta: Record<string, {
      uom: string; ordered: number; shipped: number; description: string
      boxes: { units: number; dims: string; weight: number }[]
    }> = {}
    plan.forEach(r => {
      const k = r.sku || r.description
      const m = meta[k] || { uom: r.uom || 'Case', ordered: 0, shipped: 0, description: r.description, boxes: [] }
      m.ordered += r.units || 0
      m.shipped += r.shippedUnits || 0
      // Box sizes only belong on a parcel shipment. A freight shipment ships on pallets, so any
      // box size left over from an earlier parcel shipment of this order must not print.
      r.boxes.forEach(b => m.boxes.push({ units: b.units || 0, dims: parcel ? boxDimStr(b) : '', weight: b.weightLb || 0 }))
      meta[k] = m
    })
    const bySku = new Map<string, PackListCase>()
    expanded.forEach(p => {
      const palletCases = p.lines.reduce((a, l) => a + l.cases, 0)
      p.lines.forEach(l => {
        const perCaseWt = l.caseWeightLb || 0
        const allocWt = perCaseWt > 0
          ? l.cases * perCaseWt
          : (palletCases > 0 ? (p.weightLb || 0) * (l.cases / palletCases) : 0)
        const cur: PackListCase = bySku.get(l.sku) || { sku: l.sku, description: l.description, caseCount: 0, unitsInCase: l.unitsPerCase, weight: 0 }
        cur.caseCount += l.cases
        cur.weight = (cur.weight || 0) + allocWt
        bySku.set(l.sku, cur)
      })
    })
    // Fallback: no pallet configuration yet — build the item list straight from the plan.
    if (bySku.size === 0) {
      plan.forEach(r => {
        if (!r.sku && !r.description) return
        const key = r.sku || r.description
        const cur: PackListCase = bySku.get(key) || { sku: r.sku || '', description: r.description, caseCount: 0, unitsInCase: r.unitsPerCase, weight: 0 }
        cur.caseCount += r.cases
        cur.weight = (cur.weight || 0) + (r.caseWeightLb || 0) * r.cases
        bySku.set(key, cur)
      })
    }
    // Attach UOM / ordered / shipped (never > ordered) / per-case boxes to each line.
    return [...bySku.entries()].map(([key, c]) => {
      const m = meta[key] || meta[c.sku]
      const boxes = m?.boxes || []
      const uniform = boxes.length && boxes.every(b => b.dims === boxes[0].dims && b.weight === boxes[0].weight)
      return {
        ...c,
        uom: m?.uom || 'Case',
        orderedUnits: m?.ordered ?? c.caseCount * (c.unitsInCase || 1),
        shippedUnits: m?.shipped ?? c.caseCount * (c.unitsInCase || 1),
        caseCount: boxes.length || c.caseCount,
        boxes,
        boxDims: uniform ? (boxes[0].dims || undefined) : undefined,
        boxWeight: uniform ? (boxes[0].weight || undefined) : undefined,
      }
    })
  }

  function packMeta() {
    return { poNumber: o?.po_number || '', orderNumber: o?.order_number || '', shipToName: st.name, shipToAddress: st.addr, shipFromName: SHIP_FROM_NAME, shipFromAddress: SHIP_FROM_ADDR, date: new Date().toLocaleDateString(), partialCaption: shipMode === 'partial' ? `PARTIAL SHIPMENT #${priorShipments + 1}` : '' }
  }
  function packListPallets() {
    // Distribute each SKU's REAL boxes (full cases + a final partial case) across the
    // pallets in order, so the pallet detail reflects the actual packed quantity and the
    // last partial case is never rounded up to a full case (e.g. 25 packs @ 8/case =
    // 3 full cases of 8 + 1 partial case of 1, not 4 full cases of 8).
    const bySku = new Map(plan.map(r => [r.sku, r]))
    const boxUnitsFor = (sku: string): number[] => {
      const r = bySku.get(sku)
      if (r?.boxes && r.boxes.length) return r.boxes.map(b => b.units || 0)
      if (r) return makeBoxes(r.shippedUnits || r.units || 0, r.unitsPerCase || 1, undefined).map(b => b.units)
      return []
    }
    const cursor: Record<string, number> = {}
    return expanded.map(p => ({
      number: p.number,
      dims: dimsStr(p.lengthIn, p.widthIn, p.heightIn) || undefined,
      weight: p.weightLb,
      lines: p.lines.map(l => {
        const arr = boxUnitsFor(l.sku)
        const start = cursor[l.sku] || 0
        const slice = arr.slice(start, start + l.cases)
        cursor[l.sku] = start + l.cases
        const units = slice.length ? slice.reduce((a, b) => a + b, 0) : l.cases * (l.unitsPerCase || 1)
        return { sku: l.sku, description: l.description, cases: l.cases, unitsPerCase: l.unitsPerCase || 1, units }
      }),
    }))
  }
  // Box-by-box contents for the packing list (parcel shipments packed with the box builder).
  function packListBoxes(): PackListBox[] {
    return expandedBoxes.map(b => ({
      number: b.number,
      dims: dimsStr(b.lengthIn, b.widthIn, b.heightIn) || undefined,
      weight: b.weightLb,
      lines: b.lines.map(l => ({ sku: l.sku, description: l.description, units: l.units })),
    }))
  }

  // Save a public snapshot (packing-slip + BOL inputs) under a per-order token so
  // the pallet-label QR can open just those two documents — no ERP access, no
  // order internals beyond what's already printed on the shipping paperwork.
  async function ensureShipDocs(): Promise<string | null> {
    if (!activeItem) return null
    const snapshot = {
      savedAt: new Date().toISOString(),
      orderNumber: o?.order_number || '',
      customer: st.name,
      packing: { meta: packMeta(), cases: buildPackListCases(), totals },
      bol: bolForm ? formToData(bolForm) : null,
    }
    try {
      const { data: od } = await sb.from('sales_orders').select('docs_token').eq('id', activeItem.sales_order_id).single()
      const token: string = ((od as { docs_token?: string } | null)?.docs_token)
        || ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`)
      await sb.from('sales_orders').update({ docs_token: token, ship_docs: snapshot }).eq('id', activeItem.sales_order_id)
      return token
    } catch {
      return null
    }
  }

  async function genPackingList() {
    if (!activeItem) return
    const cases = buildPackListCases()
    const meta = packMeta()
    const plts = packListPallets()
    const boxes = parcel && boxConfigs.length > 0 ? packListBoxes() : undefined
    const listTotals = plts.length > 0 ? totals : {
      cases: cases.reduce((a, c) => a + (c.caseCount || 0), 0),
      pallets: 0,
      weight: boxes && boxes.length ? boxTotals.weight : Math.round(cases.reduce((a, c) => a + (c.weight || 0), 0)),
    }
    let logo: string | null = null
    try { logo = await loadImageDataUrl('/bG-logo-clean.png') } catch { /* logo optional */ }
    const doc = buildPackingList(meta, cases, listTotals, logo, plts, boxes)
    const fileName = `packing-list-${o?.order_number || 'order'}.pdf`
    doc.save(fileName)
    // Persist the generated packing list so it is SAVED with the shipment, not just downloaded.
    // coSlipUrl flows into the shipment's packing_slip_url when the shipment is created/closed out.
    try {
      const blob = doc.output('blob') as Blob
      const path = `shipping/${coShipId || activeItem.sales_order_id}/packing-list-${Date.now()}.pdf`
      const { error } = await sb.storage.from('erp-files').upload(path, blob, { upsert: true, contentType: 'application/pdf' })
      if (!error) {
        const { data } = sb.storage.from('erp-files').getPublicUrl(path)
        setCoSlipUrl(data.publicUrl)
        await sb.from('file_attachments').insert({ record_type: coShipId ? 'shipment' : 'sales_order', record_id: coShipId || activeItem.sales_order_id, file_name: fileName, file_size: (blob as any).size ?? null, file_type: 'application/pdf', storage_path: path, uploaded_by: userEmail })
        if (coShipId) await sb.from('shipments').update({ packing_slip_url: data.publicUrl }).eq('id', coShipId)
      }
    } catch { /* non-blocking */ }
    markDoc('packingList')
  }

  // ── Close out & move to shipments ─────────────────────────────────────────
  async function markDoc(key: string) {
    if (!activeItem) return
    const next = { ...shipPrep, [key]: true }
    setShipPrep(next)
    try { await sb.from('sales_orders').update({ ship_prep: next }).eq('id', activeItem.sales_order_id) } catch { /* */ }
  }
  const requiredDocs = parcel ? ['packingList', 'caseLabels'] : ['bol', 'packingList', 'palletLabels', 'caseLabels']
  const canMove = true // documents are optional — shipping no longer requires labels/BOL

  function startCloseout() { setCoShipId((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString()); setCoSlipUrl(''); setCoBolUrl(''); setCoPhotos([]); setCoSummary(''); setCoBusy(''); setCloseout(true) }

  async function uploadDoc(file: File, kind: 'slip' | 'bol') {
    setCoBusy(kind)
    try {
      const path = `shipping/${coShipId}/${kind}-${Date.now()}-${file.name}`
      const { error } = await sb.storage.from('erp-files').upload(path, file, { upsert: true })
      if (error) throw error
      const { data } = sb.storage.from('erp-files').getPublicUrl(path)
      await sb.from('file_attachments').insert({ record_type: 'shipment', record_id: coShipId, file_name: file.name, file_size: file.size, file_type: file.type, storage_path: path, uploaded_by: userEmail })
      if (kind === 'slip') setCoSlipUrl(data.publicUrl); else setCoBolUrl(data.publicUrl)
    } catch (e) { alert('Upload failed: ' + (e as Error).message) }
    setCoBusy('')
  }
  async function uploadPhoto(file: File, type: string) {
    setCoBusy('photo')
    try {
      const path = `shipping/${coShipId}/${type}-${Date.now()}.jpg`
      const { error } = await sb.storage.from('erp-images').upload(path, file, { upsert: true })
      if (error) throw error
      const { data } = sb.storage.from('erp-images').getPublicUrl(path)
      await sb.from('file_attachments').insert({ record_type: 'shipment', record_id: coShipId, file_name: `${type}.jpg`, file_size: file.size, file_type: file.type, storage_path: path, uploaded_by: userEmail })
      setCoPhotos(p => [...p, { url: data.publicUrl, type }])
    } catch (e) { alert('Upload failed: ' + (e as Error).message) }
    setCoBusy('')
  }
  async function genSummary() {
    setCoBusy('ai')
    try {
      const res = await fetch('/api/shipping/ship-summary', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber: o?.order_number, poNumber: o?.po_number, customer: st.name, carrier: o?.carrier, bolNumber: bolForm?.bolNumber, totalPallets: totals.pallets, totalCases: totals.cases, totalWeight: totals.weight, photoUrls: coPhotos.map(p => p.url), docNames: [coSlipUrl && 'Signed Packing List', coBolUrl && 'Signed BOL'].filter(Boolean) }),
      })
      const j = await res.json(); setCoSummary(j.summary || '')
    } catch { setCoSummary('') }
    setCoBusy('')
  }
  const needBolDoc = !parcel && !!shipPrep.bol
  const canConfirm = true // photos & signed docs are optional — attach if you want, but not required

  async function createShipment(extra: Record<string, unknown>) {
    if (!activeItem || !o) return
    const now = new Date()
    // What THIS shipment is worth — the units going out now at their line price, not the
    // whole order's total. The Daily Ship Report and billing both read it, and on a partial
    // the order total overstates every shipment.
    const shipmentValue = plan.reduce((sum, r) => sum + (Number(r.shippedUnits) || 0) * (Number(r.unitPrice) || 0), 0)
    // NOTE: shipped_at is a generated column (= ship_date) — do NOT insert it (Postgres rejects it).
    const { error: shipErr } = await sb.from('shipments').insert({
      id: coShipId || undefined, sales_order_id: activeItem.sales_order_id, order_id: activeItem.sales_order_id,
      customer_name: st.name, po_number: o.po_number || null,
      carrier: (shipCarrier || o.carrier) || null, tracking_number: (shipTracking || o.tracking_number) || null,
      ship_cost: shipCost ? parseFloat(shipCost) : null, broker_cost: shipBrokerCost ? parseFloat(shipBrokerCost) : null,
      ship_date: now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }), order_date: o.order_date || null,  // Pacific calendar date, not UTC — an evening-PT closeout must not roll to the next day
      total_value: shipmentValue, ship_to_address: st.addr || null,
// Billing runs below, once the shipment lines exist. Billing on the bare insert read the
// order lines instead and invoiced the wrong quantities on partial shipments.
app_billed: true,
      bol_number: bolForm?.bolNumber || null, packing_slip_url: coSlipUrl || null, pod_file_url: coBolUrl || null,
      month_group: now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
      ...extra,
    })
    if (shipErr) throw new Error(shipErr.message)
    const targetId = coShipId || (extra.id as string)
    if (targetId) {
      // What actually went in this shipment. Without these rows the Shipment Log can say a
      // shipment happened but not what was in it.
      const lineRows = plan
        .filter(r => (Number(r.shippedUnits) || 0) > 0)
        .map(r => ({ shipment_id: targetId, order_line_id: r.lineId, sku: r.sku || null, product_name: r.description || null, qty_shipped: Number(r.shippedUnits) || 0, lot_number: (r.lot || '').trim() || null }))
      if (lineRows.length) {
        const { error: slErr } = await sb.from('shipment_lines').insert(lineRows)
        if (slErr) console.error('shipment_lines insert error:', slErr.message)
}
// Invoice exactly what is in this shipment (its lines, priced from the order).
const { error: billErr } = await sb.rpc('create_bill_for_shipment', { p_shipment_id: targetId })
if (billErr) {
console.error('auto-bill error:', billErr.message)
// Hand billing back to the database trigger so the shipment is never left without a bill.
await sb.from('shipments').update({ app_billed: false, status: (extra.status as string) || 'Shipped' }).eq('id', targetId)
}
    }
    if (targetId) {
      // Consolidate the order's comments + attachments onto the shipment (handle both singular/plural record_type conventions)
      await sb.from('comments').update({ record_type: 'shipment', record_id: targetId }).in('record_type', ['sales_order', 'sales_orders']).eq('record_id', activeItem.sales_order_id)
      await sb.from('file_attachments').update({ record_type: 'shipment', record_id: targetId }).in('record_type', ['sales_order', 'sales_orders']).eq('record_id', activeItem.sales_order_id)
    }

    // Post outbound entries to the inventory ledger + deduct on-hand stock for a real
    // (Shipped) shipment. Best-effort: a ledger/stock hiccup must never block the shipment.
    const isShipped = extra.delivery_status === 'Shipped' || extra.status === 'Shipped'
    if (isShipped && targetId) {
      const negWarn: string[] = []
      for (const r of plan) {
        const qty = Number(r.shippedUnits || 0)
        if (!r.sku || qty <= 0) continue
        try {
          let pid = r.productId
          let prod: any = null
          if (pid) {
            const { data } = await sb.from('products').select('id, on_hand_qty, unit_of_measure, packs_per_case, case_qty, pieces_per_pack').eq('id', pid).maybeSingle()
            prod = data
          } else {
            const { data: pf } = await sb.from('products').select('id, on_hand_qty, unit_of_measure, packs_per_case, case_qty, pieces_per_pack').ilike('sku', r.sku).limit(1)
            prod = (pf?.[0] as any) ?? null
            pid = prod?.id ?? null
          }
          // A line shipped as "1 CASE" must take a whole case of packs off the shelf, not one
          // pack. Without this conversion on-hand drifts upward on every case shipment.
          const isCaseUom = (u?: string | null) => ['case','cases','cs'].includes(String(u ?? '').trim().toLowerCase())
          // How many stock units are in one case depends on the unit stock is kept in:
          // stock in packs -> packs per case; stock in pieces/each -> pieces per case
          // (case_qty, or packs per case x pieces per pack). Cups are stocked in pieces with
          // 20 packs of 25 = 500 per case, so a case must take 500 off, not 20.
          const isPackUom = (u?: string | null) => ['pack','packs','pk','pks','pkg','sleeve','sleeves'].includes(String(u ?? '').trim().toLowerCase())
          const ppc = Number(prod?.packs_per_case || 0), cq = Number(prod?.case_qty || 0), ppp = Number(prod?.pieces_per_pack || 0)
          const perCase = (isPackUom(prod?.unit_of_measure) ? (ppc || (cq && ppp ? cq / ppp : 0)) : (cq || (ppc && ppp ? ppc * ppp : 0) || ppc)) || 1
          const needsConv = isCaseUom(r.uom) && !isCaseUom(prod?.unit_of_measure)
          const stockQty = needsConv ? qty * perCase : qty
          const stockUom = needsConv ? (prod?.unit_of_measure ?? null) : (r.uom || null)
          const { data: pm, error: pmErr } = await sb.rpc('inventory_post_movement', {
p_product_id: pid, p_sku: r.sku, p_movement_type: 'ship', p_qty: -stockQty, p_uom: stockUom,
p_ref_table: 'shipments', p_ref_id: targetId,
p_override_id: overrideIds.current[r.sku] || null,
p_note: `Shipped on ${o.order_number || 'order'}${o.po_number ? ' / PO ' + o.po_number : ''} → ${st.name || 'customer'}`,
p_created_by: userEmail || null,
})
if (pmErr) { try { alert(`${r.sku} was not taken off inventory: ${pmErr.message}`) } catch { /* */ } }
else { const nu = Number((pm as any)?.on_hand); if (pid && nu < 0 && !isWalmartSku(r.sku)) negWarn.push(`${r.sku} (now ${nu})`) }
        } catch { /* ledger posting is best-effort */ }
      }
      if (negWarn.length) { try { alert('\u26a0 Heads up \u2014 these items went negative on-hand after this shipment: ' + negWarn.join(', ') + '. That usually means produced finished goods were never booked into inventory. Book them in Production \u2192 Work Orders \u2192 \u201cClose & Book FG\u201d.') } catch { /* */ } }
    }
  }
  async function confirmMove(keepOpen = false, closeShort = false, shortReason = '') {
    if (!canConfirm || !activeItem) return
    setCoBusy(keepOpen ? 'partial' : 'move')
    try {
      // How much of each SKU is shipping in THIS shipment.
      const shipNow: Record<string, number> = {}
      for (const r of plan) shipNow[r.sku] = (shipNow[r.sku] || 0) + (Number(r.shippedUnits) || 0)
      // Stock guard — before anything is written. The database refuses a ship movement that
      // would go negative; catching it here lets the operator fix the cause (unposted production).
      {
        const skus = Object.keys(shipNow).filter(k => k && shipNow[k] > 0 && !isWalmartSku(k) && !isServiceLine(k, plan.find(r => r.sku === k)?.description) && !overrideIds.current[k])
        if (skus.length) {
          const { data: stock } = await sb.from('products').select('id, sku, product_name, on_hand_qty, production_line').in('sku', skus)
          const short = skus.map(sku => {
            const p = ((stock as any[]) || []).find(x => String(x.sku).toUpperCase() === sku.toUpperCase())
            const onHand = Number(p?.on_hand_qty ?? 0); const need = shipNow[sku]
            const row = plan.find(r => r.sku === sku)
            return p && p.production_line !== 'straw' && onHand < need ? { sku, productId: String(p.id), description: p.product_name || row?.description || '', need, onHand, qty: String(need - onHand), lot: `${sku}-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`, source: '' as const } : null
          }).filter(Boolean) as NonNullable<typeof stockBlock>
          if (short.length) { pendingMove.current = { keepOpen, closeShort, shortReason }; setStockBlock(short); setCoBusy(''); return }
        }
        // Straw ships only what the Straw Production board has logged and released.
        const { data: strawShort, error: strawErr } = await sb.rpc('straw_ship_shortfall', { p_sales_order_id: activeItem.sales_order_id, p_ship: shipNow })
        const ss = (strawShort as { sku: string; need: number; free: number }[] | null) || []
        if (!strawErr && ss.length) {
          alert('This shipment cannot go yet. Straw is not in inventory:\n\n' + ss.map(s => `${s.sku}: shipping ${s.need} case(s), only ${s.free} produced and free`).join('\n')
            + '\n\nLog the run on Production \u2192 Straw Production, then release (claim) it to this order. Robert is notified when it is pulled.')
          setCoBusy(''); return
        }
      }
      // Rows added by hand on the packing screen are not tied to an order line, so they were
// taken off inventory but never billed or counted as shipped. Tie each one to the order
// line with the same SKU; anything that is not on the order has to be confirmed on purpose.
{
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { data: ordLines } = await sb.from('sales_order_lines').select('id, sku, unit_price').eq('sales_order_id', activeItem.sales_order_id)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const bySku = new Map(((ordLines as any[]) || []).map(l => [String(l.sku || '').trim().toUpperCase(), l]))
for (const r of plan) {
if (r.lineId || !r.sku) continue
const l = bySku.get(String(r.sku).trim().toUpperCase())
if (l) { r.lineId = l.id; if (!r.unitPrice) r.unitPrice = Number(l.unit_price) || 0 }
}
const noLot = plan.filter(r => (Number(r.shippedUnits) || 0) > 0 && r.sku && !(r.lot || '').trim())
if (noLot.length && !confirm(`No lot # entered for:\n\n${noLot.map(r => r.sku).join('\n')}\n\nEvery shipment line should carry the lot # from its case labels so a recall can trace who received it.\n\nPress Cancel to go back and enter the lot #, or OK to ship without it.`)) { setCoBusy(''); return }
const offOrder = plan.filter(r => !r.lineId && (Number(r.shippedUnits) || 0) > 0)
if (offOrder.length && bySku.size > 0) {
const list = offOrder.map(r => `${r.sku || '(no SKU)'}: ${r.shippedUnits}`).join('\n')
if (!confirm(`These items are not on order ${o?.order_number || ''}:\n\n${list}\n\nThey will come off inventory but will NOT be billed.\n\nTo bill them, press Cancel, add them to the order in the Order Pipeline with a price, then ship.\n\nShip them without billing?`)) { setCoBusy(''); return }
}
}
// Roll the shipped qty into each order line's completed_qty and decide full vs partial.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: curLines } = await sb.from('sales_order_lines').select('id, sku, quantity, qty, completed_qty, quantity_shipped, unit_price, stock_item, stock_qty').eq('sales_order_id', activeItem.sales_order_id)
      // Value of THIS shipment only. createShipment otherwise stamps the whole
      // order's value on every shipment, so a partial reported the full order amount.
      let shippedValue = 0
      let fully = true
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const l of ((curLines as any[]) || [])) {
        const sq = Number(l.stock_qty) || (l.stock_item ? (Number(l.quantity ?? l.qty) || 0) : 0)
        const ordered = Math.max(0, (Number(l.quantity ?? l.qty) || 0) - sq)
        if (ordered <= 0) continue   // fully moved to inventory stock — not part of the must-ship balance
        // quantity_shipped is the shipped balance every other screen reads;
        // completed_qty is production progress. They are not the same field.
        const prior = Number(l.quantity_shipped ?? l.completed_qty) || 0
        const add = shipNow[l.sku] || 0
        const newDone = ordered > 0 ? Math.min(prior + add, ordered) : prior + add
        if (ordered > 0 && newDone < ordered) fully = false
        const shortfall = closeShort ? Math.max(0, ordered - newDone) : 0
        if (add > 0 || shortfall > 0) {
          shippedValue += add * (Number(l.unit_price) || 0)
          await sb.from('sales_order_lines').update({
            quantity_shipped: newDone,
            completed_qty: newDone,
            ...(closeShort ? {
              short_qty: shortfall || null,
              short_reason: shortfall > 0 ? (shortReason || 'Closed short') : null,
              short_closed_at: shortfall > 0 ? new Date().toISOString() : null,
              short_closed_by: shortfall > 0 ? (userEmail || null) : null,
            } : {}),
          }).eq('id', l.id)
        }
      }
      // keepOpen = operator chose 'save partial, keep order open': always leave it on the
      // Shipping Queue as 'Partially Shipped' so the remaining balance can still be shipped.
      const newStatus = keepOpen ? 'Partially Shipped' : ((fully || closeShort) ? 'Shipped' : 'Partially Shipped')
      // Shipment record carries the same status so the auto-bill trigger only bills the
      // completing (full) shipment — partials are recorded + inventory-deducted but not billed.
      await createShipment({ id: coShipId, delivery_status: 'Shipped', status: newStatus, ai_summary: coSummary || null, total_value: shippedValue > 0 ? shippedValue : undefined })
      await sb.from('sales_orders').update({ status: newStatus, carrier: (shipCarrier || o?.carrier) || null, tracking_number: (shipTracking || o?.tracking_number) || null }).eq('id', activeItem.sales_order_id)
      // This shipment is done. Clear its saved packing so the next partial shipment of the
      // order starts clean: no boxes, sizes or pallets carried over from this one.
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
      packLoadedRef.current = false
      try { await sb.from('sales_orders').update({ pack_draft: null }).eq('id', activeItem.sales_order_id) } catch { /* */ }
    } catch (e) { alert('Move failed: ' + (e as Error).message); setCoBusy(''); return }
    overrideIds.current = {}
    setOpenId(null); resetPackState(); load()
  }
  async function doOverride() {
    if (!activeItem) return
    const pw = window.prompt('Enter the Shipped Override password:')
    if (pw == null || !pw) return
    const { data: ok } = await sb.rpc('verify_ship_override', { pw })
    if (!ok) { alert('Incorrect password.'); return }
    setBusy('override')
    try {
      const id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString()
      await createShipment({ id, delivery_status: 'Shipped', status: 'Shipped', ai_summary: 'Manually marked shipped via override — closeout documents not attached.' })
      await sb.from('sales_orders').update({ status: 'Shipped', carrier: (shipCarrier || o?.carrier) || null, tracking_number: (shipTracking || o?.tracking_number) || null }).eq('id', activeItem.sales_order_id)
    } catch (e) { alert('Override failed: ' + (e as Error).message); setBusy(''); return }
    setBusy(''); setOpenId(null); resetPackState(); load()
  }
  async function doCancel() {
    if (!activeItem) return
    const reason = window.prompt('Reason for cancellation (required):')
    if (reason == null) return
    if (!reason.trim()) { alert('A cancellation reason is required.'); return }
    setBusy('cancel')
    try {
      const id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString()
      await createShipment({ id, delivery_status: 'Cancelled', status: 'Cancelled', cancel_reason: reason.trim(), month_group: 'Cancelled' })
      await sb.from('sales_orders').update({ status: 'Cancelled' }).eq('id', activeItem.sales_order_id)
    } catch (e) { alert('Cancel failed: ' + (e as Error).message); setBusy(''); return }
    setBusy(''); setOpenId(null); resetPackState(); load()
  }

  async function mergeMaster() {
    const chosen = bols.filter(b => sel[b.id])
    if (chosen.length < 2) { alert('Select at least two BOLs to merge.'); return }
    setBusy('master')
    const lines: BolLine[] = chosen.map(b => ({ handlingQty: b.pallet_qty || 0, handlingType: 'Pallet', packageQty: b.case_qty || 0, packageType: 'Case', weight: b.weight || 0, commodityDescription: `${b.commodity_description || 'Disposable Cutlery'} — PO# ${b.po_number || ''}` }))
    const totalPallets = chosen.reduce((a, b) => a + (b.pallet_qty || 0), 0)
    const totalCases = chosen.reduce((a, b) => a + (b.case_qty || 0), 0)
    const totalWeight = +(chosen.reduce((a, b) => a + (b.weight || 0), 0)).toFixed(2)
    const declared = +(chosen.reduce((a, b) => a + (b.declared_value || 0), 0)).toFixed(2)
    const masterNumber = masterForm.loadNumber.trim() ? `Master-${masterForm.loadNumber.trim()}` : `Master-${Date.now().toString().slice(-8)}`
    // Carry the carrier, SCAC and ship-to through from the BOLs being merged. These
    // used to be hardcoded blank, so a Master BOL printed with no carrier and no SCAC
    // however carefully they had been entered on the individual BOLs.
    const distinct = (vals: (string | null | undefined)[]) =>
      [...new Set(vals.map(v => String(v ?? '').trim()).filter(Boolean))]
    const one = (vals: (string | null | undefined)[], mixed = '') => {
      const u = distinct(vals)
      return u.length === 1 ? u[0] : (u.length ? mixed : '')
    }
    const carrierName = one(chosen.map(b => b.carrier_name), 'Multiple carriers - see attached BOLs')
    const scac = one(chosen.map(b => b.scac))
    const shipToName = one(chosen.map(b => b.ship_to_name), 'Consolidation') || 'Consolidation'
    const shipToAddress = masterForm.shipToAddress.trim() || one(chosen.map(b => b.ship_to_address))
    const si: string[] = []
    if (masterForm.puNumber.trim()) si.push(`PU# ${masterForm.puNumber.trim()}`)
    if (masterForm.loadNumber.trim()) si.push(`Load# ${masterForm.loadNumber.trim()}`)
    if (masterForm.puDate.trim() || masterForm.puTime.trim()) si.push(`PU Date: ${masterForm.puDate.trim() || '—'}${masterForm.puTime.trim() ? '   PU Time: ' + masterForm.puTime.trim() : ''}`)
    si.push(`Total Quantity: ${totalCases} cases · ${totalPallets} pallets · ${Math.round(totalWeight)} lb`)
    if (masterForm.notes.trim()) si.push(masterForm.notes.trim())
    si.push(`Covers ${chosen.length} BOLs: ${chosen.map(b => b.bol_number).join(', ')}`)
    const data: BolData = {
      isMaster: true, bolNumber: masterNumber, date: new Date().toLocaleDateString(), shipFromName: SHIP_FROM_NAME, shipFromAddress: SHIP_FROM_ADDR,
      shipToName, shipToAddress, locationCode: masterForm.locationCode.trim() || undefined, carrierName, scac,
      freightTerms: masterForm.freightTerms || 'Collect',
      specialInstructions: si,
      totalPallets, totalCases, totalWeight, declaredValue: declared,
    }
    const logo = await loadImageDataUrl('/bG-logo-clean.png')
    buildMasterBOL(data, lines, logo).save(`${masterNumber}.pdf`)
    const { data: mb } = await sb.from('master_bols').insert({
      master_bol_number: masterNumber, carrier_name: data.carrierName, scac: data.scac, ship_to_name: data.shipToName,
      total_pallets: totalPallets, total_cases: totalCases, total_weight: totalWeight, declared_value: declared, status: 'Draft',
    }).select().single()
    if (mb) await sb.from('master_bol_bols').insert(chosen.map(b => ({ master_bol_id: mb.id, bol_id: b.id })))
    setBusy(''); setSel({}); setShowMasterForm(false); loadBols()
  }

  const btn = 'text-xs font-semibold px-3 py-2 rounded-lg border transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
  const num = 'w-16 border rounded px-1 py-0.5 text-right text-xs'
  const inp = 'w-full border rounded px-2 py-1 text-xs'

  const visible = items.filter(it => {
    if (statusFilter !== 'All' && it.status !== statusFilter) return false
    if (!query.trim()) return true
    const q = query.toLowerCase()
    const io = it.sales_orders
    return [io?.order_number, io?.po_number, io?.customers?.company_name].some(v => (v || '').toString().toLowerCase().includes(q))
  })
  const wVisible = wItems.filter(it => {
    if (statusFilter !== 'All' && it.status !== statusFilter) return false
    if (!query.trim()) return true
    const q = query.toLowerCase()
    const w = it.w
    return [w?.name, w?.po_number, w?.ship_to].some(v => (v || '').toString().toLowerCase().includes(q))
  })

  const photoSlots: { type: string; label: string; req: boolean }[] = parcel
    ? [{ type: 'package', label: 'Sealed package', req: true }, { type: 'shipping_label', label: 'Shipping label', req: true }, { type: 'other', label: 'Other', req: false }]
    : [{ type: 'packed_pallet', label: 'Packed pallet(s)', req: true }, { type: 'shipping_label', label: 'Pallet / shipping label', req: true }, { type: 'sealed_cases', label: 'Sealed cases', req: true }, { type: 'bol_document', label: 'BOL on shipment', req: true }, { type: 'truck_loaded', label: 'Loaded on truck', req: false }]

  return (
    <div className="p-6 max-w-6xl mx-auto">
      {stockBlock && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: 'rgba(26,32,53,0.55)' }}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl border border-[#E4E6EE] overflow-hidden">
            <div className="px-6 py-4 text-white" style={{ background: '#0F7A4E' }}>
              <p className="text-white/80 text-[11px] uppercase tracking-wide">Production entry · shipment on hold</p>
              <h2 className="font-bold text-lg leading-tight">Record production before this can ship</h2>
              <p className="text-xs text-white/85 mt-1">On-hand is short because the ERP never saw this product get made. Recording it here is a <b>production entry</b> in your name: it adds the finished goods, posts a lot, and <b>deducts the raw materials and packaging listed below</b>. Only do this if the goods were really made and are on the dock.</p>
            </div>
            <div className="p-5 space-y-3 max-h-[70vh] overflow-y-auto">
              {stockBlock.map((l, i) => {
                const pv = stockPreview[l.sku]
                const stale = !pv || pv.qty !== Number(l.qty)
                return (
                <div key={l.sku} className="rounded-xl border border-[#E4E6EE] p-3">
                  <div className="flex items-baseline justify-between gap-3"><p className="font-semibold text-[#1A1D2E]">{l.sku} <span className="text-gray-400 font-normal text-xs">{l.description}</span></p><p className="text-xs text-gray-500">shipping <b>{l.need}</b> · on hand <b className={l.onHand < 0 ? 'text-red-600' : ''}>{l.onHand}</b></p></div>
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    <label className="block"><span className="text-[11px] text-gray-500">Quantity produced (not yet posted)</span><input type="number" min={0} step="any" value={l.qty} onChange={e => setStockBlock(b => b!.map((x, k) => k === i ? { ...x, qty: e.target.value } : x))} className="w-full border border-[#E4E6EE] rounded-lg px-2.5 py-1.5 text-sm" /></label>
                    <label className="block"><span className="text-[11px] text-gray-500">Lot / batch #</span><input value={l.lot} onChange={e => setStockBlock(b => b!.map((x, k) => k === i ? { ...x, lot: e.target.value } : x))} className="w-full border border-[#E4E6EE] rounded-lg px-2.5 py-1.5 text-sm font-mono" /></label>
                  </div>
                  <p className="text-[11px] text-gray-400 mt-1">Needs at least {Math.max(0, l.need - l.onHand)} to cover this shipment.</p>
                  <p className="text-[11px] font-semibold text-[#1A1D2E] mt-2">Where is this coming from?</p>
                  <div className="grid grid-cols-2 gap-2 mt-1">
                    {([
                      ['line', 'Taken from the production line', 'The run is still going or its sheet isn’t posted yet. Robert’s daily sheet will subtract this so it isn’t counted twice.'],
                      ['stock', 'Finished stock never posted', 'Already made and sitting on the floor, not part of a run that is on today’s sheet.'],
                    ] as const).map(([v, t, d]) => (
                      <button key={v} type="button" onClick={() => setStockBlock(b => b!.map((x, k) => k === i ? { ...x, source: v } : x))}
                        className={`text-left rounded-lg border px-2.5 py-2 transition-colors ${l.source === v ? 'border-[#0F7A4E] bg-emerald-50 ring-1 ring-[#0F7A4E]' : 'border-[#E4E6EE] hover:bg-gray-50'}`}>
                        <span className="block text-xs font-semibold text-[#1A1D2E]">{l.source === v ? '● ' : '○ '}{t}</span>
                        <span className="block text-[10px] text-gray-500 mt-0.5 leading-snug">{d}</span>
                      </button>
                    ))}
                  </div>
                  {pv?.status && pv.status !== 'ok' && (
                    <p className={`text-[11px] mt-2 rounded px-2 py-1 font-medium ${pv.status === 'no_material' ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
                      {pv.status === 'none' ? 'No BOM · ' : pv.status === 'no_weight' ? 'No item weight · ' : 'No resin rows · '}{BOM_STATUS_TEXT[pv.status]}
                    </p>
                  )}
                  <div className="mt-2 rounded-lg bg-[#F7F8FB] border border-[#E4E6EE] px-2.5 py-2">
                    <p className="text-[11px] font-semibold text-gray-600 mb-1">This entry will deduct{stale ? ' (updating…)' : ''}:</p>
                    {pv?.error ? <p className="text-[11px] text-red-600">Could not load the BOM: {pv.error}</p>
                      : !pv?.lines ? <p className="text-[11px] text-gray-400">Loading…</p>
                      : pv.lines.length === 0 ? <p className="text-[11px] text-gray-500">Nothing: there is no BOM for {l.sku}.</p>
                      : (
                        <table className="w-full text-[11px]">
                          <tbody>
                            {pv.lines.map(b => (
                              <tr key={b.component_sku} className="align-top">
                                <td className="pr-2 font-mono text-emerald-700 whitespace-nowrap">{b.component_sku}</td>
                                <td className="pr-2 text-right font-semibold whitespace-nowrap">{fmtQty(b.qty)} {b.component_uom || ''}</td>
                                <td className="text-gray-400">{b.warning ? <span className="text-red-600">{b.warning}</span> : b.basis}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                  </div>
                </div>
              )})}
              <div className="flex gap-2 pt-1">
                <button disabled={stockBusy || stockBlock.some(l => Number(l.qty) > 0 && !l.source) || stockBlock.some(l => { const pv = stockPreview[l.sku]; return !pv || pv.qty !== Number(l.qty) })} title={stockBlock.some(l => Number(l.qty) > 0 && !l.source) ? 'Pick where each item is coming from' : undefined} onClick={async () => {
                  setStockBusy(true)
                  const done: { sku: string; qty: number; consumed: any[] }[] = []
                  try {
                    for (const l of stockBlock) {
                      const q = Number(l.qty); if (!(q > 0)) continue
                      const linePull = l.source === 'line'
                      const { data, error } = await rpcWithSizeCheck(sb, 'inventory_record_production', { p_product_id: l.productId, p_qty: q, p_lot: l.lot.trim() || null, p_note: `Production entry at shipping for order ${o?.order_number || ''}`, p_line_pull: linePull }, l.productId, q)
                      if (error) throw new Error(error.message)
                      done.push({ sku: l.sku, qty: q, consumed: ((data as any)?.consumed as any[]) || [] })
                    }
                    setStockBlock(null)
                    setStockDone(done)
                  } catch (e) {
                    alert('Could not record production: ' + (e as Error).message
                      + (done.length ? '\n\nAlready recorded: ' + done.map(d => d.qty + ' x ' + d.sku).join(', ') : ''))
                  }
                  finally { setStockBusy(false) }
                }} className="flex-1 text-white font-semibold py-2.5 rounded-lg disabled:opacity-50" style={{ background: '#0F7A4E' }}>{stockBusy ? 'Posting…' : 'Record production & deduct materials'}</button>
                <button disabled={stockBusy} onClick={() => { setStockBlock(null); pendingMove.current = null }} className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-800 font-medium py-2.5 rounded-lg">Cancel, don&apos;t ship</button>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                <p className="text-xs font-semibold text-amber-800">Manager override: ship anyway</p>
                <p className="text-[11px] text-amber-700 mt-0.5">Use only when the goods are really on the dock but the ERP is behind (e.g. a count is pending). Needs the Shipped Override password and a reason. Nothing is added to inventory, so the item stays negative and is flagged for a count; Rudy and Robert are notified.</p>
                <button disabled={stockBusy} onClick={async () => {
                  const reason = window.prompt('Reason for shipping without stock in the ERP (required):')
                  if (reason == null) return
                  if (reason.trim().length < 5) { alert('Please enter a reason (at least a few words).'); return }
                  const pw = window.prompt('Enter the Shipped Override password:')
                  if (!pw) return
                  setStockBusy(true)
                  try {
                    const { data, error } = await sb.rpc('grant_stock_override', {
                      pw, p_sales_order_id: activeItem?.sales_order_id || null, p_order_number: o?.order_number || null, p_reason: reason.trim(),
                      p_lines: stockBlock.map(l => ({ sku: l.sku, product_id: l.productId, need: l.need, on_hand: l.onHand })),
                    })
                    if (error) throw new Error(error.message)
                    overrideIds.current = { ...overrideIds.current, ...((data as Record<string, string>) || {}) }
                    const pm = pendingMove.current; setStockBlock(null); pendingMove.current = null
                    if (pm) await confirmMove(pm.keepOpen, pm.closeShort, pm.shortReason)
                  } catch (e) { alert('Override not approved: ' + (e as Error).message) }
                  finally { setStockBusy(false) }
                }} className="mt-2 w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-2 rounded-lg disabled:opacity-50">Approve override &amp; ship</button>
              </div>
              <p className="text-[11px] text-gray-400">If the goods really aren&apos;t here, cancel and fix the order quantity instead.</p>
            </div>
          </div>
        </div>
      )}
      {stockDone && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: 'rgba(26,32,53,0.55)' }}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl border border-[#E4E6EE] overflow-hidden">
            <div className="px-6 py-4 text-white" style={{ background: '#0F7A4E' }}>
              <p className="text-white/80 text-[11px] uppercase tracking-wide">Production entry posted</p>
              <h2 className="font-bold text-lg leading-tight">What came off inventory</h2>
            </div>
            <div className="p-5 space-y-3 max-h-[70vh] overflow-y-auto">
              {stockDone.map(d => (
                <div key={d.sku} className="rounded-xl border border-[#E4E6EE] p-3">
                  <p className="font-semibold text-[#1A1D2E] text-sm">+{fmtQty(d.qty)} {d.sku} added to finished goods</p>
                  {d.consumed.length === 0 ? <p className="text-[11px] text-red-600 mt-1">No materials were deducted (no BOM on file).</p> : (
                    <table className="w-full text-[11px] mt-1">
                      <tbody>
                        {d.consumed.map((c: any) => (
                          <tr key={c.sku}>
                            <td className="pr-2 font-mono text-emerald-700">{c.sku}</td>
                            <td className="pr-2 text-right font-semibold">{c.deducted ? '−' + fmtQty(Number(c.qty)) : '0'} {c.uom || ''}</td>
                            <td className="text-gray-400">{c.warning ? <span className="text-red-600">{c.warning}</span> : c.name}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ))}
              <div className="flex gap-2 pt-1">
                <button onClick={async () => {
                  const pm = pendingMove.current; setStockDone(null); pendingMove.current = null
                  if (pm) await confirmMove(pm.keepOpen, pm.closeShort, pm.shortReason)
                }} className="flex-1 text-white font-semibold py-2.5 rounded-lg" style={{ background: '#0F7A4E' }}>Continue the shipment</button>
                <button onClick={() => { setStockDone(null); pendingMove.current = null }} className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-800 font-medium py-2.5 rounded-lg">Close, ship later</button>
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between mb-1">
        <div>
          <span className="mon-tag">📦 Shipping</span>
          <h1 className="text-2xl font-bold mt-1.5">Shipping Queue</h1>
        </div>
        <button onClick={() => setShowMaster(s => !s)} className={`${btn} bg-indigo-600 text-white border-indigo-600`}>{showMaster ? 'Hide' : 'Merge BOLs → Master BOL'}</button>
      </div>
      <p className="text-xs text-gray-400 mb-2">Live from the Sales Order board — showing orders in <b className="text-[#00863F]">Ready to Ship</b>, <b className="text-[#00863F]">Prepped &amp; Ready for Dispatch</b>, <b className="text-[#00863F]">Ready at Will Call</b>, <b className="text-[#00863F]">Partially Shipped</b>, or <b className="text-[#00863F]">In Production</b> (coming up).</p>
      <div className="mb-4 rounded-lg bg-[#10B981]/10 border border-[#10B981]/25 text-[12px] text-[#0f7a5a] px-3 py-2">🔗 Inventory-linked (Ultron). Line items and SKUs pull live from the Inventory board. Statuses are unified with the Sales Order board, and comments sync both ways between this queue and the Sales Order board. Walmart orders ship straight from the Walmart tab on the Order Pipeline, so they never appear here.</div>

      {/* Search + filter */}
      <div className="flex flex-wrap items-center gap-2 mb-5">
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search order #, PO #, or customer…" className="flex-1 min-w-[220px] border rounded-lg px-3 py-2 text-sm" />
        <span className="text-xs text-gray-400">{visible.length + wVisible.length} of {items.length + wItems.length}</span>
      </div>

      {showMaster && (
        <div className="mb-6 rounded-xl border border-gray-200 bg-white p-4">
          <p className="text-sm font-semibold mb-0.5">Generated BOLs — select to merge</p>
          <p className="text-[11px] text-gray-400 mb-2">Pick a <b>Load ID</b> to pull every BOL on that load automatically, or tick BOLs individually below. Merge needs at least two.</p>
          {loadOptions.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-2">
              <span className="text-xs font-semibold text-indigo-700">Load ID</span>
              <select value={selectedLoad} onChange={e => selectByLoad(e.target.value)} className={inp + ' font-normal max-w-xs'}>
                <option value="">Select a Load ID to auto-pull its BOLs</option>
                {loadOptions.map(o => <option key={o.load} value={o.load}>{o.load} ({o.count} BOL{o.count === 1 ? '' : 's'})</option>)}
              </select>
              {selectedLoad && <button onClick={() => selectByLoad('')} className="text-[11px] text-indigo-600 underline">clear</button>}
              <span className="ml-auto text-[11px] text-gray-500">{bols.filter(b => sel[b.id]).length} selected</span>
            </div>
          )}
          {bols.length === 0 ? <p className="text-xs text-gray-400">No BOLs waiting to be merged. Generate one from a Walmart PO or from the BOL step below.</p> : (
            <div className="space-y-1">
              {bols.map(b => (
                <label key={b.id} className="flex items-center gap-3 text-xs py-1.5 border-b border-gray-100">
                  <input type="checkbox" checked={!!sel[b.id]} onChange={e => setSel(s => ({ ...s, [b.id]: e.target.checked }))} />
                  <span className="font-mono font-semibold w-40 truncate">{b.bol_number}</span>
                  <span className="flex-1 text-gray-500 truncate">PO {b.po_number || '—'} · {b.ship_to_name}{b.carrier_name ? ' · ' + b.carrier_name : ''}</span>
                  <span className="text-gray-500 whitespace-nowrap">{b.pallet_qty} PLT · {b.case_qty} CS · {b.weight} lb</span>
                </label>
              ))}
              <button onClick={openMasterForm} disabled={busy === 'master'} className={`${btn} bg-emerald-600 text-white border-emerald-600 mt-3`}>Generate Master BOL</button>
            </div>
          )}
        </div>
      )}

      {showMasterForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onClick={() => setShowMasterForm(false)}>
          <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl p-5" onClick={e => e.stopPropagation()}>
            <p className="text-base font-bold mb-1">Master BOL details</p>
            <p className="text-[11px] text-gray-400 mb-4">Complete these before generating. Freight terms default to Collect.</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="col-span-2 text-xs font-semibold text-gray-600">Ship To Address
                <textarea value={masterForm.shipToAddress} onChange={e => setMasterForm(f => ({ ...f, shipToAddress: e.target.value }))} rows={2} className={inp + ' mt-1 font-normal'} placeholder="3485 Wineville Rd, Jurupa Valley CA 91752" />
              </label>
              <label className="text-xs font-semibold text-gray-600">Location Code
                <input value={masterForm.locationCode} onChange={e => setMasterForm(f => ({ ...f, locationCode: e.target.value }))} className={inp + ' mt-1 font-normal'} placeholder="6909" />
              </label>
              <label className="text-xs font-semibold text-gray-600">Freight Charge Terms
                <select value={masterForm.freightTerms} onChange={e => setMasterForm(f => ({ ...f, freightTerms: e.target.value }))} className={inp + ' mt-1 font-normal'}>
                  <option>Collect</option><option>Prepaid</option><option>Third Party</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-gray-600">PU#
                <input value={masterForm.puNumber} onChange={e => setMasterForm(f => ({ ...f, puNumber: e.target.value }))} className={inp + ' mt-1 font-normal'} />
              </label>
              <label className="text-xs font-semibold text-gray-600">Load#
                <input value={masterForm.loadNumber} onChange={e => setMasterForm(f => ({ ...f, loadNumber: e.target.value }))} className={inp + ' mt-1 font-normal'} placeholder="93927564" />
              </label>
              <label className="text-xs font-semibold text-gray-600">PU Date
                <input value={masterForm.puDate} onChange={e => setMasterForm(f => ({ ...f, puDate: e.target.value }))} className={inp + ' mt-1 font-normal'} placeholder="9/17/26" />
              </label>
              <label className="text-xs font-semibold text-gray-600">PU Time
                <input value={masterForm.puTime} onChange={e => setMasterForm(f => ({ ...f, puTime: e.target.value }))} className={inp + ' mt-1 font-normal'} placeholder="11:00" />
              </label>
              <label className="col-span-2 text-xs font-semibold text-gray-600">Additional Special Instructions (optional)
                <input value={masterForm.notes} onChange={e => setMasterForm(f => ({ ...f, notes: e.target.value }))} className={inp + ' mt-1 font-normal'} />
              </label>
            </div>
            <p className="text-[11px] text-gray-400 mt-2">The BOL number will be <b>Master-{masterForm.loadNumber.trim() || '########'}</b>. Total Quantity is added automatically.</p>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowMasterForm(false)} className={`${btn} bg-white text-gray-600 border-gray-300`}>Cancel</button>
              <button onClick={mergeMaster} disabled={busy === 'master'} className={`${btn} bg-emerald-600 text-white border-emerald-600`}>{busy === 'master' ? 'Generating…' : 'Generate Master BOL'}</button>
            </div>
          </div>
        </div>
      )}

      {loading ? <p className="text-gray-400">Loading…</p> : (visible.length + wVisible.length) === 0 ? <p className="text-gray-400">No matching orders.</p> : (
        <div className="space-y-3">
          {SHIPPABLE.map(g => {
            const gSales = visible.filter(it => it.status === g)
            const gW = wVisible.filter(it => it.status === g)
            if (gSales.length + gW.length === 0) return null
            const gc = statusColor(g); const isCol = collapsed[g]
            return (
              <div key={g} className="bg-white rounded-xl overflow-hidden shadow-sm border border-[#ECEEF3]">
                <div onClick={() => setCollapsed(c => ({ ...c, [g]: !c[g] }))} className="flex items-center gap-2.5 px-4 py-3 cursor-pointer select-none sticky top-0 z-30 rounded-t-xl" style={{ background: gc.bg, borderLeft: '5px solid ' + gc.solid }}>
                  <span className="text-[10px]" style={{ color: gc.solid, display: 'inline-block', transform: isCol ? 'none' : 'rotate(90deg)' }}>&#9654;</span>
                  <span className="font-bold text-sm" style={{ color: gc.fg }}>{g}</span>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full" style={{ background: gc.solid + '26', color: gc.fg }}>{gSales.length + gW.length}</span>
                </div>
                {!isCol && (
                <div className="p-2 space-y-2">
                  {gSales.map(item => {
            const io = item.sales_orders; const open = openId === item.id
            return (
              <div key={item.id} className="rounded-xl border border-gray-200 bg-white shadow-sm mon-row">
                <button onClick={() => openOrder(item)} className="w-full flex items-center gap-3 px-4 py-2.5 text-left">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-[#1A1D2E] truncate">{orderDisplayName(io)}</p>
                    <p className="text-xs text-gray-500 truncate">{io?.order_number || ''}{io?.po_number ? ' · PO ' + io?.po_number : ''}{shipCounts[item.sales_order_id] ? ` · 📦 ${shipCounts[item.sales_order_id]} shipped` : ''}</p>
                  </div>
                  <span className="hidden sm:inline-flex">{(() => { const c = statusColor(item.status); return (
                    <span className="mon-pill" style={{ background: c.bg, color: c.fg }}><span className="w-1.5 h-1.5 rounded-full" style={{ background: c.solid }} />{item.status}</span>
                  ) })()}</span>
                  <span className="text-xs text-gray-500 w-24 text-right hidden sm:block">{io?.required_ship_date || ''}</span>
                  <span className="mon-btn !py-1.5 !px-3 whitespace-nowrap shrink-0">{open ? 'Close' : (<><span className="sm:hidden">🚚 Ship</span><span className="hidden sm:inline">🚚 Pack &amp; Ship</span></>)}</span>
                </button>

                {open && (
                  <div className="mon-backdrop" onClick={() => { saveDraft({ silent: true }); setOpenId(null); resetPackState() }}>
                   <div className="mon-modal" style={{ maxWidth: 1000 }} onClick={e => e.stopPropagation()}>
                    <div className="mon-modal-head">
                      <div className="min-w-0">
                        <h2 className="text-lg truncate">{orderDisplayName(io)}</h2>
                        <p className="text-white/80 text-xs mt-0.5 truncate">{io?.order_number || ''}{io?.po_number ? ' · PO ' + io?.po_number : ''}</p>
                        {(() => { const c = statusColor(item.status); return (
                          <span className="mon-pill mt-2" style={{ background: c.bg, color: c.fg }}><span className="w-1.5 h-1.5 rounded-full" style={{ background: c.solid }} />{item.status}</span>
                        ) })()}
                        {shipCounts[item.sales_order_id] > 0 && <span className="mon-pill mt-2 ml-1.5" style={{ background: 'rgba(245,158,11,0.15)', color: '#B45309' }}>📦 {shipCounts[item.sales_order_id]} partial{shipCounts[item.sales_order_id] === 1 ? '' : 's'} shipped</span>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {draftMsg && <span className="text-white/90 text-xs font-medium whitespace-nowrap">{draftMsg}</span>}
                        <button onClick={moveToPipeline} className="text-xs font-semibold text-white/90 hover:text-white border border-white/30 hover:border-white/60 bg-white/10 px-2.5 py-1.5 rounded-lg transition-colors whitespace-nowrap">↩ Move to Pipeline</button>
                        <button onClick={deleteQueueOrder} className="text-xs font-semibold text-white hover:text-white border border-red-300/60 hover:border-red-200 bg-red-500/25 px-2.5 py-1.5 rounded-lg transition-colors whitespace-nowrap">🗑 Delete</button>
                        <button onClick={() => saveDraft()} className="text-xs font-semibold text-white/90 hover:text-white border border-white/30 hover:border-white/60 bg-white/10 px-2.5 py-1.5 rounded-lg transition-colors whitespace-nowrap">💾 Save</button>
                        <button onClick={() => { saveDraft({ silent: true }); setOpenId(null); resetPackState() }} className="mon-modal-close" aria-label="Close">×</button>
                      </div>
                    </div>
                    <div className="mon-modal-body bg-[#E9ECF2]">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-2 text-xs mb-4">
                      <div><span className="text-gray-400 block">Customer</span>{o?.customers?.company_name || '—'}</div>
                      <div><span className="text-gray-400 block">PO #</span>{o?.po_number || '—'}</div>
                      <div><span className="text-gray-400 block">Status</span>{item.status}</div>
                      <div><span className="text-gray-400 block">Order Value</span>{fmtMoney(o?.total_amount ?? o?.total ?? o?.total_value)}</div>
                      <div><span className="text-gray-400 block">Order Date</span>{o?.order_date || '—'}</div>
                      <div><span className="text-gray-400 block">Req. Ship Date</span>{o?.required_ship_date || '—'}</div>
                      <div><span className="text-gray-400 block">Carrier</span>{o?.carrier || '—'}</div>
                      <div className="col-span-2 md:col-span-1"><span className="text-gray-400 block">Ship To</span>{st.name}</div>
                    </div>
                    {o?.shipping_address && <div className="text-xs text-gray-500 mb-3 whitespace-pre-line"><span className="text-gray-400">Address: </span>{st.addr}</div>}
                    {o?.additional_comments && <div className="text-xs bg-amber-50 border-l-4 border-amber-300 p-2 mb-3 whitespace-pre-line"><b>Notes:</b> {o.additional_comments}</div>}

                    {busy === 'load' ? <p className="text-xs text-gray-400">Loading order…</p> : plan.length === 0 ? (<div className="text-xs text-gray-400 py-1">No line items on this order. <button onClick={addManualLine} className="ml-1 text-[#0086C0] font-semibold hover:underline">+ Add a line manually</button> to ship it.</div>) : (
                      <>
                        {/* Ship Full / Ship Partial */}
                        <div className="rounded-xl border border-gray-200 bg-white p-3 mb-3 shadow-sm flex flex-wrap items-center gap-3">
                          <span className="text-sm font-semibold text-[#1A1D2E]">Shipment type</span>
                          <div className="inline-flex rounded-lg overflow-hidden border border-gray-300">
                            <button onClick={() => chooseShipMode('full')} className={`px-3 py-1.5 text-sm font-semibold ${shipMode === 'full' ? 'bg-[#00863F] text-white' : 'bg-white text-gray-600'}`}>Ship Full</button>
                            <button onClick={() => chooseShipMode('partial')} className={`px-3 py-1.5 text-sm font-semibold border-l border-gray-300 ${shipMode === 'partial' ? 'bg-amber-500 text-white' : 'bg-white text-gray-600'}`}>Ship Partial</button>
                          </div>
                          {shipMode === 'partial'
                            ? <span className="text-xs text-amber-600">Partial shipment #{priorShipments + 1} — lower each SKU&apos;s case target below; the packing list is marked partial.</span>
                            : <span className="text-xs text-gray-400">Every SKU is set to its full remaining quantity.</span>}
                          <div className="w-full flex flex-wrap items-center gap-3 border-t border-gray-100 pt-3 mt-1">
                            <span className="text-sm font-semibold text-[#1A1D2E]">Shipping method</span>
                            <div className="inline-flex rounded-lg overflow-hidden border border-gray-300">
                              <button onClick={() => setParcel(false)} className={`px-3 py-1.5 text-sm font-semibold ${!parcel ? 'bg-[#0086C0] text-white' : 'bg-white text-gray-600'}`}>🚛 Freight (pallets)</button>
                              <button onClick={() => { setParcel(true); setBolForm(null); setFinalized(false) }} className={`px-3 py-1.5 text-sm font-semibold border-l border-gray-300 ${parcel ? 'bg-[#7A3FB0] text-white' : 'bg-white text-gray-600'}`}>📦 Parcel (boxes)</button>
                            </div>
                            <span className="text-xs text-gray-400">{parcel ? 'Enter box size & weight below; the packing list shows box details.' : 'No per-box entry — build pallets below; the packing list shows pallet details.'}</span>
                          </div>
                        </div>
                        {/* STEP 0 — Line items: UOM, units per case, ordered/shipped, per-case boxes (autosaved to pack_draft) */}
                        <div className="rounded-xl border border-gray-200 bg-white p-4 mb-3 shadow-sm">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="w-6 h-6 rounded-full bg-indigo-50 text-indigo-600 text-xs flex items-center justify-center font-semibold shrink-0">✎</span>
                            <span className="text-sm font-semibold text-[#1A1D2E]">Line items</span>
                            <button onClick={addManualLine} className="text-[11px] font-semibold text-[#0086C0] hover:underline">+ Add line</button>
                            {saveState && <span className={`text-[11px] font-medium ${saveState === 'error' ? 'text-red-600' : saveState === 'saving' ? 'text-gray-400' : 'text-emerald-600'}`}>{saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? '✓ Saved' : '⚠ Not saved'}</span>}
                            <span className="ml-auto text-[11px] text-gray-400">Set UOM, units per case, and the qty shipped — the boxes below fill automatically. Give each case its own size &amp; weight.</span>
                          </div>
                          {stockLines.length > 0 && (
                            <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                              <div className="text-[11px] font-semibold text-amber-800 mb-1.5">📦 Moved to inventory stock — billed on this order, not shipping with it</div>
                              <div className="space-y-1.5">
                                {stockLines.map(l => (
                                  <div key={l.id} className="flex items-center gap-2 text-xs">
                                    <span className="font-mono text-[11px] text-amber-900">{l.sku || '(no sku)'}</span>
                                    <span className="text-gray-600 truncate max-w-[240px]" title={l.description}>{l.description || '—'}</span>
                                    <span className="text-gray-500">qty {l.qty}</span>
                                    <button onClick={() => returnLineToOrder(l)} className="ml-auto text-[10px] px-2 py-0.5 rounded border border-gray-300 text-gray-600 bg-white hover:bg-gray-50 whitespace-nowrap" title="Put this item back on the shipping plan and reverse the inventory stock entry">↩ Return to order</button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          <div className="space-y-2">
                            {plan.map((r, i) => {
                              const over = r.shippedUnits > r.units
                              const nf = 'w-full text-right rounded border border-gray-300 px-1.5 py-1'
                              const lbl = 'block text-[9px] uppercase tracking-wide text-gray-400 mb-0.5'
                              return (
                                <div key={i} className="rounded-lg border border-gray-200 bg-gray-50/60 p-3">
                                  <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
                                    <div className="min-w-0 mr-1">
                                      {r.manual ? (
                                        <div className="space-y-1">
                                          <input value={r.sku} onChange={e => setSku(i, e.target.value)} placeholder="SKU (optional)" className="w-[130px] font-mono text-[12px] rounded border border-gray-300 px-1.5 py-0.5" />
                                          <input value={r.description} onChange={e => setDesc(i, e.target.value)} placeholder="Item description" className="w-[230px] text-[11px] rounded border border-gray-300 px-1.5 py-0.5" />
                                        </div>
                                      ) : (<>
                                        <div className="font-mono text-[12px] text-[#1A1D2E] whitespace-nowrap">{r.sku}{r.upc ? '' : ' ⚠'}</div>
                                        <div className="text-[11px] text-gray-500 max-w-[240px] truncate" title={r.description}>{r.description || '—'}</div>
                                      </>)}
                                    </div>
                                    <div className="w-[84px]"><label className={lbl}>UOM</label><input list="uom-options" value={r.uom} onChange={e => setUom(i, e.target.value)} className="w-full rounded border border-gray-300 px-1.5 py-1 text-xs" /></div>
                                    <div className="w-[70px]"><label className={lbl}>Units / Case</label><NumInput min={1} value={r.unitsPerCase} onCommit={n => setUnitsPerCase(i, n)} className={nf} /></div>
                                    <div className="w-[72px]"><label className={lbl}>Ordered ({r.uom || 'ea'})</label><NumInput value={r.units} onCommit={n => setOrdered(i, n)} className={nf} /></div>
                                    <div className="w-[72px]"><label className={lbl}>Shipped ({r.uom || 'ea'})</label><NumInput value={r.shippedUnits} onCommit={n => setShipped(i, n)} className={`${nf} ${over ? 'border-amber-400 text-amber-700' : ''}`} /></div>
                                    <div className="text-center w-[64px]"><label className={lbl}>Total Cases</label><div className="text-sm font-semibold text-[#1A1D2E] py-1">{r.boxes.length}</div></div>
                                    <div className="w-[190px]"><label className={lbl}>Lot # (from case labels)</label>
                                      <input list={`lots-${i}`} value={r.lot || ''} onChange={e => setLotNo(i, e.target.value)} placeholder="e.g. MTSC-SKU-261208" className={`w-full rounded border px-1.5 py-1 text-xs font-mono ${(r.lot || '').trim() ? 'border-gray-300' : 'border-amber-400'}`} />
                                      <datalist id={`lots-${i}`}>{(lotOpts[String(r.sku || '').toUpperCase()] || []).map(x => <option key={x} value={x} />)}</datalist>
                                    </div>
                                    <button onClick={() => removeLine(i)} className="ml-auto text-gray-300 hover:text-red-500 text-sm self-start" title="Remove this SKU from the shipment">✕</button>
                                  </div>
                                  <CaseSplit boxes={r.boxes} upc={r.unitsPerCase || 1} uom={r.uom}
                                    onUnits={(bi, n) => setBoxUnits(i, bi, n)} onRemove={bi => removeBox(i, bi)} onAdd={() => addBox(i)} />
                                  {over && <div className="text-[11px] text-amber-700 mt-1">Overage — shipping {(r.shippedUnits - r.units).toLocaleString('en-US')} {r.uom || 'ea'} more than ordered. Billing &amp; docs will reflect the shipped quantity; the order quantity stays {r.units.toLocaleString('en-US')}.</div>}
                                  {parcel && boxConfigs.length === 0 && (
                                  <div className="mt-2 border-t border-gray-200 pt-2">
                                    <div className="flex items-center justify-between mb-1.5 gap-2 flex-wrap">
                                      <div className="text-[10px] uppercase tracking-wide text-gray-400">Boxes ({r.boxes.length}) — size &amp; weight</div>
                                      <label className="flex items-center gap-1.5 text-[11px] text-gray-600 cursor-pointer select-none">
                                        <input type="checkbox" checked={r.sameBox !== false} onChange={e => setSameBox(i, e.target.checked)} className="accent-emerald-600" />
                                        All boxes are the same size &amp; weight
                                      </label>
                                    </div>
                                    {r.sameBox !== false ? (
                                      <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                        <span className="text-gray-500 font-semibold shrink-0">Cases 1&ndash;{r.boxes.length}</span>
                                        <span className="text-gray-400 ml-1.5">Box</span>
                                        <input type="number" min={0} placeholder="L" value={r.boxes[0]?.lengthIn || ''} onChange={e => setUniformDim(i, 'lengthIn', parseFloat(e.target.value) || 0)} className="w-12 text-center rounded border border-gray-300 px-1 py-0.5" />
                                        <span className="text-gray-300">×</span>
                                        <input type="number" min={0} placeholder="W" value={r.boxes[0]?.widthIn || ''} onChange={e => setUniformDim(i, 'widthIn', parseFloat(e.target.value) || 0)} className="w-12 text-center rounded border border-gray-300 px-1 py-0.5" />
                                        <span className="text-gray-300">×</span>
                                        <input type="number" min={0} placeholder="H" value={r.boxes[0]?.heightIn || ''} onChange={e => setUniformDim(i, 'heightIn', parseFloat(e.target.value) || 0)} className="w-12 text-center rounded border border-gray-300 px-1 py-0.5" />
                                        <span className="text-gray-400">in</span>
                                        <input type="number" min={0} step="0.1" placeholder="wt" value={r.boxes[0]?.weightLb || ''} onChange={e => setUniformWeight(i, parseFloat(e.target.value) || 0)} className="w-16 text-right rounded border border-gray-300 px-1 py-0.5 ml-1.5" />
                                        <span className="text-gray-400">lb</span>
                                        <span className="text-[11px] text-gray-400 ml-2">applies to all {r.boxes.length} case{r.boxes.length === 1 ? '' : 's'}</span>
                                      </div>
                                    ) : (
                                      <div className="space-y-1">
                                        {r.boxes.map((b, bi) => (
                                          <div key={bi} className="flex items-center gap-1.5 flex-wrap text-xs">
                                          <span className="w-[52px] text-gray-500 shrink-0 font-semibold">Case {bi + 1}</span>
                                          <span className="text-gray-400">Units</span>
                                          <input type="number" min={0} value={b.units} onChange={e => setBoxUnits(i, bi, parseInt(e.target.value) || 0)} className="w-16 text-right rounded border border-gray-300 px-1 py-0.5" />
                                          <span className="text-gray-400 ml-1.5">Box</span>
                                          <input type="number" min={0} placeholder="L" value={b.lengthIn || ''} onChange={e => setBoxDim(i, bi, 'lengthIn', parseFloat(e.target.value) || 0)} className="w-12 text-center rounded border border-gray-300 px-1 py-0.5" />
                                          <span className="text-gray-300">×</span>
                                          <input type="number" min={0} placeholder="W" value={b.widthIn || ''} onChange={e => setBoxDim(i, bi, 'widthIn', parseFloat(e.target.value) || 0)} className="w-12 text-center rounded border border-gray-300 px-1 py-0.5" />
                                          <span className="text-gray-300">×</span>
                                          <input type="number" min={0} placeholder="H" value={b.heightIn || ''} onChange={e => setBoxDim(i, bi, 'heightIn', parseFloat(e.target.value) || 0)} className="w-12 text-center rounded border border-gray-300 px-1 py-0.5" />
                                          <span className="text-gray-400">in</span>
                                          <input type="number" min={0} step="0.1" placeholder="wt" value={b.weightLb || ''} onChange={e => setBoxWeight(i, bi, parseFloat(e.target.value) || 0)} className="w-16 text-right rounded border border-gray-300 px-1 py-0.5 ml-1.5" />
                                          <span className="text-gray-400">lb</span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                  <p className="text-[11px] text-gray-400 mt-1.5">{r.sameBox !== false ? 'One size & weight is applied to every case. Uncheck if a case (e.g. a partial one) is a different size.' : 'The last case holds the remainder (e.g. 30 at 20/case → a case of 20 + a case of 10). Give the partial case its own size/weight if it differs.'}</p>
                                  </div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                          <datalist id="uom-options">
                            <option value="Case" /><option value="Pack" /><option value="Each" /><option value="Bag" /><option value="Box" /><option value="Roll" /><option value="Set" /><option value="Carton" /><option value="Pallet" />
                          </datalist>
                        </div>

                        {/* STEP 1 — Build the pallets (freight configurations) — freight only */}
                        {!parcel && (
                        <div className="rounded-xl border border-gray-200 bg-white p-4 mb-3 shadow-sm">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="w-6 h-6 rounded-full bg-indigo-50 text-indigo-600 text-xs flex items-center justify-center font-semibold shrink-0">1</span>
                            <span className="text-sm font-semibold text-[#1A1D2E]">Build the pallets</span>
                            <span className="ml-auto text-xs text-gray-400">{totals.pallets} pallet{totals.pallets !== 1 ? 's' : ''} · {totals.cases} cases · {totals.weight} lb</span>
                            <button onClick={autoPack} className={`${btn} bg-violet-600 text-white border-violet-600`} title="Generate a starting configuration per SKU">✨ Auto-pack</button>
                          </div>
                          <p className="text-xs text-gray-500 mb-3">Add a pallet and choose which SKU(s) go on it &mdash; you pick, nothing is auto-assigned. Put 2 or 3 SKUs on one pallet for a mixed pallet. Set &ldquo;# of pallets&rdquo; above 1 only if several pallets are identical. (&#10024; Auto-pack is an optional shortcut.)</p>

                          {/* Per-SKU allocation tracker */}
                          <div className="flex flex-wrap gap-1.5 mb-3">
                            {plan.map((r, i) => {
                              const rem = remainingForSku(r.sku, r.cases)
                              const done = rem === 0
                              return (
                                <span key={i} className={`inline-flex items-center gap-1.5 text-[11px] font-semibold rounded-full px-2.5 py-1 ${done ? 'bg-emerald-50 text-emerald-700' : rem > 0 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
                                  <span className="font-mono">{r.sku}</span>
                                  <span className="font-normal inline-flex items-center gap-1">
                                    {r.cases - rem} /
                                    <input type="number" min={1} value={r.cases}
                                      onChange={e => setCases(i, parseInt(e.target.value) || 1)}
                                      onClick={e => e.stopPropagation()}
                                      title="Cases to ship — lower this to ship a partial"
                                      className="w-12 text-center rounded border border-current/40 bg-white/80 text-[#1A1D2E] px-1 py-0.5 font-semibold" />
                                    {r.upc ? '' : ' ⚠'}
                                  </span>
                                  {done ? <span>✓</span> : <span>{rem > 0 ? `${rem} left` : `${-rem} over`}</span>}
                                  <button onClick={() => removeLine(i)} title="Remove this SKU from the shipment" className="text-current/50 hover:text-red-600">✕</button>
                                </span>
                              )
                            })}
                          </div>
                          <p className="text-[11px] text-gray-400 -mt-1.5 mb-3">Shipping a <b>partial</b>? Lower a SKU&apos;s case target above (e.g. 62 → 50). Case labels, BOL and packing list all follow the number you set.</p>

                          {/* Configuration cards */}
                          <div className="space-y-2 mb-3">
                            {configs.map(cfg => {
                              const casesEach = cfg.contents.reduce((a, c) => a + (c.casesPerPallet || 0), 0)
                              const mixed = cfg.contents.filter(c => (c.casesPerPallet || 0) > 0).length > 1
                              return (
                                <div key={cfg.id} className="flex items-center gap-3 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5">
                                  <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center font-semibold text-sm shrink-0">×{cfg.count}</div>
                                  <div className="flex-1 min-w-0">
                                    <p className="text-xs font-semibold text-[#1A1D2E] truncate">
                                      {cfg.count} pallet{cfg.count !== 1 ? 's' : ''} · {dimsStr(cfg.lengthIn, cfg.widthIn, cfg.heightIn) || 'no size'} · {cfg.weightLb || 0} lb ea
                                      {mixed && <span className="ml-1.5 text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded-full">mixed</span>}
                                      {cfg.freightClass && <span className="ml-1.5 text-[10px] text-gray-500">class {cfg.freightClass}</span>}
                                      {!cfg.stackable && <span className="ml-1.5 text-[10px] text-gray-400">no stack</span>}
                                    </p>
                                    <p className="text-[11px] text-gray-500 truncate">{cfg.contents.filter(c => (c.casesPerPallet || 0) > 0).map(c => `${c.casesPerPallet} × ${c.sku}`).join('  +  ') || '(empty)'}</p>
                                  </div>
                                  <span className="text-[11px] text-gray-400 shrink-0">{cfg.count * casesEach} cases</span>
                                  <button onClick={() => openConfig(cfg)} className="text-gray-400 hover:text-indigo-600 shrink-0" title="Edit configuration">✎</button>
                                  <button onClick={() => deleteConfig(cfg.id)} className="text-gray-300 hover:text-red-500 shrink-0" title="Delete configuration">✕</button>
                                </div>
                              )
                            })}
                          </div>

                          <button onClick={() => openConfig()} className={`${btn} w-full justify-center border-dashed border-gray-300 bg-white text-gray-600 hover:border-indigo-400 hover:text-indigo-600`}>+ Add pallet — pick the SKUs</button>

                          {anyUnallocated && <div className="text-xs bg-amber-50 border-l-4 border-amber-400 text-amber-800 p-2 mt-3">Every SKU should be fully assigned — the chips above turn green when a SKU&apos;s cases are all on pallets.</div>}
                          {!anyUnallocated && anyPalletMissingWeight && <div className="text-xs bg-amber-50 border-l-4 border-amber-400 text-amber-800 p-2 mt-3">Enter a <b>weight per pallet</b> on each configuration so the BOL and labels are accurate.</div>}
                        </div>
                        )}

                        {/* STEP 1 (parcel) — Build the boxes: assign items + units to each box, like pallet packing */}
                        {parcel && (
                        <div className="rounded-xl border border-gray-200 bg-white p-4 mb-3 shadow-sm">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="w-6 h-6 rounded-full bg-violet-50 text-violet-600 text-xs flex items-center justify-center font-semibold shrink-0">1</span>
                            <span className="text-sm font-semibold text-[#1A1D2E]">Build the boxes</span>
                            <span className="ml-auto text-xs text-gray-400">{boxTotals.boxes} box{boxTotals.boxes !== 1 ? 'es' : ''} &middot; {boxTotals.units} units &middot; {boxTotals.weight} lb</span>
                            <button onClick={packAllInOneBox} className={`${btn} bg-emerald-600 text-white border-emerald-600`} title="Put every item into a single box">All in one box</button>
                            <button onClick={autoPackBoxes} className={`${btn} bg-violet-600 text-white border-violet-600`} title="Give each item its own box">One box per item</button>
                          </div>
                          <p className="text-xs text-gray-500 mb-3">Add a box and choose which item(s) go in it &mdash; pick each item and how many units. Put several items in one box for a <b>mixed box</b>. Set &ldquo;# of identical boxes&rdquo; above 1 only when several boxes are packed the same. Everything fits in one box? Tap <b>All in one box</b>.</p>

                          {/* Per-SKU unit allocation tracker */}
                          <div className="flex flex-wrap gap-1.5 mb-3">
                            {plan.map((r, i) => {
                              const rem = remainingUnitsForSku(r.sku, r.shippedUnits)
                              const done = rem === 0
                              return (
                                <span key={i} className={`inline-flex items-center gap-1.5 text-[11px] font-semibold rounded-full px-2.5 py-1 ${done ? 'bg-emerald-50 text-emerald-700' : rem > 0 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
                                  <span className="font-mono">{r.sku}</span>
                                  <span className="font-normal">{r.shippedUnits - rem} / {r.shippedUnits} {r.uom || 'ea'}</span>
                                  {done ? <span>&#10003;</span> : <span>{rem > 0 ? `${rem} left` : `${-rem} over`}</span>}
                                </span>
                              )
                            })}
                          </div>

                          {/* Box cards */}
                          <div className="space-y-2 mb-3">
                            {boxConfigs.map(cfg => {
                              const unitsEach = cfg.contents.reduce((a, c) => a + (c.units || 0), 0)
                              const mixed = cfg.contents.filter(c => (c.units || 0) > 0).length > 1
                              return (
                                <div key={cfg.id} className="flex items-center gap-3 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5">
                                  <div className="w-9 h-9 rounded-lg bg-violet-50 text-violet-600 flex items-center justify-center font-semibold text-sm shrink-0">&times;{cfg.count}</div>
                                  <div className="flex-1 min-w-0">
                                    <p className="text-xs font-semibold text-[#1A1D2E] truncate">
                                      {cfg.count} box{cfg.count !== 1 ? 'es' : ''} &middot; {dimsStr(cfg.lengthIn, cfg.widthIn, cfg.heightIn) || 'no size'} &middot; {cfg.weightLb || 0} lb ea
                                      {mixed && <span className="ml-1.5 text-[10px] bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded-full">mixed</span>}
                                    </p>
                                    <p className="text-[11px] text-gray-500 truncate">{cfg.contents.filter(c => (c.units || 0) > 0).map(c => `${c.units} × ${c.sku}`).join('  +  ') || '(empty)'}</p>
                                  </div>
                                  <span className="text-[11px] text-gray-400 shrink-0">{cfg.count * unitsEach} units</span>
                                  <button onClick={() => openBox(cfg)} className="text-gray-400 hover:text-violet-600 shrink-0" title="Edit box">&#9998;</button>
                                  <button onClick={() => deleteBox(cfg.id)} className="text-gray-300 hover:text-red-500 shrink-0" title="Delete box">&times;</button>
                                </div>
                              )
                            })}
                          </div>

                          <button onClick={() => openBox()} className={`${btn} w-full justify-center border-dashed border-gray-300 bg-white text-gray-600 hover:border-violet-400 hover:text-violet-600`}>+ Add box &mdash; pick the items</button>

                          {boxConfigs.length > 0 && anyUnitsUnallocated && <div className="text-xs bg-amber-50 border-l-4 border-amber-400 text-amber-800 p-2 mt-3">Every item should be fully packed &mdash; the chips above turn green when all of a SKU&apos;s units are in a box.</div>}
                          {boxConfigs.length > 0 && !anyUnitsUnallocated && anyBoxMissingWeight && <div className="text-xs bg-amber-50 border-l-4 border-amber-400 text-amber-800 p-2 mt-3">Enter a <b>weight per box</b> on each box so the packing list is accurate.</div>}
                        </div>
                        )}

                        {/* STEP 2 — Bill of lading */}
                        <div className="rounded-xl border border-gray-200 bg-white p-4 mb-3 shadow-sm">
                          <div className="flex items-center gap-2 mb-3">
                            <span className="w-6 h-6 rounded-full bg-indigo-50 text-indigo-600 text-xs flex items-center justify-center font-semibold shrink-0">2</span>
                            <span className="text-sm font-semibold text-[#1A1D2E]">Bill of lading</span>
                            {finalized && !parcel && <span className="text-xs text-emerald-600">✓ finalized</span>}
                            {!parcel && <div className="ml-auto">{!bolForm
                              ? <button onClick={reviewBol} disabled={busy === 'bol'} className={`${btn} bg-emerald-600 text-white border-emerald-600`}>{busy === 'bol' ? 'Preparing…' : '📄 Review BOL'}</button>
                              : <button onClick={() => { setBolForm(null); setFinalized(false) }} className={`${btn} bg-white border-gray-300`}>Cancel</button>}</div>}
                          </div>
                          <label className="flex items-center gap-2 text-xs mb-2 select-none">
                            <input type="checkbox" checked={parcel} onChange={e => { setParcel(e.target.checked); if (e.target.checked) { setBolForm(null); setFinalized(false) } }} />
                            <span>This is a <b>parcel shipment</b> — no BOL needed (unlocks labels directly)</span>
                          </label>
                          {!parcel && !bolForm && <p className="text-xs text-gray-500">Review generates the BOL from your pallets — edit any field, watch the live preview, then finalize.</p>}
                          {!parcel && bolForm && (
                              <div className="grid md:grid-cols-2 gap-4">
                                {/* Editable fields */}
                                <div className="space-y-2 text-xs">
                                  <div className="grid grid-cols-2 gap-2">
                                    <div><label className="text-gray-400 block mb-0.5">BOL #</label><input value={bolForm.bolNumber} onChange={e => updBol({ bolNumber: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">Date</label><input value={bolForm.date} onChange={e => updBol({ date: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">Carrier</label><input value={bolForm.carrierName} onChange={e => updBol({ carrierName: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">SCAC</label><input value={bolForm.scac} onChange={e => updBol({ scac: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">Freight terms</label><input value={bolForm.freightTerms} onChange={e => updBol({ freightTerms: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">Declared value</label><input type="number" value={bolForm.declaredValue} onChange={e => updBol({ declaredValue: Number(e.target.value) })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">Pro #</label><input value={bolForm.proNumber} onChange={e => updBol({ proNumber: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">PO #</label><input value={bolForm.poNumber} onChange={e => updBol({ poNumber: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">Trailer #</label><input value={bolForm.trailerNo} onChange={e => updBol({ trailerNo: e.target.value })} className={inp} /></div>
                                    <div><label className="text-gray-400 block mb-0.5">Seal #</label><input value={bolForm.sealNumber} onChange={e => updBol({ sealNumber: e.target.value })} className={inp} /></div>
                                  </div>
                                  <div><label className="text-gray-400 block mb-0.5">Ship to</label><input value={bolForm.shipToName} onChange={e => updBol({ shipToName: e.target.value })} className={inp} /></div>
                                  <div><label className="text-gray-400 block mb-0.5">Ship-to address</label><textarea value={bolForm.shipToAddress} onChange={e => updBol({ shipToAddress: e.target.value })} rows={2} className={inp} /></div>
                                  <div><label className="text-gray-400 block mb-0.5">Special instructions</label><textarea value={bolForm.specialInstructions} onChange={e => updBol({ specialInstructions: e.target.value })} rows={3} className={inp} /></div>
                                  <div className="border-t pt-2">
                                    <label className="text-gray-400 block mb-1">Commodity lines (per pallet)</label>
                                    {bolForm.lines.map((l, i) => (
                                      <div key={i} className="mb-2 border rounded p-2">
                                        <div className="flex items-center gap-2 mb-1">
                                          <span className="font-semibold w-14">Pallet {i + 1}</span>
                                          <label className="text-gray-400">Cases</label><input type="number" value={l.packageQty} onChange={e => updBolLine(i, { packageQty: Number(e.target.value) })} className={num} />
                                          <label className="text-gray-400">Wt</label><input type="number" value={l.weight} onChange={e => updBolLine(i, { weight: Number(e.target.value) })} className={num} />
                                          <label className="text-gray-400">NMFC</label><input value={l.nmfcNumber} onChange={e => updBolLine(i, { nmfcNumber: e.target.value })} className="w-16 border rounded px-1 py-0.5 text-xs" />
                                          <label className="text-gray-400">Class</label><input value={l.freightClass} onChange={e => updBolLine(i, { freightClass: e.target.value })} className="w-14 border rounded px-1 py-0.5 text-xs" />
                                        </div>
                                        <textarea value={l.commodityDescription} onChange={e => updBolLine(i, { commodityDescription: e.target.value })} rows={2} className={inp} />
                                      </div>
                                    ))}
                                  </div>
                                  <button onClick={finalizeBol} disabled={busy === 'finalize'} className={`${btn} bg-emerald-600 text-white border-emerald-600 w-full`}>{busy === 'finalize' ? 'Finalizing…' : finalized ? 'Re-finalize BOL' : '✓ Finalize BOL & Download'}</button>
                                </div>
                                {/* Live preview */}
                                <div className="min-h-[420px] border rounded bg-gray-100">
                                  {previewUrl ? <iframe title="BOL preview" src={previewUrl} className="w-full h-[520px] rounded" /> : <div className="flex items-center justify-center h-[420px] text-xs text-gray-400">Rendering preview…</div>}
                                </div>
                              </div>
                          )}
                        </div>

                        {/* STEP 3 — Print labels */}
                        <div className="rounded-xl border border-gray-200 bg-white p-4 mb-3 shadow-sm">
                          <div className="flex items-center gap-2 mb-3">
                            <span className="w-6 h-6 rounded-full text-xs flex items-center justify-center font-semibold shrink-0 bg-indigo-50 text-indigo-600">3</span>
                            <span className="text-sm font-semibold text-[#1A1D2E]">Print labels</span>
                            {!labelsUnlocked && <span className="ml-auto text-xs text-gray-400">Case labels are ready now · pallet labels unlock after the BOL</span>}
                          </div>
                          {plan.length > 0 && (
                            <div className="text-xs border border-gray-200 rounded-lg p-3 mb-3 bg-gray-50/60">
                              <div className="flex items-center justify-between gap-2 mb-2">
                                <span className="font-semibold text-[#1A1D2E]">GTIN barcode images</span>
                                <span className="text-gray-400 truncate">Upload or replace the image printed on each case label — saved to Inventory for next time</span>
                              </div>
                              <div className="space-y-1.5">
                                {[...new Map(plan.map(r => [r.sku, r] as const)).values()].map(r => {
                                  const isMissing = missing.includes(r.sku)
                                  return (
                                    <div key={r.sku} className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 ${isMissing ? 'bg-amber-50 border-amber-200' : 'bg-white border-gray-200'}`}>
                                      <span className="font-mono font-semibold text-[#1A1D2E] w-28 truncate">{r.sku}</span>
                                      {r.gtinImageUrl
                                        ? <span className="text-emerald-600 shrink-0 whitespace-nowrap">● Custom image</span>
                                        : (r.upc ? <span className="text-gray-500 shrink-0 whitespace-nowrap">UPC barcode</span> : <span className="text-amber-600 shrink-0 whitespace-nowrap">● No barcode</span>)}
                                      <span className="text-gray-400 flex-1 truncate">{r.description || ''}</span>
                                      <label className={`${btn} shrink-0 cursor-pointer ${r.gtinImageUrl ? 'bg-white border-gray-300' : 'bg-amber-600 text-white border-amber-600'} ${busy === 'gtin-' + r.sku ? 'opacity-60' : ''}`}>
                                        {busy === 'gtin-' + r.sku ? 'Uploading…' : (r.gtinImageUrl ? '↻ Replace' : '⬆ Upload GTIN')}
                                        <input type="file" accept="image/*" className="hidden" disabled={busy === 'gtin-' + r.sku}
                                          onChange={e => { const f = e.target.files?.[0]; if (f) uploadGtin(r.sku, f); e.currentTarget.value = '' }} />
                                      </label>
                                    </div>
                                  )
                                })}
                              </div>
                              {missing.length > 0 && <p className="text-amber-700 mt-2">Missing a barcode for {missing.length} SKU{missing.length !== 1 ? 's' : ''}. Upload above, then click <b>Case Labels</b>.</p>}
                            </div>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <button onClick={genCaseLabels} disabled={busy === 'labels' || plan.length === 0} title={plan.length === 0 ? 'Configure packing first' : ''} className={`${btn} bg-white border-gray-300`}>🏷️ {parcel && boxConfigs.length > 0 ? 'Box Labels' : 'Case Labels'}</button>
                            <button onClick={genPalletLabels} disabled={!labelsUnlocked} title={!labelsUnlocked ? 'Unlocks after the BOL is finalized' : ''} className={`${btn} bg-white border-gray-300`}>📦 Pallet Labels</button>
                            <button onClick={genPackingList} className={`${btn} bg-white border-gray-300`}>📋 Packing List</button>
                            <button onClick={genPickTickets} className={`${btn} bg-emerald-600 text-white border-emerald-600`} title="Save pallets & print a scannable pick ticket per pallet">🎫 Pick Tickets</button>
                          </div>
                        </div>

                        {/* STEP 4 — Ship it (close out & move to shipments) */}
                        <div className={`rounded-xl border p-4 mb-3 shadow-sm ${canMove ? 'border-emerald-300 bg-emerald-50/40' : 'border-gray-200 bg-white opacity-95'}`}>
                          <div className="flex items-center gap-2 mb-3">
                            <span className={`w-6 h-6 rounded-full text-xs flex items-center justify-center font-semibold shrink-0 ${canMove ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-400'}`}>4</span>
                            <span className="text-sm font-semibold text-[#1A1D2E]">Ship it</span>
                            {!canMove && <span className="ml-auto text-xs text-gray-400">Generate all required documents to unlock</span>}
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
                            <div><label className="block text-[11px] text-gray-500 mb-0.5">Carrier</label><input list="dl-carriers" value={shipCarrier} onChange={e => setShipCarrier(e.target.value)} placeholder={parcel ? 'UPS, FedEx…' : 'e.g. XPO, Estes'} className={inp} /></div>
                            <div><label className="block text-[11px] text-gray-500 mb-0.5">{parcel ? 'Tracking #' : 'PRO / Tracking #'}</label><input value={shipTracking} onChange={e => setShipTracking(e.target.value)} className={inp} /></div>
                            <div><label className="block text-[11px] text-gray-500 mb-0.5">Shipping cost ($)</label><input type="number" min="0" step="0.01" value={shipCost} onChange={e => setShipCost(e.target.value)} className={inp} /></div>
                            {!parcel && <div><label className="block text-[11px] text-gray-500 mb-0.5">Broker cost ($)</label><input type="number" min="0" step="0.01" value={shipBrokerCost} onChange={e => setShipBrokerCost(e.target.value)} className={inp} /></div>}
                          </div>
                          <datalist id="dl-carriers"><option value="UPS" /><option value="FedEx" /><option value="USPS" /><option value="DHL" /><option value="XPO" /><option value="Old Dominion" /><option value="Estes" /><option value="R+L Carriers" /><option value="SAIA" /><option value="TForce Freight" /><option value="ABF Freight" /></datalist>
                          <p className="text-[11px] text-gray-400 mb-2">Documents below are optional — you can ship without generating labels or a BOL.</p>
                          <div className="flex flex-wrap gap-2 mb-3">
                            {requiredDocs.map(k => (
                              <span key={k} className={`text-xs px-2 py-1 rounded-full border ${shipPrep[k] ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-gray-50 border-gray-200 text-gray-500'}`}>
                                {shipPrep[k] ? '✓ ' : '○ '}{DOC_LABELS[k]}
                              </span>
                            ))}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button onClick={startCloseout} disabled={!canMove} className={`${btn} ${canMove ? (willCompleteOrder ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-amber-500 text-white border-amber-500') : 'bg-white border-gray-300'}`}>{willCompleteOrder ? '🚚 Ship Full — move to shipments' : '📦 Ship Partial'}</button>
                            <button onClick={doOverride} disabled={busy === 'override'} className={`${btn} bg-white border-amber-300 text-amber-700`}>🔒 Shipped Override</button>
                            <button onClick={doCancel} disabled={busy === 'cancel'} className={`${btn} bg-white border-red-300 text-red-600`}>✕ Cancel shipment</button>
                          </div>
                        </div>
                      </>
                    )}

                    <div className="border-t border-gray-100 pt-4">
                      <Comments recordType="sales_order" recordId={item.sales_order_id} currentUserEmail={userEmail} title="Activity Log" />
                      <ItemHistory recordId={item.sales_order_id} recordType="sales_order" />
                    </div>
                    </div>{/* /mon-modal-body */}
                   </div>{/* /mon-modal */}
                  </div>
                )}
              </div>
            )
          })}
                  {gW.map(w => { const wi = w.w; return (
                    <div key={'w-' + w.id} className="rounded-xl border border-gray-200 bg-white shadow-sm mon-row">
                      <button onClick={() => setOpenW(openW === w.id ? null : w.id)} className="w-full flex items-center gap-3 px-4 py-2.5 text-left">
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#0086C0]/10 text-[#0086C0] shrink-0">WALMART</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-[#1A1D2E] truncate">{wi?.name || '—'}</p>
                          <p className="text-xs text-gray-500 truncate">{wi?.ship_to || ''}{wi?.po_number ? ' · PO ' + wi?.po_number : ''}</p>
                        </div>
                        <span className="hidden sm:inline-flex">{(() => { const c = statusColor(w.status); return (<span className="mon-pill" style={{ background: c.bg, color: c.fg }}><span className="w-1.5 h-1.5 rounded-full" style={{ background: c.solid }} />{w.status}</span>) })()}</span>
                        <span className="text-xs text-gray-500 w-24 text-right hidden sm:block">{wi?.ship_due_date || ''}</span>
                        <span className="mon-btn !py-1.5 !px-3 whitespace-nowrap shrink-0">Open</span>
                      </button>
                    </div>
                  ) })}
                </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* ── Walmart order (mirrored) drawer ─────────────────────────── */}
      {openW && activeW && (
        <div className="mon-backdrop" onClick={() => setOpenW(null)}>
          <div className="mon-modal" style={{ maxWidth: 720 }} onClick={e => e.stopPropagation()}>
            <div className="mon-modal-head">
              <div className="min-w-0">
                <h2 className="text-lg truncate">{activeW.w?.name || 'Walmart Order'}</h2>
                <p className="text-white/80 text-xs mt-0.5 truncate">{activeW.w?.ship_to || ''}{activeW.w?.po_number ? ' · PO ' + activeW.w?.po_number : ''}</p>
                {(() => { const c = statusColor(activeW.status); return (<span className="mon-pill mt-2" style={{ background: c.bg, color: c.fg }}><span className="w-1.5 h-1.5 rounded-full" style={{ background: c.solid }} />{activeW.status}</span>) })()}
              </div>
              <button onClick={() => setOpenW(null)} className="mon-modal-close" aria-label="Close">×</button>
            </div>
            <div className="mon-modal-body bg-[#E9ECF2]">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-2 text-xs mb-4">
                <div><span className="text-gray-400 block">PO #</span>{activeW.w?.po_number || '—'}</div>
                <div><span className="text-gray-400 block">Ship To</span>{activeW.w?.ship_to || '—'}</div>
                <div><span className="text-gray-400 block">Status</span>{activeW.status}</div>
                <div><span className="text-gray-400 block">Order Value</span>{fmtMoney(activeW.w?.total_value)}</div>
                <div><span className="text-gray-400 block">Order Date</span>{activeW.w?.order_date || '—'}</div>
                <div><span className="text-gray-400 block">Ship Due</span>{activeW.w?.ship_due_date || '—'}</div>
                <div><span className="text-gray-400 block">Carrier</span>{activeW.w?.carrier || '—'}</div>
              </div>
              <div className="rounded-lg bg-[#0086C0]/5 border border-[#0086C0]/20 text-[11px] text-[#0086C0] px-3 py-2 mb-3">Mirrored from the Walmart Orders board. Comments here sync both ways with that board.</div>
              <div className="border-t border-gray-100 pt-4">
                <Comments recordType="walmart_order" recordId={activeW.id} currentUserEmail={userEmail} title="Activity Log" />
                <ItemHistory recordId={activeW.id} recordType="walmart_order" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Pallet configuration pop-up ─────────────────────────────── */}
      {cfgDraft && (() => {
        const d = cfgDraft
        const casesEach = d.contents.reduce((a, c) => a + (c.casesPerPallet || 0), 0)
        const cin = 'w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400/40'
        const lbl = 'block text-[11px] font-medium text-gray-500 mb-1'
        return (
          <div className="fixed inset-0 z-[80] bg-black/50 flex items-start justify-center overflow-y-auto p-4" >
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg my-6">
              <div className="flex items-center justify-between px-5 py-4 text-white rounded-t-2xl bg-indigo-600">
                <h3 className="font-bold text-base">{configs.some(c => c.id === d.id) ? 'Edit pallet configuration' : 'New pallet configuration'}</h3>
                <button onClick={() => setCfgDraft(null)} className="text-white/80 hover:text-white text-2xl leading-none">&times;</button>
              </div>
              <div className="p-5 space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <label><span className={lbl}># of identical pallets</span><input type="number" min={1} value={d.count} onChange={e => patchDraft({ count: Math.max(1, Number(e.target.value) || 1) })} className={cin} /></label>
                  <label><span className={lbl}>Weight / pallet (lb)</span><input type="number" min={0} value={d.weightLb || ''} placeholder="0" onChange={e => patchDraft({ weightLb: Math.max(0, Number(e.target.value) || 0) })} className={cin} /></label>
                  <label className="col-span-2"><span className={lbl}>Dimensions L × W × H (in)</span>
                    <div className="flex items-center gap-1">
                      <input type="number" min={0} value={d.lengthIn || ''} placeholder="L" onChange={e => patchDraft({ lengthIn: Number(e.target.value) || 0 })} className={cin} />
                      <span className="text-gray-400">×</span>
                      <input type="number" min={0} value={d.widthIn || ''} placeholder="W" onChange={e => patchDraft({ widthIn: Number(e.target.value) || 0 })} className={cin} />
                      <span className="text-gray-400">×</span>
                      <input type="number" min={0} value={d.heightIn || ''} placeholder="H" onChange={e => patchDraft({ heightIn: Number(e.target.value) || 0 })} className={cin} />
                    </div>
                  </label>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <label><span className={lbl}>Freight class</span><input value={d.freightClass} placeholder="e.g. 92.5" onChange={e => patchDraft({ freightClass: e.target.value })} className={cin} /></label>
                  <label><span className={lbl}>NMFC code</span><input value={d.nmfc} placeholder="optional" onChange={e => patchDraft({ nmfc: e.target.value })} className={cin} /></label>
                  <label className="flex items-end pb-1.5"><span className="inline-flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={d.stackable} onChange={e => patchDraft({ stackable: e.target.checked })} className="w-4 h-4 accent-indigo-600" /> Stackable</span></label>
                </div>

                <div>
                  <span className={lbl}>Contents on each pallet <span className="text-gray-400">(add more than one SKU for a mixed pallet)</span></span>
                  <div className="space-y-2">
                    {d.contents.map((c, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <select value={c.sku} onChange={e => patchContent(idx, { sku: e.target.value })} className={cin + ' flex-1'}>
                          <option value="">— choose SKU —</option>
                          {plan.map(r => <option key={r.sku} value={r.sku}>{r.sku} — {r.description} ({remainingForSku(r.sku, r.cases)} left)</option>)}
                        </select>
                        <input type="number" min={0} value={c.casesPerPallet || ''} placeholder="cases" onChange={e => patchContent(idx, { casesPerPallet: Math.max(0, Number(e.target.value) || 0) })} className={cin + ' w-24 text-right'} />
                        <button onClick={() => removeContentRow(idx)} className="text-gray-300 hover:text-red-500 text-lg leading-none">×</button>
                      </div>
                    ))}
                  </div>
                  <button onClick={addContentRow} className="mt-2 text-xs font-semibold text-indigo-600 hover:underline">+ Add SKU to this pallet</button>
                </div>

                <label><span className={lbl}>Handling notes <span className="text-gray-400">(optional)</span></span><input value={d.notes} placeholder="e.g. top-load only, do not double-stack" onChange={e => patchDraft({ notes: e.target.value })} className={cin} /></label>

                <div className="flex items-center justify-between pt-3 border-t border-gray-100">
                  <span className="text-xs text-gray-500">{d.count} × {casesEach} = <strong>{d.count * casesEach} cases</strong>{d.weightLb ? `, ${(d.count * d.weightLb).toLocaleString()} lb total` : ''}</span>
                  <div className="flex gap-2">
                    <button onClick={() => setCfgDraft(null)} className="text-sm font-medium text-gray-600 px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200">Cancel</button>
                    <button onClick={saveConfig} className="text-sm font-semibold text-white px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700">Save configuration</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── Box editor pop-up (parcel) ──────────────────────────────── */}
      {boxDraft && (() => {
        const d = boxDraft
        const unitsEach = d.contents.reduce((a, c) => a + (c.units || 0), 0)
        const cin = 'w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/40'
        const lbl = 'block text-[11px] font-medium text-gray-500 mb-1'
        return (
          <div className="fixed inset-0 z-[80] bg-black/50 flex items-start justify-center overflow-y-auto p-4">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg my-6">
              <div className="flex items-center justify-between px-5 py-4 text-white rounded-t-2xl bg-violet-600">
                <h3 className="font-bold text-base">{boxConfigs.some(c => c.id === d.id) ? 'Edit box' : 'New box'}</h3>
                <button onClick={() => setBoxDraft(null)} className="text-white/80 hover:text-white text-2xl leading-none">&times;</button>
              </div>
              <div className="p-5 space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <label><span className={lbl}># of identical boxes</span><input type="number" min={1} value={d.count} onChange={e => patchBoxDraft({ count: Math.max(1, Number(e.target.value) || 1) })} className={cin} /></label>
                  <label><span className={lbl}>Weight / box (lb)</span><input type="number" min={0} value={d.weightLb || ''} placeholder="0" onChange={e => patchBoxDraft({ weightLb: Math.max(0, Number(e.target.value) || 0) })} className={cin} /></label>
                  <label className="col-span-2"><span className={lbl}>Dimensions L × W × H (in)</span>
                    <div className="flex items-center gap-1">
                      <input type="number" min={0} value={d.lengthIn || ''} placeholder="L" onChange={e => patchBoxDraft({ lengthIn: Number(e.target.value) || 0 })} className={cin} />
                      <span className="text-gray-400">×</span>
                      <input type="number" min={0} value={d.widthIn || ''} placeholder="W" onChange={e => patchBoxDraft({ widthIn: Number(e.target.value) || 0 })} className={cin} />
                      <span className="text-gray-400">×</span>
                      <input type="number" min={0} value={d.heightIn || ''} placeholder="H" onChange={e => patchBoxDraft({ heightIn: Number(e.target.value) || 0 })} className={cin} />
                    </div>
                  </label>
                </div>

                <div>
                  <span className={lbl}>What&apos;s in this box <span className="text-gray-400">(add more than one item for a mixed box)</span></span>
                  <div className="space-y-2">
                    {d.contents.map((c, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <select value={c.sku} onChange={e => patchBoxItem(idx, { sku: e.target.value })} className={cin + ' flex-1'}>
                          <option value="">— choose item —</option>
                          {plan.map(r => <option key={r.sku} value={r.sku}>{r.sku} — {r.description} ({remainingUnitsForSku(r.sku, r.shippedUnits)} left)</option>)}
                        </select>
                        <input type="number" min={0} value={c.units || ''} placeholder="units" onChange={e => patchBoxItem(idx, { units: Math.max(0, Number(e.target.value) || 0) })} className={cin + ' w-24 text-right'} />
                        <button onClick={() => removeBoxItem(idx)} className="text-gray-300 hover:text-red-500 text-lg leading-none">×</button>
                      </div>
                    ))}
                  </div>
                  <button onClick={addBoxItem} className="mt-2 text-xs font-semibold text-violet-600 hover:underline">+ Add item to this box</button>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-gray-100">
                  <span className="text-xs text-gray-500">{d.count} × {unitsEach} = <strong>{d.count * unitsEach} units</strong>{d.weightLb ? `, ${(d.count * d.weightLb).toLocaleString()} lb total` : ''}</span>
                  <div className="flex gap-2">
                    <button onClick={() => setBoxDraft(null)} className="text-sm font-medium text-gray-600 px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200">Cancel</button>
                    <button onClick={saveBox} className="text-sm font-semibold text-white px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700">Save box</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── Close-out modal ─────────────────────────────────────────── */}
      {closeout && activeItem && o && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-start justify-center overflow-y-auto p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl my-6">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <div>
                <h2 className="text-base font-bold text-[#1A1D2E]">Close out & move to shipments</h2>
                <p className="text-xs text-gray-500">{o.order_number} · PO {o.po_number || '—'} · {st.name}</p>
              </div>
              <button onClick={() => setCloseout(false)} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>

            <div className="p-5 space-y-5">
              {/* Signed docs */}
              <div>
                <div className="text-sm font-semibold text-[#1A1D2E] mb-2">Signed documents</div>
                <div className="grid grid-cols-2 gap-3">
                  <label className={`flex flex-col items-start gap-1 border rounded-xl p-3 cursor-pointer ${coSlipUrl ? 'border-emerald-300 bg-emerald-50/50' : 'border-gray-200'}`}>
                    <span className="text-xs font-semibold">Signed Packing List <span className="text-red-500">*</span></span>
                    <span className="text-[11px] text-gray-500">{coSlipUrl ? '✓ Uploaded' : coBusy === 'slip' ? 'Uploading…' : 'PDF or photo'}</span>
                    <input type="file" accept="image/*,application/pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadDoc(f, 'slip') }} />
                  </label>
                  {needBolDoc && (
                    <label className={`flex flex-col items-start gap-1 border rounded-xl p-3 cursor-pointer ${coBolUrl ? 'border-emerald-300 bg-emerald-50/50' : 'border-gray-200'}`}>
                      <span className="text-xs font-semibold">Signed BOL <span className="text-red-500">*</span></span>
                      <span className="text-[11px] text-gray-500">{coBolUrl ? '✓ Uploaded' : coBusy === 'bol' ? 'Uploading…' : 'PDF or photo'}</span>
                      <input type="file" accept="image/*,application/pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadDoc(f, 'bol') }} />
                    </label>
                  )}
                </div>
              </div>

              {/* Photos */}
              <div>
                <div className="text-sm font-semibold text-[#1A1D2E] mb-2">Shipment photos</div>
                <div className="grid grid-cols-3 gap-3">
                  {photoSlots.map(slot => {
                    const shot = coPhotos.find(p => p.type === slot.type)
                    return (
                      <label key={slot.type} className={`relative flex flex-col items-center justify-center gap-1 border rounded-xl h-24 cursor-pointer overflow-hidden ${shot ? 'border-emerald-300' : 'border-dashed border-gray-300'}`}>
                        {shot ? <img src={shot.url} alt={slot.label} className="absolute inset-0 w-full h-full object-cover" /> : <span className="text-lg text-gray-300">＋</span>}
                        <span className={`relative text-[10px] text-center px-1 ${shot ? 'text-white bg-black/40 rounded absolute bottom-1' : 'text-gray-500'}`}>{slot.label}{slot.req && !shot ? ' *' : ''}</span>
                        <input type="file" accept="image/*" capture="environment" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadPhoto(f, slot.type) }} />
                      </label>
                    )
                  })}
                </div>
                {coBusy === 'photo' && <p className="text-[11px] text-gray-500 mt-1">Uploading photo…</p>}
              </div>

              {/* AI summary */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-sm font-semibold text-[#1A1D2E]">AI shipment summary <span className="text-red-500">*</span></div>
                  <button onClick={genSummary} disabled={coBusy === 'ai' || coPhotos.length === 0} className={`${btn} bg-indigo-600 text-white border-indigo-600`}>{coBusy === 'ai' ? 'Analyzing…' : coSummary ? 'Regenerate' : '✨ Generate summary'}</button>
                </div>
                {coSummary
                  ? <textarea value={coSummary} onChange={e => setCoSummary(e.target.value)} className="w-full text-xs border border-gray-200 rounded-lg p-3 h-28" />
                  : <p className="text-[11px] text-gray-400">Add photos, then generate an AI review of the shipment condition for the record.</p>}
              </div>
            </div>

            <div className="flex items-center justify-between px-5 py-4 border-t border-gray-100 bg-gray-50 rounded-b-2xl">
              <button onClick={() => setCloseout(false)} className={`${btn} bg-white border-gray-300`}>Cancel</button>
              <div className="flex items-center gap-2">
                {!willCompleteOrder && !shortMode && (
                  <button onClick={() => setShortMode(true)} disabled={!canConfirm || !!coBusy}
                    title="Use this when we shipped everything we had and the customer is not expecting the balance. Closes the order and records the shortfall against the ordered quantity."
                    className={`${btn} bg-white border-gray-300 text-gray-700`}>Short ship &mdash; close the order</button>
                )}
                {!willCompleteOrder && shortMode && (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <input value={shortReason} onChange={e => setShortReason(e.target.value)}
                      placeholder="Why short? e.g. only 488 cases on hand"
                      className="px-2 py-1.5 rounded-lg border border-gray-300 text-sm min-w-[18rem]" />
                    <button onClick={() => { setShortMode(false); confirmMove(false, true, shortReason) }}
                      disabled={!canConfirm || !!coBusy || !shortReason.trim()}
                      title="Closes the order. Ordered quantity stays as it was, the difference is recorded as short so fill rate stays accurate."
                      className={`${btn} bg-amber-600 text-white border-amber-600`}>Confirm short close</button>
                    <button onClick={() => { setShortMode(false); setShortReason('') }}
                      className={`${btn} bg-white border-gray-300 text-gray-700`}>Cancel</button>
                  </span>
                )}
                <button onClick={() => confirmMove(true)} disabled={!canConfirm || !!coBusy} title="Records this shipment's details and deducts inventory, but keeps the order on the Shipping Queue as 'Partially Shipped' so the remaining balance can still be shipped." className={`${btn} bg-white border-emerald-600 text-emerald-700`}>{coBusy === 'partial' ? 'Saving…' : '\uD83D\uDCE6 Save partial — keep order open'}</button>
                <button onClick={() => confirmMove(false)} disabled={!canConfirm || !!coBusy} title={willCompleteOrder ? "Every line reaches its ordered quantity with this shipment — this will mark the order Shipped and move it off the queue." : "Records this shipment and its own invoice for just what's shipping now — the order stays on the Shipping Queue as 'Partially Shipped' with the remaining balance still to ship."} className={`${btn} ${canConfirm ? (willCompleteOrder ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-amber-500 text-white border-amber-500') : 'bg-gray-200 border-gray-200 text-gray-400'}`}>{coBusy === 'move' ? 'Shipping…' : willCompleteOrder ? '\u2705 Ship Full — confirm & move to shipments' : '📦 Ship Partial'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
