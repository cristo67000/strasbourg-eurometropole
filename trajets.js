/* Itinéraires à pied et à vélo.

   Contrairement aux transports en commun (itineraires.js, calcul sur
   l'appareil), ces itinéraires sont demandés à un service de routage public,
   gratuit et sans clé : Valhalla (serveur de l'association FOSSGIS), et
   BRouter en secours quand Valhalla ne répond pas. À vélo, les deux profils
   privilégient pistes et bandes cyclables.

   C'EST LA SEULE EXCEPTION à la règle « la position ne quitte jamais
   l'appareil » : le départ et l'arrivée — et eux seuls, arrondis au mètre,
   sans identifiant — sont envoyés au serveur, et uniquement quand
   l'utilisateur appuie sur « Calculer ». Jamais de calcul automatique ici.

   L'itinéraire reçu se trace sur la carte, s'exporte en GPX et peut être
   gardé sur l'appareil (IndexedDB) pour être revu et exporté sans réseau. */
"use strict";

var Trajets = (function () {
  var VALHALLA = "https://valhalla1.openstreetmap.de/route";
  var BROUTER = "https://brouter.de/brouter";
  var DELAI_MS = 12000;        // au-delà, on passe au serveur de secours
  /* Le serveur public de Valhalla demande aux applis publiées de s'annoncer
     par cet en-tête (README de Valhalla, « Demo Server ») : c'est le nom de
     l'appli, le même pour tout le monde — rien qui désigne l'utilisateur. */
  var IDENTITE_APPLI = "cristo67000.github.io/strasbourg-eurometropole";

  /* vitesse : m/s, pour estimer la durée quand le serveur de secours répond
     (ses durées à vélo supposent un cycliste sportif : 22 km/h en ville). */
  var MODES = {
    pied: { libelle: "À pied", valhalla: "pedestrian", brouter: "hiking-mountain", gpx: "walking", vitesse: 4.7 / 3.6 },
    velo: { libelle: "À vélo", valhalla: "bicycle", brouter: "trekking", gpx: "cycling", vitesse: 15 / 3.6 }
  };

  var SOURCE = "trajet-doux";
  var COUCHES = ["trajet-doux-contour", "trajet-doux-trait", "trajet-doux-bouts"];

  var carte = null;
  var courant = null;          // itinéraire affiché sur la carte
  var requete = null;          // AbortController du calcul en cours
  var auDessus = false;        // nos couches sont-elles repassées au-dessus du réseau ?
  var depot = Outils.magasin("strasbourg-itineraires", "itineraires");

  // ---------- erreurs ----------

  var TEXTES = {
    "hors-ligne": "Pas de connexion : le calcul d'un itinéraire à pied ou à vélo a besoin du réseau. " +
      "Les itinéraires gardés, l'enregistrement de trace et les transports en commun restent disponibles.",
    "aucun": "Aucun itinéraire trouvé entre ces deux points. Essayez un départ ou une arrivée plus " +
      "proche d'une rue ou d'un chemin.",
    "service": "Les serveurs de calcul d'itinéraire ne répondent pas pour l'instant. Réessayez dans un moment."
  };

  function erreur(code, detail) {
    var e = new Error(TEXTES[code] || detail || code);
    e.code = code;
    if (detail) e.detail = detail;
    return e;
  }

  function horsLigne() {
    return typeof navigator !== "undefined" && navigator.onLine === false;
  }

  // ---------- géométrie ----------

  /* Polyligne encodée (format Google, précision 6 chez Valhalla) -> [[lon, lat]…] */
  function decoderPolyligne(texte, precision) {
    var facteur = Math.pow(10, precision || 6);
    var points = [], i = 0, lat = 0, lon = 0;
    function entier() {
      var octet, decalage = 0, resultat = 0;
      do {
        octet = texte.charCodeAt(i++) - 63;
        resultat |= (octet & 0x1f) << decalage;
        decalage += 5;
      } while (octet >= 0x20 && i < texte.length);
      return (resultat & 1) ? ~(resultat >> 1) : (resultat >> 1);
    }
    while (i < texte.length) {
      lat += entier();
      lon += entier();
      points.push([lon / facteur, lat / facteur]);
    }
    return points;
  }

  function longueur(points) {
    var d = 0;
    for (var i = 1; i < points.length; i++) {
      d += Outils.distanceM(points[i - 1][1], points[i - 1][0], points[i][1], points[i][0]);
    }
    return d;
  }

  /* 5 décimales, soit environ un mètre : on n'envoie pas plus précis que
     nécessaire. */
  function arrondir(x) { return Math.round(x * 1e5) / 1e5; }

  function pointValide(p) {
    return p && isFinite(p.lat) && isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  }

  // ---------- Valhalla ----------

  /* Corps de la requête : deux points et un profil, rien d'autre. */
  function requeteValhalla(mode, depart, arrivee) {
    var corps = {
      locations: [
        { lat: arrondir(depart.lat), lon: arrondir(depart.lon) },
        { lat: arrondir(arrivee.lat), lon: arrondir(arrivee.lon) }
      ],
      costing: MODES[mode].valhalla,
      directions_options: { units: "kilometers", language: "fr-FR" }
    };
    if (mode === "velo") {
      // use_roads va de 0 (rester sur les pistes et les voies cyclables) à 1
      // (à l'aise au milieu des voitures) ; 0,5 par défaut. Vélo de ville.
      corps.costing_options = { bicycle: { bicycle_type: "Hybrid", use_roads: 0.1 } };
    }
    return corps;
  }

  /* Codes que Valhalla renvoie quand la question est comprise mais sans
     réponse : pas de voie près d'un point, points non reliés, trop loin.
     Inutile alors d'interroger le serveur de secours. */
  var VALHALLA_SANS_REPONSE = [154, 170, 171, 442];

  function lireValhalla(json, mode) {
    var troncon = json && json.trip && json.trip.legs && json.trip.legs[0];
    if (!troncon || typeof troncon.shape !== "string") throw erreur("service", "réponse Valhalla illisible");
    var points = decoderPolyligne(troncon.shape, 6);
    if (points.length < 2) throw erreur("aucun");
    var resume = troncon.summary || {};
    var distance = isFinite(resume.length) ? resume.length * 1000 : longueur(points);
    var duree = isFinite(resume.time) && resume.time > 0 ? resume.time : distance / MODES[mode].vitesse;
    var etapes = (troncon.maneuvers || []).map(function (m) {
      var p = points[Math.min(Math.max(0, m.begin_shape_index | 0), points.length - 1)];
      return {
        texte: typeof m.instruction === "string" ? m.instruction.slice(0, 300) : "",
        distance: isFinite(m.length) ? Math.round(m.length * 1000) : 0,
        lon: p[0], lat: p[1]
      };
    }).filter(function (e) { return e.texte; });
    return {
      mode: mode, distance: Math.round(distance), duree: Math.round(duree),
      geometrie: points, etapes: etapes, moteur: "Valhalla"
    };
  }

  function viaValhalla(mode, depart, arrivee, signal) {
    return fetch(VALHALLA, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Client-Id": IDENTITE_APPLI },
      body: JSON.stringify(requeteValhalla(mode, depart, arrivee)),
      signal: signal,
      // Pas de cookie. L'origine, elle, est annoncée : les conditions d'usage
      // des serveurs FOSSGIS exigent « une indication d'origine valide (HTTP
      // Referrer) ». « origin » n'envoie que le nom du site, jamais l'adresse
      // complète de la page.
      credentials: "omit",
      referrerPolicy: "origin"
    }).then(function (r) {
      if (r.ok) return r.json().then(function (j) { return lireValhalla(j, mode); });
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (VALHALLA_SANS_REPONSE.indexOf(j && j.error_code) !== -1) throw erreur("aucun", j.error);
        throw erreur("service", "Valhalla HTTP " + r.status);
      });
    });
  }

  // ---------- BRouter (secours) ----------

  function adresseBrouter(mode, depart, arrivee) {
    // BRouter ne lit ses paramètres que dans l'adresse (pas de requête POST)
    return BROUTER + "?lonlats=" + arrondir(depart.lon) + "," + arrondir(depart.lat) + "|" +
      arrondir(arrivee.lon) + "," + arrondir(arrivee.lat) +
      "&profile=" + MODES[mode].brouter + "&alternativeidx=0&format=geojson";
  }

  function lireBrouter(json, mode) {
    var trace = json && json.features && json.features[0];
    var coords = trace && trace.geometry && trace.geometry.coordinates;
    if (!Array.isArray(coords)) throw erreur("service", "réponse BRouter illisible");
    var points = coords.filter(function (c) {
      return Array.isArray(c) && isFinite(c[0]) && isFinite(c[1]);
    }).map(function (c) {
      return isFinite(c[2]) ? [c[0], c[1], c[2]] : [c[0], c[1]];
    });
    if (points.length < 2) throw erreur("aucun");
    var annoncee = Number(trace.properties && trace.properties["track-length"]);
    var distance = isFinite(annoncee) && annoncee > 0 ? annoncee : longueur(points);
    return {
      mode: mode, distance: Math.round(distance), duree: Math.round(distance / MODES[mode].vitesse),
      geometrie: points, etapes: [], moteur: "BRouter"
    };
  }

  function viaBrouter(mode, depart, arrivee, signal) {
    return fetch(adresseBrouter(mode, depart, arrivee), {
      signal: signal, credentials: "omit", referrerPolicy: "no-referrer"
    }).then(function (r) {
      if (r.ok) return r.json().then(function (j) { return lireBrouter(j, mode); });
      return r.text().catch(function () { return ""; }).then(function (texte) {
        // « from-position not mapped », « target island detected »… : pas de chemin
        if (r.status === 400 && /not mapped|island|no track/i.test(texte)) throw erreur("aucun", texte.slice(0, 200));
        throw erreur("service", "BRouter HTTP " + r.status);
      });
    });
  }

  // ---------- calcul ----------

  /* Une requête, avec un délai : un serveur public peut ne jamais répondre. */
  function avecDelai(controleur, faire) {
    var minuterie = setTimeout(function () { controleur.depasse = true; controleur.abort(); }, DELAI_MS);
    return faire(controleur.signal).then(function (r) { clearTimeout(minuterie); return r; }, function (e) {
      clearTimeout(minuterie);
      if (e && e.code) throw e;
      if (e && e.name === "AbortError" && !controleur.depasse) throw erreur("annule", "calcul remplacé par un autre");
      throw erreur("service", e && e.message);
    });
  }

  /* Promesse d'un itinéraire { mode, distance (m), duree (s), geometrie
     [[lon, lat(, altitude)]…], etapes, moteur, depart, arrivee, date }, ou
     rejet par une erreur dont `code` vaut « hors-ligne », « aucun »,
     « service » ou « annule », et `message` une phrase à afficher. */
  function calculer(mode, depart, arrivee) {
    if (!MODES[mode] || !pointValide(depart) || !pointValide(arrivee)) {
      return Promise.reject(erreur("aucun", "départ ou arrivée manquant"));
    }
    if (horsLigne()) return Promise.reject(erreur("hors-ligne"));
    if (requete) requete.abort();        // un calcul plus récent remplace le précédent
    var principale = requete = new AbortController();
    var secours = null;

    return avecDelai(principale, function (signal) {
      return viaValhalla(mode, depart, arrivee, signal);
    }).catch(function (e) {
      if (e.code === "aucun" || e.code === "annule") throw e;
      if (requete !== principale) throw erreur("annule", "calcul remplacé par un autre");
      secours = requete = new AbortController();
      return avecDelai(secours, function (signal) {
        return viaBrouter(mode, depart, arrivee, signal);
      });
    }).then(function (it) {
      it.depart = { lat: depart.lat, lon: depart.lon, nom: depart.nom || "Départ" };
      it.arrivee = { lat: arrivee.lat, lon: arrivee.lon, nom: arrivee.nom || "Arrivée" };
      it.date = Date.now();
      return it;
    }, function (e) {
      // la connexion est tombée en route : le dire plutôt qu'accuser les serveurs
      if (e.code === "service" && horsLigne()) throw erreur("hors-ligne");
      throw e;
    }).finally(function () {
      if (requete === principale || requete === secours) requete = null;
    });
  }

  // ---------- GPX ----------

  function titre(it) {
    return MODES[it.mode].libelle + " : " + it.depart.nom + " → " + it.arrivee.nom;
  }

  function fichierGpx(it) {
    return {
      nom: "itineraire-" + Outils.nomFichier(it.depart.nom + " " + it.arrivee.nom) + ".gpx",
      contenu: Outils.gpx(titre(it), it.geometrie.map(function (p) {
        return [p[0], p[1], p.length > 2 ? p[2] : null, null];
      }), { type: MODES[it.mode].gpx, date: it.date })
    };
  }

  // ---------- carte ----------

  function geojson() {
    if (!courant) return { type: "FeatureCollection", features: [] };
    var g = courant.geometrie;
    function bout(p, lequel) {
      return { type: "Feature", properties: { bout: lequel }, geometry: { type: "Point", coordinates: [p[0], p[1]] } };
    }
    return {
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: {},
          geometry: { type: "LineString", coordinates: g.map(function (p) { return [p[0], p[1]]; }) } },
        bout(g[0], "depart"),
        bout(g[g.length - 1], "arrivee")
      ]
    };
  }

  /* Idempotente, rejouée à chaque « styledata » (Carte.surStyle). Les couches
     du réseau de transport arrivent après les nôtres (elles attendent le
     chargement des horaires) et se posent donc par-dessus : dès qu'elles sont
     là, on repasse une fois au-dessus, sinon le tracé disparaît sous une
     ligne de tram qui emprunte la même rue. */
  function ajouterCouches() {
    if (!carte || !Carte.stylePret()) return;
    if (!carte.getSource(SOURCE)) {
      var sombre = Carte.themeSombre();
      var trait = sombre ? "#7ab8ff" : "#1a5fb4";
      var bord = sombre ? "#101010" : "#ffffff";
      carte.addSource(SOURCE, { type: "geojson", data: geojson() });
      carte.addLayer({
        id: COUCHES[0], type: "line", source: SOURCE, filter: ["==", ["geometry-type"], "LineString"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": bord, "line-width": 9, "line-opacity": 0.9 }
      });
      carte.addLayer({
        id: COUCHES[1], type: "line", source: SOURCE, filter: ["==", ["geometry-type"], "LineString"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": trait, "line-width": 5 }
      });
      carte.addLayer({
        id: COUCHES[2], type: "circle", source: SOURCE, filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 7,
          "circle-color": ["match", ["get", "bout"], "depart", bord, trait],
          "circle-stroke-color": ["match", ["get", "bout"], "depart", trait, bord],
          "circle-stroke-width": 3
        }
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

  /* Trace l'itinéraire sur la carte ; il y reste, panneau fermé, jusqu'à
     « Effacer le tracé » ou un autre calcul — c'est en regardant la carte
     qu'on le suit. */
  function afficher(it, cadrer) {
    courant = it;
    redessiner();
    if (cadrer && it) Carte.cadrer(it.geometrie);
  }

  function effacer() {
    if (requete) { requete.abort(); requete = null; }
    courant = null;
    redessiner();
  }

  // ---------- rendu dans le panneau « Itinéraire » ----------

  function resume(it) {
    return MODES[it.mode].libelle + " · " + Outils.distanceTexte(it.distance) +
      " · environ " + Outils.dureeTexte(it.duree);
  }

  /* Résultat d'un calcul (ou itinéraire gardé rouvert) : résumé, actions,
     feuille de route. `rappels` : { surEffacer, surGarde }. */
  function rendreResultat(zone, it, rappels) {
    rappels = rappels || {};
    zone.textContent = "";
    var bloc = Outils.el("div", "resultat-trajet");
    bloc.appendChild(Outils.el("p", "resume-trajet", resume(it)));
    bloc.appendChild(Outils.el("p", "note", it.depart.nom + " → " + it.arrivee.nom));

    var avis = Outils.el("p", "note");
    avis.setAttribute("role", "status");

    var actions = Outils.el("div", "actions");
    Outils.boutonsGpx(function () { return fichierGpx(it); }, function (texte) { avis.textContent = texte; })
      .forEach(function (b) { actions.appendChild(b); });

    var btnGarder = Outils.bouton(it.id ? "Gardé sur l'appareil" : "Garder cet itinéraire", null, function () {
      btnGarder.disabled = true;
      var copie = {
        mode: it.mode, distance: it.distance, duree: it.duree, geometrie: it.geometrie,
        etapes: it.etapes, moteur: it.moteur, depart: it.depart, arrivee: it.arrivee, date: it.date
      };
      depot.ajouter(copie).then(function (id) {
        it.id = id;
        btnGarder.textContent = "Gardé sur l'appareil";
        avis.textContent = "Itinéraire gardé : il reste consultable et exportable sans connexion.";
        if (rappels.surGarde) rappels.surGarde();
      }).catch(function () {
        btnGarder.disabled = false;
        avis.textContent = "Impossible de garder l'itinéraire : le stockage de l'appareil est refusé ou plein.";
      });
    });
    btnGarder.disabled = !!it.id;
    actions.appendChild(btnGarder);

    actions.appendChild(Outils.bouton("Effacer le tracé", null, function () {
      effacer();
      if (rappels.surEffacer) rappels.surEffacer();
    }));
    bloc.appendChild(actions);
    bloc.appendChild(avis);

    if (it.etapes && it.etapes.length) {
      var feuille = Outils.el("details", "repli");
      feuille.appendChild(Outils.el("summary", null, "Feuille de route (" + it.etapes.length + " étapes)"));
      var liste = Outils.el("ol", "etapes-trajet");
      it.etapes.forEach(function (e) {
        var li = Outils.el("li", null, e.texte);
        if (e.distance) li.appendChild(Outils.el("small", null, " " + Outils.distanceTexte(e.distance)));
        liste.appendChild(li);
      });
      feuille.appendChild(liste);
      bloc.appendChild(feuille);
    }

    bloc.appendChild(Outils.el("p", "note", "Calculé par " + it.moteur +
      (it.moteur === "Valhalla" ? " (serveur de l'association FOSSGIS)" : " (serveur de secours)") +
      " sur les données OpenStreetMap" + (it.mode === "velo" ? ", en privilégiant pistes et bandes cyclables" : "") +
      ". Durée indicative ; fiez-vous d'abord à ce que vous voyez sur place."));
    zone.appendChild(bloc);
  }

  /* Liste des itinéraires gardés sur l'appareil. `surOuverture(it)` est
     appelée quand l'utilisateur en rouvre un. */
  function rendreGardes(zone, surOuverture) {
    zone.textContent = "";
    depot.tout().then(function (liste) {
      if (!zone.isConnected || !liste.length) return;
      zone.appendChild(Outils.el("h3", null, "Itinéraires gardés"));
      liste.sort(function (a, b) { return b.date - a.date; }).forEach(function (it) {
        if (!MODES[it.mode] || !it.depart || !it.arrivee || !Array.isArray(it.geometrie)) return;
        var ligne = Outils.el("div", "ligne-garde");
        var ouvrir = Outils.bouton(null, "carte-ligne", function () { surOuverture(it); });
        var textes = Outils.el("span", "menu-textes");
        textes.appendChild(Outils.el("strong", null, it.depart.nom + " → " + it.arrivee.nom));
        textes.appendChild(Outils.el("small", null, resume(it)));
        ouvrir.appendChild(textes);
        ligne.appendChild(ouvrir);
        var supprimer = Outils.bouton("✕", "btn-retirer", function () {
          if (!confirm("Supprimer l'itinéraire « " + it.depart.nom + " → " + it.arrivee.nom + " » ?")) return;
          depot.supprimer(it.id).then(function () {
            if (courant && courant.id === it.id) delete courant.id;
            rendreGardes(zone, surOuverture);
          }).catch(function () {});
        });
        supprimer.setAttribute("aria-label", "Supprimer l'itinéraire " + it.depart.nom + " → " + it.arrivee.nom);
        ligne.appendChild(supprimer);
        zone.appendChild(ligne);
      });
    }).catch(function () { /* stockage refusé : pas de liste, rien à dire */ });
  }

  // ---------- mise en route ----------

  function initialiser(instanceCarte) {
    carte = instanceCarte;
    Carte.surStyle(ajouterCouches);
  }

  return {
    initialiser: initialiser,
    modes: function () { return MODES; },
    calculer: calculer,
    afficher: afficher,
    effacer: effacer,
    courant: function () { return courant; },
    rendreResultat: rendreResultat,
    rendreGardes: rendreGardes,
    texteHorsLigne: function () { return TEXTES["hors-ligne"]; },
    // exposés pour les tests
    decoderPolyligne: decoderPolyligne,
    requeteValhalla: requeteValhalla,
    lireValhalla: lireValhalla,
    adresseBrouter: adresseBrouter,
    lireBrouter: lireBrouter,
    fichierGpx: fichierGpx
  };
})();
