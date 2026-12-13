/* Outils communs aux tests navigateur : serveur local, copie du site, Chromium. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CAPTURES = path.join(RACINE, 'tests', 'captures');
// MapLibre a besoin de WebGL : rendu logiciel en mode headless
export const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
export const ECRANS = [[360, 800], [390, 844]];
export const THEMES = ['clair', 'sombre'];

const SERVIS = ['index.html', 'style.css', 'manifest.webmanifest', 'sw.js', 'assets', 'data', 'icons', 'img', 'lib'];

/* Copie les fichiers servis dans un dossier temporaire : les tests qui
   simulent une nouvelle version modifient la copie, jamais le dépôt. */
export function copierSite() {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'strasbourg-site-'));
  for (const nom of fs.readdirSync(RACINE)) {
    if (SERVIS.includes(nom) || (nom.endsWith('.js') && fs.statSync(path.join(RACINE, nom)).isFile())) {
      fs.cpSync(path.join(RACINE, nom), path.join(dest, nom), { recursive: true });
    }
  }
  return dest;
}

export async function serveur(port, racine = RACINE) {
  let proc = null;
  const url = `http://localhost:${port}/`;
  const demarrer = async () => {
    proc = spawn('python', [path.join(RACINE, 'build', 'serveur.py'), String(port), racine], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(url + 'manifest.webmanifest'); if (r.ok) return; } catch (e) { /* pas encore prêt */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('serveur injoignable sur le port ' + port);
  };
  const arreter = () => new Promise((r) => { if (!proc) return r(); proc.once('exit', () => r()); proc.kill(); proc = null; });
  await demarrer();
  return { url, demarrer, arreter };
}

export const lancer = () => chromium.launch({ args: ARGS });

export function optionsMobile(largeur = 360, hauteur = 800, theme = 'clair') {
  return { viewport: { width: largeur, height: hauteur }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    colorScheme: theme === 'sombre' ? 'dark' : 'light', locale: 'fr-FR', timezoneId: 'Europe/Paris', serviceWorkers: 'block' };
}

export const pret = (page) => page.waitForFunction(
  () => window.Carte && Carte.instance().loaded() && window.Reseau && Reseau.pret(), null, { timeout: 60000 });

export const indexStation = (page, nom, agence = 'CTS') => page.evaluate(
  ([n, a]) => Reseau.stations().findIndex((s) => s[1] === n && s[5] === a), [nom, agence]);

export const axeSource = () => fs.readFileSync(path.join(RACINE, 'tests', 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

/* Un mardi à 15 h dans la période couverte par les données, hors jours fériés
   à date fixe : date figée des tests, pour qu'ils ne dépendent ni du jour où
   on les lance ni de la fin de validité des horaires. */
export function mardiCouvert(heure = 15) {
  const v = JSON.parse(fs.readFileSync(path.join(RACINE, 'data', 'reseau.json'), 'utf8')).validite;
  const debut = v.CTS.debut > v.SNCF.debut ? v.CTS.debut : v.SNCF.debut;
  const d = new Date(+debut.slice(0, 4), +debut.slice(4, 6) - 1, +debut.slice(6, 8) + 21, heure, 0);
  const feries = ['1-1', '5-1', '5-8', '7-14', '8-15', '11-1', '11-11', '12-25', '12-26'];
  while (d.getDay() !== 2 || feries.includes((d.getMonth() + 1) + '-' + d.getDate())) d.setDate(d.getDate() + 1);
  return d;
}

/* Pour les mesures de performance : l'appli garde la validation du style
   sous localhost (développement, tests) et s'en passe ailleurs. On fait donc
   pointer un nom d'hôte de fantaisie sur la machine locale, et on mesure
   sous ce nom la configuration réellement publiée. */
export const HOTE_MESURE = 'mesure.test';
export const ARGS_MESURE = [...ARGS, `--host-resolver-rules=MAP ${HOTE_MESURE} 127.0.0.1`];
export const adresseMesure = (port) => `http://${HOTE_MESURE}:${port}/`;
