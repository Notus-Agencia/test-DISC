-- Provas presenciais, revisão de 11/12/2026 (pedido do dono): provas voltadas para recepção de clínica de estética.
-- Só o catálogo (idempotente): sai Excel e Conhecimentos gerais (desativados, nada apagado), entram "Português e comunicação"
-- e "Inteligência emocional e etiqueta", 8 min por prova objetiva, novos nomes e ordem, critérios da IA com educação,
-- elegância NA COMUNICAÇÃO (nunca aparência) e inteligência emocional.
-- As questões e o gabarito NÃO ficam aqui (o repositório é público): são carregados direto no banco a partir da
-- cópia-mestre privada (scripts/montar-provas.mjs).

insert into public.provas_modelos (id, nome, tipo, minutos, ordem, tema, mensagens, criterios) values
  ('emocional', 'Inteligência emocional e etiqueta', 'objetiva', 8, 1, '', '[]', '[]'),
  ('portugues', 'Português e comunicação', 'objetiva', 8, 3, '', '[]', '[]')
on conflict (id) do nothing;

update public.provas_modelos set nome = 'Inteligência emocional e etiqueta', minutos = 8, ordem = 1, ativo = true where id = 'emocional';
update public.provas_modelos set nome = 'Recepção e atendimento', minutos = 8, ordem = 2, ativo = true where id = 'recepcao';
update public.provas_modelos set nome = 'Português e comunicação', minutos = 8, ordem = 3, ativo = true where id = 'portugues';
update public.provas_modelos set nome = 'Matemática do caixa', minutos = 8, ordem = 4, ativo = true where id = 'matematica';
update public.provas_modelos set nome = 'Informática na recepção', minutos = 8, ordem = 5, ativo = true where id = 'informatica';
update public.provas_modelos set ativo = false, ordem = 90 where id in ('excel', 'gerais');

update public.provas_modelos
   set criterios = '["Educação e elegância na comunicação", "Inteligência emocional (calma, empatia, autocontrole)", "Solução do problema", "Conduz ao agendamento", "Português"]'
 where id = 'whatsapp';
update public.provas_modelos
   set criterios = '["Educação e elegância na comunicação", "Inteligência emocional (calma, empatia, autocontrole)", "Solução do problema", "Português"]'
 where id = 'redacao';

notify pgrst, 'reload schema';
