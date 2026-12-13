/* Les quatre parcours clés, en comptant les gestes (objectif : trois au
   plus), sur 360×800 et 390×844, en clair et en sombre. Chaque étape laisse
   une capture dans tests/captures/. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lancer, serveur, optionsMobile, pret, CAPTURES, RACINE, ECRANS, THEMES } from './outils.mjs';

let srv, nav;
before(async () => { srv = await serveur(8144); nav = await lancer(); fs.mkdirSync(CAPTURES, { recursive: true }); });
after(async () => { await nav.close(); await srv.arreter(); });

const validite = JSON.parse(fs.readFileSync(path.join(RACINE, 'data', 'reseau.json'), 'utf8')).validite;
// un mardi à 15 h dans la période couverte
const mardi = (() => { const v = validite.CTS.debut; const d = new Date(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8) + 21, 15, 0); while (d.getDay() !== 2) d.setDate(d.getDate() + 1); return d; })();
const PLACE_KLEBER = { latitude: 48.5835, longitude: 7.7458 };

for (const [largeur, hauteur] of ECRANS) {
  for (const theme of THEMES) {
    const prefixe = `apres-${largeur}x${hauteur}-${theme}`;
    const capture = (page, nom) => page.screenshot({ path: path.join(CAPTURES, `${prefixe}-${nom}.png`) });

    test(`parcours ${largeur}×${hauteur} ${theme}`, async (t) => {
      const ctx = await nav.newContext({ ...optionsMobile(largeur, hauteur, theme), geolocation: PLACE_KLEBER, permissions: ['geolocation'] });
      const page = await ctx.newPage();
      const erreurs = [];
      page.on('pageerror', (e) => erreurs.push(e.message));
      await page.clock.setFixedTime(mardi);
      await page.goto(srv.url); await pret(page); await page.waitForTimeout(600);
      await capture(page, '1-accueil');

      await t.test('trouver un arrêt et ses prochains passages : 2 gestes et une saisie', async () => {
        await page.locator('#champ-recherche').tap();                       // geste 1
        await page.locator('#champ-recherche').fill('homme de');           // saisie
        await page.locator('#resultats [role=option]').first().waitFor();
        await capture(page, '2-recherche');
        await page.locator('#resultats [role=option]').first().tap();      // geste 2
        await page.locator('#fiche-corps .passage').first().waitFor();
        assert.match(await page.locator('#fiche-titre').textContent(), /Homme de Fer/);
        const heures = await page.locator('#fiche-corps .passage .heures').first().textContent();
        assert.match(heures, /min|approche|\d\d:\d\d/);
        assert.ok(await page.locator('#fiche-corps .passage').first().isVisible());
        await page.waitForTimeout(900);
        await capture(page, '3-fiche-arret');
      });

      await t.test('itinéraire depuis ma position : 3 gestes et une saisie', async () => {
        await page.locator('#chip-itineraire').tap();                      // geste 1
        await page.waitForFunction(() => document.querySelector('.champ-lieu input').value === 'Ma position');
        await page.getByLabel('Arrivée').tap();                            // geste 2
        await page.getByLabel('Arrivée').fill('gare cen');                 // saisie
        await page.locator('ul.suggestions [role=option]').first().tap();  // geste 3
        await page.locator('details.solution').first().waitFor();          // calcul lancé tout seul
        assert.ok(await page.locator('details.solution').count() >= 1);
        await page.waitForTimeout(900);
        await capture(page, '4-itineraire');
      });

      await t.test('trouver un musée ouvert maintenant : 1 geste', async () => {
        await page.locator('#chip-musees').tap();                          // geste 1
        await page.locator('#fiche-corps .carte-ligne').first().waitFor();
        assert.equal(await page.locator('#fiche-corps .carte-ligne .pastille').first().textContent(), 'Ouvert');
        assert.match(await page.locator('#fiche-sous-titre').textContent(), /\d+ ouverts? sur \d+/);
        await capture(page, '5-musees');
        await page.locator('#fiche-corps .carte-ligne').first().tap();
        await page.locator('#fiche-corps .ligne-etat').waitFor();
        await page.waitForTimeout(500);
        await capture(page, '6-fiche-musee');
      });

      await t.test('ajouter un POI : appui long, nom, « Ajouter » — puis le retrouver dans la recherche', async () => {
        await page.locator('#fiche-fermer').tap();
        const cdp = await ctx.newCDPSession(page);
        const point = { x: Math.round(largeur * 0.4), y: Math.round(hauteur * 0.6) };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });   // geste 1
        await page.waitForTimeout(750);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.locator('.form-poi').waitFor();
        await page.getByLabel('Nom').fill('Winstub de test');                                         // saisie
        await capture(page, '7-poi-formulaire');
        await page.getByRole('button', { name: 'Ajouter', exact: true }).tap();                       // geste 2
        await page.waitForFunction(() => document.getElementById('fiche-titre').textContent === 'Winstub de test');
        await page.locator('#fiche-fermer').tap();
        await page.locator('#champ-recherche').fill('winstub');
        await page.locator('#resultats [role=option]').first().waitFor();
        assert.match(await page.locator('#resultats [role=option]').first().textContent(), /Winstub de test.*mon lieu/);
        await capture(page, '8-poi-recherche');
      });

      await t.test('panneaux secondaires', async () => {
        await page.locator('#champ-recherche').fill('');
        await page.locator('#chip-plus').tap();
        await page.locator('.carte-ligne.menu').first().waitFor();
        await capture(page, '9-plus');
        await page.getByRole('button', { name: /À propos et données/ }).tap();
        await page.locator('.apropos').first().waitFor();
        await capture(page, '10-a-propos');
      });

      assert.deepEqual(erreurs, [], 'aucune erreur JavaScript pendant les parcours');
      await ctx.close();
    });
  }
}
