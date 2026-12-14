# Strasbourg & Eurométropole — Architecture de l'application

PWA statique (zéro build, pas de Node), consultable **100 % hors ligne** sur smartphone,
avec un **mode en ligne optionnel** qui actualise horaires, tarifs et perturbations en temps réel.
Hébergement : GitHub Pages (compte cristo67000), comme les autres projets — en ligne
depuis le 2026-07-26 sur https://cristo67000.github.io/strasbourg-eurometropole/.

---

## 1. Vue d'ensemble

```
┌─────────────────────────────────────────────────────────────┐
│                     PWA (index.html)                        │
│                                                             │
│  ┌──────────────┐  ┌───────────────┐  ┌─────────────────┐   │
│  │ MapLibre GL  │  │ Moteur        │  │ Panneaux UI     │   │
│  │ (carte 2D/3D)│  │ d'itinéraires │  │ arrêts/musées/  │   │
│  │              │  │ (CSA en JS)   │  │ POI perso       │   │
│  └──────┬───────┘  └───────┬───────┘  └────────┬────────┘   │
│         │                  │                   │            │
│  ┌──────┴──────────────────┴───────────────────┴────────┐   │
│  │              Couche données (data/)                  │   │
│  │  tiles.pmtiles │ gtfs-cts.json │ ter.json │ musees…  │   │
│  └──────────────────────────┬───────────────────────────┘   │
│                             │                               │
│  ┌──────────────────────────┴───────────────────────────┐   │
│  │  Service worker (cache-first) + IndexedDB (POI perso)│   │
│  └──────────────────────────────────────────────────────┘   │
└───────────────┬─────────────────────────────────────────────┘
                │ mode EN LIGNE uniquement
        ┌───────┴────────────────────────────┐
        │ Proxy Cloudflare Worker (gratuit)  │
        │  → API CTS (SIRI Lite, temps réel) │
        │  → API SNCF (Navitia)              │
        └────────────────────────────────────┘
```

Deux régimes de fonctionnement :

| | Hors ligne (défaut) | En ligne (option) |
|---|---|---|
| Carte | Tuiles vectorielles embarquées (PMTiles) | idem (rien à télécharger) |
| Horaires CTS | Horaires théoriques GTFS embarqués | Passages temps réel (SIRI Lite) |
| Trains | Horaires théoriques TER embarqués | Retards / perturbations (API SNCF) |
| Musées | Horaires + tarifs figés au dernier build | Expositions en cours actualisées |
| Itinéraires en transports | Calcul local (algorithme CSA) | idem + prise en compte des retards |
| Itinéraires à pied, à vélo | Ceux déjà gardés ; pas de nouveau calcul | Service de routage public (§ 3.7) |
| Trace GPS, export GPX | Sur l'appareil | idem |

---

## 2. La carte — MapLibre GL JS + PMTiles (et pas Leaflet)

**Décision clé du projet.** Leaflet (utilisé sur les autres projets) affiche des tuiles
*raster* : hors ligne, il faudrait embarquer des centaines de Mo d'images et les noms de
rues seraient des pixels. Ici on passe à :

- **MapLibre GL JS** (~800 Ko, un seul `<script>`, zéro build — même philosophie que Leaflet) ;
- **PMTiles** : tout le fond de carte vectoriel de l'Eurométropole dans **un seul fichier**
  `tiles.pmtiles` (~30–60 Mo pour les 33 communes, zoom 0→15 monde dézoomé + zoom 16/17
  détaillé sur l'EMS). Lecture par requêtes HTTP *Range* (supportées par GitHub Pages)
  et par le service worker une fois en cache.

Ce que ça apporte :

- **Toutes les rues nommées** : les noms sont des données vectorielles, rendus nets à
  n'importe quel zoom, rotation, inclinaison.
- **3D réelle** : couche `fill-extrusion` sur les bâtiments OSM (hauteurs `building:height`
  très bien renseignées sur Strasbourg — cathédrale, Neustadt, institutions européennes).
  Bouton 2D/3D qui incline la caméra à 60°.
- **Mode sombre gratuit** : deux fichiers de style JSON (clair/sombre) sur les mêmes tuiles.

Fabrication du fichier (pipeline local, une commande) :

1. Extrait OSM `alsace-latest.osm.pbf` (Geofabrik), découpé sur la bbox EMS ;
2. **tilemaker** ou **planetiler** (binaires autonomes, pas de Node) → `tiles.pmtiles`
   au schéma OpenMapTiles/Shortbread ;
3. Alternative sans rien installer : extraits sur mesure de **Protomaps** (bbox → .pmtiles).

Glyphes de police et sprites embarqués dans `assets/` (obligatoire hors ligne).

---

## 3. Transports CTS (bus + tram)

### 3.1 Données théoriques (hors ligne) — *réalisé*

Source : **GTFS officiel CTS**, `https://opendata.cts-strasbourg.eu/google_transit.zip`
(référencé sur transport.data.gouv.fr, et non sur data.strasbourg.eu comme supposé
initialement). `build/reseau.py` (d'abord `build/cts.py`, avant la réunion avec la
SNCF au § 4) le transforme en JSON compacts — chiffres du premier relevé, ceux du
relevé courant sont dans `data/version.json` :

- `data/reseau.json` (d'abord `cts-reseau.json`, 50 Ko) — 48 lignes avec couleurs
  officielles et parcours ordonnés, et 569 **stations** obtenues en regroupant les
  1 360 points d'arrêt (le GTFS n'a pas de `parent_station` utilisable : on groupe
  par préfixe d'identifiant `NOM_NN`, puis on fusionne les homonymes à moins de 400 m).
- `data/courses.json` (d'abord `cts-courses.json`, **0,23 Mo**) — la structure
  complète des 47 147 courses, les 121 calendriers et les 574 correspondances à pied.
- `data/cts-tarifs.json` — 30 titres, voir 3.4.

**Modèle « motifs de desserte ».** Une première version stockait, par station, la
liste des minutes de passage : 1,34 Mo, et l'identité des courses était perdue — donc
inexploitable pour un itinéraire. Le modèle retenu part du constat que les 47 147
courses ne dessinent que **255 séquences d'arrêts distinctes** et 2 664 profils
horaires (écarts en minutes depuis le premier arrêt). Une course se réduit alors à un
triplet calendrier / heure de départ / profil, et le fichier sert *à la fois* les
fiches arrêt et le calcul d'itinéraires — six fois plus petit avec strictement plus
d'information. Tout est encodé en varint base 64 (`build/codec.py`, miroir JS dans
`reseau.js`). `build/verifie.py` recompte les arrêts et les courses redécodés et les
compare au GTFS source : 938 788 et 47 147, encodage sans perte.

Détail conservé pour l'exactitude : arrivée et départ diffèrent dans 0,04 % des
arrêts seulement (battements aux terminus, jusqu'à 16 min). Ces écarts sont stockés
à part, en liste éparse, plutôt que de doubler tous les profils.

**Deux écarts par rapport au plan initial, découverts sur les données réelles :**

1. *Pas de `shapes.txt`* dans le GTFS CTS : aucune géométrie de ligne n'est fournie.
   Les tracés viennent donc des relations OpenStreetMap (§ 3.5).
2. *Types de jours irréguliers* : outre Semaine/Samedi/Dimanche, le GTFS contient des
   calendriers `Jeu`, `Mardi`, `Mercredi`, `L`, `D`, `F`… et beaucoup de calendriers
   d'un seul jour. Le raccourci « trois types de jours » prévu au départ aurait été
   faux ; le client applique donc la **vraie résolution GTFS** (plage de validité +
   masque de jours + exceptions `calendar_dates`), soit une quinzaine de lignes de JS.

Conséquence visible et correcte : pendant les travaux d'été 2026, certains arrêts du
centre (Homme de Fer) n'ont de tram qu'en soirée, le jour étant assuré par les lignes
« Remplacement-A/E » et « Remplacement-B/F ». La fiche arrêt l'annonce explicitement
(« reprise à 22:00 ») au lieu de renvoyer au lendemain.

**Période de validité (décembre 2026).** `reseau.py` écrit dans `reseau.json`, pour
chaque réseau, le premier et le dernier jour où une course circule réellement
(`validite`), avec la date de publication du fichier relevée au téléchargement. Le
client en tire quatre états — avant, ok, bientôt (14 jours), périmé
(`Reseau.etatValidite`) — affichés dans les fiches, l'itinéraire et « À propos »
(§ 12). Calculé sur les jours desservis et non sur les bornes des calendriers : un
calendrier peut courir jusqu'au dimanche sans qu'aucune course ne roule ce jour-là.

**Piège de structure, décembre 2026.** Le fichier CTS du 11/12/2026 a gagné deux
colonnes dans `stops.txt` (`location_type`, toujours 0, et `parent_station`, vide).
Le script choisissait sa branche — « arrêts à plat » (CTS) ou « gares et quais »
(SNCF) — sur la *présence* de la colonne : il a pris la branche SNCF, n'a gardé
aucune station CTS, et s'est terminé sans erreur. La branche se choisit maintenant
sur le *contenu* (au moins une ligne `location_type=1`), et un réseau sans station
arrête le script.

**Piège de calendrier, automne 2026.** Le fichier publié en juillet retirait le
service normal des trams pendant les vacances de la Toussaint et le Marché de Noël
(exceptions de type 2) sans contenir le service de remplacement, publié plus tard.
L'appli a donc montré des jours sans tram alors que les données étaient « valides
jusqu'en janvier ». La date de fin ne suffit pas : `verifie.py` contrôle désormais,
jour par jour sur 30 jours, que chaque réseau et chaque ligne de tram a des courses.

### 3.2 Temps réel (en ligne) — *réalisé côté code, non vérifié en conditions réelles*

L'API temps réel CTS (`api.cts-strasbourg.eu`, SIRI Lite : `stop-monitoring`,
`general-message`) et l'API SNCF (Navitia, `api.sncf.com`) exigent chacune un
**token**. Un site statique ne peut pas embarquer un secret → **`worker/index.js`**,
un Worker Cloudflare (offre gratuite suffisante) qui :

- garde les deux tokens côté serveur (`wrangler secret put`, jamais dans le dépôt),
- ajoute les en-têtes CORS,
- met en cache les réponses à l'edge (30 s passages, 120 s perturbations),
- ne relaie que trois endpoints en lecture (`/cts/passages`, `/cts/perturbations`,
  `/sncf/passages`) — aucune écriture possible vers CTS ou SNCF.

Client (**`temps-reel.js`**) : le panneau « Mode en ligne » (dans « Plus ») permet de
coller l'URL du Worker déployé (stockée en `localStorage`, jamais ailleurs). La
politique de sécurité de la page n'autorisait d'abord que `connect-src 'self'` : le
navigateur bloquait donc tout appel au Worker, et le panneau disait « injoignable »
quoi qu'on fasse. Elle autorise maintenant `https://*.workers.dev`, et le panneau
refuse à la saisie toute autre adresse (un domaine personnalisé devra être ajouté à
la directive). Tant qu'aucune
URL n'est configurée — ou que le Worker ne répond pas dans les 4 s (`AbortController`)
— l'app se comporte **exactement** comme en phase 6 : uniquement les horaires
théoriques déjà calculés par `transports.js`. Quand une réponse arrive à temps, elle
remplace en place le contenu théorique déjà affiché (repérage par nœud DOM toujours
attaché — `Node.isConnected` —, pas de mécanisme d'annulation de fetch nécessaire) et
affiche un badge « ● Temps réel ».

Pour cibler le bon arrêt/gare côté CTS/SNCF, `build/reseau.py` a été étendu (phase 7)
pour conserver, par station, les identifiants bruts du GTFS d'origine (`stop_code`
CTS type `10A`, ou id `StopArea:OCE…` SNCF) dans un 7ᵉ champ du tableau station —
c'était disponible en mémoire pendant la construction, mais jusque-là jeté après le
regroupement en stations logiques.

**Non vérifié en conditions réelles, faute de token au moment de l'écriture** (voir
`worker/README.md`) : le format exact des réponses SIRI Lite et Navitia a été suivi
au plus près de la spécification officielle (`api.cts-strasbourg.eu/v1/swagger.json`
récupérée et lue en détail, documentation Navitia), mais seule une vraie requête avec
un vrai token le confirmera. Si un champ diffère, la correction se limite à
`worker/index.js` — le contrat exposé au client (`{ligne, destination, heure}` /
`{ligne, destination, theorique, estime, retard}`) ne change pas.

**Non fait à cette phase** : les expositions en cours (§ 5). Aucun jeu de données
ouvert correspondant n'a été trouvé sur data.strasbourg.eu au moment de la recherche
(catalogue complet des 398 jeux passé en revue par mots-clés — seul `lieux_culture`,
déjà utilisé en phase 4, s'en approche, et il ne contient aucun horaire ni agenda).
`build/expositions.py` n'a donc pas été écrit plutôt que de fabriquer une donnée
absente — cohérent avec la règle du projet de ne jamais afficher une information
qu'on ne peut vérifier (§ 5). À reconsidérer si une source fiable apparaît (OpenAgenda
d'un musée en particulier, par exemple).

### 3.3 Itinéraires porte-à-porte (hors ligne) — *réalisé*

Moteur maison en JS (`itineraires.js`), algorithme **CSA (Connection Scan Algorithm)** —
beaucoup plus simple que RAPTOR et largement assez rapide à l'échelle d'un réseau urbain.

Écart par rapport au plan : **aucun fichier de connexions n'est livré**. Les 891 641
connexions du réseau seraient trop lourdes ; elles sont **reconstruites à la demande**
depuis les motifs (§ 3.1), pour la seule fenêtre utile. Mesuré : 30 000 connexions
construites et triées en 17 ms, trois solutions en 20 ms au total.

1. Départ = position GPS, arrêt ou adresse ; arrêts accessibles à pied dans un rayon
   de 900 m (4,5 km/h, détour × 1,3).
2. Les connexions couvrent **veille / jour / lendemain** : une course codée à 25:30
   la veille circule à 01:30 aujourd'hui, et un itinéraire de nuit doit la voir.
3. Battement de 2 min pour changer de véhicule ; une correspondance à pied (574 paires
   d'arrêts à moins de 400 m, précalculées) tient lieu de battement.
4. Trois variantes par recherche, obtenues en **excluant la course** du premier
   véhicule — et non une plage horaire, sinon on propose le même tram pris deux
   arrêts plus loin.

Deux corrections issues des essais, à conserver en tête : le CSA minimise l'heure
d'arrivée *station par station*, ce qui peut conseiller de longues marches sans gain
réel. D'où (a) une **égalité tranchée en faveur de moins de marche**, et (b) un
**recalage du point de montée** le plus en amont possible sur la même course. Sans
cela l'app conseillait onze minutes de marche pour prendre un tram qui passait de
toute façon à l'arrêt de départ.

La géolocalisation reste **100 % locale** (même principe que vos autres apps — jamais
envoyée). Une seule exception, décidée en décembre 2026 et décrite au § 3.7 : le
départ et l'arrivée d'un itinéraire **à pied ou à vélo**, envoyés à un service de
routage quand l'utilisateur appuie sur « Calculer ».

### 3.4 Tarifs (hors ligne) — *réalisé, non prévu au départ*

Bonne surprise : le GTFS CTS embarque **GTFS-Fares v2** (`fare_products`,
`rider_categories`, `fare_media`). Les 30 titres — de l'aller simple à 1,90 € aux
abonnements par quotient familial — sont donc consultables hors ligne, avec le support
(BSC, Badgéo, Appli) et la catégorie de voyageur. Un avertissement invite à vérifier
auprès de la CTS avant achat, les grilles évoluant entre deux régénérations.

### 3.5 Tracés des lignes — *réalisé*

Faute de `shapes.txt`, `build/traces.py` reconstruit la géométrie depuis les
139 relations OSM `type=route` de l'opérateur (attention : OSM utilise
`operator="Compagnie des Transports Strasbourgeois"`, jamais « CTS »). Traitement :

1. assemblage des tronçons bout à bout, avec réorientation (le tram A donne une
   polyligne continue de 14,74 km à partir de 126 tronçons — longueur exacte) ;
2. simplification Douglas-Peucker à 3 m, soit ~3 px au zoom 17 ;
3. élimination des variantes redondantes — les deux sens se superposent — par
   couverture spatiale, en conservant les antennes.

Depuis décembre 2026 le GTFS CTS fournit `shapes.txt` (203 tracés). Les tracés OSM
sont conservés pour l'instant : passer aux tracés officiels est une évolution
possible, pas une correction.

**Piège, décembre 2026.** `traces.py` lisait les couleurs dans `cts-reseau.json`,
fichier supprimé à la réunion des réseaux (§ 4). Ne le trouvant pas, il peignait
tous les tracés en gris, avec un simple message. Personne ne l'a vu, les tracés
n'ayant pas été régénérés entre-temps. Il lit maintenant `reseau.json`, s'arrête
s'il manque, et `verifie.py` contrôle que chaque tracé porte la couleur de sa ligne.

Résultat (premier relevé) : 57 polylignes, 5 455 points, **110 Ko** pour les 48 lignes. Les tracés
suivent les voies réelles, ce qui est très supérieur à des segments droits entre arrêts.
Seules les 2 lignes de substitution temporaires n'ont pas de tracé (absentes d'OSM).

### 3.6 Icônes tram/bus et fiche « lignes et directions » — *réalisé*

Distinction visuelle immédiate tram/bus, demandée après coup. Toutes les données
nécessaires étaient déjà présentes (aucune API supplémentaire) :

- **type de ligne** : `ligne.type` (GTFS `route_type`, 0 = tram, 3 = bus) — déjà utilisé
  par `modeStation()` pour colorer les pastilles, étendu pour détecter le cas
  **« mixte »** (arrêt desservi par au moins une ligne de chaque, ex. Aristide Briand,
  Jean Jaurès) resté non distingué jusqu'ici (un arrêt tram+bus s'affichait comme tram).
- **directions et arrêt suivant** : `ligne.parcours` (déjà utilisé par la fiche ligne)
  donne, par ligne, la liste ordonnée des arrêts pour chaque tracé canonique — chercher
  la position de la station dans chaque tracé donne directement le terminus (premier
  élément du couple) et l'arrêt suivant (position + 1), sans nouveau calcul ni fichier.

Icônes dessinées **au canvas à l'exécution** (pastille + emoji 🚊/🚌), pas d'asset à
précacher : cohérent avec le principe zéro-build du projet. L'icône « mixte » est une
pilule à deux moitiés (rouge tram, bleu bus) plutôt qu'un pictogramme composite, pour
qu'un simple coup d'œil montre les deux modes sans avoir à lire une légende. Posées en
couche `symbol` séparée des pastilles `circle` existantes (gardées à tous les zooms
pour rester visibles dézoomé), visible à partir du zoom 13 seulement.

Deux ajustements faits en cours de route :

1. **Directions montrées = tracés canoniques, pas toutes les variantes horaires.**
   Une première version listait, par ligne, toutes les destinations réellement vues
   dans les motifs horaires — jusqu'à 5 pour une ligne à renforts de pointe (ex. tram A
   à Homme de Fer : Étoile Bourse / Graffenstaden / Parc des Sports Zénith). Bruyant et
   incohérent avec le reste de l'app. Basculé sur `ligne.parcours`, qui donne les
   2 sens attendus (jusqu'à 4 pour une ligne à branches) — la même donnée déjà affichée
   par la fiche ligne. Limite héritée, non corrigée ici (hors périmètre) : pour
   certaines lignes, `parcours` ne porte qu'un tracé complet et un ou plusieurs tracés
   partiels pour l'autre sens (ex. ligne B vers Hoenheim Gare, 12 arrêts seulement) —
   déjà le cas dans la fiche ligne avant cette phase, donc pas un écart introduit ici,
   mais à reconsidérer si `build/reseau.py` est retouché un jour.
2. **Bug latent corrigé en testant** : `Transports.ajouterCouches()` ne posait ses
   couches qu'après un test `!Reseau.stations` cru garant que les données étaient
   chargées — en réalité un test que l'*accesseur* existe, toujours vrai. Si
   l'évènement `styledata` survient avant la fin du fetch de `reseau.json` (observé de
   façon fiable dans l'environnement de test headless, possible en conditions réelles
   sur réseau lent), `geojsonStations()` levait une exception après l'ajout de la seule
   source `cts-traces`, et le garde-fou anti-doublon bloquait alors tout nouvel essai
   pour le reste de la session — carte sans arrêts CTS, sans message d'erreur visible.
   Corrigé avec un accesseur dédié `Reseau.reseauPret()` qui vérifie les données
   elles-mêmes.

### 3.7 Itinéraires à pied et à vélo, trace GPS — *réalisé (décembre 2026)*

Le panneau « Itinéraire » a trois modes : **Transports** (§ 3.3, inchangé, par
défaut), **À pied**, **À vélo**. Le dernier mode utilisé est repris à l'ouverture
suivante. S'y ajoutent l'export GPX de l'itinéraire calculé et l'enregistrement du
trajet réellement parcouru (trace GPS).

**Repris de l'appli Soest** (`C:\…\soest`, `itineraires.js` et `navigation.js`) :
le serveur public Valhalla pour le vélo, le décodage de sa polyligne, la feuille de
route en français, l'itinéraire gardé en IndexedDB pour être revu sans réseau,
l'écriture GPX, la trace par `watchPosition` avec écran maintenu allumé.
**Non repris** : le calcul piéton sur l'appareil (graphe OpenStreetMap embarqué,
`routage.js` + `build/pieton.py`). L'emprise de Strasbourg est quatre fois celle
de Soest et bien plus dense : plusieurs Mo de plus à la première visite, que
l'audit venait de ramener à 4,7 Mo, et un script de build de plus. Décision de
l'utilisateur (14/12/2026) : tout en ligne. Le graphe embarqué reste une évolution
possible ; `Trajets.calculer` est le seul point à changer. Non repris non plus : le
guidage pas à pas, la voiture, le recalcul en route.

**Service de routage.** Aucun build, aucune clé :

| | Valhalla (principal) | BRouter (secours) |
|---|---|---|
| Serveur | `valhalla1.openstreetmap.de`, association FOSSGIS | `brouter.de` |
| À pied | `costing: pedestrian` | profil `hiking-mountain` |
| À vélo | `costing: bicycle`, `bicycle_type: Hybrid`, `use_roads: 0.1` | profil `trekking` |
| Requête | POST, points dans le corps | GET, points dans l'adresse (seule forme acceptée) |
| Réponse | tracé, distance, durée, étapes en français | tracé avec altitude, distance |

`use_roads` va de 0 (rester sur pistes et voies cyclables) à 1 (à l'aise parmi les
voitures), 0,5 par défaut : c'est le réglage qui fait « privilégier les pistes et
bandes cyclables ». BRouter ne sert que si Valhalla est injoignable, en erreur ou
muet pendant 12 s — pas quand Valhalla répond « aucun chemin », qui est une réponse.
Sa durée à vélo suppose 22 km/h en ville : elle est recalculée à 15 km/h (4,7 km/h
à pied) ; il ne fournit pas de feuille de route.

**Limites, à connaître.** Ce sont des serveurs de démonstration tenus par des
bénévoles : aucune garantie de disponibilité, usage raisonnable exigé (limitation
de débit côté serveur). Valhalla demande aux applis publiées de s'annoncer par un
en-tête `X-Client-Id` (fait : le nom du site, identique pour tous) et de le
signaler dans ses discussions GitHub (fait le 14/12/2026, pour un essai en usage
personnel : `valhalla/valhalla`, discussion 6601 — à compléter là-bas avant toute
diffusion plus large). Pas
d'itinéraire sans réseau, sauf ceux déjà gardés. Les données sont celles
d'OpenStreetMap chez le serveur, pas celles du fond de carte embarqué : un écart de
quelques semaines est possible. Durées indicatives.

**Conditions d'usage des serveurs FOSSGIS** (fossgis.de, « Nutzungsbedingungen »,
lues le 14/12/2026 ; elles valent pour `valhalla1.openstreetmap.de`) :

| Exigence | État |
|---|---|
| Une requête par seconde et par utilisateur au plus (100 par seconde pour tous les utilisateurs du serveur réunis) | Respecté : une requête par appui, bouton neutralisé pendant le calcul |
| Origine annoncée (HTTP Referrer) | Fait (`referrerPolicy: origin`) — une première version l'effaçait, à tort |
| Crédit OpenStreetMap et lien `openstreetmap.org/fixthemap` | Fait, dans « À propos » |
| **Adresse électronique de l'exploitant facile à trouver sur le site** | **Non fait : à décider par le propriétaire** (aucune adresse n'est publiée aujourd'hui) |
| Adresses des services non codées en dur (recommandation) | Non suivi : une constante dans `trajets.js`, corrigée par une mise à jour de l'appli |
| « Les sites à fort trafic ne sont en général pas autorisés » ; usage commercial seulement s'il est accessoire | Vrai tant que l'appli reste confidentielle |

Conséquence : ce serveur convient à une appli personnelle ou à petite audience.
**Pour une appli diffusée largement, il faut un autre moteur** — une instance
Valhalla à soi (même API : seule l'adresse change), un service à clé derrière le
Worker Cloudflare du § 3.2, ou le graphe embarqué de Soest pour la marche. BRouter
ne publie pas de conditions équivalentes ; il reste un secours, pas un socle.

**Confidentialité : la seule exception à « rien ne sort de l'appareil ».** Elle est
bornée par le code et vérifiée par des tests :

- rien ne part sans un appui sur « Calculer » — le calcul automatique dès que
  départ et arrivée sont connus (§ 12) ne vaut que pour les transports ; sinon
  « M'y rendre » depuis une fiche aurait envoyé la position sans un geste ;
- le serveur reçoit deux points arrondis à 5 décimales (un mètre) et un profil :
  ni nom de lieu, ni identifiant, ni cookie (`credentials: omit`). Le nom du site
  est annoncé (`referrerPolicy: origin`, en-tête `X-Client-Id`), comme l'exige le
  serveur — c'est l'appli qui s'identifie, pas l'utilisateur ;
- la phrase qui le dit est affichée dans le panneau **avant** l'appui, et reprise
  dans « À propos » ;
- `connect-src` n'autorise que ces deux serveurs de plus ; un test compare la
  directive aux adresses écrites dans `trajets.js` ;
- la trace GPS, elle, ne sort jamais : `traces.js` ne fait aucun appel réseau.

**Point sur la carte.** Départ et destination peuvent être un lieu de la recherche,
la position, ou un point de la carte : bouton 📍, la fiche se ferme, un **viseur
fixe** apparaît au centre, on déplace la carte dessous puis « Choisir ce point »
(`Carte.choisirPoint`). Préféré au toucher : le doigt cache le point visé, et un
toucher ouvre déjà la fiche de l'arrêt, du musée ou du commerce qui se trouve là.

**Tracé.** Source `trajet-doux`, distincte de celle des transports (`trajet`) : la
fiche occupe 56 % de l'écran, il faut pouvoir la fermer et garder le tracé — celui
des transports s'efface à la fermeture, celui-ci reste jusqu'à « Effacer le tracé »,
un autre calcul ou un changement de mode. `Carte.cadrer` cadre dans la partie de la
carte que la barre et la fiche ne recouvrent pas.

**Export GPX** (`Outils.gpx`) : GPX 1.1 à une trace `<trk>`, le format le plus
largement relu ; `<type>` `walking` ou `cycling` ; altitude et heure par point quand
on les a. « Exporter en GPX » télécharge le fichier ; « Partager » n'apparaît que là
où le navigateur sait passer un fichier à une autre appli (`navigator.canShare`) —
sur iPhone, c'est le chemin sûr vers Fichiers ou une appli de randonnée.

**Trace GPS** (`traces.js`) : bouton ● de la carte (ou « Plus » → « Trace GPS »),
« Démarrer » / « Arrêter et enregistrer », puis export. Pendant l'enregistrement, un
chip rouge « ● Trace · 1,2 km » reste dans la barre. Stockage IndexedDB
(`strasbourg-traces`), jamais transmis.

- Un relevé n'entre dans la trace que s'il est précis (≤ 50 m), à plus de 4 m du
  précédent (et de la moitié de sa propre imprécision : à l'arrêt, le GPS
  « tremble » et allongerait la distance) et pas à plus de 180 km/h (saut du GPS).
- **Un navigateur ne relève pas la position écran éteint ni en arrière-plan** : le
  panneau le dit, et l'écran est tenu allumé (`navigator.wakeLock`, repris au retour
  au premier plan). C'est la limite principale face à une appli native.
- La trace en cours est écrite dans IndexedDB à chaque point pour les 30 premiers,
  puis toutes les 20 s. Si le système ferme la page, la trace est retrouvée à la
  réouverture, marquée « (interrompue) ».

**Pièges rencontrés.**

- *Écrire dans IndexedDB pendant `pagehide` ne suffit pas* : dans les essais,
  l'écriture lancée à la fermeture de la page n'était pas retrouvée au rechargement.
  D'où l'écriture au fil de l'eau ; `pagehide` reste un filet, pas le mécanisme.
- *Nos couches arrivaient sous les lignes de tram.* Les couches du réseau attendent
  le chargement des horaires et se posent donc après les nôtres : le tracé
  disparaissait sous un tram empruntant la même rue. Dès qu'elles sont là, on
  repasse une fois au-dessus (`moveLayer`), drapeau remis à zéro à chaque
  reconstruction du style.
- *« 999,6 m » s'affichait « 1000 m »* : arrondir avant de choisir l'unité.
- *Le filtre anti-saut rejetait les déplacements des tests*, simulés en quelques
  millisecondes : un test de trace doit laisser passer le temps d'un vrai pas.
- *Un nom accessible qui contient « Arrivée »* aurait fait désigner deux contrôles
  par `getByLabel('Arrivée')` : les boutons 📍 s'appellent « Choisir le point de
  départ / la destination sur la carte ».

**Non vérifié** : sur un iPhone et un téléphone Android réels (tout a été essayé
dans Chromium, téléphone simulé) — voir la marche à suivre dans la pull request.

---

## 4. Trains SNCF — *réalisé (hors ligne)*

Écart heureux par rapport au plan initial : le flux **GTFS national de la SNCF**
(`Export_OpenData_SNCF_GTFS_NewTripId.zip`, mis à jour quotidiennement, ~5 Mo compressé)
suffit — inutile d'aller chercher un flux TER dédié. `build/reseau.py` le filtre à
l'emprise des tuiles (30 gares : Strasbourg, Entzheim-Aéroport, Vendenheim, Geispolsheim,
La Wantzenau, Molsheim, Kehl…) et l'assemble **dans le même fichier** que la CTS.

Conséquence directe : le moteur d'itinéraires (§ 3.3) enchaîne tram et train sans code
spécifique. Vérifié : Homme de Fer → aéroport d'Entzheim en 28 min (tram D + TER),
correspondance à pied de 2 min entre « Gare Centrale » (nom CTS) et « Strasbourg »
(nom SNCF) — les deux stations ne sont **volontairement pas fusionnées**, seules les
574+ correspondances à pied les relient.

Deux subtilités du flux national, réglées dans le pipeline :

- Il contient ~9 500 calendriers dont l'écrasante majorité ne concerne aucune course
  retenue (services d'autres régions) : on ne garde que ceux réellement référencés,
  ce qui fait chuter `courses.json` de 0,88 Mo à 0,31 Mo pour les deux réseaux réunis.
- Une course SNCF peut continuer hors de l'emprise (train vers Paris, Bâle, Nancy…) :
  son terminus réel est conservé comme destination affichée même s'il est hors zone, et
  son dernier arrêt dans l'emprise reste listé comme un départ légitime. Un premier
  essai confondait ce cas avec un simple trou au milieu du parcours (une gare non
  desservie entre deux arrêts retenus) et affichait de faux départs « vers Strasbourg »
  à la gare de Strasbourg elle-même — corrigé par `verifie.py`, qui aurait dû le
  détecter d'emblée (ajouté depuis : un motif à une seule station n'est légitime que
  s'il est marqué tronqué).
- Tarifs : aucun n'est publié pour la SNCF (contrairement à la CTS, § 3.4). Un lien
  vers sncf-connect.com est affiché plutôt qu'un prix approximatif.

Non fait : le mode en ligne (Navitia, retards temps réel) reste prévu en phase 7.

---

## 5. Musées et lieux culturels — *réalisé (hors expositions, en ligne)*

Écart par rapport au plan : **pas de curation manuelle**, mais un croisement de trois
sources ouvertes, chacune pour ce qu'elle sait faire (`build/musees.py`). Un jeu
100 % « à la main » aurait exigé de collecter et tenir à jour 33 grilles d'horaires ;
ici elles sont relevées, datées, et régénérables en une commande.

- **OpenStreetMap** — seule source à porter des horaires exploitables
  (`opening_hours` en syntaxe normalisée) pour toute l'agglomération, Kehl comprise,
  plus l'indication payant/gratuit et l'accessibilité fauteuil.
- **data.strasbourg.eu** (jeu `lieux_culture`, 362 fiches) — description officielle en
  français et lien vers la fiche de la Ville. **Ne contient aucun horaire** (`periods`
  vide sur les 362 fiches) : à découvrir avant de s'appuyer dessus pour les horaires.
- **Wikidata / Wikimedia Commons** — une photo *uniquement* quand la propriété P18 la
  rattache explicitement au lieu (jamais de rapprochement par nom sur Commons, qui
  produit des faux positifs — même piège que le projet châteaux).

Le rapprochement OSM ↔ fiche officielle se fait par nom **et** proximité (< 250 m) :
la proximité seule ne suffit pas, plusieurs lieux culturels partagent une adresse
(le palais Rohan héberge trois musées).

Résultat : **33 lieux**, 22 avec horaires, 17 avec description, 12 avec photo — 23 Ko
de données + 0,9 Mo de photos WebP. Aucun tarif n'est publié nulle part dans les
sources croisées : plutôt que d'en inventer un, la fiche affiche seulement un lien
vers l'établissement.

Le badge **« Ouvert / Fermé / Horaires à vérifier »** est calculé côté client
(`horaires.js` depuis décembre 2026, d'abord dans `musees.js`) sur un sous-ensemble volontairement restreint de la syntaxe
`opening_hours` (jours, plages horaires, `PH`, `24/7`) ; dès qu'une règle en sort
(mois, n-ième dimanche, vacances scolaires `SH`, commentaire entre guillemets), le
calcul renonce et affiche l'horaire brut plutôt que d'annoncer un état faux. Inclut
le calcul des jours fériés d'Alsace-Moselle (Vendredi saint et 26 décembre en plus
des onze jours fériés nationaux), via l'algorithme de Meeus pour Pâques.

Chaque fiche liste les stations proches (issues de `reseau.js`, § 3-4) et propose
« M'y rendre », qui préremplit le formulaire d'itinéraire (§ 3.3).

Reste à faire : les expositions en cours (en ligne, agenda `data.strasbourg.eu`,
phase 7).

### 5.1 Commerces et services (restaurants, cafés, bars, bureaux de poste,
    librairies, médiathèques, pharmacies, épiceries bio) — *réalisé*

Deux mécanismes cohabitent, selon que la catégorie est déjà affichée par le fond de
carte ou non — vérifié par introspection avant de choisir, pour chaque nouvelle
catégorie, plutôt que de supposer :

- **Restaurants/cafés/bars/postes/librairies/médiathèques** : déjà des points visibles
  de la couche `pois` du style Protomaps (§ 2), mais **sans horaires ni site web** (le
  fond de carte ne porte que `name`/`kind`). `commerces.js` **rend cliquables les
  points déjà visibles** : au clic sur `pois` filtrée à ces 6 genres, il cherche le
  lieu le plus proche (< 40 m) dans un jeu de données dédié (`build/commerces.py`,
  Overpass) et ouvre la fiche.
- **Pharmacies/épiceries bio** : *absentes* du fond de carte — vérifié avant d'écrire
  la couche : `pharmacy` existe comme genre dans les tuiles mais sans icône dans le
  jeu de sprites (`assets/sprites/v4/*.json` ne le liste pas), et « organic » n'existe
  purement et simplement pas comme genre Protomaps. `commerces.js` leur ajoute donc sa
  propre couche de marqueurs (source+couches `commerces-dedies-*`), icônes dessinées au
  canvas comme les pictogrammes tram/bus (§ 3.6) — pastille verte 💊 pour les
  pharmacies, brune 🌱 pour les épiceries bio.

Dans les deux cas, même détail (Overpass, `build/commerces.py` — seule source ouverte
à porter `opening_hours`/`website` pour ces catégories, même choix que pour les
musées § 5) et même fiche, avec l'état d'ouverture (`Musees.etatOuverture`, réutilisé
tel quel plutôt que dupliqué) et le lien vers le site s'il existe.

**Épicerie bio — piège de tagging repéré en vérifiant sur de vraies données avant
d'écrire la requête définitive** : `shop=organic`/`shop=health_food` (l'hypothèse de
départ) ne renvoyaient qu'un seul lieu sur toute l'agglomération. Les vraies enseignes
bio (Biocoop, La Maison Vitale, Naturalia, Satoriz…) sont taguées `shop=supermarket`
ou `shop=convenience` **+ `organic=only`** — un tag composé, pas une valeur de `shop`
dédiée. Piège inverse à éviter : `organic=yes` (« vend aussi du bio », porté par Lidl,
Aldi, Auchan, Grand Frais, Kaufland…) n'est **pas** une épicerie bio — seul
`organic=only` l'est. Résultat : 25 lieux, incluant les deux enseignes citées par
l'utilisateur comme exemples.

**Horaires résumés en français** (`Musees.resume`, ajouté à la même fonction de
décodage `opening_hours` que `etatOuverture` — un seul parseur, deux sorties) : plutôt
que le seul texte brut OSM, la fiche affiche une ligne par plage, ex. « Du mardi au
samedi : de 14h à 20h » pour `Tu-Sa 14:00-20:00`. Repli sur l'horaire brut si la
syntaxe dépasse le sous-ensemble reconnu (vacances scolaires `SH`, dates absolues,
horaires ouverts `11:30+`, numéros de semaine, commentaire entre guillemets) — même
principe que partout ailleurs dans le projet : ne rien reformuler qu'on ne sait pas
interpréter correctement.

Le sous-ensemble reconnu couvre aussi les **plages de mois** (`Jul-Aug 13:00-18:00` :
horaires d'été/hiver, très courant sur les équipements municipaux — bibliothèques,
médiathèques, bureaux de poste) — ajouté après coup : le premier jet renonçait dès
qu'un mois apparaissait, ce qui repliait sur le texte brut *toute* une médiathèque dès
qu'une seule de ses règles avait un horaire saisonnier. Piège rencontré en l'écrivant :
plusieurs fiches OSM réelles enchaînent deux règles par une simple **virgule** au lieu
du point-virgule attendu par la spec (`Jul-Aug Tu-Fr 13:00-18:00, Jul-Aug Sa
10:00-12:00,14:00-18:00`, ou côté bars/restaurants de nuit `Su-Th 17:00-03:00, Fr,Sa
17:00-05:00`) — une virgule ne vaut césure de règle que si elle suit un horaire
`HH:MM` **et** précède un nouveau mois/jour, jamais à l'intérieur d'une liste comme
`Fr,Sa` (repérage par lookbehind/lookahead ciblés, pas une réécriture générale de
l'analyseur). Testé sur les 920 lieux du jeu de données : 840 (91 %) obtiennent un
résumé, 0 sortie mal formée, le reste (dates d'exception, horaires ouverts, semaines)
replie correctement sur le brut.

Résultat : **1 770 lieux** (1 094 restaurants, 183 cafés, 155 bars, 75 bureaux de
poste, 38 librairies, 45 médiathèques, 155 pharmacies, 25 épiceries bio), 1 030 avec
horaires, 721 avec site web, 860 avec description, 340 Ko. Si le rapprochement échoue
(lieu disparu du relevé le plus récent, ou absent du fond de carte à moins de 40 m —
seulement pour les 6 premières catégories, sans objet pour pharmacies/épiceries bio
qui ont leurs propres marqueurs), la fiche l'indique honnêtement plutôt que de rester
muette.

**Description courte** (`description(tags, cat)` dans `build/commerces.py`) : jamais
inventée, tirée du tag OSM `description` s'il existe, sinon de `cuisine` traduit en
français pour les restaurants/cafés/bars (dictionnaire d'une quarantaine de valeurs
courantes, ex. `kebab` → « Cuisine : kebab » ; une valeur absente du dictionnaire
s'affiche telle quelle plutôt que de disparaître), sinon de `operator` pour les
bureaux de poste/médiathèques (« La Poste », « Eurométropole de Strasbourg »…).
Beaucoup de lieux n'ont aucun de ces trois tags : pas de description affichée plutôt
qu'une phrase générique inventée.

**Trois bugs réels trouvés en re-vérifiant sur de vraies fiches** (l'utilisateur a
signalé « Le Cul-Terreux » affiché de 17h à *25h*, puis demandé de revérifier
l'horaire d'un bureau de poste) :

1. OSM autorise une heure de fin au-delà de 24:00 pour dire « jusqu'au lendemain
   matin » sans règle séparée (`17:00-25:00` = jusqu'à 1 h) — très répandu chez les
   bars/restaurants de nuit, jamais rencontré chez les musées jusqu'ici. `texteHeure()`
   affichait la valeur brute ; ramenée à la plage 0-23 (`% 24`).
2. Plus grave : `etatOuverture()` ne recalculait jamais les horaires de la **veille**.
   Un bar ouvert jusqu'à 1 h semblait « fermé, ouvre à 12h » entre minuit et sa vraie
   fermeture, faute de reconsidérer la règle du jour précédent qui déborde sur
   aujourd'hui. Corrigé en calculant aussi les intervalles d'hier et en vérifiant si
   « maintenant + 24 h » y tombe. Le même calcul servait aussi, par erreur, à annoncer
   « ouvert 24 h/24 » pour *toute* plage franchissant minuit (pas seulement une vraie
   plage de 24 h) — corrigé en comparant la durée réelle de la plage, pas seulement son
   heure de fin. Testé sur le jeu de données complet (921 lieux à horaires) : plus
   aucun crash, comportement revérifié aux limites (23 h, 00h30, 01h30, jour sans
   règle) sans régression sur les musées ni sur le vrai `24/7`.
3. Troisième trouvé en vérifiant l'horaire du bureau de poste « Strasbourg
   22 Novembre » (à la demande) : sa fiche OSM traîne des exceptions à date absolue
   de 2024 (`2024 Jul 19,2024 Jul 26 ...; 2024 May 20 off`), jamais nettoyées après
   coup — l'analyseur renonçait pour tout le champ dès qu'il en voyait une, même
   pour une exception qui ne peut plus jamais se produire. `analyserRegles()` ignore
   désormais une exception à date absolue si **toutes** les années qu'elle cite sont
   déjà passées (comparaison uniquement sur l'année, volontairement grossière mais
   sûre) ; une exception de l'année en cours ou future fait toujours renoncer comme
   avant, par prudence. Passé de 840/920 à 893/921 lieux résumés sur ce seul
   correctif ; 1003/1030 (97 %) au final avec pharmacies et épiceries bio incluses.

**Quatrième défaut, trouvé par l'audit de décembre 2026 : les règles s'additionnaient.**
Dans la syntaxe OSM, une règle séparée par « ; » *remplace* les précédentes pour les
jours qu'elle vise (`Mo-Sa 09:30-00:00; We 13:30-00:00` : le mercredi, seulement à
partir de 13 h 30) ; seule une règle introduite par une virgule s'ajoute. L'analyseur
additionnait tout et annonçait ouvert un lieu encore fermé (35 lieux concernés). Mais
appliquer la norme à la lettre serait faux dans l'autre sens : beaucoup de fiches
écrivent `Mo-Sa 12:00-14:30; Tu-Th 19:00-22:00` pour dire « midi *et* soir ». La
règle retenue (`Horaires.intervalles`) :

- la nouvelle règle recouvre en partie les horaires déjà posés pour ce jour : elle
  les corrige, on remplace — la norme et l'intention concordent ;
- elle porte sur un tout autre moment de la journée : la norme dit « remplace », le
  bon sens dit « ajoute » — on ne conclut pas, la fiche affiche « Horaires à
  vérifier » et le résumé règle par règle, qui reste exact ;
- une règle plus précise (jours fériés, ou mois quand la précédente n'en a pas)
  remplace toujours.

Résultat sur les 1 052 lieux à horaires : 17 passent à « à vérifier » certains jours,
aucun n'est plus annoncé ouvert à tort par addition. Dans le même mouvement : plus
d'expression régulière à « lookbehind » (les Safari d'avant 16.4 refusaient de les
compiler, toute fiche à horaires échouait) ; jours fériés du Bade-Wurtemberg pour
les lieux situés en Allemagne (champ `pays: "DE"`, posé par le build d'après le
tracé de la frontière relevé dans OSM — le Rhin n'est pas un méridien, et tous les
miroirs Overpass ne servent pas les requêtes « par pays »).

**Liens de sites web.** Trois fiches OSM portaient une adresse sans protocole
(`www.…`) ou amputée (`https//…`) : dans l'appli, un lien relatif, donc cassé.
`build/commerces.py` répare l'évident, écarte et signale le reste ; côté client,
`Outils.lienExterne` ne crée un lien que pour une adresse `http(s)`.

**Corrections manuelles ponctuelles** (`EXCLUS_MANUELLEMENT`/`CORRECTIFS_HORAIRES`
dans `build/commerces.py`, appliquées après le fetch Overpass et documentées en
commentaire — pas de modification silencieuse du jeu de données) : un doublon exact
signalé par l'utilisateur (« Médiathèque Jeunesse Olympe de Gouges », à 5 m de
« Médiathèque Olympe de Gouges », même lieu) écarté, et les horaires de cette
dernière remplacés par ceux communiqués directement par l'utilisateur (plus fiables
que la fiche OSM, incohérente entre les deux doublons). Limite non résolue,
côté fond de carte uniquement (pas côté données) : Protomaps affiche toujours ses
deux points de base indépendamment de `commerces.json` (tuiles préconstruites, hors
de notre contrôle) — cliquer sur l'un ou l'autre ouvre néanmoins la même fiche
correcte, vérifié dans les deux cas.

Limite assumée, propre au fond de carte, pour les 6 catégories qui s'appuient dessus
(pas pour les pharmacies/épiceries bio, sur leur propre couche) : Protomaps applique
sa propre détection de collision aux étiquettes de la couche `pois` (des milliers de
points par écran à fort zoom — arbres, bancs, parkings à vélo…) ; un bureau de poste
ou une librairie peut donc rester invisible à un endroit précis même si la donnée
existe (vérifié : `querySourceFeatures` la montre toujours présente, seul le rendu la
masque). Rien à corriger côté app — modifier les priorités de collision reviendrait à
retoucher le style de base pour un effet secondaire mineur.

---

## 6. POI personnels (restaurants, bars, cinémas…) — *réalisé*

- **`poi.js`** : appui long sur la carte (touch, ~550 ms, annulé si le doigt bouge de
  plus de 12 px) ou clic droit (`contextmenu`, plus pratique en développement) → ouvre
  un formulaire dans le panneau fiche (`Transports.ouvrirFiche`, réutilisé tel quel) :
  nom, catégorie (restaurant/bar/cinéma/commerce/autre), note (0 à 5 étoiles),
  commentaire libre.
- Stockage **IndexedDB** (base `strasbourg-poi`, magasin `poi`, clé auto-incrémentée) :
  pérenne, hors ligne par nature (l'API est déjà locale au navigateur), jamais envoyé
  nulle part — aucun changement à `sw.js` n'était nécessaire pour ce point.
- Export JSON (bouton → `Blob` + lien `download`) et import (fichier → `ajouter()` de
  chaque entrée valide, en filtrant celles sans nom/coordonnées) depuis le panneau
  « Mes POI » (`chip-poi`). L'import **fusionne** plutôt que de remplacer : des ids sont
  réattribués à l'insertion, pas de détection de doublon.
- Couche dédiée (`poi-points` / `poi-noms`), même construction que la couche musées,
  couleur par catégorie via une expression `match`, filtrable par catégorie (chips dans
  le panneau liste, `setFilter` avec `["in", ["get", "categorie"], [...]]`).
- Décembre 2026 : les POI sont dans la recherche principale (type « mon lieu ») —
  l'index sait désormais remplacer les entrées d'une source
  (`Carte.definirEntreesRecherche`) ; un bouton « Ajouter un lieu ici » pose un POI
  au centre de la carte (l'appui long n'était annoncé nulle part) ; l'import est
  validé champ par champ (`Poi.trierImport` : coordonnées finies et dans l'emprise,
  note de 1 à 5, textes bornés, 2 000 lieux au plus, doublons ignorés) et rend
  compte de ce qu'il a écarté.
- Non fait (écarté comme relevant du bonus, pas du cœur de la phase) : la
  case « afficher les POI OSM » (restaurants/bars/cinémas déjà présents comme POI
  vectoriels dans les tuiles Protomaps).

---

## 7. PWA et stratégie hors ligne — *réalisé, refait en décembre 2026*

- `manifest.webmanifest` + icônes (`build/icones.py`, silhouette de flèche gothique sur
  fond bleu d'accent — générées, pas dessinées à la main) → installable (TWA Play Store
  resterait possible ensuite, comme france-departements).
- **Service worker (`sw.js`)**, deux caches distincts :
  - `strasbourg-app-<build>` : app shell, styles, polices utiles, sprites, icônes, JSON
    de données, photos de musées — 64 fichiers et 4,7 Mo précachés à l'installation,
    listés par `build/manifeste.py`. **Un build = un cache, servi tel quel** (cache
    d'abord pour tout) ; le réseau ne sert qu'à ce qui n'y est pas (une plage de
    polices rare).
  - `strasbourg-tuiles-v1` : `tiles.pmtiles` (~31 Mo), **jamais précaché** — téléchargé à
    la demande depuis le panneau « Carte hors ligne » (`pwa.js`), avec barre de
    progression. Un petit marqueur JSON (`data/tiles-version.json`, copie de la section
    `tuiles` de `version.json`) est stocké à côté pour détecter une carte périmée.
- **Astuce Range sur PMTiles** : le Cache Storage ne sait pas satisfaire une requête
  Range sur une entrée mise en cache. `sw.js` garde une poignée (`Blob`) vers l'entrée
  et découpe lui-même chaque plage demandée par `blob.slice()`. La première version
  chargeait les 31 Mo en mémoire (`ArrayBuffer`) ; un Blob se lit à la demande.
- **Piège CSP découvert ici** : `worker-src blob:` (sans `'self'`) bloque
  l'**enregistrement** du service worker lui-même — corrigé en
  `worker-src 'self' blob:; child-src 'self' blob:;`.

**Quatre défauts de la première version, corrigés en décembre 2026** (tous reproduits
par `tests/e2e/hors-ligne.test.mjs`, serveur coupé et service worker arrêté) :

1. *L'appli ne se rouvrait pas hors ligne.* Le nom du cache était une variable
   globale fixée pendant `install`. Or le navigateur arrête un service worker inactif
   après quelques dizaines de secondes et le relance sans rejouer `install` : le nom
   retombait sur `strasbourg-app`, cache vide. Le défaut était masqué parce que ce
   cache parasite se remplissait au fil des visites en ligne. **Règle : aucune
   information nécessaire en variable globale dans un service worker.** Le numéro de
   build est une constante de `sw.js`, écrite par `manifeste.py`.
2. *Les mises à jour ne partaient jamais.* Le navigateur ne réinstalle un service
   worker que si le fichier `sw.js` change d'un octet ; il était resté identique du
   26 juillet à décembre alors que la liste de précache changeait. La constante
   `BUILD` règle les deux défauts à la fois : elle change à chaque build. La nouvelle
   version s'installe en arrière-plan (tout son cache d'un coup) puis **attend** : la
   page affiche « Nouvelle version disponible — Recharger », et c'est ce clic qui la
   fait activer (`skipWaiting` sur message) ; à défaut elle prend la main à la
   prochaine ouverture de l'appli.
3. *« Mettre à jour la carte » ré-enregistrait l'ancienne carte* : le téléchargement
   passait par le service worker, qui répondait avec sa propre copie. La requête porte
   maintenant un paramètre `telechargement` que le service worker laisse passer.
4. *14,9 Mo et 816 fichiers à la première visite*, dont 11 Mo de polices (trois
   graisses × 256 plages Unicode). `build/polices.py` lit le fond de carte (PMTiles et
   tuiles vectorielles décodés en Python pur, 2 300 tuiles en cinq secondes) et relève
   les caractères des seules propriétés que le style affiche : quatre plages
   suffisent, soit 13 fichiers et 0,8 Mo. **Aucun fichier n'est supprimé du serveur** :
   une autre plage (nom en cyrillique saisi dans un POI…) se charge à la demande ;
   sans réseau, le service worker répond par une plage vide plutôt que par une
   erreur, qui ferait échouer toutes les étiquettes de la tuile.

5. *Un fichier neuf à côté d'un fichier ancien* (relevé à la relecture). La première
   version, puis la première mouture de ce lot, allaient chercher le code et les
   données sur le réseau d'abord, fichier par fichier. Juste après une publication,
   sur une connexion lente, la page pouvait recevoir `reseau.json` neuf et
   `courses.json` ancien — or ils se renvoient l'un à l'autre par des index : des
   passages faux, sans aucune erreur. D'où la règle « un build = un cache » : tant
   que l'utilisateur n'a pas rechargé, **tout** vient de l'ancien build.
   Conséquence pour le développement : avec le service worker actif, un fichier
   modifié n'apparaît qu'après `python build/manifeste.py` (ou avec l'option
   « Update on reload » des outils du navigateur).
6. *Mise à jour de la carte pendant la migration* : tant que l'ancien service worker
   de juillet contrôle la page, il répondrait au téléchargement avec sa propre
   copie. La page demande donc sa version au service worker (`serviceWorkerAJour`,
   message `version`) ; sans réponse, elle ne propose pas la mise à jour de la carte
   et renvoie au bandeau « Recharger ». Après une mise à jour réussie, elle propose
   de recharger : `pmtiles.js` garde en mémoire l'index de l'ancien fichier.

Le numéro de build est une **empreinte du contenu** des fichiers listés
(`AAAA-MM-JJ.<8 hex>`) : relancer `manifeste.py` sans rien changer ne modifie rien.

Stockage : `navigator.storage.persist()` est demandé à l'installation de la carte ;
le panneau affiche la place utilisée et, sur iPhone hors écran d'accueil, prévient
que Safari efface les données d'un site après sept jours sans visite. **Non vérifié
sur un iPhone réel.**

Non fait : bannière d'installation « Ajouter à l'écran d'accueil » personnalisée —
l'icône native du navigateur suffit.

---

## 8. Pipeline de données (Python 3.11, local)

```
build/
  overpass.py       # accès Overpass mutualisé, bascule entre miroirs (504 fréquents)   [fait]
  codec.py          # varint base 64 des suites d'entiers, miroir JS dans reseau.js     [fait]
  rues.py           # Overpass → rues.json (index de recherche)                         [fait]
  reseau.py         # GTFS CTS + SNCF → reseau / courses / cts-tarifs.json (unifiés)    [fait]
  traces.py         # relations OSM → cts-traces.geojson (pas de shapes.txt au GTFS)    [fait]
  musees.py         # OSM + lieux_culture + Commons → musees.json + img/musees/*.webp   [fait]
  commerces.py      # OSM → commerces.json (horaires, site, description, pays)          [fait]
  tuiles.py         # dernier build Protomaps → tiles.pmtiles (via pmtiles.exe)         [fait]
  polices.py        # lit les tuiles → plages de polices réellement affichées           [fait]
  version.py        # chaque script écrit sa section de data/version.json               [fait]
  verifie.py        # contrôles : index croisés, décodage, couverture, non-régression  [fait]
  serveur.py        # serveur de développement gérant les requêtes Range (PMTiles)      [fait]
  pmtiles.exe       # extraction des tuiles depuis build.protomaps.com                  [fait]
  icones.py         # Pillow → icons/icon-*.png (flèche gothique, sans image source)    [fait]
  manifeste.py      # liste de précache + numéro de build (precache.json, sw.js)        [fait]
  cache/            # GTFS, réponses Overpass, jeu lieux_culture (non versionné)

worker/             # proxy Cloudflare (mode en ligne, phase 7)
  index.js          # /cts/passages /cts/perturbations /sncf/passages, tokens en secrets [fait]
  wrangler.toml      #                                                                   [fait]
  README.md         # obtention des tokens, déploiement, ce qui reste à vérifier         [fait]
```

```
tests/              # outils de développement, jamais chargés par l'appli (§ 12)
  unitaires/        # node --test : horaires, calendriers, itinéraires, codec, POI
  python/           # unittest : structure des GTFS, validité, liens
  e2e/              # Playwright : parcours, hors-ligne, accessibilité (axe)
  lighthouse.mjs    # mesure Lighthouse (local ou site publié)
  comparer.mjs      # Lighthouse en passes alternées entre deux versions
  blocage.mjs       # temps de blocage, processeur réellement ralenti
```

Pas d'`expositions.py` : aucune source ouverte trouvée pour l'agenda des expositions
en cours (§ 3.2) — écarté plutôt que d'inventer une donnée.

Lancement manuel à chaque changement d'horaires (rentrée, Marché de Noël, été) —
pas de CI nécessaire, cohérent avec vos habitudes. Les GTFS pèsent quelques dizaines
de Mo en entrée mais ne sont **jamais** livrés au client tels quels.

---

## 9. Arborescence livrée (GitHub Pages)

```
strasbourg-eurometropole/
  index.html            # app complète (une page, fiche en panneau bas)      [fait]
  demarrage.js          # lance les scripts après le premier affichage         [fait]
  outils.js             # outils partagés : éléments, liens sûrs, contraste…    [fait]
  app.js                # socle carte, thèmes, 3D, recherche (namespace Carte) [fait]
  reseau.js             # données CTS+SNCF décodées, calendriers, connexions   [fait]
  transports.js         # couches carte, fiche arrêt, passages, tarifs         [fait]
  itineraires.js        # moteur CSA et panneau d'itinéraire (trois modes)     [fait]
  trajets.js            # à pied, à vélo : service de routage, tracé, GPX      [fait]
  traces.js             # trace GPS : enregistrement, stockage, export GPX     [fait]
  horaires.js           # horaires d'ouverture OSM : état et résumé            [fait]
  musees.js             # couche carte, liste, fiches, photos                  [fait]
  commerces.js          # fiches des commerces, marqueurs pharmacies et bio    [fait]
  apropos.js            # panneaux « Plus » et « À propos », validité          [fait]
  pwa.js                # enregistrement SW, téléchargement carte + progression [fait]
  sw.js                 # service worker : précache app shell, cache tuiles    [fait]
  poi.js                 # POI perso : IndexedDB, formulaire, couche filtrable  [fait]
  temps-reel.js           # mode en ligne : proxy, config, repli théorique      [fait]
  style.css  manifest.webmanifest                                             #  [fait]
  lib/maplibre-gl.js  lib/maplibre-gl.css                    # vendorisés [fait]
  lib/pmtiles.js  lib/basemaps.js                            #            [fait]
  assets/glyphs/…  assets/sprites/v4/…                       #            [fait]
  icons/icon-192.png  icon-512.png  icon-maskable-512.png    #            [fait]
  data/
    tiles.pmtiles       # 31 Mo (< 100 Mo, limite GitHub OK)               [fait]
    rues.json           # 549 Ko, 6163 noms                               [fait]
    reseau.json         # 71 Ko, lignes CTS+SNCF, 601 stations, validité      [fait]
    courses.json        # 347 Ko, 57575 courses + 1070 calendriers       [fait]
    cts-traces.geojson  # 110 Ko                                          [fait]
    cts-tarifs.json     # 3 Ko                                            [fait]
    musees.json         # 23 Ko, 33 lieux                                 [fait]
    commerces.json      # 351 Ko, 1779 lieux                            [fait]
    version.json        # provenance et millésime de chaque jeu           [fait]
    precache.json        # liste des fichiers précachés et numéro de build [fait]
    expositions.json                                       # phase 7
  img/musees/*.webp     # 1 Mo, 13 photos créditées                       [fait]
  build/                # pipeline Python (non servi)
```

Poids actuel de l'app complète : **~45 Mo**, dont 31 Mo de tuiles et 12 Mo de glyphes
de polices (indispensables hors ligne pour les noms de rues). Tout le reste — réseau
CTS+SNCF (itinéraires compris), musées, photos — ne pèse que **1,3 Mo**. À la phase 5,
seules les tuiles seront en téléchargement optionnel ; les glyphes pourraient être
réduits en ne gardant que les plages Unicode latines réellement utilisées.

Budget total téléchargé par l'utilisateur : **~50–80 Mo**, dont l'essentiel (la carte)
en téléchargement optionnel explicite. L'app fonctionne dès ~6 Mo (carte en ligne),
le bouton « tout installer hors ligne » complète le reste.

---

## 10. Phases de développement proposées

1. ~~**Socle carte** : MapLibre + PMTiles EMS, styles clair/sombre, 3D, recherche de
   rues.~~ **Fait** (index des rues via Overpass et non extrait des tuiles : plus
   simple, et permet d'annoter chaque rue de sa commune pour lever les homonymies.)
2. ~~**Réseau CTS statique** : arrêts, tracés, horaires théoriques, fiche arrêt
   « prochains passages ».~~ **Fait**, plus les tarifs (non prévus) et la recherche
   d'arrêts. Tracés reconstruits depuis OSM faute de `shapes.txt`.
3. ~~**Itinéraires** : moteur CSA + marche à pied.~~ **Fait.** Le modèle de données a
   été refondu à cette occasion (§ 3.1), au bénéfice des fiches arrêt et du routage.
4. ~~**Musées** : dataset, fiches, « M'y rendre ». Gares TER dans le graphe.~~ **Fait.**
   Écart par rapport au plan : pas de curation manuelle, mais un croisement de trois
   sources ouvertes (§ 5) ; pas de flux TER dédié, le GTFS national SNCF filtré
   suffit et vit dans le même fichier que la CTS (§ 4). Reste : les expositions
   (phase 7, en ligne).
5. ~~**PWA hors ligne complète** : service worker, installation de la carte,
   versionnage.~~ **Fait** (§ 7). Écart : la barre de progression et le téléchargement
   se font depuis la page (`pwa.js`) et non par messages vers le service worker — plus
   simple, l'API Cache Storage est accessible depuis les deux contextes.
6. ~~**POI personnels** : IndexedDB, export/import.~~ **Fait** (§ 6). Écart : pas de case
   « afficher les POI OSM » ni d'intégration à la recherche principale — laissés de côté
   comme bonus hors du cœur de la phase (§ 6).
7. ~~**Mode en ligne** : proxy Cloudflare Worker, temps réel CTS, API SNCF,
   expositions.~~ **Fait côté code** (§ 3.2), **non vérifié en conditions réelles**
   faute de compte/token CTS et SNCF au moment de l'écriture, et **non déployé**
   faute de compte Cloudflare configuré sur ce poste — le Worker attend dans
   `worker/`, prêt à déployer (`worker/README.md`). Écart : pas d'expositions,
   aucune source ouverte trouvée (§ 3.2).
8. ~~**Publication** : GitHub Pages, puis éventuellement TWA Play Store.~~ **Fait
   pour la partie GitHub Pages** : dépôt public `cristo67000/strasbourg-eurometropole`,
   Pages activé sur `master`/`/`, vérifié en ligne (814 fichiers précachés par le
   service worker, à jour). Écart : le TWA Play Store n'a pas été demandé, reste
   pour plus tard si besoin.

Chaque phase livre une app utilisable ; le temps réel arrive volontairement en dernier
(seule brique qui dépend d'un composant serveur et de tokens).

---

## 11. Risques et points à vérifier

| Point | Risque | Parade |
|---|---|---|
| Conditions API CTS | Obtention du token, quotas | Demander le token tôt ; l'app reste complète sans (horaires théoriques) |
| Range requests GitHub Pages | Nécessaires à PMTiles | Vérifié fonctionnel ; sinon fallback : télécharger tout le fichier en cache d'un coup |
| Taille tuiles zoom 17 | > 100 Mo si zoom max trop généreux | Zoom 16 partout + 17 sur l'ellipse centre-ville seulement |
| Licences | GTFS CTS/SNCF (ODbL/licence ouverte), OSM (ODbL) | Page « À propos » avec attributions (obligatoire) |
| iOS Safari | Quota Cache Storage plus strict | Tester ; PMTiles < 60 Mo passe bien |
| **Péremption du GTFS** | Les horaires embarqués expirent (CTS 09/06/2027, SNCF 31/05/2027) — et peuvent être faux avant, si un service de remplacement n'était pas encore publié | L'appli affiche la période et prévient 14 jours avant (§ 3.1, § 12) ; `verifie.py` contrôle les jours sans course ; régénérer à chaque changement d'horaires |
| **Serveurs de routage publics** (§ 3.7) | Indisponibles, limités en débit, ou conditions d'usage modifiées | Deux serveurs indépendants ; message clair ; les transports et la trace GPS n'en dépendent pas ; un graphe embarqué reste possible |
| **Perturbations et travaux** | Le GTFS théorique ne dit pas *pourquoi* un arrêt n'est plus desservi | L'API SIRI `general-message` (phase 7) fournit les infos trafic ; hors ligne, la fiche reste factuelle |

### Enseignements techniques des phases 1 à 4

- `python -m http.server` **ne gère pas** les requêtes Range dont PMTiles a besoin →
  `build/serveur.py`. GitHub Pages, lui, les gère.
- CSP : MapLibre exige `worker-src blob:` (et `child-src blob:` pour Safari).
- MapLibre analyse son style dans un `requestAnimationFrame` : en onglet masqué,
  rien ne s'initialise et `isStyleLoaded()` reste faux indéfiniment. Ne jamais
  conditionner un chargement de données à l'événement `load` de la carte ; les couches
  se posent sur `styledata`, qui ne dépend pas du rendu.
- Un changement de thème reconstruit le style et **supprime les couches maison** :
  toute fonction d'ajout de couches doit être idempotente et rejouée sur `styledata`.
- Overpass renvoie très souvent 504/429 → miroirs + cache local obligatoires.
- `line-dasharray` n'accepte **pas** d'expression liée aux données : un trait
  pointillé conditionnel exige deux couches filtrées, pas un `["case", …]`.
- Les sources GeoJSON sont chargées par le worker MapLibre : elles n'apparaissent pas
  dans `performance.getEntriesByType("resource")`, et `querySourceFeatures` ne renvoie
  que les tuiles chargées, avec géométrie découpée. Ne pas en conclure à un échec.
- Le style Protomaps référence trois pictogrammes absents du jeu de sprites officiel
  (`townhall`, `hospital`, `station`) : un substitut transparent posé sur
  `styleimagemissing` évite un avertissement par tuile.
- Un algorithme d'itinéraire correct peut donner de **mauvais conseils** : le CSA
  optimise l'arrivée station par station, pas le confort. Prévoir explicitement les
  départages (moins de marche à arrivée égale) et le recalage du point de montée.
- Toujours **caler l'emprise des données transport sur l'emprise des tuiles**, pas
  sur une bbox « raisonnable » choisie à part : une gare hors carte n'a aucun sens à
  l'écran. Les deux bbox vivaient dans des fichiers différents (`build/overpass.py`,
  `build/reseau.py`) et avaient dérivé l'une de l'autre avant d'être unifiées.
- La couche `places_locality` du fond Protomaps mélange deux choses sous le même
  `kind` : les vrais villages (`kind_detail`: village/town/city, toujours nommés
  correctement) et le tag OSM `place=locality` — des lieux-dits historiques sans
  population réelle (`population: 1000`, valeur de repli synthétique), souvent en
  allemand en Alsace (Flurnamen : « Auf den Stadtweg », « Neben dem Kreuzpfad »…).
  `lang: "fr"` ne les traduit pas puisqu'ils n'ont pas de tag `name:fr`. Filtré côté
  client (`app.js`, `construireStyle`) en excluant `kind_detail == "locality"` de
  cette seule couche — décision purement esthétique (bruit cartographique), les
  autres couches (rues, réseau CTS/SNCF) n'étaient pas concernées.
- Même mécanique réutilisée pour la couche `pois` du fond Protomaps (commerces et
  services génériques, indépendante des musées/POI perso de l'app) : son filtre
  liste ses genres dans un `["in", ["get","kind"], ["literal",[…]]]` — retrancher des
  valeurs de cette liste dans `construireStyle` masque une catégorie entière sans
  toucher aux autres ni réécrire le filtre. Retirés sur demande (bruit visuel, pas une
  erreur de donnée comme pour les Flurnamen) : `fast_food` (snacks/kebabs/nems),
  `supermarket` + `convenience` (épiceries/supérettes), `beauty` (instituts de
  beauté) — `restaurant`, `cafe`, `bar`, `books`, `electronics`, `clothes` gardés.
- Un flux GTFS **national** (comme celui de la SNCF) peut contenir des milliers de
  calendriers sans rapport avec la zone filtrée : élaguer aux seuls services
  réellement référencés par une course retenue, sinon le poids explose sans raison
  (0,88 Mo → 0,31 Mo ici).
- « La course continue hors zone » et « il y a un trou dans le parcours au milieu de
  la zone » sont deux choses différentes — seule la première justifie de traiter le
  dernier arrêt connu comme un terminus/départ. Confondre les deux a produit de faux
  départs (« vers Strasbourg » à la gare de Strasbourg) : le bug n'était pas visible
  sans comparer les horaires produits au GTFS source gare par gare.
- Un jeu de données officiel « le plus complet en apparence » peut être vide sur le
  champ qui vous intéresse (`lieux_culture` : 362 fiches, zéro horaire) — vérifier le
  contenu réel avant de bâtir dessus, pas seulement l'existence du jeu.
- Wikimedia/Commons **rejette les téléchargements dont le user-agent n'identifie pas
  l'outil et un contact** (politique robots) : sans ça, 429 systématique.
- Un rapprochement géographique entre deux sources ne doit **jamais** se fier à la
  seule proximité : plusieurs lieux distincts peuvent partager une adresse (le palais
  Rohan héberge trois musées) — combiner distance et similarité de nom.
- Interpréter une syntaxe partiellement standardisée (`opening_hours`) doit **échouer
  proprement** dès qu'une règle sort du sous-ensemble couvert, plutôt que d'annoncer
  un état probablement faux. Afficher l'horaire brut en repli coûte peu et évite de
  mentir.
- Le Cache Storage ne satisfait pas une requête Range sur une réponse mise en cache
  complète : pour un gros fichier lu par plages (PMTiles), il faut charger le blob en
  mémoire une fois puis découper soi-même chaque plage dans le service worker — sinon
  chaque requête Range re-décode le fichier entier.
- `worker-src` dans la CSP gouverne aussi l'**enregistrement** du service worker (pas
  seulement les Web Workers de MapLibre) et ne retombe pas sur `script-src` une fois
  présent : `worker-src blob:` seul bloque `serviceWorker.register()` d'un script même
  origine. Il faut `worker-src 'self' blob:`.
- Une liste de fichiers à précacher écrite à la main devient vite fausse (769 glyphes
  ici) : un petit script (`build/manifeste.py`) qui énumère les dossiers concernés à
  chaque build et écrit `data/precache.json` est plus fiable qu'une liste figée dans
  `sw.js`.
- **Un service worker n'a pas de mémoire.** Il est arrêté et relancé sans prévenir :
  tout ce qui n'est ni une constante du fichier ni relu d'un cache est perdu. Le
  tester suppose de l'arrêter exprès (`ServiceWorker.stopAllWorkers`) et de couper
  vraiment le serveur — l'option « hors ligne » du navigateur ne suffit pas.
- **Un fichier qui ne change pas ne se met pas à jour** : le navigateur compare
  `sw.js` octet par octet. Un numéro de build écrit dedans à chaque build est le
  moyen le plus simple de déclencher la mise à jour.
- **L'attribut `hidden` perd contre n'importe quel `display`** écrit dans la feuille
  de style : `#fiche { display: flex }` laissait un panneau vide à l'écran.
  `[hidden] { display: none !important }` en tête de feuille.
- **Les écouteurs par couche de MapLibre survivent au changement de style.** Les
  poser dans la fonction qui rejoue les couches les empile : une fois pour toutes,
  à l'initialisation.
- **Ne pas compter sur « styledata » depuis un module chargé plus tard** : sans
  `defer`, le navigateur rend la main entre deux scripts, et l'événement peut passer
  avant que le module n'écoute. Un seul écouteur, posé là où la carte est créée.
- **« La colonne existe » ne dit rien de son contenu** : choisir un traitement sur
  les valeurs, et refuser d'écrire un résultat vide.
- **Une date de fin de validité ne garantit pas les jours d'avant** : contrôler la
  desserte jour par jour.
- **Un script qui retombe sur une valeur par défaut doit s'arrêter**, pas afficher
  un message que personne ne lira (tracés gris, § 3.5).
- **« Hors ligne » se teste avec le navigateur déclaré hors ligne**, pas seulement
  avec le serveur coupé : le code qui lit `navigator.onLine` ne s'exécute que là.
- **Code et données d'un build vont ensemble** : les servir fichier par fichier,
  réseau d'abord, mélange deux versions au pire moment (juste après une publication).
- **Un canvas qu'on relit doit être déclaré `willReadFrequently`** : sinon chaque
  `getImageData` attend la carte graphique, occupée ailleurs.
- **Une mesure locale n'est comparable au site publié que si le serveur local se
  comporte comme lui** (compression) ; et un score parfait soudain signale plus
  souvent une page cassée qu'un progrès.
- **Faire démarrer chaque module à part** (`try` autour de chaque initialisation) :
  une erreur dans un module secondaire ne doit pas priver l'appli de son cœur.

---

## 12. Audit de décembre 2026

Rapport complet, preuves et captures avant/après : `docs/audit-2026-12.md`. Onze
lots, livrés sur la branche `audit-2026-12`, fusionnée dans `master` et mise en
ligne le 13/12/2026.

**Ce qui a été fait, et pourquoi.**

| Lot | Contenu | Raison |
|---|---|---|
| 0 | Tests sans build (`tests/`) | Plusieurs bugs avaient été trouvés à la main ; aucun filet |
| 1 | Horaires CTS et SNCF régénérés, pipeline réparé | Plus aucun train depuis le 13/12, trams absents depuis le 23/11 |
| 2 | Service worker et carte hors ligne refaits (§ 7) | L'appli ne se rouvrait pas hors ligne |
| 3 | Panneau vide, écouteurs en double, thème, CSP | Défauts visibles, corrections courtes |
| 4 | Période de validité affichée, « À propos et données » | Rien ne prévenait l'utilisateur d'une donnée périmée |
| 5 | Interface au pouce | 5 lignes de chips à 360 px, cibles de 29 px |
| 6 | Contraste, noms, clavier | Contraste de 2,7 en sombre, boutons sans nom |
| 7 | Poids de la première visite, scripts différés | 14,9 Mo au premier passage |
| 8 | Données OSM et fond de carte de décembre | Cinq mois d'âge |
| 9 | Horaires d'ouverture (§ 5.1), jours fériés à Kehl | Lieux annoncés ouverts à tort |
| 10 | Doublons de code, import de POI, documentation | Entretien |

**Interface (lots 5 et 6).** La barre tient en deux lignes de 44 px : la recherche
sur toute la largeur avec un bouton « ⋯ Plus », puis quatre rubriques sur une seule
ligne défilante (Itinéraire, Musées, Lignes, Mes POI), précédées s'il y a lieu des
chips d'alerte (validité des horaires, ligne isolée) — en tête, sinon elles seraient
hors de l'écran à 360 px. Tarifs, carte hors ligne,
mode en ligne, thème et « À propos » sont dans « Plus ». Les boutons réseau et 3D
sont des contrôles MapLibre, dans la colonne de droite, tous agrandis à 44 px. La
barre précède la carte dans le document pour que la tabulation commence par la
recherche. Mesuré à 360 px : barre de 106 px au lieu de 223.

- Fiche arrêt : avertissement de validité, **prochains passages**, actions, puis
  « Lignes et directions » repliées. Une ligne par destination, heures dessous.
- Itinéraire : départ « Ma position » repris sans geste quand l'accès est déjà
  accordé (jamais de demande d'autorisation spontanée), calcul lancé dès que
  départ et arrivée sont connus.
- Recherche et champs d'itinéraire partagent un champ à suggestions au modèle
  « combobox » (`Carte.brancherRecherche`).
- Le focus va au titre du panneau à l'ouverture et revient au bouton à la
  fermeture — jamais à un champ de saisie, qui ferait surgir le clavier.
- Couleur de texte des badges recalculée (`Outils.texteLisible`) quand la paire
  livrée par le GTFS n'atteint pas 4,5 de contraste.

**Écarts par rapport au plan de l'audit.**

- Les lots 4, 5 et 6 touchent les mêmes écrans : un seul commit.
- `horaires.js` (lot 9) et la validation de l'import (lot 10) ont été faits avec les
  lots 4 à 6, qui en dépendaient.
- Parcours partiels des lignes (constat D6) : disparus avec les données de décembre
  — c'était un effet des travaux d'été. Restent les lignes 10 et 18, qui sont
  réellement des boucles ou des parcours interrompus. Aucun code changé.
- Le pays d'un lieu vient du tracé de la frontière, pas d'une requête « par pays »
  (refusée par un miroir Overpass).
- La couche « Marché de Noël » et la régénération automatique ne sont pas faites :
  nouvelle source de données et action sur le compte GitHub, à décider.

**Mesures avant / après** (détail dans le rapport) : précache 816 fichiers et 14,9 Mo
→ 64 fichiers et 4,7 Mo ; axe sur quinze panneaux et deux thèmes : zéro défaut.
Lighthouse mobile en local, trois passes de chaque version dans les mêmes
conditions : performance 27 → 27 (aucune dégradation), accessibilité 100 → 100,
chargement complet observé 1,7–2,0 s → 0,7–0,8 s, poids de la page 2 903 → 1 510 Kio.

**Piège de mesure.** Le score de performance local ne vaut que pour comparer deux
versions : le serveur de développement ne compresse rien, et Lighthouse *simule*
le premier affichage (7 à 8 s) alors qu'il est *observé* vers 0,5 s. Une passe
isolée a donné 67 par hasard d'ordonnancement ; il faut toujours plusieurs passes
de chaque version (`node tests/lighthouse.mjs`, avec une adresse pour le site publié).

Sur le site publié : 69 avant l'audit (une seule passe), puis 60, 65 et 65 après la
mise en ligne ; premier affichage inchangé (2,5 s), accessibilité 100, poids en
baisse, mais temps de blocage mesuré plus haut (1,2 s → 2,5 à 3,7 s). L'ancienne
version n'étant plus en ligne, on ne peut pas dire si c'est une régression ou du
bruit ; en local, à conditions égales, les deux versions se valent. **Leçon :
mesurer le site publié plusieurs fois AVANT de publier**, pas une seule.

### 12.1 Temps de blocage et score de performance (suite, 13/12/2026)

Demande : réduire le temps de blocage pour remonter le score. Ce qui a été
trouvé, dans l'ordre, chaque étape mesurée :

1. **Nos pictogrammes coûtaient 500 ms de fil principal** (40 % du total au
   chargement). `Outils.iconePastille` et `canvasMixte` dessinent sur un canvas
   puis relisent ses pixels (`getImageData`). Le navigateur dessine un canvas
   ordinaire avec la carte graphique ; la relecture attend alors que celle-ci
   ait fini tout ce qu'elle a en cours — or elle dessine la carte. Avec
   `getContext("2d", { willReadFrequently: true })` (`Outils.contexteImage`), le
   canvas reste en mémoire ordinaire : 36 ms au lieu de 506. Un test refuse tout
   `getContext("2d")` sans cette option.
2. **La validation du style par MapLibre coûtait 25 ms** (100 ms sur un téléphone
   modeste) pour un style fabriqué par notre code. Elle est gardée sous
   `localhost` (développement, tests) et désactivée ailleurs (`VALIDER_STYLE`).
3. **Le temps de blocage vu par Lighthouse n'a pas baissé pour autant**, et ne peut
   presque pas baisser. Ce qu'il mesure ici, c'est la première image de la carte :
   MapLibre compile 17 programmes graphiques (12 pour le fond de carte, 5 pour nos
   couches) et le fil principal attend la fin de chaque compilation. Lighthouse
   tourne sans carte graphique, en rendu logiciel : 250 à 650 ms d'attente réelle,
   qu'il multiplie par 4 pour simuler un téléphone lent. Supprimer l'attente des
   pictogrammes l'a simplement reportée sur cette compilation. Sur un vrai
   téléphone, la carte graphique fait ce travail bien plus vite, et le navigateur
   garde les programmes compilés d'une visite à l'autre.
   Écarté après mesure : supprimer le fondu des étiquettes (aucun effet). Écarté
   sans le faire : truquer nos couches pour qu'elles partagent leurs programmes
   (3 programmes de moins sur 17, style illisible, score inchangé).
4. **Le score est remonté par le premier affichage**, que Lighthouse simulait à
   2,7 s. Les scripts, même différés, s'exécutaient avant que la page ne soit à
   l'écran, et Lighthouse en déduisait qu'il fallait MapLibre pour afficher la
   barre. `demarrage.js` — seul script de `index.html` — attend le premier
   affichage (observateur `paint`), puis insère les scripts dans l'ordre des
   balises `<link rel="preload" as="script">`, qui les ont fait télécharger tout
   de suite. Bénéfice réel : à la réouverture de l'appli, les scripts sortent
   instantanément du cache, et la barre s'affiche désormais avant l'analyse de
   MapLibre au lieu d'après. Garde-fous : démarrage immédiat si l'onglet est en
   arrière-plan, et de toute façon au bout d'une seconde.

Mesure Lighthouse mobile, quatre passes alternées, mêmes conditions (les deux
versions servies en local, compressées) :

| | Version en ligne | Avec ces corrections |
|---|---|---|
| Performance | 64, 62, 65, 63 | 71, 71, 71, 71 |
| Premier affichage | 2,7 s | 0,9 s |
| Temps de blocage | 1,4 à 2,2 s | 2,5 s |
| Indice de vitesse | 3,5 s | 3,1 s |

**Confirmé sur le site publié** après la mise en ligne (build `2026-12-13.0aeadb28`),
Lighthouse mobile :

| | Avant l'audit (1 passe) | Après l'audit (6 passes) | Avec ces corrections (4 passes) |
|---|---|---|---|
| Performance | 69 | 60 à 65 | 70, 71, 71, 71 |
| Premier affichage | 2,5 s | 2,4 à 2,6 s | 0,9 à 1,0 s |
| Temps de blocage | 1,2 s | 2,5 à 3,9 s | 2,0 à 3,0 s |
| Indice de vitesse | 3,9 s | 3,3 à 4,6 s | 2,6 à 3,2 s |

La mesure locale (71 aux quatre passes) avait donc prédit le résultat au point
près : servi compressé, le serveur de développement est un bon banc d'essai.

Le temps de blocage affiché monte un peu : le même travail tombe maintenant après
le premier affichage, donc dans la fenêtre que Lighthouse compte. Mesuré
autrement (processeur réellement ralenti 4 fois, `tests/blocage.mjs`), il passe de
564 à environ 400 ms, et l'occupation du fil principal de 1 250 à 780 ms.

**Trois pièges de mesure rencontrés ici.**

- Le serveur de développement ne compressait rien : Lighthouse y simulait un
  premier affichage à 7 s, et tout ce qui se passait avant échappait au décompte
  du blocage. `build/serveur.py` compresse désormais en gzip comme GitHub Pages ;
  la mesure locale donne alors 62 à 65, comme le site publié.
- Une première version du lanceur a donné **100** aux quatre passes… parce qu'elle
  cassait l'appli : Lighthouse notait une page sans carte. Un score qui bondit se
  vérifie en regardant ce que la page a réellement chargé.
- Deux séries mesurées à des moments différents ne se comparent pas (le blocage
  varie du simple au double) : `tests/comparer.mjs` alterne les passes.
  Le lanceur avait d'ailleurs été essayé une première fois puis retiré, à tort :
  mesuré sur le serveur non compressé, il ne montrait rien.
Lancer les scripts après le premier affichage avait été essayé à ce moment-là
puis retiré, faute d'effet mesurable — à tort, voir § 12.1.

**Relecture indépendante.** Un sous-agent qui n'avait pas vu le travail a relu la
branche. Son constat le plus grave : en vrai mode avion (`navigator.onLine` faux),
`apropos.js` appelait `Pwa` avant que `pwa.js` ne soit chargé ; l'exception
arrêtait la mise en route, et l'appli démarrait sans réseau de transport. Les
tests ne le voyaient pas : ils coupaient le serveur sans déclarer le navigateur
hors ligne. Corrigé (ordre des scripts, démarrage de chaque module isolé), et le
test hors-ligne passe désormais par l'émulation réseau du navigateur. Autres
points traités : chips d'alerte hors écran à 360 px ; réouverture annoncée en
sautant un jour indéterminé, et règles « mois + jour du mois » lues comme un mois
entier (`horaires.js`) ; points 5 et 6 du § 7 ; `musees.py --sans-photos` qui
effaçait toutes les photos ; réponses Overpass tronquées écrites sans erreur ;
recherche plafonnée à 60 résultats, rues en tête ; texte parasite dans « Mes POI » ;
tests qui dépendaient de la date du jour.

**Ce qui reste non vérifié** : le comportement sur un iPhone réel (stockage, mémoire
du service worker) ; le Worker du mode en ligne, faute de tokens ; l'origine de
l'écart de performance mesuré sur le site publié (ci-dessus).
