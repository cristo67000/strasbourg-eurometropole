/* Trace GPS : enregistrement du trajet réellement parcouru, bouton
   démarrer / arrêter, export en GPX.

   Tout reste sur l'appareil : les positions relevées ne sont envoyées nulle
   part, la trace est rangée dans IndexedDB et n'en sort que par l'export que
   l'utilisateur déclenche lui-même.

   Limite de toute appli web, à dire à l'utilisateur plutôt qu'à lui laisser
   découvrir : un navigateur ne relève pas la position en arrière-plan ni
   écran éteint. L'écran est donc maintenu allumé pendant l'enregistrement
   (Wake Lock, quand le téléphone le permet), et la trace en cours est
   sauvegardée au fil de l'eau : si le système ferme la page, ce qui a été
   parcouru jusque-là est retrouvé à la réouverture. */
"use strict";

var Traces = (function () {
  var PRECISION_MAX_M = 50;     // au-delà, le relevé est trop flou pour être tracé
  var PAS_MIN_M = 4;            // en deçà, on est immobile : le GPS « tremble »
  var VITESSE_MAX = 50;         // m/s : plus vite, c'est un saut du GPS
  var SAUVEGARDE_MS = 20000;    // rythme de la mise à l'abri de la trace en cours
  var DEBUT_POINTS = 30;        // …et chaque point au début, où l'écriture ne coûte rien

  var SOURCE = "traces-gps";
  var COUCHES = ["traces-gps-contour", "traces-gps-ligne", "traces-gps-position"];

  var carte = null;
  var depot = Outils.magasin("strasbourg-traces", "traces");
  var enCours = null;           // { id, nom, debut, points, distance, precision, signal }
  var veille = null;            // identifiant de watchPosition
  var verrou = null;            // Wake Lock de l'écran
  var horloge = null;           // rafraîchit la durée affichée
  var derniereSauvegarde = 0;
  var affichees = {};           // id -> trace gardée, montrée sur la carte
  var auDessus = false;
  var direct = null;            // éléments du panneau mis à jour en direct

  // ---------- logique (sans carte ni DOM, testée telle quelle) ----------

  /* Faut-il ajouter ce relevé à la trace ? Renvoie la distance qu'il ajoute
     (0 pour le premier point), ou -1 s'il est écarté : trop imprécis, pas
     assez loin du précédent pour être un vrai déplacement, ou si loin en si
     peu de temps que c'est un saut du GPS.
     dernier : [lon, lat, altitude, t] ou null ; releve : { lon, lat, precision, t }. */
  function pas(dernier, releve) {
    if (!isFinite(releve.lat) || !isFinite(releve.lon)) return -1;
    if (releve.precision > PRECISION_MAX_M) return -1;
    if (!dernier) return 0;
    var d = Outils.distanceM(dernier[1], dernier[0], releve.lat, releve.lon);
    if (d < Math.max(PAS_MIN_M, (releve.precision || 0) / 2)) return -1;
    var secondes = (releve.t - dernier[3]) / 1000;
    if (secondes > 0 && d / secondes > VITESSE_MAX) return -1;
    return d;
  }

  function nomTrace(debut) {
    var d = new Date(debut);
    function deux(n) { return (n < 10 ? "0" : "") + n; }
    return "Trace du " + deux(d.getDate()) + "/" + deux(d.getMonth() + 1) + "/" + d.getFullYear() +
      " à " + deux(d.getHours()) + " h " + deux(d.getMinutes());
  }

  function duree(trace) {
    var points = trace.points;
    var fin = trace.fin || (points.length ? points[points.length - 1][3] : trace.debut);
    return Math.max(0, (fin - trace.debut) / 1000);
  }

  function fichierGpx(trace) {
    return {
      nom: Outils.nomFichier(trace.nom) + ".gpx",
      contenu: Outils.gpx(trace.nom, trace.points, { date: trace.debut })
    };
  }

  function resume(trace) {
    return Outils.distanceTexte(trace.distance) + " · " + Outils.dureeTexte(duree(trace)) +
      " · " + trace.points.length + " points";
  }

  // ---------- carte ----------

  function ligne(points, etat) {
    return {
      type: "Feature", properties: { etat: etat },
      geometry: { type: "LineString", coordinates: points.map(function (p) { return [p[0], p[1]]; }) }
    };
  }

  function geojson() {
    var features = [];
    Object.keys(affichees).forEach(function (id) {
      if (affichees[id].points.length > 1) features.push(ligne(affichees[id].points, "gardee"));
    });
    if (enCours && enCours.points.length) {
      if (enCours.points.length > 1) features.push(ligne(enCours.points, "cours"));
      var p = enCours.points[enCours.points.length - 1];
      features.push({ type: "Feature", properties: { etat: "cours" }, geometry: { type: "Point", coordinates: [p[0], p[1]] } });
    }
    return { type: "FeatureCollection", features: features };
  }

  /* Idempotente, rejouée à chaque « styledata » ; repasse une fois au-dessus
     des couches du réseau, arrivées après (même mécanisme que trajets.js). */
  function ajouterCouches() {
    if (!carte || !Carte.stylePret()) return;
    if (!carte.getSource(SOURCE)) {
      var sombre = Carte.themeSombre();
      var couleur = ["match", ["get", "etat"], "cours", sombre ? "#ff8a65" : "#c2410c", sombre ? "#c4a7ff" : "#6d28d9"];
      var bord = sombre ? "#101010" : "#ffffff";
      carte.addSource(SOURCE, { type: "geojson", data: geojson() });
      carte.addLayer({
        id: COUCHES[0], type: "line", source: SOURCE, filter: ["==", ["geometry-type"], "LineString"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": bord, "line-width": 7, "line-opacity": 0.9 }
      });
      carte.addLayer({
        id: COUCHES[1], type: "line", source: SOURCE, filter: ["==", ["geometry-type"], "LineString"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": couleur, "line-width": 4 }
      });
      carte.addLayer({
        id: COUCHES[2], type: "circle", source: SOURCE, filter: ["==", ["geometry-type"], "Point"],
        paint: { "circle-radius": 6, "circle-color": couleur, "circle-stroke-color": bord, "circle-stroke-width": 2.5 }
      });
      auDessus = false;
    }
    if (!auDessus && carte.getLayer("trajet-trait")) {
      COUCHES.forEach(function (id) { carte.moveLayer(id); });
      auDessus = true;
    }
  }

  function redessiner() {
    if (carte && carte.getSource(SOURCE)) carte.getSource(SOURCE).setData(geojson());
  }

  // ---------- écran allumé ----------

  function verrouiller() {
    if (verrou || !navigator.wakeLock || document.visibilityState !== "visible") return;
    navigator.wakeLock.request("screen").then(function (v) {
      if (!enCours) { v.release().catch(function () {}); return; }
      verrou = v;
      v.addEventListener("release", function () { if (verrou === v) verrou = null; });
    }).catch(function () { /* refusé (batterie faible…) : on enregistre quand même */ });
  }

  function deverrouiller() {
    if (verrou) verrou.release().catch(function () {});
    verrou = null;
  }

  // ---------- sauvegarde au fil de l'eau ----------

  /* Ce qui est écrit dans IndexedDB pour une trace. */
  function fiche(trace, termine) {
    var f = {
      nom: trace.nom, debut: trace.debut, distance: Math.round(trace.distance),
      points: trace.points, enCours: !termine
    };
    if (termine) f.fin = trace.points.length ? trace.points[trace.points.length - 1][3] : trace.debut;
    if (trace.id !== null) f.id = trace.id;
    return f;
  }

  /* Écrit la trace en cours dans IndexedDB. Les écritures sont enchaînées :
     la première crée l'entrée et donne son identifiant, les suivantes la
     remplacent — jamais deux entrées pour une même trace. */
  var file = Promise.resolve();

  function sauvegarder(termine) {
    var trace = enCours;
    if (!trace) return Promise.resolve();
    derniereSauvegarde = Date.now();
    file = file.then(function () {
      trace.nonSauvee = false;
      var f = fiche(trace, termine);
      if (trace.id === null) {
        return depot.ajouter(f).then(function (id) { trace.id = id; });
      }
      return depot.remplacer(f);
    }).catch(function (e) {
      console.warn("Trace non sauvegardée :", e && e.message);
      trace.nonSauvee = true;
    });
    return file;
  }

  /* Traces laissées « en cours » par une page que le système a fermée : on
     les termine telles quelles plutôt que de les perdre. */
  function recuperer() {
    return depot.tout().then(function (liste) {
      return Promise.all(liste.filter(function (t) { return t.enCours; }).map(function (t) {
        if (enCours && enCours.id === t.id) return null;
        if (!Array.isArray(t.points) || t.points.length < 2) return depot.supprimer(t.id);
        t.enCours = false;
        t.fin = t.points[t.points.length - 1][3];
        if (!/interrompue/.test(t.nom)) t.nom += " (interrompue)";
        return depot.remplacer(t);
      }));
    }).catch(function () { /* stockage refusé : rien à récupérer */ });
  }

  // ---------- enregistrement ----------

  function surPosition(pos) {
    if (!enCours) return;
    var c = pos.coords;
    var releve = {
      lon: c.longitude, lat: c.latitude, precision: c.accuracy || 0,
      t: pos.timestamp || Date.now()
    };
    enCours.precision = releve.precision;
    enCours.signal = releve.precision > PRECISION_MAX_M ? "flou" : "bon";
    var points = enCours.points;
    var d = pas(points.length ? points[points.length - 1] : null, releve);
    if (d >= 0) {
      enCours.distance += d;
      points.push([
        Math.round(releve.lon * 1e6) / 1e6, Math.round(releve.lat * 1e6) / 1e6,
        c.altitude === null || c.altitude === undefined || !isFinite(c.altitude) ? null : Math.round(c.altitude),
        releve.t
      ]);
      redessiner();
      if (points.length <= DEBUT_POINTS || Date.now() - derniereSauvegarde > SAUVEGARDE_MS) sauvegarder(false);
    }
    majTemoins();
  }

  function surErreur(err) {
    if (!enCours) return;
    if (err && err.code === 1) {
      // accès refusé : rien ne viendra, inutile de laisser tourner
      var avait = enCours.points.length >= 2;
      arreter("L'accès à la position est refusé pour ce site. Autorisez-le dans les réglages du " +
        "navigateur (ou du téléphone), puis relancez l'enregistrement." +
        (avait ? " Ce qui était déjà parcouru a été gardé." : ""));
      return;
    }
    enCours.signal = "perdu";
    majTemoins();
  }

  function demarrer() {
    if (enCours) return;
    if (!navigator.geolocation) {
      ouvrirPanneau("La géolocalisation n'est pas disponible sur cet appareil.");
      return;
    }
    var maintenant = Date.now();
    enCours = { id: null, nom: nomTrace(maintenant), debut: maintenant, points: [], distance: 0, precision: null, signal: "attente" };
    derniereSauvegarde = 0;
    veille = navigator.geolocation.watchPosition(surPosition, surErreur,
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
    verrouiller();
    horloge = setInterval(majDirect, 1000);
    majTemoins();
    redessiner();
    ouvrirPanneau();
  }

  /* Arrête l'enregistrement et garde la trace. `message` : phrase à montrer
     dans le panneau (refus de la position, par exemple). */
  function arreter(message) {
    if (!enCours) return;
    if (veille !== null) { navigator.geolocation.clearWatch(veille); veille = null; }
    if (horloge) { clearInterval(horloge); horloge = null; }
    deverrouiller();

    var trace = enCours;
    var suite;
    if (trace.points.length < 2) {
      // rien d'exploitable : on ne laisse pas d'entrée vide derrière soi
      suite = file.then(function () { if (trace.id !== null) return depot.supprimer(trace.id); }).catch(function () {});
      enCours = null;
      message = message || "Trace trop courte : rien n'a été enregistré. Il faut au moins deux " +
        "positions fiables — à l'extérieur, le premier relevé peut prendre une minute.";
    } else {
      suite = sauvegarder(true).then(function () {
        if (trace.id !== null && !trace.nonSauvee) {
          affichees[trace.id] = {
            id: trace.id, nom: trace.nom, debut: trace.debut, distance: Math.round(trace.distance),
            points: trace.points, fin: trace.points[trace.points.length - 1][3]
          };
        }
      });
      enCours = null;
      if (!message) message = "Trace enregistrée : " + Outils.distanceTexte(trace.distance) + ".";
    }
    majTemoins();
    suite.then(function () {
      redessiner();
      if (trace.nonSauvee) {
        // stockage refusé : la trace n'existe plus qu'ici, on la tend tout de suite
        ouvrirPanneau("La trace n'a pas pu être rangée sur l'appareil (stockage refusé ou plein). " +
          "Exportez-la maintenant : elle sera perdue à la fermeture de l'appli.", trace);
      } else {
        ouvrirPanneau(message);
      }
    });
  }

  // ---------- témoins (bouton de la carte, chip de la barre) ----------

  function majTemoins() {
    var bouton = document.getElementById("btn-trace");
    if (bouton) {
      bouton.setAttribute("aria-pressed", String(!!enCours));
      bouton.classList.toggle("enregistre", !!enCours);
    }
    var chip = document.getElementById("chip-trace");
    if (chip) {
      chip.hidden = !enCours;
      if (enCours) chip.textContent = "● Trace · " + Outils.distanceTexte(enCours.distance);
    }
    majDirect();
  }

  function texteSignal() {
    if (enCours.signal === "attente") return "Recherche de la position… (à l'extérieur, jusqu'à une minute)";
    if (enCours.signal === "perdu") return "Signal GPS perdu : l'enregistrement reprendra dès qu'il revient.";
    if (enCours.signal === "flou") {
      return "Position trop imprécise (± " + Math.round(enCours.precision) + " m) : ces relevés ne sont pas tracés.";
    }
    return "Position reçue, précise à ± " + Math.round(enCours.precision) + " m.";
  }

  function majDirect() {
    if (!enCours || !direct || !direct.chiffres.isConnected) return;
    direct.chiffres.textContent = Outils.distanceTexte(enCours.distance) + " · " +
      Outils.dureeTexte((Date.now() - enCours.debut) / 1000) + " · " + enCours.points.length + " points";
    var signal = texteSignal();
    if (direct.signal.textContent !== signal) direct.signal.textContent = signal;
  }

  // ---------- panneau ----------

  function blocTrace(trace, gardee) {
    var bloc = Outils.el("div", "bloc-trace");
    bloc.appendChild(Outils.el("p", "titre-trace", trace.nom));
    bloc.appendChild(Outils.el("p", "note", resume(trace)));
    var avis = Outils.el("p", "note");
    avis.setAttribute("role", "status");
    var actions = Outils.el("div", "actions");

    if (gardee) {
      var montree = !!affichees[trace.id];
      var btnVoir = Outils.bouton(montree ? "Masquer" : "Afficher sur la carte", null, function () {
        if (affichees[trace.id]) {
          delete affichees[trace.id];
        } else {
          affichees[trace.id] = trace;
          Carte.cadrer(trace.points);
        }
        redessiner();
        btnVoir.textContent = affichees[trace.id] ? "Masquer" : "Afficher sur la carte";
      });
      actions.appendChild(btnVoir);
    }
    Outils.boutonsGpx(function () { return fichierGpx(trace); }, function (texte) { avis.textContent = texte; })
      .forEach(function (b) { actions.appendChild(b); });
    if (gardee) {
      actions.appendChild(Outils.bouton("Supprimer", null, function () {
        if (!confirm("Supprimer « " + trace.nom + " » ?")) return;
        depot.supprimer(trace.id).then(function () {
          delete affichees[trace.id];
          redessiner();
          ouvrirPanneau();
        }).catch(function () { avis.textContent = "Suppression impossible."; });
      }));
    }
    bloc.appendChild(actions);
    bloc.appendChild(avis);
    return bloc;
  }

  /* `message` : phrase d'état à montrer en tête ; `orpheline` : trace arrêtée
     qui n'a pas pu être rangée, proposée à l'export immédiat. */
  function ouvrirPanneau(message, orpheline) {
    var corps = Transports.ouvrirFiche("Trace GPS",
      enCours ? "Enregistrement en cours" : "Enregistrer le trajet que je parcours");
    direct = null;

    if (typeof message === "string" && message) {
      var etat = Outils.el("p", "alerte", message);
      etat.setAttribute("role", "status");
      corps.appendChild(etat);
    }
    if (orpheline) corps.appendChild(blocTrace(orpheline, false));

    var actions = Outils.el("div", "actions");
    if (enCours) {
      direct = {
        chiffres: Outils.el("p", "trace-direct"),
        signal: Outils.el("p", "note")
      };
      direct.signal.setAttribute("role", "status");
      corps.appendChild(direct.chiffres);
      corps.appendChild(direct.signal);
      actions.appendChild(Outils.bouton("Arrêter et enregistrer", "btn-principal", function () { arreter(); }));
      corps.appendChild(actions);
      majDirect();
      corps.appendChild(Outils.el("p", "note", "Gardez l'appli ouverte, à l'écran : un navigateur ne " +
        "relève plus la position quand l'écran est éteint ou qu'une autre appli passe devant. L'écran " +
        "reste allumé pendant l'enregistrement si le téléphone le permet. Vous pouvez fermer ce " +
        "panneau et vous servir de la carte."));
    } else {
      actions.appendChild(Outils.bouton("Démarrer l'enregistrement", "btn-principal", demarrer));
      corps.appendChild(actions);
      corps.appendChild(Outils.el("p", "note", "Votre trajet se dessine sur la carte au fur et à mesure, " +
        "puis s'exporte en GPX. Le téléphone demandera l'accès à la position. Les positions relevées " +
        "restent sur cet appareil : elles ne sont envoyées nulle part."));
    }

    var zone = Outils.el("div", "liste-traces");
    corps.appendChild(zone);
    depot.tout().then(function (liste) {
      if (!zone.isConnected) return;
      var gardees = liste.filter(function (t) {
        return !t.enCours && Array.isArray(t.points) && t.points.length > 1;
      }).sort(function (a, b) { return b.debut - a.debut; });
      zone.appendChild(Outils.el("h3", null, "Traces enregistrées"));
      if (!gardees.length) {
        zone.appendChild(Outils.el("p", "note", "Aucune trace pour l'instant."));
        return;
      }
      gardees.forEach(function (t) { zone.appendChild(blocTrace(t, true)); });
    }).catch(function () {
      if (zone.isConnected) {
        zone.appendChild(Outils.el("p", "note", "Le stockage de l'appareil est indisponible (navigation " +
          "privée ?) : une trace peut être enregistrée et exportée, mais pas conservée."));
      }
    });
  }

  // ---------- mise en route ----------

  function initialiser(instanceCarte) {
    carte = instanceCarte;
    Carte.surStyle(ajouterCouches);

    var bouton = document.getElementById("btn-trace");
    if (bouton) bouton.addEventListener("click", function () { ouvrirPanneau(); });
    var chip = document.getElementById("chip-trace");
    if (chip) chip.addEventListener("click", function () { ouvrirPanneau(); });

    document.addEventListener("visibilitychange", function () {
      if (!enCours) return;
      // le système relâche le verrou quand l'appli passe en arrière-plan : on
      // le reprend au retour, et on met à l'abri ce qui est déjà parcouru
      if (document.visibilityState === "visible") verrouiller();
      else sauvegarder(false);
    });
    window.addEventListener("pagehide", function () { if (enCours) sauvegarder(false); });

    recuperer();
  }

  return {
    initialiser: initialiser,
    ouvrirPanneau: ouvrirPanneau,
    demarrer: demarrer,
    arreter: arreter,
    enCours: function () { return !!enCours; },
    // exposés pour les tests
    pas: pas,
    nomTrace: nomTrace,
    fichierGpx: fichierGpx,
    surPosition: surPosition,
    etat: function () { return enCours; }
  };
})();
