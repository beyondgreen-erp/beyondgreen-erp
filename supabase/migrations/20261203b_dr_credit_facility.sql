-- Private credit line dashboard, served through the data room sign-in (same viewers, same codes, same audit log).
-- Server-only: RLS on with no policies, like every other dr_* table.

create table if not exists public.dr_facilities (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  lender_name text,
  limit_amount numeric(14,2) not null default 0,
  fee_pct numeric(6,3) not null default 4,            -- percent charged per fee period on drawn principal
  fee_period_months int not null default 3,          -- "for every 3 months (or fraction thereof)"
  advance_rate_pct numeric(6,2),                     -- e.g. 85% of confirmed POs / delivered invoices
  repayment_terms text,                              -- shown to the lender
  note_to_viewer text,                               -- short note shown at the top of the dashboard
  is_active boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.dr_facility_entries (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.dr_facilities(id) on delete cascade,
  entry_date date not null,
  kind text not null check (kind in ('advance', 'repayment', 'fee_payment')),
  amount numeric(14,2) not null check (amount > 0),
  memo text,
  reference text,
  is_active boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists dr_facility_entries_fac_idx on public.dr_facility_entries (facility_id, entry_date);

alter table public.dr_facilities enable row level security;
alter table public.dr_facility_entries enable row level security;

-- Which viewers see which credit line, and whether they also see the data room documents.
alter table public.dr_viewers add column if not exists facility_ids uuid[];
alter table public.dr_viewers add column if not exists show_documents boolean not null default true;
