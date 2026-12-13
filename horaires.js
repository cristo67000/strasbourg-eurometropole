/* Horaires d'ouverture au format OpenStreetMap (`opening_hours`) : état
   « ouvert / fermé » à un instant, et résumé lisible en français. Utilisé
   par les musées et par les commerces ; aucune dépendance, aucun accès au
   document — testé tel quel par tests/unitaires/horaires.test.mjs.

   Seul un sous-ensemble de la syntaxe est interprété (jours, plages
   horaires, mois, jours fériés `PH`, `24/7`). Dès qu'une règle en sort
   (semaines, n-ième jour, vacances scolaires `SH`, commentaire libre), ou
   que deux règles se contredisent sans qu'on puisse trancher, on renonce :
   mieux vaut « horaires à vérifier » qu'un état faux. */
"use strict";

var Horaires = (function () {
  var JOURS_OSM = { Mo: 0, Tu: 1, We: 2, Th: 3, Fr: 4, Sa: 5, Su: 6 };
  var JOURS_FR = ["lundi", "mardi", "mercredi", "jeudi", "vendredi",
                  "samedi", "dimanche"];
  var MOIS_OSM = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
                    Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  var MOIS_FR = ["janvier", "février", "mars", "avril", "mai", "juin",
                 "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

  // ---------- jours fériés ----------

  /* Dimanche de Pâques, algorithme de Meeus/Jones/Butcher. */
  function paques(annee) {
    var a = annee % 19, b = Math.floor(annee / 100), c = annee % 100;
    var d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    var g = Math.floor((b - f + 1) / 3);
    var h = (19 * a + b - d - g + 15) % 30;
    var i = Math.floor(c / 4), k = c % 4;
    var l = (32 + 2 * e + 2 * i - h - k) % 7;
    var m = Math.floor((a + 11 * h + 22 * l) / 451);
    var mois = Math.floor((h + l - 7 * m + 114) / 31);
    var jour = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(annee, mois - 1, jour);
  }

  /* [mois (0-11), jour] des fêtes fixes, puis écarts en jours depuis Pâques.
     FR = Alsace-Moselle : les onze jours fériés nationaux, plus le Vendredi
     saint et le 26 décembre. DE = Bade-Wurtemberg (Kehl) : Épiphanie,
     Fête-Dieu et 3 octobre en plus ; ni 8 mai, ni 14 juillet, ni 15 août,
     ni 11 novembre. */
  var FERIES = {
    FR: { fixes: [[0, 1], [4, 1], [4, 8], [6, 14], [7, 15], [10, 1], [10, 11], [11, 25], [11, 26]],
          mobiles: [-2, 1, 39, 50] },
    DE: { fixes: [[0, 1], [0, 6], [4, 1], [9, 3], [10, 1], [11, 25], [11, 26]],
          mobiles: [-2, 1, 39, 50, 60] }
  };
  var cacheFeries = {};

  function feries(annee, pays) {
    var cle = pays + annee;
    if (cacheFeries[cle]) return cacheFeries[cle];
    var regles = FERIES[pays] || FERIES.FR;
    var p = paques(annee);
    var liste = {};
    regles.fixes.forEach(function (md) { liste[md[0] + "-" + md[1]] = true; });
    regles.mobiles.forEach(function (n) {
      var d = new Date(p.getTime());
      d.setDate(d.getDate() + n);
      liste[d.getMonth() + "-" + d.getDate()] = true;
    });
    cacheFeries[cle] = liste;
    return liste;
  }

  function estFerie(date, pays) {
    return !!feries(date.getFullYear(), pays === "DE" ? "DE" : "FR")[date.getMonth() + "-" + date.getDate()];
  }

  // ---------- découpage en règles ----------

  // Expressions compilées une seule fois. Aucun « lookbehind » : les Safari
  // d'avant la version 16.4 refusent de les compiler, ce qui faisait échouer
  // toute fiche portant des horaires.
  var MOTIF_MOIS = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
  var MOTIF_JOURS = "(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)";
  var RE_MOIS = new RegExp(
    "^((?:" + MOTIF_MOIS + "(?:-" + MOTIF_MOIS + ")?)(?:,\\s*" +
    MOTIF_MOIS + "(?:-" + MOTIF_MOIS + ")?)*)\\s*:?\\s+(.*)$"
  );
  var RE_REGLE = new RegExp(
    "^((?:" + MOTIF_JOURS + "(?:-" + MOTIF_JOURS + ")?)(?:,\\s*" +
    MOTIF_JOURS + "(?:-" + MOTIF_JOURS + ")?)*)?\\s*(.*)$"
  );
  /* Une virgule qui suit un horaire et précède un nouveau mois ou un nouveau
     jour ouvre une règle « supplémentaire » : « Su-Th 17:00-03:00, Fr,Sa
     17:00-05:00 ». À ne pas confondre avec la virgule interne à « Fr,Sa »
     ou à « 10:00-12:00,14:00-18:00 », jamais suivie d'un mois ou d'un jour. */
  var RE_SUPPLEMENTAIRE = new RegExp(
    "(\\d{1,2}:\\d{2})\\s*,\\s*(?=" + MOTIF_MOIS + "(?:-" + MOTIF_MOIS + ")?[\\s:]|" +
    MOTIF_JOURS + "(?:[-,]|\\s))", "g"
  );
  var MARQUE = "\u0001";

  function minutesDepuis(texte) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(texte.trim());
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  /* Découpe un `opening_hours` en règles {specMois, specJours, specHeures,
     supplementaire}, sans les appliquer à une date — partagé par
     `intervalles()` et `resume()`. `null` dès que la syntaxe dépasse le
     sous-ensemble reconnu. */
  function analyserRegles(horaires, refDate) {
    if (!horaires) return null;
    var texte = horaires.trim();
    if (texte.indexOf('"') !== -1) return null;         // commentaire libre
    if (/^24\/7$/.test(texte)) {
      return [{ specMois: "", specJours: "", specHeures: "24/7", supplementaire: false }];
    }
    var anneeCourante = (refDate || new Date()).getFullYear();
    texte = texte.replace(RE_SUPPLEMENTAIRE, "$1" + MARQUE);

    var sortie = [];
    var groupes = texte.split(";");
    for (var g = 0; g < groupes.length; g++) {
      var morceaux = groupes[g].split(MARQUE);
      for (var r = 0; r < morceaux.length; r++) {
        var regle = morceaux[r].trim();
        if (!regle) continue;

        // Exception à date absolue (« 2024 Jul 19 off ») : fréquente sur les
        // fiches OSM jamais nettoyées. Si toutes les années citées sont
        // passées, elle ne peut plus s'appliquer et on l'ignore ; sinon on
        // renonce plutôt que de deviner.
        if (/^\d{4}\b/.test(regle)) {
          var annees = (regle.match(/\d{4}/g) || []).map(Number);
          if (annees.length && annees.every(function (a) { return a < anneeCourante; })) continue;
          return null;
        }

        var specMois = "";
        var reste = regle;
        var mM = RE_MOIS.exec(regle);
        if (mM) { specMois = mM[1].trim(); reste = mM[2].trim(); }

        // semaines, n-ième jour, dates absolues… : hors du sous-ensemble
        if (/[:\[]/.test(reste.replace(/\d{1,2}:\d{2}/g, ""))) return null;

        var m = RE_REGLE.exec(reste);
        if (!m) return null;
        var specJours = (m[1] || "").trim();
        // vacances scolaires : jamais interprétées — tout le champ est écarté
        if (specJours.split(",").some(function (b) { return b.trim() === "SH"; })) return null;
        // Les heures sont validées ICI, quelle que soit la date : « Dec 25
        // off » ou « Jul 15-Aug 15 off » (jour du mois après le mois) se lit
        // sinon comme une règle du mois entier, qu'on ne rejetait que ce
        // mois-là — état faux affirmé le reste de l'année.
        var specHeures = (m[2] || "").trim();
        if (!/^(off|closed)$/i.test(specHeures) && plagesDe(specHeures) === null) return null;
        sortie.push({
          specMois: specMois, specJours: specJours,
          specHeures: specHeures, supplementaire: r > 0
        });
      }
    }
    return sortie;
  }

  function dansPlage(valeur, debut, fin) {
    return fin >= debut ? (valeur >= debut && valeur <= fin) : (valeur >= debut || valeur <= fin);
  }

  function moisConcerne(specMois, mois) {
    if (!specMois) return true;
    var blocs = specMois.split(",");
    for (var b = 0; b < blocs.length; b++) {
      var bornes = blocs[b].trim().split("-");
      var debut = MOIS_OSM[bornes[0]];
      if (debut === undefined) return false;
      var fin = bornes.length === 1 ? debut : MOIS_OSM[bornes[1]];
      if (fin === undefined) return false;
      if (dansPlage(mois, debut, fin)) return true;
    }
    return false;
  }

  /* true / false, ou null si un jour n'est pas reconnu. `seulementFerie` :
     la règle ne vise que les jours fériés. */
  function jourConcerne(specJours, jour, ferie) {
    if (!specJours) return true;
    var concerne = false;
    var blocs = specJours.split(",");
    for (var b = 0; b < blocs.length; b++) {
      var bloc = blocs[b].trim();
      if (bloc === "PH") { if (ferie) concerne = true; continue; }
      var bornes = bloc.split("-");
      var debut = JOURS_OSM[bornes[0]];
      if (debut === undefined) return null;
      var fin = bornes.length === 1 ? debut : JOURS_OSM[bornes[1]];
      if (fin === undefined) return null;
      if (dansPlage(jour, debut, fin)) concerne = true;
    }
    return concerne;
  }

  function plagesDe(specHeures) {
    var plages = specHeures.split(",");
    var sortie = [];
    for (var p = 0; p < plages.length; p++) {
      var bornes = plages[p].trim().split("-");
      if (bornes.length !== 2) return null;
      var d = minutesDepuis(bornes[0]), f = minutesDepuis(bornes[1]);
      if (d === null || f === null) return null;
      if (f <= d) f += 1440;          // plage passant minuit
      sortie.push([d, f]);
    }
    return sortie;
  }

  function seRecouvrent(a, b) {
    for (var i = 0; i < a.length; i++) {
      for (var j = 0; j < b.length; j++) {
        if (a[i][0] < b[j][1] && b[j][0] < a[i][1]) return true;
      }
    }
    return false;
  }

  /* Intervalles d'ouverture [début, fin] en minutes pour une date, ou null
     si l'on ne sait pas conclure.

     Règle de la syntaxe OSM : une règle séparée par « ; » REMPLACE les
     précédentes pour les jours qu'elle vise (« Mo-Sa 09:30-00:00; We
     13:30-00:00 » : le mercredi, seulement 13h30-minuit) ; une règle
     « supplémentaire » (virgule) s'ajoute. La première version additionnait
     tout, et annonçait donc ouvert un lieu encore fermé.

     Mais beaucoup de fiches réelles emploient « ; » pour ajouter (« Mo-Sa
     12:00-14:30; Tu-Th 19:00-22:00 » : midi ET soir, à l'évidence). On
     tranche ainsi : si la nouvelle règle recouvre en partie les horaires
     déjà posés pour ce jour, elle les corrige — on remplace, lecture de la
     norme et intention concordent. Si elle porte sur un tout autre moment de
     la journée, la norme dit « remplace » et le bon sens dit « ajoute » : on
     ne conclut pas (null). Une règle plus précise — jours fériés, ou mois
     quand la précédente n'en avait pas — remplace toujours. */
  function intervalles(horaires, date, pays) {
    var regles = analyserRegles(horaires, date);
    if (regles === null) return null;
    if (regles.length === 1 && regles[0].specHeures === "24/7") return [[0, 1440]];

    var jour = (date.getDay() + 6) % 7;
    var ferie = estFerie(date, pays);
    var resultat = [];
    var pose = null;     // dernière règle normale ayant posé des horaires ce jour

    for (var r = 0; r < regles.length; r++) {
      var regle = regles[r];
      if (!moisConcerne(regle.specMois, date.getMonth())) continue;
      var concerne = jourConcerne(regle.specJours, jour, ferie);
      if (concerne === null) return null;
      if (!concerne) continue;

      if (/^(off|closed)$/i.test(regle.specHeures)) {
        resultat = [];                // une fermeture explicite annule le reste
        pose = null;
        continue;
      }
      if (!regle.specHeures) return null;
      var plages = plagesDe(regle.specHeures);
      if (plages === null) return null;

      if (regle.supplementaire) {
        resultat = resultat.concat(plages);
      } else if (!pose) {
        resultat = plages;
        pose = regle;
      } else {
        var plusPrecise = regle.specJours === "PH" || (regle.specMois && !pose.specMois);
        if (!plusPrecise && !seRecouvrent(resultat, plages)) return null;   // ambigu
        resultat = plages;
        pose = regle;
      }
    }
    resultat.sort(function (a, b) { return a[0] - b[0]; });
    return resultat;
  }

  // ---------- résumé lisible ----------

  function segmentJours(bloc) {
    if (bloc === "PH") return "les jours fériés";
    var bornes = bloc.split("-");
    if (bornes.length === 1) return "le " + JOURS_FR[JOURS_OSM[bornes[0]]];
    return "du " + JOURS_FR[JOURS_OSM[bornes[0]]] + " au " + JOURS_FR[JOURS_OSM[bornes[1]]];
  }

  function texteJours(specJours) {
    if (!specJours) return "tous les jours";
    return specJours.split(",").map(function (b) { return segmentJours(b.trim()); }).join(", ");
  }

  function segmentMois(bloc) {
    var bornes = bloc.split("-");
    if (bornes.length === 1) return MOIS_FR[MOIS_OSM[bornes[0]]];
    return "de " + MOIS_FR[MOIS_OSM[bornes[0]]] + " à " + MOIS_FR[MOIS_OSM[bornes[1]]];
  }

  function texteQuand(specMois, specJours) {
    var jours = texteJours(specJours);
    if (!specMois) return jours;
    return specMois.split(",").map(function (b) { return segmentMois(b.trim()); }).join(", ") + ", " + jours;
  }

  /* OSM autorise une heure de fin au-delà de 24:00 pour dire « le lendemain
     matin » (« 17:00-25:00 » = jusqu'à 1 h) : ramenée à 0-23 pour l'affichage. */
  function texteHeure(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
    if (!m) return null;
    return (parseInt(m[1], 10) % 24) + "h" + (m[2] === "00" ? "" : m[2]);
  }

  /* Une ligne par règle — « Du mardi au samedi : de 12h à 14h et de 18h à
     21h » — ou null si `analyserRegles` renonce. Le résumé restitue chaque
     règle telle qu'elle est écrite : il ne dit pas comment elles se
     combinent, et reste donc juste même quand `intervalles()` ne conclut pas. */
  function resume(horaires) {
    var regles = analyserRegles(horaires);
    if (regles === null) return null;
    if (regles.length === 1 && regles[0].specHeures === "24/7") {
      return ["Ouvert 24 h/24, 7 jours sur 7"];
    }
    var lignes = [];
    for (var r = 0; r < regles.length; r++) {
      var quand = texteQuand(regles[r].specMois, regles[r].specJours);
      var specHeures = regles[r].specHeures;
      if (/^(off|closed)$/i.test(specHeures)) {
        lignes.push("Fermé " + quand);
        continue;
      }
      if (!specHeures) return null;
      var plages = specHeures.split(",");
      var textes = [];
      for (var p = 0; p < plages.length; p++) {
        var bornes = plages[p].trim().split("-");
        if (bornes.length !== 2) return null;
        var d = texteHeure(bornes[0]), f = texteHeure(bornes[1]);
        if (d === null || f === null) return null;
        textes.push("de " + d + " à " + f);
      }
      lignes.push(quand.charAt(0).toUpperCase() + quand.slice(1) + " : " + textes.join(" et "));
    }
    return lignes;
  }

  // ---------- état à un instant ----------

  function heure(minutes) {
    var m = ((minutes % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60), mn = m % 60;
    return (h < 10 ? "0" : "") + h + ":" + (mn < 10 ? "0" : "") + mn;
  }

  function texteOuvert(plage) {
    // « ouvert 24 h/24 » seulement si la plage couvre vraiment la journée,
    // pas pour toute plage qui franchit minuit
    return plage[1] - plage[0] >= 1440 ? "ouvert 24 h/24" : "ferme à " + heure(plage[1]);
  }

  /* {etat, texte} : « ouvert », « ferme » ou « inconnu ». `pays` : « DE »
     pour un lieu situé en Allemagne (jours fériés du Bade-Wurtemberg). */
  function etatOuverture(horaires, maintenant, pays) {
    var plages = intervalles(horaires, maintenant, pays);
    if (plages === null) return { etat: "inconnu", texte: "" };
    var minute = maintenant.getHours() * 60 + maintenant.getMinutes();

    // Une plage de la veille peut déborder sur aujourd'hui (« 17:00-25:00 »
    // un lundi vaut jusqu'à 1 h le mardi) : sans ce contrôle, un bar ouvert
    // jusqu'à 1 h semblait fermé entre minuit et sa vraie fermeture.
    var hier = new Date(maintenant.getTime());
    hier.setDate(hier.getDate() - 1);   // et non « - 24 h » : changement d'heure
    var plagesHier = intervalles(horaires, hier, pays);
    if (plagesHier) {
      for (var h = 0; h < plagesHier.length; h++) {
        if (plagesHier[h][1] > 1440 && minute < plagesHier[h][1] - 1440) {
          return { etat: "ouvert", texte: texteOuvert(plagesHier[h]) };
        }
      }
    }

    for (var i = 0; i < plages.length; i++) {
      if (minute >= plages[i][0] && minute < plages[i][1]) {
        return { etat: "ouvert", texte: texteOuvert(plages[i]) };
      }
    }
    for (var j = 0; j < plages.length; j++) {
      if (plages[j][0] > minute) {
        return { etat: "ferme", texte: "ouvre à " + heure(plages[j][0]) };
      }
    }
    // rien aujourd'hui : prochain jour ouvert dans la semaine
    for (var d = 1; d <= 7; d++) {
      var suivant = new Date(maintenant.getTime());
      suivant.setDate(suivant.getDate() + d);
      var p = intervalles(horaires, suivant, pays);
      // jour qu'on ne sait pas lire : le lieu y ouvre peut-être. On dit
      // « fermé » (c'est sûr pour maintenant) sans annoncer de réouverture,
      // plutôt que de sauter ce jour et d'en annoncer une trop tardive.
      if (p === null) break;
      if (p.length) {
        return {
          etat: "ferme",
          texte: "ouvre " + JOURS_FR[(suivant.getDay() + 6) % 7] + " à " + heure(p[0][0])
        };
      }
    }
    return { etat: "ferme", texte: "" };
  }

  var LIBELLES_ETAT = { ouvert: "Ouvert", ferme: "Fermé", inconnu: "Horaires à vérifier" };

  return {
    etatOuverture: etatOuverture,
    intervalles: intervalles,
    resume: resume,
    estFerie: estFerie,
    libelleEtat: function (etat) { return LIBELLES_ETAT[etat] || LIBELLES_ETAT.inconnu; }
  };
})();
