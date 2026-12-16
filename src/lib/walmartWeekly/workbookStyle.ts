/* eslint-disable @typescript-eslint/no-explicit-any */
// Styling pass for the Walmart weekly workbook. SheetJS (community) writes values only, so the
// workbook is re-opened with exceljs and styled from its shape: title rows, section headings,
// header rows (all text, followed by data), TOTAL rows, number and date formats, widths,
// freeze panes and print set-up. Values are never changed here.
import ExcelJS from 'exceljs'

const GREEN = 'FF1B5E20'
const GREEN_LIGHT = 'FFE8F5E9'
const GREY = 'FF6B7280'
const LINE = 'FFD9D9D9'
const FONT = 'Calibri'

const isBlank = (v: any) => v === null || v === undefined || v === ''
const isText = (v: any) => typeof v === 'string'
const isNum = (v: any) => typeof v === 'number'
const isDate = (v: any) => v instanceof Date

export async function styleWorkbook(input: Buffer): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(input as any)
  wb.creator = 'beyondGREEN biotech'
  wb.properties.date1904 = false

  for (const ws of wb.worksheets) {
    const rowCount = ws.rowCount
    const colCount = ws.columnCount
    const vals = (r: number) => { const out: any[] = []; for (let c = 1; c <= colCount; c++) out.push(ws.getRow(r).getCell(c).value); return out }
    const nonBlank = (arr: any[]) => arr.filter(v => !isBlank(v))
    const rowHasNumbers = (r: number) => r <= rowCount && vals(r).some(v => isNum(v) || isDate(v))
    const maxLen: number[] = new Array(colCount + 1).fill(0)
    let headerRows: number[] = []

    // default font everywhere
    for (let r = 1; r <= rowCount; r++) {
      const row = ws.getRow(r)
      for (let c = 1; c <= colCount; c++) {
        const cell = row.getCell(c)
        cell.font = { name: FONT, size: 10, color: { argb: 'FF111111' } }
        cell.alignment = { vertical: 'middle', horizontal: isNum(cell.value) || isDate(cell.value) ? 'right' : 'left' }
        const isDateFmt = /y|d\/|m\//i.test(String(cell.numFmt || ''))
        if (isNum(cell.value) && !isDateFmt) {
          const z = String(cell.numFmt || '')
          if (!/%/.test(z)) cell.numFmt = Number.isInteger(cell.value as number) ? '#,##0;(#,##0);-' : '#,##0.0;(#,##0.0);-'
        }
        if (isDate(cell.value)) cell.numFmt = 'm/d/yyyy'
        const text = (isDate(cell.value) || isDateFmt) ? 'mm/dd/yyyy' : isNum(cell.value) ? Math.round(cell.value as number).toLocaleString('en-US') : String(cell.value ?? '')
        if (!isBlank(cell.value)) maxLen[c] = Math.max(maxLen[c], Math.min(text.length, 60))
      }
    }

    for (let r = 1; r <= rowCount; r++) {
      const row = ws.getRow(r)
      const v = vals(r)
      const nb = nonBlank(v)
      const first = v[0]
      if (r === 1) {                                   // sheet title
        row.getCell(1).font = { name: FONT, size: 15, bold: true, color: { argb: GREEN } }
        row.height = 24
        continue
      }
      if (r === 2 && nb.length === 1 && isText(first)) {   // subtitle / note line
        row.getCell(1).font = { name: FONT, size: 9, italic: true, color: { argb: GREY } }
        continue
      }
      if (nb.length === 0) { row.height = 8; continue }
      const allText = nb.every(isText)
      if (nb.length === 1 && isText(first) && first.length < 110 && !/^TOTAL/i.test(first)) {   // section heading
        row.getCell(1).font = { name: FONT, size: 12, bold: true, color: { argb: GREEN } }
        row.height = 22
        row.getCell(1).alignment = { vertical: 'bottom', horizontal: 'left' }
        continue
      }
      if (nb.length === 1 && isText(first)) {          // long note line
        row.getCell(1).font = { name: FONT, size: 9, italic: true, color: { argb: GREY } }
        continue
      }
      if (allText && nb.length >= 3 && rowHasNumbers(r + 1)) {   // header row
        headerRows.push(r)
        row.height = 30
        for (let c = 1; c <= colCount; c++) {
          const cell = row.getCell(c)
          if (isBlank(cell.value)) continue
          cell.font = { name: FONT, size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } }
          cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : 'center', wrapText: true }
          cell.border = { bottom: { style: 'thin', color: { argb: GREEN } } }
        }
        continue
      }
      if (isText(first) && /^(TOTAL|All 7 items|All 7 Walmart items)/i.test(first)) {   // total row
        for (let c = 1; c <= colCount; c++) {
          const cell = row.getCell(c)
          cell.font = { name: FONT, size: 10, bold: true, color: { argb: 'FF111111' } }
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN_LIGHT } }
          cell.border = { top: { style: 'thin', color: { argb: GREEN } }, bottom: { style: 'thin', color: { argb: GREEN } } }
        }
        continue
      }
      // ordinary data row: light rule under it
      for (let c = 1; c <= colCount; c++) row.getCell(c).border = { bottom: { style: 'hair', color: { argb: LINE } } }
    }

    // column widths: keep the builder's widths as a floor, widen for content (headers wrap, so they do not count)
    for (let c = 1; c <= colCount; c++) {
      const col = ws.getColumn(c)
      let w = maxLen[c] + 2
      // do not let the sheet title or note lines in column A drive the width
      if (c === 1) { let m = 0; for (let r = 3; r <= rowCount; r++) { const v = ws.getRow(r).getCell(1).value; if (isText(v) && nonBlank(vals(r)).length > 1) m = Math.max(m, v.length) }; w = Math.max(10, Math.min(m + 2, 34)) }
      col.width = Math.min(Math.max(col.width || 0, Math.max(w, 9)), 44)
    }

    // freeze below the first header row on list sheets, print landscape fit to width
    if (headerRows.length && headerRows[0] <= 6 && rowCount > 12 && ws.name !== 'Dashboard') ws.views = [{ state: 'frozen', ySplit: headerRows[0], xSplit: 0 }]
    ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } }
    ws.headerFooter = { oddFooter: `&L&8beyondGREEN biotech, Walmart Weekly Report&R&8${ws.name}, page &P of &N` }
  }
  const out = await wb.xlsx.writeBuffer()
  return Buffer.from(out as ArrayBuffer)
}
