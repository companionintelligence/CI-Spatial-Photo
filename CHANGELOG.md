# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [2.3.0-rc.18]

- Limit Android drawing resolution and wait for the previous frame to finish
  before submitting another. Keep touch coordinates, calibrated screen size
  and immersive XR rendering independent of that limit.
- Release scene buffers when leaving or switching photos. Discard a late
  decode if the user has already moved to another scene.
- Retry an interrupted Activity or job status request once on the same Hub.
  Photo leaves the original job running and never repeats its submission.
- Align the generated Cordova library's Android test dependencies after Capacitor
  sync. See the [RC18 checks](docs/release-checks/RC18.md).

## [2.3.0-rc.17]

- Choose **Fill behind objects** or **Fill and extend edges** for a depth photo
  or a still from a clip. The Hub runs LaMa locally and keeps the source intact.
  **Keep original** remains the default. [Background fill](docs/BACKGROUND_FILL.md)
- Use one generated layer for both eyes and for PLY, SPZ and GLB. Mark generated
  scenes in Photo and Memory. Fall back to the original depth scene if LaMa fails.
- Calibrate wide cameras at longer viewing distances by estimating the lens angle
  before applying the tracking distance limit. [Camera checks](docs/AR.md#checking-a-camera-and-display)
- [RC17 build identifiers, upgrade results and remaining checks](docs/release-checks/RC17.md)

## [2.3.0-rc.16]

- Recover the Android viewer after a WebView renderer exit and offer a way back
  to the Hub after repeated failures.
- Calibrate Magic Window for the display diagonal, camera position and measured
  eye distance. Retry a disconnected camera and return to drag controls on exit.

## [2.3.0-rc.15]

- Resume the normal approval interval once Portal responds after an outage.
  Keep any longer interval requested by Portal for the rest of that sign-in.

## [2.3.0-rc.14]

- Recover an approved private Hub sign-in if the connection drops while Photo is
  returning the result. Keep the original code visible and use the same approval.
- Acknowledge delivery and remove the encrypted copy. It expires automatically
  after at most one minute and never includes a refresh token.

## [2.3.0-rc.13]

- Keep mobile Portal approval open while a restarted Hub completes a slow
  token exchange. The viewer waits longer than the relay for the single-use grant.
- Show when Photo is reconnecting and retry temporary gateway failures with the
  original device code. Respect Portal's polling limits, denial and code expiry.

## [2.3.0-rc.12]

- Report the source commit in both published viewers and image labels so a Hub
  upgrade can be verified even when the application bundle is unchanged.
- Check Portal passkey discovery, Memory model discovery and Scan artifact
  requests during private photo round trips. The companion services ship their
  own fixes separately.

## [2.3.0-rc.4]

- Keep an authenticated HTTPS Hub viewer on its own origin after Portal approval.
- Package the prompt and private viewer profiles together. Verify both image digests and
  probe staged depth models offline before switching a private Hub.
- Preserve the owner migration dry run for existing shared libraries.

- Add an Explore library with guest 360° scenes, saved opening angles, and expiring postcard links.
- Keep reconstruction jobs in Activity and support private drafts from Companion Memory.
- Bind Portal sign-in and Companion Memory access to the signed-in account. Give Android Scene
  Viewer a temporary link scoped to the GLB instead of handing it the Portal session.
- Add the iOS Capacitor app with native Quick Look. Update the Android app to open eligible
  HTTPS meshes in Scene Viewer, and share the viewer with the desktop shell.
- Keep camera status and the live preview visible in Magic Window. Recover from GPU tracking
  failures on CPU, release the camera when it stops, and provide a retry action.
- Take only sign-ins signed ML-DSA-65, the post-quantum signature Companion Portal uses for this
  app. Set `PORTAL_ML_DSA_REQUIRED=off` for a Portal without that key or another OIDC provider.
  The server now needs `cryptography` 48 or later.
- Bundle the MediaPipe runtime with its matching JavaScript. Dismiss viewer panels when tapping
  outside them and simplify mobile server setup.

## [2.2.0] - 2026-12-14

### Added
- Depth Anything V2 Indoor Metric Small and Outdoor Metric Small can process photos on CPU.
- The model picker links to the license terms for restricted weights and shows the warning
  even when an operator enables the model.
- Photo and video depth jobs export a textured GLB alongside the splat when the depth map
  supports a mesh. The same share link opens both views, with the mesh selected on iPhone and iPad.
  On those devices, **AR facing** turns the mesh before Quick Look opens.
- Apple Depth Pro 2 Small can be selected on a separate research server with the optional runtime
  and a research-only opt-in. Video jobs use Apple's temporal inference.
- **Desktop and Android apps, as pre-releases.** The viewer as a Tauri 2 app for Windows, macOS
  and Linux (`desktop/`: NSIS and MSI installers, a universal DMG, deb and rpm, never an
  AppImage) and as a Capacitor 8 app for Android 7 and later (`mobile/`: a sideloaded APK). Both
  bundle the same build as photo.ci.computer, with no server address and no analytics, and ask
  for your server on first start. The server picker knows when it is inside an app: it hides
  the presets that cannot work there and says what to enter instead. They are not store builds:
  the Windows and Linux installers are unsigned, the macOS app is ad hoc signed, and the APK is
  signed with the release keystore only when its secrets are set, otherwise with a throwaway
  key. The Android app keeps its data out of backups and device-to-device transfers.
- **A dispatch-only release workflow** (`native-release.yml`) that runs the root tests, builds
  the viewer once, builds every desktop installer and the APK from it, and publishes them as a
  GitHub pre-release with `SHA256SUMS.txt`. It refuses a tag that is not the apps' version (a
  pre-release suffix such as `-rc.1` is fine) and half-set keystore secrets.
- **Third-party notices in the apps**, generated from the lockfiles by
  `scripts/third-party-notices.mjs`: each app carries `LICENSE.txt` and the notices for what is
  inside it, and each release attaches one file with the notices for every app in it.
- **Links back to Companion Intelligence** on every screen of the hosted viewer: the logo in
  the viewer menu, and "Buy Companion Core" / "Download Companion" callouts in the
  first-run card and the empty-state hero, plus Docs. The same links are in the no-JavaScript
  fallback, and `scripts/check-build.mjs` fails the build if any of them goes missing.
  The Docs link goes to the docs home: docs.ci.computer has no page at `/docs` (a 404),
  so `check-build` also fails if the viewer's and the Worker's Docs URLs disagree, and
  `npm run check:links` fetches Buy, Download, Docs and home before a deploy publishes.
  Buy comes before Download everywhere, including the callouts and site menu.
- **SEO basics**: canonical, Open Graph and Twitter tags, JSON-LD, `sitemap.xml`, a
  `robots.txt` Sitemap line, a real `404.html`, a maskable manifest icon and a new
  1200x630 social card.
- **Google Analytics 4, opt-in**: built in only when `GA_MEASUREMENT_ID` is set at build time
  (the workflow reads the repository variable of that name). Never committed; idempotent;
  share-link asset ids are redacted from the reported page path.
- **Traceable deploys**: the commit is the deployment's tag and message and is served at
  `/version.txt`; production deploys from a dirty tree are refused unless `--allow-dirty`.
- Security headers from the Worker: an enforced `frame-ancestors 'none'` CSP, a report-only
  full policy, and `Strict-Transport-Security`. Hashed bundles are cached for a year.
- Manrope (self-hosted) as the viewer's sans.
- **A Google Play app bundle workflow** (`mobile-release.yml`): it builds and checks the release
  bundle and keeps it on the run, signs it with the upload key in `sign` mode, and sends it to the
  internal testing track in `upload` mode.

### Changed
- The viewer fills the display behind a collapsible toolbar. Site links are in **More**.
- Magic Window offers fullscreen, preserves the source camera's framing and resizes its projection
  with the canvas. Its grid stays out of the view and camera failures leave the scene interactive.
- The Docker server includes CPU depth inference for photos and video clips. The automatic
  route uses Apache-2.0 Depth Anything V2 Small and samples up to eight video frames.
- **Release, deploy and image runs are dry runs unless asked.** `native-release.yml` builds
  everything and keeps it on the run; `sign` adds Windows Artifact Signing, Developer ID signing
  with notarization and the Android release keystore, and `publish` creates the tag and the
  pre-release. Unsigned installers say so in their names, and the release notes say what was
  signed. `deploy-cloudflare.yml` publishes only with `deploy=true`, and `publish-images.yml`
  pushes only with `publish=true`.
- **Unknown paths are real 404s** instead of the app shell with a 200; only `/` and
  `/view/:assetId` serve the viewer. `/view/*` is `noindex`. `/docs` redirects to the public
  docs; `/redoc` and `/openapi.json` are 404 on a deployment with no server behind it.
- **CORS with auth off** (`AUTH_DISABLED=1`, the default) now allows loopback origins,
  `https://photo.ci.computer`, the origin of `PUBLIC_BASE_URL` and `ALLOWED_ORIGINS`, instead of
  every origin. With auth on it is unchanged (any origin; the bearer token is the gate).
- **CORS with auth off accepts the desktop app**: `tauri://localhost` (macOS and Linux),
  `http://tauri.localhost` (Windows) and `https://tauri.localhost`, by exact name; lookalikes
  are refused. The Android app's `http://localhost` is loopback and was already allowed. A
  2.0.0 server refuses the desktop app until it is started with
  `ALLOWED_ORIGINS=tauri://localhost,http://tauri.localhost`.
- The server-address placeholder and doc examples use `my-server.example.com`, a host that
  cannot exist, instead of two invented `ci.computer` names that did not resolve.
- The viewer's share-link copy now says the link points at your own server.

### Fixed
- **The Docker viewer works from any device.** The image was built pointing at
  `http://localhost:8000`, so a browser anywhere but the server machine showed "Could not load
  the engine list" and could not create anything. The image's bundle is now same-origin and its
  nginx passes `/api/` and `/healthz` to the processing server at `API_UPSTREAM` (default
  `http://server:8000`, the compose service). Uploads through the proxy are unbuffered and
  unlimited, as they are on the server's own port.
- **The preview engine advertises this project's licence.** It still reported "MIT (this
  project)" and commercial use allowed, from before the move to PolyForm Noncommercial 1.0.0,
  and the Create panel showed "Commercial OK" under it. It now reports "PolyForm Noncommercial
  1.0.0 (this project)", which the panel shows as "Non-commercial". Routing is unchanged.
- The empty-state hero's "Buy Companion Core" and "Download Companion" buttons took focus
  and showed a Tab ring but ignored mouse clicks: the HUD overlay is `pointer-events-none`
  and the hero never re-enabled them, so the click fell through to the 3D scene. The
  callouts now claim their own pointer events wherever they are placed.
- The deploy workflow's smoke test asked for `/view/smoke-test`; the hyphen is outside the
  share-link alphabet, so the Worker (correctly) answered 404 and a good deploy went red.
  It is `/view/smoke_test` now, and the Worker's tests replay every request the smoke test
  makes.
- `companion-app.json` no longer carries a `$schema` pointing at docs.ci.computer/schemas/app.v1.json,
  which answers 404 (nothing reads the key).
- The page title is 50 characters, not 75, so a results page no longer cuts it off, and
  `check-build` enforces a 60-character limit. A stray internal note about the page's
  background colour no longer ships in the production HTML.
- The "Toggle Theme" button, which turned the headline and dropzone text to 1.1:1 contrast
  on the dark ground. There is no light theme; the button is gone.
- "Same host as this page" on photo.ci.computer, where it could only ever fail, now hides, and
  a static deployment's 503 is explained instead of reported as "is that a server?".
- The first-run card and empty-state hero lost their top edge on a short phone screen.
- Copy link now says whether it copied; tabs are a real tablist with arrow-key movement; the
  page has header, main, nav and footer landmarks; icon buttons have names.

## [2.0.0] — 2026-07-02

Complete reimagining as a **Companion Intelligence suite service**: a containerized,
MCP-native image/video → 3D processing server with a shareable web + XR viewer.

### Added
- **FastAPI processing server** (`server/`) with async jobs, filesystem asset store, and a
  REST API (`/api/v1`) — replaces the synchronous Flask CLI shell.
- **MCP server** at `/mcp` (`list_engines`, `image_to_3d`, `media_to_3d`, `get_job`,
  `list_assets`, `get_asset`, `get_share_url`) so Hermes / OpenClaw / Claude Code can create
  and share 3D assets as tools.
- **Pluggable engine registry + input router**: Preview (CPU, always available),
  TripoSplat (MIT, default), SHARP (research-gated), Photogrammetry (COLMAP + Brush for
  multi-image/video).
- **`.spz` transcode pipeline**: every splat's master `.ply` is compressed to Niantic spz
  (~10× smaller, keeps SH); validated end-to-end in the Spark viewer.
- **Companion integration**: Companion OIDC bearer auth (with dev bypass) and a CI-memory MCP
  client — browse memory photos/videos as input, write created assets back as memories.
- **Web viewer 2.0**: tabbed controls (Create / Explore / From Memory), gallery with
  thumbnails, `/view/:assetId` share deep links, mesh support via `<model-viewer>` (with
  mobile AR), spz-first format selection.
- **Deployment**: Dockerfiles + `docker-compose.yml`, Companion Hub/Marketplace manifest
  (`companion-app.json`), `.env.example`.
- **Docs**: `docs/ARCHITECTURE.md`, `docs/RESEARCH.md` (engine/viewer trade studies with
  licenses), `docs/API.md` (REST + MCP reference), `docs/UI-GUIDE.md` (every screen and
  button, with real screenshots and mermaid flows).
- **CI**: GitHub Actions workflow running server tests and the client production build.

### Changed
- Default single-image engine is **TripoSplat** (MIT code + weights). Apple **SHARP** remains
  bundled but is disabled unless `SHARP_ENABLE_RESEARCH=1` — its weights are licensed for
  non-commercial research only (`LICENSE_MODEL`).
- Client upgraded to `three` 0.183, TypeScript 5, `@google/model-viewer` 4; splat status badge
  moved to the bottom-left so it never overlaps the top bar.

### Known limitations
- GPU engine inference (TripoSplat / SHARP / photogrammetry) is not exercised in CI; the
  always-available CPU Preview engine covers the full create → share loop.
- CI-memory MCP tool names are configurable assumptions pending alignment with CI-Server.
- Single-process job queue and filesystem store by design; `storage.py` is the seam for a
  DB/object-store when scaling out.

## [1.x] — history

The original project: a fork of Apple's [ml-sharp](https://github.com/apple/ml-sharp) with a
Flask backend shelling out to the `sharp` CLI and a React + Three.js + Spark viewer featuring
MediaPipe head-tracked XR ("magic portal").
