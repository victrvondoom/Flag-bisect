import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { demoEnvironment, demoProposals, gate, generatePopulation, parseProposal, rehearse, ProposalError, DEFAULT_SAMPLE_SIZE } from "../../../packages/rehearsal/src/index.ts";
import type { EnvironmentDocument, Proposal, RehearsalReport, GateResult, AuditFinding } from "../../../packages/rehearsal/src/index.ts";
import { FlagsmithClient } from "../../../packages/flagsmith-adapter/src/index.ts";

/**
 * rollout-guard rehearsal check|audit — READ-ONLY. Nothing in this module writes to Flagsmith.
 * Exit codes: 0 pass · 1 gate failed (blast radius / strict audit) · 2 usage, invalid proposal, or unavailable evaluation data.
 */
export const REHEARSAL_USAGE = `  rollout-guard rehearsal check  (--env <doc.json> | --live | --demo) (--proposal <p.json> | --demo-proposal <name>)
                                 [--max-blast <pct>=15] [--max-novel-pairs <n>] [--strict] [--sample <n>=${DEFAULT_SAMPLE_SIZE}] [--json] [--out <report.json>] [--markdown <file>]
  rollout-guard rehearsal audit  (--env <doc.json> | --live | --demo) [--strict] [--json] [--sarif <file>]
      --live reads the environment document from FLAGSMITH_URL with FLAGSMITH_SERVER_KEY (server-side key, read-only).
      demo proposals: ${Object.keys(demoProposals).join(", ")}`;

type Fail = (code: number, msg: string) => never;

async function loadEnv(v: Record<string, unknown>, fail: Fail): Promise<{ doc: EnvironmentDocument; source: string }> {
  const picks = [v.env !== undefined, v.live === true, v.demo === true].filter(Boolean).length;
  if (picks !== 1) return fail(2, "Choose exactly one of --env <file>, --live, --demo");
  if (v.demo === true) return { doc: demoEnvironment(), source: "demo fixture (synthetic)" };
  if (typeof v.env === "string") {
    try { return { doc: JSON.parse(readFileSync(v.env, "utf8")) as EnvironmentDocument, source: `file ${v.env}` }; }
    catch (e) { return fail(2, `Cannot read environment document ${v.env}: ${(e as Error).message}`); }
  }
  const url = process.env.FLAGSMITH_URL, key = process.env.FLAGSMITH_SERVER_KEY;
  if (!url || !key) return fail(2, "--live needs FLAGSMITH_URL and FLAGSMITH_SERVER_KEY");
  try {
    const c = new FlagsmithClient({ baseUrl: url, environmentKey: key });
    return { doc: (await c.getEnvironmentDocument(key)) as unknown as EnvironmentDocument, source: `live ${new URL(url).host}` };
  } catch (e) {
    // fail closed: no fabricated evaluation when the source of truth is unavailable
    return fail(2, `Cannot read the environment document from Flagsmith: ${(e as Error).message}`);
  }
}

function loadProposal(v: Record<string, unknown>, fail: Fail): Proposal {
  try {
    if (typeof v["demo-proposal"] === "string") {
      const p = demoProposals[v["demo-proposal"]];
      if (!p) return fail(2, `Unknown demo proposal. Choose: ${Object.keys(demoProposals).join(", ")}`);
      return p;
    }
    if (typeof v.proposal !== "string") return fail(2, "--proposal <file> or --demo-proposal <name> is required");
    return parseProposal(JSON.parse(readFileSync(v.proposal, "utf8")));
  } catch (e) {
    if (e instanceof ProposalError || e instanceof SyntaxError) return fail(2, `Invalid proposal: ${e.message}`);
    throw e;
  }
}

export function markdownSummary(r: RehearsalReport, g: GateResult, maxBlast: number): string {
  const icon = g.recommendation === "BLOCK" ? "⛔" : g.recommendation === "REVIEW" ? "⚠️" : "✅";
  const lines = [
    `### ${icon} Rollout Guard rehearsal: ${g.recommendation}`,
    `**${r.proposal.title ?? "Proposed change"}** — ${r.proposal.ops.join("; ")}`,
    "",
    `| Evaluated | Changing | Blast radius | Limit | Main cause |`,
    `|---:|---:|---:|---:|---|`,
    `| ${r.totals.evaluated} ${r.population.kind} | ${r.totals.changed} | **${r.totals.blastRadiusPct}%** | ${maxBlast}% | ${r.mainCause ?? "—"} |`,
  ];
  const feats = Object.entries(r.byFeature);
  if (feats.length) { lines.push("", "| Flag | Identities changing | on→off | off→on | value |", "|---|---:|---:|---:|---:|"); for (const [f, x] of feats) lines.push(`| \`${f}\` | ${x.changed} | ${x.enabledToDisabled} | ${x.disabledToEnabled} | ${x.valueChanged} |`); }
  const ex = r.changedIdentities.slice(0, 3).flatMap((c) => c.changes.slice(0, 1).map((ch) => `- \`${c.identifier}\` ${ch.feature}: ${JSON.stringify(ch.before.value)} → ${JSON.stringify(ch.after.value)} — ${ch.reason}`));
  if (ex.length) lines.push("", "Examples:", ...ex);
  if (r.atlas.novelPairs.length) lines.push("", `**Interaction risk:** ${r.atlas.novelPairs.length} flag-state pair(s) never served before will reach ${r.atlas.identitiesOnNovelPairs} identities:`, ...r.atlas.novelPairs.slice(0, 5).map((p) => `- \`${p.a.feature}=${p.a.state}\` + \`${p.b.feature}=${p.b.state}\` — ${p.identities} identities`));
  if (g.reasons.length) lines.push("", ...g.reasons.map((x) => `- ❌ ${x}`));
  if (r.audit.introduced.length) lines.push("", `New targeting findings: ${r.audit.introduced.map((f) => `${f.severity} — ${f.title}`).join("; ")}`);
  lines.push("", `<sub>Evaluated with the Flagsmith engine from flagsmith-nodejs ${r.engine.version}. Identities are ${r.population.kind}. Read-only: nothing was written to Flagsmith.</sub>`);
  return lines.join("\n");
}

function human(r: RehearsalReport, g: GateResult, source: string): string {
  const L = [
    `${g.recommendation}  ${r.proposal.title ?? "proposal"}  [${source}]`,
    `  ${r.proposal.ops.join("\n  ")}`,
    `Evaluated ${r.totals.evaluated} ${r.population.kind} identities with the Flagsmith engine ${r.engine.version}`,
    `Changing: ${r.totals.changed}  Unchanged: ${r.totals.unchanged}  Blast radius: ${r.totals.blastRadiusPct}%`,
    `Left a segment: ${r.totals.lostSegment}  Joined a segment: ${r.totals.gainedSegment}  Flag decisions changed: ${r.totals.flagValueChanges}`,
    `Main cause: ${r.mainCause ?? "none"}`,
  ];
  for (const [s, x] of Object.entries(r.bySegment)) if (x.gained || x.lost) L.push(`  segment ${s}: ${x.before} → ${x.after} (+${x.gained} / -${x.lost})`);
  for (const c of r.changedIdentities.slice(0, 5)) for (const ch of c.changes) L.push(`  ${c.identifier} ${ch.feature}: ${JSON.stringify(ch.before.value)} → ${JSON.stringify(ch.after.value)}  (${ch.reason})`);
  L.push(`Combination atlas: ${r.atlas.baseline.combinations} → ${r.atlas.proposed.combinations} distinct flag combinations; ${r.atlas.novelPairs.length} never-served flag-state pair(s) reaching ${r.atlas.identitiesOnNovelPairs} identities`);
  for (const p of r.atlas.novelPairs.slice(0, 5)) L.push(`  NEW PAIR ${p.a.feature}=${p.a.state} + ${p.b.feature}=${p.b.state}  (${p.identities} identities, e.g. ${p.sample[0]})`);
  if (r.audit.introduced.length) L.push(`New targeting findings: ${r.audit.introduced.length}`, ...r.audit.introduced.map(fmtFinding));
  L.push(...g.reasons.map((x) => `FAIL ${x}`));
  return L.join("\n");
}
const fmtFinding = (f: AuditFinding): string => `  ${f.severity.toUpperCase().padEnd(6)} [${f.basis}] ${f.title} — ${f.reason}`;

export function sarif(findings: AuditFinding[], source: string): unknown {
  const level = (s: string) => (s === "high" ? "error" : s === "medium" ? "warning" : "note");
  return {
    version: "2.1.0",
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    runs: [{
      tool: { driver: { name: "rollout-guard-rehearsal", informationUri: "https://github.com/victrvondoom/rollout-guard", rules: [...new Set(findings.map((f) => f.check))].map((id) => ({ id })) } },
      results: findings.map((f) => ({ ruleId: f.check, level: level(f.severity), message: { text: `${f.title}: ${f.reason} Suggestion: ${f.suggestion} (evidence: ${f.basis})` }, locations: [{ logicalLocations: [{ name: f.subject, fullyQualifiedName: `${source}/${f.subject}` }] }] })),
    }],
  };
}

export async function rehearsalCommand(sub: string | undefined, rest: string[], io: { say: (t: string) => void; fail: Fail }): Promise<number> {
  const { say, fail } = io;
  if (sub !== "check" && sub !== "audit") return fail(2, `Usage:\n${REHEARSAL_USAGE}`);
  let v: Record<string, string | boolean | undefined>;
  try {
    v = parseArgs({ args: rest, strict: true, options: {
      env: { type: "string" }, live: { type: "boolean" }, demo: { type: "boolean" }, proposal: { type: "string" }, "demo-proposal": { type: "string" },
      "max-blast": { type: "string" }, "max-novel-pairs": { type: "string" }, strict: { type: "boolean" }, sample: { type: "string" }, json: { type: "boolean" }, out: { type: "string" }, markdown: { type: "string" }, sarif: { type: "string" },
    } }).values;
  } catch (e) { return fail(2, `${(e as Error).message}\nUsage:\n${REHEARSAL_USAGE}`); }
  const size = v.sample === undefined ? DEFAULT_SAMPLE_SIZE : Number(v.sample);
  if (!Number.isInteger(size) || size < 1 || size > 200000) return fail(2, "--sample must be an integer 1..200000");
  const maxBlast = v["max-blast"] === undefined ? 15 : Number(v["max-blast"]);
  if (!Number.isFinite(maxBlast) || maxBlast < 0 || maxBlast > 100) return fail(2, "--max-blast must be a percentage 0..100");
  const maxNovel = v["max-novel-pairs"] === undefined ? null : Number(v["max-novel-pairs"]);
  if (maxNovel !== null && (!Number.isInteger(maxNovel) || maxNovel < 0)) return fail(2, "--max-novel-pairs must be a non-negative integer");
  const { doc, source } = await loadEnv(v, fail);
  const population = generatePopulation(size);

  if (sub === "audit") {
    // audit = rehearsal of the empty change: baseline findings only
    let r: RehearsalReport;
    try { r = rehearse(doc, { ops: [] }, { population, seed: 20261129 }); }
    catch (e) { return fail(2, `Cannot evaluate the environment document: ${(e as Error).message}`); }
    const f = r.audit.baseline;
    if (typeof v.sarif === "string") writeFileSync(v.sarif, JSON.stringify(sarif(f, source), null, 2));
    const failing = v.strict === true ? f.filter((x) => x.severity === "high") : [];
    say(v.json ? JSON.stringify({ source, population: r.population, engine: r.engine, findings: f, pass: failing.length === 0 }, null, 2)
      : [`Targeting audit [${source}] — ${r.population.size} ${r.population.kind} identities, Flagsmith engine ${r.engine.version}`, ...(f.length ? f.map(fmtFinding) : ["  no findings"]), ...(failing.length ? [`FAIL ${failing.length} high-severity finding(s) (--strict)`] : [])].join("\n"));
    return failing.length ? 1 : 0;
  }

  const proposal = loadProposal(v, fail);
  let r: RehearsalReport;
  try { r = rehearse(doc, proposal, { population, seed: 20261129 }); }
  catch (e) { if (e instanceof ProposalError) return fail(2, `Proposal does not apply to this environment: ${e.message}`); return fail(2, `Cannot evaluate: ${(e as Error).message}`); }
  const g = gate(r, maxBlast, v.strict === true, maxNovel);
  const evidence = { ...r, gate: { ...g, maxBlast, strict: v.strict === true }, source, points: undefined, changedIdentities: r.changedIdentities.slice(0, 200) };
  if (typeof v.out === "string") writeFileSync(v.out, JSON.stringify(evidence, null, 2));
  if (typeof v.markdown === "string") writeFileSync(v.markdown, markdownSummary(r, g, maxBlast));
  say(v.json ? JSON.stringify(evidence, null, 2) : human(r, g, source));
  return g.pass ? 0 : 1;
}
