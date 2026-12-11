-- Provas presenciais, revisão de 11/12/2026 (pedido do dono): "Inteligência emocional e etiqueta" media o que a pessoa
-- SABE (a resposta educada era sempre a certa). Sai ela (desativada, nada apagado) e entram dois formatos que medem o
-- que a pessoa FAZ:
--   * simulacao  "Simulação com paciente": conversa estilo WhatsApp com roteiro FIXO (igual para todas). A paciente
--                manda uma mensagem, a candidata responde (até 2 min por resposta, relógio no servidor) e só então
--                chega a próxima. Correção pela IA (Edge Function provas-corrigir), com evidência por critério.
--   * julgamento "Escolhas difíceis": 4 opções educadas e plausíveis por situação; a candidata marca a MAIS e a MENOS
--                eficaz. 1 ponto por acerto de cada; nota = pontos / (2 × situações) × 10.
-- Ajustes só nas tabelas das próprias provas (criadas em 20261210120000): novos tipos, roteiro com até 12 mensagens,
-- coluna "pior" (a menos eficaz) em provas_questoes. Idempotente.
-- O roteiro real e as situações/gabarito NÃO ficam aqui (o repositório é público): vão direto para o banco a partir da
-- cópia-mestre privada (scripts/montar-provas.mjs).

alter table public.provas_modelos drop constraint if exists provas_modelos_tipo_check;
alter table public.provas_modelos add constraint provas_modelos_tipo_check
  check (tipo in ('objetiva', 'aberta', 'redacao', 'disc', 'simulacao', 'julgamento'));
alter table public.provas_modelos drop constraint if exists provas_modelos_mensagens_check;
alter table public.provas_modelos add constraint provas_modelos_mensagens_check
  check (jsonb_typeof(mensagens) = 'array' and jsonb_array_length(mensagens) <= 12);

alter table public.provas_questoes add column if not exists pior int;
alter table public.provas_questoes drop constraint if exists provas_questoes_pior_check;
alter table public.provas_questoes add constraint provas_questoes_pior_check
  check (pior is null or (pior between 0 and 3 and pior <> correta));

-- Catálogo. Simulação: 8 respostas de até 2 min = até 16 min (o relógio de cada resposta é que manda).
insert into public.provas_modelos (id, nome, tipo, minutos, ordem, tema, mensagens, criterios) values
  ('simulacao', 'Simulação com paciente', 'simulacao', 16, 1, '', '[]', '[]'),
  ('julgamento', 'Escolhas difíceis', 'julgamento', 10, 2, '', '[]', '[]')
on conflict (id) do nothing;

update public.provas_modelos set nome = 'Simulação com paciente', tipo = 'simulacao', minutos = 16, ordem = 1, ativo = true,
  criterios = '["Calma e autocontrole", "Empatia e acolhimento", "Responsabilidade", "Solução e encaminhamento", "Educação e elegância na escrita"]'
 where id = 'simulacao';
update public.provas_modelos set nome = 'Escolhas difíceis', tipo = 'julgamento', minutos = 10, ordem = 2, ativo = true where id = 'julgamento';
update public.provas_modelos set ativo = false, ordem = 90 where id = 'emocional';
update public.provas_modelos set ordem = 3 where id = 'recepcao';
update public.provas_modelos set ordem = 4 where id = 'portugues';
update public.provas_modelos set ordem = 5 where id = 'matematica';
update public.provas_modelos set ordem = 6 where id = 'informatica';
update public.provas_modelos set ordem = 7 where id = 'whatsapp';
update public.provas_modelos set ordem = 8 where id = 'redacao';
update public.provas_modelos set ordem = 9 where id = 'disc';

-- -----------------------------------------------------------------------------
-- Funções
-- -----------------------------------------------------------------------------

create or replace function provas_interno.modelo_json(m public.provas_modelos)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', m.id, 'nome', m.nome, 'tipo', m.tipo, 'minutos', m.minutos, 'ordem', m.ordem,
    'questoes', case when m.tipo in ('objetiva', 'julgamento') then (select count(*) from public.provas_questoes q where q.modelo_id = m.id)
                     when m.tipo in ('aberta', 'simulacao') then jsonb_array_length(m.mensagens) else 0 end);
$$;

-- Nota automática: objetiva = acertos / total × 10; julgamento = (mais certas + menos certas) / (2 × situações) × 10.
-- Julgamento grava a "mais eficaz" na questão i e a "menos eficaz" na questão i + 20.
create or replace function provas_interno.calcular_nota(p_tentativa uuid, p_modelo text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_tipo text;
  v_total int;
  v_acertos int;
begin
  select m.tipo into v_tipo from public.provas_modelos m where m.id = p_modelo;
  if v_tipo = 'objetiva' then
    select count(*) into v_total from public.provas_questoes q where q.modelo_id = p_modelo;
    select count(*) into v_acertos
      from public.provas_respostas r
      join public.provas_questoes q on q.modelo_id = r.modelo_id and q.ordem = r.questao
     where r.tentativa_id = p_tentativa and r.modelo_id = p_modelo and r.alternativa = q.correta;
  elsif v_tipo = 'julgamento' then
    select 2 * count(*) into v_total from public.provas_questoes q where q.modelo_id = p_modelo;
    select count(*) into v_acertos
      from public.provas_respostas r
      join public.provas_questoes q on q.modelo_id = r.modelo_id and q.ordem = case when r.questao >= 20 then r.questao - 20 else r.questao end
     where r.tentativa_id = p_tentativa and r.modelo_id = p_modelo
       and ((r.questao < 20 and r.alternativa = q.correta) or (r.questao >= 20 and r.alternativa = q.pior));
  else
    return;
  end if;
  update public.provas_feitas f
     set acertos = v_acertos, total = v_total,
         nota_auto = case when v_total > 0 then round(v_acertos * 10.0 / v_total, 1) else null end
   where f.tentativa_id = p_tentativa and f.modelo_id = p_modelo;
end;
$$;

-- Simulação: quantas mensagens já foram respondidas e o prazo da mensagem atual (2 min a partir de quando ela chegou).
-- Resposta que passou do prazo + 15 s de folga de rede é registrada como "sem resposta" e a conversa segue.
create or replace function provas_interno.simulacao_avancar(p_tentativa uuid, p_modelo text, out n int, out prazo timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_total int;
  v_base timestamptz;
begin
  select jsonb_array_length(m.mensagens) into v_total from public.provas_modelos m where m.id = p_modelo;
  select count(*), max(r.atualizado_em) into n, v_base from public.provas_respostas r
   where r.tentativa_id = p_tentativa and r.modelo_id = p_modelo;
  if v_base is null then
    select f.iniciada_em into v_base from public.provas_feitas f where f.tentativa_id = p_tentativa and f.modelo_id = p_modelo;
  end if;
  prazo := v_base + interval '2 minutes';
  while n < v_total and now() > prazo + interval '15 seconds' loop
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (p_tentativa, p_modelo, n, null, '(sem resposta: o tempo da mensagem acabou)', prazo)
    on conflict (tentativa_id, modelo_id, questao) do nothing;
    n := n + 1;
    prazo := prazo + interval '2 minutes';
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
    -- Só as mensagens que já chegaram: a próxima aparece depois da resposta (ninguém lê o roteiro antes).
    select * into sim from provas_interno.simulacao_avancar(t.id, m.id);
    v_msgs := coalesce((select jsonb_agg(x.v order by x.i) from jsonb_array_elements(m.mensagens) with ordinality x(v, i)
                         where x.i <= least(sim.n + 1, jsonb_array_length(m.mensagens))), '[]'::jsonb);
    v_restante_msg := case when sim.n < jsonb_array_length(m.mensagens) then provas_interno.restante(sim.prazo) end;
  end if;
  update public.provas_tentativas set ultimo_em = now() where id = t.id;
  return json_build_object('ok', true, 'prova', provas_interno.modelo_json(m) || jsonb_build_object(
    'restante', provas_interno.restante(f.prazo),
    'restanteMensagem', v_restante_msg,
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
    if p_texto is not null and char_length(p_texto) > 2000 then return provas_interno.erro('Resposta grande demais (até 2.000 letras).'); end if;
    v_txt := btrim(coalesce(p_texto, ''));
    insert into public.provas_respostas (tentativa_id, modelo_id, questao, alternativa, texto, atualizado_em)
    values (t.id, m.id, p_questao, null, case when v_txt = '' then '(sem resposta)' else p_texto end, now())
    on conflict (tentativa_id, modelo_id, questao) do nothing;
    if not found then return provas_interno.erro('Esta mensagem já foi respondida.', '{"jaRespondida": true}'); end if;
    update public.provas_tentativas set ultimo_em = now() where id = t.id;
    select * into f from public.provas_feitas x where x.tentativa_id = t.id and x.modelo_id = m.id;
    return json_build_object('ok', true, 'restante', provas_interno.restante(f.prazo),
      'proxima', case when p_questao + 1 < v_max then m.mensagens -> (p_questao + 1) end,
      'restanteMensagem', case when p_questao + 1 < v_max then 120 end);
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
    'foto', (select p.foto from public.provas_fotos p where p.tentativa_id = t.id and p.modelo_id = m.id),
    'correcoes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nota', c.nota, 'criterios', c.criterios,
                             'comentario', c.comentario, 'transcricao', c.transcricao, 'modeloIa', c.modelo_ia,
                             'criadoEm', provas_interno.iso(c.criado_em)) order by c.criado_em desc)
                             from public.provas_correcoes c where c.tentativa_id = t.id and c.modelo_id = m.id), '[]'::jsonb));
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
  if (select m.tipo from public.provas_modelos m where m.id = p_modelo) not in ('aberta', 'redacao', 'simulacao') then
    return provas_interno.erro('Só WhatsApp, redação e simulação são corrigidos por IA.');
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

revoke all on function provas_interno.simulacao_avancar(uuid, text) from public;
do $$
declare
  papel text;
begin
  foreach papel in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = papel) then
      execute format('revoke all on function provas_interno.simulacao_avancar(uuid, text) from %I', papel);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
