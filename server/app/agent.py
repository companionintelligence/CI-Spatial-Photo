"""Narrow stdio MCP server for an owner's existing Photo HTTP service.

Only a deployment setting selects the server. No agent-supplied URL, local
filename or arbitrary HTTP request crosses the boundary.
"""
from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from mcp.server.mcpserver import MCPServer


def connection() -> tuple[str, dict[str, str]]:
    origin = os.environ.get("PHOTO_ORIGIN", "http://127.0.0.1:18831").rstrip("/")
    url = urlsplit(origin)
    if (not url.hostname or url.username is not None or url.path or url.query or url.fragment
            or "\\" in origin or any(c.isspace() for c in origin)):
        raise ValueError("Expected a Photo origin")
    loopback = url.hostname in {"127.0.0.1", "::1", "localhost"}
    if url.scheme != "https" and not (loopback and url.scheme == "http"):
        raise ValueError("Remote Photo requires HTTPS")
    headers = {}
    token_file = os.environ.get("PHOTO_TOKEN_FILE")
    if token_file:
        # Read again on every call so removing a grant takes effect immediately.
        token = Path(token_file).read_text(encoding="ascii").strip()
        if not token or not re.fullmatch(r"[!-~]{1,16384}", token):
            raise ValueError("Unavailable Photo credential")
        headers["Authorization"] = f"Bearer {token}"
    elif not loopback:
        raise ValueError("Remote Photo requires PHOTO_TOKEN_FILE")
    return origin, headers


async def request(method: str, path: str, **kwargs) -> dict:
    origin, headers = connection()
    async with httpx.AsyncClient(base_url=origin, headers=headers, follow_redirects=False,
                                 trust_env=False, timeout=30) as client:
        response = await client.request(method, "/api/v1/" + path, **kwargs)
    if not response.is_success:
        raise ValueError(f"Photo refused the request ({response.status_code})")
    return {} if response.status_code == 204 else response.json()


def checked(value: str, pattern: str) -> str:
    if not re.fullmatch(pattern, value):
        raise ValueError("Invalid Photo ID")
    return value


def shares(asset_id: str) -> str:
    return f"assets/{checked(asset_id, r'a_[a-f0-9]{16}')}/shares"


server = MCPServer("companion-spatial-photo")


@server.tool()
async def list_scenes() -> list[dict]:
    """List up to 50 private library scenes without source URLs or credentials."""
    assets = (await request("GET", "assets"))["assets"]
    return [{k: a.get(k) for k in ("asset_id", "kind", "engine", "created_at")} for a in assets[:50]]


@server.tool()
async def reconstruct_memory(event_id: UUID) -> dict:
    """Make a private depth draft from a saved photo or one still from a clip. Returns the job ID."""
    result = await request("POST", "memory/selection", json={"event_id": str(event_id)})
    item, = result["media"]
    kind = item["kind"]
    if kind not in ("image", "video") or not item["ref"].startswith("memory-event:"):
        raise ValueError("Expected a saved Memory photo or video")
    job = await request("POST", "jobs", data={
        "memory_refs": json.dumps([item["ref"]]), "source_type": kind, "intent": "scene",
        "engine": "depth-" + kind, "private_draft": "true",
    })
    return {"job_id": job["job_id"], "status": job["status"], "source_type": kind}


@server.tool()
async def get_job(job_id: str) -> dict:
    """Check reconstruction progress and get the resulting asset ID."""
    job = await request("GET", "jobs/" + checked(job_id, r"job_[a-f0-9]{16}"))
    return {k: job.get(k) for k in ("status", "engine", "asset_id")}


@server.tool()
async def list_postcard_links(asset_id: str) -> dict:
    """List the scene's share IDs and expirations. Keys are never recovered."""
    return await request("GET", shares(asset_id))


@server.tool()
async def revoke_postcard_link(asset_id: str, share_id: str) -> dict:
    """Revoke one guest link on the owner's request."""
    grant = checked(share_id, r"[a-f0-9]{32}")
    links = await list_postcard_links(asset_id)
    if not any(row["share_id"] == grant for row in links["shares"]):
        return {"error": "not found"}
    await request("DELETE", shares(asset_id) + "/" + grant)
    return {"revoked": True}


if os.environ.get("PHOTO_ALLOW_SHARING") == "1":
    @server.tool()
    async def create_postcard_link(asset_id: str, days: int = 1) -> dict:
        """On explicit request, give anyone with this link access for 1, 7 or 30 days."""
        if days not in (1, 7, 30):
            raise ValueError("Choose 1, 7 or 30 days")
        return await request("POST", shares(asset_id), params={"days": days})


def main() -> None:
    logging.getLogger("httpx").setLevel(logging.WARNING)
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
