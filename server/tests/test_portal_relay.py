"""The viewer's same-origin Portal relay has a fixed destination and fixed routes."""

import httpx
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import create_app
from app import routes


def test_local_preview_does_not_claim_to_be_an_authenticated_hub():
    result = routes.portal_config(Settings(auth_disabled=True, companion_oidc_issuer="https://hub.test"))
    assert result["use_current_hub"] is False


def test_portal_relay_forwards_only_photo_grant_and_discovery(monkeypatch):
    calls = []

    class Upstream:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return None

        async def post(self, url, *, json, headers):
            calls.append(("POST", url, json, headers))
            return httpx.Response(200, json={"access_token": "signed"}, request=httpx.Request("POST", url))

        async def get(self, url, *, headers):
            calls.append(("GET", url, None, headers))
            return httpx.Response(200, json={"apps": []}, request=httpx.Request("GET", url))

    monkeypatch.setattr(routes.httpx, "AsyncClient", lambda **_: Upstream())
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: Settings(
        auth_disabled=False, companion_oidc_issuer="https://hub.example.test",
        companion_oidc_audience="ci-photo-time-machine",
    )
    try:
        with TestClient(app) as client:
            assert client.get("/api/v1/portal/config").json() == {
                "issuer": "https://hub.example.test", "use_current_hub": True, "device_delivery": True,
            }
            assert client.post("/api/v1/portal/device/code", json={
                "client_id": "attacker", "scope": "admin", "device_platform": "Web browser",
            }).status_code == 200
            assert client.post("/api/v1/portal/device/token", json={
                "client_id": "attacker", "grant_type": "bad", "device_code": "opaque-code",
            }).status_code == 200
            assert client.get("/api/v1/portal/apps").status_code == 401
            assert client.get("/api/v1/portal/apps", headers={"Authorization": "Bearer signed"}).status_code == 200
    finally:
        app.dependency_overrides.clear()

    assert calls == [
        ("POST", "https://hub.example.test/api/auth/device/code", {
            "client_id": "ci-photo-time-machine", "scope": "openid",
            "device_name": "Photo Time Machine", "device_platform": "Web browser",
        }, {}),
        ("POST", "https://hub.example.test/api/auth/device/token", {
            "client_id": "ci-photo-time-machine",
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "device_code": "opaque-code",
        }, {}),
        ("GET", "https://hub.example.test/api/users/me/apps?slug=ci-photo-time-machine",
         None, {"Authorization": "Bearer signed"}),
    ]


def test_portal_relay_rejects_an_invalid_issuer_before_network(monkeypatch):
    def no_client(**_):
        raise AssertionError("Must not call an upstream")

    monkeypatch.setattr(routes.httpx, "AsyncClient", no_client)
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: Settings(
        companion_oidc_issuer="http://remote.example.test/path",
    )
    try:
        with TestClient(app) as client:
            assert client.get("/api/v1/portal/config").status_code == 503
            assert client.post("/api/v1/portal/device/code", json={}).status_code == 503
    finally:
        app.dependency_overrides.clear()


def _exchange(monkeypatch, handler):
    original = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(routes.httpx, "AsyncClient", lambda **opts: original(transport=transport, **opts))
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: Settings(
        auth_disabled=False, companion_oidc_issuer="https://hub.example.test",
        companion_oidc_audience="ci-photo-time-machine",
    )
    with TestClient(app) as client:
        return client.post("/api/v1/portal/device/token", json={"device_code": "opaque-code"})


def test_token_exchange_has_a_bounded_cold_start_budget_and_no_relay_retries(monkeypatch):
    calls = []

    def unavailable(request):
        calls.append(request.url.path)
        assert request.extensions["timeout"]["read"] == 30
        assert request.extensions["timeout"]["connect"] == 12
        return httpx.Response(503, text="starting", headers={"Retry-After": "18", "Set-Cookie": "ignored"})

    result = _exchange(monkeypatch, unavailable)
    assert calls == ["/api/auth/device/token"]
    assert result.status_code == 503
    assert result.headers["retry-after"] == "18"
    assert result.headers["cache-control"] == "no-store"
    assert "set-cookie" not in result.headers
    assert result.json() == {"error": "temporarily_unavailable"}


def test_token_deadline_cancels_a_stalled_upstream(monkeypatch):
    import asyncio

    cancelled = []

    async def stalled(request):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.append(request.url.path)

    monkeypatch.setattr(routes, "TOKEN_EXCHANGE_SECONDS", 0.05)
    result = _exchange(monkeypatch, stalled)
    assert cancelled == ["/api/auth/device/token"]
    assert result.status_code == 503
    assert result.json() == {"error": "temporarily_unavailable"}


def test_token_exchange_rejects_redirect_and_malformed_success(monkeypatch):
    for reply in (httpx.Response(307, headers={"Location": "https://other.test"}),
                  httpx.Response(200, text="not JSON")):
        with monkeypatch.context() as patch:
            result = _exchange(patch, lambda request: reply)
        assert result.status_code == 502
        assert "location" not in result.headers
        assert result.json() == {"error": "invalid_response"}


def test_token_exchange_does_not_mask_a_spent_code(monkeypatch):
    result = _exchange(monkeypatch, lambda request: httpx.Response(500, json={"error": "server_error"}))
    assert result.status_code == 500
    assert result.json() == {"error": "server_error"}


def _delivery_client(monkeypatch, calls, lifetime=300):
    def exchange(request):
        import json
        assert set(json.loads(request.content)) == {"device_code", "grant_type", "client_id"}
        calls.append(request.url.path)
        if len(calls) > 1:
            return httpx.Response(400, json={"error": "invalid_grant"})
        return httpx.Response(200, json={
            "access_token": "original-access", "expires_in": lifetime, "refresh_token": "do-not-save",
        })

    original = httpx.AsyncClient
    transport = httpx.MockTransport(exchange)
    monkeypatch.setattr(routes.httpx, "AsyncClient", lambda **opts: original(transport=transport, **opts))
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: Settings(
        auth_disabled=False, companion_oidc_issuer="https://hub.example.test",
        companion_oidc_audience="ci-photo-time-machine",
    )
    return TestClient(app)


TOKEN = "/api/v1/portal/device/token"
ACK = "/api/v1/portal/device/ack"
DELIVERY = {"device_code": "opaque-device", "delivery_key": "68" * 32}


def test_lost_approval_reaches_only_the_original_client_and_stops_after_ack(monkeypatch):
    calls = []
    with _delivery_client(monkeypatch, calls) as client:
        first = client.post(TOKEN, json=DELIVERY)
        assert first.status_code == 200
        again = client.post(TOKEN, json=DELIVERY)
        assert again.status_code == 200
        assert calls == ["/api/auth/device/token"]
        assert again.json()["access_token"] == first.json()["access_token"] == "original-access"
        for response in (first, again):
            assert response.headers["cache-control"] == "no-store"
            assert set(response.json()) == {"access_token", "expires_in"}
            assert 0 < response.json()["expires_in"] <= 300
        assert client.post(ACK, json=DELIVERY).status_code == 204
        assert client.post(ACK, json=DELIVERY).status_code == 204
        assert client.post(TOKEN, json=DELIVERY).json() == {"error": "invalid_grant"}


def test_spent_code_does_not_release_an_approval_or_allow_wrong_ack(monkeypatch):
    calls = []
    with _delivery_client(monkeypatch, calls) as client:
        client.post(TOKEN, json=DELIVERY).raise_for_status()
        for other in [{"device_code": DELIVERY["device_code"]}, dict(DELIVERY, delivery_key="19" * 32),
                      dict(DELIVERY, device_code="different")]:
            assert client.post(TOKEN, json=other).status_code == 400
            if "delivery_key" in other:
                assert client.post(ACK, json=other).status_code == 204
        assert client.post(TOKEN, json=DELIVERY).json()["access_token"] == "original-access"


def test_bad_delivery_key_never_consumes_a_code(monkeypatch):
    calls = []
    with _delivery_client(monkeypatch, calls) as client:
        for key in ["", "h" * 64, "ab" * 31, "ac" * 33]:
            assert client.post(TOKEN, json=dict(DELIVERY, delivery_key=key)).status_code == 422
        assert calls == []


def test_delivery_is_short_lived_scoped_and_bounded():
    import asyncio
    from app.portal_delivery import PortalDeliveries

    async def run():
        pending = PortalDeliveries(lifetime=0.1, limit=1)
        calls = []

        async def exchange():
            calls.append(True)
            return routes.JSONResponse({"access_token": "plain-access", "expires_in": 90})

        args = ("https://issuer.example", "device-secret", "8a" * 32, exchange)
        await pending.deliver(*args)
        assert not any(text in repr(pending._pending) for text in ("plain-access", "device-secret", args[2]))
        await pending.deliver(*args)
        assert len(calls) == 1
        await pending.deliver("https://other.example", *args[1:])
        assert len(calls) == 2 and len(pending._pending) == 1
        await pending.deliver(*args)
        assert len(calls) == 3
        await asyncio.sleep(0.15)
        assert not pending._pending

    asyncio.run(run())


def test_concurrent_delivery_never_sends_two_token_requests():
    import asyncio
    from app.portal_delivery import PortalDeliveries

    async def run():
        pending = PortalDeliveries()
        started, finish = asyncio.Event(), asyncio.Event()

        async def exchange():
            assert not started.is_set()
            started.set()
            await finish.wait()
            return routes.JSONResponse({"access_token": "approved", "expires_in": 90})

        args = ("https://issuer.example", "device", "8a" * 32, exchange)
        first = asyncio.create_task(pending.deliver(*args))
        await started.wait()
        assert (await pending.deliver(*args)).status_code == 503
        finish.set()
        assert (await first).status_code == 200
        assert (await pending.deliver(*args)).status_code == 200

    asyncio.run(run())
