/*
 * Provas presenciais — motor da PRÉVIA (API simulada). Mesmas regras e mensagens da migração
 * supabase/migrations/20261210120000_provas_presenciais.sql (catálogo revisto em 20261211120000_provas_recepcao.sql), guardado no armazenamento do navegador.
 * As questões daqui são FICTÍCIAS (as de verdade, com gabarito, ficam só no banco — nunca no repositório).
 * UMD: window.DISC_PROVAS_SIM / module.exports = { criarMotor, MODELOS, SESSAO_DEMO }.
 */
(function (root) {
  'use strict';

  var SESSAO_DEMO = 'TESTE2';
  var SEG_MENSAGEM = 120; // simulação: tempo de cada resposta
  var MSG_SEM_ACESSO = 'Acesso não encontrado. Entre de novo com nome e crachá.';
  var MSG_SESSAO = 'Sessão não encontrada ou encerrada. Confira o link com o avaliador.';

  // Catálogo (igual ao do banco) + questões fictícias de exemplo (gabarito da PRÉVIA, não o real).
  var MODELOS = [
    // Simulação: roteiro FICTÍCIO de exemplo (o real fica só no banco). Uma mensagem por vez, até 2 min por resposta.
    { id: 'simulacao', nome: 'Simulação com paciente', tipo: 'simulacao', minutos: 20, ordem: 1,
      mensagens: [
        { cenario: 'Cenário 1 · Exemplo: paciente esperando na recepção.', texto: 'Oi, estou esperando faz tempo. Vai demorar muito?' },
        { cenario: 'Cenário 1 · Exemplo: paciente esperando na recepção.', texto: 'Já é a segunda vez que isso acontece. Assim fica difícil.' },
        { cenario: 'Cenário 2 · Exemplo: paciente com dúvida depois da sessão.', texto: 'Oi! Fiz limpeza de pele ontem e a pele está vermelha. É normal?' },
        { cenario: 'Cenário 2 · Exemplo: paciente com dúvida depois da sessão.', texto: 'Preciso de uma resposta logo, tenho um evento amanhã.' }
      ],
      criterios: ['Calma e autocontrole', 'Empatia e acolhimento', 'Responsabilidade', 'Solução e encaminhamento', 'Educação e elegância na escrita'] },
    // Escolhas difíceis: situações FICTÍCIAS; [enunciado, [4 opções], mais eficaz, menos eficaz].
    { id: 'julgamento', nome: 'Escolhas difíceis', tipo: 'julgamento', minutos: 10, ordem: 2, questoes: [
      ['Exemplo: a impressora parou e uma paciente espera o recibo.', ['Pede desculpas e manda o recibo por e-mail na hora', 'Pede que ela volte outro dia para buscar',
        'Explica que a impressora quebrou e espera a técnica chegar', 'Escreve um recibo à mão sem os dados da clínica'], 0, 1],
      ['Exemplo: uma paciente pede para trocar a data do pacote já pago.', ['Diz que pacote pago não muda', 'Troca sem registrar no sistema',
        'Confere a regra do pacote, oferece as datas possíveis e registra a troca', 'Pede que ela fale com a doutora sobre isso'], 2, 1]
    ] },
    { id: 'recepcao', nome: 'Recepção e atendimento', tipo: 'objetiva', minutos: 8, ordem: 2, questoes: [
      ['Uma paciente chega e você está ao telefone. O que fazer?', ['Ignorar até desligar', 'Sinalizar que já vai atendê-la', 'Desligar na cara', 'Pedir que volte depois'], 1],
      ['Ao confirmar uma consulta, o mais importante é:', ['Data, hora e nome certos', 'Falar rápido', 'Mandar só um emoji', 'Não confirmar'], 0]
    ] },
    { id: 'portugues', nome: 'Português e comunicação', tipo: 'objetiva', minutos: 8, ordem: 3, questoes: [
      ['Qual frase está escrita corretamente?', ['Nós vai ligar amanhã.', 'Nós vamos ligar amanhã.', 'Nós vamo ligar amanhã.', 'Nóis vamos ligar amanhã.'], 1],
      ['Qual mensagem é mais educada?', ['Oi. Responde aí.', 'Bom dia! Posso ajudar?', 'Fala.', 'Que foi?'], 1]
    ] },
    { id: 'matematica', nome: 'Matemática do caixa', tipo: 'objetiva', minutos: 8, ordem: 4, questoes: [
      ['Quanto é 15% de 200?', ['15', '20', '30', '35'], 2],
      ['Um pacote custa R$ 12,00. Quanto custam 4?', ['R$ 36,00', 'R$ 44,00', 'R$ 46,00', 'R$ 48,00'], 3]
    ] },
    { id: 'informatica', nome: 'Informática na recepção', tipo: 'objetiva', minutos: 8, ordem: 5, questoes: [
      ['Qual atalho copia um texto selecionado?', ['Ctrl + V', 'Ctrl + C', 'Ctrl + Z', 'Ctrl + P'], 1],
      ['Onde ficam os arquivos apagados antes de sumir de vez?', ['Na Lixeira', 'Na Área de trabalho', 'No Bloco de notas', 'Na Calculadora'], 0],
      ['Para anexar um documento num e-mail, você usa:', ['O botão Responder', 'O clipe de papel (Anexar)', 'A caixa Spam', 'O Assunto'], 1]
    ] },
    { id: 'whatsapp', nome: 'Atendimento no WhatsApp', tipo: 'aberta', minutos: 10, ordem: 6,
      mensagens: ['Oi, quanto custa o botox? Vi em outra clínica bem mais barato.',
        'Marquei amanhã às 15h mas não vou conseguir ir. Dá pra trocar?'],
      criterios: ['Educação e elegância na comunicação', 'Inteligência emocional (calma, empatia, autocontrole)', 'Solução do problema',
        'Conduz ao agendamento', 'Português'] },
    { id: 'redacao', nome: 'Redação', tipo: 'redacao', minutos: 20, ordem: 7,
      tema: 'Uma paciente chega 25 minutos atrasada, irritada, e diz que ninguém confirmou o horário dela. A agenda da doutora está cheia. ' +
        'Escreva como você conduziria essa situação, do primeiro "bom dia" até a solução.',
      criterios: ['Educação e elegância na comunicação', 'Inteligência emocional (calma, empatia, autocontrole)', 'Solução do problema', 'Português'] },
    { id: 'disc', nome: 'Perfil DISC', tipo: 'disc', minutos: 0, ordem: 8 }
  ];

  function erro(msg, extra) {
    var r = { ok: false, erro: msg };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) r[k] = extra[k];
    return r;
  }
  function modelo(id) { for (var i = 0; i < MODELOS.length; i++) if (MODELOS[i].id === id) return MODELOS[i]; return null; }
  function qtdQuestoes(m) {
    return (m.tipo === 'objetiva' || m.tipo === 'julgamento') ? m.questoes.length : ((m.tipo === 'aberta' || m.tipo === 'simulacao') ? m.mensagens.length : 0);
  }
  function modeloJson(m) { return { id: m.id, nome: m.nome, tipo: m.tipo, minutos: m.minutos, ordem: m.ordem, questoes: qtdQuestoes(m) }; }
  function modeloCompleto(m) {
    var o = modeloJson(m);
    o.tema = m.tema || ''; o.mensagens = (m.mensagens || []).slice(); o.criterios = (m.criterios || []).slice();
    return o;
  }

  /**
   * opcoes: { ler(): estado|null, gravar(estado), agora(): ms, hex(n): string, discCodigo: 'SEL1' }
   * Devolve { publico(acao, corpo), admin(acao, corpo, usuario) } no formato {ok, ...} das RPCs.
   */
  function criarMotor(opcoes) {
    var agora = opcoes.agora || function () { return Date.now(); };
    var hex = opcoes.hex;
    var discPadrao = opcoes.discCodigo || '';

    function vazio() { return { sessoes: [], tentativas: [], feitas: [], respostas: [], fotos: [], correcoes: [], simMsgs: [] }; }
    function ler() {
      var e = opcoes.ler();
      if (!e || !Array.isArray(e.sessoes)) {
        e = vazio();
        e.sessoes.push({ id: 'sessao_previa_' + SESSAO_DEMO.toLowerCase(), codigo: SESSAO_DEMO, nome: 'Seleção de recepcionistas (exemplo)',
          vaga: 'Recepcionista', data: new Date(agora()).toISOString().slice(0, 10), provas: MODELOS.map(function (m) { return m.id; }),
          discCodigo: discPadrao, status: 'aberta', maxCandidatas: 200, criadoEm: new Date(agora()).toISOString() });
        opcoes.gravar(e);
      }
      return e;
    }
    function iso(ms) { return ms == null ? null : new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'); }
    function restante(prazo) { return prazo == null ? null : Math.max(0, Math.ceil((prazo - agora()) / 1000)); }
    function sessaoPorCodigo(e, c) {
      var cod = String(c == null ? '' : c).trim().toUpperCase();
      return e.sessoes.filter(function (s) { return s.codigo === cod && s.status === 'aberta'; })[0] || null;
    }
    function tentativa(e, token) {
      var t = String(token == null ? '' : token).trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(t)) return null;
      return e.tentativas.filter(function (x) { return x.token === t; })[0] || null;
    }
    function feita(e, tid, mid) { return e.feitas.filter(function (f) { return f.tentativaId === tid && f.modeloId === mid; })[0] || null; }
    function resposta(e, tid, mid, q) {
      return e.respostas.filter(function (r) { return r.tentativaId === tid && r.modeloId === mid && r.questao === q; })[0] || null;
    }
    function calcularNota(e, f) {
      var m = modelo(f.modeloId);
      if (!m || (m.tipo !== 'objetiva' && m.tipo !== 'julgamento')) return;
      var acertos = 0;
      m.questoes.forEach(function (q, i) {
        var r = resposta(e, f.tentativaId, m.id, i);
        if (r && r.alternativa === q[2]) acertos++;
        if (m.tipo === 'julgamento') { var w = resposta(e, f.tentativaId, m.id, i + 20); if (w && w.alternativa === q[3]) acertos++; }
      });
      f.acertos = acertos; f.total = m.questoes.length * (m.tipo === 'julgamento' ? 2 : 1);
      f.notaAuto = f.total ? Math.round(acertos * 100 / f.total) / 10 : null;
    }
    function fecharVencidas(e, tid) {
      e.feitas.forEach(function (f) {
        if (f.tentativaId === tid && f.enviadaEm == null && f.prazo != null && f.prazo <= agora()) {
          f.enviadaEm = f.prazo; f.fechadaPor = 'tempo'; calcularNota(e, f);
        }
      });
    }
    // Simulação: {n respondidas, prazo da mensagem atual}; resposta atrasada (prazo + 15 s) vira "sem resposta" e segue.
    // Simulação (mesma regra do banco): a 1ª mensagem de cada cenário chega na hora com o texto da etapa; as outras a
    // paciente (IA; aqui, uma imitação) escreve, e se demorar mais de 30 s vale o texto da etapa. O relógio de 2 min de cada
    // resposta conta a partir da chegada da mensagem. Devolve {n: respostas dadas, prazo: null se a paciente está escrevendo}.
    function simMsgs(e) { if (!e.simMsgs) e.simMsgs = []; return e.simMsgs; }
    function simMsg(e, tid, mid, q) {
      return simMsgs(e).filter(function (x) { return x.tentativaId === tid && x.modeloId === mid && x.questao === q; })[0] || null;
    }
    function abreCenario(msgs, k) { return k === 0 || (msgs[k] || {}).cenario !== (msgs[k - 1] || {}).cenario; }
    function simConversa(e, t, m) {
      return simMsgs(e).filter(function (x) { return x.tentativaId === t.id && x.modeloId === m.id; })
        .sort(function (a, b) { return a.questao - b.questao; })
        .map(function (x) { return { cenario: m.mensagens[x.questao].cenario, texto: x.texto }; });
    }
    function simAvancar(e, t, m) {
      var rs = e.respostas.filter(function (r) { return r.tentativaId === t.id && r.modeloId === m.id; });
      var n = rs.length;
      var ultima = rs.length ? Math.max.apply(null, rs.map(function (r) { return r.em || 0; })) : feita(e, t.id, m.id).iniciadaEm;
      var prazo = null;
      while (n < m.mensagens.length) {
        var sm = simMsg(e, t.id, m.id, n);
        if (!sm) {
          var chegou;
          if (abreCenario(m.mensagens, n)) chegou = ultima;
          else if (agora() > ultima + 30000) chegou = ultima + 30000;
          else break;
          sm = { tentativaId: t.id, modeloId: m.id, questao: n, texto: m.mensagens[n].texto, origem: 'fixa', em: chegou };
          simMsgs(e).push(sm);
        }
        prazo = sm.em + SEG_MENSAGEM * 1000;
        if (agora() <= prazo + 15000) break;
        e.respostas.push({ tentativaId: t.id, modeloId: m.id, questao: n, alternativa: null, texto: '(sem resposta: o tempo da mensagem acabou)', em: prazo });
        ultima = prazo; n++; prazo = null;
      }
      return { n: n, prazo: prazo };
    }
    function notaIa(e, tid, mid) {
      var c = e.correcoes.filter(function (x) { return x.tentativaId === tid && x.modeloId === mid; });
      return c.length ? c[c.length - 1].nota : null;
    }
    function sessaoJson(e, s) {
      return { id: s.id, codigo: s.codigo, nome: s.nome, vaga: s.vaga, data: s.data, provas: s.provas.slice(), discCodigo: s.discCodigo,
        status: s.status, maxCandidatas: s.maxCandidatas, criadoEm: s.criadoEm,
        candidatas: e.tentativas.filter(function (t) { return t.sessaoId === s.id; }).length };
    }
    function modelosDa(s) { return MODELOS.filter(function (m) { return s.provas.indexOf(m.id) >= 0; }); }
    function podeResponder(e, t, mid) {
      if (!t) return erro(MSG_SEM_ACESSO, { semAcesso: true });
      var f = feita(e, t.id, mid);
      if (!f) return erro('Abra a prova antes de responder.');
      if (f.enviadaEm != null) return erro('Esta prova já foi enviada.', { enviada: true });
      if (f.prazo != null && agora() > f.prazo + 5000) { fecharVencidas(e, t.id); opcoes.gravar(e); return erro('O tempo desta prova acabou.', { enviada: true, tempo: true }); }
      return null;
    }

    var publicas = {
      'provas.sessao': function (e, c) {
        var s = sessaoPorCodigo(e, c.codigo);
        if (!s) return erro(MSG_SESSAO);
        return { ok: true, sessao: { codigo: s.codigo, nome: s.nome, vaga: s.vaga, data: s.data }, provas: modelosDa(s).map(modeloJson) };
      },
      'provas.entrar': function (e, c) {
        var s = sessaoPorCodigo(e, c.codigo);
        if (!s) return erro(MSG_SESSAO);
        var nome = String(c.nome == null ? '' : c.nome).trim().replace(/\s+/g, ' ');
        var cracha = String(c.cracha == null ? '' : c.cracha).trim();
        if (nome.length < 3 || nome.length > 120 || !/^\S+ \S/.test(nome)) return erro('Escreva nome e sobrenome.');
        if (!/^[0-9]{1,4}$/.test(cracha)) return erro('O crachá é um número (até 4 algarismos).');
        cracha = String(Number(cracha));
        var t = e.tentativas.filter(function (x) { return x.sessaoId === s.id && x.cracha === cracha; })[0];
        if (t) {
          if (t.nome.toLowerCase() !== nome.toLowerCase()) return erro('Este crachá já está em uso nesta sessão. Fale com o avaliador.');
          t.ultimoEm = agora(); opcoes.gravar(e);
          return { ok: true, token: t.token, nome: t.nome, cracha: t.cracha, retomada: true };
        }
        if (e.tentativas.filter(function (x) { return x.sessaoId === s.id; }).length >= s.maxCandidatas) {
          return erro('Esta sessão já está com todas as vagas preenchidas. Fale com o avaliador.');
        }
        t = { id: 'tent_' + hex(8), sessaoId: s.id, nome: nome, cracha: cracha, token: hex(32), criadoEm: agora(), ultimoEm: agora() };
        e.tentativas.push(t); opcoes.gravar(e);
        return { ok: true, token: t.token, nome: t.nome, cracha: t.cracha };
      },
      'provas.estado': function (e, c) {
        var t = tentativa(e, c.tokenProva);
        if (!t) return erro(MSG_SEM_ACESSO, { semAcesso: true });
        var s = e.sessoes.filter(function (x) { return x.id === t.sessaoId; })[0];
        fecharVencidas(e, t.id); t.ultimoEm = agora(); opcoes.gravar(e);
        return { ok: true, nome: t.nome, cracha: t.cracha, sessao: { codigo: s.codigo, nome: s.nome, vaga: s.vaga, status: s.status },
          discCodigo: s.discCodigo,
          provas: modelosDa(s).map(function (m) {
            var f = feita(e, t.id, m.id);
            var o = modeloJson(m);
            o.status = !f ? 'nova' : (f.enviadaEm == null ? 'andamento' : 'enviada');
            o.restante = f && f.enviadaEm == null ? restante(f.prazo) : null;
            return o;
          }) };
      },
      'provas.abrir': function (e, c) {
        var t = tentativa(e, c.tokenProva);
        if (!t) return erro(MSG_SEM_ACESSO, { semAcesso: true });
        var s = e.sessoes.filter(function (x) { return x.id === t.sessaoId; })[0];
        var m = modelo(c.modelo);
        if (!m || s.provas.indexOf(m.id) < 0) return erro('Prova não encontrada nesta sessão.');
        fecharVencidas(e, t.id);
        var f = feita(e, t.id, m.id);
        if (f && f.enviadaEm != null) { opcoes.gravar(e); return erro('Esta prova já foi enviada.', { enviada: true }); }
        if (!f) {
          if (s.status !== 'aberta') return erro('A sessão foi encerrada pelo avaliador.', { encerrada: true });
          f = { tentativaId: t.id, modeloId: m.id, iniciadaEm: agora(), prazo: m.minutos > 0 ? agora() + m.minutos * 60000 : null,
            enviadaEm: null, fechadaPor: null, acertos: null, total: null, notaAuto: null, notaAjustada: null };
          e.feitas.push(f);
        }
        t.ultimoEm = agora(); opcoes.gravar(e);
        var respostas = {}, textos = {};
        e.respostas.forEach(function (r) {
          if (r.tentativaId !== t.id || r.modeloId !== m.id) return;
          if (r.alternativa != null) respostas[String(r.questao)] = r.alternativa;
          if (r.texto != null) textos[String(r.questao)] = r.texto;
        });
        var p = modeloJson(m);
        p.restante = restante(f.prazo); p.tema = m.tema || ''; p.mensagens = (m.mensagens || []).slice();
        p.restanteMensagem = null;
        if (m.tipo === 'simulacao') {
          var sa = simAvancar(e, t, m);
          opcoes.gravar(e);
          e.respostas.forEach(function (r) { if (r.tentativaId === t.id && r.modeloId === m.id && r.texto != null) textos[String(r.questao)] = r.texto; });
          p.mensagens = simConversa(e, t, m);
          p.restanteMensagem = sa.prazo != null ? restante(sa.prazo) : null;
          p.pendente = sa.n < m.mensagens.length && sa.prazo == null;
        }
        p.discCodigo = m.tipo === 'disc' ? s.discCodigo : null;
        p.questoesLista = (m.questoes || []).map(function (q) { return { enunciado: q[0], alternativas: q[1].slice() }; });
        p.respostas = respostas; p.textos = textos;
        p.temFoto = e.fotos.some(function (x) { return x.tentativaId === t.id && x.modeloId === m.id; });
        return { ok: true, prova: p };
      },
      'provas.responder': function (e, c) {
        var t = tentativa(e, c.tokenProva);
        var b = podeResponder(e, t, c.modelo);
        if (b) return b;
        var m = modelo(c.modelo);
        var q = typeof c.questao === 'number' ? c.questao : -1;
        if (m.tipo === 'simulacao') {
          if (!(q >= 0 && q < m.mensagens.length) || q % 1) return erro('Questão inválida.');
          var sa = simAvancar(e, t, m);
          if (q < sa.n) { opcoes.gravar(e); return erro('Esta mensagem já foi respondida.', { jaRespondida: true }); }
          if (q > sa.n) { opcoes.gravar(e); return erro('Responda a mensagem atual primeiro.'); }
          if (sa.prazo == null) { opcoes.gravar(e); return erro('A paciente ainda está digitando. Aguarde a mensagem.', { pendente: true }); }
          if (c.texto != null && String(c.texto).length > 600) return erro('Resposta grande demais (até 600 letras).');
          var txt = String(c.texto == null ? '' : c.texto);
          e.respostas.push({ tentativaId: t.id, modeloId: m.id, questao: q, alternativa: null, texto: txt.trim() ? txt : '(sem resposta)', em: agora() });
          t.ultimoEm = agora();
          var sb = simAvancar(e, t, m);
          var prox = simMsg(e, t.id, m.id, q + 1);
          opcoes.gravar(e);
          return { ok: true, restante: restante(feita(e, t.id, m.id).prazo),
            proxima: prox ? { cenario: m.mensagens[q + 1].cenario, texto: prox.texto } : null,
            restanteMensagem: sb.prazo != null ? restante(sb.prazo) : null, pendente: sb.n < m.mensagens.length && sb.prazo == null };
        }
        if (m.tipo === 'julgamento') {
          if (!(q >= 0 && q < m.questoes.length) || q % 1) return erro('Questão inválida.');
          if (!(c.alternativa >= 0 && c.alternativa <= 3) || c.alternativa % 1) return erro('Alternativa inválida.');
          var papel = c.texto == null ? 'mais' : c.texto;
          if (papel !== 'mais' && papel !== 'menos') return erro('Marque a mais ou a menos eficaz.');
          var slot = papel === 'menos' ? q + 20 : q, outro = papel === 'menos' ? q : q + 20;
          e.respostas = e.respostas.filter(function (x) {
            return !(x.tentativaId === t.id && x.modeloId === m.id && x.questao === outro && x.alternativa === c.alternativa);
          });
          var rj = resposta(e, t.id, m.id, slot);
          if (!rj) { rj = { tentativaId: t.id, modeloId: m.id, questao: slot, alternativa: null, texto: null }; e.respostas.push(rj); }
          rj.alternativa = c.alternativa;
          t.ultimoEm = agora(); opcoes.gravar(e);
          return { ok: true, restante: restante(feita(e, t.id, m.id).prazo) };
        }
        if (m.tipo === 'objetiva') {
          if (!(q >= 0 && q < m.questoes.length) || q % 1) return erro('Questão inválida.');
          if (!(c.alternativa >= 0 && c.alternativa <= 3) || c.alternativa % 1) return erro('Alternativa inválida.');
        } else if (m.tipo === 'aberta') {
          if (!(q >= 0 && q < m.mensagens.length) || q % 1) return erro('Questão inválida.');
          if (typeof c.texto !== 'string' || c.texto.length > 4000) return erro('Resposta grande demais (até 4.000 letras).');
        } else return erro('Esta prova não tem questões para responder.');
        var r = resposta(e, t.id, m.id, q);
        if (!r) { r = { tentativaId: t.id, modeloId: m.id, questao: q, alternativa: null, texto: null }; e.respostas.push(r); }
        if (m.tipo === 'objetiva') r.alternativa = c.alternativa; else r.texto = c.texto;
        t.ultimoEm = agora(); opcoes.gravar(e);
        return { ok: true, restante: restante(feita(e, t.id, m.id).prazo) };
      },
      // Imitação da Edge Function provas-paciente: reage ao tom da resposta e segue a etapa (texto fictício da prévia).
      'provas.paciente': function (e, c) {
        var t = tentativa(e, c.tokenProva);
        var b = podeResponder(e, t, c.modelo);
        if (b) return b;
        var m = modelo(c.modelo);
        if (m.tipo !== 'simulacao') return erro('Esta prova não tem paciente.');
        var q = c.questao;
        if (!(q >= 0 && q < m.mensagens.length) || q % 1) return erro('Mensagem inválida.');
        var sa = simAvancar(e, t, m);
        var pronta = simMsg(e, t.id, m.id, q);
        if (!pronta) {
          if (q !== sa.n) { opcoes.gravar(e); return erro('Mensagem fora de ordem.'); }
          var ant = resposta(e, t.id, m.id, q - 1);
          var acolheu = ant && /desculp|entendo|lamento|sinto muito|compreendo/i.test(String(ant.texto || ''));
          pronta = { tentativaId: t.id, modeloId: m.id, questao: q, origem: 'ia', em: agora(),
            texto: (acolheu ? 'Tá, obrigada por responder. ' : 'Você nem respondeu o que eu perguntei. ') + m.mensagens[q].texto };
          simMsgs(e).push(pronta);
          sa = simAvancar(e, t, m);
        }
        opcoes.gravar(e);
        return { ok: true, mensagem: { cenario: m.mensagens[q].cenario, texto: pronta.texto },
          restanteMensagem: q === sa.n && sa.prazo != null ? restante(sa.prazo) : null };
      },
      'provas.foto': function (e, c) {
        var t = tentativa(e, c.tokenProva);
        var b = podeResponder(e, t, c.modelo);
        if (b) return b;
        if (modelo(c.modelo).tipo !== 'redacao') return erro('Esta prova não recebe foto.');
        var foto = String(c.foto || '');
        if (foto.length > 2000000 || foto.indexOf('data:image/jpeg;base64,') !== 0 || foto.length < 100 || !/^[A-Za-z0-9+/]+={0,2}$/.test(foto.slice(23))) {
          return erro('Foto inválida ou grande demais. Tire a foto de novo.');
        }
        e.fotos = e.fotos.filter(function (x) { return !(x.tentativaId === t.id && x.modeloId === c.modelo); });
        e.fotos.push({ tentativaId: t.id, modeloId: c.modelo, foto: foto, enviadaEm: agora() });
        t.ultimoEm = agora(); opcoes.gravar(e);
        return { ok: true };
      },
      'provas.finalizar': function (e, c) {
        var t = tentativa(e, c.tokenProva);
        if (!t) return erro(MSG_SEM_ACESSO, { semAcesso: true });
        fecharVencidas(e, t.id);
        var f = feita(e, t.id, c.modelo);
        if (!f) { opcoes.gravar(e); return erro('Abra a prova antes de enviar.'); }
        if (f.enviadaEm != null) { opcoes.gravar(e); return { ok: true, jaEnviada: true }; }
        if (modelo(c.modelo).tipo === 'redacao' && !e.fotos.some(function (x) { return x.tentativaId === t.id && x.modeloId === c.modelo; })) {
          return erro('Tire a foto da folha antes de enviar.');
        }
        f.enviadaEm = agora(); f.fechadaPor = 'candidata'; calcularNota(e, f);
        t.ultimoEm = agora(); opcoes.gravar(e);
        return { ok: true };
      }
    };

    function sessaoId(e, id) { return e.sessoes.filter(function (s) { return s.id === id; })[0] || null; }
    function feitaJson(e, f) {
      var ia = notaIa(e, f.tentativaId, f.modeloId);
      return { status: f.enviadaEm == null ? 'andamento' : 'enviada', restante: f.enviadaEm == null ? restante(f.prazo) : null,
        iniciadaEm: iso(f.iniciadaEm), enviadaEm: iso(f.enviadaEm),
        fechadaPor: f.fechadaPor, acertos: f.acertos, total: f.total, notaAuto: f.notaAuto, notaIa: ia, notaAjustada: f.notaAjustada,
        nota: f.notaAjustada != null ? f.notaAjustada : (ia != null ? ia : f.notaAuto) };
    }
    var LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    var admin = {
      'provas.modelos': function () { return { ok: true, modelos: MODELOS.map(modeloCompleto) }; },
      'provas.criarSessao': function (e, c, u) {
        var d = c.dados && typeof c.dados === 'object' ? c.dados : {};
        var nome = String(d.nome || '').trim(), vaga = String(d.vaga || '').trim(), disc = String(d.discCodigo || '').trim().toUpperCase();
        if (nome.length < 1 || nome.length > 120) return erro('Informe o nome da sessão (até 120 letras).');
        if (vaga.length > 120) return erro('Vaga com até 120 letras.');
        if (disc && !/^([A-Z0-9]{4}|[A-Z0-9]{10})$/.test(disc)) return erro('Código do processo DISC inválido.');
        var data = d.data ? String(d.data) : new Date(agora()).toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || isNaN(Date.parse(data))) return erro('Data inválida.');
        if (!Array.isArray(d.provas)) return erro('Escolha as provas da sessão.');
        var provas = MODELOS.filter(function (m) { return d.provas.indexOf(m.id) >= 0; }).map(function (m) { return m.id; });
        if (!provas.length) return erro('Escolha ao menos uma prova.');
        var codigo;
        do {
          codigo = '';
          var h = hex(6);
          for (var i = 0; i < 6; i++) codigo += LETRAS[parseInt(h.substr(i * 2, 2), 16) % LETRAS.length];
        } while (e.sessoes.some(function (s) { return s.codigo === codigo; }));
        var s = { id: 'sessao_' + hex(8), codigo: codigo, nome: nome, vaga: vaga, data: data, provas: provas, discCodigo: disc,
          status: 'aberta', maxCandidatas: 200, criadoEm: new Date(agora()).toISOString(), criadoPor: u && u.id };
        e.sessoes.push(s); opcoes.gravar(e);
        return { ok: true, sessao: sessaoJson(e, s) };
      },
      'provas.sessoes': function (e) {
        return { ok: true, sessoes: e.sessoes.slice().sort(function (a, b) { return a.criadoEm < b.criadoEm ? 1 : -1; })
          .map(function (s) { return sessaoJson(e, s); }) };
      },
      'provas.sessaoStatus': function (e, c) {
        if (c.status !== 'aberta' && c.status !== 'encerrada') return erro('Situação inválida.');
        var s = sessaoId(e, c.sessaoId);
        if (!s) return erro('Sessão não encontrada.');
        s.status = c.status; opcoes.gravar(e);
        return { ok: true, sessao: sessaoJson(e, s) };
      },
      'provas.excluirSessao': function (e, c) {
        var s = sessaoId(e, c.sessaoId);
        if (!s) return erro('Sessão não encontrada.');
        var ids = e.tentativas.filter(function (t) { return t.sessaoId === s.id; }).map(function (t) { return t.id; });
        function fora(x) { return ids.indexOf(x.tentativaId) < 0; }
        e.sessoes = e.sessoes.filter(function (x) { return x.id !== s.id; });
        e.tentativas = e.tentativas.filter(function (t) { return t.sessaoId !== s.id; });
        e.feitas = e.feitas.filter(fora); e.respostas = e.respostas.filter(fora); e.fotos = e.fotos.filter(fora); e.correcoes = e.correcoes.filter(fora);
        opcoes.gravar(e);
        return { ok: true, id: s.id };
      },
      'provas.painel': function (e, c) {
        var s = sessaoId(e, c.sessaoId);
        if (!s) return erro('Sessão não encontrada.');
        var ts = e.tentativas.filter(function (t) { return t.sessaoId === s.id; });
        ts.forEach(function (t) { fecharVencidas(e, t.id); });
        opcoes.gravar(e);
        ts.sort(function (a, b) { return (Number(a.cracha) - Number(b.cracha)) || (a.nome < b.nome ? -1 : 1); });
        return { ok: true, sessao: sessaoJson(e, s), provas: modelosDa(s).map(modeloJson),
          tentativas: ts.map(function (t) {
            var fs = e.feitas.filter(function (f) { return f.tentativaId === t.id; });
            var abertas = fs.filter(function (f) { return f.enviadaEm == null; }).sort(function (a, b) { return b.iniciadaEm - a.iniciadaEm; });
            var provas = {};
            fs.forEach(function (f) { var j = feitaJson(e, f); delete j.iniciadaEm; delete j.enviadaEm; provas[f.modeloId] = j; });
            return { id: t.id, nome: t.nome, cracha: t.cracha, criadoEm: iso(t.criadoEm), ultimoEm: iso(t.ultimoEm),
              atual: abertas.length ? abertas[0].modeloId : null, provas: provas };
          }) };
      },
      'provas.detalhe': function (e, c) {
        var t = e.tentativas.filter(function (x) { return x.id === c.tentativaId; })[0];
        if (!t) return erro('Candidata não encontrada.');
        var m = modelo(c.modelo);
        if (!m) return erro('Prova não encontrada.');
        fecharVencidas(e, t.id);
        var f = feita(e, t.id, m.id);
        if (f && m.tipo === 'simulacao') simAvancar(e, t, m);
        opcoes.gravar(e);
        var textos = {};
        e.respostas.forEach(function (r) { if (r.tentativaId === t.id && r.modeloId === m.id && r.texto != null) textos[String(r.questao)] = r.texto; });
        var foto = e.fotos.filter(function (x) { return x.tentativaId === t.id && x.modeloId === m.id; })[0];
        var conversa = m.tipo === 'simulacao' ? simMsgs(e).filter(function (x) { return x.tentativaId === t.id && x.modeloId === m.id; })
          .sort(function (a, b) { return a.questao - b.questao; })
          .map(function (x) { return { questao: x.questao, cenario: m.mensagens[x.questao].cenario, texto: x.texto, origem: x.origem }; }) : null;
        return { ok: true, tentativa: { id: t.id, nome: t.nome, cracha: t.cracha }, modelo: modeloCompleto(m), conversa: conversa,
          feita: f ? feitaJson(e, f) : null,
          questoes: (m.questoes || []).map(function (q, i) {
            var r = resposta(e, t.id, m.id, i);
            var w = m.tipo === 'julgamento' ? resposta(e, t.id, m.id, i + 20) : null;
            return { enunciado: q[0], alternativas: q[1].slice(), correta: q[2], resposta: r ? r.alternativa : null,
              pior: m.tipo === 'julgamento' ? q[3] : null, respostaPior: w ? w.alternativa : null };
          }),
          textos: textos, foto: foto ? foto.foto : null,
          correcoes: e.correcoes.filter(function (x) { return x.tentativaId === t.id && x.modeloId === m.id; }).slice().reverse()
            .map(function (x) { return { id: x.id, nota: x.nota, criterios: x.criterios, comentario: x.comentario, transcricao: x.transcricao,
              modeloIa: x.modeloIa, criadoEm: iso(x.criadoEm) }; }) };
      },
      'provas.ajustarNota': function (e, c) {
        var n = c.nota;
        if (n != null && (typeof n !== 'number' || !isFinite(n) || n < 0 || n > 10)) return erro('A nota vai de 0 a 10.');
        var f = feita(e, c.tentativaId, c.modelo);
        if (!f) return erro('A candidata ainda não abriu esta prova.');
        f.notaAjustada = n == null ? null : Math.round(n * 10) / 10; opcoes.gravar(e);
        return { ok: true, notaAjustada: f.notaAjustada };
      },
      // Prévia: correção FICTÍCIA (sem IA de verdade), só para mostrar a tela.
      'provas.corrigirIA': function (e, c) {
        var f = feita(e, c.tentativaId, c.modelo);
        if (!f) return erro('A candidata ainda não abriu esta prova.');
        var m = modelo(c.modelo);
        if (m.tipo !== 'aberta' && m.tipo !== 'redacao' && m.tipo !== 'simulacao') return erro('Só WhatsApp, redação e simulação são corrigidos por IA.');
        var temTexto = e.respostas.some(function (r) { return r.tentativaId === c.tentativaId && r.modeloId === m.id && String(r.texto || '').trim(); });
        var temFoto = e.fotos.some(function (x) { return x.tentativaId === c.tentativaId && x.modeloId === m.id; });
        if (m.tipo === 'redacao' && !temFoto) return erro('A foto da redação ainda não foi enviada.');
        if ((m.tipo === 'aberta' || m.tipo === 'simulacao') && !temTexto) return erro(m.tipo === 'simulacao' ? 'A conversa da simulação ainda está vazia.' : 'As respostas de WhatsApp ainda estão vazias.');
        var notas = [7.5, 6, 8, 7];
        var crit = m.criterios.map(function (nome, i) {
          var o = { nome: nome, nota: notas[i % notas.length], motivo: 'Prévia: correção de exemplo, sem IA.' };
          if (m.tipo === 'simulacao') o.evidencia = 'Prévia: aqui aparece um trecho da resposta da candidata.';
          return o;
        });
        var x = { id: 'corr_' + hex(8), tentativaId: c.tentativaId, modeloId: m.id, nota: 7.1, criterios: crit,
          comentario: 'Prévia: no servidor de verdade a IA lê a resposta e explica cada critério.',
          transcricao: m.tipo === 'redacao' ? '(Prévia: aqui aparece o texto transcrito da foto.)' : '', modeloIa: 'previa', criadoEm: agora() };
        e.correcoes.push(x); opcoes.gravar(e);
        return { ok: true, correcao: { id: x.id, nota: x.nota, criterios: x.criterios, comentario: x.comentario, transcricao: x.transcricao, modeloIa: x.modeloIa } };
      }
    };

    return {
      publico: function (acao, corpo) {
        if (!Object.prototype.hasOwnProperty.call(publicas, acao)) return null;
        return publicas[acao](ler(), corpo || {});
      },
      admin: function (acao, corpo, usuario) {
        if (!Object.prototype.hasOwnProperty.call(admin, acao)) return null;
        return admin[acao](ler(), corpo || {}, usuario);
      },
      ACOES_PUBLICAS: Object.keys(publicas),
      ACOES_ADMIN: Object.keys(admin)
    };
  }

  var DISC_PROVAS_SIM = { criarMotor: criarMotor, MODELOS: MODELOS, SESSAO_DEMO: SESSAO_DEMO };
  if (typeof module !== 'undefined' && module.exports) module.exports = DISC_PROVAS_SIM;
  else root.DISC_PROVAS_SIM = DISC_PROVAS_SIM;
})(typeof self !== 'undefined' ? self : this);
