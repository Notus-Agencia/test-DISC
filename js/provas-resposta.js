/*
 * Provas presenciais — tela da candidata (provas.html?s=<código da sessão>). Celular primeiro, sem login.
 * Passos: nome + número do crachá -> lista de provas -> uma questão por tela -> relógio do servidor por prova -> salva a
 * cada toque -> prova fecha sozinha quando o tempo acaba -> confirmação. A candidata nunca vê nota nem gabarito.
 * O token do aparelho fica no localStorage (por sessão): fechar a aba e voltar retoma de onde parou.
 * API: DISC_API.provas* (js/api-supabase.js; na prévia, js/api-simulada.js + js/provas-simulada.js).
 *
 * No Node (testes): require('./js/provas-resposta.js') -> { codigoDaUrl, formatarTempo, medidasFoto, rotuloStatus,
 *   faltando, chaveToken, linkDisc }.
 */
(function (root) {
  'use strict';

  var PREFIXO_TOKEN = 'disc_provas_token_';
  var FOTO_MAX = 1400;            // maior lado da foto da redação (px)
  var FOTO_LIMITE = 1900000;      // tamanho máximo do texto da foto (o banco aceita até 2 000 000)

  /* ------------------------------------------------------------------ funções puras */

  // Código da sessão: ?s=ABC234 (4 a 10 letras/números).
  function codigoDaUrl(search) {
    var m = /[?&]s=([A-Za-z0-9]{4,10})(?:&|$)/.exec(String(search || ''));
    return m ? m[1].toUpperCase() : '';
  }
  // 125 -> "2:05"; null -> "".
  function formatarTempo(seg) {
    if (seg == null || !isFinite(seg)) return '';
    var s = Math.max(0, Math.ceil(seg));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  // Novo tamanho da foto com o maior lado em no máximo `max` px (sem aumentar).
  function medidasFoto(w, h, max) {
    max = max || FOTO_MAX;
    if (!(w > 0) || !(h > 0)) return { w: 0, h: 0 };
    var f = Math.min(1, max / Math.max(w, h));
    return { w: Math.round(w * f), h: Math.round(h * f) };
  }
  function rotuloStatus(p) {
    if (p.status === 'enviada') return 'Enviada';
    if (p.status === 'andamento') return p.restante != null ? 'Continuar · ' + formatarTempo(p.restante) : 'Continuar';
    return p.minutos > 0 ? p.minutos + ' min' : 'Sem tempo';
  }
  // Índices das questões sem resposta.
  function faltando(total, respostas) {
    var f = [];
    for (var i = 0; i < total; i++) if (!respostas || respostas[String(i)] == null) f.push(i);
    return f;
  }
  // Escolhas difíceis: situações sem a mais OU sem a menos eficaz (a menos fica na chave i + 20).
  function faltandoJulgamento(total, respostas) {
    var f = [];
    for (var i = 0; i < total; i++) if (!respostas || respostas[String(i)] == null || respostas[String(i + 20)] == null) f.push(i);
    return f;
  }
  function chaveToken(codigo) { return PREFIXO_TOKEN + String(codigo || '').toUpperCase(); }
  function linkDisc(codigo) {
    var c = String(codigo || '').toUpperCase();
    return /^([A-Z0-9]{4}|[A-Z0-9]{10})$/.test(c) ? 'index.html?a=' + c : '';
  }

  /* ------------------------------------------------------------------ tela */

  function iniciar() {
    var doc = root.document;
    var app = doc.getElementById('app');
    if (!app) return;
    var api = root.DISC_API;
    var codigo = codigoDaUrl(root.location.search);
    var est = { token: '', sessao: null, estado: null, prova: null, atual: 0, prazoLocal: 0, relogio: 0, pendentes: {}, salvando: 0, falhou: false };

    function el(tag, attrs, filhos) {
      var n = doc.createElement(tag);
      if (attrs) Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'texto') n.textContent = v;
        else if (k === 'classe') n.className = v;
        else if (k.indexOf('on') === 0 && typeof v === 'function') n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : v);
      });
      [].concat(filhos || []).forEach(function (f) {
        if (f === null || f === undefined || f === false) return;
        n.appendChild(typeof f === 'string' ? doc.createTextNode(f) : f);
      });
      return n;
    }
    function trocar(conteudo, etapa) {
      doc.body.setAttribute('data-etapa', etapa);
      while (app.firstChild) app.removeChild(app.firstChild);
      [].concat(conteudo).forEach(function (n) { if (n) app.appendChild(n); });
      root.scrollTo(0, 0);
      var foco = app.querySelector('h1');
      if (foco) { foco.setAttribute('tabindex', '-1'); foco.focus({ preventScroll: true }); }
    }
    function avisar(msg) { var a = doc.getElementById('aviso'); if (a) a.textContent = msg; }
    function lerToken() { try { return root.localStorage.getItem(chaveToken(codigo)) || ''; } catch (e) { return ''; } }
    function gravarToken(t) { try { if (t) root.localStorage.setItem(chaveToken(codigo), t); else root.localStorage.removeItem(chaveToken(codigo)); } catch (e) { /* sem armazenamento */ } }
    function msgErro(e) { return (e && e.message) || 'Não deu certo. Tente de novo.'; }
    function caixaErro(msg) { return el('p', { classe: 'provas-erro', role: 'alert', texto: msg }); }
    function pararRelogio() {
      if (est.relogio) { root.clearInterval(est.relogio); est.relogio = 0; }
      pararRelogioMsg();
    }
    function pararRelogioMsg() {
      if (est.relogioMsg) { root.clearInterval(est.relogioMsg); est.relogioMsg = 0; }
      if (est.esperaPaciente) { root.clearTimeout(est.esperaPaciente); est.esperaPaciente = 0; }
    }

    function telaErro(titulo, msg) {
      pararRelogio();
      trocar(el('section', { classe: 'caixa provas-caixa' }, [
        el('h1', { classe: 'titulo-pagina', texto: titulo }),
        el('p', { classe: 'subtitulo', texto: msg })
      ]), 'erro');
    }
    function carregando(msg) {
      trocar(el('section', { classe: 'caixa provas-caixa centro' }, [
        el('div', { classe: 'giro giro--grande', 'aria-hidden': 'true' }), el('p', { classe: 'subtitulo', texto: msg || 'Carregando…' })
      ]), 'carregando');
    }
    // Erro de acesso: token apagado ou de outra sessão -> volta para a entrada.
    function tratar(e, depois) {
      var r = e && e.resposta;
      if (r && r.semAcesso) { gravarToken(''); est.token = ''; telaEntrada(); return; }
      if (r && (r.enviada || r.encerrada)) { pararRelogio(); avisoFinal(r.tempo ? 'tempo' : 'enviada'); return; }
      if (depois) depois(msgErro(e));
    }

    /* ---------- entrada ---------- */
    function telaEntrada(erroMsg) {
      pararRelogio();
      var s = est.sessao;
      var nome = el('input', { classe: 'entrada entrada--principal', id: 'provas-nome', name: 'nome', autocomplete: 'name', required: true,
        maxlength: '120', autocapitalize: 'words' });
      var cracha = el('input', { classe: 'entrada', id: 'provas-cracha', name: 'cracha', inputmode: 'numeric', pattern: '[0-9]*',
        maxlength: '4', required: true, autocomplete: 'off' });
      var erro = el('div', { 'aria-live': 'polite' }, erroMsg ? caixaErro(erroMsg) : null);
      var botao = el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'submit', texto: 'Começar' });
      var form = el('form', { classe: 'provas-form', novalidate: true, onsubmit: function (ev) {
        ev.preventDefault();
        botao.disabled = true;
        while (erro.firstChild) erro.removeChild(erro.firstChild);
        api.provasEntrar(codigo, nome.value, cracha.value).then(function (r) {
          est.token = r.token; gravarToken(r.token);
          return carregarLista();
        }).catch(function (e) { botao.disabled = false; erro.appendChild(caixaErro(msgErro(e))); });
      } }, [
        el('label', { classe: 'campo' }, [el('span', { classe: 'campo__rotulo', texto: 'Nome completo' }), nome]),
        el('label', { classe: 'campo' }, [el('span', { classe: 'campo__rotulo', texto: 'Número do crachá' }), cracha,
          el('span', { classe: 'campo__ajuda', texto: 'O número que está no crachá que você recebeu.' })]),
        erro, botao
      ]);
      trocar(el('section', { classe: 'caixa provas-caixa' }, [
        el('p', { classe: 'provas-sobre', texto: [s.nome, s.vaga].filter(Boolean).join(' · ') }),
        el('h1', { classe: 'titulo-pagina', texto: 'Bem-vinda às provas' }),
        el('p', { classe: 'subtitulo', texto: 'Cada prova tem o seu tempo, que começa quando você abre. Tudo é salvo a cada toque: se a internet cair, ' +
          'é só abrir o link de novo.' }),
        form
      ]), 'entrada');
    }

    /* ---------- lista ---------- */
    function carregarLista() {
      pararRelogio();
      return api.provasEstado(est.token).then(function (r) { est.estado = r; telaLista(); }, function (e) { tratar(e, function (m) { telaErro('Não deu certo', m); }); });
    }
    function telaLista() {
      var r = est.estado;
      var todas = r.provas.every(function (p) { return p.status === 'enviada'; });
      if (todas) { telaFim(); return; }
      var feitas = r.provas.filter(function (p) { return p.status === 'enviada'; }).length;
      var lista = el('div', { classe: 'provas-lista' }, r.provas.map(function (p, i) {
        var feita = p.status === 'enviada';
        return el('button', { classe: 'provas-item' + (feita ? ' provas-item--feita' : '') + (p.status === 'andamento' ? ' provas-item--andamento' : ''),
          type: 'button', disabled: feita, 'data-prova': p.id, onclick: function () { abrir(p.id); } }, [
          el('span', { classe: 'provas-item__num', 'aria-hidden': 'true', texto: feita ? '✓' : String(i + 1) }),
          el('span', { classe: 'provas-item__texto' }, [
            el('b', { texto: p.nome }),
            el('small', { texto: p.tipo === 'objetiva' ? p.questoes + ' questões' : (p.tipo === 'aberta' ? p.questoes + ' mensagens' :
              (p.tipo === 'simulacao' ? 'Conversa · ' + p.questoes + ' mensagens' : (p.tipo === 'julgamento' ? p.questoes + ' situações' :
              (p.tipo === 'redacao' ? 'Na folha + foto' : 'Teste de perfil')))) })
          ]),
          el('span', { classe: 'selo' + (feita ? ' selo--verde' : (p.status === 'andamento' ? ' selo--laranja' : '')), texto: rotuloStatus(p) })
        ]);
      }));
      trocar(el('section', { classe: 'caixa provas-caixa' }, [
        el('p', { classe: 'provas-sobre', texto: r.nome + ' · crachá ' + r.cracha }),
        el('h1', { classe: 'titulo-pagina', texto: 'Suas provas' }),
        el('p', { classe: 'subtitulo', texto: feitas + ' de ' + r.provas.length + ' enviadas. Faça na ordem que o avaliador pedir.' }),
        el('div', { classe: 'provas-barra', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(r.provas.length), 'aria-valuenow': String(feitas) },
          el('i', { style: 'width:' + Math.round(feitas * 100 / r.provas.length) + '%' })),
        lista
      ]), 'lista');
    }
    function telaFim() {
      trocar(el('section', { classe: 'caixa provas-caixa centro' }, [
        el('div', { classe: 'provas-grande', 'aria-hidden': 'true', texto: '✓' }),
        el('h1', { classe: 'titulo-pagina', texto: 'Provas enviadas!' }),
        el('p', { classe: 'subtitulo', texto: 'Obrigada, ' + String(est.estado.nome).split(' ')[0] + '. Suas respostas chegaram. Avise o avaliador e aguarde as orientações.' })
      ]), 'fim');
    }
    function avisoFinal(tipo) {
      var t = tipo === 'tempo';
      trocar(el('section', { classe: 'caixa provas-caixa centro' }, [
        el('div', { classe: 'provas-grande', 'aria-hidden': 'true', texto: t ? '⏱' : '✓' }),
        el('h1', { classe: 'titulo-pagina', texto: t ? 'O tempo acabou' : 'Prova enviada' }),
        el('p', { classe: 'subtitulo', texto: t ? 'Tudo o que você marcou até aqui foi salvo e enviado.' : 'Suas respostas foram salvas e enviadas.' }),
        el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'button', texto: 'Voltar às provas', onclick: carregarLista })
      ]), 'enviada');
    }

    /* ---------- prova ---------- */
    function abrir(id) {
      carregando('Abrindo a prova…');
      api.provasAbrir(est.token, id).then(function (r) {
        est.prova = r.prova; est.atual = 0; est.pendentes = {};
        est.prazoLocal = r.prova.restante != null ? Date.now() + r.prova.restante * 1000 : 0;
        var t = r.prova.tipo;
        if (t === 'objetiva') telaQuestao();
        else if (t === 'julgamento') telaJulgamento();
        else if (t === 'simulacao') telaSimulacao(r.prova.restanteMensagem);
        else if (t === 'aberta') telaWhatsapp();
        else if (t === 'redacao') telaRedacao();
        else telaDisc();
        ligarRelogio();
      }, function (e) { tratar(e, function (m) { telaErro('Não deu certo', m); }); });
    }
    function restanteLocal() { return est.prazoLocal ? Math.max(0, (est.prazoLocal - Date.now()) / 1000) : null; }
    function ligarRelogio() {
      pararRelogio();
      if (!est.prazoLocal) return;
      var tick = function () {
        var r = restanteLocal();
        var c = doc.getElementById('provas-relogio');
        if (c) { c.textContent = formatarTempo(r); c.classList.toggle('provas-relogio--fim', r < 60); }
        if (r <= 0) { pararRelogio(); tempoAcabou(); }
      };
      tick();
      est.relogio = root.setInterval(tick, 500);
    }
    function sincronizar(restante) {
      if (restante != null && isFinite(restante)) est.prazoLocal = Date.now() + restante * 1000;
    }
    function tempoAcabou() {
      salvarPendentes().then(function () { return api.provasFinalizar(est.token, est.prova.id); })
        .catch(function () { /* o servidor fecha pelo prazo de qualquer jeito */ })
        .then(function () { avisoFinal('tempo'); });
    }
    function topoProva(extra) {
      var p = est.prova;
      return el('div', { classe: 'provas-topo' }, [
        el('div', { classe: 'provas-topo__nome' }, [el('b', { texto: p.nome }), el('span', { id: 'provas-salvo', classe: 'provas-salvo', 'aria-live': 'polite', texto: '' })]),
        p.restante != null ? el('span', { id: 'provas-relogio', classe: 'provas-relogio', role: 'timer', 'aria-label': 'Tempo restante', texto: formatarTempo(restanteLocal()) }) : null,
        extra || null
      ]);
    }
    function marcarSalvo() {
      var s = doc.getElementById('provas-salvo');
      if (!s) return;
      var n = Object.keys(est.pendentes).length + est.salvando;
      s.className = 'provas-salvo' + (est.falhou ? ' provas-salvo--erro' : '');
      s.textContent = est.falhou ? 'Sem conexão: tentando de novo…' : (n ? 'Salvando…' : 'Salvo');
    }
    // Salva uma resposta (fila por questão; a última vale). Falha de rede: tenta de novo a cada 3 s.
    function salvar(q, resp) {
      est.pendentes[q] = resp;
      marcarSalvo();
      return enviarPendente(q);
    }
    function enviarPendente(q) {
      var resp = est.pendentes[q];
      if (!resp) return Promise.resolve();
      delete est.pendentes[q];
      est.salvando++;
      marcarSalvo();
      return api.provasResponder(est.token, est.prova.id, resp.questao != null ? resp.questao : Number(q), resp).then(function (r) {
        est.salvando--; est.falhou = false; sincronizar(r.restante); marcarSalvo();
      }, function (e) {
        est.salvando--;
        var x = e && e.resposta;
        if (x && (x.enviada || x.semAcesso)) { tratar(e); return; }
        if (x && x.erro && !/conex|internet|demor/i.test(x.erro)) { est.falhou = false; marcarSalvo(); avisar(x.erro); return; }
        if (!est.pendentes[q]) est.pendentes[q] = resp;
        est.falhou = true; marcarSalvo();
        root.setTimeout(function () { enviarPendente(q); }, 3000);
      });
    }
    function salvarPendentes() {
      return Promise.all(Object.keys(est.pendentes).map(enviarPendente));
    }
    function finalizar(botao, erroBox) {
      botao.disabled = true;
      salvarPendentes().then(function () { return api.provasFinalizar(est.token, est.prova.id); }).then(function () {
        pararRelogio(); avisoFinal('enviada');
      }, function (e) {
        botao.disabled = false;
        tratar(e, function (m) { while (erroBox.firstChild) erroBox.removeChild(erroBox.firstChild); erroBox.appendChild(caixaErro(m)); });
      });
    }

    // Objetiva: uma questão por tela, alternativas como botões largos.
    function telaQuestao() {
      var p = est.prova;
      var total = p.questoesLista.length;
      var i = est.atual;
      var q = p.questoesLista[i];
      var resp = p.respostas;
      var erroBox = el('div', { 'aria-live': 'polite' });
      var ops = el('div', { classe: 'provas-opcoes', role: 'radiogroup', 'aria-label': 'Alternativas' }, q.alternativas.map(function (alt, j) {
        var on = resp[String(i)] === j;
        return el('button', { classe: 'provas-op' + (on ? ' provas-op--on' : ''), type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false',
          'data-alternativa': String(j),
          onclick: function () {
            resp[String(i)] = j;
            Array.prototype.forEach.call(ops.children, function (b, k) {
              b.classList.toggle('provas-op--on', k === j); b.setAttribute('aria-checked', k === j ? 'true' : 'false');
            });
            atualizarPontos();
            salvar(String(i), { alternativa: j });
          } }, [el('span', { classe: 'provas-op__letra', texto: 'ABCD'[j] }), el('span', { texto: alt })]);
      }));
      var pontos = el('nav', { classe: 'provas-pontos', 'aria-label': 'Questões' });
      function atualizarPontos() {
        while (pontos.firstChild) pontos.removeChild(pontos.firstChild);
        for (var k = 0; k < total; k++) {
          (function (k) {
            pontos.appendChild(el('button', { type: 'button', classe: (resp[String(k)] != null ? 'feito' : '') + (k === i ? ' atual' : ''),
              'aria-label': 'Questão ' + (k + 1) + (resp[String(k)] != null ? ' (respondida)' : ''), 'aria-current': k === i ? 'true' : null,
              texto: String(k + 1), onclick: function () { est.atual = k; telaQuestao(); } }));
          })(k);
        }
      }
      atualizarPontos();
      var ultima = i === total - 1;
      var botaoEnviar = el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'button', 'data-acao': 'enviar-prova', texto: 'Enviar prova',
        onclick: function () {
          var f = faltando(total, resp);
          if (f.length && !root.confirm('Faltam ' + f.length + ' questão(ões) sem resposta. Enviar assim mesmo?')) return;
          finalizar(botaoEnviar, erroBox);
        } });
      trocar([
        topoProva(),
        el('section', { classe: 'caixa provas-caixa' }, [
          el('p', { classe: 'provas-sobre', texto: 'Questão ' + (i + 1) + ' de ' + total }),
          el('div', { classe: 'provas-barra' }, el('i', { style: 'width:' + Math.round((i + 1) * 100 / total) + '%' })),
          el('h1', { classe: 'provas-enunciado', texto: q.enunciado }),
          ops,
          el('div', { classe: 'provas-nav' }, [
            el('button', { classe: 'botao botao--claro botao--grande', type: 'button', disabled: i === 0, texto: 'Anterior',
              onclick: function () { est.atual = i - 1; telaQuestao(); } }),
            ultima ? el('span') : el('button', { classe: 'botao botao--principal botao--grande', type: 'button', 'data-acao': 'proxima', texto: 'Próxima',
              onclick: function () { est.atual = i + 1; telaQuestao(); } })
          ]),
          pontos,
          ultima ? botaoEnviar : el('button', { classe: 'botao botao--link', type: 'button', texto: 'Terminei: enviar prova', onclick: function () {
            est.atual = total - 1; telaQuestao();
          } }),
          erroBox
        ])
      ], 'questao');
      marcarSalvo();
    }

    // Escolhas difíceis: uma situação por tela; a candidata marca a MAIS e a MENOS eficaz (opções diferentes).
    function telaJulgamento() {
      var p = est.prova;
      var total = p.questoesLista.length;
      var i = est.atual;
      var q = p.questoesLista[i];
      var resp = p.respostas;
      var erroBox = el('div', { 'aria-live': 'polite' });
      var L = 'ABCD';
      function grupo(papel, rotulo) {
        var chave = String(papel === 'menos' ? i + 20 : i);
        var outra = String(papel === 'menos' ? i : i + 20);
        return el('div', { classe: 'provas-escolha provas-escolha--' + papel }, [
          el('p', { classe: 'provas-escolha__rotulo', id: 'rot-' + papel, texto: rotulo }),
          el('div', { classe: 'provas-letras', role: 'radiogroup', 'aria-labelledby': 'rot-' + papel }, q.alternativas.map(function (_, j) {
            var on = resp[chave] === j;
            var attrs = { classe: 'provas-letra' + (on ? ' provas-letra--on' : ''), type: 'button', role: 'radio',
              'aria-checked': on ? 'true' : 'false', 'aria-label': rotulo + ': opção ' + L[j], texto: L[j],
              onclick: function () {
                resp[chave] = j;
                if (resp[outra] === j) delete resp[outra]; // a mesma opção não pode ser a mais e a menos eficaz
                salvar((papel === 'menos' ? 'm' : 'M') + i, { questao: i, alternativa: j, texto: papel });
                telaJulgamento();
              } };
            attrs['data-' + papel] = String(j);
            return el('button', attrs);
          }))
        ]);
      }
      var falta = faltandoJulgamento(total, resp);
      var ultima = i === total - 1;
      var botaoEnviar = el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'button', 'data-acao': 'enviar-prova', texto: 'Enviar prova',
        onclick: function () {
          if (falta.length && !root.confirm('Faltam ' + falta.length + ' situação(ões) sem as duas marcações. Enviar assim mesmo?')) return;
          finalizar(botaoEnviar, erroBox);
        } });
      var pontos = el('nav', { classe: 'provas-pontos', 'aria-label': 'Situações' });
      for (var k = 0; k < total; k++) {
        (function (k) {
          var feito = falta.indexOf(k) < 0;
          pontos.appendChild(el('button', { type: 'button', classe: (feito ? 'feito' : '') + (k === i ? ' atual' : ''),
            'aria-label': 'Situação ' + (k + 1) + (feito ? ' (respondida)' : ''), 'aria-current': k === i ? 'true' : null,
            texto: String(k + 1), onclick: function () { est.atual = k; telaJulgamento(); } }));
        })(k);
      }
      trocar([
        topoProva(),
        el('section', { classe: 'caixa provas-caixa' }, [
          el('p', { classe: 'provas-sobre', texto: 'Situação ' + (i + 1) + ' de ' + total }),
          el('div', { classe: 'provas-barra' }, el('i', { style: 'width:' + Math.round((i + 1) * 100 / total) + '%' })),
          el('h1', { classe: 'provas-enunciado', texto: q.enunciado }),
          el('p', { classe: 'subtitulo', texto: 'Todas as opções são educadas. Marque a que resolve MELHOR e a que resolve PIOR.' }),
          el('ol', { classe: 'provas-opcoes-lista' }, q.alternativas.map(function (alt, j) {
            return el('li', null, [el('span', { classe: 'provas-op__letra', texto: L[j] }), el('span', { texto: alt })]);
          })),
          grupo('mais', 'Mais eficaz'),
          grupo('menos', 'Menos eficaz'),
          el('div', { classe: 'provas-nav' }, [
            el('button', { classe: 'botao botao--claro botao--grande', type: 'button', disabled: i === 0, texto: 'Anterior',
              onclick: function () { est.atual = i - 1; telaJulgamento(); } }),
            ultima ? el('span') : el('button', { classe: 'botao botao--principal botao--grande', type: 'button', 'data-acao': 'proxima', texto: 'Próxima',
              onclick: function () { est.atual = i + 1; telaJulgamento(); } })
          ]),
          pontos,
          ultima ? botaoEnviar : el('button', { classe: 'botao botao--link', type: 'button', texto: 'Terminei: enviar prova', onclick: function () {
            est.atual = total - 1; telaJulgamento();
          } }),
          erroBox
        ])
      ], 'questao');
      marcarSalvo();
    }

    // Simulação: conversa estilo WhatsApp com roteiro fixo. Uma mensagem por vez; cada resposta tem até 2 min (relógio
    // no servidor). Colar texto fica bloqueado. Quando o tempo da mensagem acaba, o que estiver escrito é enviado.
    function telaSimulacao(restanteMsg) {
      var p = est.prova;
      var total = p.questoes;
      var n = 0;
      while (p.textos[String(n)] != null) n++;
      est.prazoMsg = restanteMsg != null ? Date.now() + restanteMsg * 1000 : 0;
      var erroBox = el('div', { 'aria-live': 'polite' });
      var conversa = el('div', { classe: 'provas-chat', 'aria-live': 'polite' });
      var cenario = '';
      p.mensagens.forEach(function (msg, k) {
        var c = msg && typeof msg === 'object' ? msg.cenario : '';
        var txt = msg && typeof msg === 'object' ? msg.texto : String(msg);
        if (c && c !== cenario) { cenario = c; conversa.appendChild(el('p', { classe: 'provas-cenario', texto: c })); }
        conversa.appendChild(el('div', { classe: 'provas-balao', 'data-msg': String(k) }, [el('small', { texto: 'Paciente' }), el('span', { texto: txt })]));
        if (p.textos[String(k)] != null) {
          conversa.appendChild(el('div', { classe: 'provas-balao provas-balao--eu' }, [el('small', { texto: 'Você' }), el('span', { texto: p.textos[String(k)] })]));
        }
      });
      var corpo = [el('h1', { classe: 'titulo-pagina', texto: 'Converse com a paciente' }),
        el('p', { classe: 'subtitulo', texto: 'Responda como no WhatsApp da clínica. A próxima mensagem chega depois da sua resposta.' }),
        conversa];
      pararRelogioMsg();
      if (n < total && p.mensagens.length <= n) {
        // A paciente (IA) está escrevendo a próxima mensagem; o relógio da resposta só começa quando ela chega.
        conversa.appendChild(el('div', { classe: 'provas-balao provas-digitando', id: 'provas-digitando', role: 'status' },
          [el('small', { texto: 'Paciente' }), el('span', { texto: 'digitando…' })]));
        var qPend = n;
        if (est.gerando !== p.id + ':' + qPend) {
          est.gerando = p.id + ':' + qPend;
          api.provasPaciente(est.token, p.id, qPend).then(function (r) {
            est.gerando = '';
            if (est.prova !== p) return;
            if (p.mensagens.length === qPend && r.mensagem) p.mensagens.push(r.mensagem);
            telaSimulacao(r.restanteMensagem);
          }, function (e) {
            est.gerando = '';
            var x = e && e.resposta;
            if (x && (x.enviada || x.semAcesso)) { tratar(e); return; }
            if (est.prova !== p) return;
            // Sem rede ou erro passageiro: tenta de novo; o servidor põe o texto da etapa se a IA não responder.
            est.esperaPaciente = root.setTimeout(function () { est.esperaPaciente = 0; abrir(p.id); }, 3000);
          });
        }
      } else if (n < total) {
        var area = el('textarea', { classe: 'entrada provas-texto', id: 'provas-sim-texto', maxlength: '600', rows: '5',
          'aria-label': 'Sua resposta para a mensagem ' + (n + 1), placeholder: 'Escreva sua resposta…',
          oninput: function () { est.rascunho = area.value; },
          onpaste: function (ev) { ev.preventDefault(); avisar('Colar texto está desativado nesta prova. Escreva a sua resposta.'); },
          ondrop: function (ev) { ev.preventDefault(); } });
        area.value = est.rascunho || '';
        var relMsg = el('span', { id: 'provas-relogio-msg', classe: 'provas-relogio', role: 'timer', 'aria-label': 'Tempo para esta resposta' });
        var enviando = false;
        var botao = el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'button', 'data-acao': 'responder', texto: 'Enviar resposta',
          onclick: function () { responderMsg(false); } });
        var responderMsg = function (porTempo) {
          if (enviando) return;
          if (!porTempo && !area.value.trim()) { avisar('Escreva a sua resposta antes de enviar.'); return; }
          enviando = true; botao.disabled = true; pararRelogioMsg();
          var texto = area.value;
          api.provasResponder(est.token, p.id, n, { texto: texto }).then(function (r) {
            p.textos[String(n)] = texto.trim() ? texto : '(sem resposta)';
            est.rascunho = '';
            sincronizar(r.restante);
            if (r.proxima && p.mensagens.length === n + 1) p.mensagens.push(r.proxima);
            telaSimulacao(r.restanteMensagem);
          }, function (e) {
            var x = e && e.resposta;
            if (x && x.jaRespondida) { est.rascunho = ''; abrir(p.id); return; }
            if (x && x.pendente) { abrir(p.id); return; }
            if (x && (x.enviada || x.semAcesso)) { tratar(e); return; }
            enviando = false; botao.disabled = false;
            while (erroBox.firstChild) erroBox.removeChild(erroBox.firstChild);
            erroBox.appendChild(caixaErro(msgErro(e) + ' Toque em "Enviar resposta" de novo.'));
          });
        };
        var tick = function () {
          if (!est.prazoMsg) { relMsg.textContent = ''; return; }
          var r = Math.max(0, (est.prazoMsg - Date.now()) / 1000);
          relMsg.textContent = 'Responda em ' + formatarTempo(r);
          relMsg.classList.toggle('provas-relogio--fim', r < 30);
          if (r <= 0) responderMsg(true);
        };
        corpo.push(el('div', { classe: 'provas-sim-resposta' }, [
          el('div', { classe: 'provas-sim-topo' }, [el('small', { texto: 'Mensagem ' + (n + 1) + ' de ' + total }), relMsg]),
          area,
          el('small', { classe: 'campo__ajuda', texto: 'Até 600 letras. Colar texto está desativado.' }),
          botao
        ]));
        tick();
        est.relogioMsg = root.setInterval(tick, 500);
      } else {
        var botaoFim = el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'button', 'data-acao': 'enviar-prova', texto: 'Enviar prova',
          onclick: function () { finalizar(botaoFim, erroBox); } });
        corpo.push(el('p', { classe: 'provas-sobre', texto: 'Conversa encerrada. Envie a prova.' }), botaoFim);
      }
      corpo.push(erroBox);
      trocar([topoProva(), el('section', { classe: 'caixa provas-caixa' }, corpo)], 'simulacao');
      var a = doc.getElementById('provas-sim-texto');
      if (a && n > 0) a.focus();
      var fimConversa = conversa.lastChild;
      if (fimConversa && fimConversa.scrollIntoView) fimConversa.scrollIntoView({ block: 'nearest' });
    }

    // WhatsApp: mensagens da paciente + resposta em texto (salva sozinha 1 s depois de parar de digitar).
    function telaWhatsapp() {
      var p = est.prova;
      var erroBox = el('div', { 'aria-live': 'polite' });
      var timers = {};
      var blocos = p.mensagens.map(function (msg, k) {
        var area = el('textarea', { classe: 'entrada provas-texto', id: 'provas-resposta-' + k, maxlength: '4000', rows: '6',
          'aria-label': 'Sua resposta para a mensagem ' + (k + 1),
          oninput: function () {
            if (timers[k]) root.clearTimeout(timers[k]);
            est.pendentes[String(k)] = { texto: area.value }; marcarSalvo();
            timers[k] = root.setTimeout(function () { salvar(String(k), { texto: area.value }); }, 1000);
          },
          onblur: function () { if (est.pendentes[String(k)]) { if (timers[k]) root.clearTimeout(timers[k]); enviarPendente(String(k)); } } });
        area.value = p.textos[String(k)] || '';
        return el('div', { classe: 'provas-wpp' }, [
          el('p', { classe: 'provas-sobre', texto: 'Mensagem ' + (k + 1) + ' de ' + p.mensagens.length }),
          el('div', { classe: 'provas-balao' }, [el('small', { texto: 'Paciente' }), el('span', { texto: msg })]),
          area
        ]);
      });
      var botao = el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'button', 'data-acao': 'enviar-prova', texto: 'Enviar respostas',
        onclick: function () { finalizar(botao, erroBox); } });
      trocar([topoProva(), el('section', { classe: 'caixa provas-caixa' }, [
        el('h1', { classe: 'titulo-pagina', texto: 'Responda como no WhatsApp da clínica' }),
        el('p', { classe: 'subtitulo', texto: 'Escreva a resposta que você mandaria para cada paciente.' })
      ].concat(blocos, [botao, erroBox]))], 'whatsapp');
      marcarSalvo();
    }

    // Redação: escreve na folha e manda SÓ a foto (reduzida para ~1400 px, JPEG).
    function telaRedacao() {
      var p = est.prova;
      var erroBox = el('div', { 'aria-live': 'polite' });
      var previa = el('div', { classe: 'provas-foto' }, p.temFoto ? el('p', { classe: 'selo selo--verde', texto: 'Foto enviada' }) : null);
      var entrada = el('input', { type: 'file', accept: 'image/*', capture: 'environment', id: 'provas-foto-arquivo', classe: 'visualmente-oculto',
        onchange: function () {
          var arq = entrada.files && entrada.files[0];
          if (!arq) return;
          while (erroBox.firstChild) erroBox.removeChild(erroBox.firstChild);
          previa.textContent = 'Preparando a foto…';
          reduzirFoto(arq).then(function (dataUrl) {
            previa.textContent = 'Enviando a foto…';
            return api.provasEnviarFoto(est.token, p.id, dataUrl).then(function () {
              p.temFoto = true;
              while (previa.firstChild) previa.removeChild(previa.firstChild);
              previa.appendChild(el('img', { src: dataUrl, alt: 'Foto da sua redação' }));
              previa.appendChild(el('p', { classe: 'selo selo--verde', texto: 'Foto enviada' }));
              botao.disabled = false;
            });
          }).catch(function (e) {
            previa.textContent = '';
            tratar(e, function (m) { erroBox.appendChild(caixaErro(m)); });
          });
          entrada.value = '';
        } });
      var botao = el('button', { classe: 'botao botao--laranja botao--grande botao--bloco', type: 'button', 'data-acao': 'enviar-prova', disabled: !p.temFoto,
        texto: 'Enviar redação', onclick: function () { finalizar(botao, erroBox); } });
      trocar([topoProva(), el('section', { classe: 'caixa provas-caixa' }, [
        el('h1', { classe: 'titulo-pagina', texto: 'Redação' }),
        el('div', { classe: 'provas-tema' }, [el('b', { texto: 'Tema' }), el('p', { texto: p.tema })]),
        el('ol', { classe: 'provas-passos' }, [
          el('li', { texto: 'Escreva na folha que o avaliador entregou, com letra legível.' }),
          el('li', { texto: 'Ao terminar, tire uma foto da folha inteira, bem iluminada.' }),
          el('li', { texto: 'Confira a foto e toque em "Enviar redação".' })
        ]),
        el('label', { classe: 'botao botao--principal botao--grande botao--bloco', for: 'provas-foto-arquivo', texto: p.temFoto ? 'Tirar outra foto' : 'Tirar foto da folha' }),
        entrada, previa, botao, erroBox
      ])], 'redacao');
    }
    function reduzirFoto(arq) {
      return new Promise(function (resolver, rejeitar) {
        var leitor = new root.FileReader();
        leitor.onerror = function () { rejeitar(new Error('Não deu para ler a foto. Tire de novo.')); };
        leitor.onload = function () {
          var img = new root.Image();
          img.onerror = function () { rejeitar(new Error('Não deu para abrir a foto. Tire de novo.')); };
          img.onload = function () {
            var m = medidasFoto(img.naturalWidth, img.naturalHeight, FOTO_MAX);
            var c = doc.createElement('canvas');
            c.width = m.w; c.height = m.h;
            var ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, m.w, m.h);
            ctx.drawImage(img, 0, 0, m.w, m.h);
            var q = 0.82, url = c.toDataURL('image/jpeg', q);
            while (url.length > FOTO_LIMITE && q > 0.4) { q -= 0.12; url = c.toDataURL('image/jpeg', q); }
            if (url.length > FOTO_LIMITE) rejeitar(new Error('A foto ficou grande demais. Tire de novo, mais de perto.'));
            else resolver(url);
          };
          img.src = leitor.result;
        };
        leitor.readAsDataURL(arq);
      });
    }

    // DISC: abre o teste de perfil (outra aba) e marca como feito.
    function telaDisc() {
      var p = est.prova;
      var link = linkDisc(p.discCodigo);
      var erroBox = el('div', { 'aria-live': 'polite' });
      var botao = el('button', { classe: 'botao botao--claro botao--grande botao--bloco', type: 'button', 'data-acao': 'enviar-prova', texto: 'Já terminei o teste DISC',
        onclick: function () { finalizar(botao, erroBox); } });
      trocar([topoProva(), el('section', { classe: 'caixa provas-caixa' }, [
        el('h1', { classe: 'titulo-pagina', texto: 'Perfil DISC' }),
        el('p', { classe: 'subtitulo', texto: 'Um teste de perfil comportamental: não tem resposta certa nem errada. Responda com sinceridade.' }),
        link ? el('a', { classe: 'botao botao--laranja botao--grande botao--bloco', href: link, target: '_blank', rel: 'noopener', texto: 'Abrir o teste DISC' })
          : el('p', { classe: 'provas-erro', texto: 'O avaliador ainda não ligou o teste DISC a esta sessão. Peça o link a ele.' }),
        el('p', { classe: 'campo__ajuda', texto: 'O teste abre em outra aba. Quando terminar, volte aqui.' }),
        botao, erroBox
      ])], 'disc');
    }

    /* ---------- começo ---------- */
    if (!api || typeof api.provasSessaoPublica !== 'function') { telaErro('Não foi possível carregar', 'Atualize a página.'); return; }
    if (!codigo) { telaErro('Link incompleto', 'Abra o link ou leia o QR code que o avaliador mostrou.'); return; }
    api.provasSessaoPublica(codigo).then(function (r) {
      est.sessao = r.sessao;
      var tit = doc.getElementById('topo-sessao');
      if (tit) { tit.textContent = r.sessao.nome; tit.hidden = false; }
      est.token = lerToken();
      if (est.token) return carregarLista();
      telaEntrada();
    }, function (e) { telaErro('Sessão não encontrada', msgErro(e)); });

    root.addEventListener('beforeunload', function (ev) {
      if (Object.keys(est.pendentes).length) { ev.preventDefault(); ev.returnValue = ''; }
    });
    root.addEventListener('online', function () { salvarPendentes(); });
  }

  var DISC_PROVAS_RESPOSTA = { codigoDaUrl: codigoDaUrl, formatarTempo: formatarTempo, medidasFoto: medidasFoto, rotuloStatus: rotuloStatus,
    faltando: faltando, faltandoJulgamento: faltandoJulgamento, chaveToken: chaveToken, linkDisc: linkDisc };
  if (typeof module !== 'undefined' && module.exports) module.exports = DISC_PROVAS_RESPOSTA;
  else {
    root.DISC_PROVAS_RESPOSTA = DISC_PROVAS_RESPOSTA;
    if (root.document) {
      if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', iniciar);
      else iniciar();
    }
  }
})(typeof self !== 'undefined' ? self : this);
