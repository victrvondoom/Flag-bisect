import type { ConditionJSON, EnvironmentDocument, FeatureStateJSON, RuleJSON, SegmentJSON } from "./types.ts";

/** A proposed change is a list of explicit edit operations applied to a CLONE of the environment document. */
export type ProposalOp =
  | { op: "set_condition"; segment: string; property: string; operator?: string; value: string | number | boolean }
  | { op: "set_feature"; feature: string; enabled?: boolean; value?: unknown }
  | { op: "set_segment_override"; segment: string; feature: string; enabled?: boolean; value?: unknown; priority?: number }
  | { op: "remove_segment_override"; segment: string; feature: string }
  | { op: "set_override_priority"; segment: string; feature: string; priority: number }
  | { op: "set_multivariate"; feature: string; segment?: string; allocations: Record<string, number> }
  | { op: "set_identity_override"; identifier: string; feature: string; enabled: boolean; value?: unknown };

export interface Proposal { title?: string; ops: ProposalOp[] }

export class ProposalError extends Error {}

const OPS = new Set(["set_condition", "set_feature", "set_segment_override", "remove_segment_override", "set_override_priority", "set_multivariate", "set_identity_override"]);
const OPERATORS = new Set(["EQUAL", "NOT_EQUAL", "GREATER_THAN", "GREATER_THAN_INCLUSIVE", "LESS_THAN", "LESS_THAN_INCLUSIVE", "CONTAINS", "NOT_CONTAINS", "IN", "REGEX", "IS_SET", "IS_NOT_SET", "MODULO", "PERCENTAGE_SPLIT"]);

const NUMERIC_OPERATORS = new Set(["GREATER_THAN", "GREATER_THAN_INCLUSIVE", "LESS_THAN", "LESS_THAN_INCLUSIVE"]);
const isName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
const isScalar = (v: unknown): boolean => v === null || ["string", "number", "boolean"].includes(typeof v) && (typeof v !== "number" || Number.isFinite(v));
/** A Flagsmith feature-state value: scalar, or JSON-serialisable (remote config). Bounded so a proposal cannot be huge. */
const isValue = (v: unknown): boolean => isScalar(v) || (typeof v === "object" && JSON.stringify(v).length <= 10_000);

/** Validates every field of every op (authoritative: the API and CLI both call this; the dashboard does not need to). */
export function parseProposal(input: unknown): Proposal {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ProposalError("proposal must be an object with an `ops` array");
  const ops = (input as { ops?: unknown }).ops;
  if (!Array.isArray(ops) || ops.length === 0) throw new ProposalError("proposal.ops must be a non-empty array");
  if (ops.length > 200) throw new ProposalError("proposal.ops is limited to 200 operations");
  for (const [i, o] of ops.entries()) {
    const bad = (why: string): never => { throw new ProposalError(`ops[${i}]: ${why}`); };
    if (!o || typeof o !== "object" || Array.isArray(o) || !OPS.has((o as { op?: string }).op ?? "")) bad("unknown op");
    const op = o as Record<string, unknown>;
    const name = (k: string): void => { if (!isName(op[k])) bad(`${k} must be a non-empty string`); };
    const optBool = (k: string): void => { if (op[k] !== undefined && typeof op[k] !== "boolean") bad(`${k} must be true or false`); };
    const optValue = (k: string): void => { if (op[k] !== undefined && !isValue(op[k])) bad(`${k} must be a string, number, boolean, null or JSON value`); };
    const int = (k: string, optional: boolean): void => { if (op[k] === undefined && optional) return; if (!Number.isInteger(op[k]) || Math.abs(op[k] as number) > 1_000_000) bad(`${k} must be an integer`); };
    switch (op.op) {
      case "set_condition":
        name("segment"); name("property");
        if (op.operator !== undefined && !OPERATORS.has(String(op.operator))) bad(`unsupported operator ${String(op.operator)}`);
        if (!isScalar(op.value) || op.value === null) bad("value must be a string, number or boolean");
        break;
      case "set_feature": name("feature"); optBool("enabled"); optValue("value"); if (op.enabled === undefined && op.value === undefined) bad("set enabled and/or value"); break;
      case "set_segment_override": name("segment"); name("feature"); optBool("enabled"); optValue("value"); int("priority", true); break;
      case "remove_segment_override": name("segment"); name("feature"); break;
      case "set_override_priority": name("segment"); name("feature"); int("priority", false); break;
      case "set_identity_override": name("identifier"); name("feature"); if (typeof op.enabled !== "boolean") bad("enabled must be true or false"); optValue("value"); break;
      case "set_multivariate": {
        name("feature"); if (op.segment !== undefined) name("segment");
        const a = op.allocations;
        if (!a || typeof a !== "object" || Array.isArray(a) || Object.keys(a).length === 0) bad("allocations must be an object of option value → percentage");
        if (Object.values(a as object).some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)) bad("each allocation must be a number from 0 to 100");
        if ((Object.values(a as object) as number[]).reduce((t, v) => t + v, 0) > 100.0001) bad("allocations sum to more than 100%");
        break;
      }
    }
  }
  const title = (input as { title?: unknown }).title;
  return { title: typeof title === "string" ? title.slice(0, 200) : undefined, ops: ops as ProposalOp[] };
}

function findSegment(doc: EnvironmentDocument, name: string): SegmentJSON {
  const s = doc.project.segments.find((x) => x.name === name || String(x.id) === name);
  if (!s) throw new ProposalError(`segment not found: ${name}`);
  return s;
}
function findDefault(doc: EnvironmentDocument, name: string): FeatureStateJSON {
  const f = doc.feature_states.find((x) => x.feature.name === name);
  if (!f) throw new ProposalError(`feature not found: ${name}`);
  return f;
}
function walkConditions(rules: RuleJSON[], fn: (c: ConditionJSON) => void): void {
  for (const r of rules) { r.conditions.forEach(fn); walkConditions(r.rules, fn); }
}

/** Returns a modified deep clone. The input document is never mutated — a rehearsal is read-only by construction. */
export function applyProposal(doc: EnvironmentDocument, proposal: Proposal): EnvironmentDocument {
  const next = structuredClone(doc);
  for (const op of proposal.ops) {
    switch (op.op) {
      case "set_condition": {
        const seg = findSegment(next, op.segment);
        let hit = 0;
        walkConditions(seg.rules, (c) => {
          if (c.property_ === op.property && (op.operator === undefined || c.operator === op.operator)) {
            if (NUMERIC_OPERATORS.has(c.operator) && !Number.isFinite(Number(op.value))) throw new ProposalError(`${op.segment}: ${op.property} uses ${c.operator}, so the new value must be a number (got ${JSON.stringify(op.value)})`);
            c.value = String(op.value); hit++;
          }
        });
        if (hit === 0) throw new ProposalError(`segment ${op.segment} has no condition on ${op.property}${op.operator ? ` with ${op.operator}` : ""}`);
        break;
      }
      case "set_feature": {
        const fs = findDefault(next, op.feature);
        if (op.enabled !== undefined) fs.enabled = op.enabled;
        if (op.value !== undefined) fs.feature_state_value = op.value;
        break;
      }
      case "set_segment_override": {
        const seg = findSegment(next, op.segment);
        const base = findDefault(next, op.feature);
        let fs = seg.feature_states.find((x) => x.feature.name === op.feature);
        if (!fs) {
          const maxPriority = Math.max(-1, ...next.project.segments.flatMap((s) => s.feature_states.filter((x) => x.feature.name === op.feature).map((x) => x.feature_segment?.priority ?? 0)));
          fs = { feature: { ...base.feature }, enabled: base.enabled, feature_state_value: base.feature_state_value, feature_segment: { priority: op.priority ?? maxPriority + 1 }, multivariate_feature_state_values: [] };
          seg.feature_states.push(fs);
        }
        if (op.enabled !== undefined) fs.enabled = op.enabled;
        if (op.value !== undefined) fs.feature_state_value = op.value;
        if (op.priority !== undefined) fs.feature_segment = { priority: op.priority };
        break;
      }
      case "remove_segment_override": {
        const seg = findSegment(next, op.segment);
        const before = seg.feature_states.length;
        seg.feature_states = seg.feature_states.filter((x) => x.feature.name !== op.feature);
        if (seg.feature_states.length === before) throw new ProposalError(`segment ${op.segment} has no override for ${op.feature}`);
        break;
      }
      case "set_override_priority": {
        const fs = findSegment(next, op.segment).feature_states.find((x) => x.feature.name === op.feature);
        if (!fs) throw new ProposalError(`segment ${op.segment} has no override for ${op.feature}`);
        fs.feature_segment = { priority: op.priority };
        break;
      }
      case "set_multivariate": {
        const fs = op.segment ? findSegment(next, op.segment).feature_states.find((x) => x.feature.name === op.feature) : findDefault(next, op.feature);
        if (!fs) throw new ProposalError(`no feature state for ${op.feature}${op.segment ? ` in ${op.segment}` : ""}`);
        const mv = fs.multivariate_feature_state_values ?? [];
        for (const [value, pct] of Object.entries(op.allocations)) {
          const v = mv.find((m) => String(m.multivariate_feature_option.value) === value);
          if (!v) throw new ProposalError(`${op.feature} has no multivariate option "${value}"`);
          v.percentage_allocation = pct;
        }
        // the remainder (100 - Σ) is the control value; options together may not exceed 100%
        const total = mv.reduce((sum, m) => sum + m.percentage_allocation, 0);
        if (total > 100.0001) throw new ProposalError(`${op.feature}${op.segment ? ` (${op.segment})` : ""}: variant allocations would total ${total}% (at most 100%)`);
        break;
      }
      case "set_identity_override": {
        const base = findDefault(next, op.feature);
        next.identity_overrides ??= [];
        let o = next.identity_overrides.find((x) => x.identifier === op.identifier);
        if (!o) { o = { identifier: op.identifier, identity_features: [] }; next.identity_overrides.push(o); }
        o.identity_features = (o.identity_features ?? []).filter((x) => x.feature.name !== op.feature);
        o.identity_features.push({ feature: { ...base.feature }, enabled: op.enabled, feature_state_value: op.value ?? base.feature_state_value, multivariate_feature_state_values: [] });
        break;
      }
    }
  }
  return next;
}

export function describeOp(op: ProposalOp, doc: EnvironmentDocument): string {
  switch (op.op) {
    case "set_condition": {
      let old: string | null = null;
      try { walkConditions(findSegment(doc, op.segment).rules, (c) => { if (c.property_ === op.property && (op.operator === undefined || c.operator === op.operator)) old = c.value; }); } catch { /* described below */ }
      return `${op.segment}: ${op.property} threshold ${old ?? "?"} → ${String(op.value)}`;
    }
    case "set_feature": return `${op.feature} default: ${[op.enabled !== undefined ? `enabled=${op.enabled}` : "", op.value !== undefined ? `value=${JSON.stringify(op.value)}` : ""].filter(Boolean).join(", ")}`;
    case "set_segment_override": return `${op.segment} override on ${op.feature}`;
    case "remove_segment_override": return `remove ${op.segment} override on ${op.feature}`;
    case "set_override_priority": return `${op.segment} override on ${op.feature} → priority ${op.priority}`;
    case "set_multivariate": return `${op.feature}${op.segment ? ` (${op.segment})` : ""} split ${JSON.stringify(op.allocations)}`;
    case "set_identity_override": return `identity override ${op.identifier} on ${op.feature}`;
  }
}
