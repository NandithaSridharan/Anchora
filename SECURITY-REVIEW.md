# Coordinator authorization security review

## Scope and method

Read-only review of the FastAPI coordinator authorization path, the five named
PostgreSQL RPC calls, related backend tests, frontend Supabase usage, and
repository migrations. No code, database objects, grants, or production data
were changed. No secrets or tokens were read or printed.

## Finding summary

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | `services/ai-api/main.py` | 121-178 | Coordinator access depends on a valid access token and the configured ID allowlist, but the backend does not track sign-out/session revocation. A previously issued token may remain usable until it expires. | 8/10 |

No unauthenticated or donor API path to the five mutations was identified: each
endpoint uses the coordinator dependency. The allocation approval RPC's
database-side grants could not be verified from repository migrations, so
direct RPC exposure remains **NOT VERIFIED**.

## RPC authorization map

| RPC | Calling endpoint | JWT verified | Coordinator role checked | Identity derived securely | Result |
|---|---|---|---|---|---|
| `coordinator_approve_allocation_plan` | `POST /api/allocation/approve` (`main.py:2461-2465`, RPC at `2528-2534`) | Yes, via `require_coordinator` | Yes | Yes. `p_coordinator_id` is from `coordinator["user_id"]` (`2531`), not request JSON. | API path PASS; direct RPC grants NOT VERIFIED |
| `coordinator_create_fulfilment` | `POST /api/coordinator/fulfilments` (`main.py:1950-1954`, RPC at `1958-1965`) | Yes | Yes | Yes. `p_created_by` is from the verified coordinator (`1961`). | PASS at API; migration restricts execute to `service_role` |
| `coordinator_decide_relief_request` | `POST /api/coordinator/review/requests/{request_id}/decision` (`main.py:1507-1510`, RPC at `1515-1520`) | Yes | Yes | Yes. `p_coordinator_id` is from the verified coordinator (`1520`). | PASS at API; migration restricts execute to `service_role` |
| `coordinator_record_fulfilment_delivery` | `POST /api/coordinator/fulfilments/{fulfilment_id}/deliveries` (`main.py:2208-2213`, RPC at `2217-2223`) | Yes | Yes | Yes. `p_recorded_by` is from the verified coordinator (`2220`). | PASS at API; migration restricts execute to `service_role` |
| `coordinator_verify_fulfilment_delivery` | `POST /api/coordinator/deliveries/{delivery_id}/verification` (`main.py:2287-2292`, RPC at `2296-2302`) | Yes | Yes | Yes. `p_verifier_id` is from the verified coordinator (`2299`). | PASS at API; migration restricts execute to `service_role` |

The shared auth path at `main.py:121-155,178-187` requires a bearer token,
validates it through Supabase Auth's `/auth/v1/user` endpoint, and checks the
verified user ID against `COORDINATOR_USER_IDS`. This is remote token
validation, not local JWT signature verification.

## Authorization details

- Coordinator checks are server-side dependencies on all five API endpoints.
  RPC actor IDs are taken from the verified dependency result; request JSON does
  not set the actor identity.
- Donors and unauthenticated callers should be rejected before the RPC is
  issued. Auth tests cover shared coordinator denial and several endpoint-level
  cases, but do not cover every caller class against all five mutations.
- `COORDINATOR_USER_IDS` is loaded at process startup (`main.py:57`) and parsed
  by `configured_coordinator_ids()` (`105-119`). Removing a user from the
  configured list takes effect after the API process receives the updated
  configuration, normally by restart/redeployment. Coordinator authorization
  is allowlist-based rather than driven by profile role changes.
- The frontend uses publishable Supabase keys for Auth
  (`apps/web/src/app/coordinator/auth-client.ts:9-10`). No service-role-key
  reference was found in `apps/web`; the backend loads that key at
  `services/ai-api/main.py:53-60`.
- The request-review and fulfilment migrations revoke execute from `PUBLIC`,
  `anon`, and `authenticated` and grant it to `service_role`. The repository
  does not contain the definition/grant migration for
  `coordinator_approve_allocation_plan`; do not infer its direct-call
  protections from the API guard.
- The reviewed `SECURITY DEFINER` functions receive an actor UUID parameter.
  Their migrations check non-null values but do not independently establish
  that the actor is a coordinator. Their safety therefore depends on the
  service-role-only execute grants and the backend's identity binding.

## Test coverage and recommended tests

Existing coverage includes:

- Missing/invalid token, non-coordinator denial, allowlisted coordinator access,
  and allowlist configuration cases in
  `services/ai-api/tests/test_coordinator_auth.py:98-157,228-240`.
- Request-review non-coordinator denial and client actor-spoof handling in
  `services/ai-api/tests/test_coordinator_review.py:190-214`.
- Fulfilment anonymous/non-coordinator create denial and actor parameter
  assertions in `services/ai-api/tests/test_fulfilment.py:422-454,633-707`;
  actor spoof coverage for delivery and verification at `768-800`.
- Allocation donor denial covers simulation, not approval:
  `services/ai-api/tests/test_coordinator_auth.py:210-225`.

Recommended additions:

1. For each of the five mutation endpoints, test unauthenticated and donor
   requests and assert that the RPC is never called.
2. For allocation approval, add a spoofed coordinator ID case and assert the
   RPC receives only the ID from the verified coordinator dependency.
3. Verify the live `coordinator_approve_allocation_plan` function's owner,
   `SECURITY DEFINER` setting, fixed `search_path`, and execute privileges
   through an approved read-only database inspection.
4. Define and test the intended signed-out/revoked-token behavior. If immediate
   revocation is required, add a server-side revocation/session check; otherwise
   document the access-token validity window.
5. Test that allowlist removal becomes effective after the operational config
   reload/restart process.

## Recommended disposition

No API authorization bypass was identified in the reviewed paths. Treat the
token revocation window as a medium-severity limitation, and do not consider
the allocation approval RPC fully audited until its database function and
grants are verified. No remediation was performed as part of this review.
