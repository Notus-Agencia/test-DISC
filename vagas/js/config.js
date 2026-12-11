/*
 * Vagas sem Caos — configuração do site (vagas.gestaosemcaos.com.br). Edite aqui antes de publicar.
 *
 *   MODO                'previa'   — dados fictícios de Uruaçu (GO) guardados só neste navegador (vagas/js/api-previa.js);
 *                       'supabase' — banco real. Só troque depois de aplicar a migração 20261022120000_vagas.sql e publicar a
 *                                    Edge Function vagas-conta (docs/SUPABASE.md, seção "Vagas sem Caos").
 *                       Fora do domínio oficial (localhost, *.pages.dev, artefato): ?previa=1 liga a prévia para a aba toda;
 *                       ?previa=0 desliga. No domínio oficial (*.gestaosemcaos.com.br) o endereço NUNCA liga a prévia: só o MODO.
 *   SUPABASE_URL        "Project URL" do Supabase (o MESMO projeto do DISC).
 *   SUPABASE_ANON_KEY   Chave PÚBLICA do Supabase (a mesma do DISC: o banco é protegido pela RLS). NUNCA a service_role/secret.
 *   SITE_URL            Endereço do site (links de e-mail e de compartilhar).
 *   TURNSTILE_SITE_KEY  Chave pública do "não sou robô" (Cloudflare Turnstile). Vazio = desligado.
 *   VERSAO_TERMOS       Versão dos termos de uso e do aviso de privacidade aceita no cadastro (texto final em conteudo/vagas-textos/).
 */
(function (root) {
  var CONFIG = {
    MODO: 'supabase',
    SUPABASE_URL: 'https://api.gestaosemcaos.com.br',
    SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk1NTg1NDM2LCJleHAiOjIxMTA5NDU0MzZ9.8ZfSxLvlAz8tGjYgEAECdPAQ43YKbuNE6PbX5_Ao7XQ',
    SITE_URL: 'https://vagas.gestaosemcaos.com.br',
    TURNSTILE_SITE_KEY: '',
    VERSAO_TERMOS: '2026-10-13'
  };
  try {
    var loc = root.location;
    var ss = root.sessionStorage;
    var oficial = !!loc && /(^|\.)gestaosemcaos\.com\.br$/i.test(loc.hostname || '');
    if (loc && ss) {
      if (oficial || /[?&]previa=0\b/.test(loc.search || '')) ss.removeItem('vagas_previa');
      else if (/[?&]previa=(1|sim)\b/.test(loc.search || '')) ss.setItem('vagas_previa', '1');
      if (!oficial && ss.getItem('vagas_previa') === '1') CONFIG.MODO = 'previa';
    }
  } catch (e) { /* sem location/sessionStorage: segue a configuração */ }
  if (typeof module !== 'undefined' && module.exports) module.exports = CONFIG;
  else root.VAGAS_CONFIG = CONFIG;
})(typeof self !== 'undefined' ? self : this);
