# -*- coding: utf-8 -*-
"""Accès mutualisé à l'API Overpass, avec bascule automatique entre miroirs.

Le miroir principal renvoie souvent 504 aux heures chargées ; on réessaie
sur les miroirs suivants avant d'abandonner.
"""
import json
import time
from pathlib import Path
import urllib.parse
import urllib.request

MIROIRS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

# Sud, ouest, nord, est. Cale sur l'emprise des tuiles (data/tiles.pmtiles) :
# tout ce que l'application référence doit être visible sur le fond de carte.
BBOX = (48.40, 7.50, 48.70, 7.92)


def interroger(requete, essais_par_miroir=3, timeout=300):
    """Exécute une requête Overpass QL et renvoie le JSON décodé.

    Les serveurs publics sont souvent saturés (502, 504, 429) ou répondent
    par une page d'erreur : on passe d'un miroir à l'autre, puis on
    recommence en espaçant les essais.
    """
    derniere = None
    for essai in range(essais_par_miroir):
        for url in MIROIRS:
            try:
                print(f"  Overpass : {url} (essai {essai + 1})")
                req = urllib.request.Request(
                    url,
                    data=("data=" + urllib.parse.quote(requete)).encode(),
                    headers={"User-Agent": "strasbourg-eurometropole-build/1.0"},
                )
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    corps = r.read()
                try:
                    data = json.loads(corps)
                    # Overpass répond 200 même quand la requête a manqué de
                    # temps ou de mémoire : la liste est alors tronquée et un
                    # champ « remark » le dit. Écrire ce résultat ferait
                    # disparaître des lieux sans aucune erreur.
                    if data.get("remark"):
                        raise RuntimeError("réponse incomplète : " + str(data["remark"])[:160])
                    return data
                except ValueError:
                    # page d'erreur en HTML renvoyée avec un code 200
                    texte = corps.decode("utf-8", "replace")
                    debut = " ".join(texte.split())
                    raise RuntimeError("réponse illisible : " + debut[-220:])
            except Exception as e:
                derniere = e
                print(f"    échec : {e}")
        attente = 10 * (essai + 1) ** 2
        if essai + 1 < essais_par_miroir:
            print(f"  nouvel essai dans {attente} s")
            time.sleep(attente)
    raise RuntimeError(f"tous les miroirs Overpass ont échoué : {derniere}")


def verifier_volume(quoi, nouveau, chemin_precedent, compter, seuil=0.7):
    """Refuse d'écraser un jeu de données par un relevé anormalement maigre.

    `compter(contenu_json)` donne le nombre d'entrées du fichier précédent.
    Une baisse de plus de 30 % d'un relevé à l'autre n'arrive pas par
    l'évolution normale d'OpenStreetMap : c'est une réponse tronquée.
    """
    if not chemin_precedent.exists():
        return
    try:
        ancien = compter(json.loads(chemin_precedent.read_text(encoding="utf-8")))
    except (ValueError, KeyError, TypeError):
        return
    if ancien and nouveau < seuil * ancien:
        raise SystemExit(
            f"{quoi} : {nouveau} entrées relevées contre {ancien} au relevé précédent — "
            "réponse probablement tronquée, rien n'est écrit (relancer plus tard)")


# ------------------------------------------------------- côté de la frontière

_CACHE_FRONTIERE = Path(__file__).resolve().parent / "cache" / "frontiere.json"

# points de contrôle : si le tracé relevé les classe mal, on s'arrête
_TEMOINS = [
    ("Kehl, Rathaus", 48.5733, 7.8150, True),
    ("Kehl, gare", 48.5766, 7.8073, True),
    ("Strasbourg, cathédrale", 48.5818, 7.7509, False),
    ("Strasbourg, Port du Rhin", 48.5725, 7.7940, False),
    ("La Wantzenau", 48.6590, 7.8300, False),
]


def frontiere():
    """Tronçons de la frontière France–Allemagne dans l'emprise.

    L'emprise couvre Kehl, où les jours fériés ne sont pas ceux de l'Alsace.
    La frontière suit le Rhin, qui n'est pas un méridien : on relève son
    tracé dans OSM plutôt que de trancher sur une longitude. (Une requête
    « par pays » serait plus directe, mais tous les miroirs ne servent pas
    les aires.) Le tracé ne bouge pas : il est gardé dans build/cache/.
    """
    if _CACHE_FRONTIERE.exists():
        return json.loads(_CACHE_FRONTIERE.read_text(encoding="utf-8"))
    requete = ("[out:json][timeout:120];"
               "way[boundary=administrative][admin_level=2](%f,%f,%f,%f);out geom;" % BBOX)
    data = interroger(requete)
    troncons = [[[p["lat"], p["lon"]] for p in e["geometry"]]
                for e in data["elements"] if e.get("geometry")]
    for nom, lat, lon, attendu in _TEMOINS:
        if en_allemagne(lat, lon, troncons) != attendu:
            raise RuntimeError(f"tracé de la frontière inutilisable : {nom} mal classé")
    _CACHE_FRONTIERE.parent.mkdir(exist_ok=True)
    _CACHE_FRONTIERE.write_text(json.dumps(troncons), encoding="utf-8")
    print(f"  frontière : {len(troncons)} tronçons relevés")
    return troncons


def en_allemagne(lat, lon, troncons):
    """Vrai si le point est à l'est de la frontière : on compte les tronçons
    croisés par une demi-droite partant du point vers l'ouest."""
    croisements = 0
    for troncon in troncons:
        for (la1, lo1), (la2, lo2) in zip(troncon, troncon[1:]):
            if (la1 > lat) != (la2 > lat):
                if lo1 + (lat - la1) * (lo2 - lo1) / (la2 - la1) < lon:
                    croisements += 1
    return croisements % 2 == 1
