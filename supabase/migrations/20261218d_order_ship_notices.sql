-- Shipment notice emails for every customer's sales orders (portal or not).
--
-- Every path that moves an order to Shipped / Partially Shipped (Shipping Queue, board drag,
-- WorkflowMover, Walmart/Chewy boards, bulk edits, scripts) changes sales_orders.status, and every
-- shipment record lands in public.shipments, so both are caught here in the database and queued.
-- /api/orders/ship-notice (Vercel cron) sends from the queue after a short grace period, so the
-- shipment's carrier, tracking and items are saved before the email is built.
--
-- Orders that shipped before this migration are never queued, so they never get an email.

create table if not exists public.order_ship_notices (
  id uuid primary key default gen_random_uuid(),
  sales_order_id uuid not null references public.sales_orders(id) on delete cascade,
  shipment_id uuid references public.shipments(id) on delete set null,
  reason text not null,                      -- 'status' | 'shipment'
  order_status text,
  created_at timestamptz not null default now(),
  process_after timestamptz not null default now() + interval '10 minutes',
  status text not null default 'pending',    -- pending | working | sent | skipped | failed
  claimed_at timestamptz,
  tries int not null default 0,
  sent_at timestamptz,
  customer_to text[],
  team_to text[],
  subject text,
  skip_reason text,
  error text
);
create index if not exists order_ship_notices_pending on public.order_ship_notices (status, process_after);
create index if not exists order_ship_notices_so on public.order_ship_notices (sales_order_id);
create index if not exists order_ship_notices_ship on public.order_ship_notices (shipment_id);

alter table public.order_ship_notices enable row level security;
drop policy if exists "staff read ship notices" on public.order_ship_notices;
create policy "staff read ship notices" on public.order_ship_notices for select to authenticated using (true);

-- One row of settings. mode 'off' = nothing is emailed (queued rows are closed as skipped);
-- 'live' = customers and the team are emailed.
create table if not exists public.ship_notice_settings (
  id int primary key default 1 check (id = 1),
  mode text not null default 'off' check (mode in ('off', 'live')),
  team_emails text[] not null default array['rudyp@beyondgreenbiotech.com','robert@beyondgreenbiotech.com','finance@beyondgreenbiotech.com','veejay.patell@byndgrn.com','shea@beyondgreenbiotech.com'],
  delay_minutes int not null default 10 check (delay_minutes between 1 and 240),
  live_since timestamptz,
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into public.ship_notice_settings (id) values (1) on conflict (id) do nothing;
alter table public.ship_notice_settings enable row level security;
drop policy if exists "staff read ship notice settings" on public.ship_notice_settings;
create policy "staff read ship notice settings" on public.ship_notice_settings for select to authenticated using (true);

-- Per customer: leave this customer out of shipment emails (retailers with their own systems,
-- blind-ship accounts, etc.).
alter table public.customers add column if not exists ship_notice_opt_out boolean not null default false;

-- Walmart and Chewy run on their own vendor systems; leave them out until Rudy says otherwise.
update public.customers set ship_notice_opt_out = true
 where lower(trim(company_name)) in ('walmart', 'chewy') and ship_notice_opt_out = false;

-- ── Queue triggers ───────────────────────────────────────────
create or replace function public.ship_notice_queue_status()
returns trigger language plpgsql security definer set search_path to '' as $$
declare d int;
begin
  begin
    if new.status in ('Shipped', 'Partially Shipped')
       and coalesce(old.status, '') is distinct from new.status then
      select delay_minutes into d from public.ship_notice_settings where id = 1;
      -- One pending row per order: a second event inside the grace period just pushes it back.
      update public.order_ship_notices
         set process_after = now() + make_interval(mins => coalesce(d, 10)), order_status = new.status
       where sales_order_id = new.id and status = 'pending';
      if not found then
        insert into public.order_ship_notices (sales_order_id, reason, order_status, process_after)
        values (new.id, 'status', new.status, now() + make_interval(mins => coalesce(d, 10)));
      end if;
    end if;
  exception when others then null;   -- never block the order update
  end;
  return new;
end $$;

drop trigger if exists trg_ship_notice_status on public.sales_orders;
create trigger trg_ship_notice_status after update of status on public.sales_orders
  for each row execute function public.ship_notice_queue_status();

create or replace function public.ship_notice_queue_shipment()
returns trigger language plpgsql security definer set search_path to '' as $$
declare d int;
begin
  begin
    if new.sales_order_id is not null
       and coalesce(new.status, '') not ilike 'cancel%'
       and not coalesce(new.archived, false) then
      select delay_minutes into d from public.ship_notice_settings where id = 1;
      update public.order_ship_notices
         set shipment_id = coalesce(shipment_id, new.id), process_after = now() + make_interval(mins => coalesce(d, 10))
       where sales_order_id = new.sales_order_id and status = 'pending'
         and (shipment_id is null or shipment_id = new.id);
      if not found and not exists (select 1 from public.order_ship_notices where shipment_id = new.id) then
        insert into public.order_ship_notices (sales_order_id, shipment_id, reason, process_after)
        values (new.sales_order_id, new.id, 'shipment', now() + make_interval(mins => coalesce(d, 10)));
      end if;
    end if;
  exception when others then null;
  end;
  return new;
end $$;

drop trigger if exists trg_ship_notice_shipment on public.shipments;
create trigger trg_ship_notice_shipment after insert on public.shipments
  for each row execute function public.ship_notice_queue_shipment();

-- Walmart / Chewy style retailers stay out until this is switched on (name check is a backstop for
-- customer records added later without the opt-out flag).
alter table public.ship_notice_settings add column if not exists include_retailers boolean not null default false;
