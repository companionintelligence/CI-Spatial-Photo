# API Reference — REST & MCP

The browser uses REST. Agents can use MCP over HTTP or the separate local stdio
client. Both use the Photo job and asset store. Background generation is currently
a REST and viewer option. The MCP creation tools use the default, **Keep original**.

- Interactive OpenAPI docs at `http://localhost:8000/docs`
- Streamable HTTP MCP at `http://localhost:8000/mcp`
- `GET /healthz` reports `status` and the server package `version`. A healthy
  response does not prove sign-in, model availability or an exact RC build.
  Check an owner request, engine capabilities and [the image digests](release-checks/RC17.md#identify-the-build) separately.

## Authentication

The asset, job, engine, and Memory `/api/v1/*` routes require a **Companion OIDC bearer token**
unless `AUTH_DISABLED=1`. The fixed `/api/v1/portal/config` and device-code/token relay routes
are public so the viewer can sign in. `/api/v1/portal/apps` forwards its Portal bearer to Portal.

On private HTTPS Hubs advertising `device_delivery: true`, the viewer generates a fresh
32-byte random key per sign-in attempt. It sends the lowercase hex `delivery_key` with
`device_code` in the JSON body of each `POST /api/v1/portal/device/token`. Neither key
nor code belongs in URLs, logs or persistent viewer storage. Photo forwards only the
standard device grant to Portal. If the downstream connection drops, the same issuer,
code and key can retrieve that access token with its remaining lifetime. The viewer
posts the same two fields to `/api/v1/portal/device/ack` after receipt. This always
returns 204 for well-formed requests and removes a matching copy.

The relay retains up to 256 encrypted access tokens per process for at most 60 seconds,
bounded by token lifetime. It stores no refresh token or decryption key. Use one worker
or sticky routing for this feature. Direct Portal sign-in and legacy clients keep the
original single-use protocol. If Portal's reply never reaches Photo, the relay restarts
or the window expires, start a new sign-in. See `server/tests/test_portal_relay.py` and
`web-server/client/src/utils/portalApproval.test.ts`.

```
Authorization: Bearer <access token>
```

Verification is standard OIDC: the server fetches `<COMPANION_OIDC_ISSUER>/api/auth/.well-known/openid-configuration`,
resolves the JWKS, and validates signature, issuer, expiry and audience (`COMPANION_OIDC_AUDIENCE`).
The signature must be ML-DSA-65, the post-quantum one Portal uses for this app
(`server/tests/test_portal_ml_dsa.py`). `PORTAL_ML_DSA_REQUIRED=off` takes Ed25519, RS256 and ES256
too, for a Portal without an ML-DSA-65 key or another OIDC provider. The token's stable `sub` becomes the **owner key** that scopes
jobs and asset listings, whether or not `email` was granted. With
`AUTH_DISABLED=1` every request runs as the local principal `dev@local`.
Implementation: [`server/app/auth.py`](../server/app/auth.py).

## The processing model

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (browser / agent)
    participant API as REST or MCP surface
    participant JM as JobManager
    participant M as Companion memory (MCP)
    participant E as Engine (preview / triposplat / sharp / photogrammetry / depth-*)
    participant S as Store (ASSET_DIR)

    C->>API: POST /api/v1/jobs (files or memory_refs)
    API->>JM: create_job(JobInput)
    JM-->>C: Job {job_id, status: queued}
    Note over JM: background task (worker thread)
    opt origin = memory
        JM->>M: download_media(ref) per input
    end
    JM->>JM: registry.route(input) → engine
    JM->>E: engine.run(input, workdir)
    E-->>JM: EngineResult (master .ply/.glb + thumbnail)
    JM->>JM: transcode master.ply → model.spz (best effort)
    JM->>S: persist_asset (formats, metadata, share_url)
    JM->>M: record_asset (best effort — never fails the job)
    JM-->>C: (next poll) Job {status: done, asset_id}
    C->>API: GET /api/v1/assets/{id}/file?format=spz
```

### Job lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued: POST /jobs
    queued --> running: background task starts
    running --> running: message = preparing input / running engine / transcoding / recording to memory
    running --> done: asset persisted (asset_id set)
    running --> error: EngineError or crash (error set)
    done --> [*]
    error --> [*]
```

Poll `GET /api/v1/jobs/{job_id}` (the web client polls every 1.5 s). Terminal states: `done`
(with `asset_id`) and `error` (with `error` text). The `message` field is a human-readable
progress note.

### Engine routing

```mermaid
flowchart TD
    A[JobInput] --> B{engine explicitly requested?}
    B -- yes --> C{available AND can_handle?}
    C -- yes --> C1[use requested engine]
    C -- no --> C2[fail loudly with reason]
    B -- no --> D{source_type}
    D -- images / video --> E{photogrammetry available?}
    E -- yes --> E1[photogrammetry]
    E -- no --> E3{DEPTH_AUTO_ROUTE AND video AND depth-video available?}
    E3 -- yes --> E4[depth-video]
    E3 -- no --> E2[error: install COLMAP + Brush]
    D -- image --> F{intent = scene AND sharp enabled?}
    F -- yes --> F1[sharp]
    F -- no --> G{DEFAULT_ENGINE available?}
    G -- yes --> G1[Configured default engine]
    G -- no --> G2{DEPTH_AUTO_ROUTE AND depth-image available?}
    G2 -- yes --> G3[depth-image]
    G2 -- no --> H[preview — always available]
```

The Docker server and the example Compose setup use `DEFAULT_ENGINE=depth-image`
and `DEPTH_AUTO_ROUTE=1`. A source install without overrides uses `triposplat`
and `0`. Name the engine for a specific job to avoid depending on defaults.

Implementation: [`server/app/engines/registry.py`](../server/app/engines/registry.py).
Depth engine details: [`DEPTH-ENGINES.md`](./DEPTH-ENGINES.md).

## REST endpoints

Base path: `/api/v1`. All responses are JSON unless noted.

### `POST /jobs` — create a processing job

`multipart/form-data`:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `files` | file[] | one of files/memory_refs | Upload one photo for `depth-image` or one clip for `depth-video`. A photo set requires a compatible reconstruction engine. |
| `private_draft` | boolean | no | Set `true` for a private scene. Defaults to `false` for older clients. Use an authenticated Hub for per-owner access. |
| `background_fill` | string | no | `off` (default), `inpaint` for depth gaps or `extend` for gaps and the outer border. Only request fill on a depth engine with `supports_background_fill: true`. |
| `memory_refs` | JSON string array | one of files/memory_refs | Companion-memory refs (or URLs); media is downloaded server-side before the engine runs. |
| `engine` | string | no | Force a specific engine (`preview`, `triposplat`, `sharp`, `photogrammetry`, `depth-image`, `depth-video`). Fails loudly if unavailable. Also accepts the `"<engine>:<model>"` shorthand. |
| `model` | string | no | Checkpoint to run *inside* the engine, for engines that offer a choice — see `models[].id` from `GET /engines`. Ignored by single-model engines. Unknown or unusable ids end the job in `error` on its first tick, before any download or inference. |
| `intent` | `auto` \| `object` \| `scene` | no | `object` = full 3D you can orbit; `scene` = monocular portal (routes to SHARP when enabled). Default `auto`. |
| `format` | string | no | Reserved: preferred delivery format. |
| `source_type` | `image` \| `images` \| `video` | no | Override auto-classification (rarely needed). |

`model` is additive and optional; a client that never sends it behaves exactly as before. The
`engine="depth-image:depth-anything-v2-large"` shorthand is equivalent, and exists for callers
that only have an engine field to spend (the MCP tools, a single-select UI). When both are
given, the explicit `model` field wins.

The server returns HTTP 200 with a queued `Job`. Work continues in the background.

```json
{ "job_id": "job_1a2b…", "owner": "dev@local", "status": "queued",
  "engine": null, "message": "queued", "error": null, "asset_id": null,
  "created_at": "…", "updated_at": "…" }
```

An empty request returns 400. Invalid fill values return 422. Protected routes
require a valid bearer token. A valid fill request routed to a non-depth engine
fails during processing. Check the job before reading the asset.

### `GET /jobs/{job_id}` — poll job status

Returns the `Job`. `404` if unknown **or owned by someone else** (jobs are owner-scoped).

### `GET /assets` — list your assets

`{"assets": [Asset, …]}`, newest first, owner-scoped.

### `GET /assets/{asset_id}` — asset metadata

```json
{
  "asset_id": "a_9f2c…",
  "owner": "dev@local",
  "kind": "splat",
  "engine": "preview",
  "engine_model": null,
  "background_fill": null,
  "source_type": "image",
  "source_origin": "upload",
  "source_filenames": ["memory-photo.png"],
  "temporal": false,
  "formats": { "ply": "master.ply", "spz": "model.spz" },
  "thumbnail": "thumb.webp",
  "share_url": "http://localhost:3000/view/a_9f2c…",
  "created_at": "2026-07-02T18:00:00Z",
  "tags": ["3d", "splat", "preview"],
  "memory_id": null
}
```

`engine_model` (added alongside the depth engines, `null` for single-model engines) records the
checkpoint that produced the asset. "Made with `depth-image`" is not reproducible information:
the Small and Large Depth Anything checkpoints give visibly different geometry from the same
photo. The id also appears in `tags`.

New depth scenes include `depth_camera` with the reconstructed image's `aspect` (width over
height) and `distance` in normalized cloud units. The original camera looks from
`(0, 0, distance)` towards the origin, with +Y up. The median plane spans
`[-aspect, aspect]` horizontally and `[-1, 1]` vertically. This survives SPZ conversion.
Older scenes and other engines may omit it or return `null`.

For a depth asset, read `background_fill` to check what was actually produced.
The field can be absent or null on original and older scenes. The [Aspen example](release-checks/RC17.md#screenshots)
produced the following object with Distill Any Depth Small and a 180,000 point budget.

```json
{
  "mode": "extend",
  "status": "generated",
  "model": "big-lama",
  "hidden_pixels": 2174,
  "border_pixels": 15776
}
```

`generated` means that the extra layer is present. `no_gaps` means the depth mask
was empty. `unavailable` means the optional pass could not complete. The last two
statuses retain the original depth result. A job can finish with `status: done`
in all three cases. The pixel counts describe the lower-resolution mask and may
be nonzero even if inference failed. Use the status for disclosure.
[Try a local request and check the result](BACKGROUND_FILL.md#verify-a-job).

On an authenticated Hub, the asset ID identifies a library item. A recipient needs a separate
postcard link from the owner.

### `POST /assets/{asset_id}/shares?days=7` — issue a guest link

The owner can create a 1-, 7-, or 30-day link and revoke it with
`DELETE /assets/{asset_id}/shares/{share_id}`. With `POSTCARD_VIEWER_ORIGIN` set, the link opens
that viewer. Its fragment holds the capability and the guest API origin, which defaults to
`PUBLIC_BASE_URL`. See [guest-only routing](../deploy/hub/README.md#optional-public-postcards). The viewer sends the
capability in `X-Postcard-Key` to `GET /shared/{asset_id}` and
`GET /shared/{asset_id}/file?format=…`. The server scopes the key to that asset and checks
expiry and revocation on every request.

### `GET /assets/{asset_id}/file?format=…` — download an artifact

Streams the artifact (`ply`, `spz`, `glb`, …). Without `format`, serves the first available.
`404` if the format doesn't exist for this asset.

### `GET /assets/{asset_id}/thumbnail` — preview image (`image/webp`)

### `GET /engines` — engine capability matrix

`{"engines": [EngineCapabilities, …]}` — one entry per registered engine:

| Field | Meaning |
| --- | --- |
| `name` / `description` | Engine id and human description. |
| `inputs` | Which `source_type`s it accepts (`image`, `images`, `video`). |
| `intents` | Which intents it serves (`auto`, `object`, `scene`). |
| `output_kind` / `output_formats` | `splat` or `mesh`, master formats produced. |
| `commercial` | Whether the license permits product use (SHARP: `false`). |
| `requires_gpu` | Whether inference needs CUDA. |
| `license` | License summary string. |
| `available` / `unavailable_reason` | Live availability (runtime/weights/flags present?) with a fix-it hint. |
| `supports_background_fill` | A compatible depth engine can attempt LaMa fill. Treat a missing flag as false. The model checksum is verified on use. |
| `models` | **New, optional.** Selectable checkpoints inside this engine. `[]` for single-model engines — every engine that predates the depth backends. |
| `default_model` | **New, optional.** The `models[].id` a job with no `model` field would run, or `null`. |

Each model entry describes one checkpoint.

| Field | Meaning |
| --- | --- |
| `id` | The value to send as `model` on `POST /jobs`. |
| `label` / `description` | Human-readable name and what it is good for. |
| `license` / `commercial` | Per-checkpoint licence; `commercial: false` weights are gated behind `DEPTH_ALLOW_NONCOMMERCIAL=1`. |
| `requires_gpu` | Whether a GPU is strongly recommended for this size. |
| `temporal` | The checkpoint is temporally consistent by construction (video models). |
| `approx_download_mb` | Size of the first-use download — warn the user before a 1.3 GB pull. |
| `weights_cached` | A local snapshot already exists, so selecting it downloads nothing. |
| `available` / `unavailable_reason` | Per-checkpoint gating. Three independent things can close it — the `[depth]` extra missing, the licence gate, or uncached weights with downloads disabled — and the reason names which. |

Engine-level `available` is true when **any** checkpoint is usable, which is why a
licence-gated Large entry does not make the engine look broken.

### `GET /memory/media?type=image|video` — browse Companion memory

Returns `status` (`ready`, `disconnected` or `unavailable`) and a `media` list for the
current Hub owner. Each item includes `ref`, `kind` and optional title, thumbnail URL,
creation date, place and people. The response is private and must not be cached.

When GraphQL supplies a `next_cursor`, URL-encode it as `after` on the next request with
the same media type. A page may be empty when recent events contain no matching media.
Stop when the cursor is absent. MCP-only libraries currently return one batch.

Pass the selected refs to `POST /jobs` as a JSON array in `memory_refs`. For a single
photo, use `source_type=image`, `private_draft=true`, `engine=depth-image` and an optional
`model`. The Hub resolves a fresh media URL using the selected event ID and its own
owner-bound credentials. Memory writeback includes the engine, checkpoint and source refs.

## MCP tools

Mount: `http://<server>:8000/mcp` (streamable HTTP). Server name: `photo-time-machine`.
Implementation: [`server/app/mcp_server.py`](../server/app/mcp_server.py).

| Tool | Args | Returns | Notes |
| --- | --- | --- | --- |
| `list_engines` | — | `EngineCapabilities[]` | Same data as `GET /engines`. |
| `image_to_3d` | `source` (URL or memory ref), `intent?`, `engine?` | `Job` | Single image → 3D. Poll with `get_job`. |
| `media_to_3d` | `sources` (URLs/refs), `intent?`, `engine?` | `Job` | Multi-image or video → reconstructed scene. |
| `get_job` | `job_id` | `Job` | `asset_id` populated when `status == "done"`. |
| `list_assets` | — | `Asset[]` | Assets with share URLs. |
| `get_asset` | `asset_id` | `Asset` | Full metadata. |
| `get_share_url` | `asset_id` | `{asset_id, share_url}` | The owner viewer address. Use `create_postcard_link` to grant guest access. |
| `reconstruct_memory` | `event_id` (UUID) | `{job_id, status, source_type}` | Resolve one authorized saved photo or clip and start a private depth draft. A clip produces one still. |
| `create_postcard_link` | `asset_id`, `days?` | `{share_id, expires_at, url}` | Owner only. Valid for 1, 7 or 30 days. Treat the returned URL as a secret. |
| `list_postcard_links` | `asset_id` | `{shares}` | Owner only. Returns link IDs and expirations without keys. |
| `revoke_postcard_link` | `asset_id`, `share_id` | `{revoked}` | Owner only. Revokes the selected link. |

The MCP tools have no separate `model` argument — pass the shorthand through `engine` instead:
`image_to_3d(source=…, engine="depth-image:depth-anything-v2-large")`. `list_engines` returns
the same `models` array as `GET /engines`, so an agent can discover the valid ids first.

### Local stdio server

From `server/` in a Python virtual environment run `python -m pip install '.[mcp]'`.
Configure your MCP client to launch `spatial-photo-mcp` from that environment, or run
`python -m app.agent`. The process talks to a running Photo service. It accepts no arbitrary
URL or file path as a tool input. Its default tools are `list_scenes`, `reconstruct_memory`,
`get_job`, `list_postcard_links` and `revoke_postcard_link`. Reconstruction requires the
owner's Memory connection on the Photo server. Set `PHOTO_ALLOW_SHARING=1` on the stdio
process only if it should also expose `create_postcard_link` (default lifetime one day).

`PHOTO_ORIGIN` defaults to `http://127.0.0.1:18831` on the Hub host. Use the actual port of
your processing API. For an authenticated service set `PHOTO_TOKEN_FILE` to a private file
containing its bearer token. Remote origins require both HTTPS and the token file. Each
call rereads it and refuses redirects. Keep credentials, tool output and guest links out
of logs. These stdio settings do not alter the server's streamable HTTP tools.

### Create a private viewer link over streamable HTTP

```mermaid
sequenceDiagram
    participant A as Agent (Hermes / OpenClaw / Claude Code)
    participant P as photo-time-machine (MCP)
    A->>P: image_to_3d(source=<memory ref>)
    P-->>A: {job_id, status: queued}
    loop until done
        A->>P: get_job(job_id)
        P-->>A: {status: running, message: "running preview"}
    end
    A->>P: get_share_url(asset_id)
    P-->>A: {share_url: "https://…/view/a_…"}
```

## Data at rest

```
ASSET_DIR/
├── jobs/<job_id>.json              # Job records
├── assets/<asset_id>/
│   ├── metadata.json               # Asset record (see above)
│   ├── master.ply | master.glb     # Engine's master artifact
│   ├── model.spz                   # Compressed delivery (auto-transcoded)
│   ├── model.glb                   # Optional depth mesh
│   ├── background-mask.png         # Generated scenes only, excluded from download formats
│   └── thumb.webp                  # Thumbnail
└── _uploads/, _work/               # Staging and per-job workdirs
```

Single-process, filesystem-backed by design (`server/app/storage.py` is the seam for a future
DB + object store).

## Configuration

These are defaults for the Python server. See [the Compose file](../docker-compose.yml)
and [example environment](../.env.example) for overrides. Set additional variables
on the service itself when the Compose file does not forward them.

| Variable | Default | Effect |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | `http://localhost:3000` | Base for `share_url` generation. |
| `POSTCARD_VIEWER_ORIGIN` | — | Optional HTTPS viewer origin for guest links. |
| `POSTCARD_API_ORIGIN` | — | Optional HTTPS origin for guest reads only. Requires `POSTCARD_VIEWER_ORIGIN`. Defaults to `PUBLIC_BASE_URL`. |
| `AUTH_DISABLED` | `1` | `1` = local dev principal; `0` = require Companion OIDC. |
| `COMPANION_OIDC_ISSUER` / `COMPANION_OIDC_AUDIENCE` | — | OIDC verification parameters. |
| `PORTAL_ML_DSA_REQUIRED` | — | Only tokens signed ML-DSA-65 are taken; `off` takes Ed25519, RS256 and ES256 too. |
| `CI_MEMORY_MCP_URL` | — | Companion memory MCP endpoint; empty disables memory. |
| `CI_MEMORY_MCP_TOKEN` | — | Credential for the Memory MCP adapter. |
| `CI_MEMORY_GRAPHQL_URL` / `CI_MEMORY_WEB_ORIGIN` | — | GraphQL endpoint and optional browser origin for return links. |
| `CI_MEMORY_TOKEN` / `CI_MEMORY_TOKEN_FILE` | — | Bearer value for GraphQL. A configured token file takes precedence. |
| `CI_MEMORY_OWNER` | — | Authenticated Photo owner allowed to use the configured Memory credentials. |
| `DEFAULT_ENGINE` | `triposplat` | Router default for single images. |
| `SHARP_ENABLE_RESEARCH` | `0` | Gate for the non-commercial SHARP engine. |
| `MODEL_WEIGHTS_DIR` | `/models` | Where engine weights are mounted; also searched for cached HuggingFace snapshots. |
| `ASSET_DIR` | `./data/assets` | Persistence root. |
| `TRIPOSPLAT_CMD` / `BRUSH_CMD` | `triposplat` / `brush` | Engine runtime binaries (subprocess adapters). |
| `DEPTH_MODEL` / `DEPTH_VIDEO_MODEL` | `depth-anything-v2-small` | Default checkpoint per depth engine. |
| `DEPTH_ALLOW_NONCOMMERCIAL` | `0` | Unlock CC-BY-NC / Apple-research depth weights. |
| `DEPTH_AUTO_ROUTE` | `0` | Let the depth engines join automatic routing. |
| `DEPTH_FOV_DEG` / `DEPTH_RANGE` | `60` / `8` | Assumed field of view; far:near depth ratio. |
| `DEPTH_MAX_POINTS` / `DEPTH_EDGE_DROP_PERCENT` | `400000` / `2` | Gaussian budget; occlusion-edge rejection. |
| `DEPTH_VIDEO_FPS` / `DEPTH_VIDEO_MAX_FRAMES` | `2` / `32` | Frame sampling for `depth-video`. |
| `VIDEO_DEPTH_CMD` | `video-depth-anything` | Binary for the external video-depth adapter. |
| `HF_HUB_OFFLINE` / `PTM_NO_DOWNLOAD` | — | Forbid weight downloads; uncached checkpoints then report unavailable instead of hanging on a fetch. |

## Error handling contract

- Engines raise `EngineError` with an actionable message (e.g. *"TripoSplat CLI not found.
  Install TripoSplat and its weights in the engine image"*) → job ends `status: "error"`.
- Transcode and memory writes are **best-effort**: their failure never fails a job.
- Unknown/foreign `job_id` → `404`; requesting an unavailable engine → routed error at job
  runtime with the engine's `unavailable_reason`.
