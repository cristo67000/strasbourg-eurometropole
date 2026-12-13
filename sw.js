'use strict';
/*
 * Service worker : app hors ligne complète.
 *
 * Deux caches distincts :
 *  - APP_CACHE (un par build) : app shell, styles, polices utiles, sprites,
 *    JSON de données, photos de musées — la liste est dans data/precache.json.
 *  - TILES_CACHE (stable, jamais purgé automatiquement) : le fond de carte
 *    `data/tiles.pmtiles`, téléchargé à la demande par pwa.js (bouton
 *    « installer la carte hors ligne »), PAS au premier chargement — 30 Mo,
 *    trop lourd pour un pré-cache systématique.
 *
 * AUCUN ÉTAT EN VARIABLE GLOBALE ne doit porter une information nécessaire
 * au fonctionnement : le navigateur arrête un service worker inactif après
 * quelques dizaines de secondes, et le relance sans rejouer `install`. La
 * première version fixait le nom du cache pendant l'installation ; au
 * redémarrage il retombait sur une valeur par défaut, et l'appli ne se
 * rouvrait plus hors ligne. Le numéro de build est donc une CONSTANTE,
 * écrite ici même par build/manifeste.py.
 *
 * Effet voulu de cette constante : le fichier sw.js change à chaque build,
 * et c'est ce changement — et lui seul — qui fait réinstaller le service
 * worker par le navigateur. Sans lui, les mises à jour ne partaient jamais.
 */

const BUILD = '2026-12-13.fe36c339'; // écrit par build/manifeste.py — ne pas modifier à la main
const APP_CACHE = 'strasbourg-app-' + BUILD;
const TILES_CACHE = 'strasbourg-tuiles-v1';
const CLE_TUILES = 'data/tiles.pmtiles';
const PAQUET = 24;            // fichiers précachés en parallèle
const DELAI_RESEAU_MS = 3500; // au-delà, on sert le cache (réseau mourant)

// Seule variable d'état : une poignée vers le fichier de tuiles en cache.
// La perdre au redémarrage ne coûte qu'une relecture du cache.
let tuilesBlob = null;
let tuilesChargement = null;

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const reponse = await fetch('data/precache.json', { cache: 'reload' });
      const { fichiers } = await reponse.json();
      const cache = await caches.open(APP_CACHE);
      // Reprise : si une installation précédente du même build a échoué en
      // route (réseau coupé), on ne retélécharge pas ce qui est déjà là.
      const presents = new Set((await cache.keys()).map((r) => r.url));
      const manquants = fichiers.filter(
        (u) => !presents.has(new URL(u, self.registration.scope).href)
      );
      for (let i = 0; i < manquants.length; i += PAQUET) {
        await Promise.all(
          manquants.slice(i, i + PAQUET).map(async (u) => {
            // `cache: 'reload'` contourne le cache HTTP du navigateur, sinon
            // on peut figer une version périmée dans le cache neuf.
            const rep = await fetch(new Request(u, { cache: 'reload' }));
            if (!rep.ok) throw new Error(u + ' : ' + rep.status);
            await cache.put(u, rep);
          })
        );
      }
      // Première installation : rien à protéger, on prend la main tout de
      // suite. Mise à jour : on attend que la page le demande (bouton
      // « Recharger »), pour ne pas servir de nouvelles données à un code
      // déjà chargé qui ne les attend pas.
      if (!self.registration.active) await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const cles = await caches.keys();
      await Promise.all(
        cles
          // « strasbourg-app » sans suffixe : cache parasite laissé par
          // l'ancienne version après un redémarrage du service worker
          .filter((k) => k.startsWith('strasbourg-app') && k !== APP_CACHE)
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (e) => {
  if (!e.data) return;
  if (e.data.type === 'tuiles-modifiees') {
    tuilesBlob = null;
    tuilesChargement = null;
  } else if (e.data.type === 'activer') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (e) => {
  const request = e.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith('/' + CLE_TUILES)) {
    // Le téléchargement de la carte (pwa.js) doit aller au serveur : sans
    // cette échappée, « Mettre à jour la carte » recevait notre propre copie
    // et ré-enregistrait l'ancienne carte.
    if (url.searchParams.has('telechargement')) return;
    e.respondWith(repondreTuiles(request));
    return;
  }

  if (request.mode === 'navigate') {
    e.respondWith(reseauDabord(request, 'index.html'));
    return;
  }

  if (url.pathname.includes('/assets/glyphs/')) {
    e.respondWith(glyphes(request));
    return;
  }

  const lourd = /\/(lib|assets|icons|img)\//.test(url.pathname);
  e.respondWith(lourd ? cacheDabord(request) : reseauDabord(request));
});

async function cacheDabord(request) {
  const cache = await caches.open(APP_CACHE);
  const encache = await cache.match(request);
  if (encache) return encache;
  const reponse = await fetch(request);
  if (reponse.ok) cache.put(request, reponse.clone());
  return reponse;
}

/* Polices : seules les plages de caractères réellement présentes sur la
   carte sont précachées. Une autre plage se charge à la demande ; si le
   réseau manque, on répond par une plage vide plutôt que par une erreur,
   qui ferait échouer toutes les étiquettes de la tuile concernée. */
async function glyphes(request) {
  try {
    return await cacheDabord(request);
  } catch (err) {
    return new Response(new ArrayBuffer(0), {
      status: 200,
      headers: { 'Content-Type': 'application/x-protobuf' },
    });
  }
}

/* Réseau d'abord pour le code et les données (légers, changent à chaque
   build), cache en secours — y compris quand le réseau répond trop
   lentement : dans la rue, une connexion mourante est plus fréquente
   qu'une connexion absente. `cle` sert à ranger toutes les navigations
   sous « index.html ». */
async function reseauDabord(request, cle) {
  const cache = await caches.open(APP_CACHE);
  const encache = await cache.match(cle || request, { ignoreSearch: true });
  const reseau = fetch(request, cle ? undefined : { cache: 'no-cache' }).then((reponse) => {
    if (reponse.ok) cache.put(cle || request, reponse.clone());
    else if (encache) return encache;
    return reponse;
  });
  if (!encache) return reseau;
  return Promise.race([
    reseau.catch(() => encache),
    new Promise((resolve) => setTimeout(() => resolve(encache), DELAI_RESEAU_MS)),
  ]);
}

/* pmtiles.js lit le fichier par requêtes HTTP Range (petits fragments,
   beaucoup de requêtes pendant qu'on navigue sur la carte). Le Cache Storage
   ne sait pas satisfaire un Range sur une entrée complète : on garde donc
   une poignée (Blob) vers l'entrée en cache et on découpe nous-mêmes la
   plage demandée. Un Blob se lit à la demande ; la première version
   chargeait les 31 Mo en mémoire (ArrayBuffer), ce qui expose à l'arrêt du
   service worker sur les téléphones à mémoire comptée. */
async function obtenirTuiles() {
  if (tuilesBlob) return tuilesBlob;
  if (!tuilesChargement) {
    tuilesChargement = (async () => {
      const cache = await caches.open(TILES_CACHE);
      const reponse = await cache.match(CLE_TUILES);
      tuilesBlob = reponse ? await reponse.blob() : null;
      tuilesChargement = null;
      return tuilesBlob;
    })();
  }
  return tuilesChargement;
}

async function repondreTuiles(request) {
  const blob = await obtenirTuiles();
  if (!blob) {
    // pas encore installée hors ligne : réseau direct, Range géré nativement
    return fetch(request);
  }
  const total = blob.size;
  const enTetes = { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  const correspondance = /bytes=(\d+)-(\d+)?/.exec(request.headers.get('Range') || '');
  if (!correspondance) {
    return new Response(blob, { headers: { ...enTetes, 'Content-Length': String(total) } });
  }
  const debut = parseInt(correspondance[1], 10);
  const fin = correspondance[2] ? Math.min(parseInt(correspondance[2], 10), total - 1) : total - 1;
  if (debut >= total) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
  }
  return new Response(blob.slice(debut, fin + 1), {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      ...enTetes,
      'Content-Range': `bytes ${debut}-${fin}/${total}`,
      'Content-Length': String(fin - debut + 1),
    },
  });
}
