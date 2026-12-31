"""Regression tests for the optional depth layer. Never download weights in CI."""

import json
import struct

import numpy as np
import pytest
from PIL import Image

from app.config import Settings
from app.engines import background
from app.engines.depth_backend import DepthPrediction, build_depth_asset
from app.models import Asset, JobInput
from app.plywriter import depth_to_gaussian_cloud
from app.storage import Store


@pytest.fixture
def scene(tmp_path, monkeypatch):
    monkeypatch.setenv("PTM_NO_DOWNLOAD", "1")
    settings = Settings(model_weights_dir=tmp_path, depth_max_points=100_000)
    path = tmp_path / "dark.png"
    pixels = np.zeros((72, 120, 3), dtype=np.uint8)
    pixels[14:58, 40:80] = [255, 80, 40]
    Image.fromarray(pixels).save(path)
    depth = np.full((72, 120), 6, dtype=np.float32)
    depth[14:58, 40:80] = 1
    return path, pixels, depth, settings


@pytest.fixture
def generator(monkeypatch):
    calls = []

    def predict(rgb, mask, settings):
        calls.append(mask)
        return np.full_like(rgb, 127)

    monkeypatch.setattr(background, "_predict", predict)
    return calls


def test_default_no_inference_and_flat_inpaint_does_not_invent_pixels(scene, generator, tmp_path):
    source, _, z, config = scene
    assert JobInput(owner="me", source_type="image").background_fill == "off"
    assert background.make_background(source, z, "off", config, tmp_path) == (None, None)
    layer, info = background.make_background(source, z * 0 + 1, "inpaint", config, tmp_path)
    assert layer is None and info.status == "no_gaps" and not generator


def test_near_side_only_black_preserved_and_no_border(scene, generator, tmp_path):
    source, pixels, z, config = scene
    layer, info = background.make_background(source, z, "inpaint", config, tmp_path)
    mask, = generator
    assert info.hidden_pixels == mask.sum() > 0 and info.border_pixels == 0
    assert mask[36, 40] and not mask[36, 60] and not mask[36, 10]
    np.testing.assert_array_equal(layer.rgb[~mask], pixels[~mask])
    assert layer.depth[36, 40] > 6 and (layer.depth > z).all()
    original = depth_to_gaussian_cloud(pixels, z)
    completed = depth_to_gaussian_cloud(pixels, z, background=layer)
    for a, b in zip(original, completed):
        np.testing.assert_array_equal(a, b[:len(a)])


def test_outpaint_keeps_camera_and_budget_and_attaches_private_mask(scene, generator, tmp_path):
    source, _, z, config = scene
    config.depth_max_points = 8500
    prediction = DepthPrediction(z, "metric", 240.0)
    front = build_depth_asset(source, prediction, "test", tmp_path, config, None)
    result = build_depth_asset(source, prediction, "test", tmp_path, config, None, background_fill="extend")
    assert result.depth_camera == front.depth_camera
    assert result.background_fill.status == "generated" and result.background_fill.border_pixels > 0
    assert len(generator) == 1 and generator[0][0].all() and generator[0][:, -1].all()
    data = result.master_path.read_bytes().split(b"end_header\n")[1]
    points = np.frombuffer(data, "<f4").reshape(-1, 17)
    d = result.depth_camera.distance
    assert np.isfinite(points).all() and len(points) <= config.depth_max_points
    assert np.max(points[:, 0] / (1 - points[:, 2] / d)) > result.depth_camera.aspect * 1.1
    store = Store(tmp_path / "assets")
    asset = store.persist_asset(Asset(asset_id="a_test", owner="me", kind="splat", engine="depth-image",
                                      source_type="image", background_fill=result.background_fill), result)
    assert set(asset.formats) == {"glb", "ply"}
    assert (store.asset_dir("a_test") / "background-mask.png").is_file()
    assert json.loads((store.asset_dir("a_test") / "metadata.json").read_text())["background_fill"]["model"] == "big-lama"


def test_mesh_large_indices_and_separate_rear_topology(tmp_path, generator):
    src = tmp_path / "square.png"
    Image.new("RGB", (512, 512)).save(src)
    depth = np.ones((512, 512), dtype=np.float32)
    result = build_depth_asset(src, DepthPrediction(depth, "metric"), "test", tmp_path,
                               Settings(), None, background_fill="extend")
    buf = result.extra_files["glb"].read_bytes()
    size = struct.unpack_from("<I", buf, 12)[0]
    doc = json.loads(buf[20:20+size])
    assert doc["accessors"][3]["componentType"] == 5125
    pos, _, _, ix, _ = doc["bufferViews"]
    points = np.frombuffer(buf, "<f4", offset=28 + size, count=pos["byteLength"] // 4).reshape(-1, 3)
    faces = np.frombuffer(buf, "<u4", offset=28 + size + ix["byteOffset"], count=ix["byteLength"] // 4).reshape(-1, 3)
    assert faces.max() == len(points) - 1 > 65535
    assert np.unique(points[:, 2]).size == 2
    assert np.all(np.ptp(points[faces, 2], axis=1) == 0)


def test_offline_missing_bad_and_failed_model_preserve_original(scene, tmp_path, monkeypatch):
    source, _, z, config = scene
    assert not background.fill_available(config)
    with pytest.raises(FileNotFoundError):
        background._weights(tmp_path)
    (tmp_path / background.FILENAME).write_bytes(b"wrong")
    with pytest.raises(ValueError, match="checksum"):
        background._weights(tmp_path)
    monkeypatch.setattr(background, "_predict", lambda *_: pytest.fail("off must skip inference"))
    prediction = DepthPrediction(z, "metric")
    front = build_depth_asset(source, prediction, "test", tmp_path, config, None)
    data = front.master_path.read_bytes()

    def unavailable(*_):
        raise RuntimeError("no runtime")

    monkeypatch.setattr(background, "_predict", unavailable)
    result = build_depth_asset(source, prediction, "test", tmp_path, config, None, background_fill="extend")
    assert result.background_fill.status == "unavailable" and not result.fill_mask
    assert result.master_path.read_bytes() == data and result.extra_files["glb"].is_file()
