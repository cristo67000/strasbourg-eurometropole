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

test('course au chargement — les couches sont posées même si un script arrive en retard', async () => {
  // Si un script arrive ou s'exécute en retard, la carte a le temps d'émettre
  // « styledata » avant que les modules suivants ne l'écoutent.
  const ctx = await nav.newContext(optionsMobile());
  await ctx.route('**/reseau.js', async (route) => { await new Promise((r) => setTimeout(r, 900)); route.continue(); });
  const page = await ctx.newPage();
  await page.goto(srv.url); await pret(page);
  await page.waitForFunction(() => {
    const c = Carte.instance();
    return ['cts-stations-points', 'cts-traces-lignes', 'musees-points', 'poi-points', 'commerces-dedies-points'].every((l) => c.getLayer(l));
  }, null, { timeout: 10000 });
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

test('relecture — un mot courant (« place ») fait aussi sortir les arrêts, pas seulement des rues', async () => {
  const { ctx, page } = await ouvrir();
  const types = await page.evaluate(async () => (await Carte.chercher('place', 9)).map((e) => e[3]));
  assert.ok(types.includes('arret'), 'types trouvés : ' + types.join(', '));
  await ctx.close();
});

test('relecture — sans l\'index des rues, la recherche trouve encore les arrêts', async () => {
  const ctx = await nav.newContext(optionsMobile());
  await ctx.route('**/data/rues.json', (route) => route.abort());
  const page = await ctx.newPage();
  await page.goto(srv.url); await pret(page);
  assert.ok((await page.evaluate(async () => (await Carte.chercher('homme de', 5)).length)) >= 1);
  await ctx.close();
});

test('relecture — le trajet affiché survit à un changement de thème', async () => {
  const { ctx, page } = await ouvrir();
  await page.evaluate(() => {
    const st = Reseau.stations(), a = st.find((s) => s[1] === 'Gare Centrale'), b = st.find((s) => s[1] === 'République');
    Transports.dessinerTrajet([{ type: 'Feature', properties: { couleur: '#ff0000', mode: 'transport' }, geometry: { type: 'LineString', coordinates: [[a[3], a[2]], [b[3], b[2]]] } }]);
    Carte.basculerTheme();
  });
  await page.waitForFunction(() => { const s = Carte.instance().getSource('trajet'); return s && s.serialize().data.features.length === 1; }, null, { timeout: 8000 });
  await ctx.close();
});

test('chargement — la page s\'affiche avant que MapLibre ne s\'exécute', async () => {
  // demarrage.js attend le premier affichage pour lancer les scripts : sans
  // lui, l'écran reste blanc le temps d'analyser MapLibre.
  const ctx = await nav.newContext(optionsMobile());
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    let valeur;
    Object.defineProperty(window, 'maplibregl', {
      configurable: true,
      get: () => valeur,
      set: (v) => { valeur = v; window.__maplibreA = performance.now(); },
    });
  });
  await page.goto(srv.url); await pret(page);
  const t = await page.evaluate(() => ({
    affichage: performance.getEntriesByName('first-contentful-paint')[0].startTime,
    maplibre: window.__maplibreA,
    ordre: [...document.querySelectorAll('body > script[src]')].map((s) => s.getAttribute('src')),
    precharges: [...document.querySelectorAll('link[rel="preload"][as="script"]')].map((l) => l.getAttribute('href')),
  }));
  assert.ok(t.affichage <= t.maplibre, `premier affichage à ${Math.round(t.affichage)} ms, MapLibre exécuté à ${Math.round(t.maplibre)} ms`);
  assert.deepEqual(t.ordre.slice(1), t.precharges, 'les scripts sont lancés dans l\'ordre des balises preload');
  assert.equal(t.precharges[t.precharges.length - 1], 'transports.js', 'transports.js, qui amorce l\'appli, est chargé en dernier');
  await ctx.close();
});
