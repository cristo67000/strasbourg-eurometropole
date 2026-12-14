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
 *
 * UN BUILD = UN CACHE, SERVI TEL QUEL (cache d'abord pour tout). Le code et
 * les données d'un build vont ensemble : reseau.json et courses.json se
 * renvoient l'un à l'autre par des index. La première version allait
 * chercher chaque fichier sur le réseau d'abord ; juste après une
 * publication, la page pouvait recevoir un fichier neuf et son voisin
 * ancien (réseau lent, coupure), et afficher des passages faux sans aucune
 * erreur. Une nouvelle version n'arrive donc que d'un bloc : le nouveau
 * service worker précache tout dans SON cache, puis la page propose
 * « Recharger » ; à défaut, il prend la main à la prochaine ouverture de
 * l'appli, quand plus aucune page n'utilise l'ancien.
 */

const BUILD = '2026-12-14.88f30d65'; // écrit par build/manifeste.py — ne pas modifier à la main
const APP_CACHE = 'strasbourg-app-' + BUILD;
const TILES_CACHE = 'strasbourg-tuiles-v1';
const CLE_TUILES = 'data/tiles.pmtiles';
const PAQUET = 24;            // fichiers précachés en parallèle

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
      // « Recharger ») ou qu'elle soit fermée, pour ne pas changer de build
      // sous une page déjà chargée.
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
  } else if (e.data.type === 'version' && e.ports && e.ports[0]) {
    // la page vérifie par là que c'est bien cette version qui la contrôle
    // (l'ancien service worker, lui, ne répond pas)
    e.ports[0].postMessage({ build: BUILD });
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
    // seule la page de l'appli est servie depuis le cache ; une autre
    // adresse du site ouverte à la main (un fichier de docs/) va au réseau
    const racine = new URL(self.registration.scope).pathname;
    if (url.pathname === racine || url.pathname === racine + 'index.html') {
      e.respondWith(cacheDabord(request, 'index.html'));
    }
    return;
  }

  e.respondWith(url.pathname.includes('/assets/glyphs/') ? glyphes(request) : cacheDabord(request));
});

/* Cache du build d'abord ; le réseau seulement pour ce qui n'y est pas (une
   plage de polices rare, un fichier ajouté sans relancer manifeste.py), mis
   alors en cache. `cle` range la page de l'appli sous « index.html » quelle
   que soit l'adresse demandée (avec ou sans paramètres). */
async function cacheDabord(request, cle) {
  const cache = await caches.open(APP_CACHE);
  const encache = await cache.match(cle || request, { ignoreSearch: true });
  if (encache) return encache;
  const reponse = await fetch(request);
  if (reponse.ok) cache.put(cle || request, reponse.clone());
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
