'use strict';
// Provas presenciais: contrato da API (os 3 arquivos com os mesmos métodos), fluxo da prévia (js/provas-simulada.js),
// funções puras da tela da candidata e do painel, QR code e a regra "gabarito nunca no repositório nem na tela pública".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const API = require('../js/api.js');
const SUPA = require('../js/api-supabase.js');
const SIM = require('../js/api-simulada.js');
const PR = require('../js/provas-resposta.js');
const AP = require('../js/admin-provas.js');
const QR = require('../js/qr.js');
const MOTOR = require('../js/provas-simulada.js');

const METODOS_PROVAS = ['provasSessaoPublica', 'provasEntrar', 'provasEstado', 'provasAbrir', 'provasResponder', 'provasEnviarFoto',
  'provasFinalizar', 'provasModelos', 'provasCriarSessao', 'provasListarSessoes', 'provasSessaoStatus', 'provasExcluirSessao',
  'provasPainel', 'provasDetalhe', 'provasAjustarNota', 'provasCorrigirIA'];

function memoria() {
  const m = {};
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
}

test('os 16 métodos das provas estão em api.js, api-supabase.js e api-simulada.js (mesma lista)', () => {
  for (const m of METODOS_PROVAS) {
    assert.ok(API.METODOS.includes(m), 'api.js: ' + m);
    assert.ok(SUPA.METODOS.includes(m), 'api-supabase.js: ' + m);
    assert.ok(SIM.METODOS.includes(m), 'api-simulada.js: ' + m);
    assert.equal(typeof API[m], 'function');
  }
  assert.deepEqual(SUPA.METODOS, API.METODOS);
  assert.deepEqual(SIM.METODOS, API.METODOS);
});

test('prévia: entrar, abrir, responder, enviar; candidata não vê gabarito; painel calcula a nota e o ranking', async () => {
  let agora = Date.parse('2026-12-10T12:00:00Z');
  const sim = SIM.criar({ latenciaMs: 0, armazenamento: memoria(), agora: () => agora });
  const pub = await sim.provasSessaoPublica(MOTOR.SESSAO_DEMO);
  assert.equal(pub.provas.length, 9);
  assert.deepEqual(pub.provas.map((p) => p.id), ['simulacao', 'julgamento', 'recepcao', 'portugues', 'matematica', 'informatica', 'whatsapp',
    'redacao', 'disc'], 'sem Excel, Conhecimentos gerais e a antiga Inteligência emocional; provas voltadas para recepção');
  assert.ok(pub.provas.filter((p) => p.tipo === 'objetiva').every((p) => p.minutos === 8), 'objetivas com 8 minutos');
  await assert.rejects(sim.provasEntrar(MOTOR.SESSAO_DEMO, 'Ana', '12'), /nome e sobrenome/);
  await assert.rejects(sim.provasEntrar(MOTOR.SESSAO_DEMO, 'Ana Souza', 'x'), /crachá/);
  const ent = await sim.provasEntrar(MOTOR.SESSAO_DEMO, 'Ana Souza', '012');
  assert.equal(ent.cracha, '12');
  const outra = await sim.provasEntrar(MOTOR.SESSAO_DEMO, 'ana souza', '12');
  assert.equal(outra.retomada, true);
  assert.equal(outra.token, ent.token);
  await assert.rejects(sim.provasEntrar(MOTOR.SESSAO_DEMO, 'Bia Lima', '12'), /crachá já está em uso/);

  const ab = await sim.provasAbrir(ent.token, 'informatica');
  assert.equal(ab.prova.restante, 480);
  assert.ok(!JSON.stringify(ab).includes('correta'), 'gabarito não sai para a candidata');
  const gab = MOTOR.MODELOS.find((m) => m.id === 'informatica').questoes.map((q) => q[2]);
  await sim.provasResponder(ent.token, 'informatica', 0, { alternativa: gab[0] });
  await sim.provasResponder(ent.token, 'informatica', 1, { alternativa: (gab[1] + 1) % 4 });
  await assert.rejects(sim.provasResponder(ent.token, 'informatica', 9, { alternativa: 0 }), /Questão inválida/);
  await sim.provasFinalizar(ent.token, 'informatica');
  await assert.rejects(sim.provasAbrir(ent.token, 'informatica'), /já foi enviada/);

  // Relógio do servidor: passou do prazo -> fecha sozinha pelo tempo.
  await sim.provasAbrir(ent.token, 'recepcao');
  agora += 9 * 60 * 1000;
  await assert.rejects(sim.provasResponder(ent.token, 'recepcao', 0, { alternativa: 1 }), /tempo desta prova acabou/);
  const est = await sim.provasEstado(ent.token);
  assert.equal(est.provas.find((p) => p.id === 'recepcao').status, 'enviada');

  // Redação: sem foto não envia.
  await sim.provasAbrir(ent.token, 'redacao');
  await assert.rejects(sim.provasFinalizar(ent.token, 'redacao'), /foto/);
  await sim.provasEnviarFoto(ent.token, 'redacao', 'data:image/jpeg;base64,' + 'A'.repeat(200));
  await sim.provasFinalizar(ent.token, 'redacao');

  // Painel (só admin).
  await assert.rejects(sim.provasListarSessoes('0'.repeat(64)), /Sessão expirada|Entre de novo/);
  const login = await sim.login('admin@previa.com', 'previa123');
  const lista = await sim.provasListarSessoes(login.token);
  const painel = await sim.provasPainel(login.token, lista.sessoes[0].id);
  const t = painel.tentativas[0];
  assert.equal(t.provas.informatica.notaAuto, 3.3);
  assert.equal(t.provas.recepcao.fechadaPor, 'tempo');
  const det = await sim.provasDetalhe(login.token, t.id, 'informatica');
  assert.equal(det.questoes[0].correta, gab[0], 'o avaliador vê o gabarito');
  const ia = await sim.provasCorrigirIA(login.token, t.id, 'redacao');
  assert.equal(ia.correcao.nota, 7.1);
  await sim.provasAjustarNota(login.token, t.id, 'informatica', 8);
  await assert.rejects(sim.provasAjustarNota(login.token, t.id, 'informatica', 11), /0 a 10/);
  const p2 = await sim.provasPainel(login.token, lista.sessoes[0].id);
  assert.equal(p2.tentativas[0].provas.informatica.nota, 8);
  assert.equal(p2.tentativas[0].provas.redacao.nota, 7.1);

  const nova = await sim.provasCriarSessao(login.token, { nome: 'Turma B', provas: ['portugues', 'disc'], discCodigo: 'sel1' });
  assert.match(nova.sessao.codigo, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.deepEqual(nova.sessao.provas, ['portugues', 'disc']);
  await assert.rejects(sim.provasCriarSessao(login.token, { nome: 'Turma C', provas: ['excel'] }));
  await sim.provasSessaoStatus(login.token, nova.sessao.id, 'encerrada');
  await assert.rejects(sim.provasSessaoPublica(nova.sessao.codigo), /encerrada/);
  await sim.provasExcluirSessao(login.token, nova.sessao.id);
});

test('tela da candidata: código do link, relógio, tamanho da foto, faltando, link do DISC', () => {
  assert.equal(PR.codigoDaUrl('?s=abc234'), 'ABC234');
  assert.equal(PR.codigoDaUrl('?x=1&s=ABC234&y=2'), 'ABC234');
  assert.equal(PR.codigoDaUrl('?s=<script>'), '');
  assert.equal(PR.formatarTempo(125), '2:05');
  assert.equal(PR.formatarTempo(0.2), '0:01');
  assert.equal(PR.formatarTempo(null), '');
  assert.deepEqual(PR.medidasFoto(4000, 3000, 1400), { w: 1400, h: 1050 });
  assert.deepEqual(PR.medidasFoto(800, 600, 1400), { w: 800, h: 600 }, 'não aumenta');
  assert.deepEqual(PR.faltando(3, { 0: 1, 2: 0 }), [1]);
  assert.deepEqual(PR.faltandoJulgamento(3, { 0: 1, 20: 2, 1: 0, 22: 3 }), [1, 2], 'precisa da mais E da menos eficaz');
  assert.equal(PR.linkDisc('sel1'), 'index.html?a=SEL1');
  assert.equal(PR.linkDisc('x'), '');
  assert.equal(PR.rotuloStatus({ status: 'andamento', restante: 61 }), 'Continuar · 1:01');
});

test('painel: média só das provas com nota (DISC fora), ranking com corte 50% e texto do resultado', () => {
  const provas = [{ id: 'a', nome: 'A', tipo: 'objetiva' }, { id: 'b', nome: 'B', tipo: 'redacao' }, { id: 'disc', nome: 'DISC', tipo: 'disc' }];
  const tentativas = [
    { id: '1', nome: 'Ana', cracha: '3', provas: { a: { nota: 4 }, b: { nota: 5 }, disc: { status: 'enviada' } } },
    { id: '2', nome: 'Bia', cracha: '1', provas: { a: { nota: 9 }, b: { nota: null } } },
    { id: '3', nome: 'Cris', cracha: '2', provas: {} }
  ];
  assert.deepEqual(AP.mediaDa(tentativas[0], provas), { media: 4.5, notas: 2, faltam: 0 });
  const r = AP.ranking(tentativas, provas);
  assert.deepEqual(r.map((x) => x.nome), ['Bia', 'Ana', 'Cris']);
  assert.equal(r[0].passou, true);
  assert.equal(r[0].faltam, 1);
  assert.equal(r[1].passou, false);
  assert.deepEqual(r[0].destaques, [], 'sem as provas de destaque na sessão, nada a destacar');
  const provas2 = [{ id: 'redacao', tipo: 'redacao' }, { id: 'simulacao', tipo: 'simulacao' }, { id: 'julgamento', tipo: 'julgamento' },
    { id: 'recepcao', tipo: 'objetiva' }];
  assert.deepEqual(AP.destaquesDa({ provas: { simulacao: { nota: 6 }, julgamento: { nota: 8.5 }, redacao: { nota: null } } }, provas2), [
    { id: 'emocional', rotulo: 'Int. emocional', nota: 7.3 }, { id: 'recepcao', rotulo: 'Recepção', nota: null },
    { id: 'redacao', rotulo: 'Redação', nota: null }], 'Int. emocional = média de Simulação e Escolhas difíceis');
  assert.equal(AP.destaquesDa({ provas: { julgamento: { nota: 5 } } }, provas2)[0].nota, 5, 'só uma das duas com nota: vale ela');
  const txt = AP.textoResultado({ sessao: { nome: 'Turma', vaga: 'Recepcionista', data: '2026-12-10' }, provas, tentativas });
  assert.match(txt, /^Resultado: Turma \(Recepcionista\) · 10\/12\/2026/);
  assert.match(txt, /1\. Bia \(crachá 1\) · média 9,0 · PASSOU · faltam 1 nota/);
  assert.match(txt, /2\. Ana \(crachá 3\) · média 4,5 · abaixo do corte/);
  assert.equal(AP.linkSessao({ origin: 'https://x.com', pathname: '/painel/admin.html' }, 'ABC234'), 'https://x.com/painel/provas.html?s=ABC234');
  assert.equal(AP.disponivel({ discApi: API, supabase: true }), false, 'Supabase: só depois de conferir o banco');
  assert.equal(AP.disponivel({ discApi: API, simulada: true, local: { search: '' } }), false, 'prévia só com ?provas=1');
  assert.equal(AP.disponivel({ discApi: API, simulada: true, local: { search: '?provas=1' } }), true);
});

test('QR code: versão certa para o tamanho, padrões de localização e máscara válida', () => {
  const q = QR.gerar('https://disc.gestaosemcaos.com.br/provas.html?s=ABC234');
  assert.equal(q.versao, 4);
  assert.equal(q.tamanho, 33);
  // Cantos com o quadrado de localização 7×7 (borda escura, anel claro, miolo escuro).
  for (const [x0, y0] of [[0, 0], [q.tamanho - 7, 0], [0, q.tamanho - 7]]) {
    assert.equal(q.modulos[y0][x0], true);
    assert.equal(q.modulos[y0 + 1][x0 + 1], false);
    assert.equal(q.modulos[y0 + 3][x0 + 3], true);
  }
  assert.ok(q.mascara >= 0 && q.mascara <= 7);
  assert.equal(QR.gerar('x').versao, 1);
  assert.throws(() => QR.gerar('x'.repeat(300)), /grande demais/);
  assert.match(QR.caminhoSvg(QR.gerar('x'), 4), /^M4 4h1v1h-1z/);
});

test('gabarito real nunca no repositório: só questões fictícias na prévia; migração sem questões', () => {
  const raiz = path.join(__dirname, '..');
  const mig = fs.readFileSync(path.join(raiz, 'supabase/migrations/20261210120000_provas_presenciais.sql'), 'utf8');
  assert.ok(!/insert into public\.provas_questoes/i.test(mig), 'a migração não carrega questões');
  const sim = fs.readFileSync(path.join(raiz, 'js/provas-simulada.js'), 'utf8');
  assert.match(sim, /FICTÍCIAS/);
  // A tela pública não fala "Notus".
  for (const arq of ['provas.html', 'js/provas-resposta.js']) {
    assert.ok(!/notus/i.test(fs.readFileSync(path.join(raiz, arq), 'utf8').replace(/assets\/notus\.css/g, '')), arq + ' cita Notus');
  }
});

test('prévia: simulação (uma mensagem por vez, 2 min cada) e escolhas difíceis (mais e menos eficaz)', async () => {
  let agora = Date.parse('2026-12-11T12:00:00Z');
  const sim = SIM.criar({ latenciaMs: 0, armazenamento: memoria(), agora: () => agora });
  const ent = await sim.provasEntrar(MOTOR.SESSAO_DEMO, 'Lia Prado', '30');
  let ab = await sim.provasAbrir(ent.token, 'simulacao');
  assert.equal(ab.prova.mensagens.length, 1, 'o roteiro não aparece antes');
  assert.equal(ab.prova.restanteMensagem, 120);
  await assert.rejects(sim.provasResponder(ent.token, 'simulacao', 1, { texto: 'x' }), /mensagem atual/);
  const roteiro = MOTOR.MODELOS.find((m) => m.id === 'simulacao').mensagens;
  const r = await sim.provasResponder(ent.token, 'simulacao', 0, { texto: 'Bom dia! Peço desculpas pela espera.' });
  assert.equal(r.proxima, null, 'a próxima mensagem é escrita pela paciente (IA)');
  assert.equal(r.pendente, true);
  await assert.rejects(sim.provasResponder(ent.token, 'simulacao', 1, { texto: 'x' }), /digitando/);
  await assert.rejects(sim.provasResponder(ent.token, 'simulacao', 1, { texto: 'x'.repeat(601) }), /digitando|600/);
  const fala = await sim.provasPaciente(ent.token, 'simulacao', 1);
  assert.match(fala.mensagem.texto, /obrigada/, 'acolheu: a paciente baixa o tom');
  assert.ok(fala.mensagem.texto.includes(roteiro[1].texto), 'e segue a etapa');
  assert.equal(fala.restanteMensagem, 120);
  assert.equal((await sim.provasPaciente(ent.token, 'simulacao', 1)).mensagem.texto, fala.mensagem.texto, 'a mesma fala, sem gerar de novo');
  await assert.rejects(sim.provasPaciente(ent.token, 'simulacao', 2), /fora de ordem/);
  agora += 3 * 60 * 1000;
  ab = await sim.provasAbrir(ent.token, 'simulacao');
  assert.match(ab.prova.textos['1'], /sem resposta/, 'passou do tempo: segue para a próxima');
  assert.equal(ab.prova.mensagens.length, 3, 'a 3ª abre o cenário 2 com o texto da etapa');
  assert.equal(ab.prova.mensagens[2].texto, roteiro[2].texto);
  await sim.provasResponder(ent.token, 'simulacao', 2, { texto: 'ok' });
  agora += 40 * 1000;
  ab = await sim.provasAbrir(ent.token, 'simulacao');
  assert.equal(ab.prova.mensagens[3].texto, roteiro[3].texto, 'paciente sem resposta por 30 s: vale o texto da etapa');

  const q = MOTOR.MODELOS.find((m) => m.id === 'julgamento').questoes;
  await sim.provasAbrir(ent.token, 'julgamento');
  await sim.provasResponder(ent.token, 'julgamento', 0, { alternativa: q[0][2], texto: 'mais' });
  await sim.provasResponder(ent.token, 'julgamento', 0, { alternativa: q[0][3], texto: 'menos' });
  await sim.provasResponder(ent.token, 'julgamento', 1, { alternativa: q[1][2], texto: 'mais' });
  await sim.provasFinalizar(ent.token, 'julgamento');
  const login = await sim.login('admin@previa.com', 'previa123');
  const lista = await sim.provasListarSessoes(login.token);
  const painel = await sim.provasPainel(login.token, lista.sessoes[0].id);
  const t = painel.tentativas.find((x) => x.nome === 'Lia Prado');
  assert.equal(t.provas.julgamento.notaAuto, 7.5, '3 de 4 pontos');
  const det = await sim.provasDetalhe(login.token, t.id, 'julgamento');
  assert.equal(det.questoes[0].respostaPior, q[0][3]);
  await sim.provasFinalizar(ent.token, 'simulacao');
  const ds = await sim.provasDetalhe(login.token, t.id, 'simulacao');
  assert.deepEqual(ds.conversa.map((c) => c.origem), ['fixa', 'ia', 'fixa', 'fixa']);
  const ia = await sim.provasCorrigirIA(login.token, t.id, 'simulacao');
  assert.ok(ia.correcao.criterios.every((c) => c.evidencia), 'cada critério com evidência');
});
