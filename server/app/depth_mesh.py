"""Build a floor-placed glTF relief from the same depth map as the splat."""

from __future__ import annotations

import io
import json
import struct
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .engines.background import FarLayer

import numpy as np
from PIL import Image, ImageOps


def write_depth_glb(
    source: Path, depth: np.ndarray, output: Path, *, fov_deg: float, focal_px: float | None,
    background: FarLayer | None = None,
) -> bool:
    with Image.open(source) as original:
        texture = ImageOps.exif_transpose(original).convert("RGB")
    original_width = texture.width
    texture.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
    width, height = texture.size
    reduction = min(224 / max(width, height), 1.0)
    w, h = max(1, round(width * reduction)), max(1, round(height * reduction))
    if min(w, h) < 2:
        return False

    depth = np.asarray(
        Image.fromarray(depth).resize((w, h), Image.Resampling.NEAREST), dtype=np.float32
    )
    grid = np.arange(w * h).reshape(h, w)
    tl, tr = grid[:-1, :-1], grid[:-1, 1:]
    bl, br = grid[1:, :-1], grid[1:, 1:]
    triangles = np.concatenate((
        np.stack((tl, bl, tr), axis=-1).reshape(-1, 3),
        np.stack((tr, bl, br), axis=-1).reshape(-1, 3),
    ))
    ranges = depth.ravel()[triangles]
    nearest = ranges.min(axis=1)
    # Leave gaps across occlusion boundaries so foreground and sky do not form walls.
    triangles = triangles[
        np.isfinite(ranges).all(axis=1) & (nearest > 0) & (ranges.max(axis=1) <= nearest * 1.15)
    ]
    if not triangles.size:
        return False
    used, indices = np.unique(triangles, return_inverse=True)
    u, v = used % w, used // w
    z = depth.ravel()[used]
    focal = (
        focal_px * w / original_width if focal_px and np.isfinite(focal_px) and focal_px > 0
        else (w / 2.0) / np.tan(np.radians(fov_deg) / 2.0)
    )
    positions = np.column_stack((
        (u + 0.5 - w / 2) * z / focal,
        (h / 2 - v - 0.5) * z / focal,
        -z,
    ))
    uv = np.column_stack(((u + 0.5) / w, (v + 0.5) / h))
    indices = indices.reshape(-1, 3)
    if background is not None:
        # Independent topology prevents the original relief from stretching
        # towards the hallucinated background across depth discontinuities.
        bh, bw = background.depth.shape
        grid = np.arange(bw * bh).reshape(bh, bw)
        a, b = grid[:-1, :-1], grid[:-1, 1:]
        c, d = grid[1:, :-1], grid[1:, 1:]
        back_faces = np.stack((a, c, b, b, c, d), axis=-1).reshape(-1, 3)
        back_faces = back_faces[background.coverage.ravel()[back_faces].all(axis=1)]
        pixels, faces = np.unique(back_faces, return_inverse=True)
        bx, by = background.rays(pixels % bw, pixels // bw)
        bz = background.depth.ravel()[pixels]
        back = np.column_stack((bx * w * bz / focal, by * h * bz / focal, -bz))
        indices = np.concatenate((indices, faces.reshape(-1, 3) + len(positions)))
        positions = np.concatenate((positions, back))
        # Pad the seam to prevent a mipmap or JPEG block sampling the other layer.
        canvas = Image.new("RGB", (max(width, bw), height + 16 + bh))
        canvas.paste(texture)
        canvas.paste(texture.crop((0, height - 1, width, height)).resize((width, 8)), (0, height))
        rear = Image.fromarray(background.rgb)
        canvas.paste(rear.crop((0, 0, bw, 1)).resize((bw, 8)), (0, height + 8))
        canvas.paste(rear, (0, height + 16))
        uv2 = np.column_stack((pixels % bw + 0.5, pixels // bw + 0.5 + height + 16))
        uv = np.concatenate((uv * (width, height), uv2)) / canvas.size
        texture = canvas
    low, high = positions.min(axis=0), positions.max(axis=0)
    positions -= [(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2]
    positions *= 0.8 / (high - low).max()

    jpeg = io.BytesIO()
    texture.save(jpeg, format="JPEG", quality=90)
    _write_glb(output, positions, uv, indices.reshape(-1, 3), jpeg.getvalue())
    return True


def _write_glb(
    path: Path, positions: np.ndarray, uv: np.ndarray, triangles: np.ndarray, jpeg: bytes
) -> None:
    points = positions[triangles]
    face_normals = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
    normals = np.zeros_like(positions)
    for corner in triangles.T:
        np.add.at(normals, corner, face_normals)
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    positions = positions.astype("<f4")
    wide = len(positions) > 65535
    payloads = (
        positions.tobytes(), normals.astype("<f4").tobytes(), uv.astype("<f4").tobytes(),
        triangles.astype("<u4" if wide else "<u2").tobytes(), jpeg,
    )
    binary = bytearray()
    views = []
    for data in payloads:
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data)})
        binary.extend(data)
        binary.extend(b"\0" * (-len(binary) % 4))
    doc = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{
            "attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2}, "indices": 3, "material": 0,
        }]}],
        "materials": [{
            # An emissive PBR material retains photo color and survives model-viewer's
            # USDZ conversion for Quick Look, which skips glTF unlit materials.
            "emissiveTexture": {"index": 0},
            "emissiveFactor": [1.0, 1.0, 1.0],
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.0, 0.0, 0.0, 1.0], "metallicFactor": 0.0, "roughnessFactor": 1.0,
            },
        }],
        "textures": [{"source": 0}],
        "images": [{"bufferView": 4, "mimeType": "image/jpeg"}],
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": views,
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3",
             "min": positions.min(axis=0).tolist(), "max": positions.max(axis=0).tolist()},
            {"bufferView": 1, "componentType": 5126, "count": len(normals), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5126, "count": len(uv), "type": "VEC2"},
            {"bufferView": 3, "componentType": 5125 if wide else 5123, "count": triangles.size, "type": "SCALAR"},
        ],
    }
    manifest = json.dumps(doc, separators=(",", ":")).encode()
    manifest += b" " * (-len(manifest) % 4)
    with path.open("wb") as out:
        out.write(struct.pack("<4sII", b"glTF", 2, 28 + len(manifest) + len(binary)))
        out.write(struct.pack("<I4s", len(manifest), b"JSON"))
        out.write(manifest)
        out.write(struct.pack("<I4s", len(binary), b"BIN\0"))
        out.write(binary)
