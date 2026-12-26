"""Agent-facing MCP server.

Exposes the app's capabilities as MCP tools so Companion agents (Hermes, OpenClaw, Claude
Code) can create and share 3D assets — including turning a photo/video that already lives in
Companion memory into an explorable splat. Built lazily so the REST API runs even if the
optional ``mcp`` package isn't installed.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Optional
from uuid import UUID

import httpx

from fastapi import HTTPException
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from .auth import Principal, principal_from_authorization
from .config import Settings
from .jobs import JobManager
from .models import JobInput
from .routes import _classify
from .storage import Store

log = logging.getLogger("ptm")

try:
    # Optional like MCPServer itself: REST must still start without the [mcp] extra.
    from mcp.server.mcpserver import Context
except Exception:  # noqa: BLE001
    Context = None  # type: ignore[assignment,misc]

# Where the streamable-HTTP app answers *within* its own sub-app. It is mounted at /mcp by
# main.py, so the route inside it is the root and the surface lands on /mcp/.
STREAMABLE_HTTP_PATH = "/"

# Reported to agents as serverInfo.version. Kept in step with the FastAPI app's version.
SERVER_VERSION = "2.3.0"


def _request_principal(ctx: Context) -> Principal:
    """Use the principal verified on this HTTP message, never a shared agent owner."""
    principal = getattr(ctx.request_context.request.state, "photo_principal", None)
    if not isinstance(principal, Principal):
        raise PermissionError("MCP request has no verified principal")
    return principal


class PrincipalMCPApp:
    """Authenticate every MCP HTTP verb before it reaches the mounted transport."""

    def __init__(self, app: ASGIApp, settings: Settings):
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            try:
                principal = principal_from_authorization(
                    Headers(scope=scope).get("authorization"), self.settings
                )
            except HTTPException as exc:
                response = JSONResponse(
                    {"detail": exc.detail},
                    status_code=exc.status_code,
                    headers={"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None,
                )
                await response(scope, receive, send)
                return
            scope.setdefault("state", {})["photo_principal"] = principal
        await self.app(scope, receive, send)


def build_mcp(jobs: JobManager, store: Store, settings: Settings):
    """Create the MCPServer, or return None if the mcp package is unavailable."""
    try:
        from mcp.server.mcpserver import MCPServer
    except Exception as exc:  # noqa: BLE001
        # Log the reason, don't just swallow it. This handler turns a missing MCP surface
        # into a warning rather than a crash, which is what let `mcp` 2.0's rename of
        # FastMCP to MCPServer hide behind a line claiming the package was "not installed"
        # while it was installed and importable. The symmetric trap is live now that the
        # extra is floored at 2.x: an environment that resolves to 1.x has no
        # `mcp.server.mcpserver`, and the message has to say so rather than guess.
        log.warning("MCP surface unavailable: %s: %s", type(exc).__name__, exc)
        return None

    # `version` is new in 2.x and worth setting: 1.x had no such argument and the lowlevel
    # server filled serverInfo.version with the *mcp library's* version, so agents were told
    # "1.30.0" for this server. 2.x drops that fallback and would report an empty string.
    # Neither is useful — report the app's own version, matching /healthz and the OpenAPI doc.
    mcp = MCPServer("photo-time-machine", version=SERVER_VERSION)

    @mcp.tool()
    def list_engines() -> list[dict]:
        """List available 3D engines and what inputs/outputs each supports."""
        return [c.model_dump() for c in jobs.registry.capabilities(settings)]

    @mcp.tool()
    async def reconstruct_memory(event_id: UUID, ctx: Context) -> dict:
        """Create one private scene from a saved photo or a still from a saved video.

        Use only the UUID from the user's Memory event. No URL, bearer or owner is accepted.
        Poll get_job for the resulting asset. This does not create a guest link.
        """
        owner = _request_principal(ctx).owner_key
        try:
            selected = await jobs.memory.selected_photo(owner, event_id)
        except (ValueError, KeyError, TypeError, httpx.HTTPError):
            return {"error": "Memory unavailable"}
        if selected is None:
            return {"error": "not found"}
        job = jobs.create_job(JobInput(
            owner=owner, source_type=selected.kind, origin="memory", memory_refs=[selected.ref],
            intent="scene", requested_engine=f"depth-{selected.kind}", private_draft=True,
        ))
        return {"job_id": job.job_id, "status": job.status, "source_type": selected.kind}

    @mcp.tool()
    def image_to_3d(source: str, ctx: Context, intent: str = "auto", engine: Optional[str] = None) -> dict:
        """Turn a single image into a 3D asset.

        `source` is an image URL or a Companion-memory ref. `intent` is 'object' (full 3D
        object), 'scene' (monocular scene/portal), or 'auto'. Returns a job; poll get_job.
        """
        job = jobs.create_job(JobInput(
            owner=_request_principal(ctx).owner_key, source_type="image", origin="memory", memory_refs=[source],
            intent=intent if intent in ("auto", "object", "scene") else "auto",  # type: ignore[arg-type]
            requested_engine=engine or None,
        ))
        return job.model_dump(mode="json")

    @mcp.tool()
    def media_to_3d(sources: list[str], ctx: Context, intent: str = "auto", engine: Optional[str] = None) -> dict:
        """Turn multiple images or a video (URLs or memory refs) into a reconstructed 3D scene."""
        st = _classify(sources)
        job = jobs.create_job(JobInput(
            owner=_request_principal(ctx).owner_key, source_type=st, origin="memory", memory_refs=sources,
            intent=intent if intent in ("auto", "object", "scene") else "auto",  # type: ignore[arg-type]
            requested_engine=engine or None,
        ))
        return job.model_dump(mode="json")

    @mcp.tool()
    def get_job(job_id: str, ctx: Context) -> dict:
        """Poll a job's status. When status is 'done', `asset_id` is populated."""
        job = store.get_job(job_id)
        return job.model_dump(mode="json") if job and job.owner == _request_principal(ctx).owner_key else {"error": "not found"}

    @mcp.tool()
    def list_assets(ctx: Context) -> list[dict]:
        """List created 3D assets with their share URLs."""
        return [a.model_dump(mode="json") for a in store.list_assets(_request_principal(ctx).owner_key)]

    @mcp.tool()
    def get_asset(asset_id: str, ctx: Context) -> dict:
        """Get full metadata for one asset, including share_url and available formats."""
        asset = store.get_asset(asset_id)
        return asset.model_dump(mode="json") if asset and asset.owner == _request_principal(ctx).owner_key else {"error": "not found"}

    @mcp.tool()
    def get_share_url(asset_id: str, ctx: Context) -> dict:
        """Get the owner’s viewer URL for an asset."""
        asset = store.get_asset(asset_id)
        if not asset or asset.owner != _request_principal(ctx).owner_key:
            return {"error": "not found"}
        return {"asset_id": asset_id, "share_url": asset.share_url}

    @mcp.tool()
    def create_postcard_link(asset_id: str, ctx: Context, days: int = 7) -> dict:
        """Create a guest link for a scene that the authenticated caller owns."""
        if days not in (1, 7, 30):
            return {"error": "Choose a one, seven, or thirty day link."}
        asset = store.get_asset(asset_id)
        if not asset or asset.owner != _request_principal(ctx).owner_key:
            return {"error": "not found"}
        share_id, token, expires = store.create_share(asset_id, timedelta(days=days))
        return {
            "share_id": share_id, "expires_at": expires.isoformat(),
            "url": settings.postcard_url(asset_id, f"{share_id}.{token}"),
        }

    @mcp.tool()
    def list_postcard_links(asset_id: str, ctx: Context) -> dict:
        """List guest link IDs and expiration dates, without exposing the guest keys."""
        asset = store.get_asset(asset_id)
        if not asset or asset.owner != _request_principal(ctx).owner_key:
            return {"error": "not found"}
        return {"shares": store.list_shares(asset_id)}

    @mcp.tool()
    def revoke_postcard_link(asset_id: str, share_id: str, ctx: Context) -> dict:
        """Revoke a specific guest link when the owner requests it. Other links stay valid."""
        asset = store.get_asset(asset_id)
        if not asset or asset.owner != _request_principal(ctx).owner_key:
            return {"error": "not found"}
        if not any(row["share_id"] == share_id for row in store.list_shares(asset_id)):
            return {"error": "not found"}
        store.revoke_share(asset_id, share_id)
        return {"revoked": True}

    return mcp


def build_mcp_app(mcp, settings: Settings):
    """Build the mounted streamable-HTTP ASGI app for `mcp`.

    Separate from build_mcp() because `mcp` 2.x moved the transport options — the path and
    the security settings alike — off the server constructor and onto the app factory. It
    stays in this module rather than in main.py so that importing `mcp` remains confined to
    the one module that is allowed to fail when the optional extra is absent.

    As a side effect this is what creates the StreamableHTTPSessionManager: `session_manager`
    raises RuntimeError until it has been called, so main.py must mount before its lifespan
    tries to run the manager.
    """
    from mcp.server.transport_security import TransportSecuritySettings

    # Hand the transport an explicit allowlist. Left to itself it derives a loopback-only
    # one from the `host` argument, and behind a reverse proxy — which is every deployment —
    # the inbound Host is the public name, so every agent request gets 421. See
    # Settings.mcp_host_allowlist.
    transport = mcp.streamable_http_app(
        streamable_http_path=STREAMABLE_HTTP_PATH,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=settings.mcp_host_allowlist,
            allowed_origins=settings.mcp_origin_allowlist,
        ),
    )
    return PrincipalMCPApp(transport, settings)
