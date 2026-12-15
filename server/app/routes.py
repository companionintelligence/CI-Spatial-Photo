"""Browser-facing REST API (mounted at /api/v1)."""

from __future__ import annotations

import json
import secrets
from pathlib import Path
from typing import Optional
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from .auth import Principal, require_principal
from .config import Settings, get_settings
from .models import Job, JobInput, SourceType

router = APIRouter(prefix="/api/v1")

PHOTO_PORTAL_CLIENT = "ci-photo-time-machine"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"


def _portal_origin(settings: Settings) -> str:
    """Accept only a configured bare origin, never a caller-selected proxy destination."""
    raw = settings.companion_oidc_issuer.rstrip("/")
    parsed = urlsplit(raw)
    if (parsed.scheme not in ("https", "http") or not parsed.netloc or parsed.username or
            parsed.password or parsed.path or parsed.query or parsed.fragment):
        raise HTTPException(503, "Portal issuer is not configured")
    if parsed.scheme == "http" and parsed.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise HTTPException(503, "Portal issuer must use HTTPS")
    return raw


class PortalDeviceCode(BaseModel):
    device_platform: str = Field(default="Web browser", max_length=64)


class PortalDeviceToken(BaseModel):
    device_code: str = Field(min_length=1, max_length=512)


async def _portal_relay(settings: Settings, path: str, *, body: dict | None = None,
                        authorization: str | None = None) -> JSONResponse:
    url = f"{_portal_origin(settings)}{path}"
    headers = {"Authorization": authorization} if authorization else {}
    try:
        async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
            response = (await client.post(url, json=body, headers=headers) if body is not None
                        else await client.get(url, headers=headers))
        if response.is_redirect:
            raise HTTPException(502, "Portal returned a redirect")
        return JSONResponse(response.json(), status_code=response.status_code,
                            headers={"Cache-Control": "no-store"})
    except (httpx.RequestError, ValueError) as error:
        raise HTTPException(502, "Could not reach Portal") from error


@router.get("/portal/config")
def portal_config(settings: Settings = Depends(get_settings)):
    return {"issuer": _portal_origin(settings)}


@router.post("/portal/device/code")
async def portal_device_code(body: PortalDeviceCode, settings: Settings = Depends(get_settings)):
    return await _portal_relay(settings, "/api/auth/device/code", body={
        "client_id": PHOTO_PORTAL_CLIENT, "scope": "openid",
        "device_name": "Photo Time Machine", "device_platform": body.device_platform,
    })


@router.post("/portal/device/token")
async def portal_device_token(body: PortalDeviceToken, settings: Settings = Depends(get_settings)):
    return await _portal_relay(settings, "/api/auth/device/token", body={
        "client_id": PHOTO_PORTAL_CLIENT, "grant_type": DEVICE_GRANT,
        "device_code": body.device_code,
    })


@router.get("/portal/apps")
async def portal_photo_apps(authorization: Optional[str] = Header(default=None),
                            settings: Settings = Depends(get_settings)):
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Missing Portal bearer token")
    return await _portal_relay(settings,
                               "/api/users/me/apps?slug=ci-photo-time-machine",
                               authorization=authorization)

VIDEO_EXT = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".bmp", ".tif", ".tiff"}


def _classify(filenames: list[str]) -> SourceType:
    if any(Path(n).suffix.lower() in VIDEO_EXT for n in filenames):
        return "video"
    return "images" if len(filenames) > 1 else "image"


def _jobs(request: Request):
    return request.app.state.jobs


def _store(request: Request):
    return request.app.state.store


@router.get("/engines")
def list_engines(
    request: Request,
    _: Principal = Depends(require_principal),
    settings: Settings = Depends(get_settings),
):
    registry = _jobs(request).registry
    return {
        "engines": [c.model_dump() for c in registry.capabilities(settings)],
        "auto_routes": registry.auto_routes(settings),
    }


@router.post("/jobs", response_model=Job)
async def create_job(
    request: Request,
    files: list[UploadFile] = File(default=[]),
    engine: Optional[str] = Form(default=None),
    # Which checkpoint to run inside the chosen engine — see EngineCapabilities.models. Optional
    # and ignored by engines with a single model, so pre-existing clients that never send it are
    # unaffected. `engine="depth-image:depth-anything-v2-large"` is an equivalent shorthand for
    # clients that only have one field to spend.
    model: Optional[str] = Form(default=None),
    intent: str = Form(default="auto"),
    format: Optional[str] = Form(default=None),
    memory_refs: Optional[str] = Form(default=None),
    source_type: Optional[str] = Form(default=None),
    principal: Principal = Depends(require_principal),
    settings: Settings = Depends(get_settings),
):
    # `memory_refs` is a JSON string on a multipart form, i.e. entirely client-supplied text.
    # An unguarded `json.loads` turned a typo into an unhandled JSONDecodeError and a 500; and
    # valid-but-wrong JSON was worse than that. `memory_refs='"abc"'` parses to the *string*
    # "abc", which `for ref in refs` then iterates one CHARACTER at a time — three phantom
    # memory lookups for 'a', 'b', 'c'. Both are 400s, not 500s and not silent nonsense.
    try:
        refs = json.loads(memory_refs) if memory_refs else []
    except json.JSONDecodeError as e:
        raise HTTPException(400, f"memory_refs must be a JSON array of memory ids: {e}") from e
    if not isinstance(refs, list) or not all(isinstance(r, str) for r in refs):
        raise HTTPException(400, "memory_refs must be a JSON array of memory ids (strings).")
    if not files and not refs:
        raise HTTPException(400, "Provide one or more files or memory_refs.")

    saved: list[Path] = []
    names: list[str] = []
    if files:
        staging = settings.asset_dir / "_uploads" / secrets.token_hex(8)
        staging.mkdir(parents=True, exist_ok=True)
        for uf in files:
            name = Path(uf.filename or "upload").name
            # `.name` strips any directory part, so "../../etc/passwd" is already reduced to
            # "passwd". Two inputs survive it and are not filenames at all: `Path("..").name`
            # is ".." (since Python 3.13) and `Path(".").name` is "". Both make `staging / name`
            # a *directory* — and ".." escapes the staging dir entirely — so the write below
            # died with IsADirectoryError and the request 500'd on a one-character filename.
            if name in ("", ".", ".."):
                name = "upload"
            dest = staging / name
            # Distinct uploads legitimately share a name: two IMG_0001.jpg from different
            # folders, or any camera roll that has wrapped its counter. Writing both to the
            # same path silently DISCARDED the first and left `saved` holding the same path
            # twice, so a 40-photo photogrammetry job reconstructed 39 photos with one of them
            # counted twice — no error anywhere. `names` keeps the original for display; only
            # the on-disk path is disambiguated.
            n = 1
            while dest.exists():
                dest = staging / f"{n}-{name}"
                n += 1
            dest.write_bytes(await uf.read())
            saved.append(dest)
            names.append(name)

    origin = "memory" if (refs and not files) else "upload"
    st: SourceType = source_type if source_type in ("image", "images", "video") else _classify(names or refs)  # type: ignore[assignment]

    job_input = JobInput(
        owner=principal.owner_key,
        source_type=st,
        files=saved,
        original_filenames=names,
        origin=origin,
        memory_refs=refs,
        intent=intent if intent in ("auto", "object", "scene") else "auto",  # type: ignore[arg-type]
        requested_engine=engine or None,
        requested_format=format or None,
        requested_model=model or None,
    )
    return _jobs(request).create_job(job_input)


@router.get("/jobs/{job_id}", response_model=Job)
def get_job(job_id: str, request: Request, principal: Principal = Depends(require_principal)):
    job = _store(request).get_job(job_id)
    if not job or job.owner != principal.owner_key:
        raise HTTPException(404, "Job not found")
    return job


@router.get("/assets")
def list_assets(request: Request, principal: Principal = Depends(require_principal)):
    return {"assets": [a.model_dump(mode="json") for a in _store(request).list_assets(principal.owner_key)]}


@router.get("/assets/{asset_id}")
def get_asset(asset_id: str, request: Request, principal: Principal = Depends(require_principal)):
    asset = _store(request).get_asset(asset_id)
    if not asset or asset.owner != principal.owner_key:
        raise HTTPException(404, "Asset not found")
    return asset.model_dump(mode="json")


@router.get("/assets/{asset_id}/file")
def get_asset_file(
    asset_id: str,
    request: Request,
    format: Optional[str] = None,
    principal: Principal = Depends(require_principal),
):
    store = _store(request)
    asset = store.get_asset(asset_id)
    if not asset or asset.owner != principal.owner_key:
        raise HTTPException(404, "Asset not found")
    fmt = format or next(iter(asset.formats), None)
    if not fmt:
        raise HTTPException(404, "Asset has no downloadable formats")
    path = store.asset_file(asset_id, fmt)
    if not path:
        raise HTTPException(404, f"Format '{fmt}' not available")
    return FileResponse(
        path, filename=f"{asset_id}.{fmt}", media_type="model/gltf-binary" if fmt == "glb" else None
    )


@router.get("/assets/{asset_id}/thumbnail")
def get_thumbnail(asset_id: str, request: Request, principal: Principal = Depends(require_principal)):
    store = _store(request)
    asset = store.get_asset(asset_id)
    if not asset or asset.owner != principal.owner_key:
        raise HTTPException(404, "Asset not found")
    path = store.thumbnail_file(asset_id)
    if not path:
        raise HTTPException(404, "No thumbnail")
    return FileResponse(path, media_type="image/webp")


@router.get("/memory/media")
async def list_memory_media(
    request: Request,
    type: str = "image",
    principal: Principal = Depends(require_principal),
):
    """List the user's photos/videos in Companion memory, to turn into splats."""
    media = await _jobs(request).memory.list_media(principal.owner_key, media_type=type)
    return {"media": [m.model_dump(mode="json") for m in media]}
