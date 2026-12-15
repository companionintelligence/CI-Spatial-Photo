"""Assign a stopped, formerly single-owner Photo library to one Portal account."""

from __future__ import annotations

import argparse
from pathlib import Path

from .storage import Store

LEGACY_OWNER = "dev@local"


def migrate(store: Store, owner: str, *, apply: bool) -> tuple[int, int]:
    assets = store.list_assets(LEGACY_OWNER)
    jobs = store.list_jobs(LEGACY_OWNER)
    job_inputs = [(job, store.get_job_input(job.job_id)) for job in jobs]
    for job, job_input in job_inputs:
        if job_input is not None and job_input.owner not in (LEGACY_OWNER, owner):
            raise ValueError(f"Job {job.job_id} has input assigned to another owner.")
    if apply:
        for asset in assets:
            store.save_asset_metadata(asset.model_copy(update={"owner": owner}))
        for job, job_input in job_inputs:
            if job_input is not None:
                store.save_job_input(job.job_id, job_input.model_copy(update={"owner": owner}))
            store.save_job(job.model_copy(update={"owner": owner}))
    return len(assets), len(jobs)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--asset-dir", required=True, type=Path, help="Existing Photo asset store")
    parser.add_argument("--owner", required=True, help="The destination Portal principal")
    parser.add_argument("--apply", action="store_true", help="Write changes after a dry run")
    args = parser.parse_args()
    owner = args.owner.strip()
    if not owner or owner == LEGACY_OWNER or any(character.isspace() for character in owner):
        parser.error("Provide the exact Portal principal for the destination account.")
    if not (args.asset_dir / "assets").is_dir():
        parser.error("The asset directory must point to an existing Photo library.")
    assets, jobs = migrate(Store(args.asset_dir), owner, apply=args.apply)
    state = "Migrated" if args.apply else "Dry run would migrate"
    print(f"{state} {assets} legacy assets and {jobs} legacy jobs.")


if __name__ == "__main__":
    main()
