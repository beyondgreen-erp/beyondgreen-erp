'use client'
// Top-of-order panel on the Sales Order record: is this customer connected to the client portal,
// may this order's data go to the portal, and the dates the customer sees (received, lead time, ship by).
// Everything here is logged to the customer's record on the Customers board by database triggers.

export interface PortalAccountLite {
  id: string
  customer_id: string | null
  email: string | null
  name?: string | null
  approved_at?: string | null
  last_login_at?: string | null
}

const fmt = (d: string | null | undefined) => {
  if (!d) return ''
  const s = String(d).length === 10 ? d + 'T12:00:00' : d
  const t = new Date(s)
  return isNaN(t.getTime()) ? '' : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function addDays(iso: string, days: number): string {
  const t = new Date(iso + 'T12:00:00')
  t.setDate(t.getDate() + days)
  return t.toISOString().slice(0, 10)
}

export function portalAccountsFor(portals: PortalAccountLite[], customerId: string | null | undefined): PortalAccountLite[] {
  if (!customerId) return []
  return portals.filter(p => p.customer_id === customerId && !!p.approved_at)
}

export default function PortalOrderBanner({
  customerId, portals, shared, onShared, orderDate, leadTimeDays, shipBy, onField,
  ackSentAt, ackSentBy, onSendAck, ackBusy, saved,
}: {
  customerId: string
  portals: PortalAccountLite[]
  shared: boolean
  onShared: (v: boolean) => void
  orderDate: string
  leadTimeDays: string
  shipBy: string
  onField: (key: 'order_date' | 'lead_time_days' | 'ship_date', value: string) => void
  ackSentAt: string | null
  ackSentBy: string | null
  onSendAck: () => void
  ackBusy: boolean
  saved: boolean
}) {
  const accounts = portalAccountsFor(portals, customerId)
  const connected = accounts.length > 0
  const lastLogin = accounts.map(a => a.last_login_at).filter(Boolean).sort().pop() || null
  const lead = parseInt(leadTimeDays, 10)
  const suggested = orderDate && lead > 0 ? addDays(orderDate, lead) : ''

  return (
    <div className="space-y-3">
      {!customerId ? (
        <div className="rounded-xl border-2 border-gray-300 bg-gray-50 px-4 py-3">
          <p className="text-sm font-extrabold tracking-wide text-gray-600">CUSTOMER PORTAL: NO CUSTOMER LINKED</p>
          <p className="text-xs text-gray-500 mt-0.5">Pick the customer below to see whether they have a portal account.</p>
        </div>
      ) : connected ? (
        <div className="rounded-xl border-2 border-[#037f4c] bg-[#E9F5EE] px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="inline-block w-3 h-3 rounded-full bg-[#037f4c]" />
            <p className="text-base font-extrabold tracking-wide text-[#037f4c]">CUSTOMER PORTAL: CONNECTED</p>
          </div>
          <p className="text-xs text-[#1F4D36] mt-1">
            {accounts.map(a => a.email).filter(Boolean).join(', ')}
            {lastLogin ? ` · last signed in ${fmt(lastLogin)}` : ' · has not signed in yet'}
          </p>
          <p className="text-xs text-[#1F4D36] mt-1">
            {shared
              ? 'When this order changes status (confirmed, in production, ready, shipped, completed), they get an email that says the update is on their portal.'
              : 'Data sharing is off for this order, so the customer does not see it and gets no automatic emails.'}
          </p>
        </div>
      ) : (
        <div className="rounded-xl border-2 border-[#DC2626] bg-[#FEF2F2] px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="inline-block w-3 h-3 rounded-full bg-[#DC2626]" />
            <p className="text-base font-extrabold tracking-wide text-[#B91C1C]">CUSTOMER PORTAL: NOT CONNECTED</p>
          </div>
          <p className="text-xs text-[#7F1D1D] mt-1">This customer has no portal account. Send the Order Acknowledgement and every status update by email yourself.</p>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <button type="button" onClick={onSendAck} disabled={ackBusy || !saved}
              title={saved ? 'Email the Order Acknowledgement and PDF to the customer' : 'Save the order first'}
              className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-[#B91C1C] text-white hover:bg-[#991B1B] disabled:opacity-50">
              {ackBusy ? 'Sending…' : 'Send Acknowledgement'}
            </button>
            <span className={`text-xs font-semibold ${ackSentAt ? 'text-[#037f4c]' : 'text-[#B91C1C]'}`}>
              {ackSentAt ? `Acknowledgement sent ${fmt(ackSentAt)}${ackSentBy ? ' by ' + ackSentBy.split('@')[0] : ''}` : 'Acknowledgement not sent yet'}
            </span>
          </div>
        </div>
      )}

      <label className={`flex items-start gap-3 rounded-xl border-2 px-4 py-3 cursor-pointer select-none ${shared ? 'border-[#037f4c] bg-white' : 'border-[#E4E6EE] bg-white'}`}>
        <input type="checkbox" checked={shared} onChange={e => onShared(e.target.checked)} className="mt-0.5 w-6 h-6 accent-[#037f4c] cursor-pointer shrink-0" />
        <span>
          <span className="block text-sm font-extrabold text-[#1A1D2E]">Allow data transmitting to the customer portal</span>
          <span className="block text-xs text-gray-500 mt-0.5">
            Shares this order&apos;s status, each item&apos;s status, quantities, shipments and the dates below. Internal notes, comments and costs are never shared.
            {!connected && customerId ? ' The customer has no portal account yet, so nothing is visible until they get one.' : ''}
          </span>
        </span>
      </label>

      <div className="rounded-xl border border-[#E4E6EE] bg-[#F5F6FA] px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wider mb-2">Dates the customer sees</p>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-gray-400 mb-1">Order received</label>
            <input type="date" value={orderDate} onChange={e => onField('order_date', e.target.value)}
              className="w-full bg-white border border-[#E4E6EE] rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500" />
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">Lead time (days)</label>
            <input type="number" min={0} max={365} value={leadTimeDays} onChange={e => onField('lead_time_days', e.target.value)} placeholder="e.g. 21"
              className="w-full bg-white border border-[#E4E6EE] rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500" />
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">Ship by</label>
            <input type="date" value={shipBy} onChange={e => onField('ship_date', e.target.value)}
              className="w-full bg-white border border-[#E4E6EE] rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500" />
          </div>
        </div>
        {suggested && suggested !== shipBy && (
          <button type="button" onClick={() => onField('ship_date', suggested)} className="mt-2 text-xs font-semibold text-[#037f4c] hover:underline">
            Set ship by to {fmt(suggested)} (received + {lead} days)
          </button>
        )}
      </div>
    </div>
  )
}
