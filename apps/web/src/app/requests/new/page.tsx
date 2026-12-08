"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import SiteHeader from "../../site-header";
import {
  requestApi,
  type Campaign,
  type CampaignListResponse,
  type ReliefRequest,
  type RequestUrgency,
} from "../request-api";

const inputClass =
  "mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15";

export default function NewRequestPage() {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [peopleAffected, setPeopleAffected] = useState("");
  const [urgency, setUrgency] = useState<RequestUrgency>("medium");
  const [estimatedCost, setEstimatedCost] = useState("");

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState("");
  const [campaignsLoading, setCampaignsLoading] = useState(true);
  const [campaignError, setCampaignError] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [createdRequest, setCreatedRequest] = useState<ReliefRequest | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadCampaigns() {
      setCampaignsLoading(true);
      setCampaignError("");

      try {
        const result = await requestApi<CampaignListResponse>(
          "/api/campaigns",
          { signal: controller.signal }
        );

        if (!controller.signal.aborted) {
          setCampaigns(
            (result.items ?? []).filter(
              (campaign) => campaign.status === "active"
            )
          );
        }
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setCampaignError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load active campaigns."
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setCampaignsLoading(false);
        }
      }
    }

    loadCampaigns();
    return () => controller.abort();
  }, []);

  async function submitRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");

    if (!campaignId) {
      setError("Please select a campaign before submitting your request.");
      setLoading(false);
      return;
    }

    try {
      const result = await requestApi<ReliefRequest>("/api/requests", {
        method: "POST",
        body: JSON.stringify({
          campaign_id: campaignId,
          title,
          description,
          location,
          people_affected: Number(peopleAffected),
          urgency,
          estimated_cost: Number(estimatedCost),
        }),
      });
      setCreatedRequest(result);
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "The relief request could not be submitted."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-4xl px-5 py-9 sm:px-6 sm:py-12">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
          Response operations
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
          Submit a relief request
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-stone-600">
          Describe the immediate need and who it affects. New requests are saved with pending status.
        </p>

        {createdRequest ? (
          <section aria-live="polite" className="mt-8 rounded-lg border border-emerald-200 bg-emerald-50 p-6">
            <h2 className="text-lg font-bold text-emerald-950">Request submitted</h2>
            <p className="mt-2 text-sm text-emerald-900">
              Your request was saved to Supabase with pending status.
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <Link href={`/requests/${createdRequest.id}`} className="rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900">
                View request
              </Link>
              <Link href="/requests" className="rounded-md border border-emerald-800 px-4 py-2.5 text-sm font-semibold text-emerald-950 hover:bg-white">
                All requests
              </Link>
            </div>
          </section>
        ) : (
          <form onSubmit={submitRequest} className="mt-8 space-y-6 rounded-lg border border-stone-200 bg-white p-5 sm:p-7">
            <label className="block text-sm font-semibold text-stone-800">
              Campaign
              <select
                id="campaign"
                name="campaign_id"
                value={campaignId}
                onChange={(event) => setCampaignId(event.target.value)}
                required
                disabled={campaignsLoading || campaigns.length === 0}
                className={`${inputClass} disabled:bg-stone-100 disabled:text-stone-600`}
              >
                <option value="">
                  {campaignsLoading
                    ? "Loading campaigns..."
                    : campaigns.length === 0
                      ? "No active campaigns available"
                      : "Select a campaign"}
                </option>
                {campaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>
                    {campaign.title}
                  </option>
                ))}
              </select>

              {campaignError && (
                <span role="alert" className="mt-1 block text-xs text-rose-700">
                  {campaignError}
                </span>
              )}
              {!campaignsLoading && !campaignError && campaigns.length === 0 && (
                <span className="mt-1 block text-xs font-normal text-amber-700">
                  There are currently no active campaigns to select.
                </span>
              )}
            </label>

            <label className="block text-sm font-semibold text-stone-800">
              Request title
              <input
                id="request-title"
                name="title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                required
                maxLength={160}
                autoComplete="off"
                placeholder="For example, emergency drinking water"
                className={inputClass}
              />
            </label>

            <label className="block text-sm font-semibold text-stone-800">
              Description
              <textarea
                id="request-description"
                name="description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                required
                maxLength={5000}
                rows={5}
                placeholder="Explain what is needed and the situation on the ground."
                className={`${inputClass} resize-y`}
              />
              <span className="mt-1 block text-xs font-normal text-stone-500">
                Maximum 5,000 characters.
              </span>
            </label>

            <label className="block text-sm font-semibold text-stone-800">
              Location
              <input
                id="request-location"
                name="location"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                required
                maxLength={200}
                autoComplete="address-level2"
                placeholder="Area, town, or district"
                className={inputClass}
              />
            </label>

            <div className="grid gap-5 sm:grid-cols-2">
              <label className="block text-sm font-semibold text-stone-800">
                People affected
                <input
                  id="people-affected"
                  name="people_affected"
                  type="number"
                  value={peopleAffected}
                  onChange={(event) => setPeopleAffected(event.target.value)}
                  required
                  min={1}
                  step={1}
                  inputMode="numeric"
                  className={inputClass}
                />
                <span className="mt-1 block text-xs font-normal text-stone-500">
                  Enter a whole number greater than zero.
                </span>
              </label>

              <label className="block text-sm font-semibold text-stone-800">
                Urgency
                <select
                  id="urgency"
                  name="urgency"
                  value={urgency}
                  onChange={(event) =>
                    setUrgency(event.target.value as RequestUrgency)
                  }
                  className={inputClass}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </label>
            </div>

            <label className="block text-sm font-semibold text-stone-800">
              Estimated cost (INR)
              <div className="relative mt-1.5">
                <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-stone-500">₹</span>
                <input
                  id="estimated-cost"
                  name="estimated_cost"
                  type="number"
                  value={estimatedCost}
                  onChange={(event) => setEstimatedCost(event.target.value)}
                  required
                  min="0.01"
                  max="10000000"
                  step="0.01"
                  inputMode="decimal"
                  className={`${inputClass} pl-8`}
                />
              </div>
              <span className="mt-1 block text-xs font-normal text-stone-500">
                Positive amount, up to ₹1,00,00,000.
              </span>
            </label>

            {error && (
              <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
                <p className="font-semibold">Request not submitted</p>
                <p className="mt-1">{error}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 border-t border-stone-200 pt-5">
              <button
                type="submit"
                disabled={loading || campaignsLoading || campaigns.length === 0 || !campaignId}
                className="rounded-md bg-emerald-800 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? "Submitting request…" : "Submit request"}
              </button>
              <Link href="/requests" className="text-sm font-semibold text-stone-600 hover:text-stone-900">
                Cancel
              </Link>
              <span className="text-xs text-stone-500">
                New submissions are stored as pending.
              </span>
            </div>
          </form>
        )}
      </main>
    </div>
  );
}
