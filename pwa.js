"use strict";
/* Enregistrement du service worker, annonce des nouvelles versions, et
 * téléchargement à la demande du fond de carte (data/tiles.pmtiles, ~30 Mo)
 * dans son propre cache. Le reste de l'app (code, styles, polices utiles,
 * données réseau/musées) est pré-caché par sw.js dès l'installation. */
var Pwa = (function () {
  var URL_TUILES = "data/tiles.pmtiles";
  var TILES_CACHE = "strasbourg-tuiles-v1";
  var CLE_MARQUEUR = "data/tiles-version.json";

  function support() {
    return "serviceWorker" in navigator && "caches" in window;
  }

  // ---------- service worker et nouvelles versions ----------

  /* Une nouvelle version s'installe en arrière-plan puis ATTEND : elle ne
     prend la main que lorsque l'utilisateur le demande. Basculer d'office
     servirait de nouvelles données à un code déjà chargé. */
  function annoncerNouvelleVersion(nouveau) {
    var avis = document.getElementById("avis");
    if (!avis) return;
    avis.textContent = "";
    var texte = document.createElement("span");
    texte.textContent = "Nouvelle version disponible.";
    avis.appendChild(texte);
    var bouton = document.createElement("button");
    bouton.type = "button";
    bouton.textContent = "Recharger";
    bouton.addEventListener("click", function () {
      bouton.disabled = true;
      // la page se recharge quand le nouveau service worker a pris la main
      navigator.serviceWorker.addEventListener("controllerchange", function () {
        location.reload();
      }, { once: true });
      nouveau.postMessage({ type: "activer" });
    });
    avis.appendChild(bouton);
    avis.hidden = false;
  }

  function enregistrerServiceWorker() {
    if (!support()) return;
    // ce script est lancé par demarrage.js, parfois après l'événement « load »
    var quandCharge = function (f) {
      if (document.readyState === "complete") f();
      else window.addEventListener("load", f);
    };
    quandCharge(function () {
      navigator.serviceWorker.register("sw.js").then(function (reg) {
        // `controller` absent = toute première installation : rien à annoncer
        if (reg.waiting && navigator.serviceWorker.controller) {
          annoncerNouvelleVersion(reg.waiting);
        }
        reg.addEventListener("updatefound", function () {
          var nouveau = reg.installing;
          if (!nouveau) return;
          nouveau.addEventListener("statechange", function () {
            if (nouveau.state === "installed" && navigator.serviceWorker.controller) {
              annoncerNouvelleVersion(nouveau);
            }
          });
        });
      }).catch(function () {});
    });
  }

  /* Vrai si la page n'est contrôlée par aucun service worker, ou par celui de
     cette version. Juste après une publication, l'ANCIEN service worker
     contrôle encore la page : il ne connaît pas le paramètre `telechargement`
     et répondrait au téléchargement de la carte avec sa propre copie. Il ne
     répond pas non plus à cette question — d'où le délai. */
  function serviceWorkerAJour() {
    var controleur = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!controleur) return Promise.resolve(true);
    return new Promise(function (resolve) {
      var canal = new MessageChannel();
      var minuteur = setTimeout(function () { resolve(false); }, 1500);
      canal.port1.onmessage = function () { clearTimeout(minuteur); resolve(true); };
      controleur.postMessage({ type: "version" }, [canal.port2]);
    });
  }

  function avertirServiceWorker() {
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: "tuiles-modifiees" });
    }
  }

  // ---------- carte hors ligne ----------

  function tailleLisible(octets) {
    if (octets > 1000 * 1000) return (octets / (1000 * 1000)).toFixed(1).replace(".", ",") + " Mo";
    return Math.round(octets / 1000) + " Ko";
  }

  function carteInstallee() {
    if (!support()) return Promise.resolve(false);
    return caches.open(TILES_CACHE).then(function (c) {
      return c.match(URL_TUILES).then(function (r) { return !!r; });
    });
  }

  function marqueurLocal() {
    return caches.open(TILES_CACHE).then(function (c) {
      return c.match(CLE_MARQUEUR).then(function (r) { return r ? r.json() : null; });
    });
  }

  function versionDistante() {
    return fetch("data/version.json", { cache: "no-cache" })
      .then(function (r) { return r.json(); })
      .then(function (v) { return v.tuiles || null; })
      .catch(function () { return null; });
  }

  /* Demande au navigateur de ne pas vider nos caches quand la place manque.
     Sans effet sur l'effacement de Safari après 7 jours sans visite, qui ne
     s'évite qu'en ajoutant l'appli à l'écran d'accueil. */
  function demanderPersistance() {
    if (navigator.storage && navigator.storage.persist) {
      return navigator.storage.persist().catch(function () { return false; });
    }
    return Promise.resolve(false);
  }

  function etatStockage() {
    if (!navigator.storage || !navigator.storage.estimate) return Promise.resolve(null);
    return Promise.all([
      navigator.storage.estimate(),
      navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(false)
    ]).then(function (r) {
      return { utilise: r[0].usage || 0, quota: r[0].quota || 0, persistant: r[1] };
    }).catch(function () { return null; });
  }

  /* Le paramètre `telechargement` fait passer la requête à travers le
     service worker jusqu'au serveur : sans lui, une mise à jour recevait la
     copie déjà en cache. Le corps est écrit dans le cache au fil de l'eau
     (TransformStream) au lieu d'être accumulé en mémoire — 31 Mo en double
     sur un téléphone, c'était beaucoup. L'ancienne carte reste en place tant
     que la nouvelle n'est pas entièrement écrite. */
  function installerCarte(onProgress) {
    return fetch(URL_TUILES + "?telechargement=" + Date.now(), { cache: "no-store" })
      .then(function (reponse) {
        if (!reponse.ok || !reponse.body) throw new Error("le serveur a répondu " + reponse.status);
        var total = parseInt(reponse.headers.get("Content-Length") || "0", 10);
        var recu = 0;
        var enTetes = { "Content-Type": "application/octet-stream", "Accept-Ranges": "bytes" };
        if (total) enTetes["Content-Length"] = String(total);
        var corps;

        if (typeof TransformStream === "function") {
          corps = Promise.resolve(reponse.body.pipeThrough(new TransformStream({
            transform: function (morceau, controleur) {
              recu += morceau.length;
              if (onProgress) onProgress(recu, total);
              controleur.enqueue(morceau);
            }
          })));
        } else {
          // navigateurs sans TransformStream : lecture complète, puis écriture
          var lecteur = reponse.body.getReader();
          var morceaux = [];
          var lire = function () {
            return lecteur.read().then(function (etat) {
              if (etat.done) return new Blob(morceaux);
              morceaux.push(etat.value);
              recu += etat.value.length;
              if (onProgress) onProgress(recu, total);
              return lire();
            });
          };
          corps = lire();
        }

        return Promise.all([corps, caches.open(TILES_CACHE), demanderPersistance()])
          .then(function (r) {
            var c = r[1];
            return c.put(URL_TUILES, new Response(r[0], { headers: enTetes })).then(function () {
              return versionDistante().then(function (v) {
                if (v) return c.put(CLE_MARQUEUR, new Response(JSON.stringify(v)));
              });
            });
          });
      })
      .then(avertirServiceWorker);
  }

  function supprimerCarte() {
    return caches.open(TILES_CACHE).then(function (c) {
      return Promise.all([c.delete(URL_TUILES), c.delete(CLE_MARQUEUR)]);
    }).then(avertirServiceWorker);
  }

  function ouvrirPanneau() {
    var corps = Transports.ouvrirFiche("Carte hors ligne", "");

    var etat = document.createElement("p");
    etat.className = "note";
    etat.textContent = "Vérification…";
    corps.appendChild(etat);

    var barre = document.createElement("div");
    barre.className = "progression";
    barre.hidden = true;
    var remplissage = document.createElement("div");
    barre.appendChild(remplissage);
    corps.appendChild(barre);

    var actions = document.createElement("div");
    actions.className = "actions";
    corps.appendChild(actions);

    var stockage = document.createElement("p");
    stockage.className = "note";
    corps.appendChild(stockage);

    function bouton(texte, onClick) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = texte;
      b.addEventListener("click", onClick);
      actions.appendChild(b);
      return b;
    }

    function rafraichirStockage() {
      etatStockage().then(function (s) {
        if (!s) { stockage.textContent = ""; return; }
        var texte = "Place utilisée sur cet appareil : " + tailleLisible(s.utilise) + ". " +
          (s.persistant
            ? "Le navigateur s'est engagé à ne pas l'effacer de lui-même."
            : "Le navigateur peut l'effacer si la place vient à manquer.");
        if (/iPad|iPhone|iPod/.test(navigator.userAgent) && !navigator.standalone) {
          texte += " Sur iPhone, ajoutez l'appli à l'écran d'accueil (Partager → " +
            "« Sur l'écran d'accueil ») : sinon Safari efface ces données après " +
            "sept jours sans visite.";
        }
        stockage.textContent = texte;
      });
    }

    /* `misAJour` : la carte vient d'être remplacée. La page en cours a encore
       en mémoire l'index de l'ancienne (pmtiles.js) : il faut recharger. */
    function rafraichir(misAJour) {
      actions.textContent = "";
      barre.hidden = true;
      if (!support()) {
        etat.textContent = "Ce navigateur ne permet pas le mode hors ligne.";
        return;
      }
      Promise.all([carteInstallee(), marqueurLocal(), versionDistante(), serviceWorkerAJour()]).then(function (r) {
        var installee = r[0], local = r[1], distant = r[2], aJour = r[3];
        if (!installee) {
          etat.textContent = "Le fond de carte (environ 30 Mo) n'est pas encore installé : " +
            "sans lui, la carte a besoin du réseau pour s'afficher. Les horaires, la " +
            "recherche et les itinéraires fonctionnent déjà hors ligne.";
          bouton("Installer la carte hors ligne", function () { lancerInstallation(false); });
        } else {
          var perime = local && distant && local.donnees_osm !== distant.donnees_osm;
          if (misAJour === true) {
            etat.textContent = "Carte installée : disponible hors ligne (données du " +
              local.donnees_osm + "). Rechargez l'appli pour l'afficher.";
            bouton("Recharger l'appli", function () { location.reload(); });
          } else if (perime && !aJour) {
            etat.textContent = "Carte installée (données du " + local.donnees_osm + "). Une " +
              "version plus récente existe, mais l'appli doit d'abord être rechargée : " +
              "touchez « Recharger » dans le bandeau « Nouvelle version disponible ».";
          } else {
            etat.textContent = perime
              ? "Carte installée (données du " + local.donnees_osm + "), mais une version plus " +
                "récente existe (" + distant.donnees_osm + ")."
              : "Carte installée : disponible hors ligne" +
                (local && local.donnees_osm ? " (données du " + local.donnees_osm + ")." : ".");
            if (perime) bouton("Mettre à jour la carte", function () { lancerInstallation(true); });
          }
          bouton("Supprimer la carte hors ligne", function () {
            supprimerCarte().then(function () { rafraichir(); });
          });
        }
        rafraichirStockage();
      }).catch(function (e) {
        etat.textContent = "Le stockage hors ligne n'est pas accessible sur ce navigateur (" +
          (e && e.message ? e.message : "accès refusé") + ").";
      });
    }

    function lancerInstallation(remplacement) {
      actions.textContent = "";
      barre.hidden = false;
      remplissage.style.width = "0%";
      etat.textContent = "Téléchargement…";
      installerCarte(function (recu, total) {
        if (total) {
          remplissage.style.width = Math.round((recu / total) * 100) + "%";
          etat.textContent = "Téléchargement… " + tailleLisible(recu) + " / " + tailleLisible(total);
        } else {
          etat.textContent = "Téléchargement… " + tailleLisible(recu);
        }
      }).then(function () { rafraichir(remplacement); }).catch(function (e) {
        var manquePlace = e && e.name === "QuotaExceededError";
        etat.textContent = manquePlace
          ? "Échec : il n'y a plus assez de place sur l'appareil pour la carte."
          : "Échec du téléchargement" + (navigator.onLine === false ? " : pas de connexion." : " : " + e.message + ".");
        barre.hidden = true;
        bouton("Réessayer", function () { lancerInstallation(remplacement); });
      });
    }

    rafraichir();
  }

  function initialiser() {
    // le panneau « Carte hors ligne » s'ouvre depuis le panneau « Plus »
    enregistrerServiceWorker();
  }

  return {
    initialiser: initialiser,
    ouvrirPanneau: ouvrirPanneau,
    carteInstallee: carteInstallee,
    etatStockage: etatStockage,
    tailleLisible: tailleLisible
  };
})();

Pwa.initialiser();
