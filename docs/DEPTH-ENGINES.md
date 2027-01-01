# Depth Engines — `depth-image` and `depth-video`

Two engines that turn a photo or a clip into a Gaussian splat using **monocular depth
estimation**, with a **choice of checkpoint** inside each. They fill the gap between the
Preview engine (instant, flat, no geometry) and photogrammetry (minutes, GPU, needs a camera
that actually moved).

| | `preview` | **`depth-image`** | **`depth-video`** | `photogrammetry` |
| --- | --- | --- | --- | --- |
| Input | 1 image | 1 image | 1 video | ≥3 images or video |
| Geometry | flat plane | depth with optional generated layer | still depth scene with optional generated layer | multiple views |
| Parallax | ❌ | ✅ | ✅ | ✅ |
| Hidden surfaces | none | estimated with fill | estimated with fill | observed where input views overlap |
| Hardware | CPU | CPU (GPU faster) | CPU (GPU faster) | CUDA GPU |
| Typical time | <1 s | 2–10 s | 10–60 s | minutes |
| Extra install | — | `pip install '.[depth]'` | `.[depth]` + ffmpeg | COLMAP + Brush |

Implementation: [`server/app/engines/depth_image.py`](../server/app/engines/depth_image.py),
[`server/app/engines/depth_video.py`](../server/app/engines/depth_video.py),
catalog in [`depth_models.py`](../server/app/engines/depth_models.py), geometry in
[`server/app/plywriter.py`](../server/app/plywriter.py).

## What you actually get

A monocular depth model predicts a distance for each pixel. The viewer projects
those pixels into a scene so nearer objects move farther across the screen as
you lean. The original photo only records visible surfaces. Moving away from
the original viewpoint can reveal holes at silhouettes.

With [background fill](BACKGROUND_FILL.md), the Hub can inpaint those gaps and
optionally outpaint a border. The depth map determines where to fill. LaMa
predicts the colours. The server places them behind the foreground in the
original camera coordinates. The two eyes share this layer. It cannot recover
a hidden surface's true appearance or dimensions.

The depth engines also export a textured GLB when the depth map can form a mesh. The viewer
opens it with **Open AR mesh** and offers **Download GLB**. On iPhone and iPad the viewer opens
the mesh first, with Quick Look available on supported devices. The video engine uses depth
from sampled frames to make one static view of the clip's sharpest frame.

## Choosing a model

Both engines expose their checkpoints in `GET /api/v1/engines` under a new `models` array, and
accept a `model` field on `POST /api/v1/jobs`.

### `depth-image`

| `model` | Weights | Licence | Download | Notes |
| --- | --- | --- | --- | --- |
| `depth-anything-v2-small` **(default)** | ViT-S, 24M | Apache-2.0 | ~100 MB | General-purpose relative depth on CPU. |
| `distill-any-depth-small` | [Distill Any Depth Small](https://huggingface.co/xingyang1/Distill-Any-Depth-Small-hf) | MIT | ~100 MB | An alternative relative-depth estimate for the same photo. Runs on CPU. |
| `zoedepth-nyu-kitti` | [ZoeDepth NYU + KITTI](https://huggingface.co/Intel/zoedepth-nyu-kitti) | MIT | ~1.38 GB | Indoor and outdoor metric depth. Runs on CPU. The processor removes its input padding before reconstruction. |
| `depth-anything-v2-metric-indoor-small` | [Hypersim Small](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Hypersim-Small) | Apache-2.0 | ~100 MB | Metric depth for rooms and indoor scenes, up to 20 m. |
| `depth-anything-v2-metric-outdoor-small` | [Virtual KITTI Small](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-VKITTI-Small) | Apache-2.0 | ~100 MB | Metric depth tuned for streets and outdoor scenes, up to 80 m. |
| `depth-anything-v2-base` | ViT-B, 97M | CC-BY-NC-4.0 | ~390 MB | Cleaner object boundaries. |
| `depth-anything-v2-large` | ViT-L, 335M | CC-BY-NC-4.0 | ~1.3 GB | Best relative detail; wants a GPU. |
| `midas-dpt-hybrid` | Intel DPT-Hybrid | Apache-2.0 | ~490 MB | Older, softer; a useful second opinion. |
| `midas-dpt-large` | Intel DPT-Large | Apache-2.0 | ~1.4 GB | Same family, more capacity. |
| `depth-pro` | [Apple Depth Pro](https://huggingface.co/apple/DepthPro-hf) | **Terms require verification** | ~1.9 GB | Metric depth and a predicted focal length. The Hub metadata and model card give different license labels. |
| `depth-pro-2-small` | Apple Depth Pro 2 Small | Apple ML Research (research only) | ~192 MB | Metric depth and a separate focal-length estimator. |

Choose **Create → Make a depth photo → Advanced settings** and select `depth-image`, or
select one photo in **From Memory** and choose a **Depth model**. The Hub runs the model
and serves the same scene to phones, desktop browsers and headsets. The first use may
download weights to the Hub. See the checkpoint requirements below for optional runtimes.

The viewer starts at the original projection recorded in `depth_camera`. Keep movements small.
A single photo only contains the visible surfaces. Moving far to one side can expose gaps.
Metric estimates are scaled for display and room placement, so the scene cannot be used to measure distances.

### `depth-video`

| `model` | How it runs | Licence | Notes |
| --- | --- | --- | --- |
| `depth-anything-v2-small` **(default)** | per-frame + temporal alignment | Apache-2.0 | Requires the `[depth]` extra and FFmpeg. |
| `distill-any-depth-small` | per-frame + temporal alignment | MIT | Used in the offline Hub profile for both photos and clips. |
| `depth-anything-v2-base` / `-large`, `midas-dpt-hybrid` / `-large` | per-frame + temporal alignment | as above | Same trade-offs as the image engine. |
| `video-depth-anything-small` | external CLI | Apache-2.0 | Purpose-built temporal network. Needs the `video-depth-anything` binary. |
| `video-depth-anything-large` | external CLI | CC-BY-NC-4.0 | GPU only. |
| `depth-pro-2-small` | Apple temporal depth | Apple ML Research (research only) | Shares one focal length across the clip. |

**Restricted weights are disabled by default.** Depth Anything V2 Base/Large and Video Depth
Anything Large use CC BY-NC 4.0. Apple Depth Pro presents conflicting license labels on its
model card. The `DEPTH_ALLOW_NONCOMMERCIAL` setting controls access to those checkpoints.
Operators can enable it for uses permitted by the applicable weight terms. A disabled entry
reports its reason in `unavailable_reason`.

The model picker shows the license warning and links to the terms even after an operator
enables a restricted checkpoint. The metric Small models estimate metres before export. The
viewer scales the exported scene for placement, so the GLB is suited to viewing a memory.

Apple's [Depth Pro 2 weights license](https://github.com/apple-aiml-research/ml-depth-pro-2/blob/main/LICENSE_MODEL)
limits the weights to non-commercial scientific research and academic development. On a
separate server for qualifying research, use Python 3.11 or later, run
`pip install -e './server[depth-pro-2]'`, and start with `DEPTH_PRO_2_ENABLE_RESEARCH=1`.
Select `model=depth-pro-2-small` with either depth engine. The runtime caches the depth and focal
checkpoints from Hugging Face. The standard Docker build uses Depth Anything V2 Small.

### Additional photo models to evaluate

| Checkpoint | License | Photo reconstruction |
| --- | --- | --- |
| [Depth Anything 3 Small and Base](https://github.com/ByteDance-Seed/Depth-Anything-3#-model-cards) | Apache-2.0 | Single-image depth or estimated camera poses across a photo set. |
| [Depth Anything 3 Metric Large](https://huggingface.co/depth-anything/DA3METRIC-LARGE) | Apache-2.0 | Single-image metric depth. The upstream API needs the camera's focal length to recover metres. |
| [Depth Anything 3 Large 1.1 and Nested 1.1](https://github.com/ByteDance-Seed/Depth-Anything-3#-model-cards) | **CC BY-NC 4.0** | Non-commercial use. Larger models offer depth and camera poses, with Gaussian reconstruction on the Nested model. |
| [MoGe-2 and MoGe-3](https://github.com/microsoft/MoGe#license) | **CC BY-NC-SA 4.0 weights** | Non-commercial use. Share-alike applies when sharing adapted weights. These models estimate single-image metric geometry, depth and camera field of view. |

## Using it

### REST

```bash
# List what is installed, licensed and cached
curl -s localhost:8000/api/v1/engines | jq '.engines[] | select(.name=="depth-image")'

# Run a specific checkpoint
curl -F files=@photo.jpg \
     -F engine=depth-image \
     -F model=midas-dpt-hybrid \
     localhost:8000/api/v1/jobs
```

`model` is optional. Omit it and the engine uses `DEPTH_MODEL` (or `DEPTH_VIDEO_MODEL`), falling
back to the first usable checkpoint if that one is gated off.

An unknown or unusable `model` fails on the job's **first tick** — the same place and the same
way an unavailable engine does, before any media is downloaded or decoded — and the error names
the valid ids. The engine never silently substitutes a different checkpoint: asking for Large
and quietly getting Small is a bug nobody can diagnose from the output.

For optional inpainting, send `background_fill=inpaint`. For outpainting as well,
send `background_fill=extend`. Check `supports_background_fill` first and inspect
the asset's status afterwards. [Complete example](BACKGROUND_FILL.md#verify-a-job)

### The `engine:model` shorthand

```
engine=depth-image:depth-anything-v2-large
```

Equivalent to sending `engine` and `model` separately. It exists for callers that only have one
field to spend: the MCP tools (`image_to_3d(engine=…)`) and the web client's single Engine
dropdown. When both are supplied the explicit `model` field wins. Engine names never contain a
colon, so the split is unambiguous.

### MCP

```python
image_to_3d(source=<memory ref>, engine="depth-image:depth-anything-v2-small")
media_to_3d(sources=[<video ref>], engine="depth-video")
list_engines()   # includes models[] and default_model
```

## Configuration

| Variable | Default | Effect |
| --- | --- | --- |
| `DEPTH_MODEL` | `depth-anything-v2-small` | Default checkpoint for `depth-image`. |
| `DEPTH_VIDEO_MODEL` | `depth-anything-v2-small` | Default checkpoint for `depth-video`. |
| `DEPTH_ALLOW_NONCOMMERCIAL` | `0` | Unlock CC-BY-NC / Apple-research weights. |
| `DEPTH_FOV_DEG` | `60` | Assumed horizontal FOV when the model cannot predict the real focal length. |
| `DEPTH_RANGE` | `8` | Far/near ratio the relative models are mapped onto. Higher = more parallax and more stretching at occlusion edges. |
| `DEPTH_MAX_POINTS` | `400000` | Gaussian budget; larger inputs are downsampled, not cropped. |
| `DEPTH_EDGE_DROP_PERCENT` | `2` | Share of the steepest-gradient pixels discarded (see below). |
| `DEPTH_VIDEO_FPS` | `2` | Frame sampling rate for `depth-video`. |
| `DEPTH_VIDEO_MAX_FRAMES` | `32` | Frames per clip, sampled evenly across its whole length. |
| `DEPTH_AUTO_ROUTE` | `0` | Let the depth engines join *automatic* routing (see below). |
| `VIDEO_DEPTH_CMD` | `video-depth-anything` | Binary for the external video-depth adapter. |
| `MODEL_WEIGHTS_DIR` | `/models` | Searched for cached HF snapshots before the ambient cache; used as `cache_dir` when it exists. |

## Routing

`DEPTH_AUTO_ROUTE` defaults to **off** for a source install and **on** in the Docker image.
For a source install with the flag off, the router's behaviour for jobs that do not name an
engine is byte-for-byte what it was before this feature existed. The depth engines are strictly
better than the flat Preview fallback and it was tempting to slot them in ahead
unconditionally — but their availability flips the moment a torch wheel lands in the image, and
"which engine processed my uploads" should not change because a dependency got installed.

Three ways to reach them:

1. `engine=depth-image` (or `depth-video`) per job — always works.
2. `DEFAULT_ENGINE=depth-image` — makes it the default for single images.
3. `DEPTH_AUTO_ROUTE=1` — `depth-image` becomes the single-image fallback ahead of `preview`,
   and `depth-video` becomes the video fallback when photogrammetry tooling is absent.

## Offline and air-gapped operation

Weights are fetched from HuggingFace on first use. To run with no network:

```bash
# on a connected machine
HF_HUB_CACHE=/models huggingface-cli download depth-anything/Depth-Anything-V2-Small-hf
# on the appliance
MODEL_WEIGHTS_DIR=/models HF_HUB_OFFLINE=1 uvicorn app.main:app
```

[Stage LaMa separately](BACKGROUND_FILL.md#locate-the-offline-file) if you need
background fill offline. A cached depth checkpoint alone supports **Keep original**.

With downloads disabled, a checkpoint whose snapshot is not on disk reports
`available: false` and names the directory it looked in. `weights_cached` on each model entry
tells a UI whether picking it will trigger a download, and `approx_download_mb` how big it is.

## How the geometry works

The original surface is projected in [plywriter.py](../server/app/plywriter.py).
[background.py](../server/app/engines/background.py) builds the optional rear
layer. [depth_mesh.py](../server/app/depth_mesh.py) triangulates the two surfaces
separately so the mesh avoids stretching across the gap.

1. **Normalise.** Relative models (Depth Anything, MiDaS) emit *inverse* depth in arbitrary
   units. It is normalised against the 2nd/98th percentiles — a single blown-out sky pixel
   would otherwise compress the whole real scene into a sliver of the range — then **inverted**
   onto `[1, DEPTH_RANGE]`. Mapping it linearly instead is the tempting one-liner and it spends
   the depth budget on the background, turning faces into bas-relief. Metric models (Depth Pro)
   skip the inversion and are only rescaled and clipped, so the horizon at 10 km does not
   collapse everything else into a dot.
2. **Reject occlusion edges.** A monocular model has no idea what is behind the subject, so at
   every silhouette it interpolates. Back-projecting those pixels produces a curtain of
   Gaussians stretched between foreground and background — the single most recognisable
   artefact of naive depth splatting. The steepest `DEPTH_EDGE_DROP_PERCENT` of the log-depth
   gradient is discarded, leaving a clean silhouette with a hole behind it.
3. **Back-project.** Pinhole camera at the origin looking down -Z, +Y up, using the predicted
   focal length when there is one and `DEPTH_FOV_DEG` otherwise.
4. **Frame to match Preview.** The cloud is normalised so its median-depth plane lands exactly
   where the Preview engine puts its postcard. Switching a job from `preview` to `depth-image`
   reframes nothing in the viewer; the only difference is that the image now has depth.
5. **Size the Gaussians.** One splat covers one pixel's footprint, which grows linearly with
   depth. A constant radius leaves holes in the background and mush in the foreground.

### Video, specifically

Frames are sampled evenly across the whole clip (`DEPTH_VIDEO_FPS`, capped at
`DEPTH_VIDEO_MAX_FRAMES`), each is predicted, and then each frame's disparity is fitted onto the
previous one with a robust least-squares scale and shift.

Be precise about what that buys. Each frame's units are arbitrary, so normalising frames
independently makes the whole scene **breathe** — the dominant, immediately visible artefact.
The alignment removes that completely. It does **not** give true 4D consistency across a moving
camera; that is what the Video Depth Anything checkpoints are for.

The output is a **single** splat, not a sequence: the asset store models one master artifact per
asset and there is no Gaussian-sequence player in the viewer yet. The frame chosen is the
sharpest in the clip by variance-of-Laplacian, because hand-held video is mostly motion blur and
taking the middle frame gets a smeared one about half the time. When the inter-frame difference
shows the camera was static, the aligned depth of the whole window is median-fused into that
frame, which measurably denoises the prediction; when it was moving, fusing without optical flow
would smear rather than denoise, so it is skipped.

## Limitations

- **Limited viewpoint.** Generated regions can show seams or repeat textures. Large movements can still expose gaps.
- **Video output is one frame.** No 4D/temporal splat asset — `EngineResult.temporal` stays
  `false` rather than claiming otherwise.
- **Chained temporal alignment drifts** over long clips, which is one reason
  `DEPTH_VIDEO_MAX_FRAMES` is 32.
- **The Video Depth Anything path is an adapter against an assumed CLI contract**
  (`--input --output --encoder`, a directory of `.npy` depth frames), in the same spirit as the
  TripoSplat adapter. It is covered by tests using a stand-in binary, not against a real build.
- **Mesh availability.** The companion GLB needs a usable depth surface. Check the asset’s `formats` before offering room placement.

## Testing

```bash
cd server && pytest -q
```

No GPU, no weights, no network. The neural network is the only mocked component: normalisation,
edge rejection, back-projection, temporal alignment, anchor-frame selection and PLY writing are
all the production code path.

- [`tests/test_background.py`](../server/tests/test_background.py) covers depth masks, source preservation, projection, geometry budgets, GLB layers and fallback.
- `tests/test_depth_geometry.py` — the maths, including that the output is *not* a flat plane
  and that it frames identically to Preview.
- `tests/test_depth_models.py` — the three availability gates (deps / licence / weights).
- `tests/test_depth_engines.py` — engine gating, model selection, routing, end-to-end runs for
  both engines, and the external-CLI adapter driven by a stub binary.
- `tests/test_depth_api.py` — the `/engines` payload keeps every pre-existing field.
