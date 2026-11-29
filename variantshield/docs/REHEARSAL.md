# Rehearsal — predict who a flag change affects before it ships

Rehearsal rehearses a proposed Flagsmith change against a fixed population of identities and reports exactly who
receives a different value, and why. It is **read-only**: the proposal is applied to a clone of the environment
document in process; nothing is written to Flagsmith.

## How it works
1. Read the environment document (`GET /api/v1/environment-document/`, server-side key) — or a file, or the demo fixture.
2. Clone it and apply the proposal's edit operations (`packages/rehearsal/src/proposal.ts`).
3. Evaluate the **same** identities against both documents with the **official Flagsmith engine** bundled in
   `flagsmith-nodejs` (6.2.0). Rehearsal does not re-implement segment or override semantics.
4. Attribute every changed decision: the engine returns the winning feature-state object, and Rehearsal maps it back
   (by object identity) to the environment default, a segment override (with priority) or an identity override.
   Causes: left/entered segment, priority change, override/default value change, multivariate re-split,
   identity override. If a change cannot be attributed it is reported as `unknown`, never guessed.
5. `blast_radius = changed_identities / evaluated_identities × 100`.

Feature states without `django_id`/`featurestate_uuid` (hand-written documents) get stable IDs before evaluation, because
the engine otherwise invents a random one per run and multivariate splits would move by themselves.

## Combination Atlas (interaction risk)
For each identity, the set of (flag, served state) pairs is collected from the engine's decisions, for the current and the
proposed document. A pair served after the change that no identity was served before is a **new pair**: a combination
nobody has run in production, which is where pair-only failures ("A fine, B fine, A+B broken") start. The report lists
new pairs with identity counts and examples, plus combinations that disappear. `--max-novel-pairs <n>` (CLI) or
`maxNovelPairs` (API) makes more than *n* new pairs block the gate. `POST /api/rehearsal/record` re-runs the rehearsal on
the server and appends it to the Decision Ledger as `rehearsal.recorded`.

## Population
5,004 deterministic **synthetic** identities (seed 20261129) with lifetime value, orders, country, region, plan, account
age, device, beta and category traits, including identities just below, at and just above common thresholds (500, 1000,
1500, 2500, 5000). They are labelled `synthetic-NNNNN` everywhere and are not customers.

## Targeting audit
Contradictory conditions and overrides equal to the default are **definitive** (they follow from the document).
Segments matching nobody or everybody, shadowed overrides, unreachable defaults, single-value flags and unreached
variants are **sample-based**: they describe the evaluated sample, not every possible identity.

## Use it
Dashboard → **Rehearsal**: KPIs, an interactive 3D population (drag to rotate, scroll to zoom, click to inspect, 2D and
affected-only views, plan/country filters, identity search), a threshold slider that re-rehearses on the server, the
per-identity evaluation ladder, flag and segment tables, audit findings and the configuration diff.

```
npm run rg -- rehearsal check --demo --demo-proposal vip-threshold --max-blast 15
npm run rg -- rehearsal check --live --proposal p.json --max-blast 15 --strict --out report.json --markdown pr.md
npm run rg -- rehearsal audit --demo --strict --sarif audit.sarif
```
Exit codes: 0 pass · 1 gate failed (blast radius over `--max-blast`, or a new high-severity finding with `--strict`) ·
2 usage error, invalid proposal, or the environment document could not be read (fails closed — no fixture substitution).

Proposal format: `{"title": "...", "ops": [{"op": "set_condition", "segment": "VIP", "property": "lifetime_value",
"operator": "GREATER_THAN", "value": 1500}]}`. Ops: `set_condition`, `set_feature`, `set_segment_override`,
`remove_segment_override`, `set_override_priority`, `set_multivariate`, `set_identity_override`.

CI: see `examples/ci/rehearsal.yml` (opt-in; uploads JSON evidence, posts one sticky PR comment, fails the check on BLOCK).

API: `GET /api/rehearsal/catalog`, `POST /api/rehearsal/rehearse`, `POST /api/rehearsal/explain`, `POST /api/rehearsal/record` (admin or read-only viewer).
Live mode needs `FLAGSMITH_URL` and `FLAGSMITH_SERVER_KEY` on the server.

## Limitations
- Rehearsal does not apply changes. The approve → apply → read-back workflow is not built; make the change in Flagsmith.
- Segment *creation* and arbitrary rule restructuring are not proposal ops yet; edit conditions, overrides, priorities, splits.
- Results describe the sample. Imported/captured identity populations are not wired in yet (synthetic only).
- Verified against the published Flagsmith image (29 Nov 2026) with `scripts/rehearsal-live-check.ts`: predicted 795/5,004 changes, and the server's own evaluation after really applying the change showed exactly those 795. Multivariate splits and identity overrides are verified against the engine library only.
