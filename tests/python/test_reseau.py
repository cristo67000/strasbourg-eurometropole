# -*- coding: utf-8 -*-
"""Pipeline réseau : structure des fichiers d'arrêts, calendriers, validité."""
import io
import sys
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "build"))
import codec  # noqa: E402
import reseau  # noqa: E402


def gtfs(stops_entete, stops, extra=None):
    """Fabrique en mémoire un GTFS minimal : une ligne, trois arrêts, deux courses."""
    fichiers = {
        "stops.txt": stops_entete + "\n" + "\n".join(stops) + "\n",
        "routes.txt": "route_id,route_short_name,route_long_name,route_type,route_color,route_text_color\n"
                      "A,A,Nord - Sud,0,E10D19,FFFFFF\n",
        "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
                        "SEM,1,1,1,1,1,0,0,20270104,20270131\n",
        "calendar_dates.txt": "service_id,date,exception_type\nSEM,20270109,1\nSEM,20270113,2\n",
        "trips.txt": "route_id,service_id,trip_id\nA,SEM,t1\nA,SEM,t2\n",
        "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
                          "t1,08:00:00,08:00:00,NORD_01,1\nt1,08:05:00,08:05:00,CENTR_01,2\nt1,08:10:00,08:10:00,SUD_01,3\n"
                          "t2,25:30:00,25:30:00,NORD_01,1\nt2,25:35:00,25:35:00,CENTR_02,2\nt2,25:40:00,25:40:00,SUD_01,3\n",
    }
    fichiers.update(extra or {})
    tampon = io.BytesIO()
    with zipfile.ZipFile(tampon, "w") as zf:
        for nom, contenu in fichiers.items():
            zf.writestr(nom, contenu)
    tampon.seek(0)
    return zipfile.ZipFile(tampon)


ARRETS = ["NORD_01,1A,48.60,7.75,Nord", "CENTR_01,2A,48.58,7.75,Centre",
          "CENTR_02,2B,48.5801,7.7501,Centre", "SUD_01,3A,48.56,7.75,Sud"]


class StructureDesArrets(unittest.TestCase):
    def test_fichier_plat_sans_colonne_location_type(self):
        r = reseau.lire_gtfs(gtfs("stop_id,stop_code,stop_lat,stop_lon,stop_name", ARRETS),
                             "c:", "CTS", filtrer_zone=False, couleur_defaut="666666")
        self.assertEqual(sorted(s["nom"] for s in r["stations"].values()), ["Centre", "Nord", "Sud"])
        self.assertEqual(len(r["motifs"]), 1)

    def test_d3_colonne_location_type_presente_mais_sans_gare(self):
        """Fichier CTS du 11/12/2026 : colonnes ajoutées, toutes à 0 ou vides."""
        r = reseau.lire_gtfs(
            gtfs("stop_id,stop_code,stop_lat,stop_lon,stop_name,location_type,parent_station",
                 [a + ",0," for a in ARRETS]),
            "c:", "CTS", filtrer_zone=False, couleur_defaut="666666")
        self.assertEqual(len(r["stations"]), 3)
        self.assertEqual(len(r["motifs"]), 1)

    def test_fichier_structure_en_gares(self):
        stops = ["StopArea:G1,,48.585,7.734,Strasbourg,1,", "StopPoint:G1a,,48.585,7.734,Strasbourg,0,StopArea:G1",
                 "StopArea:G2,,48.538,7.628,Entzheim,1,", "StopPoint:G2a,,48.538,7.628,Entzheim,0,StopArea:G2",
                 "StopArea:G3,,48.11,7.36,Colmar,1,", "StopPoint:G3a,,48.11,7.36,Colmar,0,StopArea:G3"]
        extra = {"stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
                                   "t1,08:00:00,08:00:00,StopPoint:G1a,1\nt1,08:10:00,08:10:00,StopPoint:G2a,2\n"
                                   "t1,08:40:00,08:40:00,StopPoint:G3a,3\n",
                 "trips.txt": "route_id,service_id,trip_id\nA,SEM,t1\n"}
        r = reseau.lire_gtfs(gtfs("stop_id,stop_code,stop_lat,stop_lon,stop_name,location_type,parent_station",
                                  stops, extra), "s:", "SNCF", filtrer_zone=True, couleur_defaut="4A5A6A")
        self.assertEqual(sorted(s["nom"] for s in r["stations"].values()), ["Entzheim", "Strasbourg"])
        (cle, courses), = r["motifs"].items()
        self.assertEqual(cle[1], "Colmar")   # terminus réel, hors zone
        self.assertEqual(cle[3], 1)          # course tronquée au périmètre

    def test_reseau_vide_refuse(self):
        """Un réseau sans station ne doit jamais être écrit en silence."""
        vide = {"stations": {}, "motifs": {}, "lignes": {}, "services": {}, "agence": "CTS"}
        with self.assertRaises(SystemExit):
            reseau.verifier_non_vide(vide)


class Calendriers(unittest.TestCase):
    def setUp(self):
        self.r = reseau.lire_gtfs(gtfs("stop_id,stop_code,stop_lat,stop_lon,stop_name", ARRETS),
                                  "c:", "CTS", filtrer_zone=False, couleur_defaut="666666")

    def test_calendrier_et_exceptions(self):
        s = self.r["services"]["c:SEM"]
        self.assertEqual(s["jours"], 0b0011111)
        self.assertEqual((s["debut"], s["fin"]), ("20270104", "20270131"))
        self.assertEqual((s["plus"], s["sauf"]), (["20270109"], ["20270113"]))

    def test_date_ajoutee_n_elargit_pas_un_calendrier_hebdomadaire(self):
        """Une date ajoutée hors plage ne doit pas faire circuler le service
        tous les jours jusqu'à elle."""
        extra = {"calendar_dates.txt": "service_id,date,exception_type\nSEM,20270213,1\n"}
        r = reseau.lire_gtfs(gtfs("stop_id,stop_code,stop_lat,stop_lon,stop_name", ARRETS, extra),
                             "c:", "CTS", filtrer_zone=False, couleur_defaut="666666")
        s = r["services"]["c:SEM"]
        self.assertEqual((s["debut"], s["fin"]), ("20270104", "20270131"))
        jours = reseau.jours_actifs(s)
        self.assertIn("20270213", jours)
        self.assertNotIn("20270205", jours)   # un vendredi après la fin du calendrier

    def test_course_apres_minuit(self):
        (cle, courses), = self.r["motifs"].items()
        self.assertEqual(sorted(c[1] for c in courses), [480, 1530])

    def test_validite_calculee_sur_les_jours_reellement_desservis(self):
        v = reseau.validite(self.r)
        self.assertEqual((v["debut"], v["fin"]), ("20270104", "20270129"))   # le 31 est un dimanche


class Codec(unittest.TestCase):
    def test_aller_retour(self):
        for valeurs in ([0], [0, 1, 2, 31, 32, 33], [480, 500, 1530], [5, 70000]):
            self.assertEqual(codec.decoder_suite(codec.encoder_suite(valeurs)), valeurs)
            self.assertEqual(codec.decoder_entiers("".join(codec.encoder_entier(v) for v in valeurs)), valeurs)

    def test_suite_non_croissante_refusee(self):
        with self.assertRaises(ValueError):
            codec.encoder_suite([0, 5, 3])

    def test_valeur_negative_refusee(self):
        with self.assertRaises(ValueError):
            codec.encoder_entier(-1)


if __name__ == "__main__":
    unittest.main()
