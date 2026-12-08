
"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import SiteHeader from "../site-header";
import { apiUrl } from "../requests/request-api";

type Campaign = {
  id: string;
  title: string;
  disaster_type: string | null;
  location: string | null;
  description: string | null;
  target_amount: number | string | null;
  currency_code: string | null;
  currency_status?: string | null;
};

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadCampaigns() {
      try {
        const response = await fetch(`${apiUrl}/api/campaigns`, {
          cache: "no-store",
        });

        const result = await response.json().catch(() => null);

        if (!response.ok) {
          throw new Error(
            typeof result?.detail === "string"
              ? result.detail
              : "Campaigns could not be loaded."
          );
        }

        if (active) {
          setCampaigns(
            Array.isArray(result?.items) ? result.items : []
          );
        }
      } catch (loadError) {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Campaigns could not be loaded."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadCampaigns();

    return () => {
      active = false;
    };
  }, []);

  const formatMoney = (
    amount: number | string | null | undefined,
    currency: string | null | undefined
  ) => {
    const safeCurrency = currency === "USD" ? "USD" : "INR";

    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: safeCurrency,
      minimumFractionDigits: safeCurrency === "USD" ? 2 : 0,
      maximumFractionDigits: 2,
    }).format(Number(amount ?? 0));
  };

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />

      <main className="mx-auto max-w-6xl px-5 py-10 sm:px-6 sm:py-14">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
          Take action
        </p>

        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
          Active relief campaigns
        </h1>

        <p className="mt-3 max-w-2xl text-sm leading-6 text-stone-600">
          Browse active campaigns and continue to the existing PayPal Sandbox
          checkout. You can donate as a guest or sign in to keep your
          contribution associated with your donor account.
        </p>

        {loading && (
          <p role="status" className="mt-8 text-sm text-stone-600">
            Loading campaigns…
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mt-8 rounded-md bg-rose-50 p-4 text-sm text-rose-900"
          >
            {error}
          </p>
        )}

        {!loading && !error && campaigns.length === 0 && (
          <p className="mt-8 rounded-lg border border-stone-200 bg-white p-6 text-stone-600">
            There are no active campaigns available right now.
          </p>
        )}

        <div className="mt-8 grid gap-5 md:grid-cols-2">
          {campaigns.map((campaign) => {
            const currency =
              campaign.currency_code === "USD" ? "USD" : "INR";

            return (
              <article
                key={campaign.id}
                className="flex flex-col rounded-xl border border-stone-200 bg-white p-6 shadow-sm"
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                  {campaign.disaster_type || "Relief campaign"}
                  {campaign.location ? ` · ${campaign.location}` : ""}
                </p>

                <h2 className="mt-3 text-xl font-bold">
                  {campaign.title}
                </h2>

                {campaign.description && (
                  <p className="mt-3 flex-1 text-sm leading-6 text-stone-600">
                    {campaign.description}
                  </p>
                )}

                <div className="mt-5 flex flex-wrap items-end justify-between gap-4 border-t border-stone-100 pt-4">
                  <div>
                    <p className="text-xs text-stone-500">
                      Campaign target
                    </p>

                    <p className="mt-1 text-xl font-bold text-stone-900">
                      {formatMoney(campaign.target_amount, currency)}
                    </p>

                    {campaign.title === "Rural Education Support" &&
                      currency === "USD" && (
                        <p className="mt-1 text-xs text-stone-500">
                          Original fundraising goal: ₹1,00,000 INR
                        </p>
                      )}
                  </div>

                  <Link
                    href={`/checkout?campaign_id=${encodeURIComponent(
                      campaign.id
                    )}`}
                    className="rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900"
                  >
                    Support this campaign
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      </main>
    </div>
  );
}
