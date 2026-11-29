import { test } from "node:test";
import assert from "node:assert/strict";
import { applyProposal, auditTargeting, compileEnvironment, demoEnvironment, demoProposals, evaluateIdentity, gate, generatePopulation, parseProposal, rehearse, ProposalError, BOUNDARY_VALUES } from "./index.ts";
import type { Proposal } from "./index.ts";

const pop = generatePopulation();

test("population is deterministic, 5004 by default, synthetic-labelled and contains threshold boundaries", () => {
  assert.equal(pop.length, 5004);
  assert.deepEqual(generatePopulation(), pop);
  assert.ok(pop.every((p) => p.identifier.startsWith("synthetic-")));
  const ltvs = new Set(pop.map((p) => p.traits.lifetime_value));
  for (const b of BOUNDARY_VALUES) for (const v of [b - 1, b, b + 1]) assert.ok(ltvs.has(v), `missing boundary ${v}`);
  assert.throws(() => generatePopulation(0));
});

test("same identities evaluated twice against an unchanged document yield zero diff", () => {
  const r = rehearse(demoEnvironment(), { ops: [{ op: "set_feature", feature: "vip_checkout", value: "standard" }] }, { population: pop });
  assert.equal(r.totals.changed, 0);
  assert.equal(r.totals.blastRadiusPct, 0);
});

test("rehearsal never mutates the input document", () => {
  const doc = demoEnvironment();
  const before = JSON.stringify(doc);
  rehearse(doc, demoProposals["vip-threshold"]!, { population: pop.slice(0, 300) });
  assert.equal(JSON.stringify(doc), before);
});

test("VIP threshold 1000 → 1500: exactly the identities in (1000, 1500] leave VIP; boundaries handled", () => {
  const r = rehearse(demoEnvironment(), demoProposals["vip-threshold"]!, { population: pop });
  const expectedLost = pop.filter((p) => Number(p.traits.lifetime_value) > 1000 && Number(p.traits.lifetime_value) <= 1500).length;
  assert.equal(r.bySegment.VIP!.lost, expectedLost);
  assert.equal(r.bySegment.VIP!.gained, 0);
  const byId = new Map(r.points.map((p) => [p.id, p]));
  const at = (v: number) => pop.find((p) => p.traits.lifetime_value === v)!.identifier;
  // 1000 was never VIP (strict >), 1500 leaves, 1501 stays
  assert.ok(r.changedIdentities.every((c) => c.identifier !== at(1000)));
  assert.ok(r.changedIdentities.every((c) => c.identifier !== at(1501)));
  assert.equal(r.totals.blastRadiusPct, Math.round((r.totals.changed / 5004) * 10000) / 100);
  assert.equal(r.totals.changed + r.totals.unchanged, 5004);
  // every reported change is explained, and explained by leaving VIP
  for (const c of r.changedIdentities) for (const ch of c.changes) {
    assert.equal(ch.cause, "left_segment");
    assert.match(ch.reason, /Left segment "VIP" because lifetime_value threshold 1000 → 1500/);
  }
  assert.ok(byId.size === 5004);
});

test("reported values are exactly what the Flagsmith engine returns for the proposed document", () => {
  const p = demoProposals["vip-threshold"]!;
  const r = rehearse(demoEnvironment(), p, { population: pop });
  const env = compileEnvironment(applyProposal(demoEnvironment(), p));
  for (const c of r.changedIdentities.slice(0, 50)) {
    const who = pop.find((x) => x.identifier === c.identifier)!;
    const e = evaluateIdentity(env, who);
    for (const ch of c.changes) assert.deepEqual(e.flags[ch.feature]!.value, ch.after.value);
  }
});

test("priority change is attributed to priority, not membership", () => {
  const r = rehearse(demoEnvironment(), demoProposals["priority-swap"]!, { population: pop });
  assert.ok(r.totals.changed > 0);
  assert.equal(r.totals.gainedSegment + r.totals.lostSegment, 0);
  for (const c of r.changedIdentities) {
    assert.equal(c.traits.plan, "enterprise");
    assert.ok(c.changes.every((ch) => ch.cause === "priority_changed"));
  }
});

test("multivariate rollout to 100% moves only the control arm", () => {
  const r = rehearse(demoEnvironment(), demoProposals["cta-winner"]!, { population: pop });
  for (const c of r.changedIdentities) {
    const ch = c.changes[0]!;
    assert.equal(ch.before.value, "Complete order");
    assert.equal(ch.after.value, "Pay now — encrypted checkout");
    assert.equal(ch.cause, "multivariate_reassigned");
  }
  // roughly the 50% that were in control
  assert.ok(r.totals.blastRadiusPct > 40 && r.totals.blastRadiusPct < 60);
});

test("identity override shadows segments and is attributed as such", () => {
  const target = pop.find((p) => Number(p.traits.lifetime_value) > 2000 && p.traits.plan !== "enterprise")!;
  const prop: Proposal = { ops: [{ op: "set_identity_override", identifier: target.identifier, feature: "vip_checkout", enabled: false, value: "blocked" }] };
  const r = rehearse(demoEnvironment(), prop, { population: pop });
  assert.equal(r.totals.changed, 1);
  assert.equal(r.changedIdentities[0]!.changes[0]!.cause, "identity_override_changed");
});

test("audit finds the planted defects and labels sample vs definitive evidence", () => {
  const doc = demoEnvironment();
  const env = compileEnvironment(doc);
  const f = auditTargeting(doc, pop, pop.map((p) => evaluateIdentity(env, p)));
  const by = (check: string) => f.filter((x) => x.check === check);
  assert.equal(by("contradictory_condition")[0]?.subject, "Legacy APAC whales");
  assert.equal(by("contradictory_condition")[0]?.basis, "definitive");
  assert.ok(by("default_unreachable").some((x) => x.subject === "beta_invite" && x.basis === "sample"));
  assert.ok(by("override_equals_default").some((x) => x.subject === "Repeat buyers → free_shipping_min"));
  assert.ok(by("variant_unreached").some((x) => x.title.includes("Buy with one tap")));
  assert.ok(by("segment_matches_all").some((x) => x.subject === "All customers"));
  // the contradictory segment is reported once, not also as "matched nobody"
  assert.equal(by("segment_matches_none").filter((x) => x.subject === "Legacy APAC whales").length, 0);
});

test("shadowed override detected when a higher-priority override serves all members", () => {
  const doc = applyProposal(demoEnvironment(), { ops: [{ op: "set_override_priority", segment: "All customers", feature: "beta_invite", priority: -5 }] });
  const env = compileEnvironment(doc);
  const f = auditTargeting(doc, pop, pop.map((p) => evaluateIdentity(env, p)));
  assert.ok(f.some((x) => x.check === "override_shadowed" && x.subject === "Beta testers → beta_invite"));
});

test("gate: blast threshold and strict audit", () => {
  const r = rehearse(demoEnvironment(), demoProposals["vip-threshold"]!, { population: pop });
  assert.equal(gate(r, 15).pass, true);
  assert.equal(gate(r, 15).recommendation, "REVIEW");
  assert.equal(gate(r, 5).pass, false);
  const bad = rehearse(demoEnvironment(), { ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", value: 1000 }, { op: "set_override_priority", segment: "All customers", feature: "beta_invite", priority: -5 }] }, { population: pop });
  assert.equal(gate(bad, 100, true).pass, false);
  assert.equal(gate(bad, 100, false).pass, true);
});

test("proposal validation rejects bad input", () => {
  assert.throws(() => parseProposal({}), ProposalError);
  assert.throws(() => parseProposal({ ops: [{ op: "drop_table" }] }), ProposalError);
  assert.throws(() => parseProposal({ ops: [{ op: "set_condition", segment: "VIP", property: "x", operator: "EVAL", value: 1 }] }), ProposalError);
  assert.throws(() => parseProposal({ ops: [{ op: "set_multivariate", feature: "checkout_cta", allocations: { a: 80, b: 40 } }] }), ProposalError);
  assert.throws(() => applyProposal(demoEnvironment(), { ops: [{ op: "set_condition", segment: "Nope", property: "x", value: 1 }] }), ProposalError);
  assert.throws(() => applyProposal(demoEnvironment(), { ops: [{ op: "set_condition", segment: "VIP", property: "country", value: 1 }] }), ProposalError);
});

test("5004-identity rehearsal completes quickly", () => {
  const t = performance.now();
  rehearse(demoEnvironment(), demoProposals["vip-threshold"]!, { population: pop });
  assert.ok(performance.now() - t < 5000);
});

test("atlas: an unchanged document introduces no new combinations or pairs", () => {
  const r = rehearse(demoEnvironment(), { ops: [{ op: "set_feature", feature: "vip_checkout", value: "standard" }] }, { population: pop });
  assert.equal(r.atlas.novelPairs.length, 0);
  assert.equal(r.atlas.novelCombinations.length, 0);
  assert.equal(r.atlas.baseline.combinations, r.atlas.proposed.combinations);
});

test("atlas: priority swap serves a never-before-seen pair, and every counted identity really receives it", () => {
  const p = demoProposals["priority-swap"]!;
  const r = rehearse(demoEnvironment(), p, { population: pop });
  const pair = r.atlas.novelPairs.find((x) => x.a.feature === "free_shipping_min" && x.b.feature === "vip_checkout");
  assert.ok(pair, "expected free_shipping_min + vip_checkout to be a new pair");
  assert.equal(pair.a.state, "on:0");
  assert.equal(pair.b.state, 'on:"express"');
  // verify against the engine directly: count identities served exactly this pair before and after
  const count = (doc: ReturnType<typeof demoEnvironment>) => { const env = compileEnvironment(doc); return pop.filter((who) => { const f = evaluateIdentity(env, who).flags; return f.free_shipping_min!.enabled && f.free_shipping_min!.value === 0 && f.vip_checkout!.enabled && f.vip_checkout!.value === "express"; }).length; };
  assert.equal(count(demoEnvironment()), 0);
  assert.equal(count(applyProposal(demoEnvironment(), p)), pair.identities);
  assert.ok(r.atlas.identitiesOnNovelPairs >= pair.identities);
  assert.equal(gate(r, 100, false, 0).pass, false);
  assert.equal(gate(r, 100, false, null).recommendation, "REVIEW");
});

test("atlas: a 100% multivariate rollout removes combinations without adding pairs", () => {
  const r = rehearse(demoEnvironment(), demoProposals["cta-winner"]!, { population: pop });
  assert.equal(r.atlas.novelPairs.length, 0);
  assert.ok(r.atlas.proposed.combinations < r.atlas.baseline.combinations);
  assert.ok(r.atlas.vanishedCombinations.every((c) => c.states.some((s) => s.feature === "checkout_cta" && s.state.includes("Complete order"))));
});

// ---- regressions from the audit rounds ----
test("regression D1: with hide_disabled_flags, switching a flag off still counts every affected identity", () => {
  const doc = demoEnvironment(); doc.project.hide_disabled_flags = true;
  const r = rehearse(doc, { ops: [{ op: "set_feature", feature: "free_shipping_min", enabled: false }] }, { population: pop });
  const env = compileEnvironment(demoEnvironment());
  const servedByDefault = pop.filter((p) => evaluateIdentity(env, p).flags.free_shipping_min!.source.kind === "environment_default").length;
  assert.ok(servedByDefault > 0);
  assert.equal(r.byFeature.free_shipping_min!.enabledToDisabled, servedByDefault);
});

test("regression D2: multivariate allocations may not exceed 100% after the change", () => {
  assert.throws(() => applyProposal(demoEnvironment(), { ops: [{ op: "set_multivariate", feature: "checkout_cta", allocations: { "Buy with one tap": 80 } }] }), /total 130%/);
  assert.doesNotThrow(() => applyProposal(demoEnvironment(), { ops: [{ op: "set_multivariate", feature: "checkout_cta", allocations: { "Buy with one tap": 50 } }] }));
});

test("regression D3: a numeric operator rejects a non-numeric threshold", () => {
  assert.throws(() => applyProposal(demoEnvironment(), { ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", value: "abc" }] }), /must be a number/);
  assert.doesNotThrow(() => applyProposal(demoEnvironment(), { ops: [{ op: "set_condition", segment: "Enterprise", property: "plan", value: "pro" }] }));
});

test("regression D4: every op field is type-checked", () => {
  const bad: unknown[] = [
    { op: "set_feature", feature: 5, enabled: true }, { op: "set_feature", feature: "x" }, { op: "set_condition", segment: "VIP" },
    { op: "set_condition", segment: "VIP", property: "p", value: null }, { op: "set_override_priority", segment: "VIP", feature: "f", priority: "high" },
    { op: "set_override_priority", segment: "VIP", feature: "f", priority: 1.5 }, { op: "set_identity_override", identifier: "", feature: "f", enabled: true },
    { op: "set_identity_override", identifier: "u", feature: "f", enabled: "yes" }, { op: "set_multivariate", feature: "f", allocations: [] },
    { op: "set_multivariate", feature: "f", allocations: { a: 101 } }, { op: "set_feature", feature: "f", value: Number.NaN }, [], null,
  ];
  for (const b of bad) assert.throws(() => parseProposal({ ops: [b] }), ProposalError, JSON.stringify(b));
  assert.throws(() => parseProposal([]), ProposalError);
  assert.doesNotThrow(() => parseProposal({ ops: [{ op: "set_feature", feature: "f", value: { tiers: [1, 2] } }] }));
});

test("property: rehearsing the identity proposal (re-setting current values) never changes anyone, across many thresholds", () => {
  for (const v of [0, 1, 999, 1000, 1001, 1500, 20000, 99999]) {
    const r = rehearse(demoEnvironment(), { ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", value: v }] }, { population: pop });
    const expectedLost = pop.filter((p) => { const x = Number(p.traits.lifetime_value); return x > 1000 && !(x > v); }).length;
    const expectedGained = pop.filter((p) => { const x = Number(p.traits.lifetime_value); return !(x > 1000) && x > v; }).length;
    assert.equal(r.bySegment.VIP!.lost, expectedLost, `lost at ${v}`);
    assert.equal(r.bySegment.VIP!.gained, expectedGained, `gained at ${v}`);
    if (v === 1000) assert.equal(r.totals.changed, 0);
  }
});
