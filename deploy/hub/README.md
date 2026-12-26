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

The local tags have `pull_policy: never`. They survive compatible marketplace updates while the override remains enabled and the images and cache remain on disk. **You must rebuild to pick up application fixes, including security updates.** Before an upgrade compare the rendered services, authentication, storage and ports. If the catalog changes its contract, adapt the profile and build new versioned tags before upgrading. For rollback restore the previous user configuration or remove just these entries, then reapply the installed release in Hub. Preserve the data and model directories. This profile does not authorize a quarantined release.

## Optional public postcards

The profile creates no public route. For sharing outside a private network, serve the trusted static Photo viewer on a separate HTTPS origin. Set `POSTCARD_VIEWER_ORIGIN` to that origin and `POSTCARD_API_ORIGIN` to a dedicated guest HTTPS origin. Use bare origins without paths. Keep `PUBLIC_BASE_URL` private. Do not expose the private viewer proxy, processing API or MCP to guests.

The [nginx example](postcards.conf) is a standalone server block for an isolated guest proxy with Docker DNS and private access to the Photo backend. Forward only the guest hostname to its port 8080 behind TLS. It allows reads and preflights for just `/api/v1/shared/a_<16 hex digits>` and its `/file` endpoint. Keep caching disabled, including at the edge. Never log guest keys or the full share link.

Test from a clean guest browser. A valid postcard should open with no owner controls. Check that a missing key fails, writes and owner endpoints are blocked, and revocation returns 404 for both metadata and file. Anyone with the link can retain a copy before expiry. The owner can revoke future access.
