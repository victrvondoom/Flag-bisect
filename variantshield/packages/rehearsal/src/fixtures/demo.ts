import type { EnvironmentDocument, FeatureStateJSON } from "../types.ts";
import type { Proposal } from "../proposal.ts";

/**
 * A clearly-labelled SYNTHETIC environment document in Flagsmith's environment-document format. It is used for the
 * judge demo and tests only; against a real Flagsmith the CLI/API fetch the live document instead.
 * It deliberately contains a few targeting defects so the audit has something real to find.
 */
const F = {
  vip_checkout: { id: 1, name: "vip_checkout", type: "STANDARD" },
  free_shipping_min: { id: 2, name: "free_shipping_min", type: "STANDARD" },
  checkout_cta: { id: 3, name: "checkout_cta", type: "MULTIVARIATE" },
  beta_invite: { id: 4, name: "beta_invite", type: "STANDARD" },
};
const fs = (f: { id: number; name: string; type: string }, enabled: boolean, value: unknown, priority?: number, extra: Partial<FeatureStateJSON> = {}): FeatureStateJSON =>
  ({ feature: f, enabled, feature_state_value: value, django_id: undefined, feature_segment: priority === undefined ? null : { priority }, multivariate_feature_state_values: [], ...extra });
const cond = (property_: string, operator: string, value: string) => ({ property_, operator, value });

export function demoEnvironment(): EnvironmentDocument {
  return {
    id: 9001,
    api_key: "demo-synthetic-env",
    name: "Demo shop · production (synthetic)",
    project: {
      id: 1, name: "demo-shop", hide_disabled_flags: false,
      organisation: { id: 1, name: "demo", feature_analytics: false, stop_serving_flags: false, persist_trait_data: false },
      segments: [
        { id: 10, name: "Enterprise", rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [cond("plan", "EQUAL", "enterprise")] }], conditions: [] }],
          feature_states: [fs(F.vip_checkout, true, "concierge", 0), fs(F.free_shipping_min, true, 0, 0)] },
        { id: 11, name: "VIP", rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [cond("lifetime_value", "GREATER_THAN", "1000")] }], conditions: [] }],
          feature_states: [fs(F.vip_checkout, true, "express", 1), fs(F.free_shipping_min, true, 499, 1)] },
        { id: 12, name: "Beta testers", rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [cond("beta", "EQUAL", "true")] }], conditions: [] }],
          feature_states: [fs(F.beta_invite, true, "wave-2", 0)] },
        { id: 13, name: "All customers", rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [cond("lifetime_value", "GREATER_THAN_INCLUSIVE", "0")] }], conditions: [] }],
          feature_states: [fs(F.beta_invite, false, "none", 2)] },
        { id: 14, name: "Legacy APAC whales", rules: [{ type: "ALL", rules: [{ type: "ALL", rules: [], conditions: [cond("lifetime_value", "GREATER_THAN", "5000"), cond("lifetime_value", "LESS_THAN", "2000")] }], conditions: [] }],
          feature_states: [fs(F.free_shipping_min, true, 0, 3)] },
        { id: 15, name: "Repeat buyers", rules: [{ type: "ALL", rules: [{ type: "ANY", rules: [], conditions: [cond("order_count", "GREATER_THAN", "5")] }], conditions: [] }],
          feature_states: [fs(F.free_shipping_min, true, 999, 0)] },
      ],
    },
    feature_states: [
      fs(F.vip_checkout, false, "standard"),
      fs(F.free_shipping_min, true, 999),
      fs(F.checkout_cta, true, "Complete order", undefined, {
        multivariate_feature_state_values: [
          { id: 301, percentage_allocation: 50, multivariate_feature_option: { id: 31, value: "Pay now — encrypted checkout" } },
          { id: 302, percentage_allocation: 0, multivariate_feature_option: { id: 32, value: "Buy with one tap" } },
        ],
      }),
      fs(F.beta_invite, false, "none"),
    ],
    identity_overrides: [],
  };
}

export const demoProposals: Record<string, Proposal> = {
  "vip-threshold": { title: "Raise VIP lifetime-value threshold ₹1,000 → ₹1,500", ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", operator: "GREATER_THAN", value: 1500 }] },
  "cta-winner": { title: "Roll the winning checkout CTA to 100%", ops: [{ op: "set_multivariate", feature: "checkout_cta", allocations: { "Pay now — encrypted checkout": 100 } }] },
  "priority-swap": { title: "Let VIP outrank Enterprise", ops: [{ op: "set_override_priority", segment: "VIP", feature: "vip_checkout", priority: -1 }] },
};
