/* Lance les scripts de l'appli une fois la page réellement affichée.

   Chargés directement, même avec `defer`, ils s'exécutent d'une traite dès
   qu'ils sont disponibles — tout de suite quand le service worker les sert
   depuis son cache — et l'écran reste blanc le temps d'analyser et de lancer
   MapLibre (1 Mo) : la barre de recherche n'apparaît qu'après. Ici le
   navigateur dessine d'abord la page ; les scripts sont insérés ensuite, dans
   l'ordre des balises <link rel="preload" as="script"> de index.html, qui les
   ont déjà fait télécharger. `async = false` garantit l'exécution dans l'ordre. */
"use strict";

(function () {
  var lance = false;

  function lancer() {
    if (lance) return;
    lance = true;
    var liens = document.querySelectorAll('link[rel="preload"][as="script"]');
    Array.prototype.forEach.call(liens, function (lien) {
      var s = document.createElement("script");
      s.src = lien.getAttribute("href");
      s.async = false;
      document.body.appendChild(s);
    });
  }

  // onglet ouvert en arrière-plan : rien ne sera dessiné, inutile d'attendre
  if (document.visibilityState === "hidden") { lancer(); return; }

  var types = window.PerformanceObserver && PerformanceObserver.supportedEntryTypes;
  if (types && types.indexOf("paint") !== -1) {
    // le navigateur signale le premier affichage une fois l'image à l'écran
    new PerformanceObserver(function (liste, observateur) {
      observateur.disconnect();
      lancer();
    }).observe({ type: "paint", buffered: true });
  } else {
    // à défaut : une image, puis la main rendue au navigateur pour la dessiner
    requestAnimationFrame(function () { setTimeout(lancer, 0); });
  }
  setTimeout(lancer, 1000);   // garde-fou : on démarre de toute façon
})();
