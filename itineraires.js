/* Itinéraires porte-à-porte, calculés entièrement hors ligne.

   Algorithme CSA (Connection Scan Algorithm) : les connexions du jour — un
   tronçon entre deux arrêts consécutifs d'une course — sont parcourues une
   seule fois par ordre d'heure de départ, en tenant à jour la meilleure heure
   d'arrivée connue à chaque station. Les correspondances à pied entre stations
   proches sont relâchées à chaque amélioration.

   Marche d'accès et de sortie incluses ; la position de l'utilisateur ne quitte
   jamais l'appareil.

   Le panneau « Itinéraire » propose aussi les modes « À pied » et « À vélo » :
   ceux-là sont calculés en ligne (trajets.js), et seulement sur un appui sur
   « Calculer » — c'est le seul cas où un départ et une arrivée sortent de
   l'appareil. */
"use strict";

var Itineraires = (function () {
  var INF = 1e9;
  var FENETRE_MIN = 300;      // profondeur de scan : 5 h
  var RAYON_ACCES_M = 900;    // marche depuis l'origine / vers la destination
  var MAX_ACCES = 14;
  var NB_SOLUTIONS = 3;

  var etat = { depart: null, arrivee: null };   // {lat, lon, nom}
  var connexionsCache = null;                   // {cle, data}

  // ---------- utilitaires d'affichage ----------
  var formaterHeure = Reseau.formaterHeure;

  function formaterDuree(minutes) {
    if (minutes < 60) return minutes + " min";
    var h = Math.floor(minutes / 60), mn = minutes % 60;
    return mn ? h + " h " + (mn < 10 ? "0" : "") + mn : h + " h";
  }

  // ---------- cœur : un balayage CSA ----------

  /* accesDepart : [{station, minutes, metres}] atteignables à pied au départ.
     coursesExclues : courses à ignorer, pour énumérer de vraies variantes sans
     recalculer les connexions. Exclure une course plutôt qu'une plage horaire
     évite de proposer le même véhicule pris deux arrêts plus loin. */
  function balayer(conns, accesDepart, tDepart, coursesExclues) {
    var nbSt = Reseau.stations().length;
    var arrivee = new Int32Array(nbSt).fill(INF);
    var pret = new Int32Array(nbSt).fill(INF);
    var marche = new Int32Array(nbSt).fill(INF);  // minutes de marche cumulées
    var venue = new Array(nbSt).fill(null);
    var monte = new Uint8Array(conns.nbCourses);
    var voisins = Reseau.voisins();

    /* À heure d'arrivée égale, on retient le trajet qui marche le moins :
       sinon, atteindre une station à pied « à temps » pour un véhicule qui
       passe aussi par l'arrêt de départ ferait conseiller douze minutes de
       marche là où il suffit d'attendre le même tram sur place. */
    function ameliore(st, heure, marcheCumulee) {
      return heure < arrivee[st] || (heure === arrivee[st] && marcheCumulee < marche[st]);
    }

    for (var a = 0; a < accesDepart.length; a++) {
      var acces = accesDepart[a];
      var t = tDepart + acces.minutes;
      if (ameliore(acces.station, t, acces.minutes)) {
        arrivee[acces.station] = t;
        pret[acces.station] = t;
        marche[acces.station] = acces.minutes;
        venue[acces.station] = {
          type: "depart", minutes: acces.minutes, metres: acces.metres
        };
      }
    }

    for (var i = 0; i < conns.nb; i++) {
      var dep = conns.dep[i];
      var course = conns.course[i];
      if (coursesExclues[course]) continue;
      var de = conns.de[i];
      if (!monte[course]) {
        if (pret[de] > dep) continue;
        monte[course] = 1;
      }
      var vers = conns.vers[i], arr = conns.arr[i];
      var marcheIci = marche[de] === INF ? 0 : marche[de];
      if (!ameliore(vers, arr, marcheIci)) continue;

      arrivee[vers] = arr;
      marche[vers] = marcheIci;
      venue[vers] = { type: "vehicule", conn: i };
      if (arr + Reseau.TRANSFERT_MIN < pret[vers]) pret[vers] = arr + Reseau.TRANSFERT_MIN;

      // une correspondance à pied vaut aussi battement : pas de marge en plus
      var vs = voisins[vers];
      for (var v = 0; v < vs.length; v++) {
        var y = vs[v][0], ty = arr + vs[v][1], my = marcheIci + vs[v][1];
        if (ameliore(y, ty, my)) {
          arrivee[y] = ty;
          marche[y] = my;
          venue[y] = { type: "marche", depuis: vers, minutes: vs[v][1] };
          if (ty < pret[y]) pret[y] = ty;
        }
      }
    }
    return { arrivee: arrivee, venue: venue, marche: marche };
  }

  /* Remonte les prédécesseurs depuis la station d'arrivée. Les tronçons
     consécutifs d'une même course sont fusionnés en un seul trajet à bord. */
  function reconstruire(res, conns, stFinale) {
    var etapes = [];
    var st = stFinale;
    var garde = 0;
    while (res.venue[st] && res.venue[st].type !== "depart" && garde++ < 300) {
      var v = res.venue[st];
      if (v.type === "marche") {
        etapes.push({
          type: "marche", de: v.depuis, vers: st, minutes: v.minutes
        });
        st = v.depuis;
      } else {
        var i = v.conn;
        var course = conns.course[i];
        var stFin = conns.vers[i], hArrivee = conns.arr[i];
        var idxMotif = conns.motif[i];
        var stDebut = conns.de[i], hDepart = conns.dep[i];
        var arrets = 1;
        while (true) {
          var precedent = res.venue[stDebut];
          if (precedent && precedent.type === "vehicule" &&
              conns.course[precedent.conn] === course) {
            i = precedent.conn;
            stDebut = conns.de[i];
            hDepart = conns.dep[i];
            arrets++;
          } else {
            break;
          }
        }
        etapes.push({
          type: "vehicule", motif: idxMotif, de: stDebut, vers: stFin,
          depart: hDepart, arrivee: hArrivee, arrets: arrets, course: course
        });
        st = stDebut;
      }
    }
    var origine = res.venue[st];
    if (!origine || origine.type !== "depart") return null;
    etapes.push({
      type: "acces", vers: st, minutes: origine.minutes, metres: origine.metres
    });
    etapes.reverse();
    return etapes;
  }

  /* Recale le point de montée le plus en amont possible sur la même course.

     Le CSA minimise l'heure d'arrivée station par station : rejoindre à pied
     un arrêt plus loin peut « gagner » quelques minutes sur cette station sans
     rien gagner sur la course elle-même. On conseillerait alors onze minutes
     de marche pour prendre le tram qui passe de toute façon à l'arrêt de
     départ. On remonte donc la course tant qu'un arrêt amont est joignable à
     pied plus facilement, à heure d'arrivée finale inchangée. */
  function recalerMontee(etapes, conns, accesParStation, tDepart) {
    var iVehicule = -1;
    for (var i = 0; i < etapes.length; i++) {
      if (etapes[i].type === "vehicule") { iVehicule = i; break; }
    }
    if (iVehicule < 1 || etapes[0].type !== "acces") return etapes;

    var leg = etapes[iVehicule];
    var info = conns.infos[leg.course];
    if (!info) return etapes;
    var stations = Reseau.motifs()[info.motif].stations;

    // position de montée dans le motif
    var position = -1;
    for (var p = 0; p < stations.length; p++) {
      if (stations[p] === leg.de && info.base + info.profil[p] === leg.depart) {
        position = p;
        break;
      }
    }
    if (position <= 0) return etapes;

    var meilleur = null;
    var marcheActuelle = etapes[0].minutes;
    for (var j = position - 1; j >= 0; j--) {
      var acces = accesParStation[stations[j]];
      if (!acces || acces.minutes >= marcheActuelle) continue;
      var depart = info.base + info.profil[j];
      if (tDepart + acces.minutes > depart) continue;   // pas le temps d'y être
      if (!meilleur || acces.minutes < meilleur.acces.minutes) {
        meilleur = { position: j, acces: acces, depart: depart };
      }
    }
    if (!meilleur) return etapes;

    etapes[0] = {
      type: "acces", vers: stations[meilleur.position],
      minutes: meilleur.acces.minutes, metres: meilleur.acces.metres
    };
    leg.de = stations[meilleur.position];
    leg.depart = meilleur.depart;
    leg.arrets += position - meilleur.position;
    return etapes;
  }

  /* Note sur chaque tronçon à bord la suite des stations traversées, pour
     pouvoir tracer le trajet sans conserver les connexions. */
  function completerChemins(etapes, conns) {
    etapes.forEach(function (e) {
      if (e.type !== "vehicule") return;
      var info = conns.infos[e.course];
      if (!info) return;
      var stations = Reseau.motifs()[info.motif].stations;
      var debut = -1, fin = -1;
      for (var p = 0; p < stations.length; p++) {
        if (debut < 0) {
          if (stations[p] === e.de && info.base + info.profil[p] === e.depart) debut = p;
        } else if (stations[p] === e.vers) {
          fin = p;
          break;
        }
      }
      if (debut >= 0 && fin > debut) e.chemin = stations.slice(debut, fin + 1);
    });
  }

  /* Géométrie du trajet : la suite des arrêts pour les tronçons à bord, un
     segment droit pour la marche. Les tracés de lignes ne sont pas découpés
     par arrêt, on relie donc les stations entre elles. */
  function geometrie(solution, depart, arrivee) {
    var st = Reseau.stations();
    var features = [];

    function trait(coords, couleur, mode) {
      if (coords.length < 2) return;
      features.push({
        type: "Feature",
        properties: { couleur: couleur, mode: mode },
        geometry: { type: "LineString", coordinates: coords }
      });
    }

    var grise = "#888888";
    solution.etapes.forEach(function (e) {
      if (e.type === "vehicule") {
        var chemin = e.chemin || [e.de, e.vers];
        var l = Reseau.lignes()[Reseau.motifs()[e.motif].l];
        trait(chemin.map(function (i) { return [st[i][3], st[i][2]]; }), l.couleur, "transport");
      } else if (e.type === "acces") {
        trait([[depart.lon, depart.lat], [st[e.vers][3], st[e.vers][2]]], grise, "marche");
      } else if (e.type === "sortie") {
        trait([[st[e.de][3], st[e.de][2]], [arrivee.lon, arrivee.lat]], grise, "marche");
      } else if (e.type === "marche") {
        trait([[st[e.de][3], st[e.de][2]], [st[e.vers][3], st[e.vers][2]]], grise, "marche");
      }
    });
    return features;
  }

  // ---------- calcul complet ----------
  function calculer(depart, arrivee, quand) {
    var tDepart = Reseau.minuteDuJour(quand);
    var accesDepart = Reseau.stationsProches(depart.lat, depart.lon, RAYON_ACCES_M, MAX_ACCES);
    var accesArrivee = Reseau.stationsProches(arrivee.lat, arrivee.lon, RAYON_ACCES_M, MAX_ACCES);

    if (!accesDepart.length || !accesArrivee.length) {
      return { erreur: "Aucun arrêt à moins de " + RAYON_ACCES_M + " m " +
                       (accesDepart.length ? "de l'arrivée" : "du départ") + "." };
    }

    // marche directe si les deux points sont voisins
    var directM = Reseau.distanceM(depart.lat, depart.lon, arrivee.lat, arrivee.lon);
    var marcheDirecte = Reseau.minutesDeMarche(directM);

    var cle = Reseau.iso(quand) + "|" + tDepart;
    if (!connexionsCache || connexionsCache.cle !== cle) {
      var t0 = performance.now();
      connexionsCache = {
        cle: cle,
        data: Reseau.connexions(quand, tDepart, tDepart + FENETRE_MIN)
      };
      connexionsCache.ms = Math.round(performance.now() - t0);
    }
    var conns = connexionsCache.data;

    var accesParStation = {};
    accesDepart.forEach(function (a) { accesParStation[a.station] = a; });

    var solutions = [];
    var coursesExclues = new Uint8Array(conns.nbCourses);
    for (var essai = 0; essai < NB_SOLUTIONS; essai++) {
      var res = balayer(conns, accesDepart, tDepart, coursesExclues);

      // meilleure station de descente, marche finale comprise
      var meilleure = null;
      for (var k = 0; k < accesArrivee.length; k++) {
        var acces = accesArrivee[k];
        if (res.arrivee[acces.station] >= INF) continue;
        var total = res.arrivee[acces.station] + acces.minutes;
        if (!meilleure || total < meilleure.total) {
          meilleure = { total: total, station: acces.station, sortie: acces };
        }
      }
      if (!meilleure) break;

      var etapes = reconstruire(res, conns, meilleure.station);
      if (!etapes) break;
      etapes = recalerMontee(etapes, conns, accesParStation, tDepart);
      completerChemins(etapes, conns);
      if (meilleure.sortie.minutes > 0) {
        etapes.push({
          type: "sortie", de: meilleure.station,
          minutes: meilleure.sortie.minutes, metres: meilleure.sortie.metres
        });
      }

      var premierVehicule = etapes.filter(function (e) { return e.type === "vehicule"; });
      if (!premierVehicule.length) break;
      var depart0 = premierVehicule[0].depart;
      var arrivee0 = premierVehicule[premierVehicule.length - 1].arrivee;

      solutions.push({
        etapes: etapes,
        depart: depart0 - etapes[0].minutes,
        arrivee: meilleure.total,
        duree: meilleure.total - (depart0 - etapes[0].minutes),
        correspondances: premierVehicule.length - 1
      });
      coursesExclues[premierVehicule[0].course] = 1;
    }

    solutions.sort(function (a, b) {
      return a.arrivee - b.arrivee || a.duree - b.duree;
    });

    return {
      solutions: solutions,
      marcheDirecte: directM <= 1800 ? { minutes: marcheDirecte, metres: directM } : null,
      diagnostic: {
        connexions: conns.nb, courses: conns.nbCourses,
        constructionMs: connexionsCache.ms
      }
    };
  }

  // ---------- interface ----------
  function nomStation(idx) {
    return Reseau.stations()[idx][1];
  }

  function badgeMotif(idxMotif) {
    var m = Reseau.motifs()[idxMotif];
    var l = Reseau.lignes()[m.l];
    var span = document.createElement("span");
    span.className = "badge";
    span.textContent = l.nom;
    span.style.backgroundColor = l.couleur;
    span.style.color = Outils.texteLisible(l.couleur, l.texte);
    return span;
  }

  function rendreEtape(etape) {
    var div = document.createElement("div");
    div.className = "etape " + etape.type;

    if (etape.type === "acces" || etape.type === "sortie" || etape.type === "marche") {
      var icone = document.createElement("span");
      icone.className = "icone-marche";
      icone.textContent = "🚶";
      icone.setAttribute("aria-hidden", "true");
      div.appendChild(icone);
      var texte = document.createElement("span");
      texte.className = "texte-etape";
      if (etape.type === "acces") {
        texte.textContent = etape.minutes === 0
          ? "Départ de " + nomStation(etape.vers)
          : "Marche " + etape.minutes + " min (" + Math.round(etape.metres) +
            " m) jusqu'à " + nomStation(etape.vers);
      } else if (etape.type === "sortie") {
        texte.textContent = "Marche " + etape.minutes + " min (" +
          Math.round(etape.metres) + " m) jusqu'à l'arrivée";
      } else {
        texte.textContent = "Correspondance à pied " + etape.minutes + " min vers " +
          nomStation(etape.vers);
      }
      div.appendChild(texte);
      return div;
    }

    div.appendChild(badgeMotif(etape.motif));
    var corps = document.createElement("span");
    corps.className = "texte-etape";
    var m = Reseau.motifs()[etape.motif];
    var dir = document.createElement("strong");
    dir.textContent = "direction " + Reseau.destinations()[m.d];
    corps.appendChild(dir);
    corps.appendChild(document.createElement("br"));
    var detail = document.createElement("span");
    detail.className = "detail-etape";
    detail.textContent = formaterHeure(etape.depart) + " " + nomStation(etape.de) +
      " → " + formaterHeure(etape.arrivee) + " " + nomStation(etape.vers) +
      " · " + etape.arrets + (etape.arrets > 1 ? " arrêts" : " arrêt");
    corps.appendChild(detail);
    div.appendChild(corps);
    return div;
  }

  function rendreSolution(sol, rang, tracer) {
    var bloc = document.createElement("details");
    bloc.className = "solution";
    if (rang === 0) bloc.open = true;
    // n'afficher qu'un trajet à la fois sur la carte : celui qu'on déplie
    bloc.addEventListener("toggle", function () {
      if (bloc.open) tracer(sol, bloc);
    });

    var resume = document.createElement("summary");
    var horaires = document.createElement("span");
    horaires.className = "resume-horaires";
    horaires.textContent = formaterHeure(sol.depart) + " → " + formaterHeure(sol.arrivee);
    resume.appendChild(horaires);

    var badges = document.createElement("span");
    badges.className = "resume-badges";
    sol.etapes.forEach(function (e) {
      if (e.type === "vehicule") badges.appendChild(badgeMotif(e.motif));
    });
    resume.appendChild(badges);

    var duree = document.createElement("span");
    duree.className = "resume-duree";
    duree.textContent = formaterDuree(sol.duree) +
      (sol.correspondances ? " · " + sol.correspondances +
        (sol.correspondances > 1 ? " changements" : " changement") : " · direct");
    resume.appendChild(duree);
    bloc.appendChild(resume);

    sol.etapes.forEach(function (e) { bloc.appendChild(rendreEtape(e)); });
    return bloc;
  }

  // ---------- mode de déplacement ----------

  var CLE_MODE = "mode-itineraire";
  var MODES = [["transports", "Transports"], ["pied", "À pied"], ["velo", "À vélo"]];
  var mode = null;

  /* Le dernier mode utilisé est repris à l'ouverture suivante. Sans le module
     des trajets en ligne (script absent), il ne reste que les transports. */
  function modeChoisi() {
    if (typeof Trajets === "undefined") return "transports";
    if (!mode) {
      var memorise = null;
      try { memorise = localStorage.getItem(CLE_MODE); } catch (e) { /* stockage refusé */ }
      mode = memorise === "pied" || memorise === "velo" ? memorise : "transports";
    }
    return mode;
  }

  function definirMode(nouveau) {
    mode = nouveau;
    try { localStorage.setItem(CLE_MODE, nouveau); } catch (e) { /* stockage refusé */ }
  }

  // ---------- formulaire ----------

  /* Champ « Départ » ou « Arrivée » : mêmes suggestions et même navigation au
     clavier que la recherche principale (Carte.brancherRecherche). */
  function champLieu(role, valeurInitiale, surChoix) {
    var enveloppe = Outils.el("div", "champ-lieu");
    var input = Outils.el("input");
    input.type = "search";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = role;
    input.setAttribute("aria-label", role);
    if (valeurInitiale) input.value = valeurInitiale.nom;
    enveloppe.appendChild(input);

    var liste = Outils.el("ul", "suggestions");
    liste.hidden = true;
    enveloppe.appendChild(liste);

    Carte.brancherRecherche(input, liste, {
      maximum: 6,
      surChoix: function (e) { surChoix({ lat: e[1], lon: e[2], nom: e[0] }); }
    });
    // un texte retouché à la main ne désigne plus le lieu choisi auparavant
    input.addEventListener("input", function () { surChoix(null); });
    return { element: enveloppe, input: input };
  }

  /* options.garderPosition : le panneau est seulement redessiné (changement
     de mode, retour d'un choix sur la carte) — « Ma position » vient d'être
     relevée, inutile de la redemander. options.focusMode : rendre le focus au
     bouton du mode qu'on vient de choisir. */
  function ouvrir(options) {
    options = options || {};
    var modeActif = modeChoisi();
    var enLigne = modeActif !== "transports";
    var corps = Transports.ouvrirFiche("Itinéraire", enLigne
      ? "À pied et à vélo : calcul en ligne"
      : "Calculé sur l'appareil, même sans connexion");

    // « Ma position » relevée à une ouverture précédente n'est plus fiable :
    // on la redemande (sans rien demander si l'accès n'est pas déjà accordé)
    if (etat.depart && etat.depart.maPosition && !options.garderPosition) etat.depart = null;

    var form = Outils.el("div", "form-itineraire");

    var boutonMode = null;
    if (typeof Trajets !== "undefined") {
      var choixMode = Outils.el("div", "modes-itineraire");
      choixMode.setAttribute("role", "group");
      choixMode.setAttribute("aria-label", "Mode de déplacement");
      MODES.forEach(function (m) {
        var b = Outils.bouton(m[1], "mode", function () {
          if (m[0] === modeActif) return;
          definirMode(m[0]);
          // le tracé affiché appartient au mode qu'on quitte
          Transports.effacerTrajet();
          Trajets.effacer();
          ouvrir({ garderPosition: true, focusMode: true });
        });
        b.setAttribute("aria-pressed", String(m[0] === modeActif));
        if (m[0] === modeActif) boutonMode = b;
        choixMode.appendChild(b);
      });
      form.appendChild(choixMode);
    }

    /* Bouton « choisir sur la carte » d'un champ : le panneau se ferme, le
       viseur de Carte.choisirPoint prend le relais, puis le panneau revient. */
    function boutonCarte(quoi) {
      var b = Outils.bouton("📍", "btn-position");
      b.setAttribute("aria-label", quoi === "depart"
        ? "Choisir le point de départ sur la carte"
        : "Choisir la destination sur la carte");
      b.addEventListener("click", function () {
        Transports.fermerFiche();
        Carte.choisirPoint("Déplacez la carte pour amener " +
          (quoi === "depart" ? "le point de départ" : "la destination") + " sous le viseur.")
          .then(function (p) {
            if (p) etat[quoi] = { lat: p.lat, lon: p.lon, nom: "Point sur la carte" };
            ouvrir({ garderPosition: true });
          });
      });
      return b;
    }
    var champDepart = champLieu("Départ", etat.depart, function (lieu) {
      etat.depart = lieu;
      calculerSiPret();
    });
    var champArrivee = champLieu("Arrivée", etat.arrivee, function (lieu) {
      etat.arrivee = lieu;
      calculerSiPret();
    });

    var ligneDepart = Outils.el("div", "ligne-champ");
    ligneDepart.appendChild(champDepart.element);
    var btnPosition = Outils.bouton("◎", "btn-position");
    btnPosition.setAttribute("aria-label", "Partir de ma position");
    ligneDepart.appendChild(btnPosition);
    ligneDepart.appendChild(boutonCarte("depart"));
    form.appendChild(ligneDepart);
    var ligneArrivee = Outils.el("div", "ligne-champ");
    ligneArrivee.appendChild(champArrivee.element);
    ligneArrivee.appendChild(boutonCarte("arrivee"));
    form.appendChild(ligneArrivee);

    // date et heure ne servent qu'aux horaires des transports
    var ligneQuand = Outils.el("div", "ligne-champ");
    var maintenant = new Date();
    var champDate = Outils.el("input");
    champDate.type = "date";
    champDate.setAttribute("aria-label", "Date de départ");
    champDate.value = maintenant.getFullYear() + "-" +
      String(maintenant.getMonth() + 1).padStart(2, "0") + "-" +
      String(maintenant.getDate()).padStart(2, "0");
    var champHeure = Outils.el("input");
    champHeure.type = "time";
    champHeure.setAttribute("aria-label", "Heure de départ");
    champHeure.value = String(maintenant.getHours()).padStart(2, "0") + ":" +
      String(maintenant.getMinutes()).padStart(2, "0");
    ligneQuand.appendChild(champDate);
    ligneQuand.appendChild(champHeure);
    if (!enLigne) form.appendChild(ligneQuand);

    var btnCalculer = Outils.bouton("Calculer l'itinéraire", "btn-calculer");
    form.appendChild(btnCalculer);
    if (enLigne) {
      // dit AVANT l'appui : c'est le seul envoi de l'appli vers un tiers
      form.appendChild(Outils.el("p", "note", "En appuyant sur « Calculer », le départ et l'arrivée " +
        "sont envoyés à un serveur de calcul d'itinéraires (Valhalla, de l'association FOSSGIS ; " +
        "BRouter en secours). Rien d'autre n'est transmis, et rien avant cet appui."));
    }
    corps.appendChild(form);

    var zoneResultats = Outils.el("div", "resultats-itineraire");
    zoneResultats.setAttribute("aria-live", "polite");
    corps.appendChild(zoneResultats);
    var zoneGardes = Outils.el("div", "itineraires-gardes");
    if (enLigne) corps.appendChild(zoneGardes);

    function message(texte, classe) {
      zoneResultats.textContent = "";
      zoneResultats.appendChild(Outils.el("p", classe || "note", texte));
    }

    /* `discret` : appel automatique à l'ouverture — on n'affiche pas d'erreur
       pour une position que l'utilisateur n'a pas demandée. */
    function prendrePosition(discret) {
      var connue = Carte.positionConnue();
      function retenir(lat, lon) {
        if (!zoneResultats.isConnected) return;
        etat.depart = { lat: lat, lon: lon, nom: "Ma position", maPosition: true };
        champDepart.input.value = "Ma position";
        calculerSiPret();
      }
      if (connue) { retenir(connue.lat, connue.lon); return; }
      if (!navigator.geolocation) {
        if (!discret) message("La géolocalisation n'est pas disponible sur cet appareil.");
        return;
      }
      btnPosition.disabled = true;
      navigator.geolocation.getCurrentPosition(function (pos) {
        btnPosition.disabled = false;
        retenir(pos.coords.latitude, pos.coords.longitude);
      }, function (err) {
        btnPosition.disabled = false;
        if (!discret) message("Position indisponible : " + Outils.messagePosition(err) + ".");
      }, { enableHighAccuracy: true, timeout: 10000 });
    }

    function calculer_() {
      if (!etat.depart || !etat.arrivee) {
        message("Choisissez un départ et une arrivée dans les suggestions.");
        return;
      }
      var quand = new Date(champDate.value + "T" + (champHeure.value || "00:00"));
      if (isNaN(quand.getTime())) { message("Date ou heure invalide."); return; }
      var depart = etat.depart, arrivee = etat.arrivee;

      message("Calcul en cours…");
      Reseau.charger().then(function () {
        var t0 = performance.now();
        var res = calculer(depart, arrivee, quand);
        var ms = Math.round(performance.now() - t0);

        zoneResultats.textContent = "";
        if (res.erreur) { message(res.erreur); return; }

        // période couverte : un réseau périmé à cette date est tout
        // simplement absent du calcul — il faut le dire
        var validites = Reseau.validites(quand);
        var hors = validites.filter(function (v) { return v.etat === "perime" || v.etat === "avant"; });
        hors.forEach(function (v) {
          zoneResultats.appendChild(Apropos.blocAlerte(v, "itineraire"));
        });

        zoneResultats.appendChild(Outils.el("p", "note", depart.nom + " → " + arrivee.nom));

        if (!res.solutions.length) {
          zoneResultats.appendChild(Outils.el("p", "note",
            validites.length && hors.length === validites.length
              ? "Aucun trajet ne peut être calculé à cette date : elle est en dehors de la " +
                "période couverte par les horaires enregistrés."
              : "Aucun trajet en transport dans les " + Math.round(FENETRE_MIN / 60) +
                " h suivantes."));
        } else {
          var blocs = [];
          var tracer = function (sol, bloc) {
            blocs.forEach(function (b) { if (b !== bloc) b.open = false; });
            Transports.dessinerTrajet(geometrie(sol, depart, arrivee));
          };
          res.solutions.forEach(function (sol, rang) {
            var bloc = rendreSolution(sol, rang, tracer);
            blocs.push(bloc);
            zoneResultats.appendChild(bloc);
          });
          Transports.dessinerTrajet(geometrie(res.solutions[0], depart, arrivee));
        }

        if (res.marcheDirecte) {
          zoneResultats.appendChild(Outils.el("p", "note", "À pied directement : " +
            res.marcheDirecte.minutes + " min (" + Math.round(res.marcheDirecte.metres) + " m)."));
        }
        zoneResultats.appendChild(Outils.el("p", "note", res.diagnostic.connexions +
          " connexions examinées en " + ms + " ms · horaires théoriques CTS et SNCF, " +
          "sans tenir compte du trafic."));
      }).catch(function (e) {
        message("Horaires indisponibles : " + Outils.messageErreur(e) + ".");
      });
    }

    // ---- à pied, à vélo : calcul en ligne (trajets.js) ----

    function inviter() {
      if (navigator.onLine === false) { message(Trajets.texteHorsLigne(), "alerte"); return; }
      message("Choisissez un départ et une arrivée — une suggestion, votre position (◎) ou un " +
        "point sur la carte (📍) — puis « Calculer l'itinéraire ».");
    }

    function montrer(it) {
      Trajets.rendreResultat(zoneResultats, it, {
        surEffacer: inviter,
        surGarde: function () { Trajets.rendreGardes(zoneGardes, rouvrir); }
      });
    }

    /* Itinéraire gardé sur l'appareil : retracé sans aucun appel au réseau. */
    function rouvrir(it) {
      definirMode(it.mode);
      etat.depart = it.depart;
      etat.arrivee = it.arrivee;
      Transports.effacerTrajet();
      Trajets.afficher(it, false);
      ouvrir({ garderPosition: true });     // redessine le panneau, qui montre l'itinéraire affiché
      Carte.cadrer(it.geometrie);
    }

    function calculerEnLigne() {
      if (!etat.depart || !etat.arrivee) { inviter(); return; }
      message("Calcul en cours…");
      btnCalculer.disabled = true;
      Trajets.calculer(modeActif, etat.depart, etat.arrivee).then(function (it) {
        btnCalculer.disabled = false;
        // panneau refermé pendant l'attente : le tracé arrive quand même sur
        // la carte, et le résultat sera là à la réouverture
        Trajets.afficher(it, zoneResultats.isConnected);
        if (zoneResultats.isConnected) {
          montrer(it);
          // le résultat est sous le formulaire : on l'amène en haut du panneau
          corps.scrollTop = zoneResultats.offsetTop - corps.offsetTop;
        }
      }).catch(function (e) {
        btnCalculer.disabled = false;
        if (e.code === "annule" || !zoneResultats.isConnected) return;
        message(e.message, e.code === "aucun" ? "note" : "alerte");
      });
    }

    // dès que départ et arrivée sont connus, le calcul part tout seul : le
    // bouton ne sert plus qu'à recalculer après avoir changé la date ou l'heure.
    // Sauf à pied et à vélo : rien n'est envoyé sans un appui sur « Calculer ».
    function calculerSiPret() {
      if (enLigne) return;
      if (etat.depart && etat.arrivee) calculer_();
    }

    btnPosition.addEventListener("click", function () { prendrePosition(false); });
    btnCalculer.addEventListener("click", enLigne ? calculerEnLigne : calculer_);

    if (enLigne) {
      var affiche = Trajets.courant();
      if (affiche && affiche.mode === modeActif) montrer(affiche); else inviter();
      Trajets.rendreGardes(zoneGardes, rouvrir);
    }
    if (options.focusMode && boutonMode) boutonMode.focus({ preventScroll: true });

    if (!etat.depart) {
      if (Carte.positionConnue()) {
        prendrePosition(true);
      } else if (navigator.permissions && navigator.permissions.query) {
        // accès déjà accordé : partir de la position sans un geste de plus,
        // et sans jamais déclencher la demande d'autorisation ici
        navigator.permissions.query({ name: "geolocation" }).then(function (p) {
          if (p.state === "granted" && !etat.depart && zoneResultats.isConnected) prendrePosition(true);
        }).catch(function () {});
      }
    }
    calculerSiPret();
  }

  function definirDepart(lieu) { etat.depart = lieu; }
  function definirArrivee(lieu) { etat.arrivee = lieu; }

  function initialiser() {
    var chip = document.getElementById("chip-itineraire");
    // pas `ouvrir` directement : elle recevrait l'événement du clic à la
    // place de ses options
    if (chip) chip.addEventListener("click", function () { ouvrir(); });
  }

  return {
    initialiser: initialiser,
    ouvrir: ouvrir,
    definirDepart: definirDepart,
    definirArrivee: definirArrivee,
    calculer: calculer,   // exposé pour les tests
    etat: function () { return etat; }
  };
})();
