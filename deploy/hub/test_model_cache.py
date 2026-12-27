import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import model_cache as cache


class ModelUpdateTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.live = self.root / "models"
        self.old = "a" * 40
        self.new = "b" * 40
        (self.live / cache.CACHE / "refs").mkdir(parents=True)
        cache.select(self.live, self.old)
        self.snapshot = self.live / cache.CACHE / "snapshots" / self.new
        self.snapshot.parent.mkdir()
        self.payload = {
            "config.json": json.dumps({"model_type": "depth_anything",
                                       "architectures": ["DepthAnythingForDepthEstimation"]}).encode(),
            "preprocessor_config.json": b'{"image_processor_type":"DPTImageProcessor"}',
            cache.WEIGHTS: b"example weights",
        }
        self.info = {"id": cache.MODEL, "sha": self.new, "siblings": [{"rfilename": "unsafe.py"}]}
        for name, data in self.payload.items():
            blob = f"blob {len(data)}\0".encode() + data
            self.info["siblings"].append({"rfilename": name, "size": len(data),
                                         "blobId": hashlib.sha1(blob, usedforsecurity=False).hexdigest(),
                                         "lfs": {"sha256": hashlib.sha256(data).hexdigest()}})
        mock = patch.object(cache, "fetch", self.fetch)
        mock.start()
        self.addCleanup(mock.stop)

    def fetch(self, url, limit):
        if url == cache.API:
            return json.dumps(self.info).encode()
        base = f"https://huggingface.co/{cache.MODEL}/resolve/{self.new}/"
        self.assertTrue(url.startswith(base))
        return self.payload[url.removeprefix(base)]

    def test_only_expected_files_are_staged_and_ref_is_unchanged(self):
        revision = cache.stage(self.live)
        self.assertEqual(set(self.payload), {p.name for p in self.snapshot.iterdir()})
        isolated = self.root / "probe"
        cache.isolated(self.live, revision, isolated)
        self.assertEqual(cache.current(isolated), self.new)
        self.assertEqual(cache.current(self.live), self.old)
        self.assertEqual(cache.stage(self.live, held=self.new), self.old)

    def test_corruption_leaves_no_partial_snapshot(self):
        for name, data in self.payload.items():
            self.payload[name] = b"!" * len(data)
            with self.assertRaisesRegex(ValueError, "mismatch"):
                cache.stage(self.live)
            self.assertEqual(list(self.snapshot.parent.iterdir()), [])
            self.assertEqual(cache.current(self.live), self.old)
            self.payload[name] = data

    def test_cache_hit_still_requires_integrity(self):
        cache.stage(self.live)
        (self.snapshot / cache.WEIGHTS).write_bytes(b"!" * len(self.payload[cache.WEIGHTS]))
        with self.assertRaisesRegex(ValueError, "mismatch"):
            cache.stage(self.live)

    def test_metadata_and_paths_are_bounded(self):
        for key, value in (("id", "other/repo"), ("sha", "../main")):
            with patch.dict(self.info, {key: value}), self.assertRaises(ValueError):
                cache.stage(self.live)
        self.info["siblings"][-1]["size"] = 1 << 31
        with self.assertRaisesRegex(ValueError, "size"):
            cache.stage(self.live)
        self.assertFalse(self.snapshot.exists())

    def test_dynamic_code_is_not_supported(self):
        cache.stage(self.live)
        path = self.snapshot / "config.json"
        path.write_text(json.dumps(dict(json.loads(path.read_text()), auto_map={})))
        with self.assertRaisesRegex(ValueError, "Incompatible"):
            cache.compatible(self.snapshot)
