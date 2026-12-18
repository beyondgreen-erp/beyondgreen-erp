-- Lets mail_signature_jobs also attach a file from ERP storage to an unsent draft (kind 'attach').
alter table public.mail_signature_jobs add column if not exists kind text not null default 'signature' check (kind in ('signature','attach'));
alter table public.mail_signature_jobs add column if not exists attach_storage_path text;
alter table public.mail_signature_jobs add column if not exists attach_file_name text;
alter table public.mail_signature_jobs add column if not exists attach_content_type text;
