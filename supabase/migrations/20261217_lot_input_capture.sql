-- Lot traceability: record which material lots went into each finished goods lot.
-- Found in the Dec 17, 2026 mock recall (Terravive kit, WO MTSC-31881): no finished lot in the
-- ERP had its input lots recorded, so the backward trace stopped at production.
--
-- input lots are a json array of {"material": "<component or description>", "lot": "<lot / batch #>"}.

alter table pb_production_entries add column if not exists input_lots jsonb;

create or replace function public.lot_add_inputs(p_lot text, p_lots jsonb, p_entry uuid default null)
returns json
language plpgsql security definer set search_path = public as $$
declare
  e pb_production_entries; v_lot text := btrim(coalesce(p_lot,'')); v_clean jsonb := '[]'::jsonb; x jsonb; v_m text; v_l text; v_cur jsonb; n int := 0;
begin
  if erp_current_email() is null then raise exception 'Sign in to record lots'; end if;
  if not erp_can_write_now() then raise exception 'Lots can only be recorded from the work network for this account'; end if;
  if p_entry is not null then
    select * into e from pb_production_entries where id = p_entry;
    if e.id is null then raise exception 'Production entry not found'; end if;
    perform pb_must_edit(e.board);
    v_lot := e.lot_number;
  elsif not erp_can_edit_board('compliance-traceability') then
    raise exception 'You do not have edit access to Mock Recalls & Traceability';
  end if;
  if v_lot = '' then raise exception 'Pick a lot'; end if;
  if p_lots is null or jsonb_typeof(p_lots) <> 'array' then raise exception 'Enter at least one material lot'; end if;
  for x in select * from jsonb_array_elements(p_lots) loop
    v_m := btrim(coalesce(x->>'material', ''));
    v_l := btrim(coalesce(x->>'lot', x->>'lot_number', ''));
    if v_l = '' then continue; end if;
    if length(v_l) > 80 or length(v_m) > 120 then raise exception 'Lot entry is too long: %', left(v_l, 40); end if;
    v_clean := v_clean || jsonb_build_array(jsonb_build_object('material', nullif(v_m,''), 'lot', v_l, 'by', erp_current_email(), 'at', now()));
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'Enter at least one material lot'; end if;

  if p_entry is not null then
    update pb_production_entries set input_lots = coalesce(input_lots, '[]'::jsonb) || v_clean where id = p_entry;
  end if;

  select coalesce(input_lots, '[]'::jsonb) into v_cur from lot_codes where lot_number = v_lot;
  if not found then raise exception 'Lot % is not in the ERP', v_lot; end if;
  if jsonb_typeof(v_cur) <> 'array' then v_cur := '[]'::jsonb; end if;
  -- add each lot once (same material + lot is not repeated)
  for x in select * from jsonb_array_elements(v_clean) loop
    if not exists (select 1 from jsonb_array_elements(v_cur) c
                   where upper(coalesce(c->>'lot', c->>'lot_number', c #>> '{}')) = upper(x->>'lot')
                     and upper(coalesce(c->>'material','')) = upper(coalesce(x->>'material',''))) then
      v_cur := v_cur || jsonb_build_array(x);
    end if;
  end loop;
  update lot_codes set input_lots = v_cur, updated_at = now() where lot_number = v_lot;
  return json_build_object('ok', true, 'lot', v_lot, 'added', n, 'input_lots', v_cur);
end $$;

revoke all on function public.lot_add_inputs(text, jsonb, uuid) from public, anon;
grant execute on function public.lot_add_inputs(text, jsonb, uuid) to authenticated, service_role;
