-- Internal copy of every email the ERP or the client portal / website sends to a customer.
--
-- The customer's email never carries a CC or BCC to the team. Instead the team gets a separate
-- email marked "INTERNAL NOTIFICATION. DO NOT RESPOND", sent to the addresses below.
-- Edited at /settings/customer-email-copies. Shipment notices keep their own list at
-- /settings/shipment-emails (they already send their own internal copy).

create table if not exists public.customer_email_copy_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  team_emails text[] not null default array['rudyp@beyondgreenbiotech.com','robert@beyondgreenbiotech.com','finance@beyondgreenbiotech.com','veejay.patell@byndgrn.com','shea@beyondgreenbiotech.com'],
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into public.customer_email_copy_settings (id) values (1) on conflict (id) do nothing;
alter table public.customer_email_copy_settings enable row level security;
drop policy if exists "staff read customer email copy settings" on public.customer_email_copy_settings;
create policy "staff read customer email copy settings" on public.customer_email_copy_settings for select to authenticated using (true);

-- One row per internal copy, so the team can check that a customer email had its copy.
create table if not exists public.customer_email_copy_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text,                -- where the customer email came from (portal, compliance pack, proof, ...)
  customer_to text[],
  subject text,
  team_to text[],
  ok boolean not null default false,
  error text
);
create index if not exists customer_email_copy_log_created on public.customer_email_copy_log (created_at desc);
alter table public.customer_email_copy_log enable row level security;
drop policy if exists "staff read customer email copy log" on public.customer_email_copy_log;
create policy "staff read customer email copy log" on public.customer_email_copy_log for select to authenticated using (true);
