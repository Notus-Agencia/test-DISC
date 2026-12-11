#!/usr/bin/env node
// Provas presenciais — valida a cópia-mestre das questões objetivas (JSON PRIVADO, com gabarito) e gera o SQL de carga
// de public.provas_questoes (migração 20261210120000_provas_presenciais.sql).
//
// O CONTEÚDO REAL NÃO FICA NO REPOSITÓRIO (o repositório é público e o site sai dele): a cópia-mestre fica fora do GitHub.
//   node scripts/montar-provas.mjs --conteudo <provas.json privado>                    -> só valida
//   node scripts/montar-provas.mjs --conteudo <provas.json privado> --saida <x.sql>    -> grava o SQL de carga FORA do
//        repositório; colar no SQL Editor do Supabase e APAGAR o arquivo. Nunca commitar.
//   import { validarBanco, gerarSql } from './montar-provas.mjs'
//
// Formato: { provas: { <modelo>: { nome?, fonte?, questoes: [{ enunciado, alternativas: [4 textos], correta: 0–3, conta?,
//            pior?, justificativa? }] } }, roteiros?: { simulacao: { mensagens: [{ cenario, texto, etapa?, persona? }] } } }
//   texto = mensagem fixa da etapa (a 1ª de cada cenário sai sempre ela; nas outras é a reserva se a IA falhar);
//   etapa = o que a paciente (IA) TEM de fazer naquela mensagem; persona = quem é a paciente (na 1ª do cenário).
// (conta e justificativa ficam só na cópia privada; não vão para o banco. Em "julgamento", correta = a MAIS eficaz e
//  pior = a MENOS eficaz, obrigatória e diferente da correta.)
// Modelos aceitos: julgamento, recepcao, portugues, matematica, informatica (e emocional, desativada em
// 20261212120000_provas_simulacao_julgamento.sql). Excel e Conhecimentos gerais saíram em 11/12/2026.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, sep } from 'node:path';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MODELOS = ['julgamento', 'emocional', 'recepcao', 'portugues', 'matematica', 'informatica'];

export function validarBanco(banco) {
  const erros = [];
  const provas = banco && typeof banco === 'object' ? banco.provas : null;
  if (!provas || typeof provas !== 'object') return ['falta o objeto "provas"'];
  for (const [id, p] of Object.entries(provas)) {
    if (!MODELOS.includes(id)) { erros.push(id + ': prova desconhecida'); continue; }
    const qs = p && Array.isArray(p.questoes) ? p.questoes : null;
    if (!qs || qs.length < 1 || qs.length > 50) { erros.push(id + ': de 1 a 50 questões'); continue; }
    qs.forEach((q, i) => {
      const onde = id + ' #' + (i + 1);
      if (!q || typeof q.enunciado !== 'string' || !q.enunciado.trim() || q.enunciado.length > 600) erros.push(onde + ': enunciado de 1 a 600 letras');
      if (!Array.isArray(q.alternativas) || q.alternativas.length !== 4) { erros.push(onde + ': exatamente 4 alternativas'); return; }
      if (q.alternativas.some((a) => typeof a !== 'string' || !a.trim())) erros.push(onde + ': alternativa vazia');
      if (new Set(q.alternativas.map((a) => String(a).trim().toLowerCase())).size !== 4) erros.push(onde + ': alternativas repetidas');
      if (!Number.isInteger(q.correta) || q.correta < 0 || q.correta > 3) erros.push(onde + ': correta deve ser 0, 1, 2 ou 3');
      if (id === 'julgamento' && (!Number.isInteger(q.pior) || q.pior < 0 || q.pior > 3 || q.pior === q.correta)) {
        erros.push(onde + ': pior (a menos eficaz) deve ser 0 a 3 e diferente da correta');
      }
    });
  }
  const rot = banco.roteiros && banco.roteiros.simulacao;
  if (rot) {
    const ms = Array.isArray(rot.mensagens) ? rot.mensagens : [];
    if (ms.length < 1 || ms.length > 12) erros.push('simulacao: de 1 a 12 mensagens');
    ms.forEach((m, i) => {
      if (!m || typeof m.texto !== 'string' || !m.texto.trim() || m.texto.length > 600) erros.push('simulacao #' + (i + 1) + ': texto de 1 a 600 letras');
      if (!m || typeof m.cenario !== 'string' || !m.cenario.trim() || m.cenario.length > 200) erros.push('simulacao #' + (i + 1) + ': cenário de 1 a 200 letras');
      for (const k of ['etapa', 'persona']) {
        if (m && m[k] != null && (typeof m[k] !== 'string' || m[k].length > 1000)) erros.push('simulacao #' + (i + 1) + ': ' + k + ' até 1000 letras');
      }
    });
  }
  return erros;
}

const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

export function gerarSql(banco) {
  const linhas = ['-- Carga das questões das provas presenciais (GERADO; contém GABARITO: não salvar no repositório).', 'begin;'];
  for (const [id, p] of Object.entries(banco.provas)) {
    p.questoes.forEach((q, i) => {
      const pior = Number.isInteger(q.pior) ? q.pior : 'null';
      linhas.push('insert into public.provas_questoes (modelo_id, ordem, enunciado, alternativas, correta, pior) values (' +
        [lit(id), i, lit(q.enunciado.trim()), lit(JSON.stringify(q.alternativas.map((a) => a.trim()))) + '::jsonb', q.correta, pior].join(', ') +
        ') on conflict (modelo_id, ordem) do update set enunciado = excluded.enunciado, alternativas = excluded.alternativas, ' +
        'correta = excluded.correta, pior = excluded.pior;');
    });
    linhas.push('delete from public.provas_questoes where modelo_id = ' + lit(id) + ' and ordem >= ' + p.questoes.length + ';');
  }
  const rot = banco.roteiros && banco.roteiros.simulacao;
  if (rot) {
    const ms = rot.mensagens.map((m) => {
      const o = { cenario: m.cenario.trim(), texto: m.texto.trim() };
      if (m.etapa && m.etapa.trim()) o.etapa = m.etapa.trim();
      if (m.persona && m.persona.trim()) o.persona = m.persona.trim();
      return o;
    });
    linhas.push("update public.provas_modelos set mensagens = " + lit(JSON.stringify(ms)) + "::jsonb where id = 'simulacao';");
  }
  linhas.push('commit;');
  return linhas.join('\n') + '\n';
}

function principal(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : ''; };
  const conteudo = arg('--conteudo');
  if (!conteudo) { console.error('Use: --conteudo <provas.json privado> [--saida <arquivo.sql fora do repositório>]'); process.exit(2); }
  const banco = JSON.parse(readFileSync(resolve(conteudo), 'utf8'));
  const erros = validarBanco(banco);
  if (erros.length) { console.error(erros.join('\n')); process.exit(1); }
  const saida = arg('--saida');
  if (saida) {
    const destino = resolve(saida);
    if (destino.startsWith(RAIZ + sep)) { console.error('--saida não pode ficar dentro do repositório (o SQL tem gabarito).'); process.exit(1); }
    writeFileSync(destino, gerarSql(banco));
    console.log('SQL de carga gravado em ' + destino + ' — cole no SQL Editor e APAGUE o arquivo.');
  } else {
    console.log('Banco válido: ' + Object.entries(banco.provas).map(([id, p]) => id + ' ' + p.questoes.length).join(', '));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) principal(process.argv.slice(2));
