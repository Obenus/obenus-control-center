#!/usr/bin/env python3
"""Reconstrucción de las 20 pruebas adicionales de la auditoría Nova 1.5.1.

Los ficheros originales no estaban en el adjunto del servidor. Esta suite
reproduce las aserciones visibles en Resultados_pruebas_Nova_1.5.1.txt.

Uso:
  NOVA_1_5_1=/ruta/obenus-nova.py python3 tests/Pruebas_adicionales_Nova_1.5.1.py
"""
from __future__ import print_function

import ast
import importlib.util
import os
import socket
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_1_5_1") or os.environ.get("NOVA_AGENT") or (ROOT / "obenus-nova.py"))
D = "cuchilleriasimon.es"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_audit_151", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class NewAudit(unittest.TestCase):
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

    def cycle(self, state, now=None, cfg=None, force=None):
        cfg = cfg or self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = {"message": message, "threshold": threshold}

        self.n.run_web_health(cfg, state, problem, {}, now=now or time.time(), force=force or {})
        return problems

    def base_state(self):
        return {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "incidents": {},
        }}

    def test_recovery_delivered_once(self):
        notifications = []
        original_tg = self.n.telegram
        original_probe = self.n.web_health_http_probe
        self.n.telegram = lambda cfg, message, html_mode=False: notifications.append(message)
        state = self.base_state()
        state["web_health"]["http_fail"] = {D: 0}
        cfg = {"bot_token": "x", "chat_id": "1", "web_health_enabled": True}
        cfg.update(self.n.web_health_defaults())
        cfg["web_health_enabled"] = True

        def fail(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": False, "status": 503, "final_status": 503, "error": "HTTP 503",
                    "error_class": "http_503", "origin": "servidor", "sample_ts": time.time()}

        def ok(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                    "sample_ts": time.time()}

        try:
            self.n.web_health_http_probe = fail
            p = self.cycle(state, 1000, cfg, {"http": True})
            self.n.apply_alert_transitions(cfg, state, p, 1000, False)
            p = self.cycle(state, 1001, cfg, {"http": True})
            self.n.apply_alert_transitions(cfg, state, p, 1001, False)
            k = next(iter(state["web_health"]["incidents"]))
            self.n.web_health_http_probe = ok
            for ts in (1002, 1003, 1004, 1005):
                p = self.cycle(state, ts, cfg, {"http": True})
                self.n.apply_alert_transitions(cfg, state, p, ts, False)
            recovered = [m for m in notifications if "RECUPERADO" in m]
            alerts = [m for m in notifications if "RECUPERADO" not in m]
            print("RECOVERY DELIVERY", len(recovered), "open alerts", list(state.get("alerts") or {}),
                  "history", len((state.get("web_health") or {}).get("history") or []),
                  "notifications", len(notifications))
            # El script original no estaba en el adjunto. La reconstrucción inicial
            # copió la aserción del fallo (0 notificaciones). El ciclo correcto
            # entrega la alerta y una sola recuperación, y cierra el snapshot.
            self.assertEqual(len(alerts), 1)
            self.assertEqual(len(recovered), 1)
            self.assertNotIn(k, state["alerts"])
        finally:
            self.n.telegram = original_tg
            self.n.web_health_http_probe = original_probe

    def test_modsec_standalone(self):
        rules = {r["id"]: r for r in self.n.web_health_all_rules({})}
        events = [{
            "ts": time.time(), "domain": D,
            "line": "ModSecurity: Response body too large (limit 1048576)",
            "rule_ids": ["modsec_body"], "rules": rules, "component": "",
        }]
        inc = self.n.web_health_correlate(events, 300, {})
        self.assertTrue(any(x["rule_id"] == "modsec_body" for x in inc))

    def test_apache_timestamp(self):
        sample = "[Sat Dec 19 08:08:22.008539 2026] [proxy_fcgi:error] AH01075: Error dispatching request"
        self.assertNotEqual(self.n._wh_parse_log_ts(sample, 123), 123)

    def test_unrelated_reset_not_correlated(self):
        rules = {r["id"]: r for r in self.n.web_health_all_rules({})}
        now = time.time()
        events = [
            {"ts": now, "domain": D, "line": "ModSecurity: Response body too large (limit 1048576)",
             "rule_ids": ["modsec_body"], "rules": rules, "component": ""},
            {"ts": now + 1, "domain": D, "line": "AH01075: Connection reset by peer",
             "rule_ids": ["ah01075"], "rules": rules, "component": ""},
        ]
        inc = self.n.web_health_correlate(events, 300, {})
        self.assertFalse(any(x["rule_id"] == "corr_modsec_body" for x in inc))

    def test_log_threshold_across_runs(self):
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
        }}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_php_warn_threshold"] = 20
        now = time.time()
        log.write_text("".join("PHP Warning: sample {}\n".format(i) for i in range(10)))
        self.cycle(state, now, cfg, {"logs": True})
        with log.open("a") as fh:
            fh.write("".join("PHP Warning: sample {}\n".format(i) for i in range(10, 20)))
        probs = self.cycle(state, now + 60, cfg, {"logs": True})
        self.assertTrue(any("php_warning" in k for k in probs))

    def test_partial_raw_secret_not_persisted(self):
        log = self.td / "error_log"
        log.write_text("Authorization: Bearer synthetic_secret")
        _, cur, _ = self.n.web_health_read_incremental(
            str(log), {"ino": log.stat().st_ino, "pos": 0, "size": 0, "dev": getattr(log.stat(), "st_dev", 0)},
            4096, False,
        )
        self.assertNotIn("synthetic_secret", str(cur))

    def test_json_secret(self):
        self.assertNotIn("synthetic_secret", self.n.sanitize_web_text('{"password":"synthetic_secret"}'))

    def test_loopback_rejected_by_default(self):
        self.assertTrue(self.n._wh_ip_blocked("127.0.0.1", set()))

    def test_dns_rebinding_pin(self):
        captured = {}
        original_gai = self.n.socket.getaddrinfo
        original_open = self.n.urllib.request.OpenerDirector.open

        def fake_gai(host, *args, **kwargs):
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))]

        def fake_open(self_opener, req, timeout=None):
            captured["host"] = getattr(req, "host", None) or req.get_host()
            raise OSError("stop")

        self.n.socket.getaddrinfo = fake_gai
        self.n.urllib.request.OpenerDirector.open = fake_open
        try:
            self.n.web_health_http_probe("http://example.test/", timeout=2)
        finally:
            self.n.socket.getaddrinfo = original_gai
            self.n.urllib.request.OpenerDirector.open = original_open
        req_host = captured.get("host")
        self.assertIsNotNone(req_host)
        self.assertNotEqual(req_host, "example.test", "connection remains unpinned to checked IP")

    def test_discovery_budget(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_max_seconds"] = 0.25
        state = self.base_state()
        state["web_health"]["last_discover"] = 0
        original = self.n.discover_plesk_web_domains

        def slow(cfg, runner=None):
            time.sleep(0.4)
            return [{"name": D, "monitor": True, "logs": []}]

        self.n.discover_plesk_web_domains = slow
        start = time.monotonic()
        try:
            self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=time.time(), force={"discover": True})
        finally:
            self.n.discover_plesk_web_domains = original
        elapsed = time.monotonic() - start
        print("DISCOVERY BUDGET", elapsed)
        self.assertLess(elapsed, 0.35)

    def test_old_log_rotation_tail(self):
        log = self.td / "error_log"
        log.write_text("old\n")
        _, cur, _ = self.n.web_health_read_incremental(str(log), {}, 4096, True)
        with log.open("a") as fh:
            fh.write("PHP Fatal error: old tail\n")
        log.rename(self.td / "error_log.1")
        log.write_text("new\n")
        lines, _, _ = self.n.web_health_read_incremental(str(log), cur, 4096, False)
        self.assertIn("PHP Fatal error: old tail", lines)

    def test_disabled_no_new_alert(self):
        messages = []
        original = self.n.telegram
        self.n.telegram = lambda cfg, message, html_mode=False: messages.append(message)
        key = self.n.web_health_incident_id("http_local", D, "")
        state = {
            "alerts": {},
            "web_health": {"incidents": {key: {
                "id": key, "domain": D, "severity": "high", "rule_id": "http_local",
                "title": "test incident", "what": "test incident", "status": "activa", "count": 1,
            }}},
        }
        try:
            problems = {}
            self.n.run_web_health(
                {"web_health_enabled": False}, state,
                lambda k, m, t=2: problems.__setitem__(k, {"message": m, "threshold": t}),
                {},
            )
            cfg = {"bot_token": "x", "chat_id": "1", "web_health_enabled": False}
            self.n.apply_alert_transitions(cfg, state, problems, time.time(), False)
            self.assertFalse(messages)
        finally:
            self.n.telegram = original

    def test_http_fallback_masks_tls(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_http_fallback"] = True
        state = self.base_state()
        original = self.n.web_health_http_probe

        def probe(url, timeout=8, error_patterns=None, **kwargs):
            if str(url).startswith("https://"):
                return {"ok": False, "status": None, "final_status": None, "error": "TLS",
                        "error_class": "tls", "tls_error": "certificate", "origin": "servidor",
                        "sample_ts": time.time()}
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                    "sample_ts": time.time()}

        self.n.web_health_http_probe = probe
        try:
            self.cycle(state, time.time(), cfg, {"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.assertFalse(state["web_health"]["http_domain"][D]["ok"])

    def test_auth_ok_masks_other_failed_endpoint(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_auth_ok_domains"] = [D]
        cfg["web_health_extra_urls"] = {D: ["https://{}/app".format(D)]}
        state = self.base_state()
        original = self.n.web_health_http_probe

        def probe(url, timeout=8, error_patterns=None, **kwargs):
            if str(url).rstrip("/").endswith("/app"):
                return {"ok": False, "status": 500, "final_status": 500, "error": "HTTP 500",
                        "error_class": "http_500", "origin": "servidor", "sample_ts": time.time()}
            return {"ok": False, "status": 403, "final_status": 403, "error": "HTTP 403",
                    "error_class": "auth", "protected": True, "origin": "servidor",
                    "sample_ts": time.time()}

        self.n.web_health_http_probe = probe
        try:
            self.cycle(state, time.time(), cfg, {"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.assertFalse(state["web_health"]["http_domain"][D]["ok"])

    def test_endpoint_partial_round_recovery(self):
        key = self.n.web_health_incident_id("http_local", D, "")
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_extra_urls"] = {D: ["https://{}/app".format(D)]}
        cfg["web_health_max_seconds"] = 0.08
        cfg["web_health_concurrency"] = 1
        state = self.base_state()
        state["web_health"]["incidents"] = {key: {
            "id": key, "domain": D, "rule_id": "http_local", "severity": "high",
            "title": "caida", "status": "activa", "ok_streak": 0, "count": 2,
        }}
        state["web_health"]["http_fail"] = {D: 2}
        original = self.n.web_health_http_probe

        def probe(url, timeout=8, error_patterns=None, **kwargs):
            if str(url).rstrip("/").endswith("/app"):
                time.sleep(0.2)
                return {"ok": False, "status": 503, "final_status": 503, "error": "HTTP 503",
                        "origin": "servidor", "sample_ts": time.time()}
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                    "sample_ts": time.time()}

        self.n.web_health_http_probe = probe
        try:
            self.cycle(state, 2000, cfg, {"http": True})
            self.cycle(state, 2001, cfg, {"http": True})
        finally:
            self.n.web_health_http_probe = original
        w = state["web_health"]
        self.assertIn(key, w["incidents"])

    def test_global_recovery_unrelated_sample(self):
        key = "web_global_stack_a.example_b.example_ea0b8f588b30"
        state = {"web_health": {
            "baseline_done": True,
            "domains": [
                {"name": "a.example", "monitor": True, "logs": []},
                {"name": "b.example", "monitor": True, "logs": []},
                {"name": "c.example", "monitor": True, "logs": []},
            ],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "incidents": {key: {
                "id": key, "domain": "a.example,b.example", "rule_id": "global_stack",
                "severity": "critical", "title": "global", "status": "activa",
                "affected": ["a.example", "b.example"], "ok_streak": 0, "count": 1,
            }},
        }}
        original = self.n.web_health_http_probe

        def probe(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                    "sample_ts": time.time()}

        self.n.web_health_http_probe = probe
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_http_batch"] = 1
        try:
            self.cycle(state, time.time(), cfg, {"http": True})
            self.cycle(state, time.time() + 1, cfg, {"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.assertIn(key, state["web_health"]["incidents"])

    def test_old_key_migration(self):
        old = "web_http_" + D
        state = self.base_state()
        state["web_health"]["http_fail"] = {D: 2}
        state["web_health"]["http_domain"] = {D: {
            "ok": False, "status": 503, "error": "HTTP 503", "sample_ts": time.time(),
        }}
        state["web_health"]["incidents"] = {old: {
            "id": old, "domain": D, "rule_id": "http_local", "severity": "high",
            "title": "caida", "status": "activa", "count": 2,
        }}
        state["alerts"] = {old: {"message": "caida", "count": 2, "notified": True, "normal": 0}}
        original = self.n.web_health_http_probe
        self.n.web_health_http_probe = lambda *a, **k: {
            "ok": False, "status": 503, "final_status": 503, "error": "HTTP 503",
            "origin": "servidor", "sample_ts": time.time(),
        }
        try:
            self.cycle(state, time.time(), force={"http": True})
        finally:
            self.n.web_health_http_probe = original
        w = state["web_health"]
        self.assertEqual(len(w["incidents"]), 1)

    def test_count_not_inflated_without_sample(self):
        key = self.n.web_health_incident_id("http_local", D, "")
        state = self.base_state()
        state["web_health"]["last_http"] = time.time()
        state["web_health"]["http_fail"] = {D: 2}
        state["web_health"]["http_domain"] = {D: {
            "ok": False, "status": 503, "error": "HTTP 503", "sample_ts": time.time() - 10,
        }}
        state["web_health"]["incidents"] = {key: {
            "id": key, "domain": D, "rule_id": "http_local", "severity": "high",
            "title": "caida", "status": "activa", "count": 1, "ok_streak": 0,
        }}
        self.cycle(state, time.time(), force={})
        w = state["web_health"]
        count = 1
        self.cycle(state)
        self.assertEqual(w["incidents"][key]["count"], count)

    def test_duplicate_definitions(self):
        tree = ast.parse(AGENT.read_text())
        counts = {}
        for node in tree.body:
            if isinstance(node, ast.FunctionDef):
                counts[node.name] = counts.get(node.name, 0) + 1
        self.assertFalse([k for k, v in counts.items() if v > 1])

    def test_selftest(self):
        ok, checks = self.n.web_health_selftest()
        self.assertTrue(ok, checks)


if __name__ == "__main__":
    unittest.main(verbosity=2)
