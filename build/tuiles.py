# -*- coding: utf-8 -*-
"""Extrait le fond de carte (data/tiles.pmtiles) du dernier build Protomaps.

Les builds quotidiens du planisphère sont publiés à
https://build.protomaps.com/AAAAMMJJ.pmtiles et ne sont gardés qu'une
semaine : on prend le plus récent disponible. L'extraction se fait par
requêtes partielles (une trentaine de Mo téléchargés sur 140 Go), avec
l'outil `pmtiles` — binaire à placer dans build/ (non versionné), à
télécharger sur https://github.com/protomaps/go-pmtiles/releases.

L'ancienne carte n'est remplacée que si l'extraction réussit.

Usage : python build/tuiles.py
"""
import datetime as dt
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

import overpass
import version

RACINE = Path(__file__).resolve().parent.parent
CIBLE = RACINE / "data" / "tiles.pmtiles"
BASE = "https://build.protomaps.com/%s.pmtiles"


def outil():
    for nom in ("pmtiles.exe", "pmtiles"):
        chemin = Path(__file__).resolve().parent / nom
        if chemin.exists():
            return str(chemin)
    trouve = shutil.which("pmtiles")
    if not trouve:
        raise SystemExit("outil pmtiles introuvable : le placer dans build/ "
                         "(https://github.com/protomaps/go-pmtiles/releases)")
    return trouve


def dernier_build():
    """Date (AAAAMMJJ) du build le plus récent encore en ligne."""
    jour = dt.date.today()
    for _ in range(8):
        url = BASE % jour.strftime("%Y%m%d")
        requete = urllib.request.Request(
            url, method="HEAD", headers={"User-Agent": "strasbourg-eurometropole-build/1.0"})
        try:
            with urllib.request.urlopen(requete, timeout=60) as r:
                if r.status == 200:
                    return jour
        except urllib.error.HTTPError:
            pass
        jour -= dt.timedelta(days=1)
    raise SystemExit("aucun build Protomaps trouvé sur les huit derniers jours")


def main():
    jour = dernier_build()
    url = BASE % jour.strftime("%Y%m%d")
    sud, ouest, nord, est = overpass.BBOX      # emprise définie une seule fois
    provisoire = CIBLE.with_suffix(".pmtiles.nouveau")
    print(f"Extraction de {url}")
    subprocess.run(
        [outil(), "extract", url, str(provisoire), f"--bbox={ouest},{sud},{est},{nord}"],
        check=True)
    entete = provisoire.read_bytes()[:127]
    if entete[:7] != b"PMTiles" or provisoire.stat().st_size < 5_000_000:
        provisoire.unlink()
        raise SystemExit("extraction invalide : l'ancienne carte est conservée")
    provisoire.replace(CIBLE)
    print(f"  {CIBLE.name} : {CIBLE.stat().st_size / 1e6:.1f} Mo, zoom {entete[100]}–{entete[101]}")
    version.maj("tuiles", {
        "source": url,
        "licence": "données © contributeurs OpenStreetMap (ODbL), tuiles Protomaps",
        "donnees_osm": jour.isoformat(),
        "bbox": [ouest, sud, est, nord],
        "zoom_max": entete[101],
    })
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
