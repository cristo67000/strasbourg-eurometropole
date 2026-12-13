# -*- coding: utf-8 -*-
"""Lecture et mise à jour de data/version.json (provenance de chaque jeu).

Chaque script de build y inscrit lui-même sa section : recopier les chiffres
à la main après chaque régénération était une source d'oublis.
"""
import json
from pathlib import Path

CHEMIN = Path(__file__).resolve().parent.parent / "data" / "version.json"


def lire():
    if not CHEMIN.exists():
        return {}
    return json.loads(CHEMIN.read_text(encoding="utf-8"))


def ecrire(contenu):
    CHEMIN.write_text(json.dumps(contenu, ensure_ascii=False, indent=2) + "\n",
                      encoding="utf-8")


def maj(section, valeurs, conserver=()):
    """Remplace `section` par `valeurs`, en gardant les clés `conserver` de
    l'ancienne (sous-sections tenues par un autre script)."""
    contenu = lire()
    ancienne = contenu.get(section, {})
    nouvelle = dict(valeurs)
    for cle in conserver:
        if cle in ancienne:
            nouvelle[cle] = ancienne[cle]
    contenu[section] = nouvelle
    ecrire(contenu)
    print(f"  version.json : section « {section} » mise à jour")


def maj_sous(section, cle, valeurs):
    """Remplace la seule sous-section `cle` de `section` (ex. reseau.traces)."""
    contenu = lire()
    contenu.setdefault(section, {})[cle] = dict(valeurs)
    ecrire(contenu)
    print(f"  version.json : « {section}.{cle} » mis à jour")
