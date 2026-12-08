"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import SiteHeader from "../../site-header";
import { apiUrl } from "../../requests/request-api";
import { getSupabaseAuthClient } from "../../coordinator/auth-client";

type DonorProfile = {
  user_id: string;
  email: string | null;
  full_name: string | null;
  role: "donor";
};

type Campaign = {
  id: string;
  title: string;
  location: string | null;
  disaster_type: string | null;
};

type Donation = {
  paypal_order_id: string;
  campaign_id: string;
  amount: string | number;
  currency: string;
  captured_at: string | null;
  is_sandbox: boolean;
};

type DashboardPayload = {
  profile: DonorProfile;
  donations: Donation[];
  campaigns: Campaign[];
};

export default function DonorDashboardPage() {
  const router = useRouter();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadDashboard() {
      const auth = getSupabaseAuthClient();
      if (!auth) {
        setError("Supabase Auth is not configured.");
        setLoading(false);
        return;
      }

      try {
        const { data: sessionData, error: sessionError } =
          await auth.auth.getSession();
        if (sessionError) throw new Error(sessionError.message);
        const session = sessionData.session;
        if (!session) {
          router.replace("/login");
          return;
        }
        const headers = {
          Authorization: `Bearer ${session.access_token}`,
        };
        const [profileResponse, donationResponse, campaignResponse] =
          await Promise.all([
            fetch(`${apiUrl}/api/auth/me`, { headers, cache: "no-store" }),
            fetch(`${apiUrl}/api/donations/me`, { headers, cache: "no-store" }),
            fetch(`${apiUrl}/api/campaigns`, { cache: "no-store" }),
          ]);
        const [profileBody, donationBody, campaignBody] = await Promise.all([
          profileResponse.json().catch(() => null),
          donationResponse.json().catch(() => null),
          campaignResponse.json().catch(() => null),
        ]);
        if (!profileResponse.ok || profileBody?.role !== "donor") {
          throw new Error(
            typeof profileBody?.detail === "string"
              ? profileBody.detail
              : "This account does not have donor dashboard access."
          );
        }
        if (!donationResponse.ok) {
          throw new Error(
            typeof donationBody?.detail === "string"
              ? donationBody.detail
              : "Donation history could not be loaded."
          );
        }
        if (!campaignResponse.ok) {
          throw new Error(
            typeof campaignBody?.detail === "string"
              ? campaignBody.detail
              : "Campaigns could not be loaded."
          );
        }
        if (active) {
          setData({
            profile: profileBody as DonorProfile,
            donations: Array.isArray(donationBody?.items)
              ? donationBody.items
              : [],
            campaigns: Array.isArray(campaignBody?.items)
              ? campaignBody.items
              : [],
          });
        }
      } catch (loadError) {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "The donor dashboard could not be loaded."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadDashboard();
    return () => {
      active = false;
    };
  }, [router]);

  async function signOut() {
    const auth = getSupabaseAuthClient();
    if (!auth) return;
    setLoggingOut(true);
    const { error: signOutError } = await auth.auth.signOut();
    if (signOutError) {
      setError(signOutError.message);
      setLoggingOut(false);
      return;
    }
    router.replace("/");
    router.refresh();
  }

  const displayName =
    data?.profile.full_name ||
    data?.profile.email?.split("@")[0] ||
    "donor";
  const formatMoney = (amount: number | string, currency: string) =>
    new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(Number(amount));

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-5 py-10 sm:px-6 sm:py-14">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">
              Donor dashboard
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
              Welcome, {displayName}
            </h1>
            <p className="mt-2 text-sm text-stone-600">
              Explore active campaigns and review contributions linked to your account.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void signOut()}
            disabled={loggingOut}
            className="rounded-md border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-800 hover:border-emerald-800 disabled:opacity-60"
          >
            {loggingOut ? "Signing out…" : "Log out"}
          </button>
        </div>

        {loading && (
          <p role="status" className="mt-8 text-sm text-stone-600">
            Loading your account…
          </p>
        )}
        {error && (
          <p role="alert" className="mt-8 rounded-md bg-rose-50 p-4 text-sm text-rose-900">
            {error}
          </p>
        )}

        {data && (
          <div className="mt-8 grid gap-6 lg:grid-cols-[1.4fr_0.8fr]">
            <div className="space-y-6">
              <section className="rounded-xl border border-stone-200 bg-white p-6">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-bold">Available campaigns</h2>
                    <p className="mt-1 text-sm text-stone-600">
                      Choose a campaign to continue to PayPal Sandbox checkout.
                    </p>
                  </div>
                  <Link
                    href="/campaigns"
                    className="text-sm font-semibold text-emerald-800 underline"
                  >
                    Browse all campaigns
                  </Link>
                </div>
                {data.campaigns.length === 0 ? (
                  <p className="mt-5 text-sm text-stone-600">
                    There are no active campaigns available right now.
                  </p>
                ) : (
                  <ul className="mt-5 divide-y divide-stone-100">
                    {data.campaigns.slice(0, 4).map((campaign) => (
                      <li
                        key={campaign.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0"
                      >
                        <div>
                          <h3 className="font-semibold">{campaign.title}</h3>
                          <p className="mt-1 text-xs text-stone-500">
                            {[campaign.disaster_type, campaign.location]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </div>
                        <Link
                          href={`/checkout?campaign_id=${encodeURIComponent(campaign.id)}`}
                          className="rounded-md bg-emerald-800 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
                        >
                          Donate
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-xl border border-stone-200 bg-white">
                <div className="border-b border-stone-200 p-6">
                  <h2 className="text-xl font-bold">My donations</h2>
                  <p className="mt-1 text-sm text-stone-600">
                    Completed PayPal contributions linked to your authenticated user ID.
                  </p>
                </div>
                {data.donations.length === 0 ? (
                  <p className="p-6 text-sm text-stone-600">
                    No completed donations are linked to your account yet. Guest
                    payments are not included here.
                  </p>
                ) : (
                  <ul className="divide-y divide-stone-100">
                    {data.donations.map((donation) => (
                      <li
                        key={donation.paypal_order_id}
                        className="flex flex-wrap items-center justify-between gap-3 p-5"
                      >
                        <div>
                          <p className="font-semibold">
                            {formatMoney(donation.amount, donation.currency)}
                            {donation.is_sandbox && (
                              <span className="ml-2 text-xs font-medium text-amber-800">
                                Sandbox
                              </span>
                            )}
                          </p>
                          <p className="mt-1 text-xs text-stone-500">
                            Campaign {donation.campaign_id} · Order{" "}
                            {donation.paypal_order_id}
                          </p>
                        </div>
                        <time className="text-xs text-stone-500">
                          {donation.captured_at
                            ? new Date(donation.captured_at).toLocaleDateString()
                            : "Date unavailable"}
                        </time>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

          </div>
        )}
      </main>
    </div>
  );
}
