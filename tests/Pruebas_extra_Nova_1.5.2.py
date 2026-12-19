#!/usr/bin/env python3
"""Pruebas adicionales pedidas por la auditoría de Nova 1.5.1 para 1.5.2.

Uso:
  NOVA_AGENT=/ruta/obenus-nova.py python3 tests/Pruebas_extra_Nova_1.5.2.py
"""
from __future__ import print_function

import importlib.util
import os
import statistics
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_AGENT") or os.environ.get("NOVA_1_5_1") or (ROOT / "obenus-nova.py"))
D = "cuchilleriasimon.es"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_extra_152", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class ExtraAudit(unittest.TestCase):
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

    def base_state(self, domains=None):
        return {"web_health": {
            "baseline_done": True,
            "domains": domains or [{"name": D, "monitor": True, "logs": []}],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "incidents": {},
        }}

    def test_recovery_retries_after_send_failure(self):
        notifications = []
        fail_recovery = {"on": True}
        original = self.n.telegram

        def fake(cfg, message, html_mode=False):
            if fail_recovery["on"] and "RECUPERADO" in message:
                raise RuntimeError("telegram down")
            notifications.append(message)

        self.n.telegram = fake
        state = self.base_state()
        cfg = {"bot_token": "x", "chat_id": "1"}
        cfg.update(self.n.web_health_defaults())
        cfg["web_health_enabled"] = True
        original_probe = self.n.web_health_http_probe

        def fail(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": False, "status": 503, "final_status": 503, "error": "HTTP 503",
                    "error_class": "http_503", "origin": "servidor", "sample_ts": time.time()}

        def ok(url, timeout=8, error_patterns=None, **kwargs):
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor",
                    "sample_ts": time.time()}

        try:
            self.n.web_health_http_probe = fail
            for ts in (1000, 1001):
                p = self.cycle(state, ts, cfg, {"http": True})
                self.n.apply_alert_transitions(cfg, state, p, ts, False)
            key = next(iter(state["web_health"]["incidents"]))
            self.n.web_health_http_probe = ok
            for ts in (1002, 1003, 1004, 1005):
                p = self.cycle(state, ts, cfg, {"http": True})
                self.n.apply_alert_transitions(cfg, state, p, ts, False)
            self.assertIn(key, state.get("alerts") or {})
            fail_recovery["on"] = False
            p = self.cycle(state, 1006, cfg, {"http": True})
            self.n.apply_alert_transitions(cfg, state, p, 1006, False)
            recovered = [m for m in notifications if "RECUPERADO" in m]
            self.assertEqual(len(recovered), 1)
            self.assertNotIn(key, state.get("alerts") or {})
        finally:
            self.n.telegram = original
            self.n.web_health_http_probe = original_probe

    def test_admin_close_is_audited(self):
        key = self.n.web_health_incident_id("php_fatal", D, "")
        state = {"web_health": {"incidents": {key: {
            "id": key, "domain": D, "rule_id": "php_fatal", "title": "fatal", "status": "activa",
        }}}}
        self.assertTrue(self.n.web_health_admin_close(state, key, "revisado en laboratorio", "qa"))
        self.assertNotIn(key, state["web_health"]["incidents"])
        hist = state["web_health"]["history"][-1]
        self.assertEqual(hist["status"], "cerrada_admin")
        self.assertIn("laboratorio", hist["recovery_check"])
        self.assertNotIn(key, state["web_health"].get("verified_recoveries") or [])
        self.assertIn(key, state["web_health"].get("silent_clears") or [])

    def test_excluded_domain_does_not_open_from_stale_cache(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_exclude_domains"] = [D]
        state = self.base_state()
        state["web_health"]["last_http"] = time.time()
        state["web_health"]["http_fail"] = {D: 4}
        state["web_health"]["http_domain"] = {D: {"ok": False, "status": 503, "sample_ts": time.time()}}
        probs = self.cycle(state, time.time(), cfg, {})
        self.assertFalse(any(D in (state["web_health"].get("incidents") or {}).get(k, {}).get("domain", "") for k in probs))
        self.assertEqual(state["web_health"].get("incidents") or {}, {})

    def test_loopback_allowed_explicitly(self):
        self.assertFalse(self.n._wh_ip_blocked("127.0.0.1", {"127.0.0.1"}))

    def test_copytruncate_reads_new_content(self):
        log = self.td / "error_log"
        log.write_text("primero\nsegundo\n")
        _, cur, _ = self.n.web_health_read_incremental(str(log), {}, 4096, True)
        log.write_text("despues-truncate\n")
        lines, _, _ = self.n.web_health_read_incremental(str(log), cur, 4096, False)
        self.assertIn("despues-truncate", lines)

    def test_partial_baseline_does_not_skip_seen_file(self):
        a = self.td / "a.log"
        b = self.td / "b.log"
        a.write_text("viejo-a\n")
        b.write_text("viejo-b\n")
        state = {"web_health": {
            "baseline_done": False,
            "domains": [{"name": D, "monitor": True, "logs": [str(a), str(b)]}],
            "last_discover": time.time(),
            "last_http": time.time(),
            "last_logs": 0,
        }}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_max_seconds"] = 0.05
        cfg["web_health_max_log_bytes"] = 4096
        self.cycle(state, time.time(), cfg, {"logs": True})
        # Aunque la línea base no termine, un fichero ya visto debe conservar cursor.
        cursors = state["web_health"].get("cursors") or {}
        self.assertTrue(cursors)
        with a.open("a") as fh:
            fh.write("PHP Fatal error: nuevo\n")
        state["web_health"]["baseline_done"] = True
        probs = self.cycle(state, time.time() + 1, cfg, {"logs": True})
        self.assertTrue(any("php_fatal" in k for k in probs) or any(
            "Fatal" in str(rec) for rec in (state["web_health"].get("incidents") or {}).values()
        ))

    def test_nan_and_bad_regex_are_rejected(self):
        cfg = self.n.web_health_validate_config({
            "web_health_max_seconds": float("nan"),
            "web_health_http_timeout": float("inf"),
            "web_health_custom_rules": [{"id": "bad", "patterns": ["(a+)+$"], "severity": "high"}],
        })
        self.assertEqual(cfg["web_health_max_seconds"], self.n.web_health_defaults()["web_health_max_seconds"])
        rules = self.n.web_health_all_rules(cfg)
        self.assertFalse(any(r.get("id") == "bad" for r in rules))

    def test_hundred_domains_respect_budget(self):
        domains = [{"name": "d{}.example".format(i), "monitor": True, "logs": []} for i in range(120)]
        state = self.base_state(domains)
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_max_seconds"] = 0.2
        cfg["web_health_concurrency"] = 2
        original = self.n.web_health_http_probe

        def slow(url, timeout=8, error_patterns=None, **kwargs):
            time.sleep(0.03)
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor", "sample_ts": time.time()}

        self.n.web_health_http_probe = slow
        start = time.monotonic()
        try:
            self.cycle(state, time.time(), cfg, {"http": True})
        finally:
            self.n.web_health_http_probe = original
        elapsed = time.monotonic() - start
        print("LOAD120", elapsed, "endpoints", len((state["web_health"].get("http_endpoints") or {})))
        self.assertLess(elapsed, 0.8)

    def test_probe_latency_percentiles(self):
        samples = []
        original = self.n.web_health_http_probe

        def fast(url, timeout=8, error_patterns=None, **kwargs):
            time.sleep(0.001)
            return {"ok": True, "status": 200, "final_status": 200, "origin": "servidor", "sample_ts": time.time()}

        state = self.base_state([{"name": "p{}.example".format(i), "monitor": True, "logs": []} for i in range(8)])
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        self.n.web_health_http_probe = fast
        try:
            for i in range(12):
                t0 = time.monotonic()
                self.cycle(state, 3000 + i, cfg, {"http": True})
                samples.append(time.monotonic() - t0)
        finally:
            self.n.web_health_http_probe = original
        samples.sort()
        def pct(p):
            idx = min(len(samples) - 1, int(round((p / 100.0) * (len(samples) - 1))))
            return samples[idx]
        print("P50 {:.4f} P95 {:.4f} P99 {:.4f}".format(pct(50), pct(95), pct(99)))
        self.assertLess(pct(95), 1.0)

    def test_apache_timestamp_uses_local_time(self):
        line = "[Sat Dec 19 08:08:22.008539 2026] [proxy_fcgi:error] AH01075: Error dispatching request"
        parsed = self.n._wh_parse_log_ts(line, 123)
        local = time.mktime((2026, 12, 19, 8, 8, 22, 0, 0, -1))
        self.assertAlmostEqual(parsed, local, delta=1)

    def test_warn_bucket_ignores_future_stamps(self):
        state = self.base_state()
        state["web_health"]["warn_buckets"] = {D: [time.time() + 3600] * 25}
        state["web_health"]["event_buf"] = []
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        problems = self.cycle(state, time.time(), cfg, {})
        self.assertFalse(any("php_warning" in key for key in problems))
        self.assertEqual((state["web_health"].get("warn_buckets") or {}).get(D) or [], [])

    def test_php_warning_recovers_when_window_drops(self):
        iid = self.n.web_health_incident_id("php_warning", D, "")
        log = self.td / "error_log"
        log.write_text("ok\n")
        st = log.stat()
        state = self.base_state()
        state["alerts"] = {iid: {"message": "avisos", "count": 3, "notified": True, "since": "x", "normal": 0}}
        state["web_health"]["domains"] = [{"name": D, "monitor": True, "logs": [str(log)]}]
        state["web_health"]["cursors"] = {str(log): {
            "ino": st.st_ino, "pos": st.st_size, "size": st.st_size, "dev": getattr(st, "st_dev", 0),
        }}
        state["web_health"]["incidents"] = {iid: {
            "id": iid, "domain": D, "rule_id": "php_warning", "severity": "medium",
            "title": "PHP registró avisos repetidos", "what": "avisos", "count": 4, "ok_streak": 0,
        }}
        state["web_health"]["warn_buckets"] = {D: [time.time() - 10]}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_php_warn_threshold"] = 20
        now = time.time()
        self.cycle(state, now, cfg, {"logs": True})
        self.cycle(state, now + 1, cfg, {"logs": True})
        self.assertNotIn(iid, state["web_health"].get("incidents") or {})
        self.assertIn(iid, state["web_health"].get("verified_recoveries") or [])

    def test_php_warning_is_not_notice_or_null(self):
        rules = self.n.web_health_all_rules({})
        line = "AH01071: Got error 'PHP message: PHP Warning: Undefined variable $post in x.php'"
        ids = [h.get("id") for h in self.n.web_health_classify_event(line, rules, "error_log")]
        self.assertIn("php_warning", ids)
        self.assertNotIn("php_notice", ids)
        self.assertNotIn("php_null", ids)

    def test_primary_script_unknown_is_not_php_outage(self):
        rules = self.n.web_health_all_rules({})
        line = "AH01071: Got error 'Primary script unknown'"
        ids = [h.get("id") for h in self.n.web_health_classify_event(line, rules, "error_log")]
        self.assertNotIn("ah01071", ids)
        old = [{
            "ts": time.time(),
            "domain": D,
            "line": line,
            "rule_ids": ["ah01071"],
            "rules": {},
            "component": "",
        }]
        inc = self.n.web_health_correlate(old, 300, {})
        self.assertFalse(any(x.get("rule_id") == "ah01071" for x in inc))

    def test_expected_403_closes_without_recovery_alert(self):
        iid = self.n.web_health_incident_id("http_local", D, "")
        state = self.base_state()
        state["alerts"] = {iid: {"message": "403", "count": 3, "notified": True, "since": "x"}}
        state["web_health"]["incidents"] = {iid: {
            "id": iid, "domain": D, "rule_id": "http_local", "severity": "high",
            "title": "La web no responde", "what": "falló: la respuesta fue HTTP 403",
            "evidence": ["403"], "count": 2,
        }}
        state["web_health"]["http_domain"] = {D: {"ok": False, "status": 403, "final_status": 403, "protected": True}}
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_auth_ok_domains"] = [D]
        original = self.n.web_health_http_probe
        self.n.web_health_http_probe = lambda *a, **k: {
            "ok": False, "status": 403, "final_status": 403, "protected": True,
            "origin": "servidor", "sample_ts": time.time(),
        }
        try:
            problems = self.cycle(state, time.time(), cfg, {"http": True})
        finally:
            self.n.web_health_http_probe = original
        self.assertNotIn(iid, problems)
        self.assertNotIn(iid, state["web_health"].get("incidents") or {})
        self.assertIn(iid, state["web_health"].get("silent_clears") or [])
        self.n.apply_alert_transitions(cfg, state, problems, time.time(), False)
        self.assertNotIn(iid, state.get("alerts") or {})
        self.assertFalse(any(h.get("id") == iid and h.get("status") == "resuelta" for h in state["web_health"].get("history") or []))

    def test_postfix_starttls_is_not_web_tls(self):
        rules = self.n.web_health_all_rules({})
        line = "Dec 19 09:33:43 server postfix/smtpd[1]: lost connection after STARTTLS from unknown[192.0.2.10]"
        hits = self.n.web_health_classify_event(line, rules, "/var/log/syslog")
        self.assertFalse(any(h.get("id") == "http_tls" for h in hits))

    def test_event_buffer_is_json_serializable(self):
        import json
        log = self.td / "error_log"
        log.write_text("PHP Warning: sample\n")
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
        self.cycle(state, time.time(), cfg, {"logs": True})
        json.dumps(state)

    def test_cursor_has_no_raw_partial_after_persist_shape(self):
        log = self.td / "error_log"
        log.write_text("token=synthetic_secret")
        _, cur, _ = self.n.web_health_read_incremental(
            str(log), {"ino": log.stat().st_ino, "pos": 0, "size": 0, "dev": getattr(log.stat(), "st_dev", 0)},
            4096, False,
        )
        self.assertEqual(cur.get("partial"), "")
        self.assertNotIn("synthetic_secret", str(cur))


if __name__ == "__main__":
    unittest.main(verbosity=2)
