/* Strasbourg & Eurométropole — socle carte
   MapLibre GL + PMTiles locales, thème clair/sombre, 3D, recherche de rues.
   Expose le namespace `Carte`, dont dépend transports.js. */
"use strict";

var Carte = (function () {
  // ---------- Configuration ----------
  var VUE_INITIALE = { center: [7.7521, 48.5734], zoom: 14.5 }; // cathédrale
  var LIMITES = [[7.45, 48.37], [7.97, 48.73]];                 // bbox EMS + marge
  var URL_TUILES = new URL("data/tiles.pmtiles", location.href).href;
  var URL_GLYPHES = new URL("assets/glyphs/", location.href).href + "{fontstack}/{range}.pbf";

  var protocole = new pmtiles.Protocol();
  maplibregl.addProtocol("pmtiles", protocole.tile.bind(protocole));

  // ---------- Thème ----------
  /* Le thème suit le réglage du système tant que l'utilisateur n'a pas
     choisi lui-même avec le bouton. La première version enregistrait le thème
     dès le premier chargement (clé « theme ») : le réglage du système n'était
     donc suivi qu'une fois. La clé a changé pour que les appareils déjà
     passés par là retrouvent le suivi du système. */
  var CLE_THEME = "theme-choisi";
  var systemeSombre = matchMedia("(prefers-color-scheme: dark)");

  function themeChoisi() {
    var memorise = null;
    try { memorise = localStorage.getItem(CLE_THEME); } catch (e) { /* stockage refusé */ }
    return memorise === "clair" || memorise === "sombre" ? memorise : null;
  }

  function themeInitial() {
    return themeChoisi() || (systemeSombre.matches ? "sombre" : "clair");
  }

  var theme = themeInitial();
  var en3D = false;

  function construireStyle(nomTheme) {
    var flavorNom = nomTheme === "sombre" ? "dark" : "light";
    var flavor = basemaps.namedFlavor(flavorNom);
    var couches = basemaps.layers("protomaps", flavor, { lang: "fr" });

    // `place=locality` (OSM) désigne des lieux-dits historiques sans
    // population réelle (Flurnamen alsaciens, souvent en allemand : « Auf
    // den Stadtweg », « Neben dem Kreuzpfad »…), à distinguer des vrais
    // villages (`kind_detail` = village/town/city, eux toujours nommés en
    // français). Masqués : ce ne sont pas des toponymes utiles à la
    // navigation, seulement du bruit cartographique dans ce cas précis.
    couches.forEach(function (c) {
      if (c.id === "places_locality") {
        c.filter = ["all", c.filter, ["!=", "kind_detail", "locality"]];
      }
    });

    // Retire du fond de carte les catégories de commerces jugées superflues
    // (snacks/fast-food, épiceries/supérettes, magasins de beauté) — la
    // couche « pois » du fond Protomaps liste ses genres dans un ["in",
    // ["get","kind"], ["literal",[...]]] : on retranche simplement ces
    // valeurs de la liste plutôt que de réécrire tout le filtre.
    var GENRES_POI_EXCLUS = ["fast_food", "supermarket", "convenience", "beauty"];
    couches.forEach(function (c) {
      if (c.id !== "pois") return;
      var clauseGenre = c.filter[1]; // ["in", ["get","kind"], ["literal",[...]]]
      var genres = clauseGenre[2][1];
      clauseGenre[2] = ["literal", genres.filter(function (g) {
        return GENRES_POI_EXCLUS.indexOf(g) === -1;
      })];
    });

    // Couche 3D maison (les tuiles portent height / min_height)
    couches.push({
      id: "batiments-3d",
      type: "fill-extrusion",
      source: "protomaps",
      "source-layer": "buildings",
      minzoom: 14,
      layout: { visibility: en3D ? "visible" : "none" },
      paint: {
        "fill-extrusion-color": flavor.buildings,
        "fill-extrusion-height": ["coalesce", ["get", "height"], 8],
        "fill-extrusion-base": ["coalesce", ["get", "min_height"], 0],
        "fill-extrusion-opacity": 0.85
      }
    });

    return {
      version: 8,
      glyphs: URL_GLYPHES,
      sprite: new URL("assets/sprites/v4/" + flavorNom, location.href).href,
      sources: {
        protomaps: {
          type: "vector",
          url: "pmtiles://" + URL_TUILES,
          attribution: "© <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> · <a href=\"https://protomaps.com\">Protomaps</a>"
        }
      },
      layers: couches
    };
  }

  function appliquerTheme() {
    document.body.classList.toggle("sombre", theme === "sombre");
  }
  appliquerTheme();

  // ---------- Carte ----------

  /* MapLibre vérifie chaque style qu'on lui donne (une centaine de couches,
     autant d'expressions) : 25 ms de fil principal au démarrage, soit 100 ms
     sur un téléphone modeste, pour un style fabriqué par notre propre code et
     déjà vérifié. On garde donc la vérification là où elle sert — en
     développement et dans les tests, servis depuis localhost — et on s'en
     passe sur le site publié. */
  var VALIDER_STYLE = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var carte = new maplibregl.Map({
    container: "carte",
    style: construireStyle(theme),
    center: VUE_INITIALE.center,
    zoom: VUE_INITIALE.zoom,
    minZoom: 8,
    maxZoom: 19,
    maxBounds: LIMITES,
    attributionControl: { compact: true },
    validateStyle: VALIDER_STYLE,
    // noms lus par les lecteurs d'écran : MapLibre les livre en anglais
    locale: {
      "AttributionControl.ToggleAttribution": "Afficher ou masquer les crédits de la carte",
      "AttributionControl.MapFeedback": "Signaler une erreur sur la carte",
      "GeolocateControl.FindMyLocation": "Afficher ma position",
      "GeolocateControl.LocationNotAvailable": "Position indisponible",
      "NavigationControl.ResetBearing": "Remettre le nord en haut",
      "NavigationControl.ZoomIn": "Zoomer",
      "NavigationControl.ZoomOut": "Dézoomer",
      "Map.Title": "Carte",
      "ScaleControl.Meters": "m",
      "ScaleControl.Kilometers": "km"
    }
  });

  /* Couches propres à l'appli (arrêts, musées, POI…). Un changement de thème
     reconstruit le style et les supprime : chaque module confie donc ici sa
     fonction d'ajout (idempotente), rejouée à chaque « styledata ».

     L'écouteur est posé ICI, dans le même tour d'exécution que la création
     de la carte, et non dans chaque module : un module exécuté plus tard
     (script arrivé en retard quand ils n'étaient pas différés, ou simple
     tour de boucle entre deux scripts) ratait le premier « styledata » et ne
     posait jamais ses couches — carte sans arrêts ni musées, sans message. */
  var stylePret = false;
  var rejoueurs = [];

  function rejouer(f) {
    try { f(); } catch (e) { console.warn("Couches non posées :", e.message); }
  }

  carte.on("styledata", function () {
    stylePret = true;
    rejoueurs.forEach(rejouer);
  });

  function surStyle(f) {
    rejoueurs.push(f);
    if (stylePret) rejouer(f);
  }

  // ---------- contrôles (colonne de droite, sous la barre) ----------
  carte.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");

  /* La position ne quitte jamais l'appareil — à une exception près, voulue
     et annoncée : le départ d'un itinéraire à pied ou à vélo, envoyé au
     serveur de calcul quand l'utilisateur appuie sur « Calculer » (trajets.js).
     On retient la dernière position connue pour proposer « Ma position »
     comme départ d'itinéraire sans redemander. */
  var dernierePosition = null;
  var controlePosition = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showUserHeading: true
  });
  controlePosition.on("geolocate", function (pos) {
    dernierePosition = { lat: pos.coords.latitude, lon: pos.coords.longitude, quand: Date.now() };
  });
  carte.addControl(controlePosition, "top-right");

  /* Boutons de l'appli rangés avec ceux de la carte : sur un écran de 360 px,
     ils occupaient la moitié de la ligne de recherche. Le changement de thème,
     qu'on règle une fois, est dans le panneau « Plus ». */
  function groupeBoutons(boutons) {
    return {
      onAdd: function () {
        this.racine = Outils.el("div", "maplibregl-ctrl maplibregl-ctrl-group rangee");
        boutons.forEach(function (b) { this.racine.appendChild(b); }, this);
        return this.racine;
      },
      onRemove: function () { this.racine.remove(); }
    };
  }

  var btnReseau = Outils.bouton("🚋", "bouton-carte");
  btnReseau.id = "btn-transports";
  btnReseau.setAttribute("aria-label", "Afficher ou masquer le réseau de transport sur la carte");
  btnReseau.setAttribute("aria-pressed", "true");
  var btn3D = Outils.bouton("3D", "bouton-carte");
  btn3D.id = "btn-3d";
  // le nom commence par le texte visible (« 3D »), pour la commande vocale
  btn3D.setAttribute("aria-label", "3D : vue en relief des bâtiments");
  btn3D.setAttribute("aria-pressed", "false");
  // ouvre le panneau « Trace GPS » (traces.js) ; enfoncé pendant un enregistrement
  var btnTrace = Outils.bouton("●", "bouton-carte");
  btnTrace.id = "btn-trace";
  btnTrace.setAttribute("aria-label", "Trace GPS : enregistrer mon trajet");
  btnTrace.setAttribute("aria-pressed", "false");
  carte.addControl(groupeBoutons([btnReseau, btn3D, btnTrace]), "top-right");

  carte.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

  /* Le style de Protomaps référence quelques pictogrammes absents du jeu de
     sprites officiel (townhall, hospital, station). Un substitut transparent
     évite un avertissement par tuile ; le libellé du lieu reste affiché. */
  carte.on("styleimagemissing", function (ev) {
    if (!carte.hasImage(ev.id)) {
      carte.addImage(ev.id, { width: 1, height: 1, data: new Uint8Array(4) });
    }
  });

  // ---------- thème et relief ----------
  function changerTheme(nouveau) {
    if (nouveau === theme) return;
    theme = nouveau;
    appliquerTheme();
    carte.setStyle(construireStyle(theme), { validate: VALIDER_STYLE });
  }

  function basculerTheme() {
    changerTheme(theme === "sombre" ? "clair" : "sombre");
    try { localStorage.setItem(CLE_THEME, theme); } catch (e) { /* stockage refusé */ }
  }

  /* Revenir au thème du système après un choix manuel. */
  function themeAutomatique() {
    try { localStorage.removeItem(CLE_THEME); } catch (e) { /* stockage refusé */ }
    changerTheme(systemeSombre.matches ? "sombre" : "clair");
  }

  // le système change de thème (coucher du soleil, réglage) : on suit, sauf
  // si l'utilisateur a choisi lui-même
  var suivreSysteme = function () {
    if (!themeChoisi()) changerTheme(systemeSombre.matches ? "sombre" : "clair");
  };
  if (systemeSombre.addEventListener) systemeSombre.addEventListener("change", suivreSysteme);
  else if (systemeSombre.addListener) systemeSombre.addListener(suivreSysteme);

  btn3D.addEventListener("click", function () {
    en3D = !en3D;
    btn3D.setAttribute("aria-pressed", String(en3D));
    if (carte.getLayer("batiments-3d")) {
      carte.setLayoutProperty("batiments-3d", "visibility", en3D ? "visible" : "none");
    }
    carte.easeTo({ pitch: en3D ? 60 : 0, duration: 600 });
  });

  // ---------- Recherche ----------
  // entrée : [nom, lat, lon, type, contexte, donnée propre au type]
  var indexRues = null;
  var entreesParSource = {};   // arrêts, musées, lieux personnels…
  var index = null;
  var indexNormalise = null;
  var marqueur = null;

  function normaliser(s) {
    return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  function reconstruireIndex() {
    index = (indexRues || []).slice();
    Object.keys(entreesParSource).forEach(function (source) {
      index = index.concat(entreesParSource[source]);
    });
    indexNormalise = index.map(function (e) { return normaliser(e[0]); });
  }

  function chargerIndex() {
    if (indexRues) return Promise.resolve();
    return fetch("data/rues.json")
      .then(function (r) {
        if (!r.ok) throw new Error("rues.json indisponible");
        return r.json();
      })
      .then(function (donnees) {
        indexRues = donnees;
        reconstruireIndex();
      })
      .catch(function (e) {
        // sans les rues, on cherche au moins dans les arrêts, musées et lieux
        console.warn("Index des rues indisponible :", e.message);
        if (!index) { index = []; indexNormalise = []; }
        var sansRues = indexRues;
        indexRues = [];
        reconstruireIndex();
        indexRues = sansRues;       // nouvel essai à la prochaine recherche
      });
  }

  /* Remplace les entrées d'une source (« arrets », « musees », « poi »).
     Remplacer plutôt qu'ajouter : les lieux personnels changent en cours de
     session, et une entrée supprimée doit disparaître de la recherche. */
  function definirEntreesRecherche(source, entrees) {
    entreesParSource[source] = entrees;
    if (indexRues) reconstruireIndex();
  }

  var PRIORITE = { arret: 0, poi: 0, musee: 1 };

  /* Entrées correspondant à la requête, les plus pertinentes d'abord. */
  function trouver(requete, maximum) {
    var q = normaliser(requete.trim());
    if (q.length < 2 || !indexNormalise) return [];
    // Tout l'index est parcouru (10 000 entrées : négligeable). S'arrêter aux
    // 60 premières correspondances, rues en tête, cachait les arrêts et les
    // lieux personnels pour un mot courant (« place », « pont »).
    var resultats = [];
    for (var i = 0; i < indexNormalise.length; i++) {
      var pos = indexNormalise[i].indexOf(q);
      if (pos !== -1) resultats.push([pos, i]);
    }
    // d'abord les noms qui commencent par la requête, puis arrêts et lieux
    // personnels avant les rues
    resultats.sort(function (a, b) {
      if (a[0] !== b[0]) return a[0] - b[0];
      var pa = PRIORITE[index[a[1]][3]], pb = PRIORITE[index[b[1]][3]];
      return (pa === undefined ? 2 : pa) - (pb === undefined ? 2 : pb);
    });
    return resultats.slice(0, maximum).map(function (r) { return index[r[1]]; });
  }

  function chercher(requete, maximum) {
    return chargerIndex().then(function () {
      return trouver(requete, maximum || 8);
    });
  }

  function libelleType(entree) {
    if (entree[3] === "arret") return "arrêt " + (entree[4] || "");
    if (entree[3] === "musee") return "musée";
    if (entree[3] === "poi") return "mon lieu";
    if (entree[3] === "lieu") return "localité";
    return entree[4] || "rue";
  }

  /* Champ à suggestions, commun à la recherche principale et aux champs
     « Départ » / « Arrivée » de l'itinéraire (qui n'avaient pas de navigation
     au clavier). Suit le modèle « combobox » : le focus reste dans le champ,
     les flèches déplacent une option active annoncée par
     aria-activedescendant, Entrée la choisit, Échap ferme. */
  var compteurListes = 0;

  function brancherRecherche(champ, liste, options) {
    var maximum = options.maximum || 8;
    var entrees = [];
    var active = -1;
    if (!liste.id) liste.id = "suggestions-" + (++compteurListes);
    liste.setAttribute("role", "listbox");
    champ.setAttribute("role", "combobox");
    champ.setAttribute("aria-autocomplete", "list");
    champ.setAttribute("aria-controls", liste.id);
    champ.setAttribute("aria-expanded", "false");

    function fermer() {
      liste.hidden = true;
      liste.textContent = "";
      entrees = [];
      active = -1;
      champ.setAttribute("aria-expanded", "false");
      champ.removeAttribute("aria-activedescendant");
    }

    function choisir(entree) {
      fermer();
      champ.value = entree[0];
      options.surChoix(entree);
    }

    function activer(i) {
      var items = liste.querySelectorAll("[role=option]:not([aria-disabled])");
      if (!items.length) return;
      if (active >= 0 && items[active]) items[active].classList.remove("actif");
      active = (i + items.length) % items.length;
      items[active].classList.add("actif");
      items[active].scrollIntoView({ block: "nearest" });
      champ.setAttribute("aria-activedescendant", items[active].id);
    }

    function afficher() {
      var requete = champ.value;
      if (normaliser(requete.trim()).length < 2) { fermer(); return; }
      chercher(requete, maximum).then(function (resultats) {
        if (champ.value !== requete) return;        // une frappe plus récente arrive
        liste.textContent = "";
        entrees = resultats;
        active = -1;
        champ.removeAttribute("aria-activedescendant");
        if (!resultats.length) {
          var vide = Outils.el("li", "vide", "Aucun résultat");
          vide.setAttribute("role", "option");
          vide.setAttribute("aria-disabled", "true");
          liste.appendChild(vide);
        }
        resultats.forEach(function (entree, i) {
          var li = Outils.el("li");
          li.id = liste.id + "-" + i;
          li.setAttribute("role", "option");
          li.appendChild(Outils.el("span", null, entree[0]));
          var remarquable = entree[3] === "arret" || entree[3] === "musee" || entree[3] === "poi";
          li.appendChild(Outils.el("span", "type" + (remarquable ? " arret" : ""), libelleType(entree)));
          // garde le focus dans le champ : sans cela, il se ferme avant le clic
          li.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
          li.addEventListener("click", function () { choisir(entree); });
          liste.appendChild(li);
        });
        liste.hidden = false;
        champ.setAttribute("aria-expanded", "true");
      }).catch(function () { fermer(); });
    }

    champ.addEventListener("input", afficher);
    champ.addEventListener("focus", function () {
      if (champ.value.trim().length >= 2 && options.rouvrirAuFocus) afficher();
    });
    champ.addEventListener("blur", function () { setTimeout(fermer, 150); });
    champ.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowDown") { ev.preventDefault(); if (liste.hidden) afficher(); else activer(active + 1); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); activer(active - 1); }
      else if (ev.key === "Enter") {
        var cible = active >= 0 ? entrees[active] : entrees[0];
        if (cible) { ev.preventDefault(); choisir(cible); }
      } else if (ev.key === "Escape" && !liste.hidden) {
        ev.stopPropagation();           // ne ferme pas aussi la fiche
        fermer();
      }
    });
    return { fermer: fermer };
  }

  function allerA(entree) {
    var champ = document.getElementById("champ-recherche");
    champ.blur();
    if (marqueur) { marqueur.remove(); marqueur = null; }

    // arrêts, musées et lieux personnels ouvrent directement leur fiche
    if (entree[3] === "arret" || entree[3] === "musee" || entree[3] === "poi") {
      carte.flyTo({ center: [entree[2], entree[1]], zoom: 16.5 });
      if (entree[3] === "arret") Transports.ouvrirFicheStation(entree[5]);
      else if (entree[3] === "musee") Musees.ouvrirFiche(entree[5]);
      else Poi.ouvrirFiche(entree[5]);
      return;
    }
    marqueur = new maplibregl.Marker({ color: "#1a5fb4" })
      .setLngLat([entree[2], entree[1]])
      .addTo(carte);
    carte.flyTo({ center: [entree[2], entree[1]], zoom: entree[3] === "lieu" ? 14.5 : 16.5 });
  }

  brancherRecherche(
    document.getElementById("champ-recherche"),
    document.getElementById("resultats"),
    { maximum: 9, surChoix: allerA, rouvrirAuFocus: true }
  );

  /* Position récente (moins de deux minutes) relevée par le bouton de la
     carte, ou null. */
  function positionConnue() {
    if (dernierePosition && Date.now() - dernierePosition.quand < 120000) return dernierePosition;
    return null;
  }

  // ---------- cadrage ----------

  /* Cadre la carte sur une suite de points [lon, lat…], dans la partie que
     ni la barre ni la fiche ouverte ne recouvrent : sur téléphone la fiche
     occupe le bas de l'écran, sur grand écran un bloc à gauche. */
  function cadrer(points) {
    if (!points || !points.length) return;
    var bornes = new maplibregl.LngLatBounds();
    points.forEach(function (p) { bornes.extend([p[0], p[1]]); });
    var marges = { top: 130, bottom: 40, left: 40, right: 60 };
    var fiche = document.getElementById("fiche");
    if (fiche && !fiche.hidden) {
      var r = fiche.getBoundingClientRect();
      if (r.width >= window.innerWidth - 2) marges.bottom = Math.round(r.height) + 30;
      else marges.left = Math.round(r.right) + 30;
    }
    // sur un petit écran tenu en paysage, les marges peuvent dépasser la carte
    if (marges.top + marges.bottom > window.innerHeight - 80) { marges.top = 60; marges.bottom = 40; }
    if (marges.left + marges.right > window.innerWidth - 80) { marges.left = 40; marges.right = 40; }
    carte.fitBounds(bornes, { padding: marges, maxZoom: 17, duration: 700 });
  }

  // ---------- choix d'un point sur la carte ----------

  /* Un viseur fixe au centre de la carte, qu'on déplace dessous, puis un
     bouton pour valider. Plus précis qu'un toucher (le doigt cache le point
     visé), et sans conflit avec les arrêts, musées et commerces, qui ouvrent
     déjà leur fiche quand on les touche. Promesse de { lat, lon }, ou de null
     si l'utilisateur renonce. Les éléments ne sont créés qu'au premier usage. */
  var choix = null;        // { viseur, barre, texte, resoudre }

  function terminerChoix(point) {
    if (!choix || !choix.resoudre) return;
    var resoudre = choix.resoudre;
    choix.resoudre = null;
    choix.viseur.hidden = true;
    choix.barre.hidden = true;
    resoudre(point);
  }

  function choisirPoint(consigne) {
    if (!choix) {
      choix = { viseur: Outils.el("div"), barre: Outils.el("div"), texte: Outils.el("p"), resoudre: null };
      choix.viseur.id = "viseur";
      choix.viseur.setAttribute("aria-hidden", "true");
      choix.barre.id = "choix-point";
      // « region » nommée : un repère de page, comme la fiche qu'elle remplace
      choix.barre.setAttribute("role", "region");
      choix.barre.setAttribute("aria-label", "Choix d'un point sur la carte");
      choix.texte.id = "choix-point-texte";
      choix.texte.tabIndex = -1;
      choix.barre.appendChild(choix.texte);
      var actions = Outils.el("div", "actions");
      actions.appendChild(Outils.bouton("Choisir ce point", "btn-principal", function () {
        var c = carte.getCenter();
        terminerChoix({ lat: c.lat, lon: c.lng });
      }));
      actions.appendChild(Outils.bouton("Annuler", null, function () { terminerChoix(null); }));
      choix.barre.appendChild(actions);
      document.body.appendChild(choix.viseur);
      document.body.appendChild(choix.barre);
      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && choix.resoudre) terminerChoix(null);
      });
    }
    terminerChoix(null);             // un choix resté ouvert est abandonné
    choix.texte.textContent = consigne;
    choix.viseur.hidden = false;
    choix.barre.hidden = false;
    choix.texte.focus({ preventScroll: true });
    return new Promise(function (resolve) { choix.resoudre = resolve; });
  }

  return {
    instance: function () { return carte; },
    themeSombre: function () { return theme === "sombre"; },
    basculerTheme: basculerTheme,
    surStyle: surStyle,
    stylePret: function () { return stylePret; },
    themeChoisi: themeChoisi,
    themeAutomatique: themeAutomatique,
    definirEntreesRecherche: definirEntreesRecherche,
    brancherRecherche: brancherRecherche,
    chercher: chercher,
    positionConnue: positionConnue,
    cadrer: cadrer,
    choisirPoint: choisirPoint
  };
})();
