#!/usr/bin/env python3
"""Reconstrucción de las 9 pruebas nuevas de la auditoría Nova 1.5.7.

El script original se citó en Descargas y no llegó al servidor. Las aserciones
siguen las líneas y mensajes de Resultados_pruebas_Nova_1.5.7.txt.

Uso:
  NOVA_AGENT=/ruta/obenus-nova.py python3 tests/Pruebas_nuevas_Nova_1.5.7.py
"""
from __future__ import print_function

import importlib.util
import os
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_AGENT") or os.environ.get("NOVA_UNDER_TEST") or (ROOT / "obenus-nova.py"))
D = "cuchilleriasimon.es"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_new_157", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class New(unittest.TestCase):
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

    def cycle(self, state, now, cfg, force=None):
        self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=now, force=force or {})

    def warn_state(self, log):
        st = log.stat() if log.exists() else None
        cursors = {}
        if st:
            cursors[str(log)] = {"ino": st.st_ino, "pos": st.st_size, "size": st.st_size, "dev": getattr(st, "st_dev", 0)}
        k = self.n.web_health_incident_id("php_warning", D, "")
        return k, {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": [str(log)]}],
            "cursors": cursors,
            "last_discover": 1000,
            "last_http": 1000,
            "last_logs": 1000,
            "incidents": {k: {
                "id": k, "domain": D, "rule_id": "php_warning", "title": "test",
                "severity": "medium", "count": 20, "first_seen": 950, "last_seen": 980, "ok_streak": 0,
            }},
            "warn_buckets": {D: [990] * 20},
            "event_buf": [],
        }}

    def test_warning_not_fastcgi_outage(self):
        rules = self.n.web_health_all_rules({})
        line = "AH01071: Got error 'PHP message: PHP Warning: Undefined variable $post in x.php'"
        ids = [h.get("id") for h in self.n.web_health_classify_event(line, rules, "error_log")]
        self.assertNotIn("ah01071", ids)

    def test_missing_script_not_fastcgi_outage(self):
        rules = self.n.web_health_all_rules({})
        ids = [h.get("id") for h in self.n.web_health_classify_event(
            "AH01071: Got error 'Primary script unknown'", rules, "error_log")]
        self.assertNotIn("ah01071", ids)

    def test_apache_local_time(self):
        line = "[Sat Dec 19 08:44:51 2026] [proxy_fcgi:error] AH01071: got"
        self.assertEqual(self.n._wh_parse_log_ts(line, None), time.mktime((2026, 12, 19, 8, 44, 51, 0, 0, -1)))

    def test_warning_no_scan_no_recovery(self):
        log = self.td / "error_log"
        log.write_text("")
        k, s = self.warn_state(log)
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_log_interval_seconds"] = 60
        self.cycle(s, 1001, cfg, {})
        self.cycle(s, 1002, cfg, {})
        self.assertIn(k, s["web_health"]["incidents"], "did not read logs at all")

    def test_warning_missing_log_no_recovery(self):
        log = self.td / "missing_error_log"
        k, s = self.warn_state(log)
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        self.cycle(s, 2000, cfg, {"logs": True})
        self.cycle(s, 2001, cfg, {"logs": True})
        self.assertIn(k, s["web_health"]["incidents"], "missing log cannot confirm absence")

    def test_warning_evicted_by_other_domain(self):
        log = self.td / "error_log"
        log.write_text("")
        k, s = self.warn_state(log)
        now = time.time()
        s["web_health"]["event_buf"] = [{
            "ts": now, "domain": D, "line": "PHP Warning: keep {}".format(i),
            "rule_ids": ["php_warning"], "rules": {}, "component": "", "source": str(log),
        } for i in range(20)]
        s["web_health"]["domains"].append({"name": "other.test", "monitor": True, "logs": []})
        s["web_health"]["event_buf"].extend({
            "ts": now, "domain": "other.test", "line": "PHP Fatal error: other",
            "rule_ids": ["php_fatal"], "rules": {}, "component": "", "source": "other",
        } for _ in range(500))
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        self.cycle(s, now, cfg, {})
        self.cycle(s, now + 1, cfg, {})
        self.assertIn(k, s["web_health"]["incidents"], "20 warnings still inside time window")

    def test_old_log_does_not_trigger_fallback(self):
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
            "event_buf": [],
        }}
        stamp = time.strftime("%a %b %d %H:%M:%S %Y", time.localtime(time.time() - 3600))
        log.write_text("[{}] PHP Fatal error: stale record\n".format(stamp))
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_group_seconds"] = 300
        self.cycle(state, time.time(), cfg, {"logs": True})
        s = state
        n = self.n
        self.assertNotIn(n.web_health_incident_id("php_fatal", D), s["web_health"]["incidents"])

    def test_expected_403_old_evidence_not_close_dns_failure(self):
        k = self.n.web_health_incident_id("http_local", D, "")
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "incidents": {k: {
                "id": k, "domain": D, "rule_id": "http_local", "severity": "high",
                "title": "La web no responde", "what": "falló: la respuesta fue HTTP 403",
                "evidence": ["403"], "count": 2,
            }},
            "http_domain": {D: {"ok": False, "status": 403, "final_status": 403, "protected": True}},
        }}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_auth_ok_domains"] = [D]
        original = self.n.web_health_http_probe

        def dns_fail(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": False, "status": None, "final_status": None, "error": "dns",
                    "error_class": "dns", "origin": "servidor", "sample_ts": time.time()}

        self.n.web_health_http_probe = dns_fail
        try:
            self.cycle(state, time.time(), cfg, {"http": True})
        finally:
            self.n.web_health_http_probe = original
        s = state
        self.assertIn(k, s["web_health"]["incidents"], "DNS failure is not expected authentication")

    def test_warning_recovery_after_two_actual_scans(self):
        log = self.td / "error_log"
        log.write_text("ok\n")
        k, s = self.warn_state(log)
        s["web_health"]["warn_buckets"] = {}
        s["web_health"]["event_buf"] = []
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        self.cycle(s, 3000, cfg, {"logs": True})
        self.cycle(s, 3001, cfg, {"logs": True})
        self.assertNotIn(k, s["web_health"]["incidents"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
