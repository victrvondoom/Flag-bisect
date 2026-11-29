import type { PopulationIdentity } from "./engine.ts";

/**
 * Deterministic synthetic population. Same seed + size => byte-identical identities, so a judge reproduces our numbers.
 * Every identity is labelled `synthetic`; nothing here is a real customer.
 */
export const DEFAULT_SAMPLE_SIZE = 5004;
export const POPULATION_KIND = "synthetic" as const;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COUNTRIES = ["IN", "US", "GB", "DE", "BR", "SG", "AU", "JP"] as const;
const REGION: Record<string, string> = { IN: "apac", SG: "apac", AU: "apac", JP: "apac", US: "amer", BR: "amer", GB: "emea", DE: "emea" };
const PLANS = ["free", "pro", "enterprise"] as const;
const DEVICES = ["web", "ios", "android"] as const;

/** LTV thresholds commonly edited in demos; the sample always contains identities just below, at and just above each. */
export const BOUNDARY_VALUES = [500, 1000, 1500, 2500, 5000];

export function generatePopulation(size = DEFAULT_SAMPLE_SIZE, seed = 20261129): PopulationIdentity[] {
  if (!Number.isInteger(size) || size < 1 || size > 200_000) throw new Error("sample size must be an integer between 1 and 200000");
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const out: PopulationIdentity[] = [];
  const boundary: number[] = BOUNDARY_VALUES.flatMap((b) => [b - 1, b, b + 1]);
  for (let i = 0; i < size; i++) {
    // log-normal-ish LTV in INR, clipped; boundary identities first so small samples still contain them
    const ltv = i < boundary.length ? (boundary[i] as number) : Math.min(20000, Math.round(Math.exp(5.6 + rnd() * 2.6 + (rnd() - 0.5))));
    const orders = Math.max(0, Math.round(ltv / (180 + rnd() * 400) + (rnd() - 0.5) * 3));
    const country = pick(COUNTRIES);
    const plan = ltv > 4000 && rnd() < 0.5 ? "enterprise" : pick(PLANS);
    out.push({
      identifier: `synthetic-${String(i + 1).padStart(5, "0")}`,
      traits: {
        lifetime_value: ltv,
        order_count: orders,
        country,
        region: REGION[country] as string,
        plan,
        account_age_days: Math.floor(rnd() * 1800),
        device: pick(DEVICES),
        beta: rnd() < 0.18,
        customer_category: orders > 20 ? "loyal" : orders > 5 ? "returning" : "new",
      },
    });
  }
  return out;
}
