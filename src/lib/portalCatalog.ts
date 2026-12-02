// Portal product catalog. Source: the beyondGREEN Biotech Catalog 2026 in the ERP Document
// Repository (Sales & Marketing > Catalogs). Items live in portal_catalog_items; staff can
// show or hide each one from the Client Portals > Product catalog tab.
export const CATALOG_SOURCE = 'beyondGREEN Biotech Catalog 2026'

export const CATEGORIES: { key: string; blurb: string }[] = [
  { key: 'Cutlery', blurb: 'Available in a variety of styles, colors and pack configurations for foodservice, distribution and retail.' },
  { key: 'Straws', blurb: 'A range of diameters, lengths and materials for restaurant, beverage and institutional foodservice.' },
  { key: 'Cups and Lids', blurb: 'Hot and cold beverage service in multiple sizes, with compatible lids.' },
  { key: 'Pet Products', blurb: 'Dispenser systems with durable single-pull bags for parks, apartment communities, HOAs and municipalities.' },
  { key: 'Trash Liners', blurb: 'Durable blown film in multiple sizes, gauges and case configurations for commercial and institutional use.' },
  { key: 'Blown-Film Bags', blurb: 'Lightweight blown-film bags for produce, grocery, take-out and foodservice.' },
  { key: 'Twisted-Handle Paper Bags', blurb: 'Stocked kraft twisted-handle bags for retail, grocery and take-out, plain or custom printed.' },
]

export const imageUrl = (image: string | null | undefined) => image ? `/portal/catalog/${image}.jpg` : null
