-- Count approval alerts: link straight to the request, and clear the other approvers' alerts once one approver decides.
-- Before this, an approver who opened a "Count needs approval" alert after someone else had already decided it
-- landed on an Inventory page with nothing to approve and no explanation (Dec 14, 2026, SKU 2017100).

CREATE OR REPLACE FUNCTION public.inventory_cycle_count(p_product_id uuid, p_counted numeric, p_reason text DEFAULT 'Shelf count'::text, p_note text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v products; v_delta numeric; v_who text; v_cost numeric; v_val numeric; v_pct numeric; v_why text; v_req uuid;
        v_note text; v_reason text; v_msg text; v_link text;
begin
  if not erp_can_write_now() then raise exception 'Counting is only allowed from the work network for this account'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Counted quantity must be zero or more'; end if;
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  v_note := nullif(btrim(coalesce(p_note, '')), '');
  if v_reason is null or v_reason ilike 'manual adjustment' then
    raise exception 'Please pick a reason for this count. On-hand is no longer typed over in the product window: use the Count button and say what caused the difference.';
  end if;
  select * into v from products where id = p_product_id for update;
  if v.id is null then raise exception 'Product not found'; end if;
  v_who := coalesce(erp_current_email(), 'unknown');
  v_delta := p_counted - coalesce(v.on_hand_qty, 0);

  -- the same count saved twice (double click, slow network) is posted once
  if exists (select 1 from cycle_counts where product_id = v.id and counted_qty = p_counted and lower(counted_by) = lower(v_who) and counted_at > now() - interval '60 seconds')
     or exists (select 1 from inventory_count_requests where product_id = v.id and counted_qty = p_counted and lower(requested_by) = lower(v_who) and status = 'pending') then
    return json_build_object('ok', true, 'duplicate', true, 'sku', v.sku, 'message', 'This count was already saved, so it was not posted twice.');
  end if;

  if v_delta = 0 then
    return inventory_count_apply(v.id, p_counted, v_reason, v_note, v_who, null);
  end if;

  if v_note is null or length(v_note) < 5 then
    raise exception 'Please add a short note saying what caused the difference (for example: pallet found in the back, scrap from the Tuesday run).';
  end if;

  v_cost := coalesce(nullif(v.bom_cost, 0), v.unit_cost, 0);
  v_val := abs(v_delta) * v_cost;
  v_pct := case when coalesce(v.on_hand_qty, 0) > 0 then abs(v_delta) / v.on_hand_qty else null end;
  v_why := case
    when coalesce(v.on_hand_qty, 0) < 0 then 'the item was negative, so a missing receipt, production or shipment entry needs to be checked first'
    when v_val > 500 then 'the change is worth about $' || to_char(round(v_val), 'FM999,999,999')
    when v_pct is not null and v_pct > 0.2 and v_val > 50 then 'the change is ' || round(v_pct * 100) || '% of what was on hand'
    else null end;

  if v_why is not null and not inventory_is_count_approver() then
    insert into inventory_count_requests (product_id, sku, uom, system_qty, counted_qty, variance, unit_cost, value_change, reason, note, why, requested_by)
    values (v.id, v.sku, v.unit_of_measure, coalesce(v.on_hand_qty, 0), p_counted, v_delta, v_cost, round(v_delta * v_cost, 2), v_reason, v_note, v_why, v_who)
    returning id into v_req;
    v_link := 'https://beyondgreen-erp.vercel.app/sales/inventory?approvals=1&request=' || v_req::text;
    v_msg := format('%s counted %s: system %s, counted %s %s (%s%s, about $%s). Reason: %s. Note: %s. Needs approval because %s.',
                    split_part(v_who, '@', 1), v.sku, coalesce(v.on_hand_qty, 0), p_counted, coalesce(v.unit_of_measure, ''),
                    case when v_delta > 0 then '+' else '' end, v_delta, to_char(round(v_val), 'FM999,999,999'), v_reason, v_note, v_why);
    begin
      insert into notifications (recipient_email, sender_email, type, title, message, page, record_type, record_id, context_url)
      select a, v_who, 'approval', 'Count needs approval: ' || v.sku, v_msg, 'Inventory', 'inventory_count_request', v_req::text, v_link
      from unnest(inventory_count_approvers()) a;
      perform erp_send_email(inventory_count_approvers(), 'Count needs approval: ' || v.sku,
        '<p>' || replace(replace(v_msg, '<', '&lt;'), '>', '&gt;') || '</p><p><a href="' || v_link || '">Review it on the Inventory board</a></p>',
        null, 'inventory_count_request');
    exception when others then raise warning 'count approval notice failed: %', sqlerrm;
    end;
    return json_build_object('ok', true, 'pending', true, 'request_id', v_req, 'sku', v.sku, 'variance', v_delta,
      'message', 'Sent for approval because ' || v_why || '. On-hand will change once Rudy or Veejay approves it.');
  end if;

  return inventory_count_apply(v.id, p_counted, v_reason, v_note, v_who, null);
end $function$;

CREATE OR REPLACE FUNCTION public.inventory_count_decide(p_request uuid, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r inventory_count_requests; v_who text; v_cur numeric; v_target numeric; v_res json; v_msg text;
begin
  if not inventory_is_count_approver() then raise exception 'Only Rudy or Veejay can approve counts'; end if;
  v_who := coalesce(erp_current_email(), 'unknown');
  select * into r from inventory_count_requests where id = p_request for update;
  if r.id is null then raise exception 'Request not found'; end if;
  if r.status <> 'pending' then raise exception 'This request was already %', r.status; end if;
  if p_approve then
    select coalesce(on_hand_qty, 0) into v_cur from products where id = r.product_id for update;
    -- apply the counted difference on top of whatever moved since the count was taken
    v_target := v_cur + r.variance;
    if v_target < 0 then raise exception 'Approving would leave % at % (stock moved since the count). Please ask for a recount.', r.sku, v_target; end if;
    v_res := inventory_count_apply(r.product_id, v_target, r.reason,
               r.note || case when v_cur <> r.system_qty then format(' (counted %s when system showed %s)', r.counted_qty, r.system_qty) else '' end
               || case when nullif(btrim(coalesce(p_note, '')), '') is not null then ' · ' || btrim(p_note) else '' end,
               r.requested_by, v_who);
    update inventory_count_requests set status = 'approved', decided_by = v_who, decided_at = now(), decision_note = p_note,
           applied_qty = v_target, movement_id = nullif(v_res->>'movement_id', '')::uuid where id = r.id;
    v_msg := format('Your count of %s was approved by %s. On-hand is now %s %s.', r.sku, split_part(v_who, '@', 1), v_target, coalesce(r.uom, ''));
  else
    update inventory_count_requests set status = 'rejected', decided_by = v_who, decided_at = now(), decision_note = p_note where id = r.id;
    v_msg := format('Your count of %s (%s → %s) was not approved by %s%s. On-hand was not changed.', r.sku, r.system_qty, r.counted_qty,
                    split_part(v_who, '@', 1), case when nullif(btrim(coalesce(p_note, '')), '') is not null then ': ' || btrim(p_note) else '' end);
  end if;
  -- the request is settled, so the other approvers' "needs approval" alerts are cleared
  update notifications set is_read = true
   where record_type = 'inventory_count_request' and record_id = r.id::text and type = 'approval' and coalesce(is_read, false) = false;
  begin
    insert into notifications (recipient_email, sender_email, type, title, message, page, record_type, record_id, context_url)
    values (r.requested_by, v_who, 'info', case when p_approve then 'Count approved: ' else 'Count not approved: ' end || r.sku, v_msg,
            'Inventory', 'inventory_count_request', r.id::text, 'https://beyondgreen-erp.vercel.app/sales/inventory?q=' || r.sku);
    perform erp_send_email(array[r.requested_by], case when p_approve then 'Count approved: ' else 'Count not approved: ' end || r.sku, '<p>' || v_msg || '</p>', null, 'inventory_count_request');
  exception when others then raise warning 'count decision notice failed: %', sqlerrm;
  end;
  return json_build_object('ok', true, 'status', case when p_approve then 'approved' else 'rejected' end, 'sku', r.sku, 'applied_qty', v_target);
end $function$;

-- withdrawn counts clear their alerts too
CREATE OR REPLACE FUNCTION public.inventory_count_cancel(p_request uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r inventory_count_requests;
begin
  select * into r from inventory_count_requests where id = p_request for update;
  if r.id is null or r.status <> 'pending' then raise exception 'Nothing to cancel'; end if;
  if lower(r.requested_by) <> lower(coalesce(erp_current_email(), '')) and not inventory_is_count_approver() then raise exception 'Only the person who counted can cancel this'; end if;
  update inventory_count_requests set status = 'cancelled', decided_by = erp_current_email(), decided_at = now() where id = r.id;
  update notifications set is_read = true
   where record_type = 'inventory_count_request' and record_id = r.id::text and type = 'approval' and coalesce(is_read, false) = false;
  return json_build_object('ok', true);
end $function$;

-- existing alerts: point them at their own request, and clear the ones whose count is already settled
update notifications n
   set context_url = 'https://beyondgreen-erp.vercel.app/sales/inventory?approvals=1&request=' || n.record_id
 where n.record_type = 'inventory_count_request' and n.type = 'approval' and n.context_url like '%approvals=1' ;
update notifications n set is_read = true
  from inventory_count_requests r
 where n.record_type = 'inventory_count_request' and n.type = 'approval' and n.record_id = r.id::text
   and r.status <> 'pending' and coalesce(n.is_read, false) = false;
