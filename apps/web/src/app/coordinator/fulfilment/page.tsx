"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import SiteHeader from "../../site-header";
import {
  apiUrl,
  displayRequestText,
  formatDate,
  formatInr,
  requestApi,
  type FulfilmentDelivery,
  type FulfilmentRecord,
  type FulfilmentStatus,
  type ReliefRequest,
} from "../../requests/request-api";
import { getSupabaseAuthClient } from "../auth-client";

const fieldClass =
  "mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15";
const buttonClass =
  "rounded-md bg-emerald-800 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-50";

type AuthState = "checking" | "unauthenticated" | "coordinator" | "forbidden" | "error";
type FulfilmentListResponse = {
  items: FulfilmentRecord[];
  awaiting_fulfilment: ReliefRequest[];
  page: number;
  page_size: number;
  total: number;
  summary: {
    approved_awaiting_fulfilment: number;
    in_progress: number;
    partially_delivered: number;
    awaiting_verification: number;
    verified_deliveries: number;
    completed: number;
  };
};
type PendingDelivery = FulfilmentDelivery & {
  request_id: string;
  request_title: string | null;
  campaign_title: string | null;
  location: string | null;
  fulfilment_status: FulfilmentStatus;
};
type ReviewAction = { delivery: PendingDelivery; decision: "verified" | "disputed" };
type RecordedDeliveryResponse = { id: string; status: string };

function amount(value: number | string | null | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function canCorrectLatestDisputedDelivery(
  deliveries: FulfilmentDelivery[],
  delivery: FulfilmentDelivery
): boolean {
  if (delivery.status !== "disputed" || delivery.supersedes_delivery_id) return false;
  const latestDisputed = deliveries
    .filter((item) => item.status === "disputed" && !item.supersedes_delivery_id)
    .sort((left, right) => (
      new Date(right.created_at).getTime() - new Date(left.created_at).getTime()
      || right.id.localeCompare(left.id)
    ))[0];
  return latestDisputed?.id === delivery.id;
}

function StatusTag({ value }: { value: string }) {
  const styles: Record<string, string> = {
    legacy_unmapped: "bg-stone-200 text-stone-800",
    planned: "bg-sky-100 text-sky-900",
    in_progress: "bg-amber-100 text-amber-950",
    partially_delivered: "bg-orange-100 text-orange-950",
    completed: "bg-emerald-100 text-emerald-900",
    pending_verification: "bg-violet-100 text-violet-900",
    verified: "bg-emerald-100 text-emerald-900",
    disputed: "bg-rose-100 text-rose-900",
  };
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${styles[value] ?? "bg-stone-100 text-stone-800"}`}>
      {value.replaceAll("_", " ")}
    </span>
  );
}

export default function CoordinatorFulfilmentPage() {
  const [authState, setAuthState] = useState<AuthState>("checking");
  const [authToken, setAuthToken] = useState("");
  const [email, setEmail] = useState("");
  const [authError, setAuthError] = useState("");
  const [ready, setReady] = useState(false);
  const [readinessError, setReadinessError] = useState("");
  const [data, setData] = useState<FulfilmentListResponse | null>(null);
  const [pendingDeliveries, setPendingDeliveries] = useState<PendingDelivery[]>([]);
  const [search, setSearch] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [createRequest, setCreateRequest] = useState<ReliefRequest | null>(null);
  const [deliveryTarget, setDeliveryTarget] = useState<{
    fulfilment: FulfilmentRecord;
    supersedes?: FulfilmentDelivery;
  } | null>(null);
  const [reviewAction, setReviewAction] = useState<ReviewAction | null>(null);
  const [detail, setDetail] = useState<FulfilmentRecord | null>(null);
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    let active = true;
    const auth = getSupabaseAuthClient();
    if (!auth) {
      queueMicrotask(() => {
        if (!active) return;
        setAuthState("error");
        setAuthError(
          "Supabase Auth is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY."
        );
      });
      return () => { active = false; };
    }

    async function verifySession(session: Session | null) {
      if (!active) return;
      setCreateRequest(null);
      setDeliveryTarget(null);
      setReviewAction(null);
      setDetail(null);
      if (!session) {
        setAuthToken("");
        setReady(false);
        setAuthState("unauthenticated");
        return;
      }
      setAuthState("checking");
      setAuthToken("");
      setReady(false);
      try {
        const identity = await requestApi<{ role: string; email: string | null }>(
          "/api/coordinator/me",
          { headers: { Authorization: `Bearer ${session.access_token}` } }
        );
        if (!active) return;
        if (identity.role !== "coordinator") {
          setAuthState("forbidden");
          setAuthError("The backend did not confirm coordinator access.");
          return;
        }
        setAuthToken(session.access_token);
        setEmail(identity.email ?? "");
        setAuthError("");
        setAuthState("coordinator");
      } catch (verificationError) {
        if (!active) return;
        const message = verificationError instanceof Error
          ? verificationError.message
          : "Unable to verify coordinator access.";
        setAuthError(message);
        setAuthState(
          message.toLowerCase().includes("authorized coordinator")
            ? "forbidden"
            : message.toLowerCase().includes("invalid or expired")
              ? "unauthenticated"
              : "error"
        );
      }
    }

    void auth.auth.getSession().then(({ data: sessionData, error: sessionError }) => {
      if (!active) return;
      if (sessionError) {
        setAuthError(sessionError.message);
        setAuthState("error");
      } else {
        void verifySession(sessionData.session);
      }
    });
    const { data: { subscription } } = auth.auth.onAuthStateChange((_event, session) => {
      window.setTimeout(() => { void verifySession(session); }, 0);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (authState !== "coordinator" || !authToken) return;
    const controller = new AbortController();
    void requestApi<{ available: boolean }>("/api/coordinator/fulfilment/readiness", {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${authToken}` },
    }).then(({ available }) => {
      if (available) setReady(true);
      else setReadinessError("The fulfilment migration is not installed.");
    }).catch((readinessFailure) => {
      if (!controller.signal.aborted) {
        setReadinessError(
          readinessFailure instanceof Error
            ? readinessFailure.message
            : "Fulfilment persistence is unavailable."
        );
      }
    });
    return () => controller.abort();
  }, [authState, authToken]);

  useEffect(() => {
    if (authState !== "coordinator" || !authToken || !ready) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError("");
      const params = new URLSearchParams({
        page: String(page),
        page_size: "10",
      });
      if (campaignId) params.set("campaign_id", campaignId);
      if (status) params.set("status", status);
      if (search.trim()) params.set("search", search.trim());
      try {
        const headers = { Authorization: `Bearer ${authToken}` };
        const [list, pending] = await Promise.all([
          requestApi<FulfilmentListResponse>(
            `/api/coordinator/fulfilments?${params.toString()}`,
            { signal: controller.signal, headers }
          ),
          requestApi<{ items: PendingDelivery[] }>(
            `/api/coordinator/deliveries/pending-verification${campaignId ? `?campaign_id=${encodeURIComponent(campaignId)}` : ""
            }`,
            { signal: controller.signal, headers }
          ),
        ]);
        if (!controller.signal.aborted) {
          setData(list);
          setPendingDeliveries(pending.items);
        }
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load fulfilments.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, search.trim() ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [authState, authToken, campaignId, page, ready, refresh, search, status]);

  async function loadDetail(id: string) {
    setDetailError("");
    try {
      const row = await requestApi<FulfilmentRecord>(
        `/api/coordinator/fulfilments/${id}`,
        { headers: { Authorization: `Bearer ${authToken}` } }
      );
      setDetail(row);
    } catch (loadError) {
      setDetailError(loadError instanceof Error ? loadError.message : "Unable to load delivery history.");
    }
  }

  async function createPlan(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!createRequest) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const created = await requestApi<{ id: string }>("/api/coordinator/fulfilments", {
        method: "POST",
        headers: { Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({
          request_id: createRequest.id,
          planned_assistance: form.get("planned_assistance"),
          description: form.get("description"),
          planned_quantity: form.get("planned_quantity"),
          unit: form.get("unit"),
          estimated_cost_inr: form.get("estimated_cost_inr") || null,
        }),
      });
      setCreateRequest(null);
      setSuccess(`Fulfilment plan ${created.id} created. This does not mark the request fulfilled or authorize funds.`);
      setRefresh((value) => value + 1);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to create the fulfilment plan.");
    } finally {
      setBusy(false);
    }
  }

  async function recordDelivery(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deliveryTarget) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const evidenceFile = form.get("evidence_file");
      let evidenceReference: string | null = null;
      if (evidenceFile instanceof File && evidenceFile.size > 0) {
        if (evidenceFile.size > 10 * 1024 * 1024) {
          throw new Error("File size must not exceed 10 MB.");
        }

        const uploadForm = new FormData();
        uploadForm.append("file", evidenceFile);
        const uploadResponse = await fetch(
          `${apiUrl}/api/coordinator/fulfilments/${deliveryTarget.fulfilment.id}/evidence`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${authToken}` },
            body: uploadForm,
            cache: "no-store",
          }
        );
        const uploaded = await uploadResponse.json().catch(() => null);
        if (!uploadResponse.ok) {
          throw new Error(
            typeof uploaded?.detail === "string"
              ? uploaded.detail
              : "Evidence upload failed."
          );
        }
        if (typeof uploaded?.evidence_reference !== "string") {
          throw new Error("Evidence upload returned an invalid response.");
        }
        evidenceReference = uploaded.evidence_reference;
      }

      const created = await requestApi<RecordedDeliveryResponse>(
        `/api/coordinator/fulfilments/${deliveryTarget.fulfilment.id}/deliveries`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${authToken}` },
          body: JSON.stringify({
            assistance_delivered: form.get("assistance_delivered"),
            quantity: form.get("quantity"),
            unit: deliveryTarget.fulfilment.unit,
            delivered_at: new Date(String(form.get("delivered_at"))).toISOString(),
            actual_cost_inr: form.get("actual_cost_inr") || null,
            notes: form.get("notes") || null,
            evidence_reference: evidenceReference,
            supersedes_delivery_id: deliveryTarget.supersedes?.id ?? null,
          }),
        }
      );
      setDeliveryTarget(null);
      setSuccess(`Delivery ${created.id} recorded as ${created.status}; it still requires verification.`);
      setRefresh((value) => value + 1);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to record delivery.");
    } finally {
      setBusy(false);
    }
  }

  async function submitVerification(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reviewAction) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await requestApi<{ decision: string; fulfilment_status: string }>(
        `/api/coordinator/deliveries/${reviewAction.delivery.id}/verification`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${authToken}` },
          body: JSON.stringify({
            decision: reviewAction.decision,
            notes: form.get("notes") || null,
            evidence_reviewed: form.get("evidence_reviewed") || null,
          }),
        }
      );
      setReviewAction(null);
      setSuccess(`Delivery ${result.decision}. Fulfilment status: ${result.fulfilment_status}.`);
      setRefresh((value) => value + 1);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save verification.");
    } finally {
      setBusy(false);
    }
  }
  async function openEvidence(deliveryId: string) {
  try {
    setError("");

    const result = await requestApi<{ signed_url: string }>(
      `/api/coordinator/deliveries/${deliveryId}/evidence`,
      {
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      }
    );

    if (!result.signed_url) {
      throw new Error("No viewing link was returned.");
    }

    window.open(
      result.signed_url,
      "_blank",
      "noopener,noreferrer"
    );
  } catch (error) {
    setError(
      error instanceof Error
        ? error.message
        : "Unable to open evidence."
    );
  }
}

  async function signOut() {
    const auth = getSupabaseAuthClient();
    if (!auth) return;
    const { error: signOutError } = await auth.auth.signOut();
    if (signOutError) {
      setAuthError(signOutError.message);
      setAuthState("error");
    }
  }

  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const summary = data?.summary;

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-5 py-9 sm:px-6 sm:py-12">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">Coordinator workflow</p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Relief fulfilment &amp; delivery verification</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-stone-600">
              Record planned assistance and delivery events, then explicitly verify evidence. This workflow does not distribute funds or change request approval status.
            </p>
          </div>
          <button type="button" onClick={() => setRefresh((value) => value + 1)} disabled={loading || !ready} className={buttonClass}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        {authState === "checking" && <p role="status" className="mt-6 text-sm text-stone-600">Checking Supabase session and coordinator access…</p>}
        {authState === "unauthenticated" && (
          <section className="mt-6 rounded-lg border border-stone-200 bg-white p-6">
            <h2 className="text-lg font-bold">Sign in required</h2>
            <p className="mt-2 text-sm text-stone-600">This workflow is available only to backend-authorized coordinators.</p>
            <Link href="/coordinator/sign-in" className="mt-4 inline-flex rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white">Coordinator sign in</Link>
          </section>
        )}
        {(authState === "forbidden" || authState === "error") && (
          <section role="alert" className="mt-6 rounded-lg border border-rose-200 bg-rose-50 p-6 text-rose-950">
            <h2 className="text-lg font-bold">{authState === "forbidden" ? "Coordinator access not granted" : "Coordinator authentication unavailable"}</h2>
            <p className="mt-2 text-sm">{authError}</p>
            {authState === "forbidden" && <button type="button" onClick={() => void signOut()} className="mt-4 rounded-md border border-rose-700 px-4 py-2 text-sm font-semibold">Sign out</button>}
          </section>
        )}
        {authState === "coordinator" && (
          <>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-stone-200 bg-white px-4 py-3">
              <p className="text-sm text-stone-700">Signed in as <span className="font-semibold">{email || "verified coordinator"}</span></p>
              <button type="button" onClick={() => void signOut()} className="rounded-md border border-stone-300 px-3 py-2 text-sm font-semibold">Sign out</button>
            </div>
            {!ready && (
              <p role="status" className="mt-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                {readinessError || "Checking that the fulfilment migration is installed; all fulfilment controls remain disabled."}
              </p>
            )}
            {ready && (
              <>
                <aside className="mt-5 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm leading-6 text-sky-950">
                  Estimated fulfilment cost and recorded actual expenditure are in INR and remain separate from hypothetical allocation budgets and PayPal Sandbox payments. Delivery events begin unverified.
                </aside>
                {success && <p role="status" className="mt-4 rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950">{success}</p>}
                {error && <div role="alert" className="mt-4 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">{error}</div>}

                <section aria-label="Fulfilment summary" className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {[
                    ["Approved awaiting fulfilment", summary?.approved_awaiting_fulfilment ?? 0],
                    ["In progress", summary?.in_progress ?? 0],
                    ["Partially delivered", summary?.partially_delivered ?? 0],
                    ["Deliveries awaiting verification", summary?.awaiting_verification ?? 0],
                    ["Verified deliveries", summary?.verified_deliveries ?? 0],
                    ["Completed fulfilments", summary?.completed ?? 0],
                  ].map(([label, count]) => (
                    <div key={label} className="rounded-lg border border-stone-200 bg-white p-4">
                      <p className="text-xs font-semibold text-stone-500">{label}</p>
                      <p className="mt-2 text-2xl font-bold">{count}</p>
                    </div>
                  ))}
                </section>

                <section className="mt-6 grid gap-4 rounded-lg border border-stone-200 bg-white p-4 sm:grid-cols-3">
                  <label className="text-sm font-semibold text-stone-700">
                    Search request, campaign, or location
                    <input className={fieldClass} value={search} onChange={(event) => { setPage(1); setSearch(event.target.value); }} placeholder="Search fulfilment records" />
                  </label>
                  <label className="text-sm font-semibold text-stone-700">
                    Workflow status
                    <select className={fieldClass} value={status} onChange={(event) => { setPage(1); setStatus(event.target.value); }}>
                      <option value="">All statuses</option>
                      <option value="awaiting_fulfilment">Approved · awaiting fulfilment</option>
                      <option value="legacy_unmapped">Legacy · plan not mapped</option>
                      <option value="planned">Planned</option>
                      <option value="in_progress">In progress</option>
                      <option value="partially_delivered">Partially delivered</option>
                      <option value="completed">Completed</option>
                    </select>
                  </label>
                  <label className="text-sm font-semibold text-stone-700">
                    Campaign ID
                    <input className={fieldClass} value={campaignId} onChange={(event) => { setPage(1); setCampaignId(event.target.value.trim()); }} placeholder="All campaigns · enter a campaign ID" />
                  </label>
                </section>

                {loading && <p role="status" className="mt-5 text-sm text-stone-600">Loading fulfilment records…</p>}
                {!loading && !error && data && (
                  <>
                    {data.awaiting_fulfilment.length > 0 && (
                      <section className="mt-6">
                        <h2 className="text-xl font-bold">Approved requests awaiting fulfilment</h2>
                        <div className="mt-3 space-y-3">
                          {data.awaiting_fulfilment.map((request) => (
                            <article key={request.id} className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-stone-200 bg-white p-4">
                              <div>
                                <h3 className="font-bold">{displayRequestText(request.title) || "Untitled request"}</h3>
                                <p className="mt-1 text-sm text-stone-600">{request.id} · {request.campaign_title || "Campaign unavailable"} · {request.location || "Location not recorded"} · {request.urgency || "Urgency not recorded"} · {request.people_affected ?? "—"} people</p>
                                <p className="mt-1 text-xs text-stone-500">Estimated request cost: {formatInr(request.estimated_cost)} · No allocation or funding is implied.</p>
                              </div>
                              <button type="button" onClick={() => setCreateRequest(request)} className={buttonClass}>Create fulfilment plan</button>
                            </article>
                          ))}
                        </div>
                      </section>
                    )}

                    <section className="mt-8">
                      <h2 className="text-xl font-bold">Deliveries awaiting verification</h2>
                      {pendingDeliveries.length === 0 ? (
                        <p className="mt-3 rounded-lg border border-dashed border-stone-300 bg-white p-5 text-sm text-stone-600">No delivery submissions are awaiting verification.</p>
                      ) : (
                        <div className="mt-3 space-y-3">
                          {pendingDeliveries.map((delivery) => (
                            <article key={delivery.id} className="rounded-lg border border-violet-200 bg-white p-4">
                              {delivery.fulfilment_status === "legacy_unmapped" ? (
                                <p className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-950">
                                  This delivery belongs to an unmapped legacy record and cannot be verified until an explicit plan is initialized.
                                </p>
                              ) : null}
                              <div className="flex flex-wrap justify-between gap-3">
                                <div>
                                  <div className="flex flex-wrap items-center gap-2"><h3 className="font-bold">{delivery.assistance_delivered}</h3><StatusTag value={delivery.status} /></div>
                                  <p className="mt-1 text-sm text-stone-600">Request {delivery.request_id} · {displayRequestText(delivery.request_title) || "Untitled request"} · {delivery.campaign_title || "Campaign unavailable"} · {delivery.location || "Location not recorded"}</p>
                                  <p className="mt-1 text-sm text-stone-600">{delivery.quantity} {delivery.unit} · Delivered {formatDate(delivery.delivered_at)} · Actual cost: {formatInr(delivery.actual_cost_inr)}</p>
                                  <p className="mt-1 text-xs text-stone-500">Recorded by coordinator {delivery.recorded_by}</p>

                                  <button
                                    type="button"
                                    onClick={() => void openEvidence(delivery.id)}
                                    className="mt-2 text-sm font-semibold text-emerald-800 underline"
                                  >
                                    View uploaded evidence
                                  </button>
                                  ){"}"}
                                </div>
                                <div className="flex items-start gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setReviewAction({ delivery, decision: "verified" })}
                                    disabled={busy || delivery.fulfilment_status === "legacy_unmapped" || delivery.fulfilment_status === "completed"}
                                    className={buttonClass}
                                  >
                                    Verify delivery
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setReviewAction({ delivery, decision: "disputed" })}
                                    disabled={busy || delivery.fulfilment_status === "legacy_unmapped" || delivery.fulfilment_status === "completed"}
                                    className="rounded-md border border-rose-300 px-3 py-2 text-sm font-semibold text-rose-900 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                                  >
                                    Dispute
                                  </button>
                                </div>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </section>

                    <section className="mt-8">
                      <h2 className="text-xl font-bold">Fulfilment activities</h2>
                      {status === "awaiting_fulfilment" ? null : data.items.length === 0 ? (
                        <p className="mt-3 rounded-lg border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-600">No fulfilment records match this filter.</p>
                      ) : (
                        <div className="mt-3 space-y-3">
                          {data.items.map((row) => (
                            <article key={row.id} className="rounded-lg border border-stone-200 bg-white p-5">
                              <div className="flex flex-wrap items-start justify-between gap-4">
                                <div>
                                  <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-bold">{row.planned_assistance || "Legacy fulfilment record"}</h3><StatusTag value={row.status} /></div>
                                  <p className="mt-1 text-sm text-stone-600">Request {row.request_id} · {displayRequestText(row.request_title) || "Untitled request"} · {row.campaign_title || "Campaign unavailable"}</p>
                                  <p className="mt-1 text-sm text-stone-600">{row.location || "Location not recorded"} · {row.urgency || "Urgency not recorded"} · {row.people_affected ?? "—"} people affected</p>
                                  {row.status === "legacy_unmapped" ? (
                                    <div className="mt-2 rounded-md bg-amber-50 p-3 text-sm text-amber-950">
                                      <p>This existing record has no explicitly mapped plan. Its legacy fields are preserved but do not represent delivery events; delivery actions are unavailable until an explicit adoption workflow exists.</p>
                                      {row.legacy_description && <p className="mt-2"><span className="font-semibold">Legacy description:</span> {row.legacy_description}</p>}
                                      {row.legacy_evidence_url && <p className="mt-1 break-all"><span className="font-semibold">Legacy evidence URL:</span> {row.legacy_evidence_url}</p>}
                                      {row.legacy_verified !== null && row.legacy_verified !== undefined && <p className="mt-1"><span className="font-semibold">Legacy verified flag:</span> {row.legacy_verified ? "true" : "false"} (not a new delivery verification)</p>}
                                    </div>
                                  ) : (
                                    <p className="mt-2 text-sm font-semibold">Planned {row.planned_quantity} {row.unit} · Verified delivered {row.verified_delivered_quantity} {row.unit} · Remaining {row.remaining_quantity} {row.unit}</p>
                                  )}
                                  <p className="mt-1 text-xs text-stone-500">Estimated cost: {formatInr(row.estimated_cost_inr)} · Recorded actual cost: {formatInr(row.actual_cost_inr)} · {row.awaiting_verification_count} pending verification</p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {row.status !== "legacy_unmapped" && row.status !== "completed" && amount(row.remaining_quantity) > 0 && (
                                    <button type="button" onClick={() => setDeliveryTarget({ fulfilment: row })} className={buttonClass}>Record delivery</button>
                                  )}
                                  <button type="button" onClick={() => void loadDetail(row.id)} className="rounded-md border border-stone-300 px-3 py-2 text-sm font-semibold hover:bg-stone-50">Delivery history</button>
                                </div>
                              </div>
                              {row.deliveries.length > 0 && (
                                <ul className="mt-4 space-y-2 border-t border-stone-100 pt-3">
                                  {row.deliveries.map((delivery) => (
                                    <li key={delivery.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                      <span>{delivery.quantity} {delivery.unit} · {delivery.assistance_delivered} · {formatDate(delivery.delivered_at)}</span>
                                      <span className="flex items-center gap-2">
                                        <StatusTag value={delivery.status} />
                                        {row.status !== "legacy_unmapped" && row.status !== "completed" && canCorrectLatestDisputedDelivery(row.deliveries, delivery) && (
                                          <button type="button" onClick={() => setDeliveryTarget({ fulfilment: row, supersedes: delivery })} className="text-xs font-semibold text-emerald-900 underline">Correct and resubmit</button>
                                        )}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </article>
                          ))}
                        </div>
                      )}
                      {data.total > data.page_size && (
                        <nav aria-label="Fulfilment pages" className="mt-5 flex items-center justify-between">
                          <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50">Previous</button>
                          <span className="text-sm text-stone-600">Page {page} of {pageCount} · {data.total} records</span>
                          <button type="button" disabled={page >= pageCount || loading} onClick={() => setPage((value) => value + 1)} className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50">Next</button>
                        </nav>
                      )}
                    </section>
                  </>
                )}
              </>
            )}
          </>
        )}
      </main>

      {authState === "coordinator" && ready && createRequest && (
        <div role="dialog" aria-modal="true" aria-labelledby="create-fulfilment-title" className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-stone-950/50 p-4">
          <form onSubmit={(event) => void createPlan(event)} className="my-8 w-full max-w-xl rounded-lg bg-white p-6 shadow-xl">
            <h2 id="create-fulfilment-title" className="text-xl font-bold">Plan fulfilment</h2>
            <p className="mt-2 text-sm text-stone-600">Approved request: {createRequest.title} · {createRequest.id}</p>
            <label className="mt-4 block text-sm font-semibold">
              Planned assistance
              <input
                name="planned_assistance"
                required
                maxLength={2000}
                placeholder="Medicines"
                className={fieldClass}
              />
            </label>

            <label className="mt-3 block text-sm font-semibold">
              Description
              <textarea
                name="description"
                required
                maxLength={5000}
                placeholder="Distribution of first-aid kits to affected families"
                className={fieldClass}
              />
            </label>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-semibold">Planned quantity<input name="planned_quantity" required type="number" min="0.001" step="0.001" className={fieldClass} /></label>
              <label className="text-sm font-semibold">Unit<input name="unit" required maxLength={80} placeholder="kits, litres, meals…" className={fieldClass} /></label>
            </div>
            <label className="mt-3 block text-sm font-semibold">Estimated fulfilment cost (INR, optional)<input name="estimated_cost_inr" type="number" min="0" step="0.01" className={fieldClass} /></label>
            <p className="mt-2 text-xs leading-5 text-stone-500">This is an operational estimate only. It is not an approved allocation, available funding, or payment authorization.</p>
            <div className="mt-5 flex justify-end gap-3">
              <button type="button" disabled={busy} onClick={() => setCreateRequest(null)} className="rounded-md border border-stone-300 px-4 py-2 text-sm font-semibold">Cancel</button>
              <button type="submit" disabled={busy} className={buttonClass}>{busy ? "Saving…" : "Create plan"}</button>
            </div>
          </form>
        </div>
      )}

      {authState === "coordinator" && ready && deliveryTarget && (
        <div role="dialog" aria-modal="true" aria-labelledby="record-delivery-title" className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-stone-950/50 p-4">
          <form onSubmit={(event) => void recordDelivery(event)} className="my-8 w-full max-w-xl rounded-lg bg-white p-6 shadow-xl">
            <h2 id="record-delivery-title" className="text-xl font-bold">{deliveryTarget.supersedes ? "Correct and resubmit delivery" : "Record delivery"}</h2>
            <p className="mt-2 text-sm text-stone-600">Remaining planned amount: {deliveryTarget.fulfilment.remaining_quantity} {deliveryTarget.fulfilment.unit}. This submission will be pending verification.</p>
            <label className="mt-4 block text-sm font-semibold">Items or assistance delivered<input name="assistance_delivered" required maxLength={2000} className={fieldClass} /></label>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-semibold">Quantity ({deliveryTarget.fulfilment.unit})<input name="quantity" required type="number" min="0.001" step="0.001" max={deliveryTarget.fulfilment.remaining_quantity} defaultValue={deliveryTarget.supersedes?.quantity} className={fieldClass} /></label>
              <label className="text-sm font-semibold">Delivery date/time<input name="delivered_at" required type="datetime-local" defaultValue={new Date().toISOString().slice(0, 16)} className={fieldClass} /></label>
            </div>
            <label className="mt-3 block text-sm font-semibold">Actual recorded expenditure (INR, optional)<input name="actual_cost_inr" type="number" min="0" step="0.01" className={fieldClass} /></label>
            <label className="mt-3 block text-sm font-semibold">Delivery notes<textarea name="notes" maxLength={4000} rows={3} className={fieldClass} /></label>
            <label className="mt-3 block text-sm font-semibold">
              Receipt or delivery evidence (optional)
              <input
                name="evidence_file"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                className={fieldClass}
              />
            </label>
            <p className="mt-2 text-xs text-stone-500">
              Upload a PDF, JPEG, or PNG receipt/photo. Maximum size: 10 MB.
            </p>
            <p className="mt-2 text-xs leading-5 text-stone-500">The uploaded file is stored privately. A coordinator/verifier must review it before the delivery is verified.</p>
            <div className="mt-5 flex justify-end gap-3">
              <button type="button" disabled={busy} onClick={() => setDeliveryTarget(null)} className="rounded-md border border-stone-300 px-4 py-2 text-sm font-semibold">Cancel</button>
              <button type="submit" disabled={busy} className={buttonClass}>{busy ? "Saving…" : "Submit delivery"}</button>
            </div>
          </form>
        </div>
      )}

      {authState === "coordinator" && ready && reviewAction && (
        <div role="dialog" aria-modal="true" aria-labelledby="verify-delivery-title" className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-stone-950/50 p-4">
          <form onSubmit={(event) => void submitVerification(event)} className="my-8 w-full max-w-xl rounded-lg bg-white p-6 shadow-xl">
            <h2 id="verify-delivery-title" className="text-xl font-bold">{reviewAction.decision === "verified" ? "Verify delivery" : "Dispute delivery"}</h2>
            <p className="mt-2 text-sm text-stone-600">{reviewAction.delivery.assistance_delivered} · {reviewAction.delivery.quantity} {reviewAction.delivery.unit} · {reviewAction.delivery.id}</p>
            <label className="mt-4 block text-sm font-semibold">{reviewAction.decision === "disputed" ? "Discrepancy reason (required)" : "Verification notes"}<textarea name="notes" required={reviewAction.decision === "disputed"} maxLength={4000} rows={4} className={fieldClass} /></label>
            <label className="mt-3 block text-sm font-semibold">Evidence reviewed<input name="evidence_reviewed" maxLength={2000} placeholder="Evidence reference(s) or review notes" className={fieldClass} /></label>
            <p className="mt-2 text-xs leading-5 text-stone-500">Verification history is append-only. Disputed submissions remain in the record and may be corrected by a new delivery submission.</p>
            <div className="mt-5 flex justify-end gap-3">
              <button type="button" disabled={busy} onClick={() => setReviewAction(null)} className="rounded-md border border-stone-300 px-4 py-2 text-sm font-semibold">Cancel</button>
              <button type="submit" disabled={busy} className={buttonClass}>{busy ? "Saving…" : reviewAction.decision === "verified" ? "Confirm verification" : "Record dispute"}</button>
            </div>
          </form>
        </div>
      )}

      {authState === "coordinator" && ready && detail && (
        <div role="dialog" aria-modal="true" aria-labelledby="delivery-history-title" className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-stone-950/50 p-4">
          <section className="my-8 max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-lg bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div><h2 id="delivery-history-title" className="text-xl font-bold">Delivery and verification history</h2><p className="mt-1 text-sm text-stone-600">{detail.planned_assistance} · Request {detail.request_id}</p></div>
              <button type="button" onClick={() => { setDetail(null); setDetailError(""); }} className="rounded-md border border-stone-300 px-3 py-2 text-sm font-semibold">Close</button>
            </div>
            {detailError && <p role="alert" className="mt-4 text-sm text-rose-800">{detailError}</p>}
            <div className="mt-4 space-y-3">
              {detail.deliveries.map((delivery) => (
                <article key={delivery.id} className="rounded-md border border-stone-200 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{delivery.assistance_delivered}</h3><StatusTag value={delivery.status} /></div>
                  <p className="mt-1 text-sm text-stone-600">{delivery.quantity} {delivery.unit} · {formatDate(delivery.delivered_at)} · Actual cost {formatInr(delivery.actual_cost_inr)}</p>
                  <p className="mt-1 text-xs text-stone-500">Recorded by coordinator {delivery.recorded_by}</p>
                  {delivery.notes && <p className="mt-2 text-sm">Delivery notes: {delivery.notes}</p>}
                  {delivery.evidence_reference && <p className="mt-1 break-all text-sm">Evidence: {delivery.evidence_reference}</p>}
                  <div className="mt-3 border-t border-stone-100 pt-3">
                    <h4 className="text-xs font-bold uppercase text-stone-500">Verification decisions</h4>
                    {(delivery.verification_history ?? []).length === 0 ? <p className="mt-1 text-sm text-stone-500">No verification decision; submission remains unverified.</p> : (delivery.verification_history ?? []).map((verification) => (
                      <p key={verification.id} className="mt-1 text-sm text-stone-700">
                        <span className="font-semibold capitalize">{verification.decision}</span> · {formatDate(verification.decided_at)} · Verifier {verification.verifier_id}
                        {verification.notes ? ` · ${verification.notes}` : ""}
                        {verification.evidence_reviewed ? ` · Evidence reviewed: ${verification.evidence_reviewed}` : ""}
                      </p>
                    ))}
                  </div>
                </article>
              ))}
              {detail.deliveries.length === 0 && <p className="text-sm text-stone-500">No deliveries recorded.</p>}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
