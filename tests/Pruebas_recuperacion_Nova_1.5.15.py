#!/usr/bin/env python3
"""Cierre de incidencias de registro y AH02454 del socket desactivado de Hestia."""
from __future__ import print_function

import importlib.util
import os
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_UNDER_TEST") or (ROOT / "obenus-nova.py"))
D = "javierburgos.net"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_1515", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class RecoveryAndHestiaSocket(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.n = load_nova()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.td = Path(self.tmp.name)
        self.n.STATE = self.td / "state.json"
        self.n.STATE_LOCK = self.td / "state.lock"
        self.n.CONFIG = self.td / "nova.json"
        self.n._WH_TEST_ALLOW_PREFIXES = (str(self.td),)
        self.original_probe = self.n.web_health_http_probe

        def ok(url, timeout=8, error_patterns=None, **kwargs):
            return {
                "ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                "sample_ts": time.time(), "protected": False, "complete": True,
            }

        self.n.web_health_http_probe = ok

    def tearDown(self):
        self.n.web_health_http_probe = self.original_probe
        self.tmp.cleanup()

    def cycle(self, state, now, force=None):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_http_recover_confirm"] = 2
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = message

        self.n.run_web_health(cfg, state, problem, {}, now=now, force=force or {"http": True, "logs": True})
        return problems

    def state_with_log(self, log, incident):
        st = log.stat()
        return {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": [str(log)]}],
            "cursors": {str(log): {
                "ino": st.st_ino, "pos": st.st_size, "size": st.st_size, "dev": getattr(st, "st_dev", 0),
            }},
            "last_discover": time.time(),
            "last_logs": 0,
            "last_http": 0,
            "incidents": {incident["id"]: incident},
        }}

    def test_version(self):
        self.assertEqual(self.n.VERSION, "1.5.15")

    def test_hestia_disabled_socket_is_not_a_global_incident(self):
        line = (
            "[Mon Dec 21 01:34:22.466538 2026] [proxy:error] AH02454: "
            "FCGI: attempt to connect to Unix domain socket /run/php/hestia-php-disabled.sock failed"
        )
        events = [{
            "domain": "_global",
            "line": line,
            "rule_ids": ["ah02454"],
            "rules": {"ah02454": {"severity": "medium", "threshold": 1, "title": "AH02454"}},
            "ts": time.time(),
        }]
        incidents = self.n.web_health_correlate(events, 300, {})
        self.assertFalse(any(item.get("rule_id") == "ah02454" for item in incidents))

    def test_ah02454_on_a_site_still_opens(self):
        line = (
            "[Mon Dec 21 01:34:22.466538 2026] [proxy:error] AH02454: "
            "FCGI: attempt to connect to Unix domain socket /run/php/php-fpm-missing.sock failed"
        )
        events = [{
            "domain": D,
            "line": line,
            "rule_ids": ["ah02454"],
            "rules": {"ah02454": {"severity": "medium", "threshold": 1, "title": "AH02454"}},
            "ts": time.time(),
        }]
        incidents = self.n.web_health_correlate(events, 300, {})
        self.assertTrue(any(item.get("rule_id") == "ah02454" and item.get("domain") == D for item in incidents))

    def test_php_fatal_closes_after_clean_scans_and_homepage_ok(self):
        iid = self.n.web_health_incident_id("php_fatal", D, "")
        log = self.td / "error_log"
        log.write_text("ok\n")
        state = self.state_with_log(log, {
            "id": iid, "domain": D, "rule_id": "php_fatal", "severity": "high",
            "title": "fatal", "what": "fatal", "count": 1, "ok_streak": 0, "status": "sin_evidencia_nueva",
        })
        state["alerts"] = {iid: {"message": "fatal", "count": 3, "notified": True, "since": "x", "normal": 0}}
        now = time.time()
        self.cycle(state, now)
        self.assertIn(iid, state["web_health"]["incidents"])
        self.cycle(state, now + 1)
        self.assertNotIn(iid, state["web_health"].get("incidents") or {})
        self.assertIn(iid, state["web_health"].get("verified_recoveries") or [])

    def test_php_fatal_stays_open_while_the_log_repeats(self):
        iid = self.n.web_health_incident_id("php_fatal", D, "")
        log = self.td / "error_log"
        stamp = time.strftime("%a %b %d %H:%M:%S %Y")
        log.write_text(
            "[%s] [proxy_fcgi:error] PHP Fatal error: Allowed memory size exhausted\n" % stamp
        )
        state = self.state_with_log(log, {
            "id": iid, "domain": D, "rule_id": "php_fatal", "severity": "high",
            "title": "fatal", "what": "fatal", "count": 1, "ok_streak": 0,
        })
        # La línea nueva tiene que entrar en la lectura: cursor al inicio.
        state["web_health"]["cursors"][str(log)]["pos"] = 0
        now = time.time()
        self.cycle(state, now)
        self.cycle(state, now + 1)
        self.assertIn(iid, state["web_health"].get("incidents") or {})
        self.assertNotIn(iid, state["web_health"].get("verified_recoveries") or [])


if __name__ == "__main__":
    unittest.main()
