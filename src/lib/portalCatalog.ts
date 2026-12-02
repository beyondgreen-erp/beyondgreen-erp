// Portal product catalog. Source: the beyondGREEN biotech Catalog 2026 (63 pages, Aug 2026). Items live in portal_catalog_items; staff can
// show or hide each one from the Client Portals > Product catalog tab.
export const CATALOG_SOURCE = 'beyondGREEN biotech Catalog 2026'

export const CATEGORIES: { key: string; blurb: string }[] = [
  { key: 'Cutlery', blurb: 'Compostable forks, knives, spoons and cutlery kits for foodservice, distribution and retail.' },
  { key: 'Straws', blurb: 'Compostable drinking straws in a range of diameters, lengths and colors.' },
  { key: 'Cups and Lids', blurb: 'Hot and cold beverage cups with compatible lids.' },
  { key: 'Trash Liners', blurb: 'Plant-based trash liners and kitchen waste bags for commercial and institutional use.' },
  { key: 'Pet Products', blurb: 'Made in the USA dog waste bags and park dispenser systems.' },
  { key: 'Blown-Film Bags', blurb: 'Produce, multi-purpose and take-out bags.' },
  { key: 'Paper Bags', blurb: 'Kraft and white paper bags: twisted handle, flat handle and SOS, plain or custom printed.' },
  { key: 'Food Paper Products', blurb: 'Oil and grease resistant food paper, liner sheets and parchment, with custom print options.' },
  { key: 'Foil and Film', blurb: 'Aluminum foil containers, foil rolls, pop-up sheets and cling film.' },
  { key: 'Takeout Containers', blurb: 'Boxes, clamshells, bowls and trays with custom printing and private label.' },
  { key: 'Coffee Bags', blurb: 'Coffee bags, block bottom bags and stand-up pouches, fully customizable.' },
  { key: 'Hot and Cold Paper Cups', blurb: 'Plain or custom printed hot and cold paper cups from 4 oz to 24 oz.' },
  { key: 'Cup Sleeves', blurb: 'Custom printed cup sleeves for hot beverage service.' },
  { key: 'Restroom Essentials', blurb: 'Bath tissue, jumbo rolls, hard wound and multi-fold towels, and facial tissue.' },
]

export const imageUrl = (image: string | null | undefined) => image ? `/portal/catalog/${image}.jpg` : null
