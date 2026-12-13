/* Horaires d'ouverture (syntaxe OSM `opening_hours`). Les premiers cas sont
   les bugs déjà rencontrés (voir ARCHITECTURE.md § 5.1) ; les suivants fixent
   la règle « la dernière règle l'emporte ». */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contexte, plat, existe, source } from './charger.mjs';

const fichier = existe('horaires.js') ? 'horaires.js' : 'musees.js';
const ctx = contexte([fichier]);
const H = ctx.Horaires || ctx.Musees;
const le = (a, m, j, h = 12, mn = 0) => new Date(a, m - 1, j, h, mn);

test('plage simple : ouvert, puis prochain jour d\'ouverture', () => {
  const h = 'Tu-Sa 14:00-20:00';
  assert.deepEqual(plat(H.etatOuverture(h, le(2026, 12, 16, 15))), { etat: 'ouvert', texte: 'ferme à 20:00' });
  assert.deepEqual(plat(H.etatOuverture(h, le(2026, 12, 14, 15))), { etat: 'ferme', texte: 'ouvre mardi à 14:00' });
  assert.deepEqual(plat(H.resume(h)), ['Du mardi au samedi : de 14h à 20h']);
});

test('fin au-delà de 24 h : « 25h » devient 1h, et la plage de la veille compte', () => {
  assert.deepEqual(plat(H.resume('17:00-25:00')), ['Tous les jours : de 17h à 1h']);
  assert.equal(H.etatOuverture('Mo 17:00-25:00', le(2026, 12, 15, 0, 30)).etat, 'ouvert');
  assert.equal(H.etatOuverture('Mo 17:00-25:00', le(2026, 12, 15, 1, 30)).etat, 'ferme');
  assert.equal(H.etatOuverture('Mo 17:00-25:00', le(2026, 12, 14, 23)).texte, 'ferme à 01:00');
});

test('24/7', () => {
  assert.equal(H.etatOuverture('24/7', le(2026, 12, 13, 3)).etat, 'ouvert');
  assert.deepEqual(plat(H.resume('24/7')), ['Ouvert 24 h/24, 7 jours sur 7']);
});

test('exception à date absolue : ignorée si passée, prudence sinon', () => {
  assert.notEqual(H.resume('Mo-Fr 09:00-12:00; 2024 May 20 off'), null);
  const cetteAnnee = new Date().getFullYear();
  assert.equal(H.resume(`Mo-Fr 09:00-12:00; ${cetteAnnee + 1} May 20 off`), null);
});

test('virgule employée comme séparateur de règles', () => {
  assert.equal(H.resume('Su-Th 17:00-03:00, Fr,Sa 17:00-05:00').length, 2);
  assert.equal(H.resume('Jul-Aug Tu-Fr 13:00-18:00, Jul-Aug Sa 10:00-12:00,14:00-18:00').length, 2);
});

test('plages de mois', () => {
  const h = 'Jul-Aug Tu-Fr 13:00-18:00';
  assert.deepEqual(plat(H.intervalles(h, le(2026, 12, 16))), []);
  assert.equal(H.etatOuverture(h, le(2027, 7, 14, 14)).etat, 'ouvert');
});

test('jours fériés d\'Alsace-Moselle', () => {
  const h = 'Mo-Su 10:00-18:00; PH off';
  for (const d of [le(2026, 12, 25), le(2026, 12, 26), le(2027, 3, 26), le(2027, 7, 14)]) {
    assert.equal(H.etatOuverture(h, d).etat, 'ferme', d.toDateString());
  }
  assert.equal(H.etatOuverture(h, le(2026, 12, 23)).etat, 'ouvert');
});

test('syntaxe non reconnue : on renonce au lieu d\'affirmer', () => {
  for (const h of ['Mo-Fr 09:00-12:00; SH off', 'Mo-Fr 09:00-12:00 "sur rendez-vous"', 'week 1-26 Mo 10:00-12:00', 'Mo[1] 10:00-12:00', '11:30+']) {
    assert.equal(H.etatOuverture(h, le(2026, 12, 14)).etat, 'inconnu', h);
    assert.equal(H.resume(h), null, h);
  }
});

test('B3 — une règle ultérieure remplace la précédente pour le même jour', () => {
  const crechoir = 'Mo-Sa 09:30-00:00; Tu off; We 13:30-00:00; Su 09:30-24:00';
  assert.deepEqual(plat(H.etatOuverture(crechoir, le(2026, 12, 16, 10))), { etat: 'ferme', texte: 'ouvre à 13:30' });
  assert.equal(H.etatOuverture(crechoir, le(2026, 12, 17, 10)).etat, 'ouvert');
  const pharmacie = 'Mo-Fr 08:00-12:30,14:00-18:30; We 08:00-12:30,14:00-18:00; Sa 08:00-13:00';
  assert.equal(H.etatOuverture(pharmacie, le(2026, 12, 16, 18, 15)).etat, 'ferme');
  assert.equal(H.etatOuverture(pharmacie, le(2026, 12, 17, 18, 15)).etat, 'ouvert');
});

test('B3 — règles superposées sans recouvrement horaire : ambigu, donc « à vérifier »', () => {
  const h = 'Mo-Sa 12:00-14:30; Tu-Th 19:00-22:00';
  assert.equal(H.etatOuverture(h, le(2026, 12, 16, 13)).etat, 'inconnu');   // mercredi
  assert.equal(H.etatOuverture(h, le(2026, 12, 14, 13)).etat, 'ouvert');    // lundi : une seule règle
  assert.equal(H.resume(h).length, 2);                                      // le résumé reste fidèle
});

test('D9 — jours fériés du Bade-Wurtemberg pour les lieux de Kehl', () => {
  const h = 'Mo-Sa 09:00-18:00; PH off';
  assert.equal(H.etatOuverture(h, le(2027, 1, 6), 'DE').etat, 'ferme');   // Épiphanie
  assert.equal(H.etatOuverture(h, le(2027, 1, 6)).etat, 'ouvert');
  assert.equal(H.etatOuverture(h, le(2027, 7, 14), 'DE').etat, 'ouvert'); // 14 juillet
  assert.equal(H.etatOuverture(h, le(2027, 5, 27), 'DE').etat, 'ferme');  // Fête-Dieu
});

test('B6 — pas de « lookbehind », illisible par les Safari d\'avant 16.4', () => {
  assert.equal(source(fichier).includes('(?<'), false);
});

test('relecture — on n\'annonce pas une réouverture en sautant un jour indéterminé', () => {
  // lundi 15 h : fermé, et mardi est ambigu (midi ET soir ?) — on ne dit pas « ouvre dimanche »
  const paprika = 'Mo-Sa 12:00-14:30; Tu-Th 19:00-22:00; Fr-Sa 19:00-22:30; Su 11:00-14:00';
  assert.deepEqual(plat(H.etatOuverture(paprika, le(2026, 12, 14, 15))), { etat: 'ferme', texte: '' });
});

test('relecture — règles « mois + jour du mois » : on renonce, toute l\'année', () => {
  const cas = [
    'Mo-Fr 09:00-18:00; Jul 15-Aug 15 off',
    'Mo-Sa 10:00-19:00; Dec 25 off',
    'Mo-Sa 10:00-22:00; May 01,May 08,Jul 14,Aug 15,Nov 01,Dec 24-26,Dec 31-Jan 01 off',
    'Tu-Su 18:00-22:00; Dec 24,25,31 18:00-21:30 off',
    'Jun 1-Sep 1; 12:00-01:00',
    'Mo-Fr',
  ];
  for (const h of cas) {
    for (const d of [le(2027, 2, 3), le(2027, 8, 5), le(2026, 12, 25)]) {
      assert.equal(H.etatOuverture(h, d).etat, 'inconnu', h + ' le ' + d.toDateString());
    }
    assert.equal(H.resume(h), null, h);
  }
});
