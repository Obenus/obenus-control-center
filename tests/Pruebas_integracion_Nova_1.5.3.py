#!/usr/bin/env python3
"""Reconstrucción de la suite de integración de la auditoría Nova 1.5.3.

El script original no estaba en el adjunto. Las aserciones siguen las líneas
citadas en Resultados_pruebas_Nova_1.5.7.txt. No se relajan respecto al informe.

Uso:
  NOVA_AGENT=/ruta/obenus-nova.py python3 tests/Pruebas_integracion_Nova_1.5.3.py
"""
from __future__ import print_function

import argparse
import importlib.util
import json
import os
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_AGENT") or os.environ.get("NOVA_UNDER_TEST") or (ROOT / "obenus-nova.py"))
D = "cuchilleriasimon.es"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_integration_153", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Integration(unittest.TestCase):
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
        self.n._WH_LINE_HOLD.clear()

    def tearDown(self):
        self.tmp.cleanup()

    def write_state(self, state):
        self.n.STATE.write_text(json.dumps(state))

    def test_raw_endpoint_key(self):
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": [], "wordpress": False}],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "incidents": {},
        }}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_extra_urls"] = {D: ["https://{}/app?token=synthetic_secret".format(D)]}
        original = self.n.web_health_http_probe

        def ok(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor", "sample_ts": time.time()}

        self.n.web_health_http_probe = ok
        try:
            self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=1001, force={"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.assertNotIn("synthetic_secret", json.dumps(state))

    def test_long_partial_line_across_persisted_cycles(self):
        log = self.td / "error_log"
        log.write_bytes(b"PHP Fatal error: " + (b"x" * 9000))
        st = log.stat()
        cursor = {"ino": st.st_ino, "pos": 0, "size": 0, "dev": getattr(st, "st_dev", 0)}
        lines = []
        for _ in range(6):
            self.n._WH_LINE_HOLD.clear()
            chunk, cursor, _base = self.n.web_health_read_incremental(str(log), cursor, 4096, False)
            cursor = self.n._wh_persist_cursor(str(log), cursor)
            lines.extend(chunk)
        self.assertTrue(any("PHP Fatal error" in x for x in lines), "long line never progresses")

    def test_rotation_large_unread_tail(self):
        log = self.td / "error_log"
        log.write_text(("normal\n" * 2000) + "PHP Fatal error: final old record\n")
        st = log.stat()
        cursor = {"ino": st.st_ino, "pos": 0, "size": 0, "dev": getattr(st, "st_dev", 0), "mark": ""}
        first, cursor, _ = self.n.web_health_read_incremental(str(log), cursor, 4096, False)
        log.rename(self.td / "error_log.1")
        log.write_text("new\n")
        lines = list(first)
        for _ in range(12):
            chunk, cursor, _ = self.n.web_health_read_incremental(str(log), cursor, 4096, False)
            lines.extend(chunk)
        self.assertIn("PHP Fatal error: final old record", lines)

    def test_manual_web_does_not_clear_nonweb_alert(self):
        calls = []
        self.n.telegram = lambda cfg, message, html_mode=False: calls.append(message)
        self.n.discover_plesk_web_domains = lambda cfg, runner=None: [
            {"name": D, "monitor": True, "logs": [], "wordpress": False}
        ]
        self.n.web_health_http_probe = lambda *a, **k: {
            "ok": True, "status": 200, "final_status": 200, "origin": "servidor", "sample_ts": time.time(),
        }
        state = {
            "alerts": {"disk_root": {"message": "disco", "count": 3, "notified": True, "normal": 0, "since": "x"}},
            "web_health": {
                "baseline_done": True,
                "domains": [{"name": D, "monitor": True, "logs": []}],
                "last_discover": time.time(),
                "last_logs": time.time(),
                "last_http": time.time(),
                "incidents": {},
            },
        }
        self.write_state(state)
        self.n.CONFIG.write_text(json.dumps({"web_health_enabled": True, "bot_token": "x", "chat_id": "1"}))
        args = argparse.Namespace(
            web_health=True, web_health_dry_run=False, web_health_close=None,
            web_health_close_reason="", web_health_status=False, web_health_domain=None,
            web_health_incidents=False, web_health_history=False, web_health_discover=False,
            web_health_wordpress=False, web_health_test=False, web_health_report=False,
            web_health_rules=False,
        )
        self.n._web_health_cli_body(args)
        self.n._web_health_cli_body(args)
        s = json.loads(self.n.STATE.read_text())
        self.assertIn("disk_root", s["alerts"])
        self.assertFalse(calls)

    def test_ack_migration_persisted(self):
        old = "web_http_" + D
        state = {
            "acks": {old: {"at": 1000}},
            "alerts": {old: {"message": "caida", "count": 2, "notified": True}},
            "web_health": {
                "incidents": {old: {"id": old, "domain": D, "rule_id": "http_local", "title": "caida"}},
            },
        }
        self.write_state(state)
        self.n._wh_migrate_ids(state)
        self.n.persist_state(state, include_s3=False)
        got = json.loads(self.n.STATE.read_text())
        new = self.n.web_health_incident_id("http_local", D, "")
        self.assertIn(new, got["acks"])

    def test_buffer_count_unrelated_event(self):
        log = self.td / "error_log"
        log.write_text("")
        st = log.stat()
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": [str(log)]}],
            "cursors": {str(log): {"ino": st.st_ino, "pos": 0, "size": 0, "dev": getattr(st, "st_dev", 0)}},
            "last_discover": time.time(),
            "last_http": time.time(),
            "last_logs": 0,
            "incidents": {},
        }}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        now = time.time()
        log.write_text("PHP Fatal error: boom\n")
        self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=now, force={"logs": True})
        iid = self.n.web_health_incident_id("php_fatal", D, "")
        first = state["web_health"]["incidents"][iid]["count"]
        with log.open("a") as fh:
            fh.write("PHP Warning: unrelated\n")
        self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=now + 1, force={"logs": True})
        self.assertEqual(state["web_health"]["incidents"][iid]["count"], first)

    def test_buffer_pair_not_two_open(self):
        log = self.td / "error_log"
        log.write_text("")
        st = log.stat()
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": [str(log)]}],
            "cursors": {str(log): {"ino": st.st_ino, "pos": 0, "size": 0, "dev": getattr(st, "st_dev", 0)}},
            "last_discover": time.time(),
            "last_http": time.time(),
            "last_logs": 0,
            "incidents": {},
        }}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        now = time.time()
        log.write_text("ModSecurity: Response body too large (limit 1048576)\n")
        self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=now, force={"logs": True})
        with log.open("a") as fh:
            fh.write("AH01075: Error dispatching request to\n")
        self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=now + 1, force={"logs": True})
        w = state["web_health"]
        self.assertEqual(len([v for v in w["incidents"].values() if v["rule_id"] in ("modsec_body", "corr_modsec_body")]), 1)

    def test_stale_recovery_removed_on_reopen(self):
        k = self.n.web_health_incident_id("http_local", D, "")
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "verified_recoveries": [k],
            "incidents": {},
            "http_fail": {D: 1},
        }}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_http_fail_confirm"] = 2
        original = self.n.web_health_http_probe

        def fail(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": False, "status": 503, "final_status": 503, "error": "HTTP 503",
                    "error_class": "http_503", "origin": "servidor", "sample_ts": time.time()}

        self.n.web_health_http_probe = fail
        try:
            self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=time.time(), force={"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.assertNotIn(k, state["web_health"]["verified_recoveries"])

    def test_disabled_no_pending_recovery_delivery(self):
        calls = []
        self.n.telegram = lambda cfg, message, html_mode=False: calls.append(message)
        k = self.n.web_health_incident_id("http_local", D, "")
        state = {
            "alerts": {k: {"message": "old", "count": 3, "notified": True, "normal": 1, "since": "x"}},
            "web_health": {
                "suspended": True,
                "verified_recoveries": [k],
                "incidents": {},
                "history": [{"id": k, "title": "old", "domain": D, "count": 0}],
            },
        }
        cfg = {"bot_token": "x", "chat_id": "1", "web_health_enabled": False}
        self.n.apply_alert_transitions(cfg, state, {}, time.time(), False)
        self.n.apply_alert_transitions(cfg, state, {}, time.time() + 1, False)
        self.assertFalse(calls)

    def test_cgnat_blocked(self):
        self.assertTrue(self.n._wh_ip_blocked("100.64.0.1", set()))

    def test_telegram_failure_retry(self):
        notes = []
        fail = {"on": True}

        def fake(cfg, message, html_mode=False):
            if fail["on"] and "RECUPERADO" in message:
                raise RuntimeError("down")
            notes.append(message)

        self.n.telegram = fake
        k = self.n.web_health_incident_id("http_local", D, "")
        state = {
            "alerts": {k: {"message": "caida", "count": 3, "notified": True, "normal": 0, "since": "x"}},
            "web_health": {"verified_recoveries": [k], "incidents": {}, "history": [
                {"id": k, "title": "caida", "domain": D, "count": 1, "recovery_check": "ok"}
            ]},
        }
        cfg = {"bot_token": "x", "chat_id": "1", "web_health_enabled": True}
        self.n.apply_alert_transitions(cfg, state, {}, 1000, False)
        self.assertIn(k, state["alerts"])
        fail["on"] = False
        self.n.apply_alert_transitions(cfg, state, {}, 1001, False)
        self.assertTrue(any("RECUPERADO" in x for x in notes))
        self.assertNotIn(k, state["alerts"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
