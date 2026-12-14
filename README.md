# Strasbourg & Eurométropole

**En ligne : https://cristo67000.github.io/strasbourg-eurometropole/**

Carte très détaillée de Strasbourg et de l'Eurométropole (+ Kehl), 100 % statique,
conçue pour être consultable **hors ligne** sur smartphone. Voir
[ARCHITECTURE.md](ARCHITECTURE.md) pour le plan complet (transports CTS, TER,
musées, itinéraires, PWA…).

*Les chiffres des phases ci-dessous sont ceux du moment où elles ont été livrées ;
les chiffres du relevé courant sont dans `data/version.json` et dans le panneau
« À propos et données » de l'appli.*

**Phase 1 réalisée** : socle carte — MapLibre GL + tuiles vectorielles PMTiles
locales (31 Mo), toutes les rues nommées, thèmes clair/sombre, vue 3D des
bâtiments (hauteurs OSM), recherche de rues et localités (6 010 noms),
géolocalisation locale.

**Phase 2 réalisée** : réseau CTS hors ligne — 48 lignes (dont 6 trams),
569 stations, tracés suivant les voies réelles, fiche arrêt avec prochains
passages calculés localement, parcours détaillé de chaque ligne, grille
tarifaire embarquée. Les arrêts sont cherchables au même titre que les rues.

**Phase 3 réalisée** : itinéraires porte-à-porte hors ligne (algorithme CSA),
marche d'accès et de sortie incluse, correspondances à pied entre arrêts
proches, trois variantes par recherche, tracé du trajet sur la carte. Environ
30 000 connexions scannées en 20 ms. À cette occasion le modèle de données a
été refondu autour de « motifs de desserte » : six fois plus compact tout en
portant la structure complète des courses, désormais partagée par les fiches
arrêt et le calcul d'itinéraires.

**Phase 4 réalisée** : gares SNCF/TER intégrées au même réseau que la CTS —
un itinéraire peut enchaîner tram et train sans traitement particulier
(ex. Homme de Fer → aéroport d'Entzheim en tram + TER). Musées et lieux de
visite : 33 lieux croisant OpenStreetMap (horaires, position, accessibilité),
le jeu officiel de la Ville (description, lien) et des photos Wikimedia
Commons avec crédit, sans jamais inventer d'horaire ni de tarif. Un indicateur
« ouvert / fermé » est calculé localement, jours fériés d'Alsace-Moselle
compris, avec repli honnête sur l'horaire brut quand la syntaxe dépasse ce
qui est interprété.

**Phase 5 réalisée** : application installable et 100 % utilisable hors ligne.
Un service worker précache le code, les styles, les polices utiles et toutes les
données (64 fichiers, 4,7 Mo) dès la première visite ; le fond de carte
(`tiles.pmtiles`, ~31 Mo) se télécharge à part, à la demande, via le bouton
« Carte hors ligne », avec barre de progression. Testé serveur coupé :
carte, recherche, réseau et fiches restent pleinement fonctionnels.

**Phase 6 réalisée** : POI personnels — appui long sur la carte (clic droit possible
aussi) ouvre un formulaire (nom, catégorie, note, commentaire) ; les lieux sont stockés
en IndexedDB, donc pérennes et jamais transmis nulle part. Couche dédiée filtrable par
catégorie, panneau « Mes POI » avec export et import JSON pour sauvegarder ou transférer
sa liste vers un autre téléphone.

**Phase 7 (code prêt, non déployé)** : mode en ligne optionnel — passages CTS et SNCF
en temps réel via un petit proxy Cloudflare Worker (`worker/`) qui garde les tokens
côté serveur. Chip « Mode en ligne » pour coller l'URL du Worker une fois déployé
(voir `worker/README.md`) ; tant qu'aucune URL n'est renseignée, l'app se comporte
exactement comme en phase 6 (horaires théoriques uniquement). Non fait : les
expositions en cours, faute de jeu de données ouvert trouvé pour l'agenda culturel.

**Phase 8 réalisée** : publication sur GitHub Pages (dépôt public
`cristo67000/strasbourg-eurometropole`), vérifiée en ligne — service worker installé,
carte et fiches fonctionnelles. Le Worker Cloudflare de la
phase 7 reste à déployer séparément quand les comptes/tokens seront disponibles.

**Icônes tram/bus** : les arrêts affichent désormais un pictogramme dédié (tram, bus,
ou pilule bicolore pour les arrêts desservis par les deux), visible à partir du zoom 13.
Un clic ouvre la fiche habituelle, enrichie d'une section « Lignes et directions » :
pour chaque ligne, ses deux sens (jusqu'à 4 pour une ligne à branches) avec le terminus
et l'arrêt suivant — voir [ARCHITECTURE.md § 3.6](ARCHITECTURE.md#36-icônes-trambus-et-fiche--lignes-et-directions--réalisé).

**Fond de carte allégé** : les micro-toponymes historiques en allemand (lieux-dits sans
population réelle, ex. Cronenbourg/Schiltigheim) ainsi que les snacks/fast-food,
épiceries/supérettes et instituts de beauté ne sont plus affichés.

**Restaurants, cafés, bars, bureaux de poste, librairies, médiathèques, pharmacies,
épiceries bio** : un clic ouvre une bulle avec une courte description (cuisine,
exploitant…), l'état d'ouverture, un résumé lisible des horaires (« Du mardi au
samedi : de 14h à 20h », y compris les horaires saisonniers et les fermetures après
minuit) et le site web, quand OpenStreetMap les renseigne. Pharmacies et épiceries bio
(`organic=only`, jamais les grandes surfaces qui en vendent seulement — Biocoop, La
Maison Vitale…) ont leur propre pictogramme sur la carte ; les six autres catégories
sont déjà affichées par le fond de carte — voir
[ARCHITECTURE.md § 5.1](ARCHITECTURE.md#51-commerces-et-services-restaurants-cafés-bars-bureaux-de-poste-librairies-médiathèques-pharmacies-épiceries-bio--réalisé).

**Itinéraires à pied et à vélo, trace GPS** (décembre 2026) : le panneau
« Itinéraire » propose trois modes — Transports (calcul sur l'appareil, inchangé),
À pied, À vélo. Départ et destination : un lieu de la recherche, la position, ou un
point choisi sur la carte (bouton 📍, viseur au centre). À pied et à vélo, le calcul
est demandé au serveur public Valhalla de l'association FOSSGIS (BRouter en
secours), profil vélo privilégiant pistes et bandes cyclables ; l'appli affiche le
tracé, la distance, la durée estimée et la feuille de route, et l'exporte en GPX.
Un itinéraire peut être gardé sur l'appareil pour être revu sans réseau. Le bouton
● de la carte enregistre le trajet réellement parcouru (démarrer / arrêter), qui
s'exporte lui aussi en GPX. **Seule exception à « rien ne sort de l'appareil »** :
le départ et l'arrivée d'un itinéraire à pied ou à vélo, envoyés au serveur de
calcul quand on appuie sur « Calculer » — la trace GPS, elle, ne sort jamais. Voir
[ARCHITECTURE.md § 3.7](ARCHITECTURE.md#37-itinéraires-à-pied-et-à-vélo-trace-gps--réalisé-décembre-2026).

**Audit de décembre 2026** (rapport : [docs/audit-2026-12.md](docs/audit-2026-12.md)) :
horaires CTS et TER régénérés (valables jusqu'à fin mai 2027) avec leur période de
validité affichée et un avertissement avant expiration ; hors-ligne fiabilisé (l'appli
se rouvre en mode avion, les mises à jour s'annoncent) ; interface refaite pour le
pouce (recherche sur toute la largeur, rubriques sur une ligne, zones tactiles de
44 px, prochains passages en tête de fiche) ; contraste AA et navigation au clavier ;
première visite ramenée de 14,9 Mo à 4,7 Mo ; données OpenStreetMap et fond de carte
de décembre 2026 ; tests automatiques sans build — voir
[ARCHITECTURE.md § 12](ARCHITECTURE.md#12-audit-de-décembre-2026).

## Lancer en local

Le serveur standard de Python ne gère pas les requêtes HTTP *Range* dont
PMTiles a besoin ; utiliser le serveur fourni (il compresse aussi en gzip, comme
GitHub Pages) :

```
python build/serveur.py 8135
```

puis ouvrir http://localhost:8135

Le service worker sert chaque build d'un bloc depuis son cache : une fois l'appli
ouverte dans un navigateur, un fichier modifié n'apparaît qu'après
`python build/manifeste.py` puis « Recharger » — ou en cochant « Update on reload »
(onglet Application → Service workers des outils de développement).

## Régénérer les données

À faire à chaque changement d'horaires (rentrée, Marché de Noël, service annuel SNCF
de décembre, été) et au plus tard deux semaines avant la fin de validité — l'appli
l'affiche dans « Plus » → « À propos et données », et `verifie.py` la rappelle.

Dans l'ordre :

1. **Réseau CTS + SNCF** (GTFS officiels) :

   ```
   python build/reseau.py --rafraichir
   ```

   Sans `--rafraichir`, le script reprend les fichiers de `build/cache/` (utile en
   développement, jamais pour une vraie mise à jour). `--sans-ter` reconstruit la
   seule CTS. Le script affiche les écarts avec la régénération précédente (lignes
   ou tarifs apparus ou disparus) : les lire, ce sont parfois des anomalies de la
   source.

2. **Données OpenStreetMap** (Overpass ; les serveurs sont souvent saturés, les
   scripts relancent d'eux-mêmes) :

   ```
   python build/rues.py
   python build/commerces.py
   python build/musees.py
   python build/traces.py
   ```

   `musees.py --sans-photos` va plus vite : les photos du relevé précédent sont
   reprises telles quelles, aucune n'est supprimée. `traces.py` garde les relations OSM dans
   `build/cache/osm-*.json` : supprimer ces deux fichiers pour un vrai rafraîchissement.

3. **Fond de carte** (dernier build quotidien Protomaps ; nécessite le binaire
   `pmtiles` dans `build/`, voir l'en-tête du script) :

   ```
   python build/tuiles.py
   ```

4. **Contrôles de cohérence**, puis **numéro de build et liste de précache** :

   ```
   python build/verifie.py
   python build/manifeste.py
   ```

   `verifie.py` doit finir à 0 anomalie. `manifeste.py` est à relancer après **tout**
   changement d'un fichier servi (code, style, données) : c'est lui qui change le
   numéro de build dans `sw.js`, seul signal de mise à jour pour les navigateurs.
   Sans changement de contenu, il ne modifie rien.

Chaque script écrit lui-même sa section de `data/version.json`. Les archives
téléchargées et les réponses Overpass sont mises en cache dans `build/cache/` (non
versionné) ; supprimer ce dossier force un rechargement complet.

Rarement nécessaire : `python build/icones.py` (icônes de l'app, si le motif change).

## Tests

Aucun build. Détails dans [tests/README.md](tests/README.md).

```
node --test "tests/unitaires/*.test.mjs"
python -m unittest discover -s tests/python
node --test --test-concurrency=1 "tests/e2e/*.test.mjs"
node tests/lighthouse.mjs
node tests/blocage.mjs
node tests/comparer.mjs <dossier d'une autre version>
```

Les trois dernières mesurent la performance : Lighthouse seul, temps de blocage du
fil principal, et Lighthouse en passes alternées entre deux versions (la seule
façon de comparer : une passe isolée varie du simple au double).

Tout sauf les deux premières commandes demande `cd tests && npm install && npx playwright
install chromium` (outils de développement, jamais chargés par l'appli).

## Crédits et licences

- Données cartographiques © les contributeurs [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL)
- Horaires, arrêts et tarifs : [GTFS CTS](https://www.cts-strasbourg.eu) via
  [transport.data.gouv.fr](https://transport.data.gouv.fr) (Licence Ouverte 2.0)
- Horaires des trains : [GTFS SNCF](https://transport.data.gouv.fr/datasets/horaires-sncf) (ODbL)
- Descriptions des musées : [data.strasbourg.eu](https://data.strasbourg.eu), jeu
  `lieux_culture` ; photos : Wikimedia Commons, crédit sous chaque photo
- Itinéraires à pied et à vélo : serveur public [Valhalla](https://valhalla.openstreetmap.de)
  de l'association FOSSGIS, et [BRouter](https://brouter.de) en secours, sur les données
  OpenStreetMap — services bénévoles, sans garantie de disponibilité
- Tuiles : [Protomaps](https://protomaps.com) (builds quotidiennes libres)
- Rendu : [MapLibre GL JS](https://maplibre.org) (BSD), [PMTiles](https://github.com/protomaps/PMTiles) (BSD)
- Polices Noto (OFL, voir `assets/glyphs/OFL.txt`)
