import type { IdentityEvaluation, PopulationIdentity } from "./engine.ts";

/**
 * Combination Atlas — every flag combination the population actually receives, and the pairs of flag states that
 * co-occur. Pair-only failures ("A is fine, B is fine, A+B breaks") can only reach users through a pair of states that
 * co-occur; a change that creates a pair never served before is untested territory. This is pairwise (t = 2)
 * combinatorial-interaction coverage computed from the real engine's decisions rather than from a test plan.
 */
export interface FlagState { feature: string; state: string }
export interface ComboRow { key: string; states: FlagState[]; identities: number; sample: string[] }
export interface PairRow { a: FlagState; b: FlagState; identities: number; sample: string[] }
export interface Atlas { combinations: number; pairs: number; top: ComboRow[] }
export interface AtlasDiff {
  baseline: Atlas;
  proposed: Atlas;
  novelCombinations: ComboRow[];
  vanishedCombinations: ComboRow[];
  novelPairs: PairRow[];
  /** identities that will receive at least one never-before-served pair of flag states */
  identitiesOnNovelPairs: number;
}

const stateOf = (d: { enabled: boolean; value: unknown }): string => (d.enabled ? `on:${JSON.stringify(d.value)}` : "off");
const SEP = "␟";

function index(pop: PopulationIdentity[], evals: IdentityEvaluation[]) {
  const combos = new Map<string, ComboRow>();
  const pairs = new Map<string, PairRow>();
  const perIdentityPairs: string[][] = [];
  evals.forEach((e, i) => {
    const states = Object.values(e.flags).map((d) => ({ feature: d.feature, state: stateOf(d) })).sort((x, y) => (x.feature < y.feature ? -1 : 1));
    const key = states.map((s) => `${s.feature}=${s.state}`).join(SEP);
    const id = pop[i]!.identifier;
    const c = combos.get(key) ?? { key, states, identities: 0, sample: [] };
    c.identities++; if (c.sample.length < 5) c.sample.push(id);
    combos.set(key, c);
    const mine: string[] = [];
    for (let a = 0; a < states.length; a++) for (let b = a + 1; b < states.length; b++) {
      const pk = `${states[a]!.feature}=${states[a]!.state}${SEP}${states[b]!.feature}=${states[b]!.state}`;
      const p = pairs.get(pk) ?? { a: states[a]!, b: states[b]!, identities: 0, sample: [] };
      p.identities++; if (p.sample.length < 5) p.sample.push(id);
      pairs.set(pk, p); mine.push(pk);
    }
    perIdentityPairs.push(mine);
  });
  return { combos, pairs, perIdentityPairs };
}

const summary = (combos: Map<string, ComboRow>, pairs: Map<string, PairRow>): Atlas =>
  ({ combinations: combos.size, pairs: pairs.size, top: [...combos.values()].sort((a, b) => b.identities - a.identities).slice(0, 12) });

export function diffAtlas(pop: PopulationIdentity[], before: IdentityEvaluation[], after: IdentityEvaluation[]): AtlasDiff {
  const b = index(pop, before), a = index(pop, after);
  const novelPairs = [...a.pairs.entries()].filter(([k]) => !b.pairs.has(k)).map(([, v]) => v).sort((x, y) => y.identities - x.identities);
  const novelKeys = new Set(novelPairs.map((p) => `${p.a.feature}=${p.a.state}${SEP}${p.b.feature}=${p.b.state}`));
  return {
    baseline: summary(b.combos, b.pairs),
    proposed: summary(a.combos, a.pairs),
    novelCombinations: [...a.combos.values()].filter((c) => !b.combos.has(c.key)).sort((x, y) => y.identities - x.identities).slice(0, 50),
    vanishedCombinations: [...b.combos.values()].filter((c) => !a.combos.has(c.key)).sort((x, y) => y.identities - x.identities).slice(0, 50),
    novelPairs: novelPairs.slice(0, 100),
    identitiesOnNovelPairs: a.perIdentityPairs.filter((ps) => ps.some((k) => novelKeys.has(k))).length,
  };
}
