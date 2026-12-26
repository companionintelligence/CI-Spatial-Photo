"""Auth and account isolation through the actual mounted REST and MCP routes."""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

pytest.importorskip("mcp.server.mcpserver", reason="MCP surface needs the [mcp] extra")

from app import auth  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.models import Asset, Job  # noqa: E402


MCP_HEADERS = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
INITIALIZE = {
    "jsonrpc": "2.0", "id": 1, "method": "initialize",
    "params": {"protocolVersion": "2024-11-05", "capabilities": {},
               "clientInfo": {"name": "photo-auth-tests", "version": "1"}},
}


@pytest.fixture
def authenticated_app(monkeypatch, tmp_path):
    monkeypatch.setenv("AUTH_DISABLED", "false")
    monkeypatch.setenv("COMPANION_OIDC_ISSUER", "https://portal.example.test")
    monkeypatch.setenv("COMPANION_OIDC_AUDIENCE", "ci-photo-time-machine")
    monkeypatch.setenv("MCP_ALLOWED_HOSTS", "testserver")
    monkeypatch.setenv("ASSET_DIR", str(tmp_path))
    get_settings.cache_clear()

    def verify(token, _settings):
        if token not in ("alice", "bob"):
            raise HTTPException(401, "Invalid token")
        return auth.Principal(subject=token, email=f"{token}@example.test")

    monkeypatch.setattr(auth, "_verify", verify)
    app = create_app()
    app.state.store.save_asset_metadata(Asset(
        asset_id="a_alice", owner="alice", kind="splat", engine="preview",
        source_type="image", share_url="https://photo.example.test/view/a_alice",
        formats={"ply": "master.ply"}, thumbnail="thumb.webp",
    ))
    app.state.store.save_asset_metadata(Asset(
        asset_id="a_bob", owner="bob", kind="splat", engine="preview",
        source_type="image", share_url="https://photo.example.test/view/a_bob",
    ))
    app.state.store.save_job(Job(job_id="job_alice", owner="alice"))
    yield app
    get_settings.cache_clear()


def _mcp_call(client, session, token, name, arguments=None):
    return client.post(
        "/mcp/",
        json={"jsonrpc": "2.0", "id": 3, "method": "tools/call",
              "params": {"name": name, "arguments": arguments or {}}},
        headers={**MCP_HEADERS, "mcp-session-id": session, "Authorization": f"Bearer {token}"},
    )


def test_mcp_requires_a_principal_on_every_http_request(authenticated_app):
    with TestClient(authenticated_app) as client:
        assert client.post("/mcp/", json=INITIALIZE, headers=MCP_HEADERS).status_code == 401
        opened = client.post(
            "/mcp/", json=INITIALIZE,
            headers={**MCP_HEADERS, "Authorization": "Bearer alice"},
        )
        assert opened.status_code == 200, opened.text
        session = opened.headers["mcp-session-id"]
        assert _mcp_call(client, session, "invalid", "list_assets").status_code == 401
        assert _mcp_call(client, session, "alice", "list_assets").status_code == 200


def test_mcp_tools_use_the_current_principal_even_with_another_accounts_session(authenticated_app):
    with TestClient(authenticated_app) as client:
        opened = client.post(
            "/mcp/", json=INITIALIZE,
            headers={**MCP_HEADERS, "Authorization": "Bearer alice"},
        )
        session = opened.headers["mcp-session-id"]
        client.post(
            "/mcp/", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            headers={**MCP_HEADERS, "mcp-session-id": session, "Authorization": "Bearer alice"},
        )

        alice = _mcp_call(client, session, "alice", "list_assets")
        assert alice.status_code == 200 and "a_alice" in alice.text and "a_bob" not in alice.text

        # Even if Bob knows Alice's MCP session id, tool handlers must use Bob's
        # verified bearer from this request rather than the session opener.
        bob = _mcp_call(client, session, "bob", "list_assets")
        assert bob.status_code == 200 and "a_bob" in bob.text and "a_alice" not in bob.text
        for name, args in (
            ("get_asset", {"asset_id": "a_alice"}),
            ("get_share_url", {"asset_id": "a_alice"}),
            ("get_job", {"job_id": "job_alice"}),
        ):
            refused = _mcp_call(client, session, "bob", name, args)
            assert refused.status_code == 200 and "not found" in refused.text
            assert "alice@example.test" not in refused.text


def test_rest_asset_reads_are_owner_scoped(authenticated_app):
    with TestClient(authenticated_app) as client:
        alice = {"Authorization": "Bearer alice"}
        bob = {"Authorization": "Bearer bob"}
        assert client.get("/api/v1/assets/a_alice", headers=alice).status_code == 200
        for path in (
            "/api/v1/assets/a_alice",
            "/api/v1/assets/a_alice/file",
            "/api/v1/assets/a_alice/thumbnail",
        ):
            assert client.get(path, headers=bob).status_code == 404


def test_agent_guest_tools_check_owner_and_never_redisplay_link(authenticated_app):
    with TestClient(authenticated_app) as client:
        session = client.post(
            "/mcp/", json=INITIALIZE,
            headers={**MCP_HEADERS, "Authorization": "Bearer alice"},
        ).headers["mcp-session-id"]
        client.post(
            "/mcp/", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            headers={**MCP_HEADERS, "mcp-session-id": session, "Authorization": "Bearer alice"},
        )
        args = {"asset_id": "a_alice"}
        assert "not found" in _mcp_call(client, session, "bob", "create_postcard_link", args).text
        assert "#share=" in _mcp_call(client, session, "alice", "create_postcard_link", args).text
        listed = _mcp_call(client, session, "alice", "list_postcard_links", args).text
        assert "#share=" not in listed and "share_id" in listed
        assert "not found" in _mcp_call(client, session, "bob", "list_postcard_links", args).text
        share, = authenticated_app.state.store.list_shares("a_alice")
        args.update(share_id=share["share_id"])
        assert "not found" in _mcp_call(client, session, "bob", "revoke_postcard_link", args).text
        assert "revoked" in _mcp_call(client, session, "alice", "revoke_postcard_link", args).text
        assert not authenticated_app.state.store.list_shares("a_alice")
