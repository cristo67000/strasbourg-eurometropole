/* Ergonomie mobile, validité des horaires et accessibilité (constats U1 à
   U10, D4, D8 de docs/audit-2026-12.md), sur 360×800 et 390×844, en clair et
   en sombre. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lancer, serveur, optionsMobile, pret, indexStation, axeSource, mardiCouvert, RACINE, CAPTURES, ECRANS, THEMES } from './outils.mjs';

let srv, nav;
before(async () => { srv = await serveur(8143); nav = await lancer(); fs.mkdirSync(CAPTURES, { recursive: true }); });
after(async () => { await nav.close(); await srv.arreter(); });

const validite = JSON.parse(fs.readFileSync(path.join(RACINE, 'data', 'reseau.json'), 'utf8')).validite;
const jour = (iso, decalage, heure = 10) => new Date(+iso.slice(0, 4), +iso.slice(4, 6) - 1, +iso.slice(6, 8) + decalage, heure, 0);
const fr = (iso) => `${iso.slice(6, 8)}/${iso.slice(4, 6)}/${iso.slice(0, 4)}`;
const mardi = mardiCouvert();

async function ouvrir(options = {}, quand = mardi) {
  const ctx = await nav.newContext({ ...optionsMobile(), ...options });
  const page = await ctx.newPage();
  if (quand) await page.clock.setFixedTime(quand);
  await page.goto(srv.url); await pret(page);
  return { ctx, page };
}

const texteFiche = (page) => page.evaluate(() => document.getElementById('fiche-corps').innerText);
async function ficheStation(page, nom, agence = 'CTS') {
  const i = await indexStation(page, nom, agence);
  await page.evaluate((i) => Transports.ouvrirFicheStation(i), i);
  await page.waitForFunction(() => /Prochains passages/i.test(document.getElementById('fiche-corps').textContent));
}

// Les panneaux de l'appli, ouverts tour à tour par les tests de cibles
// tactiles et d'accessibilité.
const PANNEAUX = {
  'accueil': async () => {},
  'fiche arrêt': (page) => ficheStation(page, 'Homme de Fer'),
  'fiche gare': (page) => ficheStation(page, 'Strasbourg', 'SNCF'),
  'itinéraire': async (page) => {
    await page.evaluate(() => {
      const st = Reseau.stations(), a = st.find((s) => s[1] === 'Gare Centrale'), b = st.find((s) => s[1] === 'République');
      Itineraires.definirDepart({ lat: a[2], lon: a[3], nom: a[1] }); Itineraires.definirArrivee({ lat: b[2], lon: b[3], nom: b[1] }); Itineraires.ouvrir();
    });
    await page.waitForSelector('details.solution');
  },
  'musées': async (page) => { await page.locator('#chip-musees').click(); await page.waitForSelector('#fiche-corps .carte-ligne'); },
  'fiche musée': async (page) => { await page.evaluate(() => Musees.ouvrirFiche(Musees.donnees().lieux.findIndex((l) => l.photo && l.horaires))); },
  'lignes': async (page) => { await page.locator('#chip-lignes').click(); await page.waitForSelector('.grille-lignes'); },
  'fiche ligne': async (page) => { await page.evaluate(() => Transports.ouvrirFicheLigne(Reseau.lignes().findIndex((l) => l.nom === 'A'))); },
  'mes POI': async (page) => { await page.locator('#chip-poi').click(); await page.waitForSelector('.chips-filtre'); },
  'formulaire POI': async (page) => { await page.locator('#chip-poi').click(); await page.getByRole('button', { name: 'Ajouter un lieu ici' }).click(); await page.waitForSelector('.form-poi'); },
  'plus': async (page) => { await page.locator('#chip-plus').click(); await page.waitForSelector('.carte-ligne.menu'); },
  'tarifs': async (page) => { await page.evaluate(() => Transports.ouvrirTarifs()); await page.waitForSelector('table.tarifs'); },
  'carte hors ligne': async (page) => { await page.evaluate(() => Pwa.ouvrirPanneau()); await page.waitForSelector('#fiche-corps .note'); },
  'mode en ligne': async (page) => { await page.evaluate(() => TempsReel.ouvrirPanneau()); await page.waitForSelector('#fiche-corps input'); },
  'à propos': async (page) => { await page.evaluate(() => Apropos.ouvrirApropos()); await page.waitForSelector('.apropos'); },
};

for (const [largeur, hauteur] of ECRANS) {
  test(`U1 — ${largeur}×${hauteur} : recherche large, chips sur une seule ligne, carte dégagée`, async () => {
    const { ctx, page } = await ouvrir(optionsMobile(largeur, hauteur));
    const m = await page.evaluate(() => {
      const chips = [...document.querySelectorAll('#chips .chip')].filter((c) => c.offsetHeight > 0);
      return { barre: document.getElementById('barre').getBoundingClientRect().height,
        champ: document.getElementById('champ-recherche').getBoundingClientRect().width,
        hauts: [...new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top)))],
        visibles: chips.filter((c) => c.getBoundingClientRect().right <= innerWidth + 1).length, chips: chips.length };
    });
    assert.equal(m.hauts.length, 1, 'une seule ligne de chips');
    assert.ok(m.barre <= 112, `barre de ${m.barre} px (au lieu de 223)`);
    assert.ok(m.champ >= largeur - 80, `champ de recherche de ${m.champ} px`);
    assert.equal(m.visibles, m.chips, 'les quatre rubriques tiennent dans l\'écran sans défiler');
    await ctx.close();
  });
}

test('U2 — toutes les zones tactiles font au moins 44 px, dans chaque panneau', async () => {
  const { ctx, page } = await ouvrir();
  const petites = [];
  for (const [nom, ouvrirPanneau] of Object.entries(PANNEAUX)) {
    await ouvrirPanneau(page);
    await page.waitForTimeout(150);
    const trouvees = await page.evaluate(() => {
      const sel = '#barre button, #barre input, #fiche button, #fiche input, #fiche select, #fiche textarea, #fiche summary, #fiche a[href], [role=option], .maplibregl-ctrl-group button';
      return [...document.querySelectorAll(sel)].map((e) => {
        const r = e.getBoundingClientRect();
        return { quoi: (e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + e.className) + ' « ' + (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 24) + ' »', l: Math.round(r.width), h: Math.round(r.height), cache: r.width === 0 || e.type === 'file' };
      }).filter((c) => !c.cache && (c.h < 44 || c.l < 44));
    });
    trouvees.forEach((c) => petites.push(`${nom} : ${c.quoi} ${c.l}×${c.h}`));
  }
  assert.deepEqual(petites, []);
  await ctx.close();
});

test('U3 — fiche arrêt : les prochains passages sont visibles sans défiler', async () => {
  for (const [largeur, hauteur] of ECRANS) {
    const { ctx, page } = await ouvrir(optionsMobile(largeur, hauteur));
    await ficheStation(page, 'Homme de Fer');
    const m = await page.evaluate(() => {
      const corps = document.getElementById('fiche-corps').getBoundingClientRect();
      const passages = [...document.querySelectorAll('#fiche-corps .passage')].map((p) => p.getBoundingClientRect().bottom);
      return { visibles: passages.filter((b) => b <= Math.min(corps.bottom, innerHeight)).length, total: passages.length };
    });
    assert.ok(m.visibles >= 4, `${m.visibles} lignes de passages visibles sur ${m.total} en ${largeur}×${hauteur}`);
    await ctx.close();
  }
});

test('D4 — fin de validité proche : chip d\'alerte et avertissement dans la fiche', async () => {
  const { ctx, page } = await ouvrir({}, jour(validite.CTS.fin, -5));
  await page.waitForFunction(() => !document.getElementById('chip-validite').hidden);
  assert.match(await page.locator('#chip-validite').textContent(), /Horaires (bientôt )?périmés/);
  const boite = await page.locator('#chip-validite').boundingBox();
  assert.ok(boite.x >= 0 && boite.x + boite.width <= 360, `l'alerte est dans l'écran (de ${Math.round(boite.x)} à ${Math.round(boite.x + boite.width)} px)`);
  await ficheStation(page, 'République');
  const texte = await texteFiche(page);
  assert.match(texte, new RegExp(`s'arrêtent dans 5 jours \\(le ${fr(validite.CTS.fin)}\\)`));
  assert.match(texte, new RegExp(`valables du ${fr(validite.CTS.debut)} au ${fr(validite.CTS.fin)}`));
  await page.screenshot({ path: path.join(CAPTURES, 'validite-bientot.png') });
  await ctx.close();
});

test('D4 — période dépassée : message clair dans la fiche et dans l\'itinéraire', async () => {
  const apres = jour(validite.CTS.fin > validite.SNCF.fin ? validite.CTS.fin : validite.SNCF.fin, 10);
  const { ctx, page } = await ouvrir({}, apres);
  assert.match(await page.locator('#chip-validite').textContent(), /périmés/);
  await ficheStation(page, 'République');
  let texte = await texteFiche(page);
  assert.match(texte, new RegExp(`Les horaires CTS enregistrés dans l'appli s'arrêtent au ${fr(validite.CTS.fin)}`));
  assert.equal(await page.locator('#fiche-corps .passage').count(), 0, 'aucun passage affiché après la fin de validité');
  assert.doesNotMatch(texte, /Aucun passage prévu|Plus de passage/);
  await page.screenshot({ path: path.join(CAPTURES, 'validite-perimee.png') });
  await ficheStation(page, 'Strasbourg', 'SNCF');
  assert.match(await texteFiche(page), new RegExp(`Les horaires SNCF enregistrés dans l'appli s'arrêtent au ${fr(validite.SNCF.fin)}`));
  await page.evaluate(() => {
    const st = Reseau.stations(), a = st.find((s) => s[1] === 'Gare Centrale'), b = st.find((s) => s[1] === 'République');
    Itineraires.definirDepart({ lat: a[2], lon: a[3], nom: a[1] }); Itineraires.definirArrivee({ lat: b[2], lon: b[3], nom: b[1] }); Itineraires.ouvrir();
  });
  await page.waitForFunction(() => /Aucun trajet/.test(document.querySelector('.resultats-itineraire').textContent));
  texte = await page.locator('.resultats-itineraire').innerText();
  assert.match(texte, /en dehors de la période couverte/);
  assert.match(texte, /ne sont pas pris en compte à cette date/);
  await ctx.close();
});

test('D4 — en période couverte : aucune alerte', async () => {
  const { ctx, page } = await ouvrir();
  assert.equal(await page.locator('#chip-validite').isHidden(), true);
  await ficheStation(page, 'République');
  assert.equal(await page.locator('#fiche-corps .alerte').count(), 0);
  await ctx.close();
});

test('D8 — « À propos et données » cite les sources, les dates et les licences', async () => {
  const { ctx, page } = await ouvrir();
  await page.locator('#chip-plus').click();
  await page.getByRole('button', { name: /À propos et données/ }).click();
  await page.waitForSelector('.apropos');
  const texte = await texteFiche(page);
  for (const attendu of ['CTS', 'Licence Ouverte', 'SNCF', 'ODbL', 'OpenStreetMap', 'Protomaps', 'MapLibre', 'Noto', 'Wikimedia', fr(validite.CTS.fin), fr(validite.SNCF.fin), 'restent sur cet appareil']) {
    assert.ok(texte.includes(attendu), `« ${attendu} » absent du panneau`);
  }
  await ctx.close();
});

for (const theme of THEMES) {
  test(`accessibilité (axe, WCAG A et AA) — thème ${theme}, tous les panneaux`, async () => {
    const { ctx, page } = await ouvrir({ ...optionsMobile(360, 800, theme), bypassCSP: true });
    await page.addScriptTag({ content: axeSource() });
    const defauts = [];
    for (const [nom, ouvrirPanneau] of Object.entries(PANNEAUX)) {
      await ouvrirPanneau(page);
      await page.waitForTimeout(150);
      const violations = await page.evaluate(async () => {
        const r = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] });
        return r.violations.map((v) => v.id + ' [' + v.impact + '] ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' — ' + ((n.any[0] && n.any[0].message) || '').slice(0, 110)).join(' ; '));
      });
      violations.forEach((v) => defauts.push(`${nom} : ${v}`));
    }
    assert.deepEqual(defauts, []);
    await ctx.close();
  });
}

test('U8 — les boutons à symbole ont un nom lisible ; contrôles de carte en français', async () => {
  const { ctx, page } = await ouvrir();
  for (const nom of ['Plus : tarifs, carte hors ligne, thème, à propos', 'Afficher ou masquer le réseau de transport sur la carte', '3D : vue en relief des bâtiments', 'Zoomer', 'Dézoomer', 'Afficher ma position']) {
    assert.equal(await page.getByRole('button', { name: nom, exact: true }).count(), 1, nom);
  }
  await page.locator('#chip-itineraire').click();
  for (const nom of ['Partir de ma position']) assert.equal(await page.getByRole('button', { name: nom }).count(), 1, nom);
  for (const nom of ['Date de départ', 'Heure de départ']) assert.equal(await page.getByLabel(nom).count(), 1, nom);
  await ctx.close();
});

test('U9 — au clavier : recherche d\'abord, fiche annoncée, focus rendu à la fermeture', async () => {
  const ctx = await nav.newContext({ viewport: { width: 1100, height: 800 }, serviceWorkers: 'block', locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(mardi);
  await page.goto(srv.url); await pret(page);
  const focus = () => page.evaluate(() => document.activeElement.id || document.activeElement.className || document.activeElement.tagName);
  await page.keyboard.press('Tab');
  assert.equal(await focus(), 'champ-recherche', 'la première tabulation arrive sur la recherche');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none', 'contour de focus visible');
  await page.keyboard.type('homme de');
  await page.waitForSelector('#resultats [role=option]');
  assert.equal(await page.locator('#champ-recherche').getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('ArrowDown');
  assert.match(await page.locator('#champ-recherche').getAttribute('aria-activedescendant'), /^resultats-\d+$/);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /Prochains passages/i.test(document.getElementById('fiche-corps').textContent));
  assert.equal(await focus(), 'fiche-titre', 'le focus entre dans la fiche');
  await page.keyboard.press('Tab');
  assert.equal(await focus(), 'fiche-fermer');
  // tout ce qui se clique dans la fiche est un vrai contrôle
  const faux = await page.evaluate(() => [...document.querySelectorAll('#fiche-corps *')].filter((e) => getComputedStyle(e).cursor === 'pointer' && !e.closest('button, a, summary, input, select, label')).length);
  assert.equal(faux, 0, 'aucun élément cliquable qui ne soit pas un bouton ou un lien');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#fiche').isHidden(), true);
  // ouverture par un bouton : le focus lui revient à la fermeture
  await page.locator('#chip-lignes').focus(); await page.keyboard.press('Enter');
  await page.waitForSelector('.grille-lignes');
  await page.keyboard.press('Escape');
  assert.equal(await focus(), 'chip-lignes');
  // champs de l'itinéraire : mêmes suggestions au clavier que la recherche
  await page.locator('#chip-itineraire').click();
  await page.getByLabel('Arrivée').fill('gare cen');
  await page.waitForSelector('ul.suggestions [role=option]');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  assert.equal(await page.getByLabel('Arrivée').inputValue(), 'Gare Centrale');
  await ctx.close();
});
