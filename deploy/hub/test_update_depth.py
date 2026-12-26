"""Safety checks for the private Hub timer. No Docker daemon required."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import update_depth as updater


class DepthUpdateTest(unittest.TestCase):
    def setUp(self):
        self.meta = {"id": updater.APP, "version": "2.3.0", "status": "published"}
        self.image = updater.REGISTRY + "2.3.0@sha256:" + "c" * 64
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.jobs = self.root / "assets/jobs"
        self.jobs.mkdir(parents=True)

    def test_only_new_stable_installed_version(self):
        self.assertEqual(updater.release(self.meta, self.image, (2, 2, 0)), (2, 3, 0))
        for version in ("2.1.0", "2.3.0-rc1", "02.3.0", "latest", None):
            self.assertIsNone(updater.release(dict(self.meta, version=version), self.image, ()))
        for status in ("quarantined", "draft", None):
            self.assertIsNone(updater.release(dict(self.meta, status=status), self.image, ()))
        for previous in ((2, 3, 0), (3, 0, 0)):
            self.assertIsNone(updater.release(self.meta, self.image, previous))

    def test_release_identity_and_digest_required(self):
        for source in (self.image[:-1], self.image.split("@")[0],
                       self.image.replace("ghcr.io", "other.example"),
                       self.image.replace("2.3.0", "3.0.0")):
            with self.assertRaises(ValueError):
                updater.release(self.meta, source, ())
        with self.assertRaises(ValueError):
            updater.release(dict(self.meta, id="other"), self.image, ())

    def test_active_or_unreadable_job_defers_replacement(self):
        path = self.jobs / "x.json"
        for data in ('{"status":"running"}', '{"status":"queued"}', "{"):
            path.write_text(data)
            with self.assertRaises((RuntimeError, ValueError)):
                updater.ready(self.root)
        path.write_text(json.dumps({"status": "done"}))
        updater.ready(self.root)

    @patch.object(updater, "docker")
    def test_busy_after_preflight_reverts_tag_without_stopping_services(self, docker):
        (self.jobs / "active.json").write_text('{"status":"running"}')
        with self.assertRaisesRegex(RuntimeError, "active"):
            updater.replace([(["compose"], "server", self.root)], "new", "old")
        self.assertEqual(docker.call_args.args, ("tag", "old", updater.TAG))
        self.assertFalse(any("up" in c.args for c in docker.call_args_list))

    @patch.object(updater, "docker")
    def test_unhealthy_second_server_restores_both_without_viewer_or_dependencies(self, docker):
        current, changes = "old", []

        def simulate(*args):
            nonlocal current
            if args[0] == "tag" and args[2] == updater.TAG:
                current = args[1]
            elif "up" in args:
                self.assertIn("--no-deps", args)
                self.assertIn("--wait", args)
                self.assertEqual(args[args.index("--pull") + 1], "never")
                changes.append((args[-1], current))
            elif "ps" in args:
                return args[-1]
            elif args[0] == "inspect":
                if current == "new" and args[-1] == "photo-engine":
                    return "new unhealthy"
                return current + " healthy"

        docker.side_effect = simulate
        plans = [(["compose"], name, self.root) for name in ("server", "photo-engine")]
        with self.assertRaisesRegex(RuntimeError, "unhealthy"):
            updater.replace(plans, "new", "old")
        self.assertEqual(changes, [("server", "new"), ("photo-engine", "new"),
                                   ("photo-engine", "old"), ("server", "old")])
        self.assertEqual(docker.call_args_list[0].args, ("tag", "old", updater.PREVIOUS))

    @patch.object(updater, "docker")
    def test_probe_is_offline_and_excludes_secrets(self, docker):
        (self.root / "models/hub").mkdir(parents=True)
        docker.return_value = "offline probe"
        with patch.object(updater, "DATA", self.root):
            updater.probe("candidate", {"HF_HUB_OFFLINE": "1", "HF_TOKEN": "private"})
        args = docker.call_args.args
        self.assertIn("--read-only", args)
        self.assertEqual(args[args.index("--network") + 1], "none")
        self.assertTrue(args[args.index("-v") + 1].endswith(":/models:ro"))
        self.assertNotIn("HF_TOKEN=private", args)


if __name__ == "__main__":
    unittest.main()
