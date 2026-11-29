import type { Route } from "./app.ts";
import { HttpError } from "./http.ts";
import type { Ctx } from "./context.ts";
import {
  compileEnvironment, demoEnvironment, demoProposals, evaluateIdentity, gate, generatePopulation, parseProposal, pinFeatureStateIds,
  applyProposal, rehearse, ProposalError, DEFAULT_SAMPLE_SIZE, ENGINE_VERSION,
} from "../../../packages/rehearsal/src/index.ts";
import type { EnvironmentDocument, RehearsalReport } from "../../../packages/rehearsal/src/index.ts";
import { record } from "./ledger.ts";
import { hashJson } from "../../../packages/rehearsal/src/index.ts";
import { FlagsmithClient, FlagsmithError } from "../../../packages/flagsmith-adapter/src/index.ts";

/**
 * Rehearsal HTTP surface. Every route here is READ-ONLY with respect to Flagsmith: rehearsals run on a clone of the
 * environment document, in process, with the official Flagsmith engine. No route here writes configuration.
 */
const obj = (b: unknown): Record<string, unknown> => { if (typeof b !== "object" || b === null || Array.isArray(b)) throw new HttpError(400, "invalid_body", "Body must be a JSON object"); return b as Record<string, unknown>; };

const POP_CACHE = new Map<number, ReturnType<typeof generatePopulation>>();
const population = (n: number) => { let p = POP_CACHE.get(n); if (!p) { p = generatePopulation(n); if (POP_CACHE.size > 4) POP_CACHE.clear(); POP_CACHE.set(n, p); } return p; };

async function loadDoc(ctx: Ctx, src: unknown): Promise<{ doc: EnvironmentDocument; source: "demo" | "live"; label: string }> {
  if (src === undefined || src === "demo") return { doc: demoEnvironment(), source: "demo", label: "Demo shop (synthetic fixture)" };
  if (src !== "live") throw new HttpError(400, "validation_failed", 'source must be "demo" or "live"');
  const f = ctx.cfg.flagsmith;
  if (!f.url || !f.serverKey) throw new HttpError(409, "flagsmith_not_configured", "Live rehearsal needs FLAGSMITH_URL and FLAGSMITH_SERVER_KEY (a server-side environment key) on the server");
  try {
    const c = new FlagsmithClient({ baseUrl: f.url, environmentKey: f.serverKey, timeoutMs: 10_000 });
    const doc = (await c.getEnvironmentDocument(f.serverKey)) as unknown as EnvironmentDocument;
    return { doc, source: "live", label: `Flagsmith environment ${doc.name ?? doc.id}` };
  } catch (e) {
    // Fail closed: never substitute fixture data for an unavailable source of truth.
    const msg = e instanceof FlagsmithError ? e.message : (e as Error).message;
    throw new HttpError(502, "flagsmith_unavailable", `Could not read the environment document from Flagsmith: ${msg}`);
  }
}

function sampleSize(v: unknown): number {
  if (v === undefined) return DEFAULT_SAMPLE_SIZE;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 100 || n > 20_000) throw new HttpError(400, "validation_failed", "sample must be an integer 100..20000");
  return n;
}

/** Points as parallel compact arrays (~40 KB for 5004) so the 3D view loads quickly. */
function compactPoints(r: RehearsalReport) {
  const countries = [...new Set(r.points.map((p) => p.country))].sort();
  const plans = [...new Set(r.points.map((p) => p.plan))].sort();
  const states = ["unchanged", "changed", "gained", "lost"] as const;
  return {
    countries, plans, states,
    id: r.points.map((p) => p.id),
    ltv: r.points.map((p) => p.ltv),
    orders: r.points.map((p) => p.orders),
    country: r.points.map((p) => countries.indexOf(p.country)),
    plan: r.points.map((p) => plans.indexOf(p.plan)),
    state: r.points.map((p) => states.indexOf(p.state)),
  };
}

function describeDoc(doc: EnvironmentDocument) {
  return {
    features: doc.feature_states.map((f) => ({ name: f.feature.name, enabled: f.enabled, value: f.feature_state_value, multivariate: (f.multivariate_feature_state_values ?? []).map((m) => ({ value: m.multivariate_feature_option.value, pct: m.percentage_allocation })) })),
    segments: doc.project.segments.map((s) => ({
      id: s.id, name: s.name,
      conditions: JSON.parse(JSON.stringify(s.rules)) as unknown,
      overrides: s.feature_states.map((f) => ({ feature: f.feature.name, enabled: f.enabled, value: f.feature_state_value, priority: f.feature_segment?.priority ?? null })),
    })),
  };
}

export const rehearsalRoutes: Route[] = [
  {
    method: "GET", pattern: /^\/api\/rehearsal\/catalog$/, auth: "admin", heavy: true,
    handler: async ({ ctx, query }) => {
      const { doc, source, label } = await loadDoc(ctx, query.get("source") ?? "demo");
      return { source, label, engine: ENGINE_VERSION, environment: describeDoc(doc), demoProposals: source === "demo" ? demoProposals : {}, defaultSample: DEFAULT_SAMPLE_SIZE, liveConfigured: !!(ctx.cfg.flagsmith.url && ctx.cfg.flagsmith.serverKey) };
    },
  },
  {
    method: "POST", pattern: /^\/api\/rehearsal\/rehearse$/, auth: "admin", readOnly: true, heavy: true,
    handler: async ({ ctx, body }) => {
      const b = obj(await body());
      const { doc, source, label } = await loadDoc(ctx, b.source);
      let proposal;
      try { proposal = parseProposal(b.proposal); } catch (e) { if (e instanceof ProposalError) throw new HttpError(400, "invalid_proposal", e.message); throw e; }
      const maxBlast = b.maxBlast === undefined ? 15 : Number(b.maxBlast);
      if (!Number.isFinite(maxBlast) || maxBlast < 0 || maxBlast > 100) throw new HttpError(400, "validation_failed", "maxBlast must be 0..100");
      let r: RehearsalReport;
      try { r = rehearse(doc, proposal, { population: population(sampleSize(b.sample)), seed: 20261129, keepIdentities: 1500 }); }
      catch (e) { if (e instanceof ProposalError) throw new HttpError(422, "proposal_not_applicable", e.message); throw e; }
      const maxNovel = b.maxNovelPairs === undefined || b.maxNovelPairs === null ? null : Number(b.maxNovelPairs);
      if (maxNovel !== null && (!Number.isInteger(maxNovel) || maxNovel < 0)) throw new HttpError(400, "validation_failed", "maxNovelPairs must be a non-negative integer");
      const g = gate(r, maxBlast, b.strict === true, maxNovel);
      return { source, label, ...r, points: compactPoints(r), gate: { ...g, maxBlast }, changedIdentitiesTotal: r.totals.changed };
    },
  },
  {
    // Evidence: re-runs the rehearsal server-side (never trusts numbers from the client) and appends it to the
    // hash-chained Decision Ledger, so the prediction made before a release can be compared with what happened after.
    method: "POST", pattern: /^\/api\/rehearsal\/record$/, auth: "admin", heavy: true,
    handler: async ({ ctx, body, actor }) => {
      const b = obj(await body());
      const { doc, source, label } = await loadDoc(ctx, b.source);
      let proposal;
      try { proposal = parseProposal(b.proposal); } catch (e) { if (e instanceof ProposalError) throw new HttpError(400, "invalid_proposal", e.message); throw e; }
      const maxBlast = b.maxBlast === undefined ? 15 : Number(b.maxBlast);
      if (!Number.isFinite(maxBlast) || maxBlast < 0 || maxBlast > 100) throw new HttpError(400, "validation_failed", "maxBlast must be 0..100");
      let r: RehearsalReport;
      try { r = rehearse(doc, proposal, { population: population(sampleSize(b.sample)), seed: 20261129, keepIdentities: 0 }); }
      catch (e) { if (e instanceof ProposalError) throw new HttpError(422, "proposal_not_applicable", e.message); throw e; }
      const g = gate(r, maxBlast, false);
      const payload = {
        environment: { source, label, baselineHash: r.environment.baselineHash }, proposal: { title: r.proposal.title, ops: proposal.ops, hash: hashJson(proposal) },
        engine: r.engine, population: r.population, totals: r.totals, byFeature: r.byFeature, causes: r.causes,
        atlas: { combinationsBefore: r.atlas.baseline.combinations, combinationsAfter: r.atlas.proposed.combinations, novelPairs: r.atlas.novelPairs.slice(0, 20).map((p) => ({ a: p.a, b: p.b, identities: p.identities })), identitiesOnNovelPairs: r.atlas.identitiesOnNovelPairs },
        audit: r.audit.proposed.map((f) => ({ check: f.check, severity: f.severity, subject: f.subject, basis: f.basis })), gate: { ...g, maxBlast },
      };
      record(ctx, { kind: "rehearsal.recorded", subjectType: "system", subjectId: "rehearsal", actor, source: source === "demo" ? "simulation" : "real",
        summary: `Rehearsal ${g.recommendation}: ${r.proposal.title ?? r.proposal.ops.join("; ")} — ${r.totals.changed}/${r.totals.evaluated} identities (${r.totals.blastRadiusPct}%), ${r.atlas.novelPairs.length} new flag-state pair(s)`, payload });
      return { recorded: true, recommendation: g.recommendation, proposalHash: payload.proposal.hash, baselineHash: r.environment.baselineHash };
    },
  },
  {
    method: "POST", pattern: /^\/api\/rehearsal\/explain$/, auth: "admin", readOnly: true, heavy: true,
    handler: async ({ ctx, body }) => {
      const b = obj(await body());
      if (typeof b.identifier !== "string" || b.identifier.length > 200) throw new HttpError(400, "validation_failed", "identifier is required");
      const { doc: raw } = await loadDoc(ctx, b.source);
      const doc = pinFeatureStateIds(raw).doc;
      const who = population(sampleSize(b.sample)).find((p) => p.identifier === b.identifier);
      if (!who) throw new HttpError(404, "identity_not_found", "No such identity in the evaluated sample");
      let next: EnvironmentDocument | null = null;
      if (b.proposal !== undefined) {
        try { next = pinFeatureStateIds(applyProposal(doc, parseProposal(b.proposal))).doc; } catch (e) { if (e instanceof ProposalError) throw new HttpError(400, "invalid_proposal", e.message); throw e; }
      }
      const before = evaluateIdentity(compileEnvironment(doc), who);
      const after = next ? evaluateIdentity(compileEnvironment(next), who) : null;
      return { identity: who, kind: "synthetic", before, after, note: "Evaluation path reconstructed with the Flagsmith engine from the environment document and these traits." };
    },
  },
];
