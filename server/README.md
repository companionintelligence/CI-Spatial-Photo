# CI Photo Time Machine — processing server

FastAPI service that turns images/videos into 3D assets and exposes both a REST API (for the
browser) and an **MCP server** (for Companion agents), backed by a pluggable engine registry.

See the repo root [`README.md`](../README.md), [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md),
and [`docs/RESEARCH.md`](../docs/RESEARCH.md).

## Dev

```bash
python -m pip install -e '.[dev,mcp]'
python -m pytest -q
python -m uvicorn app.main:app --reload --port 8000
```

Run these commands from `server/`. For CPU depth and optional local background
fill, install `python -m pip install -e '.[depth]'` before starting the server.
Video clips also need FFmpeg. The Docker image includes these dependencies.
A bare source install can run the API and Preview without them.
Check `GET /api/v1/engines` for available engines, models and fill support.

## Layout

| File | Role |
| --- | --- |
| `app/main.py` | FastAPI app; mounts REST + MCP over a shared core |
| `app/routes.py` | REST API (`/api/v1`) |
| `app/mcp_server.py` | MCP tools (`image_to_3d`, `media_to_3d`, `get_job`, …) |
| `app/jobs.py` | async job manager |
| `app/engines/` | `Engine` protocol, registry/router, preview/triposplat/sharp/photogrammetry |
| `app/storage.py` | filesystem job/asset store |
| `app/memory.py` | Companion memory MCP client (read media / write assets) |
| `app/auth.py` | Companion OIDC bearer verification |
| `app/engines/background.py` | Depth mask, optional LaMa prediction and rear surface |
| `app/plywriter.py` and `app/depth_mesh.py` | PLY splats and the companion GLB mesh |

## Optional background generation

[Background fill](../docs/BACKGROUND_FILL.md) covers the LaMa cache, offline setup, multipart job fields and output metadata for depth photos and still scenes from clips.
