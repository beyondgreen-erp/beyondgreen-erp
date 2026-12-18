-- Queue of Outlook drafts that need the mailbox's designed signature stamped in (see src/lib/mailSignature.ts).
create table if not exists public.mail_signature_jobs (
  id uuid primary key default gen_random_uuid(),
  mailbox text not null default 'rudyp@beyondgreenbiotech.com',
  draft_id text not null,
  status text not null default 'pending' check (status in ('pending','working','done','failed')),
  tries int not null default 0,
  result text,
  error text,
  note text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  done_at timestamptz
);
create index if not exists mail_signature_jobs_status_idx on public.mail_signature_jobs (status, created_at);
alter table public.mail_signature_jobs enable row level security;

-- Keep the previous signatures before replacing Rudy's with his Dec 2026 design.
create table if not exists public.user_email_signatures_backup as
  select *, now() as backed_up_at from public.user_email_signatures where false;
insert into public.user_email_signatures_backup select *, now() from public.user_email_signatures;

update public.user_email_signatures set signature_html = $sig$<table id="bG-signature" cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse;width:100%;max-width:640px;font-family:Arial,Helvetica,sans-serif;color:#202020;margin-top:16px;">
<tr><td style="padding:0 0 12px 0;"><a href="https://beyondgreenbiotech.com/" style="text-decoration:none;"><img src="https://beyondgreen-erp.vercel.app/bG-logo-clean.png" alt="beyondGREEN" width="205" height="79" style="display:block;width:205px;height:auto;border:0;"></a></td></tr>
<tr><td style="padding:0 0 12px 0;font-size:12px;font-weight:bold;color:#55A456;">beyondGREEN biotech&nbsp;&nbsp;<span style="color:#8A8E96;font-weight:normal;">|</span>&nbsp;&nbsp;beyondGREEN Professional</td></tr>
<tr><td style="padding:0;font-size:18px;font-weight:bold;color:#202020;line-height:24px;">Rudy Patel</td></tr>
<tr><td style="padding:0;font-size:14px;font-weight:bold;color:#55A456;line-height:20px;">Chief Business Development Officer</td></tr>
<tr><td style="padding:0 0 12px 0;font-size:13px;font-style:italic;color:#6C717E;line-height:20px;">Certified HACCP Coordinator</td></tr>
<tr><td style="padding:0 0 10px 0;font-size:12px;color:#8A8E96;line-height:20px;">Strategic Planning&nbsp;&nbsp;|&nbsp;&nbsp;Sales Leadership&nbsp;&nbsp;|&nbsp;&nbsp;Partnership Development<br>Market Analysis&nbsp;&nbsp;|&nbsp;&nbsp;Product Development<br>Cross-Functional Development&nbsp;&nbsp;|&nbsp;&nbsp;Risk Management</td></tr>
<tr><td style="padding:0 0 12px 0;"><table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse;width:100%;"><tr><td style="border-top:1px solid #303030;font-size:1px;line-height:1px;height:1px;">&nbsp;</td></tr></table></td></tr>
<tr><td style="padding:0 0 14px 0;"><table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;">
<tr><td style="font-weight:bold;color:#55A456;padding:0 10px 0 0;white-space:nowrap;">Email</td><td style="color:#202020;"><a href="mailto:rudyp@beyondGREENbiotech.com" style="color:#202020;text-decoration:underline;">rudyp@beyondGREENbiotech.com</a></td></tr>
<tr><td style="font-weight:bold;color:#55A456;padding:0 10px 0 0;white-space:nowrap;">Toll-Free</td><td style="color:#202020;"><a href="tel:+18663649466" style="color:#202020;text-decoration:underline;">(866) 364-9466</a></td></tr>
<tr><td style="font-weight:bold;color:#55A456;padding:0 10px 0 0;white-space:nowrap;">Direct</td><td style="color:#202020;"><a href="tel:+19496064667" style="color:#202020;text-decoration:underline;">(949) 606-4667</a></td></tr>
<tr><td style="font-weight:bold;color:#55A456;padding:0 10px 0 0;white-space:nowrap;">Office</td><td style="color:#202020;">1202 E. Wakeham Ave., Santa Ana, CA 92705</td></tr>
<tr><td style="font-weight:bold;color:#55A456;padding:0 10px 0 0;white-space:nowrap;">Web</td><td><a href="https://beyondgreenbiotech.com/" style="color:#55A456;font-weight:bold;text-decoration:underline;">beyondgreenbiotech.com</a></td></tr>
</table></td></tr>
<tr><td style="padding:0 0 16px 0;"><table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse;"><tr><td bgcolor="#55A456" style="background-color:#55A456;padding:3px 6px;"><a href="https://beyondgreen-catalog.vercel.app/" style="color:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:bold;text-decoration:none;">View Our Product Catalog&nbsp;&nbsp;&rarr;</a></td></tr></table></td></tr>
<tr><td style="padding:0 0 4px 0;font-size:12px;font-weight:bold;color:#6C717E;">beyondGREEN biotech, Inc.&nbsp;&nbsp;<span style="color:#B5B9C0;">&bull;</span>&nbsp;&nbsp;beyondGREEN Professional, LLC</td></tr>
<tr><td style="padding:0;font-size:11px;color:#B5B9C0;">This message and any attachments are confidential and intended solely for the addressee.</td></tr>
</table>$sig$, updated_at = now()
where lower(user_email) = 'rudyp@beyondgreenbiotech.com';
