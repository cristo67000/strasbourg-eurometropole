# -*- coding: utf-8 -*-
"""Plages de polices réellement utiles hors ligne.

Les glyphes sont livrés par plages de 256 caractères, pour trois graisses :
769 fichiers et 11 Mo, dont l'immense majorité (cyrillique, arabe, devanagari…)
ne sert jamais sur une carte de Strasbourg. Ce script lit le fond de carte et
les données de l'appli, relève les caractères des textes que le style affiche
vraiment, et renvoie les seuls fichiers de glyphes correspondants : ce sont
eux que le service worker précache.

Rien n'est supprimé du serveur : une plage absente du précache se charge à la
demande (et reste alors en cache) ; sans réseau, le service worker répond par
une plage vide.

Le résultat est mis en cache dans build/cache/, lié à la taille et à la date
du fichier de tuiles. Usage direct : python build/polices.py
"""
import gzip
import json
import struct
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
TUILES = RACINE / "data" / "tiles.pmtiles"
GLYPHES = RACINE / "assets" / "glyphs"
CACHE = Path(__file__).resolve().parent / "cache" / "polices-plages.json"

# Propriétés lues par le style Protomaps réglé sur le français (lib/basemaps.js)
# — les autres « name:xx » des tuiles ne sont jamais affichés.
CLES_AFFICHEES = {"name", "name2", "name3", "name:fr", "name:en", "pgf:name",
                  "pgf:name2", "pgf:name3", "ref", "shield_text", "network"}
ZOOM_MIN = 7   # la carte est bornée à minZoom 8 (app.js) ; une marge d'un cran
# Toujours présentes : latin de base, latin étendu, ponctuation générale.
PLAGES_SOCLE = {0, 256, 8192}
# Chinois, japonais, coréen : dessinés par le navigateur lui-même
# (localIdeographFontFamily de MapLibre), aucun fichier de glyphes n'est lu.
def _ideographique(code):
    return (0x2E80 <= code <= 0x9FFF or 0xAC00 <= code <= 0xD7AF
            or 0xF900 <= code <= 0xFAFF or 0xFF00 <= code <= 0xFFEF)


# ------------------------------------------------------------------ protobuf

def _varint(buf, pos):
    resultat = 0
    decalage = 0
    while True:
        octet = buf[pos]
        pos += 1
        resultat |= (octet & 0x7F) << decalage
        if not octet & 0x80:
            return resultat, pos
        decalage += 7


def _champs(buf):
    """Itère (numéro de champ, type de fil, valeur) d'un message protobuf."""
    pos = 0
    fin = len(buf)
    while pos < fin:
        cle, pos = _varint(buf, pos)
        champ, fil = cle >> 3, cle & 7
        if fil == 0:
            valeur, pos = _varint(buf, pos)
        elif fil == 2:
            longueur, pos = _varint(buf, pos)
            valeur = buf[pos:pos + longueur]
            pos += longueur
        elif fil == 5:
            valeur = buf[pos:pos + 4]
            pos += 4
        elif fil == 1:
            valeur = buf[pos:pos + 8]
            pos += 8
        else:
            raise ValueError(f"type de fil protobuf inattendu : {fil}")
        yield champ, fil, valeur


def _textes_tuile(donnees, caracteres):
    """Ajoute à `caracteres` ceux des propriétés affichées d'une tuile MVT."""
    for champ, _fil, couche in _champs(donnees):
        if champ != 3:
            continue
        cles, valeurs, entites = [], [], []
        for c, _f, v in _champs(couche):
            if c == 3:
                cles.append(bytes(v).decode("utf-8", "replace"))
            elif c == 4:
                valeurs.append(v)
            elif c == 2:
                entites.append(v)
        voulues = {i for i, k in enumerate(cles) if k in CLES_AFFICHEES}
        if not voulues:
            continue
        retenues = set()
        for entite in entites:
            for c, f, v in _champs(entite):
                if c == 2 and f == 2:
                    pos = 0
                    while pos < len(v):
                        k, pos = _varint(v, pos)
                        val, pos = _varint(v, pos)
                        if k in voulues:
                            retenues.add(val)
        for i in retenues:
            for c, f, v in _champs(valeurs[i]):
                if c == 1 and f == 2:
                    caracteres.update(bytes(v).decode("utf-8", "replace"))


# ------------------------------------------------------------------- pmtiles

def _repertoire(brut):
    """Décode un répertoire PMTiles v3 -> [(tile_id, offset, longueur, run)]."""
    buf = gzip.decompress(brut)
    n, pos = _varint(buf, 0)
    ids, runs, longueurs, entrees = [], [], [], []
    courant = 0
    for _ in range(n):
        v, pos = _varint(buf, pos)
        courant += v
        ids.append(courant)
    for _ in range(n):
        v, pos = _varint(buf, pos)
        runs.append(v)
    for _ in range(n):
        v, pos = _varint(buf, pos)
        longueurs.append(v)
    for i in range(n):
        v, pos = _varint(buf, pos)
        if v == 0 and i > 0:
            offset = entrees[i - 1][1] + longueurs[i - 1]
        else:
            offset = v - 1
        entrees.append((ids[i], offset, longueurs[i], runs[i]))
    return entrees


def caracteres_des_tuiles():
    premier_id = (4 ** ZOOM_MIN - 1) // 3
    caracteres = set()
    with open(TUILES, "rb") as f:
        entete = f.read(127)
        if entete[:7] != b"PMTiles" or entete[7] != 3:
            raise SystemExit("tiles.pmtiles : format PMTiles v3 attendu")
        (racine_off, racine_len, _m_off, _m_len, feuilles_off, _f_len,
         tuiles_off) = struct.unpack("<QQQQQQQ", entete[8:64])
        if entete[97] != 2 or entete[98] != 2:
            raise SystemExit("tiles.pmtiles : compression gzip attendue")

        def lire(offset, longueur):
            f.seek(offset)
            return f.read(longueur)

        a_voir = [_repertoire(lire(racine_off, racine_len))]
        vus = set()
        nb = 0
        while a_voir:
            for tile_id, offset, longueur, run in a_voir.pop():
                if run == 0:
                    a_voir.append(_repertoire(lire(feuilles_off + offset, longueur)))
                    continue
                if tile_id + run - 1 < premier_id or offset in vus:
                    continue
                vus.add(offset)   # les tuiles identiques partagent leur contenu
                _textes_tuile(gzip.decompress(lire(tuiles_off + offset, longueur)), caracteres)
                nb += 1
    print(f"  polices : {nb} tuiles lues (zoom ≥ {ZOOM_MIN}), "
          f"{len(caracteres)} caractères distincts affichables")
    return caracteres


def caracteres_des_donnees():
    """Noms affichés par les couches propres à l'appli (arrêts, musées, commerces)."""
    caracteres = set()
    reseau = json.loads((RACINE / "data" / "reseau.json").read_text(encoding="utf-8"))
    for s in reseau["stations"]:
        caracteres.update(s[1])
    for nom in ("musees.json", "commerces.json"):
        chemin = RACINE / "data" / nom
        if chemin.exists():
            for lieu in json.loads(chemin.read_text(encoding="utf-8"))["lieux"]:
                caracteres.update(lieu.get("nom") or "")
    return caracteres


def plages_utiles():
    """Débuts de plage (multiples de 256), triés."""
    etat = TUILES.stat()
    signature = [etat.st_size, int(etat.st_mtime)]
    plages = None
    if CACHE.exists():
        memo = json.loads(CACHE.read_text(encoding="utf-8"))
        if memo.get("signature") == signature:
            plages = set(memo["plages"])
    if plages is None:
        caracteres = caracteres_des_tuiles()
        plages = {(ord(c) // 256) * 256 for c in caracteres
                  if ord(c) < 65536 and not _ideographique(ord(c))}
        CACHE.parent.mkdir(exist_ok=True)
        CACHE.write_text(json.dumps({"signature": signature, "plages": sorted(plages)}),
                         encoding="utf-8")
    plages |= {(ord(c) // 256) * 256 for c in caracteres_des_donnees()
               if ord(c) < 65536 and not _ideographique(ord(c))}
    return sorted(plages | PLAGES_SOCLE)


def fichiers_utiles():
    """Chemins (relatifs à la racine) des fichiers de glyphes à précacher."""
    plages = plages_utiles()
    chemins = ["assets/glyphs/OFL.txt"] if (GLYPHES / "OFL.txt").exists() else []
    for graisse in sorted(p for p in GLYPHES.iterdir() if p.is_dir()):
        for debut in plages:
            fichier = graisse / f"{debut}-{debut + 255}.pbf"
            if fichier.exists():
                chemins.append(fichier.relative_to(RACINE).as_posix())
    return chemins


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    liste = fichiers_utiles()
    poids = sum((RACINE / c).stat().st_size for c in liste)
    total = sum(p.stat().st_size for p in GLYPHES.rglob("*.pbf"))
    print(f"plages utiles : {plages_utiles()}")
    print(f"{len(liste)} fichiers de glyphes à précacher, {poids / 1e6:.2f} Mo "
          f"(sur {total / 1e6:.2f} Mo livrés)")
