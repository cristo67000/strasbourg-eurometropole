/* Calcul d'itinéraires (algorithme CSA) : un cas d'école, puis des invariants
   vérifiés sur les vraies données de data/. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contexte, reseauEssai, plat } from './charger.mjs';

test('tram, correspondance à pied, bus — puis la variante suivante', async () => {
  const ctx = contexte(['reseau.js', 'itineraires.js'], reseauEssai());
  await ctx.Reseau.charger();
  const st = ctx.Reseau.stations();
  const alpha = { lat: st[0][2], lon: st[0][3], nom: 'Alpha' }, delta = { lat: st[3][2], lon: st[3][3], nom: 'Delta' };
  const res = ctx.Itineraires.calculer(alpha, delta, new Date(2027, 0, 4, 7, 55));
  assert.equal(res.solutions.length, 2);
  const [a, b] = res.solutions;
  assert.equal(a.depart, 480); assert.equal(a.arrivee, 502); assert.equal(a.correspondances, 1);
  assert.deepEqual(plat(a.etapes.map((e) => e.type)), ['acces', 'vehicule', 'marche', 'vehicule']);
  assert.equal(b.depart, 500); assert.equal(b.arrivee, 522);
});

test('aucun arrêt à portée : message, pas d\'exception', async () => {
  const ctx = contexte(['reseau.js', 'itineraires.js'], reseauEssai());
  await ctx.Reseau.charger();
  const res = ctx.Itineraires.calculer({ lat: 48.40, lon: 7.50, nom: 'x' }, { lat: 48.60, lon: 7.77, nom: 'y' }, new Date(2027, 0, 4, 8));
  assert.match(res.erreur, /Aucun arrêt/);
});

test('invariants sur les données réelles', async () => {
  const ctx = contexte(['reseau.js', 'itineraires.js']);
  const { Reseau, Itineraires } = ctx;
  await Reseau.charger();
  const st = Reseau.stations();
  // un mardi desservi : on avance depuis aujourd'hui jusqu'à trouver des
  // départs à la station la mieux desservie du réseau
  const pole = st.reduce((m, s, i) => (s[4].length > st[m][4].length ? i : m), 0);
  let jour = new Date(); jour.setHours(8, 30, 0, 0);
  for (let i = 0; i < 400 && (jour.getDay() !== 2 || !Reseau.departsStation(pole, jour).length); i++) jour.setDate(jour.getDate() + 1);
  assert.ok(Reseau.departsStation(pole, jour).length > 0, 'aucun mardi desservi dans l\'année qui vient : données périmées');
  let trouves = 0;
  for (let i = 0; i < 40; i++) {
    const a = st[(i * 37) % st.length], b = st[(i * 91 + 13) % st.length];
    const res = Itineraires.calculer({ lat: a[2], lon: a[3], nom: a[1] }, { lat: b[2], lon: b[3], nom: b[1] }, jour);
    for (const sol of res.solutions || []) {
      trouves++;
      assert.ok(sol.arrivee >= sol.depart && sol.duree >= 0, `${a[1]} → ${b[1]} : durée négative`);
      assert.ok(sol.depart >= 8 * 60 + 30, `${a[1]} → ${b[1]} : départ avant l'heure demandée`);
      let heure = sol.depart, ou = null;
      for (const e of sol.etapes) {
        if (e.type === 'acces') { heure += e.minutes; ou = e.vers; }
        else if (e.type === 'vehicule') {
          assert.equal(e.de, ou, 'on monte là où l\'on se trouve');
          assert.ok(e.depart >= heure, `${a[1]} → ${b[1]} : véhicule parti avant l'arrivée du voyageur`);
          assert.ok(e.arrivee >= e.depart);
          heure = e.arrivee; ou = e.vers;
        } else if (e.type === 'marche') { assert.equal(e.de, ou); heure += e.minutes; ou = e.vers; }
        else if (e.type === 'sortie') { assert.equal(e.de, ou); heure += e.minutes; }
      }
      assert.ok(heure <= sol.arrivee, 'l\'arrivée annoncée couvre toutes les étapes');
    }
  }
  assert.ok(trouves > 20, `trop peu de trajets trouvés (${trouves}) : données ou moteur en défaut`);
});
