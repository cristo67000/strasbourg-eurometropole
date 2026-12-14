/* Réseau CTS : couches cartographiques, fiche arrêt et prochains passages.
   Les données et tout le calcul horaire viennent de reseau.js (hors ligne). */
"use strict";

var Transports = (function () {
  var carte = null;
  var visible = true;
  var ligneIsolee = null; // indicatif de la ligne mise en évidence
  var tarifs = null;
  var dernierTrajet = [];  // tronçons de l'itinéraire affiché (rejoués avec les couches)

  var JOURS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

  var formaterHeure = Reseau.formaterHeure;
  var prochainsPassages = Reseau.prochainsPassages;
  var premiersPassages = Reseau.premiersPassages;

  // ---------- couches cartographiques ----------
  // « mixte » : arrêt desservi à la fois par une ligne de tram (GTFS type 0)
  // et une ligne de bus (type 3) — cas fréquent aux grands pôles d'échange
  // (Homme de Fer, Gare Centrale…), à distinguer visuellement des arrêts
  // purement tram ou purement bus.
  function modeStation(station) {
    if (station[5] === "SNCF") return "gare";
    var lignes = Reseau.lignes();
    var tram = false, bus = false;
    station[4].forEach(function (l) {
      if (lignes[l].type === 0) tram = true; else bus = true;
    });
    if (tram && bus) return "mixte";
    return tram ? "tram" : "bus";
  }

  var LIBELLES_MODE = { tram: "Tram", bus: "Bus", mixte: "Tram + Bus", gare: "Gare SNCF" };

  function geojsonStations() {
    var lignes = Reseau.lignes();
    var rang = { gare: 0, mixte: 1, tram: 2, bus: 3 };
    return {
      type: "FeatureCollection",
      features: Reseau.stations().map(function (s, idx) {
        var mode = modeStation(s);
        return {
          type: "Feature",
          id: idx,
          properties: {
            idx: idx, nom: s[1], mode: mode,
            refs: s[4].map(function (l) { return lignes[l].nom; }).join(" "),
            tri: rang[mode]
          },
          geometry: { type: "Point", coordinates: [s[3], s[2]] }
        };
      })
    };
  }

  // ---------- icônes tram / bus / mixte ----------
  // Dessinées au canvas (pas d'asset externe à charger ni à précacher) :
  // pastille colorée + pictogramme emoji, lisible sans dépendre de la seule
  // couleur (accessibilité daltonisme). L'icône « mixte » est une pilule à
  // deux moitiés, une par mode, pour montrer clairement les deux à la fois.
  function canvasMixte(couleurTram, couleurBus, glypheTram, glypheBus) {
    var l = 96, h = 64, r = h / 2;
    var ctx = Outils.contexteImage(l, h);   // relecture des pixels sans la carte graphique
    function moitie(x0, x1, couleur) {
      ctx.beginPath();
      ctx.moveTo(x0, 2);
      ctx.lineTo(x1, 2);
      ctx.lineTo(x1, h - 2);
      ctx.lineTo(x0, h - 2);
      ctx.closePath();
      ctx.fillStyle = couleur;
      ctx.fill();
    }
    // corps arrondi aux deux bouts, coupé au milieu par les deux rectangles
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(r, 2);
    ctx.arcTo(2, 2, 2, r, r);
    ctx.arcTo(2, h - 2, r, h - 2, r);
    ctx.lineTo(l - r, h - 2);
    ctx.arcTo(l - 2, h - 2, l - 2, r, r);
    ctx.arcTo(l - 2, 2, l - r, 2, r);
    ctx.closePath();
    ctx.clip();
    moitie(0, l / 2, couleurTram);
    moitie(l / 2, l, couleurBus);
    ctx.restore();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(r, 2);
    ctx.arcTo(2, 2, 2, r, r);
    ctx.arcTo(2, h - 2, r, h - 2, r);
    ctx.lineTo(l - r, h - 2);
    ctx.arcTo(l - 2, h - 2, l - 2, r, r);
    ctx.arcTo(l - 2, 2, l - r, 2, r);
    ctx.closePath();
    ctx.stroke();
    ctx.font = "28px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(glypheTram, l / 4, h / 2 + 2);
    ctx.fillText(glypheBus, l * 3 / 4, h / 2 + 2);
    return ctx.getImageData(0, 0, l, h);
  }

  function ajouterIcones() {
    if (carte.hasImage("cts-icone-tram")) return;
    carte.addImage("cts-icone-tram", Outils.iconePastille("#c8102e", "🚊"), { pixelRatio: 2 });
    carte.addImage("cts-icone-bus", Outils.iconePastille("#1a5fb4", "🚌"), { pixelRatio: 2 });
    carte.addImage("cts-icone-mixte", canvasMixte("#c8102e", "#1a5fb4", "🚊", "🚌"), { pixelRatio: 2 });
  }

  /* Idempotente : appelée dès que le réseau est chargé puis à chaque
     « styledata » — un changement de thème reconstruit le style et supprime
     les couches maison. On se fie à « styledata » et non à isStyleLoaded(),
     qui reste faux jusqu'au premier rendu (donc indéfiniment si l'onglet
     n'est pas affiché). */
  function ajouterCouches() {
    // « styledata » peut survenir avant la fin du fetch de reseau.json (pas
    // seulement à l'ouverture de l'app : aussi après chaque changement de
    // thème, qui reconstruit tout le style) — reseauPret() vérifie les
    // données elles-mêmes, pas seulement que l'accesseur existe (toujours
    // vrai). Sans ce garde-fou : exception dans geojsonStations(), la source
    // cts-traces reste seule ajoutée, et le guard ci-dessous bloque alors
    // tout nouvel essai pour le reste de la session.
    if (!carte || !Reseau.reseauPret() || !Carte.stylePret()) return;
    if (carte.getSource("cts-traces")) return;

    carte.addSource("cts-traces", { type: "geojson", data: "data/cts-traces.geojson" });
    carte.addSource("cts-stations", { type: "geojson", data: geojsonStations() });
    ajouterIcones();

    var vis = visible ? "visible" : "none";
    var sombre = Carte.themeSombre();

    carte.addLayer({
      id: "cts-traces-halo",
      type: "line",
      source: "cts-traces",
      layout: { visibility: vis, "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": sombre ? "#000000" : "#ffffff",
        "line-opacity": 0.55,
        "line-width": [
          "interpolate", ["linear"], ["zoom"],
          11, ["case", ["==", ["get", "mode"], "tram"], 5, 3],
          16, ["case", ["==", ["get", "mode"], "tram"], 11, 7]
        ]
      }
    });

    carte.addLayer({
      id: "cts-traces-lignes",
      type: "line",
      source: "cts-traces",
      layout: { visibility: vis, "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "couleur"],
        "line-width": [
          "interpolate", ["linear"], ["zoom"],
          11, ["case", ["==", ["get", "mode"], "tram"], 3, 1.6],
          16, ["case", ["==", ["get", "mode"], "tram"], 7, 4]
        ]
      }
    });

    carte.addLayer({
      id: "cts-stations-points",
      type: "circle",
      source: "cts-stations",
      layout: { visibility: vis },
      paint: {
        // les gares restent visibles bien plus tôt que les arrêts de bus
        "circle-radius": [
          "interpolate", ["linear"], ["zoom"],
          9, ["match", ["get", "mode"], "gare", 3.5, "tram", 1.5, 0],
          11, ["match", ["get", "mode"], "gare", 5, "tram", 3.5, 1.8],
          14, ["match", ["get", "mode"], "gare", 6.5, "tram", 5.5, 3.5],
          17, ["match", ["get", "mode"], "gare", 9, "tram", 8, 6]
        ],
        "circle-color": sombre ? "#1b1b1b" : "#ffffff",
        "circle-stroke-color": ["match", ["get", "mode"],
          "gare", "#1c1c1c", "tram", "#c8102e", "#1a5fb4"],
        "circle-stroke-width": [
          "interpolate", ["linear"], ["zoom"],
          11, ["case", ["==", ["get", "mode"], "gare"], 2, 1],
          16, ["case", ["==", ["get", "mode"], "gare"], 3.5, 2.5]
        ]
      }
    });

    carte.addLayer({
      id: "cts-stations-noms",
      type: "symbol",
      source: "cts-stations",
      minzoom: 11,
      layout: {
        visibility: vis,
        // au loin, seules les gares sont nommées : les 569 arrêts CTS
        // saturaient la carte
        "text-field": ["step", ["zoom"],
          ["case", ["==", ["get", "mode"], "gare"], ["get", "nom"], ""],
          14, ["get", "nom"]],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 11, 11, 14, 10, 17, 13],
        "text-offset": [0, 1.1],
        "text-anchor": "top",
        "text-optional": true,
        "symbol-sort-key": ["get", "tri"]
      },
      paint: {
        "text-color": sombre ? "#f0f0f0" : "#1c1c1c",
        "text-halo-color": sombre ? "#111111" : "#ffffff",
        "text-halo-width": 1.6
      }
    });

    // Pictogrammes tram/bus/mixte, en plus des pastilles ci-dessus (gardées
    // pour rester visibles très dézoomé). N'apparaissent qu'à partir d'un
    // zoom où chaque arrêt est individuellement cliquable, pour ne pas
    // surcharger la carte. Les gares SNCF n'ont pas d'icône dédiée ici
    // (mode "gare" absent du match) : elles gardent leur seule pastille,
    // déjà distincte (plus grande, liseré sombre) — hors du périmètre
    // demandé (distinguer tram/bus).
    carte.addLayer({
      id: "cts-stations-icones",
      type: "symbol",
      source: "cts-stations",
      minzoom: 13,
      layout: {
        visibility: vis,
        "icon-image": ["match", ["get", "mode"],
          "tram", "cts-icone-tram",
          "bus", "cts-icone-bus",
          "mixte", "cts-icone-mixte",
          ""],
        "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.22, 15, 0.32, 18, 0.5],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "symbol-sort-key": ["get", "tri"]
      }
    });

    // couche d'itinéraire, posée au-dessus et alimentée par itineraires.js
    // `dernierTrajet` : un changement de thème reconstruit le style, le trajet
    // affiché doit réapparaître
    carte.addSource("trajet", {
      type: "geojson", data: { type: "FeatureCollection", features: dernierTrajet }
    });
    carte.addLayer({
      id: "trajet-contour",
      type: "line",
      source: "trajet",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": sombre ? "#000000" : "#ffffff",
        "line-width": 10, "line-opacity": 0.8
      }
    });
    // deux couches distinctes : line-dasharray n'accepte pas d'expression
    // liée aux données, un trait pointillé ne peut donc pas être conditionnel
    carte.addLayer({
      id: "trajet-marche",
      type: "line",
      source: "trajet",
      filter: ["==", ["get", "mode"], "marche"],
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": sombre ? "#c8c8c8" : "#555555",
        "line-width": 4,
        "line-dasharray": [1, 1.6]
      }
    });
    carte.addLayer({
      id: "trajet-trait",
      type: "line",
      source: "trajet",
      filter: ["!=", ["get", "mode"], "marche"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "couleur"], "line-width": 5.5 }
    });

    if (ligneIsolee) appliquerIsolement();

  }

  function basculerVisibilite(force) {
    visible = typeof force === "boolean" ? force : !visible;
    ["cts-traces-halo", "cts-traces-lignes", "cts-stations-points", "cts-stations-noms", "cts-stations-icones"]
      .forEach(function (id) {
        if (carte.getLayer(id)) {
          carte.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
        }
      });
    document.getElementById("btn-transports").setAttribute("aria-pressed", String(visible));
    return visible;
  }

  function appliquerIsolement() {
    var filtre = ligneIsolee ? ["==", ["get", "ref"], ligneIsolee] : null;
    ["cts-traces-halo", "cts-traces-lignes"].forEach(function (id) {
      if (carte.getLayer(id)) carte.setFilter(id, filtre);
    });
    if (carte.getLayer("cts-stations-points")) {
      var filtreStations = null;
      if (ligneIsolee) {
        var idxLigne = -1;
        Reseau.lignes().forEach(function (l, i) { if (l.nom === ligneIsolee) idxLigne = i; });
        var idsStations = [];
        Reseau.stations().forEach(function (s, i) {
          if (s[4].indexOf(idxLigne) !== -1) idsStations.push(i);
        });
        filtreStations = ["in", ["get", "idx"], ["literal", idsStations]];
      }
      carte.setFilter("cts-stations-points", filtreStations);
      carte.setFilter("cts-stations-noms", filtreStations);
      if (carte.getLayer("cts-stations-icones")) {
        carte.setFilter("cts-stations-icones", filtreStations);
      }
    }
    var indicateur = document.getElementById("chip-isolement");
    if (ligneIsolee) {
      indicateur.hidden = false;
      indicateur.textContent = "Ligne " + ligneIsolee + " ✕";
    } else {
      indicateur.hidden = true;
    }
  }

  function isoler(ref) {
    ligneIsolee = ref || null;
    appliquerIsolement();
  }

  // ---------- fiche (panneau bas) ----------
  function elementFiche() { return document.getElementById("fiche"); }

  function fermerFiche() {
    elementFiche().hidden = true;
    document.getElementById("fiche-corps").textContent = "";
    effacerTrajet();
    // le focus retourne au bouton qui avait ouvert le panneau — pas à un
    // champ de saisie, qui ferait surgir le clavier du téléphone
    if (retourFocus && retourFocus.isConnected && retourFocus.tagName === "BUTTON") {
      retourFocus.focus({ preventScroll: true });
    }
    retourFocus = null;
  }

  function effacerTrajet() {
    dernierTrajet = [];
    if (carte && carte.getSource("trajet")) {
      carte.getSource("trajet").setData({ type: "FeatureCollection", features: [] });
    }
  }

  /* Alimente la couche d'itinéraire ; appelée par itineraires.js. */
  function dessinerTrajet(features) {
    dernierTrajet = features;
    if (!carte || !carte.getSource("trajet")) return;
    carte.getSource("trajet").setData({ type: "FeatureCollection", features: features });
    var bornes = new maplibregl.LngLatBounds();
    features.forEach(function (f) {
      f.geometry.coordinates.forEach(function (c) { bornes.extend(c); });
    });
    if (!bornes.isEmpty()) {
      carte.fitBounds(bornes, { padding: { top: 90, bottom: 340, left: 40, right: 40 } });
    }
  }

  function badgeLigne(idxLigne) {
    var l = Reseau.lignes()[idxLigne];
    var span = Outils.el("span", "badge", l.nom);
    span.style.backgroundColor = l.couleur;
    // plusieurs lignes sont livrées en blanc sur vert ou orange clair :
    // on garde la couleur du GTFS seulement si elle reste lisible
    span.style.color = Outils.texteLisible(l.couleur, l.texte);
    return span;
  }

  function nomLigne(l) {
    return (l.agence === "SNCF" ? "Train " : l.type === 0 ? "Tram " : "Bus ") + l.nom;
  }

  /* Badge cliquable : un vrai bouton (clavier, lecteur d'écran) dont la zone
     tactile dépasse la pastille colorée. */
  function boutonLigne(idxLigne) {
    var l = Reseau.lignes()[idxLigne];
    var b = Outils.bouton(null, "bouton-badge", function () { ouvrirFicheLigne(idxLigne); });
    b.setAttribute("aria-label", nomLigne(l) + (l.desc ? " : " + l.desc : ""));
    b.appendChild(badgeLigne(idxLigne));
    return b;
  }

  var retourFocus = null;   // élément à qui rendre le focus à la fermeture

  /* Ouvre (ou réutilise) le panneau du bas et renvoie son corps, vidé.
     Le focus va sur le titre quand le panneau s'ouvre ou change de sujet :
     au clavier et au lecteur d'écran, on sait qu'un panneau vient d'arriver
     et la tabulation suivante entre dedans. */
  function ouvrirFiche(titre, sousTitre) {
    var fiche = elementFiche();
    var titreEl = document.getElementById("fiche-titre");
    var corps = document.getElementById("fiche-corps");
    var change = fiche.hidden || titreEl.textContent !== titre;
    var focusDedans = corps.contains(document.activeElement);
    if (fiche.hidden) retourFocus = document.activeElement;
    fiche.hidden = false;
    titreEl.textContent = titre;
    document.getElementById("fiche-sous-titre").textContent = sousTitre || "";
    corps.textContent = "";
    corps.scrollTop = 0;
    if (change || focusDedans) titreEl.focus({ preventScroll: true });
    return corps;
  }

  /* Attente relative pour ce qui arrive dans l'heure, heure d'horloge au-delà :
     « 3 min » est plus parlant qu'un horaire, « 22:03 » plus qu'« dans 815 min ». */
  function ligneDePassages(groupe) {
    var l = Outils.el("div", "passage");
    l.appendChild(badgeLigne(groupe.ligne));

    var ligne = Reseau.lignes()[groupe.ligne];
    var dest = Outils.el("span", "destination", Reseau.destinations()[groupe.dest]);
    // les lignes SNCF portent un code interne (« C33 », « 651B ») : leur nom
    // long dit de quel train il s'agit
    if (ligne.agence === "SNCF" && ligne.desc) {
      dest.appendChild(Outils.el("small", null, ligne.desc));
    }
    l.appendChild(dest);

    l.appendChild(Outils.el("span", "heures", groupe.passages.map(function (p) {
      if (p.dans === null || p.dans > 60) return formaterHeure(p.heure);
      if (p.dans === 0) return "à l'approche";
      return p.dans + " min";
    }).join(" · ")));
    return l;
  }

  // ---------- lignes et directions (arrêt suivant dans chaque sens) ----------

  /* Pour chaque ligne desservant la station, ses directions (identifiées par
     leur terminus) qui passent par cette station, et l'arrêt suivant dans
     chacune. S'appuie sur `ligne.parcours` (reseau.json) — le même jeu de
     tracés déjà utilisé par la fiche ligne (ouvrirFicheLigne) — plutôt que
     de reparcourir les motifs horaires : ce sont les tracés canoniques des
     deux sens (jusqu'à 4 pour une ligne à branches), pas les variantes de
     service ponctuelles (renforts, courses tronquées) qui gonfleraient la
     liste sans rien apporter d'utile ici. */
  function directionsStation(idxStation) {
    var lignes = Reseau.lignes();
    var station = Reseau.stations()[idxStation];
    return station[4].map(function (idxLigne) {
      var parDest = {};
      lignes[idxLigne].parcours.forEach(function (pair) {
        var arrets = pair[1], position = arrets.indexOf(idxStation);
        if (position === -1) return;
        var prochain = position + 1 < arrets.length ? arrets[position + 1] : null;
        var existant = parDest[pair[0]];
        if (!existant || (existant.prochain === null && prochain !== null)) {
          parDest[pair[0]] = { dest: pair[0], prochain: prochain };
        }
      });
      var directions = Object.keys(parDest).map(function (k) { return parDest[k]; });
      directions.sort(function (a, b) {
        return Reseau.destinations()[a.dest].localeCompare(Reseau.destinations()[b.dest], "fr");
      });
      return { idxLigne: idxLigne, directions: directions };
    }).filter(function (e) { return e.directions.length; })
      .sort(function (a, b) {
        return lignes[a.idxLigne].nom.localeCompare(lignes[b.idxLigne].nom, "fr", { numeric: true });
      });
  }

  function blocDirections(entreeLigne) {
    var bloc = document.createElement("div");
    bloc.className = "ligne-directions";
    var titre = Outils.el("p", "titre-directions");
    titre.appendChild(badgeLigne(entreeLigne.idxLigne));
    bloc.appendChild(titre);

    var ul = document.createElement("ul");
    ul.className = "directions";
    entreeLigne.directions.forEach(function (d) {
      var li = document.createElement("li");
      var nom = document.createElement("span");
      nom.className = "direction-nom";
      nom.textContent = "Direction " + Reseau.destinations()[d.dest];
      li.appendChild(nom);
      var prochain = document.createElement("span");
      prochain.className = "direction-prochain";
      prochain.textContent = d.prochain !== null
        ? "prochain arrêt : " + Reseau.stations()[d.prochain][1]
        : "terminus de cette ligne";
      li.appendChild(prochain);
      ul.appendChild(li);
    });
    bloc.appendChild(ul);
    return bloc;
  }

  function ouvrirFicheStation(idxStation) {
    var station = Reseau.stations()[idxStation];
    ouvrirFiche(station[1], "Chargement des horaires…");

    Reseau.charger().then(function () {
      var maintenant = new Date();
      var gare = station[5] === "SNCF";
      var agence = gare ? "SNCF" : "CTS";
      var corps = ouvrirFiche(
        (gare ? "Gare de " : "") + station[1],
        JOURS[Reseau.jourSemaineLundi0(maintenant)] + " " +
          formaterHeure(Reseau.minuteDuJour(maintenant)) + " · " +
          LIBELLES_MODE[modeStation(station)]
      );

      // 1. période couverte : dit pourquoi il n'y a (bientôt) plus de passages
      Apropos.signalerValidite();   // l'appli peut être restée ouverte plusieurs jours
      var validite = Reseau.etatValidite(agence, maintenant);
      var alerte = Apropos.blocAlerte(validite);
      if (alerte) corps.appendChild(alerte);

      // 2. prochains passages, en premier : c'est ce qu'on vient chercher.
      // Sans borne haute : la journée peut n'avoir de desserte qu'en soirée
      // (station fermée pendant le Marché de Noël, service réduit), et
      // l'annoncer vaut mieux que renvoyer l'utilisateur au lendemain.
      corps.appendChild(Outils.el("h3", null, "Prochains passages"));
      var conteneurPassages = Outils.el("div", "passages");
      corps.appendChild(conteneurPassages);
      var groupes = prochainsPassages(idxStation, maintenant, Infinity);
      if (groupes.length) {
        if (groupes[0].passages[0].dans > 180) {
          conteneurPassages.appendChild(Outils.el("p", "note",
            "Aucun passage dans les 3 prochaines heures ; reprise à "
            + formaterHeure(groupes[0].passages[0].heure) + "."));
        }
        groupes.forEach(function (g) { conteneurPassages.appendChild(ligneDePassages(g)); });
      } else if (!validite || validite.etat !== "perime") {
        var suite = premiersPassages(idxStation, maintenant);
        conteneurPassages.appendChild(Outils.el("p", "note", suite
          ? "Plus de passage aujourd'hui. Premiers départs " +
            JOURS[Reseau.jourSemaineLundi0(suite.jour)] + " :"
          : "Aucun passage prévu à cet arrêt dans les sept jours qui viennent."));
        if (suite) {
          suite.liste.forEach(function (g) { conteneurPassages.appendChild(ligneDePassages(g)); });
        }
      }
      // remplace silencieusement les horaires théoriques ci-dessus si le
      // mode en ligne est configuré et répond à temps ; sinon ils restent.
      TempsReel.essayerStation(station, conteneurPassages);

      // 3. itinéraire depuis ou vers cet arrêt
      var actions = Outils.el("div", "actions");
      [["Partir d'ici", "definirDepart"], ["Aller ici", "definirArrivee"]]
        .forEach(function (paire) {
          actions.appendChild(Outils.bouton(paire[0], null, function () {
            Itineraires[paire[1]]({ lat: station[2], lon: station[3], nom: station[1] });
            Itineraires.ouvrir();
          }));
        });
      corps.appendChild(actions);

      // 4. lignes, puis directions et arrêt suivant — information
      // structurelle, repliée : utile parfois, jamais avant les passages
      var blocLignes = Outils.el("details", "repli");
      blocLignes.appendChild(Outils.el("summary", null,
        gare ? "Lignes desservant la gare (" + station[4].length + ")" : "Lignes et directions"));
      var badges = Outils.el("div", "badges");
      station[4].forEach(function (idxLigne) { badges.appendChild(boutonLigne(idxLigne)); });
      blocLignes.appendChild(badges);
      if (!gare) {
        directionsStation(idxStation).forEach(function (e) {
          blocLignes.appendChild(blocDirections(e));
        });
      } else {
        blocLignes.open = false;
      }
      corps.appendChild(blocLignes);

      var periode = validite
        ? ", valables du " + Outils.dateLisible(validite.debut) + " au " + Outils.dateLisible(validite.fin)
        : "";
      corps.appendChild(Outils.el("p", "note", gare
        ? "Horaires théoriques SNCF" + periode + ", sans tenir compte du trafic. Les trains " +
          "au départ vers l'extérieur de l'agglomération sont indiqués par leur " +
          "terminus ; tarifs et réservation sur sncf-connect.com."
        : "Horaires théoriques CTS" + periode + ", sans tenir compte du trafic."));
    }).catch(function (e) {
      ouvrirFiche(station[1], "").textContent = "Horaires indisponibles : " + Outils.messageErreur(e) + ".";
    });
  }

  function ouvrirFicheLigne(idxLigne) {
    var l = Reseau.lignes()[idxLigne];
    var corps = ouvrirFiche(nomLigne(l), l.desc);

    if (l.agence !== "SNCF") {
      var actions = Outils.el("div", "actions");
      actions.appendChild(Outils.bouton(
        ligneIsolee === l.nom ? "Afficher tout le réseau" : "Isoler sur la carte", null,
        function () {
          isoler(ligneIsolee === l.nom ? null : l.nom);
          ouvrirFicheLigne(idxLigne);
        }));
      corps.appendChild(actions);
    }

    if (!l.parcours.length) {
      corps.appendChild(Outils.el("p", "note", "Parcours non disponible pour cette ligne."));
      return;
    }

    l.parcours.forEach(function (pair) {
      corps.appendChild(Outils.el("h3", null, "→ " + Reseau.destinations()[pair[0]] +
        " (" + pair[1].length + " arrêts)"));
      var ul = Outils.el("ul", "parcours");
      pair[1].forEach(function (idxStation) {
        var li = Outils.el("li");
        li.appendChild(Outils.bouton(Reseau.stations()[idxStation][1], null, function () {
          var s = Reseau.stations()[idxStation];
          Carte.instance().flyTo({ center: [s[3], s[2]], zoom: 16 });
          ouvrirFicheStation(idxStation);
        }));
        ul.appendChild(li);
      });
      corps.appendChild(ul);
    });
  }

  function ouvrirListeLignes() {
    var lignes = Reseau.lignes();
    var corps = ouvrirFiche("Lignes", lignes.length + " lignes CTS et SNCF");
    var groupes = [
      ["Tram", function (l) { return l.agence === "CTS" && l.type === 0; }],
      ["Lignes structurantes", function (l) { return l.agence === "CTS" && /^C\d/.test(l.nom); }],
      ["Bus de nuit", function (l) { return l.agence === "CTS" && /^N\d/.test(l.nom); }],
      ["Bus", function (l) { return l.agence === "CTS"; }],
      ["Trains (SNCF)", function () { return true; }]
    ];
    var restants = lignes.map(function (l, i) { return i; });

    groupes.forEach(function (g) {
      var pris = restants.filter(function (i) { return g[1](lignes[i]); });
      if (!pris.length) return;
      restants = restants.filter(function (i) { return pris.indexOf(i) === -1; });

      corps.appendChild(Outils.el("h3", null, g[0]));
      var grille = Outils.el("div", "grille-lignes");
      pris.sort(function (a, b) {
        return lignes[a].nom.localeCompare(lignes[b].nom, "fr", { numeric: true });
      });
      pris.forEach(function (i) {
        var bouton = Outils.bouton(null, "carte-ligne", function () { ouvrirFicheLigne(i); });
        bouton.appendChild(badgeLigne(i));
        bouton.appendChild(Outils.el("span", null, lignes[i].desc));
        grille.appendChild(bouton);
      });
      corps.appendChild(grille);
    });
  }

  function ouvrirTarifs() {
    ouvrirFiche("Tarifs CTS", "Chargement…");
    var promesse = tarifs
      ? Promise.resolve(tarifs)
      : fetch("data/cts-tarifs.json").then(function (r) { return r.json(); })
          .then(function (d) { tarifs = d; return d; });

    promesse.then(function (t) {
      var corps = ouvrirFiche("Tarifs CTS", t.produits.length + " titres");
      var table = document.createElement("table");
      table.className = "tarifs";
      var tbody = document.createElement("tbody");
      t.produits.forEach(function (p) {
        var tr = document.createElement("tr");
        var tdNom = document.createElement("td");
        tdNom.textContent = p.nom;
        if (p.categorie) {
          var petit = document.createElement("small");
          petit.textContent = p.categorie;
          tdNom.appendChild(document.createElement("br"));
          tdNom.appendChild(petit);
        }
        var tdSupports = document.createElement("td");
        tdSupports.className = "supports";
        tdSupports.textContent = p.supports.join(", ");
        var tdPrix = document.createElement("td");
        tdPrix.className = "prix";
        tdPrix.textContent = p.prix === 0 ? "gratuit" : p.prix.toFixed(2) + " €";
        tr.appendChild(tdNom);
        tr.appendChild(tdSupports);
        tr.appendChild(tdPrix);
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      corps.appendChild(table);

      var note = document.createElement("p");
      note.className = "note";
      note.textContent = "Grille tarifaire embarquée (GTFS-Fares CTS) — à vérifier " +
        "auprès de la CTS avant achat.";
      corps.appendChild(note);
    }).catch(function (e) {
      ouvrirFiche("Tarifs CTS", "").textContent = "Tarifs indisponibles : " + Outils.messageErreur(e) + ".";
    });
  }

  // ---------- mise en route ----------
  function initialiser(instanceCarte) {
    carte = instanceCarte;

    document.getElementById("fiche-fermer").addEventListener("click", fermerFiche);
    document.getElementById("btn-transports").addEventListener("click", function () {
      basculerVisibilite();
    });
    document.getElementById("chip-lignes").addEventListener("click", ouvrirListeLignes);
    document.getElementById("chip-isolement").addEventListener("click", function () {
      isoler(null);
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && !elementFiche().hidden) fermerFiche();
    });
    // Chaque module démarre à part : une erreur dans l'un (au premier essai,
    // un appel à un module pas encore chargé, en mode avion seulement) ne doit
    // pas empêcher les suivants, ni le chargement du réseau plus bas.
    [["itinéraires", function () { Itineraires.initialiser(); }],
     ["trajets à pied et à vélo", function () { Trajets.initialiser(carte); }],
     ["trace GPS", function () { Traces.initialiser(carte); }],
     ["musées", function () { Musees.initialiser(carte); }],
     ["commerces", function () { Commerces.initialiser(carte); }],
     ["lieux personnels", function () { Poi.initialiser(carte); }],
     ["à propos", function () { Apropos.initialiser(); }]].forEach(function (module) {
      try { module[1](); } catch (e) { console.warn("Module « " + module[0] + " » non démarré :", e.message); }
    });

    // Écouteurs posés UNE fois : dans ajouterCouches(), rejouée à chaque
    // changement de thème, ils s'empilaient (un clic ouvrait la fiche autant
    // de fois qu'on avait changé de thème).
    ["cts-stations-points", "cts-stations-noms", "cts-stations-icones"].forEach(function (couche) {
      carte.on("click", couche, function (ev) {
        if (ev.features && ev.features.length) {
          ouvrirFicheStation(ev.features[0].properties.idx);
        }
      });
      carte.on("mouseenter", couche, function () {
        carte.getCanvas().style.cursor = "pointer";
      });
      carte.on("mouseleave", couche, function () {
        carte.getCanvas().style.cursor = "";
      });
    });
    Carte.surStyle(ajouterCouches);

    Reseau.chargerReseauSeul().then(function () {
      // une erreur de dessin ne doit pas passer pour « réseau indisponible »
      try { ajouterCouches(); } catch (e) { console.warn("Couches du réseau non posées :", e.message); }
      Apropos.signalerValidite();

      // arrêts et gares deviennent cherchables au même titre que les rues
      var lignes = Reseau.lignes();
      Carte.definirEntreesRecherche("arrets", Reseau.stations().map(function (s, idx) {
        var refs = s[4].map(function (l) { return lignes[l].nom; }).join(" ");
        var gare = s[5] === "SNCF";
        return [s[1], s[2], s[3], "arret", gare ? "gare SNCF" : refs, idx];
      }));

      // préchargement discret : la première fiche s'ouvre alors sans attente
      var differer = window.requestIdleCallback || function (f) { setTimeout(f, 2000); };
      differer(function () { Reseau.charger().catch(function () {}); });
    }).catch(function (e) {
      console.warn("Réseau indisponible :", e.message);
      document.getElementById("btn-transports").disabled = true;
      ["chip-itineraire", "chip-lignes"].forEach(function (id) {
        document.getElementById(id).hidden = true;
      });
    });
  }

  return {
    initialiser: initialiser,
    ouvrirFiche: ouvrirFiche,
    fermerFiche: fermerFiche,
    ouvrirFicheStation: ouvrirFicheStation,
    ouvrirFicheLigne: ouvrirFicheLigne,
    ouvrirTarifs: ouvrirTarifs,
    badgeLigne: badgeLigne,
    formaterHeure: formaterHeure,
    dessinerTrajet: dessinerTrajet,
    effacerTrajet: effacerTrajet
  };
})();

/* Amorçage : ce script est chargé en dernier des modules de la carte, `Carte`,
   `Reseau`, `Itineraires` et les autres sont donc disponibles. On n'attend pas
   l'événement « load » de la carte, qui suppose un premier rendu et n'arrive
   jamais si l'onglet reste masqué ; les couches sont posées sur « styledata »
   (Carte.surStyle). */
Transports.initialiser(Carte.instance());
