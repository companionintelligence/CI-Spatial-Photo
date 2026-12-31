"""One synthetic far layer per still scene, shared by splats and the AR mesh."""

from __future__ import annotations

import hashlib
import importlib.util
import logging
import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps

from ..config import Settings
from ..models import BackgroundFill, FillMode
from .depth_models import downloads_disabled

REPO = "Carve/LaMa-ONNX"
REVISION = "c3c0c9e468934d62e79c329e35d82dd09ff8c444"
FILENAME = "lama_fp32.onnx"
DIGEST = "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6"
_INFERENCE = threading.Lock()
log = logging.getLogger(__name__)


@dataclass
class FarLayer:
    rgb: np.ndarray
    depth: np.ndarray
    coverage: np.ndarray
    pad_x: int
    pad_y: int

    def rays(self, x, y):
        """Pixel centres in the *original* camera, even outside its rectangle."""
        h, w = self.depth.shape
        return ((x + 0.5 - w / 2) / (w - 2 * self.pad_x),
                (h / 2 - y - 0.5) / (h - 2 * self.pad_y))


def _local_model(root: Path) -> Path:
    staged = root / FILENAME
    if staged.is_file():
        return staged
    return root / "models--Carve--LaMa-ONNX" / "snapshots" / REVISION / FILENAME


def fill_available(settings: Settings) -> bool:
    return importlib.util.find_spec("onnxruntime") is not None and (
        not downloads_disabled() or _local_model(settings.model_weights_dir).is_file()
    )


def _weights(root: Path) -> Path:
    path = _local_model(root)
    if not path.is_file():
        if downloads_disabled():
            raise FileNotFoundError("LaMa is not staged for offline use")
        from huggingface_hub import hf_hub_download

        path = Path(hf_hub_download(REPO, FILENAME, revision=REVISION, cache_dir=str(root), token=False))
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != DIGEST:
        raise ValueError("LaMa weight checksum mismatch")
    return path


def _predict(rgb: np.ndarray, mask: np.ndarray, settings: Settings) -> np.ndarray:
    """Reflect the context to a square so the fixed 512 model keeps the lens aspect."""
    import onnxruntime as ort

    h, w = mask.shape
    side = max(h, w)
    y, x = (side - h) // 2, (side - w) // 2
    pad = ((y, side - h - y), (x, side - w - x))
    pixels = Image.fromarray(np.pad(rgb, pad + ((0, 0),), mode="reflect"))
    holes = Image.fromarray(np.pad(mask.astype(np.uint8), pad, mode="reflect"))
    image = np.asarray(pixels.resize((512, 512), Image.Resampling.BILINEAR), dtype=np.float32)
    missing = np.asarray(holes.resize((512, 512), Image.Resampling.NEAREST), dtype=np.float32)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(_weights(settings.model_weights_dir)), sess_options=options,
                                   providers=["CPUExecutionProvider"])
    output = session.run(None, {"image": image.transpose(2, 0, 1)[None] / 255, "mask": missing[None, None]})[0]
    if output.shape != (1, 3, 512, 512) or not np.isfinite(output).all():
        raise ValueError("Invalid background prediction")
    result = Image.fromarray(output[0].transpose(1, 2, 0).clip(0, 255).astype(np.uint8))
    return np.asarray(result.resize((side, side), Image.Resampling.LANCZOS))[y:y+h, x:x+w]


def _farthest(depth: np.ndarray, radius: int) -> np.ndarray:
    """A separable max filter on metric or normalized positive depth."""
    result = depth.copy()
    for axis in (0, 1):
        view = np.swapaxes(result, 0, axis)
        padded = np.pad(view, ((radius, radius), (0, 0)), mode="edge")
        for i in range(2 * radius + 1):
            np.maximum(view, padded[i:i + len(view)], out=view)
    return result


def _expand(mask: np.ndarray) -> np.ndarray:
    return np.asarray(Image.fromarray(mask.astype(np.uint8)).filter(ImageFilter.MaxFilter(5)), dtype=bool)


def make_background(source: Path, depth: np.ndarray, mode: FillMode, settings: Settings,
                    workdir: Path) -> tuple[FarLayer | None, BackgroundFill | None]:
    if mode == "off":
        return None, None
    info = BackgroundFill(mode=mode, status="unavailable")
    try:
        # Keep the source photo and its camera unchanged. Reserve at most a quarter
        # of the scene point budget for this lower-resolution second layer.
        with Image.open(source) as original:
            photo = ImageOps.exif_transpose(original).convert("RGB")
        scale = 1.25 if mode == "extend" else 1.0
        budget = min(100_000, settings.depth_max_points // 4) if settings.depth_max_points > 0 else 100_000
        ratio = min(1.0, 480 / max(photo.size), (budget / (photo.width * photo.height)) ** 0.5) / scale
        w, h = int(photo.width * ratio), int(photo.height * ratio)
        if min(w, h) < 12:
            return None, info
        z = np.asarray(Image.fromarray(depth).resize((w, h), Image.Resampling.NEAREST), dtype=np.float32)
        if not np.isfinite(z).all() or z.min() <= 0:
            return None, info
        # Find the near side of a local depth step. Dark pixels are ordinary samples.
        far = _farthest(z, max(2, round(min(w, h) * 0.06)))
        jump = _farthest(z, 2) / z
        # At a fixed lean, pixel motion scales with the difference of inverse
        # depths. Preserve context in busy scenes by narrowing the reveal band
        # and keeping only the strongest steps when fine branches fill the view.
        score = (1 / z - 1 / far) * np.median(z)
        for width, cutoff in ((0.04, 0.10), (0.02, 0.16), (0, 0.22)):
            edges = _farthest(jump, round(min(w, h) * width)) > 1.10
            hidden = _expand(edges & (score > cutoff))
            if hidden.mean() <= 0.35:
                break
        if hidden.mean() > 0.35:
            strength = np.where(edges, score, 0)
            hidden = _expand(strength > max(0.22, float(np.percentile(strength, 98))))
        py, px = (h // 8, w // 8) if mode == "extend" else (0, 0)
        pad = ((py, py), (px, px))
        mask = np.pad(hidden, pad, constant_values=True)
        info.hidden_pixels = int(hidden.sum())
        info.border_pixels = int(mask.size - hidden.size)
        if not mask.any():
            info.status = "no_gaps"
            return None, info
        if hidden.mean() > 0.75:
            # Insufficient context for a coherent background.
            return None, info
        base = np.asarray(photo.resize((w, h), Image.Resampling.LANCZOS))
        rgb = np.pad(base, pad + ((0, 0),), mode="edge")
        with _INFERENCE:
            prediction = _predict(rgb, mask, settings)
        rgb[mask] = prediction[mask]
        # Leave a small overlap under the original surface. At depth steps
        # place the entire hidden strip behind its far neighbour.
        rear = np.pad(far * 1.04, pad, mode="edge")
        layer = FarLayer(rgb, rear, _expand(mask), px, py)
        Image.fromarray(mask.astype(np.uint8) * 255).save(workdir / "background-mask.png")
        info.status = "generated"
        return layer, info
    except Exception as error:
        # Neither upload locations nor download URLs belong in the user-facing result.
        log.warning("Optional LaMa fill unavailable (%s). Keeping original depth.", type(error).__name__)
        return None, info
