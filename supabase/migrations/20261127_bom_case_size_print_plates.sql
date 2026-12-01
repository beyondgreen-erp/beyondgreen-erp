-- Nov 27, 2026: two BOM consumption fixes found on Woodshed SO 31787 (work order PLB-31787).
--
-- 1. Case-level rows on items stocked in PCS used products.case_qty first. case_qty is 1 by
--    default on most items, so a "1 box per case" row took one box per piece (3,600 boxes for
--    3,600 bags instead of 8). Now case_qty only counts when it is set above 1; otherwise the
--    case is pieces_per_pack x packs_per_case (2020500WS: 500 x 1 = 500 per case).
--
-- 2. Print plates are reusable tooling. A print plate row took one plate per piece made
--    (3,600 plates). Print plate rows (role print_plate, or a component in the Print Plates
--    category) are now skipped, so production never deducts plates.

CREATE OR REPLACE FUNCTION public.bom_requirements(p_product_id uuid, p_qty numeric)
 RETURNS TABLE(component_sku text, component_id uuid, component_name text, component_uom text, role text, uom_type text, qty numeric, basis text, warning text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  f products;
  v_uom text; v_case_uom boolean; v_pcs_uom boolean;
  v_pieces numeric;
  v_per_case numeric;
  v_wt numeric;
  v_lbs numeric;
  b record; c products; v_ov jsonb; v_raw numeric; v_cu text;
begin
  if p_qty is null or p_qty = 0 then return; end if;
  select * into f from products where id = p_product_id;
  if f.id is null then return; end if;

  v_uom := upper(btrim(coalesce(f.unit_of_measure, '')));
  v_case_uom := v_uom in ('CASE','CASES','CS','CTN','CARTON','CARTONS');
  v_pcs_uom  := v_uom in ('', 'PCS','PC','EA','EACH','PIECE','PIECES','UNIT','UNITS');

  v_pieces := case
    when v_pcs_uom then 1
    when v_case_uom then greatest(coalesce(nullif(f.pieces_per_pack,0),1) * coalesce(nullif(f.packs_per_case,0),1), 1)
    else coalesce(nullif(f.pieces_per_pack,0), 1)
  end;
  v_per_case := case
    when v_case_uom then 1
    when f.production_line = 'straw' and coalesce(f.straw_stock_per_case,0) > 0 then f.straw_stock_per_case
    when v_pcs_uom then case
      when coalesce(f.case_qty,0) > 1 then f.case_qty
      when coalesce(nullif(f.pieces_per_pack,0),1) * coalesce(nullif(f.packs_per_case,0),1) > 1
        then coalesce(nullif(f.pieces_per_pack,0),1) * coalesce(nullif(f.packs_per_case,0),1)
      else 1 end
    else coalesce(nullif(f.packs_per_case,0), nullif(f.case_qty,0), 1)
  end;
  v_wt := coalesce(nullif(f.weight_per_unit_grams,0), nullif(f.straw_weight_g,0));
  v_ov := nullif(current_setting('bom.wo_overrides', true), '')::jsonb;
  if v_ov is not null and v_ov->>'sku' is distinct from upper(btrim(f.sku)) then v_ov := null; end if;
  if v_ov ? 'weight_g' and (v_ov->>'weight_g')::numeric > 0 then v_wt := (v_ov->>'weight_g')::numeric; end if;
  v_lbs := p_qty * v_pieces * coalesce(v_wt,0) / 453.59237;

  for b in
    select pb.component_sku, pb.uom_type, pb.qty_value, pb.percentage, pb.is_case_level, pb.role
      from product_bom pb
     where upper(btrim(pb.finished_good_sku)) = upper(btrim(f.sku))
     order by case when pb.uom_type = 'percentage' then 0 else 1 end, pb.component_sku
  loop
    if v_ov is not null and coalesce(v_ov->'bom','{}'::jsonb) ? upper(btrim(b.component_sku))
       and (v_ov->'bom'->>upper(btrim(b.component_sku))) ~ '^\s*[0-9]*\.?[0-9]+\s*$' then
      b.qty_value := (v_ov->'bom'->>upper(btrim(b.component_sku)))::numeric; b.percentage := b.qty_value;
    end if;
    select * into c from products where upper(btrim(sku)) = upper(btrim(b.component_sku)) order by (sku = b.component_sku) desc limit 1;

    -- print plates are reusable tooling: never deducted by production
    if coalesce(b.role,'') = 'print_plate' or coalesce(c.category,'') = 'Print Plates' then continue; end if;

    v_cu := upper(btrim(coalesce(c.unit_of_measure, '')));
    component_sku := b.component_sku; component_id := c.id; component_name := c.product_name;
    component_uom := coalesce(c.unit_of_measure, case when b.uom_type = 'percentage' then 'LBS' else 'PCS' end);
    role := b.role; uom_type := b.uom_type; warning := null;

    if b.uom_type = 'percentage' then
      v_raw := coalesce(nullif(b.qty_value,0), b.percentage, 0) / 100.0 * v_lbs;
      basis := coalesce(nullif(b.qty_value,0), b.percentage, 0)::text || '% of ' || round(v_lbs, 2)::text || ' lb material ('
               || p_qty::text || ' ' || coalesce(nullif(f.unit_of_measure,''),'units')
               || case when v_pieces <> 1 then ' x ' || v_pieces::text || ' pcs' else '' end
               || ' x ' || coalesce(v_wt::text, '?') || ' g)';
      if v_wt is null then
        v_raw := 0; warning := 'No weight per piece on ' || f.sku || ', so this material cannot be calculated';
      elsif v_cu in ('KG','KGS') then
        v_raw := v_raw / 2.20462262;
      elsif v_cu in ('G','GRAMS','GRAM') then
        v_raw := v_raw * 453.59237;
      elsif c.id is not null and v_cu not in ('LBS','LB','POUNDS','POUND','') then
        v_raw := 0; warning := b.component_sku || ' is stocked in ' || c.unit_of_measure || ', not lbs, so a % row cannot deduct it';
      end if;
    elsif coalesce(b.is_case_level, false) then
      v_raw := coalesce(b.qty_value,0) * p_qty / v_per_case;
      basis := coalesce(b.qty_value,0)::text || ' per case, ' || v_per_case::text || ' ' || coalesce(nullif(f.unit_of_measure,''),'units') || ' per case';
    else
      v_raw := coalesce(b.qty_value,0) * p_qty;
      basis := coalesce(b.qty_value,0)::text || ' per ' || coalesce(nullif(f.unit_of_measure,''),'unit');
    end if;

    if c.id is null then warning := coalesce(warning || '; ', '') || b.component_sku || ' is not in Inventory'; end if;
    qty := case when round(v_raw, 3) = 0 and v_raw <> 0 then round(v_raw, 6) else round(v_raw, 3) end;
    return next;
  end loop;
end $function$;

-- Woodshed bag: 500 pieces per case
update public.products set case_qty = 500 where sku = '2020500WS' and coalesce(case_qty,0) <= 1;
