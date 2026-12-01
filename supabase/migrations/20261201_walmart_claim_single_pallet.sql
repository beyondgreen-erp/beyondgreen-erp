-- Walmart Build Team: claim a single pallet instead of the whole PO (Dec 1, 2026)
alter table public.walmart_releases add column if not exists claim_pallet_id uuid references public.walmart_build_pallets(id) on delete set null;

create or replace function public.walmart_claim_pallet(p_pallet uuid)
returns json language plpgsql security definer set search_path to 'public' as $$
declare p walmart_build_pallets; o walmart_board_orders; v_who text := coalesce(erp_current_email(),'unknown');
  it record; rr walmart_releases; v_avail numeric; v_need numeric; v_detail text := ''; v_total int;
begin
  if not wm_can_build() then raise exception 'You do not have edit access to Walmart building'; end if;
  if not erp_can_write_now() then raise exception 'Claims can only be made from the work network for this account'; end if;
  select * into p from walmart_build_pallets where id = p_pallet for update;
  if p.id is null then raise exception 'Pallet not found'; end if;
  select * into o from walmart_board_orders where id = p.order_id for update;
  if coalesce(o.group_name,'') in ('Shipped','Cancelled') then raise exception 'PO % is %', o.po_number, o.group_name; end if;
  if p.status not in ('planned','staged') then raise exception 'Pallet #% is already %', p.pallet_no, p.status; end if;
  select count(*) into v_total from walmart_build_pallets where order_id = o.id;
  -- check every SKU on the pallet has enough released SRPs first
  for it in select sku, sum(srps) srps from walmart_build_pallet_items where pallet_id = p.id group by sku loop
    select coalesce(sum(qty),0) into v_avail from walmart_releases where walmart_order_id = o.id and sku = it.sku and status = 'Released' and pallet_id is null;
    if v_avail + 0.0001 < it.srps then
      raise exception 'Pallet #% needs % SRP of % but only % are released for PO %. Release the production first.', p.pallet_no, round(it.srps), it.sku, round(v_avail), o.po_number;
    end if;
  end loop;
  for it in select sku, sum(srps) srps from walmart_build_pallet_items where pallet_id = p.id group by sku loop
    v_need := it.srps;
    for rr in select * from walmart_releases where walmart_order_id = o.id and sku = it.sku and status = 'Released' and pallet_id is null
              order by (qty = it.srps) desc, released_at, id for update loop
      exit when v_need <= 0.0001;
      if rr.qty <= v_need + 0.0001 then
        update walmart_releases set status = 'Claimed', claimed_by = v_who, claimed_at = now(), claim_pallet_id = p.id,
               note = coalesce(note || ' · ', '') || 'Pallet #' || p.pallet_no where id = rr.id;
        v_need := v_need - rr.qty;
      else
        update walmart_releases set qty = qty - v_need where id = rr.id;
        insert into walmart_releases (entry_id, work_order_id, walmart_order_id, sku, qty, status, released_by, released_at, claimed_by, claimed_at, note, claim_pallet_id)
        values (rr.entry_id, rr.work_order_id, rr.walmart_order_id, rr.sku, v_need, 'Claimed', rr.released_by, rr.released_at, v_who, now(),
                coalesce(rr.note || ' · ', '') || 'Pallet #' || p.pallet_no, p.id);
        v_need := 0;
      end if;
    end loop;
    perform wm_recalc_claim_line(o.id, it.sku);
    v_detail := v_detail || case when v_detail = '' then '' else ', ' end || it.sku || ' ' || round(it.srps);
  end loop;
  update walmart_build_pallets set status = 'claimed', claimed_by = v_who, claimed_at = now() where id = p.id;
  if coalesce(o.group_name,'') in ('Walmart Orders','') then
    update walmart_board_orders set group_name = 'Building Order', status = 'Building Order', updated_at = now() where id = o.id;
  end if;
  insert into walmart_activity(actor, action, sku, qty, walmart_order_id, po_number, load_number, details)
  values (v_who, 'pallet claimed', null, null, o.id, o.po_number, o.load_number, jsonb_build_object('pallet', p.pallet_no, 'of', v_total, 'items', v_detail));
  begin
    insert into comments (record_type, record_id, author_email, content)
    values ('sales_order', o.sales_order_id, 'system', 'Pallet #' || p.pallet_no || ' of ' || v_total || ' claimed by build team (' || v_who || '): ' || v_detail || ' SRP');
  exception when others then null; end;
  return json_build_object('ok', true, 'po', o.po_number, 'pallet', p.pallet_no, 'of', v_total, 'detail', v_detail);
end $$;
grant execute on function public.walmart_claim_pallet(uuid) to authenticated;

-- Undo claim: when the last claimed release of a pallet is undone, the pallet goes back to planned
do $mig$
declare d text; n text;
begin
  d := pg_get_functiondef('public.walmart_unclaim'::regproc);
  n := replace(d, E'  perform wm_recalc_claim_line(r.walmart_order_id, r.sku);',
E'  perform wm_recalc_claim_line(r.walmart_order_id, r.sku);
  if r.claim_pallet_id is not null and not exists (select 1 from walmart_releases x where x.claim_pallet_id = r.claim_pallet_id and x.status = ''Claimed'' and x.id <> r.id) then
    update walmart_build_pallets set status = ''planned'', claimed_by = null, claimed_at = null where id = r.claim_pallet_id and status = ''claimed'';
  end if;
  update walmart_releases set claim_pallet_id = null where id = r.id;');
  if n = d then raise exception 'unclaim patch failed'; end if; execute n;
end $mig$;
