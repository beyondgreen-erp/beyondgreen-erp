-- Investor showcase on the private dashboard: featured new customers (with logos) and approved news.
-- Server-only (RLS on, no policies), like every other dr_* table.

create table if not exists public.dr_featured_customers (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid,
  name text not null,
  domain text,                 -- used for the logo when no logo_url is given
  logo_url text,
  since date,                  -- first order / became a customer
  blurb text,                  -- one line, e.g. "Custom printed cold cups"
  sort int not null default 0,
  is_shown boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.dr_news (
  id uuid primary key default gen_random_uuid(),
  url text not null unique,
  title text not null,
  source text,
  published_at timestamptz,
  snippet text,
  status text not null default 'pending' check (status in ('pending', 'shown', 'hidden')),
  added_by text,               -- null when found by the automatic search
  fetched_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.dr_featured_customers enable row level security;
alter table public.dr_news enable row level security;
