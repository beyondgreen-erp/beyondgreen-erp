/* eslint-disable @typescript-eslint/no-explicit-any */
// Portal product catalog. Source of truth is the public byndgrn.com store (Shopify);
// the ERP keeps a synced copy in portal_catalog so staff can hide items per portal.
import { admin } from '@/lib/portalServer'

export const CATALOG_SOURCE = 'https://byndgrn.com'

export const FAMILIES: { key: string; label: string; types: string[] }[] = [
  { key: 'cutlery', label: 'Cutlery and kits', types: ['cutlery', 'cutlery kits'] },
  { key: 'straws', label: 'Straws and cups', types: ['straws', 'cups'] },
  { key: 'bags', label: 'Bags and liners', types: ['multi-purpose bags', 'trash liners', 'produce bags', 'take-out bags'] },
  { key: 'paper', label: 'Paper bags and paper goods', types: ['paper bags', 'custom printed paper bags', 'paper goods'] },
  { key: 'pet', label: 'Pet waste bags and dispensers', types: ['dog waste bags', 'cat litter bags', 'poop bag dispenser'] },
]

export function familyOf(productType: string | null | undefined): string {
  const t = String(productType || '').toLowerCase().trim()
  return FAMILIES.find(f => f.types.includes(t))?.key || 'other'
}

function plain(html: string): string {
  return String(html || '')
    .replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'").replace(/&ndash;|&mdash;/g, '-')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim()
    .slice(0, 2500)
}

// Pull every published product from the public store and upsert it. Visibility choices made in
// the ERP are kept; products no longer on the site are flagged and drop out of the portal.
export async function syncCatalog(): Promise<{ count: number; removed: number }> {
  const all: any[] = []
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(`${CATALOG_SOURCE}/products.json?limit=250&page=${page}`, { headers: { 'User-Agent': 'beyondGREEN-ERP/1.0', Accept: 'application/json' }, cache: 'no-store' })
    if (!r.ok) throw new Error(`Website catalog returned ${r.status}`)
    const j = await r.json()
    const ps = Array.isArray(j?.products) ? j.products : []
    all.push(...ps)
    if (ps.length < 250) break
  }
  if (!all.length) throw new Error('The website returned no products.')
  const now = new Date().toISOString()
  const rows = all.map((p: any) => ({
    shopify_id: Number(p.id),
    handle: String(p.handle),
    title: String(p.title || '').trim(),
    product_type: p.product_type || null,
    description: plain(p.body_html),
    image_url: p.images?.[0]?.src || null,
    images: (p.images || []).slice(0, 8).map((i: any) => i.src),
    options: (p.options || []).filter((o: any) => !(o.name === 'Title' && (o.values || []).join() === 'Default Title')).map((o: any) => ({ name: o.name, values: o.values || [] })),
    tags: Array.isArray(p.tags) ? p.tags : String(p.tags || '').split(',').map((s: string) => s.trim()).filter(Boolean),
    url: `${CATALOG_SOURCE}/products/${p.handle}`,
    removed_from_site: false,
    synced_at: now,
    updated_at: now,
  }))
  const { error } = await admin.from('portal_catalog').upsert(rows, { onConflict: 'shopify_id' })
  if (error) throw new Error(error.message)
  const ids = rows.map(r => r.shopify_id)
  const { data: gone } = await admin.from('portal_catalog').update({ removed_from_site: true, updated_at: now }).not('shopify_id', 'in', `(${ids.join(',')})`).eq('removed_from_site', false).select('shopify_id')
  return { count: rows.length, removed: (gone || []).length }
}

// Sync at most once every 12 hours when a portal user opens the catalog.
export async function ensureFreshCatalog(): Promise<void> {
  const { data } = await admin.from('portal_catalog').select('synced_at').order('synced_at', { ascending: false }).limit(1).maybeSingle()
  const last = (data as any)?.synced_at ? new Date((data as any).synced_at).getTime() : 0
  if (Date.now() - last < 12 * 3600 * 1000) return
  try { await syncCatalog() } catch { /* keep serving the last copy */ }
}
