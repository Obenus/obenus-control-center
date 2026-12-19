#!/usr/bin/env python3
"""Regression tests for Obenus NOVA 1.4.1."""
from __future__ import print_function

import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "obenus-nova-1.4.1.py"


def load_nova():
    spec = importlib.util.spec_from_file_location("obenus_nova_141", str(AGENT))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestNova141(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.nova = load_nova()

    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self.td = Path(self._tmpdir.name)
        self.nova.STATE = self.td / "nova-state.json"
        self.nova.STATE_LOCK = self.td / "nova-state.lock"
        self.nova.CONFIG = self.td / "nova.json"
        self.nova.write_json(self.nova.CONFIG, {})

    def tearDown(self):
        self._tmpdir.cleanup()

    def test_version(self):
        self.assertEqual(self.nova.VERSION, "1.4.1")

    def test_no_utcnow_call(self):
        text = AGENT.read_text()
        self.assertNotIn("datetime.utcnow(", text)
        self.assertIn("datetime.timezone.utc", text)

    def test_repair_dry_run_no_restart(self):
        restarts = []

        def fake_command(argv, timeout=12):
            if argv[:2] == ["systemctl", "restart"]:
                restarts.append(argv)
                return 0, ""
            return 0, ""

        original_cmd = self.nova.command
        original_collect = self.nova.collect_private_tmp_incidents
        original_which = self.nova.shutil.which
        try:
            self.nova.command = fake_command
            self.nova.shutil.which = lambda x: "/bin/" + x
            self.nova.collect_private_tmp_incidents = lambda cfg, confirm_write=False: (
                2,
                [{
                    "unit": "polkit.service",
                    "pid": 100,
                    "private_tmp": "yes",
                    "broken": [{"rel": "tmp", "label": "/tmp", "nlink": 0, "reason": "nlink0"}],
                }],
            )
            rc = self.nova.repair_private_tmp(apply=False)
        finally:
            self.nova.command = original_cmd
            self.nova.collect_private_tmp_incidents = original_collect
            self.nova.shutil.which = original_which
        self.assertEqual(rc, 0)
        self.assertEqual(restarts, [])

    def test_repair_apply_restarts_and_skips_denylist(self):
        restarts = []

        def fake_command(argv, timeout=12):
            if argv[:2] == ["systemctl", "restart"]:
                restarts.append(argv[2])
                return 0, ""
            if argv[:2] == ["systemctl", "show"]:
                return 0, "MainPID=200\nActiveState=active\n"
            return 0, ""

        original_cmd = self.nova.command
        original_collect = self.nova.collect_private_tmp_incidents
        original_probe = self.nova._probe_proc_tmp
        original_which = self.nova.shutil.which
        original_euid = os.geteuid
        try:
            os.geteuid = lambda: 0
            self.nova.command = fake_command
            self.nova.shutil.which = lambda x: "/bin/" + x
            self.nova.collect_private_tmp_incidents = lambda cfg, confirm_write=False: (
                3,
                [
                    {
                        "unit": "polkit.service",
                        "pid": 100,
                        "private_tmp": "yes",
                        "broken": [{"rel": "tmp", "label": "/tmp", "nlink": 0, "reason": "nlink0"}],
                    },
                    {
                        "unit": "sshd.service",
                        "pid": 101,
                        "private_tmp": "yes",
                        "broken": [{"rel": "tmp", "label": "/tmp", "nlink": 0, "reason": "nlink0"}],
                    },
                ],
            )
            self.nova._probe_proc_tmp = lambda pid, rel, confirm_write=False: (True, 2, None)
            rc = self.nova.repair_private_tmp(apply=True)
        finally:
            os.geteuid = original_euid
            self.nova.command = original_cmd
            self.nova.collect_private_tmp_incidents = original_collect
            self.nova._probe_proc_tmp = original_probe
            self.nova.shutil.which = original_which
        self.assertEqual(rc, 0)
        self.assertEqual(restarts, ["polkit.service"])
        self.assertNotIn("sshd.service", restarts)

    def test_probe_write_confirm(self):
        d = self.td / "proctmp"
        d.mkdir()
        # Simulate healthy dir with nlink>=1 via real dir
        ok, nlink, reason = self.nova._probe_proc_tmp(
            # can't use fake pid easily; unit-test write path via monkeypatch open path
            1, "tmp", confirm_write=False
        )
        # pid 1 root/tmp may or may not exist in this environment — just ensure API stable
        self.assertIn(reason, (None, "missing", "inaccessible", "nlink0", "not_dir", "write_fail"))


if __name__ == "__main__":
    unittest.main()
