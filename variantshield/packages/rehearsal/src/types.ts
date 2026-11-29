/** Subset of the Flagsmith environment document (GET /api/v1/environment-document/) that Rehearsal reads and edits. */
export interface ConditionJSON { operator: string; property_: string | null; value: string | null }
export interface RuleJSON { type: "ALL" | "ANY" | "NONE"; rules: RuleJSON[]; conditions: ConditionJSON[] }
export interface MvValueJSON { id?: number; percentage_allocation: number; multivariate_feature_option: { id?: number; value: unknown } }
export interface FeatureStateJSON {
  feature: { id: number; name: string; type?: string };
  enabled: boolean;
  feature_state_value: unknown;
  django_id?: number;
  featurestate_uuid?: string;
  feature_segment?: { priority: number } | null;
  multivariate_feature_state_values?: MvValueJSON[];
}
export interface SegmentJSON { id: number; name: string; rules: RuleJSON[]; feature_states: FeatureStateJSON[] }
export interface EnvironmentDocument {
  id: number;
  api_key: string;
  name?: string;
  project: { id: number; name: string; hide_disabled_flags?: boolean; organisation: Record<string, unknown>; segments: SegmentJSON[] };
  feature_states: FeatureStateJSON[];
  identity_overrides?: { identifier: string; identity_features?: FeatureStateJSON[] }[];
  [k: string]: unknown;
}
