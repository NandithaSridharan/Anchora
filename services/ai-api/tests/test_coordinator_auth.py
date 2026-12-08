import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


COORDINATOR_ID = "10000000-0000-4000-8000-000000000001"
OTHER_USER_ID = "10000000-0000-4000-8000-000000000002"
CAMPAIGN_ID = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e"


class AuthResponse:
    def __init__(self, status_code, user=None):
        self.status_code = status_code
        self.user = user

    def json(self):
        if self.user is None:
            raise ValueError("No user response")
        return self.user


class FakeSupabase:
    def __init__(self):
        self.requests = [
            {
                "id": "80000000-0000-4000-8000-000000000001",
                "campaign_id": CAMPAIGN_ID,
                "title": "Pending request",
                "description": "A unique description for review.",
                "location": "Chennai",
                "people_affected": 10,
                "urgency": "high",
                "estimated_cost": 1000,
                "status": "pending",
                "created_at": "2026-10-29T10:00:00+00:00",
            }
        ]

    def table(self, name):
        return FakeQuery(self, name)


class FakeQuery:
    def __init__(self, database, table_name):
        self.database = database
        self.table_name = table_name
        self.limit_count = None

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, count):
        self.limit_count = count
        return self

    def execute(self):
        rows = list(
            self.database.requests
            if self.table_name == "relief_requests"
            else []
        )
        if self.limit_count is not None:
            rows = rows[: self.limit_count]
        return SimpleNamespace(data=rows, count=len(rows))


class CoordinatorAuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.original_supabase = main.supabase
        self.original_url = main.SUPABASE_URL
        self.original_key = main.SUPABASE_SERVICE_ROLE_KEY
        self.original_coordinators = main.COORDINATOR_USER_IDS
        main.supabase = FakeSupabase()
        main.SUPABASE_URL = "https://anchora-test.supabase.co"
        main.SUPABASE_SERVICE_ROLE_KEY = "server-only-test-key"
        main.COORDINATOR_USER_IDS = COORDINATOR_ID
        self.client = TestClient(main.app)

    def tearDown(self):
        main.supabase = self.original_supabase
        main.SUPABASE_URL = self.original_url
        main.SUPABASE_SERVICE_ROLE_KEY = self.original_key
        main.COORDINATOR_USER_IDS = self.original_coordinators

    def test_missing_bearer_token_is_unauthenticated(self):
        response = self.client.get("/api/coordinator/me")

        self.assertEqual(response.status_code, 401)

    @patch("main.httpx.get", return_value=AuthResponse(401))
    def test_invalid_or_expired_token_is_rejected(self, auth_get):
        response = self.client.get(
            "/api/coordinator/me",
            headers={"Authorization": "Bearer invalid-token"},
        )

        self.assertEqual(response.status_code, 401)
        auth_get.assert_called_once()
        self.assertEqual(
            auth_get.call_args.kwargs["headers"]["apikey"],
            "server-only-test-key",
        )
        self.assertEqual(
            auth_get.call_args.kwargs["headers"]["Authorization"],
            "Bearer invalid-token",
        )

    @patch(
        "main.httpx.get",
        return_value=AuthResponse(
            200, {"id": OTHER_USER_ID, "email": "user@example.test"}
        ),
    )
    def test_authenticated_non_coordinator_is_forbidden(self, _auth_get):
        response = self.client.get(
            "/api/coordinator/me",
            headers={"Authorization": "Bearer valid-user-token"},
        )

        self.assertEqual(response.status_code, 403)

    @patch(
        "main.httpx.get",
        return_value=AuthResponse(
            200, {"id": COORDINATOR_ID, "email": "coordinator@example.test"}
        ),
    )
    def test_allowlisted_authenticated_user_is_coordinator(self, _auth_get):
        response = self.client.get(
            "/api/coordinator/me",
            headers={"Authorization": "Bearer valid-coordinator-token"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "user_id": COORDINATOR_ID,
                "email": "coordinator@example.test",
                "role": "coordinator",
            },
        )

    @patch(
        "main.httpx.get",
        return_value=AuthResponse(
            200, {"id": COORDINATOR_ID, "email": "coordinator@example.test"}
        ),
    )
    def test_client_cannot_impersonate_another_coordinator(self, _auth_get):
        response = self.client.get(
            f"/api/coordinator/me?user_id={OTHER_USER_ID}&role=admin",
            headers={"Authorization": "Bearer valid-coordinator-token"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user_id"], COORDINATOR_ID)
        self.assertEqual(response.json()["role"], "coordinator")

    @patch(
        "main.httpx.get",
        return_value=AuthResponse(
            200, {"id": COORDINATOR_ID, "email": "coordinator@example.test"}
        ),
    )
    def test_review_queue_requires_verified_coordinator(self, auth_get):
        unauthorized = self.client.get("/api/coordinator/review/requests")
        self.assertEqual(unauthorized.status_code, 401)
        auth_get.assert_not_called()

        authorized = self.client.get(
            "/api/coordinator/review/requests?status=pending",
            headers={"Authorization": "Bearer valid-coordinator-token"},
        )
        self.assertEqual(authorized.status_code, 200)
        self.assertEqual(authorized.json()["total"], 1)

    def test_allocation_and_prioritization_apis_reject_anonymous_users(self):
        allocation = self.client.post(
            "/api/allocation/simulate",
            json={
                "campaign_id": CAMPAIGN_ID,
                "budget": "10",
            },
        )
        prioritization = self.client.get("/api/prioritization/requests")

        self.assertEqual(allocation.status_code, 401)
        self.assertEqual(prioritization.status_code, 401)

    @patch(
        "main.httpx.get",
        return_value=AuthResponse(
            200, {"id": OTHER_USER_ID, "email": "donor@example.test"}
        ),
    )
    def test_donor_cannot_access_allocation_or_prioritization_apis(self, _auth_get):
        headers = {"Authorization": "Bearer donor-access-token"}
        allocation = self.client.post(
            "/api/allocation/simulate",
            headers=headers,
            json={
                "campaign_id": CAMPAIGN_ID,
                "budget": "10",
            },
        )
        prioritization = self.client.get(
            "/api/prioritization/requests",
            headers=headers,
        )

        self.assertEqual(allocation.status_code, 403)
        self.assertEqual(prioritization.status_code, 403)

    def test_empty_or_invalid_allowlist_fails_closed(self):
        main.COORDINATOR_USER_IDS = ""
        missing = self.client.get(
            "/api/coordinator/me",
            headers={"Authorization": "Bearer valid-coordinator-token"},
        )
        self.assertEqual(missing.status_code, 503)

        main.COORDINATOR_USER_IDS = "not-a-uuid"
        malformed = self.client.get(
            "/api/coordinator/me",
            headers={"Authorization": "Bearer valid-coordinator-token"},
        )
        self.assertEqual(malformed.status_code, 503)


if __name__ == "__main__":
    unittest.main()
