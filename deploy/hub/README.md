# Keep offline depth through Hub updates

This optional [Compose overlay](docker-compose.yml) belongs in the Hub's per-app user configuration. It pins the viewer and CPU server locally. The marketplace still supplies both service definitions, authentication, port bindings, access rules, networks, and persistent storage. Leave the marketplace files untouched.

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

4. Merge the overlay into the app's custom Compose in Hub settings and enable user configuration. For a standard install the file is `user-config/ci-marketplace/ci-photo-time-machine/docker-compose.yml` under the Hub home. Preserve existing custom settings. Check the merged configuration before applying it. Run this file only in combination with the installed app.
5. After recreation check both containers, `/healthz`, and `/api/v1/engines`. Reopen an existing scene. Try a private photo and a short clip. Verify `depth-image` and `depth-video` with `distill-any-depth-small` and inspect the resulting PLY, GLB and SPZ. A clip yields one spatial still.

## Update and rollback

The local tags have `pull_policy: never`. They survive compatible marketplace updates while the override remains enabled and the images and cache remain on disk. **Rebuild the viewer to pick up fixes, including security updates.** Rebuild the server too unless the optional timer below has verified and adopted the new server. Before any upgrade compare the rendered services, authentication, storage and ports. To remove the profile, restore the previous user configuration and reapply the installed release in Hub. Preserve the data and model directories.

### Opt in to daily server updates

Use the Hub owner's account with Docker Compose v2, Python 3, PyYAML and a systemd user manager. The timer follows the release already installed by the Hub. It never installs marketplace apps or changes the Hub's routes, catalog or user configuration. It requires a published stable version from 2.3.0 onward, newer than the last promotion, with a matching version and SHA-256 digest on the official GHCR server image. It skips prereleases and quarantined releases. The timer can fetch that exact digest. Remove `--fetch-installed` from the unit to require a locally available image.

From the repository root, after installing the profile, run the offline preflight and install the units.

```sh
python3 -m unittest discover -s deploy/hub
python3 deploy/hub/update_depth.py
install -d -m 700 ~/.local/share/ci-photo-depth ~/.config/systemd/user
install -m 600 deploy/hub/{probe.py,update_depth.py} ~/.local/share/ci-photo-depth/
install -m 600 deploy/hub/ci-photo-depth.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now ci-photo-depth.timer
systemctl --user start ci-photo-depth.service
journalctl --user -u ci-photo-depth.service -n 12
```

The probe reconstructs a generated frame and clip offline as an unprivileged user with read-only model storage and no library or Memory credentials. Both must produce private depth, PLY, GLB and SPZ. Promotion checks existing mounts, the active image and queued or running jobs. It recreates only the processing service and verifies health. Schedule for quiet periods because submissions during restart can be interrupted. To include a second isolated project with the same tag and cache, append `--private-compose /absolute/path/to/compose.yml` to the service command and any manual run. The service must be named `photo-engine` with a sibling `library` directory.

On failed activation the updater tries to restore all affected servers. Check the journal after any failure. For a manual return to the last working server, stop the timer and run `python3 ~/.local/share/ci-photo-depth/update_depth.py --apply --rollback`. The release record stays in `~/.local/state/ci-photo-depth` to prevent immediate reinstallation. The previous image is tagged `ci-photo-hub:server-depth-previous`. Keep it during any manual recovery. This process never replaces model weights.

## Optional public postcards

The profile creates no public route. For sharing outside a private network, serve the trusted static Photo viewer on a separate HTTPS origin. Set `POSTCARD_VIEWER_ORIGIN` to that origin and `POSTCARD_API_ORIGIN` to a dedicated guest HTTPS origin. Use bare origins without paths. Keep `PUBLIC_BASE_URL` private. Do not expose the private viewer proxy, processing API or MCP to guests.

The [nginx example](postcards.conf) is a standalone server block for an isolated guest proxy with Docker DNS and private access to the Photo backend. Forward only the guest hostname to its port 8080 behind TLS. It allows reads and preflights for just `/api/v1/shared/a_<16 hex digits>` and its `/file` endpoint. Keep caching disabled, including at the edge. Never log guest keys or the full share link.

Test from a clean guest browser. A valid postcard should open with no owner controls. Check that a missing key fails, writes and owner endpoints are blocked, and revocation returns 404 for both metadata and file. Anyone with the link can retain a copy before expiry. The owner can revoke future access.
