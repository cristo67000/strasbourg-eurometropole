#!/usr/bin/env python3
"""Liste les fichiers à pré-cacher par le service worker et numérote le build.

À relancer après tout ajout, suppression ou modification d'un fichier servi
par l'app (code, styles, données). Trois écritures, toujours ensemble :

- `data/precache.json` : la liste lue par `sw.js` à son installation ;
- `data/version.json`  : le champ `build` ;
- `sw.js`              : la constante `BUILD`.

Le numéro de build est une empreinte du CONTENU des fichiers listés. Rien n'a
changé : le numéro ne bouge pas, et relancer le script est sans effet. Un
fichier a changé : le numéro change, donc `sw.js` change, donc le navigateur
réinstalle le service worker — c'est le seul signal qu'il écoute. Avant ce
mécanisme, `sw.js` restait identique d'un build à l'autre et aucune mise à
jour ne partait.

`tiles.pmtiles` est volontairement exclu : trop gros pour un pré-cache
automatique, il est proposé en téléchargement à part (« Carte hors ligne »).
"""
import datetime as dt
import hashlib
import json
import pathlib
import re
import sys

import polices

RACINE = pathlib.Path(__file__).resolve().parent.parent

DOSSIERS = ["lib", "assets/sprites", "icons", "img/musees"]
FICHIERS_RACINE = [
    "index.html",
    "style.css",
    "manifest.webmanifest",
    "demarrage.js",
    "outils.js",
    "app.js",
    "reseau.js",
    "itineraires.js",
    "horaires.js",
    "musees.js",
    "commerces.js",
    "poi.js",
    "temps-reel.js",
    "transports.js",
    "apropos.js",
    "trajets.js",
    "traces.js",
    "pwa.js",
]
FICHIERS_DATA = [
    "data/rues.json",
    "data/reseau.json",
    "data/courses.json",
    "data/cts-traces.geojson",
    "data/cts-tarifs.json",
    "data/musees.json",
    "data/commerces.json",
    "data/version.json",
]
# Servis, mais inutiles hors ligne : l'image d'aperçu n'est lue que par les
# serveurs distants qui fabriquent la vignette d'un lien partagé.
EXCLUS = {"icons/apercu-1200x630.png"}


def lister():
    chemins = []
    for rel in FICHIERS_RACINE + FICHIERS_DATA:
        if (RACINE / rel).is_file():
            chemins.append(rel)
        else:
            print("! absent, ignoré :", rel)

    for dossier in DOSSIERS:
        base = RACINE / dossier
        if not base.is_dir():
            print("! dossier absent, ignoré :", dossier)
            continue
        for chemin in sorted(base.rglob("*")):
            rel = chemin.relative_to(RACINE).as_posix()
            if chemin.is_file() and rel not in EXCLUS:
                chemins.append(rel)

    chemins.extend(polices.fichiers_utiles())
    return chemins


def empreinte(chemins, version):
    """Empreinte du contenu. `version.json` y entre sans son champ `build`,
    qui dépend lui-même de l'empreinte."""
    h = hashlib.sha256()
    for rel in sorted(chemins):
        h.update(rel.encode("utf-8"))
        if rel == "data/version.json":
            sans_build = {k: v for k, v in version.items() if k != "build"}
            h.update(json.dumps(sans_build, sort_keys=True, ensure_ascii=False).encode("utf-8"))
        else:
            # fins de ligne normalisées : le dépôt est en LF, une copie de
            # travail Windows peut être en CRLF, le contenu servi est le même
            contenu = (RACINE / rel).read_bytes()
            if not rel.endswith((".pbf", ".png", ".webp", ".pmtiles")):
                contenu = contenu.replace(b"\r\n", b"\n")
            h.update(hashlib.sha256(contenu).digest())
    return h.hexdigest()[:8]


def main():
    chemins = lister()
    chemin_version = RACINE / "data" / "version.json"
    version = json.loads(chemin_version.read_text(encoding="utf-8"))

    chemin_sw = RACINE / "sw.js"
    sw = chemin_sw.read_text(encoding="utf-8")
    if len(re.findall(r"const BUILD = '[^']*';", sw)) != 1:
        print("! constante BUILD introuvable dans sw.js : rien n'est écrit")
        return 1

    code = empreinte(chemins, version)
    ancien = str(version.get("build", ""))
    if ancien.endswith("." + code):
        build = ancien
        print(f"contenu inchangé : build {build} conservé")
    else:
        build = f"{dt.date.today().isoformat()}.{code}"
        print(f"nouveau build : {build} (précédent : {ancien or 'aucun'})")

    version = {"build": build, **{k: v for k, v in version.items() if k != "build"}}
    chemin_version.write_text(
        json.dumps(version, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )

    (RACINE / "data" / "precache.json").write_text(
        json.dumps({"build": build, "fichiers": chemins}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8", newline="\n",
    )

    nouveau = re.sub(r"const BUILD = '[^']*';", f"const BUILD = '{build}';", sw)
    if nouveau != sw:
        chemin_sw.write_text(nouveau, encoding="utf-8", newline="\n")

    poids = sum((RACINE / c).stat().st_size for c in chemins)
    print(f"{len(chemins)} fichiers listés dans data/precache.json, {poids / 1e6:.2f} Mo")
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
