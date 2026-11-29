#!/usr/bin/env python3
"""Play the two people in the Flag Bisect demo, and check the result.

Run it while the demo stack is up (`docker compose --profile demo up`). It waits for the incident the
simulated shoppers cause, then acts like the two humans the system asks for:

  1. alice approves the envelope (gate 1),
  2. alice proposes restoring the culprit,
  3. alice tries to approve her own proposal while claiming to be bob. This MUST be refused (HTTP 403,
     self_approval_forbidden), because the server takes the person from the credential, not from a name in the request,
  4. bob approves with his own credential (gate 2).

It exits 0 only if the incident reaches RESOLVED, the culprit is the flag the demo hides
(new_tax_engine), and the self-approval was refused. It uses only the Python standard library.

    python3 flag-bisect-demo/drive_demo.py
    python3 flag-bisect-demo/drive_demo.py --log run.log --save-incident incident.json

The default tokens are the local demo values from sidecar/compose.yaml. They are not secrets. For any other deployment pass
your own with --alice-token and --bob-token. If the server has no named approvers (one shared admin token), pass that with
--token: both people are then told apart only by the name sent with each request, and the forgery check is skipped.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Any

DEMO_ALICE = "flag-bisect-demo-alice-token"  # local demo placeholders from compose.yaml
DEMO_BOB = "flag-bisect-demo-bob-token"
FINAL = {"RESOLVED", "NOT_A_FLAG_CHANGE", "INCONCLUSIVE", "ABORTED"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="http://127.0.0.1:8787", help="Flag Bisect dashboard URL")
    parser.add_argument("--alice-token", default=os.environ.get("FLAG_BISECT_ALICE_TOKEN", DEMO_ALICE))
    parser.add_argument("--bob-token", default=os.environ.get("FLAG_BISECT_BOB_TOKEN", DEMO_BOB))
    parser.add_argument("--token", default=os.environ.get("VARIANTSHIELD_ADMIN_TOKEN"), help="one shared admin token (older mode)")
    parser.add_argument("--expect", default="new_tax_engine", help="flag the demo hides (default: %(default)s)")
    parser.add_argument("--timeout", type=float, default=30.0, help="minutes to wait (default: %(default)s)")
    parser.add_argument("--log", help="also append every line to this file")
    parser.add_argument("--save-incident", help="write the final incident JSON to this file")
    args = parser.parse_args()

    log_file = open(args.log, "a", encoding="utf-8") if args.log else None

    def say(message: str) -> None:
        line = time.strftime("%H:%M:%S ") + message
        print(line, flush=True)
        if log_file:
            log_file.write(line + "\n")
            log_file.flush()

    shared = args.token is not None  # older mode: one token, people told apart by the name in the request
    tokens = {"alice": args.alice_token, "bob": args.bob_token}

    def call(method: str, path: str, actor: str, body: Any = None, claimed: str | None = None) -> tuple[int, Any]:
        token = args.token if shared else tokens.get(actor, args.alice_token)
        request = urllib.request.Request(
            args.url.rstrip("/") + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={
                "authorization": f"Bearer {token}",
                "x-variantshield-actor": claimed or actor,
                "content-type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.status, json.loads(response.read() or b"null")
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"null")

    deadline = time.time() + args.timeout * 60
    last_state = None
    self_approval_refused = False
    incident: dict[str, Any] = {}
    while time.time() < deadline:
        try:
            _, listing = call("GET", "/api/incidents?source=real", "observer")
        except OSError as error:
            say(f"cannot reach {args.url}: {error}")
            time.sleep(10)
            continue
        incidents = (listing or {}).get("incidents") or []
        if not incidents:
            say("no incident yet (the Sentinel needs two full minutes of bad traffic)")
            time.sleep(10)
            continue
        summary = incidents[0]
        incident_id, state = summary["id"], summary["state"]
        if state != last_state:
            say(f"incident #{incident_id}: {state}")
            last_state = state
        if state == "AWAITING_APPROVAL":
            code, _ = call("POST", f"/api/incidents/{incident_id}/envelope", "alice", {
                "confirmation": f"BISECT {incident_id}", "reason": "Demo: approve a 10% canary", "canaryPercent": 10})
            say(f"alice approves the envelope -> HTTP {code}")
        elif state == "IDENTIFIED":
            code, _ = call("POST", f"/api/incidents/{incident_id}/remediation", "alice", {
                "action": "propose", "reason": "Restore the confirmed culprit for everyone"})
            say(f"alice proposes the fix -> HTTP {code}")
        elif state == "REMEDIATION_PROPOSED":
            if not self_approval_refused:
                # With named approvers, alice also puts bob's name in the request. The server must still see alice.
                code, body = call("POST", f"/api/incidents/{incident_id}/remediation", "alice", {
                    "action": "approve", "confirmation": f"REMEDIATE {incident_id}", "reason": "self approval attempt"},
                    claimed=None if shared else "bob")
                reason = (body or {}).get("error", {}).get("code")
                self_approval_refused = code == 403 and reason == "self_approval_forbidden"
                say(f"alice tries to approve her own proposal{'' if shared else ' while claiming to be bob'} -> HTTP {code} {reason}")
            code, _ = call("POST", f"/api/incidents/{incident_id}/remediation", "bob", {
                "action": "approve", "confirmation": f"REMEDIATE {incident_id}", "reason": "Reviewed the confirmation probe"})
            say(f"bob approves the fix -> HTTP {code}")
        elif state in FINAL:
            _, view = call("GET", f"/api/incidents/{incident_id}", "observer")
            incident = (view or {}).get("incident", {})
            break
        time.sleep(10)
    else:
        say("timed out")
        if args.save_incident and last_state is not None:
            try:
                _, view = call("GET", f"/api/incidents/{incident_id}", "observer")
                with open(args.save_incident, "w", encoding="utf-8") as handle:
                    json.dump({"incident": (view or {}).get("incident", {}), "timedOut": True}, handle, indent=1)
                say(f"saved the unfinished incident to {args.save_incident}")
            except OSError as error:
                say(f"could not save the incident: {error}")
        return 1

    if args.save_incident:
        with open(args.save_incident, "w", encoding="utf-8") as handle:
            json.dump({"incident": incident}, handle, indent=1)

    hypotheses = sorted(incident.get("hypotheses") or [], key=lambda h: -(h.get("p") or 0))
    top = hypotheses[0] if hypotheses else {}
    restored = [r.get("feature") for r in ((incident.get("remediation") or {}).get("result") or {}).get("restored", [])
                if r.get("verified")]
    say(f"final state {incident.get('state')}; culprit {top.get('label')} ({100 * (top.get('p') or 0):.1f}%); "
        f"probes {len(incident.get('probes') or [])}; restored and read back: {restored}")

    checks = {
        "incident resolved": incident.get("state") == "RESOLVED",
        f"culprit is {args.expect}": top.get("label") == args.expect,
        "culprit restored and read back from Flagsmith": args.expect in restored,
        "own approval refused, even when claiming to be bob (403 self_approval_forbidden)" if not shared else "own approval refused (403 self_approval_forbidden)": self_approval_refused,
    }
    for name, ok in checks.items():
        say(f"{'PASS' if ok else 'FAIL'}  {name}")
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
