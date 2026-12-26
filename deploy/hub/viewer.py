"""Offline checks and same-origin packaging for the Hub viewer."""
from __future__ import annotations

import json
import secrets

TRACKER = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"


def assemble(docker, source, installed):
    """Use a published alternate build with the local tracker, never an API string patch."""
    name = "ci-photo-hub:stage-" + secrets.token_hex(8)
    tags = []
    try:
        for image, tag in [(source, name), (installed, name + "-prior")]:
            docker("tag", image, tag)
            tags.append(tag)
        return docker("build", "--pull=false", "--network=none", "--quiet", "-", input=f"""
FROM {name}-prior AS prior
FROM {name}
RUN mv /usr/share/nginx/html /opt/standard && mv /opt/ci-photo-private/site /usr/share/nginx/html
COPY --from=prior /usr/share/nginx/html/static/mediapipe/face_landmarker.task /usr/share/nginx/html/static/mediapipe/face_landmarker.task
RUN chmod -R a+rX /usr/share/nginx/html
""")
    finally:
        for tag in tags:
            docker("image", "rm", tag)


def probe(docker, image, private, legacy=False):
    script = """
cd /usr/share/nginx/html
test -s index.html
test -s static/js/main.*.js
test -s static/mediapipe/*/vision_wasm_internal.wasm
if test -f hub-viewer.json; then cat hub-viewer.json; fi
"""
    if private:
        script += f"echo '{TRACKER}  static/mediapipe/face_landmarker.task' | sha256sum -c - >/dev/null"
    marker = docker("run", "--rm", "--pull", "never", "--network", "none",
                    "--read-only", "--cap-drop", "ALL", "--user", "nginx",
                    "--security-opt", "no-new-privileges", "--entrypoint", "sh", image, "-ec", script)
    if not marker and legacy:
        return
    profile = json.loads(marker)
    expected = "same-origin" if private else "prompt"
    if (profile.get("schema") != 1 or profile.get("mode") != expected
            or (private and profile.get("localTracker") is not True)):
        raise ValueError("Viewer sign-in mode or offline tracker changed")
