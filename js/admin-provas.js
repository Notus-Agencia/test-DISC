/*
 * Painel (computador): grupo "Provas presenciais" dentro do painel. UMD: window.DISC_ADMIN_PROVAS / module.exports.
 * Só para a equipe (o banco confere public.e_admin() em cada RPC). Uma aba, "provas":
 *   - Sessões: criar (nome, vaga, data, quais provas, código do processo DISC), listar, abrir.
 *   - Sessão aberta: link + QR code para as candidatas (provas.html?s=<código>), encerrar/reabrir, excluir.
 *   - Ao vivo (atualiza a cada 5 s enquanto a aba está à vista): quem entrou, em qual prova está, tempo, notas automáticas.
 *   - Detalhe da prova: respostas x gabarito (objetivas), textos (WhatsApp), foto (redação), "Corrigir com IA"
 *     (Edge Function provas-corrigir), ajuste manual da nota.
 *   - Ranking geral com corte de 50% (média >= 5,0) e "Copiar resultado".
 * Na prévia (API simulada) só aparece com ?provas=1 (a demonstração do DISC continua igual) e usa questões FICTÍCIAS.
 * Ganchos em js/admin.js: abasDoPapel(…, provas) põe a aba; mostrarAba chama mostrar(vista, ctx) e parar() ao sair;
 * renderizarTudo chama esquecer(). ctx = {token(), avisar, confirmar, sessaoExpirou, simulada}.
 * Funções puras exportadas para os testes: mediaDa, destaquesDa, ranking, textoResultado, linkSessao, formatarNota, previaLigada.
 */
(function (root) {
  'use strict';

  var CHAVE_PREVIA = 'disc_provas_previa';
  var INTERVALO_MS = 5000;
  var CORTE = 5;

  /* ------------------------------------------------------------------ funções puras */

  function formatarNota(n) { return n == null || !isFinite(n) ? '—' : (Math.round(n * 10) / 10).toFixed(1).replace('.', ','); }
  function formatarTempo(seg) {
    if (seg == null) return '';
    var s = Math.max(0, Math.ceil(seg));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }
  // Provas que valem nota (o DISC é perfil, não nota).
  function provasComNota(provas) { return (provas || []).filter(function (p) { return p.tipo !== 'disc'; }); }
  // {media, notas, faltam}: média das notas que já existem; faltam = provas pontuáveis ainda sem nota.
  function mediaDa(tentativa, provas) {
    var ps = provasComNota(provas);
    var soma = 0, n = 0;
    ps.forEach(function (p) {
      var f = tentativa.provas && tentativa.provas[p.id];
      if (f && f.nota != null && isFinite(f.nota)) { soma += Number(f.nota); n++; }
    });
    return { media: n ? Math.round(soma * 10 / n) / 10 : null, notas: n, faltam: ps.length - n };
  }
  // Notas que o dono mais quer ver no ranking (só as provas que a sessão tem): postura e comunicação.
  // "Int. emocional" = média da Simulação com paciente e das Escolhas difíceis (e da prova antiga, se a sessão tiver).
  var DESTAQUES = [['emocional', 'Int. emocional', ['simulacao', 'julgamento', 'emocional']], ['recepcao', 'Recepção', ['recepcao']],
    ['whatsapp', 'WhatsApp', ['whatsapp']], ['redacao', 'Redação', ['redacao']]];
  function destaquesDa(tentativa, provas) {
    var ids = (provas || []).map(function (p) { return p.id; });
    return DESTAQUES.filter(function (d) { return d[2].some(function (x) { return ids.indexOf(x) >= 0; }); }).map(function (d) {
      var soma = 0, n = 0;
      d[2].forEach(function (x) {
        var f = ids.indexOf(x) >= 0 && tentativa.provas && tentativa.provas[x];
        if (f && f.nota != null && isFinite(f.nota)) { soma += Number(f.nota); n++; }
      });
      return { id: d[0], rotulo: d[1], nota: n ? Math.round(soma * 10 / n) / 10 : null };
    });
  }
  // Ordena pela média (maior primeiro; sem nota no fim) e marca o corte de 50%.
  function ranking(tentativas, provas) {
    return (tentativas || []).map(function (t) {
      var m = mediaDa(t, provas);
      return { id: t.id, nome: t.nome, cracha: t.cracha, media: m.media, faltam: m.faltam, passou: m.media != null && m.media >= CORTE,
        destaques: destaquesDa(t, provas) };
    }).sort(function (a, b) {
      if (a.media == null && b.media == null) return Number(a.cracha) - Number(b.cracha);
      if (a.media == null) return 1;
      if (b.media == null) return -1;
      return (b.media - a.media) || (Number(a.cracha) - Number(b.cracha));
    });
  }
  function textoResultado(painel) {
    var s = painel.sessao || {};
    var provas = provasComNota(painel.provas);
    var linhas = ['Resultado: ' + s.nome + (s.vaga ? ' (' + s.vaga + ')' : '') + (s.data ? ' · ' + s.data.split('-').reverse().join('/') : ''),
      'Corte: média 5,0 (50%)', ''];
    ranking(painel.tentativas, painel.provas).forEach(function (r, i) {
      var t = painel.tentativas.filter(function (x) { return x.id === r.id; })[0];
      var notas = provas.map(function (p) { var f = t.provas[p.id]; return p.nome + ' ' + formatarNota(f && f.nota); }).join(' · ');
      linhas.push((i + 1) + '. ' + r.nome + ' (crachá ' + r.cracha + ') · média ' + formatarNota(r.media) +
        (r.passou ? ' · PASSOU' : ' · abaixo do corte') + (r.faltam ? ' · faltam ' + r.faltam + ' nota(s)' : ''));
      linhas.push('   ' + notas);
    });
    return linhas.join('\n');
  }
  function linkSessao(local, codigo) {
    var origem = local && local.origin ? local.origin : '';
    var caminho = local && local.pathname ? local.pathname.replace(/[^/]*$/, '') : '/';
    return origem + caminho + 'provas.html?s=' + encodeURIComponent(codigo);
  }
  function previaLigada(local, ss) {
    var q = /[?&]provas=1(?:&|$)/.test(String((local && local.search) || ''));
    try { if (q && ss) ss.setItem(CHAVE_PREVIA, '1'); return q || !!(ss && ss.getItem(CHAVE_PREVIA) === '1'); } catch (e) { return q; }
  }
  // Supabase: admin, depois de conferirBanco achar as RPCs das provas no banco. Prévia: só com ?provas=1.
  var bancoOk = null;
  function conferirBanco(tk, depois) {
    if (bancoOk !== null) { if (bancoOk && depois) depois(); return; }
    var a = root.DISC_API;
    if (!a || typeof a.provasModelos !== 'function') return;
    bancoOk = false;
    Promise.resolve().then(function () { return a.provasModelos(tk); }).then(function (r) {
      bancoOk = !!(r && Array.isArray(r.modelos));
      if (bancoOk && depois) depois();
    }, function () { bancoOk = null; });
  }
  function disponivel(o) {
    if (!o || !o.discApi || typeof o.discApi.provasPainel !== 'function') return false;
    if (o.supabase) return bancoOk === true;
    return !!o.simulada && previaLigada(o.local, o.sessionStorage);
  }

  /* ------------------------------------------------------------------ tela */

  var est = { vista: null, ctx: null, modelos: null, sessoes: null, sessaoId: null, painel: null, timer: 0, detalhe: null, carregando: false };

  function el(tag, attrs, filhos) {
    var doc = root.document;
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
  function svg(tag, attrs) {
    var n = root.document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }
  function limpar(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function api() { return root.DISC_API; }
  function token() { return est.ctx.token(); }
  function falhou(e) {
    if (e && e.sessaoExpirada) { parar(); est.ctx.sessaoExpirou(); return; }
    est.ctx.avisar((e && e.message) || 'Não deu certo. Tente de novo.', 'erro');
  }
  function aVista() { return est.vista && !est.vista.hidden && root.document.body.contains(est.vista); }

  function parar() { if (est.timer) { root.clearTimeout(est.timer); est.timer = 0; } }
  function esquecer() { parar(); bancoOk = null; est = { vista: null, ctx: null, modelos: null, sessoes: null, sessaoId: null, painel: null, timer: 0, detalhe: null, carregando: false }; }

  function mostrar(vista, ctx) {
    est.vista = vista; est.ctx = ctx;
    if (est.sessaoId) abrirSessao(est.sessaoId); else telaSessoes();
  }

  /* ---------- lista de sessões + criar ---------- */
  function telaSessoes() {
    parar();
    est.sessaoId = null; est.painel = null;
    var v = est.vista;
    limpar(v);
    v.appendChild(el('div', { classe: 'cabecalho-vista' }, [
      el('h1', { classe: 'titulo-pagina', texto: 'Provas presenciais' }),
      el('p', { classe: 'subtitulo', texto: 'Crie a sessão, mostre o QR code na sala e acompanhe as candidatas ao vivo.' })
    ]));
    var lista = el('div', { classe: 'ap-lista', id: 'provas-sessoes' }, el('p', { classe: 'subtitulo', texto: 'Carregando…' }));
    var form = el('div', { classe: 'caixa ap-form', id: 'provas-nova' });
    v.appendChild(el('div', { classe: 'ap-colunas' }, [form, lista]));
    Promise.all([est.modelos ? Promise.resolve({ modelos: est.modelos }) : api().provasModelos(token()), api().provasListarSessoes(token())])
      .then(function (r) {
        est.modelos = r[0].modelos; est.sessoes = r[1].sessoes;
        desenharForm(form); desenharSessoes(lista);
      }, falhou);
  }
  function desenharForm(box) {
    limpar(box);
    var hoje = new Date();
    var dataHoje = hoje.getFullYear() + '-' + ('0' + (hoje.getMonth() + 1)).slice(-2) + '-' + ('0' + hoje.getDate()).slice(-2);
    var nome = el('input', { classe: 'entrada', id: 'provas-sessao-nome', maxlength: '120', placeholder: 'Ex.: Recepcionistas · turma da manhã' });
    var vaga = el('input', { classe: 'entrada', id: 'provas-sessao-vaga', maxlength: '120', placeholder: 'Ex.: Recepcionista' });
    var data = el('input', { classe: 'entrada', id: 'provas-sessao-data', type: 'date', value: dataHoje });
    var disc = el('input', { classe: 'entrada', id: 'provas-sessao-disc', maxlength: '10', placeholder: 'Ex.: SEL1', autocomplete: 'off' });
    var marcas = est.modelos.map(function (m) {
      return el('label', { classe: 'marcar' }, [el('input', { type: 'checkbox', value: m.id, checked: true, 'data-modelo': m.id }),
        el('span', { texto: m.nome + (m.minutos ? ' · ' + m.minutos + ' min' : '') })]);
    });
    var botao = el('button', { classe: 'botao botao--laranja', type: 'button', id: 'provas-criar', texto: 'Criar sessão', onclick: function () {
      var provas = marcas.map(function (l) { return l.querySelector('input'); }).filter(function (i) { return i.checked; }).map(function (i) { return i.value; });
      botao.disabled = true;
      api().provasCriarSessao(token(), { nome: nome.value, vaga: vaga.value, data: data.value, provas: provas, discCodigo: disc.value })
        .then(function (r) { est.ctx.avisar('Sessão criada. Mostre o QR code na sala.', 'ok'); abrirSessao(r.sessao.id); }, function (e) { botao.disabled = false; falhou(e); });
    } });
    [el('h2', { classe: 'titulo-secao', texto: 'Nova sessão' }),
      el('label', { classe: 'campo' }, [el('span', { classe: 'campo__rotulo', texto: 'Nome da sessão' }), nome]),
      el('label', { classe: 'campo' }, [el('span', { classe: 'campo__rotulo', texto: 'Vaga' }), vaga]),
      el('label', { classe: 'campo' }, [el('span', { classe: 'campo__rotulo', texto: 'Data' }), data]),
      el('fieldset', { classe: 'ap-provas' }, [el('legend', { classe: 'campo__rotulo', texto: 'Provas' })].concat(marcas)),
      el('label', { classe: 'campo' }, [el('span', { classe: 'campo__rotulo', texto: 'Código do processo DISC (opcional)' }), disc,
        el('span', { classe: 'campo__ajuda', texto: 'O botão "Perfil DISC" leva a candidata para este processo.' })]),
      botao].forEach(function (n) { box.appendChild(n); });
  }
  function desenharSessoes(box) {
    limpar(box);
    box.appendChild(el('h2', { classe: 'titulo-secao', texto: 'Sessões' }));
    if (!est.sessoes.length) { box.appendChild(el('p', { classe: 'subtitulo', texto: 'Nenhuma sessão ainda.' })); return; }
    est.sessoes.forEach(function (s) {
      box.appendChild(el('button', { classe: 'ap-sessao caixa caixa--compacta', type: 'button', 'data-sessao': s.id, onclick: function () { abrirSessao(s.id); } }, [
        el('span', { classe: 'ap-sessao__nome' }, [el('b', { texto: s.nome }), el('small', { texto: [s.vaga, s.data ? s.data.split('-').reverse().join('/') : ''].filter(Boolean).join(' · ') })]),
        el('span', { classe: 'selo tabular', texto: s.codigo }),
        el('span', { classe: 'selo' + (s.status === 'aberta' ? ' selo--verde' : ''), texto: s.status === 'aberta' ? 'Aberta' : 'Encerrada' }),
        el('span', { classe: 'ap-sessao__n tabular', texto: s.candidatas + ' candidata' + (s.candidatas === 1 ? '' : 's') })
      ]));
    });
  }

  /* ---------- sessão aberta: link, QR, ao vivo, ranking ---------- */
  function abrirSessao(id) {
    parar();
    est.sessaoId = id;
    var v = est.vista;
    limpar(v);
    v.appendChild(el('p', { classe: 'subtitulo', texto: 'Carregando a sessão…' }));
    atualizar(true);
  }
  function atualizar(primeira) {
    if (!est.sessaoId) return;
    var id = est.sessaoId;
    api().provasPainel(token(), id).then(function (r) {
      if (est.sessaoId !== id || !est.vista) return;
      est.painel = r;
      if (primeira || !est.vista.querySelector('#provas-ao-vivo')) desenharSessao(); else desenharAoVivo();
      agendar();
    }, function (e) { falhou(e); agendar(); });
  }
  function agendar() {
    parar();
    est.timer = root.setTimeout(function () { if (aVista() && est.sessaoId) atualizar(false); }, INTERVALO_MS);
  }
  function desenharSessao() {
    var v = est.vista;
    var s = est.painel.sessao;
    var link = linkSessao(root.location, s.codigo);
    limpar(v);
    var qr = null;
    try {
      var q = root.DISC_QR.gerar(link);
      var tam = q.tamanho + 8;
      qr = svg('svg', { viewBox: '0 0 ' + tam + ' ' + tam, class: 'ap-qr', role: 'img', 'aria-label': 'QR code do link das provas', 'shape-rendering': 'crispEdges' });
      qr.appendChild(svg('rect', { width: tam, height: tam, fill: '#fff' }));
      qr.appendChild(svg('path', { d: root.DISC_QR.caminhoSvg(q, 4), fill: '#13283F' }));
    } catch (e) { qr = el('p', { classe: 'subtitulo', texto: 'QR code indisponível: use o link.' }); }
    var aberta = s.status === 'aberta';
    v.appendChild(el('div', { classe: 'ap-topo' }, [
      el('button', { classe: 'botao botao--link', type: 'button', texto: '← Sessões', onclick: telaSessoes }),
      el('h1', { classe: 'titulo-pagina', texto: s.nome }),
      el('p', { classe: 'subtitulo', texto: [s.vaga, s.data ? s.data.split('-').reverse().join('/') : '', 'código ' + s.codigo].filter(Boolean).join(' · ') })
    ]));
    v.appendChild(el('div', { classe: 'ap-colunas' }, [
      el('div', { classe: 'caixa ap-qrbox' }, [qr,
        el('p', { classe: 'ap-link', id: 'provas-link', texto: link }),
        el('div', { classe: 'acoes' }, [
          el('button', { classe: 'botao botao--claro', type: 'button', texto: 'Copiar link', onclick: function () { copiar(link, 'Link copiado.'); } }),
          el('a', { classe: 'botao botao--claro', href: link, target: '_blank', rel: 'noopener', texto: 'Abrir' })
        ]),
        el('div', { classe: 'acoes' }, [
          el('button', { classe: 'botao ' + (aberta ? 'botao--claro' : 'botao--principal'), type: 'button', id: 'provas-status',
            texto: aberta ? 'Encerrar entrada' : 'Reabrir entrada', onclick: function () {
              api().provasSessaoStatus(token(), s.id, aberta ? 'encerrada' : 'aberta').then(function () { atualizar(true); }, falhou);
            } }),
          el('button', { classe: 'botao botao--perigo', type: 'button', texto: 'Excluir sessão', onclick: function () {
            est.ctx.confirmar({ titulo: 'Excluir a sessão "' + s.nome + '"?', texto: 'Apaga as candidatas, respostas, fotos e notas desta sessão. Não dá para desfazer.',
              botao: 'Excluir' }).then(function (ok) {
              if (!ok) return;
              api().provasExcluirSessao(token(), s.id).then(function () { est.ctx.avisar('Sessão excluída.', 'ok'); telaSessoes(); }, falhou);
            });
          } })
        ]),
        el('p', { classe: 'campo__ajuda', texto: aberta ? 'Encerrar só impede novas provas: quem já começou termina a que está fazendo.' :
          'Entrada encerrada: ninguém começa prova nova.' })
      ]),
      el('div', { classe: 'ap-direita' }, [
        el('div', { classe: 'caixa', id: 'provas-ao-vivo' }),
        el('div', { classe: 'caixa', id: 'provas-ranking' })
      ])
    ]));
    desenharAoVivo();
  }
  function desenharAoVivo() {
    var p = est.painel;
    var box = est.vista.querySelector('#provas-ao-vivo');
    var rk = est.vista.querySelector('#provas-ranking');
    if (!box || !rk) return;
    limpar(box); limpar(rk);
    var nomes = {};
    p.provas.forEach(function (m) { nomes[m.id] = m.nome; });
    box.appendChild(el('div', { classe: 'ap-titulo-linha' }, [
      el('h2', { classe: 'titulo-secao', texto: 'Ao vivo' }),
      el('span', { classe: 'selo', texto: p.tentativas.length + ' candidata' + (p.tentativas.length === 1 ? '' : 's') + ' · atualiza a cada 5 s' })
    ]));
    if (!p.tentativas.length) {
      box.appendChild(el('p', { classe: 'subtitulo', texto: 'Ninguém entrou ainda. Mostre o QR code na sala.' }));
    } else {
      var cab = el('tr', null, [el('th', { texto: 'Crachá' }), el('th', { texto: 'Nome' }), el('th', { texto: 'Agora' })]
        .concat(p.provas.map(function (m) { return el('th', { classe: 'num', texto: m.nome }); })).concat([el('th', { classe: 'num', texto: 'Média' })]));
      var corpo = el('tbody');
      p.tentativas.forEach(function (t) {
        var md = mediaDa(t, p.provas);
        var atual = t.atual ? t.provas[t.atual] : null;
        var tr = el('tr', { 'data-tentativa': t.id }, [
          el('td', { classe: 'tabular', texto: t.cracha }), el('td', { texto: t.nome }),
          el('td', { texto: t.atual ? nomes[t.atual] + (atual && atual.restante != null ? ' · ' + formatarTempo(atual.restante) : '') : '—' })
        ].concat(p.provas.map(function (m) {
          var f = t.provas[m.id];
          var conteudo;
          if (!f) conteudo = el('span', { classe: 'ap-vazio', texto: '—' });
          else if (f.status === 'andamento') conteudo = el('span', { classe: 'selo selo--laranja', texto: f.restante != null ? formatarTempo(f.restante) : 'fazendo' });
          else if (m.tipo === 'disc') conteudo = el('span', { classe: 'selo selo--verde', texto: 'feito' });
          else if (f.nota == null) conteudo = el('span', { classe: 'selo', texto: 'corrigir' });
          else conteudo = el('b', { classe: 'tabular', texto: formatarNota(f.nota) });
          return el('td', { classe: 'num' }, f && m.tipo !== 'disc'
            ? el('button', { type: 'button', classe: 'ap-celula', 'data-modelo': m.id, title: 'Ver a prova', onclick: function () { abrirDetalhe(t, m); } }, conteudo)
            : conteudo);
        })).concat([el('td', { classe: 'num tabular' }, el('b', { texto: formatarNota(md.media) }))]));
        corpo.appendChild(tr);
      });
      box.appendChild(el('div', { classe: 'ap-tabela' }, el('table', { classe: 'tabela' }, [el('thead', null, cab), corpo])));
    }
    // Ranking
    var r = ranking(p.tentativas, p.provas);
    rk.appendChild(el('div', { classe: 'ap-titulo-linha' }, [
      el('h2', { classe: 'titulo-secao', texto: 'Ranking · corte 50%' }),
      el('button', { classe: 'botao botao--claro', type: 'button', id: 'provas-copiar', texto: 'Copiar resultado', disabled: !r.length,
        onclick: function () { copiar(textoResultado(est.painel), 'Resultado copiado.'); } })
    ]));
    if (!r.length) { rk.appendChild(el('p', { classe: 'subtitulo', texto: 'O ranking aparece quando houver notas.' })); return; }
    var ol = el('ol', { classe: 'ap-ranking' });
    var cortou = false;
    r.forEach(function (x) {
      if (!cortou && !x.passou) {
        cortou = true;
        ol.appendChild(el('li', { classe: 'ap-corte', 'aria-hidden': 'true', texto: 'Linha de corte · média 5,0' }));
      }
      ol.appendChild(el('li', { classe: x.passou ? 'ap-passou' : 'ap-abaixo' }, [
        el('span', null, [el('span', { texto: x.nome + ' · crachá ' + x.cracha }),
          x.destaques.length ? el('span', { classe: 'ap-destaques' }, x.destaques.map(function (d) {
            return el('span', { 'data-destaque': d.id }, [d.rotulo + ' ', el('b', { classe: 'tabular', texto: formatarNota(d.nota) })]);
          })) : null]),
        x.faltam ? el('small', { texto: 'faltam ' + x.faltam + ' nota' + (x.faltam === 1 ? '' : 's') }) : null,
        el('b', { classe: 'tabular', texto: formatarNota(x.media) })
      ]));
    });
    rk.appendChild(ol);
  }
  function copiar(txt, ok) {
    var nav = root.navigator;
    var p = nav && nav.clipboard && nav.clipboard.writeText ? nav.clipboard.writeText(txt) : Promise.reject(new Error('sem área de transferência'));
    p.then(function () { est.ctx.avisar(ok, 'ok'); }, function () { root.prompt('Copie o texto:', txt); });
  }

  /* ---------- detalhe de uma prova: respostas, foto, IA, ajuste ---------- */
  function abrirDetalhe(t, m) {
    var fundo = el('div', { classe: 'ap-janela-fundo', id: 'provas-detalhe', role: 'dialog', 'aria-modal': 'true', 'aria-label': m.nome + ' · ' + t.nome });
    var caixa = el('div', { classe: 'caixa caixa--ampla ap-janela' }, el('p', { classe: 'subtitulo', texto: 'Carregando…' }));
    fundo.appendChild(caixa);
    function fechar() { fundo.remove(); root.document.removeEventListener('keydown', tecla); atualizar(false); }
    function tecla(ev) { if (ev.key === 'Escape') fechar(); }
    fundo.addEventListener('click', function (ev) { if (ev.target === fundo) fechar(); });
    root.document.addEventListener('keydown', tecla);
    root.document.body.appendChild(fundo);
    function carregar() {
      api().provasDetalhe(token(), t.id, m.id).then(function (d) { desenharDetalhe(caixa, d, fechar, carregar); }, function (e) { fechar(); falhou(e); });
    }
    carregar();
  }
  function desenharDetalhe(caixa, d, fechar, recarregar) {
    limpar(caixa);
    var f = d.feita || {};
    var tipo = d.modelo.tipo;
    caixa.appendChild(el('div', { classe: 'ap-titulo-linha' }, [
      el('div', null, [el('h2', { classe: 'titulo-secao', texto: d.modelo.nome }),
        el('p', { classe: 'subtitulo', texto: d.tentativa.nome + ' · crachá ' + d.tentativa.cracha +
          (f.status === 'enviada' ? (f.fechadaPor === 'tempo' ? ' · fechada pelo tempo' : ' · enviada') : ' · em andamento') })]),
      el('button', { classe: 'botao botao--claro', type: 'button', texto: 'Fechar', id: 'provas-detalhe-fechar', onclick: fechar })
    ]));
    var corpo = el('div', { classe: 'ap-detalhe' });
    caixa.appendChild(corpo);
    if (tipo === 'objetiva') {
      corpo.appendChild(el('p', { classe: 'ap-placar', texto: (f.acertos != null ? f.acertos + ' de ' + f.total + ' acertos · ' : '') + 'nota automática ' + formatarNota(f.notaAuto) }));
      corpo.appendChild(el('ol', { classe: 'ap-questoes' }, d.questoes.map(function (q) {
        var certa = q.resposta === q.correta;
        return el('li', { classe: q.resposta == null ? 'ap-q--branco' : (certa ? 'ap-q--certa' : 'ap-q--errada') }, [
          el('p', { texto: q.enunciado }),
          el('small', { texto: (q.resposta == null ? 'Em branco' : 'Marcou ' + 'ABCD'[q.resposta] + ') ' + q.alternativas[q.resposta]) +
            (certa ? ' ✓' : ' · certa: ' + 'ABCD'[q.correta] + ') ' + q.alternativas[q.correta]) })
        ]);
      })));
    } else if (tipo === 'julgamento') {
      corpo.appendChild(el('p', { classe: 'ap-placar', texto: (f.acertos != null ? f.acertos + ' de ' + f.total + ' pontos · ' : '') + 'nota automática ' + formatarNota(f.notaAuto) }));
      corpo.appendChild(el('ol', { classe: 'ap-questoes' }, d.questoes.map(function (q) {
        function linha(rotulo, marcou, certa) {
          return el('small', { texto: rotulo + ': ' + (marcou == null ? 'em branco' : 'ABCD'[marcou] + ') ' + q.alternativas[marcou]) +
            (marcou === certa ? ' ✓' : ' · certa: ' + 'ABCD'[certa] + ') ' + q.alternativas[certa]) });
        }
        var pts = (q.resposta === q.correta ? 1 : 0) + (q.respostaPior === q.pior ? 1 : 0);
        return el('li', { classe: q.resposta == null && q.respostaPior == null ? 'ap-q--branco' : (pts === 2 ? 'ap-q--certa' : 'ap-q--errada') }, [
          el('p', { texto: q.enunciado }), linha('Mais eficaz', q.resposta, q.correta), el('br'), linha('Menos eficaz', q.respostaPior, q.pior)
        ]);
      })));
    } else if (tipo === 'simulacao') {
      // Vale o que a paciente (IA) de fato escreveu; mensagem que ainda não chegou não aparece.
      var cen = '';
      var falas = {};
      (d.conversa || []).forEach(function (c) { falas[c.questao] = c; });
      d.modelo.mensagens.forEach(function (msg, k) {
        var fala = falas[k];
        if (!fala) return;
        var c = msg && typeof msg === 'object' ? msg.cenario : '';
        if (c && c !== cen) { cen = c; corpo.appendChild(el('p', { classe: 'ap-tema', texto: c })); }
        corpo.appendChild(el('div', { classe: 'ap-wpp' }, [el('p', { classe: 'ap-balao', texto: 'Paciente' + (fala.origem === 'ia' ? '' : ' (texto da etapa)') + ': ' + fala.texto }),
          el('p', { classe: 'ap-resposta', texto: d.textos[String(k)] != null ? d.textos[String(k)] : '(ainda não respondeu)' })]));
      });
      if (!(d.conversa || []).length) corpo.appendChild(el('p', { classe: 'ap-resposta', texto: '(a conversa ainda não começou)' }));
    } else if (tipo === 'aberta') {
      d.modelo.mensagens.forEach(function (msg, k) {
        corpo.appendChild(el('div', { classe: 'ap-wpp' }, [el('p', { classe: 'ap-balao', texto: 'Paciente: ' + msg }),
          el('p', { classe: 'ap-resposta', texto: d.textos[String(k)] || '(em branco)' })]));
      });
    } else if (tipo === 'redacao') {
      corpo.appendChild(el('p', { classe: 'ap-tema', texto: 'Tema: ' + d.modelo.tema }));
    }
    var colunas = el('div', { classe: tipo === 'redacao' ? 'ap-colunas ap-colunas--foto' : '' });
    if (tipo === 'redacao') {
      colunas.appendChild(d.foto ? el('img', { classe: 'ap-foto', src: d.foto, alt: 'Foto da redação de ' + d.tentativa.nome }) :
        el('p', { classe: 'subtitulo', texto: 'A foto ainda não foi enviada.' }));
    }
    var lado = el('div', { classe: 'ap-correcao' });
    colunas.appendChild(lado);
    corpo.appendChild(colunas);
    if (tipo === 'aberta' || tipo === 'redacao' || tipo === 'simulacao') {
      var erroIa = el('div', { 'aria-live': 'polite' });
      var botaoIa = el('button', { classe: 'botao botao--laranja', type: 'button', id: 'provas-corrigir-ia', texto: d.correcoes.length ? 'Corrigir de novo com IA' : 'Corrigir com IA',
        onclick: function () {
          botaoIa.disabled = true; botaoIa.textContent = 'Corrigindo… (até 1 min)';
          limpar(erroIa);
          api().provasCorrigirIA(token(), d.tentativa.id, d.modelo.id).then(function () { recarregar(); }, function (e) {
            botaoIa.disabled = false; botaoIa.textContent = 'Corrigir com IA';
            if (e && e.sessaoExpirada) { falhou(e); return; }
            erroIa.appendChild(el('p', { classe: 'aviso aviso--erro', role: 'alert', texto: (e && e.message) || 'Não deu certo.' }));
          });
        } });
      lado.appendChild(el('div', { classe: 'acoes' }, [botaoIa]));
      lado.appendChild(erroIa);
      lado.appendChild(el('p', { classe: 'campo__ajuda', texto: 'A IA avalia só o conteúdo e a escrita (nunca idade, sexo, aparência ou letra). Confira e ajuste a nota se precisar.' }));
      var c = d.correcoes[0];
      if (c) {
        lado.appendChild(el('div', { classe: 'ap-ia' }, [
          el('p', { classe: 'ap-placar', texto: 'Nota da IA: ' + formatarNota(c.nota) }),
          el('ul', null, (c.criterios || []).map(function (x) {
            return el('li', null, [el('b', { texto: x.nome + ' ' + formatarNota(x.nota) }), ' · ' + (x.motivo || ''),
              x.evidencia ? el('q', { classe: 'ap-evidencia', texto: x.evidencia }) : null]);
          })),
          c.comentario ? el('p', { texto: c.comentario }) : null,
          c.transcricao ? el('details', null, [el('summary', { texto: 'Texto transcrito da foto' }), el('p', { classe: 'ap-transcricao', texto: c.transcricao })]) : null
        ]));
      }
    }
    // Ajuste manual
    if (d.feita) {
      var nota = el('input', { classe: 'entrada', id: 'provas-nota-ajuste', inputmode: 'decimal', maxlength: '4', placeholder: '0 a 10',
        value: f.notaAjustada != null ? String(f.notaAjustada).replace('.', ',') : '' });
      lado.appendChild(el('div', { classe: 'ap-ajuste' }, [
        el('p', { classe: 'ap-placar', texto: 'Nota que vale: ' + formatarNota(f.nota) }),
        el('label', { classe: 'campo' }, [el('span', { classe: 'campo__rotulo', texto: 'Ajustar nota (avaliador)' }), nota]),
        el('div', { classe: 'acoes' }, [
          el('button', { classe: 'botao botao--principal', type: 'button', id: 'provas-salvar-nota', texto: 'Salvar nota', onclick: function () {
            api().provasAjustarNota(token(), d.tentativa.id, d.modelo.id, nota.value.trim() === '' ? null : nota.value.trim())
              .then(function () { est.ctx.avisar('Nota salva.', 'ok'); recarregar(); }, falhou);
          } }),
          f.notaAjustada != null ? el('button', { classe: 'botao botao--claro', type: 'button', texto: 'Tirar ajuste', onclick: function () {
            api().provasAjustarNota(token(), d.tentativa.id, d.modelo.id, null).then(function () { recarregar(); }, falhou);
          } }) : null
        ])
      ]));
    }
  }

  var DISC_ADMIN_PROVAS = { mostrar: mostrar, conferirBanco: conferirBanco, parar: parar, esquecer: esquecer, disponivel: disponivel, previaLigada: previaLigada,
    mediaDa: mediaDa, destaquesDa: destaquesDa, ranking: ranking, textoResultado: textoResultado, linkSessao: linkSessao, formatarNota: formatarNota, CORTE: CORTE };
  if (typeof module !== 'undefined' && module.exports) module.exports = DISC_ADMIN_PROVAS;
  else root.DISC_ADMIN_PROVAS = DISC_ADMIN_PROVAS;
})(typeof self !== 'undefined' ? self : this);
