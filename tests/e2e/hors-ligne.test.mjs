/* Hors-ligne réaliste : appli chargée une fois en ligne, serveur COUPÉ,
   service worker ARRÊTÉ (ce que fait le navigateur après quelques dizaines
   de secondes d'inactivité), puis rechargement. Travaille sur une copie du
   site pour pouvoir simuler une nouvelle version et une nouvelle carte. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { ARGS, copierSite, serveur, pret, CAPTURES } from './outils.mjs';

let site, srv, ctx, page, cdp, profil;

before(async () => {
  site = copierSite();
  srv = await serveur(8141, site);
  profil = fs.mkdtempSync(path.join(os.tmpdir(), 'strasbourg-profil-'));
  ctx = await chromium.launchPersistentContext(profil, { args: ARGS, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [erreur page]', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('  [console]', m.text().slice(0, 200)); });
  cdp = await ctx.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  fs.mkdirSync(CAPTURES, { recursive: true });
});

after(async () => {
  await ctx.close();
  await srv.arreter();
  fs.rmSync(site, { recursive: true, force: true });
  fs.rmSync(profil, { recursive: true, force: true });
});

const arreterServiceWorker = () => cdp.send('ServiceWorker.stopAllWorkers');
const nomsDesCaches = () => page.evaluate(() => caches.keys());

async function verifierAppli({ avecFondDeCarte }) {
  await page.waitForFunction(() => window.Reseau && Reseau.pret(), null, { timeout: 20000 });
  const r = await page.evaluate(async () => {
    const st = Reseau.stations();
    const gare = st.find((s) => s[1] === 'Gare Centrale'), rep = st.find((s) => s[1] === 'République');
    // un jour de semaine desservi, dans la période couverte par les données
    const jour = new Date(); jour.setHours(9, 0, 0, 0);
    for (let i = 0; i < 400 && (jour.getDay() !== 2 || !Reseau.departsStation(st.indexOf(gare), jour).length); i++) jour.setDate(jour.getDate() + 1);
    const iti = Itineraires.calculer({ lat: gare[2], lon: gare[3], nom: 'a' }, { lat: rep[2], lon: rep[3], nom: 'b' }, jour);
    return {
      recherche: (await Carte.chercher('homme de', 5)).length,
      passages: Reseau.prochainsPassages(st.indexOf(gare), jour, 180).length,
      solutions: iti.solutions ? iti.solutions.length : 0,
    };
  });
  assert.ok(r.recherche >= 1, 'la recherche trouve « Homme de Fer »');
  assert.ok(r.passages >= 1, 'la fiche arrêt a des passages');
  assert.ok(r.solutions >= 1, 'un itinéraire est calculé');
  // les couches propres à l'appli (arrêts, tracés, musées) sont rejouées
  await page.waitForFunction(() => {
    const c = Carte.instance();
    return c.getLayer('cts-stations-points') && c.getLayer('cts-traces-lignes') && c.getLayer('musees-points') &&
      c.queryRenderedFeatures({ layers: ['cts-stations-points'] }).length > 0;
  }, null, { timeout: 20000 });
  if (avecFondDeCarte) {
    await page.waitForFunction(() => Carte.instance().loaded() &&
      Carte.instance().querySourceFeatures('protomaps', { sourceLayer: 'roads' }).length > 20, null, { timeout: 30000 });
  }
}

test('S1 — première visite, puis mode avion et service worker arrêté : l\'appli se rouvre', async () => {
  await page.goto(srv.url);
  await pret(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 120000 });
  await srv.arreter();
  await arreterServiceWorker();
  await page.reload({ timeout: 20000 });
  await verifierAppli({ avecFondDeCarte: false });
  const noms = await nomsDesCaches();
  assert.equal(noms.filter((n) => n.startsWith('strasbourg-app')).length, 1, 'un seul cache d\'application : ' + noms);
});

test('carte installée, mode avion, service worker arrêté : le fond de carte s\'affiche', async () => {
  await srv.demarrer();
  await page.reload(); await pret(page);
  await page.evaluate(() => Pwa.ouvrirPanneau());
  await page.getByRole('button', { name: 'Installer la carte hors ligne' }).click();
  await page.waitForFunction(() => /Carte installée/.test(document.getElementById('fiche-corps').textContent), null, { timeout: 120000 });
  await srv.arreter();
  await arreterServiceWorker();
  await page.reload({ timeout: 20000 });
  await verifierAppli({ avecFondDeCarte: true });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(CAPTURES, 'hors-ligne-sw-arrete.png') });
});

test('S3 — « Mettre à jour la carte » télécharge bien la nouvelle carte', async () => {
  const tuiles = path.join(site, 'data', 'tiles.pmtiles');
  fs.appendFileSync(tuiles, Buffer.from('NOUVELLE-VERSION'));
  const chemin = path.join(site, 'data', 'version.json');
  const v = JSON.parse(fs.readFileSync(chemin, 'utf8'));
  v.tuiles.donnees_osm = '2099-01-01';
  fs.writeFileSync(chemin, JSON.stringify(v, null, 2));
  await srv.demarrer();
  await page.reload(); await pret(page);
  await page.evaluate(() => Pwa.ouvrirPanneau());
  await page.getByRole('button', { name: 'Mettre à jour la carte' }).click();
  await page.waitForFunction(() => /Carte installée : /.test(document.getElementById('fiche-corps').textContent), null, { timeout: 120000 });
  const enCache = await page.evaluate(async () => {
    const c = await caches.open('strasbourg-tuiles-v1');
    return (await (await c.match('data/tiles.pmtiles')).blob()).size;
  });
  assert.equal(enCache, fs.statSync(tuiles).size, 'la carte en cache est celle du serveur');
});

test('S2 — une nouvelle version est annoncée, puis remplace l\'ancienne sans cache orphelin', async () => {
  // simule un nouveau build : le numéro change dans sw.js et dans precache.json
  const sw = path.join(site, 'sw.js');
  const texte = fs.readFileSync(sw, 'utf8');
  assert.match(texte, /const BUILD = '[^']+';/, 'sw.js porte le numéro de build');
  fs.writeFileSync(sw, texte.replace(/const BUILD = '[^']+';/, "const BUILD = 'essai-nouvelle-version';"));
  const pc = path.join(site, 'data', 'precache.json');
  const liste = JSON.parse(fs.readFileSync(pc, 'utf8')); liste.build = 'essai-nouvelle-version';
  fs.writeFileSync(pc, JSON.stringify(liste));
  await page.reload(); await pret(page);
  const bouton = page.getByRole('button', { name: /Recharger/ });
  await bouton.waitFor({ timeout: 120000 });
  await Promise.all([page.waitForEvent('load'), bouton.click()]);
  await pret(page);
  await page.waitForFunction(async () => (await caches.keys()).filter((n) => n.startsWith('strasbourg-app')).length === 1, null, { timeout: 20000 });
  assert.deepEqual((await nomsDesCaches()).filter((n) => n.startsWith('strasbourg-app')), ['strasbourg-app-essai-nouvelle-version']);
});
