"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import SiteHeader from "../site-header";
import { getSupabaseAuthClient } from "../coordinator/auth-client";
import {
  displayRequestText,
  formatDate,
  formatInr,
  getActiveCampaigns,
  requestApi,
  type Campaign,
  type PrioritizationResponse,
  type RequestStatus,
} from "../requests/request-api";

const controlClass =
  "mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15";

const priorityClasses: Record<string, string> = {
  critical: "bg-rose-100 text-rose-900",
  high: "bg-orange-100 text-orange-900",
  medium: "bg-amber-100 text-amber-950",
  low: "bg-sky-100 text-sky-900",
};

export default function PrioritizationPage() {
  const [result, setResult] = useState<PrioritizationResponse | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignError, setCampaignError] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<RequestStatus | "">("");
  const [priorityBand, setPriorityBand] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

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
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams({ page: String(page), page_size: "15" });
      if (search.trim()) params.set("search", search.trim());
      if (status) params.set("status", status);
      if (priorityBand) params.set("priority_band", priorityBand);
      if (campaignId) params.set("campaign_id", campaignId);

      setLoading(true);
      setError("");
      try {

        const auth = getSupabaseAuthClient();

        if (!auth) {
          throw new Error("Supabase Auth is not configured.");
        }

        const {
          data: { session },
          error: sessionError,
        } = await auth.auth.getSession();

        if (sessionError) {
          throw new Error(sessionError.message);
        }

        if (!session?.access_token) {
          throw new Error("A valid Supabase access token is required.");
        }

        const data = await requestApi<PrioritizationResponse>(
          `/api/prioritization/requests?${params.toString()}`,
          {
            signal: controller.signal,
            headers: {
              Authorization: `Bearer ${session.access_token}`,
            },
          }
        );

        setResult(data);

      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load request assessments."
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
  }, [campaignId, page, priorityBand, refreshKey, search, status]);

  function updateFilter(update: () => void) {
    setPage(1);
    update();
  }

  const pageCount = result
    ? Math.max(1, Math.ceil(result.total / result.page_size))
    : 1;

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-5 py-9 sm:px-6 sm:py-12">
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
              Decision support · deterministic scoring
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
              AI-assisted prioritization
            </h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-stone-600">
              Recommendations are explainable and based on stored request fields. A human must review every recommendation; scores do not approve, reject, or allocate resources.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setRefreshKey((value) => value + 1)}
            disabled={loading}
            className="w-fit rounded-md border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-700 hover:bg-stone-100 disabled:opacity-60"
          >
            {loading ? "Refreshing…" : "Refresh assessments"}
          </button>
        </div>

        <aside className="mt-6 border-l-4 border-amber-500 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
          Prototype weights and priority bands are not validated humanitarian policy. Missing fields are excluded and the remaining factor weights are renormalized. No assessment is a probability or verified need.
        </aside>

        <section aria-label="Prioritization filters" className="mt-6 grid gap-4 rounded-lg border border-stone-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm font-semibold text-stone-700">
            Search
            <input
              type="search"
              value={search}
              onChange={(event) => updateFilter(() => setSearch(event.target.value))}
              placeholder="Title, description, or location"
              className={controlClass}
            />
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Campaign
            <select
              value={campaignId}
              onChange={(event) => updateFilter(() => setCampaignId(event.target.value))}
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
              onChange={(event) => updateFilter(() => setStatus(event.target.value as RequestStatus | ""))}
              className={controlClass}
            >
              <option value="">All statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="fulfilled">Fulfilled</option>
            </select>
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Priority band
            <select
              value={priorityBand}
              onChange={(event) => updateFilter(() => setPriorityBand(event.target.value))}
              className={controlClass}
            >
              <option value="">All bands</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </label>
        </section>

        <div className="mt-5 flex min-h-7 items-center justify-between text-sm text-stone-600" aria-live="polite">
          <span>{loading ? "Calculating assessments from stored requests…" : result ? `${result.total} assessed requests` : ""}</span>
          {result && <span>Page {page} of {pageCount} · sorted by score</span>}
        </div>

        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-5 text-rose-900">
            <p className="font-semibold">Assessments could not be loaded</p>
            <p className="mt-1 text-sm">{error}</p>
            <button type="button" onClick={() => setRefreshKey((value) => value + 1)} className="mt-3 rounded-md border border-rose-300 px-3 py-2 text-sm font-semibold hover:bg-white">
              Try again
            </button>
          </div>
        )}

        {!error && !loading && result?.items.length === 0 && (
          <div className="mt-3 rounded-lg border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
            <h2 className="text-lg font-semibold">No requests to assess</h2>
            <p className="mt-2 text-sm text-stone-600">Submit a request to generate an explainable assessment from saved data.</p>
            <Link href="/requests/new" className="mt-5 inline-flex rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900">
              Create a request
            </Link>
          </div>
        )}

        {!error && result && result.items.length > 0 && (
          <div className="mt-3 space-y-3">
            {result.items.map((row) => {
              const assessment = row.assessment;
              const band = assessment.priority_band ?? "unscored";
              return (
                <article key={row.id} className="rounded-lg border border-stone-200 bg-white p-5">
                  <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="wrap-break-word text-base font-bold">
                          <Link href={`/requests/${row.id}`} className="hover:text-emerald-800 hover:underline">{displayRequestText(row.title) || "Untitled request"}</Link>
                        </h2>
                      </div>
                      <p className="mt-1 text-sm text-stone-600">{row.location || "Location not recorded"} · {row.people_affected == null ? "People count not recorded" : row.people_affected.toLocaleString("en-IN")} people affected · {formatInr(row.estimated_cost)}</p>
                      <p className="mt-1 text-xs text-stone-500">Urgency: <span className="font-semibold capitalize">{row.urgency ?? "not recorded"}</span> · Status: <span className="font-semibold capitalize">{row.status ?? "unknown"}</span> · Created {formatDate(row.created_at)}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <span className={`rounded-sm px-2.5 py-1 text-xs font-bold uppercase ${priorityClasses[band] ?? "bg-stone-100 text-stone-700"}`}>
                        {assessment.overall_score === null ? "Unscored" : `${band} · ${assessment.overall_score.toFixed(1)}`}
                      </span>
                      <span className="rounded-sm bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-700">
                        {assessment.data_completeness_percentage}% data completeness
                      </span>
                      {assessment.duplicate_warnings.length > 0 && (
                        <span className="rounded-sm bg-orange-100 px-2.5 py-1 text-xs font-semibold text-orange-950">
                          {assessment.duplicate_warnings.length} possible duplicate{assessment.duplicate_warnings.length === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="mt-4 border-l-2 border-emerald-700 pl-3 text-sm leading-6 text-stone-700">{assessment.overall_explanation}</p>

                  {assessment.missing_information.length > 0 && (
                    <div className="mt-3 rounded-md bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-950">
                      <span className="font-bold">Unavailable inputs: </span>
                      {assessment.missing_information.join(" ")}
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-3">
                    <p className="text-xs text-stone-500">Assessment {assessment.algorithm_version} · {formatDate(assessment.assessed_at)}</p>
                    <Link href={`/requests/${row.id}`} className="rounded-md border border-stone-300 px-3 py-2 text-sm font-semibold text-stone-700 hover:border-emerald-800 hover:text-emerald-900">
                      Review factors
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {result && result.total > result.page_size && (
          <nav aria-label="Prioritization pages" className="mt-6 flex items-center justify-between border-t border-stone-200 pt-4">
            <button type="button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1 || loading} className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50">Previous</button>
            <span className="text-sm text-stone-600">{result.total} total</span>
            <button type="button" onClick={() => setPage((value) => Math.min(pageCount, value + 1))} disabled={page >= pageCount || loading} className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50">Next</button>
          </nav>
        )}
      </main>
    </div>
  );
}