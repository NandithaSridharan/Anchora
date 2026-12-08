
"use client";

import { useEffect, useState } from "react";
import SiteHeader from "../site-header";

const apiUrl =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

type Campaign = {
  id: string;
  title: string;
  disaster_type: string | null;
  location: string | null;
  description: string | null;
  target_amount: number | string | null;
  currency_code: string | null;
  status: string;
};

type Payment = {
  paypal_order_id: string;
  amount: string;
  currency: string;
  captured_at?: string | null;
};

type DashboardData = {
  campaign: {
    id: string;
    title: string;
    disaster_type: string;
    location: string;
    description: string;
    target_amount: number | string;
    status: string;
  };
  sandbox: boolean;
  completed_payment_count: number;
  total_contributions_usd: string;
  recent_payments: Payment[];
};

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState("");

  useEffect(() => {
  let cancelled = false;

  async function loadCampaigns() {
    try {
      const response = await fetch(`${apiUrl}/api/campaigns`, {
        cache: "no-store",
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error("Unable to load campaigns.");
      }

      const items = Array.isArray(result.items) ? result.items : [];

      if (!cancelled) {
        setCampaigns(items);

        if (items.length > 0) {
          setSelectedCampaignId(items[0].id);
        }
      }
    } catch (err) {
      if (!cancelled) {
        setError(
          err instanceof Error ? err.message : "Unable to load campaigns."
        );
        setLoading(false);
      }
    }
  }

  void loadCampaigns();

  return () => {
    cancelled = true;
  };
}, []);
useEffect(() => {
  if (!selectedCampaignId) return;

  let cancelled = false;

  async function loadDashboard() {
    setLoading(true);
    setError("");
    setData(null);

    try {
      const response = await fetch(
        `${apiUrl}/api/dashboard/summary?campaign_id=${encodeURIComponent(selectedCampaignId)}`,
        { cache: "no-store" }
      );

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.detail ?? "Unable to load campaign data."
        );
      }

      if (!cancelled) {
        setData(result);
      }
    } catch (err) {
      if (!cancelled) {
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load dashboard."
        );
      }
    } finally {
      if (!cancelled) setLoading(false);
    }
  }

  void loadDashboard();

  return () => {
    cancelled = true;
  };
}, [selectedCampaignId]);
  const money = (amount: string | number, currency: string) =>
    new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(Number(amount));

  return (
    <main className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />

      <section className="mx-auto max-w-6xl px-6 py-10">
        <p className="text-sm font-semibold uppercase tracking-widest text-emerald-700">
          Disaster relief coordination
        </p>

        <div className="mt-3 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
              Campaign dashboard
            </h1>
            <div className="mt-6 max-w-md">
  <label
    htmlFor="campaign-select"
    className="mb-2 block text-sm font-semibold text-stone-700"
  >
    Select campaign
  </label>

  <select
    id="campaign-select"
    value={selectedCampaignId}
    onChange={(e) => setSelectedCampaignId(e.target.value)}
    className="w-full rounded-lg border border-stone-300 bg-white px-4 py-3 text-sm"
  >
    {campaigns.map((campaign) => (
      <option key={campaign.id} value={campaign.id}>
        {campaign.title}
      </option>
    ))}
  </select>
</div>
            <p className="mt-2 text-stone-600">
              Track simulated contributions and campaign information.
            </p>
          </div>

          <a
            href="/checkout"
            className="inline-flex w-fit rounded-lg bg-emerald-700 px-5 py-3 font-semibold text-white hover:bg-emerald-800"
          >
            Test a contribution
          </a>
          <a
            href="/prioritization"
            className="inline-flex w-fit rounded-lg border border-stone-300 bg-white px-5 py-3 font-semibold text-stone-800 hover:border-emerald-800 hover:text-emerald-900"
          >
            Review request priorities
          </a>
        </div>

       

        {error && (
          <div
            role="alert"
            className="mt-8 rounded-xl border border-red-200 bg-red-50 p-5 text-red-800"
          >
            <p className="font-semibold">Dashboard could not load</p>
            <p className="mt-1 text-sm">{error}</p>
            <button
              onClick={() => window.location.reload()}
              className="mt-3 rounded-lg border border-red-300 px-4 py-2 text-sm font-semibold"
            >
              Retry
            </button>
          </div>
        )}

        {data && (
          <>
            <div className="mt-8 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
              <div className="flex flex-wrap items-center gap-3">
                <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold uppercase text-emerald-800">
                  {data.campaign.status}
                </span>
                <span className="text-sm text-stone-500">
                  {data.campaign.disaster_type} relief
                </span>
              </div>

              <h2 className="mt-4 text-2xl font-bold">
                {data.campaign.title}
              </h2>

              <p className="mt-2 text-stone-600">
                {data.campaign.location}
              </p>

              <p className="mt-4 max-w-3xl leading-7 text-stone-600">
                {data.campaign.description}
              </p>

              <div className="mt-6 border-t border-stone-100 pt-5">
                <p className="text-sm text-stone-500">
                  Campaign target
                </p>
                <p className="mt-1 text-2xl font-bold">
                  {money(data.campaign.target_amount, "INR")}
                </p>
                <p className="mt-1 text-xs text-stone-500">
                  Target displayed in INR.
                  are recorded separately in USD.
                </p>
              </div>
            </div>

            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-stone-200 bg-white p-6">
                <p className="text-sm text-stone-500">
                  Completed Sandbox contributions
                </p>
                <p className="mt-3 text-3xl font-bold">
                  {money(data.total_contributions_usd, "USD")}
                </p>
                <p className="mt-2 text-sm text-stone-500">
                  
                </p>
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-6">
                <p className="text-sm text-stone-500">
                  Successful test transactions
                </p>
                <p className="mt-3 text-3xl font-bold">
                  {data.completed_payment_count}
                </p>
                <p className="mt-2 text-sm text-stone-500">
                  Completed USD payments linked to this campaign.
                </p>
              </div>
            </div>

            <section className="mt-8 overflow-hidden rounded-2xl border border-stone-200 bg-white">
              <div className="border-b border-stone-200 p-6">
                <h2 className="text-xl font-bold">
                  Recent transactions
                </h2>
                <p className="mt-1 text-sm text-stone-500">
                  Payment records retrieved from the backend.
                </p>
              </div>

              {data.recent_payments.length === 0 ? (
                <p className="p-6 text-stone-600">
                  No completed transactions have been recorded
                  for this campaign yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-stone-50 text-stone-500">
                      <tr>
                        <th className="px-6 py-4 font-medium">
                          Transaction
                        </th>
                        <th className="px-6 py-4 font-medium">
                          Date
                        </th>
                        <th className="px-6 py-4 font-medium">
                          Amount
                        </th>
                        <th className="px-6 py-4 font-medium">
                          Status
                        </th>
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-stone-100">
                      {data.recent_payments.map((payment) => (
                        <tr key={payment.paypal_order_id}>
                          <td className="px-6 py-4 font-mono text-xs">
                            {payment.paypal_order_id}
                          </td>
                          <td className="px-6 py-4 text-stone-600">
                            {payment.captured_at
                              ? new Date(
                                  payment.captured_at
                                ).toLocaleString()
                              : "Not available"}
                          </td>
                          <td className="px-6 py-4 font-semibold">
                            {money(payment.amount, payment.currency)}
                          </td>
                          <td className="px-6 py-4">
                            <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                              Completed 
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <p className="mt-6 text-xs leading-5 text-stone-500">
            
            </p>
          </>
        )}
      </section>
    </main>
  );
}
