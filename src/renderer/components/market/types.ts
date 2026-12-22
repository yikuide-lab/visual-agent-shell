export type MarketTab = "templates" | "catalog" | "market" | "community" | "knowledge";

export type ImportKind = "template" | "catalog" | "share";

export interface MarketSubmissionEntry {
  id: number;
  title: string;
  description?: string;
  method?: string;
  verification_status?: string;
  verification_score?: number;
  status?: string;
}

export interface ListEntry {
  id?: string | number;
  title?: string;
  name?: string;
  description?: string;
  caption?: string;
  tags?: string[];
  workflow_id?: number;
  workflow_title?: string;
  author?: string;
  author_id?: number;
  author_email?: string;
  author_name?: string;
  owner_email?: string;
  owner_name?: string;
  email?: string;
  username?: string;
  display_name?: string;
  match_reason?: string;
  capability_key?: string;
  requester_id?: number;
  selected_submission_id?: number;
  status?: string;
  selection_policy?: string;
  reward_millicredits?: number;
  sample_payload?: unknown;
  submission_count?: number;
  latest_submission_score?: number;
  submissions?: MarketSubmissionEntry[];
  /** 研读知识包 */
  price_credits?: number;
  entitled?: boolean;
  visibility?: string;
  summary?: string;
  team_id?: number;
  license?: string;
}

function isEntry(v: unknown): v is ListEntry {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function entriesOf(json: unknown): ListEntry[] {
  if (Array.isArray(json)) return json.filter(isEntry);
  if (typeof json === "object" && json !== null) {
    for (const key of ["items", "templates", "data", "shares", "results"]) {
      const v = (json as Record<string, unknown>)[key];
      if (Array.isArray(v)) return v.filter(isEntry);
    }
  }
  return [];
}

export function yamlOf(json: unknown): string {
  if (typeof json !== "object" || json === null) return "";
  const y = (json as { yaml_text?: unknown }).yaml_text;
  return typeof y === "string" ? y : "";
}
