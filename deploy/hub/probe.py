"""Exercise both offline routes inside a candidate container with no customer data."""
import asyncio
import subprocess
import tempfile
from pathlib import Path

from app.agent import reconstruct_memory
from app.config import get_settings
from app.jobs import JobManager
from app.models import JobInput
from app.storage import Store


async def main():
    if not callable(reconstruct_memory):
        raise RuntimeError("Missing private Memory handoff")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        settings = get_settings().model_copy(update={"asset_dir": root / "assets"})
        if settings.memory_enabled:
            raise RuntimeError("Probe must run without a Memory connection")
        store = Store(settings.asset_dir)
        manager = JobManager(store, settings)
        for kind, file in (("image", "frame.jpg"), ("video", "clip.mp4")):
            path = root / file
            subprocess.run([
                "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                "testsrc2=size=480x320:rate=4:duration=2",
                *(["-frames:v", "1"] if kind == "image" else ["-c:v", "mpeg4"]), str(path),
            ], check=True, timeout=20)
            job = manager.create_job(JobInput(
                owner="probe", source_type=kind, files=[path],
                original_filenames=[file], private_draft=True,
            ))
            while job.status in ("queued", "running"):
                await asyncio.sleep(0.25)
                job = store.get_job(job.job_id)
            if job.status != "done":
                raise RuntimeError(f"{kind} reconstruction failed")
            asset = store.get_asset(job.asset_id)
            if (not asset.private or asset.engine != "depth-" + kind
                    or asset.engine_model != "distill-any-depth-small"
                    or not {"ply", "glb", "spz"}.issubset(asset.formats)):
                raise RuntimeError(f"{kind} depth contract changed. Got {asset.engine}, {asset.engine_model} and {sorted(asset.formats)}")
            print(asset.engine, asset.engine_model, *sorted(asset.formats), flush=True)


asyncio.run(main())
