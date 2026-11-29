/**
 * Live check: Rehearsal's prediction vs what Flagsmith actually serves.
 *
 * Against a LOCAL, DISPOSABLE Flagsmith (it changes the "VIP" segment, then restores it). It:
 *   1. sets VIP to lifetime_value > 1000 and reads the environment document with the server key;
 *   2. rehearses "VIP > 1500" in process (nothing written) → the predicted set of changing identities;
 *   3. asks the Flagsmith server to evaluate all 5,004 identities (transient: nothing stored);
 *   4. applies VIP > 1500 in Flagsmith, evaluates all 5,004 again, and compares the actual changed set with the prediction;
 *   5. restores VIP > 1000.
 * Needs: FLAGSMITH_URL, FLAGSMITH_SERVER_KEY, FLAGSMITH_ENVIRONMENT_KEY (client key), FLAGSMITH_ADMIN_API_KEY,
 * and a project with a "VIP" segment on lifetime_value. Exit 0 only if prediction == reality.
 */
import { generatePopulation, rehearse, parseProposal } from "../packages/rehearsal/src/index.ts";
import { FlagsmithClient } from "../packages/flagsmith-adapter/src/index.ts";
import type { EnvironmentDocument } from "../packages/rehearsal/src/index.ts";
const B = process.env.FLAGSMITH_URL!, SER = process.env.FLAGSMITH_SERVER_KEY!, CLIENT = process.env.FLAGSMITH_ENVIRONMENT_KEY!, ADMIN = process.env.FLAGSMITH_ADMIN_API_KEY!;
const pop = generatePopulation();
const serverFlags = async () => {
  const out = new Map<string, string>(); let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (i < pop.length) { const who = pop[i++]!;
    let r: Response | null = null;
    for (let attempt = 0; attempt < 5 && !r; attempt++) { try { r = await fetch(`${B}/api/v1/identities/`, { method: "POST", headers: { "X-Environment-Key": CLIENT, "content-type": "application/json" }, body: JSON.stringify({ identifier: who.identifier, transient: true, traits: Object.entries(who.traits).map(([trait_key, trait_value]) => ({ trait_key, trait_value })) }) }); } catch { await new Promise((z) => setTimeout(z, 300 * (attempt + 1))); } }
    if (!r || !r.ok) throw new Error(`Flagsmith ${r?.status ?? "unreachable"}`);
    const f = ((await r.json()) as { flags: { feature: { name: string }; enabled: boolean; feature_state_value: unknown }[] }).flags.map((x) => `${x.feature.name}=${x.enabled}:${x.feature_state_value}`).sort().join("|");
    out.set(who.identifier, f); } }));
  return out;
};
const H0 = { Authorization: `Api-Key ${ADMIN}`, "content-type": "application/json" };
{ const project = ((await (await fetch(`${B}/api/v1/environments/${CLIENT}/`, { headers: H0 })).json()) as { project: number }).project;
  const v = ((await (await fetch(`${B}/api/v1/projects/${project}/segments/`, { headers: H0 })).json()) as { results: { id: number; name: string }[] }).results.find((x) => x.name === "VIP")!;
  const r = await fetch(`${B}/api/v1/projects/${project}/segments/${v.id}/`, { method: "PUT", headers: H0, body: JSON.stringify({ name: "VIP", project, rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [{ property: "lifetime_value", operator: "GREATER_THAN", value: "1000" }] }], conditions: [] }] }) });
  console.log("baseline restored (VIP > 1000):", r.status); await new Promise((z) => setTimeout(z, 2000)); }
const doc = (await new FlagsmithClient({ baseUrl: B, environmentKey: SER }).getEnvironmentDocument(SER)) as unknown as EnvironmentDocument;
const t0 = Date.now();
const predicted = new Set(rehearse(doc, parseProposal({ ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", operator: "GREATER_THAN", value: 1500 }] }), { population: pop, keepIdentities: 100000 }).changedIdentities.map((c) => c.identifier));
console.log(`prediction: ${predicted.size} identities will change (rehearsal took ${Date.now() - t0} ms, nothing written)`);
const before = await serverFlags();
// make the real change in the isolated local Flagsmith
const H = { Authorization: `Api-Key ${ADMIN}`, "content-type": "application/json" };
const project = ((await (await fetch(`${B}/api/v1/environments/${CLIENT}/`, { headers: H })).json()) as { project: number }).project;
const segs = ((await (await fetch(`${B}/api/v1/projects/${project}/segments/`, { headers: H })).json()) as { results: { id: number; name: string }[] }).results;
const vip = segs.find((s) => s.name === "VIP")!;
const put = await fetch(`${B}/api/v1/projects/${project}/segments/${vip.id}/`, { method: "PUT", headers: H, body: JSON.stringify({ name: "VIP", project, rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [{ property: "lifetime_value", operator: "GREATER_THAN", value: "1500" }] }], conditions: [] }] }) });
console.log("applied in Flagsmith:", put.status);
await new Promise((r) => setTimeout(r, 2000));
const after = await serverFlags();
const actual = new Set([...before.keys()].filter((k) => before.get(k) !== after.get(k)));
const missed = [...actual].filter((x) => !predicted.has(x)), extra = [...predicted].filter((x) => !actual.has(x));
console.log(`reality: ${actual.size} identities changed per Flagsmith's own evaluation of all ${pop.length}`);
console.log(`predicted-but-did-not-change: ${extra.length}; changed-but-not-predicted: ${missed.length}`);
const restore = await fetch(`${B}/api/v1/projects/${project}/segments/${vip.id}/`, { method: "PUT", headers: H, body: JSON.stringify({ name: "VIP", project, rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [{ property: "lifetime_value", operator: "GREATER_THAN", value: "1000" }] }], conditions: [] }] }) });
console.log("restored VIP > 1000:", restore.status);
process.exit(missed.length === 0 && extra.length === 0 && actual.size === predicted.size ? 0 : 1);
