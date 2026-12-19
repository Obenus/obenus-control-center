#!/usr/bin/env python3
"""Reconstrucción de Pruebas_limites_Nova_1.5.8.py.

El script original no estaba en el adjunto. Las aserciones y mensajes coinciden
con Resultados_pruebas_Nova_1.5.8.txt. No sustituye al original.

Uso:
  NOVA_UNDER_TEST=/ruta/obenus-nova.py python3 tests/Pruebas_limites_Nova_1.5.8.py
"""
from __future__ import print_function

import importlib.util
import json
import os
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(
    os.environ.get("NOVA_UNDER_TEST")
    or os.environ.get("NOVA_AGENT")
    or (ROOT / "obenus-nova.py")
)
D = "cuchilleriasimon.es"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_limits_158", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Limits(unittest.TestCase):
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

    def test_s3_preserves_absence_of_web_module(self):
        self.n.STATE.write_text(json.dumps({
            "alerts": {"disk_root": {"message": "disk"}},
            "acks": {},
            "mutes": {},
        }))
        got = self.n.persist_state({"alerts": {"s3_test": {}}}, include_s3=True)
        self.assertNotIn("web_health", got)

    def test_s3_preserves_malformed_web_state_without_crashing(self):
        self.n.STATE.write_text(json.dumps({"web_health": None, "alerts": {}, "acks": {}, "mutes": {}}))
        got = self.n.persist_state({"alerts": {"s3_test": {}}}, include_s3=True)
        self.assertIn("s3_test", got.get("alerts") or {})
        self.assertIsNone(got.get("web_health"))

    def test_modsec_upgrade_does_not_orphan_alert_ack(self):
        log = self.td / "error_log"
        log.write_text("")
        st = log.stat()
        state = {"alerts": {}, "acks": {}, "web_health": {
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
        cfg["bot_token"] = "x"
        cfg["chat_id"] = "1"
        self.n.telegram = lambda *a, **k: None
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = {"message": message, "threshold": threshold}

        log.write_text("ModSecurity: Response body too large (limit 1048576)\n")
        self.n.run_web_health(cfg, state, problem, {}, now=1120, force={"logs": True})
        old = self.n.web_health_incident_id("modsec_body", D, "")
        state["alerts"][old] = {"message": "WAF", "notified": True, "normal": 0}
        state["acks"][old] = {"at": 1}
        problems.clear()
        with log.open("a") as fh:
            fh.write("AH01075: Error dispatching request to\n")
        self.n.run_web_health(cfg, state, problem, {}, now=1121, force={"logs": True})
        self.n.apply_alert_transitions(cfg, state, problems, 1121, False)
        s = state
        self.assertNotIn(old, s["alerts"], "the standalone alert is orphaned")

    def test_long_line_followed_by_crlf_record(self):
        log = self.td / "error_log"
        log.write_bytes(b"A" * 5000 + b"\nPHP Fatal error: should survive\r\n")
        st = log.stat()
        cursor = {"ino": st.st_ino, "pos": 0, "size": 0, "dev": getattr(st, "st_dev", 0)}
        lines = []
        for _ in range(8):
            self.n._WH_LINE_HOLD.clear()
            chunk, cursor, _ = self.n.web_health_read_incremental(str(log), cursor, 4096, False)
            cursor = self.n._wh_persist_cursor(str(log), cursor)
            lines.extend(chunk)
        self.assertTrue("PHP Fatal error: should survive" in lines, "fatal immediately following truncated line was lost")

    def test_double_rotation_while_first_drains(self):
        log = self.td / "error_log"
        log.write_text(("normal\n" * 800) + "PHP Fatal error: first inode\n")
        st = log.stat()
        cursor = {"ino": st.st_ino, "pos": 0, "size": 0, "dev": getattr(st, "st_dev", 0)}
        lines, cursor, _ = self.n.web_health_read_incremental(str(log), cursor, 64, False)
        log.rename(self.td / "error_log.1")
        log.write_text(("second\n" * 40) + "PHP Fatal error: second inode\n")
        more, cursor, _ = self.n.web_health_read_incremental(str(log), cursor, 64, False)
        lines.extend(more)
        (self.td / "error_log.1").rename(self.td / "error_log.2")
        log.rename(self.td / "error_log.1")
        log.write_text("third\n")
        for _ in range(40):
            chunk, cursor, _ = self.n.web_health_read_incremental(str(log), cursor, 256, False)
            lines.extend(chunk)
        self.assertTrue("PHP Fatal error: first inode" in lines, "first rotated inode tail lost")

    def test_initial_baseline_not_repeated_after_partial(self):
        log = self.td / "error_log"
        log.write_text("old\n")
        _, cur, base = self.n.web_health_read_incremental(str(log), {}, 4096, True)
        self.assertTrue(base)
        with log.open("a") as fh:
            fh.write("PHP Fatal error: after first baseline\n")
        l, _, _ = self.n.web_health_read_incremental(str(log), cur, 4096, True)
        self.assertIn("PHP Fatal error: after first baseline", l)

    def test_pending_recovery_cancel_on_first_failed_probe(self):
        calls = []
        self.n.telegram = lambda cfg, message, html_mode=False: calls.append(message)
        k = self.n.web_health_incident_id("http_local", D, "")
        state = {
            "alerts": {k: {"message": "caida", "count": 3, "notified": True, "normal": 1, "since": "x"}},
            "web_health": {
                "baseline_done": True,
                "domains": [{"name": D, "monitor": True, "logs": []}],
                "last_discover": time.time(),
                "last_logs": time.time(),
                "last_http": 0,
                "incidents": {},
                "verified_recoveries": [k],
                "history": [{"id": k, "domain": D, "rule_id": "http_local", "title": "caida", "status": "resuelta"}],
                "http_fail": {D: 0},
                "http_ok": {D: 2},
            },
        }
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["bot_token"] = "x"
        cfg["chat_id"] = "1"
        original = self.n.web_health_http_probe

        def fail(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": False, "status": 500, "final_status": 500, "error": "HTTP 500",
                    "error_class": "http_500", "origin": "servidor", "sample_ts": time.time()}

        self.n.web_health_http_probe = fail
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = {"message": message, "threshold": threshold}

        try:
            self.n.run_web_health(cfg, state, problem, {}, now=time.time(), force={"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.n.apply_alert_transitions(cfg, state, problems, time.time(), False)
        s = state
        self.assertIn(k, s["alerts"], "HTTP failed, cannot deliver recovery")
        self.assertFalse(any("RECUPERADO" in m for m in calls))


if __name__ == "__main__":
    unittest.main(verbosity=2)
