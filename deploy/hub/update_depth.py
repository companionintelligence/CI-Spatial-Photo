"""Verify offline Photo and follow stable Hub server, viewer and depth model updates.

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
import urllib.error
from dataclasses import dataclass
from pathlib import Path

import yaml

import model_cache
import viewer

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
VIEWER = "ci-photo-hub:viewer-depth-v1"
VIEWER_REGISTRY = REGISTRY.replace("-server:", "-viewer:")
VIEWER_PREVIOUS = "ci-photo-hub:viewer-depth-previous"
FLOOR = (2, 3, 0)


def docker(*args, **kwargs):
    return subprocess.run(["docker", *args], check=True, text=True,
                          stdout=subprocess.PIPE, timeout=300, **kwargs).stdout.strip()


def release(metadata, image, previous, registry=REGISTRY):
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
    if not re.fullmatch(re.escape(registry + version) + r"@sha256:[a-f0-9]{64}", image):
        raise ValueError("Expected an immutable Photo image matching the installed release")
    return parts


def probe(image, environment, models=None):
    models = models or DATA / "models"
    allowed = {"DEFAULT_ENGINE", "MODEL_WEIGHTS_DIR", "OMP_NUM_THREADS", "HF_HOME",
               "HF_HUB_OFFLINE", "DEPTH_MODEL", "DEPTH_VIDEO_MODEL", "DEPTH_AUTO_ROUTE",
               "DEPTH_VIDEO_MAX_FRAMES", "DEPTH_VIDEO_FPS", "DEPTH_MAX_POINTS"}
    if str(environment.get("HF_HUB_OFFLINE")) != "1" or not (models / "hub").is_dir():
        raise ValueError("Expected the installed offline cache")
    flags = [arg for k, v in environment.items() if k in allowed
             for arg in ("-e", f"{k}={v}")]
    print(docker("run", "--rm", "-i", "--pull", "never", "--network", "none",
                 "--user", f"{os.getuid()}:{os.getgid()}", "--read-only", "--cap-drop", "ALL",
                 "--security-opt", "no-new-privileges", "--tmpfs", "/tmp:rw,nosuid,size=1g",
                 "-v", f"{models}:/models:ro", "-e", "HOME=/tmp", "-e", "ASSET_DIR=/tmp/assets",
                 *flags, "--entrypoint", "python", image, "-", input=(HERE / "probe.py").read_text()))


def ready(root):
    jobs = root / "assets/jobs"
    if not jobs.is_dir():
        raise RuntimeError("Expected the existing Photo data mount")
    if any(json.loads(job.read_text())["status"] in ("running", "queued") for job in jobs.glob("*.json")):
        raise RuntimeError("Deferring depth update while jobs are active")


@dataclass
class Target:
    command: list[str]
    server: str
    viewer: str
    root: Path

    def check(self, images=None):
        services = json.loads(docker(*self.command, "config", "--format", "json"))["services"]
        for name, tag, key in [(self.server, TAG, "image"), (self.viewer, VIEWER, "viewer")]:
            service = services[name]
            if service["image"] != tag or service["pull_policy"] != "never":
                raise ValueError("Local depth override is not enabled")
            if any(p.get("host_ip") not in ("127.0.0.1", "::1") for p in service.get("ports", [])):
                raise ValueError("Review changed port bindings")
            if images:
                cid = docker(*self.command, "ps", "-q", name)
                expected = f"{tag} {images[key]} healthy"
                if not cid or docker("inspect", "-f", "{{.Config.Image}} {{.Image}} {{.State.Health.Status}}", cid) != expected:
                    raise ValueError(f"{name} stopped, unhealthy or changed")
        volumes = {v["target"]: v["source"] for v in services[self.server]["volumes"]}
        if volumes.get("/data") != str(self.root) or volumes.get("/models") != str(DATA / "models"):
            raise ValueError("Review changed model or asset storage")
        if services[self.viewer]["environment"]["API_UPSTREAM"] != f"http://{self.server}:8000":
            raise ValueError("Review changed viewer upstream")

    def activate(self, key, images):
        name = self.viewer if key == "viewer" else self.server
        docker(*self.command, "up", "-d", "--no-deps", "--no-build", "--pull", "never",
               "--force-recreate", "--wait", "--wait-timeout", "90", name)
        cid = docker(*self.command, "ps", "-q", name)
        if docker("inspect", "-f", "{{.Image}} {{.State.Health.Status}}", cid) != f"{images[key]} healthy":
            raise RuntimeError(f"Unexpected image or unhealthy {name} after recreation")


def targets(work, base, private):
    """Resolve host paths exactly as Hub does. Leave the catalog and user config intact."""
    if set(base["services"]) != {APP, SERVER} or list(base["networks"]) != [PROJECT + "_network"]:
        raise ValueError("Review changed marketplace services or network")
    for service in base["services"].values():
        service["env_file"] = [str(DATA / "app.env")]
    network = PROJECT + "_network"
    base["networks"][network] = {"name": network, "external": True}
    path = work / "installed.yml"
    path.write_text(yaml.safe_dump(base))
    plans = [Target(["compose", "--project-name", PROJECT, "--env-file", str(DATA / "app.env"),
                     "-f", str(path), "-f", str(OVERLAY)], SERVER, APP, DATA / "data")]
    if private:
        plans.append(Target(["compose", "-f", str(private)], "photo-engine", "photo", private.parent / "library"))
    return plans


def write(path, value):
    tmp = path.with_suffix(".new")
    tmp.write_text(json.dumps(value))
    tmp.replace(path)


def image_id(tag):
    return docker("image", "inspect", "-f", "{{.Id}}", tag)


def select(images):
    docker("tag", images["image"], TAG)
    docker("tag", images["viewer"], VIEWER)
    if model_cache.current(DATA / "models") != images["model"]:
        model_cache.select(DATA / "models", images["model"])


def restore(old, changed, journal):
    select(old)
    failed = []
    for plan, key in reversed(changed):
        try:
            plan.activate(key, old)
        except Exception:
            failed.append(getattr(plan, "server" if key == "image" else key))
    if failed:
        raise RuntimeError(f"Recovery needed for {failed}")
    journal.unlink()


def replace(plans, candidate, old, stamp, record):
    """Keep an undo journal until every changed service is healthy and recorded."""
    for plan in plans:
        ready(plan.root)
    docker("tag", old["image"], PREVIOUS)
    docker("tag", old["viewer"], VIEWER_PREVIOUS)
    journal = stamp.with_name("pending.json")
    write(journal, {"old": old, "record": record})
    changed = []
    try:
        select(candidate)
        for key in ("image", "viewer"):
            if candidate[key] == old[key] and (key != "image" or old["model"] == candidate["model"]):
                continue
            for plan in plans:
                ready(plan.root)
                changed.append((plan, key))
                plan.activate(key, candidate)
        write(stamp, record)
    except Exception:
        restore(old, changed, journal)
        raise
    journal.unlink()


def choose(args, state, old, metadata, services):
    previous = tuple(state.get("version", ()))
    if args.rollback:
        if any(state.get(key) != value for key, value in old.items()):
            raise ValueError("The active release changed since the last promotion")
        if "previous" not in state:
            raise ValueError("No saved release to roll back to")
        candidate = state["previous"]
        held = old["model"] if candidate["model"] != old["model"] else state.get("held")
        return candidate, {**candidate, "version": previous, "held": held}

    candidate = old.copy()
    server = services[SERVER]["image"]
    version = release(metadata, server, previous)
    if version:
        source = services[APP]["image"]
        release(metadata, source, previous, VIEWER_REGISTRY)
        if args.fetch_installed:
            docker("pull", server)
            docker("pull", source)
        candidate["image"] = image_id(server)
        candidate["viewer"] = image_id(source)
        if args.private_viewer:
            candidate["viewer"] = viewer.assemble(docker, candidate["viewer"], old["viewer"])

    if args.follow_model:
        try:
            candidate["model"] = model_cache.stage(DATA / "models", state.get("held"))
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            print("Model repository unavailable. Checking the installed offline revision.")
    record = {**candidate, "version": version or previous, "held": state.get("held")}
    if candidate != old:
        record["previous"] = old
    elif "previous" in state and all(state.get(k) == v for k, v in old.items()):
        record["previous"] = state["previous"]
    return candidate, record


def update(args, state, work):
    stamp = state / "release.json"
    journal = state / "pending.json"
    inputs = [MANAGED / "docker-compose.yml", OVERLAY, MANAGED / "config.json", DATA / "app.env"]
    if args.private_compose:
        inputs.append(args.private_compose)
    snapshot = [p.read_bytes() for p in inputs]
    base = yaml.safe_load(snapshot[0])
    env = yaml.safe_load(snapshot[1])["services"][SERVER]["environment"]
    if any(env.get(k) != "distill-any-depth-small" for k in ("DEPTH_MODEL", "DEPTH_VIDEO_MODEL")):
        raise ValueError("Custom depth profile changed")
    plans = targets(work, base, args.private_compose)
    saved = json.loads(stamp.read_text()) if stamp.exists() else {}
    if journal.exists():
        if not args.apply:
            raise RuntimeError("Interrupted update. Run with --apply to recover")
        pending = json.loads(journal.read_text())
        if saved != pending["record"]:
            for plan in plans:
                plan.check()
                ready(plan.root)
            restore(pending["old"], [(p, k) for k in ("viewer", "image") for p in plans], journal)
            print("Recovered pre-update images and model")
            return
        journal.unlink()

    models = DATA / "models"
    old = {"image": image_id(TAG), "viewer": image_id(VIEWER), "model": model_cache.current(models)}
    for plan in plans:
        plan.check(old)
    candidate, record = choose(args, saved, old, json.loads(snapshot[2]), base["services"])
    viewer.probe(docker, candidate["viewer"], args.private_viewer,
                 legacy=args.rollback or candidate["viewer"] == old["viewer"])
    if candidate["model"] != old["model"]:
        model_cache.isolated(models, candidate["model"], work / "models")
        models = work / "models"
    probe(candidate["image"], env, models)
    if not args.apply:
        print("Preflight passed. No changes requested.")
        return
    if snapshot != [p.read_bytes() for p in inputs] or old["model"] != model_cache.current(DATA / "models"):
        raise RuntimeError("Hub changed during verification. Deferring.")
    if candidate != old:
        if image_id(TAG) != old["image"] or image_id(VIEWER) != old["viewer"]:
            raise RuntimeError("Local tags changed during verification. Deferring.")
        for plan in plans:
            plan.check(old)
        replace(plans, candidate, old, stamp, record)
    else:
        write(stamp, record)
    print("Viewer and offline depth verified", record["model"], "updated" if candidate != old else "unchanged")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="promote a verified candidate")
    parser.add_argument("--fetch-installed", action="store_true", help="pull exact Hub-installed digests")
    parser.add_argument("--private-compose", type=Path, help="optional isolated photo-engine and photo project")
    parser.add_argument("--private-viewer", action="store_true", help="require same-origin viewer with bundled tracker")
    parser.add_argument("--follow-model", action="store_true", help="track the approved public model repository")
    parser.add_argument("--rollback", action="store_true", help="restore previous images and model together")
    args = parser.parse_args()
    if (args.rollback or args.fetch_installed or args.follow_model) and not args.apply:
        parser.error("Fetching and rollback require --apply")
    if args.private_compose:
        args.private_compose = args.private_compose.resolve(strict=True)
    os.umask(0o077)
    state = Path.home() / ".local/state/ci-photo-depth"
    state.mkdir(exist_ok=True, parents=True)
    with (state / "lock").open("w") as lock, tempfile.TemporaryDirectory() as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        update(args, state, Path(tmp))


if __name__ == "__main__":
    main()
