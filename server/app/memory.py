"""Companion memory integration over MCP (CI-Server / Hermes memory).

Two directions:

* **Read** — list a user's photos/videos in Companion memory and download one so it can be
  turned into a splat ("explore your own memories in 3D").
* **Write** — record each created 3D asset back into memory so the digital twin remembers it.

Companion Memory exposes GraphQL-backed ``query_contents`` / ``query_content`` tools and the
``memory_remember`` intent. Its MCP endpoint requires a bearer key and derives the account from
that key, so an owner field in tool arguments would not authorize a different account. Calls
are best-effort: if memory is unset or unreachable, reads return empty and writes are skipped.
"""

from __future__ import annotations

import base64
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
query PostcardMedia($after: String, $first: Int!) {
  search(input: {query: "", includeTypes: ["event"], sortBy: "time",
    sortOrder: "desc", first: $first, after: $after}) {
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

    def may_access(self, owner: Optional[str]) -> bool:
        """A static Memory key may serve only its configured Photo principal."""
        bound_owner = self.settings.ci_memory_owner
        return self.enabled and (
            owner == bound_owner if bound_owner else self.settings.auth_disabled
        )

    async def _call_tool(self, tool: str, args: dict[str, Any]) -> Optional[Any]:
        """Call a tool on the Companion memory MCP server. Returns parsed content or None."""
        if not self.settings.memory_mcp_enabled:
            return None
        # streamable_http_client was `streamablehttp_client` before mcp 2.x. This client is
        # the reason the [mcp] extra is described as the server *and client* surface, so it
        # moves with the same pin.
        try:
            from mcp import ClientSession
            from mcp.client.streamable_http import streamable_http_client
            import httpx2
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
            # Memory's /mcp route requires a bearer on every POST/GET/DELETE.
            async with httpx2.AsyncClient(
                headers={"Authorization": f"Bearer {self.settings.ci_memory_mcp_token}"},
                timeout=httpx2.Timeout(30.0, read=300.0),
            ) as http_client:
                async with streamable_http_client(
                    self.settings.ci_memory_mcp_url, http_client=http_client
                ) as (r, w):
                    async with ClientSession(r, w) as session:
                        await session.initialize()
                        result = await session.call_tool(tool, arguments=args)
            if getattr(result, "is_error", getattr(result, "isError", False)):
                log.warning("memory tool %s returned an error", tool)
                return None
            return _extract_content(result)
        except Exception as e:  # noqa: BLE001
            log.warning("memory tool %s failed: %s", tool, e)
            return None

    # ── Read ────────────────────────────────────────────────────────────────
    async def list_media(self, owner: str, media_type: str = "image", limit: int = 50) -> list[MemoryMedia]:
        _, items = await self.library(owner, media_type, limit)
        return items

    async def _query(self, client: httpx.AsyncClient, query: str, **variables: Any) -> dict:
        response = await client.post(self.settings.ci_memory_graphql_url, json={
            "query": query, "variables": variables,
        })
        response.raise_for_status()
        payload = response.json()
        if payload.get("errors"):
            raise ValueError("Companion Memory rejected the media query.")
        return payload["data"]

    def _memory_url(self, raw: str) -> str:
        base = self.settings.ci_memory_graphql_url
        resolved = urljoin(base, raw)
        site, target = urlsplit(base), urlsplit(resolved)
        if not raw or site.scheme not in {"http", "https"} or (site.scheme, site.netloc) != (target.scheme, target.netloc):
            raise ValueError("Companion Memory returned media outside its configured origin.")
        return resolved

    async def library(self, owner: str, media_type: str = "image", limit: int = 50):
        status, items, _ = await self.media_page(owner, media_type, limit)
        return status, items

    async def media_page(self, owner: str, media_type: str = "image", limit: int = 50,
                         after: str | None = None) -> tuple[str, list[MemoryMedia], str | None]:
        if not self.may_access(owner):
            return "disconnected", [], None
        limit = max(1, limit)
        if self.settings.ci_memory_graphql_url and self.settings.ci_memory_token:
            try:
                async with httpx.AsyncClient(headers={"Authorization": f"Bearer {self.settings.ci_memory_token}"}, timeout=12) as client:
                    rows: list[MemoryMedia] = []
                    seen = {after}
                    # Consume whole pages so a cursor never skips a matching event.
                    for _ in range(8):
                        data = await self._query(client, MEDIA_QUERY, first=min(limit, 100), after=after)
                        results = data["search"]
                        for row in results["edges"]:
                            event = row.get("node")
                            if not event or not event.get("mediaUrl"):
                                continue
                            if not str(event.get("mediaContentType")).startswith(media_type + "/"):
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
                        page = results["pageInfo"]
                        after = page.get("endCursor") if page["hasNextPage"] else None
                        if not after or after in seen:
                            after = None
                            break
                        seen.add(after)
                        # A partially filled page is still useful. Avoid serial requests
                        # for just one more photo when the rest of the feed is sparse.
                        if rows:
                            break
                return "ready", rows, after
            except (ValueError, KeyError, TypeError, httpx.HTTPError):
                return "unavailable", [], None
        data = await self._call_tool(
            "query_contents",
            {"first": max(1, min(limit, 100)), "types": ["media"]},
        )
        if data is None:
            return "unavailable", [], None
        items: list[MemoryMedia] = []
        for edge in data.get("edges", []) if isinstance(data, dict) else []:
            entry = edge.get("node") if isinstance(edge, dict) else None
            if not isinstance(entry, dict) or _media_kind(entry) != media_type:
                continue
            try:
                items.append(
                    MemoryMedia(
                        ref=str(entry["id"]),
                        kind=media_type,
                        title=entry.get("title"),
                        thumbnail_url=_first_url({"url": entry.get("previewUrl")}),
                    )
                )
            except Exception:  # noqa: BLE001
                continue
        return "ready", items, None

    async def download_event(self, owner: Optional[str], ref: str, dest_dir: Path) -> Path:
        if not self.may_access(owner) or not self.settings.ci_memory_graphql_url or not self.settings.ci_memory_token:
            raise ValueError("Companion Memory is not connected for this owner.")
        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {self.settings.ci_memory_token}"}, timeout=30) as client:
            # Resolve a fresh signed URL even for a selection many pages back.
            event_id = ref.removeprefix("memory-event:")
            data = await self._query(client, """
                query PhotoSource($id: ID!) { event(id: $id) { id mediaUrl mediaContentType } }
            """, id=event_id)
            event = data.get("event")
            if (event and event.get("id") == event_id and event.get("mediaUrl") and
                    str(event.get("mediaContentType")).startswith(("image/", "video/"))):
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

    async def download_media(self, ref: str, dest_dir: Path, owner: Optional[str] = None) -> Path:
        """Resolve a memory ref to a local file. Supports URL refs directly; otherwise asks the
        memory server to resolve a URL via a tool."""
        if ref.startswith("memory-event:"):
            return await self.download_event(owner, ref, dest_dir)
        direct_url = ref.lower().startswith(("http://", "https://"))
        if not direct_url and not self.may_access(owner):
            raise ValueError("Companion Memory is not configured for this account.")
        dest_dir.mkdir(parents=True, exist_ok=True)
        url = ref
        if not direct_url:
            resolved = await self._call_tool("query_content", {"id": _content_global_id(ref)})
            url = _first_url(resolved)
            if not url:
                raise ValueError(f"Could not resolve memory ref '{ref}' to a media URL.")
        # Memory's own stored files are signed origin-relative paths (for example
        # /files/...?signature=...). Resolve those against the configured server.
        url = urljoin(self.settings.ci_memory_mcp_url, url)
        name = Path(urlsplit(url).path).name
        if name in ("", ".", ".."):
            name = "memory_media"
        dest = dest_dir / name
        async with httpx.AsyncClient(timeout=120) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            dest.write_bytes(resp.content)
        return dest

    # ── Write ─────────────────────────────────────────────────────────────────
    async def record_asset(self, asset: Asset) -> Optional[str]:
        if not self.may_access(asset.owner):
            return None
        source = asset.source_origin
        summary = (
            f"Created a 3D {asset.kind} with the {asset.engine} engine from "
            f"{asset.source_type} ({source}). View it at {asset.share_url}."
        )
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
                        "metadata": {
                            "asset_id": asset.asset_id, "kind": asset.kind, "engine": asset.engine,
                            "engine_model": asset.engine_model,
                            "share_url": asset.share_url, "formats": list(asset.formats),
                            "source_memory_refs": asset.source_memory_refs,
                        },
                    }},
                })
                response.raise_for_status()
                data = response.json().get("data") or {}
                return (data.get("createEvent") or {}).get("id")
        result = await self._call_tool("memory_remember", {"operations": [{
            "kind": "entity.create",
            "entityType": "Concept",
            "name": f"3D asset {asset.asset_id}",
            "description": summary,
            "properties": {
                "assetId": asset.asset_id,
                "kind": asset.kind,
                "engine": asset.engine,
                "engineModel": asset.engine_model,
                "shareUrl": asset.share_url,
                "formats": list(asset.formats.keys()),
                "sourceMemoryRefs": asset.source_memory_refs,
            },
        }]})
        if isinstance(result, dict) and result.get("failures") == 0:
            results = result.get("results")
            if isinstance(results, list) and results and isinstance(results[0], dict):
                return results[0].get("entityId")
        return None


def _content_global_id(ref: str) -> str:
    """Memory's query_content takes a GraphQL global id, not a bare content UUID."""
    try:
        decoded = base64.b64decode(ref, validate=True).decode("utf-8")
        if decoded.startswith("content:"):
            return ref
    except (ValueError, UnicodeDecodeError):
        pass
    return base64.b64encode(f"content:{ref}".encode()).decode()


def _media_kind(entry: dict[str, Any]) -> Optional[str]:
    mime = entry.get("mimetype")
    if isinstance(mime, str):
        if mime.startswith("image/"):
            return "image"
        if mime.startswith("video/"):
            return "video"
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
    if isinstance(data, str) and (data.startswith(("http://", "https://")) or (data.startswith("/") and not data.startswith("//"))):
        return data
    if isinstance(data, dict):
        if "errors" in data:
            return None
        for key in ("mediaUrl", "media_url", "url", "sourceUrl"):
            url = data.get(key)
            if isinstance(url, str) and (url.startswith(("http://", "https://")) or (url.startswith("/") and not url.startswith("//"))):
                return url
    return None
