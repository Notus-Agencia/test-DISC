'use strict';
// Provas presenciais na prévia (API simulada, questões FICTÍCIAS): a candidata entra pelo celular, faz uma prova objetiva
// (uma questão por tela, salva a cada toque) e envia; o painel (?provas=1) mostra a sessão, o QR code, a nota e o ranking.
const { test, expect } = require('@playwright/test');
const { coletarErros } = require('./util');

const CONFIG_PREVIA = 'window.CONFIG = ' + JSON.stringify({ API_URL: 'simulada', BACKEND: 'simulada', WHATSAPP_RECRUTADOR: '', EMPRESA: '',
  MOSTRAR_RESULTADO_AO_CANDIDATO: false, GRUPOS_DEMONSTRACAO: 0 }) + ';';

async function previa(context) {
  await context.route('**/js/config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: CONFIG_PREVIA }));
}

test.describe('Provas presenciais', () => {
  test('candidata no celular: entra, responde uma prova objetiva e envia; volta com o mesmo link', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await previa(context);
    const page = await context.newPage();
    const erros = coletarErros(page);
    await page.goto('/provas.html?s=TESTE2');
    await expect(page.locator('h1')).toHaveText('Bem-vinda às provas');
    await expect(page.locator('body')).not.toContainText(/notus/i);
    await page.fill('#provas-nome', 'Ana');
    await page.fill('#provas-cracha', '7');
    await page.click('button[type=submit]');
    await expect(page.locator('.provas-erro')).toContainText('nome e sobrenome');
    await page.fill('#provas-nome', 'Ana Souza');
    await page.click('button[type=submit]');
    await expect(page.locator('h1')).toHaveText('Suas provas');
    await expect(page.locator('.provas-item')).toHaveCount(9);

    await page.click('[data-prova="informatica"]');
    await expect(page.locator('#provas-relogio')).toHaveText(/^[78]:\d\d$/);
    await expect(page.locator('.provas-sobre')).toHaveText('Questão 1 de 3');
    await page.click('[data-alternativa="1"]');
    await expect(page.locator('#provas-salvo')).toHaveText('Salvo');
    await page.click('[data-acao="proxima"]');
    await page.click('[data-alternativa="0"]');
    await page.click('[data-acao="proxima"]');
    await page.click('[data-alternativa="1"]');
    await expect(page.locator('#provas-salvo')).toHaveText('Salvo');
    const html = await page.content();
    expect(html).not.toContain('correta');
    await page.click('[data-acao="enviar-prova"]');
    await expect(page.locator('h1')).toHaveText('Prova enviada');
    await page.click('text=Voltar às provas');
    await expect(page.locator('[data-prova="informatica"]')).toBeDisabled();

    // Recarregar retoma sem pedir nome de novo.
    await page.reload();
    await expect(page.locator('h1')).toHaveText('Suas provas');
    const largura = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(largura).toBe(true);
    expect(erros).toEqual([]);
    await context.close();
  });

  test('simulação no celular: uma mensagem por vez, relógio da resposta, colar bloqueado; escolhas difíceis', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await previa(context);
    const page = await context.newPage();
    const erros = coletarErros(page);
    await page.goto('/provas.html?s=TESTE2');
    await page.fill('#provas-nome', 'Clara Dias');
    await page.fill('#provas-cracha', '9');
    await page.click('button[type=submit]');
    await page.click('[data-prova="simulacao"]');
    await expect(page.locator('.provas-chat .provas-balao')).toHaveCount(1);
    await expect(page.locator('#provas-relogio-msg')).toHaveText(/^Responda em [12]:\d\d$/);
    await expect(page.locator('.provas-cenario')).toHaveCount(1);
    // Colar não entra no campo.
    await page.locator('#provas-sim-texto').evaluate((a) => {
      const dt = new DataTransfer(); dt.setData('text/plain', 'texto colado');
      a.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('#provas-sim-texto')).toHaveValue('');
    await expect(page.locator('#provas-sim-texto')).toHaveAttribute('maxlength', '600');
    await page.fill('#provas-sim-texto', 'Bom dia! Peço desculpas pela espera, já vou verificar para você.');
    await page.click('[data-acao="responder"]');
    await expect(page.locator('.provas-balao--eu')).toHaveCount(1);
    // A paciente (IA; na prévia, uma imitação) escreve a próxima: "digitando…" até chegar, sem campo de resposta.
    await expect(page.locator('#provas-digitando')).toHaveCount(0);
    const paciente = page.locator('.provas-chat .provas-balao:not(.provas-balao--eu)');
    await expect(paciente).toHaveCount(2);
    await expect(paciente.nth(1)).toContainText('obrigada', { ignoreCase: true });
    await expect(page.locator('#provas-relogio-msg')).toHaveText(/^Responda em [12]:\d\d$/);
    for (let k = 1; k < 4; k++) {
      await page.fill('#provas-sim-texto', 'Resposta ' + k);
      await page.click('[data-acao="responder"]');
      await expect(page.locator('.provas-balao--eu')).toHaveCount(k + 1);
    }
    await expect(page.locator('.provas-cenario')).toHaveCount(2);
    await expect(page.locator('#provas-sim-texto')).toHaveCount(0);
    await page.click('[data-acao="enviar-prova"]');
    await expect(page.locator('h1')).toHaveText('Prova enviada');
    await page.click('text=Voltar às provas');

    await page.click('[data-prova="julgamento"]');
    await expect(page.locator('.provas-sobre')).toHaveText('Situação 1 de 2');
    await page.click('[data-mais="0"]');
    await page.click('[data-menos="0"]');
    await expect(page.locator('[data-mais="0"]')).toHaveAttribute('aria-checked', 'false');
    await page.click('[data-mais="2"]');
    await expect(page.locator('[data-menos="0"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#provas-salvo')).toHaveText('Salvo');
    expect(await page.content()).not.toContain('correta');
    await page.click('[data-acao="proxima"]');
    page.once('dialog', (d) => d.accept());
    await page.click('[data-acao="enviar-prova"]');
    await expect(page.locator('h1')).toHaveText('Prova enviada');
    const largura = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(largura).toBe(true);
    expect(erros).toEqual([]);
    await context.close();
  });

  test('painel (?provas=1): sessão com QR code, nota automática e ranking com corte', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await previa(context);
    const cel = await context.newPage();
    await cel.goto('/provas.html?s=TESTE2');
    await cel.evaluate(async () => {
      const e = await DISC_API.provasEntrar('TESTE2', 'Bia Lima', '3');
      await DISC_API.provasAbrir(e.token, 'julgamento');
      await DISC_API.provasResponder(e.token, 'julgamento', 0, { alternativa: 0, texto: 'mais' });
      await DISC_API.provasResponder(e.token, 'julgamento', 0, { alternativa: 1, texto: 'menos' });
      await DISC_API.provasResponder(e.token, 'julgamento', 1, { alternativa: 2, texto: 'mais' });
      await DISC_API.provasResponder(e.token, 'julgamento', 1, { alternativa: 1, texto: 'menos' });
      await DISC_API.provasFinalizar(e.token, 'julgamento');
    });
    const page = await context.newPage();
    await page.goto('/admin.html?provas=1');
    await page.fill('#campo-email', 'admin@previa.com');
    await page.fill('#campo-senha', 'previa123');
    await page.click('#btn-entrar');
    await expect(page.locator('#tela-painel')).toBeVisible({ timeout: 15000 });
    await page.click('.aba[data-aba="provas"]');
    await expect(page.locator('#vista-provas h1')).toHaveText('Provas presenciais');
    await page.click('[data-sessao]');
    await expect(page.locator('.ap-qr')).toBeVisible();
    await expect(page.locator('#provas-link')).toContainText('provas.html?s=TESTE2');
    const linha = page.locator('tr', { hasText: 'Bia Lima' });
    await expect(linha).toContainText('10,0');
    await expect(page.locator('.ap-ranking .ap-passou')).toContainText('Bia Lima');
    await expect(page.locator('.ap-ranking .ap-passou [data-destaque="emocional"]')).toHaveText('Int. emocional 10,0');
    await expect(page.locator('.ap-ranking .ap-passou [data-destaque="recepcao"]')).toBeVisible();
    await linha.locator('[data-modelo="julgamento"]').click();
    await expect(page.locator('#provas-detalhe')).toContainText('4 de 4 pontos');
    await page.fill('#provas-nota-ajuste', '4');
    await page.click('#provas-salvar-nota');
    await page.click('#provas-detalhe-fechar');
    await expect(page.locator('.ap-ranking .ap-abaixo')).toContainText('Bia Lima');
    await context.close();
  });
});
