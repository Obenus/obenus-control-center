#!/usr/bin/env python3
"""Reconstrucción ejecutable de las 24 pruebas de la auditoría Nova 1.5.0.

El fichero original (Pruebas_auditoria_Nova.py) no estaba en el adjunto del
servidor; esta suite reproduce las aserciones documentadas en
Resultados_pruebas_Nova.txt y en Auditoria_Nova_1.5.0_y_prompt_Cursor.md.

Uso:
  NOVA_AGENT=/ruta/obenus-nova.py python3 tests/Pruebas_auditoria_Nova.py
"""
from __future__ import print_function

import ast
import importlib.util
import os
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(
    os.environ.get("NOVA_AGENT")
    or os.environ.get("NOVA_1_5_0")
    or os.environ.get("NOVA_1_5_1")
    or (ROOT / "obenus-nova.py")
)
D = "cuchilleriasimon.es"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_audit_agent", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Audit(unittest.TestCase):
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

    def rules(self):
        return self.n.web_health_all_rules({})

    def event(self, line, source="access_log"):
        rules = self.rules()
        if hasattr(self.n, "web_health_classify_event"):
            hits = self.n.web_health_classify_event(line, rules, source)
        else:
            hits = self.n.web_health_classify_line(line, rules)
        return {"rule_ids": [h["id"] for h in hits], "line": line}

    def cycle(self, state, now, cfg=None, force=None):
        cfg = cfg or self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = {"message": message, "threshold": threshold}

        self.n.run_web_health(cfg, state, problem, {}, now=now, force=force or {})
        return problems

    def test_syntax(self):
        src = AGENT.read_text()
        ast.parse(src, feature_version=(3, 6))

    def test_existing_functions_preserved(self):
        for name in (
            "run_monitor", "check_ssl", "run_php_fpm_checks", "run_http_checks",
            "repair_private_tmp", "run_private_tmp_checks", "install",
        ):
            self.assertTrue(callable(getattr(self.n, name)), name)

    def test_modsec_pair(self):
        rules = {r["id"]: r for r in self.rules()}
        now = time.time()
        events = [
            {"ts": now, "domain": D, "line": "ModSecurity: Response body too large (limit 1048576)",
             "rule_ids": ["modsec_body"], "rules": rules, "component": ""},
            {"ts": now + 1, "domain": D, "line": "AH01075: Error dispatching request to :",
             "rule_ids": ["ah01075"], "rules": rules, "component": ""},
        ]
        inc = self.n.web_health_correlate(events, 300)
        self.assertIn("corr_modsec_body", [x["rule_id"] for x in inc])

    def test_far_events_not_correlated(self):
        rules = {r["id"]: r for r in self.rules()}
        now = time.time()
        events = [
            {"ts": now - 4000, "domain": D, "line": "Response body too large 1048576",
             "rule_ids": ["modsec_body"], "rules": rules, "component": ""},
            {"ts": now, "domain": D, "line": "AH01075: Error dispatching",
             "rule_ids": ["ah01075"], "rules": rules, "component": ""},
        ]
        inc = self.n.web_health_correlate(events, 300)
        self.assertNotIn("corr_modsec_body", [x["rule_id"] for x in inc])

    def test_warning_threshold(self):
        rules = {r["id"]: r for r in self.rules()}
        events = [{
            "ts": time.time(), "domain": D, "line": "PHP Warning: test",
            "rule_ids": ["php_warning"], "rules": rules, "component": "",
        }]
        events_out = self.n.web_health_correlate(events, 300)
        self.assertFalse(events_out)

    def test_access_log_injection(self):
        e = self.event('192.0.2.1 - - [19/Dec/2026:09:00:00 +0100] "GET /x?e=AH01075 HTTP/1.1" 200 16')
        self.assertFalse(e["rule_ids"])

    def test_tls_word_in_url(self):
        self.assertFalse(self.event('192.0.2.1 - - "GET /tls-guide HTTP/1.1" 200 16')["rule_ids"])

    def test_secrets(self):
        raw = (
            "https://example.test/wp-login.php?itsec-hb-token=demo_secret "
            "Authorization: Bearer abcsecret "
            "Cookie: a=1; b=bar"
        )
        clean = self.n.sanitize_web_text(raw, 500)
        self.assertTrue(all(x not in clean for x in ("demo_secret", "abcsecret", "b=bar")))

    def test_baseline_append(self):
        log = self.td / "error_log"
        log.write_text("old\n")
        lines, cur, base = self.n.web_health_read_incremental(str(log), {}, 4096, baseline=True)
        self.assertEqual(lines, [])
        self.assertTrue(base)
        log.write_text("old\nnew\n")
        lines, cur, base = self.n.web_health_read_incremental(str(log), cur, 4096, baseline=False)
        self.assertIn("new", lines)

    def test_split_line(self):
        log = self.td / "error_log"
        log.write_bytes(b"PHP F")
        l, cur, _ = self.n.web_health_read_incremental(str(log), {"ino": log.stat().st_ino, "pos": 0, "size": 5}, 4096, False)
        log.write_bytes(b"PHP Fatal error\n")
        l2, cur, _ = self.n.web_health_read_incremental(str(log), cur, 4096, False)
        self.assertEqual(l + l2, ["PHP Fatal error"])

    def test_symlink_read(self):
        target = self.td / "secret"
        target.write_text("private\n")
        link = self.td / "error_log"
        os.symlink(str(target), str(link))
        lines, _, _ = self.n.web_health_read_incremental(str(link), {"ino": 1, "pos": 0}, 4096, False)
        self.assertEqual(lines, [])

    def test_rotation_new_file(self):
        log = self.td / "error_log"
        log.write_text("before\n")
        _, cur, _ = self.n.web_health_read_incremental(str(log), {}, 4096, True)
        log.rename(self.td / "error_log.1")
        log.write_text("after-rotate\n")
        lines, _, _ = self.n.web_health_read_incremental(str(log), cur, 4096, False)
        self.assertTrue(any("after-rotate" in x for x in lines))

    def test_budget(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_max_seconds"] = 0.05
        cfg["web_health_http_timeout"] = 1
        cfg["web_health_concurrency"] = 1
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": "d{}.example.com".format(i), "monitor": True, "logs": []} for i in range(8)],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
        }}
        original = self.n.web_health_http_probe

        def slow(url, timeout=8, error_patterns=None):
            time.sleep(0.12)
            return {"ok": True, "final_status": 200, "status": 200, "origin": "servidor"}

        self.n.web_health_http_probe = slow
        t0 = time.time()
        try:
            self.n.run_web_health(cfg, state, lambda *a, **k: None, {}, now=time.time(), force={"http": True})
        finally:
            self.n.web_health_http_probe = original
        elapsed = time.time() - t0
        print("BUDGET", elapsed)
        self.assertLess(elapsed, 0.3)

    def test_discovery_coverage(self):
        def runner(argv, timeout=12):
            if argv[:3] == ["plesk", "db", "-Ne"]:
                rows = []
                for i in range(90):
                    rows.append("d{}.example.com\tvrt_hst\t0\t/var/www/vhosts/d{}.example.com/httpdocs\tu\t8.2".format(i, i))
                return 0, "\n".join(rows)
            return 1, "fail"
        ds = self.n.discover_plesk_web_domains({"web_health_max_domains": 0}, runner=runner)
        self.assertEqual(len(ds), 90)

    def test_discovery_failure_not_empty_success(self):
        def runner(argv, timeout=12):
            return 1, "plesk unavailable"
        ds = self.n.discover_plesk_web_domains({}, runner=runner)
        self.assertNotEqual(ds, [], "error indistinguishable from empty inventory")

    def test_discovery_fallback_suspension_unknown(self):
        def runner(argv, timeout=12):
            if argv[:3] == ["plesk", "db", "-Ne"]:
                return 1, "no sql"
            if argv[:3] == ["plesk", "bin", "domain"]:
                return 0, D + "\n"
            return 1, ""
        ds = self.n.discover_plesk_web_domains({}, runner=runner)
        self.assertFalse(ds[0]["monitor"])

    def test_key_collision(self):
        x = "a" * 62 + ".example.com"
        y = "a" * 62 + ".example.org"
        ix = self.n.web_health_incident_id("php_fatal", x, "")
        iy = self.n.web_health_incident_id("php_fatal", y, "")
        self.assertNotEqual(ix, iy)

    def test_log_loss_400_cap(self):
        log = self.td / "error_log"
        body = ["PHP Fatal error: boom"] + ["ok line {}".format(i) for i in range(401)]
        log.write_text("\n".join(body) + "\n")
        # seed cursor at start so the fatal is inside the unread region
        st = log.stat()
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": [str(log)], "www_root": ""}],
            "cursors": {str(log): {"ino": st.st_ino, "pos": 0, "size": 0, "dev": getattr(st, "st_dev", 0)}},
            "last_discover": time.time(),
            "last_http": time.time(),
            "last_logs": 0,
        }}
        # allow reading this temp path
        self.n._WH_TEST_ALLOW_PREFIXES = (str(self.td),)
        probs = self.cycle(state, time.time(), force={"logs": True})
        self.assertTrue(any(k.startswith("web_php_fatal_") for k in probs), probs)

    def test_multiple_urls_one_cycle(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_extra_urls"] = {D: ["https://{}/b".format(D)]}
        cfg["web_health_http_fail_confirm"] = 2
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
        }}
        original = self.n.web_health_http_probe

        def fail(url, timeout=8, error_patterns=None):
            return {"ok": False, "final_status": 500, "status": 500, "error": "HTTP 500",
                    "error_class": "http_500", "origin": "servidor", "sample_ts": time.time()}

        self.n.web_health_http_probe = fail
        try:
            p = self.cycle(state, time.time(), cfg=cfg, force={"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.assertFalse(any(k.startswith("web_http_") for k in p), p)

    def test_persistent_http_not_cleared_between_probes(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        state = {"web_health": {
            "baseline_done": True,
            "domains": [{"name": D, "monitor": True, "logs": []}],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "http_fail": {D: 2},
            "incidents": {},
        }}
        original = self.n.web_health_http_probe

        def fail(url, timeout=8, error_patterns=None):
            return {"ok": False, "final_status": 503, "status": 503, "error": "HTTP 503",
                    "error_class": "http_503", "origin": "servidor", "sample_ts": time.time()}

        self.n.web_health_http_probe = fail
        try:
            self.cycle(state, 1000, cfg=cfg, force={"http": True})
            # second confirming round
            p1 = self.cycle(state, 1000.5, cfg=cfg, force={"http": True})
            k = next(iter([x for x in p1 if x.startswith("web_http_")]), None)
            self.assertTrue(k, p1)
            # later cycle without a new probe must keep the incident open
            state["web_health"]["last_http"] = 1001
            p2 = self.cycle(state, 1001, cfg=cfg, force={})
            self.assertIn(k, p2)
        finally:
            self.n.web_health_http_probe = original

    def test_real_mobile_warning_not_high(self):
        rules = {r["id"]: r for r in self.rules()}
        now = time.time()
        warn = "PHP Warning: Undefined array key in wp-content/plugins/mobile-css/x.php"
        events = [
            {"ts": now, "domain": D, "line": "ModSecurity: Response body too large (limit 1048576)",
             "rule_ids": ["modsec_body"], "rules": rules, "component": ""},
            {"ts": now, "domain": D, "line": "AH01075: Error dispatching request to :",
             "rule_ids": ["ah01075"], "rules": rules, "component": ""},
            {"ts": now, "domain": D, "line": warn, "rule_ids": ["php_warning", "php_null"],
             "rules": rules, "component": "plugin:mobile-css"},
            {"ts": now, "domain": D, "line": "AH01071: Got error 'PHP message: PHP Warning: Undefined array key'",
             "rule_ids": ["ah01071", "php_warning"], "rules": rules, "component": ""},
        ]
        inc = self.n.web_health_correlate(events, 300)
        self.assertEqual([x["rule_id"] for x in inc if x["severity"] == "high"], ["corr_modsec_body"])

    def test_recover_no_fresh_probe(self):
        sent = []
        original = self.n.telegram

        def fake(cfg, message, html_mode=False):
            sent.append(message)

        self.n.telegram = fake
        try:
            cfg = {"bot_token": "x", "chat_id": "1", "web_health_enabled": True}
            cfg.update(self.n.web_health_defaults())
            cfg["web_health_enabled"] = True
            state = {
                "alerts": {"web_php_fatal_" + D: {
                    "message": "fatal", "count": 3, "notified": True, "normal": 0,
                    "since": "2026-12-19T09:00:00",
                }},
                "web_health": {
                    "baseline_done": True,
                    "domains": [{"name": D, "monitor": True, "logs": []}],
                    "incidents": {"web_php_fatal_" + D: {
                        "id": "web_php_fatal_" + D, "domain": D, "severity": "high",
                        "title": "fatal", "first_seen": time.time() - 100, "count": 1,
                        "ok_streak": 0, "status": "activa",
                    }},
                    "last_discover": time.time(),
                    "last_logs": time.time(),
                    "last_http": time.time(),
                    "http_domain": {},
                    "http_ok": {},
                },
            }
            problems = self.cycle(state, time.time())
            self.n.apply_alert_transitions(cfg, state, problems, time.time(), False)
            problems = self.cycle(state, time.time() + 1)
            self.n.apply_alert_transitions(cfg, state, problems, time.time() + 1, False)
            recovered = [m for m in sent if "RECUPERADO" in m or "recuper" in m.lower()]
            self.assertEqual(len(recovered), 0)
            self.assertTrue(state["web_health"].get("incidents"))
        finally:
            self.n.telegram = original

    def test_redirect_observability(self):
        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/":
                    self.send_response(301)
                    self.send_header("Location", "/ok")
                    self.end_headers()
                else:
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b"ok")

            def log_message(self, *args):
                return

        httpd = HTTPServer(("127.0.0.1", 0), H)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever)
        th.daemon = True
        th.start()
        try:
            r = self.n.web_health_http_probe(
                "http://127.0.0.1:{}/".format(port), timeout=3, allow={"127.0.0.1"}
            )
        finally:
            httpd.shutdown()
        print("REDIRECT", r)
        self.assertEqual(r["status"], 301)
        self.assertTrue(r.get("redirects"))

    def test_s3_preserves_web(self):
        # Aserción publicada del script original de regresión 1.5.3.
        self.n.write_json(self.n.STATE, {
            "web_health": {"x": 1},
            "acks": {"web_a": {"at": 1}},
            "alerts": {"web_a": {"message": "x"}, "s3_old": {"message": "s"}},
        })
        merged = self.n.persist_state({
            "web_health": {"x": 2},
            "alerts": {"s3_new": {"message": "n"}},
            "acks": {},
            "agent_version": self.n.VERSION,
        }, include_s3=True)
        got = merged
        self.assertEqual(got["web_health"], {"x": 1})
        self.assertIn("web_a", got["alerts"])
        self.assertIn("web_a", got["acks"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
