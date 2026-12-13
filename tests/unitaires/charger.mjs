/* Charge les scripts de l'appli tels quels dans un contexte isolé (module
   `vm` de Node) : aucun build, aucune modification du code testé. `fetch` lit
   les fichiers de data/ sur le disque, ou les contenus fournis par le test. */
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function contexte(scripts, fichiers = {}) {
  const ctx = {
    console, performance, setTimeout, clearTimeout,
    fetch: async (url) => {
      const cle = String(url).split('?')[0];
      if (cle in fichiers) return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(fichiers[cle])) };
      const chemin = path.join(RACINE, cle);
      if (!fs.existsSync(chemin)) return { ok: false, status: 404, json: async () => { throw new Error('404'); } };
      return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(chemin, 'utf8')) };
    },
  };
  vm.createContext(ctx);
  for (const s of scripts) {
    vm.runInContext(fs.readFileSync(path.join(RACINE, s), 'utf8'), ctx, { filename: s });
  }
  return ctx;
}

/* Les tableaux créés dans le contexte isolé n'ont pas le même prototype que
   ceux du test : on les aplatit avant de comparer. */
export const plat = (x) => JSON.parse(JSON.stringify(x));

export const existe = (rel) => fs.existsSync(path.join(RACINE, rel));
export const source = (rel) => fs.readFileSync(path.join(RACINE, rel), 'utf8');

// ---- miroir de build/codec.py, pour fabriquer des jeux d'essai ----
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
export function encoderEntier(n) {
  let out = '';
  for (;;) {
    const groupe = n & 31;
    n >>= 5;
    out += ALPHABET[n ? groupe | 32 : groupe];
    if (!n) return out;
  }
}
export function encoderSuite(valeurs) {
  let precedent = 0, out = '';
  for (const v of [...valeurs].sort((a, b) => a - b)) { out += encoderEntier(v - precedent); precedent = v; }
  return out;
}

/* Petit réseau d'essai : une ligne de tram Alpha → Bravo → Charlie, une
   ligne de bus Echo → Delta, Charlie et Echo reliés à pied en 1 minute. */
export function reseauEssai() {
  const reseau = {
    lignes: [
      { nom: 'T1', desc: 'Alpha - Charlie', type: 0, couleur: '#C8102E', texte: '#FFFFFF', agence: 'CTS', parcours: [[0, [0, 1, 2]]] },
      { nom: 'B2', desc: 'Echo - Delta', type: 3, couleur: '#1A5FB4', texte: '#FFFFFF', agence: 'CTS', parcours: [[1, [4, 3]]] },
    ],
    destinations: ['Charlie', 'Delta'],
    stations: [
      ['c:A', 'Alpha', 48.58, 7.74, [0], 'CTS', ['1A']],
      ['c:B', 'Bravo', 48.585, 7.75, [0], 'CTS', ['2A']],
      ['c:C', 'Charlie', 48.59, 7.76, [0], 'CTS', ['3A']],
      ['c:D', 'Delta', 48.60, 7.77, [1], 'CTS', ['4A']],
      ['c:E', 'Echo', 48.5903, 7.7605, [1], 'CTS', ['5A']],
    ],
    validite: { CTS: { debut: '20270104', fin: '20270131', publie: '2027-01-02' } },
  };
  const courses = {
    services: [
      // 0 : du lundi au vendredi, plus le samedi 9 janvier, sauf le mercredi 13
      [31, '20270104', '20270131', encoderSuite([5]), encoderSuite([9])],
      // 1 : défini par dates seules (façon SNCF), du 4 au 10 janvier
      [0, '20270104', '20270110', encoderSuite([0, 1, 2, 3, 4, 5, 6]), ''],
    ],
    motifs: [
      { l: 0, d: 0, s: [0, 1, 2].map(encoderEntier).join(''), p: [encoderSuite([0, 5, 10])],
        c: [[0, encoderSuite([480, 500, 1530]), [0, 0, 0].map(encoderEntier).join('')]] },
      { l: 1, d: 1, s: [4, 3].map(encoderEntier).join(''), p: [encoderSuite([0, 7])],
        c: [[1, encoderSuite([495, 515]), [0, 0].map(encoderEntier).join('')]] },
    ],
    correspondances: [[2, 4, 1]],
    marche: { vitesse_m_min: 75, detour: 1.3 },
  };
  return { 'data/reseau.json': reseau, 'data/courses.json': courses };
}

/* Un mardi à l'heure donnée, dans la période couverte par les données de
   data/reseau.json, hors jours fériés à date fixe. Les tests s'appuient sur
   cette date et non sur « aujourd'hui » : ils ne cassent pas le jour où les
   horaires expirent (c'est le rôle de build/verifie.py de le signaler), ni
   selon le jour où on les lance. */
export function mardiCouvert(heure = 15, minute = 0) {
  const v = JSON.parse(fs.readFileSync(path.join(RACINE, 'data', 'reseau.json'), 'utf8')).validite;
  const debut = v.CTS.debut > v.SNCF.debut ? v.CTS.debut : v.SNCF.debut;
  const d = new Date(+debut.slice(0, 4), +debut.slice(4, 6) - 1, +debut.slice(6, 8) + 21, heure, minute);
  const feries = ['1-1', '5-1', '5-8', '7-14', '8-15', '11-1', '11-11', '12-25', '12-26'];
  while (d.getDay() !== 2 || feries.includes((d.getMonth() + 1) + '-' + d.getDate())) d.setDate(d.getDate() + 1);
  return d;
}
