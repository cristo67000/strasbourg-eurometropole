/* POI personnels (restaurants, bars, cinémas, commerces…) : appui long sur la
   carte (ou clic droit), ou bouton « Ajouter un lieu ici » du panneau.
   Stockage IndexedDB — rien n'est envoyé nulle part, tout reste sur l'appareil,
   y compris hors ligne. Export/import JSON pour la sauvegarde ou le transfert
   vers un autre téléphone. */
"use strict";

var Poi = (function () {
  var BASE = "strasbourg-poi";
  var STORE = "poi";
  var carte = null;
  var baseOuverte = null;

  var CATEGORIES = {
    restaurant: { label: "Restaurant", couleur: "#e67e22" },
    bar: { label: "Bar", couleur: "#c0392b" },
    cinema: { label: "Cinéma", couleur: "#8e44ad" },
    commerce: { label: "Commerce", couleur: "#2e7d32" },
    autre: { label: "Autre", couleur: "#616161" }
  };
  var ORDRE_CATEGORIES = ["restaurant", "bar", "cinema", "commerce", "autre"];
  var filtresActifs = {};
  ORDRE_CATEGORIES.forEach(function (c) { filtresActifs[c] = true; });

  // ---------- IndexedDB ----------
  function ouvrirBase() {
    if (baseOuverte) return baseOuverte;
    baseOuverte = new Promise(function (resolve, reject) {
      var requete = indexedDB.open(BASE, 1);
      requete.onupgradeneeded = function () {
        requete.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      };
      requete.onsuccess = function () { resolve(requete.result); };
      requete.onerror = function () { reject(requete.error); };
    });
    return baseOuverte;
  }

  function transaction(mode) {
    return ouvrirBase().then(function (db) { return db.transaction(STORE, mode).objectStore(STORE); });
  }

  function promesseRequete(requete) {
    return new Promise(function (resolve, reject) {
      requete.onsuccess = function () { resolve(requete.result); };
      requete.onerror = function () { reject(requete.error); };
    });
  }

  function tout() {
    return transaction("readonly").then(function (magasin) { return promesseRequete(magasin.getAll()); });
  }

  function ajouter(entree) {
    return transaction("readwrite").then(function (magasin) { return promesseRequete(magasin.add(entree)); });
  }

  function maj(entree) {
    return transaction("readwrite").then(function (magasin) { return promesseRequete(magasin.put(entree)); });
  }

  function supprimer(id) {
    return transaction("readwrite").then(function (magasin) { return promesseRequete(magasin.delete(id)); });
  }

  // ---------- couche cartographique ----------
  function geojson(liste) {
    return {
      type: "FeatureCollection",
      features: liste.map(function (p) {
        return {
          type: "Feature", id: p.id,
          properties: { id: p.id, nom: p.nom, categorie: p.categorie },
          geometry: { type: "Point", coordinates: [p.lon, p.lat] }
        };
      })
    };
  }

  function expressionCouleur() {
    var expr = ["match", ["get", "categorie"]];
    ORDRE_CATEGORIES.forEach(function (c) { expr.push(c, CATEGORIES[c].couleur); });
    expr.push(CATEGORIES.autre.couleur);
    return expr;
  }

  /* À appeler après tout ajout, modification ou suppression : met à jour la
     couche de la carte ET les entrées de la recherche principale. */
  function rafraichirCouche() {
    return tout().then(function (liste) {
      Carte.definirEntreesRecherche("poi", liste.map(function (p) {
        return [p.nom, p.lat, p.lon, "poi", CATEGORIES[p.categorie].label, p.id];
      }));
      if (carte && carte.getSource("poi")) {
        carte.getSource("poi").setData(geojson(liste));
        appliquerFiltreCouche();
      }
    }).catch(function (e) { console.warn("Lieux personnels indisponibles :", e.message); });
  }

  function appliquerFiltreCouche() {
    var actives = ORDRE_CATEGORIES.filter(function (c) { return filtresActifs[c]; });
    var filtre = actives.length === ORDRE_CATEGORIES.length ? null
      : ["in", ["get", "categorie"], ["literal", actives]];
    ["poi-points", "poi-noms"].forEach(function (id) {
      if (carte.getLayer(id)) carte.setFilter(id, filtre);
    });
  }

  function ajouterCouches() {
    if (!carte || !Carte.stylePret()) return;
    if (carte.getSource("poi")) return;
    var sombre = Carte.themeSombre();

    carte.addSource("poi", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    carte.addLayer({
      id: "poi-points",
      type: "circle",
      source: "poi",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 4, 15, 7, 17, 9],
        "circle-color": expressionCouleur(),
        "circle-stroke-color": sombre ? "#1b1b1b" : "#ffffff",
        "circle-stroke-width": 2
      }
    });
    carte.addLayer({
      id: "poi-noms",
      type: "symbol",
      source: "poi",
      minzoom: 14,
      layout: {
        "text-field": ["get", "nom"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 14, 10, 17, 13],
        "text-offset": [0, 1.2],
        "text-anchor": "top",
        "text-optional": true
      },
      paint: {
        "text-color": expressionCouleur(),
        "text-halo-color": sombre ? "#111111" : "#ffffff",
        "text-halo-width": 1.8
      }
    });

    rafraichirCouche();
  }

  // ---------- création (appui long / clic droit) ----------
  function coordonnees(ev) {
    var rect = carte.getCanvas().getBoundingClientRect();
    var pt = ev.touches && ev.touches.length ? ev.touches[0] : ev;
    var ll = carte.unproject([pt.clientX - rect.left, pt.clientY - rect.top]);
    return { lat: ll.lat, lon: ll.lng };
  }

  var appuiTimer = null;
  var appuiDepart = null;

  function armerAppuiLong(canvas) {
    canvas.addEventListener("contextmenu", function (ev) {
      ev.preventDefault();
      ouvrirFormulaire(null, coordonnees(ev));
    });

    canvas.addEventListener("touchstart", function (ev) {
      if (ev.touches.length !== 1) { clearTimeout(appuiTimer); appuiTimer = null; return; }
      appuiDepart = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
      appuiTimer = setTimeout(function () {
        appuiTimer = null;
        var rect = carte.getCanvas().getBoundingClientRect();
        var ll = carte.unproject([appuiDepart.x - rect.left, appuiDepart.y - rect.top]);
        ouvrirFormulaire(null, { lat: ll.lat, lon: ll.lng });
      }, 550);
    }, { passive: true });

    function annulerAppui(ev) {
      if (!appuiTimer) return;
      if (ev.type === "touchmove" && appuiDepart) {
        var t = ev.touches[0];
        var dist = Math.hypot(t.clientX - appuiDepart.x, t.clientY - appuiDepart.y);
        if (dist < 12) return; // léger tremblement toléré
      }
      clearTimeout(appuiTimer);
      appuiTimer = null;
    }
    canvas.addEventListener("touchmove", annulerAppui, { passive: true });
    canvas.addEventListener("touchend", annulerAppui);
    canvas.addEventListener("touchcancel", annulerAppui);
  }

  // ---------- formulaires ----------
  function ligneChamp(libelle, element) {
    var label = document.createElement("label");
    label.className = "champ-poi";
    var span = document.createElement("span");
    span.textContent = libelle;
    label.appendChild(span);
    label.appendChild(element);
    return label;
  }

  function ouvrirFormulaire(poi, coordsCreation) {
    var creation = !poi;
    var corps = Transports.ouvrirFiche(creation ? "Nouveau POI" : "Modifier « " + poi.nom + " »", "");

    var form = document.createElement("form");
    form.className = "form-poi";

    var champNom = document.createElement("input");
    champNom.type = "text";
    champNom.required = true;
    champNom.maxLength = 60;
    champNom.value = poi ? poi.nom : "";
    champNom.placeholder = "Nom du lieu";
    form.appendChild(ligneChamp("Nom", champNom));

    var champCat = document.createElement("select");
    ORDRE_CATEGORIES.forEach(function (c) {
      var option = document.createElement("option");
      option.value = c;
      option.textContent = CATEGORIES[c].label;
      champCat.appendChild(option);
    });
    champCat.value = poi ? poi.categorie : "restaurant";
    form.appendChild(ligneChamp("Catégorie", champCat));

    var champNote = document.createElement("select");
    [["", "Sans note"], ["1", "★"], ["2", "★★"], ["3", "★★★"], ["4", "★★★★"], ["5", "★★★★★"]]
      .forEach(function (paire) {
        var option = document.createElement("option");
        option.value = paire[0];
        option.textContent = paire[1];
        champNote.appendChild(option);
      });
    champNote.value = poi && poi.note ? String(poi.note) : "";
    form.appendChild(ligneChamp("Note", champNote));

    var champCommentaire = document.createElement("textarea");
    champCommentaire.rows = 3;
    champCommentaire.maxLength = 500;
    champCommentaire.placeholder = "Commentaire personnel (facultatif)";
    champCommentaire.value = poi ? (poi.commentaire || "") : "";
    form.appendChild(ligneChamp("Commentaire", champCommentaire));

    var actions = document.createElement("div");
    actions.className = "actions";
    var btnValider = document.createElement("button");
    btnValider.type = "submit";
    btnValider.className = "btn-calculer";
    btnValider.textContent = creation ? "Ajouter" : "Enregistrer";
    actions.appendChild(btnValider);
    if (!creation) {
      var btnAnnuler = document.createElement("button");
      btnAnnuler.type = "button";
      btnAnnuler.textContent = "Annuler";
      btnAnnuler.addEventListener("click", function () { ouvrirFiche(poi.id); });
      actions.appendChild(btnAnnuler);
    }
    form.appendChild(actions);

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var nom = champNom.value.trim();
      if (!nom) return;
      var donnees = {
        nom: nom,
        categorie: champCat.value,
        note: champNote.value ? parseInt(champNote.value, 10) : null,
        commentaire: champCommentaire.value.trim(),
        lat: creation ? coordsCreation.lat : poi.lat,
        lon: creation ? coordsCreation.lon : poi.lon,
        cree: creation ? Date.now() : poi.cree
      };
      var promesse = creation ? ajouter(donnees) : maj(Object.assign({ id: poi.id }, donnees));
      promesse.then(function (id) {
        rafraichirCouche();
        ouvrirFiche(creation ? id : poi.id);
      });
    });

    corps.appendChild(form);

    champNom.focus({ preventScroll: true });

    if (creation) {
      var note = document.createElement("p");
      note.className = "note";
      note.textContent = "Position : " + coordsCreation.lat.toFixed(5) + ", " + coordsCreation.lon.toFixed(5) +
        ". Rien n'est envoyé : la fiche reste uniquement sur cet appareil.";
      corps.appendChild(note);
    }
  }

  // ---------- fiche de consultation ----------
  function etoiles(note) {
    // une note hors bornes (ancien import non validé) ne doit pas faire
    // échouer l'affichage de la fiche
    note = Math.max(0, Math.min(5, Math.round(Number(note) || 0)));
    if (!note) return "";
    return "★".repeat(note) + "☆".repeat(5 - note);
  }

  function ouvrirFiche(id) {
    tout().then(function (liste) {
      var poi = liste.filter(function (p) { return p.id === id; })[0];
      if (!poi) { ouvrirListe(); return; }
      var categorie = CATEGORIES[poi.categorie] || CATEGORIES.autre;
      var corps = Transports.ouvrirFiche(poi.nom, categorie.label);

      if (poi.note) {
        var note = document.createElement("p");
        note.className = "note-etoiles";
        note.textContent = etoiles(poi.note);
        note.setAttribute("aria-label", "Note : " + poi.note + " sur 5");
        corps.appendChild(note);
      }
      if (poi.commentaire) {
        var commentaire = document.createElement("p");
        commentaire.className = "description-lieu";
        commentaire.textContent = poi.commentaire;
        corps.appendChild(commentaire);
      }

      var actions = document.createElement("div");
      actions.className = "actions";
      var btnItineraire = document.createElement("button");
      btnItineraire.type = "button";
      btnItineraire.textContent = "M'y rendre";
      btnItineraire.addEventListener("click", function () {
        Itineraires.definirArrivee({ lat: poi.lat, lon: poi.lon, nom: poi.nom });
        Itineraires.ouvrir();
      });
      actions.appendChild(btnItineraire);

      var btnModifier = document.createElement("button");
      btnModifier.type = "button";
      btnModifier.textContent = "Modifier";
      btnModifier.addEventListener("click", function () { ouvrirFormulaire(poi); });
      actions.appendChild(btnModifier);

      var btnSupprimer = document.createElement("button");
      btnSupprimer.type = "button";
      btnSupprimer.textContent = "Supprimer";
      btnSupprimer.addEventListener("click", function () {
        if (!confirm("Supprimer « " + poi.nom + " » ?")) return;
        supprimer(poi.id).then(function () {
          rafraichirCouche();
          ouvrirListe();
        });
      });
      actions.appendChild(btnSupprimer);
      corps.appendChild(actions);
    });
  }

  // ---------- export / import ----------
  function exporter() {
    tout().then(function (liste) {
      var contenu = JSON.stringify(liste, null, 2);
      var lien = document.createElement("a");
      lien.href = URL.createObjectURL(new Blob([contenu], { type: "application/json" }));
      lien.download = "poi-strasbourg-eurometropole.json";
      lien.click();
      // révoquer tout de suite annule le téléchargement sur certains Safari
      setTimeout(function () { URL.revokeObjectURL(lien.href); }, 10000);
    });
  }

  // Emprise de la carte (LIMITES dans app.js) : un lieu en dehors ne
  // pourrait ni s'afficher ni servir d'arrivée à un itinéraire.
  var EMPRISE = { sud: 48.37, nord: 48.73, ouest: 7.45, est: 7.97 };
  var MAX_IMPORT = 2000;

  /* Entrée d'un fichier importé -> objet propre, ou null si elle est
     inutilisable. Un fichier JSON vient de n'importe où : chaque champ est
     vérifié, borné, et rien n'en est repris tel quel. */
  function nettoyerEntree(e) {
    if (!e || typeof e !== "object" || typeof e.nom !== "string") return null;
    var nom = e.nom.trim().slice(0, 60);
    if (!nom) return null;
    if (typeof e.lat !== "number" || typeof e.lon !== "number" ||
        !isFinite(e.lat) || !isFinite(e.lon)) return null;
    if (e.lat < EMPRISE.sud || e.lat > EMPRISE.nord ||
        e.lon < EMPRISE.ouest || e.lon > EMPRISE.est) return null;
    var note = typeof e.note === "number" && isFinite(e.note) ? Math.round(e.note) : null;
    if (note !== null && (note < 1 || note > 5)) note = null;
    return {
      nom: nom,
      categorie: Object.prototype.hasOwnProperty.call(CATEGORIES, e.categorie) ? e.categorie : "autre",
      note: note,
      commentaire: typeof e.commentaire === "string" ? e.commentaire.trim().slice(0, 500) : "",
      lat: e.lat, lon: e.lon,
      cree: typeof e.cree === "number" && isFinite(e.cree) ? e.cree : Date.now()
    };
  }

  function cleDoublon(p) {
    return p.nom.toLowerCase() + "|" + p.lat.toFixed(5) + "|" + p.lon.toFixed(5);
  }

  /* Tri des entrées d'un import : à ajouter, doublons, invalides. Fonction
     pure, exposée pour les tests. */
  function trierImport(entrees, existants) {
    var vus = {};
    existants.forEach(function (p) { vus[cleDoublon(p)] = true; });
    var bilan = { ajouts: [], doublons: 0, invalides: 0, enTrop: 0 };
    entrees.forEach(function (brut) {
      var propre = nettoyerEntree(brut);
      if (!propre) { bilan.invalides++; return; }
      var cle = cleDoublon(propre);
      if (vus[cle]) { bilan.doublons++; return; }
      if (bilan.ajouts.length >= MAX_IMPORT) { bilan.enTrop++; return; }
      vus[cle] = true;
      bilan.ajouts.push(propre);
    });
    return bilan;
  }

  function importerFichier(fichier, etat) {
    if (!fichier) return;
    if (fichier.size > 2 * 1000 * 1000) {
      etat.textContent = "Import impossible : fichier trop volumineux (2 Mo au plus).";
      return;
    }
    Promise.all([fichier.text(), tout()]).then(function (r) {
      var entrees;
      try { entrees = JSON.parse(r[0]); } catch (e) { throw new Error("ce n'est pas un fichier JSON lisible"); }
      if (!Array.isArray(entrees)) throw new Error("le fichier ne contient pas une liste de lieux");
      var bilan = trierImport(entrees, r[1]);
      return Promise.all(bilan.ajouts.map(ajouter)).then(function () {
        var morceaux = [bilan.ajouts.length + (bilan.ajouts.length > 1 ? " lieux importés" : " lieu importé")];
        if (bilan.doublons) morceaux.push(bilan.doublons + " déjà présent(s)");
        if (bilan.invalides) morceaux.push(bilan.invalides + " ignoré(s) car invalides ou hors de la carte");
        if (bilan.enTrop) morceaux.push(bilan.enTrop + " en trop (limite de " + MAX_IMPORT + ")");
        rafraichirCouche();
        ouvrirListe(morceaux.join(", ") + ".");
      });
    }).catch(function (e) {
      if (etat) etat.textContent = "Import impossible : " + e.message + ".";
    });
  }

  // ---------- liste ----------
  function ouvrirListe(messageEtat) {
    var corps = Transports.ouvrirFiche("Mes POI", "Chargement…");
    tout().then(function (liste) {
      corps = Transports.ouvrirFiche("Mes POI", liste.length + (liste.length > 1 ? " lieux" : " lieu"));

      var filtres = document.createElement("div");
      filtres.className = "chips-filtre";
      ORDRE_CATEGORIES.forEach(function (c) {
        var chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chip" + (filtresActifs[c] ? " actif" : "");
        chip.setAttribute("aria-pressed", String(!!filtresActifs[c]));
        chip.style.borderColor = CATEGORIES[c].couleur;
        if (filtresActifs[c]) {
          chip.style.background = CATEGORIES[c].couleur;
          chip.style.color = Outils.texteLisible(CATEGORIES[c].couleur, "#ffffff");
        }
        chip.textContent = CATEGORIES[c].label;
        chip.addEventListener("click", function () {
          filtresActifs[c] = !filtresActifs[c];
          appliquerFiltreCouche();
          ouvrirListe();
        });
        filtres.appendChild(chip);
      });
      corps.appendChild(filtres);

      var actions = document.createElement("div");
      actions.className = "actions";
      // l'appui long sur la carte reste le geste le plus direct, mais rien
      // ne l'annonçait : ce bouton fait la même chose au centre de la carte
      actions.appendChild(Outils.bouton("Ajouter un lieu ici", "btn-principal", function () {
        var centre = carte.getCenter();
        ouvrirFormulaire(null, { lat: centre.lat, lon: centre.lng });
      }));
      var btnExport = document.createElement("button");
      btnExport.type = "button";
      btnExport.textContent = "Exporter (JSON)";
      btnExport.disabled = liste.length === 0;
      btnExport.addEventListener("click", exporter);
      actions.appendChild(btnExport);

      var inputFichier = document.createElement("input");
      inputFichier.type = "file";
      inputFichier.accept = "application/json";
      inputFichier.hidden = true;

      var btnImport = document.createElement("button");
      btnImport.type = "button";
      btnImport.textContent = "Importer…";
      btnImport.addEventListener("click", function () { inputFichier.click(); });
      actions.appendChild(btnImport);
      corps.appendChild(actions);

      var etatImport = document.createElement("p");
      etatImport.className = "note";
      if (typeof messageEtat === "string") etatImport.textContent = messageEtat;
      corps.appendChild(etatImport);
      inputFichier.addEventListener("change", function () {
        importerFichier(inputFichier.files[0], etatImport);
      });
      corps.appendChild(inputFichier);

      var affiches = liste.filter(function (p) { return filtresActifs[p.categorie]; })
        .sort(function (a, b) { return a.nom.localeCompare(b.nom, "fr"); });

      if (!liste.length) {
        var vide = document.createElement("p");
        vide.className = "note";
        vide.textContent = "Aucun lieu pour l'instant. « Ajouter un lieu ici » le place " +
          "au centre de la carte ; un appui long sur la carte (ou un clic droit) le " +
          "place à l'endroit précis.";
        corps.appendChild(vide);
      } else if (!affiches.length) {
        var masque = document.createElement("p");
        masque.className = "note";
        masque.textContent = "Aucun POI dans les catégories sélectionnées.";
        corps.appendChild(masque);
      } else {
        affiches.forEach(function (p) {
          var bouton = document.createElement("button");
          bouton.type = "button";
          bouton.className = "carte-ligne";
          var pastille = document.createElement("span");
          pastille.className = "pastille-cat";
          pastille.style.background = (CATEGORIES[p.categorie] || CATEGORIES.autre).couleur;
          bouton.appendChild(pastille);
          var nom = document.createElement("span");
          nom.textContent = p.nom + (p.note ? "  " + etoiles(p.note) : "");
          bouton.appendChild(nom);
          bouton.addEventListener("click", function () { ouvrirFiche(p.id); });
          corps.appendChild(bouton);
        });
      }
    });
  }

  // ---------- mise en route ----------
  function initialiser(instanceCarte) {
    carte = instanceCarte;
    armerAppuiLong(carte.getCanvas());

    var chip = document.getElementById("chip-poi");
    // pas `ouvrirListe` directement : elle recevrait l'événement du clic à la
    // place de son message d'état, et l'affichait (« [object PointerEvent] »)
    if (chip) chip.addEventListener("click", function () { ouvrirListe(); });

    ["poi-points", "poi-noms"].forEach(function (couche) {
      carte.on("click", couche, function (ev) {
        if (ev.features && ev.features.length) ouvrirFiche(ev.features[0].properties.id);
      });
      carte.on("mouseenter", couche, function () { carte.getCanvas().style.cursor = "pointer"; });
      carte.on("mouseleave", couche, function () { carte.getCanvas().style.cursor = ""; });
    });
    Carte.surStyle(ajouterCouches);
    rafraichirCouche();   // entrées de recherche, même si la couche tarde
  }

  return {
    initialiser: initialiser,
    ouvrirListe: ouvrirListe,
    ouvrirFiche: ouvrirFiche,
    trierImport: trierImport,   // exposé pour les tests
    categories: function () { return CATEGORIES; }
  };
})();
