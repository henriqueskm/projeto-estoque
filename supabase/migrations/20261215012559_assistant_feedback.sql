-- Avaliações 👍/👎 das respostas da Assistente NK.
-- Uma avaliação por usuário e mensagem; o usuário pode trocar a nota ou
-- acrescentar um comentário (upsert). Nenhum dado de estoque é alterado.
create table public.assistant_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id),
  user_name_snapshot text not null check (char_length(btrim(user_name_snapshot)) between 1 and 200),
  message_id uuid not null,
  rating text not null check (rating in ('UP', 'DOWN')),
  question text check (question is null or char_length(question) <= 2000),
  answer text not null check (char_length(answer) between 1 and 4000),
  comment text check (comment is null or char_length(comment) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint assistant_feedback_user_message_key unique (user_id, message_id)
);

create index assistant_feedback_created_at_idx on public.assistant_feedback (created_at desc);

alter table public.assistant_feedback enable row level security;

create policy assistant_feedback_select_active_users on public.assistant_feedback
  for select to authenticated
  using ((select private.is_active_profile()));

create policy assistant_feedback_insert_own on public.assistant_feedback
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_active_profile()));

create policy assistant_feedback_update_own on public.assistant_feedback
  for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_active_profile()))
  with check (user_id = (select auth.uid()) and (select private.is_active_profile()));

revoke all on table public.assistant_feedback from public, anon, authenticated;
grant select, insert on table public.assistant_feedback to authenticated;
grant update (user_name_snapshot, rating, question, answer, comment, updated_at)
  on table public.assistant_feedback to authenticated;

-- Leitura pela Assistente (consulta_livre): "quais perguntas foram mal respondidas?"
create view assistant_read.avaliacoes with (security_invoker = true) as
select
  (f.updated_at at time zone 'America/Sao_Paulo')::date as data,
  f.updated_at as avaliado_em,
  f.user_name_snapshot as usuario,
  case f.rating when 'UP' then 'BOA' else 'RUIM' end as nota,
  f.question as pergunta,
  f.answer as resposta,
  f.comment as comentario
from public.assistant_feedback f;

revoke all on assistant_read.avaliacoes from public, anon;
grant select on assistant_read.avaliacoes to authenticated;
