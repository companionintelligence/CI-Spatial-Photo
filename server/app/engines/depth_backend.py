"""Lazy torch/transformers plumbing shared by the two depth engines.

**Nothing at module scope may import torch or transformers.** ``registry.py`` constructs every
engine when ``app.main`` is imported, so an eager import here would make the whole API refuse to
start on a machine without the optional ``[depth]`` extra — the exact failure the TripoSplat and
SHARP engines are shaped to avoid. Every heavy import in this file lives inside a function body.

The other job this module does is *caching*. A 32-frame video job calls the predictor 32 times;
re-running ``from_pretrained`` each time would re-read (and, first time, re-download) hundreds of
megabytes per frame and dominate the runtime. Loaded models are therefore kept in a
process-global dict behind a lock, since engines run on worker threads via ``asyncio.to_thread``.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import numpy as np
from PIL import Image

from ..config import Settings
from ..depth_mesh import write_depth_glb
from ..models import EngineResult, FillMode
from ..plywriter import disparity_to_depth, normalize_metric_depth, write_depth_photo
from .background import make_background
from .base import EngineError
from .depth_models import (
    DEPTH_PRO_2_FOCAL_REPO,
    DepthModelSpec,
    availability,
    downloads_disabled,
    missing_python_deps,
)

_MODEL_CACHE: dict[tuple[str, str, Optional[str]], tuple[Any, Any]] = {}
_DEPTH_PRO_2_MODELS: dict[tuple[str, str, Optional[str]], Any] = {}
_CACHE_LOCK = threading.Lock()
log = logging.getLogger(__name__)


@dataclass
class DepthPrediction:
    """Raw model output plus the metadata needed to interpret it.

    ``values`` is disparity for relative models and metres for metric ones — see
    :attr:`DepthModelSpec.kind`. Keeping them un-normalised here lets the video engine align a
    whole sequence *before* anything is range-mapped, which is the only order that works: map
    each frame independently and the working volume breathes from frame to frame.
    """

    values: np.ndarray
    kind: str
    focal_px: Optional[float] = None


def select_device() -> str:
    """Best available torch device. Imports torch — call only from inside ``run()``."""
    import torch

    if torch.cuda.is_available():
        return "cuda"
    # Apple silicon. Worth having: the small Depth Anything checkpoint on MPS is roughly an
    # order of magnitude faster than CPU, which is the difference between a demo and a wait.
    if getattr(torch.backends, "mps", None) is not None and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def _cache_dir(settings: Settings) -> Optional[str]:
    """Where transformers should look for / put weights.

    Only returned when the directory already exists. ``MODEL_WEIGHTS_DIR`` defaults to ``/models``
    — a path that exists in the container and does not on a laptop — and handing transformers a
    non-existent absolute path makes it try to create it and fail with a permission error that
    reads nothing like "you have no weights".
    """
    root = Path(settings.model_weights_dir) if settings.model_weights_dir else None
    return str(root) if root and root.is_dir() else None


def _load(spec: DepthModelSpec, settings: Settings) -> tuple[Any, Any]:
    """Return a cached (processor, model) pair for ``spec``, loading it on first use."""
    missing = missing_python_deps()
    if missing:
        raise EngineError(
            "Depth estimation needs " + " + ".join(missing) + ". Install the optional extra: "
            "pip install 'ci-photo-time-machine-server[depth]'."
        )

    device = select_device()
    kwargs: dict[str, Any] = {"local_files_only": downloads_disabled()}
    cache_dir = _cache_dir(settings)
    if cache_dir:
        kwargs["cache_dir"] = cache_dir

    key = (spec.hf_repo, device, cache_dir)
    with _CACHE_LOCK:
        if key not in _MODEL_CACHE:
            try:
                # Transformers resolves these exports lazily. Concurrent first imports can
                # see a partially initialized module when photo and video jobs start together.
                from transformers import AutoImageProcessor, AutoModelForDepthEstimation

                processor = AutoImageProcessor.from_pretrained(spec.hf_repo, **kwargs)
                model = AutoModelForDepthEstimation.from_pretrained(spec.hf_repo, **kwargs).to(device)
                model.eval()
                _MODEL_CACHE[key] = (processor, model)
            except Exception as e:
                raise EngineError(
                    f"Could not load depth model '{spec.id}' ({spec.hf_repo}, "
                    f"~{spec.approx_download_mb} MB): {e}. Check network access, or pre-fetch the "
                    f"weights into MODEL_WEIGHTS_DIR and set HF_HUB_OFFLINE=1."
                ) from e
        return _MODEL_CACHE[key]


def predict_depth(image: Image.Image, spec: DepthModelSpec, settings: Settings) -> DepthPrediction:
    """Run one image through ``spec`` and return its raw depth/disparity at full resolution."""
    if spec.loader == "depth-pro-2":
        return predict_depth_pro_2([image], spec, settings, video=False)[0]
    if spec.loader != "transformers":
        raise EngineError(f"Model '{spec.id}' is not an in-process transformers checkpoint.")

    import torch

    processor, model = _load(spec, settings)
    rgb = image.convert("RGB")
    w, h = rgb.size

    try:
        inputs = processor(images=rgb, return_tensors="pt")
        # Not every value a processor returns is a tensor — Depth Pro's returns image sizes as
        # plain lists — and calling .to() on those raises an AttributeError that reads like a
        # broken model rather than a shape of data we did not expect.
        inputs = {
            k: (v.to(model.device) if hasattr(v, "to") else v) for k, v in inputs.items()
        }
        with torch.no_grad():
            outputs = model(**inputs)
    except Exception as e:  # noqa: BLE001
        raise EngineError(f"Depth inference with '{spec.id}' failed: {e}") from e

    focal_px: Optional[float] = None
    tensor = None
    # Newer transformers exposes post_process_depth_estimation, which resizes to the source
    # resolution and, for Depth Pro, also returns the predicted focal length. It does not exist
    # on every processor in every version, so fall back to a plain interpolate.
    post = getattr(processor, "post_process_depth_estimation", None)
    if spec.padded_input:
        # A raw interpolation would stretch the border padding over the photograph,
        # misaligning both the splats and the GLB with the original pixels.
        try:
            tensor = post(outputs, source_sizes=[(h, w)], target_sizes=[(h, w)])[0]["predicted_depth"]
            if tensor is None:
                raise ValueError("missing depth map")
        except Exception as exc:
            raise EngineError(f"Could not remove input padding for '{spec.id}': {exc}") from exc
    elif callable(post):
        try:
            result = post(outputs, target_sizes=[(h, w)])[0]
            tensor = result.get("predicted_depth")
            focal_px = _as_float(result.get("focal_length"))
        except Exception:  # noqa: BLE001 — signature drift across versions; the fallback is fine
            tensor = None

    if tensor is None:
        raw = outputs.predicted_depth
        if raw.ndim == 3:
            raw = raw.unsqueeze(1)
        tensor = torch.nn.functional.interpolate(
            raw, size=(h, w), mode="bicubic", align_corners=False
        )[0, 0]

    values = tensor.detach().to("cpu").float().numpy()
    return DepthPrediction(values=np.squeeze(values), kind=spec.kind, focal_px=focal_px)


def predict_depth_pro_2(
    images: list[Image.Image], spec: DepthModelSpec, settings: Settings, *, video: bool
) -> list[DepthPrediction]:
    """Use Apple's temporal runtime, with a fresh stream for each clip."""
    available, reason = availability(spec, settings)
    if not available:
        raise EngineError(reason or "Apple Depth Pro 2 is unavailable.")

    try:
        import torch

        device = torch.device(select_device())
        cache_dir = _cache_dir(settings)
        key = (spec.hf_repo, str(device), cache_dir)
        with _CACHE_LOCK:
            from depth_pro_2.model import to_normalized_tensor

            entry = _DEPTH_PRO_2_MODELS.get(key)
            if entry is None:
                from depth_pro_2 import DepthPro2
                from depth_pro_2.network.fov import FOVEstimator
                from huggingface_hub import hf_hub_download
                from safetensors.torch import load_file

                options = {"cache_dir": cache_dir, "local_files_only": downloads_disabled()}
                model = DepthPro2.from_pretrained(spec.hf_repo, precision=torch.float32, strict=True, **options)
                model.fov = FOVEstimator(torch.float32)
                focal_weights = hf_hub_download(DEPTH_PRO_2_FOCAL_REPO, "model.safetensors", **options)
                model.fov.load_state_dict(load_file(focal_weights))
                entry = model.to(device).eval()
                _DEPTH_PRO_2_MODELS[key] = entry

        # Bound the working resolution before Apple's temporal attention buffers a clip.
        sizes: list[tuple[int, int]] = []

        def frames():
            for image in images:
                rgb = image.convert("RGB")
                rgb.thumbnail((768, 768), Image.Resampling.LANCZOS)
                sizes.append(rgb.size)
                yield to_normalized_tensor(np.array(rgb), device=device)

        tensors = frames()
        predictions = entry.infer_video(tensors, window=4, overlap=1) if video else (entry.infer(next(tensors)),)
        results = []
        for i, prediction in enumerate(predictions):
            focal = _as_float(prediction["focallength_px"])
            if prediction["depth"] is None or focal is None or not np.isfinite(focal) or focal <= 0:
                raise ValueError("model did not return metric depth and a valid focal length")
            values = prediction["depth"].detach().to("cpu").float().numpy()
            w, h = images[i].size
            if values.shape != (h, w):
                values = np.asarray(
                    Image.fromarray(values).resize((w, h), Image.Resampling.NEAREST), dtype=np.float32
                )
            results.append(DepthPrediction(values, spec.kind, focal * w / sizes[i][0]))
        if len(results) != len(images):
            raise ValueError(f"expected {len(images)} depth maps, got {len(results)}")
        return results
    except Exception as e:
        raise EngineError(f"Depth Pro 2 inference failed: {e}") from e


def _as_float(value: Any) -> Optional[float]:
    """Coerce a scalar that may be a python number, a 0-d tensor or a 1-element tensor."""
    if value is None:
        return None
    try:
        if hasattr(value, "item"):
            return float(value.reshape(-1)[0].item() if hasattr(value, "reshape") else value.item())
        return float(value)
    except Exception:  # noqa: BLE001
        return None


def to_working_depth(prediction: DepthPrediction, settings: Settings) -> np.ndarray:
    """Turn a raw prediction into the ``[1, DEPTH_RANGE]`` volume the back-projector expects."""
    if prediction.kind == "metric":
        return normalize_metric_depth(prediction.values, depth_range=settings.depth_range)
    return disparity_to_depth(prediction.values, depth_range=settings.depth_range)


def build_depth_asset(
    source: Path, prediction: DepthPrediction, model_id: str, workdir: Path,
    settings: Settings, thumbnail: Optional[Path],
    *, background_fill: FillMode = "off",
) -> EngineResult:
    master = workdir / "master.ply"
    try:
        depth = to_working_depth(prediction, settings)
        layer, fill = make_background(source, depth, background_fill, settings, workdir)
        count, camera = write_depth_photo(
            source, depth, master, fov_deg=settings.depth_fov_deg, focal_px=prediction.focal_px,
            max_points=settings.depth_max_points, edge_drop_percent=settings.depth_edge_drop_percent,
            background=layer,
        )
        if not count:
            raise ValueError("no points were produced")
    except ValueError as e:
        raise EngineError(f"Depth map from '{model_id}' was unusable: {e}") from e

    result = EngineResult(kind="splat", master_path=master, master_format="ply", thumbnail_path=thumbnail,
                          depth_camera=camera, background_fill=fill,
                          fill_mask=workdir / "background-mask.png" if layer is not None else None)
    mesh = workdir / "ar.glb"
    try:
        if write_depth_glb(source, depth, mesh, fov_deg=settings.depth_fov_deg,
                           focal_px=prediction.focal_px, background=layer):
            result.extra_files["glb"] = mesh
    except (OSError, ValueError) as e:
        log.warning("Could not export the companion AR mesh: %s", e)
    return result


def reset_model_cache() -> None:
    """Drop loaded weights. Exists for tests and for a future 'unload models' admin action."""
    with _CACHE_LOCK:
        _MODEL_CACHE.clear()
        _DEPTH_PRO_2_MODELS.clear()
