'use client'
/* eslint-disable @typescript-eslint/no-explicit-any */
export const dynamic = 'force-dynamic'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'
import { getFileUrl } from '@/lib/fileHelpers'
import { notifyFlowConfirmed } from '@/lib/orderFlow'
import Comments from '@/components/Comments'
import FileUpload from '@/components/FileUpload'
import { useItemDeepLink } from '@/components/useItemDeepLink'
import ItemHistory from '@/components/ItemHistory'
import BomCheck from './BomCheck'

// Requests the ERP raises on its own from sales order shortages carry no board group,
// so they never appeared on the board. They are listed here only while searching.
const AUTO_GROUP = { key: '__auto', title: 'Raised automatically from sales orders (shown while searching)', color: '#6B7280' }

/** Read every page of a table; a plain select stops at 1,000 rows. */
async function fetchAllRows(q: () => any): Promise<{ data: any[]; error: any }> {
  const out: any[] = []
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await q().range(from, from + 999)
    if (error) return { data: out, error }
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return { data: out, error: null }
}

const GROUPS = [
  { key: 'group_finance_approval', title: 'Waiting on Finance Approval', color: '#e2445c' },
  { key: 'group_mkr363e4', title: 'Imports', color: '#007eb5' },
  { key: 'group_mkzk3jaa', title: '2026 - PO & Receiving Log', color: '#00c875' },
  { key: 'new_group_mkkttdvf', title: '2025 - PO & Receiving Log', color: '#fdab3d' },
  { key: 'group_mkq991my', title: 'Receiving Log', color: '#5559df' },
]

const STATUS_COLORS: Record<string, string> = {
  'PO Issued': '#fdab3d', 'Received': '#00c875', 'In Transit - Ocean / Air': '#df2f4a', 'Delayed': '#bb3354',
  'Short Ship': '#9d50dd', 'PO Canceled': '#7f5347', 'Partial Received': '#579bfc', "Verification Req'd": '#ff007f',
  'Awaiting Shipment': '#ffcb00', 'Pending Review': '#333333', 'Ready for Pick-Up': '#4eccc6', 'Order Placed': '#cab641',
  'Pending Order': '#ff6d3b', 'Missing Item': '#784bd1', 'Return': '#ff5ac4', 'Vendor Shipped': '#66ccff',
  'In Transit - Domestic Road': '#7e3b8a', 'In Making': '#037f4c', 'PO Merged with Export Invoice': '#9cd326',
  'ON HOLD': '#ff7575', 'Awaiting Release': '#faa1f1', 'Arrived at Port': '#ffadad', 'Released awaiting to ship': '#bda8f9',
}
const LOC_COLORS: Record<string, string> = {
  'SAN ANTONIO, TX': '#5559df', 'SANTA ANA, CA': '#00c875', 'SNA -> SATX': '#df2f4a', 'SNA & SATX': '#007eb5',
}
const STATUS_OPTIONS = Object.keys(STATUS_COLORS)
const LOCATION_OPTIONS = Object.keys(LOC_COLORS)
const PO_REQUIRED_OPTIONS = ['Yes', 'No', 'Unsure']
const statusColor = (s: string | null) => (s && STATUS_COLORS[s]) || '#c4c4c4'
const fmtDate = (d: string | null) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''

/**
 * Is an expected dock date already past with nothing received against it?
 *
 * A date that slips by unnoticed is the same as no date at all for anyone trying to
 * plan a production run, so the board marks it rather than leaving it to be spotted.
 */
function dockOverdue(estimated: string | null, received: string | null): boolean {
  if (!estimated || received) return false
  const today = new Date(); today.setHours(0, 0, 0, 0)
  return new Date(String(estimated).slice(0, 10) + 'T00:00:00') < today
}

type LineItem = {
  key: string
  mode: 'search' | 'new'
  productId: string
  itemName: string
  partNumber: string
  description: string
  qty: string
  addToInventory: boolean
  salesOrderRef: string
}
/** "Box" · "Box + 1 more item" · "Box + 4 more items" — recomputed whenever lines change. */
function requestName(names: string[]): string {
  const list = names.map(n => String(n ?? '').trim()).filter(Boolean)
  if (!list.length) return ''
  if (list.length === 1) return list[0]
  const n = list.length - 1
  return `${list[0]} + ${n} more item${n === 1 ? '' : 's'}`
}
function newKey() {
  return (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`
}
function blankItem(): LineItem {
  return { key: newKey(), mode: 'search', productId: '', itemName: '', partNumber: '', description: '', qty: '', addToInventory: true, salesOrderRef: '' }
}

const emptyCreate = {
  custom_name: '',
  group_key: 'group_mkzk3jaa',
  location: 'SAN ANTONIO, TX',
  status: 'Pending Order',
  person_requesting: '',
  po_required: 'Yes',
  po_number: '',
  customer_project: '',
  order_ref: '',
  po_date: '',
  estimated_dock_date: '',
  // vendor
  vendorMode: 'search' as 'search' | 'new',
  vendorId: '',
  vendorName: '',
  // one or more line items
  items: [blankItem()] as LineItem[],
}
type CreateForm = typeof emptyCreate

function supabaseError(error: { code?: string; message: string; details?: string; hint?: string }) {
  const parts = [error.message]
  if (error.code) parts.push(`(code: ${error.code})`)
  if (error.details) parts.push(error.details)
  if (error.hint) parts.push(`Hint: ${error.hint}`)
  console.error('[Supabase error]', error)
  return parts.join(' — ')
}

export default function PurchasingRequestsPage() {
  const sb = useMemo(() => createSupabaseBrowserClient(), [])
  const [rows, setRows] = useState<any[]>([])
  const [items, setItems] = useState<any[]>([])
  const [products, setProducts] = useState<any[]>([])
  const [vendors, setVendors] = useState<any[]>([])
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [detail, setDetail] = useState<any | null>(null)
  const [editForm, setEditForm] = useState<any>({})
  const [savingDetail, setSavingDetail] = useState(false)
  const [posting, setPosting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [editItems, setEditItems] = useState<any[]>([])
  const [deletedItemIds, setDeletedItemIds] = useState<string[]>([])
  const [userEmail, setUserEmail] = useState('')
  const [view, setView] = useState<'board' | 'bom'>('board')
  const [soById, setSoById] = useState<Record<string, string>>({})
  const [soIdByNumber, setSoIdByNumber] = useState<Record<string, string>>({})

  // create-modal state
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState<CreateForm>(emptyCreate)
  const [saving, setSaving] = useState(false)
  const [createError, setCreateError] = useState('')

  const openDetail = useCallback((r: any) => setDetail(r), [])
  useItemDeepLink(rows, openDetail)

  const load = useCallback(async () => {
    setLoading(true)
    const [{ data: o }, { data: it }, { data: cm }, { data: pr }, { data: vn }, { data: so }] = await Promise.all([
      fetchAllRows(() => sb.from('purchasing_requests').select('*').eq('is_active', true).order('position', { nullsFirst: false }).order('id')),
      fetchAllRows(() => sb.from('purchasing_request_items').select('*').order('position', { nullsFirst: false }).order('id')),
      sb.from('comments').select('record_id').eq('record_type', 'purchasing_request'),
      sb.from('products').select('id,sku,product_name,unit_cost,vendor_id,unit_of_measure').order('product_name', { ascending: true }),
      sb.from('vendors').select('id,company_name,is_active').order('company_name', { ascending: true }),
      fetchAllRows(() => sb.from('sales_orders').select('id,order_number').order('id')),
    ])
    setRows(o || []); setItems(it || [])
    {
      const byId: Record<string, string> = {}; const byNum: Record<string, string> = {}
      for (const r of (so || []) as any[]) { if (r.order_number) { byId[r.id] = String(r.order_number); byNum[String(r.order_number).trim().toUpperCase()] = r.id } }
      setSoById(byId); setSoIdByNumber(byNum)
    }
    setProducts(pr || []); setVendors(vn || [])
    const counts: Record<string, number> = {}
    ;(cm || []).forEach((c: any) => { counts[c.record_id] = (counts[c.record_id] || 0) + 1 })
    setCommentCounts(counts)
    setLoading(false)
    sb.auth.getUser().then(({ data }) => { if (data.user?.email) setUserEmail(data.user.email) })
  }, [sb])
  useEffect(() => { load() }, [load])
  // Deep-link filter: /sales/purchase-orders?order=<SO#> (or ?q=) pre-filters the board.
  useEffect(() => {
    try {
      const p = new URLSearchParams(window.location.search)
      const initial = p.get('order') || p.get('q')
      if (initial) setQ(initial)
    } catch { /* ignore */ }
  }, [])

  const itemsOf = (oid: string) => items.filter(i => i.parent_id === oid).sort((a, b) => (a.position || 0) - (b.position || 0))
  useEffect(() => {
    setEditForm(detail ? { ...detail } : {})
    setEditItems(detail ? items.filter(i => i.parent_id === detail.id).sort((a, b) => (a.position || 0) - (b.position || 0)).map(x => ({ ...x })) : [])
    setDeletedItemIds([])
  }, [detail?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const DETAIL_KEYS = ['custom_name','person_requesting','po_required','po_number','customer_project','order_ref','supplier','supplier_pn','po_date','estimated_dock_date','qty_ordered','date_received','qty_received','balance','pkgs_received','condition_received','received_by','batch_lot','location'] as const
  const ITEM_KEYS = ['part_number','description','qty_ordered','date_ordered','total_received','date_received','balance','product_id','sales_order_ref'] as const
  // The sales order a request is for: what was typed on it, else the order the ERP raised it from.
  const soLabel = useCallback((r: any) => String(r?.order_ref ?? '').trim() || (r?.source_sales_order_id ? (soById[r.source_sales_order_id] || '') : ''), [soById])
  // Every sales order a request touches: its own, plus any a line names.
  const soRefsOf = (r: any): string[] => {
    const out: string[] = []
    const own = soLabel(r); if (own) out.push(own)
    for (const i of items) if (i.parent_id === r.id) { const v = String(i.sales_order_ref ?? '').trim(); if (v && !out.some(x => x.toUpperCase() === v.toUpperCase())) out.push(v) }
    return out
  }
  const soHref = (n: string) => { const id = soIdByNumber[n.trim().toUpperCase()]; return id ? `/sales/orders?item=${id}` : `/sales/orders?q=${encodeURIComponent(n)}` }
  function updateDetailItem(idx: number, key: string, val: string) { setEditItems(arr => arr.map((x, i) => i === idx ? { ...x, [key]: val } : x)) }
  function addDetailLine() { setEditItems(arr => [...arr, { _new: true, part_number: '', description: '', qty_ordered: '', date_ordered: null, total_received: '', date_received: null, balance: '', product_id: null }]) }
  // Picking a product on a line fills in what people were copying from the inventory board.
  function pickDetailProduct(idx: number, p: any) {
    setEditItems(arr => arr.map((x, i) => i === idx
      ? { ...x, product_id: p.id, part_number: p.sku || '', description: p.product_name || '', name: x.name || p.product_name || null }
      : x))
  }
  // A SKU on a line that is not in the catalogue can be added to it without leaving the order.
  async function createProductFromLine(idx: number) {
    const it = editItems[idx]
    const sku = String(it?.part_number ?? '').trim()
    if (!sku) { alert('Enter a part number / SKU on the line first.'); return }
    const name = String(it?.description ?? '').trim() || sku
    if (!confirm(`Add "${sku}" to the Inventory board as "${name}"?`)) return
    const { data, error } = await sb.from('products')
      .insert({ sku, product_name: name, vendor_id: editForm.vendor_id || null, is_active: true, category: 'Uncategorized' })
      .select('id, sku, product_name, unit_of_measure, vendor_id, unit_cost').single()
    if (error) { alert('Could not add it to inventory: ' + error.message); return }
    setProducts(ps => [...ps, data])
    pickDetailProduct(idx, data)
  }
  async function createVendorFromDetail() {
    const nm = window.prompt('New vendor / supplier name:')?.trim()
    if (!nm) return
    const { data, error } = await sb.from('vendors')
      .insert({ company_name: nm, is_active: true, notes: 'Added from a purchase order' })
      .select('id, company_name, is_active').single()
    if (error) { alert('Could not add the vendor: ' + error.message); return }
    setVendors(vs => [...vs, data])
    setEditForm((ff: any) => ({ ...ff, vendor_id: data.id, supplier: data.company_name }))
  }
  function removeDetailItem(idx: number) { setEditItems(arr => { const it = arr[idx]; if (it?.id && !it._new) setDeletedItemIds(d => [...d, it.id]); return arr.filter((_, i) => i !== idx) }) }
  const numOf = (v: any) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n }
  // Option A: post a PO's received quantities into the same inventory ledger the Scan
  // Station uses. Idempotent per line (only the un-posted delta is added), so it can't double-count.
  async function postReceiptsToInventory() {
    if (!detail) return
    const items = itemsOf(detail.id).filter(it => String(it.part_number ?? '').trim() && numOf(it.total_received) > 0)
    if (!items.length) { alert('No line items have a part number and a received quantity to post.'); return }
    if (!confirm(`Post received quantities to inventory for ${items.length} line item(s)? On-hand will update; already-posted amounts are skipped automatically.`)) return
    setPosting(true)
    const msgs: string[] = []
    for (const it of items) {
      const { data, error } = await sb.rpc('post_line_receipt', { p_item_id: it.id, p_user: userEmail || null })
      if (error) { msgs.push(`${it.part_number}: ${error.message}`); continue }
      const d: any = data
      if (d?.ok && d?.noop) msgs.push(`${it.part_number}: already posted (${d.posted})`)
      else if (d?.ok) msgs.push(`${it.part_number}: +${d.posted_delta} → on hand ${d.on_hand}`)
      else msgs.push(`${it.part_number}: ${d?.reason || 'not posted'}`)
    }
    setPosting(false)
    alert('Inventory posting result:\n\n' + msgs.join('\n'))
  }
  async function moveGroup(id: string, key: string) {
    const g = GROUPS.find(x => x.key === key); if (!g) return
    setRows((rs: any[]) => rs.map(r => r.id === id ? { ...r, group_key: key, group_title: g.title } : r))
    setDetail((d: any) => (d && d.id === id ? { ...d, group_key: key, group_title: g.title } : d))
    setEditForm((ff: any) => ({ ...ff, group_key: key }))
    const { error } = await sb.from('purchasing_requests').update({ group_key: key, group_title: g.title }).eq('id', id)
    if (error) alert('Could not move to that group: ' + error.message)
  }

  async function deleteDetail() {
    if (!detail) return
    if (!confirm(`Delete purchase order "${detail.custom_name || detail.name || detail.po_number || 'this record'}"?\n\nIt will be moved to the Recycle Bin \u2014 you can restore it from there if needed.`)) return
    setDeleting(true)
    try {
      const { error } = await sb.from('purchasing_requests').update({ is_active: false }).eq('id', detail.id)
      if (error) { alert('Delete failed: ' + error.message); return }
      setRows((rs: any[]) => rs.filter(r => r.id !== detail.id))
      setDetail(null)
    } finally { setDeleting(false) }
  }
  async function saveDetail() {
    if (!detail) return
    setSavingDetail(true)
    const patch: any = {}
    for (const k of DETAIL_KEYS) { const v = editForm[k]; patch[k] = (v === '' || v === undefined) ? null : v }
    patch.vendor_id = editForm.vendor_id || null
    // Balance is always Ordered − Received, never a stale free-text value.
    if (numOf(editForm.qty_ordered)) patch.balance = String(Math.max(0, numOf(editForm.qty_ordered) - numOf(editForm.qty_received)))
    const { error } = await sb.from('purchasing_requests').update(patch).eq('id', detail.id)
    if (error) { setSavingDetail(false); alert('Save failed: ' + error.message); return }
    if (deletedItemIds.length) await sb.from('purchasing_request_items').delete().in('id', deletedItemIds)
    // Save each line. New lines get a generated id (the column has no auto-default) and a
    // name, and every write is error-checked so a failed save is surfaced, not silent.
    const itemErrors: string[] = []
    for (let idx = 0; idx < editItems.length; idx++) {
      const it = editItems[idx]; const rowp: any = { position: idx }
      for (const k of ITEM_KEYS) { const v = it[k]; rowp[k] = (v === '' || v === undefined) ? null : v }
      // A line added before the inventory lookup existed was named after its part number,
      // because that was all it had. Once it points at a product the product's name wins,
      // otherwise the order keeps reading "99181212" where it should say what the thing is.
      rowp.name = rowp.product_id
        ? (rowp.description || (it.name && String(it.name).trim()) || rowp.part_number || null)
        : ((it.name && String(it.name).trim()) || rowp.description || rowp.part_number || null)
      if (numOf(it.qty_ordered)) rowp.balance = String(Math.max(0, numOf(it.qty_ordered) - numOf(it.total_received)))
      let res
      if (it.id && !it._new) res = await sb.from('purchasing_request_items').update(rowp).eq('id', it.id)
      else { rowp.id = it.id || newKey(); rowp.parent_id = detail.id; res = await sb.from('purchasing_request_items').insert(rowp) }
      if (res.error) itemErrors.push(`Line ${idx + 1}: ${res.error.message}`)
    }
    const { data: fresh } = await sb.from('purchasing_request_items').select('*').eq('parent_id', detail.id).order('position', { nullsFirst: false })
    // Real-time posting (Ultron): the moment a received qty is saved, post it to inventory.
    // post_line_receipt is idempotent per line (only the un-posted delta is added), so running
    // it on every save can never double-count.
    for (const it of ((fresh || []) as any[])) {
      if (String(it.part_number ?? '').trim() && numOf(it.total_received) > 0) {
        try { await sb.rpc('post_line_receipt', { p_item_id: it.id, p_user: userEmail || null }) } catch { /* non-blocking */ }
      }
    }
    // The title was written once at creation and never revisited, so an order with six lines
    // still read "+ 1 more item" and looked as though nothing had been added.
    const freshNames = ((fresh || []) as any[])
      .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))
      .map(x => String(x.name ?? x.description ?? x.part_number ?? '').trim())
      .filter(Boolean)
    if (freshNames.length) {
      const nm = requestName(freshNames)
      if (nm && nm !== detail.name) {
        const { error: nameErr } = await sb.from('purchasing_requests').update({ name: nm }).eq('id', detail.id)
        if (!nameErr) patch.name = nm
      }
    }
    setEditItems((fresh || []).map((x: any) => ({ ...x }))); setDeletedItemIds([])
    setItems((all: any[]) => [...all.filter(i => i.parent_id !== detail.id), ...((fresh as any[]) || [])])
    setRows((rs: any[]) => rs.map(r => r.id === detail.id ? { ...r, ...patch } : r))
    setDetail((d: any) => ({ ...d, ...patch }))
    setSavingDetail(false)
    if (itemErrors.length) alert('Some line items did not save:\n\n' + itemErrors.join('\n'))
  }
  const updateStatus = async (id: string, status: string) => {
    // When an item is marked "Received" or "PO Canceled", auto-file it under the Receiving Log group.
    const RECEIVING_LOG = GROUPS.find(g => g.title === 'Receiving Log')!
    const moveToLog = status === 'Received' || status === 'PO Canceled' || status === 'PO Cancelled'
    const patch: any = { status: status || null }
    if (moveToLog) {
      const posBase = Math.max(0, ...rows.filter(r => r.group_key === RECEIVING_LOG.key).map(r => Number(r.position) || 0)) + 1
      patch.group_key = RECEIVING_LOG.key
      patch.group_title = RECEIVING_LOG.title
      patch.position = posBase
    }
    // A purchase request in "Waiting on Finance Approval" is CONFIRMED when finance moves it
    // off "Pending Review" to a real, forward status (not a hold/cancel). Fire the group notice once.
    const prev = rows.find(r => r.id === id)
    const NON_CONFIRM = ['Pending Review', 'ON HOLD', 'PO Canceled', 'PO Cancelled', 'Return', 'Missing Item']
    const prConfirmed = !!prev
      && prev.group_key === 'group_finance_approval'
      && (prev.status || 'Pending Review') === 'Pending Review'
      && !!status && !NON_CONFIRM.includes(status)
    setRows(rs => rs.map(r => r.id === id ? { ...r, ...patch } : r))
    setDetail((d: any) => d && d.id === id ? { ...d, ...patch } : d)
    const { error: upErr } = await sb.from('purchasing_requests').update(patch).eq('id', id)
    if (upErr) {
      if (prev) { setRows(rs => rs.map(r => r.id === id ? prev : r)); setDetail((d: any) => d && d.id === id ? prev : d) }
      alert('Could not save: ' + upErr.message)
      return
    }
    if (moveToLog) setCollapsed(c => ({ ...c, [RECEIVING_LOG.key]: false }))
    if (prConfirmed) {
      void notifyFlowConfirmed('purchase_request', prev!.custom_name || prev!.name || 'purchase request', {
        orderRef: prev!.order_ref ?? null,
        customer: prev!.customer_project ?? null,
        by: userEmail || null,
      })
    }
  }
  const match = (r: any) => {
    if (!q) return true
    const s = q.toLowerCase()
    return ['name', 'custom_name', 'status', 'location', 'po_number', 'supplier', 'supplier_pn', 'person_requesting', 'customer_project', 'order_ref', 'batch_lot', 'received_by'].some(k => String(r[k] ?? '').toLowerCase().includes(s))
      || soLabel(r).toLowerCase().includes(s)
      || itemsOf(r.id).some(i => [i.part_number, i.description, i.name, i.sales_order_ref].some(v => String(v ?? '').toLowerCase().includes(s)))
  }
  const KNOWN_GROUPS = new Set(GROUPS.map(g => g.key))
  const groupRows = (key: string) => rows
    .filter(r => (key === AUTO_GROUP.key ? (!!q.trim() && !KNOWN_GROUPS.has(r.group_key)) : r.group_key === key) && match(r))
    // Most recently received first; entries without a received date sink to the bottom.
    .sort((a, b) => {
      const da = a.date_received || '', db = b.date_received || ''
      if (!da && !db) return (Number(a.position) || 0) - (Number(b.position) || 0)
      if (!da) return 1
      if (!db) return -1
      return db.localeCompare(da)
    })
  const filesOf = (r: any) => [...((r.receiving_docs || []) as any[]).map((f: any) => ({ ...f, tag: 'Receiving Doc' })), ...((r.attachments || []) as any[]).map((f: any) => ({ ...f, tag: 'From Comments' }))]

  async function openFile(f: any) {
    const url = await getFileUrl(sb, f.path)
    if (url) window.open(url, '_blank'); else alert('Could not open the file.')
  }

  // ── Pick ticket: printable sheet with a scannable barcode per line so production
  //    can scan it at the Scan Station to receive the SKU into inventory (Ultron). ──
  async function printPickTicket(po: any) {
    const items = itemsOf(po.id)
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c])
    let JsBarcode: any, QR: any
    try { JsBarcode = (await import('jsbarcode')).default } catch { /* */ }
    try { QR = await import('qrcode') } catch { /* */ }
    function barcode(code: string): string {
      if (!JsBarcode || !code) return ''
      try { const c = document.createElement('canvas'); JsBarcode(c, code, { format: 'CODE128', width: 2, height: 54, displayValue: true, fontSize: 13, margin: 6 }); return c.toDataURL('image/png') } catch { return '' }
    }
    const lineRows = (items.length ? items : [{ part_number: po.supplier_pn || po.name, description: po.name, qty_ordered: po.qty_ordered }])
      .map((it: any) => {
        const code = String(it.part_number || it.name || '').trim()
        const img = barcode(code)
        return `<tr>
          <td class="cb"></td>
          <td><b>${esc(it.description || it.name || 'Item')}</b>${code ? `<div class="mono">${esc(code)}</div>` : ''}</td>
          <td class="r">${esc(it.qty_ordered || '—')}</td>
          <td class="bc">${img ? `<img src="${img}" alt="${esc(code)}" />` : '<span class="muted">no code</span>'}</td>
        </tr>`
      }).join('')
    let headerQr = ''
    try { if (QR) headerQr = await QR.toDataURL(String(po.po_number || po.name || ''), { width: 150, margin: 1 }) } catch { /* */ }
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Pick Ticket ${esc(po.po_number || po.name)}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;padding:26px}
h1{font-size:22px;margin:0;color:#00854a}
.sub{color:#555;margin:4px 0 16px;font-size:13px}
.meta{display:flex;justify-content:space-between;align-items:flex-start}
.badge{display:inline-block;padding:3px 12px;border-radius:999px;color:#fff;font-weight:bold;font-size:12px;background:#00854a}
table{border-collapse:collapse;width:100%;font-size:13px;margin-top:8px}
th,td{border:1px solid #bbb;padding:8px;text-align:left;vertical-align:middle}
th{background:#eef5f0}
.cb{width:30px;height:44px}.r{text-align:right;width:80px}.bc{width:250px;text-align:center}.bc img{max-width:240px}
.mono{font-family:monospace;color:#888;font-size:11px;margin-top:2px}.muted{color:#aaa}
.note{margin-top:16px;font-size:12px;color:#00854a;background:#eef5f0;border:1px solid #cfe6d9;border-radius:8px;padding:10px 12px}
@media print{.noprint{display:none}}
</style></head><body>
<div class="meta">
  <div><h1>PICK TICKET</h1><div class="sub"><span class="badge">${esc(po.po_number || po.name)}</span> &nbsp; ${po.supplier ? `Supplier <b>${esc(po.supplier)}</b> · ` : ''}${new Date().toLocaleDateString()}</div></div>
  <div style="text-align:right">${headerQr ? `<img src="${headerQr}" width="90" height="90" alt="QR"/>` : ''}<div style="font-size:11px;color:#666">beyondGREEN biotech, Inc.</div></div>
</div>
<table><thead><tr><th class="cb">✓</th><th>Item</th><th class="r">Qty</th><th class="bc">Scan to receive</th></tr></thead><tbody>${lineRows}</tbody></table>
<div class="note"><b>Production:</b> once produced, scan a line&#39;s barcode at the <b>Scan Station</b> to receive that SKU into inventory. Each scan = 1 pack; the station rolls packs into cases automatically.</div>
<div class="noprint" style="margin-top:18px"><button onclick="window.print()" style="padding:8px 16px;font-size:14px">Print / Save as PDF</button></div>
</body></html>`
    const w = window.open('', '_blank', 'width=680,height=860')
    if (!w) { alert('Allow pop-ups to open the pick ticket.'); return }
    w.document.write(html); w.document.close()
  }

  // ── Create request ─────────────────────────────────────────
  function openCreate() {
    setForm({ ...emptyCreate, po_date: new Date().toISOString().slice(0, 10), items: [blankItem()] })
    setCreateError('')
    setShowCreate(true)
  }

  function updateItem(key: string, patch: Partial<LineItem>) {
    setForm(f => ({ ...f, items: f.items.map(it => it.key === key ? { ...it, ...patch } : it) }))
  }
  function addItem() { setForm(f => ({ ...f, items: [...f.items, blankItem()] })) }
  function removeItem(key: string) { setForm(f => ({ ...f, items: f.items.length > 1 ? f.items.filter(it => it.key !== key) : f.items })) }
  function pickProduct(key: string, p: any) {
    // The product's name IS its description as far as a PO line is concerned — that is
    // exactly what people were opening the inventory board to copy across by hand.
    updateItem(key, { productId: p.id, itemName: p.product_name || '', partNumber: p.sku || '', description: p.product_name || '' })
  }

  async function createRequest() {
    // Resolve every line item from its mode (inventory pick vs. new item)
    const resolved = form.items.map(it => {
      const prod = it.mode === 'search' ? products.find(p => p.id === it.productId) : null
      return {
        it,
        name: (it.mode === 'search' ? (prod?.product_name || '') : it.itemName).trim(),
        partNumber: (it.mode === 'search' ? (prod?.sku || '') : it.partNumber).trim(),
        description: it.description.trim(),
        qty: it.qty.trim(),
      }
    })
    // A line used to be dropped without a word when it had no name, so someone could fill in
    // a part number and a quantity, save, and find the item simply gone. Say so instead.
    const started = resolved.filter(r => r.name || r.partNumber || r.qty || r.description)
    const nameless = started.filter(r => !r.name)
    if (nameless.length) {
      setCreateError(nameless.length === 1
        ? 'One item has no name. Pick it from inventory, or enter an Item name — a part number on its own is not enough.'
        : `${nameless.length} items have no name. Pick them from inventory, or enter an Item name for each.`)
      return
    }
    const resolvedOk = started
    if (resolvedOk.length === 0) { setCreateError('Add at least one item — choose from inventory or enter a new item name.'); return }
    // Adding to inventory needs a SKU. This used to be skipped in silence.
    const missingSku = resolvedOk.filter(r => r.it.mode === 'new' && r.it.addToInventory && !r.partNumber)
    if (missingSku.length) {
      setCreateError(`Enter a Part # / SKU for ${missingSku.map(r => `"${r.name}"`).join(', ')}, or untick "Also add this item to the Inventory board".`)
      return
    }

    const vendorName = form.vendorName.trim()
    if (form.vendorMode === 'new' && !vendorName) { setCreateError('Enter the new vendor / supplier name, or switch to "Existing vendor".'); return }

    setCreateError('')
    setSaving(true)

    // 1) New vendor → add to vendor board
    let vendorId: string | null = form.vendorId || null
    if (form.vendorMode === 'new' && vendorName) {
      const { data, error } = await sb.from('vendors')
        .insert({ company_name: vendorName, is_active: true, notes: 'Added from Purchasing Requests' })
        .select('id, company_name').single()
      if (error) { setCreateError('Vendor: ' + supabaseError(error)); setSaving(false); return }
      vendorId = data?.id || null
    }

    // 2) New items → add each to the Inventory board, and keep the id so the PO line
    //    points at the real product rather than matching on text later.
    const newProductIds: Record<string, string> = {}
    for (const r of resolvedOk) {
      if (r.it.mode === 'new' && r.it.addToInventory && r.partNumber) {
        const { data, error } = await sb.from('products').insert({
          sku: r.partNumber, product_name: r.name, vendor_id: vendorId, is_active: true, category: 'Uncategorized',
        }).select('id').single()
        if (error && error.code === '23505') {
          // That SKU is already in inventory — link to it rather than making a second one.
          const { data: ex } = await sb.from('products').select('id').ilike('sku', r.partNumber).maybeSingle()
          if (ex?.id) newProductIds[r.it.key] = ex.id
        } else if (error) {
          setCreateError('Inventory item: ' + supabaseError(error)); setSaving(false); return
        } else if (data?.id) {
          newProductIds[r.it.key] = data.id
        }
      }
    }

    // Require a PO date; default to the entry date when none was provided.
    const poDate = form.po_date || new Date().toISOString().slice(0, 10)
    // 3) The purchasing request (header) row — one per request
    const group = GROUPS.find(g => g.key === form.group_key) || GROUPS[1]
    const posBase = Math.max(0, ...rows.filter(r => r.group_key === group.key).map(r => Number(r.position) || 0)) + 1
    const reqId = newKey()
    const first = resolvedOk[0]
    const headerName = requestName(resolvedOk.map(r => r.name))
    const { error: reqErr } = await sb.from('purchasing_requests').insert({
      custom_name: form.custom_name.trim() || null,
      id: reqId,
      name: headerName,
      group_key: group.key,
      group_title: group.title,
      position: posBase,
      location: form.location || null,
      status: form.status || null,
      person_requesting: form.person_requesting.trim() || null,
      po_required: form.po_required || null,
      po_number: form.po_number.trim() || null,
      customer_project: form.customer_project.trim() || null,
      order_ref: form.order_ref.trim() || null,
      supplier: vendorName || null,
      vendor_id: vendorId,
      supplier_pn: resolvedOk.length === 1 ? (first.partNumber || null) : null,
      po_date: poDate,
      estimated_dock_date: form.estimated_dock_date || null,
      qty_ordered: resolvedOk.length === 1 ? (first.qty || null) : null,
    })
    if (reqErr) { setCreateError(supabaseError(reqErr)); setSaving(false); return }

    // 4) One line item per resolved item
    const lineRows = resolvedOk.map((r, i) => ({
      id: newKey(),
      parent_id: reqId,
      name: r.name,
      part_number: r.partNumber || null,
      description: r.description || r.name || null,
      qty_ordered: r.qty || null,
      date_ordered: poDate,
      position: i,
      product_id: r.it.productId || newProductIds[r.it.key] || null,
      sales_order_ref: r.it.salesOrderRef.trim() || null,
    }))
    const { error: itemsErr } = await sb.from('purchasing_request_items').insert(lineRows)
    if (itemsErr) { setCreateError('Items: ' + supabaseError(itemsErr)); setSaving(false); return }

    setSaving(false)
    setShowCreate(false)
    setCollapsed(c => ({ ...c, [group.key]: false }))
    load()
  }

  const total = rows.length
  const detailItems = detail ? itemsOf(detail.id) : []
  const detailFiles = detail ? filesOf(detail) : []

  return (
    <div className="min-h-screen mon-page p-4 sm:p-6 lg:p-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-5">
        <div>
          <span className="mon-tag t-blue">🧾 Purchasing</span>
          <h1 className="text-2xl font-bold text-[#1A1D2E] mt-1.5">Purchasing Requests</h1>
          <p className="text-gray-500 text-sm mt-0.5">{loading ? 'Loading…' : `${total} requests`}</p>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search item, part #, sales order #, PO#, supplier…" className="bg-white border border-[#E4E6EE] rounded-lg px-3 py-2 text-sm flex-1 sm:w-72 focus:outline-none focus:ring-2 focus:ring-[#3B6FE0]/40" />
          <button onClick={openCreate} className="flex items-center gap-1.5 whitespace-nowrap bg-[#3B6FE0] hover:bg-[#2f5bc0] text-white text-sm font-semibold px-4 py-2 rounded-lg transition-colors shadow-sm">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
            New Request
          </button>
        </div>
      </div>

      <div className="mb-4 rounded-lg bg-[#10B981]/10 border border-[#10B981]/25 text-[12px] text-[#0f7a5a] px-3 py-2">🔗 Ultron — status is editable inline and on each record; notes &amp; comments sync two-way with the Sales / Walmart boards.</div>
      <div className="mb-4 inline-flex rounded-lg border border-[#E4E6EE] overflow-hidden text-sm bg-white">
        <button onClick={() => setView('board')} className={`px-4 py-2 ${view === 'board' ? 'bg-[#3B6FE0] text-white font-semibold' : 'text-gray-600'}`}>Requests board</button>
        <button onClick={() => setView('bom')} className={`px-4 py-2 ${view === 'bom' ? 'bg-[#3B6FE0] text-white font-semibold' : 'text-gray-600'}`}>BOM Check</button>
      </div>
      {view === 'bom' && (
        loading
          ? <p className="text-sm text-gray-400 py-8 text-center">Loading…</p>
          : <BomCheck rows={rows} items={items} soLabel={soLabel} onOpenRequest={(r) => setDetail(r)} />
      )}
      {view === 'board' && q.trim() && groupRows(AUTO_GROUP.key).length > 0 && (
        <p className="mb-3 text-[12px] text-gray-500">The gray group at the bottom holds requests the ERP raised on its own from sales order shortages. They sit outside the board groups, so they only show while you search.</p>
      )}
      {view === 'board' && <div className="space-y-4">
        {[...GROUPS, ...(q.trim() && groupRows(AUTO_GROUP.key).length ? [AUTO_GROUP] : [])].map(group => {
          const gr = groupRows(group.key)
          const isCol = collapsed[group.key]
          return (
            <div key={group.key} className="bg-white rounded-xl shadow-sm border border-[#ECEEF3]">
              <div className="flex items-center gap-2.5 px-4 py-3 cursor-pointer select-none sticky top-0 z-30 bg-white rounded-t-xl border-b border-[#EEF0F4]" style={{ borderLeft: '5px solid ' + group.color }} onClick={() => setCollapsed(c => ({ ...c, [group.key]: !c[group.key] }))}>
                <span className="text-[10px]" style={{ color: group.color, display: 'inline-block', transform: isCol ? 'none' : 'rotate(90deg)' }}>&#9654;</span>
                <span className="font-bold text-sm" style={{ color: group.color }}>{group.title}</span>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full" style={{ background: group.color + '26', color: group.color }}>{gr.length}</span>
              </div>
              {!isCol && (
                  <table className="w-full text-sm">
                    <thead className="sticky top-[47px] z-20">
                      <tr className="text-[11px] uppercase text-gray-400 border-b border-[#EEF0F4] bg-[#FBFCFE]">
                        <th className="text-left px-4 py-2 font-semibold">Item</th>
                        <th className="text-left px-3 py-2 font-semibold w-[140px]">Location</th>
                        <th className="text-left px-3 py-2 font-semibold w-[200px]">Status</th>
                        <th className="text-left px-3 py-2 font-semibold w-[130px]">Requested By</th>
                        <th className="text-left px-3 py-2 font-semibold w-[120px]">Sales Order #</th>
                        <th className="text-left px-3 py-2 font-semibold w-[110px]">PO #</th>
                        <th className="text-left px-3 py-2 font-semibold w-[140px]">Supplier</th>
                        <th className="text-left px-3 py-2 font-semibold w-[100px]">PO Date</th>
                        <th className="text-left px-3 py-2 font-semibold w-[110px]">Est. Dock Date</th>
                        <th className="text-left px-3 py-2 font-semibold w-[110px]">Receiving Date</th>
                        <th className="text-left px-3 py-2 font-semibold w-[70px]">Details</th>
                        <th className="text-left px-3 py-2 font-semibold w-[70px]">Files</th>
                        <th className="text-left px-3 py-2 font-semibold w-[80px]">Comments</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gr.map((r, i) => {
                        const its = itemsOf(r.id)
                        const nFiles = filesOf(r).length
                        const nc = commentCounts[r.id] || 0
                        return (
                          <tr key={r.id} id={`item-${r.id}`} className={`cursor-pointer hover:bg-[#F2F6FF] ${i % 2 ? 'bg-[#F8FAFC]' : 'bg-white'}`} onClick={() => setDetail(r)}>
                            <td className="px-4 py-2.5 font-semibold text-[#1A1D2E]">{r.custom_name || r.name}</td>
                            <td className="px-3 py-2.5">{r.location ? <span className="text-white text-[10px] font-semibold rounded-full px-2 py-0.5 inline-block whitespace-nowrap" style={{ background: LOC_COLORS[r.location] || '#c4c4c4' }}>{r.location}</span> : <span className="text-gray-300">—</span>}</td>
                            <td className="px-3 py-2.5" onClick={e => e.stopPropagation()}>
                              <select value={r.status || ''} onChange={e => updateStatus(r.id, e.target.value)} className="text-white text-[11px] font-semibold rounded-full px-2.5 py-1 border-0 cursor-pointer appearance-none focus:outline-none focus:ring-2 focus:ring-black/10 max-w-[180px]" style={{ background: statusColor(r.status) }}>
                                <option value="" style={{ color: '#111' }}>— Set status —</option>
                                {STATUS_OPTIONS.map(o => <option key={o} value={o} style={{ background: '#fff', color: '#111' }}>{o}</option>)}
                              </select>
                            </td>
                            <td className="px-3 py-2.5 text-gray-600">{r.person_requesting || '—'}</td>
                            <td className="px-3 py-2.5" onClick={e => e.stopPropagation()}>
                              {(() => {
                                const refs = soRefsOf(r)
                                if (!refs.length) return <span className="text-gray-300">—</span>
                                return <div className="flex flex-wrap gap-1">{refs.slice(0, 3).map(n => (
                                  <a key={n} href={soHref(n)} title={`Open sales order ${n}`} className="font-mono text-[11px] font-semibold text-[#3B6FE0] hover:underline whitespace-nowrap">{n}</a>
                                ))}{refs.length > 3 && <span className="text-[10px] text-gray-400">+{refs.length - 3}</span>}</div>
                              })()}
                            </td>
                            <td className="px-3 py-2.5 text-gray-600">{r.po_number || '—'}</td>
                            <td className="px-3 py-2.5 text-gray-600">{r.supplier || '—'}</td>
                            <td className="px-3 py-2.5 text-gray-600">{fmtDate(r.po_date) || '—'}</td>
                            <td className="px-3 py-2.5">
                              {r.estimated_dock_date
                                ? (dockOverdue(r.estimated_dock_date, r.date_received)
                                    ? <span title="Past the expected dock date with nothing received yet" className="text-[11px] font-semibold rounded-full px-2 py-0.5 bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">{fmtDate(r.estimated_dock_date)}</span>
                                    : <span className="text-gray-600">{fmtDate(r.estimated_dock_date)}</span>)
                                : <span className="text-gray-300">—</span>}
                            </td>
                            <td className="px-3 py-2.5 text-gray-600">{fmtDate(r.date_received) || '—'}</td>
                            <td className="px-3 py-2.5 text-gray-600">{its.length ? `${its.length} item${its.length > 1 ? 's' : ''}` : '—'}</td>
                            <td className="px-3 py-2.5">{nFiles ? <span className="text-[#3B6FE0] text-xs font-semibold">📎 {nFiles}</span> : <span className="text-gray-300">—</span>}</td>
                            <td className="px-3 py-2.5">{nc ? <span className="text-emerald-600 text-xs font-semibold">💬 {nc}</span> : <span className="text-gray-300">—</span>}</td>
                          </tr>
                        )
                      })}
                      {gr.length === 0 && <tr><td colSpan={13} className="px-4 py-6 text-center text-gray-400 text-sm">No requests</td></tr>}
                    </tbody>
                  </table>
              )}
            </div>
          )
        })}
      </div>}

      {/* ── Create modal ─────────────────────────────────────── */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4" style={{ background: 'rgba(26,32,53,0.5)' }} >
          <div className="relative w-full max-w-[640px] my-6 bg-white rounded-2xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between px-6 py-4 text-white" style={{ background: '#3B6FE0' }}>
              <div>
                <p className="text-white/70 text-xs uppercase tracking-wide">New</p>
                <h2 className="text-xl font-bold leading-tight">New Purchase Request</h2>
              </div>
              <button onClick={() => !saving && setShowCreate(false)} className="text-white/80 hover:text-white text-2xl leading-none">&times;</button>
            </div>

            <div className="px-6 py-4 max-h-[75vh] overflow-y-auto space-y-5">
              {/* A name the team chooses. Left blank, the board falls back to the generated
                  "<first item> + N more items" summary, which is what it always showed. */}
              <TextField
                label="Request name"
                value={form.custom_name}
                onChange={v => setForm(f => ({ ...f, custom_name: v }))}
                placeholder="e.g. Marriott cold cup packaging — leave blank to name it after the items" />

              {/* Items */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Items <span className="text-gray-300 normal-case font-normal">({form.items.length})</span></p>
                  <button type="button" onClick={addItem} className="text-xs font-semibold text-[#3B6FE0] hover:text-[#2f5bc0]">+ Add item</button>
                </div>
                <div className="space-y-3">
                  {form.items.map((it, idx) => (
                    <div key={it.key} className="rounded-xl border border-[#E4E6EE] p-3 bg-[#FAFBFC]">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[11px] font-semibold text-gray-400">Item {idx + 1}</span>
                        <div className="flex items-center gap-2">
                          <ModeToggle value={it.mode} onChange={(m) => updateItem(it.key, { mode: m, productId: '', itemName: '', partNumber: '' })} a="search" aLabel="From inventory" b="new" bLabel="New item" />
                          {form.items.length > 1 && <button type="button" onClick={() => removeItem(it.key)} title="Remove item" className="text-gray-400 hover:text-red-500 text-xl leading-none px-1">&times;</button>}
                        </div>
                      </div>
                      {it.mode === 'search' ? (
                        <>
                          <ProductPicker products={products} selectedId={it.productId} onPick={(p) => pickProduct(it.key, p)} onClear={() => updateItem(it.key, { productId: '', itemName: '', partNumber: '', description: '' })} />
                          {it.productId && (
                            <div className="mt-3">
                              <TextField label="Description" value={it.description} onChange={v => updateItem(it.key, { description: v })} placeholder="Pulled from inventory — edit if this order needs something different" />
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <TextField label="Item name" required value={it.itemName} onChange={v => updateItem(it.key, { itemName: v })} placeholder="e.g. 18x12x12 Kraft Box" />
                          <TextField label="Part # / SKU" value={it.partNumber} onChange={v => updateItem(it.key, { partNumber: v })} placeholder="e.g. 99181212" />
                          <div className="sm:col-span-2">
                            <TextField label="Description" value={it.description} onChange={v => updateItem(it.key, { description: v })} placeholder="Optional" />
                          </div>
                          <label className="sm:col-span-2 flex items-center gap-2 text-sm text-gray-600 cursor-pointer select-none">
                            <input type="checkbox" checked={it.addToInventory} onChange={e => updateItem(it.key, { addToInventory: e.target.checked })} className="w-4 h-4 accent-[#3B6FE0]" />
                            Also add this item to the Inventory board {it.addToInventory && !it.partNumber.trim() && <span className="text-amber-500 text-xs">(needs a Part # / SKU)</span>}
                          </label>
                        </div>
                      )}
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <TextField label="Qty Ordered" value={it.qty} onChange={v => updateItem(it.key, { qty: v })} />
                        <TextField label="Sales Order # (this line)" value={it.salesOrderRef} onChange={v => updateItem(it.key, { salesOrderRef: v })} placeholder={form.order_ref.trim() || 'Same as the request'} hint="Fill in only when this line is for a different order than the request." />
                      </div>
                    </div>
                  ))}
                </div>
                <button type="button" onClick={addItem} className="mt-3 w-full text-sm font-semibold text-[#3B6FE0] border border-dashed border-[#3B6FE0]/40 rounded-lg py-2 hover:bg-[#3B6FE0]/5 transition-colors">+ Add another item</button>
              </div>

              {/* Vendor */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Vendor / Supplier</p>
                  <ModeToggle value={form.vendorMode} onChange={(m) => setForm(f => ({ ...f, vendorMode: m, vendorId: '', vendorName: '' }))} a="search" aLabel="Existing" b="new" bLabel="New vendor" />
                </div>
                {form.vendorMode === 'search' ? (
                  <VendorPicker vendors={vendors} selectedId={form.vendorId} onPick={(v) => setForm(f => ({ ...f, vendorId: v.id, vendorName: v.company_name }))} onClear={() => setForm(f => ({ ...f, vendorId: '', vendorName: '' }))} />
                ) : (
                  <TextField label="New vendor / supplier name" required value={form.vendorName} onChange={v => setForm(f => ({ ...f, vendorName: v }))} placeholder="e.g. Acme Packaging Co." hint="This will be added to the Vendor board." />
                )}
              </div>

              {/* Details */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">Request Details</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <SelectField label="Group" value={form.group_key} onChange={v => setForm(f => ({ ...f, group_key: v }))} options={GROUPS.map(g => ({ value: g.key, label: g.title }))} />
                  <SelectField label="Location" value={form.location} onChange={v => setForm(f => ({ ...f, location: v }))} options={LOCATION_OPTIONS.map(o => ({ value: o, label: o }))} />
                  <SelectField label="Status" value={form.status} onChange={v => setForm(f => ({ ...f, status: v }))} options={STATUS_OPTIONS.map(o => ({ value: o, label: o }))} />
                  <TextField label="Requested By" value={form.person_requesting} onChange={v => setForm(f => ({ ...f, person_requesting: v }))} />
                  <SelectField label="PO Required?" value={form.po_required} onChange={v => setForm(f => ({ ...f, po_required: v }))} options={PO_REQUIRED_OPTIONS.map(o => ({ value: o, label: o }))} />
                  <TextField label="PO Number" value={form.po_number} onChange={v => setForm(f => ({ ...f, po_number: v }))} />
                  <TextField label="Customer / Project" value={form.customer_project} onChange={v => setForm(f => ({ ...f, customer_project: v }))} />
                  <TextField label="Order # (Sales Order)" value={form.order_ref} onChange={v => setForm(f => ({ ...f, order_ref: v }))} />
                  <TextField label="PO Date" type="date" value={form.po_date} onChange={v => setForm(f => ({ ...f, po_date: v }))} />
                  <TextField label="Est. Dock Date" type="date" value={form.estimated_dock_date} onChange={v => setForm(f => ({ ...f, estimated_dock_date: v }))} />
                </div>
                <p className="text-[11px] text-gray-400 mt-1.5">Est. Dock Date is when the goods are expected to arrive — production schedules off it. Receiving Date is filled in later, when they actually land.</p>
              </div>

              {createError && (
                <div className="flex items-start gap-2 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2.5">
                  <svg className="w-4 h-4 text-red-500 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                  <p className="text-red-600 text-xs">{createError}</p>
                </div>
              )}
            </div>

            <div className="shrink-0 px-6 py-4 border-t border-[#EEF0F4] flex items-center justify-end gap-3">
              <button onClick={() => !saving && setShowCreate(false)} className="text-sm px-4 py-2.5 rounded-lg border border-[#E4E6EE] text-gray-500 hover:text-gray-700 hover:border-gray-400 transition-colors">Cancel</button>
              <button onClick={createRequest} disabled={saving} className="flex items-center justify-center gap-2 bg-[#3B6FE0] hover:bg-[#2f5bc0] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold px-5 py-2.5 rounded-lg transition-colors">
                {saving ? (<><svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>Creating…</>) : 'Create Request'}
              </button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4" style={{ background: 'rgba(26,32,53,0.5)' }} >
          <div className="relative w-full max-w-[860px] my-6 bg-white rounded-2xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between px-6 py-4 text-white" style={{ background: (GROUPS.find(g => g.key === detail.group_key)?.color) || '#5559df' }}>
              <div className="min-w-0">
                <p className="text-white/70 text-xs uppercase tracking-wide">{detail.group_title}</p>
                <h2 className="text-xl font-bold leading-tight">{detail.custom_name || detail.name}</h2>
                <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                  <select value={detail.status || ''} onChange={e => updateStatus(detail.id, e.target.value)} className="inline-block text-[11px] font-semibold rounded-full px-2.5 py-0.5 border-0 cursor-pointer appearance-none focus:outline-none text-white" style={{ background: statusColor(detail.status) }}>
                    <option value="" style={{ color: '#111' }}>— Set status —</option>
                    {STATUS_OPTIONS.map(o => <option key={o} value={o} style={{ background: '#fff', color: '#111' }}>{o}</option>)}
                  </select>
                  {detail.location && <span className="inline-block text-[11px] font-semibold rounded-full px-2.5 py-0.5 bg-white/20">{detail.location}</span>}
                </div>
              </div>
              <button onClick={() => setDetail(null)} className="text-white/80 hover:text-white text-2xl leading-none">&times;</button>
            </div>

            <div className="px-6 py-4 max-h-[75vh] overflow-y-auto space-y-5">
              {/* Renaming here sticks. The auto summary keeps updating underneath as lines
                  change, and reappears if this is cleared. */}
              <div>
                <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">Request name</p>
                <input
                  value={editForm.custom_name ?? ''}
                  onChange={e => setEditForm((ff: any) => ({ ...ff, custom_name: e.target.value }))}
                  placeholder={detail.name || 'Name this request'}
                  className="w-full text-sm border border-[#E4E6EE] rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:border-[#3B6FE0]" />
                <p className="text-[11px] text-gray-400 mt-1">
                  {editForm.custom_name?.trim()
                    ? 'Shown on the board instead of the item list.'
                    : `Blank uses the item list: "${detail.name || '—'}"`}
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                <div>
                  <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">Location</p>
                  <select value={editForm.location ?? ''} onChange={e => setEditForm((ff: any) => ({ ...ff, location: e.target.value }))} className="w-full text-sm border border-[#E4E6EE] rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:border-[#3B6FE0]">
                    <option value="">—</option>
                    {LOCATION_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">Group</p>
                  <select value={editForm.group_key ?? ''} onChange={e => moveGroup(detail.id, e.target.value)} className="w-full text-sm border border-[#E4E6EE] rounded-lg px-2.5 py-1.5 bg-white cursor-pointer focus:outline-none focus:border-[#3B6FE0]">
                    {!GROUPS.some(g => g.key === editForm.group_key) && <option value="">Not on a board group yet (raised automatically)</option>}
                    {GROUPS.map(g => <option key={g.key} value={g.key}>{g.title}</option>)}
                  </select>
                </div>
                {([['person_requesting','Requested By','text'],['po_required','PO Required?','text'],['po_number','PO Number','text'],['customer_project','Customer / Project','text'],['order_ref','Order # (Sales Order)','text'],['supplier','Supplier','text'],['supplier_pn','Supplier P/N','text'],['po_date','PO Date','date'],['estimated_dock_date','Est. Dock Date','date'],['qty_ordered','Qty Ordered','text'],['date_received','Date Received','date'],['qty_received','Qty Received','text'],['balance','Balance','text'],['pkgs_received',"# of Pkgs Rec'd",'text'],['condition_received',"Condition Rec'd",'text'],['received_by','Received By','text'],['batch_lot','Batch / Lot No.','text']] as const).map(([k,label,type]) => (
                  <div key={k}>
                    <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">{label}</p>
    {k === 'balance'
                      ? <input readOnly title="Auto: Ordered − Received" value={numOf(editForm.qty_ordered) ? String(Math.max(0, numOf(editForm.qty_ordered) - numOf(editForm.qty_received))) : (editForm[k] ?? '')} className="w-full text-sm border border-[#E4E6EE] rounded-lg px-2.5 py-1.5 bg-gray-50 text-gray-700" />
                      : k === 'supplier'
                      ? <div>
                          <input list="po-vendor-list" value={editForm.supplier ?? ''}
                            onChange={e => {
                              const v = e.target.value
                              const match = vendors.find(x => String(x.company_name).toLowerCase() === v.trim().toLowerCase())
                              setEditForm((ff: any) => ({ ...ff, supplier: v, vendor_id: match?.id ?? null }))
                            }}
                            placeholder="Start typing a vendor…"
                            className={`w-full text-sm border rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#3B6FE0] ${editForm.vendor_id ? 'border-emerald-300 bg-emerald-50/40' : 'border-[#E4E6EE]'}`} />
                          <datalist id="po-vendor-list">{vendors.map(v => <option key={v.id} value={v.company_name} />)}</datalist>
                          <p className="text-[10px] mt-0.5">
                            {editForm.vendor_id
                              ? <span className="text-emerald-600">Linked to the vendor record</span>
                              : <>
                                  <span className="text-amber-600">Not a vendor record yet</span>
                                  {String(editForm.supplier ?? '').trim() && <button onClick={createVendorFromDetail} className="ml-1.5 text-[#3B6FE0] hover:underline font-semibold">＋ Add vendor</button>}
                                </>}
                          </p>
                        </div>
                      : k === 'estimated_dock_date'
                      ? <div>
                          <input type="date" value={editForm.estimated_dock_date ?? ''}
                            onChange={e => setEditForm((ff: any) => ({ ...ff, estimated_dock_date: e.target.value }))}
                            className={`w-full text-sm border rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#3B6FE0] ${dockOverdue(editForm.estimated_dock_date ?? null, editForm.date_received ?? null) ? 'border-amber-300 bg-amber-50/50' : 'border-[#E4E6EE]'}`} />
                          <p className="text-[10px] mt-0.5 text-gray-400">
                            {dockOverdue(editForm.estimated_dock_date ?? null, editForm.date_received ?? null)
                              ? <span className="text-amber-600 font-semibold">Past due — nothing received yet</span>
                              : 'When it is expected on the dock. Production schedules off this.'}
                          </p>
                        </div>
                      : <input type={type} value={editForm[k] ?? ''} onChange={e => setEditForm((ff: any) => ({ ...ff, [k]: e.target.value }))} className="w-full text-sm border border-[#E4E6EE] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#3B6FE0]" />}
                  </div>
                ))}
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Order Details</p>
                  <button onClick={addDetailLine} className="text-xs font-semibold text-[#3B6FE0] hover:text-[#2f5bc0]">+ Add line</button>
                </div>
                <datalist id="po-product-list">{products.map(p => <option key={p.id} value={p.sku}>{p.product_name}</option>)}</datalist>
                {(() => {
                  const shorts = editItems.filter((it: any) => numOf(it.total_received) > 0 && numOf(it.total_received) < numOf(it.qty_ordered))
                  if (!shorts.length) return null
                  return (
                    <div className="mb-2 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
                      <span>⚠</span>
                      <div><b>Short receipt — order still open:</b> {shorts.map((it: any) => `${it.part_number || 'item'} received ${numOf(it.total_received)} of ${numOf(it.qty_ordered)} (balance ${numOf(it.qty_ordered) - numOf(it.total_received)})`).join('; ')}.</div>
                    </div>
                  )
                })()}
                <div className="space-y-2.5">
                  {editItems.length === 0 && <p className="px-1 py-2 text-sm text-gray-400">No line items yet. Click &ldquo;+ Add line&rdquo;.</p>}
                  {editItems.map((it, idx) => {
                    const inp = 'w-full text-sm border border-[#E4E6EE] rounded px-2 py-1.5 focus:outline-none focus:border-[#3B6FE0]'
                    const inpBig = 'w-full text-base border border-[#E4E6EE] rounded px-3 py-2 focus:outline-none focus:border-[#3B6FE0]'
                    const lbl = 'block text-[10px] uppercase tracking-wide text-gray-400 mb-1'
                    return (
                      <div key={it.id || 'new' + idx} className="rounded-lg border border-[#EEF0F4] bg-[#FBFCFE] p-3">
                        <div className="flex items-start gap-3">
                          <span className="mt-7 text-[11px] font-semibold text-gray-400 w-4 shrink-0 text-right">{idx + 1}</span>
                          <div className="flex-1 min-w-0 space-y-2.5">
                            <div className="grid gap-2.5" style={{ gridTemplateColumns: '220px minmax(0, 1fr)' }}>
                              <div>
                                <label className={lbl}>P/N &middot; SKU</label>
                                <input list="po-product-list" value={it.part_number ?? ''}
                                  onChange={e => {
                                    const v = e.target.value
                                    const hit = products.find(p => String(p.sku ?? '').toLowerCase() === v.trim().toLowerCase())
                                    if (hit) pickDetailProduct(idx, hit)
                                    else setEditItems(arr => arr.map((x, i) => i === idx ? { ...x, part_number: v, product_id: null } : x))
                                  }}
                                  placeholder="SKU / part #" className={inpBig + ' font-mono font-semibold text-emerald-700'} />
                                <p className="text-[10px] mt-0.5">
                                  {it.product_id
                                    ? <span className="text-emerald-600">Linked to inventory</span>
                                    : String(it.part_number ?? '').trim()
                                      ? <><span className="text-amber-600">Not in inventory</span><button onClick={() => createProductFromLine(idx)} className="ml-1.5 text-[#3B6FE0] hover:underline font-semibold">＋ Add item</button></>
                                      : <span className="text-gray-300">Type or pick a SKU</span>}
                                </p>
                              </div>
                              <div>
                                <label className={lbl}>Description</label>
                                <input value={it.description ?? ''} onChange={e => updateDetailItem(idx, 'description', e.target.value)} placeholder="Product description" className={inpBig} />
                              </div>
                            </div>
                            <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5">
                              <div>
                                <label className={lbl}>Sales Order #</label>
                                <input value={it.sales_order_ref ?? ''} onChange={e => updateDetailItem(idx, 'sales_order_ref', e.target.value)}
                                  placeholder={soLabel(editForm) || 'None'} title="Blank = same order as the request" className={inp + ' font-mono'} />
                              </div>
                              <div>
                                <label className={lbl}>Qty Ordered</label>
                                <input value={it.qty_ordered ?? ''} onChange={e => updateDetailItem(idx, 'qty_ordered', e.target.value)} className={inp + ' text-right'} />
                              </div>
                              <div>
                                <label className={lbl}>Date Ordered</label>
                                <input type="date" value={it.date_ordered ?? ''} onChange={e => updateDetailItem(idx, 'date_ordered', e.target.value)} className={inp} />
                              </div>
                              <div>
                                <label className={lbl + ' text-emerald-600 font-semibold'}>Total Received</label>
                                <input inputMode="decimal" placeholder="Enter qty received" value={it.total_received ?? ''} onChange={e => updateDetailItem(idx, 'total_received', e.target.value)} className={inpBig + ' text-right font-semibold text-emerald-700 border-emerald-400 bg-emerald-50/50 focus:border-emerald-500'} />
                              </div>
                              <div>
                                <label className={lbl}>Date Received</label>
                                <input type="date" value={it.date_received ?? ''} onChange={e => updateDetailItem(idx, 'date_received', e.target.value)} className={inp} />
                              </div>
                              <div>
                                <label className={lbl}>Balance</label>
                                <input readOnly title="Auto: Ordered − Received" value={numOf(it.qty_ordered) ? String(Math.max(0, numOf(it.qty_ordered) - numOf(it.total_received))) : (it.balance ?? '')} className={inp + ' text-right bg-gray-50'} />
                              </div>
                            </div>
                          </div>
                          <button onClick={() => removeDetailItem(idx)} title="Remove line" className="mt-7 text-gray-300 hover:text-red-500 text-xl leading-none shrink-0">&times;</button>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <p className="text-[11px] text-gray-400 mt-1.5">Edit any quantity or field, add or remove lines, then click <b>Save changes</b> below.</p>
              </div>

              {detailFiles.length > 0 && (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">Files ({detailFiles.length})</p>
                  <div className="flex flex-wrap gap-2">
                    {detailFiles.map((f: any, idx: number) => (
                      <button key={idx} onClick={() => openFile(f)} className="flex items-center gap-2 text-xs bg-[#F5F7FB] border border-[#E4E6EE] rounded-lg px-3 py-2 hover:bg-[#EAF0FC] text-left">
                        <span className="text-[#3B6FE0]">📄</span>
                        <span className="min-w-0"><span className="block font-semibold text-gray-700 truncate max-w-[240px]">{f.name}</span><span className="text-[10px] text-gray-400">{f.tag}</span></span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="border-t border-[#EEF0F4] pt-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">Attach PO &amp; Receiving Documents</p>
                <FileUpload supabase={sb} recordType="purchasing_request" recordId={detail.id} currentUserEmail={userEmail} />
              </div>

              <div className="border-t border-[#EEF0F4] pt-4">
                <Comments recordId={detail.id} recordType="purchasing_request" currentUserEmail={userEmail} title="Notes & Comments" />
                <ItemHistory recordId={detail.id} recordType="purchasing_request" />
              </div>
            </div>
            <div className="shrink-0 px-6 py-3 border-t border-[#EEF0F4] flex items-center justify-end gap-3">
              <button onClick={() => printPickTicket(detail)} className="text-sm font-semibold px-4 py-2 rounded-lg border border-[#00854a]/30 text-[#00854a] hover:bg-[#00854a]/5 transition-colors mr-auto">🎫 Print Pick Ticket</button>
              <button onClick={postReceiptsToInventory} disabled={posting} className="text-sm font-semibold px-4 py-2 rounded-lg border border-[#0F7A4E]/40 text-[#0F7A4E] hover:bg-[#0F7A4E]/5 transition-colors disabled:opacity-50">{posting ? 'Posting…' : '📦 Post to Inventory'}</button>

              <button onClick={deleteDetail} disabled={deleting} className="text-sm font-semibold px-4 py-2 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50 transition-colors">{deleting ? 'Deleting\u2026' : '\uD83D\uDDD1 Delete'}</button>
              <button onClick={() => setDetail(null)} className="text-sm px-4 py-2 rounded-lg border border-[#E4E6EE] text-gray-500 hover:text-gray-700 hover:border-gray-400 transition-colors">Close</button>
              <button onClick={saveDetail} disabled={savingDetail} className="text-sm font-semibold px-5 py-2 rounded-lg bg-[#3B6FE0] hover:bg-[#2f5bc0] text-white disabled:opacity-60 transition-colors">{savingDetail ? 'Saving…' : 'Save changes'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Field({ label, value, wide }: { label: string; value: any; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2 sm:col-span-3' : ''}>
      <p className="text-[11px] uppercase tracking-wide text-gray-400">{label}</p>
      <p className="text-gray-800 mt-0.5">{value || <span className="text-gray-300">—</span>}</p>
    </div>
  )
}

const inputBase = 'w-full bg-white border border-[#E4E6EE] text-[#1A1D2E] placeholder-[#9CA3AF] rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#3B6FE0]/40 focus:border-transparent transition'

function TextField({ label, value, onChange, placeholder, type, required, hint }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; required?: boolean; hint?: string }) {
  return (
    <div>
      <label className="block text-xs text-gray-400 mb-1.5">{label}{required && <span className="text-red-400 ml-0.5">*</span>}</label>
      <input type={type || 'text'} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className={inputBase} />
      {hint && <p className="text-[11px] text-gray-400 mt-1">{hint}</p>}
    </div>
  )
}

function SelectField({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <div>
      <label className="block text-xs text-gray-400 mb-1.5">{label}</label>
      <select value={value} onChange={e => onChange(e.target.value)} className={inputBase + ' cursor-pointer'}>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )
}

function ModeToggle({ value, onChange, a, aLabel, b, bLabel }: { value: string; onChange: (m: any) => void; a: string; aLabel: string; b: string; bLabel: string }) {
  return (
    <div className="inline-flex rounded-lg border border-[#E4E6EE] overflow-hidden text-xs">
      <button type="button" onClick={() => onChange(a)} className={`px-3 py-1.5 font-medium transition-colors ${value === a ? 'bg-[#3B6FE0] text-white' : 'bg-white text-gray-500 hover:bg-[#F5F7FB]'}`}>{aLabel}</button>
      <button type="button" onClick={() => onChange(b)} className={`px-3 py-1.5 font-medium transition-colors ${value === b ? 'bg-[#3B6FE0] text-white' : 'bg-white text-gray-500 hover:bg-[#F5F7FB]'}`}>{bLabel}</button>
    </div>
  )
}

function ProductPicker({ products, selectedId, onPick, onClear }: { products: any[]; selectedId: string; onPick: (p: any) => void; onClear: () => void }) {
  const [term, setTerm] = useState('')
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const selected = products.find(p => p.id === selectedId) || null
  useEffect(() => {
    function onDoc(e: MouseEvent) { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDoc); return () => document.removeEventListener('mousedown', onDoc)
  }, [])
  const filtered = useMemo(() => {
    const s = term.trim().toLowerCase()
    const list = !s ? products : products.filter(p => String(p.product_name ?? '').toLowerCase().includes(s) || String(p.sku ?? '').toLowerCase().includes(s))
    return list.slice(0, 30)
  }, [term, products])

  if (selected) {
    return (
      <div className="flex items-center justify-between gap-2 bg-[#F5F7FB] border border-[#E4E6EE] rounded-lg px-3 py-2.5">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#1A1D2E] truncate">{selected.product_name}</p>
          <p className="text-[11px] text-gray-400 font-mono">{selected.sku}</p>
        </div>
        <button type="button" onClick={onClear} className="text-xs text-[#3B6FE0] hover:underline shrink-0">Change</button>
      </div>
    )
  }
  return (
    <div className="relative" ref={boxRef}>
      <input value={term} onChange={e => { setTerm(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} placeholder="Search inventory by name or SKU…" className={inputBase} />
      {open && (
        <div className="absolute z-10 mt-1 w-full bg-white border border-[#E4E6EE] rounded-lg shadow-lg max-h-64 overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="px-3 py-3 text-sm text-gray-400">No matching inventory items.</p>
          ) : filtered.map(p => (
            <button type="button" key={p.id} onClick={() => { onPick(p); setOpen(false); setTerm('') }} className="w-full text-left px-3 py-2 hover:bg-[#F2F6FF] border-b border-[#F4F5F8] last:border-0">
              <p className="text-sm text-[#1A1D2E] truncate">{p.product_name}</p>
              <p className="text-[11px] text-gray-400 font-mono">{p.sku}</p>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function VendorPicker({ vendors, selectedId, onPick, onClear }: { vendors: any[]; selectedId: string; onPick: (v: any) => void; onClear: () => void }) {
  const [term, setTerm] = useState('')
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const selected = vendors.find(v => v.id === selectedId) || null
  useEffect(() => {
    function onDoc(e: MouseEvent) { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDoc); return () => document.removeEventListener('mousedown', onDoc)
  }, [])
  const filtered = useMemo(() => {
    const s = term.trim().toLowerCase()
    const list = !s ? vendors : vendors.filter(v => String(v.company_name ?? '').toLowerCase().includes(s))
    return list.slice(0, 30)
  }, [term, vendors])

  if (selected) {
    return (
      <div className="flex items-center justify-between gap-2 bg-[#F5F7FB] border border-[#E4E6EE] rounded-lg px-3 py-2.5">
        <p className="text-sm font-semibold text-[#1A1D2E] truncate">{selected.company_name}</p>
        <button type="button" onClick={onClear} className="text-xs text-[#3B6FE0] hover:underline shrink-0">Change</button>
      </div>
    )
  }
  return (
    <div className="relative" ref={boxRef}>
      <input value={term} onChange={e => { setTerm(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} placeholder="Search vendors…" className={inputBase} />
      {open && (
        <div className="absolute z-10 mt-1 w-full bg-white border border-[#E4E6EE] rounded-lg shadow-lg max-h-64 overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="px-3 py-3 text-sm text-gray-400">No matching vendors. Switch to “New vendor” to add one.</p>
          ) : filtered.map(v => (
            <button type="button" key={v.id} onClick={() => { onPick(v); setOpen(false); setTerm('') }} className="w-full text-left px-3 py-2 hover:bg-[#F2F6FF] border-b border-[#F4F5F8] last:border-0">
              <p className="text-sm text-[#1A1D2E] truncate">{v.company_name}{v.is_active === false && <span className="text-[10px] text-gray-400 ml-1.5">(archived)</span>}</p>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
