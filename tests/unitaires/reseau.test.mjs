/* Calendriers GTFS, départs, prochains passages et décodage. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { contexte, plat, reseauEssai, encoderSuite, encoderEntier, RACINE } from './charger.mjs';

const ctx = contexte(['reseau.js'], reseauEssai());
const R = ctx.Reseau;
await R.charger();
const le = (j, h = 12, mn = 0) => new Date(2027, 0, j, h, mn);   // janvier 2027

test('service par jours de semaine, avec exceptions ajoutée et retirée', () => {
  assert.equal(R.serviceActif(0, le(4)), true, 'lundi dans la plage');
  assert.equal(R.serviceActif(0, le(10)), false, 'dimanche');
  assert.equal(R.serviceActif(0, le(9)), true, 'samedi ajouté par exception');
  assert.equal(R.serviceActif(0, le(13)), false, 'mercredi retiré par exception');
  assert.equal(R.serviceActif(0, new Date(2027, 1, 1)), false, 'après la fin de validité');
  assert.equal(R.serviceActif(0, new Date(2027, 0, 1)), false, 'avant le début');
});

test('service défini par dates seules (façon SNCF)', () => {
  assert.equal(R.serviceActif(1, le(4)), true);
  assert.equal(R.serviceActif(1, le(10)), true);
  assert.equal(R.serviceActif(1, le(11)), false);
});

test('départs d\'une station, terminus exclu', () => {
  assert.deepEqual(plat(R.departsStation(0, le(4)).map((d) => d.minute)), [480, 500, 1530]);
  assert.deepEqual(plat(R.departsStation(1, le(4)).map((d) => d.minute)), [485, 505, 1535]);
  assert.deepEqual(plat(R.departsStation(2, le(4))), [], 'Charlie est le terminus');
});

test('prochains passages : la course de 25:30 de la veille passe à 01:30', () => {
  const mardi1h = R.prochainsPassages(0, le(5, 1, 0), 180);
  assert.equal(mardi1h.length, 1);
  assert.deepEqual(plat(mardi1h[0].passages[0]), { dans: 30, heure: 90 });
  // lundi 4 à 1 h : la veille (dimanche) ne circule pas, premier départ à 08:00
  assert.equal(R.prochainsPassages(0, le(4, 1, 0), 180).length, 0);
  assert.equal(R.prochainsPassages(0, le(4, 1, 0), Infinity)[0].passages[0].heure, 480);
});

test('premiers passages du prochain jour desservi', () => {
  const suite = R.premiersPassages(0, le(9, 23, 0));   // samedi soir : dimanche vide, lundi desservi
  assert.equal(suite.jour.getDate(), 11);
  assert.equal(suite.liste[0].passages[0].heure, 480);
  assert.equal(R.premiersPassages(0, new Date(2027, 1, 5)), null, 'après expiration : rien');
});

test('formaterHeure ramène les heures au-delà de 24 h', () => {
  assert.equal(R.formaterHeure(1530), '01:30');
  assert.equal(R.formaterHeure(485), '08:05');
});

test('codec : ce que Python encode, le JavaScript le décode', async () => {
  const valeurs = [0, 3, 31, 32, 480, 1530, 70000];
  const py = execFileSync('python', ['-c',
    'import sys, json; sys.path.insert(0, sys.argv[1]); import codec; v = json.loads(sys.argv[2]);' +
    'print(json.dumps([codec.encoder_suite(v), "".join(codec.encoder_entier(x) for x in v)]))',
    path.join(RACINE, 'build'), JSON.stringify(valeurs)], { encoding: 'utf8' });
  const [suite, entiers] = JSON.parse(py);
  assert.equal(suite, encoderSuite(valeurs));
  assert.equal(entiers, valeurs.map(encoderEntier).join(''));
  // le décodeur de reseau.js est privé : on lui fait lire, dans un réseau
  // rechargé, des horaires encodés par Python
  const fichiers = reseauEssai();
  const horaires = [300, 485, 1530, 1700];
  const encodes = JSON.parse(execFileSync('python', ['-c',
    'import sys, json; sys.path.insert(0, sys.argv[1]); import codec; v = json.loads(sys.argv[2]);' +
    'print(json.dumps([codec.encoder_suite(v), "".join(codec.encoder_entier(0) for _ in v)]))',
    path.join(RACINE, 'build'), JSON.stringify(horaires)], { encoding: 'utf8' }));
  fichiers['data/courses.json'].motifs[0].c[0] = [0, encodes[0], encodes[1]];
  const autre = contexte(['reseau.js'], fichiers).Reseau;
  await autre.charger();
  assert.deepEqual(plat(autre.motifs()[0].courses[0].bases), horaires);
  assert.deepEqual(plat(autre.motifs()[0].stations), [0, 1, 2]);
});

test('D4 — état de validité des horaires : avant, ok, bientôt, périmé', () => {
  const etat = (d) => { const e = R.etatValidite('CTS', d); return [e.etat, e.jours]; };
  assert.deepEqual(etat(new Date(2027, 0, 1, 10)), ['avant', 30]);
  assert.deepEqual(etat(le(10)), ['ok', 21]);
  assert.deepEqual(etat(le(17, 23, 59)), ['bientot', 14]);
  assert.deepEqual(etat(le(31, 8)), ['bientot', 0]);
  assert.deepEqual(etat(new Date(2027, 1, 1, 0, 5)), ['perime', -1]);
  assert.equal(R.etatValidite('SNCF', le(10)), null, 'réseau sans période connue');
  assert.deepEqual(plat(R.validites(le(10)).map((v) => v.agence)), ['CTS']);
});

test('blocage — tout canvas relu par getImageData est déclaré « willReadFrequently »', async () => {
  // Sans cette option, la relecture des pixels attend la carte graphique,
  // occupée à dessiner la carte : 500 ms de fil principal bloqué au chargement.
  const fs = await import('node:fs');
  for (const f of fs.readdirSync(RACINE).filter((n) => n.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(RACINE, f), 'utf8');
    const nus = (code.match(/getContext\(\s*["']2d["']\s*\)/g) || []).length;
    assert.equal(nus, 0, `${f} : getContext("2d") sans { willReadFrequently: true }`);
  }
});
