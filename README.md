<p align="center">
  <img src="https://raw.githubusercontent.com/companionintelligence/.github/main/profile/assets/icons/photo-time-machine.png" width="96" height="96" alt="Photo Time Machine icon">
</p>

<h1 align="center">CI Photo Time Machine</h1>

<p align="center"><strong>Turn any photo, photo set, or video into a shareable 3D memory: a Gaussian splat or mesh you can explore in a browser or XR.</strong></p>

[![version](https://img.shields.io/badge/version-2.0.0-0a6358?style=flat-square)](CHANGELOG.md)
[![platform](https://img.shields.io/badge/platform-Docker%20%C2%B7%20Web%20viewer%20%C2%B7%20XR-0a6358?style=flat-square)](https://github.com/companionintelligence/CI-Spatial-Photo)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue?style=flat-square)](LICENSE)
[![Discord](https://img.shields.io/badge/chat-Discord-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.com/invite/yQp9hwpzAa)

<p align="center"><a href="https://photo.ci.computer">Website</a> · <a href="#documentation">Documentation</a> · <a href="#quick-start-docker">Get started</a> · <a href="https://docs.ci.computer/docs/reference/open-source-systems">Systems map</a></p>

<p align="center">
  <a href="https://photo.ci.computer"><img src="https://img.shields.io/badge/Open%20the%20viewer-Open%20the%20viewer-0a6358?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Open the viewer" height="30"></a>
</p>

Part of the [Companion
Intelligence](https://ci.computer) suite: containerized, **MCP‑native**, and wired into
Companion memory and Companion OIDC.

> Point a photo (or a whole video) at it, get back a link. Open the link and step *into* the
> moment with head‑tracked parallax — or drop the 3D model into AR on your phone.

![A photo turned into a splat, rendered in the shareable web viewer](docs/images/04-viewer-loaded.png)
*A real capture: a photo → 30,000-Gaussian splat (spz-compressed), rendered by the web viewer
with its gallery and share link. See the full tour in [docs/UI-GUIDE.md](docs/UI-GUIDE.md).*

- 🧠 **MCP API** — Hermes, OpenClaw, and Claude Code can create and share 3D assets as tools.
- 🧩 **Pluggable engines** — TripoSplat, Apple SHARP (research), COLMAP→gsplat
  photogrammetry, and **monocular depth** for images and video, with TRELLIS/Hunyuan mesh
  engines slotting in behind one interface.
- 🎚️ **Pick your model** — Depth Anything V2 Small is the CPU default for photos and video clips
  in Docker. For single photos, try Distill Any Depth Small or ZoeDepth from **Create → Advanced
  settings → depth-image** or **From Memory → Depth model**. Depth Pro 2 remains research-only.
  See [docs/DEPTH-ENGINES.md](docs/DEPTH-ENGINES.md).
- **Explore a depth photo** with touch or a mouse, turn on **Magic Window** for front-camera
  parallax, or choose **Enter headset view** on an immersive WebXR browser.
- 🐳 **Containerized** — one `docker compose up` for the processing server + web viewer.
- 🔐 **Companion‑native** — Companion OIDC auth; created assets are written to CI‑Server /
  Hermes memory so your digital twin remembers them.
- 🕶️ **Web + XR viewer** — [Spark](https://github.com/sparkjsdev/spark)‑powered splat viewer
  with a MediaPipe head‑tracked "magic portal," plus `<model-viewer>` for meshes with native
  mobile AR.


## Features

| Feature | What it provides |
|---|---|
| **Reconstruction jobs** | Route image/video jobs through a registry of pluggable engines. |
| **Agent control** | Expose the same capabilities through REST and MCP. |
| **Asset lifecycle** | Persist job metadata and generated assets for polling and download. |
| **Review** | Render outputs in the browser viewer and optionally connect Memory. |

## Screenshots

<table>
  <tr>
    <td valign="top"><img src="docs/images/01-create-empty.png" alt="Create a new reconstruction job" width="420"><p align="center">Create a new reconstruction job</p></td>
    <td valign="top"><img src="docs/images/03-create-processing.png" alt="Reconstruction job in progress" width="420"><p align="center">Reconstruction job in progress</p></td>
    <td valign="top"><img src="docs/images/07-xr-enabled.png" alt="Open the generated scene in XR" width="420"><p align="center">Open the generated scene in XR</p></td>
  </tr>
</table>


## How it fits together

The web client or an agent creates a job through REST/MCP; the job manager routes it to a registered engine, stores the output and exposes it to the viewer for review.

```mermaid
flowchart LR
  Client[Web client or agent] --> API[REST and MCP API]
  API --> Jobs[Job manager]
  Jobs --> Registry[Engine registry]
  Registry --> Worker[Reconstruction engine]
  Worker --> Assets[(Generated assets and metadata)]
  Assets --> Viewer[Browser viewer]
```

## Documentation

| Doc | What's inside |
| --- | --- |
| [**UI Guide**](docs/UI-GUIDE.md) | Every screen, button, and UI element — with real screenshots, behavior/API tables, and mermaid user flows. |
| [**API Reference**](docs/API.md) | REST + MCP surfaces, job state machine, engine routing, data-at-rest layout, configuration, error contract. |
| [**Private Hub deployment**](deploy/hub/README.md) | Preserve offline photo and clip depth across compatible updates and configure optional guest-only postcards. |
| [**Depth Engines**](docs/DEPTH-ENGINES.md) | `depth-image` / `depth-video`: the model catalog, how to pick one, the licence gates, the back-projection maths, and the limitations. |
| [**Architecture**](docs/ARCHITECTURE.md) | System design: MCP-first core, pluggable engines, Companion OIDC + memory integration. |
| [**Research**](docs/RESEARCH.md) | The engine & viewer trade studies (with licenses) behind every technology choice. |
| [**Bring your own server**](docs/BRING-YOUR-OWN-SERVER.md) | Running the processing server on your own machine and pointing the hosted viewer at it — tunnel, localhost, ci-hub, or fully local — and what each costs you in a browser. |
| [**Deploy (Cloudflare)**](docs/DEPLOY-CLOUDFLARE.md) | How `photo.ci.computer` is put together: the static Worker, DNS, and the origin settings that are easy to miss. |
| [**Changelog**](CHANGELOG.md) | Release notes; current release **2.0.0**. |

## Why this exists / what changed

This project began as a fork of Apple's **SHARP** (single‑image → 3D Gaussian Splatting) with a
Flask + React viewer. Reimagined for the Companion suite, it becomes a proper **3D processing
service**: agent‑drivable over MCP, engine‑agnostic, containerized, and authenticated.

A key reason for the redesign: **SHARP's model weights are licensed for non‑commercial research
only** (`LICENSE_MODEL`). The default engine is now **TripoSplat** (MIT — code *and* weights),
with SHARP kept as an optional, clearly labeled research/scene engine. Full trade study in
[`docs/RESEARCH.md`](docs/RESEARCH.md); system design in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Quick start (Docker)

```bash
cp .env.example .env      # set PUBLIC_BASE_URL, Companion OIDC + memory (optional)
docker compose up --build
# Viewer:  http://localhost:3000        (its nginx passes /api to the server)
# API:     http://localhost:8000/api/v1   (docs at /docs)
# MCP:     http://localhost:8000/mcp
```

For **local hacking without auth**, set `AUTH_DISABLED=1` (default in `.env.example`).

## Run the server directly (dev)

```bash
cd server
pip install -e .
uvicorn app.main:app --reload --port 8000
```

The API, MCP surface, input router, auth, and memory client all run **without a GPU**. Engine
*inference* (TripoSplat/SHARP/photogrammetry) needs a CUDA GPU and downloaded weights; without
them the API still works and engines return a clear "GPU/weights required" error.

The Docker server includes CPU depth inference for one photo or video clip. Install the depth
extra when running the server from source.

```bash
pip install -e '.[depth]'    # torch + torchvision + transformers; CPU/MPS/CUDA all work
curl -F files=@photo.jpg -F engine=depth-image localhost:8000/api/v1/jobs
```

Weights (~100 MB for the default Depth Anything V2 Small) download on first use. `torch` is
deliberately *not* a base dependency: without the extra the two depth engines simply report
`available: false` with the install command in `unavailable_reason`, and everything else works.

## Using it

### From the web
1. Open the viewer, drop in an image, a set of images, or a video.
2. The server classifies the input, routes it to an engine, and runs the job.
3. When it finishes, the asset loads in the viewer and you get a **share link**
   (`/view/:assetId`). Choose **Magic Window** for front-camera head tracking.

### From an agent (MCP)
Point your Companion agent at `http://<host>:8000/mcp`. Tools:
`list_engines`, `image_to_3d`, `media_to_3d`, `get_job`, `list_assets`, `get_asset`,
`get_share_url`. Example intent: _"make a 3D model of the photo I just shared and send me the
link"_ → `image_to_3d` → poll `get_job` → `get_share_url`.

## Deployed

The hosted viewer is **[photo.ci.computer](https://photo.ci.computer)** — and it is *only*
the viewer. A Cloudflare Worker serves the static bundle; it holds no data, proxies nothing,
and never sees a photo. On first visit it asks which processing server to use, and that
answer lives in your browser.

So the server runs wherever you want it: on your own machine behind a tunnel, on ci-hub, or
on localhost while you work. **[docs/BRING-YOUR-OWN-SERVER.md](docs/BRING-YOUR-OWN-SERVER.md)**
covers the four ways to be reachable and the browser rules each one runs into.

```bash
npm run deploy             # build the viewer + publish the Worker
npm run deploy:staging     # the same thing on workers.dev, domain untouched
```

Deployment itself: [`docs/DEPLOY-CLOUDFLARE.md`](docs/DEPLOY-CLOUDFLARE.md).

## Desktop and Android apps

The viewer also ships as a desktop app for Windows, macOS and Linux (Tauri 2,
[`desktop/`](desktop/README.md)) and as an Android app (Capacitor 8, [`mobile/`](mobile/README.md)).
Both bundle the same build as photo.ci.computer, with no server address and no analytics, so
like the website they ask for your server on first start and do nothing without one. On the
desktop, **This machine** reaches a server on the same computer. On a phone, enter the
computer's address on your network with the server's port (`8000` with docker compose, `18831`
on a Companion Hub), or its HTTPS tunnel address. Server images up to 2.0.0 need
`ALLOWED_ORIGINS=tauri://localhost,http://tauri.localhost` before the desktop app can connect.

Two workflows build them, and both only run when dispatched. A run is a dry run unless it asks
for more:

```bash
gh workflow run native-release.yml --ref main -f tag=v2.1.0      # build the installers and APK
gh workflow run native-release.yml --ref main -f tag=<new tag> -f sign=true -f publish=true
gh workflow run mobile-release.yml --ref main                    # build the Google Play bundle
```

`native-release.yml` keeps the installers and the APK on the run. With `sign`, and the secrets
the workflow file lists, it signs the Windows app and installers with Azure Artifact Signing,
signs and notarizes the macOS app with Developer ID, and signs the APK with the release keystore
(otherwise a throwaway key); `publish` creates the tag and a GitHub pre-release. Unsigned
installers say so in their names, and the Linux packages are never signed.
`mobile-release.yml` builds the app bundle for Google Play: `mode=sign` signs it with the upload
key and `mode=upload` also sends it to the internal testing track. Neither lists anything in a
store. Every release carries `LICENSE`, a `THIRD-PARTY-NOTICES.txt` generated from the lockfiles
by `scripts/third-party-notices.mjs`, and `SHA256SUMS.txt`.

## Repository layout

```
server/                 FastAPI 3D processing server + MCP + engines (the new core)
  app/
    engines/            Engine protocol, registry/router, TripoSplat/SHARP/photogrammetry,
                        depth-image/depth-video + the depth model catalog
    main.py routes.py mcp_server.py jobs.py storage.py memory.py auth.py models.py config.py
web-server/client/      React + Three.js + Spark web viewer (kept, evolved: /view/:id, meshes)
desktop/                Tauri 2 desktop app around the viewer build
mobile/                 Capacitor 8 Android app around the viewer build
src/sharp/              Apple SHARP engine (bundled; research‑licensed weights)
docs/                   UI-GUIDE.md, API.md, ARCHITECTURE.md, RESEARCH.md + screenshots
worker/ wrangler.toml   Cloudflare Worker behind photo.ci.computer (viewer + API proxy)
companion-app.json      Companion Hub / Marketplace manifest
docker-compose.yml      Viewer + server stack
.claude/                SessionStart hook for Claude Code on the web (see CLAUDE.md)
.github/workflows/      CI; Cloudflare deploy; images; desktop and Android releases (all dispatched)
```

## Configuration

| Env var | Purpose | Default |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | Base URL used to build share links | `http://localhost:3000` |
| `AUTH_DISABLED` | Disable Companion OIDC (local dev) | `1` in `.env.example` |
| `COMPANION_OIDC_ISSUER` | Bare JWT issuer for token verification (Portal discovery under `/api/auth`) | — |
| `COMPANION_OIDC_AUDIENCE` | Expected token audience | — |
| `PORTAL_ML_DSA_REQUIRED` | Only tokens signed ML-DSA-65 (post-quantum) are taken. `off` takes Ed25519, RS256 and ES256 too, for a Portal without an ML-DSA-65 key or another OIDC provider | — (required) |
| `CI_MEMORY_MCP_URL` | Companion Memory MCP endpoint | — (memory off) |
| `CI_MEMORY_MCP_TOKEN` | Full-authority Memory API key for MCP reads and writes | — (memory off) |
| `CI_MEMORY_OWNER` | Portal subject (`sub`) allowed to use that Memory key when auth is on | — (memory off when auth is on) |
| `DEFAULT_ENGINE` | Engine when none requested | `triposplat` |
| `SHARP_ENABLE_RESEARCH` | Enable the non‑commercial SHARP engine | `0` |
| `DEPTH_MODEL` / `DEPTH_VIDEO_MODEL` | Default checkpoint for the depth engines | `depth-anything-v2-small` |
| `DEPTH_ALLOW_NONCOMMERCIAL` | Unlock the CC‑BY‑NC / Apple‑research depth weights | `0` |
| `DEPTH_AUTO_ROUTE` | Let the depth engines join automatic routing | `0` |
| `MCP_ALLOWED_HOSTS` | Hostnames `/mcp` may be reached by, behind a proxy | — (loopback only) |
| `REACT_APP_API_BASE` | *Viewer* build-time server address. `prompt` asks for Portal sign-in; empty means same origin for local auth-disabled compose | `prompt` in the Hub viewer image; empty in local compose |
| `API_UPSTREAM` | *Viewer image* runtime: where its nginx sends `/api/` and `/healthz` (`scheme://host:port`, no path) | `http://server:8000` |
| `ASSET_DIR` | Where assets/jobs are persisted | `./data/assets` |

With `AUTH_DISABLED=0`, the viewer uses Portal device approval, forwards the resulting
bearer only to the selected processing server, and fetches protected models and thumbnails
with that bearer. The bearer stays in memory; reload or expiry asks for approval again.
The Hub viewer reaches Portal through the processing server's fixed, same-origin
`/api/v1/portal/*` relay, using `COMPANION_OIDC_ISSUER` as the bare Portal origin.
Share links require the recipient to sign in and have access to the asset's owner account.

The depth engines have several more tuning knobs (field of view, depth range, splat budget,
frame sampling) — see [docs/DEPTH-ENGINES.md](docs/DEPTH-ENGINES.md#configuration).

## Testing

```bash
cd server && pytest          # router, job lifecycle, API contract, spz round-trip (no GPU)
cd web-server/client && npm run build
```

Both run in CI on every push/PR (`.github/workflows/ci.yml`). The `.spz` pipeline is
additionally validated end-to-end in a real browser: the screenshots in the UI guide come from
a live session where the viewer fetched and rendered the server's spz output.

<!-- companion-hub-readme-deep-review -->

## Service endpoints

| Surface | Default local address | Purpose |
|---|---|---|
| Viewer | `http://localhost:3000` | Browse the photo/spatial collection |
| REST API | `http://localhost:8000/api/v1` | Programmatic access; interactive docs at `/docs` |
| MCP | `http://localhost:8000/mcp` | Agent-facing tool interface |

```mermaid
flowchart LR
  Photos[Photo and spatial inputs] --> Service[API and processing service]
  Service --> Viewer[Web viewer]
  Agent[Local agent] --> MCP[MCP endpoint]
  MCP --> Service
```

Bind or publish these endpoints only on a network you trust. The Docker quick start and direct development-server instructions above describe the supported local workflows.

## License

Free for noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE). See the [License FAQ](docs/License-FAQ.md) or email support@companionintelligence.com.

## Credits & licensing

Built on the shoulders of open 3D reconstruction work — see [`docs/RESEARCH.md`](docs/RESEARCH.md)
for the full list and [`ACKNOWLEDGEMENTS`](ACKNOWLEDGEMENTS). The bundled **SHARP** model and code
are © Apple Inc. under the Apple ML Research Model License (`LICENSE_MODEL`, **non‑commercial**)
and Apple sample‑code `LICENSE`. **TripoSplat** is MIT. The splat viewer is powered by
[**Spark**](https://github.com/sparkjsdev/spark) (MIT, World Labs). Verify each engine's license
before commercial deployment.
