"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  PayPalButtons,
  PayPalScriptProvider,
} from "@paypal/react-paypal-js";
import SiteHeader from "../site-header";
import {
  apiUrl,
  floodReliefCampaignId,
} from "../requests/request-api";
import { getSupabaseAuthClient } from "../coordinator/auth-client";

type Campaign = {
  id: string;
  title: string;
  location: string | null;
};

export default function CheckoutPage() {
  const clientId = process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID;
  const [message, setMessage] = useState("Ready to continue with PayPal Sandbox.");
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState(floodReliefCampaignId);
  const [campaignName, setCampaignName] = useState("Relief campaign");
  const [donorEmail, setDonorEmail] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [accountEmail, setAccountEmail] = useState("");
  const [campaignError, setCampaignError] = useState("");
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);
  const [amount, setAmount] = useState("10");
const [amountError, setAmountError] = useState("");

const presetAmounts = ["5", "10", "25", "50", "100"];

const parsedAmount = Number(amount);

const isAmountValid =
  /^\d{1,5}(\.\d{1,2})?$/.test(amount.trim()) &&
  Number.isFinite(parsedAmount) &&
  parsedAmount >= 0.01 &&
  parsedAmount <= 10000;

  useEffect(() => {
    let active = true;
    const auth = getSupabaseAuthClient();
    let unsubscribe: (() => void) | undefined;
    if (auth) {
      const { data: subscription } = auth.auth.onAuthStateChange(
        (_event, session) => {
          if (!active) return;
          setAccessToken(session?.access_token ?? "");
          setAccountEmail(session?.user.email ?? "");
        }
      );
      unsubscribe = () => subscription.subscription.unsubscribe();
    }

    async function loadCheckoutContext() {
      try {
        const campaignResponse = await fetch(`${apiUrl}/api/campaigns`, {
          cache: "no-store",
        });
        const campaignResult = await campaignResponse.json().catch(() => null);
        if (!campaignResponse.ok) {
          throw new Error(
            typeof campaignResult?.detail === "string"
              ? campaignResult.detail
              : "Active campaigns could not be loaded."
          );
        }
        const availableCampaigns: Campaign[] = Array.isArray(campaignResult?.items)
          ? campaignResult.items
          : [];
        const requestedCampaignId = new URLSearchParams(
          window.location.search
        ).get("campaign_id");
        const requestedCampaign = requestedCampaignId
          ? availableCampaigns.find(
              (item) => item.id === requestedCampaignId
            )
          : undefined;
        if (requestedCampaignId && !requestedCampaign) {
          throw new Error("The selected campaign is not active or could not be found.");
        }
        const selected =
          requestedCampaign ??
          availableCampaigns.find((item) => item.id === floodReliefCampaignId) ??
          availableCampaigns[0];
        if (!selected) {
          throw new Error("There are no active campaigns available for checkout.");
        }
        if (active) {
          setCampaigns(availableCampaigns);
          setCampaignId(selected.id);
          setCampaignName(selected.title);
          setCampaignError("");
        }

        if (auth) {
          const { data, error: sessionError } = await auth.auth.getSession();
          if (sessionError) throw new Error(sessionError.message);
          if (active) {
            setAccessToken(data.session?.access_token ?? "");
            setAccountEmail(data.session?.user.email ?? "");
          }
        }
      } catch (loadError) {
        if (active) {
          setCampaignError(
            loadError instanceof Error
              ? loadError.message
              : "Checkout could not be initialized."
          );
        }
      } finally {
        if (active) setLoadingCampaigns(false);
      }
    }

    void loadCheckoutContext();
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  async function apiPost(
    path: string,
    body: unknown,
    bearerToken?: string
  ) {
    const response = await fetch(`${apiUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bearerToken
          ? { Authorization: `Bearer ${bearerToken}` }
          : {}),
      },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.detail ?? "The request failed.");
    }
    return result;
  }

  const selectedCampaign = campaigns.find((campaign) => campaign.id === campaignId);
  const guestEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(donorEmail.trim());

  if (!clientId) {
    return (
      <div className="min-h-screen bg-stone-50">
        <SiteHeader />
        <main className="mx-auto max-w-xl p-8">
          <h1 className="text-2xl font-bold">Anchora Checkout</h1>
          <p className="mt-3 text-stone-600">
            Add NEXT_PUBLIC_PAYPAL_CLIENT_ID to apps/web/.env.local and restart
            Next.js.
          </p>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-2xl px-5 py-10 sm:px-6 sm:py-14">
        <p className="text-sm font-semibold uppercase tracking-widest text-emerald-700">
          Anchora · PayPal Sandbox
        </p>
        <h1 className="mt-3 text-3xl font-bold">Support a relief campaign</h1>
        <p className="mt-3 text-sm leading-6 text-stone-600">
          Continue as a guest or sign in to associate this contribution with
          your donor account. This is a simulated Sandbox transaction, not a
          real donation.
        </p>

        {campaignError && (
          <p role="alert" className="mt-5 rounded-md bg-rose-50 p-4 text-sm text-rose-900">
            {campaignError}
          </p>
        )}

        {!campaignError && (
          <section className="mt-7 rounded-xl border border-stone-200 bg-white p-5 sm:p-7">
            <label className="block text-sm font-semibold text-stone-800">
              Campaign
              <select
                value={campaignId}
                disabled={loadingCampaigns}
                onChange={(event) => {
                  const selectedId = event.target.value;
                  setCampaignId(selectedId);
                  setCampaignName(
                    campaigns.find((campaign) => campaign.id === selectedId)
                      ?.title ?? "Relief campaign"
                  );
                }}
                className="mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm font-normal"
              >
                {campaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>
                    {campaign.title}
                    {campaign.location ? ` · ${campaign.location}` : ""}
                  </option>
                ))}
              </select>
            </label>

            {accessToken ? (
              <p className="mt-4 rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
                Signed in as {accountEmail || "your Anchora account"}. The
                verified account will be associated with this payment.
              </p>
            ) : (
              <div className="mt-4">
                <label className="block text-sm font-semibold text-stone-800">
                  Donor email
                  <input
                    type="email"
                    autoComplete="email"
                    required
                    value={donorEmail}
                    onChange={(event) => setDonorEmail(event.target.value)}
                    className="mt-1.5 w-full rounded-md border border-stone-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
                  />
                </label>
                <p className="mt-2 text-xs text-stone-500">
                  Guest payments are recorded separately and are not linked to
                  a user account.{" "}
                  <Link href="/login" className="font-semibold text-emerald-800 underline">
                    Sign in
                  </Link>{" "}
                  or{" "}
                  <Link href="/register" className="font-semibold text-emerald-800 underline">
                    create a donor account
                  </Link>
                  .
                </p>
              </div>
            )}

           <div className="mt-5 rounded-md bg-stone-50 p-4">
  <p className="font-semibold">{campaignName}</p>

  <div className="mt-4">
    <p className="text-sm font-semibold text-stone-800">
      Choose your contribution amount
    </p>

    <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
      {presetAmounts.map((preset) => (
        <button
          key={preset}
          type="button"
          onClick={() => {
            setAmount(preset);
            setAmountError("");
          }}
          aria-pressed={amount === preset}
          className={`rounded-md border px-3 py-2.5 text-sm font-semibold transition ${
            amount === preset
              ? "border-emerald-800 bg-emerald-800 text-white"
              : "border-stone-300 bg-white text-stone-700 hover:border-emerald-700"
          }`}
        >
          ${preset}
        </button>
      ))}
    </div>

    <label className="mt-5 block text-sm font-semibold text-stone-800">
      Or enter a custom amount (USD)

      <div className="mt-1.5 flex items-center rounded-md border border-stone-300 bg-white focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-700/15">
        <span className="pl-3 text-stone-500">$</span>
        <input
          type="number"
          min="0.01"
          max="10000"
          step="0.01"
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value);
            setAmountError("");
          }}
          placeholder="Enter amount"
          className="w-full rounded-md bg-transparent px-3 py-2.5 text-sm font-normal outline-none"
        />
      </div>
    </label>

    <p className="mt-2 text-xs text-stone-500">
      Minimum $0.01 · Maximum $10,000.00
    </p>

    {amountError && (
      <p role="alert" className="mt-2 text-sm text-rose-700">
        {amountError}
      </p>
    )}

    <p className="mt-3 text-sm font-semibold text-stone-800">
      Your contribution: ${isAmountValid ? parsedAmount.toFixed(2) : "—"} USD
    </p>
  </div>
</div>

            <div className="mt-6 border-t border-stone-100 pt-5">
              {loadingCampaigns ? (
                <p role="status" className="text-sm text-stone-600">
                  Preparing secure checkout…
                </p>
              ) : (
                <PayPalScriptProvider
                  options={{
                    clientId,
                    currency: "USD",
                    intent: "capture",
                  }}
                >
                  <PayPalButtons
                    style={{ layout: "vertical", label: "pay" }}
                    createOrder={async () => {
                      setMessage(`Creating order for ${campaignName}…`);
                     if (!isAmountValid) {
  const detail =
    "Enter a valid contribution amount between $0.01 and $10,000.00, with up to two decimal places.";
  setAmountError(detail);
  setMessage(detail);
  throw new Error(detail);
}

if (!accessToken && !guestEmailValid) {
  const detail = "Enter a valid donor email to continue.";
  setMessage(detail);
  throw new Error(detail);
}
                      try {
                        const order = await apiPost(
                          "/api/paypal/create-order",
                          {
  campaignID: selectedCampaign?.id ?? campaignId,
  amount: Number(amount),
  donor_email: accessToken ? null : donorEmail.trim(),
},
                          accessToken || undefined
                        );
                        if (!order.id) {
                          throw new Error(
                            "The backend did not return a PayPal order ID."
                          );
                        }
                        setMessage(`Sandbox order created: ${order.id}`);
                        return order.id;
                      } catch (createError) {
                        const detail =
                          createError instanceof Error
                            ? createError.message
                            : "Could not create order.";
                        setMessage(detail);
                        throw createError;
                      }
                    }}
                    onApprove={async (data) => {
                      setMessage("Buyer approved. Verifying and capturing…");
                      try {
                        const result = await apiPost(
                          "/api/paypal/capture-order",
                          { orderID: data.orderID }
                        );
                        setMessage(
                          `Payment ${result.status}. Order ID: ${result.orderID}`
                        );
                      } catch (captureError) {
                        setMessage(
                          captureError instanceof Error
                            ? captureError.message
                            : "Capture failed. Check the order status."
                        );
                      }
                    }}
                    onCancel={() => setMessage("Checkout cancelled.")}
                    onError={() =>
                      setMessage(
                        "PayPal checkout encountered an error. Check both terminals."
                      )
                    }
                  />
                </PayPalScriptProvider>
              )}
            </div>
          </section>
        )}

        <p aria-live="polite" className="mt-5 break-words text-sm text-stone-700">
          {message}
        </p>
      </main>
    </div>
  );
}
