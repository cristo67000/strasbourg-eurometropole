# -*- coding: utf-8 -*-
"""Construit data/rues.json : index de recherche des rues et localités.

Interroge Overpass sur la bbox de l'Eurométropole (+ Kehl), regroupe les
tronçons portant le même nom en « rues » distinctes par commune approchée
(clustering ~1,5 km), et produit un JSON compact :
    [[nom, lat, lon, type], ...]   type: "rue" | "lieu"
"""
import json
import math
import sys
import time
from pathlib import Path

import overpass
import version

# emprise définie une seule fois, dans overpass.py (calée sur les tuiles)
BBOX = "%s,%s,%s,%s" % overpass.BBOX
OUT = Path(__file__).resolve().parent.parent / "data" / "rues.json"

QUERY = f"""
[out:json][timeout:180];
(
  way["highway"]["name"]({BBOX});
  node["place"~"^(city|town|village|suburb|neighbourhood|quarter)$"]["name"]({BBOX});
);
out tags center;
"""


def fetch():
    return overpass.interroger(QUERY)


def dist_km(a, b):
    dx = (a[1] - b[1]) * 74.0  # ~km par degré de longitude à 48,5° N
    dy = (a[0] - b[0]) * 111.2
    return math.hypot(dx, dy)


def cluster(points, seuil_km=1.5):
    """Regroupe les centres de tronçons homonymes en rues distinctes."""
    groupes = []
    for p in points:
        for g in groupes:
            if dist_km(p, g["centre"]) < seuil_km:
                g["pts"].append(p)
                n = len(g["pts"])
                g["centre"] = (
                    sum(q[0] for q in g["pts"]) / n,
                    sum(q[1] for q in g["pts"]) / n,
                )
                break
        else:
            groupes.append({"pts": [p], "centre": p})
    return [g["centre"] for g in groupes]


def main():
    data = fetch()
    rues = {}
    lieux = []
    for el in data["elements"]:
        nom = el["tags"].get("name", "").strip()
        if not nom:
            continue
        if el["type"] == "node":
            lieux.append((nom, round(el["lat"], 5), round(el["lon"], 5)))
        else:
            c = el.get("center")
            if c:
                rues.setdefault(nom, []).append((c["lat"], c["lon"]))

    def lieu_proche(lat, lon):
        """Nom de la localité la plus proche (pour distinguer les homonymes)."""
        meilleur, d_min = "", 1e9
        for nom, la, lo in lieux:
            d = dist_km((lat, lon), (la, lo))
            if d < d_min:
                meilleur, d_min = nom, d
        return meilleur

    entries = []
    for nom, pts in rues.items():
        for lat, lon in cluster(pts):
            entries.append(
                [nom, round(lat, 5), round(lon, 5), "rue", lieu_proche(lat, lon)]
            )
    for nom, lat, lon in lieux:
        entries.append([nom, lat, lon, "lieu"])

    entries.sort(key=lambda e: e[0].lower())
    overpass.verifier_volume("rues", len(entries), OUT, len)
    OUT.write_text(
        json.dumps(entries, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"{len(rues)} noms de rues, {len(entries)} entrées -> {OUT}")
    version.maj("rues", {
        "source": "Overpass API (OpenStreetMap) — ODbL",
        "date": time.strftime("%Y-%m-%d"),
        "noms": len(rues) + len({nom for nom, _la, _lo in lieux}),
        "entrees": len(entries),
    })


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")   # accents lisibles sous Windows
    main()
