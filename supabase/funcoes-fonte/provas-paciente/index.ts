// Edge Function "provas-paciente" — Provas presenciais: a paciente da "Simulação com paciente" é uma IA que reage às
// respostas da candidata e cumpre as etapas obrigatórias do cenário (iguais para todas).
// Chamada pela tela da candidata (anônima): o token da tentativa é conferido no banco pelas RPCs
// provas_paciente_contexto/provas_paciente_gravar, que SÓ a service_role executa. "Verify JWT" desligado (supabase/config.toml).
// Segredos: ANTHROPIC_API_KEY (sem ela vale o texto fixo da etapa; a prova nunca trava), SITE_URL.
// Lógica em supabase/funcoes-compartilhadas/provas-paciente.js. Para colar no painel use
// dist/funcoes/provas-paciente/index.ts (gerado por npm run montar:funcoes).
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { atenderPaciente, criarBasePaciente } from '../../funcoes-compartilhadas/provas-paciente.js';

Deno.serve((req) => atenderPaciente(req, criarBasePaciente(createClient, (n) => Deno.env.get(n))));
