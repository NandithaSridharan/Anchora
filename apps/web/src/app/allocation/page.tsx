

"use client";



import { useEffect, useMemo, useState, type FormEvent } from "react";

import SiteHeader from "../site-header";

import { getSupabaseAuthClient } from "../coordinator/auth-client";

import { formatDate, requestApi } from "../requests/request-api";



type Strategy = "proportional" | "priority_first";

type Campaign = {
  id: string;
  title: string;
  status: string;
  currency_code: string | null;
  currency_status: string;
};

type CampaignListResponse = {
  items: Campaign[];
};



type AllocationEntry = {

  relief_request_id: string;

  funding_gap_usd: number | string;

  proposed_allocation_usd: number | string;

  unmet_need_usd: number | string;

  priority_score: number | string;

};



type AllocationPlan = {

  allocations: AllocationEntry[];

  allocated_total_usd: number | string;

  unallocated_budget_usd: number | string;

  remaining_need_usd: number | string;

};



type ExcludedRequest = {

  request_id: string;

  title?: string;

  reason: string;

  possible_duplicate_ids?: string[];

};



type AllocationPreview = {

  currency: "USD";

  budget_usd: number | string;

  eligible_campaign_funding_usd: number | string;

  total_outstanding_gap_usd: number | string;

  eligible_request_count: number;

  excluded_request_count: number;

  excluded_requests: ExcludedRequest[];

  proportional_plan: AllocationPlan;

  priority_first_plan: AllocationPlan;

  calculation_timestamp: string;

  approval_mode: string;

  campaign?: { id: string; title: string };

  previously_allocated_usd?: number | string;

  funding_exclusions?: { payment_id: string; reason: string }[];

  duplicate_exclusions?: {

    request_id: string;

    reason: string;

    possible_duplicate_ids: string[];

  }[];

};



const inputClass =

  "mt-1.5 w-full rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15";



const money = (value: number | string | null | undefined) =>

  new Intl.NumberFormat("en-US", {

    style: "currency",

    currency: "USD",

    maximumFractionDigits: 2,

  }).format(Number(value ?? 0));



function numeric(value: number | string | null | undefined) {

  const parsed = Number(value ?? 0);

  return Number.isFinite(parsed) ? parsed : 0;

}



async function getAccessToken(): Promise<string> {

  const auth = getSupabaseAuthClient();



  if (!auth) {

    throw new Error("Supabase Auth is not configured.");

  }



  const {

    data: { session },

    error,

  } = await auth.auth.getSession();



  if (error) throw new Error(error.message);



  if (!session?.access_token) {

    throw new Error("Please sign in before using the coordinator allocation workflow.");

  }



  return session.access_token;

}



function PlanSummary({

  title,

  plan,

  selected,

  onSelect,

}: {

  title: string;

  plan: AllocationPlan;

  selected: boolean;

  onSelect: () => void;

}) {

  return (

    <button

      type="button"

      onClick={onSelect}

      className={`w-full rounded-lg border p-5 text-left transition ${

        selected

          ? "border-emerald-700 bg-emerald-50 ring-2 ring-emerald-700/20"

          : "border-stone-200 bg-white hover:border-stone-400"

      }`}

    >

      <div className="flex items-center justify-between gap-3">

        <h3 className="font-semibold">{title}</h3>

        <span className="text-xs font-semibold uppercase text-stone-500">

          {selected ? "Selected" : "Select plan"}

        </span>

      </div>



      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">

        <div>

          <p className="text-xs text-stone-500">Proposed allocation</p>

          <p className="mt-1 font-bold">{money(plan.allocated_total_usd)}</p>

        </div>

        <div>

          <p className="text-xs text-stone-500">Unallocated budget</p>

          <p className="mt-1 font-bold">{money(plan.unallocated_budget_usd)}</p>

        </div>

        <div>

          <p className="text-xs text-stone-500">Remaining need</p>

          <p className="mt-1 font-bold">{money(plan.remaining_need_usd)}</p>

        </div>

      </div>

    </button>

  );

}



export default function AllocationPage() {

  const [authToken, setAuthToken] = useState("");

  const [authLoading, setAuthLoading] = useState(true);

  const [authError, setAuthError] = useState("");

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState("");
  const [campaignsLoading, setCampaignsLoading] = useState(true);
  const [campaignError, setCampaignError] = useState("");

  const [budget, setBudget] = useState("100");

  const [preview, setPreview] = useState<AllocationPreview | null>(null);

  const [strategy, setStrategy] = useState<Strategy>("proportional");



  const [loading, setLoading] = useState(false);

  const [approving, setApproving] = useState(false);

  const [confirmed, setConfirmed] = useState(false);

  const [error, setError] = useState("");

  const [feedback, setFeedback] = useState("");



  useEffect(() => {

    let active = true;



    getAccessToken()

      .then((token) => {

        if (active) {

          setAuthToken(token);

          setAuthError("");

        }

      })

      .catch((authFailure: unknown) => {

        if (active) {

          setAuthError(

            authFailure instanceof Error

              ? authFailure.message

              : "Coordinator authentication failed."

          );

        }

      })

      .finally(() => {

        if (active) setAuthLoading(false);

      });



    return () => {

      active = false;

    };

  }, []);

  useEffect(() => {
    let active = true;

    async function loadCampaigns() {
      try {
        setCampaignsLoading(true);
        setCampaignError("");

        const result = await requestApi<CampaignListResponse>("/api/campaigns");
        const eligibleCampaigns = (result.items ?? []).filter(
          (campaign) =>
            campaign.status === "active" &&
            campaign.currency_code === "USD" &&
            campaign.currency_status === "confirmed"
        );

        if (!active) return;

        setCampaigns(eligibleCampaigns);
        if (eligibleCampaigns.length === 1) {
          setCampaignId(eligibleCampaigns[0].id);
        }
      } catch (campaignLoadError) {
        if (active) {
          setCampaignError(
            campaignLoadError instanceof Error
              ? campaignLoadError.message
              : "Unable to load eligible campaigns."
          );
        }
      } finally {
        if (active) setCampaignsLoading(false);
      }
    }

    loadCampaigns();
    return () => {
      active = false;
    };
  }, []);

  const selectedCampaign = useMemo(
    () => campaigns.find((campaign) => campaign.id === campaignId) ?? null,
    [campaigns, campaignId]
  );

  const selectedPlan = useMemo(() => {

    if (!preview) return null;

    return strategy === "proportional"

      ? preview.proportional_plan

      : preview.priority_first_plan;

  }, [preview, strategy]);



  const selectedEntries = useMemo(

    () =>

      (selectedPlan?.allocations ?? []).filter(

        (entry) => numeric(entry.proposed_allocation_usd) > 0

      ),

    [selectedPlan]

  );



  async function simulate(event: FormEvent<HTMLFormElement>) {

    event.preventDefault();

    setError("");

    setFeedback("");

    setPreview(null);

    setConfirmed(false);



    const amount = Number(budget);



    if (!Number.isFinite(amount) || amount <= 0) {

      setError("Enter a USD budget greater than zero.");

      return;

    }



    if (!/^\d+(\.\d{1,2})?$/.test(budget.trim())) {

      setError("Enter a valid USD amount with no more than two decimal places.");

      return;

    }



    if (!authToken) {

      setError("Coordinator authentication is required. Please sign in again.");

      return;

    }



    setLoading(true);



    try {

      const result = await requestApi<AllocationPreview>(

        "/api/allocation/simulate",

        {

          method: "POST",

          headers: { Authorization: `Bearer ${authToken}` },

          body: JSON.stringify({

            campaign_id: campaignId,

            budget_usd: budget.trim(),

          }),

        }

      );



      setPreview(result);

      setStrategy("proportional");

    } catch (simulationError) {

      setError(

        simulationError instanceof Error

          ? simulationError.message

          : "The allocation preview could not be generated."

      );

    } finally {

      setLoading(false);

    }

  }



  async function approveAllocation() {

    if (!preview || !selectedPlan || !authToken) return;



    if (!confirmed) {

      setError("Confirm that you have reviewed the allocation before approving.");

      return;

    }



    if (selectedEntries.length === 0) {

      setError("There are no positive allocations to approve.");

      return;

    }



    setApproving(true);

    setError("");

    setFeedback("");



    try {

      await requestApi<Record<string, unknown>>("/api/allocation/approve", {

        method: "POST",

        headers: { Authorization: `Bearer ${authToken}` },

        body: JSON.stringify({

          campaign_id: preview.campaign?.id ?? campaignId,

          strategy,

          budget_usd: String(preview.budget_usd),

          entries: selectedEntries.map((entry) => ({

            relief_request_id: entry.relief_request_id,

            proposed_allocation_usd: String(entry.proposed_allocation_usd),

            priority_score: numeric(entry.priority_score),

            explanation:

              strategy === "proportional"

                ? "Coordinator-approved proportional allocation."

                : "Coordinator-approved priority-first allocation.",

          })),

        }),

      });



      setFeedback(

        "The allocation approval was accepted by the backend. Generate a fresh preview to see the updated remaining funding."

      );

      setConfirmed(false);

      setPreview(null);

    } catch (approvalError) {

      setError(

        approvalError instanceof Error

          ? approvalError.message

          : "The allocation could not be approved."

      );

    } finally {

      setApproving(false);

    }

  }



  const excludedRequests = preview?.excluded_requests ?? [];

  const fundingExclusions = preview?.funding_exclusions ?? [];

  const duplicateExclusions = preview?.duplicate_exclusions ?? [];



  return (

    <div className="min-h-screen bg-stone-50 text-stone-900">

      <SiteHeader />



      <main className="mx-auto max-w-7xl px-5 py-9 sm:px-6 sm:py-12">

        <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-800">

          Coordinator workflow · human-approved distribution

        </p>



        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">

          Relief allocation simulator

        </h1>



        <p className="mt-2 max-w-3xl text-sm leading-6 text-stone-600">

          Compare proportional and priority-first allocation strategies for

          eligible approved requests in {selectedCampaign?.title ?? "the selected campaign"}. All allocation

          values are calculated in USD.

        </p>



        <aside className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">

          Only eligible live campaign funding can be allocated. PayPal Sandbox

          transactions, unconverted payments, and other excluded funds are not

          distributable. Approval records an allocation decision; it does not

          initiate a PayPal transfer.

        </aside>



        {authLoading && (

          <p className="mt-5 rounded-lg bg-white p-4 text-sm text-stone-600">

            Checking coordinator session…

          </p>

        )}



        {!authLoading && authError && (

          <div className="mt-5 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">

            {authError}

          </div>

        )}



        {!authLoading && authToken && (

          <form

            onSubmit={simulate}

            className="mt-6 grid gap-4 rounded-lg border border-stone-200 bg-white p-5 sm:grid-cols-[1fr_1fr_auto] sm:items-end"

          >

                        <div>
              <label
                htmlFor="allocation-campaign"
                className="text-sm font-semibold text-stone-700"
              >
                Select campaign
              </label>
              <select
                id="allocation-campaign"
                className={inputClass}
                value={campaignId}
                onChange={(event) => {
                  setCampaignId(event.target.value);
                  setPreview(null);
                  setConfirmed(false);
                  setError("");
                  setFeedback("");
                }}
                disabled={campaignsLoading || campaigns.length === 0}
                required
              >
                <option value="">
                  {campaignsLoading ? "Loading campaigns..." : "Choose a campaign"}
                </option>
                {campaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>
                    {campaign.title}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-stone-500">
                Only active campaigns with confirmed USD accounting are available.
              </p>
              {campaignError && (
                <p className="mt-2 text-sm text-rose-700">{campaignError}</p>
              )}
              {!campaignsLoading && !campaignError && campaigns.length === 0 && (
                <p className="mt-2 text-sm text-amber-700">
                  No eligible USD campaigns are currently available.
                </p>
              )}
            </div>

            <div>

              <label

                htmlFor="allocation-budget"

                className="text-sm font-semibold text-stone-700"

              >

                Allocation budget (USD)

              </label>

              <input

                id="allocation-budget"

                className={inputClass}

                type="number"

                min="0.01"

                step="0.01"

                required

                value={budget}

                onChange={(event) => setBudget(event.target.value)}

                placeholder="Enter USD amount"

              />

              <p className="mt-1 text-xs text-stone-500">

                Must not exceed the currently eligible live campaign funding.

              </p>

            </div>



            <button

              type="submit"

              disabled={loading || campaignsLoading || !campaignId}

              className="rounded-md bg-emerald-800 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60"

            >

              {loading ? "Generating preview…" : "Generate allocation preview"}

            </button>

          </form>

        )}



        {error && (

          <div className="mt-5 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">

            {error}

          </div>

        )}



        {feedback && (

          <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">

            {feedback}

          </div>

        )}



        {preview && (

          <section className="mt-8 space-y-6">

            <div className="rounded-lg border border-stone-200 bg-white p-5">

              <div className="flex flex-wrap items-start justify-between gap-3">

                <div>

                  <h2 className="text-lg font-bold">

                    Campaign funding overview

                  </h2>

                  <p className="mt-1 text-sm text-stone-500">

                    {preview.campaign?.title ?? selectedCampaign?.title ?? "Selected campaign"}

                  </p>

                </div>

                <span className="rounded bg-emerald-100 px-3 py-1 text-xs font-bold uppercase text-emerald-900">

                  {preview.currency}

                </span>

              </div>



              <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">

                <div>

                  <p className="text-xs text-stone-500">

                    Eligible campaign funding

                  </p>

                  <p className="mt-1 text-xl font-bold">

                    {money(preview.eligible_campaign_funding_usd)}

                  </p>

                </div>

                <div>

                  <p className="text-xs text-stone-500">

                    Previously allocated

                  </p>

                  <p className="mt-1 text-xl font-bold">

                    {money(preview.previously_allocated_usd)}

                  </p>

                </div>

                <div>

                  <p className="text-xs text-stone-500">

                    Outstanding request gap

                  </p>

                  <p className="mt-1 text-xl font-bold">

                    {money(preview.total_outstanding_gap_usd)}

                  </p>

                </div>

                <div>

                  <p className="text-xs text-stone-500">Eligible requests</p>

                  <p className="mt-1 text-xl font-bold">

                    {preview.eligible_request_count}

                  </p>

                </div>

              </div>



              <p className="mt-4 text-xs text-stone-500">

                Preview generated: {formatDate(preview.calculation_timestamp)}

              </p>

            </div>



            <div>

              <h2 className="mb-3 text-lg font-bold">

                Compare allocation strategies

              </h2>

              <div className="grid gap-4 lg:grid-cols-2">

                <PlanSummary

                  title="Proportional allocation"

                  plan={preview.proportional_plan}

                  selected={strategy === "proportional"}

                  onSelect={() => {

                    setStrategy("proportional");

                    setConfirmed(false);

                    setError("");

                  }}

                />

                <PlanSummary

                  title="Priority-first allocation"

                  plan={preview.priority_first_plan}

                  selected={strategy === "priority_first"}

                  onSelect={() => {

                    setStrategy("priority_first");

                    setConfirmed(false);

                    setError("");

                  }}

                />

              </div>

            </div>



            <div className="overflow-hidden rounded-lg border border-stone-200 bg-white">

              <div className="border-b border-stone-200 p-5">

                <h2 className="font-bold">Request-level allocation</h2>

                <p className="mt-1 text-sm text-stone-600">

                  Review the selected strategy's proposed allocation, priority

                  score, and unmet need before approving.

                </p>

              </div>



              <div className="overflow-x-auto">

                <table className="w-full min-w-[850px] text-left text-sm">

                  <thead className="bg-stone-50 text-xs uppercase text-stone-500">

                    <tr>

                      <th className="px-4 py-3">Request ID</th>

                      <th className="px-4 py-3">Priority score</th>

                      <th className="px-4 py-3">Funding gap</th>

                      <th className="px-4 py-3">Proposed allocation</th>

                      <th className="px-4 py-3">Unmet need</th>

                    </tr>

                  </thead>

                  <tbody className="divide-y divide-stone-100">

                    {selectedPlan?.allocations.map((entry) => (

                      <tr key={entry.relief_request_id}>

                        <td className="px-4 py-3 font-mono text-xs">

                          {entry.relief_request_id}

                        </td>

                        <td className="px-4 py-3">

                          {numeric(entry.priority_score).toFixed(1)}

                        </td>

                        <td className="px-4 py-3">

                          {money(entry.funding_gap_usd)}

                        </td>

                        <td className="px-4 py-3 font-semibold">

                          {money(entry.proposed_allocation_usd)}

                        </td>

                        <td className="px-4 py-3">

                          {money(entry.unmet_need_usd)}

                        </td>

                      </tr>

                    ))}

                    {selectedPlan?.allocations.length === 0 && (

                      <tr>

                        <td

                          colSpan={5}

                          className="px-4 py-8 text-center text-stone-500"

                        >

                          No eligible requests are available for this preview.

                        </td>

                      </tr>

                    )}

                  </tbody>

                </table>

              </div>

            </div>



            {excludedRequests.length > 0 && (

              <div className="rounded-lg border border-amber-200 bg-white p-5">

                <h2 className="font-bold">

                  Excluded requests ({excludedRequests.length})

                </h2>

                <div className="mt-3 space-y-3">

                  {excludedRequests.map((item) => (

                    <div

                      key={item.request_id}

                      className="border-b border-stone-100 pb-3 last:border-0"

                    >

                      <p className="text-sm font-semibold">

                        {item.title || item.request_id}

                      </p>

                      <p className="mt-1 text-sm text-stone-600">

                        {item.reason}

                      </p>

                      {item.possible_duplicate_ids &&

                        item.possible_duplicate_ids.length > 0 && (

                          <p className="mt-1 text-xs text-stone-500">

                            Possible matches:{" "}

                            {item.possible_duplicate_ids.join(", ")}

                          </p>

                        )}

                    </div>

                  ))}

                </div>

              </div>

            )}



            {duplicateExclusions.length > 0 && (

              <div className="rounded-lg border border-amber-200 bg-white p-5">

                <h2 className="font-bold">Duplicate review exclusions</h2>

                <ul className="mt-3 space-y-2 text-sm text-stone-600">

                  {duplicateExclusions.map((item) => (

                    <li key={item.request_id}>

                      <span className="font-mono text-xs">

                        {item.request_id}

                      </span>{" "}

                      — {item.reason}

                    </li>

                  ))}

                </ul>

              </div>

            )}



            {fundingExclusions.length > 0 && (

              <div className="rounded-lg border border-stone-200 bg-white p-5">

                <h2 className="font-bold">Excluded funding records</h2>

                <ul className="mt-3 space-y-2 text-sm text-stone-600">

                  {fundingExclusions.map((item) => (

                    <li key={item.payment_id}>

                      <span className="font-mono text-xs">

                        {item.payment_id}

                      </span>{" "}

                      — {item.reason}

                    </li>

                  ))}

                </ul>

              </div>

            )}



            <div className="rounded-lg border border-stone-200 bg-white p-5">

              <h2 className="font-bold">Coordinator approval</h2>

              <p className="mt-1 text-sm leading-6 text-stone-600">

                You are approving the {strategy.replace("_", " ")} strategy

                with {selectedEntries.length} positive allocation entries,

                totalling {money(selectedPlan?.allocated_total_usd)}. This

                records the allocation decision; it does not transfer money.

              </p>



              <label className="mt-4 flex items-start gap-3 text-sm text-stone-700">

                <input

                  type="checkbox"

                  className="mt-1"

                  checked={confirmed}

                  onChange={(event) => setConfirmed(event.target.checked)}

                />

                <span>

                  I have reviewed the proposed allocations, excluded requests,

                  funding eligibility, and remaining unmet needs. I approve

                  this allocation plan.

                </span>

              </label>



              <button

                type="button"

                onClick={approveAllocation}

                disabled={

                  approving ||

                  !confirmed ||

                  selectedEntries.length === 0 ||

                  !authToken

                }

                className="mt-5 rounded-md bg-emerald-800 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-50"

              >

                {approving ? "Recording approval…" : "Approve selected allocation"}

              </button>

            </div>

          </section>

        )}

      </main>

    </div>

  );

}
