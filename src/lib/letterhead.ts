/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * beyondGREEN letterhead for server-made PDFs (pdf-lib), matching beyondGREEN_Letterhead_Template.docx:
 * logo top left, company block top right, green + gray rule under the header, and a centered
 * company line in the footer. Arial in the template; Helvetica is the PDF standard equivalent.
 */
import { PDFDocument, PDFFont, PDFImage, PDFPage, StandardFonts, rgb } from 'pdf-lib'
import { LETTERHEAD_LOGO_JPG, LETTERHEAD_LOGO_RATIO } from '@/lib/letterheadLogo'

export const LH = {
  name: 'BEYONDGREEN BIOTECH, INC.',
  street: '1202 E. Wakeham Avenue',
  city: 'Santa Ana, California 92705',
  cityShort: 'Santa Ana, CA 92705',
  web: 'beyondgreenbiotech.com',
  green: rgb(0x2a / 255, 0xbf / 255, 0x06 / 255),
  ink: rgb(0x1f / 255, 0x29 / 255, 0x37 / 255),
  gray: rgb(0x6b / 255, 0x72 / 255, 0x80 / 255),
  rule: rgb(0.82, 0.84, 0.86),
}

export type LhKit = { reg: PDFFont; bold: PDFFont; logo: PDFImage }

export async function letterheadKit(pdf: PDFDocument): Promise<LhKit> {
  const [reg, bold, logo] = await Promise.all([
    pdf.embedFont(StandardFonts.Helvetica),
    pdf.embedFont(StandardFonts.HelveticaBold),
    pdf.embedJpg(Buffer.from(LETTERHEAD_LOGO_JPG, 'base64')),
  ])
  return { reg, bold, logo }
}


function rightText(page: PDFPage, text: string, xRight: number, y: number, size: number, font: PDFFont, color: any) {
  page.drawText(text, { x: xRight - font.widthOfTextAtSize(text, size), y, size, font, color })
}

/** Full letterhead (header + footer) on a page; returns the y where body text can start. */
export function drawLetterhead(page: PDFPage, k: LhKit, note?: string): number {
  const { width, height } = page.getSize()
  const m = 54, top = height - 36
  const logoH = 50, logoW = logoH * LETTERHEAD_LOGO_RATIO
  page.drawImage(k.logo, { x: m, y: top - logoH, width: logoW, height: logoH })
  rightText(page, LH.name, width - m, top - 10, 9, k.bold, LH.ink)
  rightText(page, LH.street, width - m, top - 23, 7.5, k.reg, LH.gray)
  rightText(page, LH.city, width - m, top - 33, 7.5, k.reg, LH.gray)
  rightText(page, LH.web, width - m, top - 43, 7.5, k.reg, LH.green)
  const ry = top - logoH - 10
  page.drawLine({ start: { x: m, y: ry }, end: { x: width / 2 - 6, y: ry }, thickness: 2, color: LH.green })
  page.drawLine({ start: { x: width / 2 + 6, y: ry }, end: { x: width - m, y: ry }, thickness: 0.6, color: LH.rule })
  drawLetterheadFooter(page, k, note)
  return ry - 28
}

/** Footer only: thin rule and the centered company line. Safe to add on top of existing pages. */
export function drawLetterheadFooter(page: PDFPage, k: LhKit, note?: string) {
  const { width } = page.getSize()
  const m = 54, y = 22
  page.drawLine({ start: { x: m, y: y + 12 }, end: { x: width - m, y: y + 12 }, thickness: 0.5, color: LH.rule })
  const a = LH.name, b = `${LH.street}, ${LH.cityShort}`, c = LH.web
  const sa = 6.5, gap = 14
  const wa = k.bold.widthOfTextAtSize(a, sa), wb = k.reg.widthOfTextAtSize(b, sa), wc = k.reg.widthOfTextAtSize(c, sa)
  let x = (width - (wa + wb + wc + gap * 2)) / 2
  page.drawText(a, { x, y, size: sa, font: k.bold, color: LH.ink }); x += wa + gap
  page.drawText(b, { x, y, size: sa, font: k.reg, color: LH.gray }); x += wb + gap
  page.drawText(c, { x, y, size: sa, font: k.reg, color: LH.green })
  if (note) {
    let t = note
    while (k.reg.widthOfTextAtSize(t, 6) > width - 2 * m && t.length > 20) t = t.slice(0, -2)
    page.drawText(t, { x: (width - k.reg.widthOfTextAtSize(t, 6)) / 2, y: y - 10, size: 6, font: k.reg, color: LH.gray })
  }
}

/** Word-wrap text into lines that fit maxW. Keeps blank lines (paragraph breaks). */
export function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = []
  for (const para of String(text || '').replace(/\r/g, '').split('\n')) {
    if (!para.trim()) { out.push(''); continue }
    let line = ''
    for (const word of para.split(/\s+/)) {
      const t = line ? line + ' ' + word : word
      if (font.widthOfTextAtSize(t, size) <= maxW) line = t
      else { if (line) out.push(line); line = word }
    }
    if (line) out.push(line)
  }
  return out
}

/** Writes paragraphs on letterhead pages, adding pages as needed. Returns the doc. */
export async function letterheadDocument(blocks: { text: string; bold?: boolean; size?: number; color?: any; gapAfter?: number }[], footNote?: string) {
  const pdf = await PDFDocument.create()
  const k = await letterheadKit(pdf)
  const W = 612, H = 792, m = 54, bottom = 60
  let page = pdf.addPage([W, H])
  let y = drawLetterhead(page, k, footNote)
  for (const b of blocks) {
    const size = b.size || 10, font = b.bold ? k.bold : k.reg, lh = size * 1.45
    for (const line of wrap(b.text, font, size, W - 2 * m)) {
      if (y - lh < bottom) {
        page = pdf.addPage([W, H]); y = drawLetterhead(page, k, footNote)
      }
      if (line) page.drawText(line, { x: m, y: y - size, size, font, color: b.color || LH.ink })
      y -= lh
    }
    y -= b.gapAfter ?? 6
  }
  return pdf
}

