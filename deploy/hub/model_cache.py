"""Stage only the offline depth weights and their two configuration files."""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import tempfile
import urllib.request
from pathlib import Path

MODEL = "xingyang1/Distill-Any-Depth-Small-hf"
CACHE = Path("hub") / ("models--" + MODEL.replace("/", "--"))
WEIGHTS = "model.safetensors"
FILES = {"config.json": 1 << 20, "preprocessor_config.json": 1 << 20, WEIGHTS: 160 << 20}
API = f"https://huggingface.co/api/models/{MODEL}/revision/main?blobs=true"


def fetch(url, limit):
    with urllib.request.urlopen(url, timeout=45) as response:
        if not response.geturl().startswith("https://"):
            raise ValueError("Expected HTTPS model storage")
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Model response exceeded size limit")
        return data


def revision(value):
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{40}", value):
        raise ValueError("Expected an immutable model revision")
    return value


def current(root):
    return revision((root / CACHE / "refs/main").read_text().strip())


def select(root, sha):
    ref = root / CACHE / "refs/main"
    tmp = ref.with_name("main.new")
    tmp.write_text(revision(sha))
    tmp.chmod(0o644)  # Public model data is read by a different container UID.
    tmp.replace(ref)


def compatible(path):
    model = json.loads((path / "config.json").read_bytes())
    processor = json.loads((path / "preprocessor_config.json").read_bytes())
    if (model.get("model_type") != "depth_anything"
            or model.get("architectures") != ["DepthAnythingForDepthEstimation"]
            or processor.get("image_processor_type") != "DPTImageProcessor"
            or "auto_map" in model or "auto_map" in processor):
        raise ValueError("Incompatible depth model or processor")


def verify(data, name, item):
    if len(data) != item["size"]:
        raise ValueError(f"Unexpected size for {name}")
    if name == WEIGHTS:
        valid = hashlib.sha256(data).hexdigest() == item["lfs"]["sha256"]
    else:
        # Hugging Face identifies normal files by their Git blob ID.
        blob = f"blob {len(data)}\0".encode() + data
        valid = hashlib.sha1(blob, usedforsecurity=False).hexdigest() == item["blobId"]
    if not valid:
        raise ValueError(f"Content mismatch for {name}")


def stage(root, held=None):
    """Validate even a cache hit. Never modify an existing snapshot or the live ref."""
    info = json.loads(fetch(API, 1 << 20))
    if info["id"] != MODEL:
        raise ValueError("Unexpected depth repository")
    sha = revision(info["sha"])
    if sha == held:
        print("Keeping previous model after rollback")
        return current(root)
    files = {f["rfilename"]: f for f in info["siblings"]}
    target = root / CACHE / "snapshots" / sha
    cached = target.is_dir()
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        folder = target if cached else Path(temp)
        for name, limit in FILES.items():
            item = files[name]
            size = item["size"]
            if type(size) is not int or not 0 < size <= limit:
                raise ValueError(f"Invalid size for {name}")
            path = folder / name
            if cached:
                if not path.resolve().is_relative_to(root.resolve()) or path.stat().st_size != size:
                    raise ValueError(f"Invalid cache entry for {name}")
                data = path.read_bytes()
            else:
                data = fetch(f"https://huggingface.co/{MODEL}/resolve/{sha}/{name}", size)
            verify(data, name, item)
            if not cached:
                path.write_bytes(data)
                path.chmod(0o644)
        compatible(folder)
        if not cached:
            folder.chmod(0o755)
            folder.rename(target)
    return sha


def isolated(root, sha, destination):
    """Present exactly one candidate revision at refs/main to the offline probe."""
    snapshot = CACHE / "snapshots" / revision(sha)
    compatible(root / snapshot)
    (destination / snapshot).mkdir(parents=True)
    for name in FILES:
        shutil.copyfile(root / snapshot / name, destination / snapshot / name)
    (destination / CACHE / "refs").mkdir()
    select(destination, sha)
