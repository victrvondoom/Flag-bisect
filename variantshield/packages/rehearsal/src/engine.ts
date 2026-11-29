/**
 * Thin adapter over the OFFICIAL Flagsmith evaluation engine shipped inside `flagsmith-nodejs` (the same code the SDK runs
 * for local evaluation). We never re-implement segment or override semantics: every value Rehearsal reports is the value
 * the engine returns. The package's `exports` map hides the engine subpath, so we resolve it from the package root.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { EnvironmentDocument } from "./types.ts";

const require = createRequire(import.meta.url);
// require.resolve("flagsmith-nodejs") -> <root>/build/cjs/index.js
const engineDir = join(dirname(require.resolve("flagsmith-nodejs")), "flagsmith-engine");

/** Structural views of the engine's (untyped CJS) models: only the members Rehearsal reads. */
interface EngineFeatureState {
  feature: { name: string };
  enabled: boolean;
  featureSegment?: { priority?: number } | undefined;
  multivariateFeatureStateValues: unknown[];
  getValue(identityKey: string | number): unknown;
}
interface EngineSegment { id: number; name: string; featureStates: EngineFeatureState[] }
interface EngineEnvironment { apiKey: string; featureStates: EngineFeatureState[]; project: { segments: EngineSegment[]; hideDisabledFlags: boolean } }
interface EngineIdentity { identityFeatures: EngineFeatureState[]; djangoID?: number | null; compositeKey: string }

const engine = require(join(engineDir, "index.js")) as { getIdentityFeatureStates(env: EngineEnvironment, identity: EngineIdentity): EngineFeatureState[] };
const envUtil = require(join(engineDir, "environments", "util.js")) as { buildEnvironmentModel(json: unknown): EngineEnvironment };
const idUtil = require(join(engineDir, "identities", "util.js")) as { buildIdentityModel(json: unknown): EngineIdentity };
const segEval = require(join(engineDir, "segments", "evaluators.js")) as { getIdentitySegments(env: EngineEnvironment, identity: EngineIdentity): EngineSegment[] };

export const ENGINE_VERSION: string = (require(join(engineDir, "..", "..", "..", "package.json")) as { version: string }).version;

export type WinningSource =
  | { kind: "environment_default" }
  | { kind: "segment_override"; segmentId: number; segmentName: string; priority: number | null }
  | { kind: "identity_override" }
  | { kind: "unknown" };

export interface FlagDecision {
  feature: string;
  enabled: boolean;
  value: unknown;
  /** Multivariate option chosen by the engine's hashed percentage split, when the winning state is multivariate. */
  multivariate: boolean;
  source: WinningSource;
}

export interface IdentityEvaluation {
  segments: { id: number; name: string }[];
  flags: Record<string, FlagDecision>;
}

export interface CompiledEnvironment {
  model: EngineEnvironment;
  /** feature-state object -> where it came from; filled by reference so attribution is exact, not inferred. */
  origin: Map<object, WinningSource>;
  overridesByIdentifier: Map<string, unknown[]>;
  hideDisabled: boolean;
}

export function compileEnvironment(doc: EnvironmentDocument): CompiledEnvironment {
  const model = envUtil.buildEnvironmentModel(doc);
  // With hide_disabled_flags the engine omits disabled flags entirely; a flag switched off would then vanish from the
  // proposed evaluation instead of showing as on → off. Evaluate with the full set; disabled stays visible as enabled=false
  // (which is exactly what the SDK reports to an application for a hidden flag).
  model.project.hideDisabledFlags = false;
  const origin = new Map<object, WinningSource>();
  for (const fs of model.featureStates) origin.set(fs, { kind: "environment_default" });
  for (const seg of model.project.segments) {
    for (const fs of seg.featureStates) {
      origin.set(fs, { kind: "segment_override", segmentId: seg.id, segmentName: seg.name, priority: fs.featureSegment?.priority ?? null });
    }
  }
  const overridesByIdentifier = new Map<string, unknown[]>();
  for (const o of doc.identity_overrides ?? []) overridesByIdentifier.set(o.identifier, o.identity_features ?? []);
  return { model, origin, overridesByIdentifier, hideDisabled: !!doc.project?.hide_disabled_flags };
}

export interface PopulationIdentity { identifier: string; traits: Record<string, string | number | boolean> }

export function evaluateIdentity(env: CompiledEnvironment, who: PopulationIdentity): IdentityEvaluation {
  const identity = idUtil.buildIdentityModel({
    identifier: who.identifier,
    environment_api_key: env.model.apiKey,
    identity_traits: Object.entries(who.traits).map(([trait_key, trait_value]) => ({ trait_key, trait_value })),
    identity_features: env.overridesByIdentifier.get(who.identifier) ?? [],
  });
  const overrideStates = new Set<object>([...identity.identityFeatures]);
  const segments = segEval.getIdentitySegments(env.model, identity).map((s) => ({ id: s.id as number, name: s.name as string }));
  const states = engine.getIdentityFeatureStates(env.model, identity);
  const flags: Record<string, FlagDecision> = {};
  const hashKey = identity.djangoID ?? identity.compositeKey;
  for (const fs of states) {
    const source: WinningSource = overrideStates.has(fs) ? { kind: "identity_override" } : (env.origin.get(fs) ?? { kind: "unknown" });
    flags[fs.feature.name] = {
      feature: fs.feature.name,
      enabled: !!fs.enabled,
      value: fs.getValue(hashKey) ?? null,
      multivariate: fs.multivariateFeatureStateValues.length > 0,
      source,
    };
  }
  return { segments, flags };
}
