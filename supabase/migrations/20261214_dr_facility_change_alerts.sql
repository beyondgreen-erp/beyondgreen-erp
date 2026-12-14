-- Credit line change alerts (Finance > Data Room > Credit lines).
-- Every add, edit or removal on a credit line or its ledger is recorded here by a trigger, so changes made
-- outside the ERP screen are caught too. A cron (/api/dr-notify/facility) batches the pending rows
-- and emails the people listed in dr_settings.facility_notify_to, but only about credit lines they can see.

alter table public.dr_facilities add column if not exists updated_by text;
alter table public.dr_facility_entries add column if not exists updated_by text;

create table if not exists public.dr_facility_changes (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null,
  facility_name text,
  target text not null check (target in ('facility', 'entry')),
  entry_id uuid,
  action text not null check (action in ('added', 'edited', 'removed')),
  kind text,                 -- entry kind (advance / repayment / fee_payment)
  entry_date date,
  fields text[],             -- what was edited
  changed_by text,           -- ERP user, or null for a direct database change
  changed_at timestamptz not null default now(),
  claim uuid,                -- set by the sender while it works on a batch
  claimed_at timestamptz,
  notified_at timestamptz,
  notified_to text[],
  notify_note text
);
create index if not exists dr_facility_changes_pending_idx on public.dr_facility_changes (changed_at) where notified_at is null;
alter table public.dr_facility_changes enable row level security;

create or replace function public.dr_facility_change_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_action text;
  v_fields text[] := '{}';
  v_by text;
  v_fac uuid;
  v_name text;
begin
  if tg_op = 'INSERT' then
    v_action := 'added';
    v_by := coalesce(new.updated_by, new.created_by);
  elsif tg_op = 'DELETE' then
    v_action := 'removed';
    v_by := null;
  else
    if old.is_active and not new.is_active then
      v_action := 'removed';
    elsif not old.is_active and new.is_active then
      v_action := 'added';
    else
      v_action := 'edited';
    end if;
    -- The ERP stamps updated_by and updated_at on every save; an update that leaves updated_at alone came from somewhere else.
    v_by := case when new.updated_at is distinct from old.updated_at then new.updated_by else null end;
  end if;

  if tg_table_name = 'dr_facilities' then
    if tg_op = 'UPDATE' and v_action = 'edited' then
      if new.name is distinct from old.name then v_fields := array_append(v_fields, 'name'); end if;
      if new.lender_name is distinct from old.lender_name then v_fields := array_append(v_fields, 'lender'); end if;
      if new.limit_amount is distinct from old.limit_amount then v_fields := array_append(v_fields, 'limit'); end if;
      if new.fee_pct is distinct from old.fee_pct then v_fields := array_append(v_fields, 'fee rate'); end if;
      if new.fee_period_months is distinct from old.fee_period_months then v_fields := array_append(v_fields, 'fee period'); end if;
      if new.advance_rate_pct is distinct from old.advance_rate_pct then v_fields := array_append(v_fields, 'advance rate'); end if;
      if new.repayment_terms is distinct from old.repayment_terms then v_fields := array_append(v_fields, 'repayment terms'); end if;
      if new.note_to_viewer is distinct from old.note_to_viewer then v_fields := array_append(v_fields, 'note'); end if;
      if cardinality(v_fields) = 0 then return null; end if;
    end if;
    if tg_op = 'DELETE' then
      insert into public.dr_facility_changes (facility_id, facility_name, target, action, changed_by) values (old.id, old.name, 'facility', v_action, v_by);
    else
      insert into public.dr_facility_changes (facility_id, facility_name, target, action, fields, changed_by) values (new.id, new.name, 'facility', v_action, nullif(v_fields, '{}'), v_by);
    end if;
    return null;
  end if;

  -- ledger entries
  if tg_op = 'UPDATE' and v_action = 'edited' then
    if new.entry_date is distinct from old.entry_date then v_fields := array_append(v_fields, 'date'); end if;
    if new.kind is distinct from old.kind then v_fields := array_append(v_fields, 'type'); end if;
    if new.amount is distinct from old.amount then v_fields := array_append(v_fields, 'amount'); end if;
    if new.memo is distinct from old.memo then v_fields := array_append(v_fields, 'memo'); end if;
    if new.reference is distinct from old.reference then v_fields := array_append(v_fields, 'reference'); end if;
    if new.facility_id is distinct from old.facility_id then v_fields := array_append(v_fields, 'credit line'); end if;
    if cardinality(v_fields) = 0 then return null; end if;
  end if;
  v_fac := case when tg_op = 'DELETE' then old.facility_id else new.facility_id end;
  select name into v_name from public.dr_facilities where id = v_fac;
  if tg_op = 'DELETE' then
    insert into public.dr_facility_changes (facility_id, facility_name, target, entry_id, action, kind, entry_date, changed_by)
    values (v_fac, v_name, 'entry', old.id, v_action, old.kind, old.entry_date, v_by);
  else
    insert into public.dr_facility_changes (facility_id, facility_name, target, entry_id, action, kind, entry_date, fields, changed_by)
    values (v_fac, v_name, 'entry', new.id, v_action, new.kind, new.entry_date, nullif(v_fields, '{}'), v_by);
  end if;
  return null;
end $$;

revoke all on function public.dr_facility_change_log() from public, anon, authenticated;

drop trigger if exists dr_facilities_change_log on public.dr_facilities;
create trigger dr_facilities_change_log after insert or update or delete on public.dr_facilities
  for each row execute function public.dr_facility_change_log();

drop trigger if exists dr_facility_entries_change_log on public.dr_facility_entries;
create trigger dr_facility_entries_change_log after insert or update or delete on public.dr_facility_entries
  for each row execute function public.dr_facility_change_log();

-- Who gets the alert (Rudy, Dec 14 2026: Aashish only). Mode: 'live' sends, 'log' records what would be sent, 'off' stops.
-- facility_notify_test_to, when set, sends every alert to that address instead (for testing).
insert into public.dr_settings (key, value) values
  ('facility_notify_to', '["aashish.v.shah@gmail.com"]'::jsonb),
  ('facility_notify_mode', '"log"'::jsonb)
on conflict (key) do nothing;
