#!/usr/bin/env python3
"""multi_domain exige las mismas rondas HTTP seguidas que un dominio suelto."""
from __future__ import print_function

import importlib.util
import os
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_UNDER_TEST") or (ROOT / "obenus-nova.py"))
D1 = "rednails.es"
D2 = "noticiasderosa.com"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_multi_domain", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class MultiDomainConfirm(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.n = load_nova()

    def state(self):
        return {"web_health": {
            "baseline_done": True,
            "domains": [
                {"name": D1, "monitor": True, "logs": []},
                {"name": D2, "monitor": True, "logs": []},
            ],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
        }}

    def cycle(self, state, now, failing, details=None, confirm=2):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_http_fail_confirm"] = confirm
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = message

        def probe(url, timeout=8, error_patterns=None, **kwargs):
            bad = any(name in url for name in failing)
            return {
                "ok": not bad,
                "status": 500 if bad else 200,
                "final_status": 500 if bad else 200,
                "error": "HTTP 500" if bad else None,
                "error_class": "http_500" if bad else None,
                "origin": "servidor",
                "sample_ts": now,
                "protected": False,
            }

        original = self.n.web_health_http_probe
        self.n.web_health_http_probe = probe
        try:
            self.n.run_web_health(
                cfg, state, problem, details if details is not None else {},
                now=now, force={"http": True},
            )
        finally:
            self.n.web_health_http_probe = original
        return problems

    def test_one_bad_round_does_not_open_multi_domain(self):
        state = self.state()
        problems = self.cycle(state, 1000, (D1, D2))
        self.assertNotIn("web_multi_domain_down", problems)
        self.assertEqual(state["web_health"].get("multi_domain_fail"), 1)
        self.assertFalse(any(key.startswith("web_http_local_") for key in problems))

    def test_second_bad_round_opens_multi_domain(self):
        state = self.state()
        self.cycle(state, 1000, (D1, D2))
        problems = self.cycle(state, 1300, (D1, D2))
        self.assertIn("web_multi_domain_down", problems)
        incident = state["web_health"]["incidents"]["web_multi_domain_down"]
        self.assertEqual(incident["count"], 2)
        self.assertTrue(any("rondas fallidas consecutivas" in str(item) for item in incident["causes"]))

    def test_good_round_resets_the_streak(self):
        state = self.state()
        self.cycle(state, 1000, (D1, D2))
        self.cycle(state, 1300, ())
        problems = self.cycle(state, 1600, (D1, D2))
        self.assertNotIn("web_multi_domain_down", problems)
        self.assertEqual(state["web_health"].get("multi_domain_fail"), 1)

    def test_global_stack_still_opens_on_first_round(self):
        state = self.state()
        problems = self.cycle(state, 1000, (D1, D2), details={"php_fpm_error": True})
        self.assertIn("web_global_stack", problems)
        self.assertNotIn("web_multi_domain_down", problems)

    def test_confirm_one_keeps_first_round(self):
        state = self.state()
        problems = self.cycle(state, 1000, (D1, D2), confirm=1)
        self.assertIn("web_multi_domain_down", problems)


if __name__ == "__main__":
    unittest.main(verbosity=2)
