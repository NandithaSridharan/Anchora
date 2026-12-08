export const apiUrl =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export const floodReliefCampaignId = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e";

export type RequestUrgency = "low" | "medium" | "high" | "critical";
export type RequestStatus = "pending" | "approved" | "rejected" | "fulfilled";

export type ReliefRequest = {
  id: string;
  campaign_id?: string | null;
  campaign_title?: string | null;
  title?: string | null;
  description?: string | null;
  location?: string | null;
  people_affected?: number | null;
  urgency?: RequestUrgency | null;
  estimated_cost?: number | string | null;
  status?: RequestStatus | null;
  created_at?: string | null;
};
export type Campaign = {
  id: string;
  title: string;
  disaster_type: string;
  location: string;
  description: string;
  target_amount: number;
  currency_code: string;
  currency_status: string;
  status: string;
};

export type CampaignListResponse = {
  items: Campaign[];
};

export type PriorityFactor = {
  score: number | null;
  configured_weight: number;
  normalized_weight: number | null;
  weighted_contribution: number | null;
  available: boolean;
  explanation: string;
};

export type DuplicateWarning = {
  candidate_request_id: string;
  similarity_score: number;
  matching_fields: string[];
  explanation: string;
};

export type RequestAssessment = {
  request_id: string | null;
  campaign_id: string | null;
  overall_score: number | null;
  priority_band: "critical" | "high" | "medium" | "low" | null;
  algorithm_version: string;
  assessed_at: string;
  factors: Record<string, PriorityFactor>;
  configured_weights: Record<string, number>;
  overall_explanation: string;
  data_completeness_percentage: number;
  missing_information: string[];
  cost_per_affected_person: number | null;
  duplicate_warnings: DuplicateWarning[];
};

export type PrioritizedRequest = ReliefRequest & {
  assessment: RequestAssessment;
};

export type PrioritizationResponse = {
  items: PrioritizedRequest[];
  page: number;
  page_size: number;
  total: number;
};

export type AllocationLine = {
  request_id: string;
  title: string;
  description: string;
  location: string | null;
  urgency: string | null;
  priority_score: number | null;
  priority_band: "critical" | "high" | "medium" | "low" | null;
  requested_amount: number | string;
  verified_existing_funding: number | string;
  remaining_funding_gap: number | string;
  proposed_allocation: number | string;
  unmet_need: number | string;
  explanation: string;
};

export type AllocationPlan = {
  strategy: "proportional" | "priority_weighted";
  total_allocated: number | string;
  remaining_budget: number | string;
  remaining_funding_gap: number | string;
  allocations: AllocationLine[];
};

export type AllocationSimulationResponse = {
  campaign_id: string;
  campaign_title: string | null;
  currency: "INR";
  budget: number | string;
  eligible_request_count: number;
  total_outstanding_funding_gap: number | string;
  excluded_counts: Record<string, number>;
  excluded_requests: {
    request_id: string;
    title: string;
    reason: string;
    possible_duplicate_ids: string[];
  }[];
  proportional_plan: AllocationPlan;
  priority_plan: AllocationPlan;
  calculation_timestamp: string;
  approval_mode: "preview_only";
};

export type RequestListResponse = {
  items: ReliefRequest[];
  page: number;
  page_size: number;
  total: number;
};

export type RequestReviewDecision = {
  decision_id: string;
  request_id: string;
  previous_status: "pending";
  status: "approved" | "rejected";
  decision: "approved" | "rejected";
  reason: string | null;
  coordinator_id: string;
  decided_at: string;
};

export type RequestReviewHistoryItem = {
  id: string;
  request_id: string;
  decision: "approved" | "rejected";
  reason: string | null;
  coordinator_id: string;
  decided_at: string;
};

export type FulfilmentStatus =
  | "legacy_unmapped"
  | "planned"
  | "in_progress"
  | "partially_delivered"
  | "completed";

export type DeliveryStatus =
  | "pending_verification"
  | "verified"
  | "disputed";

export type FulfilmentDelivery = {
  id: string;
  fulfilment_id: string;
  supersedes_delivery_id: string | null;
  assistance_delivered: string;
  quantity: number | string;
  unit: string;
  delivered_at: string;
  actual_cost_inr: number | string | null;
  notes: string | null;
  evidence_reference: string | null;
  recorded_by: string;
  status: DeliveryStatus;
  created_at: string;
  verification_history?: {
    id: string;
    decision: "verified" | "disputed";
    verifier_id: string;
    notes: string | null;
    evidence_reviewed: string | null;
    decided_at: string;
  }[];
};

export type FulfilmentRecord = {
  id: string;
  request_id: string;
  campaign_id: string | null;
  created_by: string | null;
  planned_assistance: string | null;
  planned_quantity: number | string | null;
  unit: string | null;
  estimated_cost_inr: number | string | null;
  status: FulfilmentStatus;
  created_at: string;
  updated_at: string;
  request_title: string | null;
  description: string | null;
  location: string | null;
  urgency: RequestUrgency | null;
  people_affected: number | null;
  campaign_title: string | null;
  verified_delivered_quantity: number | string;
  submitted_delivery_quantity: number | string;
  remaining_quantity: number | string;
  actual_cost_inr: number | string | null;
  awaiting_verification_count: number;
  legacy_description?: string | null;
  legacy_evidence_url?: string | null;
  legacy_verified?: boolean | null;
  deliveries: FulfilmentDelivery[];
};

export async function requestApi<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
  const result = await response.json().catch(() => null);

  if (!response.ok) {
    const detail = result?.detail;
    const message = Array.isArray(detail)
      ? detail.map((item: { msg?: string }) => item.msg).filter(Boolean).join(" ")
      : typeof detail === "string"
        ? detail
        : "The request could not be completed.";
    throw new Error(message);
  }

  return result as T;
}

export async function getActiveCampaigns(
  signal?: AbortSignal
): Promise<Campaign[]> {
  const result = await requestApi<CampaignListResponse>("/api/campaigns", {
    signal,
  });
  return (result.items ?? []).filter(
    (campaign) => campaign.status === "active"
  );
}

export function displayRequestText(value: string | null | undefined): string {
  return (value ?? "").replace(/^\[Synthetic demo\]\s*/i, "");
}

export function formatInr(value: number | string | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return "Not recorded";
  }
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(value));
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}