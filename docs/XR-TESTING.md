# Testing spatial photos in XR

Use the same reconstructed Photo scene for the two checks. Export the binary PLY
from a **depth image** or a **depth video** job. Record `depth_camera.distance`
and `depth_camera.aspect` from the asset response. Those numbers travel separately
from the points. The defaults of 3 and 16:9 suit a typical landscape photo.

| Test | What it exercises | What to look for |
| --- | --- | --- |
| Windows OpenXR Simulator | A standalone C++ client, the Khronos loader, OpenGL swapchains and stereo projection | Distinct nonempty eye textures, frames submitted and a clean session exit |
| Chromium with IWER | The actual web viewer, WebXR and a simulated Quest 3 controller | A loaded scene, stereo poses, two selections and a return to Photo |
| Magic Window | Browser camera permission, face tracking and projection | Parallax as you move, working retry and camera release on exit |

The Tauri desktop app continues to use the web viewer. The native probe renders a
depth-tested point preview of the 17-float Photo export. It does not reproduce
Spark's Gaussian blending, play video or test the Tauri window. A video job
provides a reconstructed scene. Use the browser check for viewer behavior.
Both checks run locally with a file you supply. Keep personal exports out of Git.

## Windows x64 with OpenXR Simulator

Use an ordinary, non-elevated x64 terminal with Node 22+, CMake 3.20+ and
Visual Studio's Desktop development with C++ workload. You need a working
OpenGL driver. Extract the following archives to separate, trusted folders.
Keep the adjacent DLLs in place.

| Package | Tested archive | SHA-256 |
| --- | --- | --- |
| [Khronos loader 1.1.65](https://github.com/KhronosGroup/OpenXR-SDK-Source/releases/tag/release-1.1.65) | `openxr_loader_windows-1.1.65.zip` | `859d7de35b7a968112db770b09ed8bddeed3cb16fd8ae070643a857676bea6fd` |
| [OpenXR Simulator 1.7.1](https://github.com/elliotttate/OpenXR-Simulator/releases/tag/v1.7.1) | `OpenXR-Simulator-v1.7.1-windows.zip` | `8bc7039f9762cfebbec583884c1cec4abb3095733323230eb9ba741bc86f976a` |

Run from the Photo checkout in PowerShell. Point `--sdk` at the folder
containing `include` and `x64`. You can check each ZIP with `Get-FileHash`.

```powershell
npm --prefix desktop run test:openxr -- --sdk C:\XR\loader --runtime C:\XR\sim\openxr_simulator.json --scene C:\XR\photo.ply --distance 3.016 --frames 90
```

The launcher builds in `desktop/openxr/build`, runs the portable scene checks,
then passes `XR_RUNTIME_JSON` only to the test process. Leave the simulator's
machine-wide activation script alone. If the loader selects another runtime,
the probe stops before requesting a headset. Check that you used the x64
manifest and launched the command without administrator privileges.

The simulator ignores keyboard motion during the automated run. For a manual
look, add `--interactive` and use `--frames 1800` in place of `--frames 90`.
Move the simulated head and watch near and distant points shift by different
amounts. The photo stays anchored at the initial head pose. The probe reads
both eye textures back on the first frame and checks them against the computed
projections. A blank or identical pair, invalid file, stalled session or failed
frame submission fails the test. The loader accepts Photo's binary little-endian
schema with 1 to 1,000,000 points.

### Portable scene checks

On Linux or macOS the same CMake project builds only the parser and projection
tests. These cover a malformed header, missing points, non-finite data, color,
occlusion, stereo disparity, an asymmetric field of view and head rotation.

```sh
cmake -S desktop/openxr -B desktop/openxr/build
cmake --build desktop/openxr/build
ctest --test-dir desktop/openxr/build --output-on-failure
```

## Browser WebXR with IWER

Use Node 22+ on a machine with WebGL 2. From the repository root, build a
prompt or same-origin viewer. Use a clean test build without a configured
external API address.

```sh
npm --prefix web-server/client ci
npm --prefix web-server/client run build
cd scripts/xr
npm ci
npx playwright install chromium --no-shell
npm test -- --scene /path/to/photo.ply --distance 3.016 --aspect 1.741
```

Use `--build /path/to/build` to choose another viewer build. The optional
`CHROME` environment variable points to an existing Chromium executable.
The test intercepts a local fixture origin in Playwright, supplies the PLY and
camera metadata, and blocks external requests. It counts distinct WebXR
frames queried by the viewer with left and right views. It aims at both
in-headset controls and requires the viewer to return to the entry button.
IWER and Playwright stay in this test package.

### Check Magic Window before entering the headset

Build the viewer with [the face model bundled](UI-GUIDE.md#privacy-and-configuration).
From `scripts/xr`, supply a local Y4M recording with one moving face.

```sh
npm test -- --build /path/to/build --scene /path/to/photo.ply --camera /path/to/moving-face.y4m
```

Chromium uses the recording as its camera input. The test denies the first request,
grants camera access for **Retry camera**, then clicks **Recentre**. It requires a
video-only stream and five distinct projection matrices from the rendered scene.
It checks that entering stereo view ends the stream, both controller targets work
and the camera stays off on exit. External requests and uploads fail this check.
Keep recordings out of Git. Omit `--camera` for the standard WebXR-only check.

### Check recovery after a dropped connection

Run these four cases from `scripts/xr` against each viewer build. Supply the
same camera arguments as above if your export uses different values.

```sh
npm test -- --scene /path/to/photo.ply --drop metadata
npm test -- --scene /path/to/photo.ply --drop file
npm test -- --scene /path/to/photo.ply --drop metadata --twice
npm test -- --scene /path/to/photo.ply --drop file --twice
```

The test closes the selected connection before any response headers arrive.
One interruption should recover automatically. With `--twice`, the test waits for
**Try again**, clicks it once and checks for fresh metadata followed by exactly
one file download. Each case verifies the request order, rejects attempts to
create a job and exercises the same stereo and controller checks.

## End-to-end and camera checks

The file checks skip account access and reconstruction. Separately, sign in on
private HTTPS and open a saved Atlas image, a Scan frame, a Memory image and a
Memory video. Review each import, reconstruct depth, open the result, save to
Memory and reopen both the result and original. Repeat at desktop and touch
sizes and in a WebXR browser. Test denied clipboard access with the saved PNG
path. For a private scene, check that the share list stays empty.

On desktop and mobile, open Magic Window on a ready scene. Deny camera access,
retry with permission, move your head and check that the projection changes.
Turn tracking off and confirm the camera track ends. A prerecorded camera feed
can check this lifecycle. Verify real camera optics, physical tracking, controller
comfort and passthrough on devices before shipping.
