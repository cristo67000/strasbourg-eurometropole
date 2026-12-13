/* Défauts d'interface repérés par l'audit de décembre 2026 : chaque test porte
   le numéro du constat dans docs/audit-2026-12.md. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lancer, serveur, optionsMobile, pret, indexStation } from './outils.mjs';

let srv, nav;
before(async () => { srv = await serveur(8142); nav = await lancer(); });
after(async () => { await nav.close(); await srv.arreter(); });

async function ouvrir(options = {}) {
  const ctx = await nav.newContext({ ...optionsMobile(), ...options });
  const page = await ctx.newPage();
  await page.goto(srv.url); await pret(page);
  return { ctx, page };
}

test('B1 — aucun panneau vide au démarrage ; le bouton réseau laisse les chips en place', async () => {
  const { ctx, page } = await ouvrir();
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('fiche')).display), 'none');
  await page.locator('#btn-transports').click();
  assert.equal(await page.evaluate(() => Carte.instance().getLayoutProperty('cts-stations-points', 'visibility')), 'none');
  assert.ok(await page.locator('#chip-itineraire').isVisible(), 'les chips restent utilisables');
  await ctx.close();
});

test('B2 — changer de thème n\'ajoute pas d\'écouteurs ; un clic ouvre une seule fiche', async () => {
  const { ctx, page } = await ouvrir();
  const compter = () => page.evaluate(() => (Carte.instance()._delegatedListeners.click || []).length);
  const avant = await compter();
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => Carte.basculerTheme ? Carte.basculerTheme() : document.getElementById('btn-theme').click());
    await page.waitForTimeout(1200);
  }
  assert.equal(await compter(), avant);
  assert.equal(await page.evaluate(() => Carte.instance().getLayer('cts-stations-points') && Carte.instance().getLayer('musees-points') && Carte.instance().getLayer('poi-points') ? 'ok' : 'manque'), 'ok', 'les couches sont rejouées après le changement de thème');
  await ctx.close();
});

test('U11 — le thème suit le système tant que l\'utilisateur n\'a pas choisi', async () => {
  const { ctx, page } = await ouvrir({ colorScheme: 'dark' });
  const sombre = () => page.evaluate(() => document.body.classList.contains('sombre'));
  assert.equal(await sombre(), true);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => !document.body.classList.contains('sombre'), null, { timeout: 5000 });
  await page.reload(); await pret(page);
  assert.equal(await sombre(), false);
  // un choix explicite, lui, est conservé
  await page.evaluate(() => Carte.basculerTheme());
  await page.reload(); await pret(page);
  assert.equal(await sombre(), true);
  await ctx.close();
});

test('CSP — le mode en ligne peut joindre un Worker workers.dev', async () => {
  const { ctx, page } = await ouvrir();
  let appels = 0;
  await ctx.route('https://essai-audit.workers.dev/**', (route) => { appels++; route.fulfill({ status: 400, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"erreur":"refs manquant"}' }); });
  await page.evaluate(() => TempsReel.ouvrirPanneau());
  await page.locator('#fiche-corps input[type=url]').fill('https://essai-audit.workers.dev');
  await page.getByRole('button', { name: 'Enregistrer et tester' }).click();
  await page.waitForFunction(() => /joignable/.test(document.querySelector('#fiche-corps .note').textContent), null, { timeout: 8000 });
  assert.ok(appels >= 1, 'l\'appel atteint le Worker');
  assert.match(await page.locator('#fiche-corps .note').first().textContent(), /Configuré et joignable/);
  await ctx.close();
});
