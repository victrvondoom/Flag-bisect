#!/usr/bin/env python3
"""Run flag-bisect-py against a LIVE Flagsmith and check what it did.

This is an integration check, not a unit test (pytest does not collect it). It needs a running Flagsmith
and a Master API key. It creates its own scratch feature and two scratch segments, runs the real
`flag-bisect-py` command line, and then verifies every step through a *different* Flagsmith endpoint than the
one flag-bisect-py reads, so it does not just check the tool against itself. It deletes what it created.

    export FLAGSMITH_URL=http://localhost:8000          # no /api/v1 suffix
    export FLAGSMITH_ENVIRONMENT_KEY=<client-side key>
    export FLAGSMITH_TOKEN=<Master API key>
    python3 flag-bisect-python/tests/live_check.py

Checks:
  1. dry run prints the plan and changes nothing
  2. --apply --yes changes the segment overrides and the default, in order
  3. rollback restores the starting states
  4. a plan naming a segment that has no override stops before any write
  5. a plan that is not valid stops before any call

The Master API key is read from the environment and is never printed.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

URL = os.environ.get("FLAGSMITH_URL", "").rstrip("/")
ENV_KEY = os.environ.get("FLAGSMITH_ENVIRONMENT_KEY", "")
TOKEN = os.environ.get("FLAGSMITH_TOKEN", "")
FEATURE = "flag_bisect_py_live_check"
SEGMENTS = ("rg-live-check-staff", "rg-live-check-beta")
CLI = shutil.which("flag-bisect-py") or str(Path(sys.executable).with_name("flag-bisect-py"))


def api(method: str, path: str, body: Any = None) -> Any:
    request = urllib.request.Request(
        URL + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Api-Key {TOKEN}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raise SystemExit(
            f"Flagsmith {method} {path} failed: HTTP {error.code} {error.read()[:300]!r}"
        ) from None


def future_state(feature_id: int) -> tuple[bool, dict[int, bool]]:
    """Read the feature through the `__future__` endpoint (not the one flag-bisect-py uses)."""
    state = api("GET", f"/api/__future__/environments/{ENV_KEY}/features/{feature_id}/")
    return state["environment_default"]["enabled"], {
        override["segment"]["id"]: override["enabled"]
        for override in state.get("segment_overrides") or []
    }


def run_cli(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
    environment = {**os.environ, "FLAGSMITH_API_URL": URL + "/api/v1"}
    return subprocess.run(
        [CLI, *args],
        capture_output=True,
        text=True,
        cwd=cwd,
        env=environment,
        timeout=120,
        check=False,
    )


results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(
        f"{'PASS' if ok else 'FAIL'}  {name}" + (f"   {detail}" if detail and not ok else ""),
        flush=True,
    )


def main() -> int:
    if not (URL and ENV_KEY and TOKEN):
        print(
            "Set FLAGSMITH_URL, FLAGSMITH_ENVIRONMENT_KEY and FLAGSMITH_TOKEN. See the top of this file."
        )
        return 2
    environment = api("GET", f"/api/v1/environments/{ENV_KEY}/")
    environment_id, project_id = environment["id"], environment["project"]
    print(f"Flagsmith {URL}: environment #{environment_id} in project {project_id}")

    feature_id = segment_ids = None
    work = Path(tempfile.mkdtemp(prefix="flag-bisect-py-live-"))
    try:
        # --- set up scratch data -------------------------------------------------------------------------
        found = [
            f
            for f in api("GET", f"/api/v1/projects/{project_id}/features/?search={FEATURE}")[
                "results"
            ]
            if f["name"] == FEATURE
        ]
        feature_id = (
            found[0]["id"]
            if found
            else api(
                "POST",
                f"/api/v1/projects/{project_id}/features/",
                {
                    "name": FEATURE,
                    "default_enabled": False,
                    "description": "flag-bisect-py live check (safe to delete)",
                },
            )["id"]
        )
        segment_ids = []
        for name in SEGMENTS:
            existing = [
                s
                for s in api("GET", f"/api/v1/projects/{project_id}/segments/?page_size=100")[
                    "results"
                ]
                if s["name"] == name
            ]
            segment_ids.append(
                existing[0]["id"]
                if existing
                else api(
                    "POST",
                    f"/api/v1/projects/{project_id}/segments/",
                    {
                        "name": name,
                        "project": project_id,
                        "rules": [
                            {
                                "type": "ALL",
                                "rules": [
                                    {
                                        "type": "ANY",
                                        "rules": [],
                                        "conditions": [
                                            {
                                                "property": "group",
                                                "operator": "EQUAL",
                                                "value": name,
                                            }
                                        ],
                                    }
                                ],
                                "conditions": [],
                            }
                        ],
                    },
                )["id"]
            )
        api(
            "PATCH",
            f"/api/__future__/environments/{ENV_KEY}/features/{feature_id}/",
            {
                "environment_default": {"enabled": False, "value": {"type": "string", "value": ""}},
                "segment_overrides": [
                    {
                        "segment": {"id": sid},
                        "priority": index,
                        "enabled": False,
                        "value": {"type": "string", "value": ""},
                    }
                    for index, sid in enumerate(segment_ids)
                ],
            },
        )
        start = future_state(feature_id)
        check(
            "setup: default off and both segment overrides off",
            start == (False, {segment_ids[0]: False, segment_ids[1]: False}),
            str(start),
        )

        plan = work / "plan.yaml"
        plan.write_text(
            f'feature_id: {feature_id}\nenvironment_id: {environment_id}\nenvironment_key: "{ENV_KEY}"\n'
            f"steps:\n  - name: staff\n    segments:\n      - {{segment_id: {segment_ids[0]}, enabled: true}}\n"
            f"  - name: beta\n    segments:\n      - {{segment_id: {segment_ids[1]}, enabled: true}}\n"
            f"  - name: everyone\n    environment_default: true\n"
        )
        snapshots = work / "snapshots"

        # --- 1. dry run -----------------------------------------------------------------------------------
        dry = run_cli("run", str(plan), "--snapshot-dir", str(snapshots), cwd=work)
        check(
            "1. dry run exits 0 and says nothing will be written",
            dry.returncode == 0 and "Dry run" in dry.stdout,
            dry.stdout + dry.stderr,
        )
        check(
            "1. dry run lists all three steps",
            all(step in dry.stdout for step in ("staff", "beta", "everyone")),
            dry.stdout,
        )
        check("1. dry run changed nothing in Flagsmith", future_state(feature_id) == start)
        check(
            "1. dry run wrote no snapshot",
            not snapshots.exists() or not list(snapshots.glob("*.json")),
        )

        # --- 2. apply -------------------------------------------------------------------------------------
        applied = run_cli(
            "run", str(plan), "--apply", "--yes", "--snapshot-dir", str(snapshots), cwd=work
        )
        check("2. apply exits 0", applied.returncode == 0, applied.stdout + applied.stderr)
        after = future_state(feature_id)
        check(
            "2. Flagsmith now has default on and both overrides on",
            after == (True, {segment_ids[0]: True, segment_ids[1]: True}),
            str(after),
        )
        files = sorted(snapshots.glob("*.json"))
        check("2. exactly one snapshot was saved", len(files) == 1, str(files))
        order = [
            line.strip()
            for line in applied.stdout.splitlines()
            if line.strip().startswith("- ") and "done" in line
        ]
        check(
            "2. steps ran in order staff, beta, everyone",
            [o.split(":")[0] for o in order] == ["- staff", "- beta", "- everyone"],
            str(order),
        )

        # --- 3. rollback ----------------------------------------------------------------------------------
        if files:
            preview = run_cli("rollback", str(files[0]), cwd=work)
            check(
                "3. rollback without --apply changes nothing",
                preview.returncode == 0 and future_state(feature_id) == after,
                preview.stdout + preview.stderr,
            )
            rolled = run_cli("rollback", str(files[0]), "--apply", cwd=work)
            check(
                "3. rollback --apply exits 0", rolled.returncode == 0, rolled.stdout + rolled.stderr
            )
            check(
                "3. Flagsmith is back to the starting state",
                future_state(feature_id) == start,
                str(future_state(feature_id)),
            )

        # --- 4. missing override stops before any write ----------------------------------------------------
        bad = work / "bad-segment.yaml"
        bad.write_text(
            plan.read_text().replace(f"segment_id: {segment_ids[1]}", "segment_id: 999999")
        )
        before_bad = future_state(feature_id)
        missing = run_cli(
            "run", str(bad), "--apply", "--yes", "--snapshot-dir", str(snapshots), cwd=work
        )
        check(
            "4. a segment with no override exits non-zero with a clear message",
            missing.returncode != 0 and "No segment override exists" in missing.stderr,
            missing.stdout + missing.stderr,
        )
        check(
            "4. nothing was written",
            future_state(feature_id) == before_bad and len(list(snapshots.glob("*.json"))) == 1,
        )

        # --- 5. invalid plan -------------------------------------------------------------------------------
        empty = work / "empty-step.yaml"
        empty.write_text(
            f'feature_id: {feature_id}\nenvironment_id: {environment_id}\nenvironment_key: "{ENV_KEY}"\nsteps:\n  - name: nothing\n'
        )
        invalid = run_cli(
            "run", str(empty), "--apply", "--yes", "--snapshot-dir", str(snapshots), cwd=work
        )
        check(
            "5. a step that changes nothing is rejected",
            invalid.returncode != 0 and "changes nothing" in invalid.stderr,
            invalid.stdout + invalid.stderr,
        )
    finally:
        # --- clean up what this script created ---------------------------------------------------------------
        if feature_id:
            try:
                api("DELETE", f"/api/v1/projects/{project_id}/features/{feature_id}/")
            except SystemExit as error:
                print(f"cleanup: could not delete feature: {error}")
        for sid in segment_ids or []:
            try:
                api("DELETE", f"/api/v1/projects/{project_id}/segments/{sid}/")
            except SystemExit as error:
                print(f"cleanup: could not delete segment {sid}: {error}")
        shutil.rmtree(work, ignore_errors=True)

    failed = [name for name, ok, _ in results if not ok]
    print(
        f"\n{len(results) - len(failed)} of {len(results)} checks passed"
        + (f"; failed: {failed}" if failed else "")
    )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
