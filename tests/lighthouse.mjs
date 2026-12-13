/* Mesure Lighthouse mobile (performance, accessibilité, bonnes pratiques, SEO).
   Usage, depuis la racine du dépôt :
     node tests/lighthouse.mjs                 → sert le dépôt en local et le mesure
     node tests/lighthouse.mjs https://…       → mesure une adresse (site publié)
   Le rapport complet est écrit dans tests/captures/lighthouse-<nom>.json.
   chrome-launcher échoue sur ce poste (« spawn UNKNOWN ») : Chromium est donc
   lancé par Playwright avec un port de débogage, que Lighthouse rejoint. */
import lighthouse from 'lighthouse';
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { ARGS_MESURE, CAPTURES, adresseMesure, serveur } from './e2e/outils.mjs';

const adresse = process.argv[2];
const srv = adresse ? null : await serveur(8145);
const cible = adresse || adresseMesure(8145);   // pas « localhost » : configuration du site publié
const nom = adresse ? 'site-publie' : 'local';
const port = 9300 + Math.floor(Math.random() * 500);
const nav = await chromium.launch({ args: [...ARGS_MESURE, '--remote-debugging-port=' + port] });
try {
  const { lhr } = await lighthouse(cible, { port, output: 'json', logLevel: 'error',
    onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'] });
  fs.mkdirSync(CAPTURES, { recursive: true });
  fs.writeFileSync(path.join(CAPTURES, `lighthouse-${nom}.json`), JSON.stringify(lhr));
  const a = (id) => lhr.audits[id] && (lhr.audits[id].displayValue || lhr.audits[id].score);
  console.log(nom, cible);
  console.log('  scores :', Object.entries(lhr.categories).map(([k, v]) => `${k} ${Math.round(v.score * 100)}`).join(' · '));
  console.log('  FCP', a('first-contentful-paint'), '· LCP', a('largest-contentful-paint'), '· blocage', a('total-blocking-time'),
    '· indice de vitesse', a('speed-index'), '· interactif', a('interactive'), '·', a('total-byte-weight'),
    '·', lhr.audits['network-requests'].details.items.length, 'requêtes');
  for (const cat of ['accessibility', 'best-practices', 'seo']) {
    const rates = lhr.categories[cat].auditRefs.map((r) => lhr.audits[r.id])
      .filter((x) => x.score !== null && x.score < 0.9 && !['informative', 'manual', 'notApplicable'].includes(x.scoreDisplayMode));
    if (rates.length) console.log('  ' + cat + ' :', rates.map((x) => x.id).join(', '));
  }
} finally {
  await nav.close();
  if (srv) await srv.arreter();
}
