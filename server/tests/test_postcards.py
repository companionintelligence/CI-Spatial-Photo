from io import BytesIO
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
from PIL import Image

from app.auth import Principal, require_principal
from app.main import create_app


def jpeg(width, height):
    result = BytesIO()
    Image.new("RGB", (width, height), (173, 134, 86)).save(result, "JPEG")
    return result.getvalue()


def save(client, image):
    return client.post(
        "/api/v1/panoramas",
        data={"postcard": '{"title":"Fireplace","opening":{"yaw":3.14}}'},
        files={
            "file": ("room.jpg", image, "image/jpeg"),
            "cover": ("cover.jpg", jpeg(64, 36), "image/jpeg"),
        },
    )


def test_private_postcard_has_scoped_expiring_and_revocable_access():
    app = create_app()
    card = None
    with TestClient(app) as client:
        response = save(client, jpeg(128, 64))
        assert response.status_code == 200
        card = response.json()
        path = f'/api/v1/assets/{card["asset_id"]}'
        grant = client.post(path + "/shares?days=1").json()
        capability = grant["url"].partition("#share=")[2]
        assert card["private"] and card["postcard"]["opening"]["yaw"] == 3.14

        app.dependency_overrides[require_principal] = lambda: Principal(subject="another")
        response = client.get(path, headers={"X-Postcard-Key": capability})
        assert response.status_code == 200 and response.json()["source_filenames"] == []
        assert response.headers["cache-control"] == "private, no-store"
        assert client.get(path + "/file?format=jpg", headers={"X-Postcard-Key": capability}).content == jpeg(128, 64)
        assert client.put(path + "/postcard", json={"title": "Someone else's edit"}).status_code == 404

        app.dependency_overrides.clear()
        assert client.delete(path + "/shares/" + grant["share_id"]).status_code == 204
        assert client.get(path, headers={"X-Postcard-Key": capability}).status_code == 404

        second = client.post(path + "/shares").json()
        store = app.state.store
        expired = store._share(second["share_id"])
        expired["expires_at"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        import json
        store._write(store.shares_dir / (second["share_id"] + ".json"), json.dumps(expired))
        assert client.get(path, headers={"X-Postcard-Key": second["url"].partition("#share=")[2]}).status_code == 404


def test_android_ar_ticket_exposes_only_its_glb():
    from app.models import Asset

    app = create_app()
    store = app.state.store
    asset = Asset(asset_id="a_ar", owner="dev@local", kind="mesh", engine="preview", source_type="image",
                  formats={"glb": "model.glb"})
    store.save_asset_metadata(asset)
    mesh = store.asset_dir(asset.asset_id) / "model.glb"
    mesh.write_bytes(b"binary mesh fixture")
    path = f"/api/v1/assets/{asset.asset_id}"
    with TestClient(app) as client:
        app.dependency_overrides[require_principal] = lambda: Principal(subject="another")
        assert client.post(path + "/ar-model").status_code == 404
        app.dependency_overrides.clear()
        grant = client.post(path + "/ar-model")
        assert grant.status_code == 200
        key = grant.json()["key"]
        response = client.get(path + "/ar-model", params={"key": key})
        assert response.content == mesh.read_bytes()
        assert response.headers["content-type"] == "model/gltf-binary"
        assert client.get(path, headers={"X-Postcard-Key": key}).status_code == 404
        assert client.get(path + "/shares").json() == {"shares": []}
        postcard = client.post(path + "/shares").json()["url"].partition("#share=")[2]
        assert client.get(path + "/ar-model", params={"key": postcard}).status_code == 404


def test_hosted_postcard_opens_only_the_shared_photo_without_a_session(monkeypatch):
    from app.config import get_settings

    monkeypatch.setenv("AUTH_DISABLED", "0")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://my-hub.example")
    monkeypatch.setenv("POSTCARD_VIEWER_ORIGIN", "https://photo.example")
    get_settings.cache_clear()
    try:
        app = create_app()
        app.dependency_overrides[require_principal] = lambda: Principal(subject="owner")
        photo = jpeg(128, 64)
        with TestClient(app) as client:
            owned = save(client, photo).json()
            other = save(client, photo).json()
            owner_path = f'/api/v1/assets/{owned["asset_id"]}'
            guest_path = f'/api/v1/shared/{owned["asset_id"]}'
            grant = client.post(owner_path + "/shares").json()
            link = urlsplit(grant["url"])
            fragment = parse_qs(link.fragment)
            assert (link.scheme, link.hostname, link.path, link.query) == (
                "https", "photo.example", f'/view/{owned["asset_id"]}', "",
            )
            assert fragment["hub"] == ["https://my-hub.example"]
            headers = {"X-Postcard-Key": fragment["share"][0], "Origin": "https://photo.example"}

            app.dependency_overrides.clear()
            assert client.get(owner_path).status_code == 401
            assert client.get(guest_path).status_code == 404
            assert client.get(guest_path + "/file?format=jpg").status_code == 404
            assert (
                client.get(f'/api/v1/shared/{other["asset_id"]}', headers=headers).status_code == 404
            )
            metadata = client.get(guest_path, headers=headers)
            assert metadata.status_code == 200
            assert metadata.json()["owner"] == ""
            assert metadata.json()["source_filenames"] == []
            assert metadata.json()["postcard"]["title"] == "Fireplace"
            assert metadata.headers["cache-control"] == "private, no-store"
            assert client.get(guest_path + "/file?format=jpg", headers=headers).content == photo
            preflight = client.options(guest_path, headers={
                "Origin": "https://photo.example", "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "X-Postcard-Key",
            })
            assert preflight.status_code == 200

            app.dependency_overrides[require_principal] = lambda: Principal(subject="owner")
            assert client.delete(owner_path + "/shares/" + grant["share_id"]).status_code == 204
            assert client.get(guest_path, headers=headers).status_code == 404
            assert client.get(guest_path + "/file?format=jpg", headers=headers).status_code == 404
    finally:
        get_settings.cache_clear()


def test_panorama_requires_a_2_to_1_image():
    with TestClient(create_app()) as client:
        assert save(client, jpeg(64, 64)).status_code == 422


def test_legacy_migration_checks_all_inputs_and_preserves_existing_owners(tmp_path):
    import pytest

    from app.migrate_legacy_owner import migrate
    from app.models import Asset, Job, JobInput
    from app.storage import Store

    store = Store(tmp_path)
    for asset_id, owner in [("a_legacy", "dev@local"), ("a_other", "another")]:
        asset = Asset(asset_id=asset_id, owner=owner, kind="mesh", engine="preview", source_type="image")
        store.save_asset_metadata(asset)
    job = Job(job_id="job_legacy", owner="dev@local")
    store.save_job(job)
    store.save_job_input(job.job_id, JobInput(owner="another", source_type="image"))
    with pytest.raises(ValueError, match="assigned to another owner"):
        migrate(store, "portal-subject", apply=True)
    assert store.get_asset("a_legacy").owner == "dev@local"

    store.save_job_input(job.job_id, JobInput(owner="dev@local", source_type="image"))
    assert migrate(store, "portal-subject", apply=False) == (1, 1)
    assert migrate(store, "portal-subject", apply=True) == (1, 1)
    assert store.get_asset("a_legacy").owner == "portal-subject"
    assert store.get_job(job.job_id).owner == "portal-subject"
    assert store.get_job_input(job.job_id).owner == "portal-subject"
    assert store.get_asset("a_other").owner == "another"
    assert migrate(store, "portal-subject", apply=True) == (0, 0)


def test_processing_activity_can_retry_persisted_input_after_restart():
    from app.config import get_settings
    from app.jobs import JobManager
    from app.models import Job, JobInput
    from app.storage import Store
    import asyncio
    import tempfile
    from pathlib import Path

    async def run(root):
        settings = get_settings().model_copy(update={"asset_dir": root})
        store = Store(root)
        source = root / "source.jpg"
        source.write_bytes(jpeg(64, 32))
        job = Job(job_id="job_interrupted", owner="dev@local", status="running")
        store.save_job(job)
        store.save_job_input(job.job_id, JobInput(owner=job.owner, source_type="image",
                                                 files=[source], requested_engine="preview"))
        manager = JobManager(store, settings)
        manager.recover()
        interrupted = store.get_job(job.job_id)
        assert interrupted.status == "error"
        retry = manager.retry(interrupted)
        assert manager.retry(store.get_job(job.job_id)).job_id == retry.job_id
        manager.cancel(retry)
        await asyncio.sleep(0)
        assert store.get_job(retry.job_id).status == "cancelled"

    with tempfile.TemporaryDirectory() as directory:
        asyncio.run(run(Path(directory)))


async def test_memory_adapter_reads_authorized_media_and_records_derivation(monkeypatch):
    import json
    import httpx

    from app.config import Settings
    from app.memory import MemoryClient
    from app.models import Asset

    calls = []

    def handler(request):
        assert request.headers["Authorization"] == "Bearer test-scope-token"
        payload = json.loads(request.content)
        calls.append(payload)
        if "SavePostcard" in payload["query"]:
            return httpx.Response(200, json={"data": {"createEvent": {"id": "derived-event"}}})
        return httpx.Response(200, json={"data": {"search": {
            "pageInfo": {"hasNextPage": False, "endCursor": None},
            "edges": [{"node": {
                "id": "dinner-event", "title": "Dinner", "locationName": "Restaurant",
                "mediaContentType": "image/jpeg", "previewUrl": "/thumbnail.jpg", "mediaUrl": "/original.jpg",
                "startTime": "2026-12-14T18:00:00Z",
                "participants": {"edges": [{"node": {"name": "Test Guest"}}]},
            }}],
        }}})

    client_type = httpx.AsyncClient
    monkeypatch.setattr("app.memory.httpx.AsyncClient", lambda **kw: client_type(
        **kw, transport=httpx.MockTransport(handler)
    ))
    memory = MemoryClient(Settings(
        ci_memory_graphql_url="http://memory.test/graphql",
        ci_memory_token="test-scope-token", ci_memory_owner="dev@local",
    ))
    assert await memory.library("another") == ("disconnected", [])
    state, media = await memory.library("dev@local")
    assert state == "ready" and media[0].people == ["Test Guest"]
    assert media[0].place == "Restaurant" and media[0].ref == "memory-event:dinner-event"
    assert await memory.record_asset(Asset(
        asset_id="a_test", owner="dev@local", kind="splat", engine="depth-image",
        source_type="image", source_memory_refs=[media[0].ref], engine_model="distill-any-depth-small",
        source_title="Dinner", share_url="https://photo.test/view/a_test",
    )) == "derived-event"
    derived = calls[-1]["variables"]["input"]
    assert derived["sharingLevel"] == "private"
    assert derived["title"] == "Spatial photo · Dinner"
    assert "spatial photo" in derived["description"] and "https://" not in derived["description"]
    assert derived["metadata"]["source_memory_refs"] == ["memory-event:dinner-event"]
    assert derived["metadata"]["engine_model"] == "distill-any-depth-small"


def test_separate_guest_endpoint_does_not_publish_the_private_owner_host():
    import pytest
    from app.config import Settings

    viewer = "https://viewer.example"
    private = "http://127.0.0.1:18812"
    settings = Settings(public_base_url=private, postcard_viewer_origin=viewer,
                        postcard_api_origin="https://guests.example:443/")
    url = urlsplit(settings.postcard_url("a_test", "id.key"))
    assert url.netloc == "viewer.example" and url.query == ""
    assert parse_qs(url.fragment) == {"share": ["id.key"], "hub": ["https://guests.example"]}
    assert settings.share_url("a_test") == private + "/view/a_test"
    with pytest.raises(ValueError):
        Settings(postcard_api_origin="https://guests.example")
    for address in ("http://guests.example", "https://user@example.com", "https://example.com/path"):
        with pytest.raises(ValueError):
            Settings(postcard_viewer_origin=viewer, postcard_api_origin=address)
