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
    dateLisible: dateLisible
  };
})();
