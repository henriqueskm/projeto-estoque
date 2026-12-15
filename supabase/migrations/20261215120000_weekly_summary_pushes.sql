-- One row per summarized week (Monday, São Paulo calendar). The row is
-- claimed before sending, so a repeated cron call never notifies twice.
create table public.weekly_summary_pushes (
  week_start date primary key,
  status text not null default 'SENDING'
    check (status in ('SENDING', 'SENT', 'NO_RECIPIENTS', 'FAILED')),
  recipient_count integer not null default 0 check (recipient_count >= 0),
  delivered_count integer not null default 0 check (delivered_count >= 0),
  last_error_code text check (char_length(last_error_code) <= 80),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

comment on table public.weekly_summary_pushes is
  'Controle do resumo semanal enviado por push; escrito somente pelo servidor.';

alter table public.weekly_summary_pushes enable row level security;

revoke all on table public.weekly_summary_pushes from public, anon, authenticated;
grant select, insert, update on table public.weekly_summary_pushes to service_role;
