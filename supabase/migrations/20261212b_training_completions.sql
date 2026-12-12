-- Team training check-offs: who watched a training video and answered its questions.
create table if not exists training_completions (
  id uuid primary key default gen_random_uuid(),
  module text not null,
  user_email text not null,
  user_name text,
  answers jsonb not null default '{}'::jsonb,
  attempts int not null default 1,
  watched_seconds numeric,
  completed_at timestamptz not null default now(),
  unique (module, user_email)
);
alter table training_completions enable row level security;
-- Written and read only through the server (service role).
