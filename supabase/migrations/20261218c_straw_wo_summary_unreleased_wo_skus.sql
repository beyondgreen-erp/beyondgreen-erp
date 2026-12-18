-- Straw work order close-out: "made but never released" listed every straw SKU in the
-- plant with free stock, not just the work order's own SKUs (e.g. STR0550BLK on STR-31853).
-- Limit it to the SKUs on this work order, like pb_wo_summary and walmart_wo_summary do.
CREATE OR REPLACE FUNCTION public.straw_wo_summary(p_wo uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare w work_orders; r jsonb; v_first timestamptz; v_last timestamptz; v_end date;
begin
  if not erp_can_view_board('/production/straw') then raise exception 'You do not have access to Straw Production'; end if;
  select * into w from work_orders where id = p_wo;
  if w.id is null or not straw_wo_is(w.form_type) then raise exception 'Straw work order not found'; end if;
  select min(created_at), max(created_at) into v_first, v_last from straw_production_entries where work_order_id = p_wo and voided_at is null;
  v_end := coalesce(w.completed_at::date, current_date);
  select jsonb_build_object(
    'wo', jsonb_build_object('id', w.id, 'code', w.wo_code, 'status', w.status, 'notes', w.notes, 'form_type', w.form_type,
        'start_date', w.start_date, 'due_date', w.due_date, 'first_log', v_first, 'last_log', v_last,
        'completed_at', w.completed_at, 'generated_at', now(), 'generated_by', erp_current_email(),
        'weeks_open', greatest(1, ceil(((v_end - w.start_date) + 1) / 7.0))::int),
    'skus', coalesce((select jsonb_agg(jsonb_build_object('sku', p.sku, 'name', coalesce(straw_wo_desc(p_wo, p.sku), p.product_name), 'pack_pcs', p.pack_pcs,
        'target', coalesce(p.target_packs, p.target_qty), 'made', coalesce(p.made_packs, p.made_qty), 'diff', coalesce(p.made_packs, p.made_qty) - coalesce(p.target_packs, p.target_qty)) order by p.sku)
        from v_straw_wo_progress p where p.work_order_id = p_wo), '[]'),
    'pos', coalesce((select jsonb_agg(jsonb_build_object('po', coalesce(nullif(o.po_number,''),'—'), 'load', 'SO ' || o.order_number || coalesce(' · ' || o.order_name, ''), 'group', o.status, 'status', o.status,
        'shipped', o.shipped >= o.ordered, 'sku', o.sku, 'ordered', round(o.ordered * coalesce(o.std_pcs,1) / coalesce(nullif(o.pack_pcs,0), nullif(o.std_pcs,0), 1), 4),
        'released', round(o.released * coalesce(o.std_pcs,1) / coalesce(nullif(o.pack_pcs,0), nullif(o.std_pcs,0), 1), 4),
        'claimed', round(o.built * coalesce(o.std_pcs,1) / coalesce(nullif(o.pack_pcs,0), nullif(o.std_pcs,0), 1), 4), 'pack_pcs', o.pack_pcs, 'note', null) order by o.ship_date nulls last, o.order_number)
        from straw_open_orders() o where o.sales_order_id in (select sales_order_id from straw_wo_orders where work_order_id = p_wo)), '[]'),
    'unreleased', coalesce((select jsonb_agg(jsonb_build_object('sku', d.sku, 'produced', d.produced, 'released', d.consumed, 'available', d.free) order by d.sku)
        from straw_derived_stock() d where d.free > 0
          and upper(d.sku) in (select upper(p.sku) from v_straw_wo_progress p where p.work_order_id = p_wo)), '[]'),
    'writeoffs', '[]'::jsonb,
    'people', coalesce((select jsonb_agg(jsonb_build_object('who', e.who, 'logs', e.n, 'qty', e.q, 'days', e.d) order by e.q desc) from (
        select coalesce(entered_by,'unknown') who, count(*) n, sum(qty) q, count(distinct production_date) d
        from straw_production_entries where work_order_id = p_wo and voided_at is null and kind = 'production' group by 1) e), '[]'),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('date', d.dt, 'who', d.who, 'sku', d.sku, 'qty', d.q) order by d.dt, d.who, d.sku) from (
        select production_date dt, coalesce(entered_by,'unknown') who, sku, sum(qty) q
        from straw_production_entries where work_order_id = p_wo and voided_at is null and kind = 'production' group by 1,2,3) d), '[]'),
    'voids', coalesce((select jsonb_agg(jsonb_build_object('date', production_date, 'sku', sku, 'qty', qty, 'by', entered_by, 'voided_by', voided_by, 'reason', void_reason) order by voided_at)
        from straw_production_entries where work_order_id = p_wo and voided_at is not null), '[]'),
    'materials', coalesce((select jsonb_agg(jsonb_build_object('sku', m.sku, 'name', pr.product_name, 'uom', coalesce(pr.unit_of_measure, m.uom), 'used', -m.net) order by -m.net desc) from (
        select im.sku, max(im.uom) uom, sum(im.qty) net from inventory_movements im
        where im.ref_table in ('straw_production_entries','straw_production_void') and im.movement_type in ('consume','adjust')
          and im.ref_id in (select id from straw_production_entries where work_order_id = p_wo)
          and not (upper(im.sku) = any(straw_skus()))
        group by im.sku having sum(im.qty) <> 0) m left join products pr on pr.sku = m.sku), '[]')
  ) into r;
  return r;
end $function$;
