#!/usr/bin/env python3
"""Cierre de dominios eliminados y espera durante la actualización de un contenedor."""
from __future__ import print_function

import importlib.util
import os
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = Path(os.environ.get("NOVA_UNDER_TEST") or (ROOT / "obenus-nova.py"))
LIVE = "sanipiel.es"
GONE = "stock.sanipiel.es"
APP = "nexora.obenus.com"


def load_nova():
    spec = importlib.util.spec_from_file_location("nova_1514", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class DomainRemovalAndUpdate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.n = load_nova()

    def cfg(self):
        cfg = self.n.web_health_defaults()
        cfg["web_health_enabled"] = True
        cfg["web_health_http_fail_confirm"] = 2
        cfg["web_health_http_recover_confirm"] = 2
        cfg["web_health_update_grace_seconds"] = 900
        return cfg

    def run_cycle(self, state, now, domains, failing=(), force=None, inspector=None, discover=None):
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = message

        def probe(url, timeout=8, error_patterns=None, **kwargs):
            bad = any(name in url for name in failing)
            return {
                "ok": not bad,
                "status": None if bad else 200,
                "final_status": None if bad else 200,
                "error": "Connection refused" if bad else None,
                "error_class": "http" if bad else None,
                "origin": "servidor",
                "sample_ts": now,
                "protected": False,
                "complete": True,
            }

        original_probe = self.n.web_health_http_probe
        original_discover = self.n.discover_plesk_web_domains
        original_grace = self.n.web_health_grace_domains
        self.n.web_health_http_probe = probe
        if discover is not None:
            self.n.discover_plesk_web_domains = discover
        if inspector is not None:
            def grace(cfg, names, when, inspector=None):
                return original_grace(cfg, names, when, inspector=inspector)
            self.n.web_health_grace_domains = lambda cfg, names, when, deadline=None: original_grace(
                cfg, names, when, inspector=inspector, deadline=deadline
            )
        try:
            self.n.run_web_health(
                self.cfg(), state, problem, {},
                now=now, force=force or {"http": True, "logs": True},
            )
        finally:
            self.n.web_health_http_probe = original_probe
            self.n.discover_plesk_web_domains = original_discover
            self.n.web_health_grace_domains = original_grace
        return problems

    def state_with(self, names, incidents=None):
        return {"web_health": {
            "baseline_done": True,
            "discover_complete": True,
            "domains": [{"name": name, "monitor": True, "logs": []} for name in names],
            "last_discover": time.time(),
            "last_logs": time.time(),
            "last_http": 0,
            "incidents": incidents or {},
        }}

    def test_removed_domain_closes_without_recovery(self):
        iid = self.n.web_health_incident_id("http_local", GONE, "")
        state = self.state_with([LIVE, GONE], {
            iid: {
                "id": iid, "domain": GONE, "rule_id": "http_local",
                "title": "caida", "severity": "high", "status": "activa", "count": 3,
            }
        })

        def discover(cfg, runner=None):
            return [{"name": LIVE, "monitor": True, "logs": [], "status": "0"}]

        problems = self.run_cycle(
            state, 2000, [LIVE], force={"discover": True, "http": True, "logs": True},
            discover=discover,
        )
        self.assertNotIn(iid, state["web_health"]["incidents"])
        self.assertIn(iid, state["web_health"]["domain_closes"])
        hist = state["web_health"]["history"][-1]
        self.assertEqual(hist["close_kind"], "domain_removed")
        self.assertNotIn(iid, problems)
        text = self.n.web_health_format_alert(hist, recovered=True)
        self.assertIn("DOMINIO ELIMINADO", text)
        self.assertNotIn("SERVICIO RECUPERADO", text)

    def test_failed_discovery_does_not_close(self):
        iid = self.n.web_health_incident_id("http_local", GONE, "")
        state = self.state_with([LIVE, GONE], {
            iid: {
                "id": iid, "domain": GONE, "rule_id": "http_local",
                "title": "caida", "severity": "high", "status": "activa", "count": 1,
            }
        })

        def discover(cfg, runner=None):
            return [{"discovery_error": True, "monitor": False, "name": "", "skip_reason": "fallo"}]

        self.run_cycle(
            state, 2100, [LIVE, GONE],
            force={"discover": True, "http": True, "logs": True},
            discover=discover,
        )
        self.assertIn(iid, state["web_health"]["incidents"])
        self.assertFalse(state["web_health"].get("discover_complete"))

    def test_truncated_discovery_does_not_close(self):
        iid = self.n.web_health_incident_id("http_local", GONE, "")
        state = self.state_with([LIVE, GONE], {
            iid: {
                "id": iid, "domain": GONE, "rule_id": "http_local",
                "title": "caida", "severity": "high", "status": "activa", "count": 1,
            }
        })

        def discover(cfg, runner=None):
            return [{"name": LIVE, "monitor": True, "logs": [], "status": "0"}]

        cfg_holder = self.cfg()
        cfg_holder["web_health_max_domains"] = 1
        problems = {}

        def problem(key, message, threshold=2):
            problems[key] = message

        original = self.n.discover_plesk_web_domains
        self.n.discover_plesk_web_domains = discover
        try:
            self.n.run_web_health(
                cfg_holder, state, problem, {},
                now=2200, force={"discover": True, "logs": True},
            )
        finally:
            self.n.discover_plesk_web_domains = original
        self.assertIn(iid, state["web_health"]["incidents"])
        self.assertFalse(state["web_health"].get("discover_complete"))

    def test_multi_domain_drops_removed_name(self):
        state = self.state_with([LIVE, GONE, APP], {
            "web_multi_domain_down": {
                "id": "web_multi_domain_down",
                "domain": "{},{},{}".format(GONE, LIVE, APP),
                "affected": [GONE, LIVE, APP],
                "rule_id": "multi_domain",
                "title": "varios",
                "severity": "high",
                "status": "activa",
                "count": 4,
            }
        })

        def discover(cfg, runner=None):
            return [
                {"name": LIVE, "monitor": True, "logs": [], "status": "0"},
                {"name": APP, "monitor": True, "logs": [], "status": "0"},
            ]

        self.run_cycle(
            state, 2300, [LIVE, APP],
            force={"discover": True, "logs": True},
            discover=discover,
        )
        rec = state["web_health"]["incidents"]["web_multi_domain_down"]
        self.assertEqual(rec["affected"], [LIVE, APP])
        self.assertNotIn(GONE, rec["domain"])

    def test_recent_container_holds_connection_failure(self):
        state = self.state_with([APP])
        now = 5000

        def inspector(name):
            return {
                "name": name, "present": True, "id": "abc",
                "status": "running", "started": now - 30, "created": now - 30,
            }

        original_map = self.n.web_health_domain_container
        self.n.web_health_domain_container = lambda domain, cfg, known=None: "nexora" if domain == APP else ""
        try:
            problems = {}
            for offset in (0, 300):
                problems = self.run_cycle(
                    state, now + offset, [APP], failing=(APP,),
                    inspector=inspector,
                )
        finally:
            self.n.web_health_domain_container = original_map
        self.assertFalse(any(key.startswith("web_http_local_") for key in problems))
        self.assertEqual(int((state["web_health"].get("http_fail") or {}).get(APP) or 0), 0)

    def test_after_grace_connection_failure_alerts(self):
        state = self.state_with([APP])
        now = 8000

        def inspector(name):
            return {
                "name": name, "present": True, "id": "abc",
                "status": "running", "started": now - 1200, "created": now - 1200,
            }

        original_map = self.n.web_health_domain_container
        self.n.web_health_domain_container = lambda domain, cfg, known=None: "nexora" if domain == APP else ""
        try:
            self.run_cycle(state, now, [APP], failing=(APP,), inspector=inspector)
            problems = self.run_cycle(state, now + 300, [APP], failing=(APP,), inspector=inspector)
        finally:
            self.n.web_health_domain_container = original_map
        self.assertTrue(any(key.startswith("web_http_local_") for key in problems))

    def test_upstream_timeout_recovers_when_homepage_ok(self):
        iid = "web_upstream_timeout_nexora"
        state = self.state_with([APP], {
            iid: {
                "id": iid, "domain": APP, "rule_id": "upstream_timeout",
                "title": "proxy", "severity": "high", "status": "sin_evidencia_nueva",
                "count": 1, "ok_streak": 0,
            }
        })
        self.run_cycle(state, 9000, [APP], failing=())
        self.run_cycle(state, 9300, [APP], failing=())
        self.assertNotIn(iid, state["web_health"]["incidents"])
        self.assertIn(iid, state["web_health"]["verified_recoveries"])


if __name__ == "__main__":
    unittest.main()
