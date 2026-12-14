-- Read-only query surface for the Assistant agent.
--
-- The agent may write its own SELECT over a curated set of views in the
-- assistant_read schema. Safety layers:
--   * views are security_invoker: the caller's RLS on the base tables applies;
--   * public.assistant_read_query is STABLE + SECURITY INVOKER, so PostgreSQL
--     rejects any data-modifying or utility statement executed inside it;
--   * the text must be a single SELECT/WITH with no ';', comments, quoted
--     identifiers or references to other schemas, and is wrapped in a
--     subquery limited to 200 rows;
--   * only active NK profiles may call it (Safisa portal users have no profile).
-- Nothing here changes existing tables, functions, policies or data.

create schema if not exists assistant_read;
revoke all on schema assistant_read from public, anon;
grant usage on schema assistant_read to authenticated;

-- Itens físicos: saldo avulso e quantidade montada em Caixas completas.
create view assistant_read.itens with (security_invoker = true) as
select
  i.id as item_id,
  i.code as codigo,
  i.description as descricao,
  case i.item_type
    when 'SERVO' then 'Servo'
    when 'INSTALLATION_KIT' then 'Kit de instalação'
    when 'REPAIR_KIT' then 'Kit de reparo'
    when 'LOOSE_PART' then 'Peça avulsa'
    else i.item_type
  end as tipo,
  i.item_type as tipo_codigo,
  sm.model as modelo,
  i.is_active as ativo,
  i.minimum_stock as estoque_minimo,
  coalesce(sb.quantity, 0) as saldo_avulso,
  coalesce((
    select sum(csb.quantity)
    from public.commercial_configurations c
    join public.configuration_stock_balances csb on csb.configuration_id = c.id
    where c.servo_id = i.id or c.installation_kit_id = i.id
  ), 0)::integer as montado_em_caixas
from public.items i
left join public.servo_models sm on sm.item_id = i.id
left join public.stock_balances sb on sb.item_id = i.id;

-- Caixas completas (configuração física servo + kit) e seus códigos comerciais.
create view assistant_read.caixas_completas with (security_invoker = true) as
select
  c.id as configuracao_id,
  (select min(cc.code) from public.commercial_configuration_codes cc
    where cc.configuration_id = c.id and cc.is_active) as codigo_principal,
  (select string_agg(cc.code, ', ' order by cc.code) from public.commercial_configuration_codes cc
    where cc.configuration_id = c.id and cc.is_active) as codigos,
  c.description as descricao,
  s.code as servo_codigo,
  sm.model as servo_modelo,
  k.code as kit_codigo,
  coalesce(csb.quantity, 0) as saldo_montado,
  c.minimum_stock as estoque_minimo,
  c.is_active as ativo,
  c.servo_id,
  c.installation_kit_id as kit_id
from public.commercial_configurations c
join public.items s on s.id = c.servo_id
join public.items k on k.id = c.installation_kit_id
left join public.servo_models sm on sm.item_id = c.servo_id
left join public.configuration_stock_balances csb on csb.configuration_id = c.id;

create view assistant_read.codigos_comerciais with (security_invoker = true) as
select cc.code as codigo, cc.configuration_id as configuracao_id, cc.is_active as ativo
from public.commercial_configuration_codes cc;

-- Kits prontos (conjuntos vendidos juntos) e suas receitas.
create view assistant_read.kits_prontos with (security_invoker = true) as
select
  b.id as kit_pronto_id,
  (select string_agg(bc.code, ', ' order by bc.code) from public.commercial_bundle_codes bc
    where bc.bundle_id = b.id and bc.is_active) as codigos,
  b.description as descricao,
  coalesce(bsb.quantity, 0) as saldo_pronto,
  b.minimum_stock as estoque_minimo,
  b.is_active as ativo
from public.commercial_bundles b
left join public.bundle_stock_balances bsb on bsb.bundle_id = b.id;

create view assistant_read.kit_pronto_componentes with (security_invoker = true) as
select
  comp.bundle_id as kit_pronto_id,
  case when comp.item_id is not null then 'ITEM' else 'CAIXA_COMPLETA' end as componente_tipo,
  coalesce(i.code, (select min(cc.code) from public.commercial_configuration_codes cc
    where cc.configuration_id = comp.configuration_id and cc.is_active)) as componente_codigo,
  coalesce(i.description, c.description) as componente_descricao,
  comp.quantity_per_bundle as quantidade_por_kit
from public.commercial_bundle_components comp
left join public.items i on i.id = comp.item_id
left join public.commercial_configurations c on c.id = comp.configuration_id;

-- Operações do histórico (um lote por confirmação).
create view assistant_read.operacoes with (security_invoker = true) as
select
  b.id as operacao_id,
  case b.movement_type
    when 'INBOUND' then 'Entrada'
    when 'OUTBOUND' then 'Saída'
    when 'ADJUSTMENT' then 'Ajuste'
    when 'ASSEMBLY' then 'Montagem'
    when 'DISASSEMBLY' then 'Desmontagem'
    when 'REVERSAL' then 'Reversão'
    else b.movement_type
  end as tipo,
  b.movement_type as tipo_codigo,
  case b.source
    when 'MANUAL' then 'Manual'
    when 'AI_CHAT' then 'Assistente IA'
    when 'ORDER_PHOTO' then 'Foto do pedido'
    else b.source
  end as origem,
  b.user_name_snapshot as usuario,
  b.description as observacao,
  b.occurred_at as ocorrido_em,
  (b.occurred_at at time zone 'America/Sao_Paulo')::date as data,
  to_char(b.occurred_at at time zone 'America/Sao_Paulo', 'YYYY-MM') as mes,
  b.reversed_batch_id as reverte_operacao_id,
  exists (select 1 from public.movement_batches r where r.reversed_batch_id = b.id) as foi_revertida
from public.movement_batches b;

-- Linhas de entradas e saídas externas (vendas/envios e entradas), por alvo.
create view assistant_read.saidas_e_entradas with (security_invoker = true) as
with lines as (
  select ol.batch_id, 'OUTBOUND'::text as direcao, ol.item_id, ol.commercial_configuration_code_id,
    null::uuid as bundle_id, null::text as bundle_code, ol.quantity,
    ol.assembled_quantity_used, ol.auto_assembled_quantity
  from public.outbound_batch_lines ol
  union all
  select il.batch_id, 'INBOUND', il.item_id, il.commercial_configuration_code_id,
    null, null, il.quantity, null, null
  from public.inbound_batch_lines il
  union all
  select bl.batch_id, null, null, null, bl.bundle_id, bl.code_snapshot, bl.quantity, null, null
  from public.bundle_batch_lines bl
)
select
  b.id as operacao_id,
  case b.movement_type when 'OUTBOUND' then 'Saída' else 'Entrada' end as tipo,
  b.movement_type as tipo_codigo,
  b.occurred_at as ocorrido_em,
  (b.occurred_at at time zone 'America/Sao_Paulo')::date as data,
  to_char(b.occurred_at at time zone 'America/Sao_Paulo', 'YYYY-MM') as mes,
  b.user_name_snapshot as usuario,
  exists (select 1 from public.movement_batches r where r.reversed_batch_id = b.id) as foi_revertida,
  case
    when l.bundle_id is not null then 'KIT_PRONTO'
    when l.commercial_configuration_code_id is not null then 'CAIXA_COMPLETA'
    else 'ITEM'
  end as alvo_tipo,
  coalesce(i.code, cc.code, l.bundle_code) as codigo,
  coalesce(i.description, c.description, kb.description) as descricao,
  i.item_type as item_tipo_codigo,
  l.quantity as quantidade,
  l.assembled_quantity_used as saiu_de_caixa_ja_montada,
  l.auto_assembled_quantity as montada_na_hora_da_saida,
  l.item_id,
  cc.configuration_id as configuracao_id,
  l.bundle_id as kit_pronto_id
from lines l
join public.movement_batches b on b.id = l.batch_id
left join public.items i on i.id = l.item_id
left join public.commercial_configuration_codes cc on cc.id = l.commercial_configuration_code_id
left join public.commercial_configurations c on c.id = cc.configuration_id
left join public.commercial_bundles kb on kb.id = l.bundle_id
where b.movement_type in ('INBOUND', 'OUTBOUND')
  and (l.direcao is null or l.direcao = b.movement_type);

-- Cada alteração de saldo (antes, alteração, depois), de qualquer tipo de operação.
create view assistant_read.movimentos_saldo with (security_invoker = true) as
with changes as (
  select sm.batch_id, 'ITEM'::text as alvo_tipo, sm.item_id as alvo_id,
    sm.quantity_before, sm.quantity_change, sm.quantity_after
  from public.stock_movements sm
  union all
  select cm.batch_id, 'CAIXA_COMPLETA', cm.configuration_id,
    cm.quantity_before, cm.quantity_change, cm.quantity_after
  from public.configuration_stock_movements cm
  union all
  select bm.batch_id, 'KIT_PRONTO', bm.bundle_id,
    bm.quantity_before, bm.quantity_change, bm.quantity_after
  from public.bundle_stock_movements bm
)
select
  b.id as operacao_id,
  b.movement_type as tipo_codigo,
  b.occurred_at as ocorrido_em,
  (b.occurred_at at time zone 'America/Sao_Paulo')::date as data,
  to_char(b.occurred_at at time zone 'America/Sao_Paulo', 'YYYY-MM') as mes,
  b.user_name_snapshot as usuario,
  ch.alvo_tipo,
  case ch.alvo_tipo
    when 'ITEM' then (select i.code from public.items i where i.id = ch.alvo_id)
    when 'CAIXA_COMPLETA' then (select min(cc.code) from public.commercial_configuration_codes cc
      where cc.configuration_id = ch.alvo_id and cc.is_active)
    else (select min(bc.code) from public.commercial_bundle_codes bc
      where bc.bundle_id = ch.alvo_id and bc.is_active)
  end as codigo,
  ch.quantity_before as quantidade_antes,
  ch.quantity_change as alteracao,
  ch.quantity_after as quantidade_depois,
  ch.alvo_id
from changes ch
join public.movement_batches b on b.id = ch.batch_id;

create view assistant_read.alteracoes_minimo with (security_invoker = true) as
select (m.created_at at time zone 'America/Sao_Paulo')::date as data, m.created_at as alterado_em,
  'ITEM'::text as alvo_tipo, i.code as codigo, m.previous_minimum_stock as minimo_anterior,
  m.new_minimum_stock as minimo_novo, m.user_name_snapshot as usuario
from public.minimum_stock_changes m
join public.items i on i.id = m.item_id
union all
select (m.created_at at time zone 'America/Sao_Paulo')::date, m.created_at,
  'CAIXA_COMPLETA', (select min(cc.code) from public.commercial_configuration_codes cc
    where cc.configuration_id = m.configuration_id and cc.is_active),
  m.previous_minimum_stock, m.new_minimum_stock, m.user_name_snapshot
from public.configuration_minimum_stock_changes m;

-- Pedidos de fornecedor (views oficiais, sem ids de usuário).
create view assistant_read.pedidos with (security_invoker = true) as
select
  s.id as pedido_id, s.negotiation_number as negociacao, s.order_date as data_pedido,
  s.status, s.closure_kind as encerramento, s.is_active_order as ativo, s.is_in_history as no_historico,
  s.line_count as linhas, s.ordered_quantity as pedido, s.picked_quantity as retirado,
  s.cancelled_quantity as cancelado, s.waiting_pickup_quantity as aguardando_retirada,
  s.stocked_quantity as lancado_no_estoque, s.waiting_stock_quantity as aguardando_entrada,
  s.ready_quantity as pronto_no_fornecedor, s.created_by_name_snapshot as criado_por,
  s.created_at as criado_em, s.closed_at as encerrado_em, s.notes as observacao
from public.supplier_order_summaries s;

create view assistant_read.pedido_itens with (security_invoker = true) as
select
  d.supplier_order_id as pedido_id, o.negotiation_number as negociacao, d.position as posicao,
  d.code_snapshot as codigo, d.commercial_code_snapshot as codigo_comercial,
  d.description_snapshot as descricao, d.model_snapshot as modelo,
  d.ordered_quantity as pedido, d.picked_quantity as retirado, d.cancelled_quantity as cancelado,
  d.waiting_pickup_quantity as aguardando_retirada, d.stocked_quantity as lancado_no_estoque,
  d.waiting_stock_quantity as aguardando_entrada, d.ready_quantity as pronto_no_fornecedor
from public.supplier_order_item_details d
join public.supplier_orders o on o.id = d.supplier_order_id;

-- Compatibilidades e aplicações em veículos.
create view assistant_read.compatibilidade_reparo with (security_invoker = true) as
select s.code as servo_codigo, sm.model as servo_modelo, r.code as reparo_codigo, r.description as reparo_descricao
from public.servo_repair_compatibility x
join public.items s on s.id = x.servo_id
join public.items r on r.id = x.repair_kit_id
left join public.servo_models sm on sm.item_id = x.servo_id;

create view assistant_read.aplicacoes_veiculos with (security_invoker = true) as
select b.name as marca, a.category as categoria, a.vehicle_model as veiculo,
  a.application_kind as tipo_aplicacao, a.source_kit_code as kit_codigo,
  a.source_servo_label as servo, cc.code as codigo_comercial, a.observation as observacao
from public.vehicle_applications a
join public.vehicle_application_brands b on b.id = a.brand_id
left join public.commercial_configuration_codes cc on cc.id = a.commercial_configuration_code_id;

revoke all on all tables in schema assistant_read from public, anon;
grant select on all tables in schema assistant_read to authenticated;

create or replace function public.assistant_read_query(p_sql text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = assistant_read, pg_catalog
as $$
declare
  v_sql text := btrim(coalesce(p_sql, ''));
  v_lower text;
  v_rows jsonb;
  v_count integer;
begin
  if not exists (
    select 1 from public.profiles as profile
    where profile.id = (select auth.uid()) and profile.is_active
  ) then
    raise exception 'ASSISTANT_READ_FORBIDDEN' using errcode = '42501';
  end if;

  v_sql := regexp_replace(v_sql, ';\s*$', '');
  v_lower := lower(v_sql);

  if length(v_sql) = 0 or length(v_sql) > 6000 then
    raise exception 'ASSISTANT_READ_INVALID: a consulta deve ter entre 1 e 6000 caracteres' using errcode = '22023';
  end if;
  if v_lower !~ '^(select|with)\s' then
    raise exception 'ASSISTANT_READ_INVALID: use somente SELECT ou WITH' using errcode = '22023';
  end if;
  if position(';' in v_sql) > 0 or v_sql ~ '(--|/\*|")' then
    raise exception 'ASSISTANT_READ_INVALID: uma consulta, sem comentários nem aspas duplas' using errcode = '22023';
  end if;
  if v_lower ~ '\m(insert|update|delete|merge|alter|drop|create|grant|revoke|truncate|copy|call|execute|prepare|vacuum|refresh|lock|listen|notify|into)\M' then
    raise exception 'ASSISTANT_READ_INVALID: somente leitura' using errcode = '22023';
  end if;
  if v_lower ~ '\m(public|auth|storage|vault|extensions|realtime|graphql|graphql_public|private|information_schema|pg_catalog|supabase_\w+|cron|net)\s*\.'
    or v_lower ~ '\m(pg_sleep\w*|pg_read\w*|pg_ls\w*|pg_stat\w*|lo_\w+|dblink\w*|set_config|current_setting|query_to_xml\w*|pg_terminate\w*|pg_cancel\w*)\s*\(' then
    raise exception 'ASSISTANT_READ_INVALID: use somente as views do assistant_read' using errcode = '22023';
  end if;

  execute format(
    'select coalesce(jsonb_agg(to_jsonb(limited)), ''[]''::jsonb), count(*)::integer from (select * from (%s) as assistant_query limit 201) as limited',
    v_sql
  ) into v_rows, v_count;

  return jsonb_build_object(
    'linhas', case when v_count > 200 then v_rows - 200 else v_rows end,
    'total_linhas', least(v_count, 200),
    'cortado', v_count > 200
  );
end;
$$;

revoke all on function public.assistant_read_query(text) from public, anon;
grant execute on function public.assistant_read_query(text) to authenticated;
