// Edge Function "provas-corrigir" (supabase/funcoes-compartilhadas/provas.js): sem chave = erro claro; quem não é da equipe
// para no banco antes da IA; pedido à IA com a foto (redação) ou as respostas (WhatsApp) e a regra de não avaliar idade,
// sexo, aparência ou caligrafia; resposta da IA validada e gravada pelo JWT de quem chamou.
import test from 'node:test';
import assert from 'node:assert/strict';
import { atenderProvas, montarPedidoIA, lerRespostaIA, PROVAS_MSG_SEM_CHAVE, PROVAS_MODELO_IA, PROVAS_REGRA } from '../../supabase/funcoes-compartilhadas/provas.js';

const TENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const FOTO = 'data:image/jpeg;base64,' + Buffer.alloc(120, 3).toString('base64');
const DET_RED = { ok: true, modelo: { tipo: 'redacao', tema: 'Paciente atrasada', criterios: ['Empatia e postura', 'Português'] }, foto: FOTO };
const DET_WPP = { ok: true, modelo: { tipo: 'aberta', mensagens: ['Quanto custa?', 'Posso trocar?'], criterios: ['Cordialidade'] }, textos: { 0: 'Olá! Posso ajudar.' } };

function req(corpo, auth = 'Bearer jwt-dona', origin = 'https://disc.gestaosemcaos.com.br') {
  return new Request('https://x.supabase.co/functions/v1/provas-corrigir', {
    method: 'POST', headers: { authorization: auth, origin, 'content-type': 'application/json' }, body: JSON.stringify(corpo)
  });
}
function base({ chave = 'chave-de-teste', det = DET_RED, iaTexto, iaStatus = 200 } = {}) {
  const chamadas = { rpc: [], ia: [] };
  return {
    chamadas,
    env: { ANTHROPIC_API_KEY: chave, SITE_URL: 'https://disc.gestaosemcaos.com.br' },
    async rpcComo(auth, nome, args) {
      chamadas.rpc.push({ auth, nome, args });
      if (auth !== 'Bearer jwt-dona') return { ok: false, erro: 'Sem permissão.' };
      if (nome === 'provas_detalhe') return det;
      if (nome === 'provas_gravar_correcao') return { ok: true, id: 'c1', nota: args.p_correcao.nota };
      return { ok: false, erro: '?' };
    },
    async fetch(url, opcoes) {
      chamadas.ia.push({ url, corpo: JSON.parse(opcoes.body), headers: opcoes.headers });
      return { status: iaStatus, ok: iaStatus === 200, json: async () => ({ content: [{ type: 'text', text: iaTexto ||
        '```json\n{"nota": 7.46, "criterios": [{"nome": "Português", "nota": 7, "motivo": "Poucos erros."}], "comentario": "Boa.", "transcricao": "Bom dia"}\n```' }] }) };
    }
  };
}
const ler = async (r) => r.json();

test('sem a chave ANTHROPIC_API_KEY: "Chave da IA não cadastrada" e nada vai para a IA', async () => {
  const b = base({ chave: '' });
  const r = await ler(await atenderProvas(req({ tentativaId: TENT, modelo: 'redacao' }), b));
  assert.equal(r.ok, false);
  assert.equal(r.erro, PROVAS_MSG_SEM_CHAVE);
  assert.match(r.erro, /Chave da IA não cadastrada/);
  assert.equal(b.chamadas.ia.length, 0);
});

test('quem não é da equipe para no banco (Sem permissão) antes da IA; sem JWT pede para entrar de novo', async () => {
  const b = base();
  assert.equal((await ler(await atenderProvas(req({ tentativaId: TENT, modelo: 'redacao' }, 'Bearer jwt-outro'), b))).erro, 'Sem permissão.');
  assert.equal(b.chamadas.ia.length, 0);
  assert.equal((await ler(await atenderProvas(req({ tentativaId: TENT, modelo: 'redacao' }, ''), b))).sessaoExpirada, true);
  assert.equal((await ler(await atenderProvas(req({ tentativaId: 'x', modelo: 'redacao' }), b))).erro, 'Prova não encontrada.');
});

test('redação: manda a foto + regra (sem idade, sexo, aparência ou caligrafia), modelo claude-sonnet-5-5; grava a correção', async () => {
  const b = base();
  const resp = await atenderProvas(req({ tentativaId: TENT, modelo: 'redacao' }), b);
  assert.equal(resp.headers.get('access-control-allow-origin'), 'https://disc.gestaosemcaos.com.br');
  const r = await ler(resp);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.correcao.nota, 7.5);
  const ia = b.chamadas.ia[0];
  assert.equal(ia.corpo.model, PROVAS_MODELO_IA);
  assert.equal(PROVAS_MODELO_IA, 'claude-sonnet-5-5');
  assert.equal(ia.headers['x-api-key'], 'chave-de-teste');
  assert.match(ia.corpo.system, /idade, sexo, aparência ou caligrafia/);
  assert.equal(ia.corpo.messages[0].content[0].type, 'image');
  assert.equal(ia.corpo.messages[0].content[0].source.media_type, 'image/jpeg');
  const grava = b.chamadas.rpc.find((c) => c.nome === 'provas_gravar_correcao');
  assert.equal(grava.auth, 'Bearer jwt-dona', 'grava com o JWT de quem chamou');
  assert.equal(grava.args.p_correcao.modeloIa, 'claude-sonnet-5-5');
});

test('WhatsApp: respostas da candidata entram como material (entre <<< >>>), em branco marcado; vazio não chama a IA', async () => {
  const p = montarPedidoIA(DET_WPP);
  assert.match(p.content[0].text, /<<<Olá! Posso ajudar\.>>>/);
  assert.match(p.content[0].text, /\(em branco\)/);
  assert.equal(p.system, PROVAS_REGRA);
  assert.throws(() => montarPedidoIA({ modelo: DET_WPP.modelo, textos: {} }), /vazias/);
  assert.throws(() => montarPedidoIA({ modelo: { tipo: 'redacao' }, foto: null }), /foto/);
  assert.throws(() => montarPedidoIA({ modelo: { tipo: 'objetiva' } }), /Só WhatsApp, redação e simulação/);
});

test('simulação: conversa por cenário, critérios com evidência, sem orientação clínica; regra sem idade/sexo/aparência', () => {
  const det = { modelo: { tipo: 'simulacao', criterios: ['Calma e autocontrole', 'Responsabilidade'],
    mensagens: [{ cenario: 'C1', texto: 'Estou esperando há 40 min!' }, { cenario: 'C1', texto: 'Quero desconto.' },
      { cenario: 'C2', texto: 'Está roxo, é normal?' }] },
    textos: { 0: 'Peço desculpas, Renata.', 1: '(sem resposta)' } };
  const p = montarPedidoIA(det);
  const t = p.content[0].text;
  assert.match(t, /### C1[\s\S]*### C2/);
  assert.equal((t.match(/### C1/g) || []).length, 1, 'cabeçalho do cenário uma vez só');
  assert.match(t, /Candidata: <<<Peço desculpas, Renata\.>>>/);
  assert.match(t, /Candidata: <<<\(em branco\)>>>/);
  assert.match(t, /orientação clínica/);
  assert.match(t, /"evidencia"/);
  assert.match(p.system, /idade, sexo, aparência ou caligrafia/);
  assert.throws(() => montarPedidoIA({ modelo: det.modelo, textos: {} }), /simulação ainda está vazia/);
  // A paciente é IA: a correção lê o que ela de fato escreveu (conversa), não o texto da etapa.
  const t2 = montarPedidoIA({ ...det, conversa: [{ questao: 0, texto: 'Estou esperando há 40 min!' }, { questao: 1, texto: 'E aí? Quero desconto JÁ.' }] }).content[0].text;
  assert.match(t2, /Paciente: E aí\? Quero desconto JÁ\./);
  assert.ok(!t2.includes('Paciente: Quero desconto.'));
  assert.match(t2, /interpretada por IA/);
  const r = lerRespostaIA('{"nota": 7, "criterios": [{"nome": "Calma e autocontrole", "nota": 8, "motivo": "ok", "evidencia": "Peço desculpas"}]}');
  assert.equal(r.criterios[0].evidencia, 'Peço desculpas');
});

test('resposta da IA: JSON validado (nota 0–10, uma casa); lixo ou nota fora da faixa vira erro amigável', async () => {
  assert.deepEqual(lerRespostaIA('{"nota": "8,25", "criterios": [], "comentario": "ok"}'), { nota: 8.3, criterios: [], comentario: 'ok', transcricao: '' });
  assert.deepEqual(lerRespostaIA('{"nota": 5, "criterios": [{"nome": "X", "nota": 5, "motivo": "m"}]}').criterios, [{ nome: 'X', nota: 5, motivo: 'm', evidencia: '' }]);
  assert.equal(lerRespostaIA('{"nota": 12}'), null);
  assert.equal(lerRespostaIA('sem json'), null);
  const r = await ler(await atenderProvas(req({ tentativaId: TENT, modelo: 'redacao' }), base({ iaTexto: 'não sei' })));
  assert.match(r.erro, /não conseguiu corrigir/);
  const lim = await ler(await atenderProvas(req({ tentativaId: TENT, modelo: 'redacao' }), base({ iaStatus: 429 })));
  assert.match(lim.erro, /Limite da IA/);
});
