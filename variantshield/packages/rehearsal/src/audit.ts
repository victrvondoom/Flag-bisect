import type { IdentityEvaluation, PopulationIdentity } from "./engine.ts";
import type { ConditionJSON, EnvironmentDocument, RuleJSON } from "./types.ts";

export interface AuditFinding {
  key: string;
  check: string;
  severity: "high" | "medium" | "low" | "info";
  title: string;
  subject: string;
  affectedIdentities: number;
  reason: string;
  suggestion: string;
  /** `definitive`: follows from the document alone. `sample`: observed over the evaluated sample only — not a proof about all identities. */
  basis: "definitive" | "sample";
}

const NUMERIC_LOWER = new Set(["GREATER_THAN", "GREATER_THAN_INCLUSIVE"]);
const NUMERIC_UPPER = new Set(["LESS_THAN", "LESS_THAN_INCLUSIVE"]);

/** Within a single ALL rule, `x > a AND x < b` with a >= b can never match any identity. */
function contradictions(rules: RuleJSON[]): string[] {
  const out: string[] = [];
  for (const r of rules) {
    if (r.type === "ALL") {
      const byProp = new Map<string, ConditionJSON[]>();
      for (const c of r.conditions) if (c.property_) byProp.set(c.property_, [...(byProp.get(c.property_) ?? []), c]);
      for (const [p, cs] of byProp) {
        const lo = cs.filter((c) => NUMERIC_LOWER.has(c.operator)).map((c) => ({ v: Number(c.value), inc: c.operator.endsWith("INCLUSIVE") }));
        const hi = cs.filter((c) => NUMERIC_UPPER.has(c.operator)).map((c) => ({ v: Number(c.value), inc: c.operator.endsWith("INCLUSIVE") }));
        for (const l of lo) for (const h of hi) {
          if (Number.isFinite(l.v) && Number.isFinite(h.v) && (l.v > h.v || (l.v === h.v && !(l.inc && h.inc)))) out.push(`${p} must be ${l.inc ? "≥" : ">"} ${l.v} and ${h.inc ? "≤" : "<"} ${h.v}`);
        }
        const eqs = new Set(cs.filter((c) => c.operator === "EQUAL").map((c) => c.value));
        if (eqs.size > 1) out.push(`${p} must equal several different values (${[...eqs].join(", ")})`);
      }
    }
    out.push(...contradictions(r.rules));
  }
  return out;
}

export function auditTargeting(doc: EnvironmentDocument, pop: PopulationIdentity[], evals: IdentityEvaluation[]): AuditFinding[] {
  const f: AuditFinding[] = [];
  const n = pop.length;
  const members = new Map<number, number>();
  const wins = new Map<string, number>(); // `${segId}:${feature}` -> identities served by that override
  const defaultServed = new Map<string, number>();
  const values = new Map<string, Map<string, number>>();
  for (const e of evals) {
    for (const s of e.segments) members.set(s.id, (members.get(s.id) ?? 0) + 1);
    for (const d of Object.values(e.flags)) {
      if (d.source.kind === "segment_override") wins.set(`${d.source.segmentId}:${d.feature}`, (wins.get(`${d.source.segmentId}:${d.feature}`) ?? 0) + 1);
      if (d.source.kind === "environment_default") defaultServed.set(d.feature, (defaultServed.get(d.feature) ?? 0) + 1);
      const m = values.get(d.feature) ?? new Map<string, number>();
      const k = JSON.stringify([d.enabled, d.value]);
      m.set(k, (m.get(k) ?? 0) + 1);
      values.set(d.feature, m);
    }
  }
  const defaults = new Map(doc.feature_states.map((x) => [x.feature.name, x]));

  for (const s of doc.project.segments) {
    const c = contradictions(s.rules);
    for (const why of c) f.push({ key: `contradiction:${s.id}:${why}`, check: "contradictory_condition", severity: "high", title: `Contradictory rule in "${s.name}"`, subject: s.name, affectedIdentities: 0, reason: `No identity can satisfy: ${why}.`, suggestion: "Fix the bounds or split the rule into an ANY group.", basis: "definitive" });
    const m = members.get(s.id) ?? 0;
    if (m === 0 && c.length === 0) f.push({ key: `empty:${s.id}`, check: "segment_matches_none", severity: s.feature_states.length ? "medium" : "low", title: `Segment "${s.name}" matched no sampled identity`, subject: s.name, affectedIdentities: 0, reason: `0 of ${n} evaluated identities match. Its ${s.feature_states.length} override(s) have no observed effect.`, suggestion: "Check trait names/values against what the application actually sends.", basis: "sample" });
    if (m === n && n > 0) f.push({ key: `all:${s.id}`, check: "segment_matches_all", severity: "medium", title: `Segment "${s.name}" matched every sampled identity`, subject: s.name, affectedIdentities: n, reason: `All ${n} identities match; it behaves like an environment default.`, suggestion: "If intended, change the default instead; otherwise tighten the rule.", basis: "sample" });
    for (const fs of s.feature_states) {
      const d = defaults.get(fs.feature.name);
      const mvSame = JSON.stringify(fs.multivariate_feature_state_values ?? []) === JSON.stringify(d?.multivariate_feature_state_values ?? []);
      if (d && d.enabled === fs.enabled && JSON.stringify(d.feature_state_value) === JSON.stringify(fs.feature_state_value) && mvSame && !(fs.multivariate_feature_state_values?.length)) {
        f.push({ key: `redundant:${s.id}:${fs.feature.name}`, check: "override_equals_default", severity: "low", title: `"${s.name}" override on ${fs.feature.name} equals the default`, subject: `${s.name} → ${fs.feature.name}`, affectedIdentities: m, reason: "The override serves exactly what the environment default serves.", suggestion: "Remove the override, or set the value it was meant to serve.", basis: "definitive" });
      }
      const w = wins.get(`${s.id}:${fs.feature.name}`) ?? 0;
      if (m > 0 && w === 0) f.push({ key: `shadowed:${s.id}:${fs.feature.name}`, check: "override_shadowed", severity: "high", title: `"${s.name}" override on ${fs.feature.name} never wins`, subject: `${s.name} → ${fs.feature.name}`, affectedIdentities: m, reason: `${m} sampled identities are in "${s.name}" but a higher-priority override (or identity override) serves every one of them.`, suggestion: "Raise its priority or remove it.", basis: "sample" });
    }
  }
  for (const d of doc.feature_states) {
    const name = d.feature.name;
    if (n > 0 && (defaultServed.get(name) ?? 0) === 0) f.push({ key: `default-unreached:${name}`, check: "default_unreachable", severity: "medium", title: `Default for ${name} is served to nobody`, subject: name, affectedIdentities: 0, reason: `Overrides cover all ${n} evaluated identities, so changing the default would have no observed effect.`, suggestion: "Edit the covering override instead, or narrow it.", basis: "sample" });
    const vals = values.get(name);
    if (vals && vals.size === 1 && n > 1 && doc.project.segments.some((s) => s.feature_states.some((x) => x.feature.name === name))) f.push({ key: `single-value:${name}`, check: "single_value", severity: "low", title: `${name} resolves to one value for everyone`, subject: name, affectedIdentities: n, reason: "Targeting exists but every sampled identity gets the same result.", suggestion: "Remove the targeting or consider this flag for cleanup.", basis: "sample" });
    for (const holder of [d, ...doc.project.segments.flatMap((s) => s.feature_states.filter((x) => x.feature.name === name))]) {
      for (const mv of holder.multivariate_feature_state_values ?? []) {
        const v = mv.multivariate_feature_option.value;
        const seen = [...(vals?.keys() ?? [])].some((k) => JSON.stringify(JSON.parse(k)[1]) === JSON.stringify(v));
        if (!seen && n >= 200) f.push({ key: `variant-unreached:${name}:${String(v)}`, check: "variant_unreached", severity: mv.percentage_allocation > 0 ? "medium" : "low", title: `Variant ${JSON.stringify(v)} of ${name} reached nobody`, subject: name, affectedIdentities: 0, reason: `Allocation ${mv.percentage_allocation}% but no evaluated identity received it.`, suggestion: mv.percentage_allocation > 0 ? "Check that the state holding this split is actually reached." : "Remove the 0% variant or give it traffic.", basis: "sample" });
      }
    }
  }
  return f;
}
