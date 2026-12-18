-- Dec 18, 2026 (Robert's request via Rudy): tie each purchase request line to the
-- sales order it is for, so a line can be found by sales order # or part #.
-- Additive only: a new nullable column. A blank value means "same order as the request".
alter table public.purchasing_request_items
  add column if not exists sales_order_ref text;

comment on column public.purchasing_request_items.sales_order_ref is
  'Sales order # this line is for. Blank = the request''s own Order # (Sales Order).';

create index if not exists purchasing_request_items_sales_order_ref_idx
  on public.purchasing_request_items (upper(btrim(sales_order_ref)))
  where sales_order_ref is not null;
