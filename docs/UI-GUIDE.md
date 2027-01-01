# UI Guide — every screen, button, and element

## Explore and spatial postcards

**Explore** opens with two bundled 360° scenes that work before a Hub is connected. Open one,
look around, and use **Next scene** to continue. **Open 360° photo** opens a local panorama
directly from Explore. **Create** offers a depth photo, a local 360°
photo, and an AR object where the Hub has a GLB-producing object engine. Engine and model
controls are in **Advanced settings**. **Activity** keeps processing jobs visible after you leave
Create and offers cancellation, retry, and review. Cancelled engine work winds down at a safe
stage, and jobs interrupted by a server restart can be retried with their original inputs.

### Start in Atlas or Memory

1. Open a saved photo in Atlas or a saved image or clip in Memory. Choose
   **Create spatial photo**. Alternatively, open **From Memory** in Photo and
   select a single source.
2. For a handoff, sign in to the paired account and choose **Review memory**.
   Check the preview before starting a job. If you have several Hubs, confirm
   which one holds the Memory library.
3. Choose a **Depth model** or leave the Hub default. Choose the background
   option below, then **Create private scene**.
4. In **Activity**, choose **Review scene**. After a successful Memory write,
   **View in Memory** opens the new event. Use **View original memory** there
   for the source or **Open spatial photo** to return to Photo.

### Bring a frame from Companion Scan

1. Open a photo in Scan and select **Copy for Photo Time Machine**.
2. Open **Create** in Photo. If you see **Connect Hub**, choose **Make a depth photo**
   and [connect to your Hub](#connect-to-your-processing-server). On a Hub that requires
   Portal approval, match the code on both screens before approving.
3. Select **Paste photo from Scan or clipboard**. If the button is missing or the browser blocks access,
   choose **Save for Photo Time Machine** in Scan and select the saved PNG in Photo.
4. Review the frame, choose a background option and select **Create 3D**.
   Keep the Scan source for evidence. A generated area is only an estimate.

### Choose a scene background

For a single image or clip, a compatible Hub shows **Scene background** before
submission. A clip produces a spatial still from one sharp frame.

| Option | Best for |
| --- | --- |
| **Keep original** | The default. Use only the source and its estimated depth. |
| **Fill behind objects** | Small gaps revealed when leaning past a foreground object. |
| **Fill and extend edges** | The same gaps plus a border around the photo. Tall or wide displays can still show margins. |

The first fill may download 208 MB of weights to the Hub. Look for **AI background**
on the result. Check both sides of the scene before exporting or sharing, because
the generated layer travels with the scene. To return to source-only geometry,
create a new scene with **Keep original**. [Offline setup and troubleshooting](BACKGROUND_FILL.md)

[Scan clipboard](release-checks/scan-picker.jpg) · [Atlas selection](release-checks/atlas-picker.jpg) · [Generated scene](release-checks/atlas-scene.jpg)

### Save and share

**Save postcard** saves a title, story, opening angle, and cover in the Hub library. For a
panorama it also saves the original 2:1 image, so the scene can reopen on another device. **Share**
creates a one-, seven-, or thirty-day link when you choose **Create share link**. **Manage links**
revokes access through that link. Recipients on the public web can open a hosted postcard in a
browser without a CI account. People opening a LAN or Private VPN link need access to that
network. For a GLB scene use **Send AR to phone** on desktop or
**Place in your room** on a compatible phone. Hosted installations require account authentication
for private libraries shared between multiple users.

Android Scene Viewer needs an HTTPS viewer address. Photo Time Machine gives it a five-minute
link to the selected GLB so it can open a private model without carrying the Portal session.

### Connect a Memory library

**From Memory** shows the connection state and filters the available items by date, title,
place, or participant. **Load older memories** keeps your selections. Choose **Review selection**
in a long list to jump to the sources. With one photo or video selected, choose a **Depth model**
or use the Hub default. Start the private job and open it from **Activity**.
Configure `CI_MEMORY_GRAPHQL_URL`, `CI_MEMORY_TOKEN`, and `CI_MEMORY_OWNER`
on the Hub to use the authenticated media query and writeback. For a rotating grant,
set `CI_MEMORY_TOKEN_FILE` to a read-only secret file containing just the bearer value.
Mount its parent directory so an external refresher can replace the file atomically.
The file takes priority over a static token. Removing or emptying it disables GraphQL access.
Use an authenticated Photo principal for any personal library.
The legacy MCP adapter remains
available through `CI_MEMORY_MCP_URL`.

Distill Any Depth Small can process either a photo or a clip when its weights are installed.
Set `CI_MEMORY_WEB_ORIGIN` to the public HTTPS Memory origin if GraphQL uses an internal
address. File downloads still use the configured GraphQL origin. The event link is
available to the owner after a successful writeback. Shared postcard links omit it.

## Earlier viewer reference

The screenshots below show the earlier controls-card layout. For the current
creation and sharing flow use [Explore and spatial postcards](#explore-and-spatial-postcards).

A complete functional + technical tour of the CI Photo Time Machine web app. Screenshots are
captured from the real app driving the real server (Preview engine, no GPU). For the API
behind each interaction see [`API.md`](API.md); for system design see
[`ARCHITECTURE.md`](ARCHITECTURE.md); for immersive AR and the physical display calibration see
[`AR.md`](AR.md).

The app is a single-page React application (`web-server/client/`) with three layers:

```mermaid
flowchart TB
    subgraph Layer3 [z-10 · Overlay UI - pointer events only on widgets]
        TB[TopBar] --- CC[Controls card: Create / Explore / From Memory + Share footer]
    end
    subgraph Layer2 [z-0 · Full-screen 3D viewer]
        SV[SplatViewer — Three.js + Spark] ---|or| MV[MeshViewer — model-viewer]
    end
    Layer3 -.overlays.-> Layer2
```

| Route | What renders | Source |
| --- | --- | --- |
| `/` | Empty viewer + controls card on the **Create** tab | `App.tsx` |
| `/view/:assetId` | The shared asset loads straight into the viewer (deep link) | `App.tsx` → `parseViewId()` |

---

## 1. App shell & top bar

![Create tab, empty state](images/01-create-empty.png)

A depth photo can include a textured mesh. On a compatible phone, use
**Place in your room** to switch to the mesh, then confirm placement. On
desktop, **Send AR to phone** prepares a link to the mesh. A placement link
opens directly in the mesh viewer. The Gaussian view can also offer
**View in your room** when the browser confirms immersive WebXR support.

On iPhone and iPad, use **AR facing** before placement to turn the mesh
left or right. **Default** restores its starting direction. For a photo
opened in the viewer, **Open depth view** returns to the splat.

### Viewer toolbar

The toolbar floats in the top-left corner. Select **Hide scene controls** to clear the photo,
then select **Show scene controls** or press Escape to restore the toolbar and caption.
The information button beside the title opens **Scene details** with the full story,
instructions and any photo credit. The owner can download a GLB there when viewing a GLB mesh.

- **Magic Window** starts front-camera tracking on a loaded splat or panorama.
  Look at the centre of the photo and choose **Recentre**. The label changes to
  **Centred** after a new camera sample. Select **Parallax and screen size** on a
  splat or **Look sensitivity** on a panorama. Fullscreen is optional where available.
- **Close camera settings** keeps tracking active. **Turn off** releases the camera.
  With scene controls hidden, the camera status button also turns tracking off.
- The back button returns to the section where you opened the scene.
- **More** has **Open 360° photo**, fullscreen, processing-server settings and the Companion links.

Magic Window moves the viewpoint with your head and fits the projection to the viewer
as the visible area changes. On an insecure HTTP origin, use HTTPS or localhost to
enable the front camera.

### Open a 360° photo

Choose **Open 360° photo** in Explore, Create or the viewer's **More** menu. Select a 2:1
equirectangular EXR, HDR, JPEG, PNG, or WebP. The photo opens locally. Drag or use the arrow
keys to look around. **Reset view** or Home returns to the starting direction. Select **Magic Window** to let the
front camera adjust your view as you lean. Your viewpoint stays at the panorama’s capture position.
**More → Close 360° photo** returns to the previous screen.

Magic Window releases the camera when you turn it off, leave the viewer, start immersive
viewing or hide the page. Returning to the page restarts active tracking if you left it on.
After a denial or camera failure, use **Retry camera** to try again.
On a browser with immersive WebXR support, choose **Enter headset view** on a loaded 360° or depth photo.
Look around from the photo's capture point. Select the photo to bring the controls back into view.
**Recenter** aligns the opening view with the direction you face. Select **Exit view** or use
the headset's system exit. See the [headset and store rollout](STORE-ROLLOUT.md).

### Connect to your processing server

On the hosted viewer and in the iOS, Android and desktop apps, choose **Sign in with CI Portal**.
Open CI Portal, check the displayed code, and approve the request.
When you open a 2.3 authenticated Hub viewer over HTTPS, the viewer checks its own
processing server at the same origin. This works even if the private Portal has no device listing. On the hosted viewer or in a native app, return to Photo Time Machine
to connect to the only server found or select one by Hub name if several are listed. A Private VPN
install requires access to that VPN. Use **Enter a server address instead** for a standalone
server or an install CI Portal cannot reach from your device.

For an isolated Portal on a private network, select **Sign in to a private Hub** in the native
app. Enter the HTTPS address and port of the authenticated Photo server. Check the Portal
address and compare the code on both screens before approving. The selected server relays
the request and receives the grant. A different server listed by Portal cannot replace it.

Use **Refresh Hubs** to check the list again while your Portal approval is valid.
To change or disconnect later, open **Hub connected** and select **Change server** or **Sign out**.
The Portal bearer also authorizes the viewer's API, model, and thumbnail requests to the
selected server. It is held in memory and sent only to that server. A reload or token expiry
returns to sign-in. A bare viewer URL requires the owner's session. **Share** issues a separate
postcard link for guests.

If your Hub's login screen intercepts a discovered address, the browser cannot use it as an API.
On an authenticated Photo Time Machine release, the Hub administrator can allow the app's
`/healthz` and `/api/v1` paths through the Hub login. Photo Time Machine still checks Portal
tokens on account routes. Keep the Hub login in front of older packages that lack account auth.

Before a managed upgrade, finish pending jobs, stop Photo Time Machine and back up the data
volume. Restore a copy to a separate directory and compare the original uploads, metadata and
scene files. Keep the Hub's pre-update backup as well. Check the installed version and the
health of both services after the update. An accepted update request can still roll back.

When moving an existing single-owner library to Portal sign-in, keep the updated app stopped
for migration. Use the exact Portal principal for the account that owns the old library.
Run `python -m app.migrate_legacy_owner --asset-dir /data/assets --owner PORTAL_PRINCIPAL` against
the stopped app's mounted asset directory to see the asset and job counts. Add `--apply` to move
the old `dev@local` records to that account. Reconstruction outputs stay in place.

### Controls card

A floating, scrollable card (max 60% viewport height) with three tabs and a contextual share
footer. Tab buttons highlight the active tab with a darker background.

| Tab | Purpose | Backing component |
| --- | --- | --- |
| **Create** | Upload media → create a 3D asset | `CreatePanel.tsx` |
| **Explore** | Browse and reopen your created assets | `Gallery.tsx` |
| **From Memory** | Turn photos/videos from Companion memory into splats | `MemoryPicker.tsx` |

---

## 2. Create tab

### Empty state

![Create tab, empty](images/01-create-empty.png)

| Element | Type | Behavior | API |
| --- | --- | --- | --- |
| **Dropzone** | Drag-and-drop area + click-to-browse | Accepts `image/*` and `video/*`, multiple files. Blue highlight while dragging. Shows the selected file names once chosen | — (`react-dropzone`) |
| **Engine** select | Dropdown | `Auto (recommended)` + one option per engine. Engines whose runtime/weights are missing are marked `⚠` and stay **selectable**: choosing one shows the server's `unavailable_reason` verbatim and disables Create, rather than hiding an instruction behind a `disabled` option nobody can reach | Populated from `GET /api/v1/engines` on mount |
| **Model** select | Dropdown | Only rendered for an explicitly chosen engine that advertises more than one checkpoint (the depth engines). `Default (<name>)` sends no `model` field and lets the server apply `default_model`; any other option pins that checkpoint. Uncached checkpoints show their download size, and an unavailable one blocks Create with its own reason | Options from `models[]`; sent as the `model` form field |
| **Engine detail** | `<details>` disclosure | Always-visible summary names the engine, tags it `Auto's pick` / `Auto chose`, and prints `GPU · output · licence · commercial` for the checkpoint that will actually run. Expanding lists every engine with its description, per-checkpoint licence and download state, and any `unavailable_reason` | `GET /api/v1/engines` |
| **Intent** select | Dropdown | `Auto` / `Object (full 3D)` / `Scene (portal)` — biases the router: *object* → generation engines, *scene* → SHARP (if enabled) | Sent as `intent` form field |
| **Create 3D** | Primary button | Disabled until ≥1 file is selected; label flips to `Processing…` while a job runs | `POST /api/v1/jobs` then polls `GET /jobs/:id` every 1.5 s |
| **Status line** | Text | Live job progress: `Status: running — running preview` | Mirrors `Job.status` + `Job.message` |
| **Error line** | Red text | Engine/validation errors verbatim from the server | Mirrors `Job.error` |

### File selected

![Create tab with a file selected](images/02-create-selected.png)

### Processing

![Create job processing](images/03-create-processing.png)

The button is disabled and shows `Processing…`; the status line updates as the job moves
through `preparing input → running <engine> → transcoding → recording to memory → done`.

```mermaid
flowchart LR
    A[Drop / pick files] --> B[Pick engine + intent\noptional]
    B --> C[Create 3D]
    C --> D[POST /api/v1/jobs]
    D --> E{poll GET /jobs/:id}
    E -- running --> E
    E -- error --> F[Red error line]
    E -- done --> G[Switch to Explore tab\nload asset into viewer\nURL → /view/:assetId]
```

Once processing finishes, open the result from **Activity**. The address
`/view/:assetId` identifies the scene. Use the [Share dialog](#save-and-share)
to grant guest access.

---

## 3. Explore tab (gallery)

![Explore tab with assets and the loaded viewer](images/04-viewer-loaded.png)

| Element | Type | Behavior | API |
| --- | --- | --- | --- |
| **Asset card** | Button (2-column grid) | Click loads that asset into the viewer and updates the scene address. Hover: blue ring + subtle thumbnail zoom | `GET /api/v1/assets` for the list; click → `GET /assets/:id` + file download |
| — thumbnail | Image (16:9) | WebP preview generated at creation; falls back to a kind label (`splat`/`mesh`) if absent | `GET /assets/:id/thumbnail` |
| — caption | Text | `Kind · Engine` (e.g. *Splat · Preview*) + local creation time | From asset metadata |
| **Empty state** | Text | "No 3D memories yet — create one above." | — |
| **Error state** | Red text | "Could not load assets: …" (e.g. server down) | — |

### Share footer (visible whenever an asset is loaded)

| Element | Type | Behavior |
| --- | --- | --- |
| **Share URL** | Truncated text | The owner viewer address `share_url` (`PUBLIC_BASE_URL` + `/view/:assetId`) |
| **Copy link** | Button | Copies the selected address. A private viewer address still needs owner access. |

---

## 4. From Memory tab

![From Memory tab](images/06-memory-tab.png)

Browse your Companion memory (CI-Server / Hermes) and turn a photo or video into a splat
without re-uploading it — the server pulls the media directly from memory.

| Element | Type | Behavior | API |
| --- | --- | --- | --- |
| **Photos / Videos** | Toggle buttons | Switches the media type being browsed (active = blue) | `GET /api/v1/memory/media?type=image\|video` |
| **Media grid** | Selectable photos and videos | Review sources and choose **Create private scene** | `POST /jobs` with `memory_refs=[ref]` |
| **Status note** | Text | *"Companion memory is not connected."* when `CI_MEMORY_MCP_URL` is unset/unreachable (shown above); *"No media in Companion memory…"* when connected but empty | — |
| **Job status** | Text | Same live `status — message` line as Create | `GET /jobs/:id` polling |

```mermaid
sequenceDiagram
    participant U as User
    participant W as Web app
    participant S as Server
    participant M as Companion memory (MCP)
    U->>W: click a memory photo
    W->>S: POST /jobs {memory_refs:[ref]}
    S->>M: download_media(ref)
    S->>S: route → engine → run → transcode → persist
    S->>M: record_asset (the twin remembers the 3D version)
    W->>S: poll GET /jobs/:id … done
    W->>U: viewer opens /view/:assetId
```

---

## 5. The 3D viewer

### Splat viewer (`components/SplatViewer.tsx` — Three.js + Spark)

![Loaded splat in the viewer](images/04-viewer-loaded.png)

| Element / control | Behavior | Technical notes |
| --- | --- | --- |
| **Orbit** (drag) | Rotate around the focus point | `OrbitControls`, damped (`dampingFactor 0.08`) |
| **Zoom** (wheel/pinch) | Dolly in/out | `zoomSpeed 0.6` |
| **Pan** (right-drag / two-finger) | Translate the target | `panSpeed 0.6` |
| **Status badge** (bottom-left) | `Loading…` → `Loaded N splats`, or a red error | Bottom-left so it never collides with the top bar |
| **Reference grid** | 2.5 m ground grid for spatial orientation | `THREE.GridHelper`, positioned below the scene |
| **Format selection** | The viewer downloads the smallest format Spark can parse: **spz → sog → ply** | `viewerSplatFormat()` in `api.ts`; `.spz` is ~10× smaller than `.ply` |
| **Camera framing** | SHARP uses embedded camera metadata. Depth photos use the recorded source viewpoint. Other assets use automatic bounding-box framing. | `makeProjectionFromIntrinsics`, `depthPhotoFov`, `getBoundingBox` |
| **Coordinate handling** | ml-sharp/3DGS assets are OpenCV-convention; the viewer applies a CV→GL axis flip | `makeAxisFlipCvToGl()` |
| **Head tracking** | [Magic Window](#6-magic-window-head-tracking) moves the camera with your head. Drag control returns when face tracking fades or you turn the camera off. | The tracker and orbit controls take turns driving the camera. |
| **View in your room** (bottom-right) | Enters immersive AR: the memory stands on your real floor. **Only rendered on a device that confirmed `immersive-ar` support** — Android Chrome, Quest browser — and only once a memory is loaded. On iPhone/iPad a disclosure explains why there is no button instead. See [`AR.md`](AR.md) | `utils/webxrSession.ts` + `utils/arPlacement.ts`; the session runs on this same renderer via `renderer.xr` and `setAnimationLoop` |

### Mesh viewer (`components/MeshViewer.tsx` — `<model-viewer>`)

Used automatically when `asset.kind === "mesh"` (`.glb`). Camera orbit + auto-rotate +
**native mobile AR** (Scene Viewer on Android, Quick Look on iOS) via the `ar` attribute. The
asset thumbnail doubles as the loading poster. Loaded lazily so splat-only sessions never pay
for it.

```mermaid
flowchart TD
    A[Asset loaded] --> B{asset.kind}
    B -- splat --> C[fetch smallest of spz → sog → ply]
    C --> D[SplatViewer: Spark SplatMesh in Three.js scene]
    B -- mesh --> E[model-viewer src=/assets/:id/file?format=glb]
    E --> F[camera-controls + auto-rotate + mobile AR]
```

---

## 6. Magic Window head tracking

Open a depth photo or 360° scene and select **Magic Window**. Allow camera access
when prompted. The button stays off until you choose it. On a supported device,
your front camera follows your face. The preview and status show when to lean.

If you leave the frame, the depth photo settles back to the ordinary view.
You can drag while the viewer looks for your face. Tracking resumes automatically
when it finds you. If the camera disconnects, check the connection or app permission
and choose **Retry camera**. Closing the settings panel keeps the camera active.

### What "magic window" means here

The screen is treated as a fixed pane of glass hanging in the scene, not as a camera you steer.
Move your head and the *projection* becomes asymmetric — the four corners of the glass stay
welded to the four corners of the viewport while everything behind it slides. That is
**off-axis perspective projection** (Robert Kooima, *Generalized Perspective Projection*, 2008),
implemented in `utils/magicWindow.ts`:

```
vr, vu, vn = screen right / up / normal        pa, pb, pc = screen corners
va = pa - eye,  vb = pb - eye,  vc = pc - eye  d  = -dot(vn, va)

left   = dot(vr, va) · near / d     right = dot(vr, vb) · near / d
bottom = dot(vu, va) · near / d     top   = dot(vu, vc) · near / d
```

The splat camera keeps its orientation while Magic Window follows your head.
`magicWindow.test.ts` asserts the corner-pinning property directly, and asserts that the
"move the camera and `lookAt` the subject" construction fails it.

The glass is placed 55% of the way from the orbit camera to its target
(`WINDOW_DEPTH_FRACTION` in `SplatViewer.tsx`), so the whole subject sits *behind* it like a
diorama in a box. That matters for the flat `preview` engine, which produces a flat plane of
Gaussians: with the glass on the subject plane there would be no parallax at all. At the
calibration pose the projection is bit-identical to the ordinary orbit view, so switching Magic Window on
never re-frames the memory.

#### Relative vs. calibrated

The default view estimates how much of your field of view the display occupies.
For a closer match, enter the current display diagonal and face the centre of the
photo. Measure from your eyes straight to the screen, enter the distance in
centimetres and select **Set at 1×** while holding still. Repeat after changing
devices or rotating the camera. See [camera and display checks](AR.md#checking-a-camera-and-display)
for the assumptions behind the estimate.

### Magic Window controls

| Element | Behavior |
| --- | --- |
| **Webcam preview** | Live mirrored feed. A green reticle marks the eye midpoint the geometry actually uses. It appears as soon as the camera sends frames |
| **Status** | The panel shows **Starting camera…**, **Looking for your face** and **Tracking**. Camera errors explain what to try next. |
| **Recentre** | Treats your current head position and distance as dead centre. Enabled only while tracking. Use it after you move your chair, or if the view feels off-axis at rest |
| **Parallax** | Set sensitivity from 0.25× to 3×. The default is 1.5×. Choose 1.00× with a measured screen size for a 1:1 estimate. |
| **Screen size** | Enter the diagonal in inches for the current display. The badge shows relative mode or the current calibrated multiplier. An empty or invalid value clears the measurement stored in `ptm:display-diagonal-inches`. |
| **Eye to screen** | Set a measured distance for this camera session or choose **Use estimate at 1×**. Both actions recentre and reset the parallax gain. |
| **Turn off** | Releases the camera and returns to the orbit view. **Retry camera** starts a new session after an interruption |

Orbit controls and head tracking never run at the same time. `OrbitControls.update()` rewrites
the camera position and orientation on every call regardless of its `enabled` flag, so while a
tracker is attached the viewer does not call it at all.

### Immersive AR

**Place in your room** opens a compatible model for placement in WebXR, Scene Viewer or Quick Look.
**View in your room** on a splat uses WebXR where the browser confirms immersive AR support.
These sessions use the device's camera projection and display. Once you place a memory,
the device tracks its position as you move.

**Magic Window** uses the front camera to follow your head while you look through the
browser display. It is available on browser origins with camera access. See
[AR placement](AR.md) for the splat session lifecycle and device checks.

### Technical pipeline (`hooks/useHeadTracking.ts`)

```mermaid
flowchart LR
    A[getUserMedia 640x480] --> B[MediaPipe FaceLandmarker\nWASM, GPU delegate, CPU fallback]
    B --> C[outer eye corners 33 / 263\nper new video frame]
    C --> D[metric pose:\ndistance from eye span,\nx/y from eye midpoint]
    D --> E[1 euro filter\nper axis]
    E --> F["pose {x, y, z} relative to\nthe recentre calibration"]
    F --> G[SplatViewer render loop:\noff-axis frustum, fixed orientation]
```

If the GPU detector returns no usable face across at least 12 new frames over
2.5 seconds at startup, the viewer retries once on the CPU with the same stream.
Losing a previously tracked face does not cause a detector switch. A muted or
stalled camera gives control back to the viewer. After six seconds without new
frames, the viewer releases the stream and offers **Retry camera**.

Two things about that chain are worth stating because the obvious shortcuts are wrong:

- **Distance comes from the eye span, not from a landmark `z`.** MediaPipe's `z` is depth
  relative to the centre of the head, in a normalized scale — it is not a distance and barely
  moves when you lean in. The distance is computed by pinhole from the outer-canthal span
  (landmarks 33 and 263, ~90 mm in adults) against an assumed 60° webcam field of view. Both
  assumptions only affect the absolute scale, and **Recentre** divides that out.
- **The pose is never React state.** It is published by mutating one long-lived object that the
  render loop reads. Only the status and the sensitivity go through React, via
  `useSyncExternalStore`. Putting the pose in state re-rendered the whole app at camera
  framerate.

### Privacy and configuration

All tracking runs **in the browser**: webcam frames are decoded into a WebGL texture, measured,
and discarded. No image data is uploaded, and the app never records or stores video.

The production viewer ships the WASM runtime under `/static/mediapipe/<version>`.
It uses the matching JavaScript from the same installed MediaPipe package. The face model
downloads the first time Magic Window runs. To use it offline, serve the model from the
appliance and set the model URL when building the viewer.

| Build variable | Default | Purpose |
| --- | --- | --- |
| `REACT_APP_MEDIAPIPE_WASM_BASE` | Bundled runtime in production, pinned jsDelivr runtime in development | Override the directory that contains the WASM and its JavaScript loaders |
| `REACT_APP_FACE_LANDMARKER_MODEL_URL` | `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task` | Override the face model |
| `REACT_APP_FACE_LANDMARKER_DELEGATE` | `GPU` | Try GPU first and fall back to CPU, or set `CPU` to start there |

For offline Magic Window, build from `web-server/client/` with the pinned model.

```bash
curl -fLo face_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
REACT_APP_BUNDLE_FACE_LANDMARKER=1 npm run build
```

For Docker, keep that file in the client build context and pass
`--build-arg REACT_APP_BUNDLE_FACE_LANDMARKER=1`. For a local build you can
also set `FACE_LANDMARKER_FILE` to a file outside the checkout. Bundling verifies
the v1 checksum and takes precedence over the model URL override. Both the model
and the matching WASM load from the viewer origin when you turn on Magic Window.
Use HTTPS on a phone or headset. Localhost works for desktop development.

---

## 7. Immersive mode (controls hidden)

Choose **Hide scene controls** to clear the caption and actions. The small toolbar
keeps a camera status and stop button while Magic Window is enabled. Choose
**Show scene controls** or press Escape to restore the scene tools.

---

## 8. Sharing & the `/view/:assetId` deep link

Open a saved photo or scene, choose **Share**, select when the link should expire, and choose
**Create share link**. Use **Copy link** or your device's share menu to send it. The link opens
the selected postcard at its saved angle. On a Portal-authenticated Hub, a bare
`/view/<asset_id>` address requires the owner's session.

A private network link needs network access. For a dedicated public viewer
and guest API, follow the [guest-only routing guide](../deploy/hub/README.md#optional-public-postcards).
Leave the owner library, processing API and MCP behind the private access gate.

---

## 9. API explorer

`http://<server>:8000/docs` — auto-generated OpenAPI UI for the REST surface: try uploads,
inspect schemas, and download artifacts without the web app. The MCP surface lives at
`/mcp` for Companion agents (see [`API.md`](API.md#mcp-tools)).

---

## Appendix: end-to-end anatomy of one click

What happens between "Create 3D" and a shareable link (all observable in the screenshots
above; every arrow is a file in this repo):

```mermaid
flowchart TD
    A[Create 3D click] -->|multipart POST /api/v1/jobs| B[routes.py: stage upload,\nclassify image/images/video]
    B --> C[jobs.py: Job queued,\nbackground task starts]
    C --> D[registry.py: route →\npreview/triposplat/sharp/photogrammetry]
    D --> E[engine.run in worker thread\n→ master.ply + thumb.webp]
    E --> F[transcode.py: master.ply → model.spz\n~10× smaller, best-effort]
    F --> G[storage.py: persist under\nASSET_DIR/assets/:id]
    G --> H[memory.py: record_asset to\nCompanion memory, best-effort]
    H --> I[Job done + asset_id]
    I --> J[App: gallery refresh, viewer load,\nURL → /view/:assetId, share footer]
```
