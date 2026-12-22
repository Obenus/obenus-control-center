#!/usr/bin/env python3
"""Regresiones de Obenus NOVA 1.5.1 (Web Health corregido).

Run: python3 -m unittest tests.test_nova_151 -v
"""
from __future__ import print_function

import ast
import importlib.util
import os
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "obenus-nova.py"
D = "tienda.example.com"


def load_nova():
    spec = importlib.util.spec_from_file_location("obenus_nova_151", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestNova151(unittest.TestCase):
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

    def tearDown(self):
        self.tmp.cleanup()

    def test_version_default_off_and_legacy(self):
        self.assertEqual(self.n.VERSION, "1.5.15")
        self.assertFalse(self.n.web_health_defaults()["web_health_enabled"])
        self.assertEqual(self.n.web_health_defaults()["web_health_max_domains"], 0)
        for name in (
            "run_monitor", "check_ssl", "run_php_fpm_checks", "run_http_checks",
            "repair_private_tmp", "run_private_tmp_checks", "install",
            "apply_alert_transitions", "persist_state",
        ):
            self.assertTrue(callable(getattr(self.n, name)), name)
        self.assertLess(AGENT.stat().st_size, 512 * 1024)
        ast.parse(AGENT.read_text(), feature_version=(3, 6))

    def test_disable_keeps_incident_and_does_not_recover(self):
        sent = []
        original = self.n.telegram
        self.n.telegram = lambda cfg, message, html_mode=False: sent.append(message)
        try:
            key = "web_php_fatal_" + D
            state = {
                "alerts": {key: {"message": "fatal", "count": 3, "notified": True, "normal": 0}},
                "web_health": {"incidents": {key: {
                    "id": key, "domain": D, "title": "fatal", "severity": "high",
                    "rule_id": "php_fatal", "status": "activa",
                }}},
            }
            problems = {}

            def problem(k, message, threshold=2):
                problems[k] = {"message": message, "threshold": threshold}

            self.n.run_web_health({"web_health_enabled": False}, state, problem, {})
            # 1.5.2: el módulo apagado conserva la incidencia y no genera avisos nuevos.
            self.assertNotIn(key, problems)
            self.assertIn(key, state["web_health"]["incidents"])
            cfg = {"bot_token": "x", "chat_id": "1"}
            self.n.apply_alert_transitions(cfg, state, problems, time.time(), False)
            self.n.apply_alert_transitions(cfg, state, problems, time.time() + 1, False)
            self.assertFalse(any("RECUPERADO" in m for m in sent))
            self.assertIn(key, state["alerts"])
        finally:
            self.n.telegram = original

    def test_homepage_ok_does_not_recover_log_incident(self):
        key = self.n.web_health_incident_id("php_fatal", D, "")
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "incidents": {key: {
                "id": key, "domain": D, "title": "fatal", "severity": "high",
                "rule_id": "php_fatal", "status": "activa", "count": 1,
            }},
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
        }}
        original = self.n.web_health_http_probe

        def ok(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                    "sample_ts": time.time(), "protected": False}

        self.n.web_health_http_probe = ok
        problems = {}
        try:
            self.n.run_web_health(
                {"web_health_enabled": True}, state,
                lambda k, m, t=2: problems.__setitem__(k, m),
                {}, now=time.time(), force={"http": True},
            )
        finally:
            self.n.web_health_http_probe = original
        self.assertIn(key, state["web_health"]["incidents"])
        self.assertEqual(state["web_health"]["incidents"][key]["status"], "sin_evidencia_nueva")
        self.assertNotIn(key, state["web_health"].get("verified_recoveries") or [])

    def test_http_recovers_only_after_two_fresh_ok_samples(self):
        key = self.n.web_health_incident_id("http_local", D, "")
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "incidents": {key: {
                "id": key, "domain": D, "title": "caida", "severity": "high",
                "rule_id": "http_local", "status": "activa", "ok_streak": 0, "count": 2,
            }},
            "http_fail": {D: 2},
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
        }}
        original = self.n.web_health_http_probe

        def ok(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                    "sample_ts": time.time()}

        self.n.web_health_http_probe = ok
        try:
            cfg = {"web_health_enabled": True}
            self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=1000, force={"http": True})
            self.assertIn(key, state["web_health"]["incidents"])
            self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=1001, force={"http": True})
            self.assertNotIn(key, state["web_health"]["incidents"])
            self.assertIn(key, state["web_health"]["verified_recoveries"])
        finally:
            self.n.web_health_http_probe = original

    def test_truncate_rereads_from_start(self):
        log = self.td / "error_log"
        log.write_text("uno\ndos\n")
        _, cur, _ = self.n.web_health_read_incremental(str(log), {}, 4096, True)
        log.write_text("nuevo\n")
        lines, cur, _ = self.n.web_health_read_incremental(str(log), cur, 4096, False)
        self.assertIn("nuevo", lines)

    def test_backlog_does_not_drop_tail(self):
        log = self.td / "error_log"
        log.write_text("aaaa\n")
        _, cur, _ = self.n.web_health_read_incremental(str(log), {}, 4096, True)
        log.write_text("aaaa\nPHP Fatal error: uno\nPHP Fatal error: dos\n")
        lines, cur, _ = self.n.web_health_read_incremental(str(log), cur, 8, False)
        self.assertTrue(cur.get("backlog"))
        rest = []
        for _ in range(8):
            more, cur, _ = self.n.web_health_read_incremental(str(log), cur, 8, False)
            rest.extend(more)
            if not cur.get("backlog") and not cur.get("partial"):
                break
        blob = "\n".join(lines + rest)
        self.assertIn("PHP Fatal error: uno", blob)
        self.assertIn("PHP Fatal error: dos", blob)

    def test_ssrf_blocks_foreign_private_and_metadata(self):
        blocked = self.n.web_health_http_probe("http://169.254.169.254/", timeout=1)
        self.assertFalse(blocked.get("ok"))
        self.assertEqual(blocked.get("error_class"), "ssrf")
        blocked2 = self.n.web_health_http_probe("http://10.255.255.254/", timeout=1)
        self.assertFalse(blocked2.get("ok"))
        self.assertEqual(blocked2.get("error_class"), "ssrf")

    def test_redirect_loop_is_not_ok(self):
        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", "/again")
                self.end_headers()

            def log_message(self, *args):
                return

        httpd = HTTPServer(("127.0.0.1", 0), H)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever)
        th.daemon = True
        th.start()
        try:
            result = self.n.web_health_http_probe(
                "http://127.0.0.1:{}/".format(port), timeout=2, allow={"127.0.0.1"}
            )
        finally:
            httpd.shutdown()
        self.assertFalse(result.get("ok"))
        self.assertEqual(result.get("error_class"), "redirect_loop")

    def test_auth_is_protected_not_generic_ok(self):
        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(403)
                self.end_headers()
                self.wfile.write(b"no")

            def log_message(self, *args):
                return

        httpd = HTTPServer(("127.0.0.1", 0), H)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever)
        th.daemon = True
        th.start()
        try:
            result = self.n.web_health_http_probe(
                "http://127.0.0.1:{}/".format(port), timeout=2, allow={"127.0.0.1"}
            )
        finally:
            httpd.shutdown()
        self.assertFalse(result.get("ok"))
        self.assertTrue(result.get("protected"))

    def test_cuchilleria_single_high_and_warning_below_threshold(self):
        rules = {r["id"]: r for r in self.n.web_health_all_rules({})}
        now = time.time()
        events = [
            {"ts": now, "domain": D, "line": "ModSecurity: Response body too large (limit 1048576)",
             "rule_ids": ["modsec_body"], "rules": rules, "component": ""},
            {"ts": now, "domain": D, "line": "AH01075: Error dispatching request to :",
             "rule_ids": ["ah01075"], "rules": rules, "component": ""},
            {"ts": now, "domain": D,
             "line": "PHP Warning: Undefined array key in wp-content/plugins/mobile-css/x.php",
             "rule_ids": ["php_warning", "php_null"], "rules": rules, "component": "plugin:mobile-css"},
        ]
        inc = self.n.web_health_correlate(events, 300, {})
        high = [x["rule_id"] for x in inc if x["severity"] == "high"]
        self.assertEqual(high, ["corr_modsec_body"])
        self.assertFalse(any(x["rule_id"] == "php_warning" for x in inc))
        self.assertIn("1048576", " ".join(inc[0].get("evidence") or []))

    def test_config_validation_clamps_and_rejects_bad_regex(self):
        clean = self.n.web_health_validate_config({
            "web_health_concurrency": 99,
            "web_health_http_timeout": -3,
            "web_health_min_severity": "nope",
        })
        self.assertEqual(clean["web_health_concurrency"], 4)
        self.assertEqual(clean["web_health_http_timeout"], 1)
        self.assertEqual(clean["web_health_min_severity"], "medium")
        rules = self.n.web_health_all_rules({"web_health_custom_rules": [{
            "id": "evil", "severity": "high", "patterns": ["(" + "a" * 200],
        }]})
        self.assertFalse(any(r.get("id") == "evil" for r in rules))

    def test_telegram_truncate_keeps_html_closed(self):
        msg = "<b>" + ("áéíóú " * 800) + "</b>"
        fitted = self.n.fit_telegram_message(msg, 200)
        self.assertLessEqual(self.n._wh_utf16_len(fitted), 200)
        self.assertEqual(fitted.count("<b>"), fitted.count("</b>"))
        self.assertNotIn("<b", fitted[-8:])

    def test_reminder_waits_configured_interval(self):
        sent = []
        original = self.n.telegram
        self.n.telegram = lambda cfg, message, html_mode=False: sent.append(message)
        try:
            key = "web_demo"
            state = {"alerts": {key: {
                "message": "sigue", "count": 4, "notified": True, "normal": 0,
                "last_remind": 1000,
            }}}
            cfg = {"bot_token": "x", "chat_id": "1", "web_health_remind_seconds": 3600}
            problems = {key: {"message": "sigue", "threshold": 1}}
            self.n.apply_alert_transitions(cfg, state, problems, 1100, False)
            self.assertEqual(sent, [])
            self.n.apply_alert_transitions(cfg, state, problems, 1000 + 3600, False)
            self.assertEqual(len(sent), 1)
        finally:
            self.n.telegram = original

    def test_selftest_offline(self):
        ok, checks = self.n.web_health_selftest()
        self.assertTrue(ok, checks)

    def test_discovery_error_preserves_previous_inventory(self):
        state = {"web_health": {
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "last_discover": 0,
            "baseline_done": True,
            "last_logs": time.time(),
            "last_http": time.time(),
        }}
        original = self.n.discover_plesk_web_domains

        def boom(cfg, runner=None):
            return [{"discovery_error": True, "name": "", "monitor": False, "skip_reason": "fallo"}]

        self.n.discover_plesk_web_domains = boom
        details = {}
        try:
            self.n.run_web_health(
                {"web_health_enabled": True}, state, lambda *a, **k: None, details,
                now=time.time(), force={"discover": True},
            )
        finally:
            self.n.discover_plesk_web_domains = original
        self.assertEqual(state["web_health"]["domains"][0]["name"], D)
        self.assertIn("fallo", details.get("web_health_discover", ""))

    def test_no_plesk_does_not_rediscover_every_cycle(self):
        state = {"web_health": {"baseline_done": True, "last_logs": time.time(), "last_http": time.time()}}
        original = self.n.shutil.which
        self.n.shutil.which = lambda name: None
        try:
            details = {}
            self.n.run_web_health({"web_health_enabled": True}, state, lambda *a, **k: None, details, now=time.time())
            first = state["web_health"].get("last_discover")
            self.n.run_web_health({"web_health_enabled": True}, state, lambda *a, **k: None, details, now=time.time() + 1)
            self.assertEqual(state["web_health"].get("last_discover"), first)
            self.assertEqual(details.get("web_health_discover"), "Plesk no disponible")
        finally:
            self.n.shutil.which = original

    def test_spanish_error_page_pattern_present(self):
        patterns = " ".join(self.n.web_health_defaults()["web_health_error_page_patterns"])
        self.assertIn("error crítico", patterns)

    def test_wordpress_audit_refuses_root_and_reads_version(self):
        root = self.td / "wp"
        (root / "wp-includes").mkdir(parents=True)
        (root / "wp-config.php").write_text("<?php\n")
        (root / "wp-includes" / "version.php").write_text("<?php $wp_version = '6.4.3';\n")
        info = {"name": "wp.example.com", "wordpress": True, "www_root": str(root), "sys_user": "root"}
        original = self.n._wh_find_wp_cli
        self.n._wh_find_wp_cli = lambda: "/usr/bin/wp"
        try:
            audit = self.n.web_health_wordpress_audit(info)
        finally:
            self.n._wh_find_wp_cli = original
        self.assertEqual(audit["version"], "6.4.3")
        self.assertFalse(audit["wp_cli"])
        self.assertTrue(any("root" in n for n in audit["notes"]))


if __name__ == "__main__":
    unittest.main()
