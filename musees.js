/* Musées et lieux de visite : couche cartographique, liste et fiches,
   entièrement hors ligne. Les horaires viennent d'OpenStreetMap ; leur
   interprétation est dans horaires.js. */
"use strict";

var Musees = (function () {
  var donnees = null;
  var chargement = null;
  var carte = null;

  // ---------- chargement et couche ----------
  function charger() {
    if (chargement) return chargement;
    chargement = fetch("data/musees.json")
      .then(function (r) {
        if (!r.ok) throw new Error("musees.json indisponible");
        return r.json();
      })
      .then(function (d) { donnees = d; return d; });
    chargement.catch(function () { chargement = null; });   // nouvel essai possible
    return chargement;
  }

  function geojson() {
    return {
      type: "FeatureCollection",
      features: donnees.lieux.map(function (l, idx) {
        return {
          type: "Feature", id: idx,
          properties: { idx: idx, nom: l.nom },
          geometry: { type: "Point", coordinates: [l.lon, l.lat] }
        };
      })
    };
  }

  function ajouterCouches() {
    if (!carte || !donnees || !Carte.stylePret()) return;
    if (carte.getSource("musees")) return;
    var sombre = Carte.themeSombre();

    carte.addSource("musees", { type: "geojson", data: geojson() });
    carte.addLayer({
      id: "musees-points",
      type: "circle",
      source: "musees",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 4, 15, 7, 17, 9],
        "circle-color": "#8e44ad",
        "circle-stroke-color": sombre ? "#1b1b1b" : "#ffffff",
        "circle-stroke-width": 2
      }
    });
    carte.addLayer({
      id: "musees-noms",
      type: "symbol",
      source: "musees",
      minzoom: 13,
      layout: {
        "text-field": ["get", "nom"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 13],
        "text-offset": [0, 1.2],
        "text-anchor": "top",
        "text-optional": true
      },
      paint: {
        "text-color": "#8e44ad",
        "text-halo-color": sombre ? "#111111" : "#ffffff",
        "text-halo-width": 1.8
      }
    });

  }

  // ---------- fiches ----------
  function ouvrirFiche(idx) {
    var lieu = donnees.lieux[idx];
    var corps = Transports.ouvrirFiche(lieu.nom, lieu.adresse || "");

    if (lieu.photo) {
      var figure = Outils.el("figure", "photo-lieu");
      var img = Outils.el("img");
      img.src = lieu.photo;
      img.alt = "Photo : " + lieu.nom;
      img.loading = "lazy";
      figure.appendChild(img);
      if (lieu.photo_credit) figure.appendChild(Outils.el("figcaption", null, lieu.photo_credit));
      corps.appendChild(figure);
    }

    // état d'ouverture, puis horaires de la semaine
    var bloc = Outils.blocHoraires(lieu.horaires, lieu.pays);
    if (lieu.payant === "yes" || lieu.payant === "no") {
      bloc.ligne.appendChild(Outils.el("span", "etiquette", lieu.payant === "yes" ? "payant" : "gratuit"));
    }
    if (lieu.fauteuil === "yes" || lieu.fauteuil === "limited") {
      bloc.ligne.appendChild(Outils.el("span", "etiquette", lieu.fauteuil === "yes"
        ? "accessible en fauteuil" : "accès fauteuil limité"));
    }
    bloc.elements.forEach(function (e) { corps.appendChild(e); });
    if (!lieu.horaires) {
      corps.appendChild(Outils.el("p", "note", "Horaires non renseignés dans OpenStreetMap."));
    }

    if (lieu.description) corps.appendChild(Outils.el("p", "description-lieu", lieu.description));

    var actions = Outils.el("div", "actions");
    actions.appendChild(Outils.bouton("M'y rendre", null, function () {
      Itineraires.definirArrivee({ lat: lieu.lat, lon: lieu.lon, nom: lieu.nom });
      Itineraires.ouvrir();
    }));
    corps.appendChild(actions);

    if (Reseau.pret()) {
      var proches = Reseau.stationsProches(lieu.lat, lieu.lon, 500, 4);
      if (proches.length) {
        corps.appendChild(Outils.el("h3", null, "Arrêts à proximité"));
        proches.forEach(function (p) {
          var s = Reseau.stations()[p.station];
          corps.appendChild(Outils.bouton(s[1] + " · " + p.minutes + " min à pied", "carte-ligne",
            function () { Transports.ouvrirFicheStation(p.station); }));
        });
      }
    }

    var liens = Outils.el("p", "note");
    [["Site officiel", lieu.site], ["Fiche de la Ville", lieu.lien]].forEach(function (paire) {
      var a = Outils.lienExterne(paire[1], paire[0]);
      if (!a) return;
      liens.appendChild(a);
      liens.appendChild(document.createTextNode(" "));
    });
    if (liens.childNodes.length) corps.appendChild(liens);

    corps.appendChild(Outils.el("p", "note", "Horaires relevés dans OpenStreetMap le " +
      Outils.dateLisible(donnees.releve) + ". Aucun tarif n'est publié ici : vérifier auprès de " +
      "l'établissement avant de vous déplacer."));
  }

  var seulementOuverts = false;
  var RANG_ETAT = { ouvert: 0, ferme: 1, inconnu: 2 };

  /* Les lieux ouverts d'abord : « un musée ouvert maintenant » se trouve en
     tête de liste, sans la parcourir. */
  function ouvrirListe() {
    Transports.ouvrirFiche("Musées et lieux de visite", "Chargement…");
    charger().then(function () {
      var maintenant = new Date();
      var lieux = donnees.lieux.map(function (lieu, idx) {
        return { lieu: lieu, idx: idx,
                 etat: Horaires.etatOuverture(lieu.horaires, maintenant, lieu.pays) };
      });
      var ouverts = lieux.filter(function (l) { return l.etat.etat === "ouvert"; }).length;
      var corps = Transports.ouvrirFiche(
        "Musées et lieux de visite",
        ouverts + (ouverts > 1 ? " ouverts" : " ouvert") + " sur " + lieux.length +
          " · relevé du " + Outils.dateLisible(donnees.releve)
      );

      var filtres = Outils.el("div", "chips-filtre");
      var chip = Outils.bouton("Ouverts maintenant", "chip" + (seulementOuverts ? " actif" : ""),
        function () { seulementOuverts = !seulementOuverts; ouvrirListe(); });
      chip.setAttribute("aria-pressed", String(seulementOuverts));
      filtres.appendChild(chip);
      corps.appendChild(filtres);

      lieux.sort(function (a, b) {
        return RANG_ETAT[a.etat.etat] - RANG_ETAT[b.etat.etat] ||
          a.lieu.nom.localeCompare(b.lieu.nom, "fr");
      });
      var affiches = seulementOuverts
        ? lieux.filter(function (l) { return l.etat.etat === "ouvert"; }) : lieux;
      if (!affiches.length) {
        corps.appendChild(Outils.el("p", "note", "Aucun lieu ouvert en ce moment d'après " +
          "les horaires relevés."));
      }
      affiches.forEach(function (l) {
        var bouton = Outils.bouton(null, "carte-ligne", function () { ouvrirFiche(l.idx); });
        bouton.appendChild(Outils.el("span", "pastille " + l.etat.etat, Horaires.libelleEtat(l.etat.etat)));
        var textes = Outils.el("span", "menu-textes");
        textes.appendChild(Outils.el("span", null, l.lieu.nom));
        if (l.etat.texte) textes.appendChild(Outils.el("small", null, l.etat.texte));
        bouton.appendChild(textes);
        corps.appendChild(bouton);
      });
      corps.appendChild(Outils.el("p", "note", donnees.avertissement));
    }).catch(function (e) {
      Transports.ouvrirFiche("Musées", "").textContent =
        "Données indisponibles : " + Outils.messageErreur(e) + ".";
    });
  }

  // ---------- mise en route ----------
  function initialiser(instanceCarte) {
    carte = instanceCarte;
    var chip = document.getElementById("chip-musees");
    if (chip) chip.addEventListener("click", ouvrirListe);

    ["musees-points", "musees-noms"].forEach(function (couche) {
      carte.on("click", couche, function (ev) {
        if (ev.features && ev.features.length) ouvrirFiche(ev.features[0].properties.idx);
      });
      carte.on("mouseenter", couche, function () {
        carte.getCanvas().style.cursor = "pointer";
      });
      carte.on("mouseleave", couche, function () {
        carte.getCanvas().style.cursor = "";
      });
    });
    Carte.surStyle(ajouterCouches);

    charger().then(function () {
      ajouterCouches();
      Carte.definirEntreesRecherche("musees", donnees.lieux.map(function (l, idx) {
        return [l.nom, l.lat, l.lon, "musee", "musée", idx];
      }));
    }).catch(function (e) {
      console.warn("Musées indisponibles :", e.message);
      if (chip) chip.hidden = true;
    });
  }

  return {
    initialiser: initialiser,
    ouvrirFiche: ouvrirFiche,
    ouvrirListe: ouvrirListe,
    donnees: function () { return donnees; }
  };
})();
