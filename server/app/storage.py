"""Filesystem-backed store for jobs and assets.

Layout under ``ASSET_DIR``::

    jobs/<job_id>.json
    assets/<asset_id>/metadata.json
    assets/<asset_id>/master.ply | master.glb | model.spz | thumb.webp | ...

Single-process, single-node store. Swap for a DB + object store when scaling out; the
public methods here are the seam.
"""

from __future__ import annotations

import hashlib
import json
import secrets
import shutil
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from .models import Asset, EngineResult, Job, JobInput


class Store:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.jobs_dir = self.root / "jobs"
        self.assets_dir = self.root / "assets"
        self.shares_dir = self.root / "shares"
        self.jobs_dir.mkdir(parents=True, exist_ok=True)
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        self.shares_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    # ── Jobs ──────────────────────────────────────────────────────────────────
    def save_job(self, job: Job) -> None:
        with self._lock:
            self._write(self.jobs_dir / f"{job.job_id}.json", job.model_dump_json(indent=2))

    @staticmethod
    def _write(path: Path, data: str | bytes) -> None:
        pending = path.with_name(f".{path.name}.{secrets.token_hex(8)}")
        try:
            if isinstance(data, bytes):
                pending.write_bytes(data)
            else:
                pending.write_text(data)
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)

    def save_job_input(self, job_id: str, job_input: JobInput) -> None:
        self._write(self.jobs_dir / f"{job_id}.input", job_input.model_dump_json())

    def get_job_input(self, job_id: str) -> Optional[JobInput]:
        path = self.jobs_dir / f"{job_id}.input"
        return JobInput.model_validate_json(path.read_text()) if path.exists() else None

    def list_jobs(self, owner: Optional[str] = None) -> list[Job]:
        jobs = [Job.model_validate_json(path.read_text()) for path in self.jobs_dir.glob("job_*.json")]
        return sorted(
            (job for job in jobs if owner is None or job.owner == owner),
            key=lambda job: job.created_at,
            reverse=True,
        )

    def get_job(self, job_id: str) -> Optional[Job]:
        path = self.jobs_dir / f"{job_id}.json"
        if not path.exists():
            return None
        return Job.model_validate_json(path.read_text())

    # ── Assets ────────────────────────────────────────────────────────────────
    def asset_dir(self, asset_id: str) -> Path:
        return self.assets_dir / asset_id

    def persist_asset(self, asset: Asset, result: EngineResult) -> Asset:
        """Copy an engine's output files into the asset directory and record formats."""
        adir = self.asset_dir(asset.asset_id)
        adir.mkdir(parents=True, exist_ok=True)

        formats: dict[str, str] = {}
        master_name = f"master.{result.master_format}"
        shutil.copy2(result.master_path, adir / master_name)
        formats[result.master_format] = master_name

        for fmt, src in result.extra_files.items():
            dest_name = f"model.{fmt}"
            shutil.copy2(src, adir / dest_name)
            formats[fmt] = dest_name

        if result.thumbnail_path and Path(result.thumbnail_path).exists():
            shutil.copy2(result.thumbnail_path, adir / "thumb.webp")
            asset.thumbnail = "thumb.webp"

        if result.fill_mask:
            # Owner archive only. Never register a source mask as a shareable scene format.
            shutil.copy2(result.fill_mask, adir / "background-mask.png")
        asset.formats = formats
        asset.temporal = result.temporal
        self.save_asset_metadata(asset)
        return asset

    def save_asset_metadata(self, asset: Asset) -> None:
        adir = self.asset_dir(asset.asset_id)
        adir.mkdir(parents=True, exist_ok=True)
        self._write(adir / "metadata.json", asset.model_dump_json(indent=2))

    def save_cover(self, asset: Asset, content: bytes) -> Asset:
        self._write(self.asset_dir(asset.asset_id) / "postcard.webp", content)
        asset.thumbnail = "postcard.webp"
        self.save_asset_metadata(asset)
        return asset

    def create_share(self, asset_id: str, lifetime: timedelta, scope: str = "postcard") -> tuple[str, str, datetime]:
        now = datetime.now(timezone.utc)
        if scope == "ar":
            for path in self.shares_dir.glob("*.json"):
                previous = self._share(path.stem)
                if previous and previous.get("scope") == "ar" and datetime.fromisoformat(previous["expires_at"]) <= now:
                    path.unlink(missing_ok=True)
        share_id = secrets.token_hex(16)
        token = secrets.token_urlsafe(32)
        expires = now + lifetime
        self._write(self.shares_dir / f"{share_id}.json", json.dumps({
            "asset_id": asset_id,
            "scope": scope,
            "digest": hashlib.sha256(token.encode()).hexdigest(),
            "expires_at": expires.isoformat(),
        }))
        return share_id, token, expires

    def _share(self, share_id: str) -> Optional[dict]:
        if len(share_id) != 32 or any(c not in "0123456789abcdef" for c in share_id):
            return None
        try:
            return json.loads((self.shares_dir / f"{share_id}.json").read_text())
        except (FileNotFoundError, ValueError):
            return None

    def accepts_share(self, asset_id: str, capability: str, scope: str = "postcard") -> bool:
        share_id, separator, token = capability.partition(".")
        share = self._share(share_id) if separator and len(token) == 43 else None
        return bool(
            share and share["asset_id"] == asset_id and share.get("scope", "postcard") == scope
            and datetime.fromisoformat(share["expires_at"]) > datetime.now(timezone.utc)
            and secrets.compare_digest(share["digest"], hashlib.sha256(token.encode()).hexdigest())
        )

    def list_shares(self, asset_id: str) -> list[dict]:
        result = []
        for path in self.shares_dir.glob("*.json"):
            entry = self._share(path.stem)
            if entry and entry["asset_id"] == asset_id and entry.get("scope", "postcard") == "postcard":
                result.append({"share_id": path.stem, "expires_at": entry["expires_at"]})
        return sorted(result, key=lambda item: item["expires_at"], reverse=True)

    def revoke_share(self, asset_id: str, share_id: str) -> None:
        item = self._share(share_id)
        if item and item["asset_id"] == asset_id:
            (self.shares_dir / f"{share_id}.json").unlink(missing_ok=True)

    def get_asset(self, asset_id: str) -> Optional[Asset]:
        path = self.asset_dir(asset_id) / "metadata.json"
        if not path.exists():
            return None
        return Asset.model_validate_json(path.read_text())

    def list_assets(self, owner: Optional[str] = None) -> list[Asset]:
        assets: list[Asset] = []
        for meta in self.assets_dir.glob("*/metadata.json"):
            try:
                asset = Asset.model_validate_json(meta.read_text())
            except Exception:
                continue
            if owner is None or asset.owner == owner:
                assets.append(asset)
        assets.sort(key=lambda a: a.created_at, reverse=True)
        return assets

    def asset_file(self, asset_id: str, fmt: str) -> Optional[Path]:
        asset = self.get_asset(asset_id)
        if not asset or fmt not in asset.formats:
            return None
        path = self.asset_dir(asset_id) / asset.formats[fmt]
        return path if path.exists() else None

    def thumbnail_file(self, asset_id: str) -> Optional[Path]:
        asset = self.get_asset(asset_id)
        if not asset or not asset.thumbnail:
            return None
        path = self.asset_dir(asset_id) / asset.thumbnail
        return path if path.exists() else None
