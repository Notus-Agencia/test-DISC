-- Troca de chave pelo painel (aba Conexões › IA › "Trocar a chave"), pedido do dono em 11/12/2026.
-- O painel grava o pedido aqui; um script na VPS (cron, a cada minuto) lê a chave, apaga do banco na hora,
-- testa na Anthropic, cria o segredo novo no servidor e reinicia quem usa. A chave nunca volta para o navegador.
-- disc_interno não é exposto pela API: só as duas funções abaixo, e só para administrador.

create schema if not exists disc_interno;

create table if not exists disc_interno.troca_chave (
  id           bigserial primary key,
  servico      text not null check (servico in ('ia')),
  chave        text,
  estado       text not null default 'pedida' check (estado in ('pedida', 'aplicando', 'aplicada', 'recusada', 'erro')),
  mensagem     text,
  pedido_por   uuid,
  pedido_em    timestamptz not null default now(),
  concluido_em timestamptz
);
revoke all on disc_interno.troca_chave from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on disc_interno.troca_chave from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on disc_interno.troca_chave from authenticated'; end if;
end $$;

create or replace function public.chave_pedir(p_servico text, p_chave text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_chave text := btrim(coalesce(p_chave, ''));
  v_id bigint;
begin
  if not public.e_admin() then return jsonb_build_object('ok', false, 'erro', 'Sem permissão.'); end if;
  if p_servico is distinct from 'ia' then return jsonb_build_object('ok', false, 'erro', 'Serviço desconhecido.'); end if;
  if v_chave !~ '^sk-ant-[A-Za-z0-9_-]{20,250}$' then
    return jsonb_build_object('ok', false, 'erro', 'Isso não parece uma chave da Anthropic: ela começa com sk-ant-.');
  end if;
  if exists (select 1 from disc_interno.troca_chave
             where estado in ('pedida', 'aplicando') and pedido_em > now() - interval '10 minutes') then
    return jsonb_build_object('ok', false, 'erro', 'Já tem uma troca em andamento. Espere uns 2 minutos.');
  end if;
  -- Pedido antigo que o servidor nunca aplicou: some com a chave dele.
  update disc_interno.troca_chave set chave = null, estado = 'erro', mensagem = 'O servidor não aplicou a tempo.', concluido_em = now()
   where estado in ('pedida', 'aplicando');
  insert into disc_interno.troca_chave (servico, chave, pedido_por) values (p_servico, v_chave, auth.uid()) returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.chave_estado(p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r record;
begin
  if not public.e_admin() then return jsonb_build_object('ok', false, 'erro', 'Sem permissão.'); end if;
  select t.id, t.estado, t.mensagem, t.pedido_em, t.concluido_em into r
    from disc_interno.troca_chave t
   where (p_id is null and t.servico = 'ia') or t.id = p_id
   order by t.id desc limit 1;
  if not found then return jsonb_build_object('ok', true, 'estado', null); end if;
  return jsonb_build_object('ok', true, 'id', r.id, 'estado', r.estado, 'mensagem', r.mensagem,
    'pedidoEm', r.pedido_em, 'concluidoEm', r.concluido_em);
end $$;

revoke all on function public.chave_pedir(text, text) from public;
revoke all on function public.chave_estado(bigint) from public;
grant execute on function public.chave_pedir(text, text) to authenticated;
grant execute on function public.chave_estado(bigint) to authenticated;
revoke execute on function public.chave_pedir(text, text) from anon;
revoke execute on function public.chave_estado(bigint) from anon;
