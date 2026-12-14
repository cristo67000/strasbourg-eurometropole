/* Petits outils partagés par tous les modules (chargé en premier).
   Chacun existait en deux ou trois exemplaires avant d'être réuni ici. */
"use strict";

var Outils = (function () {
  // ---------- éléments ----------

  /* el("p", "note", "texte") : un élément, sa classe, son texte. Tout texte
     venu d'une donnée (OSM, GTFS, POI importé) passe par textContent — jamais
     par innerHTML : c'est la règle du projet contre l'injection. */
  function el(balise, classe, texte) {
    var e = document.createElement(balise);
    if (classe) e.className = classe;
    if (texte !== undefined && texte !== null) e.textContent = texte;
    return e;
  }

  function bouton(texte, classe, action) {
    var b = el("button", classe, texte);
    b.type = "button";
    if (action) b.addEventListener("click", action);
    return b;
  }

  /* Lien externe, uniquement vers une adresse http(s) : une valeur OSM mal
     formée (« www.exemple.fr » sans protocole) donnerait un lien relatif,
     donc cassé, vers le site de l'appli. Renvoie null dans ce cas. */
  function lienExterne(url, texte) {
    if (typeof url !== "string" || !/^https?:\/\/[^\s]+$/i.test(url)) return null;
    var a = el("a", null, texte);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }

  // ---------- couleurs ----------

  function luminance(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return null;
    var n = parseInt(m[1], 16);
    var canaux = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (c) {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * canaux[0] + 0.7152 * canaux[1] + 0.0722 * canaux[2];
  }

  function contraste(a, b) {
    var la = luminance(a), lb = luminance(b);
    if (la === null || lb === null) return null;
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  /* Couleur de texte lisible sur `fond`. On garde la couleur prévue (celle du
     GTFS pour une ligne) si elle atteint le contraste AA de 4,5 ; sinon on
     prend le noir ou le blanc, le plus contrasté des deux. Plusieurs lignes
     CTS sont livrées en blanc sur vert ou orange clair, à 2,7 de contraste. */
  function texteLisible(fond, prevue) {
    var c = prevue ? contraste(fond, prevue) : null;
    if (c !== null && c >= 4.5) return prevue;
    var blanc = contraste(fond, "#ffffff"), noir = contraste(fond, "#000000");
    if (blanc === null) return prevue || "#ffffff";
    return blanc >= noir ? "#ffffff" : "#000000";
  }

  // ---------- pictogrammes de carte ----------

  /* Contexte de dessin pour fabriquer une image de carte (addImage), qu'on
     relit aussitôt par getImageData.

     `willReadFrequently` est indispensable : sans lui, le navigateur dessine
     le canvas avec la carte graphique, et chaque relecture des pixels attend
     que celle-ci ait fini tout ce qu'elle a en cours — or elle est justement
     en train de dessiner la carte. Mesuré au chargement : 500 ms de fil
     principal bloqué pour cinq pictogrammes de 64 px (40 % du total), contre
     2 ms par pictogramme avec un canvas tenu en mémoire ordinaire. */
  function contexteImage(largeur, hauteur) {
    var c = document.createElement("canvas");
    c.width = largeur; c.height = hauteur;
    return c.getContext("2d", { willReadFrequently: true });
  }

  /* Pastille colorée + emoji, dessinée au canvas : aucun fichier à charger ni
     à précacher. Sert aux arrêts (tram, bus) et aux commerces (pharmacie, bio). */
  function iconePastille(couleur, glyphe) {
    var t = 64;
    var ctx = contexteImage(t, t);
    ctx.beginPath();
    ctx.arc(t / 2, t / 2, t / 2 - 2, 0, Math.PI * 2);
    ctx.fillStyle = couleur;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.font = "34px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(glyphe, t / 2, t / 2 + 2);
    return ctx.getImageData(0, 0, t, t);
  }

  // ---------- horaires d'ouverture ----------

  /* État « Ouvert / Fermé / Horaires à vérifier » puis horaires de la
     semaine, pour une fiche de musée ou de commerce. Résumé en français quand
     la syntaxe est comprise, texte brut d'OpenStreetMap sinon : on ne
     reformule pas ce qu'on ne sait pas lire. Renvoie {etat, elements}. */
  function blocHoraires(horaires, pays, maintenant) {
    var etat = Horaires.etatOuverture(horaires, maintenant || new Date(), pays);
    var ligne = el("div", "ligne-etat");
    ligne.appendChild(el("span", "pastille " + etat.etat, Horaires.libelleEtat(etat.etat)));
    if (etat.texte) ligne.appendChild(el("span", "detail-etat", etat.texte));
    var elements = [ligne];
    if (horaires) {
      var lignes = Horaires.resume(horaires);
      if (lignes) {
        var ul = el("ul", "horaires-resume");
        lignes.forEach(function (texte) { ul.appendChild(el("li", null, texte)); });
        elements.push(ul);
      } else {
        elements.push(el("p", "horaires-bruts", horaires));
      }
    }
    return { etat: etat.etat, ligne: ligne, elements: elements };
  }

  // ---------- messages ----------

  /* Les erreurs de `fetch` arrivent en anglais (« Failed to fetch ») et ne
     disent rien à l'utilisateur. */
  function messageErreur(e) {
    var brut = e && e.message ? e.message : "";
    if (navigator.onLine === false || /fetch|network|load failed/i.test(brut)) {
      return "pas de connexion, et cette donnée n'est pas encore enregistrée sur l'appareil";
    }
    return brut || "erreur inconnue";
  }

  function messagePosition(err) {
    if (err && err.code === 1) return "l'accès à la position a été refusé pour ce site";
    if (err && err.code === 3) return "le téléphone n'a pas trouvé la position à temps";
    return "position introuvable pour l'instant";
  }

  /* 20261211 ou 2026-12-11 -> 11/12/2026 */
  function dateLisible(texte) {
    var m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(texte || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] : (texte || "");
  }

  // ---------- distances et durées ----------

  /* Distance en mètres entre deux points (formule de haversine) : exacte au
     mètre près à l'échelle d'une trace GPS, où les écarts s'additionnent. */
  function distanceM(lat1, lon1, lat2, lon2) {
    var rad = Math.PI / 180;
    var dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 6371008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /* 850 -> « 850 m », 3240 -> « 3,2 km », 12600 -> « 13 km » */
  function distanceTexte(metres) {
    if (!(metres >= 0)) return "";
    var arrondi = Math.round(metres);
    if (arrondi < 1000) return arrondi + " m";      // 999,6 m s'écrit « 1,0 km », pas « 1000 m »
    var km = arrondi / 1000;
    return (km < 10 ? km.toFixed(1).replace(".", ",") : String(Math.round(km))) + " km";
  }

  /* 40 -> « moins d'une minute », 700 -> « 12 min », 3900 -> « 1 h 05 » */
  function dureeTexte(secondes) {
    if (!(secondes >= 0)) return "";
    var minutes = Math.round(secondes / 60);
    if (minutes < 1) return "moins d'une minute";
    if (minutes < 60) return minutes + " min";
    var h = Math.floor(minutes / 60), mn = minutes % 60;
    return mn ? h + " h " + (mn < 10 ? "0" : "") + mn : h + " h";
  }

  // ---------- GPX ----------

  /* Texte sûr dans un fichier XML : les cinq caractères réservés sont
     remplacés, les caractères de contrôle interdits par XML 1.0 retirés (un
     nom de lieu personnel collé depuis ailleurs peut en contenir). */
  function echapperXml(texte) {
    return String(texte === undefined || texte === null ? "" : texte)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }

  /* Fichier GPX 1.1 à une seule trace (<trk>), le format que relisent le plus
     largement les applis de randonnée et de vélo et les compteurs GPS.
     points : [lon, lat, altitude en m ou null, horodatage en ms ou null] —
     seuls lon et lat sont obligatoires. options : { type, date } — `type`
     vaut « walking » ou « cycling », `date` celle du fichier (ms). */
  function gpx(nom, points, options) {
    options = options || {};
    var lignes = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="Strasbourg &amp; Eurométropole" xmlns="http://www.topografix.com/GPX/1/1">',
      "  <metadata>",
      "    <name>" + echapperXml(nom) + "</name>"
    ];
    if (isFinite(options.date)) lignes.push("    <time>" + new Date(options.date).toISOString() + "</time>");
    lignes.push("  </metadata>", "  <trk>", "    <name>" + echapperXml(nom) + "</name>");
    if (options.type) lignes.push("    <type>" + echapperXml(options.type) + "</type>");
    lignes.push("    <trkseg>");
    points.forEach(function (p) {
      if (!isFinite(p[0]) || !isFinite(p[1])) return;
      var dedans = "";
      if (p[2] !== null && p[2] !== undefined && isFinite(p[2])) dedans += "<ele>" + (Math.round(p[2] * 10) / 10) + "</ele>";
      if (p[3] !== null && p[3] !== undefined && isFinite(p[3])) dedans += "<time>" + new Date(p[3]).toISOString() + "</time>";
      lignes.push('      <trkpt lat="' + Number(p[1]).toFixed(6) + '" lon="' + Number(p[0]).toFixed(6) + '">' + dedans + "</trkpt>");
    });
    lignes.push("    </trkseg>", "  </trk>", "</gpx>", "");
    return lignes.join("\n");
  }

  var TYPE_GPX = "application/gpx+xml";

  /* « Gare Centrale → République » -> « gare-centrale-republique » */
  function nomFichier(texte) {
    var net = String(texte || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    return net || "trace";
  }

  /* Enregistre un fichier fabriqué dans la page. */
  function telecharger(nom, contenu, type) {
    var url = URL.createObjectURL(new Blob([contenu], { type: type }));
    var lien = el("a");
    lien.href = url;
    lien.download = nom;
    lien.hidden = true;
    document.body.appendChild(lien);
    lien.click();
    // révoquer tout de suite annule le téléchargement sur certains Safari
    setTimeout(function () { lien.remove(); URL.revokeObjectURL(url); }, 10000);
  }

  function fichier(nom, contenu, type) {
    try { return new File([contenu], nom, { type: type }); } catch (e) { return null; }
  }

  /* Le navigateur sait-il passer ce fichier à une autre appli (feuille de
     partage du téléphone) ? Vrai sur iPhone ; Chrome sur Android ne partage
     que quelques types de fichiers, et répond lui-même non pour le reste. */
  function partagePossible(nom, type) {
    if (typeof navigator === "undefined" || !navigator.share || !navigator.canShare) return false;
    var f = fichier(nom, "", type);
    try { return !!f && navigator.canShare({ files: [f] }); } catch (e) { return false; }
  }

  /* Ouvre la feuille de partage ; la promesse échoue avec « AbortError » si
     l'utilisateur la referme sans rien choisir. */
  function partager(nom, contenu, type) {
    var f = fichier(nom, contenu, type);
    if (!f) return Promise.reject(new Error("partage indisponible"));
    return navigator.share({ files: [f], title: nom });
  }

  /* Boutons d'export d'un fichier GPX : « Exporter en GPX » (téléchargement)
     et, là où le téléphone le permet, « Partager » — sur iPhone, c'est le
     chemin le plus sûr vers l'appli Fichiers ou une appli de randonnée, une
     appli installée sur l'écran d'accueil ne téléchargeant pas toujours.
     `fabriquer` renvoie { nom, contenu } au moment du clic. */
  function boutonsGpx(fabriquer, surErreur) {
    var boutons = [bouton("Exporter en GPX", null, function () {
      var f = fabriquer();
      telecharger(f.nom, f.contenu, TYPE_GPX);
    })];
    if (partagePossible("trace.gpx", TYPE_GPX)) {
      boutons.push(bouton("Partager", null, function () {
        var f = fabriquer();
        partager(f.nom, f.contenu, TYPE_GPX).catch(function (e) {
          if (e && e.name === "AbortError") return;      // feuille refermée
          if (surErreur) surErreur("Partage impossible sur cet appareil : utilisez « Exporter en GPX ».");
        });
      }));
    }
    return boutons;
  }

  // ---------- stockage sur l'appareil ----------

  /* Petit magasin IndexedDB à clé automatique (`id`), un par module qui en a
     besoin : itinéraires gardés, traces GPS. Rien n'en sort. La base n'est
     ouverte qu'au premier usage. */
  function magasin(base, nomMagasin) {
    var ouverte = null;

    function ouvrir() {
      if (ouverte) return ouverte;
      ouverte = new Promise(function (resolve, reject) {
        if (typeof indexedDB === "undefined") { reject(new Error("stockage indisponible")); return; }
        var requete = indexedDB.open(base, 1);
        requete.onupgradeneeded = function () {
          requete.result.createObjectStore(nomMagasin, { keyPath: "id", autoIncrement: true });
        };
        requete.onsuccess = function () { resolve(requete.result); };
        requete.onerror = function () { reject(requete.error || new Error("stockage indisponible")); };
      });
      // un échec (navigation privée, quota) ne doit pas être définitif
      ouverte.catch(function () { ouverte = null; });
      return ouverte;
    }

    function operation(mode, faire) {
      return ouvrir().then(function (db) {
        return new Promise(function (resolve, reject) {
          var requete = faire(db.transaction(nomMagasin, mode).objectStore(nomMagasin));
          requete.onsuccess = function () { resolve(requete.result); };
          requete.onerror = function () { reject(requete.error); };
        });
      });
    }

    return {
      tout: function () { return operation("readonly", function (m) { return m.getAll(); }); },
      ajouter: function (entree) { return operation("readwrite", function (m) { return m.add(entree); }); },
      remplacer: function (entree) { return operation("readwrite", function (m) { return m.put(entree); }); },
      supprimer: function (id) { return operation("readwrite", function (m) { return m.delete(id); }); }
    };
  }

  return {
    el: el,
    bouton: bouton,
    lienExterne: lienExterne,
    contraste: contraste,
    texteLisible: texteLisible,
    contexteImage: contexteImage,
    iconePastille: iconePastille,
    blocHoraires: blocHoraires,
    messageErreur: messageErreur,
    messagePosition: messagePosition,
    dateLisible: dateLisible,
    distanceM: distanceM,
    distanceTexte: distanceTexte,
    dureeTexte: dureeTexte,
    echapperXml: echapperXml,
    gpx: gpx,
    nomFichier: nomFichier,
    telecharger: telecharger,
    boutonsGpx: boutonsGpx,
    magasin: magasin
  };
})();
