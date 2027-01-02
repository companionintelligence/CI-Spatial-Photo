<p align="center">
  <img src="https://raw.githubusercontent.com/companionintelligence/.github/main/profile/assets/icons/photo-time-machine.png" width="96" height="96" alt="Photo Time Machine icon">
</p>

<h1 align="center">CI Photo Time Machine</h1>

<p align="center"><strong>Turn a photo or a moment from a video into a scene you can explore by touch, webcam or headset.</strong></p>

[![Stable release](https://img.shields.io/github/v/release/companionintelligence/CI-Spatial-Photo?label=stable&style=flat-square)](https://github.com/companionintelligence/CI-Spatial-Photo/releases/latest)
[![platform](https://img.shields.io/badge/platform-Docker%20%C2%B7%20Web%20viewer%20%C2%B7%20XR-0a6358?style=flat-square)](https://github.com/companionintelligence/CI-Spatial-Photo)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue?style=flat-square)](LICENSE)
[![Discord](https://img.shields.io/badge/chat-Discord-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.com/invite/yQp9hwpzAa)

<p align="center"><a href="https://photo.ci.computer">Website</a> · <a href="#documentation">Documentation</a> · <a href="#quick-start-docker">Get started</a> · <a href="https://docs.ci.computer/docs/reference/open-source-systems">Systems map</a></p>

<p align="center">
  <a href="https://photo.ci.computer"><img src="https://img.shields.io/badge/Open%20the%20viewer-Open%20the%20viewer-0a6358?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Open the viewer" height="30"></a>
</p>

Open **Explore** for two built-in 360° scenes. To make a depth photo, connect a
[Companion Hub](deploy/hub/README.md) or [start a local server](#quick-start-docker).
Your processing server runs the models. You can reopen the same scene on a phone, computer or headset.

> **Testing Photo 2.3?** [RC18](docs/release-checks/RC18.md) reduces graphics load
> on Android and retries interrupted job status checks. The candidate images are for developer
> testing. For general use see the [latest stable release](https://github.com/companionintelligence/CI-Spatial-Photo/releases/latest).

## Make a spatial photo

1. In **Create → Make a depth photo**, choose one photo or a short clip. You can
   also paste a frame from **Companion Scan** or start with a saved photo in
   **Atlas** or **Memory**. [Follow the steps for each source](docs/UI-GUIDE.md#explore-and-spatial-postcards).
2. On a compatible 2.3 Hub, choose **Scene background**. **Keep original** runs
   depth alone. **Fill behind objects** estimates what a small sideways lean might
   reveal. **Fill and extend edges** also adds a border of about 12% per side.
   [How local generation and offline setup work](docs/BACKGROUND_FILL.md).
3. Review the selection and start the job. Open **Activity** to see progress.
   A video produces one spatial still. The original file stays unchanged.
4. Drag to lean, choose **Magic Window** for camera tracking or **Enter headset view**
   for stereo. Use **View in Memory** when the connected Hub has saved the result.

<table>
  <tr>
    <td width="33%"><img src="docs/release-checks/scan-picker.jpg" alt="A Scan clipboard frame with Fill behind objects selected"></td>
    <td width="33%"><img src="docs/release-checks/atlas-picker.jpg" alt="An Aspen grove photo from Atlas with Fill and extend edges selected"></td>
    <td width="33%"><img src="docs/release-checks/atlas-scene.jpg" alt="The Aspen scene with the AI background label and View in Memory link"></td>
  </tr>
  <tr><td>Paste from Scan</td><td>Review a saved photo</td><td>Open the result</td></tr>
</table>

These [RC17 captures](docs/release-checks/RC17.md#screenshots) use public test media.
**AI background** marks generated details. They can be inaccurate and appear in exports
and guest links. Use the original capture for evidence. Depth scenes cannot establish measurements.

## Choose a viewing mode

| Device | How to explore |
| --- | --- |
| Phone or tablet | Drag to lean. Use the front camera for Magic Window. On supported devices choose **Place in your room** for the AR mesh. |
| Desktop | Drag with the mouse or turn on **Magic Window**. For a wide webcam, [calibrate the display and eye distance](docs/AR.md#checking-a-camera-and-display). |
| Headset | In a compatible WebXR browser choose **Enter headset view**. **View in your room** uses immersive AR and surface detection. |

Use HTTPS or localhost for browser camera access. Magic Window processes the video on
your device. Entering immersive XR stops the front camera. [AR and camera guide](docs/AR.md)

## How it fits together

The browser uses REST. Agents can use the MCP server to create a private scene from
a saved Memory, check the job or manage a postcard link. The engine registry routes
each job and the server stores its outputs for the viewer.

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
| [**UI Guide**](docs/UI-GUIDE.md) | Connect to a Hub, use Atlas, Scan and Memory, then save or share a postcard. |
| [**Background fill**](docs/BACKGROUND_FILL.md) | Inpainting, outpainting, local LaMa weights and fallback behavior. |
| [**Camera and XR testing**](docs/XR-TESTING.md) | IWER for WebXR, OpenXR Simulator for the Windows test client and separate camera checks. |
| [**RC18 release checks**](docs/release-checks/RC18.md) | Candidate digests, upgrade results and remaining physical device checks. |
| [**API Reference**](docs/API.md) | REST + MCP surfaces, job state machine, engine routing, data-at-rest layout, configuration, error contract. |
| [**Private Hub deployment**](deploy/hub/README.md) | Preserve offline photo and clip depth across compatible updates and configure optional guest-only postcards. |
| [**Depth Engines**](docs/DEPTH-ENGINES.md) | `depth-image` / `depth-video`: the model catalog, how to pick one, the licence gates, the back-projection maths, and the limitations. |
| [**Architecture**](docs/ARCHITECTURE.md) | System design: MCP-first core, pluggable engines, Companion OIDC + memory integration. |
| [**Research**](docs/RESEARCH.md) | The engine & viewer trade studies (with licenses) behind every technology choice. |
| [**Bring your own server**](docs/BRING-YOUR-OWN-SERVER.md) | Running the processing server on your own machine and pointing the hosted viewer at it — tunnel, localhost, ci-hub, or fully local — and what each costs you in a browser. |
| [**Deploy (Cloudflare)**](docs/DEPLOY-CLOUDFLARE.md) | How `photo.ci.computer` is put together: the static Worker, DNS, and the origin settings that are easy to miss. |
| [**Changelog**](CHANGELOG.md) | Stable releases and development candidates. |

## Quick start (Docker)

The local Compose example publishes ports 3000 and 8000 and defaults to
`AUTH_DISABLED=1`. Use an isolated development machine and non-sensitive media.

```bash
test -f .env || cp .env.example .env
docker compose up --build
```

Open [the viewer](http://localhost:3000) and try **Create → Make a depth photo**.
For a shared Hub use the [authenticated setup](docs/UI-GUIDE.md#connect-to-your-processing-server).
Building from this checkout uses the current source. For the exact RC18 build use
the [published image digests](docs/release-checks/RC18.md#identify-the-build).

## Run the server directly (dev)

```bash
cd server
python -m pip install -e '.[mcp,depth]'
python -m uvicorn app.main:app --reload --port 8000
```

In another terminal, submit a local test photo to the development server.

```bash
curl -fsS -F files=@photo.jpg -F engine=depth-image -F private_draft=true \
  http://localhost:8000/api/v1/jobs
```

Poll `GET /api/v1/jobs/{job_id}` with the returned ID. [API reference](docs/API.md)

The default depth checkpoint downloads about 100 MB on first use. Background fill
can add a separate 208 MB download when enabled. CPU depth is included in Docker.
For API-only development you can omit the depth extra. A clip also needs FFmpeg.

## Save and share

On a signed-in Hub, the address under `/view/<asset_id>` opens your private scene.
To invite someone, choose **Share → Create share link** and set an expiry. Anyone
with the guest link and network access can open the scene until it expires or you
revoke it. [Guest access and revocation](docs/UI-GUIDE.md#save-and-share)

Agents can use [MCP tools](docs/API.md#mcp-tools) to call `reconstruct_memory`,
poll `get_job` and retrieve the owner link with `get_share_url` over HTTP.
Guest access requires a separate `create_postcard_link` call. The local stdio
client keeps creation of guest links disabled by default.

## Deployed

The default [hosted viewer](https://photo.ci.computer) serves a browser app.
Your browser connects directly to your chosen processing server. See
[server connection options](docs/BRING-YOUR-OWN-SERVER.md) and the
[Cloudflare deployment guide](docs/DEPLOY-CLOUDFLARE.md) for optional proxy settings.

## Desktop and mobile apps

The [desktop app](desktop/README.md) uses Tauri on Windows, macOS and Linux.
The [mobile project](mobile/README.md) uses Capacitor for Android and iOS.
For a server on the same desktop, choose **This machine**. On another device,
use the Hub's reachable HTTPS address and complete Portal approval when requested.
A phone's localhost belongs to that phone.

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
mobile/                 Capacitor apps for Android and iOS
src/sharp/              Apple SHARP engine (bundled; research‑licensed weights)
docs/                   UI-GUIDE.md, API.md, ARCHITECTURE.md, RESEARCH.md + screenshots
worker/ wrangler.toml   Cloudflare Worker behind photo.ci.computer (viewer + API proxy)
companion-app.json      Companion Hub / Marketplace manifest
docker-compose.yml      Viewer + server stack
.claude/                SessionStart hook for Claude Code on the web (see CLAUDE.md)
.github/workflows/      Recovery checks, full CI, deployment and release workflows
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
| `DEFAULT_ENGINE` | Single-image engine | `depth-image` in Docker, `triposplat` in a bare source install |
| `MODEL_WEIGHTS_DIR` | Model cache, including the optional LaMa file | `/models`, or `/models/hub` in the private depth overlay |
| `SHARP_ENABLE_RESEARCH` | Enable the non‑commercial SHARP engine | `0` |
| `DEPTH_MODEL` / `DEPTH_VIDEO_MODEL` | Default checkpoint for the depth engines | `depth-anything-v2-small` |
| `DEPTH_ALLOW_NONCOMMERCIAL` | Unlock the CC‑BY‑NC / Apple‑research depth weights | `0` |
| `DEPTH_AUTO_ROUTE` | Let the depth engines join automatic routing | `1` in Docker, `0` in a bare source install |
| `MCP_ALLOWED_HOSTS` | Hostnames `/mcp` may be reached by, behind a proxy | — (loopback only) |
| `REACT_APP_API_BASE` | *Viewer* build-time server address. `prompt` asks for Portal sign-in; empty means same origin for local auth-disabled compose | `prompt` in the Hub viewer image; empty in local compose |
| `API_UPSTREAM` | *Viewer image* runtime: where its nginx sends `/api/` and `/healthz` (`scheme://host:port`, no path) | `http://server:8000` |
| `ASSET_DIR` | Where assets/jobs are persisted | `./data/assets` |

With `AUTH_DISABLED=0`, the viewer uses Portal device approval, forwards the resulting
bearer only to the selected processing server, and fetches protected models and thumbnails
with that bearer. The bearer stays in memory; reload or expiry asks for approval again.
The Hub viewer reaches Portal through the processing server's fixed, same-origin
`/api/v1/portal/*` relay, using `COMPANION_OIDC_ISSUER` as the bare Portal origin.
Owner links require approval. Guest postcard links use a separate, expiring key.

The depth engines have several more tuning knobs (field of view, depth range, splat budget,
frame sampling) — see [docs/DEPTH-ENGINES.md](docs/DEPTH-ENGINES.md#configuration).

## Testing

Run these checks at the repository root with a Python environment active and Node dependencies installed.

```bash
python -m pip install -e './server[mcp,dev]'
(cd server && python -m pytest -q)
npm test
CI=true npm --prefix web-server/client test -- --watchAll=false --runInBand
```

[Critical recovery checks](.github/workflows/critical-recovery.yml) run on pull requests.
[Full CI](.github/workflows/ci.yml) runs on dispatch. See [XR testing](docs/XR-TESTING.md)
for browser, simulator and physical device coverage.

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
