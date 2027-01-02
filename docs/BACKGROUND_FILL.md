# Fill a spatial photo

Choose one photo or a still scene from a clip. In **Scene background**, select a mode before creating the scene. The same controls appear for an upload, a Scan clipboard image and a saved Memory selected from Photo or Atlas.

| Mode | Result |
| --- | --- |
| Keep original | Default. Runs depth alone and skips LaMa entirely. |
| Fill behind objects | Estimates hidden background near depth steps so a small sideways lean exposes fewer gaps. |
| Fill and extend edges | Also imagines a border of about one eighth of the source width and height on each side. |

Review the scene before sharing. Generated content can be wrong, particularly around faces, text, foliage, depth errors and straight lines. A wide landscape can still have a visible frame on a portrait screen. Room placement preserves the photo boundary and headset passthrough. The generated layer cannot establish measurements or events. Create another scene with **Keep original** for a source-only export. Existing scenes and source files stay unchanged.

## Which gaps can it fill?

- When a sideways lean reveals a hole behind a nearby object, try **Fill behind objects**.
- When a lean exposes the outer edge of the photo, try **Fill and extend edges**.
  The border follows the photo aspect ratio. It can leave space above or below a
  landscape image on a tall phone.
- Black clothing, shadows and dark objects stay part of the photo. Depth changes
  determine the mask. The face camera only moves the viewpoint.

The Hub creates the layer once. To compare with the original, make a second scene
from the same source with **Keep original**. Use the same model, centre the view,
then lean gently to both sides. Look for repeated texture or a seam at the edges.

## On a Hub

The depth extra installs ONNX Runtime. The first explicit fill can download the [Carve ONNX export of Big LaMa](https://huggingface.co/Carve/LaMa-ONNX/tree/c3c0c9e468934d62e79c329e35d82dd09ff8c444) (Apache 2.0, 208 MB, [original model](https://github.com/advimman/lama)). Inference runs on the Hub CPU. No photo, mask or camera stream goes to the model host.

For an offline install, put the following file directly under the server's persistent `MODEL_WEIGHTS_DIR` before creating scenes. The normal Hugging Face snapshot for the same revision in that directory also works.

- File [lama_fp32.onnx](https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx)
- SHA-256 `1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6`

The server verifies the checksum before loading weights. It honors `PTM_NO_DOWNLOAD`, `HF_HUB_OFFLINE` and `TRANSFORMERS_OFFLINE`. If the runtime or offline file is missing the picker stays hidden. If a requested fill fails, the original depth job can still finish. Check the scene's status for that fallback.

### Locate the offline file

| Installation | Path inside the processing container |
| --- | --- |
| [Local Compose](../docker-compose.yml) and standard RC17 image with default settings | `/models/lama_fp32.onnx` |
| [Private depth overlay](../deploy/hub/docker-compose.yml) | `/models/hub/lama_fp32.onnx` |

Use the effective `MODEL_WEIGHTS_DIR` when it differs. The service user must be
able to read the file. The depth checkpoint, LaMa model and Magic Window face
tracker are separate downloads. The private updater's `--follow-model` option
only tracks the depth checkpoint.

## Verify a job

Use the local development server with a public test photo and `jq`. For a
protected Hub, supply the owner's bearer via your authenticated client. First
check that the server offers the option.

```bash
api=http://localhost:8000/api/v1
curl -fsS "$api/engines" | jq '.engines[] | select(.name == "depth-image") |
  {available, default_model, supports_background_fill}'
```

When both flags are true, run the submission once. The first use may need more
time while the Hub downloads the model.

```bash
job=$(curl -fsS -F files=@photo.jpg -F engine=depth-image \
  -F private_draft=true -F background_fill=extend "$api/jobs" | jq -er .job_id)
curl -fsS "$api/jobs/$job" | jq '{status, error, asset_id}'
```

Repeat only the last GET until the job is `done`, `error` or `cancelled`. On
`done`, inspect the asset. The [API reference](API.md) describes each field.

```bash
asset=$(curl -fsS "$api/jobs/$job" | jq -er 'select(.status == "done") | .asset_id')
curl -fsS "$api/assets/$asset" | jq '{background_fill, depth_camera, formats}'
```

| Result | What to check |
| --- | --- |
| No picker | Select one photo or one clip with a depth engine. Check the viewer and server versions, engine availability, ONNX Runtime and the offline path. |
| `generated` | Confirm **AI background** is visible. For `extend`, expect a positive `border_pixels` count. |
| `no_gaps` | The depth mask found no regions to fill. No new layer is necessary. |
| `unavailable` | Check file access, checksum, runtime and download policy. The original depth scene remains usable. Make a new job after correcting the problem. |

## Integration

Only send `background_fill` to a depth engine that advertises `supports_background_fill` in `GET /api/v1/engines`. The multipart job field accepts `off`, `inpaint` or `extend`. A video produces one still scene from its selected frame. There is no per-frame generation. In the asset response, `background_fill` is null for original scenes. Otherwise it records the requested mode, model, status (`generated`, `no_gaps` or `unavailable`) and pixel counts at layer resolution.

The Hub identifies near-side depth steps using local inverse-depth differences. In highly textured scenes it narrows the mask to retain context. Brightness does not select pixels. It generates a single background at 512 × 512 model resolution, composites only the mask and places the result behind the far-side depth. The layer takes at most a quarter of the configured splat budget. PLY and SPZ share these splats. GLB has separate foreground and background triangles in one texture atlas. All use the original optical centre. The viewer reuses this geometry for both eyes and every head position.

The owner archive includes `background-mask.png` next to a generated scene. White identifies synthesized samples. The mask stays outside the shareable format list. Scene details, the share dialog and Memory identify generated content. Exported files include the generated layer. Outside Photo, keep that disclosure with the file.
