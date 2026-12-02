// Line-item status the team sets on a sales order line (Sales Orders > open an order > Status
// on each line). The client portal shows it per item. Leave it on "Auto" and the portal works
// the status out from shipments, work orders and purchase requests instead.
export const LINE_STATUSES = [
  'Sourcing', 'On Order', 'In Transit', 'Received',
  'Waiting on Materials', 'Scheduled', 'In Production', 'Quality Check', 'Produced',
  'Ready to Ship', 'On Hold',
] as const

export type LineStage = { label: string; tone: 'gray' | 'blue' | 'green' | 'amber' | 'violet' | 'red'; detail?: string }

// Map a typed or picked status (including older free-text values) to what the client sees.
// Returns null when the value says nothing useful, so the automatic status is used.
export function manualLineStage(v: string | null | undefined): LineStage | null {
  const s = String(v || '').trim().toLowerCase()
  if (!s || s === 'na' || s === 'n/a' || s.includes('ship') && !s.includes('ready')) return null
  if (s.includes('hold')) return { label: 'On Hold', tone: 'amber' }
  if (s.includes('ready')) return { label: 'Ready to Ship', tone: 'blue' }
  if (s.includes('sourc')) return { label: 'Sourcing', tone: 'amber', detail: 'Being ordered' }
  if (s.includes('transit')) return { label: 'In Transit to Us', tone: 'blue' }
  if (s.includes('received')) return { label: 'Received', tone: 'blue', detail: 'In our warehouse, preparing to ship' }
  if (s.includes('on order') || s === 'ordered') return { label: 'On Order', tone: 'blue' }
  if (s.includes('material')) return { label: 'Waiting on Materials', tone: 'amber' }
  if (s.includes('qc') || s.includes('quality')) return { label: 'Quality Check', tone: 'violet' }
  if (s.includes('complete') || s.includes('produced')) return { label: 'Produced', tone: 'blue', detail: 'Preparing to ship' }
  if (s.includes('progress') || s.includes('production') || s.includes('running')) return { label: 'In Production', tone: 'blue' }
  if (s.includes('schedul') || s.includes('queue')) return { label: 'Scheduled for Production', tone: 'blue' }
  return null
}
