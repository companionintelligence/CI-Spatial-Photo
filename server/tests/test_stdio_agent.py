"""The stdio adapter accepts IDs only, reads rotating grants and sends minimal results."""
import json
from uuid import UUID

import pytest

pytest.importorskip("mcp.server.mcpserver")
from app import agent  # noqa: E402


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.delenv("PHOTO_ORIGIN", raising=False)
    monkeypatch.delenv("PHOTO_TOKEN_FILE", raising=False)


def test_rotation_fails_closed(tmp_path, monkeypatch):
    assert agent.connection() == ("http://127.0.0.1:18831", {})
    monkeypatch.setenv("PHOTO_ORIGIN", "https://studio.example")
    with pytest.raises(ValueError):
        agent.connection()
    f = tmp_path / "token"
    monkeypatch.setenv("PHOTO_TOKEN_FILE", str(f))
    for value in ["first", "rotated"]:
        f.write_text(value)
        assert agent.connection()[1] == {"Authorization": "Bearer " + value}
    f.write_text("")
    with pytest.raises(ValueError):
        agent.connection()


@pytest.mark.parametrize("url", ["http://server.example", "https://name@host", "https://a/b", "https://a?token=x"])
def test_no_cleartext_or_ambiguous_origins(monkeypatch, url):
    monkeypatch.setenv("PHOTO_ORIGIN", url)
    with pytest.raises(ValueError):
        agent.connection()


@pytest.mark.asyncio
async def test_reconstruct_private_video(monkeypatch):
    calls = []

    async def request(method, path, **kw):
        calls.append((method, path, kw))
        if path == "memory/selection":
            return {"media": [{"ref": "memory-event:abc", "kind": "video", "thumbnail_url": "private"}]}
        return {"job_id": "job_1", "status": "queued", "owner": "private"}

    monkeypatch.setattr(agent, "request", request)
    result = await agent.reconstruct_memory(UUID(int=1))
    assert result == {"job_id": "job_1", "status": "queued", "source_type": "video"}
    assert calls[1] == ("POST", "jobs", {"data": {
        "memory_refs": json.dumps(["memory-event:abc"]), "source_type": "video",
        "engine": "depth-video", "intent": "scene", "private_draft": "true",
    }})


@pytest.mark.asyncio
async def test_rejects_paths_before_connecting():
    with pytest.raises(ValueError):
        await agent.list_postcard_links("../../admin")
    with pytest.raises(ValueError):
        await agent.revoke_postcard_link("a_1111111111111111", "../owner")
    with pytest.raises(ValueError):
        await agent.get_job("123?token=bad")
