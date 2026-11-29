"""Command line: `flag-bisect-py run PLAN` and `flag-bisect-py rollback SNAPSHOT`.

Both commands are dry-runs unless `--apply` is given. The API token is read from
FLAGSMITH_TOKEN and is never printed.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import httpx

from flag_bisect_py import rollout
from flag_bisect_py.client import FlagsmithClient, FlagsmithError
from flag_bisect_py.plan import load_plan

DEFAULT_API_URL = "http://localhost:8000/api/v1"
DEFAULT_SNAPSHOT_DIR = Path("snapshots")


def _confirm(prompt: str, assume_yes: bool) -> bool:
    if assume_yes:
        return True
    try:
        return input(f"{prompt} [y/N] ").strip().lower() in {"y", "yes"}
    except EOFError:
        return False


def _build_parser() -> argparse.ArgumentParser:
    # --api-url is given after the command name, e.g. `flag-bisect-py run plan.yaml --api-url ...`.
    api_url = argparse.ArgumentParser(add_help=False)
    api_url.add_argument(
        "--api-url",
        default=None,
        help=f"Flagsmith API base URL (default: $FLAGSMITH_API_URL or {DEFAULT_API_URL}).",
    )
    parser = argparse.ArgumentParser(
        prog="flag-bisect-py",
        description="Roll a Flagsmith flag out in steps, with a snapshot to roll back to.",
    )
    commands = parser.add_subparsers(dest="command", required=True)

    run = commands.add_parser("run", parents=[api_url], help="Apply a rollout plan step by step.")
    run.add_argument("plan", type=Path, help="Path to the rollout plan (YAML).")
    run.add_argument("--apply", action="store_true", help="Write changes. Default is a dry run.")
    run.add_argument("--yes", action="store_true", help="Don't ask before each step.")
    run.add_argument(
        "--snapshot-dir",
        type=Path,
        default=DEFAULT_SNAPSHOT_DIR,
        help="Where snapshots are written (default: %(default)s).",
    )

    rollback = commands.add_parser(
        "rollback", parents=[api_url], help="Restore the states in a snapshot."
    )
    rollback.add_argument("snapshot", type=Path, help="Snapshot written by `run --apply`.")
    rollback.add_argument(
        "--apply", action="store_true", help="Write changes. Default is a dry run."
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    args.api_url = args.api_url or os.environ.get("FLAGSMITH_API_URL") or DEFAULT_API_URL
    token = os.environ.get("FLAGSMITH_TOKEN")
    if not token:
        print("Set FLAGSMITH_TOKEN to an API key for your Flagsmith instance.", file=sys.stderr)
        return 2

    try:
        with FlagsmithClient(args.api_url, token) as client:
            if args.command == "run":
                plan = load_plan(args.plan)
                rollout.run(
                    client,
                    plan,
                    apply=args.apply,
                    confirm=lambda prompt: _confirm(prompt, args.yes),
                    snapshot_dir=args.snapshot_dir,
                    report=print,
                )
            else:
                snapshot = rollout.load_snapshot(args.snapshot)
                if not args.apply:
                    print("Dry run: nothing will be written. Pass --apply to roll back.")
                    for state in snapshot["states"]:
                        label = (
                            "environment default"
                            if state["segment_id"] is None
                            else f"segment {state['segment_id']}"
                        )
                        print(f"- would restore {label} to {state['enabled']}")
                    return 0
                for line in rollout.restore(client, snapshot):
                    print(line)
                print("Rolled back.")
    except httpx.HTTPError as error:
        print(f"error: could not reach Flagsmith at {args.api_url}: {error}", file=sys.stderr)
        return 1
    except (FlagsmithError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
