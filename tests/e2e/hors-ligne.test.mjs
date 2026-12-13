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
import { ARGS, copierSite, serveur, pret, mardiCouvert, CAPTURES } from './outils.mjs';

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
  await cdp.send('Network.enable');
  fs.mkdirSync(CAPTURES, { recursive: true });
});

after(async () => {
  await ctx.close();
  await srv.arreter();
  fs.rmSync(site, { recursive: true, force: true });
  fs.rmSync(profil, { recursive: true, force: true });
});

const arreterServiceWorker = () => cdp.send('ServiceWorker.stopAllWorkers');
/* Mode avion complet : serveur coupé, service worker arrêté, et navigateur
   déclaré hors ligne. Ce dernier point compte : `navigator.onLine` devient
   faux, et le code qui s'en sert s'exécute — un défaut de démarrage ne se
   voyait que là. (`context.setOffline` de Playwright coupe le réseau mais
   laisse `navigator.onLine` à vrai dans un contexte persistant : on passe
   par l'émulation réseau du protocole.) */
async function modeAvion(actif) {
  if (actif) { await srv.arreter(); await arreterServiceWorker(); }
  await cdp.send('Network.emulateNetworkConditions', { offline: actif, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  if (!actif) await srv.demarrer();
}
const nomsDesCaches = () => page.evaluate(() => caches.keys());
const buildServi = () => page.evaluate(async () => (await (await fetch('data/precache.json')).json()).build);

/* Simule une publication : le numéro de build change dans sw.js et dans
   precache.json de la copie servie (ce que fait build/manifeste.py). */
function publierNouveauBuild(nom) {
  const sw = path.join(site, 'sw.js');
  const texte = fs.readFileSync(sw, 'utf8');
  assert.match(texte, /const BUILD = '[^']+';/, 'sw.js porte le numéro de build');
  fs.writeFileSync(sw, texte.replace(/const BUILD = '[^']+';/, `const BUILD = '${nom}';`));
  const pc = path.join(site, 'data', 'precache.json');
  const liste = JSON.parse(fs.readFileSync(pc, 'utf8')); liste.build = nom;
  fs.writeFileSync(pc, JSON.stringify(liste));
}

/* Attend le bandeau « Nouvelle version disponible », touche « Recharger ». */
async function accepterNouvelleVersion() {
  const bouton = page.locator('#avis').getByRole('button', { name: 'Recharger' });
  await bouton.waitFor({ timeout: 120000 });
  await Promise.all([page.waitForEvent('load'), bouton.click()]);
  await pret(page);
}

async function verifierAppli({ avecFondDeCarte }) {
  await page.waitForFunction(() => window.Reseau && Reseau.pret(), null, { timeout: 20000 });
  const r = await page.evaluate(async (ms) => {
    const st = Reseau.stations();
    const gare = st.find((s) => s[1] === 'Gare Centrale'), rep = st.find((s) => s[1] === 'République');
    const jour = new Date(ms);   // un mardi dans la période couverte par les données
    const iti = Itineraires.calculer({ lat: gare[2], lon: gare[3], nom: 'a' }, { lat: rep[2], lon: rep[3], nom: 'b' }, jour);
    return {
      recherche: (await Carte.chercher('homme de', 5)).length,
      passages: Reseau.prochainsPassages(st.indexOf(gare), jour, 180).length,
      solutions: iti.solutions ? iti.solutions.length : 0,
    };
  }, mardiCouvert(9).getTime());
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
  await modeAvion(true);
  try {
    await page.reload({ timeout: 20000 });
    assert.equal(await page.evaluate(() => navigator.onLine), false, 'le navigateur se sait hors ligne');
    await verifierAppli({ avecFondDeCarte: false });
    await page.waitForFunction(() => /Hors ligne — fond de carte non installé/.test(document.getElementById('etat-connexion').textContent));
  } finally {
    await modeAvion(false);
  }
  const noms = await nomsDesCaches();
  assert.equal(noms.filter((n) => n.startsWith('strasbourg-app')).length, 1, 'un seul cache d\'application : ' + noms);
});

test('carte installée, mode avion, service worker arrêté : le fond de carte s\'affiche', async () => {
  await page.reload(); await pret(page);
  await page.evaluate(() => Pwa.ouvrirPanneau());
  await page.getByRole('button', { name: 'Installer la carte hors ligne' }).click();
  await page.waitForFunction(() => /Carte installée/.test(document.getElementById('fiche-corps').textContent), null, { timeout: 120000 });
  await modeAvion(true);
  try {
    await page.reload({ timeout: 20000 });
    await verifierAppli({ avecFondDeCarte: true });
    assert.equal(await page.locator('#etat-connexion').innerText(), 'Hors ligne');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(CAPTURES, 'hors-ligne-sw-arrete.png') });
  } finally {
    await modeAvion(false);
  }
});

test('S3 — « Mettre à jour la carte » télécharge bien la nouvelle carte', async () => {
  const tuiles = path.join(site, 'data', 'tiles.pmtiles');
  fs.appendFileSync(tuiles, Buffer.from('NOUVELLE-VERSION'));
  const chemin = path.join(site, 'data', 'version.json');
  const v = JSON.parse(fs.readFileSync(chemin, 'utf8'));
  v.tuiles.donnees_osm = '2099-01-01';
  fs.writeFileSync(chemin, JSON.stringify(v, null, 2));
  // un build = un cache : la nouvelle date n'est vue qu'après la mise à jour
  // de l'appli elle-même
  publierNouveauBuild('essai-nouvelle-carte');
  await page.reload(); await pret(page);
  await accepterNouvelleVersion();
  await page.evaluate(() => Pwa.ouvrirPanneau());
  await page.getByRole('button', { name: 'Mettre à jour la carte' }).click();
  await page.waitForFunction(() => /Carte installée : /.test(document.getElementById('fiche-corps').textContent), null, { timeout: 120000 });
  // la page a encore l'index de l'ancienne carte en mémoire : on propose de recharger
  assert.equal(await page.getByRole('button', { name: "Recharger l'appli" }).count(), 1);
  const enCache = await page.evaluate(async () => {
    const c = await caches.open('strasbourg-tuiles-v1');
    return (await (await c.match('data/tiles.pmtiles')).blob()).size;
  });
  assert.equal(enCache, fs.statSync(tuiles).size, 'la carte en cache est celle du serveur');
});

test('S2 — une nouvelle version s\'annonce ; d\'ici là l\'ancienne est servie d\'un bloc ; puis elle la remplace', async () => {
  const avant = await buildServi();
  publierNouveauBuild('essai-nouvelle-version');
  await page.reload(); await pret(page);
  // tant que l'utilisateur n'a pas rechargé, tout vient de l'ancien build :
  // jamais un fichier neuf à côté d'un fichier ancien
  assert.equal(await buildServi(), avant);
  await accepterNouvelleVersion();
  assert.equal(await buildServi(), 'essai-nouvelle-version');
  await page.waitForFunction(async () => (await caches.keys()).filter((n) => n.startsWith('strasbourg-app')).length === 1, null, { timeout: 20000 });
  assert.deepEqual((await nomsDesCaches()).filter((n) => n.startsWith('strasbourg-app')), ['strasbourg-app-essai-nouvelle-version']);
});
