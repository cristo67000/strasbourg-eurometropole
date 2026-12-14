# Tests

Outils de développement : rien ici n'est chargé par l'application, et aucun
build n'est nécessaire. `node_modules/` et `captures/` ne sont pas versionnés.

| Quoi | Commande (depuis la racine du dépôt) | Dépendances |
|---|---|---|
| Logique JS (horaires d'ouverture, calendriers GTFS, itinéraires, trajets à pied et à vélo, GPX, trace GPS, codec) | `node --test "tests/unitaires/*.test.mjs"` | Node ≥ 20, rien d'autre |
| Pipeline Python (`build/`) | `python -m unittest discover -s tests/python` | Python 3.11 |
| Parcours dans le navigateur, hors-ligne, accessibilité | `node --test --test-concurrency=1 "tests/e2e/*.test.mjs"` | `cd tests && npm install && npx playwright install chromium` |

Mesures de performance (mêmes dépendances que les tests navigateur) :
`node tests/lighthouse.mjs [adresse]`, `node tests/blocage.mjs [adresse] [passes]`
et `node tests/comparer.mjs <dossier de référence> [passes]`. Les mesures locales
servent le dépôt compressé, sous le nom d'hôte `mesure.test` : l'appli garde la
validation du style MapLibre sous `localhost` et s'en passe ailleurs, on mesure
donc ainsi la configuration du site publié. (Sous ce nom d'hôte la page n'est pas
en HTTPS : Lighthouse baisse la note « bonnes pratiques », sans rapport avec le
site réel.)

Principes :

- **Les scripts de l'appli sont testés tels quels.** `unitaires/charger.mjs`
  les exécute dans un contexte isolé (`node:vm`) avec un `fetch` qui lit
  `data/` sur le disque ou un petit réseau d'essai fabriqué par le test.
- **Chaque bug corrigé a son test**, nommé d'après le constat de
  `docs/audit-2026-12.md` (B3, S1, D3…). Un bug trouvé à la main commence par
  un test qui échoue.
- **Le hors-ligne est testé pour de vrai** : serveur coupé, service worker
  arrêté par `ServiceWorker.stopAllWorkers` (comme le fait le navigateur après
  quelques dizaines de secondes d'inactivité) **et** navigateur déclaré hors
  ligne par l'émulation réseau du protocole — c'est elle qui met
  `navigator.onLine` à faux ; `context.setOffline` de Playwright ne le fait pas
  dans un contexte persistant, et un défaut de démarrage ne se voyait que là.
- **Aucun test ne dépend de la date du jour** : ils se placent un mardi pris
  dans la période couverte par `data/reseau.json` (`mardiCouvert`). Signaler
  des horaires périmés est le rôle de `build/verifie.py`. Ces tests travaillent sur une copie du
  site, qu'ils modifient pour simuler une nouvelle version.
- Les tests navigateur lancent eux-mêmes `build/serveur.py` (ports 8141 et
  suivants) et Chromium en rendu logiciel (MapLibre a besoin de WebGL).

- **Aucun test n'appelle un serveur de routage réel** : `trajets.test.mjs` leur
  substitue de faux serveurs (`fetch` remplacé dans les tests unitaires,
  `context.route` dans le navigateur), et la position vient de l'émulation du
  navigateur. Les tests vérifient aussi ce qui part : deux points et un profil,
  rien sans appui sur « Calculer ».

Pièges rencontrés : une trace GPS simulée doit laisser passer le temps d'un vrai
déplacement entre deux positions, sinon le filtre anti-saut les écarte ;
`page.clock.install()` fige les minuteries de la page et
bloque le chargement de la carte — utiliser `page.clock.setFixedTime()` ;
les tableaux sortis du contexte isolé n'ont pas le même prototype que ceux du
test — passer par `plat()` avant `deepEqual`.
