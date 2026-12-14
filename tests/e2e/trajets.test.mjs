/* Itinéraires à pied et à vélo, export GPX, trace GPS : parcours complets dans
   le navigateur, sur téléphone simulé. Les serveurs de routage sont remplacés
   par de faux serveurs (aucun appel réel) ; la position vient de l'émulation
   du navigateur. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lancer, serveur, optionsMobile, pret, axeSource, CAPTURES } from './outils.mjs';

let srv, nav;
before(async () => { srv = await serveur(8145); nav = await lancer(); fs.mkdirSync(CAPTURES, { recursive: true }); });
after(async () => { await nav.close(); await srv.arreter(); });

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Client-Id', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

// polyligne (précision 6) : cathédrale -> rue des Hallebardes -> gare
const FORME = (() => {
  const pts = [[48.5818, 7.7509], [48.5811, 7.7482], [48.5832, 7.7421], [48.5846, 7.735]];
  let lat = 0, lon = 0, out = '';
  const enc = (v) => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, lo] of pts) { const a = Math.round(la * 1e6), o = Math.round(lo * 1e6); out += enc(a - lat) + enc(o - lon); lat = a; lon = o; }
  return out;
})();
const reponseValhalla = (verbe) => JSON.stringify({ trip: { legs: [{ shape: FORME, summary: { length: 2.31, time: 612 }, maneuvers: [
  { instruction: verbe + ' vers l\'ouest sur Place de la Cathédrale.', length: 0.2, begin_shape_index: 0 },
  { instruction: 'Tournez à droite sur la piste cyclable.', length: 2.11, begin_shape_index: 1 },
  { instruction: 'Vous êtes arrivé à votre destination.', length: 0, begin_shape_index: 3 }] }] } });
const reponseBrouter = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { 'track-length': '2184', 'total-time': '361' },
  geometry: { type: 'LineString', coordinates: [[7.7509, 48.5818, 142], [7.7421, 48.5832, 141], [7.735, 48.5846, 143]] } }] });

/* Ouvre l'appli avec de faux serveurs de routage. `valhalla` et `brouter` :
   fonction (route, appels) ou rien pour la réponse normale. */
async function ouvrir({ valhalla, brouter, contexte = {} } = {}) {
  const ctx = await nav.newContext({ ...optionsMobile(), acceptDownloads: true, ...contexte });
  const appels = { valhalla: [], brouter: [] };
  await ctx.route('https://valhalla1.openstreetmap.de/**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    appels.valhalla.push(JSON.parse(req.postData() || '{}'));
    if (valhalla) return valhalla(route);
    const velo = appels.valhalla[appels.valhalla.length - 1].costing === 'bicycle';
    return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: reponseValhalla(velo ? 'Pédalez' : 'Marchez') });
  });
  await ctx.route('https://brouter.de/**', (route) => {
    appels.brouter.push(route.request().url());
    if (brouter) return brouter(route);
    return route.fulfill({ status: 200, contentType: 'application/vnd.geo+json', headers: CORS, body: reponseBrouter });
  });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on('pageerror', (e) => erreurs.push(e.message));
  await page.goto(srv.url); await pret(page);
  return { ctx, page, appels, erreurs };
}

const definir = (page, depart = 'Gare Centrale', arrivee = 'République') => page.evaluate(([d, a]) => {
  const st = Reseau.stations(), x = st.find((s) => s[1] === d), y = st.find((s) => s[1] === a);
  Itineraires.definirDepart({ lat: x[2], lon: x[3], nom: x[1] }); Itineraires.definirArrivee({ lat: y[2], lon: y[3], nom: y[1] });
}, [depart, arrivee]);
const mode = (page, nom) => page.getByRole('button', { name: nom, exact: true }).click();
const calculer = (page) => page.getByRole('button', { name: 'Calculer l\'itinéraire' }).click();
const traceSurCarte = (page, source) => page.evaluate((s) => {
  const src = Carte.instance().getSource(s);
  return src ? src.serialize().data.features.map((f) => f.geometry.type + ':' + (f.geometry.type === 'LineString' ? f.geometry.coordinates.length : 1)) : null;
}, source);

test('à vélo — choix du mode, calcul sur demande, tracé, distance et durée, feuille de route', async () => {
  const { ctx, page, appels, erreurs } = await ouvrir();
  await definir(page);
  await page.locator('#chip-itineraire').click();
  await page.waitForSelector('details.solution');                    // mode par défaut : transports, inchangé
  assert.equal(await page.getByRole('button', { name: 'Transports', exact: true }).getAttribute('aria-pressed'), 'true');

  await mode(page, 'À vélo');
  assert.equal(await page.getByRole('button', { name: 'À vélo', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#fiche-sous-titre').textContent(), 'À pied et à vélo : calcul en ligne');
  assert.equal(await page.getByLabel('Date de départ').count(), 0, 'date et heure ne concernent que les transports');
  assert.match(await page.locator('.form-itineraire .note').textContent(), /le départ et l'arrivée sont envoyés à un serveur/);
  await page.waitForTimeout(400);
  assert.equal(appels.valhalla.length, 0, 'rien n\'est envoyé tant qu\'on n\'a pas appuyé sur « Calculer »');

  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  assert.equal(await page.locator('.resume-trajet').textContent(), 'À vélo · 2,3 km · environ 10 min');
  assert.equal(appels.valhalla.length, 1);
  assert.equal(appels.valhalla[0].costing, 'bicycle');
  assert.ok(appels.valhalla[0].costing_options.bicycle.use_roads < 0.5);
  assert.deepEqual(Object.keys(appels.valhalla[0]).sort(), ['costing', 'costing_options', 'directions_options', 'locations']);
  assert.deepEqual(await traceSurCarte(page, 'trajet-doux'), ['LineString:4', 'Point:1', 'Point:1']);
  assert.equal(await page.locator('ol.etapes-trajet li').count(), 3);
  assert.match(await page.locator('.resultat-trajet').innerText(), /Valhalla.*en privilégiant pistes et bandes cyclables/s);
  await page.screenshot({ path: path.join(CAPTURES, 'trajet-velo-360.png') });

  // le tracé reste sur la carte panneau fermé, et le résultat revient à la réouverture
  await page.locator('#fiche-fermer').click();
  assert.deepEqual(await traceSurCarte(page, 'trajet-doux'), ['LineString:4', 'Point:1', 'Point:1']);
  await page.locator('#chip-itineraire').click();
  await page.waitForSelector('.resume-trajet');
  assert.equal(appels.valhalla.length, 1, 'rouvrir le panneau ne relance aucun calcul');

  // changer de mode efface le tracé du mode précédent ; à pied : autre profil
  await mode(page, 'À pied');
  assert.deepEqual(await traceSurCarte(page, 'trajet-doux'), []);
  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  assert.match(await page.locator('.resume-trajet').textContent(), /^À pied · 2,3 km/);
  assert.equal(appels.valhalla[1].costing, 'pedestrian');
  assert.equal(appels.valhalla[1].costing_options, undefined);

  await page.getByRole('button', { name: 'Effacer le tracé' }).click();
  assert.deepEqual(await traceSurCarte(page, 'trajet-doux'), []);
  assert.equal(await page.locator('.resume-trajet').count(), 0);
  assert.equal(appels.brouter.length, 0);
  assert.deepEqual(erreurs, []);
  await ctx.close();
});

test('le mode choisi est repris à la prochaine ouverture ; le tracé survit au changement de thème', async () => {
  const { ctx, page } = await ouvrir();
  await definir(page);
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À vélo');
  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  await page.evaluate(() => Carte.basculerTheme());
  await page.waitForFunction(() => { const s = Carte.instance().getSource('trajet-doux'); return s && s.serialize().data.features.length === 3; }, null, { timeout: 8000 });
  // au-dessus des lignes de tram, sinon le tracé disparaît dessous
  await page.waitForFunction(() => {
    const ordre = Carte.instance().getLayersOrder();
    return ordre.indexOf('trajet-doux-trait') > ordre.indexOf('cts-traces-lignes') && ordre.indexOf('cts-traces-lignes') >= 0;
  }, null, { timeout: 8000 });
  await page.reload(); await pret(page);
  await page.locator('#chip-itineraire').click();
  assert.equal(await page.getByRole('button', { name: 'À vélo', exact: true }).getAttribute('aria-pressed'), 'true');
  await ctx.close();
});

test('export GPX — le fichier téléchargé contient le tracé calculé', async () => {
  const { ctx, page } = await ouvrir();
  await definir(page);
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À vélo');
  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  const [telechargement] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exporter en GPX' }).click()]);
  assert.equal(telechargement.suggestedFilename(), 'itineraire-gare-centrale-republique.gpx');
  const gpx = fs.readFileSync(await telechargement.path(), 'utf8');
  assert.match(gpx, /<gpx version="1\.1"/);
  assert.match(gpx, /<name>À vélo : Gare Centrale → République<\/name>/);
  assert.match(gpx, /<type>cycling<\/type>/);
  assert.equal((gpx.match(/<trkpt /g) || []).length, 4);
  assert.match(gpx, /<trkpt lat="48\.581800" lon="7\.750900">/);
  await ctx.close();
});

test('secours — Valhalla en panne : BRouter répond, et l\'appli le dit', async () => {
  const { ctx, page, appels } = await ouvrir({ valhalla: (route) => route.fulfill({ status: 503, headers: CORS, body: 'indisponible' }) });
  await definir(page);
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À vélo');
  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  assert.equal(appels.brouter.length, 1);
  assert.match(appels.brouter[0], /profile=trekking/);
  assert.equal(await page.locator('.resume-trajet').textContent(), 'À vélo · 2,2 km · environ 9 min');
  assert.match(await page.locator('.resultat-trajet').innerText(), /BRouter \(serveur de secours\)/);
  assert.equal(await page.locator('ol.etapes-trajet').count(), 0, 'pas de feuille de route avec le serveur de secours');
  await ctx.close();
});

test('pannes — aucun chemin, serveurs muets : un message, le panneau reste utilisable', async () => {
  let cas = 'aucun';
  const { ctx, page, appels, erreurs } = await ouvrir({
    valhalla: (route) => cas === 'aucun'
      ? route.fulfill({ status: 400, contentType: 'application/json', headers: CORS, body: '{"error_code":442,"error":"No path could be found for input"}' })
      : route.abort(),
    brouter: (route) => route.abort(),
  });
  await definir(page);
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À pied');
  await calculer(page);
  await page.waitForFunction(() => /Aucun itinéraire trouvé/.test(document.querySelector('.resultats-itineraire').textContent));
  assert.equal(appels.brouter.length, 0);
  cas = 'panne';
  await calculer(page);
  await page.waitForFunction(() => /ne répondent pas pour l'instant/.test(document.querySelector('.resultats-itineraire').textContent));
  assert.equal(await page.getByRole('button', { name: 'Calculer l\'itinéraire' }).isEnabled(), true, 'on peut réessayer');
  assert.deepEqual(await traceSurCarte(page, 'trajet-doux'), []);
  assert.deepEqual(erreurs, []);
  await ctx.close();
});

test('sans réseau — message clair sans aucun appel ; les transports restent calculés sur l\'appareil', async () => {
  const { ctx, page, appels, erreurs } = await ouvrir();
  await definir(page);
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À vélo');
  // navigateur réellement déclaré hors ligne (navigator.onLine à faux)
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.waitForFunction(() => navigator.onLine === false);
  await calculer(page);
  await page.waitForFunction(() => /Pas de connexion/.test(document.querySelector('.resultats-itineraire').textContent));
  assert.equal(appels.valhalla.length + appels.brouter.length, 0);
  assert.equal(await page.locator('.resultats-itineraire .alerte').count(), 1);
  await mode(page, 'Transports');
  await page.waitForSelector('details.solution');
  assert.deepEqual(erreurs, []);
  await ctx.close();
});

test('point sur la carte — le viseur fixe le départ, l\'annulation ne change rien', async () => {
  const { ctx, page, appels } = await ouvrir();
  await page.evaluate(() => { const s = Reseau.stations().find((x) => x[1] === 'République'); Itineraires.definirArrivee({ lat: s[2], lon: s[3], nom: s[1] }); });
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À pied');
  await page.getByRole('button', { name: 'Choisir le point de départ sur la carte' }).click();
  assert.equal(await page.locator('#fiche').isHidden(), true, 'le panneau laisse voir la carte');
  assert.equal(await page.locator('#viseur').isVisible(), true);
  assert.match(await page.locator('#choix-point-texte').textContent(), /point de départ sous le viseur/);
  await page.evaluate(() => Carte.instance().jumpTo({ center: [7.7682, 48.5846], zoom: 16 }));
  await page.getByRole('button', { name: 'Choisir ce point' }).click();
  await page.waitForSelector('.form-itineraire');
  assert.equal(await page.locator('#viseur').isHidden(), true);
  assert.equal(await page.getByLabel('Départ', { exact: true }).inputValue(), 'Point sur la carte');
  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  assert.deepEqual(appels.valhalla[0].locations[0], { lat: 48.5846, lon: 7.7682 });

  // annuler : le départ déjà choisi est conservé
  await page.getByRole('button', { name: 'Choisir la destination sur la carte' }).click();
  await page.getByRole('button', { name: 'Annuler' }).click();
  await page.waitForSelector('.form-itineraire');
  assert.equal(await page.getByLabel('Arrivée', { exact: true }).inputValue(), 'République');
  assert.equal(await page.locator('#choix-point').isHidden(), true);
  await ctx.close();
});

test('ma position — refus de la géolocalisation : message, et un point sur la carte reste possible', async () => {
  const { ctx, page, erreurs } = await ouvrir();      // aucune autorisation accordée : refus immédiat
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À vélo');
  await page.getByRole('button', { name: 'Partir de ma position' }).click();
  await page.waitForFunction(() => /Position indisponible/.test(document.querySelector('.resultats-itineraire').textContent));
  assert.match(await page.locator('.resultats-itineraire').textContent(), /l'accès à la position a été refusé pour ce site/);
  assert.equal(await page.getByRole('button', { name: 'Choisir le point de départ sur la carte' }).isEnabled(), true);
  assert.deepEqual(erreurs, []);
  await ctx.close();
});

test('ma position — accordée : elle sert de départ, envoyée seulement au calcul', async () => {
  const { ctx, page, appels } = await ouvrir({ contexte: { permissions: ['geolocation'], geolocation: { latitude: 48.5734, longitude: 7.7521, accuracy: 8 } } });
  await page.evaluate(() => { const s = Reseau.stations().find((x) => x[1] === 'République'); Itineraires.definirArrivee({ lat: s[2], lon: s[3], nom: s[1] }); });
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À vélo');
  await page.waitForFunction(() => document.querySelector('.champ-lieu input').value === 'Ma position');
  await page.waitForTimeout(300);
  assert.equal(appels.valhalla.length, 0, 'la position n\'est pas envoyée à l\'ouverture du panneau');
  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  assert.deepEqual(appels.valhalla[0].locations[0], { lat: 48.5734, lon: 7.7521 });
  await ctx.close();
});

test('itinéraire gardé — retrouvé après rechargement, rouvert sans réseau, supprimable', async () => {
  const { ctx, page, appels } = await ouvrir();
  await definir(page);
  await page.locator('#chip-itineraire').click();
  await mode(page, 'À vélo');
  await calculer(page);
  await page.waitForSelector('.resume-trajet');
  await page.getByRole('button', { name: 'Garder cet itinéraire' }).click();
  await page.waitForSelector('.ligne-garde');
  assert.equal(await page.getByRole('button', { name: 'Gardé sur l\'appareil' }).isDisabled(), true);

  await page.reload(); await pret(page);
  await page.locator('#chip-itineraire').click();
  await page.waitForSelector('.ligne-garde');
  assert.equal(await page.locator('.resume-trajet').count(), 0);
  await page.locator('.ligne-garde .carte-ligne').click();
  await page.waitForSelector('.resume-trajet');
  assert.equal(await page.locator('.resume-trajet').textContent(), 'À vélo · 2,3 km · environ 10 min');
  assert.deepEqual(await traceSurCarte(page, 'trajet-doux'), ['LineString:4', 'Point:1', 'Point:1']);
  assert.equal(appels.valhalla.length, 1, 'rouvrir un itinéraire gardé n\'appelle aucun serveur');
  assert.equal(await page.getByRole('button', { name: 'Exporter en GPX' }).count(), 1);

  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /^Supprimer l'itinéraire/ }).click();
  await page.waitForFunction(() => !document.querySelector('.ligne-garde'));
  await ctx.close();
});

test('trace GPS — démarrer, se déplacer, arrêter, exporter ; retrouvée après rechargement', async () => {
  const depart = { latitude: 48.5734, longitude: 7.7521, accuracy: 6 };
  const { ctx, page, erreurs } = await ouvrir({ contexte: { permissions: ['geolocation'], geolocation: depart } });
  await page.getByRole('button', { name: 'Trace GPS : enregistrer mon trajet' }).click();
  await page.getByRole('button', { name: 'Démarrer l\'enregistrement' }).click();
  await page.waitForFunction(() => Traces.etat() && Traces.etat().points.length === 1);
  assert.equal(await page.locator('#btn-trace').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#chip-trace').isVisible(), true);

  // trois déplacements d'une vingtaine de mètres, puis un relevé trop flou
  for (let i = 1; i <= 3; i++) {
    await page.waitForTimeout(800);          // plus vite, ce serait un « saut du GPS », écarté
    await ctx.setGeolocation({ latitude: 48.5734 + i * 0.0002, longitude: 7.7521, accuracy: 6 });
    await page.waitForFunction((n) => Traces.etat().points.length === n, i + 1);
  }
  await ctx.setGeolocation({ latitude: 48.58, longitude: 7.7521, accuracy: 120 });
  await page.waitForFunction(() => Traces.etat().signal === 'flou');
  assert.equal(await page.evaluate(() => Traces.etat().points.length), 4, 'le relevé imprécis n\'est pas tracé');
  assert.match(await page.locator('.trace-direct').textContent(), /^67 m · .* · 4 points$/);
  assert.match(await page.locator('#chip-trace').textContent(), /Trace · 67 m/);
  assert.deepEqual(await traceSurCarte(page, 'traces-gps'), ['LineString:4', 'Point:1']);
  await page.screenshot({ path: path.join(CAPTURES, 'trace-en-cours-360.png') });

  await page.getByRole('button', { name: 'Arrêter et enregistrer' }).click();
  await page.waitForSelector('.bloc-trace');
  assert.equal(await page.locator('#btn-trace').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#chip-trace').isHidden(), true);
  assert.match(await page.locator('#fiche-corps .alerte').textContent(), /Trace enregistrée : 67 m/);
  assert.match(await page.locator('.bloc-trace .titre-trace').textContent(), /^Trace du \d\d\/\d\d\/\d{4} à \d\d h \d\d$/);

  const [telechargement] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exporter en GPX' }).click()]);
  assert.match(telechargement.suggestedFilename(), /^trace-du-\d\d-\d\d-\d{4}-a-\d\d-h-\d\d\.gpx$/);
  const gpx = fs.readFileSync(await telechargement.path(), 'utf8');
  assert.equal((gpx.match(/<trkpt /g) || []).length, 4);
  assert.equal((gpx.match(/<time>\d{4}-\d\d-\d\dT[\d:.]+Z<\/time><\/trkpt>/g) || []).length, 4, 'chaque point porte son heure');
  assert.match(gpx, /<trkpt lat="48\.573400" lon="7\.752100">/);

  await page.reload(); await pret(page);
  await page.evaluate(() => Traces.ouvrirPanneau());
  await page.waitForSelector('.bloc-trace');
  assert.equal(await page.locator('.bloc-trace').count(), 1);
  await page.getByRole('button', { name: 'Afficher sur la carte' }).click();
  assert.deepEqual(await traceSurCarte(page, 'traces-gps'), ['LineString:4']);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
  await page.waitForFunction(() => /Aucune trace/.test(document.getElementById('fiche-corps').textContent));
  assert.deepEqual(await traceSurCarte(page, 'traces-gps'), []);
  assert.deepEqual(erreurs, []);
  await ctx.close();
});

test('trace GPS — refus de la géolocalisation : message, rien d\'enregistré, bouton relâché', async () => {
  const { ctx, page, erreurs } = await ouvrir();
  await page.getByRole('button', { name: 'Trace GPS : enregistrer mon trajet' }).click();
  await page.getByRole('button', { name: 'Démarrer l\'enregistrement' }).click();
  await page.waitForFunction(() => /refusé pour ce site/.test(document.getElementById('fiche-corps').textContent));
  assert.equal(await page.evaluate(() => Traces.enCours()), false);
  assert.equal(await page.locator('#btn-trace').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#chip-trace').isHidden(), true);
  assert.equal(await page.getByRole('button', { name: 'Démarrer l\'enregistrement' }).count(), 1, 'on peut recommencer');
  await page.waitForFunction(() => /Aucune trace/.test(document.getElementById('fiche-corps').textContent));
  assert.deepEqual(erreurs, []);
  await ctx.close();
});

test('trace GPS — page fermée par le système en plein enregistrement : la trace est retrouvée', async () => {
  const { ctx, page } = await ouvrir({ contexte: { permissions: ['geolocation'], geolocation: { latitude: 48.5734, longitude: 7.7521, accuracy: 6 } } });
  await page.evaluate(() => Traces.demarrer());
  await page.waitForFunction(() => Traces.etat() && Traces.etat().points.length === 1);
  await page.waitForTimeout(1200);
  await ctx.setGeolocation({ latitude: 48.5738, longitude: 7.7521, accuracy: 6 });
  await page.waitForFunction(() => Traces.etat().points.length === 2);
  await page.waitForTimeout(300);                        // la mise à l'abri du deuxième point est écrite
  await page.reload(); await pret(page);                 // la page disparaît sans « Arrêter »
  assert.equal(await page.evaluate(() => Traces.enCours()), false);
  await page.evaluate(() => Traces.ouvrirPanneau());
  await page.waitForSelector('.bloc-trace');
  assert.match(await page.locator('.bloc-trace .titre-trace').textContent(), /\(interrompue\)$/);
  assert.match(await page.locator('.bloc-trace .note').first().textContent(), /2 points/);
  await ctx.close();
});

test('« À propos » — ce que demandent les conditions d\'usage du serveur de routage', async () => {
  const { ctx, page } = await ouvrir();
  await page.evaluate(() => Apropos.ouvrirApropos());
  await page.waitForSelector('.apropos');
  const liens = await page.evaluate(() => [...document.querySelectorAll('#fiche-corps a')].map((a) => a.getAttribute('href')));
  assert.ok(liens.includes('mailto:cristo67apps@gmail.com'), 'adresse de contact de l\'exploitant');
  assert.ok(liens.includes('https://www.openstreetmap.org/fixthemap'), 'lien pour signaler une erreur de carte');
  assert.ok(liens.includes('https://www.openstreetmap.org/copyright'), 'crédit OpenStreetMap');
  const texte = await page.locator('#fiche-corps').innerText();
  assert.match(texte, /Valhalla de l'association FOSSGIS/);
  assert.match(texte, /Une seule exception, et seulement à votre demande/);
  await ctx.close();
});

test('ergonomie et accessibilité — nouveaux écrans : cibles de 44 px, axe sans défaut, clair et sombre', async () => {
  const ECRANS = {
    'itinéraire à vélo': async (page) => { await definir(page); await page.locator('#chip-itineraire').click(); await mode(page, 'À vélo'); await calculer(page); await page.waitForSelector('.resume-trajet'); await page.getByRole('button', { name: 'Garder cet itinéraire' }).click(); await page.waitForSelector('.ligne-garde'); await page.locator('details.repli summary').click(); },
    'choix sur la carte': async (page) => { await page.getByRole('button', { name: 'Choisir la destination sur la carte' }).click(); await page.waitForSelector('#choix-point:not([hidden])'); },
    'trace GPS, à l\'arrêt': async (page) => { await page.getByRole('button', { name: 'Annuler' }).click(); await page.evaluate(() => Traces.ouvrirPanneau('Trace enregistrée : 67 m.')); await page.waitForSelector('.liste-traces h3'); },
    'trace GPS, en cours': async (page) => { await page.getByRole('button', { name: 'Démarrer l\'enregistrement' }).click(); await page.waitForFunction(() => Traces.etat() && Traces.etat().points.length === 1); },
    'trace GPS, gardée': async (page) => { await page.waitForTimeout(1200); await page.context().setGeolocation({ latitude: 48.5738, longitude: 7.7521, accuracy: 6 }); await page.waitForFunction(() => Traces.etat().points.length === 2); await page.getByRole('button', { name: 'Arrêter et enregistrer' }).click(); await page.waitForSelector('.bloc-trace'); },
  };
  for (const theme of ['clair', 'sombre']) {
    const { ctx, page } = await ouvrir({ contexte: { ...optionsMobile(360, 800, theme), acceptDownloads: true, bypassCSP: true, permissions: ['geolocation'], geolocation: { latitude: 48.5734, longitude: 7.7521, accuracy: 6 } } });
    await page.addScriptTag({ content: axeSource() });
    const defauts = [];
    for (const [nom, aller] of Object.entries(ECRANS)) {
      await aller(page);
      await page.waitForTimeout(150);
      const petites = await page.evaluate(() => {
        const sel = '#barre button, #fiche button, #fiche input, #fiche summary, #choix-point button, .maplibregl-ctrl-group button';
        return [...document.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect(); return { quoi: (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 30), l: Math.round(r.width), h: Math.round(r.height) }; })
          .filter((c) => c.l > 0 && (c.h < 44 || c.l < 44)).map((c) => `cible ${c.quoi} ${c.l}×${c.h}`);
      });
      const violations = await page.evaluate(async () => {
        const r = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] });
        return r.violations.map((v) => v.id + ' [' + v.impact + '] ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' — ' + ((n.any[0] && n.any[0].message) || '').slice(0, 110)).join(' ; '));
      });
      const debordement = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 ? 'la page déborde en largeur' : null);
      [...petites, ...violations, ...(debordement ? [debordement] : [])].forEach((v) => defauts.push(`${theme} / ${nom} : ${v}`));
      await page.screenshot({ path: path.join(CAPTURES, `trajets-${theme}-${nom.replace(/[^a-zé]+/gi, '-')}.png`) });
    }
    assert.deepEqual(defauts, []);
    await ctx.close();
  }
});
