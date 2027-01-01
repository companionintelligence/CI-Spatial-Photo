# Keep offline depth through Hub updates

This optional [Compose overlay](docker-compose.yml) belongs in the Hub's per-app user configuration. It pins the viewer and CPU server locally. The marketplace still supplies both service definitions, authentication, port bindings, access rules, networks, and persistent storage. Leave the marketplace files untouched.

## Check which images are running

For [RC18 testing](../../docs/release-checks/RC18.md), verify the server **and**
viewer digests after the managed upgrade. This overlay pins local tags and the
automatic updater skips prereleases. A changed catalog version alone cannot tell
you which images the active services use. Back up the library and existing user
configuration before switching profiles. Keep the previous image digests and
model cache available for rollback.

## Prepare the host

1. Check that the installed app has services `ci-photo-time-machine` and `ci-photo-time-machine-server`, persists `/data` and `/models`, and restricts owner access. Back up your data and existing settings. Keep the publishing and authentication policy of the installed app.
2. Follow the [offline face tracker instructions](../../docs/UI-GUIDE.md) to place the pinned `face_landmarker.task` in `web-server/client`. The build verifies its checksum. From this repository's root, build both tags on the Hub host. Keep the viewer's default sign-in prompt for bearer authentication. For a same-origin viewer behind an existing access gate, add `--build-arg REACT_APP_API_BASE=` to the viewer build.

   ```sh
   docker build -t ci-photo-hub:server-depth-v1 server
   docker build --build-arg REACT_APP_BUNDLE_FACE_LANDMARKER=1 \
     -t ci-photo-hub:viewer-depth-v1 web-server/client
   ```

3. Set `APP_DATA_DIR` to the existing app data directory on the host. Confirm that its `models` directory backs `/models`. With the Hugging Face CLI, populate the cache once, preserving the snapshot, refs and blob links.

   ```sh
   hf download xingyang1/Distill-Any-Depth-Small-hf \
     config.json preprocessor_config.json model.safetensors \
     --cache-dir "${APP_DATA_DIR:?Set APP_DATA_DIR}/models/hub"
   ```

4. For optional offline **Scene background**, stage the [verified LaMa file](../../docs/BACKGROUND_FILL.md#on-a-hub)
   at `${APP_DATA_DIR}/models/hub/lama_fp32.onnx`. This overlay sets
   `MODEL_WEIGHTS_DIR=/models/hub`. Confirm the processing account can read it.
   The face tracker belongs to the viewer. Neither the depth download nor the
   update timer installs LaMa.
5. Merge the overlay into the app's custom Compose in Hub settings and enable user configuration. For a standard install the file is `user-config/ci-marketplace/ci-photo-time-machine/docker-compose.yml` under the Hub home. Preserve existing custom settings. Check the merged configuration before applying it. Run this file only in combination with the installed app.
6. After recreation check both containers, `/healthz`, and `/api/v1/engines`. Reopen an existing scene. Try a private photo and a short clip. Verify `depth-image` and `depth-video` with `distill-any-depth-small` and inspect the resulting PLY, GLB and SPZ. A clip yields one spatial still.
7. If you installed LaMa, [check a new fill job](../../docs/BACKGROUND_FILL.md#verify-a-job).
   Look for `generated` in the asset and **AI background** in the viewer. A
   successful depth job alone can also mean the optional fill fell back.

## Update and rollback

The overlay uses local images with `pull_policy: never`. Leave the overlay enabled, keep both images and preserve the model cache. Before a marketplace upgrade compare the rendered services, authentication, storage and ports. To remove the profile, restore the previous user configuration and reapply the installed release in Hub. Preserve the data and model directories.

### Opt in to automatic updates

Run the following commands from the repository root as the Hub owner. This requires Docker Compose v2, Python 3.10 or newer, PyYAML and a systemd user manager. Use an account with an existing boot-time user manager for unattended startup. Check with `loginctl show-user "$USER" -p Linger`.

The timer checks at boot and daily with a randomized delay. It follows the version already installed by Hub, leaving the catalog, routes and marketplace settings alone. Both official GHCR images must match the same published stable release, at least 2.3.0, with independent SHA-256 digests. Older releases, prereleases and quarantined releases keep the local images. Remove `--fetch-installed` to require both digests to be available locally.

Choose the same viewer profile that you installed. The default uses the Portal sign-in prompt. **For a same-origin viewer behind an existing private access gate**, add `--private-viewer` to the preflight, service command and manual runs. This uses the matching private build in the release and copies the existing verified face tracker with networking disabled. The updater checks the compiled sign-in mode, JavaScript, WebAssembly and pinned tracker digest. An older image can remain active without a profile marker. A new release missing the expected variant fails preflight.

```sh
python3 -m unittest discover -s deploy/hub
python3 deploy/hub/update_depth.py
install -d -m 700 ~/.local/share/ci-photo-depth ~/.config/systemd/user
install -m 600 deploy/hub/{probe.py,viewer.py,model_cache.py,update_depth.py} ~/.local/share/ci-photo-depth/
install -m 600 deploy/hub/ci-photo-depth.{service,timer} ~/.config/systemd/user/
```

For example, to enable same-origin mode and public depth model updates together, use `systemctl --user edit ci-photo-depth.service` and add this override before starting the timer. For another isolated project sharing the same tags and model cache, append `--private-compose /absolute/path/to/compose.yml` to every invocation. That project needs `photo-engine`, `photo` and a sibling `library` directory.

```ini
[Service]
ExecStart=
ExecStart=/usr/bin/python3 %h/.local/share/ci-photo-depth/update_depth.py --apply --fetch-installed --private-viewer --follow-model
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now ci-photo-depth.timer
systemctl --user start ci-photo-depth.service
journalctl --user -u ci-photo-depth.service -n 12
```

### What changes

- With `--follow-model`, the host checks the public `xingyang1/Distill-Any-Depth-Small-hf` repository over HTTPS. It downloads only the two JSON configurations and safetensors from the exact revision. It checks file sizes, Git blob IDs, the weight SHA-256 and architecture. This trusts the published repository metadata. Leave the flag off to keep a manually reviewed snapshot. When the repository is unreachable the installed offline revision stays in use. Reconstruction remains offline.
- The probe generates a frame and clip in a network-disabled, read-only container with no customer data or Memory credentials. A new snapshot is mounted separately. Both engines must produce private PLY, GLB and SPZ before the live model reference or tags can change.
- Promotion checks both service images, local ports, storage, upstream and jobs. It recreates only affected services and verifies their health. Keep a quiet window because a new submission can race with the restart. Hub can briefly report a stopped app during recreation. Check both containers, the viewer and `/healthz` and allow one status reconciliation cycle.
- On failure the updater restores the previous tags, model reference and affected services. If interrupted, the next applied run reads `pending.json` in `~/.local/state/ci-photo-depth` and finishes recovery. Check the journal before retrying. Preserve the previous snapshots and the two `ci-photo-hub` tags ending in `-depth-previous`.

For a manual rollback, stop the timer and run `python3 ~/.local/share/ci-photo-depth/update_depth.py --apply --rollback` with the same viewer and private project options. The release record holds back the reverted version and model revision. Verify the viewer, existing scenes and fresh image and video depth before restarting the timer. Review any custom changes to the tags or model reference before rollback.

## Optional public postcards

The profile creates no public route. For sharing outside a private network, serve the trusted static Photo viewer on a separate HTTPS origin. Set `POSTCARD_VIEWER_ORIGIN` to that origin and `POSTCARD_API_ORIGIN` to a dedicated guest HTTPS origin. Use bare origins without paths. Keep `PUBLIC_BASE_URL` private. Do not expose the private viewer proxy, processing API or MCP to guests.

The [nginx example](postcards.conf) is a standalone server block for an isolated guest proxy with Docker DNS and private access to the Photo backend. Forward only the guest hostname to its port 8080 behind TLS. It allows reads and preflights for just `/api/v1/shared/a_<16 hex digits>` and its `/file` endpoint. Keep caching disabled, including at the edge. Never log guest keys or the full share link.

### Verify guest access and revocation

Use a public test photo in an isolated library. Two private HTTPS origins work
for this check. Both must be reachable from the guest device and have trusted
certificates. Keep the link and its key out of screenshots, logs and reports.

1. As the owner, open **Share**, choose one day and select **Create share link**.
   Open the link in a fresh browser profile with no owner session. Check the
   scene and the AI label if the background was generated. Confirm that owner
   controls, source filenames and links back to Memory are absent.
2. In the guest browser's network panel, check that the viewer reads only
   [shared scene endpoints](../../docs/API.md) from the guest API. The key
   travels in `X-Postcard-Key`. Metadata should have `Cache-Control: no-store`.
   Requests without a key must fail. Check that the proxy blocks writes, the
   owner library, jobs and MCP.
3. Verify the available exports, including a partial read such as
   `Range: bytes=0-127`. Expect HTTP 200 for a full download and 206 for the
   requested bytes. A private background mask must stay inaccessible.
4. Revoke the link as the owner. Open it in a **new** guest profile and check
   that the scene is unavailable. Repeat the metadata, file and range requests
   with the old key. Each should return 404. Confirm that the owner can still
   open the original.

Revocation stops future reads. Anyone who already received the scene can keep
their copy, and a scene already loaded in a tab can remain visible.
