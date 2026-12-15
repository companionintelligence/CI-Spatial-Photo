"""Agent-facing MCP server.

Exposes the app's capabilities as MCP tools so Companion agents (Hermes, OpenClaw, Claude
Code) can create and share 3D assets — including turning a photo/video that already lives in
Companion memory into an explorable splat. Built lazily so the REST API runs even if the
optional ``mcp`` package isn't installed.
"""

import logging
from typing import Optional

from .auth import require_principal
from .config import Settings
from .jobs import JobManager
from .models import JobInput
from .routes import _classify
from .storage import Store

log = logging.getLogger("ptm")

# Where the streamable-HTTP app answers *within* its own sub-app. It is mounted at /mcp by
# main.py, so the route inside it is the root and the surface lands on /mcp/.
STREAMABLE_HTTP_PATH = "/"

# Reported to agents as serverInfo.version. Kept in step with the FastAPI app's version.
SERVER_VERSION = "2.0.0"


def build_mcp(jobs: JobManager, store: Store, settings: Settings):
    """Create the MCPServer, or return None if the mcp package is unavailable."""
    try:
        from mcp.server.mcpserver import Context, MCPServer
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
    def caller(ctx: Context) -> str:
        headers = ctx.headers or {}
        return require_principal(headers.get("authorization"), settings).owner_key

    @mcp.tool()
    def list_engines(ctx: Context) -> list[dict]:
        """List available 3D engines and what inputs/outputs each supports."""
        caller(ctx)
        return [c.model_dump() for c in jobs.registry.capabilities(settings)]

    @mcp.tool()
    def image_to_3d(source: str, ctx: Context, intent: str = "auto", engine: Optional[str] = None, private_draft: bool = False) -> dict:
        """Turn a single image into a 3D asset.

        `source` is an image URL or a Companion-memory ref. `intent` is 'object' (full 3D
        object), 'scene' (monocular scene/portal), or 'auto'. Returns a job; poll get_job.
        """
        job = jobs.create_job(JobInput(
            owner=caller(ctx), source_type="image", origin="memory", memory_refs=[source],
            intent=intent if intent in ("auto", "object", "scene") else "auto",  # type: ignore[arg-type]
            requested_engine=engine or None,
            private_draft=private_draft,
        ))
        return job.model_dump(mode="json")

    @mcp.tool()
    def media_to_3d(sources: list[str], ctx: Context, intent: str = "auto", engine: Optional[str] = None,
                    private_draft: bool = False, source_type: Optional[str] = None) -> dict:
        """Turn multiple images or a video (URLs or memory refs) into a reconstructed 3D scene."""
        st = source_type if source_type in ("image", "images", "video") else _classify(sources)
        job = jobs.create_job(JobInput(
            owner=caller(ctx), source_type=st, origin="memory", memory_refs=sources,
            intent=intent if intent in ("auto", "object", "scene") else "auto",  # type: ignore[arg-type]
            requested_engine=engine or None,
            private_draft=private_draft,
        ))
        return job.model_dump(mode="json")

    @mcp.tool()
    def get_job(job_id: str, ctx: Context) -> dict:
        """Poll a job's status. When status is 'done', `asset_id` is populated."""
        owner = caller(ctx)
        job = store.get_job(job_id)
        return job.model_dump(mode="json") if job and job.owner == owner else {"error": "not found"}

    @mcp.tool()
    def list_assets(ctx: Context) -> list[dict]:
        """List created 3D assets with their share URLs."""
        return [a.model_dump(mode="json") for a in store.list_assets(caller(ctx))]

    @mcp.tool()
    def get_asset(asset_id: str, ctx: Context) -> dict:
        """Get full metadata for one asset, including share_url and available formats."""
        owner = caller(ctx)
        asset = store.get_asset(asset_id)
        return asset.model_dump(mode="json") if asset and asset.owner == owner else {"error": "not found"}

    @mcp.tool()
    def get_share_url(asset_id: str, ctx: Context) -> dict:
        """Get the public /view/:assetId share link for an asset."""
        owner = caller(ctx)
        asset = store.get_asset(asset_id)
        if not asset or asset.owner != owner:
            return {"error": "not found"}
        if asset.private:
            return {"asset_id": asset_id, "draft_url": asset.share_url, "visibility": "private"}
        return {"asset_id": asset_id, "share_url": asset.share_url}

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
    return mcp.streamable_http_app(
        streamable_http_path=STREAMABLE_HTTP_PATH,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=settings.mcp_host_allowlist,
            allowed_origins=settings.mcp_origin_allowlist,
        ),
    )
