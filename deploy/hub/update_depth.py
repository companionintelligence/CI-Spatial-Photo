"""Follow stable, digest-pinned server releases already installed by Companion Hub.

Run as the Hub owner. An optional pull is limited to the installed digest.
A failed preflight leaves the current containers untouched.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

import yaml

APP = "ci-photo-time-machine"
SERVER = APP + "-server"
PROJECT = APP + "_ci-marketplace"
HUB = Path.home() / ".local/share/companion-hub"
REL = Path("ci-marketplace") / APP
MANAGED = HUB / "apps" / REL
DATA = HUB / "app-data" / REL
OVERLAY = HUB / "user-config" / REL / "docker-compose.yml"
HERE = Path(__file__).resolve().parent
TAG = "ci-photo-hub:server-depth-v1"
PREVIOUS = "ci-photo-hub:server-depth-previous"
REGISTRY = "ghcr.io/companionintelligence/ci-spatial-photo-server:"
FLOOR = (2, 3, 0)


def docker(*args, **kwargs):
    return subprocess.run(["docker", *args], check=True, text=True,
                          stdout=subprocess.PIPE, timeout=300, **kwargs).stdout.strip()


def release(metadata, image, previous):
    if metadata.get("id") != APP:
        raise ValueError("Expected the Photo marketplace application")
    version = metadata.get("version", "")
    if metadata.get("status") != "published" or not isinstance(version, str):
        return None
    if not re.fullmatch(r"[1-9][0-9]*(?:\.(?:0|[1-9][0-9]*)){2}", version):
        return None
    parts = tuple(map(int, version.split(".")))
    if parts < FLOOR or parts <= previous:
        return None
    if not re.fullmatch(re.escape(REGISTRY + version) + r"@sha256:[a-f0-9]{64}", image):
        raise ValueError("Expected an immutable Photo server image matching the installed release")
    return parts


def probe(image, environment):
    allowed = {"DEFAULT_ENGINE", "MODEL_WEIGHTS_DIR", "OMP_NUM_THREADS", "HF_HOME",
               "HF_HUB_OFFLINE", "DEPTH_MODEL", "DEPTH_VIDEO_MODEL", "DEPTH_AUTO_ROUTE",
               "DEPTH_VIDEO_MAX_FRAMES", "DEPTH_VIDEO_FPS", "DEPTH_MAX_POINTS"}
    if str(environment.get("HF_HUB_OFFLINE")) != "1" or not (DATA / "models/hub").is_dir():
        raise ValueError("Expected the installed offline cache")
    flags = [arg for k, v in environment.items() if k in allowed
             for arg in ("-e", f"{k}={v}")]
    print(docker("run", "--rm", "-i", "--pull", "never", "--network", "none",
                 "--user", f"{os.getuid()}:{os.getgid()}", "--read-only", "--cap-drop", "ALL",
                 "--security-opt", "no-new-privileges", "--tmpfs", "/tmp:rw,nosuid,size=1g",
                 "-v", f"{DATA}/models:/models:ro", "-e", "HOME=/tmp", "-e", "ASSET_DIR=/tmp/assets",
                 *flags, "--entrypoint", "python", image, "-", input=(HERE / "probe.py").read_text()))


def ready(root):
    jobs = root / "assets/jobs"
    if not jobs.is_dir():
        raise RuntimeError("Expected the existing Photo data mount")
    if any(json.loads(job.read_text())["status"] in ("running", "queued") for job in jobs.glob("*.json")):
        raise RuntimeError("Deferring depth update while jobs are active")


def targets(work, base, private, current):
    """Resolve host paths exactly as Hub does. Leave the catalog and user config intact."""
    if set(base["services"]) != {APP, SERVER} or list(base["networks"]) != [PROJECT + "_network"]:
        raise ValueError("Review changed marketplace services or network")
    for service in base["services"].values():
        service["env_file"] = [str(DATA / "app.env")]
    network = PROJECT + "_network"
    base["networks"][network] = {"name": network, "external": True}
    path = work / "installed.yml"
    path.write_text(yaml.safe_dump(base))
    plans = [(["compose", "--project-name", PROJECT, "--env-file", str(DATA / "app.env"),
               "-f", str(path), "-f", str(OVERLAY)], SERVER, DATA / "data")]
    if private:
        plans.append((["compose", "-f", str(private.resolve())], "photo-engine", private.parent / "library"))
    for command, name, root in plans:
        rendered = json.loads(docker(*command, "config", "--format", "json"))["services"][name]
        if rendered["image"] != TAG or rendered["pull_policy"] != "never":
            raise ValueError("Local depth override is not enabled")
        if any(p.get("host_ip") not in ("127.0.0.1", "::1") for p in rendered.get("ports", [])):
            raise ValueError("Review changed port bindings")
        volumes = {v["target"]: v["source"] for v in rendered["volumes"]}
        if volumes.get("/data") != str(root) or volumes.get("/models") != str(DATA / "models"):
            raise ValueError("Review changed model or asset storage")
        cid = docker(*command, "ps", "-q", name)
        if not cid or docker("inspect", "-f", "{{.Config.Image}} {{.Image}}", cid) != f"{TAG} {current}":
            raise ValueError("Server stopped or the Hub profile changed")
        ready(root)
    return plans


def replace(plans, candidate, old):
    def activate(command, name, image):
        docker(*command, "up", "-d", "--no-deps", "--no-build", "--pull", "never",
               "--force-recreate", "--wait", "--wait-timeout", "90", name)
        cid = docker(*command, "ps", "-q", name)
        if docker("inspect", "-f", "{{.Image}} {{.State.Health.Status}}", cid) != f"{image} healthy":
            raise RuntimeError("Unexpected image or unhealthy server after recreation")

    changed = []
    docker("tag", old, PREVIOUS)
    try:
        docker("tag", candidate, TAG)
        for command, name, root in plans:
            ready(root)
            changed.append((command, name))
            activate(command, name, candidate)
    except Exception:
        docker("tag", old, TAG)
        failed = []
        for command, name in reversed(changed):
            try:
                activate(command, name, old)
            except Exception:
                failed.append(name)
        if failed:
            raise RuntimeError(f"Manual recovery needed for {failed}")
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="promote a verified installed server")
    parser.add_argument("--fetch-installed", action="store_true", help="allow pulling the Hub-installed digest")
    parser.add_argument("--private-compose", type=Path, help="optional isolated photo-engine project")
    parser.add_argument("--rollback", action="store_true", help="restore last working image, requires --apply")
    args = parser.parse_args()
    if (args.rollback or args.fetch_installed) and not args.apply:
        parser.error("Fetching and rollback require --apply")
    if args.private_compose:
        args.private_compose = args.private_compose.resolve(strict=True)
    os.umask(0o077)
    state = Path.home() / ".local/state/ci-photo-depth"
    state.mkdir(exist_ok=True, parents=True)
    stamp = state / "release.json"
    with (state / "lock").open("w") as lock, tempfile.TemporaryDirectory() as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        base_file = MANAGED / "docker-compose.yml"
        inputs = [base_file, OVERLAY, MANAGED / "config.json", DATA / "app.env"]
        if args.private_compose:
            inputs.append(args.private_compose)
        snapshot = [p.read_bytes() for p in inputs]
        metadata = json.loads(snapshot[2])
        base = yaml.safe_load(snapshot[0])
        config = yaml.safe_load(snapshot[1])["services"][SERVER]
        if config["image"] != TAG or config["pull_policy"] != "never":
            raise ValueError("Custom profile changed")
        upstream = base["services"][SERVER]["image"]
        previous = tuple(json.loads(stamp.read_text())["version"]) if stamp.exists() else ()
        version = None if args.rollback else release(metadata, upstream, previous)
        source = PREVIOUS if args.rollback else upstream if version else TAG
        old = docker("image", "inspect", "-f", "{{.Id}}", TAG)
        if version and args.fetch_installed:
            docker("pull", source)
        image = docker("image", "inspect", "-f", "{{.Id}}", source)
        probe(image, config["environment"])
        if not version and not args.rollback:
            print("Current offline depth passed. No newer stable installed release.")
            return
        plans = targets(Path(tmp), base, args.private_compose, old)
        if not args.apply:
            print("Preflight passed. No changes requested.")
            return
        if snapshot != [p.read_bytes() for p in inputs]:
            raise RuntimeError("Hub changed during verification. Deferring.")
        if old != image:
            replace(plans, image, old)
        if version:
            pending = state / "release.new"
            pending.write_text(json.dumps({"version": version, "image": image}))
            pending.replace(stamp)
        print("Depth server ready", image)


if __name__ == "__main__":
    main()
