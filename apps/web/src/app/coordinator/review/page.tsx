"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import SiteHeader from "../../site-header";
import {
  displayRequestText,
  formatDate,
  formatInr,
  getActiveCampaigns,
  requestApi,
  type Campaign,
  type PrioritizationResponse,
  type PrioritizedRequest,
  type RequestReviewDecision,
  type RequestReviewHistoryItem,
  type RequestStatus,
  type RequestUrgency,
} from "../../requests/request-api";
import { getSupabaseAuthClient } from "../auth-client";

const controlClass =
  "mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15";

const priorityClasses: Record<string, string> = {
  critical: "bg-rose-100 text-rose-900",
  high: "bg-orange-100 text-orange-900",
  medium: "bg-amber-100 text-amber-950",
  low: "bg-sky-100 text-sky-900",
};

type SortBy = "priority" | "created_at";
type ReviewAction = {
  request: PrioritizedRequest;
  decision: "approved" | "rejected";
};
type CoordinatorAuthStatus =
  | "checking"
  | "unauthenticated"
  | "coordinator"
  | "forbidden"
  | "error";

export default function CoordinatorReviewPage() {
  const [authStatus, setAuthStatus] =
    useState<CoordinatorAuthStatus>("checking");
  const [authToken, setAuthToken] = useState("");
  const [coordinatorEmail, setCoordinatorEmail] = useState("");
  const [authError, setAuthError] = useState("");
  const [result, setResult] = useState<PrioritizationResponse | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignError, setCampaignError] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<RequestStatus | "pending" | "">("pending");
  const [urgency, setUrgency] = useState<RequestUrgency | "">("");
  const [priorityBand, setPriorityBand] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("priority");
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reviewAction, setReviewAction] = useState<ReviewAction | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [decisionLoading, setDecisionLoading] = useState(false);
  const [decisionError, setDecisionError] = useState("");
  const [decisionFeedback, setDecisionFeedback] = useState("");
  const [reviewPersistenceReady, setReviewPersistenceReady] = useState(false);
  const [reviewPersistenceError, setReviewPersistenceError] = useState("");
  const [historyRequestId, setHistoryRequestId] = useState("");
  const [reviewHistory, setReviewHistory] =
    useState<RequestReviewHistoryItem[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");

  useEffect(() => {
    let active = true;
    const auth = getSupabaseAuthClient();
    if (!auth) {
      queueMicrotask(() => {
        if (!active) return;
        setAuthStatus("error");
        setAuthError(
          "Supabase Auth is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY."
        );
      });
      return () => {
        active = false;
      };
    }
    const authClient = auth;

    async function verifySession(session: Session | null) {
      if (!active) return;
      if (!session) {
        setAuthToken("");
        setCoordinatorEmail("");
        setReviewPersistenceReady(false);
        setReviewPersistenceError("");
        setAuthError("");
        setAuthStatus("unauthenticated");
        return;
      }

      setAuthStatus("checking");
      setAuthToken("");
      setReviewPersistenceReady(false);
      setReviewPersistenceError("");
      try {
        const identity = await requestApi<{
          user_id: string;
          email: string | null;
          role: "coordinator";
        }>("/api/coordinator/me", {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!active) return;
        if (identity.role !== "coordinator") {
          setAuthStatus("forbidden");
          setAuthError("The backend did not confirm coordinator access.");
          setAuthToken("");
          return;
        }
        setAuthToken(session.access_token);
        setCoordinatorEmail(identity.email ?? "");
        setAuthError("");
        setAuthStatus("coordinator");
      } catch (verificationError) {
        if (!active) return;
        const message =
          verificationError instanceof Error
            ? verificationError.message
            : "Unable to verify coordinator access.";
        setAuthToken("");
        setReviewPersistenceReady(false);
        setAuthError(message);
        setAuthStatus(
          message.toLowerCase().includes("authorized coordinator")
            ? "forbidden"
            : message.toLowerCase().includes("invalid or expired")
              ? "unauthenticated"
              : "error"
        );
      }
    }

    void authClient.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) {
        setAuthError(sessionError.message);
        setAuthStatus("error");
      } else {
        void verifySession(data.session);
      }
    });

    const {
      data: { subscription },
    } = authClient.auth.onAuthStateChange((_event, session) => {
      window.setTimeout(() => {
        void verifySession(session);
      }, 0);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getActiveCampaigns(controller.signal)
      .then(setCampaigns)
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) {
          setCampaignError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load active campaigns."
          );
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (authStatus !== "coordinator" || !authToken) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams({
        page: String(page),
        page_size: "15",
        sort_by: sortBy,
      });
      if (search.trim()) params.set("search", search.trim());
      if (status) params.set("status", status);
      if (urgency) params.set("urgency", urgency);
      if (priorityBand) params.set("priority_band", priorityBand);
      if (campaignId) params.set("campaign_id", campaignId);

      setLoading(true);
      setError("");
      try {
        const data = await requestApi<PrioritizationResponse>(
          `/api/coordinator/review/requests?${params.toString()}`,
          {
            signal: controller.signal,
            headers: { Authorization: `Bearer ${authToken}` },
          }
        );
        setResult(data);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load the coordinator review queue."
          );
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, search.trim() ? 250 : 0);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    campaignId,
    page,
    priorityBand,
    refreshKey,
    search,
    sortBy,
    status,
    urgency,
    authStatus,
    authToken,
  ]);

  useEffect(() => {
    if (authStatus !== "coordinator" || !authToken) {
      return;
    }
    const controller = new AbortController();
    void requestApi<{ available: boolean }>(
      "/api/coordinator/review/readiness",
      {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${authToken}` },
      }
    )
      .then(({ available }) => {
        if (available) setReviewPersistenceReady(true);
        else setReviewPersistenceError("Atomic request review persistence is not installed.");
      })
      .catch((readinessError) => {
        if (!controller.signal.aborted) {
          setReviewPersistenceError(
            readinessError instanceof Error
              ? readinessError.message
              : "Atomic request review persistence is unavailable."
          );
        }
      });
    return () => controller.abort();
  }, [authStatus, authToken]);

  function updateFilter(update: () => void) {
    setPage(1);
    update();
  }

  const pageCount = result
    ? Math.max(1, Math.ceil(result.total / result.page_size))
    : 1;
  const auth = getSupabaseAuthClient();

  async function signOut() {
    if (!auth) return;
    const { error: signOutError } = await auth.auth.signOut();
    if (signOutError) {
      setAuthError(signOutError.message);
      setAuthStatus("error");
    }
  }

  async function submitReviewDecision() {
    if (!reviewAction || !authToken) return;
    setDecisionLoading(true);
    setDecisionError("");
    setDecisionFeedback("");
    try {
      const decision = await requestApi<RequestReviewDecision>(
        `/api/coordinator/review/requests/${reviewAction.request.id}/decision`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${authToken}` },
          body: JSON.stringify({
            decision: reviewAction.decision,
            reason:
              reviewAction.decision === "rejected"
                ? rejectionReason.trim()
                : null,
          }),
        }
      );
      setDecisionFeedback(
        `Request ${decision.request_id} was ${decision.status} by the backend at ${formatDate(decision.decided_at)}.`
      );
      setReviewAction(null);
      setRejectionReason("");
      setRefreshKey((value) => value + 1);
    } catch (saveError) {
      setDecisionError(
        saveError instanceof Error
          ? saveError.message
          : "The review decision could not be saved."
      );
    } finally {
      setDecisionLoading(false);
    }
  }

  async function toggleReviewHistory(requestId: string) {
    if (historyRequestId === requestId) {
      setHistoryRequestId("");
      setReviewHistory(null);
      setHistoryError("");
      return;
    }
    if (!authToken) return;
    setHistoryRequestId(requestId);
    setHistoryLoading(true);
    setReviewHistory(null);
    setHistoryError("");
    try {
      const response = await requestApi<{ items: RequestReviewHistoryItem[] }>(
        `/api/coordinator/review/requests/${requestId}/history`,
        { headers: { Authorization: `Bearer ${authToken}` } }
      );
      setReviewHistory(response.items);
    } catch (loadError) {
      setHistoryError(
        loadError instanceof Error
          ? loadError.message
          : "Review history could not be loaded."
      );
    } finally {
      setHistoryLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-5 py-9 sm:px-6 sm:py-12">
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
              Coordinator workflow · human-reviewed decisions
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
              Request review queue
            </h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-stone-600">
              Inspect deterministic assessments, then explicitly approve or
              reject pending requests. Scores support review; they never make
              decisions automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setRefreshKey((value) => value + 1)}
            disabled={loading}
            className="w-fit rounded-md border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-700 hover:bg-stone-100 disabled:opacity-60"
          >
            {loading ? "Refreshing…" : "Refresh queue"}
          </button>
        </div>

        {authStatus === "checking" && (
          <p role="status" className="mt-6 text-sm text-stone-600">
            Checking your Supabase session and coordinator access…
          </p>
        )}

        {authStatus === "unauthenticated" && (
          <section className="mt-6 rounded-lg border border-stone-200 bg-white p-6">
            <h2 className="text-lg font-bold">Sign in required</h2>
            <p className="mt-2 text-sm text-stone-600">
              The coordinator review queue requires a valid Supabase session
              and backend-verified coordinator access.
            </p>
            <Link
              href="/coordinator/sign-in"
              className="mt-4 inline-flex rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900"
            >
              Coordinator sign in
            </Link>
          </section>
        )}

        {authStatus === "forbidden" && (
          <section role="alert" className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-6 text-amber-950">
            <h2 className="text-lg font-bold">Coordinator access not granted</h2>
            <p className="mt-2 text-sm">
              {authError || "This authenticated account is not in the backend coordinator allowlist."}
            </p>
            <button type="button" onClick={() => void signOut()} className="mt-4 rounded-md border border-amber-700 px-4 py-2 text-sm font-semibold">
              Sign out
            </button>
          </section>
        )}

        {authStatus === "error" && (
          <section role="alert" className="mt-6 rounded-lg border border-rose-200 bg-rose-50 p-6 text-rose-950">
            <h2 className="text-lg font-bold">Coordinator authentication unavailable</h2>
            <p className="mt-2 text-sm">{authError}</p>
            <Link href="/coordinator/sign-in" className="mt-4 inline-flex rounded-md border border-rose-300 px-4 py-2 text-sm font-semibold">
              Return to sign in
            </Link>
          </section>
        )}

        {authStatus === "coordinator" && (
          <>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-stone-200 bg-white px-4 py-3">
              <p className="text-sm text-stone-700">
                Signed in as <span className="font-semibold">{coordinatorEmail || "verified coordinator"}</span>
              </p>
              <button type="button" onClick={() => void signOut()} className="rounded-md border border-stone-300 px-3 py-2 text-sm font-semibold text-stone-700 hover:bg-stone-50">
                Sign out
              </button>
            </div>

            <aside className="mt-5 border-l-4 border-amber-500 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
              Decisions are authorized by the backend using the verified
              Supabase identity and server-side coordinator allowlist. The
              migration readiness check gates decision controls on atomic
              database persistence.
            </aside>

            {!reviewPersistenceReady && (
              <p role="status" className="mt-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                {reviewPersistenceError ||
                  "Checking that the atomic request-review migration is installed; decision controls remain disabled."}
              </p>
            )}

            {decisionFeedback && (
              <p role="status" className="mt-4 rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950">
                {decisionFeedback}
              </p>
            )}

            <section
          aria-label="Review queue filters"
          className="mt-6 grid gap-4 rounded-lg border border-stone-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          <label className="text-sm font-semibold text-stone-700">
            Search requests
            <input
              type="search"
              value={search}
              onChange={(event) =>
                updateFilter(() => setSearch(event.target.value))
              }
              placeholder="Title, description, or location"
              className={controlClass}
            />
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Campaign
            <select
              value={campaignId}
              onChange={(event) =>
                updateFilter(() => setCampaignId(event.target.value))
              }
              className={controlClass}
            >
              <option value="">All campaigns</option>
              {campaigns.map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.title}
                </option>
              ))}
            </select>
            {campaignError && (
              <span role="alert" className="mt-1 block text-xs font-normal text-rose-800">
                {campaignError}
              </span>
            )}
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Request status
            <select
              value={status}
              onChange={(event) =>
                updateFilter(() =>
                  setStatus(event.target.value as RequestStatus | "")
                )
              }
              className={controlClass}
            >
              <option value="pending">Awaiting review · Pending</option>
              <option value="">All statuses</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="fulfilled">Fulfilled</option>
            </select>
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Urgency
            <select
              value={urgency}
              onChange={(event) =>
                updateFilter(() =>
                  setUrgency(event.target.value as RequestUrgency | "")
                )
              }
              className={controlClass}
            >
              <option value="">All urgency levels</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Priority band
            <select
              value={priorityBand}
              onChange={(event) =>
                updateFilter(() => setPriorityBand(event.target.value))
              }
              className={controlClass}
            >
              <option value="">All priority bands</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Sort requests
            <select
              value={sortBy}
              onChange={(event) =>
                updateFilter(() => setSortBy(event.target.value as SortBy))
              }
              className={controlClass}
            >
              <option value="priority">Priority score · highest first</option>
              <option value="created_at">Submission date · newest first</option>
            </select>
          </label>
        </section>

        <div
          className="mt-5 flex min-h-7 items-center justify-between text-sm text-stone-600"
          aria-live="polite"
        >
          <span>
            {loading
              ? "Loading request assessments…"
              : result
                ? `${result.total} requests in this view`
                : ""}
          </span>
          {result && (
            <span>
              Page {page} of {pageCount}
            </span>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-5 text-rose-900"
          >
            <p className="font-semibold">Review queue could not be loaded</p>
            <p className="mt-1 text-sm">{error}</p>
            <button
              type="button"
              onClick={() => setRefreshKey((value) => value + 1)}
              className="mt-3 rounded-md border border-rose-300 px-3 py-2 text-sm font-semibold hover:bg-white"
            >
              Try again
            </button>
          </div>
        )}

        {!error && !loading && result?.items.length === 0 && (
          <div className="mt-3 rounded-lg border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
            <h2 className="text-lg font-semibold">No requests in this queue</h2>
            <p className="mt-2 text-sm text-stone-600">
              There are no requests matching these filters. Pending is the
              default review queue; requests are not automatically approved.
            </p>
          </div>
        )}

        {!error && result && result.items.length > 0 && (
          <div className="mt-3 space-y-3">
            {result.items.map((row) => {
              const assessment = row.assessment;
              const band = assessment.priority_band ?? "unscored";
              const duplicateWarnings = assessment.duplicate_warnings ?? [];

              return (
                <article
                  key={row.id}
                  className="rounded-lg border border-stone-200 bg-white p-5"
                >
                  <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="wrap-break-word text-base font-bold">
                          <Link
                            href={`/requests/${row.id}`}
                            className="hover:text-emerald-800 hover:underline"
                          >
                            {displayRequestText(row.title) || "Untitled request"}
                          </Link>
                        </h2>
                        <span className="rounded-sm bg-stone-100 px-2 py-0.5 text-xs font-bold uppercase text-stone-700">
                          {row.status ?? "Status unknown"}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-stone-600">
                        {row.location || "Location not recorded"} ·{" "}
                        {row.people_affected == null
                          ? "People affected not recorded"
                          : `${row.people_affected.toLocaleString("en-IN")} people affected`}{" "}
                        · Estimated {formatInr(row.estimated_cost)}
                      </p>
                      <p className="mt-1 text-xs text-stone-500">
                        Campaign:{" "}
                        {row.campaign_title ?? row.campaign_id ?? "Not recorded"}{" "}
                        · Submitted {formatDate(row.created_at)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <span
                        className={`rounded-sm px-2.5 py-1 text-xs font-bold uppercase ${priorityClasses[band] ?? "bg-stone-100 text-stone-700"}`}
                      >
                        {assessment.overall_score === null
                          ? "Unscored"
                          : `${band} · ${assessment.overall_score.toFixed(1)}`}
                      </span>
                      <span className="rounded-sm bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-700">
                        {assessment.data_completeness_percentage}% complete
                      </span>
                      {duplicateWarnings.length > 0 && (
                        <span className="rounded-sm bg-orange-100 px-2.5 py-1 text-xs font-semibold text-orange-950">
                          {duplicateWarnings.length} possible duplicate
                          {duplicateWarnings.length === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="mt-4 border-l-2 border-emerald-700 pl-3 text-sm leading-6 text-stone-700">
                    {assessment.overall_explanation}
                  </p>

                  {assessment.missing_information.length > 0 && (
                    <div className="mt-3 rounded-md bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-950">
                      <span className="font-bold">Missing assessment inputs: </span>
                      {assessment.missing_information.join(" ")}
                    </div>
                  )}

                  {duplicateWarnings.length > 0 && (
                    <div className="mt-3 rounded-md bg-orange-50 px-3 py-2.5 text-xs leading-5 text-orange-950">
                      <p className="font-bold">
                        Verify possible duplicates manually
                      </p>
                      <ul className="mt-1 list-inside list-disc">
                        {duplicateWarnings.map((warning) => (
                          <li key={warning.candidate_request_id}>
                            <Link
                              href={`/requests/${warning.candidate_request_id}`}
                              className="underline"
                            >
                              Request {warning.candidate_request_id}
                            </Link>{" "}
                            · {warning.similarity_score}% text similarity ·{" "}
                            {warning.explanation}
                          </li>
                        ))}
                      </ul>
                      <p className="mt-1">
                        Similarity is not proof of duplication, fraud, or
                        ineligibility.
                      </p>
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-3">
                    <p className="text-xs text-stone-500">
                      Assessment {assessment.algorithm_version} ·{" "}
                      {formatDate(assessment.assessed_at)} · Current status:{" "}
                      <span className="font-semibold capitalize">
                        {row.status ?? "unknown"}
                      </span>
                    </p>
                    <Link
                      href={`/requests/${row.id}`}
                      className="rounded-md border border-stone-300 px-3 py-2 text-sm font-semibold text-stone-700 hover:border-emerald-800 hover:text-emerald-900"
                    >
                      Inspect request and factors
                    </Link>
                  </div>
                  {row.status === "pending" && (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!reviewPersistenceReady}
                        onClick={() => {
                          setDecisionError("");
                          setReviewAction({ request: row, decision: "approved" });
                        }}
                        className="rounded-md bg-emerald-800 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Approve request
                      </button>
                      <button
                        type="button"
                        disabled={!reviewPersistenceReady}
                        onClick={() => {
                          setDecisionError("");
                          setRejectionReason("");
                          setReviewAction({ request: row, decision: "rejected" });
                        }}
                        className="rounded-md border border-rose-300 px-3 py-2 text-sm font-semibold text-rose-900 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Reject request
                      </button>
                    </div>
                  )}
                  <div className="mt-3">
                    <button
                      type="button"
                      disabled={!reviewPersistenceReady}
                      onClick={() => void toggleReviewHistory(row.id)}
                      className="text-sm font-semibold text-emerald-900 underline disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {historyRequestId === row.id ? "Hide review history" : "View review history"}
                    </button>
                    {historyRequestId === row.id && (
                      <div className="mt-2 rounded-md bg-stone-50 p-3 text-sm">
                        {historyLoading && <p role="status">Loading review history…</p>}
                        {historyError && <p role="alert" className="text-rose-800">{historyError}</p>}
                        {!historyLoading && !historyError && reviewHistory?.length === 0 && (
                          <p className="text-stone-600">No review decision has been recorded.</p>
                        )}
                        {reviewHistory?.map((item) => (
                          <p key={item.id} className="text-stone-700">
                            <span className="font-semibold capitalize">{item.decision}</span>
                            {item.reason ? ` · ${item.reason}` : ""}
                            {" · "}{formatDate(item.decided_at)}
                            {" · Coordinator "}{item.coordinator_id}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {reviewAction && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="review-confirm-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4"
          >
            <section className="w-full max-w-lg rounded-lg bg-white p-6 shadow-xl">
              <h2 id="review-confirm-title" className="text-xl font-bold">
                Confirm {reviewAction.decision === "approved" ? "approval" : "rejection"}
              </h2>
              <p className="mt-2 text-sm leading-6 text-stone-600">
                This changes the request status and records your verified coordinator identity. It does not record a payment or mark the request fulfilled.
              </p>
              <p className="mt-3 rounded-md bg-stone-50 p-3 text-sm font-semibold">
                {displayRequestText(reviewAction.request.title) || "Untitled request"}
              </p>
              {reviewAction.decision === "rejected" && (
                <label className="mt-4 block text-sm font-semibold">
                  Reason for rejection
                  <textarea
                    value={rejectionReason}
                    onChange={(event) => setRejectionReason(event.target.value)}
                    maxLength={2000}
                    rows={4}
                    className={controlClass}
                    required
                  />
                </label>
              )}
              {decisionError && (
                <p role="alert" className="mt-3 text-sm text-rose-800">{decisionError}</p>
              )}
              <div className="mt-5 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={decisionLoading}
                  onClick={() => {
                    setReviewAction(null);
                    setDecisionError("");
                  }}
                  className="rounded-md border border-stone-300 px-4 py-2 text-sm font-semibold disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    decisionLoading ||
                    (reviewAction.decision === "rejected" && !rejectionReason.trim())
                  }
                  onClick={() => void submitReviewDecision()}
                  className={`rounded-md px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${
                    reviewAction.decision === "approved"
                      ? "bg-emerald-800"
                      : "bg-rose-800"
                  }`}
                >
                  {decisionLoading
                    ? "Saving…"
                    : `Confirm ${reviewAction.decision === "approved" ? "approval" : "rejection"}`}
                </button>
              </div>
            </section>
          </div>
        )}

        {result && result.total > result.page_size && (
          <nav
            aria-label="Review queue pages"
            className="mt-6 flex items-center justify-between border-t border-stone-200 pt-4"
          >
            <button
              type="button"
              onClick={() => setPage((value) => Math.max(1, value - 1))}
              disabled={page <= 1 || loading}
              className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50"
            >
              Previous
            </button>
            <span className="text-sm text-stone-600">{result.total} total</span>
            <button
              type="button"
              onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
              disabled={page >= pageCount || loading}
              className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50"
            >
              Next
            </button>
          </nav>
        )}

        <section className="mt-7 rounded-lg border border-stone-200 bg-white p-5">
          <h2 className="font-bold">Allocation recommendation</h2>
          <p className="mt-1 text-sm leading-6 text-stone-600">
            Allocation plans are not persisted or linked to review decisions.
            Compare hypothetical strategies in the existing preview simulator;
            no funds are distributed and request status is not changed.
          </p>
          <Link
            href="/allocation"
            className="mt-4 inline-flex rounded-md border border-stone-300 px-4 py-2.5 text-sm font-semibold text-stone-700 hover:border-emerald-800 hover:text-emerald-900"
          >
            Open allocation preview
          </Link>
        </section>
          </>
        )}
      </main>
    </div>
  );
}
