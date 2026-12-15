import json
import struct

import numpy as np
from PIL import Image

from app.depth_mesh import write_depth_glb


def test_mesh_keeps_depth_and_cuts_occlusion_edges(tmp_path):
    image = tmp_path / "source.png"
    Image.new("RGB", (8, 4), "#dd8811").save(image)
    depth = np.ones((4, 8), dtype=np.float32)
    depth[:, 4:] = 3.0
    target = tmp_path / "ar.glb"
    assert write_depth_glb(image, depth, target, fov_deg=60, focal_px=None)

    glb = target.read_bytes()
    assert struct.unpack_from("<4sII", glb) == (b"glTF", 2, len(glb))
    json_size, chunk_type = struct.unpack_from("<I4s", glb, 12)
    assert chunk_type == b"JSON"
    manifest = json.loads(glb[20:20 + json_size])
    binary_start = 28 + json_size
    positions, normals, _, indices, texture = manifest["bufferViews"]
    vertices = np.frombuffer(
        glb, dtype="<f4", offset=binary_start + positions["byteOffset"],
        count=positions["byteLength"] // 4,
    ).reshape(-1, 3)
    triangles = np.frombuffer(
        glb, dtype="<u2", offset=binary_start + indices["byteOffset"],
        count=indices["byteLength"] // 2,
    ).reshape(-1, 3)
    assert np.ptp(vertices[:, 2]) > 0
    assert vertices[:, 1].min() == 0
    assert np.all(np.ptp(vertices[triangles, 2], axis=1) == 0)
    directions = np.frombuffer(
        glb, dtype="<f4", offset=binary_start + normals["byteOffset"],
        count=normals["byteLength"] // 4,
    ).reshape(-1, 3)
    assert np.allclose(directions, (0, 0, 1))
    assert glb[binary_start + texture["byteOffset"]:][:2] == b"\xff\xd8"


def test_single_row_remains_a_splat_without_a_mesh(tmp_path):
    image = tmp_path / "row.png"
    Image.new("RGB", (8, 1)).save(image)
    target = tmp_path / "ar.glb"
    assert not write_depth_glb(image, np.ones((1, 8), dtype=np.float32), target, fov_deg=60, focal_px=None)
    assert not target.exists()
