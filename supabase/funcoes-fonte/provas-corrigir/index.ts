// Edge Function "provas-corrigir" — Provas presenciais: correção por IA da redação (foto) e do atendimento no WhatsApp.
// Chamada SÓ pelo painel logado: a função usa o JWT de quem chamou nas RPCs provas_detalhe/provas_gravar_correcao, e o
// banco confere public.e_admin(). "Verify JWT" desligado (supabase/config.toml), como as outras funções do sistema.
// Segredos: ANTHROPIC_API_KEY (o dono cadastra no painel do Supabase; sem ele a função responde "Chave da IA não
// cadastrada"), SITE_URL. Lógica em supabase/funcoes-compartilhadas/provas.js. Para colar no painel use
// dist/funcoes/provas-corrigir/index.ts (gerado por npm run montar:funcoes).
// @ts-nocheck
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { atenderProvas, criarBaseProvas } from '../../funcoes-compartilhadas/provas.js';

Deno.serve((req) => atenderProvas(req, criarBaseProvas(createClient, (n) => Deno.env.get(n))));
