/* Temps de blocage du fil principal au chargement, mesuré de façon répétable.

   Lighthouse donne ce chiffre (« Total Blocking Time ») mais avec une forte
   dispersion et une seule passe par lancement. Ici : même émulation
   (écran de téléphone, processeur ralenti 4 fois), plusieurs passes, et la
   médiane. Le temps de blocage est la somme, pour chaque tâche de plus de
   50 ms entre le premier affichage et le retour au calme de la carte, de ce
   qui dépasse 50 ms.

   Usage, depuis la racine du dépôt :
     node tests/blocage.mjs                  → sert le dépôt en local
     node tests/blocage.mjs <adresse> [n]    → mesure une adresse, n passes (5)
   Ne compare que des mesures faites le même jour sur la même machine. */
import { chromium } from 'playwright';
import { ARGS_MESURE, adresseMesure, serveur } from './e2e/outils.mjs';

const adresse = process.argv[2] && process.argv[2] !== '-' ? process.argv[2] : null;
const passes = parseInt(process.argv[3] || '5', 10);
const srv = adresse ? null : await serveur(8151);
const cible = adresse || adresseMesure(8151);   // pas « localhost » : configuration du site publié
const nav = await chromium.launch({ args: ARGS_MESURE });
const mediane = (v) => { const t = [...v].sort((a, b) => a - b); return t[Math.floor(t.length / 2)]; };
const resultats = [];
try {
  for (let i = 0; i < passes; i++) {
    const ctx = await nav.newContext({ viewport: { width: 412, height: 823 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true, serviceWorkers: 'block', locale: 'fr-FR' });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__taches = [];
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__taches.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
    });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(cible, { waitUntil: 'load' });
    await page.waitForFunction(() => window.Carte && Carte.instance().loaded() && window.Reseau && Reseau.pret(), null, { timeout: 120000 });
    const prete = await page.evaluate(() => performance.now());
    await page.waitForTimeout(5000);   // couches tardives, chargements au repos
    const r = await page.evaluate((prete) => {
      const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || { startTime: 0 }).startTime;
      const apres = window.__taches.filter((t) => t[0] + t[1] > fcp);
      return { fcp: Math.round(fcp), prete: Math.round(prete), blocage: Math.round(apres.reduce((s, t) => s + Math.max(0, t[1] - 50), 0)),
        taches: apres.length, plusLongue: Math.round(Math.max(0, ...apres.map((t) => t[1]))),
        liste: apres.filter((t) => t[1] >= 150).map((t) => Math.round(t[1]) + '@' + Math.round(t[0])).join(' ') };
    }, prete);
    resultats.push(r);
    console.log(`  passe ${i + 1} : blocage ${r.blocage} ms · ${r.taches} tâches longues · la plus longue ${r.plusLongue} ms · premier affichage ${r.fcp} ms · carte prête ${r.prete} ms · [${r.liste}]`);
    await ctx.close();
  }
  console.log(`MÉDIANE sur ${passes} passes — blocage ${mediane(resultats.map((r) => r.blocage))} ms · plus longue tâche ${mediane(resultats.map((r) => r.plusLongue))} ms · carte prête ${mediane(resultats.map((r) => r.prete))} ms · premier affichage ${mediane(resultats.map((r) => r.fcp))} ms`);
} finally {
  await nav.close();
  if (srv) await srv.arreter();
}
