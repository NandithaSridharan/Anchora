"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import SiteHeader from "../site-header";
import {
  displayRequestText,
  formatDate,
  formatInr,
  getActiveCampaigns,
  requestApi,
  type Campaign,
  type RequestListResponse,
  type RequestStatus,
  type RequestUrgency,
} from "./request-api";

const selectClass =
  "mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15";

const urgencyColor: Record<RequestUrgency, string> = {
  low: "bg-sky-100 text-sky-800",
  medium: "bg-amber-100 text-amber-900",
  high: "bg-orange-100 text-orange-900",
  critical: "bg-rose-100 text-rose-900",
};

export default function RequestsPage() {
  const [data, setData] = useState<RequestListResponse | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignError, setCampaignError] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<RequestStatus | "">("");
  const [urgency, setUrgency] = useState<RequestUrgency | "">("");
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
      const params = new URLSearchParams({ page: String(page), page_size: "12" });
      if (search.trim()) params.set("search", search.trim());
      if (status) params.set("status", status);
      if (urgency) params.set("urgency", urgency);
      if (campaignId) params.set("campaign_id", campaignId);

      setLoading(true);
      setError("");
      try {
        const result = await requestApi<RequestListResponse>(
          `/api/requests?${params.toString()}`,
          { signal: controller.signal }
        );
        setData(result);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load relief requests."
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
  }, [campaignId, page, refreshKey, search, status, urgency]);

  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  function changeFilter(change: () => void) {
    setPage(1);
    change();
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-5 py-9 sm:px-6 sm:py-12">
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
              Response operations
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
              Relief requests
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-stone-600">
              Requests shown here are retrieved from the relief request database.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setRefreshKey((value) => value + 1)}
              disabled={loading}
              className="rounded-md border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-700 hover:bg-stone-100 disabled:opacity-60"
            >
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <Link
              href="/requests/new"
              className="rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900"
            >
              Create request
            </Link>
          </div>
        </div>

        <section aria-label="Request filters" className="mt-7 grid gap-4 rounded-lg border border-stone-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm font-semibold text-stone-700">
            Search requests
            <input
              type="search"
              value={search}
              onChange={(event) => changeFilter(() => setSearch(event.target.value))}
              placeholder="Title, description, or location"
              className={selectClass}
            />
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Status
            <select
              value={status}
              onChange={(event) => changeFilter(() => setStatus(event.target.value as RequestStatus | ""))}
              className={selectClass}
            >
              <option value="">All statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="fulfilled">Fulfilled</option>
            </select>
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Urgency
            <select
              value={urgency}
              onChange={(event) => changeFilter(() => setUrgency(event.target.value as RequestUrgency | ""))}
              className={selectClass}
            >
              <option value="">All urgency levels</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </select>
          </label>
          <label className="text-sm font-semibold text-stone-700">
            Campaign
            <select
              value={campaignId}
              onChange={(event) => changeFilter(() => setCampaignId(event.target.value))}
              className={selectClass}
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
        </section>

        <div className="mt-5 flex min-h-7 items-center justify-between text-sm text-stone-600" aria-live="polite">
          <span>{loading ? "Loading requests from Supabase…" : data ? `${data.total} requests` : ""}</span>
          {data && <span>Page {page} of {pageCount}</span>}
        </div>

        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-5 text-rose-900">
            <p className="font-semibold">Requests could not be loaded</p>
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

        {!error && !loading && data?.items.length === 0 && (
          <div className="mt-3 rounded-lg border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
            <h2 className="text-lg font-semibold">No requests match these filters</h2>
            <p className="mt-2 text-sm text-stone-600">Clear a filter or submit a new relief request.</p>
            <Link href="/requests/new" className="mt-5 inline-flex rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900">
              Create request
            </Link>
          </div>
        )}

        {!error && data && data.items.length > 0 && (
          <div className="mt-3 space-y-3">
            {data.items.map((request) => (
              <article key={request.id} className="grid gap-4 rounded-lg border border-stone-200 bg-white p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-bold text-stone-900">
                      <Link href={`/requests/${request.id}`} className="hover:text-emerald-800 hover:underline">
                        {displayRequestText(request.title) || "Untitled request"}
                      </Link>
                    </h2>
                  </div>
                  <p className="mt-1 text-sm text-stone-600">{request.location || "Location not recorded"} · {request.people_affected == null ? "People count not recorded" : request.people_affected.toLocaleString("en-IN")} people affected</p>
                  <p className="mt-1 text-xs text-stone-500">Created {formatDate(request.created_at)}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <span className={`rounded-sm px-2.5 py-1 text-xs font-bold uppercase ${request.urgency ? urgencyColor[request.urgency] : "bg-stone-100 text-stone-700"}`}>
                    {request.urgency ?? "not recorded"}
                  </span>
                  <span className="rounded-sm bg-stone-100 px-2.5 py-1 text-xs font-semibold capitalize text-stone-700">
                    {request.status ?? "unknown"}
                  </span>
                  <span className="min-w-28 text-right text-sm font-bold text-stone-900">
                    {formatInr(request.estimated_cost)}
                  </span>
                  <Link href={`/requests/${request.id}`} aria-label={`View ${displayRequestText(request.title) || "untitled request"}`} className="rounded-md border border-stone-300 px-3 py-2 text-sm font-semibold text-stone-700 hover:border-emerald-800 hover:text-emerald-900">
                    Details
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}

        {data && data.total > data.page_size && (
          <nav aria-label="Request pages" className="mt-6 flex items-center justify-between border-t border-stone-200 pt-4">
            <button
              type="button"
              onClick={() => setPage((value) => Math.max(1, value - 1))}
              disabled={page <= 1 || loading}
              className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
            >
              Previous
            </button>
            <span className="text-sm text-stone-600">{data.total} total</span>
            <button
              type="button"
              onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
              disabled={page >= pageCount || loading}
              className="rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
            >
              Next
            </button>
          </nav>
        )}
      </main>
    </div>
  );
}