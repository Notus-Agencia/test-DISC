-- Provas presenciais, revisão de 11/12/2026 (pedido do dono): na "Simulação com paciente" a PACIENTE passa a ser uma IA
-- que conversa de verdade dentro dos cenários. O roteiro vira ETAPAS obrigatórias (iguais para todas as candidatas, para
-- a comparação continuar justa); a IA só escolhe as palavras e reage ao tom da resposta anterior.
--   * provas_simulacao_msgs: cada mensagem que a paciente mandou (texto da IA ou o texto fixo da etapa), para a correção
--     e o painel verem a conversa inteira.
--   * A 1ª mensagem de cada cenário é o texto fixo da etapa. As outras: Edge Function provas-paciente (anônima, validada
--     pelo token da tentativa) lê o contexto, chama a IA e grava. Se a IA falhar ou demorar mais de 30 s, o banco usa o
--     texto fixo da etapa: a prova NUNCA trava.
--   * O relógio de 2 min de cada resposta conta a partir da chegada da mensagem da paciente (só a parte da candidata).
--   * provas_paciente_contexto / provas_paciente_gravar: SÓ a service_role (a função) chama; a candidata não grava
--     mensagem da paciente nem lê persona/etapas.
-- Persona e etapas ficam em provas_modelos.mensagens (chaves "persona" e "etapa"), carregadas da cópia privada; o
-- repositório é público e não tem o conteúdo dos cenários. Idempotente.

create table if not exists public.provas_simulacao_msgs (
  tentativa_id  uuid not null,
  modelo_id     text not null,
  questao       int  not null check (questao between 0 and 11),
  texto         text not null check (char_length(texto) between 1 and 1000),
  origem        text not null default 'fixa' check (origem in ('fixa', 'ia')),
  criado_em     timestamptz not null default now(),
  primary key (tentativa_id, modelo_id, questao),
  foreign key (tentativa_id, modelo_id) references public.provas_feitas (tentativa_id, modelo_id) on delete cascade
);
alter table public.provas_simulacao_msgs enable row level security;
drop policy if exists provas_simulacao_msgs_equipe on public.provas_simulacao_msgs;
create policy provas_simulacao_msgs_equipe on public.provas_simulacao_msgs for select to authenticated using (public.e_admin());
revoke all on public.provas_simulacao_msgs from public;

-- 8 respostas de até 2 min + o tempo da paciente escrever: teto de 20 min (o relógio de cada resposta é que manda).
update public.provas_modelos set minutos = 20 where id = 'simulacao';

-- A mensagem k abre um cenário (é sempre o texto fixo da etapa, sem IA)?
create or replace function provas_interno.simulacao_abre_cenario(p_msgs jsonb, p_k int)
returns boolean language sql immutable set search_path = '' as $$
  select p_k = 0 or coalesce(p_msgs -> p_k ->> 'cenario', '') is distinct from coalesce(p_msgs -> (p_k - 1) ->> 'cenario', '');
$$;

-- Conversa que a candidata já viu: [{cenario, texto}] na ordem.
create or replace function provas_interno.simulacao_conversa(p_tentativa uuid, p_modelo text, p_msgs jsonb)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('cenario', p_msgs -> s.questao ->> 'cenario', 'texto', s.texto) order by s.questao), '[]'::jsonb)
    from public.provas_simulacao_msgs s where s.tentativa_id = p_tentativa and s.modelo_id = p_modelo;
$$;

-- n = respostas dadas; prazo = até quando vale a resposta da mensagem n (null: a paciente ainda está escrevendo, ou acabou).
-- Põe a mensagem fixa da etapa quando ela abre o cenário ou quando a IA passou de 30 s, e preenche "sem resposta" quando
-- a candidata deixou o relógio acabar (com 15 s de folga para a rede).
create or replace function provas_interno.simulacao_avancar(p_tentativa uuid, p_modelo text, out n int, out prazo timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_msgs jsonb;
  v_total int;
  v_ultima timestamptz;
  v_chegou timestamptz;
begin
  select m.mensagens into v_msgs from public.provas_modelos m where m.id = p_modelo;
  v_total := coalesce(jsonb_array_length(v_msgs), 0);
  select count(*), max(r.atualizado_em) into n, v_ultima from public.provas_respostas r
   where r.tentativa_id = p_tentativa and r.modelo_id = p_modelo;
  if v_ultima is null then
    select f.iniciada_em into v_ultima from public.provas_feitas f where f.tentativa_id = p_tentativa and f.modelo_id = p_modelo;
  end if;
  prazo := null;
  loop
    exit when n >= v_total;
    select s.criado_em into v_chegou from public.provas_simulacao_msgs s
     where s.tentativa_id = p_tentativa and s.modelo_id = p_modelo and s.questao = n;
    if v_chegou is null then
      if provas_interno.simulacao_abre_cenario(v_msgs, n) then
        v_chegou := v_ultima;
      elsif now() > v_ultima + interval '30 seconds' then
        v_chegou := v_ultima + interval '30 seconds';
      else
        exit; -- a paciente (IA) ainda está escrevendo
      end if;
      insert into public.provas_simulacao_msgs (tentativa_id, modelo_id, questao, texto, origem, criado_em)
      values (p_tentativa, p_modelo, n, coalesce(nullif(btrim(v_msgs -> n ->> 'texto'), ''), '…'), 'fixa', v_chegou)
      on conflict (tentativa_id, modelo_id, questao) do nothing;
      select s.criado_em into v_chegou from public.provas_simulacao_msgs s
       where s.tentativa_id = p_tentativa and s.modelo_id = p_modelo and s.questao = n;
    end if;
    prazo := v_chegou + interval '2 minutes';
    exit when now() <= prazo + interval '15 seconds';
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (p_tentativa, p_modelo, n, null, '(sem resposta: o tempo da mensagem acabou)', prazo)
    on conflict (tentativa_id, modelo_id, questao) do nothing;
    v_ultima := prazo;
    n := n + 1;
    prazo := null;
  end loop;
end;
$$;

create or replace function public.provas_abrir(p_token text, p_modelo text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  s public.provas_sessoes;
  m public.provas_modelos;
  f public.provas_feitas;
  v_msgs jsonb;
  v_restante_msg int;
  v_pendente boolean;
  sim record;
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
  v_msgs := m.mensagens;
  if m.tipo = 'simulacao' then
    select * into sim from provas_interno.simulacao_avancar(t.id, m.id);
    -- Só as mensagens que a paciente já mandou (texto da IA ou o da etapa); persona e etapas nunca saem.
    v_msgs := provas_interno.simulacao_conversa(t.id, m.id, m.mensagens);
    v_restante_msg := provas_interno.restante(sim.prazo);
    v_pendente := sim.n < jsonb_array_length(m.mensagens) and sim.prazo is null;
  end if;
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  return json_build_object('ok', true, 'prova', provas_interno.modelo_json(m) || jsonb_build_object(
    'restante', provas_interno.restante(f.prazo),
    'restanteMensagem', v_restante_msg,
    'pendente', v_pendente,
    'tema', m.tema,
    'mensagens', v_msgs,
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

-- p_texto: no julgamento diz qual marcação é ('mais' ou 'menos'); na simulação é a resposta da mensagem atual.

create or replace function public.provas_responder(p_token text, p_modelo text, p_questao int, p_alternativa int, p_texto text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  m public.provas_modelos;
  bloqueio json;
  v_max int;
  v_slot int;
  v_outro int;
  f public.provas_feitas;
  sim record;
  v_txt text;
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
  elsif m.tipo = 'julgamento' then
    select count(*) into v_max from public.provas_questoes q where q.modelo_id = m.id;
    if p_questao is null or p_questao < 0 or p_questao >= v_max then return provas_interno.erro('Questão inválida.'); end if;
    if p_alternativa is null or p_alternativa not between 0 and 3 then return provas_interno.erro('Alternativa inválida.'); end if;
    if coalesce(p_texto, 'mais') not in ('mais', 'menos') then return provas_interno.erro('Marque a mais ou a menos eficaz.'); end if;
    v_slot := case when p_texto = 'menos' then p_questao + 20 else p_questao end;
    v_outro := case when p_texto = 'menos' then p_questao else p_questao + 20 end;
    -- A mesma opção não pode ser a mais e a menos eficaz: a marcação nova vale e a outra sai.
    delete from public.provas_respostas r
     where r.tentativa_id = t.id and r.modelo_id = m.id and r.questao = v_outro and r.alternativa = p_alternativa;
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (t.id, m.id, v_slot, p_alternativa, null, now())
    on conflict (tentativa_id, modelo_id, questao) do update set alternativa = excluded.alternativa, atualizado_em = now();
  elsif m.tipo = 'aberta' then
    v_max := jsonb_array_length(m.mensagens);
    if p_questao is null or p_questao < 0 or p_questao >= v_max then return provas_interno.erro('Questão inválida.'); end if;
    if p_texto is null or char_length(p_texto) > 4000 then return provas_interno.erro('Resposta grande demais (até 4.000 letras).'); end if;
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (t.id, m.id, p_questao, null, p_texto, now())
    on conflict (tentativa_id, modelo_id, questao) do update set texto = excluded.texto, atualizado_em = now();
  elsif m.tipo = 'simulacao' then
    v_max := jsonb_array_length(m.mensagens);
    select * into sim from provas_interno.simulacao_avancar(t.id, m.id);
    if p_questao is null or p_questao < 0 or p_questao >= v_max then return provas_interno.erro('Questão inválida.'); end if;
    if p_questao < sim.n then return provas_interno.erro('Esta mensagem já foi respondida.', '{"jaRespondida": true}'); end if;
    if p_questao > sim.n then return provas_interno.erro('Responda a mensagem atual primeiro.'); end if;
    if sim.prazo is null then return provas_interno.erro('A paciente ainda está digitando. Aguarde a mensagem.', '{"pendente": true}'); end if;
    if p_texto is not null and char_length(p_texto) > 600 then return provas_interno.erro('Resposta grande demais (até 600 letras).'); end if;
    v_txt := btrim(coalesce(p_texto, ''));
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (t.id, m.id, p_questao, null, case when v_txt = '' then '(sem resposta)' else p_texto end, now())
    on conflict (tentativa_id, modelo_id, questao) do nothing;
    if not found then return provas_interno.erro('Esta mensagem já foi respondida.', '{"jaRespondida": true}'); end if;
    update public.provas_tentativas set ultimo_em = now() where id = t.id;
    select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id;
    -- Próxima mensagem: a 1ª de um cenário sai na hora (texto da etapa); as outras a IA escreve (provas-paciente).
    select * into sim from provas_interno.simulacao_avancar(t.id, m.id);
    select s.texto into v_txt from public.provas_simulacao_msgs s
     where s.tentativa_id = t.id and s.modelo_id = m.id and s.questao = p_questao + 1;
    return json_build_object('ok', true, 'restante', provas_interno.restante(f.prazo),
      'proxima', case when v_txt is not null then jsonb_build_object('cenario', m.mensagens -> (p_questao + 1) ->> 'cenario', 'texto', v_txt) end,
      'restanteMensagem', provas_interno.restante(sim.prazo),
      'pendente', sim.n < v_max and sim.prazo is null);
  else
    return provas_interno.erro('Esta prova não tem questões para responder.');
  end if;
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id;
  return json_build_object('ok', true, 'restante', provas_interno.restante(f.prazo));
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
  if m.tipo = 'simulacao' and exists (select 1 from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id) then
    perform provas_interno.simulacao_avancar(t.id, m.id);
  end if;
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
                            'correta', q.correta, 'resposta', r.alternativa, 'pior', q.pior, 'respostaPior', r2.alternativa) order by q.ordem)
                            from public.provas_questoes q
                            left join public.provas_respostas r on r.tentativa_id = t.id and r.modelo_id = q.modelo_id and r.questao = q.ordem
                            left join public.provas_respostas r2 on r2.tentativa_id = t.id and r2.modelo_id = q.modelo_id and r2.questao = q.ordem + 20
                           where q.modelo_id = m.id), '[]'::jsonb),
    'textos', coalesce((select jsonb_object_agg(r.questao::text, r.texto) from public.provas_respostas r
                         where r.tentativa_id = t.id and r.modelo_id = m.id and r.texto is not null), '{}'::jsonb),
    'conversa', case when m.tipo = 'simulacao' then coalesce((select jsonb_agg(jsonb_build_object('questao', s.questao,
                   'cenario', m.mensagens -> s.questao ->> 'cenario', 'texto', s.texto, 'origem', s.origem) order by s.questao)
                   from public.provas_simulacao_msgs s where s.tentativa_id = t.id and s.modelo_id = m.id), '[]'::jsonb) end,
    'foto', (select p.foto from public.provas_fotos p where p.tentativa_id = t.id and p.modelo_id = m.id),
    'correcoes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nota', c.nota, 'criterios', c.criterios,
                             'comentario', c.comentario, 'transcricao', c.transcricao, 'modeloIa', c.modelo_ia,
                             'criadoEm', provas_interno.iso(c.criado_em)) order by c.criado_em desc)
                             from public.provas_correcoes c where c.tentativa_id = t.id and c.modelo_id = m.id), '[]'::jsonb));
end;
$$;

-- Contexto para a Edge Function provas-paciente escrever a mensagem p_questao (SÓ service_role).
-- Já existe: {ok, pronta:{cenario,texto}, restanteMensagem}. Senão: persona, etapa, texto fixo e o histórico do cenário.
create or replace function public.provas_paciente_contexto(p_token text, p_modelo text, p_questao int)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  m public.provas_modelos;
  bloqueio json;
  sim record;
  v_txt text;
  v_cen text;
  v_ini int;
begin
  t := provas_interno.tentativa(p_token);
  bloqueio := provas_interno.pode_responder(t, p_modelo);
  if bloqueio is not null then return bloqueio; end if;
  select * into m from public.provas_modelos x where x.id = p_modelo;
  if m.tipo is distinct from 'simulacao' then return provas_interno.erro('Esta prova não tem paciente.'); end if;
  if p_questao is null or p_questao < 0 or p_questao >= jsonb_array_length(m.mensagens) then return provas_interno.erro('Mensagem inválida.'); end if;
  select * into sim from provas_interno.simulacao_avancar(t.id, m.id);
  select s.texto into v_txt from public.provas_simulacao_msgs s
   where s.tentativa_id = t.id and s.modelo_id = m.id and s.questao = p_questao;
  if v_txt is not null then
    return json_build_object('ok', true, 'pronta', jsonb_build_object('cenario', m.mensagens -> p_questao ->> 'cenario', 'texto', v_txt),
      'restanteMensagem', case when p_questao = sim.n then provas_interno.restante(sim.prazo) end);
  end if;
  if p_questao <> sim.n then return provas_interno.erro('Mensagem fora de ordem.'); end if;
  v_cen := m.mensagens -> p_questao ->> 'cenario';
  v_ini := p_questao;
  while v_ini > 0 and not provas_interno.simulacao_abre_cenario(m.mensagens, v_ini) loop v_ini := v_ini - 1; end loop;
  return json_build_object('ok', true,
    'cenario', v_cen,
    'persona', coalesce((select x.v ->> 'persona' from jsonb_array_elements(m.mensagens) with ordinality x(v, i)
                          where x.i - 1 between v_ini and p_questao and coalesce(x.v ->> 'persona', '') <> '' order by x.i limit 1), ''),
    'etapa', coalesce(m.mensagens -> p_questao ->> 'etapa', ''),
    'fixa', coalesce(m.mensagens -> p_questao ->> 'texto', ''),
    'etapaNumero', p_questao - v_ini + 1,
    'historico', coalesce((select jsonb_agg(jsonb_build_object('paciente', s.texto, 'candidata', r.texto) order by s.questao)
                             from public.provas_simulacao_msgs s
                             left join public.provas_respostas r on r.tentativa_id = s.tentativa_id and r.modelo_id = s.modelo_id and r.questao = s.questao
                            where s.tentativa_id = t.id and s.modelo_id = m.id and s.questao between v_ini and p_questao - 1), '[]'::jsonb));
end;
$$;

-- Grava a mensagem que a paciente mandou (SÓ service_role). Se já havia uma (fixa por demora, ou outra chamada), vale a primeira.
create or replace function public.provas_paciente_gravar(p_token text, p_modelo text, p_questao int, p_texto text, p_origem text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.provas_tentativas;
  m public.provas_modelos;
  bloqueio json;
  sim record;
  v_txt text;
begin
  t := provas_interno.tentativa(p_token);
  bloqueio := provas_interno.pode_responder(t, p_modelo);
  if bloqueio is not null then return bloqueio; end if;
  select * into m from public.provas_modelos x where x.id = p_modelo;
  if m.tipo is distinct from 'simulacao' then return provas_interno.erro('Esta prova não tem paciente.'); end if;
  if p_questao is null or p_questao < 0 or p_questao >= jsonb_array_length(m.mensagens) then return provas_interno.erro('Mensagem inválida.'); end if;
  select * into sim from provas_interno.simulacao_avancar(t.id, m.id);
  if p_questao = sim.n then
    v_txt := left(btrim(coalesce(p_texto, '')), 600);
    if v_txt = '' then v_txt := coalesce(nullif(btrim(m.mensagens -> p_questao ->> 'texto'), ''), '…'); end if;
    insert into public.provas_simulacao_msgs (tentativa_id, modelo_id, questao, texto, origem, criado_em)
    values (t.id, m.id, p_questao, v_txt, case when p_origem = 'ia' then 'ia' else 'fixa' end, now())
    on conflict (tentativa_id, modelo_id, questao) do nothing;
    select * into sim from provas_interno.simulacao_avancar(t.id, m.id);
  end if;
  select s.texto into v_txt from public.provas_simulacao_msgs s
   where s.tentativa_id = t.id and s.modelo_id = m.id and s.questao = p_questao;
  if v_txt is null then return provas_interno.erro('Mensagem fora de ordem.'); end if;
  return json_build_object('ok', true, 'mensagem', jsonb_build_object('cenario', m.mensagens -> p_questao ->> 'cenario', 'texto', v_txt),
    'restanteMensagem', case when p_questao = sim.n then provas_interno.restante(sim.prazo) end);
end;
$$;

-- Simulações já começadas antes desta versão: a conversa registra as mensagens já respondidas com o texto da etapa.
insert into public.provas_simulacao_msgs (tentativa_id, modelo_id, questao, texto, origem, criado_em)
select r.tentativa_id, r.modelo_id, r.questao, coalesce(nullif(btrim(m.mensagens -> r.questao ->> 'texto'), ''), '…'), 'fixa', r.atualizado_em
  from public.provas_respostas r
  join public.provas_modelos m on m.id = r.modelo_id
 where m.tipo = 'simulacao' and r.questao < jsonb_array_length(m.mensagens)
on conflict (tentativa_id, modelo_id, questao) do nothing;

revoke all on function provas_interno.simulacao_avancar(uuid, text), provas_interno.simulacao_conversa(uuid, text, jsonb),
  provas_interno.simulacao_abre_cenario(jsonb, int) from public;
revoke all on function public.provas_paciente_contexto(text, text, int), public.provas_paciente_gravar(text, text, int, text, text) from public;
do $$
declare
  papel text;
begin
  foreach papel in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = papel) then
      execute format('revoke all on public.provas_simulacao_msgs from %I', papel);
      execute format('revoke all on all functions in schema provas_interno from %I', papel);
      execute format('revoke all on function public.provas_paciente_contexto(text, text, int), '
        'public.provas_paciente_gravar(text, text, int, text, text) from %I', papel);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on public.provas_simulacao_msgs to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.provas_paciente_contexto(text, text, int), public.provas_paciente_gravar(text, text, int, text, text) to service_role;
  end if;
end $$;

notify pgrst, 'reload schema';
