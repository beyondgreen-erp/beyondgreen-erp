'use client'
export const dynamic = 'force-dynamic'
import Link from 'next/link'

const cards = [
  {
    href: '/settings/profile',
    title: 'My Profile',
    description: 'Edit your name, department, phone and password',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
      </svg>
    ),
    color: 'text-emerald-400',
    border: 'hover:border-emerald-500/40',
  },
  {
    href: '/settings/team',
    title: 'Team Directory',
    description: 'View all team members, roles, and online status',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
    color: 'text-blue-400',
    border: 'hover:border-blue-500/40',
  },
  {
    href: '/settings/users',
    title: 'User Management',
    description: 'Manage roles, departments, and access for all users',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
      </svg>
    ),
    color: 'text-violet-400',
    border: 'hover:border-violet-500/40',
  },
  {
    href: '/settings/company',
    title: 'Company Profile',
    description: 'Company name, industry, website, and contact details',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
      </svg>
    ),
    color: 'text-amber-400',
    border: 'hover:border-amber-500/40',
  },
  {
    href: '/settings/notifications',
    title: 'Notifications',
    description: 'Configure email and in-app notification preferences',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
      </svg>
    ),
    color: 'text-cyan-400',
    border: 'hover:border-cyan-500/40',
  },
  {
    href: '/settings/customer-email-copies',
    title: 'Customer Email Copies',
    description: 'A separate internal copy of every email the ERP, portal and website send to customers',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    ),
    color: 'text-amber-400',
    border: 'hover:border-amber-500/40',
  },
  {
    href: '/settings/shipment-emails',
    title: 'Shipment Emails',
    description: 'Shipment notices to customers when their orders ship, with a separate team copy',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 16V6a1 1 0 00-1-1H4a1 1 0 00-1 1v10a1 1 0 001 1h1m8-1a1 1 0 01-1 1H9m4-1V8a1 1 0 011-1h2.586a1 1 0 01.707.293l3.414 3.414a1 1 0 01.293.707V16a1 1 0 01-1 1h-1m-6-1a1 1 0 001 1h1M5 17a2 2 0 104 0m-4 0a2 2 0 114 0m6 0a2 2 0 104 0m-4 0a2 2 0 114 0" />
      </svg>
    ),
    color: 'text-emerald-400',
    border: 'hover:border-emerald-500/40',
  },
  {
    href: '/settings/email',
    title: 'Email Connection',
    description: 'Connect and configure outbound email settings',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    ),
    color: 'text-pink-400',
    border: 'hover:border-pink-500/40',
  },
  {
    href: '/settings/health',
    title: 'System Health',
    description: 'The ERP watchdog: what it fixed on its own, what needs a person, and errors people hit on screen',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0zM8 12h2l1-2 2 4 1-2h2" />
      </svg>
    ),
    color: 'text-emerald-500',
    border: 'hover:border-emerald-500/40',
  },
  {
    href: '/settings/connectors',
    title: 'Claude Connector',
    description: 'Connect Claude to the ERP with your own login. See and disconnect connections',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
      </svg>
    ),
    color: 'text-orange-500',
    border: 'hover:border-orange-500/40',
  },
  {
    href: '/settings/dev-center',
    title: 'Dev Center',
    description: 'Password-protected. Add new boards and manage the ERP structure — build it like Monday.com',
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
      </svg>
    ),
    color: 'text-violet-400',
    border: 'hover:border-violet-500/40',
  },
]

export default function SettingsPage() {
  return (
    <div className="p-4 md:p-8 min-h-screen">
      <div className="mb-8">
        <span className="text-xs font-semibold px-2 py-0.5 rounded-full border bg-[#F5F6FA]/40 text-gray-400 border-[#E4E6EE]">SETTINGS</span>
        <h1 className="text-2xl font-semibold text-[#1A1D2E] mt-1">Settings</h1>
        <p className="text-gray-500 text-sm mt-0.5">Manage your profile, team, and platform preferences</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {cards.map(card => (
          <Link
            key={card.href}
            href={card.href}
            className={`group bg-white border border-[#E4E6EE] ${card.border} rounded-xl p-5 flex flex-col gap-3 transition-colors`}
          >
            <div className={`${card.color}`}>{card.icon}</div>
            <div>
              <p className="text-[#1A1D2E] font-semibold text-sm group-hover:text-gray-700">{card.title}</p>
              <p className="text-gray-500 text-xs mt-0.5 leading-relaxed">{card.description}</p>
            </div>
            <div className="mt-auto flex items-center justify-end">
              <svg className={`w-4 h-4 ${card.color} opacity-0 group-hover:opacity-100 transition-opacity`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </div>
          </Link>
        ))}
      </div>
    </div>
  )
}
