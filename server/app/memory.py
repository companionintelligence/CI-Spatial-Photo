"""Companion memory integration over MCP (CI-Server / Hermes memory).

Two directions:

* **Read** — list a user's photos/videos in Companion memory and download one so it can be
  turned into a splat ("explore your own memories in 3D").
* **Write** — record each created 3D asset back into memory so the digital twin remembers it.

The exact CI-memory MCP tool names vary by deployment, so they are configurable and every call
is best-effort: if memory is unset or unreachable, reads return empty and writes are skipped —
a job never fails because of memory.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urljoin, urlsplit

import httpx

from .config import Settings
from .models import Asset, MemoryMedia

log = logging.getLogger("ptm.memory")

MEDIA_QUERY = """
query PostcardMedia($after: String) {
  search(input: {query: "", includeTypes: ["event"], sortBy: "time",
    sortOrder: "desc", first: 100, after: $after}) {
    pageInfo { hasNextPage endCursor }
    edges { node { ... on EventType {
      id title startTime timeSource locationName mediaContentType previewUrl mediaUrl
      participants(first: 12) { edges { node { name } } }
    } } }
  }
}
"""


class MemoryClient:
    def __init__(self, settings: Settings):
        self.settings = settings

    @property
    def enabled(self) -> bool:
        return self.settings.memory_enabled

    async def _call_tool(self, tool: str, args: dict[str, Any]) -> Optional[Any]:
        """Call a tool on the Companion memory MCP server. Returns parsed content or None."""
        if not self.settings.ci_memory_mcp_url:
            return None
        # streamable_http_client was `streamablehttp_client` before mcp 2.x. This client is
        # the reason the [mcp] extra is described as the server *and client* surface, so it
        # moves with the same pin.
        try:
            from mcp import ClientSession
            from mcp.client.streamable_http import streamable_http_client
        except Exception as exc:  # noqa: BLE001
            # Log the reason rather than asserting a cause. Claiming "not installed" when the
            # package is installed but renamed is exactly how the /mcp surface stayed dead
            # through two releases; memory fails just as quietly, so it gets the same
            # treatment.
            log.warning(
                "mcp client unavailable (%s: %s); skipping memory call %s",
                type(exc).__name__, exc, tool,
            )
            return None
        try:
            # 2.x yields (read, write); 1.x yielded a third get_session_id callback.
            headers = {"Authorization": f"Bearer {self.settings.ci_memory_token}"} if self.settings.ci_memory_token else {}
            async with httpx.AsyncClient(headers=headers, timeout=15) as client:
                async with streamable_http_client(self.settings.ci_memory_mcp_url, http_client=client) as (r, w):
                    async with ClientSession(r, w) as session:
                        await session.initialize()
                        result = await session.call_tool(tool, arguments=args)
            if getattr(result, "is_error", False):
                return None
            return _extract_content(result)
        except Exception as e:  # noqa: BLE001
            log.warning("memory tool %s failed: %s", tool, e)
            return None

    # ── Read ────────────────────────────────────────────────────────────────
    async def list_media(self, owner: str, media_type: str = "image", limit: int = 50) -> list[MemoryMedia]:
        _, media = await self.library(owner, media_type, limit)
        return media

    async def _events(self, client: httpx.AsyncClient):
        cursor = None
        for _ in range(8):
            response = await client.post(self.settings.ci_memory_graphql_url, json={
                "query": MEDIA_QUERY, "variables": {"after": cursor},
            })
            response.raise_for_status()
            payload = response.json()
            if payload.get("errors"):
                raise ValueError("Companion Memory rejected the media query.")
            results = payload["data"]["search"]
            for row in results["edges"]:
                yield row["node"]
            page = results["pageInfo"]
            following = page.get("endCursor")
            if not page["hasNextPage"] or not following or following == cursor:
                break
            cursor = following

    def _memory_url(self, raw: str) -> str:
        base = self.settings.ci_memory_graphql_url
        resolved = urljoin(base, raw)
        site, target = urlsplit(base), urlsplit(resolved)
        if not raw or site.scheme not in {"http", "https"} or (site.scheme, site.netloc) != (target.scheme, target.netloc):
            raise ValueError("Companion Memory returned media outside its configured origin.")
        return resolved

    async def library(self, owner: str, media_type: str = "image", limit: int = 50):
        if not self.enabled:
            return "disconnected", []
        if self.settings.ci_memory_token and owner != self.settings.ci_memory_owner:
            return "disconnected", []
        if self.settings.ci_memory_graphql_url:
            if not self.settings.ci_memory_token or owner != self.settings.ci_memory_owner:
                return "disconnected", []
            try:
                async with httpx.AsyncClient(headers={"Authorization": f"Bearer {self.settings.ci_memory_token}"}, timeout=12) as client:
                    rows = []
                    async for event in self._events(client):
                        if not str(event.get("mediaContentType") or "").startswith(media_type + "/") or not event.get("mediaUrl"):
                            continue
                        rows.append(MemoryMedia(
                            ref=f'memory-event:{event["id"]}', kind=media_type,
                            title=event.get("title"), place=event.get("locationName"),
                            created_at=event.get("startTime") if event.get("timeSource") != "ingest" else None,
                            people=[
                                edge["node"]["name"] for edge in (event.get("participants") or {}).get("edges", [])
                                if (edge.get("node") or {}).get("name")
                            ],
                            thumbnail_url=self._memory_url(event["previewUrl"]) if event.get("previewUrl") else None,
                        ))
                        if len(rows) == limit:
                            break
                return "ready", rows
            except (ValueError, KeyError, TypeError, httpx.HTTPError):
                return "unavailable", []
        data = await self._call_tool(
            "search_memory",
            {"owner": owner, "type": media_type, "limit": limit},
        )
        if data is None:
            return "unavailable", []
        items: list[MemoryMedia] = []
        for entry in _as_list(data):
            try:
                items.append(
                    MemoryMedia(
                        ref=str(entry.get("ref") or entry.get("id") or entry.get("url")),
                        kind="video" if media_type == "video" else "image",
                        title=entry.get("title"),
                        thumbnail_url=entry.get("thumbnail_url") or entry.get("url"),
                        created_at=entry.get("created_at"),
                        place=entry.get("place"),
                        people=[p for p in (entry.get("people") or []) if isinstance(p, str)],
                    )
                )
            except Exception:  # noqa: BLE001
                continue
        return "ready", items

    async def download_event(self, owner: str, ref: str, dest_dir: Path) -> Path:
        if not self.settings.ci_memory_graphql_url or owner != self.settings.ci_memory_owner or not self.settings.ci_memory_token:
            raise ValueError("Companion Memory is not connected for this owner.")
        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {self.settings.ci_memory_token}"}, timeout=30) as client:
            async for event in self._events(client):
                if ref != f'memory-event:{event["id"]}' or not event.get("mediaUrl"):
                    continue
                url = self._memory_url(event["mediaUrl"])
                dest_dir.mkdir(parents=True, exist_ok=True)
                filename = Path(urlsplit(url).path).name
                dest = dest_dir / (filename if filename not in ("", ".", "..") else "memory_media")
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    total = 0
                    with dest.open("wb") as output:
                        async for chunk in response.aiter_bytes():
                            total += len(chunk)
                            if total > 128 * 1024 * 1024:
                                raise ValueError("The Memory item exceeds the 128 MB limit.")
                            output.write(chunk)
                return dest
        raise ValueError("This media item is no longer available in Companion Memory.")

    async def download_media(self, ref: str, dest_dir: Path) -> Path:
        """Resolve a memory ref to a local file. Supports URL refs directly; otherwise asks the
        memory server to resolve a URL via a tool."""
        dest_dir.mkdir(parents=True, exist_ok=True)
        url = ref
        if not ref.lower().startswith(("http://", "https://")):
            resolved = await self._call_tool("get_media_url", {"ref": ref})
            url = _first_url(resolved)
            if not url:
                raise ValueError(f"Could not resolve memory ref '{ref}' to a media URL.")
        name = url.split("?")[0].split("/")[-1] or "memory_media"
        dest = dest_dir / name
        async with httpx.AsyncClient(timeout=120) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            dest.write_bytes(resp.content)
        return dest

    # ── Write ─────────────────────────────────────────────────────────────────
    async def record_asset(self, asset: Asset) -> Optional[str]:
        if self.settings.ci_memory_token and asset.owner != self.settings.ci_memory_owner:
            return None
        source = asset.source_origin
        summary = (
            f"Created a 3D {asset.kind} with the {asset.engine} engine from "
            f"{asset.source_type} ({source}). View it at {asset.share_url}."
        )
        payload = {
            "owner": asset.owner,
            "type": "3d_asset",
            "text": summary,
            "metadata": {
                "asset_id": asset.asset_id,
                "kind": asset.kind,
                "engine": asset.engine,
                "share_url": asset.share_url,
                "formats": list(asset.formats.keys()),
                "source_memory_refs": asset.source_memory_refs,
            },
            "tags": asset.tags,
        }
        if self.settings.ci_memory_graphql_url and self.settings.ci_memory_token:
            async with httpx.AsyncClient(
                headers={"Authorization": f"Bearer {self.settings.ci_memory_token}"}, timeout=12,
            ) as client:
                response = await client.post(self.settings.ci_memory_graphql_url, json={
                    "query": "mutation SavePostcard($input: CreateEventInput!) { createEvent(input: $input) { id } }",
                    "variables": {"input": {
                        "title": asset.postcard.title if asset.postcard else "Spatial scene",
                        "description": summary,
                        "startTime": asset.created_at.isoformat(),
                        "eventType": "spatial.postcard",
                        "sourceType": "app",
                        "sourceSystem": "photo_time_machine",
                        "sourceId": asset.asset_id,
                        "sharingLevel": "private",
                        "metadata": payload["metadata"],
                    }},
                })
                response.raise_for_status()
                data = response.json().get("data") or {}
                return (data.get("createEvent") or {}).get("id")
        result = await self._call_tool(self.settings.ci_memory_write_tool, payload)
        if isinstance(result, dict):
            return result.get("id") or result.get("memory_id")
        return None


def _extract_content(result: Any) -> Optional[Any]:
    """Pull JSON/text out of an MCP call_tool result."""
    content = getattr(result, "content", None)
    if not content:
        # mcp 2.x renamed every protocol field to snake_case; a server or an SDK on either
        # side of that rename can put the payload under either spelling.
        structured = getattr(result, "structured_content", None)
        if structured is None:
            structured = getattr(result, "structuredContent", None)
        return structured
    for block in content:
        text = getattr(block, "text", None)
        if text:
            try:
                return json.loads(text)
            except Exception:  # noqa: BLE001
                return text
    return None


def _as_list(data: Any) -> list[dict]:
    if isinstance(data, list):
        return [d for d in data if isinstance(d, dict)]
    if isinstance(data, dict):
        for key in ("results", "items", "memories", "media"):
            if isinstance(data.get(key), list):
                return [d for d in data[key] if isinstance(d, dict)]
    return []


def _first_url(data: Any) -> Optional[str]:
    if isinstance(data, str) and data.startswith(("http://", "https://")):
        return data
    if isinstance(data, dict):
        return data.get("url") or data.get("media_url")
    return None
