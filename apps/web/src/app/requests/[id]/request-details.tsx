"use client";

import Link from "next/link";
import { useParams } from "next/navigation";

import { useEffect, useState } from "react";
import SiteHeader from "../../site-header";
import { getSupabaseAuthClient } from "../../coordinator/auth-client";
import {
  displayRequestText,
  formatDate,
  formatInr,
  requestApi,
  type RequestAssessment,
  type ReliefRequest,
} from "../request-api";

async function getSupabaseAccessToken(): Promise<string> {
  const auth = getSupabaseAuthClient();

  if (!auth) {
    throw new Error("Supabase Auth is not configured.");
  }

  const {
    data: { session },
    error,
  } = await auth.auth.getSession();

  if (error) {
    throw new Error(error.message);
  }

  if (!session?.access_token) {
    throw new Error("A valid Supabase access token is required.");
  }

  return session.access_token;
}


export default function RequestDetails() {
  const { id: requestId } = useParams<{ id: string }>();
  const [request, setRequest] = useState<ReliefRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [assessment, setAssessment] = useState<RequestAssessment | null>(null);
  const [assessmentLoading, setAssessmentLoading] = useState(true);
  const [assessmentError, setAssessmentError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    requestApi<ReliefRequest>(`/api/requests/${encodeURIComponent(requestId)}`, {
      signal: controller.signal,
    })
      .then((result) => {
        setRequest(result);
        setError("");
      })
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load this relief request."
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
      

 (async () => {
  try {
    const accessToken = await getSupabaseAccessToken();

    const result = await requestApi<{
      assessment: RequestAssessment;
    }>(
      `/api/prioritization/requests/${encodeURIComponent(requestId)}`,
      {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );

    if (!controller.signal.aborted) {
      setAssessment(result.assessment);
      setAssessmentError("");
    }
  } catch (loadError) {
    if (!controller.signal.aborted) {
      setAssessmentError(
        loadError instanceof Error
          ? loadError.message
          : "Priority assessment is unavailable."
      );
    }
  } finally {
    if (!controller.signal.aborted) {
      setAssessmentLoading(false);
    }
  }
})();
      
    return () => controller.abort();
  }, [refreshKey, requestId]);

async function reassess() {
  setAssessmentLoading(true);
  setAssessmentError("");

  try {
    const accessToken = await getSupabaseAccessToken();

    const result = await requestApi<{
      assessment: RequestAssessment;
    }>(
      `/api/prioritization/requests/${encodeURIComponent(requestId)}/assess`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );

    setAssessment(result.assessment);
  } catch (loadError) {
    setAssessmentError(
      loadError instanceof Error
        ? loadError.message
        : "Unable to generate priority assessment."
    );
  } finally {
    setAssessmentLoading(false);
  }
}


  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <SiteHeader />
      <main className="mx-auto max-w-4xl px-5 py-9 sm:px-6 sm:py-12">
        <Link href="/requests" className="text-sm font-semibold text-emerald-800 hover:underline">
          ← All relief requests
        </Link>

        {loading && <p role="status" className="mt-8 text-sm text-stone-600">Loading request from Supabase…</p>}

        {!loading && error && (
          <section role="alert" className="mt-8 rounded-lg border border-rose-200 bg-white p-6">
            <h1 className="text-xl font-bold">Request unavailable</h1>
            <p className="mt-2 text-sm text-stone-600">{error}</p>
            {error.includes("not found") ? (
              <Link href="/requests" className="mt-5 inline-flex rounded-md bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900">
                Browse requests
              </Link>
            ) : (
              <button type="button" onClick={() => { setLoading(true); setRefreshKey((value) => value + 1); }} className="mt-5 rounded-md border border-stone-300 px-4 py-2.5 text-sm font-semibold hover:bg-stone-50">
                Try again
              </button>
            )}
          </section>
        )}

        {!loading && request && (
          <>
            <div className="mt-6 flex flex-wrap items-center gap-2">
              <span className="rounded-sm bg-stone-200 px-2.5 py-1 text-xs font-bold uppercase text-stone-700">{request.status ?? "unknown"}</span>
              <span className="rounded-sm bg-rose-100 px-2.5 py-1 text-xs font-bold uppercase text-rose-900">{request.urgency ?? "Urgency unavailable"}</span>
            </div>
            <h1 className="mt-4 wrap-break-word text-3xl font-bold tracking-tight sm:text-4xl">{displayRequestText(request.title) || "Untitled request"}</h1>
            <p className="mt-2 text-sm text-stone-600">Created {formatDate(request.created_at)}</p>

            <section className="mt-7 rounded-lg border border-stone-200 bg-white p-5 sm:p-7">
              <h2 className="text-sm font-bold uppercase tracking-wide text-stone-500">Request details</h2>
              <p className="mt-4 whitespace-pre-wrap wrap-break-word text-sm leading-7 text-stone-800">{displayRequestText(request.description) || "No description recorded."}</p>
              <dl className="mt-7 grid gap-x-8 gap-y-5 border-t border-stone-200 pt-6 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-semibold uppercase text-stone-500">Campaign</dt>
                  <dd className="mt-1 text-sm font-semibold">{request.campaign_title ?? "Campaign unavailable"}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase text-stone-500">Location</dt>
                  <dd className="mt-1 text-sm font-semibold">{request.location || "Not recorded"}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase text-stone-500">People affected</dt>
                  <dd className="mt-1 text-sm font-semibold">{request.people_affected == null ? "Not recorded" : request.people_affected.toLocaleString("en-IN")}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase text-stone-500">Estimated cost</dt>
                  <dd className="mt-1 text-sm font-semibold">{formatInr(request.estimated_cost)}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase text-stone-500">Status</dt>
                  <dd className="mt-1 text-sm font-semibold capitalize">{request.status ?? "Unknown"}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase text-stone-500">Created</dt>
                  <dd className="mt-1 text-sm font-semibold">{formatDate(request.created_at)}</dd>
                </div>
              </dl>
            </section>

            <section className="mt-7 rounded-lg border border-stone-200 bg-white p-5 sm:p-7">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                <div>
                  <p className="text-xs font-bold uppercase tracking-[0.14em] text-emerald-800">AI-assisted decision support</p>
                  <h2 className="mt-1 text-xl font-bold">Priority assessment</h2>
                  <p className="mt-1 text-sm text-stone-600">A recommendation for human review, never an approval or allocation decision.</p>
                </div>
                <button
                  type="button"
                  onClick={reassess}
                  disabled={assessmentLoading}
                  className="w-fit rounded-md border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60"
                >
                  {assessmentLoading ? "Assessing…" : assessment ? "Reassess request" : "Generate assessment"}
                </button>
              </div>

              {assessmentLoading && !assessment && <p role="status" className="mt-5 text-sm text-stone-600">Calculating from stored request data…</p>}
              {assessmentError && (
                <div role="alert" className="mt-5 rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
                  <p className="font-semibold">Assessment unavailable</p>
                  <p className="mt-1">{assessmentError}</p>
                </div>
              )}

              {assessment && (
                <>
                  <div className="mt-6 grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center">
                    <div className="min-w-36 border-l-4 border-emerald-700 pl-4">
                      <p className="text-xs font-bold uppercase text-stone-500">Score</p>
                      <p className="mt-1 text-3xl font-bold">{assessment.overall_score === null ? "N/A" : assessment.overall_score.toFixed(1)}<span className="ml-1 text-sm font-medium text-stone-500">/ 100</span></p>
                      <p className="text-sm font-bold capitalize text-emerald-900">{assessment.priority_band ?? "Unscored"}</p>
                    </div>
                    <div>
                      <p className="text-sm leading-6 text-stone-800">{assessment.overall_explanation}</p>
                      <p className="mt-2 text-xs text-stone-500">{assessment.data_completeness_percentage}% factor-weight coverage · {assessment.algorithm_version} · assessed {formatDate(assessment.assessed_at)}</p>
                    </div>
                  </div>

                  <div className="mt-6 overflow-hidden rounded-md border border-stone-200">
                    <h3 className="border-b border-stone-200 bg-stone-50 px-4 py-3 text-sm font-bold">Factor breakdown</h3>
                    <div className="divide-y divide-stone-100">
                      {Object.entries(assessment.factors).map(([name, factor]) => (
                        <div key={name} className="grid gap-1 px-4 py-3 sm:grid-cols-[minmax(8rem,0.7fr)_auto_auto_minmax(0,2fr)] sm:items-start sm:gap-4">
                          <p className="text-sm font-semibold capitalize text-stone-800">{name.replaceAll("_", " ")}</p>
                          <p className="text-sm text-stone-700">{factor.score === null ? "Unavailable" : `${factor.score.toFixed(1)} / 100`}</p>
                          <p className="text-xs text-stone-500">Weight {Math.round(factor.configured_weight * 100)}%{factor.weighted_contribution === null ? "" : ` · +${factor.weighted_contribution.toFixed(2)}`}</p>
                          <p className="text-xs leading-5 text-stone-600">{factor.explanation}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  {assessment.missing_information.length > 0 && (
                    <div className="mt-5 rounded-md border border-amber-200 bg-amber-50 p-4">
                      <h3 className="text-sm font-bold text-amber-950">Unavailable information</h3>
                      <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-amber-950">
                        {assessment.missing_information.map((item) => <li key={item}>{item}</li>)}
                      </ul>
                    </div>
                  )}

                  <p className="mt-4 text-sm text-stone-600">
                    Estimated cost per affected person: {assessment.cost_per_affected_person === null ? "Not available" : formatInr(assessment.cost_per_affected_person)}. Cost is descriptive only and does not change priority.
                  </p>

                  {assessment.duplicate_warnings.length > 0 ? (
                    <div className="mt-5 rounded-md border border-orange-200 bg-orange-50 p-4">
                      <h3 className="text-sm font-bold text-orange-950">Possible duplicates · manual review only</h3>
                      <ul className="mt-2 space-y-2">
                        {assessment.duplicate_warnings.map((warning) => (
                          <li key={warning.candidate_request_id} className="text-sm text-orange-950">
                            <Link href={`/requests/${warning.candidate_request_id}`} className="font-semibold underline">Request {warning.candidate_request_id}</Link>
                            <span> · {warning.similarity_score.toFixed(1)}% text similarity · {warning.explanation}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="mt-4 text-sm text-stone-500">No possible duplicate candidates were found within the comparison limit.</p>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}