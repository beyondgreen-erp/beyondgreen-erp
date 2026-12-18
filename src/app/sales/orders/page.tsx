'use client'
import ShareLink from '@/components/ShareLink'
import { useItemDeepLink } from '@/components/useItemDeepLink'
export const dynamic = 'force-dynamic'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'
import { LINE_STATUSES } from '@/lib/lineStatus'
import { buildCaseLabels, loadBarcodePng, caseContent, type CaseLabel } from '@/lib/shipping/labels'
import { needsPartNumber, PART_NUMBER_APPROVERS } from '@/lib/partNumber'
import { useMultiSelect } from '@/hooks/useMultiSelect'
import BulkActionBar from '@/components/BulkActionBar'
import ExportButton from '@/components/ExportButton'
import { WorkflowProgressBar } from '@/components/WorkflowMover'
import { onStatusChange, undoFlow, logActivity, shipOrder, type OrderStatus, type ShipLineInput } from '@/lib/orderFlow'
import UndoToast from '@/components/UndoToast'
import Comments from '@/components/Comments'
import FileUpload from '@/components/FileUpload'
import CustomerProofPanel from '@/components/CustomerProofPanel'
import InventoryCheckModal from '@/components/InventoryCheckModal'
import { statusColor } from '@/lib/statusColors'
import PortalOrderBanner, { portalAccountsFor } from '@/components/PortalOrderBanner'
import { generateOrderPDF, generatePackingSlip, type PDFLine, type PDFOrder, type PDFCustomer } from '@/lib/pdfHelpers'
import BomEditor from '@/app/sales/inventory/BomEditor'
import PoExtractUpload from '@/components/PoExtractUpload'
import WalmartBoard from '@/components/WalmartBoard'
import CivilDoodyOrders from '@/components/CivilDoodyOrders'
import { orderDisplayName } from '@/lib/orderName'
import { conversionFactor, normalizeUom, uomOptions } from '@/lib/uom'
import ItemHistory from '@/components/ItemHistory'
import { usePointerDnd } from '@/lib/usePointerDnd'

// Shipment log shown on the order itself: every partial that has gone out, what it
// carried, and its documents. The order is not complete until the balance is zero.
function OrderShipmentLog({ orderId, currentUserEmail }: { orderId: string; currentUserEmail: string }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [ships, setShips] = useState<Record<string, unknown>[]>([])
  const [units, setUnits] = useState<Record<string, number>>({})
  const [tot, setTot] = useState({ ordered: 0, shipped: 0 })
  const [openDocs, setOpenDocs] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data: sh } = await sb.from('shipments')
      .select('id, shipment_number, ship_date, carrier, tracking_number, status, total_value, invoice_number')
      .eq('sales_order_id', orderId).order('created_at')
    const rows = (sh ?? []) as Record<string, unknown>[]
    setShips(rows)
    if (rows.length) {
      const { data: sl } = await sb.from('shipment_lines').select('shipment_id, qty_shipped').in('shipment_id', rows.map(r => String(r.id)))
      setUnits(((sl ?? []) as Record<string, unknown>[]).reduce((a: Record<string, number>, r) => {
        const k = String(r.shipment_id); a[k] = (a[k] || 0) + (Number(r.qty_shipped) || 0); return a
      }, {}))
    }
    const { data: ol } = await sb.from('sales_order_lines').select('quantity, quantity_shipped').eq('sales_order_id', orderId)
    const rowsL = (ol ?? []) as Record<string, unknown>[]
    setTot({
      ordered: rowsL.reduce((s, l) => s + (Number(l.quantity) || 0), 0),
      shipped: rowsL.reduce((s, l) => s + (Number(l.quantity_shipped) || 0), 0),
    })
  }, [sb, orderId])
  useEffect(() => { load() }, [load])

  const remaining = Math.max(0, tot.ordered - tot.shipped)
  const pct = tot.ordered > 0 ? Math.min(100, Math.round((tot.shipped / tot.ordered) * 100)) : 0

  return (
    <div className="pt-4 border-t border-[#E4E6EE]">
      <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-3">
        Shipment log{ships.length > 0 ? ` · ${ships.length}` : ''}
      </p>
      <div className="rounded-xl border border-[#E4E6EE] bg-[#F9FAFC] px-4 py-3 mb-3">
        <div className="flex items-baseline justify-between gap-3 mb-2">
          <span className="text-xs text-gray-500"><b className="text-[#1A1D2E] text-sm">{tot.shipped.toLocaleString()}</b> of {tot.ordered.toLocaleString()} units shipped</span>
          <span className={`text-xs font-semibold ${remaining > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>
            {remaining > 0 ? `${remaining.toLocaleString()} still to fulfill` : 'Fully fulfilled'}
          </span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-[#E4E6EE] overflow-hidden">
          <div className={`h-full rounded-full ${remaining > 0 ? 'bg-amber-400' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
      {ships.length === 0 ? (
        <p className="text-xs text-gray-400">No shipments recorded yet. Move the order to Ready to Ship to record one.</p>
      ) : (
        <div className="space-y-2">
          {ships.map((s, i) => {
            const id = String(s.id)
            const isFinal = String(s.status ?? '') === 'Shipped'
            return (
              <div key={id} className="rounded-xl border border-[#E4E6EE] bg-white overflow-hidden">
                <div className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-[#1A1D2E]">Shipment {i + 1}{remaining === 0 ? ` of ${ships.length}` : ''}</span>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${isFinal ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-violet-50 text-violet-700 border-violet-200'}`}>
                        {isFinal ? 'Final' : 'Partial'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      {String(s.ship_date ?? 'no date')}
                      {s.carrier ? ` · ${String(s.carrier)}` : ''}
                      {s.tracking_number ? ` · ${String(s.tracking_number)}` : ''}
                      {units[id] ? ` · ${units[id].toLocaleString()} units` : ''}
                      {s.total_value ? ` · $${Number(s.total_value).toLocaleString()}` : ''}
                    </p>
                  </div>
                  <button type="button" onClick={() => setOpenDocs(openDocs === id ? null : id)}
                    className="shrink-0 text-[11px] px-2.5 py-1 rounded-lg border border-[#E4E6EE] text-[#6B7280] hover:text-[#1A1D2E]">
                    {openDocs === id ? 'Hide documents' : 'Documents'}
                  </button>
                </div>
                {openDocs === id && (
                  <div className="border-t border-[#EEF0F4] bg-[#FAFBFD] px-4 py-3 space-y-4">
                    {[
                      { rt: 'shipment_bol', label: 'Bill of Lading' },
                      { rt: 'shipment_packing_list', label: 'Packing list' },
                      { rt: 'shipment_labels', label: 'Case / pallet labels' },
                      { rt: 'shipment_pod', label: 'Proof of delivery' },
                      { rt: 'shipment_other', label: 'Other documents' },
                    ].map(d => (
                      <div key={d.rt}>
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">{d.label}</label>
                        <FileUpload supabase={sb} recordType={d.rt} recordId={id} currentUserEmail={currentUserEmail} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}


// Secondary confirmation shown when an order reaches Ready to Ship: is this the
// whole order or a partial? A partial keeps the order on the pipeline with the
// balance visible, and can be repeated as many times as it takes.
function PartialShipDialog({ order, onClose, onDone }: { order: { id: string; number: string; customer: string; carrier: string | null }; onClose: () => void; onDone: (m: string, u?: unknown) => void }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [step, setStep] = useState<'ask' | 'form'>('ask')
  const [rows, setRows] = useState<ShipLineInput[]>([])
  const [past, setPast] = useState<{ n: number; date: string; units: number }[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [f, setF] = useState({ carrier: order.carrier || '', tracking: '', date: new Date().toISOString().split('T')[0], notes: '' })

  useEffect(() => {
    let alive = true
    ;(async () => {
      const { data } = await sb.from('sales_order_lines')
        .select('id, sku, description, quantity, quantity_shipped, unit_price, unit_of_measure')
        .eq('sales_order_id', order.id).order('line_number')
      if (!alive) return
      setRows(((data ?? []) as Record<string, unknown>[]).map(l => ({
        id: String(l.id), sku: (l.sku as string) ?? null, description: (l.description as string) ?? null,
        unit_price: Number(l.unit_price) || 0, unit_of_measure: (l.unit_of_measure as string) ?? null,
        quantity: Number(l.quantity) || 0, quantity_shipped: Number(l.quantity_shipped) || 0, qtyToShip: 0,
      })))
      const { data: sh } = await sb.from('shipments')
        .select('id, ship_date, shipment_number').eq('sales_order_id', order.id).order('created_at')
      const ids = ((sh ?? []) as Record<string, unknown>[]).map(x => String(x.id))
      let counts: Record<string, number> = {}
      if (ids.length) {
        const { data: sl } = await sb.from('shipment_lines').select('shipment_id, qty_shipped').in('shipment_id', ids)
        counts = ((sl ?? []) as Record<string, unknown>[]).reduce((a: Record<string, number>, r) => {
          const k = String(r.shipment_id); a[k] = (a[k] || 0) + (Number(r.qty_shipped) || 0); return a
        }, {})
      }
      if (!alive) return
      setPast(((sh ?? []) as Record<string, unknown>[]).map((x, i) => ({
        n: i + 1, date: String(x.ship_date ?? ''), units: counts[String(x.id)] || 0,
      })))
    })()
    return () => { alive = false }
  }, [sb, order.id])

  const outstanding = rows.reduce((s, r) => s + Math.max(0, r.quantity - r.quantity_shipped), 0)
  const ordered = rows.reduce((s, r) => s + r.quantity, 0)
  const now = rows.reduce((s, r) => s + (r.qtyToShip || 0), 0)
  const left = Math.max(0, outstanding - now)

  function setQty(id: string, v: string) {
    setRows(p => p.map(r => r.id === id ? { ...r, qtyToShip: Math.max(0, Math.min(Math.max(0, r.quantity - r.quantity_shipped), Number(v) || 0)) } : r))
  }

  async function go() {
    if (now <= 0) { setErr('Enter a quantity on at least one line.'); return }
    setErr(''); setBusy(true)
    const r = await shipOrder(order.id, rows, { carrier: f.carrier, trackingNumber: f.tracking, shipDate: f.date, notes: f.notes })
    setBusy(false)
    if (!r.success) { setErr(r.message); return }
    onDone(r.message, (r as { undoData?: unknown }).undoData); onClose()
  }

  const inp = 'w-full bg-white border border-[#E4E6EE] focus:border-[#3B6FE0] rounded-lg px-3 py-2 text-sm focus:outline-none'

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto p-4" style={{ background: 'rgba(26,32,53,0.55)' }}>
      <div className="relative w-full max-w-[720px] my-8 bg-white rounded-2xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        <div className="shrink-0 px-6 py-4 bg-[#0F7A5A] text-white">
          <p className="text-[10px] uppercase tracking-wider text-white/70">Ready to ship</p>
          <h2 className="text-lg font-semibold">{order.number}</h2>
          {order.customer && <p className="text-white/80 text-xs">{order.customer}</p>}
        </div>

        {step === 'ask' ? (
          <div className="px-6 py-7">
            <p className="text-sm font-medium text-[#1A1D2E] mb-1">Is this the complete order, or a partial shipment?</p>
            <p className="text-xs text-gray-500 mb-5">{outstanding.toLocaleString()} of {ordered.toLocaleString()} units are still outstanding.</p>
            {past.length > 0 && (
              <div className="mb-5 rounded-xl border border-[#E4E6EE] bg-[#F9FAFC] px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-2">Already shipped</p>
                {past.map(x => (
                  <p key={x.n} className="text-xs text-gray-600">Shipment {x.n} — {x.date || 'no date'} — {x.units.toLocaleString()} units</p>
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button type="button" disabled={outstanding === 0}
                onClick={() => { setRows(p => p.map(r => ({ ...r, qtyToShip: Math.max(0, r.quantity - r.quantity_shipped) }))); setStep('form') }}
                className="text-left rounded-xl border-2 border-[#037F4C] bg-emerald-50 hover:bg-emerald-100 px-4 py-4 disabled:opacity-40">
                <span className="block text-sm font-semibold text-[#037F4C]">Complete shipment</span>
                <span className="block text-xs text-gray-600 mt-1">All {outstanding.toLocaleString()} remaining units ship now. The order closes.</span>
              </button>
              <button type="button" disabled={outstanding === 0} onClick={() => setStep('form')}
                className="text-left rounded-xl border-2 border-violet-400 bg-violet-50 hover:bg-violet-100 px-4 py-4 disabled:opacity-40">
                <span className="block text-sm font-semibold text-violet-700">Partial shipment</span>
                <span className="block text-xs text-gray-600 mt-1">Enter what ships today. The balance stays on the Order Pipeline.</span>
              </button>
            </div>
            <button onClick={onClose} className="mt-5 text-xs text-gray-500 hover:text-[#1A1D2E] underline">Not shipping yet</button>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              <div className="border border-[#E4E6EE] rounded-xl overflow-hidden">
                <div className="grid grid-cols-[1fr_5rem_5rem_5rem_6rem] gap-2 px-3 py-2 bg-[#F5F6FA] text-[10px] font-semibold text-gray-500 uppercase">
                  <span>Item</span><span className="text-right">Ordered</span><span className="text-right">Shipped</span><span className="text-right">Remaining</span><span className="text-right">Ship now</span>
                </div>
                <div className="divide-y divide-[#F0F1F5]">
                  {rows.map(r => {
                    const rem = Math.max(0, r.quantity - r.quantity_shipped)
                    return (
                      <div key={r.id} className="grid grid-cols-[1fr_5rem_5rem_5rem_6rem] gap-2 items-center px-3 py-2">
                        <span className="text-xs truncate">{r.sku || r.description || 'Item'}</span>
                        <span className="text-right text-xs text-gray-500">{r.quantity.toLocaleString()}</span>
                        <span className="text-right text-xs text-gray-500">{r.quantity_shipped.toLocaleString()}</span>
                        <span className={`text-right text-xs font-medium ${rem > 0 ? 'text-amber-600' : 'text-gray-300'}`}>{rem.toLocaleString()}</span>
                        <input type="number" min={0} max={rem} value={r.qtyToShip} disabled={rem === 0}
                          onChange={e => setQty(r.id, e.target.value)}
                          className="w-full border border-[#E4E6EE] rounded-lg px-2 py-1.5 text-sm text-right disabled:bg-[#F5F6FA]" />
                      </div>
                    )
                  })}
                </div>
                <div className="flex justify-between px-3 py-2 bg-[#F5F6FA] text-xs">
                  <span className="text-gray-500">Shipping now <b className="text-[#1A1D2E]">{now.toLocaleString()}</b> units</span>
                  <span className={left > 0 ? 'text-amber-700 font-semibold' : 'text-emerald-700 font-semibold'}>
                    {left > 0 ? `${left.toLocaleString()} will stay open` : 'Completes the order'}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div><label className="block text-xs text-gray-400 mb-1">Carrier</label><input value={f.carrier} onChange={e => setF(p => ({ ...p, carrier: e.target.value }))} className={inp} /></div>
                <div><label className="block text-xs text-gray-400 mb-1">Tracking / BOL</label><input value={f.tracking} onChange={e => setF(p => ({ ...p, tracking: e.target.value }))} className={inp} /></div>
                <div><label className="block text-xs text-gray-400 mb-1">Ship date</label><input type="date" value={f.date} onChange={e => setF(p => ({ ...p, date: e.target.value }))} className={inp} /></div>
              </div>
              <div><label className="block text-xs text-gray-400 mb-1">Notes</label><input value={f.notes} onChange={e => setF(p => ({ ...p, notes: e.target.value }))} className={inp} placeholder="Pallets, seal numbers, reason for the split" /></div>
            </div>
            <div className="shrink-0 px-6 py-4 border-t border-[#E4E6EE] bg-white">
              {err && <p className="text-red-600 text-xs mb-2">{err}</p>}
              <div className="flex justify-end gap-2">
                <button onClick={onClose} className="text-sm px-4 py-2 rounded-lg border border-[#E4E6EE] text-gray-600">Cancel</button>
                <button onClick={go} disabled={busy || now <= 0} className="text-sm px-4 py-2 rounded-lg bg-[#037F4C] text-white font-semibold disabled:opacity-50">
                  {busy ? 'Recording...' : left > 0 ? 'Record partial shipment' : 'Record complete shipment'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}


// ── Types ──────────────────────────────────────────────────────────────────
interface SalesOrder {
  id: string
  order_number: string
  status: string
  notes: string | null
  po_number: string | null
  monday_item_id: string | null
  order_section: string | null
  board_position?: number | null
  facility: string | null
  carrier: string | null
  order_date: string | null
  production_start: string | null
  estimated_completion: string | null
  ship_date: string | null
  required_ship_date: string | null
  customer_id: string | null
  customer_email: string | null
  customer_phone: string | null
  shipping_address: string | null
  billing_address: string | null
  additional_comments: string | null
  purchase_order_url: string | null
  packing_slip_url: string | null
  bol: string | null
  total_amount: number | null
  total: number | null
  subtotal: number | null
  terms?: string | null
  payment_terms?: string | null
  fob?: string | null
  sales_rep?: string | null
  client_portal_visible?: boolean | null
  client_portal_name?: string | null
  lead_time_days?: number | null
  ack_sent_at?: string | null
  ack_sent_by?: string | null
  broker_cost?: number | null
  broker_commission_basis?: string | null
  broker_commission_paid?: boolean | null
  broker_commission_status?: string | null
  customer?: { id: string; company_name: string; email?: string | null; phone?: string | null; city?: string | null; state?: string | null } | null
}

interface OrderLine {
  id: string
  sales_order_id: string | null
  product_id: string | null
  sku: string | null
  description: string | null
  added_details: string | null
  quantity: number
  completed_qty: number | null
  quantity_shipped: number | null
  qty_per_case: number | null
  unit_of_measure: string | null
  uom_factor: number | null
  uom_factor_override: boolean | null
  qty_base: number | null
  partial_ack: boolean | null
  unit_price: number
  packaging: string | null
  production_status: string | null
  sku_flagged: boolean | null
  line_number: number | null
  stock_item?: boolean | null
  stock_qty?: number | null
}

interface Product { id: string; sku: string; product_name: string; unit_cost: number | null; wholesale_price: number | null; msrp: number | null; unit_of_measure: string | null; our_part_number: string | null; supplier_part_number: string | null; pieces_per_pack?: number | null; packs_per_case?: number | null; cases_per_pallet?: number | null; case_qty?: number | null }
interface Customer { id: string; company_name: string }

// ── Constants ──────────────────────────────────────────────────────────────
const SECTIONS = ['Make To Stock','Private Label','Straw Orders','Customer DropShip','Injection Molding','Paper Products','Outsourced']
const SECTION_TABS = ['All', ...SECTIONS]
// Custom printed bag orders placed online (byndgrn.com Shopify). They live on their own
// "Online Custom Bags" tab, like Chewy, and are kept off All Orders.
const ONLINE_CUSTOM_SECTION = 'Online Custom Bags'
const SECTION_COLORS: Record<string,string> = { 'Walmart':'#0071CE','Chewy':'#1C49C2','Online Custom Bags':'#0E7490','Make To Stock':'#037f4c','Private Label':'#784bd1','Straw Orders':'#ff6d3b','Customer DropShip':'#216edf','Injection Molding':'#bb3354','Paper Products':'#cab641','Outsourced':'#7e3b8a' }
const STATUSES = [
  'Pending','Pending Lead Time','Confirmed','Awaiting BOM Components',
  'Production Queue','In Production','QC','Ready for Packing List',
  'Ready to Ship','Ready at Will Call',
  'Partially Shipped','Ready for Invoice','Shipped','Completed',
  'On Hold','Cancelled','Closed',
]

/**
 * A finished good cannot be built, costed or scheduled without a BOM, so an order line for one
 * that has none is a gap someone has to close before production sees it.
 *
 * 'warn' flags the line and makes you confirm on save; 'block' refuses the save outright. We run
 * on 'warn' while coverage is still being filled in from the collection sheet - on the day this
 * was written only 13 of 204 finished goods had a BOM, and blocking would have stopped roughly
 * nine orders in ten. Change the one word below to 'block' once the sheet is back and imported.
 */
const BOM_GATE: 'warn' | 'block' = 'warn'

/** What Inventory counts as a finished good - wider than the single 'Finished Goods' category. */
const FINISHED_CATEGORY_VALUES = ['Finished Goods', 'Finished Products', 'Bags', 'Wraps', 'Molded Fiber']

/** Work-order chips: one per production board the order is on (cutlery, straws, bags, molding). */
function RouteChips({ routes }: { routes?: { board: string; route: string; wo_code: string | null; wo_status: string | null; target: number; made: number }[] }) {
  if (!routes || !routes.length) return null
  const done = (s: string | null) => ['Complete', 'Completed', 'Closed'].includes(s || '')
  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {routes.map((r, i) => {
        const pct = r.target > 0 ? Math.min(100, Math.round(r.made / r.target * 100)) : 0
        const short = r.board.replace(' Production', '')
        return (
          <a key={i} href={r.route} onClick={e => e.stopPropagation()} title={`${r.board}: ${r.wo_code || 'work order'} is ${r.wo_status || 'open'}${r.target ? `, ${r.made.toLocaleString()} of ${r.target.toLocaleString()} made` : ''}`}
            className={`text-[10px] px-1.5 py-0.5 rounded border font-mono whitespace-nowrap ${done(r.wo_status) ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-indigo-500/10 text-indigo-600 border-indigo-500/20'}`}>
            {short}: {r.wo_code || 'WO'}{r.target > 0 ? ` ${pct}%` : ''}
          </a>
        )
      })}
    </div>
  )
}

// Statuses a user may NOT set by hand from the Sales Orders screen.
//
// These three are outcomes, not choices: they are reached by actually shipping an
// order (which writes a shipment, deducts inventory and raises an invoice), never by
// picking them from a dropdown. Setting them by hand skipped all of that and silently
// filed the order as finished — an order set to Completed drops off the active board
// into the completed list, which is how SO 31670 appeared to vanish.
//
// STATUSES itself is unchanged: it still drives the filter dropdown, the color map
// and the display of orders that already hold one of these values.
const LOCKED_STATUSES = ['Ready for Invoice', 'Shipped', 'Completed'] as const
const isLockedStatus = (s: string) => (LOCKED_STATUSES as readonly string[]).includes(s)

// What the editable dropdowns offer. An order that already carries a locked status
// keeps showing it (prepended below) so nothing is silently rewritten on save.
const SELECTABLE_STATUSES = STATUSES.filter(s => !isLockedStatus(s))

const STATUS_COLORS: Record<string,string> = {
  Pending:             'bg-[#F3F4F6] text-gray-600 border-[#E4E6EE]',
  Confirmed:           'bg-blue-500/15 text-blue-400 border-blue-500/20',
  'Production Queue':  'bg-orange-500/15 text-orange-500 border-orange-500/20',
  'In Production':     'bg-amber-500/15 text-amber-500 border-amber-500/20',
  QC:                  'bg-violet-500/15 text-violet-500 border-violet-500/20',
  'Ready to Ship':     'bg-teal-500/15 text-teal-400 border-teal-500/20',
  Shipped:             'bg-emerald-500/15 text-emerald-400 border-emerald-500/20',
  'On Hold':           'bg-red-500/15 text-red-400 border-red-500/20',
  'Partially Shipped': 'bg-violet-500/15 text-violet-400 border-violet-500/20',
  'Pending Lead Time': 'bg-amber-500/15 text-amber-500 border-amber-500/20',
  'Ready for Packing List': 'bg-cyan-500/15 text-cyan-500 border-cyan-500/20',
  'Ready for Invoice': 'bg-indigo-500/15 text-indigo-500 border-indigo-500/20',
  Completed:           'bg-emerald-500/15 text-emerald-500 border-emerald-500/20',
  Closed:              'bg-[#F3F4F6] text-gray-500 border-[#E4E6EE]',
}
const fmt$ = (n: number | null | undefined) =>
  n == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n)
const fmtD = (d: string | null) =>
  d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'
const inp = 'w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 transition'

interface PortalClient { id: string; customer_id: string | null; company_name: string | null; name: string | null; email: string | null; approved_at?: string | null; last_login_at?: string | null }
function portalCustomerOptions(portals: PortalClient[]): { customer_id: string; label: string }[] {
  const seen = new Set<string>(); const out: { customer_id: string; label: string }[] = []
  for (const p of portals) { if (!p.customer_id || seen.has(p.customer_id)) continue; seen.add(p.customer_id); out.push({ customer_id: p.customer_id, label: p.company_name || p.name || p.email || 'Client' }) }
  return out.sort((a, b) => a.label.localeCompare(b.label))
}

// ── Helpers ────────────────────────────────────────────────────────────────
function isChewyOrder(o: SalesOrder): boolean {
  const sec = o.order_section ?? ''
  const cust = (o.customer?.company_name ?? '').trim().toLowerCase()
  return sec === 'Chewy' || cust === 'chewy'
}
function isOnlineCustomOrder(o: SalesOrder): boolean {
  return (o.order_section ?? '') === ONLINE_CUSTOM_SECTION
}
function orderCustomerName(o: SalesOrder): string {
  const typed = (o.notes ?? '').trim()
  if (typed) return typed.split('|')[0].trim()
  if (o.customer?.company_name) return o.customer.company_name
  return (o.order_number ?? '').split('|')[0].trim()
}
function orderRef(o: SalesOrder): string | null {
  const notes = o.notes ?? ''
  const parts = notes.split('|')
  return parts.length > 1 ? parts.slice(1).join('|').trim() : null
}
// Full order name for the board/table title: the whole typed name (kept intact, not split on "|").
function orderTitle(o: SalesOrder): string {
  // Composed board/table name: linked customer · PO # · Ship City (fallbacks handled in helper).
  return orderDisplayName(o)
}
function orderValue(o: SalesOrder): number {
  // total_amount is an old imported column that defaults to 0, so a plain ?? chain always picked it
  // and a total typed on the order never showed. Use the first figure that is actually set.
  const pick = [o.total, o.total_amount, o.subtotal].find(v => v != null && Number(v) > 0)
  return pick != null ? Number(pick) : 0
}
// Ship-date urgency: within 7 days -> amber→red gradient; past due -> overdue (blink + critical banner).
function shipUrgency(o: SalesOrder): { level: 'overdue' | 'soon'; days: number } | null {
  const d = (o as any).required_ship_date || (o as any).ship_date
  if (!d) return null
  const t = new Date(); t.setHours(0, 0, 0, 0)
  const ship = new Date(String(d) + 'T00:00:00'); if (isNaN(ship.getTime())) return null
  const days = Math.round((ship.getTime() - t.getTime()) / 86400000)
  if (days < 0) return { level: 'overdue', days }
  if (days <= 7) return { level: 'soon', days }
  return null
}
function urgencyStyle(u: { level: string; days: number } | null): React.CSSProperties {
  if (!u) return {}
  if (u.level === 'overdue') return { background: 'rgba(226,68,92,0.14)', borderLeft: '4px solid #E2445C' }
  const frac = Math.max(0, Math.min(1, u.days / 7)) // 1 => 7 days out (amber), 0 => due today (red)
  const hue = 45 * frac
  return { background: `hsla(${hue}, 92%, 50%, 0.13)`, borderLeft: `4px solid hsl(${hue}, 90%, 48%)` }
}
// Ship-date cell coloring (row itself stays neutral): green before the date, yellow on the
// date, red once it has passed, and blue with a prompt when no ship date has been entered.
function shipDateVisual(o: SalesOrder): { cls: string; emoji?: string; title: string } {
  const d = (o as any).required_ship_date || (o as any).ship_date
  if (!d) return { cls: 'bg-blue-50 text-blue-700 border-blue-300', emoji: '❓', title: 'No ship date yet — click to set one' }
  const t = new Date(); t.setHours(0, 0, 0, 0)
  const ship = new Date(String(d) + 'T00:00:00')
  if (isNaN(ship.getTime())) return { cls: 'bg-blue-50 text-blue-700 border-blue-300', emoji: '❓', title: 'No ship date yet — click to set one' }
  const days = Math.round((ship.getTime() - t.getTime()) / 86400000)
  if (days > 0) return { cls: 'bg-emerald-50 text-emerald-700 border-emerald-300', title: `Ships in ${days} day${days === 1 ? '' : 's'}` }
  if (days === 0) return { cls: 'bg-amber-50 text-amber-800 border-amber-400', title: 'Ships today' }
  return { cls: 'bg-red-50 text-red-700 border-red-300', title: `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} past ship date` }
}

function StatusBadge({ status }: { status: string }) {
  const c = statusColor(status)
  const pulse = status === 'Production Queue' || status === 'In Production' || status === 'QC'
  return (
    <span className="mon-pill" style={{ background: c.bg, color: c.fg }}>
      <span className={`w-1.5 h-1.5 rounded-full ${pulse ? 'animate-pulse' : ''}`} style={{ background: c.solid }} />
      {status}
    </span>
  )
}

function Stat({ label, value, c, sub }: { label: string; value: string; c?: string; sub?: string }) {
  return (
    <div className="mon-stat stat-card" style={c ? ({ ['--c']: c } as any) : undefined}>
      <p className="text-xs font-semibold text-gray-400">{label}</p>
      <p className="mon-stat-val mt-0.5">{value}</p>
      {sub && <p className="text-xs mt-0.5 text-gray-400">{sub}</p>}
    </div>
  )
}

// ── Inline SKU assignment ──────────────────────────────────────────────────
function SkuAssign({ lineId, onAssigned }: { lineId: string; onAssigned: (sku: string, productId: string | null) => void }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Product[]>([])
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (q.length < 1) { setResults([]); return }
    const t = setTimeout(async () => {
      const { data } = await sb.from('products').select('id,sku,product_name,unit_cost,wholesale_price,msrp,unit_of_measure,our_part_number,supplier_part_number,pieces_per_pack,packs_per_case,cases_per_pallet,case_qty').or(`sku.ilike.%${q}%,product_name.ilike.%${q}%`).limit(8)
      setResults((data ?? []) as Product[])
      setOpen(true)
    }, 200)
    return () => clearTimeout(t)
  }, [q, sb])

  useEffect(() => {
    function h(e: MouseEvent) { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  async function assign(p: Product) {
    await sb.from('sales_order_lines').update({ sku: p.sku, product_id: p.id, sku_flagged: false, description: p.product_name, unit_price: (p.wholesale_price ?? p.msrp ?? p.unit_cost) ?? 0 }).eq('id', lineId)
    onAssigned(p.sku, p.id)
    setQ(''); setOpen(false)
  }

  return (
    <div ref={ref} className="relative">
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search SKU…"
        onFocus={() => q && setOpen(true)}
        className="bg-[#F9FAFB] border border-amber-500/40 text-[#1A1D2E] placeholder-[#9CA3AF] rounded px-2 py-1 text-xs w-36 focus:outline-none focus:ring-1 focus:ring-amber-500 transition"/>
      {open && results.length > 0 && (
        <div className="absolute top-full left-0 mt-1 bg-white border border-[#E4E6EE] rounded-lg shadow-xl z-20 w-72 overflow-hidden">
          {results.map(p => (
            <button key={p.id} onMouseDown={() => assign(p)}
              className="w-full text-left px-3 py-2 text-xs border-b border-[#E4E6EE] last:border-0 hover:bg-[#F5F6FA] transition-colors">
              <span className="text-emerald-400 font-mono font-bold">{p.sku}</span>
              <span className="text-[#374151] ml-2">{p.product_name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Line items sub-table ───────────────────────────────────────────────────
function LinesTable({ orderId, onLineUpdated }: { orderId: string; onLineUpdated: () => void }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [lines, setLines] = useState<OrderLine[]>([])
  const [loading, setLoading] = useState(true)
  const [assigningId, setAssigningId] = useState<string | null>(null)
  const [splitLine, setSplitLine] = useState<OrderLine | null>(null)
  const [splitInv, setSplitInv] = useState<string>('0')
  const [splitBusy, setSplitBusy] = useState(false)

  const load = useCallback(async () => {
    const { data } = await sb.from('sales_order_lines').select('*').eq('sales_order_id', orderId).order('line_number', { ascending: true })
    setLines((data ?? []) as OrderLine[])
    setLoading(false)
  }, [sb, orderId])

  useEffect(() => { load() }, [load])

  // Units of this line already moved to inventory stock (new stock_qty col; legacy stock_item = whole line).
  const stockedOf = (l: OrderLine) => Number(l.stock_qty) || (l.stock_item ? (Number(l.quantity) || 0) : 0)
  async function postStockMovement(line: OrderLine, signed: number, note: string) {
    try {
      let pid = line.product_id
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (!pid && line.sku) { const { data: pf } = await sb.from('products').select('id').ilike('sku', line.sku).limit(1); pid = (pf?.[0] as any)?.id ?? null }
      const { data: au } = await sb.auth.getUser()
      const { error: pe } = await sb.rpc('inventory_post_movement', { p_product_id: pid, p_sku: line.sku || null, p_movement_type: 'stock', p_qty: signed, p_uom: line.unit_of_measure || null, p_ref_table: 'sales_order_lines', p_ref_id: line.id, p_note: note, p_created_by: au?.user?.email || null })
if (pe) alert('Stock was not posted: ' + pe.message)
    } catch { /* ledger posting is best-effort */ }
  }
  // Original ordered amount = what still ships (quantity) + what was pulled to inventory (stock_qty).
  const orderedTotalOf = (l: OrderLine) => (Number(l.quantity) || 0) + (Number(l.stock_qty) || 0)
  function openSplit(line: OrderLine) { setSplitLine(line); setSplitInv(String(Number(line.stock_qty) || 0)) }
  // Split a line into: ship now (quantity, which drives labels, packing, BOL and billing) and
  // move to inventory (stock_qty, added to on-hand and off the order). invQty is the inventory part.
  async function applySplit(line: OrderLine, invQtyRaw: number) {
    const orderedTotal = orderedTotalOf(line)
    const invQty = Math.max(0, Math.min(Number(invQtyRaw) || 0, orderedTotal))
    const shipQty = orderedTotal - invQty
    const curStock = Number(line.stock_qty) || 0
    const delta = invQty - curStock            // on-hand change (+ moves more to stock, - returns to order)
    setSplitBusy(true)
    const shippedSoFar = Number(line.quantity_shipped ?? line.completed_qty) || 0
    const clampedDone = Math.min(shippedSoFar, shipQty)
    await sb.from('sales_order_lines').update({
      quantity: shipQty, stock_qty: invQty, stock_item: shipQty <= 0,
      quantity_shipped: clampedDone, completed_qty: clampedDone,
    }).eq('id', line.id)
    if (delta !== 0) {
      const word = line.unit_of_measure || 'units'
      await postStockMovement(line, delta, delta > 0
        ? `Moved ${delta} ${word} to inventory stock (held in warehouse, off the order)`
        : `Returned ${-delta} ${word} from inventory stock back to the order`)
    }
    setLines(ls => ls.map(l => l.id === line.id ? { ...l, quantity: shipQty, stock_qty: invQty, stock_item: shipQty <= 0, quantity_shipped: clampedDone, completed_qty: clampedDone } : l))
    setSplitBusy(false); setSplitLine(null); onLineUpdated()
  }
  async function undoSplit(line: OrderLine) { await applySplit(line, 0) }
  async function setLineStatus(line: OrderLine, v: string) {
    const val = v || null
    setLines(ls => ls.map(l => l.id === line.id ? { ...l, production_status: val } : l))
    const { error } = await sb.from('sales_order_lines').update({ production_status: val }).eq('id', line.id)
    if (error) { setLines(ls => ls.map(l => l.id === line.id ? { ...l, production_status: line.production_status } : l)); alert('Could not save the status: ' + error.message) }
  }

  if (loading) return <tr><td colSpan={13} className="px-6 py-4 text-center text-gray-600 text-xs">Loading lines…</td></tr>
  if (lines.length === 0) return <tr><td colSpan={13} className="px-6 py-4 text-center text-gray-600 text-xs">No line items.</td></tr>

  return (
    <>
      {lines.map(line => {
        const qty = line.quantity ?? 0
        const done = line.completed_qty ?? line.quantity_shipped ?? 0
        const pct = qty > 0 ? Math.min(100, Math.round((done / qty) * 100)) : 0
        const stocked = stockedOf(line)
        return (
          <tr key={line.id} className={`border-b border-[#E4E6EE]/40 last:border-0 ${stockedOf(line) > 0 ? 'bg-amber-50' : 'bg-[#F0F2F7]'}`}>
            <td className="pl-12 pr-2 py-2.5 w-8">
              {line.sku_flagged
                ? <span className="text-amber-400 text-xs" title="Needs SKU assignment">⚠</span>
                : <span className="text-gray-700 text-xs">—</span>
              }
            </td>
            <td className="px-2 py-2.5 text-gray-600 text-xs">{line.line_number ?? '—'}</td>
            <td className="px-2 py-2.5">
              {line.sku_flagged && assigningId === line.id ? (
                <SkuAssign lineId={line.id} onAssigned={(sku) => {
                  setLines(ls => ls.map(l => l.id === line.id ? { ...l, sku, sku_flagged: false } : l))
                  setAssigningId(null)
                  onLineUpdated()
                }}/>
              ) : line.sku ? (
                <span className="text-emerald-400 font-mono font-bold text-xs">{line.sku}</span>
              ) : (
                <button onClick={() => setAssigningId(line.id)}
                  className="text-xs px-2 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/20 hover:bg-amber-500/25 transition-colors">
                  Assign SKU
                </button>
              )}
            </td>
            <td className="px-2 py-2.5 text-gray-500 text-xs max-w-[180px] truncate">{line.description ?? line.added_details ?? '—'}</td>
            <td className="px-2 py-2.5 text-gray-500 text-xs font-semibold">{qty}{stocked > 0 && <span className="block text-[10px] font-normal text-amber-700">of {orderedTotalOf(line).toLocaleString('en-US')} ordered</span>}</td>
            <td className={`px-2 py-2.5 text-xs font-medium ${pct === 100 ? 'text-emerald-400' : pct > 0 ? 'text-blue-400' : 'text-gray-600'}`}>{done}</td>
            <td className="px-2 py-2.5 text-gray-500 text-xs whitespace-nowrap">
              {line.unit_of_measure ?? '—'}
              {line.qty_base != null && Number(line.uom_factor) !== 1 && (
                <span className="block text-[10px] text-gray-400">= {Number(line.qty_base).toLocaleString('en-US')} base</span>
              )}
              {line.uom_factor_override && <span className="ml-1 text-[10px] px-1 rounded bg-purple-50 text-purple-700 border border-purple-200">override</span>}
              {line.partial_ack && <span className="ml-1 text-[10px] px-1 rounded bg-amber-50 text-amber-700 border border-amber-200">partial</span>}
            </td>
            <td className="px-2 py-2.5 text-gray-500 text-xs">{line.packaging ?? '—'}</td>
            <td className="px-2 py-2.5">
              {/* Line status shown to the client in the portal. Saves on change. */}
              <select value={line.production_status ?? ''} onChange={e => setLineStatus(line, e.target.value)}
                title="Status the client sees for this item in the portal. Auto works it out from shipments, work orders and purchase requests."
                className={`text-xs rounded border px-1.5 py-1 bg-white max-w-[150px] ${line.production_status ? 'border-[#037f4c] text-[#037f4c] font-semibold' : 'border-[#E4E6EE] text-gray-500'}`}>
                <option value="">Auto</option>
                {line.production_status && !(LINE_STATUSES as readonly string[]).includes(line.production_status) && <option value={line.production_status}>{line.production_status}</option>}
                {LINE_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </td>
            <td className="px-2 py-2.5 text-gray-600 text-xs max-w-[160px] truncate">{line.added_details ?? '—'}</td>
            <td className="px-2 py-2.5 w-24">
              <div className="flex items-center gap-1.5">
                <div className="flex-1 bg-[#F9FAFB] rounded-full h-1.5 overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${pct === 100 ? 'bg-emerald-400' : pct > 0 ? 'bg-blue-500' : 'bg-[#F5F6FA]'}`}
                    style={{ width: `${pct}%` }}/>
                </div>
                <span className={`text-xs font-medium w-8 text-right ${pct === 100 ? 'text-emerald-400' : 'text-gray-500'}`}>{pct}%</span>
              </div>
              {stocked > 0 && <div className="mt-1 text-[10px] font-semibold text-amber-700">📦 {stocked.toLocaleString('en-US')} held in inventory</div>}
              <div className="mt-1 flex items-center gap-1">
                <button onClick={() => openSplit(line)} className="text-[10px] px-1.5 py-0.5 rounded border border-gray-300 text-gray-600 bg-white hover:bg-gray-50 whitespace-nowrap" title="Split this line: choose how many units ship now (labeled, packed and billed) and how many move to inventory (added to on-hand, off the order).">✂ Split ship / stock</button>
                {stocked > 0 && (
                  <button onClick={() => undoSplit(line)} className="text-[10px] px-1.5 py-0.5 rounded border border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100 whitespace-nowrap" title="Put all held units back on the order and reverse the inventory entry">↩ undo</button>
                )}
              </div>
            </td>
          </tr>
        )
      })}
      {splitLine && (() => {
        const orderedTotal = orderedTotalOf(splitLine)
        const inv = Math.max(0, Math.min(Math.floor(Number(splitInv) || 0), orderedTotal))
        const ship = orderedTotal - inv
        const word = splitLine.unit_of_measure || 'units'
        return (
          <tr>
            <td colSpan={13}>
              <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={() => !splitBusy && setSplitLine(null)}>
                <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-5" onClick={e => e.stopPropagation()}>
                  <h3 className="text-base font-bold text-[#0F1C2E]">Split line — ship now vs. move to inventory</h3>
                  <p className="mt-0.5 text-xs text-gray-500"><span className="font-mono font-semibold text-emerald-600">{splitLine.sku || splitLine.description || 'Item'}</span> · ordered <span className="font-semibold">{orderedTotal.toLocaleString('en-US')}</span> {word}</p>
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-emerald-700 mb-1">Ship now</label>
                      <input type="number" min={0} max={orderedTotal} value={ship}
                        onChange={e => setSplitInv(String(Math.max(0, Math.min(orderedTotal, orderedTotal - (Math.floor(Number(e.target.value) || 0))))))}
                        className="w-full border border-emerald-300 rounded-lg px-3 py-2 text-sm" />
                      <p className="text-[10px] text-gray-500 mt-1">Labeled, packed, shipped &amp; billed.</p>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-amber-700 mb-1">Move to inventory</label>
                      <input type="number" min={0} max={orderedTotal} value={inv}
                        onChange={e => setSplitInv(e.target.value)}
                        className="w-full border border-amber-300 rounded-lg px-3 py-2 text-sm" />
                      <p className="text-[10px] text-gray-500 mt-1">Added to on-hand, held in warehouse, off the order.</p>
                    </div>
                  </div>
                  <div className="mt-3 text-xs rounded-lg bg-[#F5F6FA] border border-[#E4E6EE] px-3 py-2 text-gray-600">
                    Shipping &amp; billing <span className="font-semibold text-emerald-700">{ship.toLocaleString('en-US')}</span> {word} · to inventory <span className="font-semibold text-amber-700">{inv.toLocaleString('en-US')}</span> {word}. The order completes at {ship.toLocaleString('en-US')}.
                  </div>
                  <div className="mt-4 flex items-center justify-end gap-2">
                    <button onClick={() => setSplitLine(null)} disabled={splitBusy} className="text-xs px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 bg-white hover:bg-gray-50">Cancel</button>
                    <button onClick={() => applySplit(splitLine, inv)} disabled={splitBusy} className="text-xs px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50">{splitBusy ? 'Saving…' : 'Apply split'}</button>
                  </div>
                </div>
              </div>
            </td>
          </tr>
        )
      })()}
    </>
  )
}

// ── Edit form ──────────────────────────────────────────────────────────────
const emptyForm = {
  notes: '', order_section: '', order_number: '', po_number: '', status: 'Pending', facility: '',
  monday_item_id: '', order_date: '', production_start: '', estimated_completion: '',
  ship_date: '', customer_id: '', customer_label: '', customer_email: '', customer_phone: '',
  shipping_address: '', billing_address: '', total_amount: '', purchase_order_url: '', packing_slip_url: '',
  bol: '', additional_comments: '',
  terms: 'Net 30', fob: 'Santa Ana', sales_rep: 'RP',
  client_portal_visible: false, client_portal_name: '', lead_time_days: '',
  broker_cost: '', broker_commission_basis: 'po_7', broker_commission_paid: false, broker_commission_status: 'waiting_customer',
}
type F = typeof emptyForm

// Draft autosave key for new (unsaved) orders.
const DRAFT_KEY = 'bg_neworder_draft_v1'

// Format a US phone as (xxx) xxx-xxxx, progressively while typing.
function fmtPhone(v: string): string {
  const d = (v || '').replace(/\D/g, '').slice(0, 10)
  if (d.length < 4) return d
  if (d.length < 7) return `(${d.slice(0,3)}) ${d.slice(3)}`
  return `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}`
}

interface EditLineState {
  _key: string
  id?: string
  sku: string
  our_part_number: string
  supplier_part_number: string
  description: string
  quantity: string
  completed_qty: string
  unit_of_measure: string
  unit_price: string
  packaging: string
  production_status: string
  added_details: string
  sku_flagged: boolean
  product_id: string | null
  /** Blank = use the catalog ladder. A value here is a one-off, line-only conversion. */
  uom_factor: string
  /** Someone confirmed this line is a deliberate partial/broken case. */
  partial_ack: boolean
  /**
   * Edited in this session. Only a line someone actually touched can block the
   * save: 103 lines already on the books were entered as EA against a product
   * stocked in packs, and a rep changing a ship date should not be stopped by a
   * line they never opened. Those still show the warning.
   */
  touched?: boolean
}

/**
 * What one unit of `uom` is worth on this line, and whether the ERP actually knows.
 *
 * The catalog ladder answers it for every SKU the worklist covers. An override
 * typed on the line wins, because a one-off repack for one customer must never
 * rewrite the product everyone else orders against.
 */
function lineConversion(prod: Product | undefined, line: { unit_of_measure: string; uom_factor: string; quantity: string }) {
  const typed = Number(String(line.uom_factor).trim())
  const overridden = String(line.uom_factor).trim() !== '' && Number.isFinite(typed) && typed > 0
  const base = normalizeUom(prod?.unit_of_measure) ?? null
  const want = normalizeUom(line.unit_of_measure) ?? base
  const cat = prod ? conversionFactor(prod, want) : { factor: 1, known: false, note: 'No product linked — nothing to convert against.' }
  const factor = overridden ? typed : cat.factor
  const known = overridden ? true : cat.known
  const qty = Number(line.quantity) || 0
  const qtyBase = qty * factor
  // A partial is either a fractional order quantity (2.5 CASE) or a quantity that
  // does not land on a whole stocking unit. Both mean someone opens a case.
  const partial = known && factor !== 1 && (!Number.isInteger(qty) || !Number.isInteger(qtyBase))
  const whole = factor > 0 ? Math.floor(qtyBase / factor) : 0
  const remainder = qtyBase - whole * factor
  return {
    base: base ?? 'EA', want: want ?? 'EA', factor, known, overridden, qty, qtyBase, partial, whole, remainder,
    note: overridden ? `Line override: 1 ${want ?? 'EA'} = ${typed.toLocaleString('en-US')} ${base ?? 'EA'}` : cat.note,
  }
}

/**
 * Unit of measure on an order line.
 *
 * Was a free-text box, which is how "20 EA" ended up meaning two different things
 * on two different orders for the same SKU. Now the list is the product's own
 * ladder, the conversion is shown as you pick, a partial case has to be
 * acknowledged before the order saves, and a one-off conversion is typed on the
 * line and logged rather than edited into the catalog.
 */
function UomCell({ line, prod, onChange }: {
  line: EditLineState
  prod: Product | undefined
  onChange: (patch: Partial<EditLineState>) => void
}) {
  const [showOverride, setShowOverride] = useState(false)
  const c = lineConversion(prod, line)
  const opts = uomOptions(prod?.unit_of_measure, line.unit_of_measure)
  const n = (v: number) => (Number.isInteger(v) ? v.toLocaleString('en-US') : v.toFixed(2))

  return (
    <div className="col-span-2">
      <div className="flex gap-1.5">
        <select value={normalizeUom(line.unit_of_measure) ?? ''} onChange={e => onChange({ unit_of_measure: e.target.value, partial_ack: false })}
          className="flex-1 bg-white border border-[#E4E6EE] text-[#1A1D2E] rounded px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 transition">
          <option value="">UOM</option>
          {opts.map(u => (
            <option key={u} value={u}>{u}{normalizeUom(prod?.unit_of_measure) === u ? ' (stocking unit)' : ''}</option>
          ))}
        </select>
        <button type="button" onClick={() => setShowOverride(v => !v)}
          title="Use a different conversion for this line only. The product is not changed."
          className={`px-2 rounded text-[11px] font-medium border transition-colors ${c.overridden
            ? 'bg-purple-50 text-purple-700 border-purple-200'
            : 'bg-[#F5F6FA] text-gray-500 border-[#E4E6EE] hover:text-gray-700'}`}>
          {c.overridden ? 'override' : '1:1?'}
        </button>
      </div>

      {(showOverride || c.overridden) && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-gray-600 bg-purple-50/60 border border-purple-200 rounded px-2 py-1.5">
          <span>1 {c.want} =</span>
          <input value={line.uom_factor} onChange={e => onChange({ uom_factor: e.target.value, partial_ack: false })} inputMode="decimal"
            placeholder={c.known ? n(c.factor) : '?'}
            className="w-20 bg-white border border-purple-200 rounded px-1.5 py-0.5 text-[11px] focus:outline-none focus:ring-1 focus:ring-purple-400"/>
          <span>{c.base}</span>
          {c.overridden && (
            <button type="button" onClick={() => onChange({ uom_factor: '', partial_ack: false })} className="ml-auto text-purple-600 hover:text-purple-800 underline">use catalog</button>
          )}
        </div>
      )}

      {line.unit_of_measure && (
        <p className={`mt-1 text-[11px] leading-tight ${c.known ? 'text-gray-500' : 'text-amber-700'}`}>
          {c.known
            ? <>{n(c.qty)} {c.want} = <span className="font-semibold text-[#1A1D2E]">{n(c.qtyBase)} {c.base}</span> · {c.note}</>
            : <>⚠ {c.note} Stock will move 1:1 until it is set.</>}
        </p>
      )}

      {c.partial && (
        <label className="mt-1.5 flex items-start gap-1.5 text-[11px] bg-amber-50 border border-amber-200 text-amber-800 rounded px-2 py-1.5 cursor-pointer">
          <input type="checkbox" checked={line.partial_ack} onChange={e => onChange({ partial_ack: e.target.checked })} className="mt-0.5 accent-amber-600"/>
          <span>
            <span className="font-semibold">Broken case.</span>{' '}
            {n(c.whole)} full {c.want} + {n(c.remainder)} {c.base} loose. Check to confirm this is intended.
          </span>
        </label>
      )}
    </div>
  )
}

function PriceHint({ sku }: { sku: string }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [hist, setHist] = useState<{ order_number: string; customer_name: string | null; order_date: string | null; unit_price: number }[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const s = (sku || '').trim()
    if (!s) { setHist([]); return }
    let active = true
    const t = setTimeout(async () => {
      const { data } = await sb.rpc('sku_price_history', { p_sku: s, p_limit: 5 })
      if (active) setHist((data as any[]) || [])
    }, 350)
    return () => { active = false; clearTimeout(t) }
  }, [sku, sb])
  if (!hist.length) return null
  const last = hist[0]
  const fmtD = (d: string | null) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
  return (
    <div className="text-[11px] text-gray-500 flex items-center gap-2 flex-wrap">
      <span>Last sold: <span className="font-semibold text-[#00863F]">${Number(last.unit_price).toFixed(2)}</span>{last.customer_name ? ` · ${last.customer_name}` : ''}{last.order_date ? ` · ${fmtD(last.order_date)}` : ''}</span>
      {hist.length > 1 && <button type="button" onClick={() => setOpen(o => !o)} className="text-[#3B6FE0] hover:underline">{open ? 'hide' : `+${hist.length - 1} more`}</button>}
      {open && (
        <div className="w-full mt-0.5 space-y-0.5">
          {hist.slice(1).map((h, i) => (
            <div key={i} className="text-gray-400">${Number(h.unit_price).toFixed(2)} · {h.customer_name || '—'} · {fmtD(h.order_date)} · {h.order_number}</div>
          ))}
        </div>
      )}
    </div>
  )
}

function VersionHistory({ orderId }: { orderId: string }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [vers, setVers] = useState<{ version_no: number; total: number | null; status: string | null; changed_by: string | null; created_at: string }[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!orderId) return
    sb.from('sales_order_versions').select('version_no,total,status,changed_by,created_at').eq('sales_order_id', orderId).order('version_no', { ascending: false })
      .then(({ data }) => setVers((data as any[]) || []))
  }, [orderId, sb, open])
  if (!vers.length) return null
  const fmt = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const money = (n: number | null) => n != null ? '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'
  return (
    <div className="pt-4 border-t border-[#E4E6EE]">
      <button type="button" onClick={() => setOpen(o => !o)} className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500 hover:text-[#1A1D2E]">
        <span>Version history</span>
        <span className="text-[10px] font-normal normal-case text-gray-400">({vers.length} · latest V{vers[0].version_no})</span>
        <svg className={"w-3 h-3 transition-transform " + (open ? "rotate-90" : "")} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
      </button>
      {open && (
        <div className="mt-2 space-y-1">
          {vers.map(v => (
            <div key={v.version_no} className="grid grid-cols-[auto_1fr_1fr_1fr_auto] gap-2 items-center text-[11px] text-gray-500 border border-[#E4E6EE] rounded-lg px-3 py-1.5">
              <span className="font-semibold text-[#1A1D2E]">V{v.version_no}</span>
              <span className="tabular-nums">{money(v.total)}</span>
              <span className="truncate">{v.status || "—"}</span>
              <span className="text-gray-400 truncate">{v.changed_by ? v.changed_by.split("@")[0] : "—"}</span>
              <span className="text-gray-400 whitespace-nowrap">{fmt(v.created_at)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function LastInvoice({ customerId }: { customerId: string }) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [inv, setInv] = useState<{ invoice_display: string; invoice_date: string | null; total_amount: number | null; status: string | null } | null>(null)
  useEffect(() => {
    if (!customerId) { setInv(null); return }
    sb.rpc('last_customer_invoice', { p_customer: customerId }).then(({ data }) => setInv((data && (data as any[])[0]) || null))
  }, [customerId, sb])
  if (!inv) return null
  const fmtD = (d: string | null) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
  const money = (n: number | null) => n != null ? '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''
  return (
    <div className="text-[11px] text-gray-500 border border-[#E4E6EE] rounded-lg px-3 py-2 bg-[#F9FAFB]/60">
      Last invoice: <span className="font-semibold text-[#1A1D2E]">{inv.invoice_display}</span>{inv.total_amount != null ? ' · ' + money(inv.total_amount) : ''}{inv.invoice_date ? ' · ' + fmtD(inv.invoice_date) : ''}{inv.status ? ' · ' + inv.status : ''}
    </div>
  )
}

function EditPanel({
  open, editing, form, setForm, editLines, setEditLines,
  customers, products, portals, err, saving, onClose, onSave, onDelete, onDuplicate, onDownloadSalesOrder, onSendAck, onOpenSOConfirm, emailBusy, canSendSO, onSearchLeads, userEmail,
  onRequestPartNumbers, requestingPart,
}: {
  open: boolean
  editing: SalesOrder | null
  form: F
  setForm: React.Dispatch<React.SetStateAction<F>>
  editLines: EditLineState[]
  setEditLines: React.Dispatch<React.SetStateAction<EditLineState[]>>
  customers: Customer[]
  products: Product[]
  portals: PortalClient[]
  err: string
  saving: boolean
  onClose: () => void
  onSave: () => void
  onDelete: () => void
  onDuplicate: () => void
  onDownloadSalesOrder: () => void
  onSendAck: () => void
  onOpenSOConfirm: () => void
  emailBusy: 'ack' | 'so' | null
  canSendSO: boolean
  onSearchLeads: (q: string) => Promise<{ id: string; company_name: string }[]>
  userEmail: string
  onRequestPartNumbers: () => void
  requestingPart: boolean
}) {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  // New order for a customer with a portal account: share it on the portal by default (staff can untick).
  const portalConnected = portalAccountsFor(portals, form.customer_id).length > 0
  useEffect(() => {
    if (open && !editing && portalConnected) setForm(p => (p.client_portal_visible ? p : { ...p, client_portal_visible: true }))
  }, [open, editing, portalConnected, form.customer_id, setForm])
  const [skuDropdown, setSkuDropdown] = useState<number | null>(null)
  const [skuQ, setSkuQ] = useState('')
  // Order details and line items live on separate tabs so the items get the full width.
  const [tab, setTab] = useState<'details' | 'items'>('details')
  useEffect(() => { if (open) setTab('details') }, [open, editing?.id])

  // BOM gate: which SKUs on this order are finished goods, and which of those already have a BOM.
  // Loaded when the panel opens and refreshed whenever a BOM is saved from here.
  const [fgSkus, setFgSkus] = useState<Set<string>>(new Set())
  // Which production board will see each line's SKU. null = no board will pick it up (red warning).
  const [routeOf, setRouteOf] = useState<Record<string, string | null>>({})
  const lineSkus = useMemo(() => Array.from(new Set(editLines.map(l => (l.sku || '').trim().toUpperCase()).filter(Boolean))), [editLines])
  useEffect(() => {
    if (!open || !lineSkus.length) { setRouteOf({}); return }
    let alive = true
    const t = setTimeout(async () => {
      const { data } = await sb.rpc('sku_production_route', { p_skus: lineSkus })
      if (!alive) return
      const m: Record<string, string | null> = {}
      for (const r of (data || []) as any[]) m[String(r.sku).toUpperCase()] = r.route ?? null
      setRouteOf(m)
    }, 400)
    return () => { alive = false; clearTimeout(t) }
  }, [open, lineSkus, sb])
  /** A SKU that is on the order but that no production board will ever see. Artwork and service lines are fine; finished goods are not. */
  const lineHasNoRoute = useCallback((sku: string) => {
    const k = (sku || '').trim().toUpperCase()
    return !!k && k in routeOf && routeOf[k] == null && fgSkus.has(k)
  }, [routeOf, fgSkus])
  const [bomSkus, setBomSkus] = useState<Set<string>>(new Set())
  const [bomProduct, setBomProduct] = useState<any | null>(null)
  const [bomLoading, setBomLoading] = useState(false)
  const loadBomCoverage = useCallback(async () => {
    const [fg, bom] = await Promise.all([
      sb.from('products').select('sku, is_import').in('category', FINISHED_CATEGORY_VALUES),
      sb.from('product_bom').select('finished_good_sku'),
    ])
    // Import finished goods are bought, not made, so they never need a BOM — exclude them from the gate.
    setFgSkus(new Set(((fg.data ?? []) as any[]).filter(r => r.is_import !== true).map(r => String(r.sku).trim().toUpperCase())))
    setBomSkus(new Set(((bom.data ?? []) as any[]).map(r => String(r.finished_good_sku).trim().toUpperCase())))
  }, [sb])
  useEffect(() => { if (open) loadBomCoverage() }, [open, loadBomCoverage])

  /** True when this line sells a finished good that has no BOM behind it yet. */
  const lineNeedsBom = useCallback((sku: string) => {
    const k = (sku || '').trim().toUpperCase()
    return !!k && fgSkus.has(k) && !bomSkus.has(k)
  }, [fgSkus, bomSkus])

  const linesMissingBom = useMemo(
    () => editLines.filter(l => lineNeedsBom(l.sku)).map(l => l.sku.trim()),
    [editLines, lineNeedsBom])

  /** Open the BOM editor over this order for one line's SKU. */
  async function openBomFor(sku: string) {
    setBomLoading(true)
    const { data } = await sb.from('products').select('*').ilike('sku', sku.trim()).limit(1).maybeSingle()
    setBomLoading(false)
    if (!data) { alert(sku + ' is not in Inventory yet - save the order to add it, then build its BOM.'); return }
    setBomProduct(data)
  }

  /** Save, but make the missing BOMs impossible to miss first. */
  function guardedSave() {
    if (linesMissingBom.length === 0) { onSave(); return }
    const list = linesMissingBom.join(', ')
    if (BOM_GATE === 'block') {
      alert('These finished goods have no BOM yet, so this order cannot be saved:\n\n' + list + '\n\nUse "Create BOM" on each line, then save.')
      return
    }
    if (confirm('No BOM on file for:\n\n' + list + '\n\nProduction cannot cost or schedule these without one. Use "Create BOM" on the line to build it now.\n\nSave the order anyway?')) onSave()
  }
  // Customer / lead linking
  const [custMode, setCustMode] = useState<'customer' | 'lead'>('customer')
  const [custQ, setCustQ] = useState('')
  const [custOpen, setCustOpen] = useState(false)
  const [leadQ, setLeadQ] = useState('')
  const [leadResults, setLeadResults] = useState<{ id: string; company_name: string }[]>([])
  const [leadSearching, setLeadSearching] = useState(false)
  const [pickedLead, setPickedLead] = useState(false)
  // Order Name auto-fill (Customer | PO) — auto unless the user edits it by hand.
  const [nameTouched, setNameTouched] = useState(false)
  // Quick-create a new customer directly from this popup.
  const [showNewCust, setShowNewCust] = useState(false)
  const [newCustBusy, setNewCustBusy] = useState(false)
  const [newCust, setNewCust] = useState({ company_name: '', email: '', phone: '', billing_address: '', shipping_address: '' })
  // Raw-material allocation (Robert's workflow: reserve before Order Confirmation; auto-released on production consume)
  const [allocState, setAllocState] = useState<{ at: string | null; by: string | null; released: string | null }>({ at: null, by: null, released: null })
  const [allocBusy, setAllocBusy] = useState(false)
  useEffect(() => {
    const e = editing as any
    setAllocState({ at: e?.raw_materials_allocated_at ?? null, by: e?.raw_materials_allocated_by ?? null, released: e?.raw_materials_released_at ?? null })
  }, [editing?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  async function allocateRawMaterials() {
    if (!editing) return
    setAllocBusy(true)
    try {
      const { error } = await sb.rpc('allocate_raw_materials', { p_order_id: editing.id, p_by: userEmail || null })
      if (error) { alert('Could not allocate: ' + error.message); return }
      setAllocState({ at: new Date().toISOString(), by: userEmail || null, released: null })
    } catch (e: any) { alert('Could not allocate: ' + (e?.message || e)) }
    finally { setAllocBusy(false) }
  }  useEffect(() => {
    if (open) { setCustMode('customer'); setCustQ(''); setCustOpen(false); setLeadQ(''); setLeadResults([]); setPickedLead(false); setNameTouched(!!((editing as any)?.notes || '').trim()); setShowNewCust(false); setNewCust({ company_name: '', email: '', phone: '', billing_address: '', shipping_address: '' }); autofillRef.current = { customer_email: '', customer_phone: '', billing_address: '', shipping_address: '' } }
  }, [open, editing])
  useEffect(() => {
    if (custMode !== 'lead') return
    const q = leadQ.trim()
    if (q.length < 2) { setLeadResults([]); setLeadSearching(false); return }
    let active = true
    setLeadSearching(true)
    const t = setTimeout(async () => {
      const res = await onSearchLeads(q)
      if (active) { setLeadResults(res); setLeadSearching(false) }
    }, 250)
    return () => { active = false; clearTimeout(t) }
  }, [leadQ, custMode, onSearchLeads])
  const autofillRef = useRef({ customer_email: '', customer_phone: '', billing_address: '', shipping_address: '' })
  const custMatches = customers.filter(c => c.company_name.toLowerCase().includes(custQ.toLowerCase())).slice(0, 50)
  async function pickCustomer(c: Customer) {
    setForm(p => ({ ...p, customer_id: c.id, customer_label: c.company_name, notes: nameTouched ? p.notes : composeOrderName(c.company_name, p.po_number) })); setPickedLead(false); setCustOpen(false); setCustQ('')
    // Autofill contact + addresses from the customer. A field the person typed by hand is kept;
    // a field that was filled from the PREVIOUSLY picked customer is replaced — switching from
    // customer A to B used to leave A's bill-to on B's order.
    const { data: cd } = await sb.from('customers').select('email,phone,billing_address,shipping_address').eq('id', c.id).maybeSingle()
    const rec: any = cd || {}
    let bill = (rec.billing_address || '').trim(), ship = (rec.shipping_address || '').trim()
    // Fall back to what this customer's most recent order or quote used.
    if (!bill || !ship) {
      const [{ data: lo }, { data: lq }] = await Promise.all([
        sb.from('sales_orders').select('billing_address,shipping_address').eq('customer_id', c.id).order('created_at', { ascending: false }).limit(10),
        sb.from('quotations').select('billing_address,shipping_address').eq('customer_id', c.id).order('created_at', { ascending: false }).limit(10),
      ])
      const prev = [...((lo as any[]) || []), ...((lq as any[]) || [])]
      if (!bill) bill = (prev.find(x => (x.billing_address || '').trim())?.billing_address || '').trim()
      if (!ship) ship = (prev.find(x => (x.shipping_address || '').trim())?.shipping_address || '').trim()
    }
    if (!ship) {
      const { data: sa } = await sb.from('customer_ship_addresses').select('address').eq('customer_id', c.id).limit(1)
      ship = ((sa as any[])?.[0]?.address || '').trim()
    }
    const last = autofillRef.current
    const take = (cur: string, prevAuto: string, next: string) => (!cur.trim() || cur === prevAuto) ? next : cur
    const filled = { customer_email: rec.email || '', customer_phone: fmtPhone(rec.phone || ''), billing_address: bill, shipping_address: ship }
    setForm(p => ({
      ...p,
      customer_email: take(p.customer_email || '', last.customer_email, filled.customer_email),
      customer_phone: take(p.customer_phone || '', last.customer_phone, filled.customer_phone),
      billing_address: take(p.billing_address || '', last.billing_address, filled.billing_address),
      shipping_address: take(p.shipping_address || '', last.shipping_address, filled.shipping_address),
    }))
    autofillRef.current = filled
  }
  function pickLead(l: { id: string; company_name: string }) { setForm(p => ({ ...p, customer_id: l.id, customer_label: l.company_name, notes: nameTouched ? p.notes : composeOrderName(l.company_name, p.po_number) })); setPickedLead(true); setLeadQ(''); setLeadResults([]) }
  function clearLinkedCustomer() { setForm(p => ({ ...p, customer_id: '', customer_label: '' })); setPickedLead(false) }
  function composeOrderName(label: string, po: string) { return [ (label || '').trim(), (po || '').trim() ].filter(Boolean).join(' | ') }
  async function saveNewCustomer() {
    const name = newCust.company_name.trim()
    if (!name) { alert('Enter a company name for the new customer.'); return }
    setNewCustBusy(true)
    try {
      const { data, error } = await sb.from('customers').insert({
        company_name: name, email: newCust.email.trim() || null, phone: newCust.phone.trim() || null,
        billing_address: newCust.billing_address.trim() || null, shipping_address: newCust.shipping_address.trim() || null,
        board: 'customer', is_active: true,
      }).select('id,company_name').single()
      if (error || !data) { alert('Could not create customer: ' + (error?.message || 'unknown error')); return }
      setForm(p => ({
        ...p, customer_id: data.id, customer_label: data.company_name,
        customer_email: p.customer_email || newCust.email.trim(),
        customer_phone: p.customer_phone || fmtPhone(newCust.phone.trim()),
        billing_address: p.billing_address || newCust.billing_address.trim(),
        shipping_address: p.shipping_address || newCust.shipping_address.trim(),
        notes: nameTouched ? p.notes : composeOrderName(data.company_name, p.po_number),
      }))
      setPickedLead(false); setShowNewCust(false)
      setNewCust({ company_name: '', email: '', phone: '', billing_address: '', shipping_address: '' })
    } catch (e: any) { alert('Could not create customer: ' + (e?.message || e)) }
    finally { setNewCustBusy(false) }
  }
  const skuMatches = products.filter(p => {
    if (skuQ.length === 0) return false
    const q = skuQ.toLowerCase()
    return p.sku.toLowerCase().includes(q)
      || (p.product_name || '').toLowerCase().includes(q)
      || (p.our_part_number || '').toLowerCase().includes(q)
      || (p.supplier_part_number || '').toLowerCase().includes(q)
  }).slice(0, 8)

  // ── Autosave draft (new orders only) ─────────────────────────
  const [draftAvail, setDraftAvail] = useState<{ savedAt: number } | null>(null)
  const orderHasContent = !!(form.customer_label || form.customer_email || form.customer_phone || form.billing_address || form.shipping_address || form.notes || form.po_number) || editLines.some(l => l.sku || l.description || (l.unit_price && l.unit_price !== ''))
  useEffect(() => {
    if (!open || editing) { setDraftAvail(null); return }
    try { const raw = localStorage.getItem(DRAFT_KEY); if (raw) { const d = JSON.parse(raw); if (d && d.form) setDraftAvail({ savedAt: d.savedAt || Date.now() }) } } catch { /* ignore */ }
  }, [open, editing])
  useEffect(() => {
    if (!open || editing || !orderHasContent) return
    const t = setTimeout(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ form, editLines, savedAt: Date.now() })) } catch { /* ignore */ } }, 600)
    return () => clearTimeout(t)
  }, [form, editLines, open, editing, orderHasContent])
  function restoreDraft() {
    try { const raw = localStorage.getItem(DRAFT_KEY); if (raw) { const d = JSON.parse(raw); if (d && d.form) { setForm({ ...d.form, order_number: form.order_number }); if (Array.isArray(d.editLines)) setEditLines(d.editLines) } } } catch { /* ignore */ }
    setDraftAvail(null)
  }
  function discardDraft() { try { localStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ } setDraftAvail(null) }

  function addLine(preset?: Partial<EditLineState>) {
    setEditLines(ls => [...ls, { _key: Math.random().toString(36).slice(2), sku: '', our_part_number: '', supplier_part_number: '', description: '', quantity: '1', completed_qty: '0', unit_of_measure: '', unit_price: '', packaging: '', production_status: '', added_details: '', sku_flagged: false, product_id: null, uom_factor: '', partial_ack: false, touched: true, ...preset }])
  }
  function removeLine(key: string) { setEditLines(ls => ls.filter(l => l._key !== key)) }
  function updateLine(key: string, patch: Partial<EditLineState>) { setEditLines(ls => ls.map(l => l._key === key ? { ...l, ...patch, touched: true } : l)) }
  // Auto-calculate the order total from the line items (qty × unit price).
  const linesTotal = editLines.reduce((sum, l) => sum + (parseFloat(l.quantity) || 0) * (parseMoney(l.unit_price) || 0), 0)
  useEffect(() => {
    const v = linesTotal > 0 ? String(Number(linesTotal.toFixed(2))) : ''
    setForm(p => {
      // Priced lines are the order's value. They are what the order PDF prints and what
      // the database now stores, so a total typed over the top cannot be left to stick:
      // that is how a Chewy order read $190.30 on the board against its own $220.25 of
      // lines. An order with no priced lines keeps whatever total was entered by hand,
      // which is what the older imported orders rely on.
      if (v === '') return p
      return p.total_amount === v ? p : { ...p, total_amount: v }
    })
  }, [linesTotal, setForm])
  // Ship-To: saved addresses for the selected customer (email suggestion — multi-location dropdown).
  const [shipAddrs, setShipAddrs] = useState<{ id: string; label: string | null; address: string }[]>([])
  useEffect(() => {
    if (!form.customer_id) { setShipAddrs([]); return }
    sb.from('customer_ship_addresses').select('id,label,address').eq('customer_id', form.customer_id).order('created_at', { ascending: true })
      .then(({ data }) => setShipAddrs((data as any[]) || []))
  }, [form.customer_id])
  async function saveShipAddr() {
    const addr = (form.shipping_address || '').trim()
    if (!addr || !form.customer_id) return
    if (shipAddrs.some(a => (a.address || '').trim() === addr)) return
    const { data } = await sb.from('customer_ship_addresses').insert({ customer_id: form.customer_id, address: addr }).select('id,label,address').single()
    if (data) setShipAddrs(a => [...a, data as any])
  }
  const dragLineKey = useRef<string | null>(null)
  function reorderLine(toKey: string) {
    const from = dragLineKey.current; dragLineKey.current = null
    if (!from || from === toKey) return
    setEditLines(ls => {
      const arr = [...ls]
      const fi = arr.findIndex(l => l._key === from)
      const ti = arr.findIndex(l => l._key === toKey)
      if (fi < 0 || ti < 0) return ls
      const [m] = arr.splice(fi, 1)
      arr.splice(ti, 0, m)
      return arr
    })
  }

  return (
    <>
      <div onClick={editing ? onClose : undefined}
        className={`fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 transition-opacity duration-200 ${open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        style={{ background: 'rgba(26,32,53,0.48)', backdropFilter: 'blur(3px)' }}>
      <div onClick={e => e.stopPropagation()}
        className={`relative w-full ${tab === 'items' ? 'max-w-[1080px]' : 'max-w-[660px]'} my-4 bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden transition-all duration-200 ${open ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-3 scale-95 pointer-events-none'}`}
        style={{ maxHeight: 'calc(100vh - 32px)' }}>
        <div className="mon-modal-head shrink-0">
          <div className="min-w-0">
            <h2 className="text-lg truncate">{editing ? (editing.order_number || 'Order') : 'New Order'}</h2>
            {editing && <p className="text-white/80 text-xs mt-0.5 truncate">{orderCustomerName(editing)}</p>}
            {editing && <StatusBadge status={editing.status} />}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {editing && <ShareLink id={editing.id} className="inline-flex items-center gap-1.5 text-xs font-medium text-white/90 hover:text-white border border-white/30 hover:border-white/60 bg-white/10 px-2.5 py-1.5 rounded-lg transition-colors shrink-0" />}
            <button onClick={onClose} className="mon-modal-close" aria-label="Close">×</button>
          </div>
        </div>

        <div className="shrink-0 flex items-end gap-1 px-6 pt-3 border-b border-[#E4E6EE] bg-white">
          {([['details', 'Order details'], ['items', 'Line items']] as const).map(([k, label]) => {
            const n = editLines.filter(l => (l.sku || l.description || '').trim()).length
            const warn = k === 'items' && (linesMissingBom.length > 0 || editLines.some(l => lineHasNoRoute(l.sku)))
            return (
              <button key={k} type="button" onClick={() => setTab(k)}
                className={`relative -mb-px px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors inline-flex items-center gap-2 ${tab === k ? 'border-[#037f4c] text-[#037f4c]' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
                {label}
                {k === 'items' && <span className={`text-[11px] font-bold rounded-full px-2 py-0.5 ${tab === k ? 'bg-[#E4F7EE] text-[#037f4c]' : 'bg-[#EEF0F4] text-gray-500'}`}>{n}</span>}
                {warn && <span className="w-2 h-2 rounded-full bg-red-500" title="A line needs attention" />}
              </button>
            )
          })}
          {tab === 'items' && <span className="ml-auto pb-2.5 text-xs text-gray-500">Order total <b className="text-[#1A1D2E]">{'$' + linesTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></span>}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {draftAvail && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <span>Unsaved draft from {new Date(draftAvail.savedAt).toLocaleString()}. Restore it?</span>
              <span className="flex gap-2 shrink-0">
                <button type="button" onClick={restoreDraft} className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-600 text-white font-semibold">Restore</button>
                <button type="button" onClick={discardDraft} className="px-2.5 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100 text-amber-700 font-semibold">Discard</button>
              </span>
            </div>
          )}
          {tab === 'details' && (<>
          <PortalOrderBanner
            customerId={form.customer_id}
            portals={portals}
            shared={!!form.client_portal_visible}
            onShared={v => setForm(p => ({ ...p, client_portal_visible: v }))}
            orderDate={form.order_date}
            leadTimeDays={form.lead_time_days}
            shipBy={form.ship_date}
            onField={(k, v) => setForm(p => ({ ...p, [k]: v }))}
            ackSentAt={editing?.ack_sent_at ?? null}
            ackSentBy={editing?.ack_sent_by ?? null}
            onSendAck={onSendAck}
            ackBusy={emailBusy === 'ack'}
            saved={!!editing}
          />
          {/* Workflow Progress */}
          {editing && (
            <div className="bg-[#F5F6FA] rounded-xl px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-wider mb-3">Workflow</p>
              <WorkflowProgressBar status={editing.status}/>
            </div>
          )}

          {/* Raw Material Allocation — reserve before Order Confirmation; auto-released on production consume */}
          {editing && (() => {
            const active = !!allocState.at && !allocState.released
            const allocDate = allocState.at ? new Date(allocState.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
            const relDate = allocState.released ? new Date(allocState.released).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
            return (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                <p className="text-xs font-semibold text-emerald-900 mb-1">Raw Material Allocation</p>
                {active ? (
                  <p className="text-xs text-emerald-800">✓ Allocated{allocDate ? ' on ' + allocDate : ''}{allocState.by ? ' by ' + allocState.by : ''}. Reserved for this order — released automatically when production consumes the components.</p>
                ) : (
                 <>
                  <p className="text-xs text-emerald-800 mb-2">{allocState.released ? `Previous allocation released ${relDate} (components consumed in production).` : 'Reserve raw materials for this order once availability is confirmed \u2014 before sending the Order Confirmation.'}</p>
                    <button type="button" onClick={allocateRawMaterials} disabled={allocBusy}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                      {allocBusy ? 'Allocating\u2026' : (allocState.released ? 'Re-allocate raw materials' : 'Allocate raw materials')}
                    </button>
                  </>
                )}
              </div>
            )
          })()}

          {/* Lines with no usable part number. The number originates here, so this is where
              it gets chased — the Work Orders board only inherits whatever this order carries. */}
          {editing && (() => {
            // Read off the lines being edited rather than what was last saved, so the panel
            // follows what is actually on screen as SKUs are typed and linked.
            const missing = editLines.filter(l => needsPartNumber({ sku: l.sku, product_id: l.product_id }))
            if (!missing.length) return null
            const stamp = (editing as any).part_number_requested_at as string | null
            const by = (editing as any).part_number_requested_by as string | null
            return (
              <div className="rounded-xl border border-blue-300 bg-blue-50 px-4 py-3">
                <p className="text-xs font-semibold wo-blink mb-1">
                  ◆ {missing.length} line{missing.length > 1 ? 's' : ''} without a part number
                </p>
                <p className="text-xs text-blue-900 mb-2">
                  A work order raised from this order inherits its part numbers. Until these are filled in
                  and linked to a product on the Inventory board, anything produced against them will not
                  be booked into stock.
                </p>
                <ul className="text-xs text-blue-900 mb-2 list-disc pl-4">
                  {missing.slice(0, 6).map((l, i) => (
                    <li key={l._key ?? i}>
                      {String(l.sku ?? '').trim() || '(blank)'}{l.description ? ` — ${l.description}` : ''}
                    </li>
                  ))}
                  {missing.length > 6 && <li>…and {missing.length - 6} more</li>}
                </ul>
                {stamp ? (
                  <p className="text-xs text-blue-800">
                    ✓ Requested {new Date(stamp).toLocaleString()}{by ? ` by ${by}` : ''}
                    <button type="button" onClick={onRequestPartNumbers} disabled={requestingPart}
                      className="ml-2 underline hover:no-underline disabled:opacity-50">
                      {requestingPart ? 'Sending…' : 'Ask again'}
                    </button>
                  </p>
                ) : (
                  <button type="button" onClick={onRequestPartNumbers} disabled={requestingPart}
                    className="px-3 py-2 text-xs rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-500 disabled:opacity-50">
                    {requestingPart ? 'Sending…' : 'Request part numbers'}
                  </button>
                )}
              </div>
            )
          })()}

          {/* Awaiting BOM Components → link to the Purchase Order Request board */}
          {editing && form.status === 'Awaiting BOM Components' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
              <p className="text-xs font-semibold text-amber-800 mb-1">⏳ Awaiting BOM Components</p>
              <p className="text-xs text-amber-700 mb-2">Components for this order are purchased on the Purchase Order Request board. Tag each request with this order number so they show up filtered here.</p>
              <a href={`/sales/purchase-orders?order=${encodeURIComponent(editing.order_number || '')}`}
                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 underline hover:text-amber-900">
                View this order&apos;s items on the Purchase Order Request board →
              </a>
            </div>
          )}

          {/* Partially Shipped → note with the partial shipped quantity */}
          {editing && form.status === 'Partially Shipped' && (() => {
            const ordered = editLines.reduce((s, l) => s + (parseFloat(l.quantity) || 0), 0)
            const shipped = editLines.reduce((s, l) => s + (parseFloat(l.completed_qty) || 0), 0)
            const remaining = Math.max(0, ordered - shipped)
            return (
              <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3">
                <p className="text-xs font-semibold text-violet-800 mb-1">📦 Partially Shipped</p>
                <p className="text-xs text-violet-700">
                  {shipped.toLocaleString()} of {ordered.toLocaleString()} units shipped
                  {remaining > 0 ? ` — ${remaining.toLocaleString()} remaining to ship.` : '.'}
                </p>
              </div>
            )
          })()}

          {/* Order Info */}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider mb-3">Order Info</p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-gray-400 mb-1.5">Order Name / Customer <span className="text-gray-300">(optional)</span></label>
                <input value={form.notes} onChange={e => { setNameTouched(true); setForm(p => ({ ...p, notes: e.target.value })) }} className={inp} placeholder="Customer Name | PO Reference"/>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Section</label>
                  <select value={form.order_section} onChange={e => setForm(p => ({ ...p, order_section: e.target.value }))} className={inp + ' cursor-pointer'}>
                    <option value="">— None —</option>
                    {[...SECTIONS, ONLINE_CUSTOM_SECTION].map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Status</label>
                  <select value={form.status} onChange={e => setForm(p => ({ ...p, status: e.target.value }))} className={inp + ' cursor-pointer'}>
                    {(isLockedStatus(form.status) || !STATUSES.includes(form.status)
                      ? [form.status, ...SELECTABLE_STATUSES]
                      : SELECTABLE_STATUSES
                    ).map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">SO # <span className="normal-case text-gray-300">(auto if blank)</span></label>
                  <input value={form.order_number} onChange={e => setForm(p => ({ ...p, order_number: e.target.value }))} className={inp} placeholder="Auto-generated"/>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">PO # <span className="normal-case text-gray-300">(customer)</span></label>
                  <input value={form.po_number} onChange={e => { const v = e.target.value; setForm(p => ({ ...p, po_number: v, notes: nameTouched ? p.notes : composeOrderName(p.customer_label, v) })) }} className={inp} placeholder="Customer PO #"/>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Facility</label>
                  <input value={form.facility} onChange={e => setForm(p => ({ ...p, facility: e.target.value }))} className={inp} placeholder="Santa Ana"/>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Terms</label>
                  <input value={form.terms} onChange={e => setForm(p => ({ ...p, terms: e.target.value }))} className={inp} placeholder="Net 30"/>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">FOB</label>
                  <input value={form.fob} onChange={e => setForm(p => ({ ...p, fob: e.target.value }))} className={inp} placeholder="Santa Ana"/>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Sales Rep</label>
                  <input value={form.sales_rep} onChange={e => setForm(p => ({ ...p, sales_rep: e.target.value }))} className={inp} placeholder="RP"/>
                </div>
              </div>
            </div>
          </div>

          {/* Dates */}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider mb-3">Dates</p>
            <div className="grid grid-cols-2 gap-3">
              {([['order_date','Order Date'],['production_start','Production Start'],['estimated_completion','Est. Completion'],['ship_date','Ship Date']] as const).map(([key, label]) => (
                <div key={key}>
                  <label className="block text-xs text-gray-400 mb-1.5">{label}</label>
                  <input type="date" value={(form as any)[key]} onChange={e => setForm(p => ({ ...p, [key]: e.target.value }))} className={inp}/>
                </div>
              ))}
            </div>
          </div>

          {/* Customer */}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider mb-3">Customer Info</p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-gray-400 mb-1.5">Customer</label>
                {form.customer_id ? (
                  <div className="flex items-center gap-2">
                    <div className="flex-1 flex items-center gap-2 bg-white border border-[#E4E6EE] rounded-lg px-3 py-2.5 text-sm text-[#1A1D2E] min-w-0">
                      <span className="truncate">{form.customer_label || 'Linked customer'}</span>
                      {pickedLead && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 whitespace-nowrap">Lead → Customer on save</span>}
                    </div>
                    <button type="button" onClick={clearLinkedCustomer} className="text-xs px-3 py-2.5 rounded-lg border border-[#E4E6EE] text-gray-500 hover:text-gray-700 transition-colors whitespace-nowrap">Change</button>
                  </div>
                ) : (
                  <>
                    <div className="inline-flex rounded-lg border border-[#E4E6EE] p-0.5 mb-2">
                      <button type="button" onClick={() => setCustMode('customer')} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${custMode === 'customer' ? 'bg-[#037f4c] text-white' : 'text-gray-500 hover:text-gray-700'}`}>Existing customer</button>
                      <button type="button" onClick={() => setCustMode('lead')} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${custMode === 'lead' ? 'bg-[#037f4c] text-white' : 'text-gray-500 hover:text-gray-700'}`}>Convert a lead (first order)</button>
                    </div>
                    {custMode === 'customer' ? (
                      <div className="relative">
                        <input value={custQ} onChange={e => { setCustQ(e.target.value); setCustOpen(true) }} onFocus={() => setCustOpen(true)} onBlur={() => setTimeout(() => setCustOpen(false), 150)} placeholder="Search customers…" className={inp}/>
                        {custOpen && custQ && (
                          <div className="absolute z-20 mt-1 w-full max-h-56 overflow-auto bg-white border border-[#E4E6EE] rounded-lg shadow-lg">
                            {custMatches.length ? custMatches.map(c => (
                              <button type="button" key={c.id} onMouseDown={e => e.preventDefault()} onClick={() => pickCustomer(c)} className="block w-full text-left px-3 py-2 text-sm text-[#1A1D2E] hover:bg-gray-50 truncate">{c.company_name}</button>
                            )) : <div className="px-3 py-2 text-sm text-gray-400">No matching customers</div>}
                          </div>
                        )}
                        {!showNewCust ? (
                          <button type="button" onClick={() => { setShowNewCust(true); setNewCust(n => ({ ...n, company_name: custQ.trim() })) }} className="text-[11px] font-semibold text-[#00863F] hover:underline mt-1.5">+ Create new customer</button>
                        ) : (
                          <div className="mt-2 rounded-lg border border-[#037f4c]/30 bg-[#037f4c]/5 p-3 space-y-2">
                            <p className="text-xs font-semibold text-[#037f4c]">New customer - added to the Customers board</p>
                            <input value={newCust.company_name} onChange={e => setNewCust(n => ({ ...n, company_name: e.target.value }))} placeholder="Company name *" className={inp}/>
                            <div className="grid grid-cols-2 gap-2">
                              <input type="email" value={newCust.email} onChange={e => setNewCust(n => ({ ...n, email: e.target.value }))} placeholder="Email" className={inp}/>
                              <input value={newCust.phone} onChange={e => setNewCust(n => ({ ...n, phone: fmtPhone(e.target.value) }))} inputMode="tel" placeholder="Phone" className={inp}/>
                            </div>
                            <textarea rows={2} value={newCust.billing_address} onChange={e => setNewCust(n => ({ ...n, billing_address: e.target.value }))} placeholder="Billing address" className={inp + ' resize-none'}/>
                            <textarea rows={2} value={newCust.shipping_address} onChange={e => setNewCust(n => ({ ...n, shipping_address: e.target.value }))} placeholder="Shipping address" className={inp + ' resize-none'}/>
                            <div className="flex justify-end gap-2">
                              <button type="button" onClick={() => setShowNewCust(false)} className="text-xs px-3 py-1.5 rounded-lg border border-[#E4E6EE] text-gray-500">Cancel</button>
                              <button type="button" onClick={saveNewCustomer} disabled={newCustBusy} className="text-xs px-3 py-1.5 rounded-lg bg-[#037f4c] text-white font-semibold disabled:opacity-60">{newCustBusy ? 'Creating...' : 'Create & link'}</button>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="relative">
                        <input value={leadQ} onChange={e => setLeadQ(e.target.value)} placeholder="Search leads to convert…" className={inp}/>
                        {leadQ.trim().length >= 2 && (
                          <div className="absolute z-20 mt-1 w-full max-h-56 overflow-auto bg-white border border-[#E4E6EE] rounded-lg shadow-lg">
                            {leadSearching ? <div className="px-3 py-2 text-sm text-gray-400">Searching…</div>
                              : leadResults.length ? leadResults.map(l => (
                                <button type="button" key={l.id} onMouseDown={e => e.preventDefault()} onClick={() => pickLead(l)} className="block w-full text-left px-3 py-2 text-sm text-[#1A1D2E] hover:bg-gray-50 truncate">{l.company_name}</button>
                              )) : <div className="px-3 py-2 text-sm text-gray-400">No matching leads</div>}
                          </div>
                        )}
                        <p className="text-[11px] text-amber-600 mt-1">Pick a lead — it moves from the Leads board to Customers when you save this order.</p>
                      </div>
                    )}
                  </>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Email <span className="text-red-500">*</span></label>
                  <input type="text" required placeholder="Shipment emails go here" value={form.customer_email} onChange={e => setForm(p => ({ ...p, customer_email: e.target.value }))} className={inp}/>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Phone</label>
                  <input value={form.customer_phone} onChange={e => setForm(p => ({ ...p, customer_phone: fmtPhone(e.target.value) }))} inputMode="tel" placeholder="(555) 123-4567" className={inp}/>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Billing Address</label>
                  <textarea rows={2} value={form.billing_address} onChange={e => setForm(p => ({ ...p, billing_address: e.target.value }))} className={inp + ' resize-none'} placeholder="Bill-to address"/>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Shipping Address</label>
                  {form.customer_id && shipAddrs.length > 0 && (
                    <select value="" onChange={e => { if (e.target.value) setForm(p => ({ ...p, shipping_address: e.target.value })) }} className={inp + ' mb-1.5 cursor-pointer'}>
                      <option value="">📍 Choose a saved ship-to address…</option>
                      {shipAddrs.map(a => <option key={a.id} value={a.address}>{(a.label ? a.label + ' — ' : '') + (a.address || '').replace(/\n+/g, ', ').slice(0, 70)}</option>)}
                    </select>
                  )}
                  <textarea rows={2} value={form.shipping_address} onChange={e => setForm(p => ({ ...p, shipping_address: e.target.value }))} className={inp + ' resize-none'} placeholder="Ship-to address"/>
                  {form.customer_id && (form.shipping_address || '').trim() && !shipAddrs.some(a => (a.address || '').trim() === (form.shipping_address || '').trim()) && (
                    <button type="button" onClick={saveShipAddr} className="text-[11px] font-semibold text-[#00863F] hover:underline mt-1">＋ Save this as a ship-to address for this customer</button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Financial */}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider mb-3">Financial</p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-gray-400 mb-1.5">Total Value ($)</label>
                <input type="number" min="0" step="0.01" value={form.total_amount} readOnly={linesTotal > 0} title={linesTotal > 0 ? 'Set by the line items, which is what the order PDF prints.' : undefined} onChange={e => setForm(p => ({ ...p, total_amount: e.target.value }))} className={linesTotal > 0 ? inp + ' bg-gray-50 text-gray-500' : inp}/>
                <div className="flex items-center gap-2 mt-1">
                  <span className="text-[11px] text-gray-400">Line items total: {fmt$(linesTotal)}</span>
                  <button type="button" onClick={() => setForm(p => ({ ...p, total_amount: String(Number(linesTotal.toFixed(2))) }))} className="text-[11px] font-semibold text-[#00863F] hover:underline">Use line total</button>
                </div>
              </div>
              <div>
                <label className="block text-xs text-gray-400 mb-1.5">PO Document URL</label>
                <input value={form.purchase_order_url} onChange={e => setForm(p => ({ ...p, purchase_order_url: e.target.value }))} className={inp} placeholder="https://…"/>
              </div>
              <div>
                <label className="block text-xs text-gray-400 mb-1.5">📎 Upload Purchase Order <span className="normal-case text-gray-300">(PDF or image — we&rsquo;ll store it &amp; auto-read the fields)</span></label>
                <PoExtractUpload salesOrderId={editing?.id} onExtracted={(d, p) => setForm(prev => ({
                  ...prev,
                  purchase_order_url: p || prev.purchase_order_url,
                  order_number: d.po_number || prev.order_number,
                  customer_email: d.customer_email || prev.customer_email,
                  shipping_address: d.ship_to_address || prev.shipping_address,
                  order_date: d.order_date || prev.order_date,
                  ship_date: d.ship_date || prev.ship_date,
                  total_amount: (d.total != null ? String(d.total) : prev.total_amount),
                }))}/>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">Packing List URL</label>
                  <input value={form.packing_slip_url} onChange={e => setForm(p => ({ ...p, packing_slip_url: e.target.value }))} className={inp}/>
                </div>
                <div>
                  <label className="block text-xs text-gray-400 mb-1.5">BOL</label>
                  <input value={form.bol} onChange={e => setForm(p => ({ ...p, bol: e.target.value }))} className={inp}/>
                </div>
              </div>
            </div>
          </div>

          {/* Comments */}
          <div>
            <label className="block text-xs text-gray-400 mb-1.5">Additional Comments</label>
            <textarea rows={2} value={form.additional_comments} onChange={e => setForm(p => ({ ...p, additional_comments: e.target.value }))} className={inp + ' resize-none'}/>
          </div>
          {editing && <OrderShipmentLog orderId={editing.id} currentUserEmail={userEmail} />}

          {editing && (
            <div className="pt-4 border-t border-[#E4E6EE]">
              <Comments recordType="sales_order" recordId={editing.id} currentUserEmail={userEmail} title="Comments & @mentions" />
              <ItemHistory recordId={editing.id} recordType="sales_order" />
            </div>
          )}
          {editing && (
            <div className="pt-4 border-t border-[#E4E6EE]">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-3">Documents</p>
              <div className="space-y-4">
                {[
                  { rt: 'sales_order_po_copy', label: 'Customer PO' },
                  { rt: 'sales_order_so_copy', label: 'Sales Order copy' },
                  { rt: 'sales_order_artwork', label: 'Artwork files' },
                  { rt: 'sales_order_other', label: 'Other documents' },
                ].map(d => (
                  <div key={d.rt}>
                    <label className="block text-[11px] font-medium text-gray-500 mb-1">{d.label}</label>
                    <FileUpload supabase={sb} recordType={d.rt} recordId={editing.id} currentUserEmail={userEmail} />
                  </div>
                ))}
              </div>
            </div>
          )}
          {editing && (
            <div className="pt-4 border-t border-[#E4E6EE]">
              <CustomerProofPanel supabase={sb} orderId={editing.id} defaultEmail={form.customer_email} defaultTitle={form.notes} />
            </div>
          )}
          {editing && <VersionHistory orderId={editing.id} />}
          {form.customer_id && <div className="pt-3"><LastInvoice customerId={form.customer_id} /></div>}
          </>)}
          {/* Line Items */}
          {tab === 'items' && (
          <div>
            <div className="flex items-center justify-between mb-3 flex-wrap gap-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider">Line Items</p>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button onClick={() => addLine({ description: 'Freight & Delivery', unit_of_measure: 'ea' })} className="text-xs px-2.5 py-1 rounded bg-[#EEF4FF] hover:bg-[#E0EAFE] text-[#3B6FE0] font-medium transition-colors">+ Freight &amp; Delivery</button>
                <button onClick={() => addLine({ description: 'Sales Tax', unit_of_measure: 'ea' })} className="text-xs px-2.5 py-1 rounded bg-[#EEF4FF] hover:bg-[#E0EAFE] text-[#3B6FE0] font-medium transition-colors">+ Sales Tax</button>
                <button onClick={() => addLine()} className="text-xs px-2.5 py-1 rounded bg-[#F5F6FA] hover:bg-gray-600 text-gray-500 transition-colors">+ Add Line</button>
              </div>
            </div>
            <div className="flex items-start gap-2 text-[11px] rounded-lg px-3 py-2 mb-2 bg-[#EFF6FF] border border-[#DBEAFE] text-[#1D4ED8]">
              <span>🔗</span>
              <span><b>Inventory-linked (Ultron).</b> SKUs pull live from the Inventory board (prices are the set default). A price you set here stays on this order only — Inventory is never overwritten. Brand-new SKUs are added to Inventory on save.</span>
            </div>
            {linesMissingBom.length > 0 && (
              <div className="rounded-lg px-3 py-2 bg-red-50 border border-red-200 text-[11px] text-red-700">
                <span className="font-semibold">{linesMissingBom.length === 1 ? '1 line needs' : linesMissingBom.length + ' lines need'} a BOM before production can run:</span>{' '}
                <span className="font-mono">{linesMissingBom.join(', ')}</span>
                {BOM_GATE === 'warn' && <span className="text-red-500"> &#8212; you can still save, but it will ask first.</span>}
              </div>
            )}
            <div className="space-y-6">
              {editLines.map((line, i) => (
                <div key={line._key} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); reorderLine(line._key) }} className={`rounded-xl border overflow-hidden shadow-[0_2px_6px_rgba(16,24,40,0.08)] border-l-[6px] ${line.sku_flagged ? 'border-amber-300 border-l-amber-500 bg-amber-50/40' : 'border-[#DCE3EA] border-l-[#037f4c] bg-white'}`}>
                  <div className={`flex flex-wrap sm:flex-nowrap items-center gap-2 px-4 py-3 border-b ${line.sku_flagged ? 'bg-amber-100/60 border-amber-200' : 'bg-[#EEF6F1] border-[#D5E8DC]'}`}>
                    <span draggable onDragStart={e => { e.dataTransfer.setData('text/plain', line._key); e.dataTransfer.effectAllowed = 'move'; dragLineKey.current = line._key }} onDragEnd={() => { setTimeout(() => { dragLineKey.current = null }, 0) }} className="text-gray-400 cursor-grab active:cursor-grabbing select-none shrink-0 text-xs" title="Drag to reorder line">&#8942;&#8942;</span>
                    <span className="shrink-0 text-[11px] font-bold uppercase tracking-wide text-white rounded-md px-2 py-1" style={{ background: '#037f4c' }}>Item {i + 1}</span>
                    {/* SKU with typeahead */}
                    <div className="relative flex-1 min-w-[45%] sm:min-w-0">
                      <input value={skuDropdown === i ? skuQ : (line.sku || '')}
                        onFocus={() => { setSkuDropdown(i); setSkuQ(line.sku || '') }}
                        onBlur={() => setTimeout(() => setSkuDropdown(null), 200)}
                        onChange={e => {
                          const v = e.target.value
                          setSkuQ(v)
                          // Typing over a linked line used to leave it pointing at the old
                          // product: the dot stayed green, the ladder stayed the old one, and
                          // the line saved against the wrong SKU entirely. Only the stale
                          // description gave it away. Drop the link the moment the text stops
                          // matching the product it was linked to, so the conversion follows
                          // the SKU on screen. Left alone when the linked product is not in
                          // the loaded list (inactive), where a mismatch cannot be proven.
                          const linked = products.find(p => p.id === line.product_id)
                          const drifted = !!linked && linked.sku.trim().toLowerCase() !== v.trim().toLowerCase()
                          updateLine(line._key, {
                            sku: v,
                            sku_flagged: !v,
                            ...(drifted ? { product_id: null, uom_factor: '', partial_ack: false } : {}),
                          })
                        }}
                        placeholder="SKU"
                        className={`w-full bg-white border ${line.sku_flagged ? 'border-amber-500/40' : 'border-[#E4E6EE]'} text-emerald-400 placeholder-gray-600 rounded px-2 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500 transition`}/>
                      {line.product_id
                        ? <span title="Linked to Inventory" className="absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#10B981', fontSize: '10px' }}>●</span>
                        : (line.sku ? <span title="New SKU — added to Inventory on save" className="absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#F59E0B', fontSize: '10px' }}>●</span> : null)}
                      {skuDropdown === i && skuMatches.length > 0 && (
                        <div className="absolute top-full left-0 right-0 bg-white border border-[#E4E6EE] rounded-lg shadow-xl z-10 overflow-hidden mt-0.5 max-h-40 overflow-y-auto">
                          {skuMatches.map(p => (
                            <button key={p.id} onMouseDown={() => {
                              updateLine(line._key, { sku: p.sku, description: p.product_name, product_id: p.id, sku_flagged: false, our_part_number: p.our_part_number || line.our_part_number, supplier_part_number: p.supplier_part_number || line.supplier_part_number, unit_price: (() => { const px = p.wholesale_price ?? p.msrp ?? p.unit_cost; return (px != null && !line.unit_price) ? String(px) : line.unit_price })() })
                              setSkuDropdown(null)
                            }} className="w-full text-left px-3 py-2 text-xs border-b border-[#E4E6EE] last:border-0 hover:bg-[#F5F6FA] transition-colors">
                              <span className="text-emerald-400 font-mono font-bold">{p.sku}</span>
                              <span className="text-[#374151] ml-2">{p.product_name}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <input value={line.description} onChange={e => updateLine(line._key, { description: e.target.value })}
                      placeholder="Description" className="flex-1 min-w-0 order-last basis-full sm:order-none sm:basis-0 bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 transition"/>
                    <button onClick={() => removeLine(line._key)} className="text-red-400 hover:text-red-300 p-1 rounded hover:bg-red-500/10 transition-colors shrink-0">
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
                    </button>
                  </div>
                  <div className="p-4 space-y-3">
                  {lineHasNoRoute(line.sku) && (
                    <div className="flex items-center gap-2 rounded-md px-2 py-1.5 bg-red-50 border border-red-200">
                      <span className="text-red-600 text-xs shrink-0" aria-hidden>&#9888;</span>
                      <span className="text-[11px] text-red-700 font-medium min-w-0 flex-1">
                        No production board will see <span className="font-mono font-bold">{line.sku}</span>: it has no production line. In Inventory &gt; Products &amp; Inventory, open this SKU and set Production line (Straw, Cutlery, Molding or Bags). Until then production never gets a work order for this line.
                      </span>
                    </div>
                  )}
                  {lineNeedsBom(line.sku) && (
                    <div className="flex items-center gap-2 rounded-md px-2 py-1.5 bg-red-50 border border-red-200">
                      <span className="text-red-600 text-xs shrink-0" aria-hidden>&#9888;</span>
                      <span className="text-[11px] text-red-700 font-medium min-w-0 flex-1">
                        No BOM on file for <span className="font-mono font-bold">{line.sku}</span> &#8212; production cannot cost or schedule it.
                      </span>
                      <button type="button" onClick={() => openBomFor(line.sku)} disabled={bomLoading}
                        className="shrink-0 text-[11px] font-semibold px-2 py-1 rounded-md bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white transition-colors">
                        {bomLoading ? '...' : 'Create BOM'}
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-2 md:grid-cols-12 gap-3 items-start">
                    {([['quantity','Qty ordered'],['completed_qty','Qty done']] as const).map(([key, label]) => (
                      <label key={key} className="md:col-span-2 block"><span className="block text-[11px] font-medium text-gray-500 mb-1">{label}</span>
                        <input value={(line as any)[key]} onChange={e => updateLine(line._key, { [key]: e.target.value, ...(key === 'quantity' ? { partial_ack: false } : {}) })}
                          placeholder={label} className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition"/></label>
                    ))}
                    <div className="col-span-2 md:col-span-3"><span className="block text-[11px] font-medium text-gray-500 mb-1">Unit of measure</span>
                      <UomCell line={line} prod={products.find(p => p.id === line.product_id) ?? products.find(p => p.sku === line.sku)}
                        onChange={patch => updateLine(line._key, patch)} /></div>
                    <label className="md:col-span-2 block"><span className="block text-[11px] font-medium text-gray-500 mb-1">Unit price</span>
                      <span className="relative block"><span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-400 pointer-events-none">$</span>
                      <input value={line.unit_price} onChange={e => updateLine(line._key, { unit_price: e.target.value })} inputMode="decimal"
                        placeholder="0.00" className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition !pl-6"/></span></label>
                    <div className="md:col-span-3 text-right"><span className="block text-[11px] font-medium text-gray-500 mb-1">Line total</span>
                      <span className="block py-2 text-base font-bold text-[#1A1D2E]">{(() => { const q = parseFloat(line.quantity) || 0; const u = parseMoney(line.unit_price) || 0; return u ? '$' + (q * u).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'; })()}</span></div>
                  </div>
                  {line.sku && <PriceHint sku={line.sku} />}
                  <div className="grid grid-cols-2 md:grid-cols-12 gap-3 items-start">
                    <label className="md:col-span-3 block"><span className="block text-[11px] font-medium text-gray-500 mb-1">Item status (portal)</span>
                      <select value={line.production_status} onChange={e => updateLine(line._key, { production_status: e.target.value })}
                        title="Status the client sees for this item in the portal" className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition">
                        <option value="">Auto</option>
                        {line.production_status && !(LINE_STATUSES as readonly string[]).includes(line.production_status) && <option value={line.production_status}>{line.production_status}</option>}
                        {LINE_STATUSES.map(st => <option key={st} value={st}>{st}</option>)}
                      </select></label>
                    <label className="md:col-span-3 block"><span className="block text-[11px] font-medium text-gray-500 mb-1">Packaging</span>
                      <input value={line.packaging} onChange={e => updateLine(line._key, { packaging: e.target.value })} placeholder="Packaging" className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition"/></label>
                    <label className="col-span-2 md:col-span-6 block"><span className="block text-[11px] font-medium text-gray-500 mb-1">Details / specs</span>
                      <input value={line.added_details} onChange={e => updateLine(line._key, { added_details: e.target.value })} placeholder="Details / Specs" className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition"/></label>
                    <label className="md:col-span-3 block"><span className="block text-[11px] font-medium text-gray-500 mb-1">Our part #</span>
                      <input value={line.our_part_number} onChange={e => updateLine(line._key, { our_part_number: e.target.value })} placeholder="Our Part #" className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition font-mono"/></label>
                    <label className="md:col-span-3 block"><span className="block text-[11px] font-medium text-gray-500 mb-1">Supplier part #</span>
                      <input value={line.supplier_part_number} onChange={e => updateLine(line._key, { supplier_part_number: e.target.value })} placeholder="Supplier Part #" className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 transition font-mono"/></label>
                  </div>
                  </div>
                </div>
              ))}
              {editLines.length === 0 && (
                <p className="text-gray-600 text-xs text-center py-4">No line items. Click &quot;+ Add Line&quot; to add products.</p>
              )}
            </div>
          </div>
          )}
        </div>

        <div className="shrink-0 px-4 sm:px-6 py-4 border-t border-[#E4E6EE] space-y-3">
          {err && <div className="bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2"><p className="text-red-400 text-xs">{err}</p></div>}
          {editing && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] text-gray-400">Customer email:</span>
              <button type="button" onClick={onSendAck} disabled={emailBusy !== null} title="Email the Order Acknowledgement (items, quantities and prices) to the customer, with a separate internal copy to Rudy, Robert, Finance, Veejay and Shea" className="text-xs px-3 py-1.5 rounded-lg border border-blue-500/30 bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-50 transition-colors">{emailBusy === 'ack' ? 'Sending…' : '\uD83D\uDCE7 Send Acknowledgement'}</button>
              <button type="button" onClick={onOpenSOConfirm} disabled={emailBusy !== null || !canSendSO} title={canSendSO ? 'Send the Sales Order Confirmation (with confirmation pop-up)' : 'Add a customer, both addresses, payment terms and a line item first'} className="text-xs px-3 py-1.5 rounded-lg border border-emerald-600/30 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 transition-colors">{emailBusy === 'so' ? 'Sending…' : '\uD83D\uDCE7 Send SO Confirmation'}</button>
            </div>
          )}
          <div className="flex flex-wrap gap-2 sm:gap-3">
            {editing && (
              <button onClick={onDelete} className="text-sm px-3 py-2.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors" title="Delete">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
              </button>
            )}
            {editing && (
              <button onClick={onDuplicate} disabled={saving} className="text-sm px-3 py-2.5 rounded-lg border border-[#E4E6EE] text-gray-600 hover:bg-[#F0F2F7] disabled:opacity-50 transition-colors inline-flex items-center gap-1.5" title="Duplicate this order">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2"/></svg>
                Duplicate
              </button>
            )}
            <button onClick={onClose} className="flex-1 text-sm px-4 py-2.5 rounded-lg border border-[#E4E6EE] text-gray-400 hover:text-gray-700 transition-colors">Cancel</button>
            <button onClick={onDownloadSalesOrder} disabled={!(editing || form.notes.trim() || editLines.some(l => l.sku || l.description))}
              title={(editing || form.notes.trim() || editLines.some(l => l.sku || l.description)) ? 'Download a customer-ready Sales Order PDF' : 'Add an order name or a line item to enable download'}
              className="flex-1 justify-center inline-flex items-center gap-1.5 text-sm px-4 py-2.5 rounded-lg border border-emerald-600/40 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3"/></svg>
              Sales Order
            </button>
            <button onClick={guardedSave} disabled={saving}
              className="mon-btn flex-1 justify-center !py-2.5">
              {saving ? 'Saving…' : 'Save Order'}
            </button>
          </div>
        </div>
      </div>
      </div>
      {bomProduct && (
        <div className="fixed inset-0 z-[60]">
          <BomEditor product={bomProduct} onClose={() => { setBomProduct(null); loadBomCoverage() }} onUpdate={loadBomCoverage} />
        </div>
      )}
    </>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────
// Money typed by people: "$23.33", "1,250.00", " 0.5 " all mean a number. NaN only when it really isn't one.
const parseMoney = (v: unknown) => { const t = String(v ?? '').replace(/[$,\s]/g, ''); return t === '' ? 0 : parseFloat(t) }

export default function OrdersPage() {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [orders, setOrders] = useState<SalesOrder[]>([])
  const [walmartTotal, setWalmartTotal] = useState(0)
  const [chewyTotal, setChewyTotal] = useState(0)
  useEffect(() => {
    // Include open Walmart + Chewy order value in the board's Total Value stat.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sb.from('walmart_board_orders').select('total_value, group_name, status, archived').eq('archived', false).then(({ data }: any) => {
      const t = ((data as any[]) || []).filter(r => { const d = ['Shipped','Closed','Cancelled','Completed','Invoiced']; return !d.includes(String(r.status || '')) && !d.includes(String(r.group_name || '')) }).reduce((s: number, r: any) => s + (Number(r.total_value) || 0), 0)
      setWalmartTotal(t)
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sb.from('chewy_board_orders').select('total_value, group_name, status, archived').eq('archived', false).then(({ data }: any) => {
      const t = ((data as any[]) || []).filter(r => { const d = ['Shipped','Closed','Cancelled','Completed','Invoiced']; return !d.includes(String(r.status || '')) && !d.includes(String(r.group_name || '')) }).reduce((s: number, r: any) => s + (Number(r.total_value) || 0), 0)
      setChewyTotal(t)
    })
  }, [sb])

  // Deep-link: open the item referenced by ?item=<id> in the URL (used by @mention notifications).
  const deepLinkOpenedRef = useRef<string | null>(null)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const openId = new URLSearchParams(window.location.search).get('item')
    if (!openId || deepLinkOpenedRef.current === openId) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const target = (orders as any[]).find((x) => x && x.id === openId)
    if (target) { deepLinkOpenedRef.current = openId; openEdit(target) }
  }, [orders]) // eslint-disable-line react-hooks/exhaustive-deps
  // ?view=walmart|chewy opens the right tab. A mention on a Walmart order links here,
  // and without this the pipeline opens on Sales Orders — that board never renders the
  // Walmart row, so its own deep link cannot find it and the reader sees a bare list.
  const [view, setView] = useState<'board'|'table'|'walmart'|'chewy'|'civildoody'|'online'>(() => {
    if (typeof window === 'undefined') return 'board'
    const v = new URLSearchParams(window.location.search).get('view')
    return (v === 'walmart' || v === 'chewy' || v === 'civildoody' || v === 'online' || v === 'table') ? v : 'board'
  })
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [showEmpty, setShowEmpty] = useState(false)
  const [groupBy, setGroupBy] = useState<'section'|'status'>('section')
  const dragId = useRef<string | null>(null)
  // Board drag & drop (mouse + touch). Zones are "group::index" so a drop lands exactly
  // where the pointer is — between two rows, or at the end of a group.
  const dropHandlerRef = useRef<(id: string, grp: string, idx: number) => void>(() => {})
  const boardDnd = usePointerDnd({ onDrop: (id, zone) => { const i = zone.lastIndexOf('::'); dropHandlerRef.current(id, zone.slice(0, i), Number(zone.slice(i + 2)) || 0) } })
  const autoSORef = useRef<string>('')
  const moveOrder = async (id: string, targetSection: string, targetIndex: number) => {
    const moving = orders.find(o => o.id === id); if (!moving) return
    const rest = orders.filter(o => o.id !== id)
    const inSec = (o: SalesOrder) => (o.order_section || 'Make To Stock') === targetSection
    const targetItems = rest.filter(inSec).sort((a,b) => (a.board_position ?? 0) - (b.board_position ?? 0))
    const others = rest.filter(o => !inSec(o))
    targetItems.splice(Math.min(targetIndex, targetItems.length), 0, { ...moving, order_section: targetSection })
    const reindexed = targetItems.map((o, i) => ({ ...o, order_section: targetSection, board_position: i }))
    const before = orders
    setOrders([...others, ...reindexed])
    dragId.current = null
    // Only write rows whose place actually changed, and put the board back if any write fails.
    const changed = reindexed.filter(o => { const b = before.find(x => x.id === o.id); return !b || b.order_section !== o.order_section || (b.board_position ?? null) !== o.board_position })
    const results = await Promise.all(changed.map(o => sb.from('sales_orders').update({ order_section: o.order_section, board_position: o.board_position }).eq('id', o.id)))
    const failed = results.find(r => r.error)
    if (failed?.error) {
      setOrders(before)
      setInlineErr('Could not move the order: ' + failed.error.message)
      setTimeout(() => setInlineErr(''), 6000)
    }
  }
  // Inline edits from the board rows (no modal needed) — route status through the real workflow.
  async function inlineStatus(o: SalesOrder, newStatus: string) {
    if (!newStatus || newStatus === o.status) return
    const prev = o.status
    setOrders(prevOrders => prevOrders.map(x => x.id === o.id ? { ...x, status: newStatus } : x))
    try {
      const { error: stErr } = await sb.from('sales_orders').update({ status: newStatus }).eq('id', o.id)
      if (stErr) {
        setOrders(prevOrders => prevOrders.map(x => x.id === o.id ? { ...x, status: prev } : x))
        setInlineErr('Could not change the status: ' + stErr.message)
        setTimeout(() => setInlineErr(''), 6000)
        return
      }
      const result = await onStatusChange(o.id, newStatus as OrderStatus, prev as OrderStatus)
      if (result?.message) setFlowToast({ message: result.message, undoData: result.undoData })
      // Ask what is actually going out before anything is written.
      if (newStatus === 'Ready to Ship') setShipPrompt({ id: o.id, number: o.order_number || 'Order', customer: orderCustomerName(o), carrier: o.carrier ?? null })
    } catch (e: any) {
      // The status itself saved; only the follow-on workflow failed. Say so instead of hiding it.
      setInlineErr('Status saved, but the follow-up step failed: ' + (e?.message || e))
      setTimeout(() => setInlineErr(''), 6000)
    }
  }
  async function inlineField(id: string, field: 'required_ship_date', value: string) {
    const prevVal = (orders.find(o => o.id === id) as any)?.[field] ?? null
    setOrders(prevOrders => prevOrders.map(x => x.id === id ? { ...x, [field]: value } : x))
    try {
      const { data, error } = await sb.from('sales_orders')
        .update({ [field]: value || null, updated_at: new Date().toISOString() })
        .eq('id', id).select('id')
      if (error || !data || data.length === 0) throw error || new Error('no rows updated')
    } catch (e) {
      // Revert the optimistic change so the board always reflects what actually saved.
      setOrders(prevOrders => prevOrders.map(x => x.id === id ? ({ ...x, [field]: prevVal } as any) : x))
      setInlineErr('Could not save the ship date — please try again.')
      setTimeout(() => setInlineErr(''), 5000)
      console.error('inlineField save failed', e)
    }
  }
  // ── Change audit: notify when an order is edited after production has started ──
  const POST_PROCESSING = ['In Production','QC','Ready for Packing List','Ready to Ship','Ready at Will Call','Partially Shipped','Ready for Invoice','Shipped','Completed']
  async function auditOrderChange(orig: SalesOrder) {
    if (!POST_PROCESSING.includes(orig.status)) return
    const changes: string[] = []
    const cmp = (label: string, oldV: any, newV: any) => { const a = String(oldV ?? '').trim(); const b = String(newV ?? '').trim(); if (a !== b) changes.push(`${label}: "${a || '—'}" → "${b || '—'}"`) }
    cmp('Status', orig.status, form.status)
    cmp('PO #', orig.po_number, form.po_number)
    cmp('Ship date', (orig as any).required_ship_date, form.ship_date)
    cmp('Total', orderValue(orig), form.total_amount)
    cmp('Ship-to', orig.shipping_address, form.shipping_address)
    if (!changes.length) return
    const who = userEmail || 'someone'
    try { await logActivity(orig.id, userEmail, `⚠️ Edited after production started by ${who} — ${changes.join('; ')}`) } catch { /* */ }
    const recips = ['rudyp@beyondgreenbiotech.com', 'accounting@byndgrn.com']
    for (const r of recips) {
      try { await sb.from('notifications').insert({ recipient_email: r, sender_email: userEmail || 'system', message: `Order ${orig.order_number || ''} changed after production: ${changes.slice(0, 3).join('; ')}`, page: 'Sales Orders', is_read: false, context_url: `/sales/orders?item=${orig.id}` }) } catch { /* */ }
    }
  }
  // ── Custom columns (fully user-defined) ───────────────────
  async function addColumn() {
    const label = window.prompt('New column name:')
    if (!label || !label.trim()) return
    const raw = (window.prompt('Column type — text, number, or date:', 'text') || 'text').trim().toLowerCase()
    const ftype = ['text', 'number', 'date'].includes(raw) ? raw : 'text'
    const pos = (columns.length ? Math.max(...columns.map(c => c.position)) : 0) + 1000
    const { data } = await sb.from('so_columns').insert({ label: label.trim(), ftype, position: pos }).select('*').single()
    if (data) setColumns(cs => [...cs, data as any])
  }
  async function deleteColumn(id: string) {
    if (!window.confirm('Delete this column? (Order values are kept but hidden.)')) return
    await sb.from('so_columns').delete().eq('id', id)
    setColumns(cs => cs.filter(c => c.id !== id))
  }
  // Custom-column cells: update the screen per keystroke, write once typing pauses
  // (a write per keystroke could land out of order and drop characters).
  const cellTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  function setCell(orderId: string, colId: string, value: string) {
    let cf: Record<string, any> = {}
    setOrders(prev => prev.map(x => {
      if (x.id !== orderId) return x
      cf = { ...(((x as any).custom_fields) || {}), [colId]: value }
      return ({ ...x, custom_fields: cf } as any)
    }))
    clearTimeout(cellTimers.current[orderId])
    cellTimers.current[orderId] = setTimeout(async () => {
      const { error } = await sb.from('sales_orders').update({ custom_fields: cf }).eq('id', orderId)
      if (error) { setInlineErr('Could not save that cell: ' + error.message); setTimeout(() => setInlineErr(''), 6000) }
    }, 600)
  }
  useItemDeepLink(orders, openEdit)
  // Deep-link a status from the dashboard workflow tiles (e.g. /sales/orders?status=On%20Hold).
  useEffect(() => {
    if (typeof window === 'undefined') return
    const s = new URLSearchParams(window.location.search).get('status')
    if (s) { setStatusFilter(s); setView('board') }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [customers, setCustomers] = useState<Customer[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [portals, setPortals] = useState<PortalClient[]>([])
  const [flaggedMap, setFlaggedMap] = useState<Record<string, number>>({})
  const [noPartMap, setNoPartMap] = useState<Record<string, any[]>>({})
  const [requestingPart, setRequestingPart] = useState(false)
  const [columns, setColumns] = useState<{ id: string; label: string; ftype: string; position: number }[]>([])
  const [inlineErr, setInlineErr] = useState('')
  const [woMap, setWoMap] = useState<Record<string, number>>({}) // soId → wo_number
  // Every work order raised for an order on the production boards (cutlery, molding, bags, straw).
  // A multi-line PO (cutlery + straws + bags) shows one chip per board.
  type Route = { board: string; board_key: string; route: string; wo_code: string | null; wo_status: string | null; target: number; made: number }
  const [routeMap, setRouteMap] = useState<Record<string, Route[]>>({})
  const loadRoutes = useCallback(async (ids: string[]) => {
    if (!ids.length) { setRouteMap({}); return }
    const out: Record<string, Route[]> = {}
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await sb.rpc('so_production_routes', { p_orders: ids.slice(i, i + 200) })
      for (const r of (data || []) as any[]) (out[r.sales_order_id] ||= []).push({ board: r.board, board_key: r.board_key, route: r.route, wo_code: r.wo_code, wo_status: r.wo_status, target: Number(r.target) || 0, made: Number(r.made) || 0 })
    }
    setRouteMap(out)
  }, [sb])
  const [userEmail, setUserEmail] = useState('')
  const [shipPrompt, setShipPrompt] = useState<{ id: string; number: string; customer: string; carrier: string | null } | null>(null)
  const [userRole, setUserRole] = useState('')
  const [verifySlip, setVerifySlip] = useState<SalesOrder | null>(null)
  const [slipChecks, setSlipChecks] = useState({ qty: false, desc: false, po: false })
  const [loading, setLoading] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string|null>(null)
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)
  const [flowToast, setFlowToast] = useState<{message:string; undoData?:any} | null>(null)
  const [inventoryCheckOrder, setInventoryCheckOrder] = useState<SalesOrder | null>(null)
  const ms = useMultiSelect<SalesOrder>()
  const [search, setSearch] = useState('')
  // Deep link: ?q=term pre-fills the search (used by Analytics drill-downs).
  useEffect(() => { const v = new URLSearchParams(window.location.search).get('q'); if (v) setSearch(v) }, [])
  const [sectionTab, setSectionTab] = useState('All')
  const [statusFilter, setStatusFilter] = useState('All')
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [expandedCompletedIds, setExpandedCompletedIds] = useState<Set<string>>(new Set())
  const [completedOpen, setCompletedOpen] = useState(false)
  const [shippedOrderIds, setShippedOrderIds] = useState<Set<string>>(new Set())
  const [shipCounts, setShipCounts] = useState<Record<string, number>>({})
  const [editOpen, setEditOpen] = useState(false)
  const [editingOrder, setEditingOrder] = useState<SalesOrder | null>(null)
  const [form, setForm] = useState<F>(emptyForm)
  const [editLines, setEditLines] = useState<EditLineState[]>([])
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [loadError, setLoadError] = useState('')

  // Re-read the product catalog each time the order window opens, so a SKU added to
  // Inventory (or changed there) after this page loaded shows its real UOM conversion
  // instead of a stale "Pieces per pack is not set" warning.
  useEffect(() => {
    if (!editOpen) return
    sb.from('products').select('id,sku,product_name,unit_cost,wholesale_price,msrp,unit_of_measure,our_part_number,supplier_part_number,pieces_per_pack,packs_per_case,cases_per_pallet,case_qty').eq('is_active', true).order('sku')
      .then(({ data }) => { if (data) setProducts(data as Product[]) })
  }, [editOpen, sb])

  const load = useCallback(async () => {
    setLoading(true); setLoadError('')
    const [{ data: o, error: oErr }, { data: c }, { data: p }, { data: fl }, { data: wo }, { data: sh }, { data: pc }] = await Promise.all([
      sb.from('sales_orders').select('*, customer:customers(id,company_name,email,phone,city,state)').eq('archived', false).eq('is_active', true).order('created_at', { ascending: false }),
      sb.from('customers').select('id,company_name').eq('board', 'customer').eq('is_active', true).order('company_name'),
      sb.from('products').select('id,sku,product_name,unit_cost,wholesale_price,msrp,unit_of_measure,our_part_number,supplier_part_number,pieces_per_pack,packs_per_case,cases_per_pallet,case_qty').eq('is_active', true).order('sku'),
      sb.from('sales_order_lines').select('id, sales_order_id, sku, product_id, description, quantity, unit_of_measure, line_number'),
      sb.from('work_orders').select('wo_number,notes').order('wo_number'),
      // Fetch every shipment (not just fully-'Shipped' ones) so we can both (a) know which
      // orders are truly done — only a 'Shipped' shipment counts toward that, a partial still
      // leaves the order open (see isCompleted below) — and (b) show how many shipments/
      // partials have gone out per order on the board.
      sb.from('shipments').select('sales_order_id, order_id, status').not('sales_order_id', 'is', null),
      sb.from('portal_clients').select('id, customer_id, company_name, name, email, approved_at, last_login_at').eq('is_active', true),
    ])
    if (!userEmail) { sb.auth.getUser().then(({ data }) => { if (data.user?.email) { setUserEmail(data.user.email); sb.from('erp_user_roles').select('role').eq('email', data.user.email).maybeSingle().then(({ data: r }) => setUserRole((r as any)?.role || '')) } }) }
    if (oErr) setLoadError('Failed to load orders: ' + oErr.message)
    else if (o) setOrders((o as SalesOrder[]).filter(so => {
      // Walmart orders live on the dedicated Walmart board (its own table), so keep them out of
      // this list entirely. Chewy orders stay in the list (they have no separate table) and are
      // shown on the Chewy Orders tab while being excluded from All Orders at render time.
      const sec = so.order_section ?? ''
      const cust = (so.customer?.company_name ?? '').trim().toLowerCase()
      const isWalmart = sec === 'Walmart' || cust === 'walmart'
      return !isWalmart
    }))
    if (c) setCustomers(c as Customer[])
    if (p) setProducts(p as Product[])
    if (fl) {
      const fm: Record<string, number> = {}
      for (const r of fl as any[]) { if (r.sales_order_id && !r.product_id && !String(r.sku ?? '').trim()) fm[r.sales_order_id] = (fm[r.sales_order_id] ?? 0) + 1 }
      setFlaggedMap(fm)
      // Lines still without a usable part number. The part number starts here — a line that
      // leaves this board without one carries the gap into its work order, and the finished
      // goods are never booked. Kept per order so the board can say which order to look at.
      const nm: Record<string, any[]> = {}
      for (const r of fl as any[]) {
        if (r.sales_order_id && needsPartNumber(r)) (nm[r.sales_order_id] ||= []).push(r)
      }
      setNoPartMap(nm)
    }
    if (o) loadRoutes((o as any[]).map(x => x.id))
    if (wo) {
      const wm: Record<string, number> = {}
      for (const r of wo as any[]) {
        const soId = r.notes?.startsWith('SOREF:') ? r.notes.slice(6) : null
        if (soId) wm[soId] = r.wo_number
      }
      setWoMap(wm)
    }
    if (sh) {
      const rows = sh as any[]
      setShippedOrderIds(new Set(rows.filter(r => r.status === 'Shipped').map(r => r.sales_order_id).filter(Boolean)))
      // Count every shipment per order (partial or final) so the board can show
      // "📦 N shipped" — how many shipments have gone out against this order so far.
      const counts: Record<string, number> = {}
      for (const r of rows) {
        const oid = r.sales_order_id || r.order_id
        if (oid) counts[oid] = (counts[oid] || 0) + 1
      }
      setShipCounts(counts)
    }
    if (pc) setPortals(pc as PortalClient[])
    setLoading(false)
  }, [sb])

  useEffect(() => {
    load()
    // Realtime: reflect SO status changes from any page instantly
    const channel = sb.channel('so-live')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sales_orders' }, payload => {
        setOrders(prev => prev.map(o => o.id === (payload.new as any).id ? { ...o, ...(payload.new as any) } : o))
      })
      .subscribe()
    return () => { sb.removeChannel(channel) }
  }, [load, sb])

  // Load user-defined custom board columns.
  useEffect(() => { sb.from('so_columns').select('*').order('position', { ascending: true }).then(({ data }) => setColumns((data as any[]) || [])) }, [sb])

  // Pools + stats
  const tabPool = useMemo(() =>
    sectionTab === 'All' ? orders : orders.filter(o => (o.order_section ?? '') === sectionTab),
    [orders, sectionTab])

  const COMPLETED_STATUSES = ['Shipped', 'Completed', 'Closed', 'Cancelled']

  const isCompleted = useCallback((o: SalesOrder) =>
    COMPLETED_STATUSES.includes(o.status) || shippedOrderIds.has(o.id),
  [shippedOrderIds]) // eslint-disable-line

  const orderMatches = useCallback((o: SalesOrder) => {
    if (statusFilter !== 'All' && o.status !== statusFilter) return false
    const q = search.toLowerCase().trim()
    if (!q) return true
    return orderCustomerName(o).toLowerCase().includes(q) ||
      (o.notes ?? '').toLowerCase().includes(q) ||
      (o.order_number ?? '').toLowerCase().includes(q) ||
      (o.po_number ?? '').toLowerCase().includes(q) ||
      (o.customer_email ?? '').toLowerCase().includes(q)
  }, [search, statusFilter])

  const filtered = useMemo(() => tabPool.filter(o => !isCompleted(o) && orderMatches(o)), [tabPool, isCompleted, orderMatches])

  const completedOrders = useMemo(() => tabPool.filter(o => isCompleted(o) && orderMatches(o)), [tabPool, isCompleted, orderMatches])

  // Stats reflect the SAME set shown on the board/table: active (non-completed) orders that match the current search/filter.
  const stats = useMemo(() => {
    const active = orders.filter(o => !isCompleted(o) && !isChewyOrder(o) && orderMatches(o))
    const inProd = active.filter(o => o.status === 'In Production').length
    const ready  = active.filter(o => o.status === 'Ready to Ship' || o.status === 'Ready at Will Call').length
    const onHold = active.filter(o => o.status === 'On Hold').length
    const totalVal = active.reduce((s, o) => s + orderValue(o), 0)
    const flaggedTotal = Object.values(flaggedMap).reduce((s, v) => s + v, 0)
    return { total: active.length, inProd, ready, onHold, totalVal, flaggedTotal }
  }, [orders, isCompleted, orderMatches, flaggedMap])

  const sectionCounts = useMemo(() => {
    const c: Record<string,number> = { All: orders.length }
    for (const o of orders) { const s = o.order_section ?? 'Other'; c[s] = (c[s] ?? 0) + 1 }
    return c
  }, [orders])

  function toggleExpand(id: string) {
    setExpandedIds(prev => {
      const n = new Set(prev)
      if (n.has(id)) { n.delete(id) } else { n.add(id) }
      return n
    })
  }

  function toggleExpandCompleted(id: string) {
    setExpandedCompletedIds(prev => {
      const n = new Set(prev)
      if (n.has(id)) { n.delete(id) } else { n.add(id) }
      return n
    })
  }

  async function fetchOrderLinesForPdf(orderId: string): Promise<PDFLine[]> {
    const { data } = await sb.from('sales_order_lines').select('*').eq('sales_order_id', orderId).order('line_number')
    return ((data ?? []) as OrderLine[]).map((l, i) => ({
      line_number: l.line_number ?? i + 1,
      sku: l.sku,
      description: l.description ?? l.added_details ?? '',
      quantity: l.quantity,
      quantity_shipped: l.quantity_shipped ?? undefined,
      unit_of_measure: l.unit_of_measure,
      unit_price: l.unit_price,
      discount_pct: 0,
    }))
  }

  function buildPdfOrder(order: SalesOrder): PDFOrder {
    const val = orderValue(order)
    return {
      order_number: order.order_number,
      order_date: order.order_date,
      required_ship_date: order.required_ship_date ?? order.ship_date,
      status: order.status,
      po_number: order.po_number,
      shipping_address: order.shipping_address,
      billing_address: order.billing_address,
      carrier: order.carrier,
      subtotal: val,
      tax_pct: 0,
      total: val,
      notes: order.notes,
      terms: order.terms || order.payment_terms || 'Net 30',
      fob: order.fob ?? 'Santa Ana',
      sales_rep: order.sales_rep ?? 'RP',
    }
  }

  async function fetchCustomerForPdf(id: string | null | undefined): Promise<PDFCustomer | null> {
    if (!id) return null
    const { data } = await sb.from('customers').select('company_name,contact_name,email,phone,billing_address,shipping_address').eq('id', id).maybeSingle()
    if (!data) return null
    const d = data as any
    return { company_name: d.company_name, contact_name: d.contact_name, email: d.email, phone: d.phone, billing_address: d.billing_address, shipping_address: d.shipping_address }
  }

  async function handleDownloadOrderPdf(order: SalesOrder) {
    const lines = await fetchOrderLinesForPdf(order.id)
    const customer = (await fetchCustomerForPdf(order.customer_id)) ?? (order.customer ? { company_name: order.customer.company_name, email: order.customer.email, phone: order.customer.phone } : null)
    await generateOrderPDF(buildPdfOrder(order), lines, customer)
  }

  // Print case labels straight from the order lines: one label per case
  // (qty ÷ case pack), barcode generated from the product UPC/GTIN.
  async function handleCaseLabels(order: SalesOrder) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: lines } = await sb.from('sales_order_lines').select('*').eq('sales_order_id', order.id).order('line_number', { ascending: true })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ls = ((lines as any[]) || []).filter(l => (l.sku || '').trim())
    if (!ls.length) { alert('This order has no line items with a SKU.'); return }
    const skus = Array.from(new Set(ls.map(l => String(l.sku).trim().toUpperCase())))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prodMap: Record<string, any> = {}
    for (let i = 0; i < skus.length; i += 200) {
      const { data: prods } = await sb.from('products').select('sku, product_name, upc_gtin, case_qty, packs_per_case, unit_of_measure, gtin_image_url').in('sku', skus.slice(i, i + 200))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const p of ((prods as any[]) || [])) prodMap[String(p.sku).toUpperCase()] = p
    }
    // First pass: resolve per-line case counts + GTIN images.
    const prepared: { sku: string; p: any; per: number; word: string; lineCases: number; gtinImg: string | null; l: any }[] = []  // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const l of ls) {
      const sku = String(l.sku).trim()
      const p = prodMap[sku.toUpperCase()]
      const qty = Number(l.quantity ?? l.qty) || 0
      // A line sold in CASE is already a case count; the label shows what is packed inside
      // (e.g. 12 Packs per Case). Otherwise group the line's units by the case pack.
      const cc = caseContent(l.unit_of_measure || p?.unit_of_measure, l.uom_factor, p)
      const per = cc.caseLine ? cc.per : (Number(p?.case_qty) || Number(l.qty_per_case) || 0)
      const lineCases = cc.caseLine ? Math.max(1, Math.round(qty)) : (per > 0 ? Math.max(1, Math.ceil(qty / per)) : 1)
      const word = cc.word
      let gtinImg: string | null = null
      if (p?.gtin_image_url) { try { gtinImg = await loadBarcodePng(p.gtin_image_url) } catch { gtinImg = null } }
      prepared.push({ sku, p, per, word, lineCases, gtinImg, l })
    }
    // Number cases continuously across the WHOLE order (1..grandTotal),
    // grouped by line so each case keeps its own SKU/part number.
    const grandTotalCases = prepared.reduce((s, x) => s + x.lineCases, 0)
    const cases: CaseLabel[] = []
    let runningCase = 0
    for (const x of prepared) {
      for (let c = 1; c <= x.lineCases; c++) {
        runningCase++
        cases.push({ sku: x.sku, description: x.p?.product_name || x.l.description || x.sku, upcGtin: x.p?.upc_gtin || null, customerPartNumber: x.l.our_part_number || null, caseNumber: runningCase, totalCases: grandTotalCases, unitsInCase: x.per || undefined, unitLabel: x.per ? x.word : undefined, gtinImageDataUrl: x.gtinImg })
      }
    }
    const doc = buildCaseLabels({ poNumber: order.po_number || order.order_number || '', shipToName: order.customer?.company_name || '', shipToAddress: order.shipping_address || '' }, cases)
    doc.save(`case-labels-${order.order_number || 'order'}.pdf`)
  }

  const [sendingConf, setSendingConf] = useState<string | null>(null)
  async function handleSendOrderConfirmation(order: SalesOrder) {
    const to = order.customer_email || order.customer?.email || ''
    if (!to) { alert('This order has no customer email. Add one first.'); return }
    if (!confirm(`Send an order confirmation for ${order.order_number || 'this order'} to ${to}?`)) return
    setSendingConf(order.id)
    try {
      const res = await fetch('/api/orders/send-confirmation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId: order.id }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { alert('Could not send: ' + (j.error || res.statusText)); return }
      alert(`Order confirmation sent to ${to}.`)
    } catch (e) { alert('Send failed: ' + String(e)) }
    finally { setSendingConf(null) }
  }

  async function searchLeads(q: string): Promise<{ id: string; company_name: string }[]> {
    const term = q.trim()
    if (term.length < 2) return []
    const { data } = await sb.from('customers')
      .select('id,company_name')
      .eq('board', 'Leads')
      .ilike('company_name', `%${term}%`)
      .order('company_name')
      .limit(25)
    return (data ?? []) as { id: string; company_name: string }[]
  }

  // Build a customer-ready Sales Order straight from the current form (usable before saving)
  async function buildFormPdfData(): Promise<{ pdfOrder: PDFOrder; pdfLines: PDFLine[]; cust: PDFCustomer | null }> {
    const cust = await fetchCustomerForPdf(form.customer_id)
    const pdfLines: PDFLine[] = editLines
      .filter(l => l.sku || l.description)
      .map((l, i) => {
        const prod = products.find(pr => pr.sku === l.sku)
        return {
          line_number: i + 1,
          sku: l.sku || null,
          description: l.description || prod?.product_name || '',
          quantity: parseFloat(l.quantity) || 0,
          unit_of_measure: l.unit_of_measure || prod?.unit_of_measure || null,
          unit_price: (parseMoney(l.unit_price) > 0 ? parseMoney(l.unit_price) : (prod?.unit_cost ?? 0)),
          discount_pct: 0,
        }
      })
    const computed = pdfLines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0)
    const total = computed || (parseFloat(form.total_amount) || 0)
    const pdfOrder: PDFOrder = {
      order_number: form.order_number.trim() || 'SO',
      order_date: form.order_date || null,
      required_ship_date: form.ship_date || null,
      status: form.status,
      po_number: form.po_number.trim() || null,
      shipping_address: form.shipping_address || null,
      billing_address: form.billing_address || null,
      carrier: form.facility || null,
      subtotal: total,
      tax_pct: 0,
      total,
      notes: form.notes,
      terms: form.terms || 'Net 30',
      fob: form.fob || 'Santa Ana',
      sales_rep: form.sales_rep || 'RP',
    }
    return { pdfOrder, pdfLines, cust }
  }
  async function downloadFromForm() {
    const { pdfOrder, pdfLines, cust } = await buildFormPdfData()
    await generateOrderPDF(pdfOrder, pdfLines, cust)
  }
  const [emailBusy, setEmailBusy] = useState<'ack' | 'so' | null>(null)
  const [confirmSOOpen, setConfirmSOOpen] = useState(false)
  async function sendAcknowledgement() {
    const to = (form.customer_email || '').trim()
    if (!to) { alert('Add the customer email on this order before sending.'); return }
    setEmailBusy('ack')
    try {
      const { pdfOrder, pdfLines, cust } = await buildFormPdfData()
      // Customer-facing: confirms only the items, quantities and prices entered on the order.
      // No internal notes or comments. Sent in the branded beyondGREEN layout.
      const escH = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const money = (n: number) => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(Number(n) || 0) < 1 && (Number(n) || 0) !== 0 ? 4 : 2 })
      const lines = pdfLines.filter(l => (l.quantity || 0) > 0)
      const total = lines.reduce((t, l) => t + (l.quantity || 0) * (l.unit_price || 0), 0)
      const th = 'padding:10px 12px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#5b6b62;text-align:left;white-space:nowrap;border-bottom:2px solid #e3eee7'
      const td = 'padding:11px 12px;font-size:14px;color:#16231c;border-bottom:1px solid #edf2ef;vertical-align:top'
      const rows = lines.map(l => `<tr>`
        + `<td style="${td}"><div style="font-weight:700">${escH(l.description || l.sku || '')}</div>${l.sku ? `<div style="font-size:12px;color:#5b6b62">${escH(l.sku)}</div>` : ''}</td>`
        + `<td style="${td};text-align:right;white-space:nowrap">${(l.quantity || 0).toLocaleString('en-US')}${l.unit_of_measure ? ' ' + escH(l.unit_of_measure) : ''}</td>`
        + `<td style="${td};text-align:right;white-space:nowrap">${money(l.unit_price)}</td>`
        + `<td style="${td};text-align:right;white-space:nowrap;font-weight:700">${money((l.quantity || 0) * (l.unit_price || 0))}</td></tr>`).join('')
      const name = cust?.contact_name || cust?.company_name || ''
      const onPortal = portalAccountsFor(portals, form.customer_id).length > 0
      const portalBtn = (href: string, label: string) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:14px 0 4px"><tr><td style="border-radius:999px;background:#0b8a4f"><a href="${href}" style="display:inline-block;padding:12px 26px;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;border-radius:999px">${label} &rarr;</a></td></tr></table>`
      const html = `<p style="margin:0 0 14px">${name ? `Hi ${escH(name)},` : 'Hello,'}</p>`
        + `<p style="margin:0 0 18px">Thank you for your order. We have received it and entered it as shown below.</p>`
        + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;background:#f7faf8;border:1px solid #e3eee7;border-radius:12px"><tr>`
        + `<td style="padding:12px 16px;font-size:13px;color:#5b6b62">Your PO<div style="font-size:16px;font-weight:700;color:#16231c">${escH(pdfOrder.po_number || '-')}</div></td>`
        + `<td style="padding:12px 16px;font-size:13px;color:#5b6b62">beyondGREEN Order<div style="font-size:16px;font-weight:700;color:#16231c">${escH(pdfOrder.order_number)}</div></td>`
        + `</tr></table>`
        + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 6px">`
        + `<tr><th style="${th}">Item</th><th style="${th};text-align:right">Quantity</th><th style="${th};text-align:right">Unit price</th><th style="${th};text-align:right">Amount</th></tr>`
        + rows
        + `<tr><td colspan="3" style="padding:12px;font-size:14px;font-weight:700;text-align:right">Order total</td><td style="padding:12px;font-size:15px;font-weight:700;text-align:right;white-space:nowrap">${money(total)}</td></tr>`
        + `</table>`
        + `<div style="margin:22px 0 6px;padding:18px 20px;background:#eaf7f0;border-radius:12px">`
        + (onPortal
          ? `<div style="font-weight:700;font-size:15px;color:#06512f">Follow this order in your client portal</div><div style="font-size:14px;color:#16231c;margin-top:4px">You can see the status of each item, your documents and past orders any time.</div>${portalBtn('https://portal.byndgrn.com/portal/orders', 'Open my portal')}`
          : `<div style="font-weight:700;font-size:15px;color:#06512f">Sign up for the beyondGREEN client portal</div><div style="font-size:14px;color:#16231c;margin-top:4px">Get access to your own portal to follow the status of each order, see your documents and reorder in one place.</div>${portalBtn('https://portal.byndgrn.com/portal/signup', 'Sign up for the client portal')}<div style="font-size:12px;color:#5b6b62">Or go to <a href="https://portal.byndgrn.com/portal/signup" style="color:#0b8a4f">portal.byndgrn.com/portal/signup</a></div>`)
        + `</div>`
        + `<p style="margin:18px 0 0">Thank you,<br/>beyondGREEN biotech</p>`
      const res = await fetch('/api/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        // The team (Rudy, Robert, Finance, Veejay, Shea) gets a separate internal copy, not a BCC.
        to, internal_copy: true, reply_to: 'accounting@byndgrn.com',
        subject: `beyondGREEN \u2014 Order Received  |  PO ${pdfOrder.po_number || '\u2014'}  |  Order ${pdfOrder.order_number}`,
        html, brand: true, preheader: `Order ${pdfOrder.order_number} received, PO ${pdfOrder.po_number || ''}`.trim(),
      }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Send failed')
      if (editingOrder) {
        const stamp = { ack_sent_at: new Date().toISOString(), ack_sent_by: userEmail || null }
        await sb.from('sales_orders').update(stamp).eq('id', editingOrder.id)
        setEditingOrder(prev => prev ? { ...prev, ...stamp } : prev)
      }
      alert('\u2713 Order Acknowledgement sent to ' + to + ' (a separate internal copy goes to Rudy, Robert, Finance, Veejay and Shea).')
    } catch (e: any) { alert('Could not send acknowledgement: ' + (e?.message || e)) }
    setEmailBusy(null)
  }
  async function sendSOConfirmation() {
    const to = (form.customer_email || '').trim()
    if (!to) { alert('Add the customer email first.'); setConfirmSOOpen(false); return }
    setEmailBusy('so')
    try {
      const { pdfOrder, pdfLines, cust } = await buildFormPdfData()
      const b64 = (await generateOrderPDF(pdfOrder, pdfLines, cust, { output: 'base64' })) as string
      const name = cust?.contact_name || cust?.company_name || 'Customer'
      const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1A1D2E;font-size:14px;line-height:1.55">`
        + `<p>Dear ${name},</p>`
        + `<p>Please find attached your <b>Sales Order Confirmation</b> for beyondGREEN Order <b>${pdfOrder.order_number}</b> (your PO ${pdfOrder.po_number || '\u2014'}). This confirms acceptance of your order. The attached document contains the accepted product details, quantities, pricing, payment terms, and estimated manufacturing lead time.</p>`
        + `<p>A few key terms (full Terms &amp; Conditions are in the attached PDF):</p>`
        + `<ul style="margin:0 0 10px 18px;padding:0">`
        + `<li>Acceptance: your order is accepted as set out in the attached Order Confirmation.</li>`
        + `<li>Lead time: stated lead times are estimates unless expressly guaranteed in writing.</li>`
        + `<li>Quantity tolerance: manufactured quantities may vary by \u00B110%; you are invoiced for the actual quantity shipped.</li>`
        + `<li>Freight: shipping and related charges are billed at actual cost unless otherwise agreed in writing.</li>`
        + `<li>Claims: please inspect on receipt and report any shortage/damage/defect in writing within 7 calendar days.</li></ul>`
        + `<p>Please review the attached confirmation and reply to this email to confirm.</p>`
        + `<p>Thank you,<br/>beyondGREEN biotech, Inc.<br/><span style="color:#6B7280">1202 E. Wakeham Ave., Santa Ana, CA 92705 \u00B7 finance@beyondgreenbiotech.com</span></p></div>`
      const res = await fetch('/api/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        to, internal_copy: true, reply_to: 'finance@beyondgreenbiotech.com',
        subject: `beyondGREEN \u2014 Sales Order Confirmation ${pdfOrder.order_number}  |  PO ${pdfOrder.po_number || '\u2014'}`,
        html, attachments: [{ filename: `Sales-Order-Confirmation-${pdfOrder.order_number}.pdf`, content: b64 }],
      }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Send failed')
      alert('\u2713 Sales Order Confirmation sent to ' + to + ' (a separate internal copy goes to Rudy, Robert, Finance, Veejay and Shea).')
    } catch (e: any) { alert('Could not send SO confirmation: ' + (e?.message || e)) }
    setEmailBusy(null); setConfirmSOOpen(false)
  }


  async function handleDownloadPackingListPdf(order: SalesOrder) {
    const lines = await fetchOrderLinesForPdf(order.id)
    const customer = order.customer ? { company_name: order.customer.company_name, email: order.customer.email, phone: order.customer.phone } : null
    generatePackingSlip(buildPdfOrder(order), lines, customer)
  }

  // Form helpers
  async function openAdd() {
    setEditingOrder(null); setEditLines([]); setErr('')
    // Auto-assign the next SO number in the 31487+ sequence (ignores legacy/oversized refs).
    let next = 31487
    try {
      const { data } = await sb.from('sales_orders').select('order_number')
      const nums = (data || [])
        .map((r: any) => String(r.order_number ?? '').trim())
        .filter((s: string) => /^[0-9]+$/.test(s))
        .map(Number)
        .filter((n: number) => n >= 31487 && n <= 999999)
      next = Math.max(31486, ...nums) + 1
    } catch { /* fall back to 31487 */ }
    autoSORef.current = String(next)
    setForm({ ...emptyForm, order_number: String(next) })
    setEditOpen(true)
  }

  /**
   * Ask the people who decide part numbers to fill in the ones missing on this order. Same
   * button and same recipients as the Work Orders board, because it is the same question —
   * it is just being asked earlier, where the number is supposed to originate.
   */
  async function requestPartNumbers(order: SalesOrder) {
    const lines = noPartMap[order.id] || []
    if (!lines.length) return
    const ref = order.order_number || 'this order'
    const customer = order.customer?.company_name || ''
    if (!window.confirm(`Email Shea, Finance, Veejay and Rudy for the ${lines.length} missing part number${lines.length > 1 ? 's' : ''} on ${ref}?`)) return
    setRequestingPart(true)
    try {
      const rows = lines.map(l => `<tr>
        <td style="border:1px solid #e5e7eb;padding:6px">${l.line_number ?? ''}</td>
        <td style="border:1px solid #e5e7eb;padding:6px">${String(l.sku ?? '').trim() || '<em>(blank)</em>'}</td>
        <td style="border:1px solid #e5e7eb;padding:6px">${l.description ?? ''}</td>
        <td style="border:1px solid #e5e7eb;padding:6px">${l.quantity ?? ''} ${l.unit_of_measure ?? ''}</td></tr>`).join('')
      const html = `
        <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111">
          <p>Order <strong>${ref}</strong>${customer ? ` for ${customer}` : ''} has
             ${lines.length} line${lines.length > 1 ? 's' : ''} without a usable part number.</p>
          <p>The part number starts on the sales order. Until it is here and linked to a product,
             any work order raised from this order inherits the gap and its finished goods are
             never booked into inventory.</p>
          <table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:14px 0">
            <tr>
              <td style="border:1px solid #e5e7eb;padding:6px;background:#f9fafb;font-weight:600">Line</td>
              <td style="border:1px solid #e5e7eb;padding:6px;background:#f9fafb;font-weight:600">Part #</td>
              <td style="border:1px solid #e5e7eb;padding:6px;background:#f9fafb;font-weight:600">Description</td>
              <td style="border:1px solid #e5e7eb;padding:6px;background:#f9fafb;font-weight:600">Qty</td>
            </tr>
            ${rows}
          </table>
          <p>Requested by ${userEmail || 'the sales team'}.</p>
          <p>Please add the part numbers and item details on the order:<br>
             <a href="https://beyondgreen-erp.vercel.app/sales/orders?item=${order.id}">Open ${ref}</a></p>
          <p style="color:#6b7280;font-size:12px">Sent from the beyondGREEN ERP when someone pressed &ldquo;Request part numbers&rdquo; on the Order Pipeline.</p>
        </div>`
      const res = await fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: PART_NUMBER_APPROVERS,
          reply_to: userEmail || undefined,
          subject: `Part number needed — order ${ref}${customer ? ` (${customer})` : ''}`,
          html,
        }),
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) { alert('Could not send the request: ' + (out?.error || res.statusText)); return }
      await sb.from('sales_orders').update({
        part_number_requested_at: new Date().toISOString(),
        part_number_requested_by: userEmail || null,
      }).eq('id', order.id)
      setOrders(os => os.map(o => o.id === order.id
        ? { ...o, part_number_requested_at: new Date().toISOString(), part_number_requested_by: userEmail || null } as SalesOrder
        : o))
      alert(`✓ Asked Shea, Finance, Veejay and Rudy for the part numbers on ${ref}.`)
    } finally { setRequestingPart(false) }
  }

  // What the order looked like in the database when this window opened. Saving checks it
  // again, so a window left open for hours can't quietly put old values back over a
  // teammate's newer edits (PO#, ship-to, quantities, price…).
  const openSnap = useRef<{ id: string; head: string; lines: string } | null>(null)
  const HEAD_KEYS = ['notes', 'order_section', 'order_number', 'po_number', 'status', 'facility', 'carrier', 'order_date', 'production_start', 'estimated_completion', 'required_ship_date', 'ship_date', 'customer_id', 'customer_email', 'customer_phone', 'shipping_address', 'billing_address', 'purchase_order_url', 'packing_slip_url', 'bol', 'additional_comments', 'terms', 'fob', 'sales_rep', 'client_portal_visible', 'client_portal_name', 'lead_time_days', 'broker_cost', 'broker_commission_basis', 'broker_commission_status']
  const LINE_KEYS = ['id', 'sku', 'description', 'quantity', 'unit_of_measure', 'unit_price', 'uom_factor', 'qty_base', 'added_details', 'product_id', 'packaging', 'our_part_number']
  const fpHead = (o: any) => JSON.stringify(HEAD_KEYS.map(k => o?.[k] ?? null))
  const fpLines = (ls: any[] | null | undefined) => JSON.stringify((ls ?? []).slice().sort((a: any, b: any) => String(a.id).localeCompare(String(b.id))).map((l: any) => LINE_KEYS.map(k => l?.[k] == null ? null : String(l[k]))))

  async function openEdit(listOrder: SalesOrder) {
    // Always edit what is in the database right now, not the copy on the board (which
    // can be hours old if this tab was left open).
    const [{ data: fresh }, { data: lines }] = await Promise.all([
      sb.from('sales_orders').select('*, customer:customers(id,company_name,email,phone,city,state)').eq('id', listOrder.id).maybeSingle(),
      sb.from('sales_order_lines').select('*').eq('sales_order_id', listOrder.id).order('line_number'),
    ])
    const order = (fresh ? { ...listOrder, ...fresh } : listOrder) as SalesOrder
    if (fresh) setOrders(os => os.map(o => o.id === order.id ? order : o))
    openSnap.current = { id: order.id, head: fpHead(fresh ?? order), lines: fpLines(lines as any[]) }
    setEditLines((lines ?? []).map((l: any) => ({
      _key: l.id,
      id: l.id,
      sku: l.sku ?? '',
      our_part_number: l.our_part_number ?? '',
      supplier_part_number: l.supplier_part_number ?? '',
      description: l.description ?? '',
      quantity: String(l.quantity ?? 1),
      completed_qty: String(l.completed_qty ?? l.quantity_shipped ?? 0),
      unit_of_measure: l.unit_of_measure ?? '',
      unit_price: (l.unit_price && Number(l.unit_price) > 0) ? String(l.unit_price) : '',
      packaging: l.packaging ?? '',
      production_status: l.production_status ?? '',
      added_details: l.added_details ?? '',
      sku_flagged: l.sku_flagged ?? false,
      product_id: l.product_id ?? null,
      uom_factor: l.uom_factor_override && l.uom_factor != null ? String(l.uom_factor) : '',
      partial_ack: !!l.partial_ack,
      touched: false,
    })))
    setEditingOrder(order)
    setForm({
      notes: order.notes ?? '',
      order_section: order.order_section ?? '',
      order_number: order.order_number ?? '',
      po_number: order.po_number ?? '',
      status: order.status,
      facility: order.facility ?? order.carrier ?? '',
      monday_item_id: order.monday_item_id ?? '',
      order_date: order.order_date ?? '',
      production_start: order.production_start ?? '',
      estimated_completion: order.estimated_completion ?? '',
      ship_date: order.required_ship_date ?? order.ship_date ?? '',
      customer_id: order.customer_id ?? '',
      customer_label: order.customer?.company_name ?? '',
      customer_email: order.customer_email ?? '',
      customer_phone: order.customer_phone ?? '',
      shipping_address: order.shipping_address ?? '',
      billing_address: order.billing_address ?? '',
      total_amount: orderValue(order) ? String(orderValue(order)) : '',
      purchase_order_url: order.purchase_order_url ?? '',
      packing_slip_url: order.packing_slip_url ?? '',
      bol: order.bol ?? '',
      additional_comments: order.additional_comments ?? '',
      terms: order.terms ?? order.payment_terms ?? 'Net 30',
      fob: order.fob ?? 'Santa Ana',
      sales_rep: order.sales_rep ?? 'RP',
      client_portal_visible: order.client_portal_visible ?? false,
      client_portal_name: order.client_portal_name ?? '',
      lead_time_days: order.lead_time_days != null ? String(order.lead_time_days) : '',
      broker_cost: order.broker_cost != null ? String(order.broker_cost) : '',
      broker_commission_basis: order.broker_commission_basis || 'po_7',
      broker_commission_paid: !!order.broker_commission_paid,
      broker_commission_status: order.broker_commission_status || (order.broker_commission_paid ? 'paid_by_bg' : 'waiting_customer'),
    })
    setErr(''); setEditOpen(true)
  }

  async function save() {
    if (saving) return
    if (!editingOrder && !form.notes.trim() && !form.order_number.trim()) { setErr('Enter an order name or SO#.'); return }
    // The customer's email is required: shipment notices and order confirmations go to it.
    // Walmart and Chewy run on their own vendor systems, so their orders are exempt.
    { const emails = String(form.customer_email || '').split(/[,;\s]+/).map(e => e.trim()).filter(Boolean)
      const retailer = /^\s*(walmart|chewy)\b/i.test(String(form.customer_label || ''))
      if (!retailer && !emails.length) { setErr('Enter the customer\'s email. Shipment emails go to this address when the order ships.'); return }
      const bad = emails.filter(e => !/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i.test(e))
      if (bad.length) { setErr(`"${bad.join(', ')}" is not a valid email. Separate more than one address with commas.`); return } }

    // A quantity that does not land on a whole case is a real thing customers ask
    // for, but it changes what production runs and what the warehouse picks. It may
    // be saved — it may not be saved by accident.
    const unconfirmed = editLines.filter(l => {
      if (!l.sku && !l.description) return false
      const prod = products.find(p => p.id === l.product_id) ?? products.find(p => p.sku === l.sku)
      const c = lineConversion(prod, l)
      return c.partial && !l.partial_ack && l.touched !== false
    })
    if (unconfirmed.length) {
      setErr(`Confirm the broken case on ${unconfirmed.map(l => l.sku || l.description).join(', ')} before saving — check the amber box on the line.`)
      return
    }

    { const badPrice = editLines.filter(l => (l.sku || l.description) && String(l.unit_price ?? '').trim() && !Number.isFinite(parseMoney(l.unit_price)))
      if (badPrice.length) { setErr(`The unit price on ${badPrice.map(l => l.sku || l.description).join(', ')} isn't a number — type just the amount, e.g. 23.33.`); return } }
    setErr(''); setSaving(true)
    if (editingOrder && openSnap.current?.id === editingOrder.id) {
      const [{ data: nowHead }, { data: nowLines }, { data: lastVer }] = await Promise.all([
        sb.from('sales_orders').select('*').eq('id', editingOrder.id).maybeSingle(),
        sb.from('sales_order_lines').select('*').eq('sales_order_id', editingOrder.id),
        sb.from('sales_order_versions').select('changed_by,created_at').eq('sales_order_id', editingOrder.id).order('version_no', { ascending: false }).limit(1),
      ])
      if (nowHead && (fpHead(nowHead) !== openSnap.current.head || fpLines(nowLines as any[]) !== openSnap.current.lines)) {
        const lv: any = (lastVer as any[])?.[0]
        const by = lv?.changed_by ? String(lv.changed_by).split('@')[0] : 'someone'
        const at = lv?.created_at ? new Date(lv.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
        setSaving(false)
        setErr(`Not saved — ${by} changed this order${at ? ' at ' + at : ''} after you opened it. Saving now would put their changes back to the old values. Close this window, open the order again to get the latest, then make your change.`)
        return
      }
    }

    let soNum = form.order_number.trim()
    // Prevent duplicate SO# from concurrent entry: if the number is the one we auto-suggested
    // (user didn't type a custom one), reserve a guaranteed-unique number atomically in the DB.
    if (!editingOrder && soNum && soNum === autoSORef.current) {
      try { const { data: fresh } = await sb.rpc('next_so_number'); if (fresh) { soNum = String(fresh); setForm(p => ({ ...p, order_number: soNum })) } } catch { /* keep suggested */ }
    }

    // SO# is unique in the database. If this number is already taken — even by an
    // order that was deleted/archived and no longer shows on the board — reusing it
    // would fail. Detect the conflict, name the existing order, and let the user
    // override: an archived/deleted holder is removed, an active one is renamed so
    // its data is kept, freeing the number for this order.
    if (soNum) {
      const { data: dupes } = await sb.from('sales_orders')
        .select('id, order_number, notes, archived, status, customer:customers(company_name)')
        .eq('order_number', soNum)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const dup = ((dupes as any[]) || []).find(d => d.id !== editingOrder?.id)
      if (dup) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const dupName = (dup.notes && String(dup.notes).trim())
          || (dup as any).customer?.company_name
          || dup.order_number || '(unnamed order)'
        const gone = !!dup.archived
        const ok = window.confirm(
          `Sales Order ${soNum} was already assigned to "${dupName}"${gone ? ' (deleted/archived)' : ` — status ${dup.status || 'unknown'}`}.\n\nAllow override and reuse this SO # for this order?`
        )
        if (!ok) { setSaving(false); return }
        if (gone) {
          // Fully remove the archived/deleted holder so the number is free.
          await sb.from('sales_order_lines').delete().eq('sales_order_id', dup.id)
          await sb.from('work_orders').delete().eq('sales_order_id', dup.id)
          await sb.from('shipments').delete().eq('sales_order_id', dup.id)
          await sb.from('sales_orders').delete().eq('id', dup.id)
        } else {
          // Keep the active order's data — just move its number aside.
          await sb.from('sales_orders').update({ order_number: `${soNum}~replaced-${Date.now().toString(36)}` }).eq('id', dup.id)
        }
      }
    }

    const basePayload: Record<string,any> = {
      notes: form.notes.trim() || null,
      status: form.status,
      po_number: form.po_number.trim() || null,
      order_date: form.order_date || null,
      required_ship_date: form.ship_date || null,
      carrier: form.facility || null,
      customer_id: form.customer_id || null,
      subtotal: form.total_amount ? parseFloat(form.total_amount) : 0,
      total: form.total_amount ? parseFloat(form.total_amount) : 0,
      // total_amount is a GENERATED column (= total) in the database — never write it.
      tax_pct: 0,
      shipping_address: form.shipping_address || null,
      billing_address: form.billing_address || null,
    }
    // SO# (order_number): use what was typed; if blank keep the existing number when editing,
    // or leave it off for a new order so the database assigns the next sequence value.
    if (soNum) basePayload.order_number = soNum
    else if (editingOrder) basePayload.order_number = editingOrder.order_number
    const extPayload: Record<string,any> = {
      order_section: form.order_section || null,
      facility: form.facility || null,
      production_start: form.production_start || null,
      estimated_completion: form.estimated_completion || null,
      customer_email: form.customer_email || null,
      customer_phone: form.customer_phone || null,
      additional_comments: form.additional_comments || null,
      purchase_order_url: form.purchase_order_url || null,
      packing_slip_url: form.packing_slip_url || null,
      bol: form.bol || null,
      monday_item_id: form.monday_item_id || null,
      terms: form.terms || null,
      payment_terms: form.terms || null,
      fob: form.fob || null,
      sales_rep: form.sales_rep || null,
      client_portal_visible: !!form.client_portal_visible,
      client_portal_name: form.client_portal_name || null,
      lead_time_days: form.lead_time_days !== '' && !isNaN(parseInt(form.lead_time_days, 10)) ? parseInt(form.lead_time_days, 10) : null,
      broker_cost: form.broker_cost ? parseFloat(form.broker_cost) : null,
      broker_commission_basis: form.broker_commission_basis || null,
      broker_commission_status: form.broker_commission_status || 'waiting_customer',
      broker_commission_paid: form.broker_commission_status === 'paid_by_bg',
    }

    let orderId = editingOrder?.id
    if (editingOrder) {
      const { error: e1 } = await sb.from('sales_orders').update({ ...basePayload, ...extPayload }).eq('id', editingOrder.id)
      if (e1?.message?.includes('column')) {
        const fb = await sb.from('sales_orders').update(basePayload).eq('id', editingOrder.id)
        if (fb.error) { setErr(fb.error.message); setSaving(false); return }
      } else if (e1) { setErr(e1.message); setSaving(false); return }
    } else {
      const { data: d0, error: e2 } = await sb.from('sales_orders').insert({ ...basePayload, ...extPayload }).select('id').single()
      let data = d0
      if (e2?.message?.includes('column')) {
        const fb = await sb.from('sales_orders').insert(basePayload).select('id').single()
        if (fb.error) { setErr(fb.error.message); setSaving(false); return }
        data = fb.data
      } else if (e2) { setErr(e2.message); setSaving(false); return }
      orderId = data?.id
    }

    if (editingOrder) { await auditOrderChange(editingOrder) }

    if (!orderId) { setErr('Could not get order ID'); setSaving(false); return }

    // Keep the customer record in step. If an email was typed for a customer that had none on file,
    // save it against the customer so it fills in by itself on their next order.
    try {
      const custId = basePayload.customer_id as string | null
      const typedEmail = String(basePayload.customer_email || '').trim()
      if (custId && typedEmail) {
        const { data: cust } = await sb.from('customers').select('id, email').eq('id', custId).maybeSingle()
        if (cust && !String((cust as Record<string, unknown>).email || '').trim()) {
          await sb.from('customers').update({ email: typedEmail }).eq('id', custId)
        }
        const { data: hit } = await sb.from('customer_contacts').select('id').eq('customer_id', custId).ilike('email', typedEmail).limit(1)
        if (!hit || hit.length === 0) {
          await sb.from('customer_contacts').insert({ customer_id: custId, email: typedEmail })
        }
      }
    } catch { /* the order is saved either way, never block it on the customer record */ }


    // Update existing lines in place, insert new ones, delete only the ones removed here.
    // Saving used to delete every line and re-insert just the fields this form holds — which
    // silently wiped what other screens record on a line (units moved to stock, short-close,
    // units shipped, case pack) and orphaned inventory movements that point at the old line id.
    const { data: dbLines } = await sb.from('sales_order_lines').select('id').eq('sales_order_id', orderId)
    const keepIds = new Set(editLines.filter(l => l.id && (l.sku || l.description)).map(l => l.id as string))
    const toDelete = ((dbLines as { id: string }[]) || []).map(r => r.id).filter(id => !keepIds.has(id))
    if (toDelete.length) {
      const { error: dErr } = await sb.from('sales_order_lines').delete().in('id', toDelete)
      if (dErr) { setErr('Order saved, but removing deleted lines failed: ' + dErr.message); setSaving(false); return }
    }
    const lineErrors: string[] = []

    for (let i = 0; i < editLines.length; i++) {
      const line = editLines[i]
      if (!line.sku && !line.description) continue
      const prod = products.find(p => p.sku === line.sku)
      // ULTRON: link to the Inventory product; auto-create brand-new SKUs so Inventory stays the
      // source of truth. Inventory prices are the set default and are never overwritten from an order.
      let pid: string | null = line.product_id ?? prod?.id ?? null
      const skuT = (line.sku || '').trim()
      if (!pid && skuT) {
        const { data: found } = await sb.from('products').select('id').ilike('sku', skuT).limit(1)
        if (found && found.length) pid = (found[0] as any).id
        else {
          const upx = parseMoney(line.unit_price)
          const { data: created, error: cErr } = await sb.from('products').insert({ sku: skuT, product_name: line.description || skuT, wholesale_price: upx > 0 ? upx : null, unit_of_measure: line.unit_of_measure || 'EA', is_active: true, inventory_status: 'Active' }).select('id').single()
          if (!cErr && created) pid = (created as any).id
          else { const { data: again } = await sb.from('products').select('id').ilike('sku', skuT).limit(1); pid = (again?.[0] as any)?.id ?? null }
        }
      }
      const baseLine: Record<string,any> = {
        sales_order_id: orderId,
        product_id: pid,
        sku: line.sku || null,
        description: line.description || prod?.product_name || null,
        quantity: parseFloat(line.quantity) || 1,
        quantity_shipped: parseFloat(line.completed_qty) || 0,
        unit_of_measure: line.unit_of_measure || null,
        unit_price: (parseMoney(line.unit_price) > 0 ? parseMoney(line.unit_price) : ((prod?.wholesale_price ?? prod?.msrp ?? prod?.unit_cost) ?? 0)),
        line_number: i + 1,
        discount_pct: 0,
      }
      const conv = lineConversion(prod, line)
      // Only record a conversion somebody stands behind. A line already on the books that
      // says 12 EA against a product stocked in packs converts, arithmetically, to 0.12
      // packs — and "12" almost certainly meant twelve packs. Writing that number would be
      // worse than writing nothing, because anything downstream would believe it. So the
      // conversion is stored when the line was edited in this session, or when it is one
      // for one and cannot be wrong; otherwise it stays null and behavior is unchanged.
      const trusted = line.touched !== false || conv.factor === 1
      const extLine: Record<string,any> = {
        completed_qty: parseFloat(line.completed_qty) || 0,
        // Frozen onto the line: re-pricing a SKU's ladder later must not restate old orders.
        uom_factor: trusted && conv.known ? conv.factor : null,
        uom_factor_override: conv.overridden,
        qty_base: trusted && conv.known ? conv.qtyBase : null,
        partial_ack: !!line.partial_ack,
        our_part_number: line.our_part_number.trim() || null,
        supplier_part_number: line.supplier_part_number.trim() || null,
        packaging: line.packaging || null,
        production_status: line.production_status || null,
        added_details: line.added_details || null,
        sku_flagged: !!skuT && !pid,
      }
      // A line nobody touched this session keeps the case size already on file (a re-save used to wipe it).
      if (line.id && !trusted) { delete extLine.uom_factor; delete extLine.qty_base; delete extLine.uom_factor_override }
      if (line.id) {
        // Existing line: never touch quantity_shipped here — it is set by shipments, not by this form.
        const { quantity_shipped: _qs, sales_order_id: _so, ...upd } = baseLine  // eslint-disable-line @typescript-eslint/no-unused-vars
        let uRes = await sb.from('sales_order_lines').update({ ...upd, ...extLine }).eq('id', line.id)
        if (uRes.error?.message?.includes('column')) uRes = await sb.from('sales_order_lines').update(upd).eq('id', line.id)
        if (uRes.error) lineErrors.push(`${line.sku || line.description}: ${uRes.error.message}`)
      } else {
        let lRes = await sb.from('sales_order_lines').insert({ ...baseLine, quantity_shipped: 0, ...extLine })
        if (lRes.error?.message?.includes('column')) lRes = await sb.from('sales_order_lines').insert({ ...baseLine, quantity_shipped: 0 })
        if (lRes.error) lineErrors.push(`${line.sku || line.description}: ${lRes.error.message}`)
      }
    }
    if (lineErrors.length) { setErr('Order saved, but some lines did not: ' + lineErrors.join('; ')); setSaving(false); return }

    // Anything that departs from the catalog ladder goes in the order's activity log,
    // named and attributed, so a conversion nobody can explain later is not possible.
    if (orderId) {
      for (const line of editLines) {
        if (!line.sku && !line.description) continue
        const prod = products.find(p => p.id === line.product_id) ?? products.find(p => p.sku === line.sku)
        const c = lineConversion(prod, line)
        const label = line.sku || line.description
        if (c.overridden) {
          const cat = prod ? conversionFactor(prod, c.want) : null
          try { await logActivity(orderId, userEmail, `UOM override on ${label}: 1 ${c.want} = ${c.factor.toLocaleString('en-US')} ${c.base}${cat?.known ? ` (catalog says ${cat.factor.toLocaleString('en-US')})` : ' (catalog has no conversion)'}. This line only — the product was not changed.`) } catch { /* best-effort */ }
        }
        if (c.partial && line.partial_ack) {
          try { await logActivity(orderId, userEmail, `Broken case confirmed on ${label}: ${c.qty} ${c.want} = ${c.qtyBase.toLocaleString('en-US')} ${c.base} (${Math.floor(c.whole).toLocaleString('en-US')} full ${c.want} + ${c.remainder.toLocaleString('en-US')} ${c.base} loose).`) } catch { /* best-effort */ }
        }
      }
    }

    // Snapshot a version (V1, V2…) so prior pricing/status is tracked
    if (orderId) { try { await sb.rpc('snapshot_order_version', { p_order: orderId, p_by: userEmail || 'system', p_note: null }) } catch { /* best-effort */ } }

    setSaving(false); setEditOpen(false)
    try { if (!editingOrder) localStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }

    // Auto-flow: detect status change and trigger side-effects
    if (editingOrder && orderId && form.status !== editingOrder.status) {
      const result = await onStatusChange(
        orderId,
        form.status as OrderStatus,
        editingOrder.status as OrderStatus
      )
      setFlowToast({ message: result.message, undoData: result.undoData })
    }

    setEditingOrder(null); load()
  }

  async function duplicateOrder(order: SalesOrder) {
    setSaving(true); setErr('')
    try {
      const { data: full, error: fe } = await sb.from('sales_orders').select('*').eq('id', order.id).single()
      if (fe || !full) { setErr(fe?.message || 'Could not load order to duplicate'); setSaving(false); return }
      const src: any = full
      const { id: _id, created_at: _c, updated_at: _u, total_amount: _ta, order_number: origNum, monday_item_id: _mid, docs_token: _dt, board_position: _bp, ...rest } = src
      const copyNum = `${origNum || 'ORDER'} (COPY ${Date.now().toString().slice(-4)})`
      const { data: ins, error: ie } = await sb.from('sales_orders').insert({ ...rest, order_number: copyNum, monday_item_id: null, archived: false }).select('id').single()
      if (ie || !ins) { setErr(ie?.message || 'Duplicate failed'); setSaving(false); return }
      const { data: lines } = await sb.from('sales_order_lines').select('*').eq('sales_order_id', order.id)
      if (lines && (lines as any[]).length) {
        const newLines = (lines as any[]).map(l => { const { id, created_at, updated_at, ...rl } = l; return { ...rl, sales_order_id: ins.id } })
        await sb.from('sales_order_lines').insert(newLines)
      }
      setSaving(false); setEditOpen(false); setEditingOrder(null)
      await load()
    } catch (e: any) { setErr(e?.message || 'Duplicate failed'); setSaving(false) }
  }

  async function handleUndoFlow(undoData: any) {
    const result = await undoFlow(undoData)
    setFlowToast({ message: result.message })
    load()
  }

  async function handleDelete(id: string) {
      setConfirmDeleteId(id)
    }


    async function executeDelete(id: string) {
      // Soft delete (recycle bin) — a hard delete fails on RESTRICT foreign keys
      // (lines, shipments, QC, lot codes, etc.). is_active=false removes it from the
      // board and is restorable from the Recycle Bin.
      const { error } = await sb.from('sales_orders').update({ is_active: false }).eq('id', id)
      if (error) { alert('Could not delete this order: ' + error.message); return }
      setConfirmDeleteId(null); load()
    }
    async function bulkDelete() {
      if (ms.count === 0) return
      setConfirmBulkDelete(true)
    }

    async function executeBulkDelete() {
      setDeleting(true)
      const ids = Array.from(ms.selected)
      const { error } = await sb.from('sales_orders').update({ is_active: false }).in('id', ids)
      if (error) { setDeleting(false); alert('Could not delete: ' + error.message); return }
      ms.clear(); setDeleting(false); setConfirmBulkDelete(false); load()
    }

  return (
    <div className="min-h-screen mon-page">
      {loadError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 mb-4 flex items-center gap-3">
          <span className="text-red-400 text-sm flex-1">{loadError}</span>
          <button onClick={load} className="text-xs text-red-400 border border-red-500/30 rounded-lg px-3 py-1">Retry</button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-5">
        <div>
          <span className="mon-tag">📦 Orders</span>
          <h1 className="text-2xl font-bold text-[#1A1D2E] mt-1.5">Order Pipeline</h1>
          <p className="text-gray-500 text-sm mt-0.5">{loading ? 'Loading…' : `${orders.length} orders`}</p>
        </div>
        {userRole !== 'accounting' && (
        <button onClick={openAdd} className="mon-btn">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
          New Order
        </button>
        )}
      </div>

      {/* The part number starts on the sales order — chase it here, not on the floor. */}
      {(() => {
        const withGap = orders.filter(o => !isCompleted(o) && (noPartMap[o.id]?.length ?? 0) > 0)
        if (!withGap.length) return null
        const lineCount = withGap.reduce((a, o) => a + (noPartMap[o.id]?.length ?? 0), 0)
        return (
          <div className="mb-4 rounded-lg bg-blue-50 border border-blue-300 text-[12px] text-blue-800 px-3 py-2">
            <span className="font-semibold wo-blink">◆ {withGap.length} order{withGap.length > 1 ? 's' : ''} with {lineCount} line{lineCount > 1 ? 's' : ''} missing a part number</span>
            {' '}— open one and use <span className="font-medium">Request part numbers</span> if you do not know them.
            A work order raised from these inherits the gap and books nothing into inventory.
          </div>
        )
      })()}

      {/* Stats bar */}
      {inlineErr && (
        <div className="fixed bottom-5 right-5 z-[130] rounded-lg bg-[#E2445C] text-white text-sm font-semibold px-4 py-2.5 shadow-lg">{inlineErr}</div>
      )}
      {!loading && view !== 'walmart' && view !== 'chewy' && view !== 'civildoody' && (<>
        <style>{`@keyframes soBlink{0%,100%{opacity:1}50%{opacity:.4}} .so-blink{animation:soBlink 1s ease-in-out infinite}`}</style>
        {(() => {
          const overdue = orders.filter(o => !isCompleted(o) && orderMatches(o) && shipUrgency(o)?.level === 'overdue')
          if (!overdue.length) return null
          const names = overdue.slice(0, 4).map(o => orderTitle(o)).join(', ')
          return (
            <div className="so-blink mb-4 rounded-lg border-2 border-[#E2445C] bg-[#E2445C]/12 px-4 py-3 flex items-center gap-3">
              <span className="text-xl">🚨</span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#E2445C]">CRITICAL — {overdue.length} order{overdue.length > 1 ? 's' : ''} past ship date</p>
                <p className="text-xs text-[#B23048] truncate">{names}{overdue.length > 4 ? ` +${overdue.length - 4} more` : ''} — ship immediately or update the date.</p>
              </div>
            </div>
          )
        })()}
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 mb-4">
          <Stat label="Active Orders" value={String(stats.total)} c="#0086C0"/>
          <Stat label="In Production" value={String(stats.inProd)} c="#FDAB3D"/>
          <Stat label="Ready to Ship" value={String(stats.ready)} c="#00C7C7"/>
          <Stat label="On Hold" value={String(stats.onHold)} c={stats.onHold > 0 ? '#E2445C' : '#9699A6'}/>
          <Stat label="Total Value" value={fmt$((stats.totalVal || 0) + walmartTotal + chewyTotal) ?? '—'} c="#00A84F"/>
          <Stat label="Flagged Lines" value={String(stats.flaggedTotal)} c={stats.flaggedTotal > 0 ? '#A25DDC' : '#9699A6'} sub="need SKU"/>
        </div>
      </>)}

      {/* Search + status filter — applies to both Board and Table */}
      {view !== 'walmart' && view !== 'chewy' && view !== 'civildoody' && (
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
          <input placeholder="Search customer, PO#, order #…" value={search} onChange={e => setSearch(e.target.value)}
            className="w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-lg pl-9 pr-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 transition"/>
        </div>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
          className="bg-white border border-[#E4E6EE] text-[#1A1D2E] rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer">
          <option value="All">All statuses</option>
          {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        {(search || statusFilter !== 'All') && (
          <button onClick={() => { setSearch(''); setStatusFilter('All') }} className="text-xs text-gray-500 hover:text-[#1A1D2E] px-2 py-1">Clear</button>
        )}
        <span className="text-xs text-gray-400 ml-auto">{(view === 'board' ? orders.filter(orderMatches).length : filtered.length)} shown</span>
      </div>
      )}

      {/* View toggle + board grouping */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="flex items-center gap-1.5 bg-[#F0F2F7] rounded-xl p-1.5 w-fit">
          <button onClick={() => setView('board')} className="px-5 py-2.5 rounded-lg text-sm font-bold transition-colors" style={view === 'board' ? { background: '#0F7A4E', color: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' } : { background: '#DDF3E8', color: '#0F7A4E' }}>All Orders</button>
          <button onClick={() => setView('walmart')} className="px-5 py-2.5 rounded-lg text-sm font-bold transition-colors" style={view === 'walmart' ? { background: '#0071CE', color: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' } : { background: '#E1EFFB', color: '#0071CE' }}>Walmart Orders</button>
          <button onClick={() => setView('chewy')} className="px-5 py-2.5 rounded-lg text-sm font-bold transition-colors" style={view === 'chewy' ? { background: '#1C49C2', color: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' } : { background: '#E5EAF9', color: '#1C49C2' }}>Chewy Orders</button>
          <button onClick={() => setView('civildoody')} className="px-5 py-2.5 rounded-lg text-sm font-bold transition-colors" style={view === 'civildoody' ? { background: '#7A4B1E', color: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' } : { background: '#F3E7DA', color: '#7A4B1E' }}>Civil Doody Orders</button>
          <button onClick={() => setView('online')} className="px-5 py-2.5 rounded-lg text-sm font-bold transition-colors" style={view === 'online' ? { background: '#0E7490', color: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.15)' } : { background: '#DDF1F6', color: '#0E7490' }}>Online Custom Bags</button>
        </div>
        {view === 'board' && (
          <div className="flex items-center gap-1 bg-[#F0F2F7] rounded-lg p-1 w-fit">
            <span className="text-[11px] text-gray-400 pl-2 pr-1">Group by</span>
            <button onClick={() => setGroupBy('section')} className={"px-3 py-1.5 rounded-md text-xs font-medium transition-colors " + (groupBy === 'section' ? 'bg-white text-[#1A1D2E] shadow-sm' : 'text-gray-500')}>Customer</button>
            <button onClick={() => setGroupBy('status')} className={"px-3 py-1.5 rounded-md text-xs font-medium transition-colors " + (groupBy === 'status' ? 'bg-white text-[#1A1D2E] shadow-sm' : 'text-gray-500')}>Status</button>
          </div>
        )}
        {view === 'board' && (
          <div className="flex items-center gap-1.5 ml-auto text-xs">
            <button onClick={() => setCollapsed(Object.fromEntries((groupBy === 'status' ? STATUSES : SECTIONS).map(g => [g, true])))}
              className="px-2.5 py-1.5 rounded-md text-gray-500 hover:text-[#1A1D2E] hover:bg-[#F0F2F7] transition-colors">Collapse all</button>
            <button onClick={() => setCollapsed({})}
              className="px-2.5 py-1.5 rounded-md text-gray-500 hover:text-[#1A1D2E] hover:bg-[#F0F2F7] transition-colors">Expand all</button>
            <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-gray-500 hover:bg-[#F0F2F7] cursor-pointer select-none">
              <input type="checkbox" checked={showEmpty} onChange={e => setShowEmpty(e.target.checked)} className="accent-[#00A84F] w-3.5 h-3.5" />
              Show empty
            </label>
          </div>
        )}
      </div>

      {view === 'walmart' && <WalmartBoard />}
      {view === 'civildoody' && <CivilDoodyOrders embedded />}

      {(view === 'board' || view === 'chewy' || view === 'online') && (() => {
        // Chewy orders have no separate board table, so the Chewy Orders tab renders them here
        // (grouped by status) in the same format as All Orders; All Orders excludes them.
        const chewyView = view === 'chewy'
        const onlineView = view === 'online'
        const gb = chewyView || onlineView ? 'status' : groupBy
        const src = chewyView ? orders.filter(isChewyOrder)
          : onlineView ? orders.filter(isOnlineCustomOrder)
          : orders.filter(o => !isChewyOrder(o) && !isOnlineCustomOrder(o))
        // Include any status present on active orders that isn't in the canonical list,
        // so no order can ever hide from the status board (defensive against stray statuses).
        const extraStatuses = gb === 'status'
          ? [...new Set(src.filter(o => !isCompleted(o) && o.status && !STATUSES.includes(o.status)).map(o => o.status as string))]
          : []
        const baseGroups = gb === 'status' ? [...STATUSES, ...extraStatuses] : SECTIONS
        const groupData = baseGroups.map(grp => {
          const items = (gb === 'status'
            ? src.filter(o => o.status === grp && !isCompleted(o) && orderMatches(o))
            : src.filter(o => (o.order_section || 'Make To Stock') === grp && !isCompleted(o) && orderMatches(o)).sort((a,b) => (a.board_position ?? 0) - (b.board_position ?? 0)))
          return { grp, items }
        }).filter(g => showEmpty || g.items.length > 0 || (boardDnd.dragging && gb === 'status' && !isLockedStatus(g.grp)))
        dropHandlerRef.current = (id, grp, idx) => {
          if (gb === 'status') {
            if (isLockedStatus(grp)) { setFlowToast({ message: `"${grp}" is set by shipping the order, not by moving it here.` }); return }
            const mo = orders.find(o => o.id === id); if (mo && mo.status !== grp) inlineStatus(mo, grp)
          } else moveOrder(id, grp, idx)
        }
        return (
        <div className="space-y-2.5 mb-6">
          {groupData.length === 0 && <p className="text-center text-gray-400 py-16 text-sm">No orders match your filters.</p>}
          {groupData.map(({ grp, items }) => {
            const isColl = collapsed[grp]
            const color = gb === 'status' ? statusColor(grp).solid : (SECTION_COLORS[grp] || statusColor(grp).solid)
            const groupTotal = items.reduce((s, o) => s + orderValue(o), 0)
            return (
              <div key={grp} {...boardDnd.zone(grp + '::' + items.length)} className={`bg-white rounded-xl overflow-hidden shadow-sm border-2 transition-colors ${boardDnd.dragging && boardDnd.overZone?.startsWith(grp + '::') ? 'border-[#00A84F]' : 'border-[#ECEEF3]'}`}>
                <div className="flex items-center gap-2.5 px-4 py-3 cursor-pointer select-none sticky top-0 z-[5]"
                  style={{ background: color + '14', borderLeft: '5px solid ' + color }}
                  onClick={() => setCollapsed(c => ({ ...c, [grp]: !c[grp] }))}>
                  <span className="text-[10px]" style={{ color, display: 'inline-block', transition: 'transform .15s', transform: isColl ? 'none' : 'rotate(90deg)' }}>&#9654;</span>
                  <span className="font-bold text-sm truncate" style={{ color }}>{grp}</span>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full shrink-0" style={{ background: color + '26', color }}>{items.length}</span>
                  {groupTotal > 0 && <span className="ml-auto text-xs font-semibold text-gray-500 shrink-0">{fmt$(groupTotal)}</span>}
                </div>
                {!isColl && (
                  <div>
                    <div className="flex items-center gap-2.5 px-3 py-1.5 border-b border-[#EEF0F4] bg-[#FBFCFE] text-[10px] font-semibold uppercase tracking-wide text-gray-400 select-none">
                      <span className="w-3 shrink-0" />
                      <span className="flex-1 min-w-0">Order</span>
                      {columns.map(col => (
                        <span key={col.id} className="w-[110px] shrink-0 hidden md:flex items-center gap-1 group/col">
                          <span className="truncate">{col.label}</span>
                          <button onClick={(e) => { e.stopPropagation(); deleteColumn(col.id) }} className="opacity-0 group-hover/col:opacity-100 text-gray-300 hover:text-red-500" title="Delete column">&times;</button>
                        </span>
                      ))}
                      <span className="w-[110px] shrink-0 hidden sm:block">Status</span>
                      <span className="w-[120px] shrink-0 hidden sm:block">Ship Date</span>
                      <span className="w-20 text-right shrink-0">Value</span>
                      <button onClick={(e) => { e.stopPropagation(); addColumn() }} className="ml-1 text-[#0086C0] hover:underline shrink-0 normal-case" title="Add a custom column">+ Col</button>
                    </div>
                  <div className="divide-y divide-[#F4F5F8]">
                    {items.length === 0 && <div className="px-4 py-5 text-xs text-gray-400 italic">Drop orders here</div>}
                    {items.map((o, idx) => {
                      const sc = statusColor(o.status)
                      const sv = shipDateVisual(o)
                      return (
                      <div key={o.id} {...boardDnd.item(o.id)} {...boardDnd.zone(grp + '::' + idx)} className={`group flex items-center gap-2 sm:gap-2.5 px-2.5 sm:px-3 py-2.5 mon-row touch-manipulation ${boardDnd.dragId === o.id ? 'opacity-30' : ''} ${boardDnd.dragging && boardDnd.overZone === grp + '::' + idx && boardDnd.dragId !== o.id ? 'shadow-[inset_0_2px_0_#00A84F]' : ''}`}>
                        <span className="text-gray-300 group-hover:text-gray-500 cursor-grab active:cursor-grabbing select-none text-xs shrink-0" title="Drag to reorder or move">&#8942;&#8942;</span>
                        <div className="flex-1 min-w-0" onClick={() => openEdit(o)}>
                          <p className="text-sm font-semibold text-[#1A1D2E] truncate">{orderTitle(o)}</p>
                          <p className="text-xs text-gray-500 truncate">{o.po_number ? 'PO ' + o.po_number : (o.order_number && o.order_number !== orderTitle(o) ? o.order_number : '')}{shipCounts[o.id] ? ` · 📦 ${shipCounts[o.id]} shipped` : ''}</p>
                          {(noPartMap[o.id]?.length ?? 0) > 0 && (
                            <p className="wo-blink text-[11px] font-semibold truncate">
                              ◆ {noPartMap[o.id].length} part number{noPartMap[o.id].length > 1 ? 's' : ''} needed
                            </p>
                          )}
                          <RouteChips routes={routeMap[o.id]} />
                        </div>
                        {columns.map(col => { const cf = ((o as any).custom_fields) || {}; return (
                          <input key={col.id} type={col.ftype === 'number' ? 'number' : col.ftype === 'date' ? 'date' : 'text'} value={cf[col.id] ?? ''} onClick={e => e.stopPropagation()} onChange={e => setCell(o.id, col.id, e.target.value)} onDragStart={e => e.stopPropagation()} placeholder="—"
                            className="w-[110px] shrink-0 hidden md:block text-xs text-gray-600 bg-transparent border border-transparent hover:border-[#E4E6EE] rounded px-1 py-0.5 focus:outline-none focus:border-[#00A84F]" />
                        ) })}
                        {/* Compares every line against on-hand stock, and raises a work order for
                            each short one. Lives on the board because this is where orders are worked. */}
                        <button
                          onClick={e => { e.stopPropagation(); setInventoryCheckOrder(o) }}
                          onDragStart={e => e.stopPropagation()}
                          title="Check stock for this order and raise work orders for anything short"
                          className="shrink-0 hidden sm:block text-[11px] font-semibold px-2 py-1 rounded-md border border-blue-200 bg-blue-50/70 text-blue-700 hover:bg-blue-100 hover:border-blue-300 transition-colors">
                          Check stock
                        </button>
                        <select value={o.status} onClick={e => e.stopPropagation()} onChange={e => { e.stopPropagation(); inlineStatus(o, e.target.value) }} onDragStart={e => e.stopPropagation()}
                          style={{ background: sc.bg, color: sc.fg, borderColor: 'transparent' }}
                          className="text-xs rounded-full border px-2.5 py-1 font-semibold cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#00A84F]/30 shrink-0 max-w-[104px] sm:max-w-[170px] truncate">
                          {(isLockedStatus(o.status) || !STATUSES.includes(o.status)
                            ? [o.status, ...SELECTABLE_STATUSES]
                            : SELECTABLE_STATUSES
                          ).map(s => <option key={s} value={s} style={{ color: '#1A1D2E' }}>{s}</option>)}
                        </select>
                        <div className={`relative w-[120px] hidden sm:block rounded border ${sv.cls}`} title={sv.title}>
                          <input type="date" value={o.required_ship_date || ''} onClick={e => e.stopPropagation()} onChange={e => inlineField(o.id, 'required_ship_date', e.target.value)} onDragStart={e => e.stopPropagation()}
                            className="text-xs bg-transparent border-0 rounded px-1 py-0.5 w-full focus:outline-none font-medium" style={{ color: 'inherit' }} />
                          {sv.emoji && <span className="absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none text-[12px]">{sv.emoji}</span>}
                        </div>
                        <span className="text-xs font-semibold text-gray-700 w-14 sm:w-20 text-right shrink-0">{fmt$(orderValue(o)) ?? ''}</span>
                      </div>
                    )})}
                  </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        )
      })()}
      
            {/* Section tabs */}
      <div className="flex gap-1 bg-[#F0F2F7] rounded-lg p-1 overflow-x-auto mb-4" style={{ display: view === 'table' ? undefined : 'none' }}>
        {SECTION_TABS.map(t => (
          <button key={t} onClick={() => setSectionTab(t)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${sectionTab === t ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-gray-700'}`}>
            {t}{sectionCounts[t] != null ? ` (${sectionCounts[t]})` : ''}
          </button>
        ))}
      </div>

      {/* (search + status filter moved to the top bar, shared by Board and Table) */}

      {/* Orders table */}
      <div className="rounded-xl overflow-x-auto" style={{border:"1px solid #E4E6EE",background:"#FFFFFF", display: view === 'table' ? undefined : 'none'}}>
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <svg className="w-5 h-5 animate-spin text-gray-600" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-center text-gray-500 py-20 text-sm">No orders found.</p>
        ) : (
          <table className="w-full min-w-[1200px] text-sm">
            <thead>
              <tr className="border-b border-[#E4E6EE]">
                <th className="w-10 px-3 py-3"><input type="checkbox" checked={ms.isAllSelected(filtered)} onChange={()=>ms.toggleAll(filtered)} className="accent-emerald-500 w-4 h-4 cursor-pointer"/></th>
                <th className="w-8 px-3 py-3"/>
                {['Customer / Order','Section','PO #','Status','Facility','Order Date','Est. Complete','Ship Date','Value','Lines','⚠','Actions'].map(h => (
                  <th key={h} className="text-left text-xs font-semibold text-gray-500 px-3 py-3 whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((order, i) => {
                const expanded = expandedIds.has(order.id)
                const flagged = flaggedMap[order.id] ?? 0
                const custName = orderTitle(order)
                const ref = orderRef(order)
                return (
                  <>
                    <tr key={order.id}
                      className={`border-b border-[#F3F4F6] transition-colors ${ms.isSelected(order.id) ? 'bg-blue-500/5' : expanded ? 'bg-[#F5F6FA]/30' : i % 2 === 1 ? 'bg-[#FAFAFA] hover:bg-[#F9FAFB]' : 'hover:bg-[#F9FAFB]'}`}>
                      {/* Checkbox */}
                      <td className="px-3 py-3.5" onClick={e=>e.stopPropagation()}>
                        <input type="checkbox" checked={ms.isSelected(order.id)} onChange={()=>ms.toggle(order.id)} className="accent-emerald-500 w-4 h-4 cursor-pointer"/>
                  <button onClick={e => { e.stopPropagation(); handleDelete(order.id) }} className="mt-1 text-xs text-red-400 hover:text-red-300 opacity-0 group-hover:opacity-100 transition-opacity">del</button>
                      </td>
                      {/* Expand toggle */}
                      <td className="px-3 py-3.5 cursor-pointer" onClick={() => toggleExpand(order.id)}>
                        <svg className={`w-3.5 h-3.5 text-gray-500 transition-transform ${expanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
                      </td>
                      {/* Customer / Order Name — click opens the record window */}
                      <td className="px-3 py-3.5 max-w-[200px] cursor-pointer mon-row" onClick={() => openEdit(order)}>
                        <p className="text-[#1A1D2E] font-semibold text-sm truncate">{custName}</p>
                        {ref && <p className="text-gray-500 text-xs truncate mt-0.5">{ref}</p>}
                        {(noPartMap[order.id]?.length ?? 0) > 0 && (
                          <p className="wo-blink text-[11px] font-semibold truncate mt-0.5">
                            ◆ {noPartMap[order.id].length} part number{noPartMap[order.id].length > 1 ? 's' : ''} needed
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3.5">
                        {order.order_section && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-[#F5F6FA]/50 text-gray-400 border border-[#E4E6EE] whitespace-nowrap">{order.order_section}</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 text-gray-400 text-xs font-mono whitespace-nowrap">{order.po_number ?? '—'}</td>
                      <td className="px-3 py-3.5">
                        <div className="flex flex-col gap-1">
                          <StatusBadge status={order.status}/>
                          {woMap[order.id] != null && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 border border-indigo-500/20 font-mono whitespace-nowrap w-fit">
                              WO-{woMap[order.id]}
                            </span>
                          )}
                          <RouteChips routes={routeMap[order.id]} />
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-gray-500 text-xs whitespace-nowrap">{order.facility ?? order.carrier ?? '—'}</td>
                      <td className="px-3 py-3.5 text-gray-400 text-xs whitespace-nowrap">{fmtD(order.order_date)}</td>
                      <td className="px-3 py-3.5 text-gray-400 text-xs whitespace-nowrap">{fmtD(order.estimated_completion)}</td>
                      <td className="px-3 py-3.5 text-gray-400 text-xs whitespace-nowrap">{fmtD(order.ship_date ?? order.required_ship_date)}</td>
                      <td className="px-3 py-3.5 text-gray-500 text-xs font-medium whitespace-nowrap">{fmt$(orderValue(order))}</td>
                      <td className="px-3 py-3.5 text-gray-600 text-xs">—</td>
                      <td className="px-3 py-3.5">
                        {flagged > 0 && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/20 font-medium whitespace-nowrap" title={`${flagged} line items need SKU`}>
                            ⚠ {flagged}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3.5" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-1 flex-wrap">
                          <button onClick={() => openEdit(order)}
                            className="text-xs px-2 py-1 rounded bg-blue-700/50 hover:bg-blue-700 text-blue-300 transition-colors">Edit</button>
                      <button
                        onClick={e => { e.stopPropagation(); handleDelete(order.id) }}
                        className="text-xs px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-medium transition-colors"
                        title="Delete order">
                        Delete
                      </button>
                          <button
                            onClick={e => { e.stopPropagation(); setInventoryCheckOrder(order) }}
                            className="text-xs px-2 py-1 rounded transition-colors"
                            style={{ background: '#EFF6FF', color: '#2563EB' }}
                            title="Check inventory and route order">
                            Check Stock
                          </button>
                          <button onClick={() => handleDelete(order.id)}
                            className="text-xs px-2 py-1 rounded bg-red-900/40 hover:bg-red-900/70 text-red-400 transition-colors">Del</button>
                        </div>
                      </td>
                    </tr>

                    {/* Expanded line items + activity log */}
                    {expanded && (
                      <>
                        <tr className="border-b border-[#E4E6EE]/40 bg-[#F9FAFB]/40">
                          <td colSpan={14} className="px-0 py-0">
                            <div className="ml-8 mr-2 my-1">
                              <table className="w-full text-xs">
                                <thead>
                                  <tr className="bg-[#F5F6FA]">
                                    {['⚠','#','SKU','Product / Description','Qty','Done','UOM','Packaging','Prod. Status','Details','Progress'].map(h => (
                                      <th key={h} className="text-left text-gray-600 px-2 py-2 font-medium first:pl-12">{h}</th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  <LinesTable orderId={order.id} onLineUpdated={() => {
                                    load() // refresh flagged counts
                                  }}/>
                                </tbody>
                              </table>
                            </div>
                            <div className="ml-8 mr-2 mt-2 mb-1 flex items-center gap-2">
                              <button
                                onClick={e => { e.stopPropagation(); handleDownloadOrderPdf(order) }}
                                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors hover:bg-gray-50"
                                style={{ borderColor: '#1A2035', color: '#1A2035' }}
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3M3 17V7a2 2 0 012-2h6l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></svg>
                                Sales Order PDF
                              </button>
                              <button
                                onClick={e => { e.stopPropagation(); setSlipChecks({ qty: false, desc: false, po: false }); setVerifySlip(order) }}
                                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors hover:bg-gray-50"
                                style={{ borderColor: '#3B6FE0', color: '#3B6FE0' }}
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" /></svg>
                                Packing List PDF
                              </button>
                              <button
                                onClick={e => { e.stopPropagation(); handleCaseLabels(order) }}
                                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors hover:bg-gray-50"
                                style={{ borderColor: '#8A5A0B', color: '#8A5A0B' }}
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5a1.99 1.99 0 011.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.99 1.99 0 013 12V7a4 4 0 014-4z" /></svg>
                                Case Labels
                              </button>
                              <button
                                onClick={e => { e.stopPropagation(); handleSendOrderConfirmation(order) }}
                                disabled={sendingConf === order.id}
                                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors hover:bg-gray-50 disabled:opacity-50"
                                style={{ borderColor: '#00A84F', color: '#00863F' }}
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                                {sendingConf === order.id ? 'Sending…' : 'Send Order Confirmation'}
                              </button>
                            </div>
                            <div className="ml-8 mr-2 mb-4 mt-2 border-t border-[#E4E6EE] pt-4">
                              <Comments recordType="sales_order" recordId={order.id} currentUserEmail={userEmail ?? ''} title="Activity Log"/>
                              <ItemHistory recordId={order.id} recordType="sales_order" />
                            </div>
                          </td>
                        </tr>
                      </>
                    )}
                  </>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Completed / Shipped Group — REMOVED. Shipped/Closed/Cancelled orders live only on the Shipments page. ── */}
      {!!search.trim() && completedOrders.length > 0 && (
        <div className="mt-4 rounded-xl overflow-hidden" style={{ border: '1px solid #E4E6EE' }}>
          <button
            onClick={() => setCompletedOpen(v => !v)}
            className="w-full flex items-center justify-between px-4 py-3 bg-[#F9FAFB] hover:bg-[#F3F4F6] transition-colors"
          >
            <div className="flex items-center gap-2">
              <svg className={`w-4 h-4 text-gray-400 transition-transform ${completedOpen ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
              <span className="text-sm font-semibold text-gray-500">Completed & Shipped</span>
              <span className="text-xs px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 font-medium">{completedOrders.length}</span>
            </div>
            <span className="text-xs text-gray-400">{completedOpen ? 'hide' : 'show'}</span>
          </button>
          {(completedOpen || !!search.trim()) && (
            <div className="bg-white overflow-x-auto">
              <table className="w-full min-w-[1100px] text-sm">
                <thead>
                  <tr className="border-b border-[#E4E6EE] bg-[#F9FAFB]">
                    <th className="w-8 px-3 py-2.5"/>
                    {['Customer / Order','PO #','Status','Ship Date','Value','Actions'].map(h => (
                      <th key={h} className="text-left text-xs font-semibold text-gray-500 px-3 py-2.5 whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {completedOrders.map((order, i) => {
                    const expanded = expandedCompletedIds.has(order.id)
                    const custName = orderTitle(order)
                    const ref = orderRef(order)
                    return (
                      <>
                        <tr key={order.id}
                          className={`border-b border-[#F3F4F6] transition-colors cursor-pointer ${expanded ? 'bg-[#F5F6FA]/30' : i % 2 === 1 ? 'bg-[#FAFAFA] hover:bg-[#F9FAFB]' : 'hover:bg-[#F9FAFB]'}`}
                          onClick={() => toggleExpandCompleted(order.id)}>
                          <td className="px-3 py-3">
                            <svg className={`w-3.5 h-3.5 text-gray-400 transition-transform ${expanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
                          </td>
                          <td className="px-3 py-3 max-w-[220px]">
                            <p className="text-gray-600 font-medium text-sm truncate">{custName}</p>
                            {ref && <p className="text-gray-400 text-xs truncate mt-0.5">{ref}</p>}
                          </td>
                          <td className="px-3 py-3 text-gray-400 text-xs font-mono whitespace-nowrap">{order.po_number ?? '—'}</td>
                          <td className="px-3 py-3">
                            <div className="flex flex-col gap-1">
                              <StatusBadge status={order.status}/>
                              {woMap[order.id] != null && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 border border-indigo-500/20 font-mono whitespace-nowrap w-fit">
                                  WO-{woMap[order.id]}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-gray-400 text-xs whitespace-nowrap">{fmtD(order.ship_date ?? order.required_ship_date)}</td>
                          <td className="px-3 py-3 text-gray-500 text-xs font-medium whitespace-nowrap">{fmt$(orderValue(order))}</td>
                          <td className="px-3 py-3" onClick={e => e.stopPropagation()}>
                            <div className="flex items-center gap-1">
                              <button onClick={() => openEdit(order)}
                                className="text-xs px-2 py-1 rounded bg-blue-700/50 hover:bg-blue-700 text-blue-300 transition-colors">Edit</button>
                            </div>
                          </td>
                        </tr>

                        {/* Expanded: line items + activity log */}
                        {expanded && (
                          <tr key={order.id + '-exp'} className="border-b border-[#E4E6EE]/40 bg-[#F9FAFB]/40">
                            <td colSpan={7} className="px-0 py-0">
                              <div className="ml-6 mr-2 my-1">
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="bg-[#F5F6FA]">
                                      {['⚠','#','SKU','Product / Description','Qty','Done','UOM','Packaging','Prod. Status','Details','Progress'].map(h => (
                                        <th key={h} className="text-left text-gray-600 px-2 py-2 font-medium first:pl-12">{h}</th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    <LinesTable orderId={order.id} onLineUpdated={load}/>
                                  </tbody>
                                </table>
                              </div>
                              <div className="ml-6 mr-2 mt-2 mb-1 flex items-center gap-2">
                                <button
                                  onClick={e => { e.stopPropagation(); handleDownloadOrderPdf(order) }}
                                  className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors hover:bg-gray-50"
                                  style={{ borderColor: '#1A2035', color: '#1A2035' }}
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3M3 17V7a2 2 0 012-2h6l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></svg>
                                  Sales Order PDF
                                </button>
                                <button
                                  onClick={e => { e.stopPropagation(); setSlipChecks({ qty: false, desc: false, po: false }); setVerifySlip(order) }}
                                  className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors hover:bg-gray-50"
                                  style={{ borderColor: '#3B6FE0', color: '#3B6FE0' }}
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" /></svg>
                                  Packing List PDF
                                </button>
                              </div>
                              <div className="ml-6 mr-2 mb-4 mt-2 border-t border-[#E4E6EE] pt-4">
                                <Comments recordType="sales_order" recordId={order.id} currentUserEmail={userEmail ?? ''} title="Activity Log"/>
                                <ItemHistory recordId={order.id} recordType="sales_order" />
                              </div>
                            </td>
                          </tr>
                        )}
                      </>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <ExportButton rows={filtered} name="Order Pipeline" />
      <BulkActionBar count={ms.count} onDelete={bulkDelete} onClear={ms.clear} deleting={deleting} extraActions={<ExportButton variant="bar" rows={filtered.filter(r=>ms.selected.has(r.id))} name="Order Pipeline" />}/>

      {inventoryCheckOrder && (
        <InventoryCheckModal
          orderId={inventoryCheckOrder.id}
          orderNumber={inventoryCheckOrder.order_number}
          onClose={() => setInventoryCheckOrder(null)}
          onDone={result => {
            setInventoryCheckOrder(null)
            if (result === 'shipped') {
              setFlowToast({ message: '✓ Order moved to Shipping Queue' })
            } else if (result === 'production') {
              setFlowToast({ message: '✓ Work orders raised — waiting for approval at the top of the Work Orders board' })
            }
            load()
          }}
        />
      )}

      {flowToast && (
        <UndoToast
          message={flowToast.message}
          onUndo={flowToast.undoData ? () => handleUndoFlow(flowToast.undoData) : undefined}
          onDismiss={() => setFlowToast(null)}
        />
      )}

      {verifySlip && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" >
          <div className="bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-[#1A1D2E] mb-1">Verify before generating</h3>
            <p className="text-sm text-gray-500 mb-4">Confirm the packing list matches the order.</p>
            <div className="space-y-2 mb-5">
              {([['qty', 'Quantities match the order'], ['desc', 'Descriptions are correct'], ['po', 'PO number matches']] as const).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 text-sm text-[#1A1D2E] cursor-pointer">
                  <input type="checkbox" checked={(slipChecks as any)[k]} onChange={e => setSlipChecks(sc => ({ ...sc, [k]: e.target.checked }))} className="accent-[#00A84F] w-4 h-4" />
                  {label}
                </label>
              ))}
            </div>
            <div className="flex gap-3 justify-end">
              <button onClick={() => setVerifySlip(null)} className="px-4 py-2 text-sm rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button disabled={!(slipChecks.qty && slipChecks.desc && slipChecks.po)} onClick={() => { const o = verifySlip; setVerifySlip(null); if (o) handleDownloadPackingListPdf(o) }} className="px-4 py-2 text-sm rounded-lg bg-[#00854a] text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed">Generate packing list</button>
            </div>
          </div>
        </div>
      )}
      {shipPrompt && (
        <PartialShipDialog
          order={shipPrompt}
          onClose={() => setShipPrompt(null)}
          onDone={(m, u) => { setFlowToast({ message: m, undoData: u }); load() }}
        />
      )}
      <EditPanel
        open={editOpen}
        editing={editingOrder}
        form={form} setForm={setForm}
        editLines={editLines} setEditLines={setEditLines}
        customers={customers} products={products} portals={portals}
        err={err} saving={saving}
        onClose={() => { setEditOpen(false); setEditingOrder(null) }}
        onSave={save}
        onDelete={() => editingOrder && handleDelete(editingOrder.id)}
        onDuplicate={() => editingOrder && duplicateOrder(editingOrder)}
        onDownloadSalesOrder={downloadFromForm}
        onSendAck={sendAcknowledgement}
        onRequestPartNumbers={() => { if (editingOrder) requestPartNumbers(editingOrder) }}
        requestingPart={requestingPart}
        onOpenSOConfirm={() => setConfirmSOOpen(true)}
        emailBusy={emailBusy}
        canSendSO={!!editingOrder && !!form.customer_id && !!(form.billing_address || '').trim() && !!(form.shipping_address || '').trim() && !!(((form.terms as string) || '') + '').trim() && editLines.some(l => l.sku || l.description)}
        onSearchLeads={searchLeads}
        userEmail={userEmail ?? ''}
      />
      {confirmSOOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => { if (!emailBusy) setConfirmSOOpen(false) }}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-5" onClick={e => e.stopPropagation()}>
            <p className="text-sm font-semibold text-[#1A1D2E] mb-2">Send Sales Order Confirmation?</p>
            <div className="text-sm text-gray-600 space-y-1 mb-4">
              <p>To: <b>{form.customer_email || '(no email on order)'}</b></p>
              <p>Copy to: <b>Rudy@beyondgreenbiotech.com</b></p>
              <p>Attachment: <b>Sales Order Confirmation (PDF)</b> for order {form.order_number}</p>
              <p className="text-xs text-amber-600">Please double-check the recipient and details before sending.</p>
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmSOOpen(false)} disabled={emailBusy !== null} className="text-sm px-4 py-2 rounded-lg border border-[#E4E6EE] text-gray-600 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
              <button onClick={sendSOConfirmation} disabled={emailBusy !== null || !(form.customer_email || '').trim()} className="text-sm font-semibold px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">{emailBusy === 'so' ? 'Sending…' : 'Confirm & Send'}</button>
            </div>
          </div>
        </div>
      )}
      {confirmDeleteId && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center">
          <div className="bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full mx-4">
            <h3 className="text-lg font-semibold text-[#1A1D2E] mb-2">Delete Order?</h3>
            <p className="text-sm text-gray-500 mb-5">This will permanently delete this order and all its line items.</p>
            <div className="flex gap-3 justify-end">
              <button onClick={() => setConfirmDeleteId(null)} className="px-4 py-2 text-sm rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button onClick={() => executeDelete(confirmDeleteId)} className="px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium">Delete</button>
            </div>
          </div>
        </div>
      )}
      {confirmBulkDelete && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center">
          <div className="bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full mx-4">
            <h3 className="text-lg font-semibold text-[#1A1D2E] mb-2">Delete {ms.count} Orders?</h3>
            <p className="text-sm text-gray-500 mb-5">This will permanently delete all selected orders and their line items.</p>
            <div className="flex gap-3 justify-end">
              <button onClick={() => setConfirmBulkDelete(false)} className="px-4 py-2 text-sm rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button onClick={executeBulkDelete} className="px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium">Delete All</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// redeploy: ensure terms/fob/sales_rep save fix is live
