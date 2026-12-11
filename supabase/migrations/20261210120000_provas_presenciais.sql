-- =============================================================================
-- Teste DISC — Provas presenciais (processo seletivo em sala) · Gestão sem Caos.
-- Roda DEPOIS de 20261005120000_disc.sql (usa public.e_admin). Independente das outras migrações.
-- Aditiva e idempotente: só cria o esquema provas_interno, tabelas, funções e políticas NOVAS. Nada existente é alterado
-- ou apagado (versao_banco() não muda).
--
-- Fluxo: o avaliador cria uma SESSÃO no painel (código curto de 6 letras → provas.html?s=<código> + QR code). A candidata
-- abre o link no celular, sem login, entra com nome completo + número do crachá e faz as provas ativas da sessão, uma
-- questão por tela. O relógio de cada prova fica AQUI (prazo gravado na abertura); resposta fora do prazo é recusada e a
-- prova fecha sozinha quando o tempo acaba. A nota das objetivas é calculada aqui; WhatsApp e redação (foto da folha)
-- são corrigidos por IA pela Edge Function "provas-corrigir" (chamada só pelo painel logado) e o avaliador ajusta a nota.
--
--   * public.provas_modelos     catálogo das provas (nome, tipo objetiva|aberta|redacao|disc, minutos, tema, mensagens,
--                               critérios da IA). Sem gabarito.
--   * public.provas_questoes    questões das objetivas COM GABARITO (coluna correta). O CONTEÚDO NÃO FICA NO REPOSITÓRIO
--                               (o repositório é público): é carregado à mão (scripts/montar-provas.mjs --saida <fora do
--                               repositório>, SQL Editor, apagar o arquivo). Gabarito nunca sai por função pública.
--   * public.provas_sessoes     sessões (código curto, vaga, data, provas ativas, código do processo DISC opcional, status).
--   * public.provas_tentativas  candidata na sessão (nome, crachá único na sessão, token de 64 hex guardado no aparelho dela).
--   * public.provas_feitas      prova aberta pela candidata: início, prazo, envio, acertos, nota automática e nota ajustada.
--   * public.provas_respostas   alternativa (objetiva) ou texto (aberta), por questão.
--   * public.provas_fotos       foto da redação (JPEG em base64, ~1400 px, até ~1,5 MB).
--   * public.provas_correcoes   correções da IA (nota 0–10, critérios, comentário, transcrição).
-- Funções públicas (anon): provas_sessao_publica, provas_entrar, provas_estado, provas_abrir, provas_responder,
--   provas_enviar_foto, provas_finalizar. Painel (authenticated + e_admin): provas_modelos_listar, provas_criar_sessao,
--   provas_listar_sessoes, provas_sessao_status, provas_excluir_sessao, provas_painel, provas_detalhe, provas_ajustar_nota,
--   provas_gravar_correcao.
-- Nota final de cada prova = nota ajustada pelo avaliador, senão a última correção da IA, senão a nota automática.
-- =============================================================================

create schema if not exists provas_interno;
revoke all on schema provas_interno from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema provas_interno from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema provas_interno from authenticated'; end if;
end $$;

-- -----------------------------------------------------------------------------
-- Tabelas
-- -----------------------------------------------------------------------------

create table if not exists public.provas_modelos (
  id         text primary key check (id ~ '^[a-z]{2,20}$'),
  nome       text not null check (char_length(btrim(nome)) between 1 and 80),
  tipo       text not null check (tipo in ('objetiva', 'aberta', 'redacao', 'disc')),
  minutos    int  not null check (minutos between 0 and 120),
  ordem      int  not null default 0 check (ordem between 0 and 999),
  tema       text not null default '' check (char_length(tema) <= 1000),
  mensagens  jsonb not null default '[]'::jsonb check (jsonb_typeof(mensagens) = 'array' and jsonb_array_length(mensagens) <= 5),
  criterios  jsonb not null default '[]'::jsonb check (jsonb_typeof(criterios) = 'array' and jsonb_array_length(criterios) <= 8),
  ativo      boolean not null default true
);

create table if not exists public.provas_questoes (
  modelo_id     text not null references public.provas_modelos (id) on delete cascade,
  ordem         int  not null check (ordem between 0 and 49),
  enunciado     text not null check (char_length(btrim(enunciado)) between 1 and 600),
  alternativas  jsonb not null check (jsonb_typeof(alternativas) = 'array' and jsonb_array_length(alternativas) = 4),
  correta       int  not null check (correta between 0 and 3),
  primary key (modelo_id, ordem)
);

create table if not exists public.provas_sessoes (
  id             uuid primary key default gen_random_uuid(),
  codigo         text not null unique check (codigo ~ '^[A-HJ-NP-Z2-9]{6}$'),
  nome           text not null check (char_length(btrim(nome)) between 1 and 120 and char_length(nome) <= 120),
  vaga           text not null default '' check (char_length(vaga) <= 120),
  data           date not null default current_date,
  provas         text[] not null check (cardinality(provas) between 1 and 12),
  disc_codigo    text not null default '' check (disc_codigo = '' or disc_codigo ~ '^([A-Z0-9]{4}|[A-Z0-9]{10})$'),
  status         text not null default 'aberta' check (status in ('aberta', 'encerrada')),
  max_candidatas int  not null default 200 check (max_candidatas between 1 and 500),
  criado_por     uuid,
  criado_em      timestamptz not null default now()
);
create index if not exists provas_sessoes_criado_idx on public.provas_sessoes (criado_em desc);

create table if not exists public.provas_tentativas (
  id         uuid primary key default gen_random_uuid(),
  sessao_id  uuid not null references public.provas_sessoes (id) on delete cascade,
  nome       text not null check (char_length(nome) between 3 and 120),
  cracha     text not null check (cracha ~ '^[0-9]{1,4}$'),
  token      text not null unique check (token ~ '^[0-9a-f]{64}$'),
  criado_em  timestamptz not null default now(),
  ultimo_em  timestamptz not null default now(),
  unique (sessao_id, cracha)
);

create table if not exists public.provas_feitas (
  tentativa_id   uuid not null references public.provas_tentativas (id) on delete cascade,
  modelo_id      text not null references public.provas_modelos (id),
  iniciada_em    timestamptz not null default now(),
  prazo          timestamptz,                -- null = sem relógio (Perfil DISC)
  enviada_em     timestamptz,
  fechada_por    text check (fechada_por in ('candidata', 'tempo', 'avaliador')),
  acertos        int check (acertos >= 0),
  total          int check (total >= 0),
  nota_auto      numeric(4,2) check (nota_auto between 0 and 10),
  nota_ajustada  numeric(4,2) check (nota_ajustada between 0 and 10),
  ajustada_por   uuid,
  ajustada_em    timestamptz,
  primary key (tentativa_id, modelo_id)
);
create index if not exists provas_feitas_modelo_idx on public.provas_feitas (modelo_id);

create table if not exists public.provas_respostas (
  tentativa_id   uuid not null,
  modelo_id      text not null,
  questao        int  not null check (questao between 0 and 49),
  alternativa    int  check (alternativa between 0 and 3),
  texto          text check (char_length(texto) <= 4000),
  atualizado_em  timestamptz not null default now(),
  primary key (tentativa_id, modelo_id, questao),
  foreign key (tentativa_id, modelo_id) references public.provas_feitas (tentativa_id, modelo_id) on delete cascade,
  check (alternativa is not null or texto is not null)
);

create table if not exists public.provas_fotos (
  tentativa_id  uuid not null,
  modelo_id     text not null,
  foto          text not null check (char_length(foto) between 100 and 2000000
                                     and left(foto, 23) = 'data:image/jpeg;base64,'
                                     and substr(foto, 24) ~ '^[A-Za-z0-9+/]+={0,2}$'),
  enviada_em    timestamptz not null default now(),
  primary key (tentativa_id, modelo_id),
  foreign key (tentativa_id, modelo_id) references public.provas_feitas (tentativa_id, modelo_id) on delete cascade
);

create table if not exists public.provas_correcoes (
  id            uuid primary key default gen_random_uuid(),
  tentativa_id  uuid not null,
  modelo_id     text not null,
  nota          numeric(4,2) not null check (nota between 0 and 10),
  criterios     jsonb not null default '[]'::jsonb check (jsonb_typeof(criterios) = 'array' and jsonb_array_length(criterios) <= 8),
  comentario    text not null default '' check (char_length(comentario) <= 2000),
  transcricao   text not null default '' check (char_length(transcricao) <= 8000),
  modelo_ia     text not null default '' check (char_length(modelo_ia) <= 60),
  criado_por    uuid,
  criado_em     timestamptz not null default now(),
  foreign key (tentativa_id, modelo_id) references public.provas_feitas (tentativa_id, modelo_id) on delete cascade
);
create index if not exists provas_correcoes_feita_idx on public.provas_correcoes (tentativa_id, modelo_id, criado_em desc);

-- Catálogo (sem gabarito; textos aprovados no protótipo). Nada é sobrescrito se já existir.
insert into public.provas_modelos (id, nome, tipo, minutos, ordem, tema, mensagens, criterios) values
  ('informatica', 'Informática básica', 'objetiva', 5, 1, '', '[]', '[]'),
  ('recepcao', 'Recepção básica', 'objetiva', 5, 2, '', '[]', '[]'),
  ('excel', 'Excel', 'objetiva', 5, 3, '', '[]', '[]'),
  ('matematica', 'Matemática básica', 'objetiva', 5, 4, '', '[]', '[]'),
  ('gerais', 'Conhecimentos gerais', 'objetiva', 5, 5, '', '[]', '[]'),
  ('whatsapp', 'Atendimento no WhatsApp', 'aberta', 10, 6, '',
   '["Oi, quanto custa o botox? Vi em outra clínica bem mais barato.", "Marquei amanhã às 15h mas não vou conseguir ir. Dá pra trocar?"]',
   '["Cordialidade", "Clareza", "Conduz ao agendamento", "Português"]'),
  ('redacao', 'Redação', 'redacao', 20, 7,
   'Uma paciente chega 25 minutos atrasada, irritada, e diz que ninguém confirmou o horário dela. A agenda da doutora está cheia. Escreva como você conduziria essa situação, do primeiro "bom dia" até a solução.',
   '[]', '["Empatia e postura", "Solução do problema", "Clareza e organização", "Português"]'),
  ('disc', 'Perfil DISC', 'disc', 0, 8, '', '[]', '[]')
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- Funções internas
-- -----------------------------------------------------------------------------

create or replace function provas_interno.erro(p_msg text, p_extra jsonb default '{}'::jsonb)
returns json language sql immutable set search_path = '' as $$
  select (jsonb_build_object('ok', false, 'erro', p_msg) || coalesce(p_extra, '{}'::jsonb))::json;
$$;

create or replace function provas_interno.iso(p timestamptz)
returns text language sql immutable set search_path = '' as $$
  select case when p is null then null else to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end;
$$;

create or replace function provas_interno.gerar_token()
returns text language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
$$;

create or replace function provas_interno.gerar_codigo()
returns text language plpgsql volatile set search_path = '' as $$
declare
  alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea;
  c text;
  i int;
  tentativa int := 0;
begin
  loop
    tentativa := tentativa + 1;
    bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    c := '';
    for i in 0..5 loop
      c := c || substr(alfabeto, (get_byte(bytes, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.provas_sessoes s where s.codigo = c);
    if tentativa > 20 then raise exception 'Não foi possível gerar o código da sessão.'; end if;
  end loop;
  return c;
end;
$$;

create or replace function provas_interno.restante(p_prazo timestamptz)
returns int language sql stable set search_path = '' as $$
  select case when p_prazo is null then null
              else greatest(0, ceil(extract(epoch from (p_prazo - now()))))::int end;
$$;

-- Acertos e nota automática (só objetivas): nota = acertos / total × 10, uma casa.
create or replace function provas_interno.calcular_nota(p_tentativa uuid, p_modelo text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_tipo text;
  v_total int;
  v_acertos int;
begin
  select m.tipo into v_tipo from public.provas_modelos m where m.id = p_modelo;
  if v_tipo is distinct from 'objetiva' then return; end if;
  select count(*) into v_total from public.provas_questoes q where q.modelo_id = p_modelo;
  select count(*) into v_acertos
    from public.provas_respostas r
    join public.provas_questoes q on q.modelo_id = r.modelo_id and q.ordem = r.questao
   where r.tentativa_id = p_tentativa and r.modelo_id = p_modelo and r.alternativa = q.correta;
  update public.provas_feitas f
     set acertos = v_acertos, total = v_total,
         nota_auto = case when v_total > 0 then round(v_acertos * 10.0 / v_total, 1) else null end
   where f.tentativa_id = p_tentativa and f.modelo_id = p_modelo;
end;
$$;

-- Fecha as provas com o tempo esgotado (envio = o próprio prazo) e calcula a nota.
create or replace function provas_interno.fechar_vencidas(p_tentativa uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  f record;
begin
  for f in
    update public.provas_feitas x
       set enviada_em = x.prazo, fechada_por = 'tempo'
     where x.tentativa_id = p_tentativa and x.enviada_em is null and x.prazo is not null and x.prazo <= now()
     returning x.tentativa_id, x.modelo_id
  loop
    perform provas_interno.calcular_nota(f.tentativa_id, f.modelo_id);
  end loop;
end;
$$;

-- Nota final: ajuste do avaliador > última correção da IA > nota automática.
create or replace function provas_interno.nota_ia(p_tentativa uuid, p_modelo text)
returns numeric language sql stable security definer set search_path = '' as $$
  select c.nota from public.provas_correcoes c
   where c.tentativa_id = p_tentativa and c.modelo_id = p_modelo
   order by c.criado_em desc limit 1;
$$;

create or replace function provas_interno.modelo_json(m public.provas_modelos)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', m.id, 'nome', m.nome, 'tipo', m.tipo, 'minutos', m.minutos, 'ordem', m.ordem,
    'questoes', case m.tipo when 'objetiva' then (select count(*) from public.provas_questoes q where q.modelo_id = m.id)
                            when 'aberta' then jsonb_array_length(m.mensagens) else 0 end);
$$;

create or replace function provas_interno.sessao_json(s public.provas_sessoes)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'codigo', s.codigo, 'nome', s.nome, 'vaga', s.vaga, 'data', to_char(s.data, 'YYYY-MM-DD'),
    'provas', to_jsonb(s.provas), 'discCodigo', s.disc_codigo, 'status', s.status, 'maxCandidatas', s.max_candidatas,
    'criadoEm', provas_interno.iso(s.criado_em),
    'candidatas', (select count(*) from public.provas_tentativas t where t.sessao_id = s.id));
$$;

-- Tentativa pelo token do aparelho (ou nada).
create or replace function provas_interno.tentativa(p_token text)
returns public.provas_tentativas language sql stable security definer set search_path = '' as $$
  select t.* from public.provas_tentativas t
   where t.token = lower(btrim(coalesce(p_token, ''))) and lower(btrim(coalesce(p_token, ''))) ~ '^[0-9a-f]{64}$'
   limit 1;
$$;

-- -----------------------------------------------------------------------------
-- Funções públicas (candidata, sem login). Nenhuma devolve gabarito, nota ou correção.
-- -----------------------------------------------------------------------------

create or replace function public.provas_sessao_publica(p_codigo text)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  s public.provas_sessoes;
begin
  select * into s from public.provas_sessoes x where x.codigo = upper(btrim(coalesce(p_codigo, ''))) and x.status = 'aberta';
  if not found then return provas_interno.erro('Sessão não encontrada ou encerrada. Confira o link com o avaliador.'); end if;
  return json_build_object('ok', true,
    'sessao', jsonb_build_object('codigo', s.codigo, 'nome', s.nome, 'vaga', s.vaga, 'data', to_char(s.data, 'YYYY-MM-DD')),
    'provas', coalesce((select jsonb_agg(provas_interno.modelo_json(m) order by m.ordem)
                          from public.provas_modelos m where m.id = any (s.provas)), '[]'::jsonb));
end;
$$;

create or replace function public.provas_entrar(p_codigo text, p_nome text, p_cracha text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  s public.provas_sessoes;
  t public.provas_tentativas;
  v_nome text := regexp_replace(btrim(coalesce(p_nome, '')), '\s+', ' ', 'g');
  v_cracha text := btrim(coalesce(p_cracha, ''));
begin
  select * into s from public.provas_sessoes x where x.codigo = upper(btrim(coalesce(p_codigo, ''))) and x.status = 'aberta';
  if not found then return provas_interno.erro('Sessão não encontrada ou encerrada. Confira o link com o avaliador.'); end if;
  if char_length(v_nome) < 3 or char_length(v_nome) > 120 or v_nome !~ '^\S+ \S' then
    return provas_interno.erro('Escreva nome e sobrenome.');
  end if;
  if v_cracha !~ '^[0-9]{1,4}$' then return provas_interno.erro('O crachá é um número (até 4 algarismos).'); end if;
  v_cracha := (v_cracha::int)::text;

  select * into t from public.provas_tentativas x where x.sessao_id = s.id and x.cracha = v_cracha;
  if found then
    if lower(t.nome) <> lower(v_nome) then
      return provas_interno.erro('Este crachá já está em uso nesta sessão. Fale com o avaliador.');
    end if;
    update public.provas_tentativas set ultimo_em = now() where id = t.id;
    return json_build_object('ok', true, 'token', t.token, 'nome', t.nome, 'cracha', t.cracha, 'retomada', true);
  end if;
  if (select count(*) from public.provas_tentativas x where x.sessao_id = s.id) >= s.max_candidatas then
    return provas_interno.erro('Esta sessão já está com todas as vagas preenchidas. Fale com o avaliador.');
  end if;
  insert into public.provas_tentativas (sessao_id, nome, cracha, token)
  values (s.id, v_nome, v_cracha, provas_interno.gerar_token())
  returning * into t;
  return json_build_object('ok', true, 'token', t.token, 'nome', t.nome, 'cracha', t.cracha);
exception when unique_violation then
  return provas_interno.erro('Este crachá acabou de ser usado. Tente de novo ou fale com o avaliador.');
end;
$$;

create or replace function public.provas_estado(p_token text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  s public.provas_sessoes;
begin
  t := provas_interno.tentativa(p_token);
  if t.id is null then return provas_interno.erro('Acesso não encontrado. Entre de novo com nome e crachá.', '{"semAcesso": true}'); end if;
  select * into s from public.provas_sessoes x where x.id = t.sessao_id;
  perform provas_interno.fechar_vencidas(t.id);
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  return json_build_object('ok', true, 'nome', t.nome, 'cracha', t.cracha,
    'sessao', jsonb_build_object('codigo', s.codigo, 'nome', s.nome, 'vaga', s.vaga, 'status', s.status),
    'discCodigo', s.disc_codigo,
    'provas', coalesce((
      select jsonb_agg(provas_interno.modelo_json(m) || jsonb_build_object(
               'status', case when f.tentativa_id is null then 'nova' when f.enviada_em is null then 'andamento' else 'enviada' end,
               'restante', case when f.enviada_em is null then provas_interno.restante(f.prazo) end)
             order by m.ordem)
        from public.provas_modelos m
        left join public.provas_feitas f on f.tentativa_id = t.id and f.modelo_id = m.id
       where m.id = any (s.provas)), '[]'::jsonb));
end;
$$;

create or replace function public.provas_abrir(p_token text, p_modelo text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  s public.provas_sessoes;
  m public.provas_modelos;
  f public.provas_feitas;
begin
  t := provas_interno.tentativa(p_token);
  if t.id is null then return provas_interno.erro('Acesso não encontrado. Entre de novo com nome e crachá.', '{"semAcesso": true}'); end if;
  select * into s from public.provas_sessoes x where x.id = t.sessao_id;
  select * into m from public.provas_modelos x where x.id = p_modelo;
  if m.id is null or not (m.id = any (s.provas)) then return provas_interno.erro('Prova não encontrada nesta sessão.'); end if;
  perform provas_interno.fechar_vencidas(t.id);
  select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id;
  if f.tentativa_id is not null and f.enviada_em is not null then
    return provas_interno.erro('Esta prova já foi enviada.', '{"enviada": true}');
  end if;
  if f.tentativa_id is null then
    if s.status <> 'aberta' then return provas_interno.erro('A sessão foi encerrada pelo avaliador.', '{"encerrada": true}'); end if;
    insert into public.provas_feitas (tentativa_id, modelo_id, prazo)
    values (t.id, m.id, case when m.minutos > 0 then now() + make_interval(mins => m.minutos) end)
    on conflict (tentativa_id, modelo_id) do nothing;
    select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id;
  end if;
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  return json_build_object('ok', true, 'prova', provas_interno.modelo_json(m) || jsonb_build_object(
    'restante', provas_interno.restante(f.prazo),
    'tema', m.tema,
    'mensagens', m.mensagens,
    'discCodigo', case when m.tipo = 'disc' then s.disc_codigo end,
    'questoesLista', coalesce((select jsonb_agg(jsonb_build_object('enunciado', q.enunciado, 'alternativas', q.alternativas) order by q.ordem)
                                 from public.provas_questoes q where q.modelo_id = m.id), '[]'::jsonb),
    'respostas', coalesce((select jsonb_object_agg(r.questao::text, r.alternativa) from public.provas_respostas r
                            where r.tentativa_id = t.id and r.modelo_id = m.id and r.alternativa is not null), '{}'::jsonb),
    'textos', coalesce((select jsonb_object_agg(r.questao::text, r.texto) from public.provas_respostas r
                         where r.tentativa_id = t.id and r.modelo_id = m.id and r.texto is not null), '{}'::jsonb),
    'temFoto', exists (select 1 from public.provas_fotos p where p.tentativa_id = t.id and p.modelo_id = m.id)));
end;
$$;

-- Confere se a prova aceita resposta agora (aberta, dentro do prazo + 5 s de folga de rede). Devolve null se pode.
create or replace function provas_interno.pode_responder(t public.provas_tentativas, p_modelo text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  f public.provas_feitas;
begin
  if t.id is null then return provas_interno.erro('Acesso não encontrado. Entre de novo com nome e crachá.', '{"semAcesso": true}'); end if;
  select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = p_modelo;
  if f.tentativa_id is null then return provas_interno.erro('Abra a prova antes de responder.'); end if;
  if f.enviada_em is not null then return provas_interno.erro('Esta prova já foi enviada.', '{"enviada": true}'); end if;
  if f.prazo is not null and now() > f.prazo + interval '5 seconds' then
    perform provas_interno.fechar_vencidas(t.id);
    return provas_interno.erro('O tempo desta prova acabou.', '{"enviada": true, "tempo": true}');
  end if;
  return null;
end;
$$;

create or replace function public.provas_responder(p_token text, p_modelo text, p_questao int, p_alternativa int, p_texto text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  m public.provas_modelos;
  bloqueio json;
  v_max int;
  f public.provas_feitas;
begin
  t := provas_interno.tentativa(p_token);
  bloqueio := provas_interno.pode_responder(t, p_modelo);
  if bloqueio is not null then return bloqueio; end if;
  select * into m from public.provas_modelos x where x.id = p_modelo;
  if m.tipo = 'objetiva' then
    select count(*) into v_max from public.provas_questoes q where q.modelo_id = m.id;
    if p_questao is null or p_questao < 0 or p_questao >= v_max then return provas_interno.erro('Questão inválida.'); end if;
    if p_alternativa is null or p_alternativa not between 0 and 3 then return provas_interno.erro('Alternativa inválida.'); end if;
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (t.id, m.id, p_questao, p_alternativa, null, now())
    on conflict (tentativa_id, modelo_id, questao) do update set alternativa = excluded.alternativa, atualizado_em = now();
  elsif m.tipo = 'aberta' then
    v_max := jsonb_array_length(m.mensagens);
    if p_questao is null or p_questao < 0 or p_questao >= v_max then return provas_interno.erro('Questão inválida.'); end if;
    if p_texto is null or char_length(p_texto) > 4000 then return provas_interno.erro('Resposta grande demais (até 4.000 letras).'); end if;
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (t.id, m.id, p_questao, null, p_texto, now())
    on conflict (tentativa_id, modelo_id, questao) do update set texto = excluded.texto, atualizado_em = now();
  else
    return provas_interno.erro('Esta prova não tem questões para responder.');
  end if;
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id;
  return json_build_object('ok', true, 'restante', provas_interno.restante(f.prazo));
end;
$$;

create or replace function public.provas_enviar_foto(p_token text, p_modelo text, p_foto text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  bloqueio json;
begin
  t := provas_interno.tentativa(p_token);
  bloqueio := provas_interno.pode_responder(t, p_modelo);
  if bloqueio is not null then return bloqueio; end if;
  if (select x.tipo from public.provas_modelos x where x.id = p_modelo) <> 'redacao' then
    return provas_interno.erro('Esta prova não recebe foto.');
  end if;
  if p_foto is null or char_length(p_foto) > 2000000 or left(p_foto, 23) <> 'data:image/jpeg;base64,'
     or char_length(p_foto) < 100 or substr(p_foto, 24) !~ '^[A-Za-z0-9+/]+={0,2}$' then
    return provas_interno.erro('Foto inválida ou grande demais. Tire a foto de novo.');
  end if;
  insert into public.provas_fotos (tentativa_id, modelo_id, foto, enviada_em) values (t.id, p_modelo, p_foto, now())
  on conflict (tentativa_id, modelo_id) do update set foto = excluded.foto, enviada_em = now();
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  return json_build_object('ok', true);
end;
$$;

create or replace function public.provas_finalizar(p_token text, p_modelo text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  f public.provas_feitas;
  v_tipo text;
begin
  t := provas_interno.tentativa(p_token);
  if t.id is null then return provas_interno.erro('Acesso não encontrado. Entre de novo com nome e crachá.', '{"semAcesso": true}'); end if;
  perform provas_interno.fechar_vencidas(t.id);
  select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = p_modelo;
  if f.tentativa_id is null then return provas_interno.erro('Abra a prova antes de enviar.'); end if;
  if f.enviada_em is not null then return json_build_object('ok', true, 'jaEnviada', true); end if;
  select x.tipo into v_tipo from public.provas_modelos x where x.id = p_modelo;
  if v_tipo = 'redacao' and not exists (select 1 from public.provas_fotos p where p.tentativa_id = t.id and p.modelo_id = p_modelo) then
    return provas_interno.erro('Tire a foto da folha antes de enviar.');
  end if;
  update public.provas_feitas set enviada_em = now(), fechada_por = 'candidata'
   where tentativa_id = t.id and modelo_id = p_modelo;
  perform provas_interno.calcular_nota(t.id, p_modelo);
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  return json_build_object('ok', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Painel do avaliador (só a equipe: public.e_admin())
-- -----------------------------------------------------------------------------

create or replace function public.provas_modelos_listar()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  return json_build_object('ok', true, 'modelos', coalesce((
    select jsonb_agg(provas_interno.modelo_json(m) || jsonb_build_object('tema', m.tema, 'mensagens', m.mensagens, 'criterios', m.criterios)
                     order by m.ordem)
      from public.provas_modelos m where m.ativo), '[]'::jsonb));
end;
$$;

create or replace function public.provas_criar_sessao(p_dados jsonb)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_nome text := btrim(coalesce(p_dados ->> 'nome', ''));
  v_vaga text := btrim(coalesce(p_dados ->> 'vaga', ''));
  v_disc text := upper(btrim(coalesce(p_dados ->> 'discCodigo', '')));
  v_data date;
  v_provas text[];
  s public.provas_sessoes;
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  if char_length(v_nome) < 1 or char_length(v_nome) > 120 then return provas_interno.erro('Informe o nome da sessão (até 120 letras).'); end if;
  if char_length(v_vaga) > 120 then return provas_interno.erro('Vaga com até 120 letras.'); end if;
  if v_disc <> '' and v_disc !~ '^([A-Z0-9]{4}|[A-Z0-9]{10})$' then return provas_interno.erro('Código do processo DISC inválido.'); end if;
  begin
    v_data := coalesce(nullif(p_dados ->> 'data', '')::date, current_date);
  exception when others then return provas_interno.erro('Data inválida.');
  end;
  if jsonb_typeof(p_dados -> 'provas') <> 'array' then return provas_interno.erro('Escolha as provas da sessão.'); end if;
  select array_agg(m.id order by m.ordem) into v_provas
    from public.provas_modelos m
   where m.ativo and m.id in (select jsonb_array_elements_text(p_dados -> 'provas'));
  if v_provas is null or cardinality(v_provas) < 1 then return provas_interno.erro('Escolha ao menos uma prova.'); end if;
  insert into public.provas_sessoes (codigo, nome, vaga, data, provas, disc_codigo, criado_por)
  values (provas_interno.gerar_codigo(), v_nome, v_vaga, v_data, v_provas, v_disc, auth.uid())
  returning * into s;
  return json_build_object('ok', true, 'sessao', provas_interno.sessao_json(s));
end;
$$;

create or replace function public.provas_listar_sessoes()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  return json_build_object('ok', true, 'sessoes', coalesce((
    select jsonb_agg(provas_interno.sessao_json(s) order by s.criado_em desc)
      from (select * from public.provas_sessoes order by criado_em desc limit 200) s), '[]'::jsonb));
end;
$$;

create or replace function public.provas_sessao_status(p_sessao uuid, p_status text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  s public.provas_sessoes;
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  if p_status not in ('aberta', 'encerrada') then return provas_interno.erro('Situação inválida.'); end if;
  update public.provas_sessoes set status = p_status where id = p_sessao returning * into s;
  if s.id is null then return provas_interno.erro('Sessão não encontrada.'); end if;
  return json_build_object('ok', true, 'sessao', provas_interno.sessao_json(s));
end;
$$;

create or replace function public.provas_excluir_sessao(p_sessao uuid)
returns json language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  delete from public.provas_sessoes where id = p_sessao;
  if not found then return provas_interno.erro('Sessão não encontrada.'); end if;
  return json_build_object('ok', true, 'id', p_sessao);
end;
$$;

create or replace function public.provas_painel(p_sessao uuid)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  s public.provas_sessoes;
  t record;
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  select * into s from public.provas_sessoes x where x.id = p_sessao;
  if s.id is null then return provas_interno.erro('Sessão não encontrada.'); end if;
  for t in select x.id from public.provas_tentativas x where x.sessao_id = s.id loop
    perform provas_interno.fechar_vencidas(t.id);
  end loop;
  return json_build_object('ok', true, 'sessao', provas_interno.sessao_json(s),
    'provas', coalesce((select jsonb_agg(provas_interno.modelo_json(m) order by m.ordem)
                          from public.provas_modelos m where m.id = any (s.provas)), '[]'::jsonb),
    'tentativas', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'nome', x.nome, 'cracha', x.cracha,
               'criadoEm', provas_interno.iso(x.criado_em), 'ultimoEm', provas_interno.iso(x.ultimo_em),
               'atual', (select f.modelo_id from public.provas_feitas f
                          where f.tentativa_id = x.id and f.enviada_em is null order by f.iniciada_em desc limit 1),
               'provas', coalesce((
                 select jsonb_object_agg(f.modelo_id, jsonb_build_object(
                          'status', case when f.enviada_em is null then 'andamento' else 'enviada' end,
                          'restante', case when f.enviada_em is null then provas_interno.restante(f.prazo) end,
                          'fechadaPor', f.fechada_por, 'acertos', f.acertos, 'total', f.total,
                          'notaAuto', f.nota_auto, 'notaIa', provas_interno.nota_ia(f.tentativa_id, f.modelo_id),
                          'notaAjustada', f.nota_ajustada,
                          'nota', coalesce(f.nota_ajustada, provas_interno.nota_ia(f.tentativa_id, f.modelo_id), f.nota_auto)))
                   from public.provas_feitas f where f.tentativa_id = x.id), '{}'::jsonb))
             order by (case when x.cracha ~ '^[0-9]+$' then x.cracha::int end), x.nome)
        from public.provas_tentativas x where x.sessao_id = s.id), '[]'::jsonb));
end;
$$;

create or replace function public.provas_detalhe(p_tentativa uuid, p_modelo text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  m public.provas_modelos;
  f public.provas_feitas;
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  select * into t from public.provas_tentativas x where x.id = p_tentativa;
  if t.id is null then return provas_interno.erro('Candidata não encontrada.'); end if;
  select * into m from public.provas_modelos x where x.id = p_modelo;
  if m.id is null then return provas_interno.erro('Prova não encontrada.'); end if;
  perform provas_interno.fechar_vencidas(t.id);
  select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id;
  return json_build_object('ok', true,
    'tentativa', jsonb_build_object('id', t.id, 'nome', t.nome, 'cracha', t.cracha),
    'modelo', provas_interno.modelo_json(m) || jsonb_build_object('tema', m.tema, 'mensagens', m.mensagens, 'criterios', m.criterios),
    'feita', case when f.tentativa_id is null then null else jsonb_build_object(
      'status', case when f.enviada_em is null then 'andamento' else 'enviada' end,
      'iniciadaEm', provas_interno.iso(f.iniciada_em), 'enviadaEm', provas_interno.iso(f.enviada_em),
      'fechadaPor', f.fechada_por, 'acertos', f.acertos, 'total', f.total, 'notaAuto', f.nota_auto,
      'notaIa', provas_interno.nota_ia(f.tentativa_id, f.modelo_id), 'notaAjustada', f.nota_ajustada,
      'nota', coalesce(f.nota_ajustada, provas_interno.nota_ia(f.tentativa_id, f.modelo_id), f.nota_auto)) end,
    'questoes', coalesce((select jsonb_agg(jsonb_build_object('enunciado', q.enunciado, 'alternativas', q.alternativas,
                            'correta', q.correta, 'resposta', r.alternativa) order by q.ordem)
                            from public.provas_questoes q
                            left join public.provas_respostas r on r.tentativa_id = t.id and r.modelo_id = q.modelo_id and r.questao = q.ordem
                           where q.modelo_id = m.id), '[]'::jsonb),
    'textos', coalesce((select jsonb_object_agg(r.questao::text, r.texto) from public.provas_respostas r
                         where r.tentativa_id = t.id and r.modelo_id = m.id and r.texto is not null), '{}'::jsonb),
    'foto', (select p.foto from public.provas_fotos p where p.tentativa_id = t.id and p.modelo_id = m.id),
    'correcoes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nota', c.nota, 'criterios', c.criterios,
                             'comentario', c.comentario, 'transcricao', c.transcricao, 'modeloIa', c.modelo_ia,
                             'criadoEm', provas_interno.iso(c.criado_em)) order by c.criado_em desc)
                             from public.provas_correcoes c where c.tentativa_id = t.id and c.modelo_id = m.id), '[]'::jsonb));
end;
$$;

create or replace function public.provas_ajustar_nota(p_tentativa uuid, p_modelo text, p_nota numeric)
returns json language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  if p_nota is not null and (p_nota < 0 or p_nota > 10) then return provas_interno.erro('A nota vai de 0 a 10.'); end if;
  update public.provas_feitas
     set nota_ajustada = round(p_nota, 1), ajustada_por = case when p_nota is null then null else auth.uid() end,
         ajustada_em = case when p_nota is null then null else now() end
   where tentativa_id = p_tentativa and modelo_id = p_modelo;
  if not found then return provas_interno.erro('A candidata ainda não abriu esta prova.'); end if;
  return json_build_object('ok', true, 'notaAjustada', round(p_nota, 1));
end;
$$;

-- Grava a correção da IA (a Edge Function "provas-corrigir" chama com o JWT do avaliador logado).
create or replace function public.provas_gravar_correcao(p_tentativa uuid, p_modelo text, p_correcao jsonb)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_nota numeric;
  v_crit jsonb;
  v_id uuid;
begin
  if not public.e_admin() then return provas_interno.erro('Sem permissão.'); end if;
  if not exists (select 1 from public.provas_feitas f where f.tentativa_id = p_tentativa and f.modelo_id = p_modelo) then
    return provas_interno.erro('A candidata ainda não abriu esta prova.');
  end if;
  if (select m.tipo from public.provas_modelos m where m.id = p_modelo) not in ('aberta', 'redacao') then
    return provas_interno.erro('Só WhatsApp e redação são corrigidos por IA.');
  end if;
  begin
    v_nota := round((p_correcao ->> 'nota')::numeric, 1);
  exception when others then return provas_interno.erro('Nota da correção inválida.');
  end;
  if v_nota is null or v_nota < 0 or v_nota > 10 then return provas_interno.erro('Nota da correção inválida.'); end if;
  v_crit := coalesce(p_correcao -> 'criterios', '[]'::jsonb);
  if jsonb_typeof(v_crit) <> 'array' or jsonb_array_length(v_crit) > 8 then v_crit := '[]'::jsonb; end if;
  insert into public.provas_correcoes (tentativa_id, modelo_id, nota, criterios, comentario, transcricao, modelo_ia, criado_por)
  values (p_tentativa, p_modelo, v_nota, v_crit,
          left(coalesce(p_correcao ->> 'comentario', ''), 2000), left(coalesce(p_correcao ->> 'transcricao', ''), 8000),
          left(coalesce(p_correcao ->> 'modeloIa', ''), 60), auth.uid())
  returning id into v_id;
  return json_build_object('ok', true, 'id', v_id, 'nota', v_nota);
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS e permissões: tabelas só para a equipe (leitura); escrita só pelas funções.
-- -----------------------------------------------------------------------------

alter table public.provas_modelos enable row level security;
alter table public.provas_questoes enable row level security;
alter table public.provas_sessoes enable row level security;
alter table public.provas_tentativas enable row level security;
alter table public.provas_feitas enable row level security;
alter table public.provas_respostas enable row level security;
alter table public.provas_fotos enable row level security;
alter table public.provas_correcoes enable row level security;

drop policy if exists provas_modelos_equipe on public.provas_modelos;
create policy provas_modelos_equipe on public.provas_modelos for select to authenticated using (public.e_admin());
drop policy if exists provas_questoes_equipe on public.provas_questoes;
create policy provas_questoes_equipe on public.provas_questoes for select to authenticated using (public.e_admin());
drop policy if exists provas_sessoes_equipe on public.provas_sessoes;
create policy provas_sessoes_equipe on public.provas_sessoes for select to authenticated using (public.e_admin());
drop policy if exists provas_tentativas_equipe on public.provas_tentativas;
create policy provas_tentativas_equipe on public.provas_tentativas for select to authenticated using (public.e_admin());
drop policy if exists provas_feitas_equipe on public.provas_feitas;
create policy provas_feitas_equipe on public.provas_feitas for select to authenticated using (public.e_admin());
drop policy if exists provas_respostas_equipe on public.provas_respostas;
create policy provas_respostas_equipe on public.provas_respostas for select to authenticated using (public.e_admin());
drop policy if exists provas_fotos_equipe on public.provas_fotos;
create policy provas_fotos_equipe on public.provas_fotos for select to authenticated using (public.e_admin());
drop policy if exists provas_correcoes_equipe on public.provas_correcoes;
create policy provas_correcoes_equipe on public.provas_correcoes for select to authenticated using (public.e_admin());

revoke all on public.provas_modelos, public.provas_questoes, public.provas_sessoes, public.provas_tentativas,
  public.provas_feitas, public.provas_respostas, public.provas_fotos, public.provas_correcoes from public;
revoke all on all functions in schema provas_interno from public;
revoke all on function public.provas_sessao_publica(text), public.provas_entrar(text, text, text), public.provas_estado(text),
  public.provas_abrir(text, text), public.provas_responder(text, text, int, int, text), public.provas_enviar_foto(text, text, text),
  public.provas_finalizar(text, text), public.provas_modelos_listar(), public.provas_criar_sessao(jsonb),
  public.provas_listar_sessoes(), public.provas_sessao_status(uuid, text), public.provas_excluir_sessao(uuid),
  public.provas_painel(uuid), public.provas_detalhe(uuid, text), public.provas_ajustar_nota(uuid, text, numeric),
  public.provas_gravar_correcao(uuid, text, jsonb) from public;

do $$
declare
  papel text;
begin
  foreach papel in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = papel) then
      execute format('revoke all on public.provas_modelos, public.provas_questoes, public.provas_sessoes, public.provas_tentativas, '
        'public.provas_feitas, public.provas_respostas, public.provas_fotos, public.provas_correcoes from %I', papel);
      execute format('revoke all on all functions in schema provas_interno from %I', papel);
      execute format('revoke all on function public.provas_modelos_listar(), public.provas_criar_sessao(jsonb), '
        'public.provas_listar_sessoes(), public.provas_sessao_status(uuid, text), public.provas_excluir_sessao(uuid), '
        'public.provas_painel(uuid), public.provas_detalhe(uuid, text), public.provas_ajustar_nota(uuid, text, numeric), '
        'public.provas_gravar_correcao(uuid, text, jsonb) from %I', papel);
      -- Públicas: a candidata não tem login.
      execute format('grant execute on function public.provas_sessao_publica(text), public.provas_entrar(text, text, text), '
        'public.provas_estado(text), public.provas_abrir(text, text), public.provas_responder(text, text, int, int, text), '
        'public.provas_enviar_foto(text, text, text), public.provas_finalizar(text, text) to %I', papel);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on public.provas_modelos, public.provas_questoes, public.provas_sessoes, public.provas_tentativas,
      public.provas_feitas, public.provas_respostas, public.provas_fotos, public.provas_correcoes to authenticated;
    grant execute on function public.provas_modelos_listar(), public.provas_criar_sessao(jsonb),
      public.provas_listar_sessoes(), public.provas_sessao_status(uuid, text), public.provas_excluir_sessao(uuid),
      public.provas_painel(uuid), public.provas_detalhe(uuid, text), public.provas_ajustar_nota(uuid, text, numeric),
      public.provas_gravar_correcao(uuid, text, jsonb) to authenticated;
  end if;
end $$;

-- O PostgREST relê o esquema.
notify pgrst, 'reload schema';
