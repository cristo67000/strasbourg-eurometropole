# -*- coding: utf-8 -*-
"""Commerces : liens de sites web (constat B7) et descriptions."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "build"))
import commerces  # noqa: E402


class SitesWeb(unittest.TestCase):
    def test_adresse_correcte_inchangee(self):
        self.assertEqual(commerces.normaliser_site("https://exemple.fr/carte"), "https://exemple.fr/carte")
        self.assertEqual(commerces.normaliser_site("http://exemple.fr"), "http://exemple.fr")

    def test_b7_protocole_manquant_ou_ampute(self):
        self.assertEqual(commerces.normaliser_site("www.opapilles-du-kochersberg.fr"),
                         "https://www.opapilles-du-kochersberg.fr")
        self.assertEqual(commerces.normaliser_site("https//www.cafe-restaurant-au-brochet.fr"),
                         "https://www.cafe-restaurant-au-brochet.fr")

    def test_b7_adresse_illisible_ecartee(self):
        for brut in ("", "   ", "voir facebook", "javascript:alert(1)", "mailto:a@b.fr", "facebook"):
            self.assertEqual(commerces.normaliser_site(brut), "", brut)

    def test_plusieurs_adresses_on_garde_la_premiere(self):
        self.assertEqual(commerces.normaliser_site("https://a.fr; https://b.fr"), "https://a.fr")


class Descriptions(unittest.TestCase):
    def test_cuisine_traduite_ou_laissee_telle_quelle(self):
        self.assertEqual(commerces.description({"cuisine": "kebab"}, "restaurant"), "Cuisine : kebab")
        self.assertEqual(commerces.description({"cuisine": "valeur_inconnue"}, "restaurant"), "Cuisine : valeur inconnue")

    def test_rien_d_invente(self):
        self.assertEqual(commerces.description({}, "restaurant"), "")


if __name__ == "__main__":
    unittest.main()
