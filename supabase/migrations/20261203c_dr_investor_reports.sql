-- Investor reports in the data room: monthly P&L figures, published reports, and limited managers.
-- Server-only (RLS on, no policies), like every other dr_* table.

-- "full" managers run the whole data room; "credit" managers (finance team) only keep the
-- credit lines and the investor reports.
alter table public.dr_admins add column if not exists scope text not null default 'full';

-- Who sees the investor reports.
alter table public.dr_viewers add column if not exists show_financials boolean not null default false;

-- One row per month, from the QuickBooks profit and loss (accrual, unaudited).
create table if not exists public.dr_fin_months (
  month date primary key,                -- first day of the month
  revenue numeric(14,2),
  cogs numeric(14,2),
  opex numeric(14,2),
  other_income numeric(14,2) default 0,
  net_income numeric(14,2),
  source text,
  updated_by text,
  updated_at timestamptz not null default now()
);

-- A report the investor reads: the period it covers, a short note, wins, and the original file.
create table if not exists public.dr_fin_reports (
  id uuid primary key default gen_random_uuid(),
  period_end date not null,              -- first day of the last month covered
  title text,
  note text,
  wins text,
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  published_by text,
  file_path text,
  file_name text,
  file_mime text,
  file_size bigint,
  is_active boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.dr_fin_months enable row level security;
alter table public.dr_fin_reports enable row level security;
