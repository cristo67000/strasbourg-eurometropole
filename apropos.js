/* Panneau « Plus » (réglages et rubriques secondaires), panneau « À propos et
   données » (sources, dates, licences), et tout ce qui dit à l'utilisateur
   jusqu'à quand les horaires enregistrés sont valables. */
"use strict";

var Apropos = (function () {
  /* Adresse de l'exploitant, à trouver facilement sur le site : c'est une
     exigence des conditions d'usage des serveurs FOSSGIS, que l'appli
     interroge pour les itinéraires à pied et à vélo (ARCHITECTURE.md § 3.7). */
  var CONTACT = "cristo67apps@gmail.com";

  // ---------- validité des horaires ----------

  function quandFin(v) {
    if (v.jours === 0) return "ce soir";
    if (v.jours === 1) return "demain";
    return "dans " + v.jours + " jours";
  }

  /* Phrase d'avertissement pour un état de validité (Reseau.etatValidite),
     ou null si tout va bien. `contexte` : « itineraire » quand on parle d'une
     date de voyage choisie, sinon d'aujourd'hui. */
  function texteValidite(v, contexte) {
    if (!v || v.etat === "ok") return null;
    var nom = "Les horaires " + v.agence + " enregistrés dans l'appli";
    var fin = Outils.dateLisible(v.fin);
    if (v.etat === "perime") {
      return nom + " s'arrêtent au " + fin + ". " + (contexte === "itineraire"
        ? (v.agence === "SNCF" ? "Les trains" : "Les trams et les bus") +
          " ne sont pas pris en compte à cette date. "
        : "Plus aucun passage ne peut être affiché. ") +
        "Ouvrez l'appli avec une connexion pour récupérer des horaires plus récents, " +
        "s'ils ont été publiés.";
    }
    if (v.etat === "avant") {
      return nom + " ne commencent que le " + Outils.dateLisible(v.debut) + ".";
    }
    if (contexte === "itineraire") return null;   // la date choisie est couverte
    return nom + " s'arrêtent " + quandFin(v) + " (le " + fin + "). Ouvrez l'appli " +
      "avec une connexion d'ici là pour récupérer la suite.";
  }

  function blocAlerte(v, contexte) {
    var texte = texteValidite(v, contexte);
    if (!texte) return null;
    return Outils.el("p", "alerte" + (v.etat === "bientot" ? "" : " grave"), texte);
  }

  /* Chip d'alerte dans la barre : visible seulement quand un réseau est
     périmé ou près de l'être. C'est le seul avertissement que l'utilisateur
     voit sans ouvrir de fiche. */
  function signalerValidite() {
    var chip = document.getElementById("chip-validite");
    var soucis = Reseau.validites(new Date()).filter(function (v) { return v.etat !== "ok"; });
    if (!soucis.length) { chip.hidden = true; return; }
    var perime = soucis.some(function (v) { return v.etat === "perime"; });
    var avant = soucis.some(function (v) { return v.etat === "avant"; });
    chip.textContent = perime ? "⚠ Horaires périmés"
      : avant ? "⚠ Horaires pas encore valables" : "⚠ Horaires bientôt périmés";
    chip.hidden = false;
  }

  // ---------- état de la connexion ----------

  function afficherConnexion() {
    var pastille = document.getElementById("etat-connexion");
    if (navigator.onLine !== false) { pastille.hidden = true; return; }
    pastille.textContent = "Hors ligne";
    pastille.hidden = false;
    Pwa.carteInstallee().then(function (installee) {
      if (!installee && navigator.onLine === false) {
        pastille.textContent = "Hors ligne — fond de carte non installé";
      }
    }).catch(function () {});
  }

  // ---------- panneau « Plus » ----------

  function ligneMenu(titre, detail, action) {
    var b = Outils.bouton(null, "carte-ligne menu", action);
    var textes = Outils.el("span", "menu-textes");
    textes.appendChild(Outils.el("strong", null, titre));
    if (detail) textes.appendChild(Outils.el("small", null, detail));
    b.appendChild(textes);
    return b;
  }

  function ouvrirPlus() {
    var corps = Transports.ouvrirFiche("Plus", "");
    corps.appendChild(ligneMenu("Tarifs CTS", "Tickets et abonnements", Transports.ouvrirTarifs));
    corps.appendChild(ligneMenu("Carte hors ligne", "Installer le fond de carte sur l'appareil",
      Pwa.ouvrirPanneau));
    corps.appendChild(ligneMenu("Trace GPS", "Enregistrer mon trajet, l'exporter en GPX",
      function () { Traces.ouvrirPanneau(); }));
    corps.appendChild(ligneMenu("Mode en ligne", "Passages en temps réel (facultatif)",
      TempsReel.ouvrirPanneau));
    corps.appendChild(ligneMenu(
      Carte.themeSombre() ? "Passer au thème clair" : "Passer au thème sombre",
      Carte.themeChoisi() ? "Thème choisi à la main" : "Le thème suit actuellement celui du système",
      function () { Carte.basculerTheme(); ouvrirPlus(); }));
    if (Carte.themeChoisi()) {
      corps.appendChild(ligneMenu("Suivre le thème du système", null,
        function () { Carte.themeAutomatique(); ouvrirPlus(); }));
    }
    corps.appendChild(ligneMenu("À propos et données", "Sources, dates, licences", ouvrirApropos));
  }

  // ---------- panneau « À propos et données » ----------

  function paragraphe(corps, texte) {
    var p = Outils.el("p", "apropos", texte);
    corps.appendChild(p);
    return p;
  }

  function lien(p, url, texte) {
    var a = Outils.lienExterne(url, texte);
    if (a) { p.appendChild(document.createTextNode(" ")); p.appendChild(a); }
  }

  function ouvrirApropos() {
    var corps = Transports.ouvrirFiche("À propos et données", "Chargement…");
    fetch("data/version.json").then(function (r) {
      if (!r.ok) throw new Error("version.json indisponible");
      return r.json();
    }).then(function (v) {
      corps = Transports.ouvrirFiche("À propos et données", "Version " + v.build);

      corps.appendChild(Outils.el("h3", null, "Horaires"));
      var maintenant = new Date();
      Reseau.validites(maintenant).forEach(function (val) {
        var alerte = blocAlerte(val);
        if (alerte) corps.appendChild(alerte);
        var reseau = val.agence === "SNCF" ? (v.reseau.sncf || {}) : (v.reseau.cts || {});
        var p = paragraphe(corps, (val.agence === "SNCF" ? "Trains SNCF" : "Trams et bus CTS") +
          " : horaires théoriques valables du " + Outils.dateLisible(val.debut) + " au " +
          Outils.dateLisible(val.fin) + (val.publie ? ", publiés le " + Outils.dateLisible(val.publie) : "") +
          ". " + (val.agence === "SNCF"
            ? "Source : SNCF, données ouvertes (ODbL)."
            : "Source : CTS, données ouvertes (Licence Ouverte 2.0)."));
        lien(p, val.agence === "SNCF" ? "https://transport.data.gouv.fr/datasets/horaires-sncf"
          : "https://www.cts-strasbourg.eu", val.agence === "SNCF" ? "transport.data.gouv.fr" : "cts-strasbourg.eu");
        if (reseau.remarque && val.agence === "SNCF") {
          paragraphe(corps, "La SNCF ne garantit ce jeu de données que pour les TGV et les " +
            "Intercités : les horaires des TER peuvent comporter des écarts.");
        }
      });
      paragraphe(corps, "Les horaires ne tiennent pas compte du trafic réel ni des " +
        "perturbations. Les tarifs CTS viennent du même fichier ; vérifiez-les avant d'acheter.");

      corps.appendChild(Outils.el("h3", null, "Carte et lieux"));
      var osm = paragraphe(corps, "Fond de carte, rues, tracés des lignes, musées et commerces : " +
        "© les contributeurs OpenStreetMap (licence ODbL).");
      lien(osm, "https://www.openstreetmap.org/copyright", "openstreetmap.org/copyright");
      // demandé par les conditions d'usage des serveurs FOSSGIS (§ 3.7), et utile en soi
      var erreurCarte = paragraphe(corps, "Une rue manquante, un chemin mal tracé ? La carte se corrige à la source :");
      lien(erreurCarte, "https://www.openstreetmap.org/fixthemap", "signaler une erreur sur OpenStreetMap");
      var dates = Outils.el("ul", "apropos");
      [["Fond de carte", v.tuiles && v.tuiles.donnees_osm],
       ["Rues", v.rues && v.rues.date],
       ["Tracés des lignes", v.reseau && v.reseau.traces && v.reseau.traces.date],
       ["Musées", v.musees && v.musees.releve],
       ["Commerces et services", v.commerces && v.commerces.releve]].forEach(function (paire) {
        if (paire[1]) dates.appendChild(Outils.el("li", null, paire[0] + " : données du " + Outils.dateLisible(paire[1])));
      });
      corps.appendChild(dates);
      paragraphe(corps, "Descriptions des musées : Ville et Eurométropole de Strasbourg " +
        "(data.strasbourg.eu). Photos : Wikimedia Commons, auteur et licence sous chaque photo.");

      corps.appendChild(Outils.el("h3", null, "Itinéraires à pied et à vélo"));
      var routage = paragraphe(corps, "Calculés en ligne, à la demande, par le serveur public " +
        "Valhalla de l'association FOSSGIS et, en secours, par BRouter — tous deux sur les données " +
        "OpenStreetMap (ODbL). Services bénévoles, sans garantie de disponibilité.");
      lien(routage, "https://valhalla.openstreetmap.de", "valhalla.openstreetmap.de");
      lien(routage, "https://brouter.de", "brouter.de");

      corps.appendChild(Outils.el("h3", null, "Logiciels et polices"));
      var logiciels = paragraphe(corps, "Tuiles Protomaps ; rendu MapLibre GL JS et PMTiles " +
        "(licence BSD) ; polices Noto (licence OFL).");
      lien(logiciels, "https://protomaps.com", "protomaps.com");
      lien(logiciels, "https://maplibre.org", "maplibre.org");

      corps.appendChild(Outils.el("h3", null, "Sur cet appareil"));
      paragraphe(corps, "Votre position, vos lieux personnels et vos traces GPS restent sur cet " +
        "appareil : ils ne sont envoyés nulle part.");
      paragraphe(corps, "Une seule exception, et seulement à votre demande : quand vous appuyez " +
        "sur « Calculer » pour un itinéraire à pied ou à vélo, le point de départ et le point " +
        "d'arrivée sont envoyés au serveur de calcul. Aucun compte, aucun identifiant.");
      var place = paragraphe(corps, "");
      Pwa.etatStockage().then(function (s) {
        if (s) place.textContent = "Place utilisée : " + Pwa.tailleLisible(s.utilise) + ".";
        else place.remove();
      });

      corps.appendChild(Outils.el("h3", null, "Contact"));
      var contact = paragraphe(corps, "Une question, une erreur dans l'appli ? Écrivez à");
      var courriel = Outils.el("a", null, CONTACT);
      courriel.href = "mailto:" + CONTACT;
      contact.appendChild(document.createTextNode(" "));
      contact.appendChild(courriel);
    }).catch(function (e) {
      Transports.ouvrirFiche("À propos et données", "").textContent =
        "Informations indisponibles : " + Outils.messageErreur(e) + ".";
    });
  }

  function initialiser() {
    document.getElementById("chip-plus").addEventListener("click", ouvrirPlus);
    document.getElementById("chip-validite").addEventListener("click", ouvrirApropos);
    // appli laissée ouverte puis reprise un autre jour : l'alerte doit suivre
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && Reseau.reseauPret()) signalerValidite();
    });
    window.addEventListener("online", afficherConnexion);
    window.addEventListener("offline", afficherConnexion);
    afficherConnexion();
  }

  return {
    initialiser: initialiser,
    ouvrirPlus: ouvrirPlus,
    ouvrirApropos: ouvrirApropos,
    texteValidite: texteValidite,
    blocAlerte: blocAlerte,
    signalerValidite: signalerValidite
  };
})();
