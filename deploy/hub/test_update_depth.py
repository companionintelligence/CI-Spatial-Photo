"""Safety checks for the private Hub timer. No Docker daemon required."""
import argparse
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
        self.stamp = self.root / "release.json"
        self.old = dict(image="old", viewer="before", model="1" * 40)
        self.new = dict(image="new", viewer="after", model="2" * 40)
        self.plans = [updater.Target(["compose"], server, viewer, self.root) for server, viewer in
                      (("server", "viewer"), ("photo-engine", "photo"))]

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
            updater.replace(self.plans, self.new, self.old, self.stamp, {})
        docker.assert_not_called()

    @patch.object(updater.model_cache, "select")
    @patch.object(updater.model_cache, "current", side_effect=["1" * 40, "2" * 40])
    @patch.object(updater, "docker")
    def test_unhealthy_second_viewer_restores_servers_model_and_viewers(self, docker, current, select):
        tags, changes = {}, []

        def simulate(*args):
            if args[0] == "tag":
                tags[args[2]] = args[1]
            elif "up" in args:
                self.assertIn("--no-deps", args)
                self.assertIn("--wait", args)
                self.assertEqual(args[args.index("--pull") + 1], "never")
                changes.append(args[-1])
            elif "ps" in args:
                return args[-1]
            elif args[0] == "inspect":
                name = args[-1]
                value = tags[updater.TAG if name in ("server", "photo-engine") else updater.VIEWER]
                if name == "photo" and value == "after":
                    return "after unhealthy"
                return value + " healthy"

        docker.side_effect = simulate
        with self.assertRaisesRegex(RuntimeError, "unhealthy"):
            updater.replace(self.plans, self.new, self.old, self.stamp, {})
        forward = ["server", "photo-engine", "viewer", "photo"]
        self.assertEqual(changes, forward + forward[::-1])
        self.assertEqual([c.args[1] for c in select.call_args_list], ["2" * 40, "1" * 40])
        self.assertEqual(tags[updater.TAG], "old")
        self.assertEqual(tags[updater.VIEWER], "before")
        self.assertFalse(self.stamp.exists())
        self.assertFalse((self.root / "pending.json").exists())

    @patch.object(updater, "docker")
    @patch.object(updater, "select")
    @patch.object(updater.Target, "activate", autospec=True)
    def test_model_only_restarts_only_processors(self, activate, select, docker):
        new = dict(self.old, model="3" * 40)
        updater.replace(self.plans, new, self.old, self.stamp, new)
        self.assertEqual([c.args[1] for c in activate.call_args_list], ["image", "image"])
        self.assertEqual(json.loads(self.stamp.read_text()), new)

    def test_rollback_retains_watermark_and_holds_bad_model(self):
        args = argparse.Namespace(rollback=True)
        old, record = updater.choose(args, {**self.new, "previous": self.old, "version": [2, 3, 0]},
                                     self.new, self.meta, {})
        self.assertEqual(old, self.old)
        self.assertEqual(record["held"], self.new["model"])
        self.assertEqual(record["version"], (2, 3, 0))

    def test_manual_change_prevents_stale_rollback(self):
        args = argparse.Namespace(rollback=True)
        state = {**self.new, "previous": self.old}
        with self.assertRaisesRegex(ValueError, "changed"):
            updater.choose(args, state, dict(self.new, viewer="custom"), self.meta, {})

    @patch.object(updater, "select")
    @patch.object(updater.Target, "activate", autospec=True)
    def test_recovery_keeps_journal_until_all_services_are_healthy(self, activate, select):
        pending = self.root / "pending.json"
        updater.write(pending, {"old": self.old, "record": self.new})
        interrupted = [(plan, key) for key in ("viewer", "image") for plan in self.plans]
        activate.side_effect = [RuntimeError("unhealthy"), None, None, None]
        with self.assertRaisesRegex(RuntimeError, "Recovery"):
            updater.restore(self.old, interrupted, pending)
        self.assertTrue(pending.exists())
        self.assertEqual(activate.call_count, 4)
        activate.side_effect = None
        updater.restore(self.old, interrupted, pending)
        self.assertFalse(pending.exists())
        select.assert_called_with(self.old)

    @patch.object(updater, "docker")
    def test_invalid_viewer_ref_rejected_before_any_pull(self, docker):
        args = argparse.Namespace(rollback=False, fetch_installed=True)
        for image in [self.image, "latest", self.image.replace("server", "viewer").replace("2.3.0", "2.4.1")]:
            services = {updater.SERVER: {"image": self.image}, updater.APP: {"image": image}}
            with self.assertRaises(ValueError):
                updater.choose(args, {}, self.old, self.meta, services)
        docker.assert_not_called()

    @patch.object(updater, "docker")
    def test_viewer_mode_and_tracker_enforced(self, docker):
        for mode, tracker in [("prompt", True), ("external", True), ("same-origin", False)]:
            docker.return_value = json.dumps(dict(schema=1, mode=mode, localTracker=tracker))
            with self.assertRaises(ValueError):
                updater.viewer.probe(docker, "test", True)
        self.assertIn(updater.viewer.TRACKER, docker.call_args.args[-1])
        docker.return_value = ""
        with self.assertRaises(ValueError):
            updater.viewer.probe(docker, "test", True)
        updater.viewer.probe(docker, "test", True, legacy=True)

    @patch.object(updater.model_cache, "stage", side_effect=TimeoutError)
    def test_offline_keeps_current(self, stage):
        args = argparse.Namespace(rollback=False, follow_model=True)
        candidate, _ = updater.choose(args, {}, self.old, dict(self.meta, version="2.1.0"),
                                       {updater.SERVER: {"image": "ignored"}})
        self.assertEqual(candidate, self.old)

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
