-- Straw logging guards (Dec 1, 2026): one entry per run, no straw stock changes outside the Straw board / weekly count.
create table if not exists public.straw_managers (email text primary key, added_at timestamptz default now());
insert into public.straw_managers(email) values ('shea@beyondgreenbiotech.com'),('robert@beyondgreenbiotech.com') on conflict do nothing;
alter table public.straw_managers enable row level security;
create or replace function public.straw_is_manager(p_email text default null) returns boolean language sql stable security definer set search_path to 'public' as $$
  select erp_is_admin() or exists (select 1 from straw_managers where lower(email) = lower(coalesce(p_email, erp_current_email(),'')))
$$;

alter table public.straw_production_entries add column if not exists source text default 'manual';
alter table public.straw_stage_entries add column if not exists source text default 'manual';
update public.straw_production_entries set source = 'machine' where coalesce(note,'') ilike '%Machine run on%' and source is distinct from 'machine';
update public.straw_production_entries set source = 'count' where kind in ('adjust','opening') and source = 'manual';
update public.straw_stage_entries set source = 'machine' where (machine_id is not null or coalesce(note,'') ilike '%Machine run on%') and source is distinct from 'machine';

do $mig$
declare d text; n text;
begin
  -- 1. Machine Status Stop marks its entries as machine entries
  d := pg_get_functiondef('public.machine_run_stop_board'::regproc);
  n := replace(d, E'begin\n  select * into m from machines where id = p_machine_id;', E'begin\n  perform set_config(''straw.from_machine'', ''1'', true);\n  select * into m from machines where id = p_machine_id;');
  if n = d then raise exception 'patch 1 failed'; end if; execute n;

  -- 2. straw_record_production: tag source, block a manual entry when the machine already booked that run
  d := pg_get_functiondef('public.straw_record_production'::regproc);
  n := replace(d, E'  v_lot := ''ST-'' || v.sku || ''-'' || to_char(p_date,''YYMMDD'');',
E'  if coalesce(current_setting(''straw.from_machine'', true),'''') <> ''1'' and v_wo is not null then
    if exists (select 1 from machines mc where mc.run_wo_id = v_wo) then
      raise exception ''DUPLICATE_BLOCKED: this work order is running on a machine right now. The operator books the count with Stop on Machine Status. Do not log it here.'';
    end if;
    if exists (select 1 from straw_production_entries x where x.work_order_id = v_wo and upper(x.sku) = upper(v.sku) and x.production_date = p_date and x.voided_at is null and x.source = ''machine'') then
      raise exception ''DUPLICATE_BLOCKED: the machine already booked % for this work order on %. Check it against the sheet. If the number is wrong, Void that entry and enter the correct one. Do not add a second entry.'', v.sku, to_char(p_date,''Mon DD'');
    end if;
  end if;
  v_lot := ''ST-'' || v.sku || ''-'' || to_char(p_date,''YYMMDD'');');
  n := replace(n, E'insert into straw_production_entries (work_order_id, production_date, sku, qty, lot_number, note, entered_by)\n  values (v_wo, p_date, upper(v.sku), p_qty, v_lot, nullif(btrim(coalesce(p_note,'''')),''''), v_who)',
                  E'insert into straw_production_entries (work_order_id, production_date, sku, qty, lot_number, note, entered_by, source)\n  values (v_wo, p_date, upper(v.sku), p_qty, v_lot, nullif(btrim(coalesce(p_note,'''')),''''), v_who, case when coalesce(current_setting(''straw.from_machine'', true),'''') = ''1'' then ''machine'' else ''manual'' end)');
  if n = d or position('DUPLICATE_BLOCKED' in n) = 0 or position('then ''machine'' else ''manual''' in n) = 0 then raise exception 'patch 2 failed'; end if; execute n;

  -- 3. straw_record_stage: same for in-between steps
  d := pg_get_functiondef('public.straw_record_stage'::regproc);
  n := replace(d, E'  insert into straw_stage_entries (work_order_id, sku, stage, pcs, production_date, machine_id, note, entered_by)\n  values (p_wo, upper(v.sku), p_stage, p_pcs, p_date, p_machine, nullif(btrim(coalesce(p_note,'''')),''''), v_who) returning id into v_id;',
E'  if coalesce(current_setting(''straw.from_machine'', true),'''') <> ''1'' and p_machine is null then
    if exists (select 1 from machines mc where mc.run_wo_id = p_wo and straw_stage_of(mc.machine_code, mc.name, mc.equipment_group) = p_stage) then
      raise exception ''DUPLICATE_BLOCKED: this step is running on a machine right now. The operator books it with Stop on Machine Status.'';
    end if;
    if exists (select 1 from straw_stage_entries x where x.work_order_id = p_wo and upper(x.sku) = upper(v.sku) and x.stage = p_stage and x.production_date = p_date and x.voided_at is null and x.source = ''machine'') then
      raise exception ''DUPLICATE_BLOCKED: the machine already booked % % for this work order on %. If the number is wrong, Void that entry and enter the correct one.'', v.sku, p_stage, to_char(p_date,''Mon DD'');
    end if;
  end if;
  insert into straw_stage_entries (work_order_id, sku, stage, pcs, production_date, machine_id, note, entered_by, source)
  values (p_wo, upper(v.sku), p_stage, p_pcs, p_date, p_machine, nullif(btrim(coalesce(p_note,'''')),''''), v_who, case when coalesce(current_setting(''straw.from_machine'', true),'''') = ''1'' or p_machine is not null then ''machine'' else ''manual'' end) returning id into v_id;');
  if n = d then raise exception 'patch 3 failed'; end if; execute n;

  -- 4. Inventory board production and daily sheet: not for straws
  d := pg_get_functiondef('public.inventory_record_production'::regproc);
  n := replace(d, E'  if v.id is null then raise exception ''Product not found''; end if;\n  v_who',
E'  if v.id is null then raise exception ''Product not found''; end if;
  if coalesce(v.production_line,'''') = ''straw'' then raise exception ''STRAW_LOCKED: straws are not booked on the Inventory board. The operator books each run with Stop on Machine Status (Production > Machine Status).''; end if;
  v_who');
  if n = d then raise exception 'patch 4 failed'; end if; execute n;
  d := pg_get_functiondef('public.inventory_post_daily_production'::regproc);
  n := replace(d, E'  if v.id is null then raise exception ''Product not found''; end if;\n  v_who',
E'  if v.id is null then raise exception ''Product not found''; end if;
  if coalesce(v.production_line,'''') = ''straw'' then raise exception ''STRAW_LOCKED: straws are not posted from the daily sheet. The operator books each run with Stop on Machine Status; the manager checks the sheet against the Straw board.''; end if;
  v_who');
  if n = d then raise exception 'patch 5 failed'; end if; execute n;

  -- 5. Straw on-hand edits (Inventory board, Shipping Queue): only the weekly count by a straw manager.
  d := pg_get_functiondef('public.trg_products_straw_derived'::regproc);
  n := replace(d, E'    v_delta := round(new.on_hand_qty / v_per - (d.free + d.released), 4);\n    if v_delta <> 0 then',
E'    v_delta := round(new.on_hand_qty / v_per - (d.free + d.released), 4);
    if v_delta <> 0 and exists (select 1 from inventory_movements im where im.product_id = new.id and im.movement_type = ''ship'' and im.ref_table = ''shipments''
                  and im.created_at > now() - interval ''2 minutes'' and lower(coalesce(im.created_by,'''')) = lower(coalesce(erp_current_email(),''''))) then
      v_delta := 0; -- Shipping Queue also subtracts on-hand; the Straw board already took the shipped cases off
    end if;
    if v_delta <> 0 and erp_current_email() is not null and not straw_is_manager() then
      raise exception ''STRAW_LOCKED: straw stock changes by itself from the Straw board (production adds, shipped orders take off). Only the weekly count by a straw manager can change it here.'';
    end if;
    if v_delta <> 0 then');
  if n = d then raise exception 'patch 6 failed'; end if; execute n;

  -- 6. Managers can void any straw entry within 14 days (to fix a wrong machine count)
  d := pg_get_functiondef('public.straw_void_production'::regproc);
  n := replace(d, E'if not erp_is_admin() and (lower(coalesce(e.entered_by,'''')) <> v_who or e.created_at < now() - interval ''48 hours'') then',
                  E'if not erp_is_admin() and not (straw_is_manager() and e.created_at > now() - interval ''14 days'') and (lower(coalesce(e.entered_by,'''')) <> v_who or e.created_at < now() - interval ''48 hours'') then');
  if n = d then raise exception 'patch 7 failed'; end if; execute n;
  d := pg_get_functiondef('public.straw_void_stage'::regproc);
  n := replace(d, E'if not erp_is_admin() and (lower(coalesce(e.entered_by,'''')) <> v_who or e.created_at < now() - interval ''48 hours'') then',
                  E'if not erp_is_admin() and not (straw_is_manager() and e.created_at > now() - interval ''14 days'') and (lower(coalesce(e.entered_by,'''')) <> v_who or e.created_at < now() - interval ''48 hours'') then');
  if n = d then raise exception 'patch 8 failed'; end if; execute n;
end $mig$;
