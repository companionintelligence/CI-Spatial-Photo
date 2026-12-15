# Change and release evidence

Record the tested commit, runtime route, and link to the relevant check in the
PR. Use shareable or synthetic inputs for viewer, processing, and XR evidence.

| Change | Evidence |
| --- | --- |
| Viewer, Worker, server, or MCP | Link [CI](../.github/workflows/ci.yml). Record server and MCP tests, client tests and build, and Worker tests as applicable. If a processing engine or model was skipped, name it and explain why. |
| Panorama or headset behavior | Record the viewer route, media type, exact build, and a representative preview. Identify emulated XR and any authorized physical-device verification. |
| Container, hosted viewer, or native package | Link the [container](../.github/workflows/publish-images.yml), [Cloudflare](../.github/workflows/deploy-cloudflare.yml), or [native](../.github/workflows/native-release.yml) run. Record artifact identity, digest, target, approval and rollback. |
