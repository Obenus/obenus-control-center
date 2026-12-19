#!/usr/bin/env python3
"""Comprobaciones añadidas para la estabilización Nova 1.5.8.

No sustituyen las 64 pruebas de la auditoría. Cubren DST, concurrencia de
migración, estado corrupto, SSRF y un ciclo suspendido, con mocks y temporales.

Uso:
  NOVA_AGENT=/ruta/obenus-nova.py python3 tests/Pruebas_extra_Nova_1.5.8.py
"""
from __future__ import print_function

import importlib.util
import json
import os
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_AGENT") or (ROOT / "obenus-nova.py"))
D = "cuchilleriasimon.es"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_extra_158", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Extra158(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.n = load_nova()

    def setUp(self):
        import tempfile
        self.tmp = tempfile.TemporaryDirectory()
        self.td = Path(self.tmp.name)
        self.n.STATE = self.td / "state.json"
        self.n.STATE_LOCK = self.td / "state.lock"
        self.n.CONFIG = self.td / "nova.json"
        self.n._WH_TEST_ALLOW_PREFIXES = (str(self.td),)

    def tearDown(self):
        self.tmp.cleanup()

    def test_apache_cest_and_offset(self):
        cest = "[Sun Jul 19 08:44:51 2026] [proxy_fcgi:error] AH01071: got"
        self.assertEqual(
            self.n._wh_parse_log_ts(cest, None),
            time.mktime((2026, 7, 19, 8, 44, 51, 0, 0, -1)),
        )
        offset = '[19/Dec/2026:08:44:51 +0100] "GET / HTTP/1.1" 200 12'
        parsed = self.n._wh_parse_log_ts(offset, None)
        self.assertEqual(parsed, 1797666291.0)

    def test_ipv4_mapped_cgnat_blocked(self):
        self.assertTrue(self.n._wh_ip_blocked("::ffff:100.64.0.1", set()))
        self.assertTrue(self.n._wh_ip_blocked("100.64.1.8", set()))

    def test_nonstandard_port_rejected_without_allowlist(self):
        probe = self.n.web_health_http_probe("http://example.test:8080/", timeout=1)
        self.assertFalse(probe.get("ok"))
        self.assertEqual(probe.get("error_class"), "config")

    def test_corrupt_web_health_state_does_not_crash(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        state = {"web_health": "roto", "alerts": []}
        result = self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=time.time())
        self.assertIsInstance(state.get("web_health"), dict)
        self.assertIsInstance(result, dict)

    def test_ack_migration_survives_second_persist(self):
        old = "web_http_" + D
        state = {
            "acks": {old: {"at": 1000}},
            "alerts": {},
            "web_health": {"incidents": {old: {"id": old, "domain": D, "rule_id": "http_local"}}},
        }
        self.n.STATE.write_text(json.dumps(state))
        self.n._wh_migrate_ids(state)
        self.n.persist_state(state, include_s3=False)
        again = json.loads(self.n.STATE.read_text())
        self.n.persist_state(again, include_s3=False)
        got = json.loads(self.n.STATE.read_text())
        new = self.n.web_health_incident_id("http_local", D, "")
        self.assertIn(new, got.get("acks") or {})
        self.assertNotIn(old, got.get("acks") or {})

    def test_suspended_cycle_does_not_notify_recovery(self):
        calls = []
        self.n.telegram = lambda cfg, message, html_mode=False: calls.append(message)
        key = self.n.web_health_incident_id("http_local", D, "")
        state = {
            "alerts": {key: {"message": "old", "count": 3, "notified": True, "normal": 1, "since": "x"}},
            "web_health": {"suspended": True, "verified_recoveries": [key], "incidents": {}},
        }
        cfg = {"bot_token": "x", "chat_id": "1", "web_health_enabled": True}
        self.n.apply_alert_transitions(cfg, state, {}, time.time(), False)
        self.n.apply_alert_transitions(cfg, state, {}, time.time() + 1, False)
        self.assertFalse(calls)
        self.assertIn(key, state["alerts"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
