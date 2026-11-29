import { compileEnvironment, evaluateIdentity, ENGINE_VERSION, type FlagDecision, type IdentityEvaluation, type PopulationIdentity, type WinningSource } from "./engine.ts";
import { applyProposal, describeOp, type Proposal } from "./proposal.ts";
import { auditTargeting, type AuditFinding } from "./audit.ts";
import { diffAtlas, type AtlasDiff } from "./atlas.ts";
import { createHash } from "node:crypto";
import type { EnvironmentDocument, FeatureStateJSON } from "./types.ts";

export type CauseKind =
  | "left_segment" | "entered_segment" | "priority_changed" | "override_value_changed"
  | "default_value_changed" | "multivariate_reassigned" | "identity_override_changed" | "unknown";

export interface FlagChange {
  feature: string;
  before: { enabled: boolean; value: unknown; source: WinningSource };
  after: { enabled: boolean; value: unknown; source: WinningSource };
  cause: CauseKind;
  reason: string;
}

export interface ChangedIdentity {
  identifier: string;
  traits: PopulationIdentity["traits"];
  segmentsBefore: string[];
  segmentsAfter: string[];
  changes: FlagChange[];
}

export interface PointRecord {
  /** index into the population; compact form for the 3D view */
  i: number;
  id: string;
  ltv: number;
  orders: number;
  country: string;
  plan: string;
  state: "unchanged" | "changed" | "gained" | "lost";
  causes: CauseKind[];
}

export interface RehearsalReport {
  kind: "impact-rehearsal";
  version: 1;
  engine: { name: "flagsmith-nodejs flag engine"; version: string };
  population: { kind: string; size: number; seed: number | null };
  proposal: { title: string | null; ops: string[]; hash: string };
  environment: { id: number; name: string | null; baselineHash: string };
  totals: {
    evaluated: number; changed: number; unchanged: number;
    gainedSegment: number; lostSegment: number; flagValueChanges: number;
    blastRadiusPct: number;
  };
  byFeature: Record<string, { changed: number; enabledToDisabled: number; disabledToEnabled: number; valueChanged: number }>;
  bySegment: Record<string, { before: number; after: number; gained: number; lost: number }>;
  causes: Record<CauseKind, number>;
  mainCause: string | null;
  audit: { baseline: AuditFinding[]; proposed: AuditFinding[]; introduced: AuditFinding[] };
  atlas: AtlasDiff;
  changedIdentities: ChangedIdentity[];
  points: PointRecord[];
  mutatedLiveEnvironment: false;
}

export const hashJson = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");

const same = (a: FlagDecision | undefined, b: FlagDecision | undefined): boolean =>
  !!a && !!b && a.enabled === b.enabled && JSON.stringify(a.value) === JSON.stringify(b.value);

const srcLabel = (s: WinningSource): string =>
  s.kind === "segment_override" ? `segment "${s.segmentName}" override` : s.kind === "identity_override" ? "identity override" : s.kind === "environment_default" ? "environment default" : "unknown source";

function explain(feature: string, b: FlagDecision, a: FlagDecision, segBefore: Set<string>, segAfter: Set<string>, opsText: string[]): { cause: CauseKind; reason: string } {
  const bs = b.source, as = a.source;
  const relatedOp = (seg: string): string => { const o = opsText.find((t) => t.startsWith(`${seg}:`)); return o ? ` because ${o.slice(seg.length + 2)}` : ""; };
  if (bs.kind === "identity_override" || as.kind === "identity_override") return { cause: "identity_override_changed", reason: `Identity override on ${feature} ${as.kind === "identity_override" ? "now applies" : "no longer applies"}` };
  if (bs.kind === "segment_override" && !segAfter.has(bs.segmentName)) return { cause: "left_segment", reason: `Left segment "${bs.segmentName}"${relatedOp(bs.segmentName)}; now served by ${srcLabel(as)}` };
  if (as.kind === "segment_override" && !segBefore.has(as.segmentName)) return { cause: "entered_segment", reason: `Entered segment "${as.segmentName}"${relatedOp(as.segmentName)}; previously served by ${srcLabel(bs)}` };
  if (bs.kind === "segment_override" && as.kind === "segment_override" && bs.segmentId !== as.segmentId) return { cause: "priority_changed", reason: `Still in both segments, but "${as.segmentName}" now outranks "${bs.segmentName}" (priority ${as.priority} vs ${bs.priority})` };
  if (bs.kind === "segment_override" && as.kind !== "segment_override") return { cause: "override_value_changed", reason: `Segment "${bs.segmentName}" override on ${feature} was removed; now served by ${srcLabel(as)}` };
  if (bs.kind === as.kind && (a.multivariate || b.multivariate) && b.enabled === a.enabled) return { cause: "multivariate_reassigned", reason: `Multivariate split on ${srcLabel(as)} changed: ${JSON.stringify(b.value)} → ${JSON.stringify(a.value)}` };
  if (as.kind === "environment_default" && bs.kind === "environment_default") return { cause: "default_value_changed", reason: `Environment default for ${feature} changed (${b.enabled ? "on" : "off"} ${JSON.stringify(b.value)} → ${a.enabled ? "on" : "off"} ${JSON.stringify(a.value)})` };
  if (as.kind === "segment_override" && bs.kind === "segment_override") return { cause: "override_value_changed", reason: `Segment "${as.segmentName}" override on ${feature} changed value` };
  return { cause: "unknown", reason: "The engine returned a different value but the cause could not be attributed from the evaluation path" };
}

export interface RehearseOptions { population: PopulationIdentity[]; populationKind?: string; seed?: number | null; keepIdentities?: number }

/**
 * The engine hashes `django_id || featurestate_uuid` to place an identity in a multivariate split, and invents a random
 * UUID when both are missing. Real Flagsmith documents always carry them; for documents that don't (hand-written or
 * sanitized fixtures) we assign stable ones derived from position, so baseline and proposal place identities identically.
 */
export function pinFeatureStateIds(doc: EnvironmentDocument): { doc: EnvironmentDocument; pinned: number } {
  const out = structuredClone(doc);
  let pinned = 0;
  const pin = (fs: FeatureStateJSON, where: string): void => {
    if (fs.django_id == null && !fs.featurestate_uuid) {
      const h = createHash("sha256").update(`${out.id}:${where}:${fs.feature.id}`).digest("hex");
      fs.featurestate_uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
      pinned++;
    }
  };
  out.feature_states.forEach((fs) => pin(fs, "env"));
  out.project.segments.forEach((s) => s.feature_states.forEach((fs) => pin(fs, `seg${s.id}`)));
  return { doc: out, pinned };
}

export function rehearse(inputDoc: EnvironmentDocument, proposal: Proposal, opts: RehearseOptions): RehearsalReport {
  const frozen = JSON.stringify(inputDoc);
  const { doc: baselineDoc } = pinFeatureStateIds(inputDoc);
  const proposedDoc = pinFeatureStateIds(applyProposal(baselineDoc, proposal)).doc;
  const base = compileEnvironment(baselineDoc);
  const next = compileEnvironment(proposedDoc);
  const opsText = proposal.ops.map((o) => describeOp(o, baselineDoc));
  const pop = opts.population;
  const baseEvals: IdentityEvaluation[] = [];
  const nextEvals: IdentityEvaluation[] = [];

  const byFeature: RehearsalReport["byFeature"] = {};
  const bySegment: RehearsalReport["bySegment"] = {};
  for (const s of new Set([...baselineDoc.project.segments, ...proposedDoc.project.segments].map((s) => s.name))) bySegment[s] = { before: 0, after: 0, gained: 0, lost: 0 };
  const causes = Object.fromEntries(["left_segment", "entered_segment", "priority_changed", "override_value_changed", "default_value_changed", "multivariate_reassigned", "identity_override_changed", "unknown"].map((k) => [k, 0])) as Record<CauseKind, number>;
  const changedIdentities: ChangedIdentity[] = [];
  const points: PointRecord[] = [];
  let gainedSegment = 0, lostSegment = 0, flagValueChanges = 0;

  pop.forEach((who, i) => {
    const b = evaluateIdentity(base, who);
    const a = evaluateIdentity(next, who);
    baseEvals.push(b); nextEvals.push(a);
    const sb = new Set(b.segments.map((s) => s.name)), sa = new Set(a.segments.map((s) => s.name));
    let gained = false, lost = false;
    for (const s of sb) { bySegment[s]!.before++; if (!sa.has(s)) { bySegment[s]!.lost++; lost = true; } }
    for (const s of sa) { bySegment[s]!.after++; if (!sb.has(s)) { bySegment[s]!.gained++; gained = true; } }
    if (gained) gainedSegment++;
    if (lost) lostSegment++;
    const changes: FlagChange[] = [];
    for (const f of new Set([...Object.keys(b.flags), ...Object.keys(a.flags)])) {
      const fb = b.flags[f], fa = a.flags[f];
      if (same(fb, fa) || !fb || !fa) continue;
      const { cause, reason } = explain(f, fb, fa, sb, sa, opsText);
      changes.push({ feature: f, before: { enabled: fb.enabled, value: fb.value, source: fb.source }, after: { enabled: fa.enabled, value: fa.value, source: fa.source }, cause, reason });
      const bf = (byFeature[f] ??= { changed: 0, enabledToDisabled: 0, disabledToEnabled: 0, valueChanged: 0 });
      bf.changed++;
      if (fb.enabled && !fa.enabled) bf.enabledToDisabled++; else if (!fb.enabled && fa.enabled) bf.disabledToEnabled++; else bf.valueChanged++;
      causes[cause]++;
      flagValueChanges++;
    }
    const t = who.traits;
    points.push({
      i, id: who.identifier, ltv: Number(t.lifetime_value ?? 0), orders: Number(t.order_count ?? 0), country: String(t.country ?? "?"), plan: String(t.plan ?? "?"),
      state: changes.length === 0 ? "unchanged" : lost && !gained ? "lost" : gained && !lost ? "gained" : "changed",
      causes: [...new Set(changes.map((c) => c.cause))],
    });
    if (changes.length > 0) changedIdentities.push({ identifier: who.identifier, traits: who.traits, segmentsBefore: [...sb], segmentsAfter: [...sa], changes });
  });

  if (JSON.stringify(inputDoc) !== frozen) throw new Error("internal: baseline document was mutated during rehearsal");
  const changed = changedIdentities.length;
  const topCause = (Object.entries(causes) as [CauseKind, number][]).sort((x, y) => y[1] - x[1])[0];
  const auditBase = auditTargeting(baselineDoc, pop, baseEvals);
  const auditNext = auditTargeting(proposedDoc, pop, nextEvals);
  const baseKeys = new Set(auditBase.map((f) => f.key));
  const keep = opts.keepIdentities ?? 2000;
  return {
    kind: "impact-rehearsal",
    version: 1,
    engine: { name: "flagsmith-nodejs flag engine", version: ENGINE_VERSION },
    population: { kind: opts.populationKind ?? "synthetic", size: pop.length, seed: opts.seed ?? null },
    proposal: { title: proposal.title ?? null, ops: opsText, hash: hashJson(proposal) },
    environment: { id: inputDoc.id, name: inputDoc.name ?? null, baselineHash: hashJson(inputDoc) },
    totals: { evaluated: pop.length, changed, unchanged: pop.length - changed, gainedSegment, lostSegment, flagValueChanges, blastRadiusPct: pop.length ? Math.round((changed / pop.length) * 10000) / 100 : 0 },
    byFeature, bySegment, causes,
    mainCause: topCause && topCause[1] > 0 ? `${topCause[0]} (${topCause[1]} flag decisions)` : null,
    audit: { baseline: auditBase, proposed: auditNext, introduced: auditNext.filter((f) => !baseKeys.has(f.key)) },
    atlas: diffAtlas(pop, baseEvals, nextEvals),
    changedIdentities: changedIdentities.slice(0, keep),
    points,
    mutatedLiveEnvironment: false,
  };
}

export interface GateResult { pass: boolean; reasons: string[]; recommendation: "SHIP" | "REVIEW" | "BLOCK" }

export function gate(r: RehearsalReport, maxBlast: number, strict = false, maxNovelPairs: number | null = null): GateResult {
  const reasons: string[] = [];
  if (maxNovelPairs !== null && r.atlas.novelPairs.length > maxNovelPairs) reasons.push(`${r.atlas.novelPairs.length} never-served flag-state pair(s) exceed --max-novel-pairs ${maxNovelPairs} (${r.atlas.identitiesOnNovelPairs} identities would receive one)`);
  if (r.totals.blastRadiusPct > maxBlast) reasons.push(`blast radius ${r.totals.blastRadiusPct}% exceeds --max-blast ${maxBlast}%`);
  const high = r.audit.introduced.filter((f) => f.severity === "high");
  if (strict && high.length > 0) reasons.push(`${high.length} new high-severity targeting finding(s): ${high.map((f) => f.title).join("; ")}`);
  const pass = reasons.length === 0;
  const recommendation = !pass ? "BLOCK" : r.totals.changed > 0 || r.audit.introduced.length > 0 || r.atlas.novelPairs.length > 0 ? "REVIEW" : "SHIP";
  return { pass, reasons, recommendation };
}
