/* Import d'un fichier « Mes POI » : un fichier JSON vient de n'importe où. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contexte, plat } from './charger.mjs';

const { Poi } = contexte(['poi.js']);
const bon = { nom: 'Chez Yvonne', categorie: 'restaurant', note: 4, commentaire: 'tarte flambée', lat: 48.5816, lon: 7.7501, cree: 1 };

test('B5 — entrée valide reprise champ par champ, bornée', () => {
  const b = Poi.trierImport([{ ...bon, id: 99, intrus: '<script>' , nom: '  ' + 'x'.repeat(200) }], []);
  assert.equal(b.ajouts.length, 1);
  assert.deepEqual(Object.keys(plat(b.ajouts[0])).sort(), ['categorie', 'commentaire', 'cree', 'lat', 'lon', 'nom', 'note']);
  assert.equal(b.ajouts[0].nom.length, 60);
});

test('B5 — entrées invalides écartées et comptées', () => {
  const mauvaises = [
    null, 'texte', { nom: 'sans coordonnées' }, { ...bon, nom: '   ' }, { ...bon, lat: NaN },
    { ...bon, lon: Infinity }, { ...bon, lat: '48.58' }, { ...bon, lat: 43.3, lon: 5.4 },   // Marseille
  ];
  const b = Poi.trierImport(mauvaises, []);
  assert.equal(b.ajouts.length, 0);
  assert.equal(b.invalides, mauvaises.length);
});

test('B5 — note et catégorie hors bornes ramenées à une valeur sûre', () => {
  const b = Poi.trierImport([{ ...bon, note: -3 }, { ...bon, nom: 'b', note: 1e9 }, { ...bon, nom: 'c', note: 3.6, categorie: '__proto__' }], []);
  assert.deepEqual(plat(b.ajouts.map((p) => [p.note, p.categorie])), [[null, 'restaurant'], [null, 'restaurant'], [4, 'autre']]);
});

test('B5 — doublons ignorés, dans le fichier et avec l\'existant', () => {
  const b = Poi.trierImport([bon, { ...bon }, { ...bon, nom: 'CHEZ YVONNE' }, { ...bon, nom: 'Autre' }], [{ ...bon, id: 1 }]);
  assert.equal(b.ajouts.length, 1);
  assert.equal(b.doublons, 3);
});

test('B5 — plafond de 2 000 lieux par import', () => {
  const beaucoup = Array.from({ length: 2100 }, (_, i) => ({ ...bon, nom: 'lieu ' + i }));
  const b = Poi.trierImport(beaucoup, []);
  assert.equal(b.ajouts.length, 2000);
  assert.equal(b.enTrop, 100);
});
