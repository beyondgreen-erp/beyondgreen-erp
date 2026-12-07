// Straight Bill of Lading + Master BOL + Packing List PDF generation (client-side, jsPDF).
import { jsPDF } from 'jspdf'
import '@/lib/pdfSafeText'   // strips invisible pasted characters from every PDF

export interface BolLine {
  handlingQty?: number
  handlingType?: string   // Pallet
  packageQty?: number
  packageType?: string    // Case
  weight?: number
  commodityDescription: string
  nmfcNumber?: string
  freightClass?: string
  kind?: 'line' | 'sub' | 'note'   // sub = indented mixed-pallet content; note = full-width note
}

export interface BolData {
  isMaster?: boolean
  bolNumber: string
  date: string
  shipFromName: string
  shipFromAddress: string
  shipToName: string
  shipToAddress: string
  carrierName?: string
  scac?: string
  trailerNo?: string
  sealNumber?: string
  proNumber?: string
  freightTerms?: string
  locationCode?: string
  specialInstructions?: string[]   // list of lines
  totalPallets: number
  totalCases: number
  totalWeight: number
  declaredValue?: number
  poNote?: string
}

export async function loadImageDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    const blob = await res.blob()
    return await new Promise((resolve) => {
      const fr = new FileReader()
      fr.onloadend = () => resolve(typeof fr.result === 'string' ? fr.result : null)
      fr.onerror = () => resolve(null)
      fr.readAsDataURL(blob)
    })
  } catch { return null }
}

function line(doc: jsPDF, x1: number, y1: number, x2: number, y2: number) { doc.setDrawColor(0); doc.setLineWidth(0.5); doc.line(x1, y1, x2, y2) }
function rect(doc: jsPDF, x: number, y: number, w: number, h: number) { doc.setDrawColor(0); doc.setLineWidth(0.5); doc.rect(x, y, w, h) }
function bold(doc: jsPDF, s: string, x: number, y: number, size = 7) { doc.setFont('helvetica', 'bold'); doc.setFontSize(size); doc.text(s, x, y) }
function norm(doc: jsPDF, s: string, x: number, y: number, size = 8) { doc.setFont('helvetica', 'normal'); doc.setFontSize(size); doc.text(s, x, y) }

/**
 * Draw a single-line value that must stay inside its cell.
 *
 * The header fields sit at fixed positions with no room to wrap, so a long value
 * — a carrier's full legal name is the one that bites — used to run straight off
 * the right edge of the page and print a BOL nobody could use. Shrink it to fit
 * instead, and only clip once it is too long to read at any size.
 */
function fit(doc: jsPDF, s: string, x: number, y: number, maxW: number, size = 8) {
  const text = String(s ?? '').trim()
  if (!text) return
  doc.setFont('helvetica', 'normal')
  let sz = size
  doc.setFontSize(sz)
  while (sz > 5.5 && doc.getTextWidth(text) > maxW) { sz -= 0.25; doc.setFontSize(sz) }
  if (doc.getTextWidth(text) <= maxW) { doc.text(text, x, y); return }
  let t = text
  while (t.length > 1 && doc.getTextWidth(t + '...') > maxW) t = t.slice(0, -1)
  doc.text(t + '...', x, y)
}

/**
 * Draw a name + address block wrapped to `width`, stopping at `maxY` so it can
 * never spill into the neighbouring cell. Returns the y position after the block.
 */
function addrLines(doc: jsPDF, name: string, address: string, x: number, y: number, width: number, maxY: number) {
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5)
  for (const w of doc.splitTextToSize(name || '', width) as string[]) {
    if (y > maxY) return y
    doc.text(w, x, y); y += 10
  }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
  for (const raw of (address || '').split('\n')) {
    if (!raw.trim()) continue
    for (const w of doc.splitTextToSize(raw, width) as string[]) {
      if (y > maxY) return y
      doc.text(w, x, y); y += 9.5
    }
  }
  return y
}

function renderBol(doc: jsPDF, d: BolData, lines: BolLine[], logo: string | null) {
  const M = 24
  const pageW = doc.internal.pageSize.getWidth()
  const R = pageW - M
  const midX = (M + R) / 2
  let y = M

  // Title
  if (logo) { try { doc.addImage(logo, 'PNG', M, y, 108, 42) } catch { /* */ } }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15)
  doc.text(d.isMaster ? 'Master Bill of Lading' : 'Straight Bill of Lading', midX + 20, y + 16)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
  doc.text('Original – Not Negotiable', midX + 20, y + 28)
  y += 48

  // Header: two columns
  const headTop = y
  const colW = (R - M) / 2
  const lx = M, rx = midX
  const headH = 150
  rect(doc, lx, headTop, colW, headH)
  rect(doc, rx, headTop, colW, headH)

  // Left: Ship From / Ship To
  let ly = headTop + 12
  bold(doc, 'Ship From:', lx + 4, ly, 7.5); ly += 12
  ly = addrLines(doc, d.shipFromName, d.shipFromAddress, lx + 4, ly, colW - 10, headTop + headH / 2 - 2)
  ly = headTop + headH / 2
  line(doc, lx, ly, lx + colW, ly)
  ly += 12
  bold(doc, 'Ship To:', lx + 4, ly, 7.5)
  if (d.locationCode) { doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.text('Location No: ' + d.locationCode, lx + colW - 6, ly, { align: 'right' }) }
  ly += 12
  ly = addrLines(doc, d.shipToName, d.shipToAddress, lx + 4, ly, colW - 10, headTop + headH - 2)

  // Right: date/bol/carrier + special instructions
  let ry = headTop + 12
  const half = colW / 2
  bold(doc, 'Date:', rx + 4, ry, 7.5); fit(doc, d.date, rx + 40, ry, colW - 46); ry += 13
  bold(doc, 'BOL No:', rx + 4, ry, 7.5); fit(doc, d.bolNumber, rx + 48, ry, colW - 54); ry += 13
  bold(doc, 'Carrier:', rx + 4, ry, 7.5); fit(doc, d.carrierName || '', rx + 48, ry, colW - 54); ry += 12
  bold(doc, 'SCAC:', rx + 4, ry, 7.5); fit(doc, d.scac || '', rx + 40, ry, half - 46)
  bold(doc, 'Pro No:', rx + half, ry, 7.5); fit(doc, d.proNumber || '', rx + half + 42, ry, half - 48); ry += 12
  bold(doc, 'Trailer:', rx + 4, ry, 7.5); fit(doc, d.trailerNo || '', rx + 44, ry, half - 50)
  bold(doc, 'Seal:', rx + half, ry, 7.5); fit(doc, d.sealNumber || '', rx + half + 32, ry, half - 38); ry += 8
  const rmid = headTop + headH / 2
  line(doc, rx, rmid, rx + colW, rmid)
  ry = rmid + 12
  bold(doc, 'Special Instructions:', rx + 4, ry, 7.5)
  if (d.isMaster) bold(doc, '[X] Master BOL', rx + colW - 78, ry, 7.5)
  ry += 11
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5)
  ;(d.specialInstructions || []).forEach(l => {
    const wrapped = doc.splitTextToSize(l, colW - 10) as string[]
    wrapped.forEach(w => { if (ry < headTop + headH - 3) { doc.text(w, rx + 4, ry); ry += 9 } })
  })

  y = headTop + headH
  {
    const ftRaw = (d.freightTerms || 'Collect').toLowerCase()
    const ftSel = ftRaw.includes('collect') ? 'collect' : (ftRaw.includes('third') || ftRaw.includes('3yd')) ? 'third' : 'prepaid'
    const cbx = (on: boolean) => on ? '[X]' : '[  ]'
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.text('Freight Charge Terms:', M + 2, y + 10)
    doc.setFont('helvetica', 'normal')
    doc.text(`${cbx(ftSel === 'collect')} Collect      ${cbx(ftSel === 'prepaid')} Prepaid      ${cbx(ftSel === 'third')} Third Party`, M + 118, y + 10)
  }
  y += 16

  // Commodity table
  const cols = [
    { t: 'QTY', w: 30 }, { t: 'TYPE', w: 40 }, { t: 'QTY', w: 34 }, { t: 'TYPE', w: 40 },
    { t: 'WEIGHT', w: 46 }, { t: 'HM', w: 22 }, { t: 'Commodity Description', w: 0 },
    { t: 'NMFC', w: 40 }, { t: 'CLASS', w: 34 },
  ]
  const tableW = R - M
  cols[6].w = tableW - cols.reduce((s, c, i) => i === 6 ? s : s + c.w, 0)
  const xOf: number[] = []; { let cx = M; cols.forEach(c => { xOf.push(cx); cx += c.w }) }
  const descX = xOf[6]

  const headerH = 22
  const pageH = doc.internal.pageSize.getHeight()
  const TOP_Y = 40          // top margin when the table continues on a new page
  const BOTTOM_Y = pageH - 46 // keep a bottom margin so rows never run off the page
  const drawTableHeader = () => {
    rect(doc, M, y, tableW, headerH)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(6.5)
    doc.text('Handling Unit', (xOf[0] + xOf[2]) / 2, y + 8, { align: 'center' })
    doc.text('Package', (xOf[2] + xOf[4]) / 2, y + 8, { align: 'center' })
    doc.text('LTL Only', (xOf[7] + R) / 2, y + 8, { align: 'center' })
    cols.forEach((c, i) => doc.text(c.t, xOf[i] + c.w / 2, y + 18, { align: 'center', maxWidth: c.w - 2 }))
    cols.forEach((c, i) => { if (i > 0) { const inner = (i === 1 || i === 3 || i === 8); line(doc, xOf[i], inner ? y + 11 : y, xOf[i], y + headerH) } })
    y += headerH
  }
  drawTableHeader()

  const LH = 9 // line height inside a commodity cell
  const drawRow = (cells: (string | number)[], opts?: { indent?: boolean; boldRow?: boolean }) => {
    doc.setFont('helvetica', opts?.boldRow ? 'bold' : 'normal'); doc.setFontSize(7.5)
    const indent = opts?.indent ? 14 : 3
    const descAvailW = cols[6].w - (opts?.indent ? 16 : 5)
    const descText = String(cells[6] ?? '')
    // Split on explicit newlines first, then word-wrap each piece to the column.
    const wrapped = descText
      ? descText.split('\n').flatMap(seg => doc.splitTextToSize(seg, descAvailW) as string[])
      : []
    const rowH = Math.max(13, wrapped.length * LH + 5)
    if (y + rowH > BOTTOM_Y) { doc.addPage(); y = TOP_Y; drawTableHeader() }
    rect(doc, M, y, tableW, rowH)
    cols.forEach((c, i) => { if (i > 0) line(doc, xOf[i], y, xOf[i], y + rowH) })
    cells.forEach((val, i) => {
      if (val === '' || val == null) return
      if (i === 6) {
        let ty = y + 9
        wrapped.forEach(w => { doc.text(w, descX + indent, ty); ty += LH })
      } else {
        // vertically centre the single-line cells within the (possibly taller) row
        doc.text(String(val), xOf[i] + cols[i].w / 2, y + rowH / 2 + 2.5, { align: 'center', maxWidth: cols[i].w - 2 })
      }
    })
    y += rowH
  }

  const minRows = 12
  let drawn = 0
  lines.forEach(ln => {
    if (ln.kind === 'note') { drawRow(['', '', '', '', '', '', ln.commodityDescription, '', ''], { boldRow: true }); drawn++; return }
    if (ln.kind === 'sub') { drawRow(['', '', '', '', '', '', ln.commodityDescription, ln.nmfcNumber || '', ln.freightClass || ''], { indent: true }); drawn++; return }
    drawRow([
      ln.handlingQty ?? '', ln.handlingType || 'Pallet', ln.packageQty ?? '', ln.packageType || 'Case',
      ln.weight != null ? Math.round(ln.weight) : '', '', ln.commodityDescription, ln.nmfcNumber || '', ln.freightClass || '',
    ]); drawn++
  })
  for (; drawn < minRows; drawn++) drawRow(['', '', '', '', '', '', '', '', ''])

  // Totals row
  if (y + 13 > BOTTOM_Y) { doc.addPage(); y = TOP_Y; drawTableHeader() }
  const rowH = 13
  doc.setFillColor(245, 245, 245); doc.rect(M, y, tableW, rowH, 'F')
  rect(doc, M, y, tableW, rowH)
  cols.forEach((c, i) => { if (i > 0) line(doc, xOf[i], y, xOf[i], y + rowH) })
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5)
  doc.text(String(d.totalPallets), xOf[0] + cols[0].w / 2, y + 9, { align: 'center' })
  doc.text(String(d.totalCases), xOf[2] + cols[2].w / 2, y + 9, { align: 'center' })
  doc.text(String(Math.round(d.totalWeight)), xOf[4] + cols[4].w / 2, y + 9, { align: 'center' })
  doc.text('TOTALS', descX + 3, y + 9)
  y += rowH + 12

  // Declared value + note + signatures (keep this block together on a page)
  if (y + 175 > pageH) { doc.addPage(); y = TOP_Y }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7)
  doc.text('The agreed or declared value of the property is specifically stated by the shipper to be not exceeding:', M, y, { maxWidth: tableW })
  y += 12
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
  doc.text(`$${(d.declaredValue ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}`, M, y)
  y += 20
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5)
  doc.text('NOTE: Liability Limitation for loss or damage in this shipment may be applicable. See 49 U.S.C. 14706(c)(1)(A) and (B).', M, y, { maxWidth: tableW })
  y += 20
  // Trailer Loaded / Freight Counted — checked by hand at the dock (matches the LTL BOL template)
  bold(doc, 'Trailer Loaded:', M, y, 7); norm(doc, '[  ] By Shipper      [  ] By Driver', M + 68, y, 7)
  y += 13
  bold(doc, 'Freight Counted:', M, y, 7); norm(doc, '[  ] By Shipper      [  ] By Driver/pallets said to contain      [  ] By Driver/Pieces', M + 74, y, 7)
  y += 38
  const sigW = (tableW - 30) / 2
  line(doc, M, y, M + sigW, y); line(doc, R - sigW, y, R, y)
  bold(doc, 'Shipper Signature / Date', M, y + 11, 7)
  bold(doc, 'Carrier Signature / Pickup Date', R - sigW, y + 11, 7)
}

export function buildBOL(d: BolData, lines: BolLine[], logo: string | null): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait' })
  renderBol(doc, d, lines, logo)
  return doc
}
export function buildMasterBOL(d: BolData, lines: BolLine[], logo: string | null): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait' })
  renderBol(doc, { ...d, isMaster: true }, lines, logo)
  return doc
}

export interface PackListCase {
  sku: string; description?: string
  caseCount: number            // total cases of this SKU being shipped (this shipment)
  casesOrdered?: number        // cases of this SKU on the order (legacy/reference)
  unitsInCase?: number         // units (UOM) per case
  units?: number               // total units of this SKU
  weight?: number              // total line weight (lb)
  uom?: string                 // unit of measure the qtys are counted in (e.g. Pack, Each, Case)
  orderedUnits?: number        // quantity ordered, in the UOM
  shippedUnits?: number        // quantity actually shipped, in the UOM (never > ordered)
  boxDims?: string             // shared box dimensions when every case is the same, else undefined
  boxWeight?: number           // shared box weight when every case is the same, else undefined
  boxes?: { units: number; dims: string; weight: number }[]   // per-case boxes (last is often partial)
}
export interface PackListPallet {
  number: number; dims?: string; weight?: number
  lines: { sku: string; description?: string; cases: number; units: number; unitsPerCase?: number }[]
}
// A single physical parcel box holding one or more items (mixed contents), like a pallet but by units.
export interface PackListBox {
  number: number; dims?: string; weight?: number
  lines: { sku: string; description?: string; units: number }[]
}

export function buildPackingList(
  order: { poNumber: string; orderNumber: string; shipToName: string; shipToAddress: string; date: string; shipFromName?: string; shipFromAddress?: string; partialCaption?: string },
  cases: PackListCase[],
  totals: { pallets: number; cases: number; weight: number },
  logo: string | null,
  pallets?: PackListPallet[],
  boxes?: PackListBox[],
): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait' })
  const M = 36
  const pageW = doc.internal.pageSize.getWidth()
  const R = pageW - M
  const bottom = doc.internal.pageSize.getHeight() - M
  let y = M
  const need = (h: number) => { if (y + h > bottom) { doc.addPage(); y = M } }

  if (logo) { try { doc.addImage(logo, 'PNG', M, y, 104, 40) } catch { /* */ } }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(20, 22, 34)
  doc.text('Packing List', R, y + 15, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90, 96, 110)
  doc.text(order.date, R, y + 30, { align: 'right' })
  if (order.partialCaption) { doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(200, 40, 40); doc.text(order.partialCaption, R, y + 44, { align: 'right' }); doc.setTextColor(20, 22, 34) }
  y += 52

  // Order / PO band
  doc.setDrawColor(225); doc.setLineWidth(0.6); doc.line(M, y, R, y); y += 14
  doc.setTextColor(20, 22, 34); doc.setFontSize(10); doc.setFont('helvetica', 'bold')
  doc.text(order.orderNumber || '', M, y)
  if (order.poNumber) { doc.setFont('helvetica', 'normal'); doc.setTextColor(90, 96, 110); doc.text(`PO #${order.poNumber}`, R, y, { align: 'right' }) }
  y += 16

  // Ship From / Ship To — two columns
  const colW = (R - M - 20) / 2
  const boxTop = y
  const addrBlock = (x: number, label: string, name: string, addr: string) => {
    let yy = boxTop
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(120, 126, 140)
    doc.text(label.toUpperCase(), x, yy); yy += 13
    doc.setFontSize(10); doc.setTextColor(20, 22, 34)
    const nmLines = doc.splitTextToSize(name || '—', colW - 6) as string[]
    doc.text(nmLines, x, yy); yy += nmLines.length * 12
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(70, 74, 88)
    ;(addr || '').split('\n').forEach(l => { if (l.trim()) { const aw = doc.splitTextToSize(l.trim(), colW - 6) as string[]; doc.text(aw, x, yy); yy += aw.length * 11 } })
    return yy
  }
  const y1 = addrBlock(M, 'Ship From', order.shipFromName || 'beyondGREEN Biotech, Inc.', order.shipFromAddress || '1202 E. Wakeham Ave.\nSanta Ana, CA 92705 USA')
  const y2 = addrBlock(M + colW + 20, 'Ship To', order.shipToName, order.shipToAddress)
  y = Math.max(y1, y2) + 14

  // Per-SKU summary table.
  // Ordered / Shipped are counted in each line's own UOM (e.g. Packs); "Total Cases"
  // is the derived number of shipping boxes (shipped ÷ units-per-case).
  // When the shipment is packed box-by-box, per-SKU "cases" and per-SKU box sizes are
  // meaningless (a SKU can be split across boxes) — the real packing is the "Box contents"
  // section below. So drop those columns and count physical boxes instead of derived cases.
  const boxMode = !!(boxes && boxes.length)
  const cols = boxMode ? [
    { t: 'SKU', w: 68, a: 'l' as const },
    { t: 'Description', w: 0, a: 'l' as const },
    { t: 'UOM', w: 52, a: 'l' as const },
    { t: 'Ordered', w: 64, a: 'r' as const },
    { t: 'Shipped', w: 64, a: 'r' as const },
  ] : [
    { t: 'SKU', w: 68, a: 'l' as const },
    { t: 'Description', w: 0, a: 'l' as const },
    { t: 'UOM', w: 44, a: 'l' as const },
    { t: 'Ordered', w: 48, a: 'r' as const },
    { t: 'Shipped', w: 48, a: 'r' as const },
    { t: 'Total Cases', w: 56, a: 'r' as const },
    { t: 'Box Size', w: 82, a: 'l' as const },
    { t: 'Box Wt', w: 44, a: 'r' as const },
  ]
  const tableW = R - M
  cols[1].w = tableW - cols.reduce((s, c, i) => i === 1 ? s : s + c.w, 0)
  const xOf: number[] = []; { let cx = M; cols.forEach(c => { xOf.push(cx); cx += c.w }) }
  const cellX = (i: number) => cols[i].a === 'r' ? xOf[i] + cols[i].w - 4 : xOf[i] + 4
  const header = () => {
    doc.setFillColor(238, 242, 246); doc.rect(M, y, tableW, 17, 'F')
    doc.setDrawColor(210); doc.setLineWidth(0.5); doc.rect(M, y, tableW, 17)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(60, 64, 78)
    cols.forEach((c, i) => doc.text(c.t, cellX(i), y + 11.5, c.a === 'r' ? { align: 'right' } : undefined))
    y += 17
  }
  need(40); header()
  doc.setFont('helvetica', 'normal'); doc.setTextColor(30, 32, 44)
  const ordered = [...cases].sort((a, b) => a.sku.localeCompare(b.sku))
  ordered.forEach((c, idx) => {
    const upc = c.unitsInCase || 1
    const shipped = c.shippedUnits ?? (c.caseCount * upc)
    const ord = c.orderedUnits ?? c.units ?? shipped
    const mixed = (c.boxes && c.boxes.length > 1) && !c.boxDims
    const bw = c.boxWeight || 0
    const sameWt = (c.boxes && c.boxes.length && c.boxes.every(b => (b.weight || 0) === (c.boxes![0].weight || 0))) ? (c.boxes[0].weight || 0) : 0
    // Freight shipments have no box sizes — leave the box columns blank (not "mixed").
    const rowHasDims = !(!boxMode && pallets && pallets.length) && (!!(c.boxDims && String(c.boxDims).trim()) || !!(c.boxes && c.boxes.some(b => b.dims && String(b.dims).trim())))
    const cells = boxMode ? [
      c.sku, c.description || '', c.uom || 'Case',
      String(Math.round(ord)), String(Math.round(shipped)),
    ] : [
      c.sku, c.description || '', c.uom || 'Case',
      String(Math.round(ord)), String(Math.round(shipped)), String(c.caseCount),
      !rowHasDims ? '' : (mixed ? 'mixed' : (c.boxDims || '')),
      !rowHasDims ? '' : (mixed ? (sameWt ? String(+sameWt.toFixed(1)) : 'mixed') : (bw ? String(+bw.toFixed(1)) : '')),
    ]
    doc.setFontSize(9)
    // Row height grows with the wrapped description so nothing ever overlaps.
    const descLines = doc.splitTextToSize(String(cells[1] || ''), cols[1].w - 6) as string[]
    const rowH = Math.max(14, descLines.length * 11 + 3)
    if (y + rowH > bottom) { doc.addPage(); y = M; header(); doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(30, 32, 44) }
    if (idx % 2 === 1) { doc.setFillColor(248, 249, 251); doc.rect(M, y, tableW, rowH, 'F') }
    cols.forEach((col, i) => {
      if (i === 1) { doc.text(descLines, xOf[i] + 4, y + 10); return }
      doc.text(String(cells[i]), cellX(i), y + 10, { maxWidth: col.w - 6, align: col.a === 'r' ? 'right' : 'left' })
    })
    y += rowH
  })
  doc.setDrawColor(210); doc.setLineWidth(0.5); doc.line(M, y, R, y)
  y += 15
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(20, 22, 34)
  const totalCases = cases.reduce((a, c) => a + (c.caseCount || 0), 0)
  const boxCount = boxes ? boxes.length : 0
  const totalsParts = [
    totals.pallets > 0 ? `${totals.pallets} pallet${totals.pallets === 1 ? '' : 's'}` : '',
    boxMode ? `${boxCount} box${boxCount === 1 ? '' : 'es'}` : `${totalCases} total case${totalCases === 1 ? '' : 's'}`,
    totals.weight > 0 ? `${Math.round(totals.weight)} lb` : '',
  ].filter(Boolean)
  doc.text(`Totals:   ${totalsParts.join('    ')}`, M, y)
  y += 8

  // Box detail — SKUs with the same box for every case collapse to one "Cases 1–N" line;
  // SKUs whose cases differ are listed case-by-case.
  // Only when actual box sizes were entered (parcel shipments). Freight ships on
  // pallets with no per-box sizes, so this whole section is skipped for freight.
  const hasDims = (c: PackListCase) => !!(c.boxDims && String(c.boxDims).trim()) || !!(c.boxes && c.boxes.some(b => b.dims && String(b.dims).trim()))
  // A freight shipment (pallets, no parcel boxes) shows the pallet detail only.
  const freightOnly = !boxMode && !!(pallets && pallets.length)
  const anyBoxDetail = !freightOnly && ordered.some(c => {
    const n = c.caseCount || (c.boxes ? c.boxes.length : 0)
    const mixed = (c.boxes && c.boxes.length > 1) && !c.boxDims
    return (mixed || n > 1) && hasDims(c)
  })
  if (anyBoxDetail) {
    y += 18; need(30)
    doc.setDrawColor(225); doc.line(M, y, R, y); y += 14
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(20, 22, 34)
    doc.text('Box detail', M, y); y += 4
    ordered.forEach(c => {
      const n = c.caseCount || (c.boxes ? c.boxes.length : 0)
      if (n < 1 || !hasDims(c)) return
      const mixed = (c.boxes && c.boxes.length > 1) && !c.boxDims
      if (!mixed && n <= 1) return   // single-case SKUs are already fully shown in the table above
      need(20)
      y += 12
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(30, 32, 44)
      const bdHead = doc.splitTextToSize(`${c.sku}${c.description ? ' — ' + c.description : ''}`, tableW - 8) as string[]
      need(bdHead.length * 11 + 2)
      doc.text(bdHead, M + 4, y); y += bdHead.length * 11
      doc.setFont('helvetica', 'normal'); doc.setTextColor(60, 64, 78)
      if (mixed && c.boxes) {
        // Collapse runs of identical cases (same units, size and weight) into one
        // "Cases a–b" line instead of printing every case on its own row.
        type Run = { from: number; to: number; units: number; dims: string; weight: number }
        const runs: Run[] = []
        c.boxes.forEach((b, bi) => {
          const last = runs[runs.length - 1]
          const dims = b.dims || ''
          const wt = b.weight || 0
          if (last && last.units === b.units && last.dims === dims && last.weight === wt) last.to = bi + 1
          else runs.push({ from: bi + 1, to: bi + 1, units: b.units, dims, weight: wt })
        })
        runs.forEach(r => {
          need(12)
          const parts = [`${r.units} ${c.uom || 'ea'}`, r.dims || 'no size', r.weight ? `${+r.weight.toFixed(1)} lb` : ''].filter(Boolean)
          const label = r.from === r.to ? `Case ${r.from}:` : `Cases ${r.from}\u2013${r.to}:`
          doc.text(`${label}  ${parts.join('  ·  ')}`, M + 14, y, { maxWidth: tableW - 20 }); y += 11
        })
      } else {
        const dims = c.boxDims || (c.boxes && c.boxes[0]?.dims) || 'no size'
        const wt = c.boxWeight ?? (c.boxes && c.boxes[0]?.weight) ?? 0
        const parts = [dims, wt ? `${+Number(wt).toFixed(1)} lb` : ''].filter(Boolean)
        need(12)
        doc.text(`Cases 1\u2013${n}:  ${parts.join('  ·  ')}`, M + 14, y, { maxWidth: tableW - 20 }); y += 11
      }
    })
    y += 4
  }

  // Per-pallet breakdown
  if (pallets && pallets.length) {
    y += 20; need(30)
    doc.setDrawColor(225); doc.line(M, y, R, y); y += 15
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(20, 22, 34)
    doc.text('Pallet detail', M, y); y += 6
    const PAL_UNITS_W = 74
    const PAL_LH = 11
    const palLabelW = tableW - 12 - PAL_UNITS_W - 6
    pallets.forEach(p => {
      const drawBand = (contd: boolean) => {
        need(34)
        y += 12
        doc.setFillColor(238, 242, 246); doc.rect(M, y - 9, tableW, 16, 'F')
        doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(30, 32, 44)
        const meta = [p.dims, p.weight ? `${Math.round(p.weight)} lb` : ''].filter(Boolean).join('  ·  ')
        doc.text(`Pallet ${p.number}${contd ? ' (cont.)' : ''}`, M + 4, y + 2)
        if (meta && !contd) doc.text(meta, R - 4, y + 2, { align: 'right' })
        y += 15
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(60, 64, 78)
      }
      drawBand(false)
      p.lines.forEach(l => {
        // Split a SKU into full cases + a partial last case so the counts always sum to the
        // real packed quantity (a partial case is one box holding the remainder, not a full one).
        const upc = l.unitsPerCase || 0
        const groups: { cases: number; units: number; partial: boolean }[] = []
        if (upc > 0 && l.units > 0) {
          const full = Math.floor(l.units / upc)
          const rem = l.units - full * upc
          if (full > 0) groups.push({ cases: full, units: full * upc, partial: false })
          if (rem > 0) groups.push({ cases: 1, units: rem, partial: true })
        }
        if (groups.length === 0) groups.push({ cases: l.cases, units: l.units, partial: false })
        groups.forEach(g => {
          const label = `${g.cases} × ${l.sku}${l.description ? ' — ' + l.description : ''}${g.partial ? '  (partial case)' : ''}`
          const wrapped = doc.splitTextToSize(label, palLabelW) as string[]
          const rowH = Math.max(13, wrapped.length * PAL_LH + 2)
          if (y + rowH > bottom) { doc.addPage(); y = M; drawBand(true) }
          doc.text(wrapped, M + 12, y + 8)
          doc.text(`${g.units} unit${g.units === 1 ? '' : 's'}`, R - 4, y + 8, { align: 'right' })
          y += rowH
        })
      })
    })
  }

  // Per-box breakdown (parcel shipments packed box-by-box). Mirrors the pallet detail,
  // but counts units and can hold multiple SKUs in one box.
  if (boxes && boxes.length) {
    y += 20; need(30)
    doc.setDrawColor(225); doc.line(M, y, R, y); y += 15
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(20, 22, 34)
    doc.text('Box contents', M, y); y += 6
    const BOX_UNITS_W = 74
    const BOX_LH = 11
    const boxLabelW = tableW - 12 - BOX_UNITS_W - 6
    boxes.forEach(b => {
      const drawBand = (contd: boolean) => {
        need(34)
        y += 12
        doc.setFillColor(238, 242, 246); doc.rect(M, y - 9, tableW, 16, 'F')
        doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(30, 32, 44)
        const meta = [b.dims, b.weight ? `${Math.round(b.weight)} lb` : ''].filter(Boolean).join('  \u00b7  ')
        doc.text(`Box ${b.number}${contd ? ' (cont.)' : ''}`, M + 4, y + 2)
        if (meta && !contd) doc.text(meta, R - 4, y + 2, { align: 'right' })
        y += 15
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(60, 64, 78)
      }
      drawBand(false)
      b.lines.forEach(l => {
        const label = `${l.sku}${l.description ? ' \u2014 ' + l.description : ''}`
        const wrapped = doc.splitTextToSize(label, boxLabelW) as string[]
        const rowH = Math.max(13, wrapped.length * BOX_LH + 2)
        if (y + rowH > bottom) { doc.addPage(); y = M; drawBand(true) }
        doc.text(wrapped, M + 12, y + 8)
        doc.text(`${l.units} units`, R - 4, y + 8, { align: 'right' })
        y += rowH
      })
    })
  }
  return doc
}
