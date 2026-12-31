"""Browser-facing REST API (mounted at /api/v1)."""

from __future__ import annotations

import asyncio
import json
import re
import secrets
from datetime import timedelta
from pathlib import Path
from typing import Optional
from urllib.parse import urljoin, urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field, ValidationError

from .auth import Principal, require_principal
from .config import Settings, get_settings
from .models import Asset, EngineResult, FillMode, Job, JobInput, Postcard, SourceType

router = APIRouter(prefix="/api/v1")

PHOTO_PORTAL_CLIENT = "ci-photo-time-machine"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
DEVICE_TOKEN_PATH = "/api/auth/device/token"
# A cold issuer can take longer than a discovery request to sign a grant.
# Stay inside the viewer's 40s deadline, including connection and body reads.
TOKEN_EXCHANGE_SECONDS = 30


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
    delivery_key: Optional[str] = Field(default=None, pattern=r"^[0-9a-f]{64}$", repr=False)


class PortalDeviceAck(PortalDeviceToken):
    delivery_key: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)


def _token_reply(response: httpx.Response) -> JSONResponse:
    headers = {"Cache-Control": "no-store"}
    temporary = response.status_code in (408, 429, 502, 503, 504)
    if temporary and (retry := response.headers.get("Retry-After")):
        headers["Retry-After"] = retry
    if not response.is_redirect:
        try:
            return JSONResponse(response.json(), status_code=response.status_code, headers=headers)
        except ValueError:
            # A starting gateway can return HTML instead of an OAuth response.
            if temporary:
                return JSONResponse({"error": "temporarily_unavailable"},
                                    status_code=response.status_code, headers=headers)
    return JSONResponse({"error": "invalid_response"}, status_code=502, headers=headers)


async def _portal_relay(settings: Settings, path: str, *, body: dict | None = None,
                        authorization: str | None = None) -> JSONResponse:
    url = f"{_portal_origin(settings)}{path}"
    headers = {"Authorization": authorization} if authorization else {}
    exchange = path == DEVICE_TOKEN_PATH
    timeout = httpx.Timeout(12, read=TOKEN_EXCHANGE_SECONDS) if exchange else 12
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            if exchange:
                # No automatic POST retries. Only the device
                # knows whether it still wants to poll this single-use code.
                response = await asyncio.wait_for(client.post(url, json=body, headers=headers),
                                                  timeout=TOKEN_EXCHANGE_SECONDS)
                return _token_reply(response)
            response = (await client.post(url, json=body, headers=headers) if body is not None
                        else await client.get(url, headers=headers))
        if response.is_redirect:
            raise HTTPException(502, "Portal returned a redirect")
        return JSONResponse(response.json(), status_code=response.status_code,
                            headers={"Cache-Control": "no-store"})
    except (httpx.RequestError, asyncio.TimeoutError) as error:
        if exchange:
            return JSONResponse({"error": "temporarily_unavailable"}, status_code=503,
                                headers={"Cache-Control": "no-store"})
        raise HTTPException(502, "Could not reach Portal") from error
    except ValueError as error:
        raise HTTPException(502, "Could not reach Portal") from error


@router.get("/portal/config")
def portal_config(settings: Settings = Depends(get_settings)):
    # A hosted viewer still uses Portal discovery. The authenticated Hub pair
    # can connect to itself even when the private issuer has no device listing.
    return {"issuer": _portal_origin(settings), "use_current_hub": not settings.auth_disabled,
            "device_delivery": not settings.auth_disabled}


@router.post("/portal/device/code")
async def portal_device_code(body: PortalDeviceCode, settings: Settings = Depends(get_settings)):
    return await _portal_relay(settings, "/api/auth/device/code", body={
        "client_id": PHOTO_PORTAL_CLIENT, "scope": "openid",
        "device_name": "Photo Time Machine", "device_platform": body.device_platform,
    })


@router.post("/portal/device/token")
async def portal_device_token(body: PortalDeviceToken, request: Request,
                              settings: Settings = Depends(get_settings)):
    async def exchange():
        return await _portal_relay(settings, DEVICE_TOKEN_PATH, body={
            "client_id": PHOTO_PORTAL_CLIENT, "grant_type": DEVICE_GRANT,
            "device_code": body.device_code,
        })

    if settings.auth_disabled or not body.delivery_key:
        return await exchange()
    return await request.app.state.portal_deliveries.deliver(
        _portal_origin(settings), body.device_code, body.delivery_key, exchange)


@router.post("/portal/device/ack", status_code=204)
async def portal_device_ack(body: PortalDeviceAck, request: Request,
                            settings: Settings = Depends(get_settings)):
    request.app.state.portal_deliveries.acknowledge(
        _portal_origin(settings), body.device_code, body.delivery_key)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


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
    private_draft: bool = Form(default=False),
    background_fill: FillMode = Form(default="off"),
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
    if origin == "memory" and settings.ci_memory_graphql_url and any(not ref.startswith("memory-event:") for ref in refs):
        raise HTTPException(400, "Select media from the connected Companion Memory library.")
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
        private_draft=private_draft,
        background_fill=background_fill,
    )
    return _jobs(request).create_job(job_input)


@router.get("/jobs/{job_id}", response_model=Job)
def get_job(job_id: str, request: Request, principal: Principal = Depends(require_principal)):
    job = _store(request).get_job(job_id)
    if not job or job.owner != principal.owner_key:
        raise HTTPException(404, "Job not found")
    return job


@router.get("/jobs")
def list_jobs(request: Request, principal: Principal = Depends(require_principal)):
    return {"jobs": _store(request).list_jobs(principal.owner_key)[:60]}


@router.post("/jobs/{job_id}/cancel", response_model=Job)
def cancel_job(job_id: str, request: Request, principal: Principal = Depends(require_principal)):
    return _jobs(request).cancel(get_job(job_id, request, principal))


@router.post("/jobs/{job_id}/retry", response_model=Job)
async def retry_job(job_id: str, request: Request, principal: Principal = Depends(require_principal)):
    job = get_job(job_id, request, principal)
    if job.status not in ("error", "cancelled"):
        raise HTTPException(409, "Only failed or cancelled jobs can be retried.")
    try:
        return _jobs(request).retry(job)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@router.get("/assets")
def list_assets(request: Request, principal: Principal = Depends(require_principal)):
    return {"assets": [a.model_dump(mode="json") for a in _store(request).list_assets(principal.owner_key)]}


def _owner_asset(asset_id: str, request: Request, principal: Principal) -> Asset:
    asset = _store(request).get_asset(asset_id)
    if not asset or asset.owner != principal.owner_key:
        raise HTTPException(404, "Asset not found")
    return asset


def _readable_asset(
    asset_id: str,
    request: Request,
    settings: Settings = Depends(get_settings),
    authorization: Optional[str] = Header(default=None),
    x_postcard_key: Optional[str] = Header(default=None),
) -> tuple[Asset, bool]:
    store = _store(request)
    asset = store.get_asset(asset_id)
    if not asset:
        raise HTTPException(404, "Asset not found")
    if x_postcard_key:
        if store.accepts_share(asset_id, x_postcard_key):
            return asset, True
        raise HTTPException(404, "This postcard link is expired or revoked.")
    principal = require_principal(authorization, settings)
    if asset.owner != principal.owner_key:
        raise HTTPException(404, "Asset not found")
    return asset, False


@router.get("/assets/{asset_id}")
def get_asset(request: Request, access: tuple[Asset, bool] = Depends(_readable_asset)):
    asset, guest = access
    return _asset_response(asset, guest, None if guest else _jobs(request).memory.event_url(asset))


def _asset_response(asset: Asset, guest: bool, memory_url: str | None = None) -> JSONResponse:
    data = asset.model_dump(mode="json")
    if guest:
        data.update(owner="", source_filenames=[], source_memory_refs=[], source_title=None,
                    memory_id=None, share_url="", tags=[])
    elif memory_url:
        data["memory_url"] = memory_url
    return JSONResponse(data, headers={"Cache-Control": "private, no-store"})


def _shared_asset(
    asset_id: str, request: Request, x_postcard_key: Optional[str] = Header(default=None),
) -> Asset:
    store = _store(request)
    if x_postcard_key and store.accepts_share(asset_id, x_postcard_key):
        asset = store.get_asset(asset_id)
        if asset:
            return asset
    raise HTTPException(404, "This postcard link is invalid, expired, or revoked.",
                        headers={"Cache-Control": "private, no-store"})


@router.get("/shared/{asset_id}")
def get_shared_asset(asset: Asset = Depends(_shared_asset)):
    return _asset_response(asset, guest=True)


@router.put("/assets/{asset_id}/postcard")
def save_postcard(
    asset_id: str, postcard: Postcard, request: Request,
    principal: Principal = Depends(require_principal),
):
    asset = _owner_asset(asset_id, request, principal)
    asset.postcard = postcard
    _store(request).save_asset_metadata(asset)
    return asset


@router.put("/assets/{asset_id}/postcard-cover")
async def save_postcard_cover(
    asset_id: str, request: Request, cover: UploadFile, postcard: str = Form(...),
    principal: Principal = Depends(require_principal),
):
    from io import BytesIO
    from PIL import Image, UnidentifiedImageError

    asset = _owner_asset(asset_id, request, principal)
    try:
        asset.postcard = Postcard.model_validate_json(postcard)
    except ValidationError as error:
        raise HTTPException(422, "Enter a valid title and opening view.") from error
    content = await cover.read(2 * 1024 * 1024 + 1)
    if len(content) > 2 * 1024 * 1024:
        raise HTTPException(413, "The cover must be under 2 MB.")
    try:
        with Image.open(BytesIO(content), formats=["JPEG", "PNG", "WEBP"]) as poster:
            if poster.width > 1920 or poster.height > 1080:
                raise HTTPException(422, "The cover dimensions are too large.")
            output = BytesIO()
            poster.convert("RGB").save(output, format="WEBP", quality=84)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "The cover could not be opened.") from error
    return _store(request).save_cover(asset, output.getvalue())


@router.get("/assets/{asset_id}/shares")
def list_shares(asset_id: str, request: Request, principal: Principal = Depends(require_principal)):
    _owner_asset(asset_id, request, principal)
    return {"shares": _store(request).list_shares(asset_id)}


@router.post("/assets/{asset_id}/shares")
def create_share(
    asset_id: str, request: Request, days: int = 7,
    principal: Principal = Depends(require_principal),
    settings: Settings = Depends(get_settings),
):
    _owner_asset(asset_id, request, principal)
    if days not in (1, 7, 30):
        raise HTTPException(400, "Choose a one, seven, or thirty day link.")
    share_id, token, expires = _store(request).create_share(asset_id, timedelta(days=days))
    return {
        "share_id": share_id, "expires_at": expires,
        "url": settings.postcard_url(asset_id, f"{share_id}.{token}"),
    }


@router.post("/assets/{asset_id}/ar-model")
def create_ar_model_access(
    asset_id: str, request: Request, principal: Principal = Depends(require_principal),
):
    asset = _owner_asset(asset_id, request, principal)
    if "glb" not in asset.formats or not _store(request).asset_file(asset_id, "glb"):
        raise HTTPException(404, "This scene has no AR model.")
    share_id, token, _ = _store(request).create_share(asset_id, timedelta(minutes=5), scope="ar")
    return JSONResponse({"key": f"{share_id}.{token}"}, headers={"Cache-Control": "private, no-store"})


@router.get("/assets/{asset_id}/ar-model")
def get_ar_model(asset_id: str, request: Request, key: str):
    store = _store(request)
    if not store.accepts_share(asset_id, key, scope="ar"):
        raise HTTPException(404, "This AR handoff has expired. Open it again from Photo Time Machine.")
    path = store.asset_file(asset_id, "glb")
    if not path:
        raise HTTPException(404, "This scene has no AR model.")
    return FileResponse(path, filename=f"{asset_id}.glb", media_type="model/gltf-binary",
                        headers={"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"})


@router.delete("/assets/{asset_id}/shares/{share_id}", status_code=204)
def revoke_share(
    asset_id: str, share_id: str, request: Request,
    principal: Principal = Depends(require_principal),
):
    _owner_asset(asset_id, request, principal)
    _store(request).revoke_share(asset_id, share_id)


@router.post("/panoramas")
async def save_panorama(
    request: Request, file: UploadFile, cover: UploadFile, postcard: str = Form(...),
    principal: Principal = Depends(require_principal),
    settings: Settings = Depends(get_settings),
):
    import shutil
    from io import BytesIO
    from tempfile import TemporaryDirectory

    from PIL import Image, UnidentifiedImageError

    try:
        card = Postcard.model_validate_json(postcard)
    except ValidationError as error:
        raise HTTPException(422, "Enter a valid postcard title and opening view.") from error
    extension = Path(file.filename or "").suffix.lower().lstrip(".")
    formats = {"jpg": "JPEG", "jpeg": "JPEG", "png": "PNG", "webp": "WEBP"}
    if extension not in {*formats, "hdr", "exr"}:
        raise HTTPException(415, "Choose an EXR, HDR, JPEG, PNG, or WebP panorama.")
    limit = 128 * 1024 * 1024
    if file.size is not None and file.size > limit:
        raise HTTPException(413, "The panorama must be under 128 MB.")
    cover_bytes = await cover.read(2 * 1024 * 1024 + 1)
    if len(cover_bytes) > 2 * 1024 * 1024:
        raise HTTPException(413, "The cover must be under 2 MB.")
    with TemporaryDirectory(dir=settings.asset_dir) as temporary:
        source = Path(temporary) / f"source.{extension}"
        total = 0
        with source.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > limit:
                    raise HTTPException(413, "The panorama must be under 128 MB.")
                output.write(chunk)
        with source.open("rb") as stream:
            signature = stream.read(16)
        if (extension == "exr" and not signature.startswith(b"\x76\x2f\x31\x01")
                or extension == "hdr" and not signature.startswith((b"#?RADIANCE", b"#?RGBE"))):
            raise HTTPException(422, "The panorama format does not match its file.")
        thumbnail = Path(temporary) / "cover.webp"
        try:
            if extension in formats:
                with Image.open(source, formats=[formats[extension]]) as image:
                    if abs(image.width / image.height - 2) > 0.025:
                        raise HTTPException(422, "Choose a 2:1 equirectangular panorama.")
                    image.verify()
            with Image.open(BytesIO(cover_bytes), formats=["JPEG", "PNG", "WEBP"]) as poster:
                if poster.width > 1920 or poster.height > 1080:
                    raise HTTPException(422, "The cover dimensions are too large.")
                poster.convert("RGB").save(thumbnail, quality=84)
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
            raise HTTPException(422, "The panorama or its cover could not be opened.") from error
        asset_id = f"a_{secrets.token_hex(8)}"
        asset = Asset(
            asset_id=asset_id, owner=principal.owner_key, kind="panorama", engine="panorama",
            source_type="image", source_filenames=[Path(file.filename or "panorama").name],
            private=True, postcard=card, share_url=settings.share_url(asset_id), tags=["360"],
        )
        store = _store(request)
        try:
            return store.persist_asset(asset, EngineResult(
                kind="panorama", master_path=source, master_format=extension, thumbnail_path=thumbnail,
            ))
        except Exception:
            shutil.rmtree(store.asset_dir(asset_id), ignore_errors=True)
            raise


@router.get("/assets/{asset_id}/file")
def get_asset_file(
    asset_id: str,
    request: Request,
    format: Optional[str] = None,
    access: tuple[Asset, bool] = Depends(_readable_asset),
):
    asset, _ = access
    return _asset_file_response(asset, request, format)


@router.get("/shared/{asset_id}/file")
def get_shared_asset_file(request: Request, format: Optional[str] = None, asset: Asset = Depends(_shared_asset)):
    return _asset_file_response(asset, request, format)


def _asset_file_response(asset: Asset, request: Request, format: Optional[str]) -> FileResponse:
    fmt = format or next(iter(asset.formats), None)
    if not fmt:
        raise HTTPException(404, "Asset has no downloadable formats")
    path = _store(request).asset_file(asset.asset_id, fmt)
    if not path:
        raise HTTPException(404, f"Format '{fmt}' not available")
    return FileResponse(path, filename=f"{asset.asset_id}.{fmt}",
                        media_type="model/gltf-binary" if fmt == "glb" else None,
                        headers={"Cache-Control": "private, no-store"})


@router.get("/assets/{asset_id}/thumbnail")
def get_thumbnail(asset_id: str, request: Request, _: tuple[Asset, bool] = Depends(_readable_asset)):
    path = _store(request).thumbnail_file(asset_id)
    if not path:
        raise HTTPException(404, "No thumbnail")
    return FileResponse(path, media_type="image/webp", headers={"Cache-Control": "private, no-store"})


class MemorySelection(BaseModel):
    event_id: UUID


@router.post("/memory/selection")
async def select_memory_photo(
    request: Request, selection: MemorySelection, principal: Principal = Depends(require_principal),
):
    """Resolve one Portal handoff on the owner's configured Memory, without scanning their timeline."""
    try:
        item = await _jobs(request).memory.selected_photo(principal.owner_key, selection.event_id)
    except (ValueError, KeyError, TypeError, httpx.HTTPError) as exc:
        raise HTTPException(502, "Unable to read Companion Memory.") from exc
    if item is None:
        raise HTTPException(404, "Photo unavailable in this Memory.")
    return JSONResponse({"media": [item.model_dump(mode="json")], "status": "ready"},
                        headers={"Cache-Control": "private, no-store"})


@router.get("/memory/media")
async def list_memory_media(
    request: Request,
    type: str = "image",
    after: Optional[str] = Query(default=None, max_length=2048),
    principal: Principal = Depends(require_principal),
):
    """List the user's photos/videos in Companion memory, to turn into splats."""
    if type not in ("image", "video"):
        raise HTTPException(400, "Choose Photos or Videos.")
    memory = _jobs(request).memory
    status, media, cursor = await memory.media_page(principal.owner_key, media_type=type, after=after)
    items = []
    for item in media:
        row = item.model_dump(mode="json")
        # Signed MCP preview paths are relative to Memory, not the Photo viewer.
        if item.thumbnail_url and item.thumbnail_url.startswith("/"):
            row["thumbnail_url"] = urljoin(memory.settings.ci_memory_mcp_url, item.thumbnail_url)
        items.append(row)
    return JSONResponse({"status": status, "media": items, **({"next_cursor": cursor} if cursor else {})},
                        headers={"Cache-Control": "private, no-store"})
