"""Companion Memory MCP contract and authentication boundary."""

import base64
import logging
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import auth as auth_module
from app.auth import Principal, require_principal
from app.config import Settings, get_settings
from app.main import app
from app.memory import MemoryClient, _content_global_id, _extract_content, _first_url
from app.models import Asset


def _settings(**kw) -> Settings:
    base = dict(auth_disabled=True, ci_memory_mcp_url="", ci_memory_mcp_token="test-key")
    base.update(kw)
    return Settings(**base)


def _block(text: str):
    return SimpleNamespace(text=text)


def test_mcp_result_text_and_structured_content_are_parsed():
    assert _extract_content(SimpleNamespace(content=[_block('{"edges": []}')])) == {"edges": []}
    assert _extract_content(SimpleNamespace(content=[_block("https://example.test/a.jpg")])) == "https://example.test/a.jpg"
    assert _extract_content(SimpleNamespace(content=[], structured_content={"id": "a"})) == {"id": "a"}
    assert _extract_content(SimpleNamespace(content=[], structuredContent={"id": "b"})) == {"id": "b"}
    assert _extract_content(SimpleNamespace(content=[SimpleNamespace(other="x")])) is None


def test_mcp_client_imports_match_the_installed_sdk():
    pytest.importorskip("mcp.client.streamable_http", reason="memory client needs the [mcp] extra")
    import typing
    from mcp import ClientSession  # noqa: F401
    from mcp.client.streamable_http import TransportStreams, streamable_http_client  # noqa: F401
    assert len(typing.get_args(TransportStreams)) == 2


async def test_memory_call_reaches_the_network_with_configured_key(caplog, monkeypatch):
    pytest.importorskip("mcp.client.streamable_http", reason="memory client needs the [mcp] extra")
    import httpx2
    original_client = httpx2.AsyncClient
    seen = []

    class CheckedClient(original_client):
        def __init__(self, *args, **kwargs):
            seen.append(kwargs.get("headers", {}).get("Authorization"))
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx2, "AsyncClient", CheckedClient)
    client = MemoryClient(_settings(ci_memory_mcp_url="http://127.0.0.1:1/mcp"))
    with caplog.at_level(logging.WARNING, logger="ptm.memory"):
        assert await client._call_tool("query_contents", {}) is None
    messages = " ".join(r.getMessage() for r in caplog.records)
    assert "mcp client unavailable" not in messages
    assert "query_contents failed" in messages
    assert "test-key" not in messages
    assert seen == ["Bearer test-key"]


@pytest.mark.parametrize("data, expected", [
    ("https://example.test/a.jpg", "https://example.test/a.jpg"),
    ({"mediaUrl": "/files/original.jpg?sig=1"}, "/files/original.jpg?sig=1"),
    ({"url": "http://example.test/a.jpg"}, "http://example.test/a.jpg"),
    ("//evil.test/file", None), ("ftp://example.test/a.jpg", None),
    ({"errors": [{"message": "denied"}], "data": {"mediaUrl": "/files/a"}}, None),
])
def test_media_url_parsing(data, expected):
    assert _first_url(data) == expected


def test_memory_requires_a_key_and_a_bound_owner_with_auth_on():
    assert not _settings(ci_memory_mcp_url="https://memory.test/mcp", ci_memory_mcp_token="").memory_enabled
    unbound = _settings(auth_disabled=False, ci_memory_mcp_url="https://memory.test/mcp")
    assert not unbound.memory_enabled
    bound = MemoryClient(_settings(
        auth_disabled=False, ci_memory_mcp_url="https://memory.test/mcp",
        ci_memory_owner="alice@example.test",
    ))
    assert bound.may_access("alice@example.test")
    assert not bound.may_access("bob@example.test")


async def test_media_listing_uses_memory_graphql_tool_and_filters_mime_type():
    client = MemoryClient(_settings(ci_memory_mcp_url="https://memory.test/mcp"))
    seen = []

    async def fake_call(tool, args):
        seen.append((tool, args))
        return {"edges": [
            {"node": {"id": "img-id", "title": "A photo", "mimetype": "image/jpeg", "previewUrl": "/files/thumb?sig=1"}},
            {"node": {"id": "vid-id", "mimetype": "video/mp4"}},
            {"node": {"id": "junk-id", "mimetype": "text/plain"}},
            {"node": {"title": "malformed", "mimetype": "image/jpeg"}},
        ]}

    client._call_tool = fake_call
    images = await client.list_media("dev@local", "image", limit=7)
    videos = await client.list_media("dev@local", "video")
    assert [(m.ref, m.title, m.thumbnail_url) for m in images] == [
        ("img-id", "A photo", "/files/thumb?sig=1")
    ]
    assert [m.ref for m in videos] == ["vid-id"]
    assert seen[0] == ("query_contents", {"first": 7, "types": ["media"]})
    assert all(tool == "query_contents" for tool, _ in seen)


async def test_older_graphql_photo_resolves_by_event_id_with_a_fresh_signed_url(monkeypatch, tmp_path):
    import json

    client = MemoryClient(_settings(ci_memory_graphql_url="https://memory.test/graphql",
                                    ci_memory_token="test", ci_memory_owner="alice"))
    observed = []

    def answer(request):
        assert request.headers["Authorization"] == "Bearer test"
        assert request.url.host == "memory.test"
        if request.method == "GET":
            assert request.url.path == "/media/photo.jpg"
            return httpx.Response(200, content=b"picture")
        body = json.loads(request.content)
        observed.append(body["variables"])
        if "PhotoSource" in body["query"]:
            return httpx.Response(200, json={"data": {"event": {
                "id": "old", "mediaUrl": "/media/photo.jpg?fresh=1&note=x-amz-signature=not-an-auth-field", "mediaContentType": "image/jpeg",
            }}})
        older = body["variables"]["after"] is not None
        return httpx.Response(200, json={"data": {"search": {
            "edges": [{"node": {
                "id": "old" if older else "new", "mediaUrl": "/short-lived", "mediaContentType": "image/jpeg",
            }}],
            "pageInfo": {"hasNextPage": True, "endCursor": "opaque+/="},
        }}})

    client_type = httpx.AsyncClient
    monkeypatch.setattr("app.memory.httpx.AsyncClient",
                        lambda **kw: client_type(**kw, transport=httpx.MockTransport(answer)))
    assert await client.media_page("other") == ("disconnected", [], None)
    with pytest.raises(ValueError, match="not connected"):
        await client.download_event("other", "memory-event:old", tmp_path)
    assert not observed
    _, first, cursor = await client.media_page("alice", limit=1)
    assert first[0].ref == "memory-event:new" and cursor == "opaque+/="
    _, second, cursor = await client.media_page("alice", limit=1, after=cursor)
    assert second[0].ref == "memory-event:old" and cursor is None
    dest = await client.download_event("alice", second[0].ref, tmp_path)
    assert dest.read_bytes() == b"picture"
    assert observed == [{"after": None, "first": 1}, {"after": "opaque+/=", "first": 1}, {"id": "old"}]
    with pytest.raises(ValueError, match="no longer available"):
        await client.download_event("alice", "memory-event:wrong", tmp_path)


async def test_other_photo_accounts_cannot_use_static_memory_key():
    client = MemoryClient(_settings(
        auth_disabled=False, ci_memory_mcp_url="https://memory.test/mcp",
        ci_memory_owner="alice@example.test",
    ))
    async def forbidden_call(*_):
        raise AssertionError("Memory key used for the wrong account")
    client._call_tool = forbidden_call
    assert await client.list_media("bob@example.test") == []
    with pytest.raises(ValueError, match="not configured for this account"):
        await client.download_media("content-id", Path("/tmp"), owner="bob@example.test")
    assert await client.record_asset(Asset(
        asset_id="a", owner="bob@example.test", kind="splat", engine="preview",
        source_type="image", source_origin="upload",
    )) is None


def test_content_refs_are_graphql_global_ids():
    assert _content_global_id("abc") == base64.b64encode(b"content:abc").decode()
    gid = base64.b64encode(b"content:xyz").decode()
    assert _content_global_id(gid) == gid


async def test_memory_ref_resolves_relative_signed_file_on_memory_origin(tmp_path, monkeypatch):
    client = MemoryClient(_settings(ci_memory_mcp_url="https://memory.test/mcp"))
    seen = []

    async def fake_call(tool, args):
        seen.append((tool, args))
        return {"mediaUrl": "/files/original.jpg?signature=1"}

    def transport(request):
        assert str(request.url) == "https://memory.test/files/original.jpg?signature=1"
        return httpx.Response(200, content=b"image bytes")

    real_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(
        transport=httpx.MockTransport(transport), **kwargs
    ))
    client._call_tool = fake_call
    result = await client.download_media("abc", tmp_path, owner="dev@local")
    assert result.name == "original.jpg" and result.read_bytes() == b"image bytes"
    assert seen == [("query_content", {"id": _content_global_id("abc")})]


async def test_direct_image_url_works_without_memory_configuration(tmp_path, monkeypatch):
    client = MemoryClient(_settings())
    real_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, content=b"image")),
        **kwargs,
    ))
    result = await client.download_media("https://images.test/cat.jpg", tmp_path, owner="dev@local")
    assert result.read_bytes() == b"image"


async def test_asset_write_uses_memory_remember_operations():
    client = MemoryClient(_settings(ci_memory_mcp_url="https://memory.test/mcp"))
    seen = []

    async def fake_call(tool, args):
        seen.append((tool, args))
        return {"failures": 0, "results": [{"entityId": "written-id"}]}

    client._call_tool = fake_call
    asset = Asset(
        asset_id="a_1", owner="dev@local", kind="splat", engine="depth-image",
        source_type="image", source_origin="upload", formats={"ply": "master.ply"},
        share_url="https://photo.test/view/a_1", source_memory_refs=["source-id"],
    )
    assert await client.record_asset(asset) == "written-id"
    tool, args = seen[0]
    assert tool == "memory_remember"
    op = args["operations"][0]
    assert op["kind"] == "entity.create" and op["entityType"] == "Concept"
    assert "https://photo.test/view/a_1" in op["description"]
    assert op["properties"]["sourceMemoryRefs"] == ["source-id"]
    assert "owner" not in op


async def test_memory_write_with_failures_returns_no_id():
    client = MemoryClient(_settings(ci_memory_mcp_url="https://memory.test/mcp"))
    async def fake_call(*_):
        return {"failures": 1, "results": []}
    client._call_tool = fake_call
    asset = Asset(asset_id="a", owner="dev@local", kind="splat", engine="preview",
                  source_type="image", source_origin="upload")
    assert await client.record_asset(asset) is None


# ── authentication ────────────────────────────────────────────────────────────────────────

def test_portal_discovery_uses_bare_jwt_issuer(monkeypatch):
    import jwt
    seen = []

    def discovery(url, timeout):
        seen.append(url)
        return httpx.Response(
            200,
            json={"issuer": "https://hub.example.test", "jwks_uri": "https://hub.example.test/api/auth/jwks"},
            request=httpx.Request("GET", url),
        )

    monkeypatch.setattr(auth_module.httpx, "get", discovery)
    monkeypatch.setattr(jwt, "PyJWKClient", lambda url: url)
    auth_module._jwk_client.cache_clear()
    try:
        assert auth_module._jwk_client("https://hub.example.test") == "https://hub.example.test/api/auth/jwks"
        assert seen == ["https://hub.example.test/api/auth/.well-known/openid-configuration"]
    finally:
        auth_module._jwk_client.cache_clear()


def test_discovery_refuses_another_issuer(monkeypatch):
    monkeypatch.setattr(auth_module.httpx, "get", lambda url, timeout: httpx.Response(
        200,
        json={"issuer": "https://other.example.test", "jwks_uri": "https://other.example.test/jwks"},
        request=httpx.Request("GET", url),
    ))
    auth_module._jwk_client.cache_clear()
    try:
        with pytest.raises(ValueError, match="does not match"):
            auth_module._jwk_client("https://hub.example.test")
    finally:
        auth_module._jwk_client.cache_clear()


def test_portal_eddsa_access_token_is_accepted_and_audience_is_checked(monkeypatch):
    import jwt
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key = Ed25519PrivateKey.generate()

    class Jwks:
        def get_signing_key_from_jwt(self, _token):
            return type("Key", (), {"key": key.public_key()})()

    monkeypatch.setattr(auth_module, "_jwk_client", lambda _: Jwks())
    settings = _settings(auth_disabled=False, companion_oidc_issuer="https://hub.example.test",
                         companion_oidc_audience="ci-photo-time-machine",
                         portal_ml_dsa_required="off")
    claims = {"iss": "https://hub.example.test", "aud": "ci-photo-time-machine",
              "sub": "wearer", "exp": 4102444800}
    token = jwt.encode(claims, key, algorithm="EdDSA")
    assert auth_module._verify(token, settings).owner_key == "wearer"

    wrong = jwt.encode({**claims, "aud": "other-app"}, key, algorithm="EdDSA")
    with pytest.raises(HTTPException) as error:
        auth_module._verify(wrong, settings)
    assert error.value.status_code == 401

def test_the_owner_key_is_the_stable_subject_with_or_without_email_scope():
    """The viewer and an agent must see one library despite different OAuth scopes."""
    assert Principal(subject="sub-1", email="a@b.c").owner_key == "sub-1"
    assert Principal(subject="sub-1").owner_key == "sub-1"


def test_the_dev_bypass_is_only_reachable_with_auth_explicitly_disabled():
    principal = require_principal(authorization=None, settings=_settings(auth_disabled=True))
    assert principal.owner_key == "dev@local"


@pytest.fixture()
def auth_on():
    """Turn authentication on for the mounted app without touching the cached settings."""
    app.dependency_overrides[get_settings] = lambda: Settings(
        auth_disabled=False, companion_oidc_issuer="https://issuer.invalid",
        companion_oidc_audience="ptm", ci_memory_mcp_url="",
    )
    yield TestClient(app)
    app.dependency_overrides.pop(get_settings, None)


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Authorization": ""},
        {"Authorization": "token abc"},
        {"Authorization": "Basic dXNlcjpwYXNz"},
        {"Authorization": "Bearer"},          # scheme with no space or token
    ],
)
def test_a_request_without_a_bearer_token_is_rejected(auth_on, headers):
    """Every one of these is a real client bug that must not read as an anonymous session."""
    response = auth_on.get("/api/v1/assets", headers=headers)
    assert response.status_code == 401
    assert "bearer" in response.json()["detail"].lower()


def test_an_unverifiable_token_is_a_401_and_not_a_500(auth_on, monkeypatch):
    """Every verification failure — bad signature, wrong audience, expired, unreachable JWKS —
    has to land on 401. A 500 here is an availability bug that looks like an outage."""
    def broken_jwk_client(issuer):
        raise RuntimeError("JWKS endpoint unreachable")

    monkeypatch.setattr(auth_module, "_jwk_client", broken_jwk_client)
    response = auth_on.get("/api/v1/assets", headers={"Authorization": "Bearer not.a.jwt"})
    assert response.status_code == 401
    assert "Invalid token" in response.json()["detail"]


def test_the_case_of_the_bearer_scheme_does_not_matter(auth_on, monkeypatch):
    """`bearer` lowercase is valid per RFC 6750 and some clients send it that way."""
    monkeypatch.setattr(
        auth_module, "_jwk_client",
        lambda issuer: (_ for _ in ()).throw(RuntimeError("stop here")),
    )
    response = auth_on.get("/api/v1/assets", headers={"Authorization": "bearer abc"})
    # It got past the scheme check and into verification, which is all this asserts.
    assert response.status_code == 401
    assert "Invalid token" in response.json()["detail"]


def test_healthz_stays_open_when_auth_is_on(auth_on):
    """Probes have no token, and a health check behind auth reports a healthy server as down."""
    assert auth_on.get("/healthz").status_code == 200
    assert auth_on.head("/healthz").status_code == 200


@pytest.mark.parametrize(("mime", "kind"), [
    ("image/jpeg", "image"), ("video/mp4", "video"), ("VIDEO/QuickTime", "video"),
    ("audio/mpeg", None), ("video/", None),
])
async def test_portal_selection_is_an_owner_scoped_event_and_does_not_search(monkeypatch, tmp_path, mime, kind):
    from uuid import uuid4

    source = uuid4()
    gid = base64.b64encode(f"event:{source}".encode()).decode()
    client = MemoryClient(_settings(ci_memory_graphql_url="https://memory.test/api/graphql",
                                    ci_memory_token="local-only", ci_memory_owner="alice"))
    calls = []

    def answer(request):
        import json

        calls.append(request.url.path)
        if request.method == "GET":
            assert "Authorization" not in request.headers
            assert str(request.url) == "https://memory.test/static/files/raw?X-Amz-Signature=a%2Bb"
            return httpx.Response(200, content=b"picture")
        assert request.headers["Authorization"] == "Bearer local-only"
        body = json.loads(request.content)
        assert body["variables"] == {"id": gid}
        return httpx.Response(200, json={"data": {"event": {
            "id": gid, "mediaContentType": mime, "title": "Dinner",
            "previewUrl": "/files/thumb?X-Amz-Signature=preview",
            "mediaUrl": "/files/raw?X-Amz-Signature=a%2Bb",
        }}})

    client_type = httpx.AsyncClient
    monkeypatch.setattr("app.memory.httpx.AsyncClient", lambda **kw: client_type(
        **kw, transport=httpx.MockTransport(answer)
    ))
    assert await client.selected_photo("bob", source) is None
    assert calls == []
    selection = await client.selected_photo("alice", source)
    if not kind:
        assert selection is None
        return
    assert selection.kind == kind
    assert selection.ref == f"memory-event:{gid}"
    assert selection.thumbnail_url == "https://memory.test/static/files/thumb?X-Amz-Signature=preview"
    dest, title = await client.download_event_with_title("alice", selection.ref, tmp_path)
    assert title == "Dinner" and dest.name == "raw"
    assert dest.read_bytes() == b"picture"
    assert calls == ["/api/graphql", "/api/graphql", "/static/files/raw"]
    assert client._memory_url("/static/files/raw?X-Amz-Signature=x") == "https://memory.test/static/files/raw?X-Amz-Signature=x"
    with pytest.raises(ValueError):
        client._memory_url("//other.test/photo?X-Amz-Signature=secret")


def test_return_link_uses_owner_memory_and_never_a_share_capability():
    from uuid import uuid4
    from app.routes import _asset_response

    event_id = uuid4()
    gid = base64.b64encode(f"event:{event_id}".encode()).decode()
    client = MemoryClient(_settings(ci_memory_graphql_url="http://api:3000/graphql",
                                    ci_memory_web_origin="https://memory.test", ci_memory_token="test",
                                    ci_memory_owner="alice"))
    scene = Asset(asset_id="a_test", kind="splat", engine="depth-image", source_type="image",
                  owner="alice", memory_id=gid)
    url = client.event_url(scene)
    assert url == f"https://memory.test/events/{event_id}"
    assert url.encode() in _asset_response(scene, False, url).body
    guest = _asset_response(scene, True, url).body
    assert b"memory_url" not in guest and gid.encode() not in guest
    scene.owner = "bob"
    assert client.event_url(scene) is None
    scene.owner = "alice"
    scene.memory_id = base64.b64encode(b"content:../../admin").decode()
    assert client.event_url(scene) is None

async def test_rotating_memory_secret_is_read_per_request_and_revocation_fails_closed(tmp_path, monkeypatch):
    from uuid import uuid4

    path = tmp_path / "grant"
    memory = MemoryClient(_settings(ci_memory_graphql_url="https://memory.test/graphql",
                                    ci_memory_token="stale", ci_memory_token_file=path,
                                    ci_memory_owner="alice"))
    seen = []

    def answer(request):
        seen.append(request.headers["authorization"])
        return httpx.Response(200, json={"data": {"event": None}})

    client_type = httpx.AsyncClient
    monkeypatch.setattr("app.memory.httpx.AsyncClient",
                        lambda **kw: client_type(**kw, transport=httpx.MockTransport(answer)))
    assert not memory.enabled
    for value in ("first", "second"):
        path.write_text(value + "\n")
        assert memory.enabled
        await memory.selected_photo("someone-else", uuid4())
        await memory.selected_photo("alice", uuid4())
    for invalid in (b"", b"a\nb", b"\xff", b"a" * 16385):
        path.write_bytes(invalid)
        assert not memory.enabled
    path.unlink()
    assert await memory.selected_photo("alice", uuid4()) is None
    assert seen == ["Bearer first", "Bearer second"]


def test_signed_thumbnails_use_the_browser_origin_but_not_for_media_downloads():
    settings = _settings(ci_memory_graphql_url="http://gateway:8642/api/graphql",
                         ci_memory_web_origin="http://127.0.0.1:4381")
    client = MemoryClient(settings)
    preview = "/files/p%2Bq?X-Amz-Signature=a%2Fb&part=1"
    event = {"id": "video", "mediaUrl": "/movie", "previewUrl": preview, "mediaContentType": "video/mp4"}
    assert client._event_media(event, "video").thumbnail_url == "http://127.0.0.1:4381/static" + preview
    assert client._memory_url(preview) == "http://gateway:8642/static" + preview
    with pytest.raises(ValueError, match="outside"):
        client._thumbnail_url("https://other.test" + preview)
    settings.ci_memory_web_origin = "http://not-loopback.test"
    assert client._thumbnail_url(preview) is None
