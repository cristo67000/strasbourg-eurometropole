/* Compare à Lighthouse (mobile) deux versions de l'appli servies en local,
   en ALTERNANT les passes : la dispersion d'une passe à l'autre est telle
   qu'une mesure isolée, ou deux séries faites à des moments différents, ne
   prouve rien.

   Usage, depuis la racine du dépôt :
     node tests/comparer.mjs <dossier de la version de référence> [passes]
   La version de référence s'obtient par exemple avec
     git worktree add ../reference master
   Les deux versions sont servies compressées, sous un nom d'hôte qui n'est
   pas « localhost » : conditions proches de celles du site publié. */
import lighthouse from 'lighthouse';
import { chromium } from 'playwright';
import { ARGS_MESURE, adresseMesure, serveur, RACINE } from './e2e/outils.mjs';

const reference = process.argv[2];
const passes = parseInt(process.argv[3] || '4', 10);
if (!reference) { console.error('usage : node tests/comparer.mjs <dossier de référence> [passes]'); process.exit(2); }
const srvA = await serveur(8153, reference);
const srvB = await serveur(8154, RACINE);
const mesures = { 'référence': [], 'courante': [] };
try {
  for (let i = 0; i < passes; i++) {
    for (const [nom, portServeur] of [['référence', 8153], ['courante', 8154]]) {
      const port = 9300 + Math.floor(Math.random() * 500);
      const nav = await chromium.launch({ args: [...ARGS_MESURE, '--remote-debugging-port=' + port] });
      const { lhr } = await lighthouse(adresseMesure(portServeur), { port, output: 'json', logLevel: 'error', onlyCategories: ['performance'] });
      const m = lhr.audits.metrics.details.items[0];
      mesures[nom].push({ perf: Math.round(lhr.categories.performance.score * 100), tbt: Math.round(m.totalBlockingTime),
        fcp: Math.round(m.firstContentfulPaint), lcp: Math.round(m.largestContentfulPaint), si: Math.round(m.speedIndex), tti: Math.round(m.interactive) });
      await nav.close();
    }
  }
} finally {
  await srvA.arreter(); await srvB.arreter();
}
const mediane = (v) => { const t = [...v].sort((a, b) => a - b); const n = t.length; return n % 2 ? t[(n - 1) / 2] : Math.round((t[n / 2 - 1] + t[n / 2]) / 2); };
for (const [nom, v] of Object.entries(mesures)) {
  const col = (c) => v.map((x) => x[c]);
  console.log(`${nom.padEnd(9)} | performance ${col('perf').join(', ')} (médiane ${mediane(col('perf'))}) | blocage ${col('tbt').join(', ')} ms (médiane ${mediane(col('tbt'))}) | premier affichage ${mediane(col('fcp'))} ms | plus grand élément ${mediane(col('lcp'))} ms | indice de vitesse ${mediane(col('si'))} ms | interactif ${mediane(col('tti'))} ms`);
}
