# Anchora

[Start here](#start-here) · [Roles and access](#roles-and-access) ·
[Main pages](#main-pages) · [Getting started](#getting-started) ·
[Features and workflows](#features-and-workflows) ·
[Supabase and deployment](#supabase-setup-and-migration-rollout) ·
[Tests](#tests-and-production-build-checks)

Anchora is a relief coordination application built with Next.js, FastAPI, and
Supabase. It connects public campaign discovery and donor checkout with relief
request intake, coordinator review, decision-support prioritization, allocation,
fulfilment tracking, delivery verification, and read-only analytics.

> **Deployment status matters:** This repository describes application
> behavior and SQL contracts, not proof that a particular Supabase project has
> the required schema, functions, grants, or policies. Database migrations have
> been executed manually in some environments. Review the migration and live
> schema before any deployment; do not assume that a SQL file has been applied.
> Public relief-request submission is currently unauthenticated and is suitable
> for local/demo use only. PayPal checkout is Sandbox/demo behavior, not a live
> payment integration.

## Start here

### What Anchora does

- **Public visitors** browse active campaigns, view relief requests, and make a
  demo contribution through PayPal Sandbox. They can also submit a relief
  request in the current demo flow.
- **Donors** sign in or register with Supabase Auth, see their own donor
  profile, and view completed payments attributed to their account.
- **Coordinators** sign in with Supabase Auth and are separately authorized by
  a backend UUID allowlist. They review requests, inspect prioritization,
  simulate and approve allocations when the required database RPC is installed,
  manage fulfilment and deliveries, and use AG Studio analytics.
- **The backend** is the trusted application/database boundary. It validates
  bearer tokens for protected APIs and uses the private Supabase service-role
  client for database operations. The service-role key must never be exposed
  to the browser.

Application roles (`donor` and `coordinator`) are not the same as PostgreSQL
roles (`anon`, `authenticated`, and `service_role`). A signed-in Supabase user
does not become a coordinator merely by selecting a coordinator link or by
setting a client-side role. The backend checks the verified Auth user UUID
against `COORDINATOR_USER_IDS`.

### End-to-end workflow

1. **Configure and start the app.** Set up the backend and frontend environment
   variables, then run FastAPI and Next.js in separate terminals as described
   below.
2. **Browse and contribute.** Visitors browse active campaigns. Checkout
   creates and captures a fixed demo contribution using PayPal Sandbox. The
   backend verifies the PayPal order/capture before recording it. A signed-in
   donor's payment is attributed to the verified Auth identity; a guest must
   provide an email.
3. **Submit a relief request.** A requester selects an active campaign and
   submits the need, location, number of people affected, urgency, and
   estimated cost. The API sets the initial status to `pending`. This endpoint
   is currently public and unauthenticated; add server-side identity,
   authorization, abuse prevention, and deployment controls before exposing it
   as a production intake channel.
4. **Review the request.** A coordinator examines the request and its
   prioritization context. The coordinator can approve or reject a pending
   request; rejection requires a reason. The request-review RPC locks the row,
   records an immutable decision, and changes only `pending` to `approved` or
   `rejected`.
5. **Assess priority.** The app calculates an explainable score from available
   request data. Scores are decision support, not automatic decisions or
   validated predictions. Coordinators must use human judgment; possible
   duplicate warnings require review.
6. **Simulate and approve an allocation.** Coordinators can preview
   proportional and priority-first plans against eligible campaign funding and
   approved requests. They may select and confirm a plan for backend approval.
   The API calls `coordinator_approve_allocation_plan`; the repository does
   not currently include that database function's migration, so do not assume
   approval persistence is installed or safe until the target database
   function, tables, grants, and transactional checks are verified.
7. **Plan fulfilment and verify delivery.** For an approved request, a
   coordinator creates a fulfilment plan, may upload private evidence, records
   delivery submissions, then verifies or disputes them. Disputes require
   notes. Delivery history is append-only; fulfilment progress is tracked
   separately from the relief request's review status.
8. **Review analytics.** Coordinator-only AG Studio datasets are fetched from
   the backend as a bounded, read-only snapshot. Dashboard layout configuration
   is saved in that browser's localStorage; it is not database data.

### Main record lifecycles

| Record | Typical states | What changes the state |
|---|---|---|
| Campaign | `active` or another configured campaign state | Managed in the database; public campaign browsing shows active campaigns. |
| Relief request | `pending` → `approved` or `rejected` | A coordinator review decision. The review API only accepts pending requests. `fulfilled` is part of the existing request status vocabulary, but canonical fulfilment does not set it automatically. |
| Fulfilment plan | `planned` → `in_progress` / `partially_delivered` → `completed` | Delivery records and their verification; only current verified quantities count toward completion. Legacy unmapped records remain unavailable for new delivery operations. |
| Delivery submission | `pending_verification` → `verified` or `disputed` | Coordinator verification. A dispute requires notes; a correction is a new submission and preserves history. |
| Payment | `pending` → `completed` | The backend records a pending order and marks it completed only after PayPal capture verification. Only eligible completed and captured campaign payments are considered by allocation funding reconciliation. |
| Allocation plan | Database-defined; approval RPC required | Coordinator approval endpoint delegates to the database RPC. This repository does not define that RPC, so verify the target database before depending on persisted allocations. |

These are application-level explanations, not a substitute for checking the
target project's actual constraints and status values.

### Roles and access

| Actor | Sign-in | Main access | Important boundary |
|---|---|---|---|
| Public visitor | None | Campaigns, public request list/details, demo checkout, demo request submission | Request creation is unauthenticated in the current API; do not treat as production-secure. |
| Donor | Supabase Auth email/password | Donor profile and own completed payment history; donor dashboard | Donor access requires a verified Supabase identity and donor profile. |
| Coordinator | Supabase Auth email/password | Review, allocation, fulfilment, prioritization, AG Studio | Every protected backend request checks the verified user UUID against `COORDINATOR_USER_IDS`. |
| Backend service | Server environment only | Supabase database and storage access | Service-role key bypasses RLS; keep it in the backend only and enforce API authorization. |

### Main pages

| Route | Purpose |
|---|---|
| `/` | Application home and navigation |
| `/campaigns` | Browse active campaigns |
| `/checkout` | Guest or donor PayPal Sandbox checkout |
| `/dashboard` | Public campaign contribution summary (Sandbox data) |
| `/register`, `/login` | Donor registration and sign-in |
| `/forgot-password`, `/reset-password` | Password recovery |
| `/donor/dashboard` | Authenticated donor profile and payment history |
| `/requests`, `/requests/new`, `/requests/{id}` | Relief request list, submission, and details |
| `/prioritization` | Coordinator decision-support queue |
| `/coordinator/review` | Coordinator request approvals/rejections and decision history |
| `/allocation` | Coordinator allocation preview and approval UI |
| `/coordinator/fulfilment` | Fulfilment plans, deliveries, evidence, and verification |
| `/coordinator/studio` | Read-only AG Studio analytics |

### Architecture at a glance

```text
Browser (Next.js)
  ├─ Supabase Auth client: public URL + publishable key; session only
  └─ FastAPI requests: access token in Authorization header for protected APIs
       ├─ Supabase Auth /auth/v1/user: validates bearer identity
       ├─ coordinator UUID allowlist: authorizes coordinator routes
       └─ Supabase service-role client: database/storage access
            ├─ ordinary reads and selected application writes
            └─ restricted PostgreSQL RPCs for atomic review/fulfilment actions
```

The browser does not directly perform table CRUD for the workflows described
here. Supabase Auth browser keys are public configuration; the service-role
credential is private. RLS and grants still need to be reviewed on the actual
target project because the backend service-role client bypasses RLS.

## Getting started

### Prerequisites

- Windows 10/11 or another supported development environment.
- Python 3.11+ recommended, Node.js/npm, and access to a configured Supabase
  project.
- PayPal Sandbox application credentials if exercising checkout.
- A Supabase Auth user UUID in the backend coordinator allowlist to use
  coordinator pages.

### Environment configuration

Use the existing environment files if present. Do not replace them blindly,
commit them, print their contents, or put private values in source control.

`services/ai-api/.env` requires the appropriate values for:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server-only secret)
- `COORDINATOR_USER_IDS` (comma-separated verified Supabase Auth UUIDs)
- `FRONTEND_URL` (for example `http://localhost:3000`)
- `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, and optionally `PAYPAL_BASE_URL`
  for PayPal Sandbox checkout
- Optional prioritization and request-cost settings documented below

`apps/web/.env.local` uses public frontend configuration:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `NEXT_PUBLIC_API_URL` (defaults to `http://localhost:8000`)

Never use a `NEXT_PUBLIC_` prefix for the service-role key. Configure Supabase
Auth email/password, allowed redirect URLs for `/login` and `/reset-password`,
and the correct local/staging/production origins in the Supabase dashboard.

### Install and run on Windows

Open two terminals. In the first, install and start FastAPI:

```bat
cd /d C:\Anchora\services\ai-api
python -m venv .venv
.venv\Scripts\activate
python -m pip install -r requirements.txt
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

In the second terminal, install and start Next.js:

```bat
cd /d C:\Anchora\apps\web
npm ci
npm run dev
```

Open `http://localhost:3000`. FastAPI health is available at
`http://127.0.0.1:8000/health`. Keep credentials out of terminal output and
screenshots. If `npm ci` reports a lockfile mismatch, stop and resolve that
deliberately rather than silently regenerating or replacing the lockfile.

### Tests and production build checks

From `C:\Anchora`:

```bat
services\ai-api\.venv\Scripts\python.exe -m pytest services\ai-api\tests
cd /d C:\Anchora\apps\web
npm test
npm exec tsc -- --noEmit
npm run lint
npm run build
```

Backend tests use in-memory Supabase doubles; they do not prove live schema,
RLS, grants, RPC privileges, row locking, email delivery, or PayPal capture.
Run live integration checks in staging only.

## Features and workflows

### Relief request workflow

The app manages persisted relief requests and provides deterministic, explainable prioritization as human decision support, coordinator review, and a migration-gated fulfilment and delivery-verification workflow. Allocation previews and approval UI exist; approval persistence depends on the target database RPC and schema being installed and verified.

The existing FastAPI request workflow expects `relief_requests` to contain `id`, `campaign_id`, `title`, `description`, `location`, `people_affected`, `urgency`, `estimated_cost`, `status`, and `created_at`; it uses `campaigns.id`, `title`, and `status` for campaign validation. This is the application schema contract, not a fresh inspection of the currently configured live project's schema or RLS policies; verify the target project before deploying migrations. No additional migration is needed for the base request endpoints. The API accepts only the configured urgency and status values; new requests always receive `pending` on the server.

### API routes

- `GET /api/requests`: filter by optional `campaign_id`, `status`, `urgency`, and `search`; paginate with `page` (default 1) and `page_size` (default 20, maximum 100). Returns `items`, `page`, `page_size`, and `total`.
- `GET /api/requests/{request_id}`: retrieve one request and its campaign title; returns `404` when absent.
- `POST /api/requests`: validate and persist a request against an active campaign; returns `201` and the inserted row with `pending` status.

The configured Supabase service-role key remains in the FastAPI process and is never sent to the browser. CORS uses the configured backend `FRONTEND_URL`. Request creation currently has no user authentication or authorization and is for local/demo use only; do not publicly deploy this write endpoint until server-side authentication and authorization are added. Keep both `.env` files private.

### Frontend routes

- `/requests`: database-backed request list with search, status/urgency/campaign filters, paging, reload, and detail links.
- `/requests/new`: validated submission form for the existing Flood Relief demo campaign.
- `/requests/{id}`: persisted request details and campaign title.

### Synthetic seed data

The optional dataset in `services/ai-api/seeds/relief_requests.sql` contains eight clearly labeled synthetic requests for the existing Flood Relief campaign. To load it, open the Supabase project **SQL Editor**, open the SQL file from this repository, and run its complete contents. Stable IDs and `ON CONFLICT (id) DO NOTHING` make reruns safe; the seed does not delete or update existing rows. It is not run automatically by the API. The list and details pages mark these rows as synthetic demonstration data.

### Windows CMD setup

Backend, from `C:\Anchora`:

```bat
cd /d C:\Anchora\services\ai-api
python -m venv .venv
.venv\Scripts\activate
python -m pip install -r requirements.txt
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Configure the backend's existing `.env` with `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `FRONTEND_URL` (normally `http://localhost:3000`). Do not put the service-role key in a `NEXT_PUBLIC_` variable. The form allows estimated costs up to INR 10,000,000; override the backend ceiling with `MAX_REQUEST_ESTIMATED_COST_INR` if needed.

Frontend, in a second CMD window:

```bat
cd /d C:\Anchora\apps\web
npm install
npm run dev
```

Set `NEXT_PUBLIC_API_URL=http://localhost:8000` in the existing frontend `.env.local` if the default is not appropriate. Preserve any existing PayPal and Supabase configuration; do not replace either environment file.

## Explainable prioritization workflow

The `/prioritization` dashboard calculates an on-demand recommendation from the existing stored request fields. `GET /api/prioritization/requests` supports `campaign_id`, `status`, `priority_band`, `search`, `page` (default 1), and `page_size` (default 20, maximum 100). Results are sorted by score descending with request ID as a stable tie-break. `GET /api/prioritization/requests/{request_id}` returns the request and a current assessment. `POST /api/prioritization/requests/{request_id}/assess` recalculates and returns it. A missing request returns `404`; Supabase failures return sanitized `502` responses.

Assessments are calculated on demand and are not historical records. No schema migration or new table is required. Reassessment recalculates from current stored request fields without writing AI-derived values or altering the request. The list endpoint has a default `PRIORITIZATION_MAX_REQUESTS=1000` cap (hard maximum 5000) for global sorting; when exceeded, filter by campaign or deliberately raise the server-side cap.

### Scoring method

Each available factor is normalized to 0–100, then its weight is renormalized over only the available factors:

```text
score = sum(factor_score * configured_weight / available_weight_sum)
```

Initial prototype weights are urgency 35%, affected-person impact 25%, explicit vulnerability data 15%, waiting time 15%, and recorded evidence 10%. The current database has no dedicated vulnerability, evidence, source, or attachment fields. Those two factors are therefore unavailable, not zero; their weights are excluded from the denominator, producing 75% factor-weight coverage when the other three inputs exist. A description is not treated as evidence and no personal attribute is inferred.

- Urgency: critical 100, high 75, medium 50, low 25.
- Impact: logarithmic normalization `100 * ln(1 + min(people, 10000)) / ln(10001)`. Ten thousand people reaches the cap; unusually large counts cannot dominate without limit.
- Waiting: linear from 0 to 100 over 30 days, then capped.
- Priority bands: critical at 80+, high at 60+, medium at 35+, otherwise low.
- Cost per affected person is descriptive only and never contributes to the score.

Weights, thresholds, reference values, and duplicate settings can be configured through backend environment variables: `PRIORITY_WEIGHT_URGENCY`, `PRIORITY_WEIGHT_IMPACT`, `PRIORITY_WEIGHT_VULNERABILITY`, `PRIORITY_WEIGHT_WAITING_TIME`, `PRIORITY_WEIGHT_EVIDENCE`, `PRIORITY_THRESHOLD_CRITICAL`, `PRIORITY_THRESHOLD_HIGH`, `PRIORITY_THRESHOLD_MEDIUM`, `PRIORITY_IMPACT_REFERENCE_PEOPLE`, `PRIORITY_WAITING_REFERENCE_DAYS`, `PRIORITY_DUPLICATE_THRESHOLD`, `PRIORITY_DUPLICATE_CANDIDATE_LIMIT`, and `PRIORITY_DUPLICATE_RESULT_LIMIT`. Defaults are illustrative prototype assumptions; domain experts must review them before real deployment.

### Duplicate warnings and limitations

Duplicate warnings use standard-library normalized text similarity (`SequenceMatcher`) over title, description, and location, weighted 55%, 25%, and 20%. At least two fields must independently reach 70% similarity, and the weighted score must reach the default 84% threshold. Comparisons are scoped to one campaign and at most 200 candidates; the list evaluates duplicates only for the current page. Warnings only link possible matches for human review and do not alter scores or statuses. Text similarity can miss paraphrases or flag unrelated reports.

The deterministic score is decision support, not a probability, validated prediction, proof of need, or humanitarian policy. Missing fields are listed explicitly and lower the data-completeness percentage. All recommendations require human review. No assessment snapshot is stored. Public request creation remains unauthenticated and is for local/demo use only; do not expose that write endpoint publicly as production-secure. The coordinator queue has separate Supabase Auth verification as described below.

### Prioritization frontend

- `/prioritization`: database-backed assessments with search, campaign/status/band filters, paging, score ordering, missing-input and duplicate warnings, and refresh.
- `/requests/{id}`: current score, band, factor contributions, explanations, missing inputs, duplicate candidates, and a reassess action alongside original request details.

No additional migration or manual schema setup is required for prioritization. The existing synthetic seed is optional and remains safe to rerun as described above.

## Allocation simulator

The coordinator-only `/allocation` page compares proportional and priority-first plans for an active campaign whose accounting currency is confirmed as USD. Enter a USD budget; the frontend calls `POST /api/allocation/simulate` with `{"campaign_id":"<campaign UUID>","budget_usd":"100000.00"}`. The backend reconciles eligible campaign funding, subtracts already approved allocations, rejects a budget above the available balance, and returns both plans with funding/request exclusions and a calculation timestamp.

Only approved requests with valid positive costs in the USD conversion contract are eligible. Requests with possible duplicate warnings are excluded for human review; similarity is not proof of duplication. Other request statuses are not promoted. Proportional strategy distributes budget relative to each eligible request's remaining gap. Priority-first serves higher deterministic priority scores first, caps each request at its gap, and moves to the next eligible request. Currency rounding is to cents and uses deterministic request-ID tie-breaking.

Funding uses completed, captured PayPal Sandbox payments assigned to the campaign. USD payments count at their original USD amount; non-USD payments require a complete, validated conversion record. Unlinked payments, incomplete conversions, non-Sandbox payments, and other ineligible records are excluded with reasons. Prior approved plan totals are deducted so preview does not reuse already committed campaign funding. This is a campaign-level funding model; it does not treat the PayPal transaction itself as a payment to an individual relief request.

After reviewing a preview, a coordinator can select a strategy, confirm the plan, and submit it through `POST /api/allocation/approve`. The API validates the request shape, prevents duplicate request entries, bounds each amount/score, derives coordinator identity from the authenticated user, and calls `coordinator_approve_allocation_plan` for transactional persistence. This repository does **not** contain the SQL migration that defines that RPC or establishes the allocation tables/grants. Approval is therefore dependent on the target database: verify the function's behavior, `SECURITY DEFINER` settings, fixed search path, execute privileges, transactional funding recheck, and request eligibility checks before enabling this workflow. A successful frontend build or API unit test is not evidence that the live RPC is installed or secure.

Allocation approval does not trigger PayPal, mark a relief request fulfilled, or represent funds transferred to beneficiaries. Fulfilment and delivery verification remain separate downstream workflows.

## Coordinator request review

The `/coordinator/review` page shows the authenticated coordinator queue and supports campaign, status, priority-band, urgency, search, and sort filters. Pending requests have explicit approve/reject actions, which remain disabled until `GET /api/coordinator/review/readiness` confirms the transaction-safe migration is installed. Rejection requires a reason. The UI confirms the choice and reports success only after the backend confirms persistence. `GET /api/coordinator/review/requests/{request_id}/history` displays the saved decision, reason, verified coordinator UUID, and timestamp.

The mutation endpoint is `POST /api/coordinator/review/requests/{request_id}/decision` with `{"decision":"approved"}` or `{"decision":"rejected","reason":"..."}`. FastAPI independently verifies the Supabase bearer token and coordinator allowlist for every request and takes the actor UUID only from that verified identity; client-supplied identity fields are ignored. The endpoint calls the PostgreSQL function in `services/ai-api/migrations/202611030001_coordinator_request_review.sql`. In one database transaction, the function locks the request, accepts only the existing `pending` state, appends the review record, and changes status to `approved` or `rejected`. A unique request reference and the row lock prevent repeated or conflicting decisions. Rejected decisions require a nonblank reason. No decision can set a request to `fulfilled`, create a payment, or invoke PayPal.

Before applying the migration, inspect the target project's live schema and RLS policies and apply it first to a non-production project. The migration is transactional and has a preflight requiring `public.relief_requests(id uuid, status text or varchar)` and `auth.users(id uuid)`; it aborts without applying changes if those assumptions do not hold. It creates an RLS-enabled audit table with no grants to `anon` or `authenticated`; its RPC is executable only by `service_role`, which remains backend-only. It does not alter existing request RLS policies. The migration is not automatically run by the application, and no production data or live schema was changed by this implementation. Run the migration through the project's reviewed migration workflow using a trusted database administrator. The function relies on the server's previously verified coordinator identity; never expose or use the service-role key in the browser.

The request status model remains `pending`, `approved`, `rejected`, or `fulfilled`; only `pending -> approved|rejected` is enabled. Decisions are immutable and cannot be repeated or reversed through this API. The migration's unique request constraint preserves one decision history entry per request and prevents conflicting subsequent decisions. Existing approved/rejected statuses are not backfilled into the history because their coordinator identity, reason, and decision time cannot be recovered; the audit trail begins with decisions made after migration.

Allocation preview and approval are separate operations. See [Allocation simulator](#allocation-simulator) for the calculation and the missing database-RPC prerequisite. Approval records a plan only; it does not distribute funds, change request status, create a PayPal payment, or fulfill a request.

## Coordinator authentication

Coordinator sign-in uses Supabase Auth email/password through the existing project's public URL and publishable key. Configure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `apps/web/.env.local` (these values are public project settings, not service credentials); enable the email/password provider in Supabase Auth. Provision coordinator accounts manually through a trusted Supabase administrator workflow. Do not enable public self-registration as a way to grant coordinator access.

The backend requires its existing private `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` plus a server-only comma-separated `COORDINATOR_USER_IDS` setting containing the UUIDs of explicitly authorized Supabase Auth users. Obtain each UUID from the Auth user record in the Supabase dashboard. Keep the service-role key only in `services/ai-api/.env`; never add it to a `NEXT_PUBLIC_` variable. Missing or malformed allowlist configuration fails closed. Remove an ID from the allowlist to revoke coordinator access; the environment is loaded when the backend starts, so deploy/restart the API to apply an allowlist change. Sign-out clears the browser session, but the backend does not maintain its own session-revocation list; treat token validity/revocation according to Supabase Auth behavior.

Protected coordinator pages use a server-side role gate, and coordinator APIs independently require a Supabase bearer access token. FastAPI validates the token with Supabase Auth's `/auth/v1/user` endpoint, then compares the verified user ID against `COORDINATOR_USER_IDS`; it ignores client-supplied identity and role claims. `Authorization` is allowed by the existing frontend CORS configuration. Public campaign, request, dashboard, and PayPal Sandbox routes retain their documented public behavior. Prioritization page and API access is protected as coordinator decision support.

This is an application-level authorization layer using the existing server-side allowlist, not a database role table. The service-role client remains server-side and bypasses RLS. The live project's schema and RLS policies were not queried as part of this implementation; the migration preflight is not a substitute for reviewing them before deployment.

To run authorization and request-review tests with the existing backend suite, use:

```bat
services\ai-api\.venv\Scripts\python.exe -m unittest discover -s services\ai-api\tests -v
```

The request-review API tests use an in-memory Supabase double. They do not execute the PostgreSQL migration or prove live RLS, RPC privileges, row locking, or database concurrency behavior. Validate those in a non-production Supabase project after applying the migration.

## Relief fulfilment and delivery verification

The coordinator workflow is available at `/coordinator/fulfilment`. It lists requests whose status is exactly `approved` and which have no parent fulfilment record, plus existing canonical records and delivery submissions. Search, campaign/status filters, pagination, and history views are provided. Every coordinator route verifies the Supabase bearer token server-side and checks the backend `COORDINATOR_USER_IDS` allowlist.

### Canonical schema and legacy handling

`public.fulfillment_records` is the canonical parent. The migration adds `planned_assistance`, `planned_quantity`, `unit`, `estimated_cost_inr`, `fulfilment_status`, `created_by`, and `updated_at`. The request reference remains `relief_request_id`; campaign information is derived from `relief_requests.campaign_id`. API responses retain `request_id`, `campaign_id`, `status`, and `fulfilment_id` names for compatibility.

Individual submissions are stored in `public.fulfillment_deliveries`; decisions are appended to `public.fulfillment_delivery_verifications`. Existing `description`, `evidence_url`, and `verified` values are preserved. Existing rows without an explicit plan are marked `legacy_unmapped`; they are not adopted automatically, do not accept deliveries, and do not generate verification events from a legacy `verified=true` value. A second parent for a request with an existing legacy row is rejected with a conflict explaining that explicit adoption is not implemented. The migration preflights duplicate `relief_request_id` values before adding the canonical unique constraint; on conflict, it lists the affected request IDs and aborts the transaction without deleting, merging, or changing any records. Existing rows without a safely initialized plan remain unavailable for delivery.

The canonical workflow SQL is `services/ai-api/migrations/202611030003_canonical_fulfilment_workflow.sql`. Two conflicting `202611030002` drafts remain preserved under `services/ai-api/migrations/retired/` with a `.disabled` suffix; do not apply either. A separate `202611030003_canonical_fulfilment_workflow_DIAGNOSTIC.sql` also exists in the migrations folder with the same version prefix but different contents; it is not the canonical deployment file and must not be included by a migration runner. `202611040001_fulfilment_description.sql` changes the create-fulfilment RPC signature to accept `p_description`, which the current backend sends; establish whether that change is present in the target database before enabling fulfilment creation. Do not infer applied state from file names or schema resemblance. If a target project has either `202611030002` migration recorded as applied or has a `public.relief_fulfilments` table, stop and inspect its schema/history first. The canonical migration detects that competing table and aborts before changing data; it will not drop, merge, or migrate it automatically.

This repository currently has no standard `supabase/migrations/` directory, while `supabase/config.toml` has an empty `schema_paths` setting and seed path configuration that differs from `services/ai-api/seeds/relief_requests.sql`. Some SQL has been run manually through Supabase SQL Editor. Migration ledger and unsaved SQL Editor history must be reconciled before using Supabase CLI to deploy. Read-only preflight, migration application, and staging verification steps below are guidance only; they are not evidence that a migration has run against a particular environment.

### RPCs and integrity rules

The canonical workflow migration provides `coordinator_fulfilment_ready()`,
`coordinator_create_fulfilment(...)`, `coordinator_record_fulfilment_delivery(...)`,
and `coordinator_verify_fulfilment_delivery(...)`. The follow-up
`202611040001_fulfilment_description.sql` changes the create RPC to include
`p_description`, which the current backend sends. Verify both the live function
signature and migration history before enabling create operations. Readiness
checks required table/column types, constraints, indexes, child-table RLS,
exact RPC signatures and argument names, `SECURITY DEFINER` with a fixed empty
`search_path`, and effective table/function privileges. It returns false for
an incomplete schema; the backend returns HTTP 503 and the page remains
unavailable unless it receives literal boolean `true`. The canonical migration
also checks readiness before commit and aborts if the completed schema fails
those checks.

Only approved requests can receive a new plan. A unique constraint on `relief_request_id` enforces one canonical parent per request; the migration first checks duplicates and fails closed if any exist. Delivery and verification RPCs lock the parent row, so concurrent submissions serialize before checking the planned quantity. Units must match. A correction may supersede only the latest, still-uncorrected disputed original delivery for that same parent, and each delivery can be corrected only once. A composite foreign key independently prevents cross-parent corrections. Corrections are new immutable submissions; prior verification history is retained and correction chains are rejected. Disputes require notes. The parent becomes completed only when current verified quantities meet the plan and no current delivery is pending or disputed. New fulfilment operations never change `relief_requests.status`, the legacy `description`, `evidence_url`, or `verified` values.

The existing verified-record public SELECT policy is not altered by the migration. Child tables have RLS enabled and no direct anonymous/authenticated grants. Backend service-role reads are granted; direct table writes, including service-role writes, are revoked in favor of `SECURITY DEFINER` mutation RPCs with fixed empty search paths and execute grants to `service_role` only. The service-role key bypasses RLS, so coordinator allowlist enforcement in the backend remains mandatory. The same allowlisted coordinator can record and verify; no separate verifier role is implemented. Delivery evidence is referenced by its private Storage object path; no public URL is exposed. Cost values are operational records, not available funds or PayPal payments.

The coordinator evidence endpoint accepts optional PDF/JPEG/PNG files up to 10 MiB and stores them in the private Supabase Storage bucket `fulfilment-evidence`. Create that bucket in the target project's Storage dashboard before enabling evidence uploads; set it to **private**, a 10 MiB file limit, and allow only `application/pdf`, `image/jpeg`, and `image/png`. The backend stores files under a coordinator/fulfilment/UUID path, returns only that storage reference (not a public URL), and passes it into the delivery record. Service-role credentials are server-only. Failed subsequent delivery submissions can leave an unreferenced object in the private bucket; review and clean up such objects through an administrator-controlled retention process.

### Deployment checklist (staging first)

Follow these steps in order:

1. Run the read-only preflight SQL below in Supabase SQL Editor; stop if types, duplicates, or orphan references do not match expectations.
2. In staging, apply the canonical file
   `services/ai-api/migrations/202611030003_canonical_fulfilment_workflow.sql`
   only after reconciling the project's migration ledger and schema. Never
   include the diagnostic file with the same version prefix or either retired
   `202611030002` draft. Do not rerun `202611030001` if history and schema show
   it is already applied; if status is unclear, stop and inspect before
   proceeding. Determine whether `202611040001_fulfilment_description.sql` is
   required/applied; the current backend sends its `p_description` RPC
   argument.
3. Run all post-migration SQL below and verify readiness, constraints, RLS, grants, function signatures/ownership, and the unchanged legacy SELECT policy.
4. Deploy backend and frontend to staging and pass the API/UI and two-session concurrency integration checks described below.
5. Promote only after every staging check passes. Repeat production preflight and history reconciliation; apply only migration changes confirmed missing in production, then verify readiness and privileges before enabling the workflow. Never replay a migration solely because the corresponding file exists.

Run the following read-only checks in Supabase SQL Editor **before** applying the migration. Compare the policy output before and after deployment.

```sql
-- 1. Confirm required IDs/types and inspect current canonical columns.
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE (table_schema = 'public' AND table_name IN
       ('fulfillment_records', 'relief_requests', 'campaigns'))
   OR (table_schema = 'auth' AND table_name = 'users' AND column_name = 'id')
ORDER BY table_schema, table_name, ordinal_position;

-- 2. Migration safety: expected result is zero rows.
SELECT relief_request_id, count(*) AS records
FROM public.fulfillment_records
WHERE relief_request_id IS NOT NULL
GROUP BY relief_request_id
HAVING count(*) > 1;

-- 3. Orphan references: expected result is zero rows.
SELECT fr.id, fr.relief_request_id
FROM public.fulfillment_records AS fr
LEFT JOIN public.relief_requests AS rr ON rr.id = fr.relief_request_id
WHERE fr.relief_request_id IS NOT NULL AND rr.id IS NULL;

-- 4. Preserve and review legacy state; do not infer delivery events from it.
SELECT count(*) AS total_records,
       count(*) FILTER (WHERE verified IS TRUE) AS legacy_verified_records,
       count(*) FILTER (WHERE evidence_url IS NOT NULL) AS records_with_legacy_evidence
FROM public.fulfillment_records;

-- 5. Capture existing policies and grants for comparison.
SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
      'fulfillment_records', 'fulfillment_deliveries',
      'fulfillment_delivery_verifications'
  )
ORDER BY tablename, policyname;
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
      'fulfillment_records', 'fulfillment_deliveries',
      'fulfillment_delivery_verifications'
  )
ORDER BY table_name, grantee, privilege_type;

-- 6. Expected result is NULL; a non-NULL table blocks the migration.
SELECT to_regclass('public.relief_fulfilments') AS competing_parent;
```

Expected preflight: `fulfillment_records.id`, `fulfillment_records.relief_request_id`, `relief_requests.id`, `relief_requests.campaign_id`, `campaigns.id`, and `auth.users.id` are UUID; `relief_requests.status` is text/varchar; the existing `description`/`evidence_url`/`verified` columns and their values are present; duplicate and orphan queries return zero rows; `competing_parent` is NULL. The legacy aggregate query returns one row whose counts you review and record, and the existing policy/grant queries capture the baseline. Resolve duplicates only through an explicitly reviewed data plan; do not delete or merge them to force migration success. If the competing parent is non-NULL, do not apply the migration until its history/data have been reviewed.

After reconciling migration history and resolving the duplicate-version file,
apply the canonical
`services/ai-api/migrations/202611030003_canonical_fulfilment_workflow.sql`
in a **staging** project only. It is transactional and aborts without applying
changes if duplicate or orphan references are found. Do not rerun request
review migration 001 when it is already recorded/applied. Verify whether
`202611040001_fulfilment_description.sql` is needed and already applied before
running it; it replaces the fulfilment creation function signature.

After applying in staging, run:

```sql
-- Expected: true.
SELECT public.coordinator_fulfilment_ready() AS ready;

-- Expected: zero rows (no duplicate non-null canonical request references).
SELECT relief_request_id, count(*) AS records
FROM public.fulfillment_records
WHERE relief_request_id IS NOT NULL
GROUP BY relief_request_id
HAVING count(*) > 1;

-- Expected: all canonical constraints are present and validated.
SELECT conrelid::regclass AS table_name, conname, contype, convalidated,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid IN (
    'public.fulfillment_records'::regclass,
    'public.fulfillment_deliveries'::regclass,
    'public.fulfillment_delivery_verifications'::regclass
)
ORDER BY table_name, conname;

-- Expected: all four named indexes are valid and ready; only the parent
-- request uniqueness index is unique.
SELECT idx.relname, i.indisunique, i.indisvalid, i.indisready,
       pg_get_indexdef(i.indexrelid) AS definition
FROM pg_index AS i
JOIN pg_class AS idx ON idx.oid = i.indexrelid
WHERE i.indrelid IN (
    'public.fulfillment_records'::regclass,
    'public.fulfillment_deliveries'::regclass,
    'public.fulfillment_delivery_verifications'::regclass
)
  AND idx.relname IN (
      'fulfillment_records_one_per_request',
      'fulfillment_records_status_created_idx',
      'fulfillment_deliveries_record_status_idx',
      'fulfillment_verifications_decided_at_idx'
  )
ORDER BY idx.relname;

-- Expected: both child tables have rowsecurity = true.
SELECT relname, relrowsecurity
FROM pg_class
WHERE oid IN (
    'public.fulfillment_deliveries'::regclass,
    'public.fulfillment_delivery_verifications'::regclass
)
ORDER BY relname;

-- Expected: service_role can execute all four functions; anon/authenticated
-- cannot execute any of them.
SELECT
  has_function_privilege('service_role',
    'public.coordinator_fulfilment_ready()', 'EXECUTE') AS service_can_check_readiness,
  has_function_privilege('anon',
    'public.coordinator_fulfilment_ready()', 'EXECUTE') AS anon_can_check_readiness,
  has_function_privilege('authenticated',
    'public.coordinator_fulfilment_ready()', 'EXECUTE') AS authenticated_can_check_readiness,
  has_function_privilege('service_role',
    'public.coordinator_create_fulfilment(uuid,uuid,text,numeric,text,numeric)', 'EXECUTE') AS service_can_create,
  has_function_privilege('anon',
    'public.coordinator_create_fulfilment(uuid,uuid,text,numeric,text,numeric)', 'EXECUTE') AS anon_can_create,
  has_function_privilege('authenticated',
    'public.coordinator_create_fulfilment(uuid,uuid,text,numeric,text,numeric)', 'EXECUTE') AS authenticated_can_create,
  has_function_privilege('service_role',
    'public.coordinator_record_fulfilment_delivery(uuid,uuid,text,numeric,text,timestamp with time zone,numeric,text,text,uuid)', 'EXECUTE') AS service_can_record_delivery,
  has_function_privilege('anon',
    'public.coordinator_record_fulfilment_delivery(uuid,uuid,text,numeric,text,timestamp with time zone,numeric,text,text,uuid)', 'EXECUTE') AS anon_can_record_delivery,
  has_function_privilege('authenticated',
    'public.coordinator_record_fulfilment_delivery(uuid,uuid,text,numeric,text,timestamp with time zone,numeric,text,text,uuid)', 'EXECUTE') AS authenticated_can_record_delivery,
  has_function_privilege('service_role',
    'public.coordinator_verify_fulfilment_delivery(uuid,uuid,text,text,text)', 'EXECUTE') AS service_can_verify,
  has_function_privilege('anon',
    'public.coordinator_verify_fulfilment_delivery(uuid,uuid,text,text,text)', 'EXECUTE') AS anon_can_verify,
  has_function_privilege('authenticated',
    'public.coordinator_verify_fulfilment_delivery(uuid,uuid,text,text,text)', 'EXECUTE') AS authenticated_can_verify;

-- Expected: zero rows (no direct grants that allow writes).
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated', 'service_role')
  AND table_name IN (
      'fulfillment_records', 'fulfillment_deliveries',
      'fulfillment_delivery_verifications'
  )
  AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');

-- Expected: child RLS is enabled and no anon/authenticated child-table grants exist.
SELECT c.relname, c.relrowsecurity,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_can_select,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_can_select,
       has_table_privilege('anon', c.oid, 'INSERT') AS anon_can_insert,
       has_table_privilege('authenticated', c.oid, 'INSERT') AS authenticated_can_insert
FROM pg_class AS c
WHERE c.oid IN (
    'public.fulfillment_deliveries'::regclass,
    'public.fulfillment_delivery_verifications'::regclass
)
ORDER BY c.relname;

-- Compare with pre-deployment output: the public verified-legacy SELECT policy
-- must be unchanged.
SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'fulfillment_records'
ORDER BY policyname;
```

Expected verification results: readiness is exactly `true`; duplicate and unauthorized-write queries return zero rows; every displayed constraint is validated and includes the required unique parent key, request/actor/delivery foreign keys, positive-quantity/unit/cost checks, valid status checks, and correction/history constraints. The four named indexes are present, valid, and ready; only the parent request index is unique. Both child tables report RLS enabled and all four anon/authenticated child access columns are `false`; the function privilege row has `true` only in the four service-role columns and `false` in every anon/authenticated column. The parent policy output must match the preflight output exactly, including its `verified` predicate.

Also inspect function owners and security settings before enabling the app:

```sql
SELECT p.proname, p.proargnames, p.prorettype::regtype AS return_type,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer, p.proconfig,
       pg_get_function_identity_arguments(p.oid) AS arguments
FROM pg_proc AS p
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
      'coordinator_fulfilment_ready', 'coordinator_create_fulfilment',
      'coordinator_record_fulfilment_delivery',
      'coordinator_verify_fulfilment_delivery'
  )
ORDER BY p.proname;
```

Expected: exactly four function rows with the parameter names/types matching the RPC signatures in this README and migration. All four must be `SECURITY DEFINER` with `search_path=""`, and their owner must be a trusted migration/database owner (normally `postgres`), never `anon`, `authenticated`, or `service_role`.

Then deploy backend/frontend to **staging only** and run the isolated integration checks below. Promote to production only after every staging check passes:

1. Recheck approved-only plan creation and duplicate-parent rejection through the API. Legacy parent evidence, description, and `verified` values must remain byte-for-byte unchanged.
2. Record deliveries at and below the planned cap, try an over-cap quantity and mismatched unit, verify/dispute deliveries, require dispute notes, and confirm the parent transitions through `planned`, `in_progress`, `partially_delivered`, and `completed` correctly. Confirm verification history is append-only and request status / legacy `verified` remain unchanged.
3. Use a disposable staging parent with a disputed delivery to test correction; a correction from another parent, a correction of a non-latest dispute, a second correction, and a correction chain must all fail without adding rows.
4. Confirm direct `anon`/`authenticated` reads and writes to child tables are denied, direct table writes by `service_role` are denied, the four RPCs are executable by `service_role` only, and the readiness RPC is true.

For the concurrency integration test, use two independent SQL Editor sessions or `psql` connections and a disposable approved request. First create a parent with planned quantity `5` in staging and copy its fulfilment ID plus a real coordinator UUID from `auth.users`. In **Session A**, run and leave the transaction open:

```sql
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.coordinator_record_fulfilment_delivery(
  p_fulfilment_id := 'PASTE-STAGING-FULFILMENT-UUID'::uuid,
  p_recorded_by := 'PASTE-STAGING-COORDINATOR-UUID'::uuid,
  p_assistance_delivered := 'locking test submission A',
  p_quantity := 3,
  p_unit := 'kits',
  p_delivered_at := now(),
  p_actual_cost_inr := NULL,
  p_notes := NULL,
  p_evidence_reference := NULL,
  p_supersedes_delivery_id := NULL
);
```

Before committing Session A, run the same statement in **Session B**, changing the description to `locking test submission B`. Session B should wait on the locked parent row. Commit Session A; Session B must then fail with SQLSTATE `22023` because the combined quantity would exceed `5`. Roll back Session B and verify that exactly one new delivery of quantity `3` exists. If the editor auto-commits each query and cannot hold a transaction open, use two `psql` sessions against the staging database instead. This test writes staging fixtures and must never be attempted in production.

These are documented integration procedures, not results from a live database run. The repository's automated backend tests use an in-memory Supabase double and do not prove PostgreSQL locking, constraints, RLS, grants, function ownership, or live readiness.

**Rollback:** failed preflight aborts the transaction and leaves schema/data unchanged. Once successfully applied and workflow data is written, do not roll back by dropping tables or columns. Disable the workflow through backend deployment/configuration and use a reviewed forward migration; preserve parent and event history. Only restore an earlier application version after checking its compatibility with the expanded table.

Fulfilment endpoints:

- `GET /api/coordinator/fulfilment/readiness`
- `GET /api/coordinator/fulfilments`: status/search/campaign filters and pagination; includes approved requests awaiting plans and summary metrics.
- `POST /api/coordinator/fulfilments`: create a planned assistance record for an approved request.
- `GET /api/coordinator/fulfilments/{fulfilment_id}`: request, fulfilment, delivery, and verification history.
- `POST /api/coordinator/fulfilments/{fulfilment_id}/deliveries`: record a new delivery submission.
- `GET /api/coordinator/deliveries/pending-verification`
- `POST /api/coordinator/deliveries/{delivery_id}/verification`: verify or dispute a pending submission.

Estimated and actual costs are optional INR values; hypothetical allocation budgets and PayPal Sandbox transactions remain separate. Automated backend tests use an in-memory Supabase double and do not prove PostgreSQL locking, RLS, grants, or live readiness.

### Tests and checks

From `C:\Anchora`:

```bat
services\ai-api\.venv\Scripts\python.exe -m unittest discover -s services\ai-api\tests -v
cd /d C:\Anchora\apps\web
npm exec tsc -- --noEmit
npm run lint
npm run build
```

Backend tests use an in-memory Supabase double and do not require live credentials. Frontend build and lint validate the Next.js application. Verify the app against the configured Supabase project separately after loading the optional seed.

## Phase 1 unified authentication and donor checkout

The public sign-in route is `/login`; `/coordinator/sign-in` redirects to it. Donors register at `/register`. Email recovery starts at `/forgot-password` and returns to `/reset-password`. Public visitors can browse `/campaigns` and use `/checkout` without creating an account. The existing `/dashboard` remains a public Sandbox campaign overview.

The browser uses Supabase Auth for email/password credentials. Public signup sends only `full_name` metadata; the database trigger always creates role `donor`, ignores role metadata, and does nothing if the same profile already exists. Email confirmation is controlled by Supabase Auth. The app requires passwords of at least 10 characters with uppercase, lowercase, and a number. Existing Auth users receive one profile row during migration; the displayed name uses their `full_name` metadata, email prefix, or `Donor`.

The backend verifies access tokens by asking Supabase Auth for the user. `/api/auth/me` returns a donor role only from that user's `public.profiles` row. Coordinator role is authoritative only when the verified UUID appears in the backend `COORDINATOR_USER_IDS` allowlist; frontend role selection and query parameters are never authorization. Coordinator pages (review, fulfilment, allocation, and prioritization) are checked in server layouts, and coordinator APIs independently enforce the backend allowlist. The donor dashboard and donation-history API require the verified donor profile. Public links are only a navigation convenience.

`services/ai-api/migrations/202611100001_unified_auth_and_donor_payments.sql`
is designed as an additive migration. It creates `public.profiles` with
own-row SELECT and full-name-only UPDATE RLS; public users cannot insert
profiles or update roles. It adds nullable `donor_user_id` and `donor_email` to
the existing `public.payments`, preserving past rows. New guest orders store an
email and a NULL user ID; authenticated orders use the UUID and email returned
by verified Supabase Auth, never a body-supplied identity. PayPal Sandbox
amount, order creation, and capture verification are unchanged. The donor
dashboard lists only completed rows attributed to its authenticated UUID;
guest and pre-migration payments are not shown as donor history. Confirm the
target project's current schema and migration ledger first; the file existing
in the repository does not establish whether it has been applied.

The migration intentionally aborts if the live project already has an unrecognized `public.profiles` table, if `public.payments` is absent, or if expected existing payment columns are missing. It does not merge or replace existing profile data. Inspect/adapt it rather than bypassing those checks. It is not applied automatically.

### Supabase setup and migration rollout

1. **Read-only preflight (run in the target project's SQL Editor).** Confirm `public.profiles` is absent; otherwise stop and inspect its schema and RLS before adapting the migration. Confirm the application payment schema:

   ```sql
   SELECT to_regclass('public.profiles') AS existing_profiles,
          to_regclass('public.payments') AS existing_payments;

   SELECT column_name, data_type, is_nullable
   FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'payments'
   ORDER BY ordinal_position;

   SELECT count(*) AS existing_auth_users
   FROM auth.users;

   SELECT column_name, data_type
   FROM information_schema.columns
   WHERE table_schema = 'auth'
     AND table_name = 'users'
     AND column_name = 'id';
   ```

   Expected before migration: `existing_profiles` is NULL; `existing_payments` resolves to `payments`; payments contains `paypal_order_id`, `campaign_id`, `amount`, `currency`, `status`, `is_sandbox`, and `captured_at`; `auth.users.id` is `uuid`. The auth-user query is a count only. Stop if the results differ or if any existing profiles/policies need preservation.

2. **Apply to staging only after history reconciliation.** If the target has no
   profile table and the migration is confirmed missing, review and apply
   `services/ai-api/migrations/202611100001_unified_auth_and_donor_payments.sql`
   in staging. Do not rerun `202611030001_coordinator_request_review.sql` when
   it is already applied. If either migration's state is uncertain, stop and
   reconcile the ledger and schema first. The profile migration is
   transactional and its profile-table marker is a safety check, not proof of
   migration history.

3. **Verify staging policies, grants, trigger, and columns.** Run:

   ```sql
   SELECT c.relname, c.relrowsecurity
   FROM pg_class AS c
   WHERE c.oid = 'public.profiles'::regclass;

   SELECT policyname, roles, cmd, qual, with_check
   FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'profiles'
   ORDER BY policyname;

   SELECT
     has_table_privilege('anon', 'public.profiles', 'SELECT') AS anon_can_select,
     has_table_privilege('anon', 'public.profiles', 'INSERT') AS anon_can_insert,
     has_table_privilege('authenticated', 'public.profiles', 'SELECT') AS auth_can_select,
     has_table_privilege('authenticated', 'public.profiles', 'INSERT') AS auth_can_insert,
     has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE') AS auth_can_update_name,
     has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE') AS auth_can_update_role,
     has_table_privilege('service_role', 'public.profiles', 'SELECT') AS service_can_select;

   SELECT column_name, data_type, is_nullable
   FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'payments'
     AND column_name IN ('donor_user_id', 'donor_email')
   ORDER BY column_name;

   SELECT conname, pg_get_constraintdef(oid) AS definition, convalidated
   FROM pg_constraint
   WHERE conrelid = 'public.payments'::regclass
     AND conname = 'payments_donor_user_id_fkey';

   SELECT t.tgname, p.proname, p.prosecdef, p.proconfig,
          pg_get_userbyid(p.proowner) AS function_owner
   FROM pg_trigger AS t
   JOIN pg_proc AS p ON p.oid = t.tgfoid
   WHERE NOT t.tgisinternal
     AND t.tgrelid = 'auth.users'::regclass
     AND t.tgname = 'create_donor_profile_after_auth_signup';

   SELECT indexrelid::regclass AS index_name, indisvalid, indisready,
          pg_get_indexdef(indexrelid) AS definition
   FROM pg_index
   WHERE indexrelid = to_regclass('public.payments_donor_user_completed_idx');
   ```

   Expected: one profile table row with `relrowsecurity = true`; policies `profiles_read_own` (SELECT by `auth.uid()`) and `profiles_update_own` (UPDATE only for own donor profile); `anon_can_select`, `anon_can_insert`, `auth_can_insert`, and `auth_can_update_role` are `false`; `auth_can_select`, `auth_can_update_name`, and `service_can_select` are `true`. Both donor payment columns exist and are nullable; the user FK is validated with `ON DELETE SET NULL`; the user-creation trigger exists and its function is security-definer with an empty search path and a trusted database owner; the partial donor-history index is valid/ready. Investigate any extra broad profile policies before deployment.

   For every current coordinator, run the following as a trusted database administrator, substituting the verified Supabase Auth UUID. Then put exactly the same UUID in backend `COORDINATOR_USER_IDS`:

   ```sql
   UPDATE public.profiles
   SET role = 'coordinator'
   WHERE id = 'PASTE-VERIFIED-COORDINATOR-UUID'::uuid;
   ```

   Expected: one row updated for a user created before the migration. A newly provisioned coordinator must also be allowlisted; public signup cannot set this role. The backend allowlist remains required even if a profile's role says coordinator.

4. **Configure Auth and deploy to staging.** In Supabase Authentication URL Configuration, set the staging Site URL and allow the exact staging URLs ending in `/login` and `/reset-password`. Set production URLs before production rollout. Configure working email delivery and choose whether email confirmation is required. Add the public Supabase URL and publishable key to the frontend environment; keep the service-role key only in the backend. Keep the existing PayPal Sandbox client ID and backend credentials. Set `COORDINATOR_USER_IDS` on the backend, plus `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `FRONTEND_URL`. Create a public-API-safe CORS origin for the frontend.

   Deploy backend and frontend to staging. Exercise donor signup with and without confirmation, existing and invalid login, role-selector mismatch, non-allowlisted coordinator denial, server-page and API denial for donors, logout/session clearing, recovery email and password update, active campaign browsing, guest checkout with an email, and authenticated checkout attribution. Verify guest payments have NULL `donor_user_id` and donor payments have the Auth UUID and Auth email. Confirm no secrets appear in frontend bundles.

5. **Production rollout only after staging passes.** Repeat the read-only preflight on production. Apply the migration manually in the production SQL Editor, check all verification results, provision/verify coordinator roles and allowlist, configure production Auth redirect URLs and email delivery, then deploy the backend and frontend. Monitor signup/profile-trigger errors and PayPal order/payment persistence.

**Rollback:** first roll back the application deployment if needed; leave the additive profile and payment data in place. Do not drop `profiles`, remove donor attribution columns, or delete Auth users/payments as an application rollback. If a database rollback is necessary, back up and review profile/payment data and write a separate operator-approved migration; this repository does not run destructive rollback SQL.

### Authentication checks

From `C:\Anchora`:

```bat
services\ai-api\.venv\Scripts\python.exe -m pytest services\ai-api\tests
cd /d C:\Anchora\apps\web
npm test
npm exec next -- typegen
npm exec tsc -- --noEmit
npm run lint
npm run build
```

Backend tests mock Supabase Auth, database, and PayPal; frontend tests mock Supabase Auth and PayPal. They verify application contracts, not actual email delivery, production Supabase RLS, migration execution, PayPal Sandbox capture, or browser-level route behavior against a live project. Those staging checks remain required before production. Existing browser sessions created with the prior local-storage Supabase client may need to sign in again after the SSR cookie-session change.