-- Time-limited, read-only preview links: open a staff preview of one viewer's page without signing in.
create table if not exists public.dr_preview_links (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  viewer_id uuid not null,
  report_id uuid,
  expires_at timestamptz not null,
  created_by text,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  open_count int not null default 0,
  last_opened_at timestamptz
);
alter table public.dr_preview_links enable row level security;
