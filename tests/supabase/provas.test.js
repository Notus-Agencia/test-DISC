'use strict';
// Testes da migração 20261210120000_provas_presenciais.sql (Provas presenciais): entrada pelo código da sessão + nome +
// crachá, relógio no servidor (resposta fora do prazo recusada, prova fecha sozinha), nota automática das objetivas,
// gabarito que NUNCA sai pelas funções públicas, RLS (anon não lê nada), painel só para a equipe e correção da IA.
// Postgres 17 EMBUTIDO com a 20261005120000_disc + esta migração, mesmo preparo "tipo Supabase" dos outros testes.
// As questões aqui são FICTÍCIAS (o banco real é carregado à mão, fora do repositório).
//
// Rodar: npm run test:supabase
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const RAIZ = path.join(__dirname, '..', '..');
const ler = (n) => fs.readFileSync(path.join(RAIZ, 'supabase', 'migrations', n + '.sql'), 'utf8');

const PREPARO_SUPABASE = `
  create role anon nologin noinherit;
  create role authenticated nologin noinherit;
  create role service_role nologin noinherit bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    ), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
`;

const ADMIN = 'aaaaaaaa-1111-4111-8111-111111111111';
const OUTRO = 'bbbbbbbb-2222-4222-8222-222222222222';

let pg = null;
let db = null;
let falhaInicio = null;

test.before(async () => {
  try {
    const EmbeddedPostgres = (await import('embedded-postgres')).default;
    const dir = path.join(os.tmpdir(), 'disc-pg-provas-' + crypto.randomBytes(6).toString('hex'));
    pg = new EmbeddedPostgres({
      databaseDir: dir, user: 'postgres', password: 'postgres', port: 63000 + Math.floor(Math.random() * 800),
      persistent: false, createPostgresUser: false, initdbFlags: ['--encoding=UTF8', '--locale=C'],
      onLog: () => {}, onError: () => {}
    });
    await pg.initialise();
    await pg.start();
    db = pg.getPgClient();
    await db.connect();
    await db.query(PREPARO_SUPABASE);
    await db.query(ler('20261005120000_disc'));
    await db.query(ler('20261210120000_provas_presenciais'));
    await db.query(ler('20261211120000_provas_recepcao'));
    await db.query(ler('20261212120000_provas_simulacao_julgamento'));
    await db.query(ler('20261213120000_provas_paciente_ia'));
    // Roteiro e situações fictícios (os reais ficam só no banco de produção).
    await db.query(`update public.provas_modelos set mensagens = '[{"cenario":"C1","texto":"m1","persona":"P1","etapa":"e1"},
      {"cenario":"C1","texto":"m2","etapa":"e2"},{"cenario":"C2","texto":"m3","persona":"P2","etapa":"e3"},{"cenario":"C2","texto":"m4","etapa":"e4"}]' where id = 'simulacao'`);
    await db.query(`insert into public.provas_questoes (modelo_id, ordem, enunciado, alternativas, correta, pior) values
      ('julgamento', 0, 'Situação fictícia 1', '["a","b","c","d"]', 0, 3),
      ('julgamento', 1, 'Situação fictícia 2', '["a","b","c","d"]', 2, 1)`);
    await db.query("insert into auth.users (id, email) values ($1, 'admin@x.com'), ($2, 'outro@x.com')", [ADMIN, OUTRO]);
    await db.query('insert into public.admins (user_id, nome) values ($1, $2) on conflict do nothing', [ADMIN, 'Admin']);
    // Questões fictícias: 3 na "informatica" (gabarito 1, 0, 3).
    await db.query(`insert into public.provas_questoes (modelo_id, ordem, enunciado, alternativas, correta) values
      ('informatica', 0, 'Pergunta fictícia 1?', '["a","b","c","d"]', 1),
      ('informatica', 1, 'Pergunta fictícia 2?', '["a","b","c","d"]', 0),
      ('informatica', 2, 'Pergunta fictícia 3?', '["a","b","c","d"]', 3)`);
  } catch (err) {
    falhaInicio = err;
  }
});

test.after(async () => {
  try { if (db) await db.end(); } catch (e) { /* ignora */ }
  try { if (pg) await pg.stop(); } catch (e) { /* ignora */ }
});

function exigirBanco() { if (falhaInicio) throw new Error('Postgres embutido não iniciou: ' + falhaInicio.message); }

// Executa como um papel (anon/authenticated) com o sub do JWT.
async function como(papel, sub, sql, params) {
  await db.query('begin');
  try {
    await db.query('select set_config($1, $2, true)', ['request.jwt.claim.sub', sub || '']);
    await db.query('set local role ' + papel);
    const r = await db.query(sql, params || []);
    await db.query('commit');
    return r;
  } catch (e) {
    await db.query('rollback');
    throw e;
  }
}
async function rpc(papel, sub, fn, args) {
  const ph = args.map((_, i) => '$' + (i + 1)).join(', ');
  const r = await como(papel, sub, 'select public.' + fn + '(' + ph + ') as j', args);
  return r.rows[0].j;
}

let sessao = null;
let token = null;

test('painel: só a equipe cria sessão (código de 6 letras); anon e usuário comum recebem "Sem permissão"', async () => {
  exigirBanco();
  const dados = { nome: 'Seleção recepção', vaga: 'Recepcionista', provas: ['informatica', 'whatsapp', 'redacao', 'disc', 'inexistente'], discCodigo: 'ab12' };
  assert.equal((await rpc('authenticated', OUTRO, 'provas_criar_sessao', [dados])).erro, 'Sem permissão.');
  await assert.rejects(rpc('anon', '', 'provas_criar_sessao', [dados]));
  const r = await rpc('authenticated', ADMIN, 'provas_criar_sessao', [dados]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.sessao.codigo, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.deepEqual(r.sessao.provas, ['informatica', 'whatsapp', 'redacao', 'disc']);
  assert.equal(r.sessao.discCodigo, 'AB12');
  sessao = r.sessao;
});

test('candidata: sessão pública sem gabarito; entra com nome + crachá; crachá repetido com outro nome é recusado', async () => {
  exigirBanco();
  const pub = await rpc('anon', '', 'provas_sessao_publica', [sessao.codigo.toLowerCase()]);
  assert.equal(pub.ok, true);
  assert.ok(!JSON.stringify(pub).includes('correta'));
  assert.equal((await rpc('anon', '', 'provas_entrar', [sessao.codigo, 'Maria', '7'])).erro, 'Escreva nome e sobrenome.');
  assert.match((await rpc('anon', '', 'provas_entrar', [sessao.codigo, 'Maria Souza', 'x7'])).erro, /crachá/);
  const e = await rpc('anon', '', 'provas_entrar', [sessao.codigo, '  Maria   Souza ', '007']);
  assert.equal(e.ok, true);
  assert.equal(e.cracha, '7');
  assert.equal(e.nome, 'Maria Souza');
  token = e.token;
  const de_novo = await rpc('anon', '', 'provas_entrar', [sessao.codigo, 'maria souza', '7']);
  assert.equal(de_novo.token, token, 'mesma pessoa em outro aparelho retoma');
  assert.match((await rpc('anon', '', 'provas_entrar', [sessao.codigo, 'Ana Lima', '7'])).erro, /já está em uso/);
});

test('anon não lê nenhuma tabela das provas (nem o gabarito)', async () => {
  exigirBanco();
  for (const t of ['provas_questoes', 'provas_sessoes', 'provas_tentativas', 'provas_respostas', 'provas_fotos', 'provas_correcoes']) {
    await assert.rejects(como('anon', '', 'select * from public.' + t), /permission denied/, t);
  }
  const outro = await como('authenticated', OUTRO, 'select * from public.provas_questoes');
  assert.equal(outro.rows.length, 0, 'usuário que não é da equipe não vê nada (RLS)');
});

test('objetiva: abre (relógio no servidor), responde, envia; nota = acertos/total × 10; gabarito nunca vai para a candidata', async () => {
  exigirBanco();
  const ab = await rpc('anon', '', 'provas_abrir', [token, 'informatica']);
  assert.equal(ab.ok, true, JSON.stringify(ab));
  assert.equal(ab.prova.questoesLista.length, 3);
  assert.ok(!JSON.stringify(ab).includes('correta'));
  assert.ok(ab.prova.restante > 470 && ab.prova.restante <= 480, "8 minutos");
  assert.equal((await rpc('anon', '', 'provas_responder', [token, 'informatica', 0, 1, null])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [token, 'informatica', 1, 2, null])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [token, 'informatica', 2, 3, null])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [token, 'informatica', 3, 0, null])).erro, 'Questão inválida.');
  assert.equal((await rpc('anon', '', 'provas_responder', [token, 'informatica', 0, 4, null])).erro, 'Alternativa inválida.');
  const est = await rpc('anon', '', 'provas_estado', [token]);
  assert.equal(est.provas.find((p) => p.id === 'informatica').status, 'andamento');
  assert.equal((await rpc('anon', '', 'provas_finalizar', [token, 'informatica'])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [token, 'informatica', 0, 0, null])).enviada, true);
  assert.equal((await rpc('anon', '', 'provas_abrir', [token, 'informatica'])).enviada, true);
  const est2 = await rpc('anon', '', 'provas_estado', [token]);
  assert.ok(!JSON.stringify(est2).includes('nota'), 'a candidata não vê nota');
  const painel = await rpc('authenticated', ADMIN, 'provas_painel', [sessao.id]);
  const p = painel.tentativas[0].provas.informatica;
  assert.equal(p.acertos, 2);
  assert.equal(Number(p.nota), 6.7);
});

test('relógio: depois do prazo a resposta é recusada e a prova fecha sozinha como "tempo"', async () => {
  exigirBanco();
  assert.equal((await rpc('anon', '', 'provas_abrir', [token, 'whatsapp'])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [token, 'whatsapp', 0, null, 'Olá! Posso ajudar.'])).ok, true);
  await db.query("update public.provas_feitas set prazo = now() - interval '1 minute' where modelo_id = 'whatsapp'");
  const r = await rpc('anon', '', 'provas_responder', [token, 'whatsapp', 1, null, 'tarde demais']);
  assert.equal(r.tempo, true);
  const f = await db.query("select fechada_por, enviada_em is not null as enviada from public.provas_feitas where modelo_id = 'whatsapp'");
  assert.deepEqual(f.rows[0], { fechada_por: 'tempo', enviada: true });
});

test('redação: só foto JPEG; sem foto não envia; com foto envia', async () => {
  exigirBanco();
  assert.equal((await rpc('anon', '', 'provas_abrir', [token, 'redacao'])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_finalizar', [token, 'redacao'])).erro, 'Tire a foto da folha antes de enviar.');
  assert.match((await rpc('anon', '', 'provas_enviar_foto', [token, 'redacao', 'data:image/png;base64,AAAA'])).erro, /Foto inválida/);
  const foto = 'data:image/jpeg;base64,' + Buffer.alloc(300, 7).toString('base64');
  assert.equal((await rpc('anon', '', 'provas_enviar_foto', [token, 'redacao', foto])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_enviar_foto', [token, 'informatica', foto])).enviada, true);
  assert.equal((await rpc('anon', '', 'provas_finalizar', [token, 'redacao'])).ok, true);
});

test('painel: detalhe com gabarito e foto, correção da IA gravada e nota ajustada manda na nota final', async () => {
  exigirBanco();
  const tent = (await rpc('authenticated', ADMIN, 'provas_painel', [sessao.id])).tentativas[0];
  const det = await rpc('authenticated', ADMIN, 'provas_detalhe', [tent.id, 'informatica']);
  assert.deepEqual(det.questoes.map((q) => q.correta), [1, 0, 3]);
  assert.equal((await rpc('authenticated', OUTRO, 'provas_detalhe', [tent.id, 'redacao'])).erro, 'Sem permissão.');
  assert.match((await rpc('authenticated', ADMIN, 'provas_detalhe', [tent.id, 'redacao'])).foto, /^data:image\/jpeg/);
  assert.match((await rpc('authenticated', ADMIN, 'provas_gravar_correcao', [tent.id, 'informatica', { nota: 5 }])).erro, /Só WhatsApp/);
  assert.equal((await rpc('authenticated', ADMIN, 'provas_gravar_correcao', [tent.id, 'redacao', { nota: 11 }])).erro, 'Nota da correção inválida.');
  const c = await rpc('authenticated', ADMIN, 'provas_gravar_correcao', [tent.id, 'redacao',
    { nota: 7.46, criterios: [{ nome: 'Português', nota: 7, motivo: 'ok' }], comentario: 'Boa.', transcricao: 'Bom dia...', modeloIa: 'claude-sonnet-5-5' }]);
  assert.equal(Number(c.nota), 7.5);
  let p = (await rpc('authenticated', ADMIN, 'provas_painel', [sessao.id])).tentativas[0].provas.redacao;
  assert.equal(Number(p.nota), 7.5);
  assert.equal((await rpc('authenticated', ADMIN, 'provas_ajustar_nota', [tent.id, 'redacao', 8])).ok, true);
  p = (await rpc('authenticated', ADMIN, 'provas_painel', [sessao.id])).tentativas[0].provas.redacao;
  assert.equal(Number(p.nota), 8);
  assert.equal(Number(p.notaIa), 7.5);
  assert.equal((await rpc('authenticated', ADMIN, 'provas_ajustar_nota', [tent.id, 'redacao', null])).ok, true);
  p = (await rpc('authenticated', ADMIN, 'provas_painel', [sessao.id])).tentativas[0].provas.redacao;
  assert.equal(Number(p.nota), 7.5, 'sem ajuste volta à nota da IA');
});

test('sessão encerrada: não entra ninguém novo; excluir apaga tudo em cascata', async () => {
  exigirBanco();
  assert.equal((await rpc('authenticated', ADMIN, 'provas_sessao_status', [sessao.id, 'encerrada'])).ok, true);
  assert.match((await rpc('anon', '', 'provas_entrar', [sessao.codigo, 'Ana Lima', '8'])).erro, /encerrada/);
  assert.equal((await rpc('authenticated', ADMIN, 'provas_listar_sessoes', [])).sessoes.length, 1);
  assert.equal((await rpc('authenticated', ADMIN, 'provas_excluir_sessao', [sessao.id])).ok, true);
  assert.equal((await db.query('select count(*)::int as n from public.provas_tentativas')).rows[0].n, 0);
});

test('simulação: uma mensagem por vez, 2 min por resposta no servidor; julgamento: mais e menos eficaz', async () => {
  exigirBanco();
  const ses = (await rpc('authenticated', ADMIN, 'provas_criar_sessao', [{ nome: 'Turma S', provas: ['simulacao', 'julgamento'] }])).sessao;
  const tk = (await rpc('anon', '', 'provas_entrar', [ses.codigo, 'Rita Alves', '21'])).token;
  const pub = await rpc('anon', '', 'provas_sessao_publica', [ses.codigo]);
  assert.deepEqual(pub.provas.map((p) => [p.id, p.questoes]), [['simulacao', 4], ['julgamento', 2]]);

  let ab = await rpc('anon', '', 'provas_abrir', [tk, 'simulacao']);
  assert.deepEqual(ab.prova.mensagens, [{ cenario: 'C1', texto: 'm1' }], 'só a primeira mensagem; persona e etapas não saem');
  assert.ok(!JSON.stringify(ab).includes('P1') && !JSON.stringify(ab).includes('"e2"'));
  assert.ok(ab.prova.restanteMensagem > 110 && ab.prova.restanteMensagem <= 120);
  assert.equal(ab.prova.pendente, false);
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'simulacao', 1, null, 'x'])).erro, 'Responda a mensagem atual primeiro.');
  assert.match((await rpc('anon', '', 'provas_responder', [tk, 'simulacao', 0, null, 'x'.repeat(601)])).erro, /600 letras/);
  let r = await rpc('anon', '', 'provas_responder', [tk, 'simulacao', 0, null, 'Bom dia, Renata!']);
  assert.equal(r.proxima, null, 'a 2ª mensagem do cenário é escrita pela paciente (IA)');
  assert.equal(r.pendente, true);
  assert.equal(r.restanteMensagem, null, 'o relógio da resposta só começa quando a mensagem chega');
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'simulacao', 0, null, 'de novo'])).jaRespondida, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'simulacao', 1, null, 'antes'])).pendente, true);
  // Contexto e gravação da paciente: só a função (service_role); a candidata não lê etapas nem grava falas.
  await assert.rejects(rpc('anon', '', 'provas_paciente_contexto', [tk, 'simulacao', 1]), /permission denied/);
  await assert.rejects(rpc('anon', '', 'provas_paciente_gravar', [tk, 'simulacao', 1, 'fala falsa', 'ia']), /permission denied/);
  await assert.rejects(rpc('authenticated', OUTRO, 'provas_paciente_gravar', [tk, 'simulacao', 1, 'fala falsa', 'ia']), /permission denied/);
  assert.match((await rpc('service_role', '', 'provas_paciente_contexto', ['0'.repeat(64), 'simulacao', 1])).erro, /Acesso não encontrado/);
  const ctx = await rpc('service_role', '', 'provas_paciente_contexto', [tk, 'simulacao', 1]);
  assert.deepEqual([ctx.persona, ctx.etapa, ctx.fixa, ctx.etapaNumero, ctx.cenario], ['P1', 'e2', 'm2', 2, 'C1']);
  assert.deepEqual(ctx.historico, [{ paciente: 'm1', candidata: 'Bom dia, Renata!' }]);
  assert.equal((await rpc('service_role', '', 'provas_paciente_contexto', [tk, 'simulacao', 2])).erro, 'Mensagem fora de ordem.');
  const g = await rpc('service_role', '', 'provas_paciente_gravar', [tk, 'simulacao', 1, '  Oi? Ainda estou esperando.  ', 'ia']);
  assert.deepEqual(g.mensagem, { cenario: 'C1', texto: 'Oi? Ainda estou esperando.' });
  assert.ok(g.restanteMensagem > 110 && g.restanteMensagem <= 120);
  assert.equal((await rpc('service_role', '', 'provas_paciente_gravar', [tk, 'simulacao', 1, 'outra', 'ia'])).mensagem.texto,
    'Oi? Ainda estou esperando.', 'vale a primeira fala gravada');
  assert.equal((await rpc('service_role', '', 'provas_paciente_contexto', [tk, 'simulacao', 1])).pronta.texto, 'Oi? Ainda estou esperando.');
  ab = await rpc('anon', '', 'provas_abrir', [tk, 'simulacao']);
  assert.deepEqual(ab.prova.mensagens.map((m) => m.texto), ['m1', 'Oi? Ainda estou esperando.']);
  // Passaram 6 min: a mensagem 2 e a 3 ficam "sem resposta"; a 3ª abre o cenário 2 (fixa) e a 4ª, sem IA por mais de
  // 30 s, chega com o texto fixo da etapa. A prova nunca trava.
  await db.query("update public.provas_respostas set atualizado_em = now() - interval '6 minutes' where modelo_id = 'simulacao'");
  await db.query("update public.provas_simulacao_msgs set criado_em = now() - interval '6 minutes' where modelo_id = 'simulacao'");
  ab = await rpc('anon', '', 'provas_abrir', [tk, 'simulacao']);
  assert.deepEqual(ab.prova.mensagens.map((m) => m.texto), ['m1', 'Oi? Ainda estou esperando.', 'm3', 'm4']);
  assert.match(ab.prova.textos['1'], /sem resposta/);
  assert.match(ab.prova.textos['2'], /sem resposta/);
  assert.equal(ab.prova.pendente, false);
  assert.ok(ab.prova.restanteMensagem > 0);
  r = await rpc('anon', '', 'provas_responder', [tk, 'simulacao', 3, null, '   ']);
  assert.equal(r.proxima, null);
  assert.equal(r.pendente, false);
  assert.equal((await rpc('anon', '', 'provas_finalizar', [tk, 'simulacao'])).ok, true);

  ab = await rpc('anon', '', 'provas_abrir', [tk, 'julgamento']);
  assert.equal(ab.prova.questoesLista.length, 2);
  assert.ok(!JSON.stringify(ab).includes('pior') && !JSON.stringify(ab).includes('correta'), 'gabarito não sai para a candidata');
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'julgamento', 0, 0, 'mais'])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'julgamento', 0, 3, 'menos'])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'julgamento', 1, 2, 'menos'])).ok, true);
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'julgamento', 1, 2, 'mais'])).ok, true, 'a mesma opção troca de lado');
  assert.equal((await rpc('anon', '', 'provas_responder', [tk, 'julgamento', 1, 0, 'pior'])).erro, 'Marque a mais ou a menos eficaz.');
  ab = await rpc('anon', '', 'provas_abrir', [tk, 'julgamento']);
  assert.deepEqual(ab.prova.respostas, { 0: 0, 1: 2, 20: 3 });
  assert.equal((await rpc('anon', '', 'provas_finalizar', [tk, 'julgamento'])).ok, true);

  const tent = (await rpc('authenticated', ADMIN, 'provas_painel', [ses.id])).tentativas[0];
  assert.equal(tent.provas.julgamento.acertos, 3);
  assert.equal(tent.provas.julgamento.total, 4);
  assert.equal(Number(tent.provas.julgamento.nota), 7.5, '3 de 4 pontos');
  const det = await rpc('authenticated', ADMIN, 'provas_detalhe', [tent.id, 'julgamento']);
  assert.deepEqual(det.questoes.map((q) => [q.correta, q.resposta, q.pior, q.respostaPior]), [[0, 0, 3, 3], [2, 2, 1, null]]);
  const ds = await rpc('authenticated', ADMIN, 'provas_detalhe', [tent.id, 'simulacao']);
  assert.equal(ds.modelo.mensagens.length, 4);
  assert.deepEqual(ds.conversa.map((c) => [c.questao, c.origem]), [[0, 'fixa'], [1, 'ia'], [2, 'fixa'], [3, 'fixa']]);
  assert.equal(ds.textos['0'], 'Bom dia, Renata!');
  assert.equal(ds.textos['3'], '(sem resposta)');
  assert.deepEqual(ds.modelo.criterios, ['Calma e autocontrole', 'Empatia e acolhimento', 'Responsabilidade', 'Solução e encaminhamento',
    'Educação e elegância na escrita']);
  const c = await rpc('authenticated', ADMIN, 'provas_gravar_correcao', [tent.id, 'simulacao',
    { nota: 6, criterios: [{ nome: 'Calma e autocontrole', nota: 6, motivo: 'ok', evidencia: 'Bom dia, Renata!' }] }]);
  assert.equal(Number(c.nota), 6);
  assert.match((await rpc('authenticated', ADMIN, 'provas_gravar_correcao', [tent.id, 'julgamento', { nota: 5 }])).erro, /Só WhatsApp/);
  assert.equal((await rpc('authenticated', ADMIN, 'provas_excluir_sessao', [ses.id])).ok, true);
});

test('migração idempotente: rodar de novo não dá erro nem duplica o catálogo', async () => {
  exigirBanco();
  await db.query(ler('20261210120000_provas_presenciais'));
  await db.query(ler('20261211120000_provas_recepcao'));
  await db.query(ler('20261212120000_provas_simulacao_julgamento'));
  await db.query(ler('20261213120000_provas_paciente_ia'));
  assert.equal((await db.query('select count(*)::int as n from public.provas_modelos')).rows[0].n, 12);
  const ativos = (await db.query('select id, minutos from public.provas_modelos where ativo order by ordem')).rows;
  assert.deepEqual(ativos.map((m) => m.id), ['simulacao', 'julgamento', 'recepcao', 'portugues', 'matematica', 'informatica', 'whatsapp',
    'redacao', 'disc'], 'Excel, Conhecimentos gerais e Inteligência emocional desativados (nada apagado)');
  assert.deepEqual(ativos.slice(0, 6).map((m) => m.minutos), [20, 10, 8, 8, 8, 8]);
  assert.equal((await db.query("select jsonb_array_length(mensagens) n from public.provas_modelos where id = 'simulacao'")).rows[0].n, 4,
    'rodar de novo não apaga o roteiro');
  const crit = (await db.query("select criterios from public.provas_modelos where id = 'redacao'")).rows[0].criterios;
  assert.ok(crit.includes('Educação e elegância na comunicação') && crit.some((c) => /^Inteligência emocional/.test(c)));
  assert.match((await rpc('authenticated', ADMIN, 'provas_criar_sessao', [{ nome: 'X', provas: ['excel'] }])).erro || '', /.+/,
    'prova desativada não entra em sessão nova');
});
