/*
 * QR code (ISO/IEC 18004) sem dependência: modo byte (UTF-8), correção M, versões 1 a 10 (até 213 bytes), máscara escolhida
 * pela menor penalidade. Feito para o link curto das Provas presenciais (provas.html?s=<código>), desenhado em SVG no painel.
 * Algoritmo no mesmo desenho da biblioteca de referência de Project Nayuki (MIT), reescrito aqui.
 * UMD: window.DISC_QR / module.exports = { gerar(texto) -> {tamanho, modulos: boolean[][]} , caminhoSvg(qr, margem) -> 'M..' }.
 */
(function (root) {
  'use strict';

  // Versões 1–10, correção M: [codewords de correção por bloco, número de blocos].
  var ECC_M = [null, [10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5], [26, 5]];

  function modulosBrutos(v) {
    var r = (16 * v + 128) * v + 64;
    if (v >= 2) {
      var n = Math.floor(v / 7) + 2;
      r -= (25 * n - 10) * n - 55;
      if (v >= 7) r -= 36;
    }
    return r;
  }
  function capacidade(v) { return Math.floor(modulosBrutos(v) / 8) - ECC_M[v][0] * ECC_M[v][1]; }

  function utf8(texto) {
    var s = unescape(encodeURIComponent(String(texto)));
    var b = [];
    for (var i = 0; i < s.length; i++) b.push(s.charCodeAt(i));
    return b;
  }

  // Corpo de Galois GF(2^8) com o polinômio 0x11D.
  function mult(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xFF;
  }
  function divisor(grau) {
    var r = [];
    for (var i = 0; i < grau - 1; i++) r.push(0);
    r.push(1);
    var raiz = 1;
    for (i = 0; i < grau; i++) {
      for (var j = 0; j < r.length; j++) {
        r[j] = mult(r[j], raiz);
        if (j + 1 < r.length) r[j] ^= r[j + 1];
      }
      raiz = mult(raiz, 0x02);
    }
    return r;
  }
  function resto(dados, div) {
    var r = div.map(function () { return 0; });
    dados.forEach(function (b) {
      var f = b ^ r.shift();
      r.push(0);
      div.forEach(function (c, i) { r[i] ^= mult(c, f); });
    });
    return r;
  }

  function posicoesAlinhamento(v) {
    if (v === 1) return [];
    var n = Math.floor(v / 7) + 2;
    var passo = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
    var r = [6];
    for (var pos = v * 4 + 10; r.length < n; pos -= passo) r.splice(1, 0, pos);
    return r;
  }

  function gerar(texto) {
    var bytes = utf8(texto);
    var v = 1;
    // bits: 4 (modo) + 8 ou 16 (contagem) + 8 por byte
    while (v <= 10 && 4 + (v < 10 ? 8 : 16) + bytes.length * 8 > capacidade(v) * 8) v++;
    if (v > 10) throw new Error('Texto grande demais para o QR code.');
    var cap = capacidade(v);

    // 1) bits de dados
    var bits = [];
    function por(valor, n) { for (var i = n - 1; i >= 0; i--) bits.push((valor >>> i) & 1); }
    por(4, 4);
    por(bytes.length, v < 10 ? 8 : 16);
    bytes.forEach(function (b) { por(b, 8); });
    por(0, Math.min(4, cap * 8 - bits.length));
    por(0, (8 - bits.length % 8) % 8);
    for (var pad = 0xEC; bits.length < cap * 8; pad ^= 0xEC ^ 0x11) por(pad, 8);
    var dados = [];
    for (var i = 0; i < bits.length; i += 8) {
      var b = 0;
      for (var j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dados.push(b);
    }

    // 2) blocos + correção, intercalados
    var nBlocos = ECC_M[v][1];
    var ecc = ECC_M[v][0];
    var brutos = Math.floor(modulosBrutos(v) / 8);
    var curtos = nBlocos - brutos % nBlocos;
    var lenCurto = Math.floor(brutos / nBlocos);
    var div = divisor(ecc);
    var blocos = [];
    for (i = 0, j = 0; i < nBlocos; i++) {
      var d = dados.slice(j, j + lenCurto - ecc + (i < curtos ? 0 : 1));
      j += d.length;
      var e = resto(d, div);
      if (i < curtos) d.push(0);
      blocos.push(d.concat(e));
    }
    var final = [];
    for (i = 0; i < blocos[0].length; i++) {
      for (j = 0; j < blocos.length; j++) {
        if (i !== lenCurto - ecc || j >= curtos) final.push(blocos[j][i]);
      }
    }

    // 3) matriz
    var tam = v * 4 + 17;
    var mod = [], fun = [];
    for (i = 0; i < tam; i++) { mod.push(new Array(tam).fill(false)); fun.push(new Array(tam).fill(false)); }
    function pos(x, y, escuro) { mod[y][x] = !!escuro; fun[y][x] = true; }
    for (i = 0; i < tam; i++) { pos(6, i, i % 2 === 0); pos(i, 6, i % 2 === 0); }
    [[3, 3], [tam - 4, 3], [3, tam - 4]].forEach(function (c) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy));
          var xx = c[0] + dx, yy = c[1] + dy;
          if (xx >= 0 && xx < tam && yy >= 0 && yy < tam) pos(xx, yy, dist !== 2 && dist !== 4);
        }
      }
    });
    var al = posicoesAlinhamento(v);
    al.forEach(function (ay, ia) {
      al.forEach(function (ax, ja) {
        if ((ia === 0 && ja === 0) || (ia === 0 && ja === al.length - 1) || (ia === al.length - 1 && ja === 0)) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) pos(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    function formato(mascara) {
      var dadosF = (0 << 3) | mascara; // correção M = 00
      var r = dadosF;
      for (var k = 0; k < 10; k++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      var bf = ((dadosF << 10) | r) ^ 0x5412;
      function bit(k) { return ((bf >>> k) & 1) === 1; }
      for (k = 0; k <= 5; k++) pos(8, k, bit(k));
      pos(8, 7, bit(6)); pos(8, 8, bit(7)); pos(7, 8, bit(8));
      for (k = 9; k < 15; k++) pos(14 - k, 8, bit(k));
      for (k = 0; k < 8; k++) pos(tam - 1 - k, 8, bit(k));
      for (k = 8; k < 15; k++) pos(8, tam - 15 + k, bit(k));
      pos(8, tam - 8, true);
    }
    formato(0);
    if (v >= 7) {
      var rv = v;
      for (i = 0; i < 12; i++) rv = (rv << 1) ^ ((rv >>> 11) * 0x1F25);
      var bv = (v << 12) | rv;
      for (i = 0; i < 18; i++) {
        var bt = ((bv >>> i) & 1) === 1;
        var a = tam - 11 + i % 3, c = Math.floor(i / 3);
        pos(a, c, bt); pos(c, a, bt);
      }
    }
    // dados em zigue-zague
    var k2 = 0;
    for (var dir = tam - 1; dir >= 1; dir -= 2) {
      if (dir === 6) dir = 5;
      for (var vert = 0; vert < tam; vert++) {
        for (j = 0; j < 2; j++) {
          var x = dir - j;
          var sobe = ((dir + 1) & 2) === 0;
          var y = sobe ? tam - 1 - vert : vert;
          if (!fun[y][x] && k2 < final.length * 8) {
            mod[y][x] = ((final[k2 >>> 3] >>> (7 - (k2 & 7))) & 1) === 1;
            k2++;
          }
        }
      }
    }

    // 4) máscara com menor penalidade
    function aplicar(m) {
      for (var yy = 0; yy < tam; yy++) {
        for (var xx = 0; xx < tam; xx++) {
          if (fun[yy][xx]) continue;
          var inv;
          switch (m) {
            case 0: inv = (xx + yy) % 2 === 0; break;
            case 1: inv = yy % 2 === 0; break;
            case 2: inv = xx % 3 === 0; break;
            case 3: inv = (xx + yy) % 3 === 0; break;
            case 4: inv = (Math.floor(xx / 3) + Math.floor(yy / 2)) % 2 === 0; break;
            case 5: inv = xx * yy % 2 + xx * yy % 3 === 0; break;
            case 6: inv = (xx * yy % 2 + xx * yy % 3) % 2 === 0; break;
            default: inv = ((xx + yy) % 2 + xx * yy % 3) % 2 === 0;
          }
          if (inv) mod[yy][xx] = !mod[yy][xx];
        }
      }
    }
    function penalidade() {
      var p = 0, escuros = 0, yy, xx;
      function linhas(ler) {
        for (var a = 0; a < tam; a++) {
          var corrida = 1, seq = '';
          for (var b2 = 0; b2 < tam; b2++) {
            var atual = ler(a, b2);
            seq += atual ? '1' : '0';
            if (b2 > 0) {
              if (atual === ler(a, b2 - 1)) { corrida++; if (corrida === 5) p += 3; else if (corrida > 5) p++; }
              else corrida = 1;
            }
          }
          var s = '0000' + seq + '0000';
          for (var idx = s.indexOf('1011101'); idx >= 0; idx = s.indexOf('1011101', idx + 1)) {
            if (s.substr(idx - 4, 4) === '0000' || s.substr(idx + 7, 4) === '0000') p += 40;
          }
        }
      }
      linhas(function (a, b2) { return mod[a][b2]; });
      linhas(function (a, b2) { return mod[b2][a]; });
      for (yy = 0; yy < tam - 1; yy++) {
        for (xx = 0; xx < tam - 1; xx++) {
          var cor = mod[yy][xx];
          if (cor === mod[yy][xx + 1] && cor === mod[yy + 1][xx] && cor === mod[yy + 1][xx + 1]) p += 3;
        }
      }
      for (yy = 0; yy < tam; yy++) for (xx = 0; xx < tam; xx++) if (mod[yy][xx]) escuros++;
      var total = tam * tam;
      p += (Math.ceil(Math.abs(escuros * 20 - total * 10) / total) - 1) * 10;
      return p;
    }
    var melhor = 0, menor = Infinity;
    for (var m = 0; m < 8; m++) {
      aplicar(m); formato(m);
      var pen = penalidade();
      if (pen < menor) { menor = pen; melhor = m; }
      aplicar(m); // desfaz (XOR)
    }
    aplicar(melhor); formato(melhor);
    return { versao: v, tamanho: tam, mascara: melhor, modulos: mod };
  }

  // Caminho SVG (um quadrado 1×1 por módulo escuro), já deslocado pela margem (zona de silêncio).
  function caminhoSvg(qr, margem) {
    var m = margem == null ? 4 : margem;
    var d = [];
    for (var y = 0; y < qr.tamanho; y++) {
      for (var x = 0; x < qr.tamanho; x++) if (qr.modulos[y][x]) d.push('M' + (x + m) + ' ' + (y + m) + 'h1v1h-1z');
    }
    return d.join('');
  }

  var DISC_QR = { gerar: gerar, caminhoSvg: caminhoSvg };
  if (typeof module !== 'undefined' && module.exports) module.exports = DISC_QR;
  else root.DISC_QR = DISC_QR;
})(typeof self !== 'undefined' ? self : this);
