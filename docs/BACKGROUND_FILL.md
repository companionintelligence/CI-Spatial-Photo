# Fill a spatial photo

Choose one photo or a still scene from a clip. In **Scene background**, select a mode before creating the scene. The same controls appear for an upload, a Scan clipboard image and a saved Memory selected from Photo or Atlas.

| Mode | Result |
| --- | --- |
| Keep original | Default. Runs depth alone and skips LaMa entirely. |
| Fill behind objects | Estimates hidden background near depth steps so a small sideways lean exposes fewer gaps. |
| Fill and extend edges | Also imagines a border of about one eighth of the source width and height on each side. |

Review the scene before sharing. Generated content can be wrong, particularly around faces, text, foliage, depth errors and straight lines. A wide landscape can still have a visible frame on a portrait screen. Room placement preserves the photo boundary and headset passthrough. The generated layer cannot establish measurements or events. Create another scene with **Keep original** for a source-only export. Existing scenes and source files stay unchanged.

## On a Hub

The depth extra installs ONNX Runtime. The first explicit fill can download the [Carve ONNX export of Big LaMa](https://huggingface.co/Carve/LaMa-ONNX/tree/c3c0c9e468934d62e79c329e35d82dd09ff8c444) (Apache 2.0, 208 MB, [original model](https://github.com/advimman/lama)). Inference runs on the Hub CPU. No photo, mask or camera stream goes to the model host.

For an offline install, put the following file directly under the server's persistent `MODEL_WEIGHTS_DIR` before creating scenes. The normal Hugging Face snapshot for the same revision in that directory also works.

- File [lama_fp32.onnx](https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx)
- SHA-256 `1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6`

The server verifies the checksum before loading weights. It honors `PTM_NO_DOWNLOAD`, `HF_HUB_OFFLINE` and `TRANSFORMERS_OFFLINE`. If the runtime or offline file is missing the picker stays hidden. If a requested fill fails, the original depth job can still finish. Check the scene's status for that fallback.

## Integration

Only send `background_fill` to a depth engine that advertises `supports_background_fill` in `GET /api/v1/engines`. The multipart job field accepts `off`, `inpaint` or `extend`. A video produces one still scene from its selected frame. There is no per-frame generation. In the asset response, `background_fill` is null for original scenes. Otherwise it records the requested mode, model, status (`generated`, `no_gaps` or `unavailable`) and pixel counts at layer resolution.

The Hub identifies near-side depth steps using local inverse-depth differences. In highly textured scenes it narrows the mask to retain context. Brightness does not select pixels. It generates a single background at 512 × 512 model resolution, composites only the mask and places the result behind the far-side depth. The layer takes at most a quarter of the configured splat budget. PLY and SPZ share these splats. GLB has separate foreground and background triangles in one texture atlas. All use the original optical centre. The viewer reuses this geometry for both eyes and every head position.

The owner archive includes `background-mask.png` next to a generated scene. White identifies synthesized samples. The mask stays outside the shareable format list. Scene details, the share dialog and Memory identify generated content. Exported files include the generated layer. Outside Photo, keep that disclosure with the file.
