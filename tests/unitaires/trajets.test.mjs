/* Itinéraires à pied et à vélo (trajets.js), trace GPS (traces.js) et export
   GPX (outils.js) : tout ce qui se vérifie sans navigateur. Aucun appel au
   réseau : `fetch` est remplacé par un faux serveur. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contexte, plat, source } from './charger.mjs';

const cathedrale = { lat: 48.581812345, lon: 7.750912345, nom: 'Cathédrale' };
const gare = { lat: 48.5846, lon: 7.735, nom: 'Gare Centrale' };

/* Contexte neuf, avec un faux réseau : `reponses` associe un morceau d'adresse
   à une réponse { status, json | text } ou à une erreur à lever. */
function monde(reponses = {}, enLigne = true) {
  const ctx = contexte(['outils.js', 'trajets.js', 'traces.js']);
  const appels = [];
  ctx.navigator = { onLine: enLigne };
  ctx.AbortController = AbortController;
  ctx.fetch = async (url, options = {}) => {
    appels.push({ url: String(url), options });
    const cle = Object.keys(reponses).find((k) => String(url).includes(k));
    const r = cle ? reponses[cle] : new Error('Failed to fetch');
    if (r instanceof Error) throw r;
    const status = r.status || 200;
    return { ok: status >= 200 && status < 300, status, json: async () => r.json, text: async () => r.text || '' };
  };
  return { ctx, appels, Trajets: ctx.Trajets, Traces: ctx.Traces, Outils: ctx.Outils };
}

// polyligne de précision 6 : cathédrale -> place Gutenberg -> gare
const FORME = (() => {
  const pts = [[48.5818, 7.7509], [48.5811, 7.7482], [48.5846, 7.735]];
  let lat = 0, lon = 0, out = '';
  const enc = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    return s + String.fromCharCode(v + 63);
  };
  for (const [la, lo] of pts) {
    const a = Math.round(la * 1e6), o = Math.round(lo * 1e6);
    out += enc(a - lat) + enc(o - lon); lat = a; lon = o;
  }
  return out;
})();

const VALHALLA_OK = { trip: { legs: [{ shape: FORME, summary: { length: 1.515, time: 1116.6 },
  maneuvers: [
    { instruction: 'Marchez vers l\'ouest sur Place de la Cathédrale.', length: 0.046, begin_shape_index: 0 },
    { instruction: 'Tournez à droite dans Rue des Hallebardes.', length: 0.09, begin_shape_index: 1 },
    { instruction: 'Vous êtes arrivé à votre destination.', length: 0, begin_shape_index: 2 },
  ] }] } };

const BROUTER_OK = { type: 'FeatureCollection', features: [{ type: 'Feature',
  properties: { 'track-length': '2184', 'total-time': '361' },
  geometry: { type: 'LineString', coordinates: [[7.7509, 48.5818, 142], [7.7482, 48.5811, 141.5], [7.735, 48.5846, 143]] } }] };

const code = (attendu) => (e) => { assert.equal(e.code, attendu, e.message); return true; };

// ---------- décodage ----------

test('polyligne — l\'exemple de référence du format se décode (précision 5)', () => {
  const { Trajets } = monde();
  assert.deepEqual(plat(Trajets.decoderPolyligne('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5)),
    [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]);
});

test('polyligne — précision 6 (Valhalla), longitude d\'abord comme dans MapLibre', () => {
  const { Trajets } = monde();
  assert.deepEqual(plat(Trajets.decoderPolyligne(FORME, 6)), [[7.7509, 48.5818], [7.7482, 48.5811], [7.735, 48.5846]]);
});

// ---------- ce qui part vers le serveur ----------

test('confidentialité — la requête ne contient que deux points arrondis au mètre et un profil', () => {
  const { Trajets } = monde();
  const corps = plat(Trajets.requeteValhalla('pied', cathedrale, gare));
  assert.deepEqual(Object.keys(corps).sort(), ['costing', 'directions_options', 'locations']);
  assert.deepEqual(corps.locations, [{ lat: 48.58181, lon: 7.75091 }, { lat: 48.5846, lon: 7.735 }]);
  assert.equal(corps.costing, 'pedestrian');
  assert.doesNotMatch(JSON.stringify(corps), /Cath|Gare/, 'aucun nom de lieu n\'est envoyé');
  assert.doesNotMatch(Trajets.adresseBrouter('pied', cathedrale, gare), /Cath|Gare|48\.581812/);
});

test('vélo — le profil privilégie pistes et bandes cyclables', () => {
  const { Trajets } = monde();
  const corps = plat(Trajets.requeteValhalla('velo', cathedrale, gare));
  assert.equal(corps.costing, 'bicycle');
  assert.ok(corps.costing_options.bicycle.use_roads < 0.5, 'use_roads sous la valeur par défaut (0,5)');
  assert.match(Trajets.adresseBrouter('velo', cathedrale, gare), /profile=trekking/);
  assert.match(Trajets.adresseBrouter('velo', cathedrale, gare), /lonlats=7\.75091,48\.58181\|7\.735,48\.5846/);
});

test('CSP — la page autorise exactement les serveurs que le code appelle', () => {
  const csp = /connect-src ([^;]+);/.exec(source('index.html'))[1].split(/\s+/);
  const serveurs = [...source('trajets.js').matchAll(/"(https:\/\/[^"/]+)\//g)].map((m) => m[1]);
  assert.deepEqual([...new Set(serveurs)].sort(), ['https://brouter.de', 'https://valhalla1.openstreetmap.de']);
  for (const s of serveurs) assert.ok(csp.includes(s), s + ' absent de connect-src');
  assert.deepEqual(csp.filter((x) => x.startsWith('https://')).sort(),
    ['https://*.workers.dev', 'https://brouter.de', 'https://valhalla1.openstreetmap.de'], 'aucun autre serveur autorisé');
});

// ---------- lecture des réponses ----------

test('Valhalla — distance, durée, tracé et feuille de route', () => {
  const { Trajets } = monde();
  const it = plat(Trajets.lireValhalla(VALHALLA_OK, 'pied'));
  assert.equal(it.distance, 1515);
  assert.equal(it.duree, 1117);
  assert.equal(it.geometrie.length, 3);
  assert.equal(it.moteur, 'Valhalla');
  assert.deepEqual(it.etapes.map((e) => [e.distance, e.lon, e.lat]), [[46, 7.7509, 48.5818], [90, 7.7482, 48.5811], [0, 7.735, 48.5846]]);
});

test('Valhalla — réponse sans tracé : erreur, pas d\'itinéraire vide', () => {
  const { Trajets } = monde();
  assert.throws(() => Trajets.lireValhalla({ trip: { legs: [] } }, 'pied'), code('service'));
  assert.throws(() => Trajets.lireValhalla({}, 'velo'), code('service'));
});

test('BRouter — altitude gardée, durée recalculée à une allure de ville', () => {
  const { Trajets } = monde();
  const it = plat(Trajets.lireBrouter(BROUTER_OK, 'velo'));
  assert.equal(it.distance, 2184);
  assert.equal(it.duree, Math.round(2184 / (15 / 3.6)), '15 km/h, et non les 22 km/h annoncés par le serveur');
  assert.deepEqual(it.geometrie[0], [7.7509, 48.5818, 142]);
  assert.equal(it.etapes.length, 0);
});

// ---------- calcul : réseau, secours, erreurs ----------

test('calcul — Valhalla répond : un seul appel, en POST, sans cookie, origine annoncée', async () => {
  const { Trajets, appels } = monde({ 'valhalla1.openstreetmap.de': { json: VALHALLA_OK } });
  const it = await Trajets.calculer('pied', cathedrale, gare);
  assert.equal(appels.length, 1);
  assert.equal(appels[0].options.method, 'POST');
  assert.equal(appels[0].options.credentials, 'omit');
  // exigé par les conditions d'usage de FOSSGIS : l'origine est annoncée (le nom du site, sans le chemin)
  assert.equal(appels[0].options.referrerPolicy, 'origin');
  // demandé par le serveur public : le nom de l'appli, identique pour tous
  assert.deepEqual(plat(appels[0].options.headers), { 'Content-Type': 'application/json', 'X-Client-Id': 'cristo67000.github.io/strasbourg-eurometropole' });
  assert.doesNotMatch(appels[0].url, /48\./, 'aucune coordonnée dans l\'adresse');
  assert.equal(it.moteur, 'Valhalla');
  assert.deepEqual(plat([it.depart.nom, it.arrivee.nom]), ['Cathédrale', 'Gare Centrale']);
});

test('calcul — Valhalla en panne : BRouter prend le relais', async () => {
  const { Trajets, appels } = monde({ 'valhalla1.openstreetmap.de': { status: 503, json: {} }, 'brouter.de': { json: BROUTER_OK } });
  const it = await Trajets.calculer('velo', cathedrale, gare);
  assert.equal(appels.length, 2);
  assert.equal(it.moteur, 'BRouter');
  assert.equal(it.mode, 'velo');
});

test('calcul — Valhalla injoignable (erreur réseau) : BRouter prend le relais', async () => {
  const { Trajets } = monde({ 'brouter.de': { json: BROUTER_OK } });
  assert.equal((await Trajets.calculer('velo', cathedrale, gare)).moteur, 'BRouter');
});

test('calcul — « aucun chemin » est une réponse : pas de second serveur, message clair', async () => {
  const { Trajets, appels } = monde({ 'valhalla1.openstreetmap.de': { status: 400, json: { error_code: 442, error: 'No path could be found for input' } } });
  await assert.rejects(Trajets.calculer('pied', cathedrale, gare), (e) => {
    assert.equal(e.code, 'aucun');
    assert.match(e.message, /Aucun itinéraire trouvé/);
    return true;
  });
  assert.equal(appels.length, 1);
});

test('calcul — les deux serveurs en panne : message, pas d\'exception brute', async () => {
  const { Trajets, appels } = monde({ 'valhalla1.openstreetmap.de': { status: 500, json: {} }, 'brouter.de': { status: 500, text: 'erreur' } });
  await assert.rejects(Trajets.calculer('pied', cathedrale, gare), (e) => {
    assert.equal(e.code, 'service');
    assert.match(e.message, /ne répondent pas/);
    return true;
  });
  assert.equal(appels.length, 2);
});

test('hors ligne — aucun appel, message qui dit ce qui reste disponible', async () => {
  const { Trajets, appels } = monde({}, false);
  await assert.rejects(Trajets.calculer('velo', cathedrale, gare), (e) => {
    assert.equal(e.code, 'hors-ligne');
    assert.match(e.message, /Pas de connexion/);
    assert.match(e.message, /transports en commun restent disponibles/);
    return true;
  });
  assert.equal(appels.length, 0);
});

test('hors ligne — connexion perdue pendant le calcul : le dire, sans accuser les serveurs', async () => {
  const m = monde({});
  m.ctx.fetch = async () => { m.ctx.navigator.onLine = false; throw new TypeError('Failed to fetch'); };
  await assert.rejects(m.Trajets.calculer('pied', cathedrale, gare), code('hors-ligne'));
});

test('calcul — départ ou arrivée invalide : refusé sans appel', async () => {
  const { Trajets, appels } = monde({ 'valhalla1.openstreetmap.de': { json: VALHALLA_OK } });
  await assert.rejects(Trajets.calculer('pied', null, gare));
  await assert.rejects(Trajets.calculer('pied', { lat: NaN, lon: 7.7 }, gare));
  await assert.rejects(Trajets.calculer('trottinette', cathedrale, gare));
  assert.equal(appels.length, 0);
});

// ---------- GPX ----------

test('GPX — fichier 1.1 bien formé, noms échappés, un point par position', async () => {
  const { Trajets } = monde({ 'valhalla1.openstreetmap.de': { json: VALHALLA_OK } });
  const it = await Trajets.calculer('velo', { ...cathedrale, nom: 'Chez <Yvonne> & "Cie"' }, gare);
  const f = Trajets.fichierGpx(it);
  assert.equal(f.nom, 'itineraire-chez-yvonne-cie-gare-centrale.gpx');
  assert.match(f.contenu, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<gpx version="1\.1" [^>]*xmlns="http:\/\/www\.topografix\.com\/GPX\/1\/1">/);
  assert.match(f.contenu, /<name>À vélo : Chez &lt;Yvonne&gt; &amp; &quot;Cie&quot; → Gare Centrale<\/name>/);
  assert.match(f.contenu, /<type>cycling<\/type>/);
  assert.equal((f.contenu.match(/<trkpt /g) || []).length, 3);
  assert.match(f.contenu, /<trkpt lat="48\.581800" lon="7\.750900"><\/trkpt>/);
  assert.doesNotMatch(f.contenu.replace(/&(amp|lt|gt|quot|apos);/g, ''), /&/, 'aucune esperluette nue');
  assert.match(f.contenu, /<\/trkseg>\n {2}<\/trk>\n<\/gpx>\n$/);
});

test('GPX — trace GPS : altitude et heure de chaque point, caractères interdits retirés', () => {
  const { Traces } = monde();
  const t0 = Date.UTC(2026, 11, 14, 14, 2, 0);
  const trace = { nom: 'Trace\u0007 du 14/12/2026 à 15 h 02', debut: t0, distance: 12,
    points: [[7.7509, 48.5818, 142, t0], [7.75105, 48.58185, null, t0 + 9000]] };
  const f = Traces.fichierGpx(trace);
  assert.equal(f.nom, 'trace-du-14-12-2026-a-15-h-02.gpx');
  assert.match(f.contenu, /<name>Trace du 14\/12\/2026 à 15 h 02<\/name>/);
  assert.match(f.contenu, /<trkpt lat="48\.581800" lon="7\.750900"><ele>142<\/ele><time>2026-12-14T14:02:00\.000Z<\/time><\/trkpt>/);
  assert.match(f.contenu, /<trkpt lat="48\.581850" lon="7\.751050"><time>2026-12-14T14:02:09\.000Z<\/time><\/trkpt>/);
});

// ---------- trace GPS : quels relevés garder ----------

test('trace — premier relevé gardé, relevé imprécis écarté', () => {
  const { Traces } = monde();
  assert.equal(Traces.pas(null, { lat: 48.58, lon: 7.75, precision: 8, t: 0 }), 0);
  assert.equal(Traces.pas(null, { lat: 48.58, lon: 7.75, precision: 80, t: 0 }), -1);
  assert.equal(Traces.pas(null, { lat: NaN, lon: 7.75, precision: 8, t: 0 }), -1);
});

test('trace — à l\'arrêt, le tremblement du GPS n\'allonge pas la distance', () => {
  const { Traces } = monde();
  const dernier = [7.75, 48.58, null, 0];
  // 2 m plus loin : sous le pas minimal
  assert.equal(Traces.pas(dernier, { lat: 48.580018, lon: 7.75, precision: 5, t: 5000 }), -1);
  // 10 m plus loin mais précision de 30 m : encore dans le flou
  assert.equal(Traces.pas(dernier, { lat: 48.58009, lon: 7.75, precision: 30, t: 5000 }), -1);
});

test('trace — un vrai déplacement est gardé, avec sa distance ; un saut du GPS est écarté', () => {
  const { Traces } = monde();
  const dernier = [7.75, 48.58, null, 0];
  const d = Traces.pas(dernier, { lat: 48.5802, lon: 7.75, precision: 6, t: 15000 });
  assert.ok(Math.abs(d - 22.2) < 0.5, `≈ 22 m, obtenu ${d}`);
  // 1,1 km en 5 secondes
  assert.equal(Traces.pas(dernier, { lat: 48.59, lon: 7.75, precision: 6, t: 5000 }), -1);
});

// ---------- textes ----------

test('distances et durées lisibles', () => {
  const { Outils } = monde();
  assert.deepEqual([850, 999.6, 3240, 12600].map(Outils.distanceTexte), ['850 m', '1,0 km', '3,2 km', '13 km']);
  assert.deepEqual([20, 700, 3600, 3900].map(Outils.dureeTexte), ['moins d\'une minute', '12 min', '1 h', '1 h 05']);
  assert.equal(Outils.nomFichier('  Éé / ?? '), 'ee');
  assert.equal(Outils.nomFichier('***'), 'trace');
  assert.ok(Math.abs(Outils.distanceM(48.58, 7.75, 48.59, 7.75) - 1112) < 2);
});
