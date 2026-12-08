import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


COORDINATOR_ID = "10000000-0000-4000-8000-000000000001"
OTHER_USER_ID = "10000000-0000-4000-8000-000000000002"
REQUEST_ID = "80000000-0000-4000-8000-000000000001"


class AuthResponse:
    status_code = 200

    @staticmethod
    def json():
        return {"id": COORDINATOR_ID, "email": "coordinator@example.test"}


class FakeSupabase:
    def __init__(self):
        self.requests = [
            {
                "id": REQUEST_ID,
                "campaign_id": "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e",
                "title": "Pending request",
                "status": "pending",
            }
        ]
        self.decisions = []

    def table(self, name):
        return FakeQuery(self, name)

    def rpc(self, name, params=None):
        return FakeReviewRpc(self, name, params)


class FakeQuery:
    def __init__(self, database, table_name):
        self.database = database
        self.table_name = table_name
        self.filters = {}

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column, value):
        self.filters[column] = value
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, _count):
        return self

    def execute(self):
        if self.table_name == "relief_requests":
            rows = [
                row
                for row in self.database.requests
                if all(row.get(key) == value for key, value in self.filters.items())
            ]
        else:
            rows = [
                row
                for row in self.database.decisions
                if all(row.get(key) == value for key, value in self.filters.items())
            ]
        return SimpleNamespace(data=rows)


class FakeReviewRpc:
    def __init__(self, database, name, params):
        self.database = database
        self.name = name
        self.params = params

    def execute(self):
        if self.name == "coordinator_request_review_ready":
            return SimpleNamespace(data=True)
        if self.name != "coordinator_decide_relief_request":
            raise AssertionError(f"Unexpected RPC: {self.name}")
        request = next(
            (
                item
                for item in self.database.requests
                if item["id"] == self.params["p_request_id"]
            ),
            None,
        )
        if request is None:
            raise FakeDatabaseError("P0002")
        if request["status"] != "pending":
            raise FakeDatabaseError("P0001")
        decided_at = datetime.now(timezone.utc).isoformat()
        decision = {
            "id": (
                "90000000-0000-4000-8000-"
                f"{len(self.database.decisions) + 1:012d}"
            ),
            "request_id": request["id"],
            "decision": self.params["p_decision"],
            "reason": self.params["p_reason"],
            "coordinator_id": self.params["p_coordinator_id"],
            "decided_at": decided_at,
        }
        self.database.decisions.append(decision)
        request["status"] = decision["decision"]
        return SimpleNamespace(
            data={
                "request_id": request["id"],
                "decision_id": decision["id"],
                "previous_status": "pending",
                "status": decision["decision"],
                "decision": decision["decision"],
                "reason": decision["reason"],
                "coordinator_id": decision["coordinator_id"],
                "decided_at": decided_at,
            }
        )


class FakeDatabaseError(Exception):
    def __init__(self, code):
        self.code = code


class CoordinatorReviewTests(unittest.TestCase):
    def setUp(self):
        self.original_supabase = main.supabase
        self.original_url = main.SUPABASE_URL
        self.original_key = main.SUPABASE_SERVICE_ROLE_KEY
        self.original_coordinators = main.COORDINATOR_USER_IDS
        self.database = FakeSupabase()
        main.supabase = self.database
        main.SUPABASE_URL = "https://anchora-test.supabase.co"
        main.SUPABASE_SERVICE_ROLE_KEY = "server-only-test-key"
        main.COORDINATOR_USER_IDS = COORDINATOR_ID
        self.client = TestClient(main.app)
        self.auth_patch = patch(
            "main.httpx.get",
            return_value=AuthResponse(),
        )
        self.auth_patch.start()

    def tearDown(self):
        self.auth_patch.stop()
        main.supabase = self.original_supabase
        main.SUPABASE_URL = self.original_url
        main.SUPABASE_SERVICE_ROLE_KEY = self.original_key
        main.COORDINATOR_USER_IDS = self.original_coordinators

    def auth_headers(self):
        return {"Authorization": "Bearer verified-test-token"}

    def test_decision_requires_authentication(self):
        response = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            json={"decision": "approved"},
        )
        self.assertEqual(response.status_code, 401)

    def test_persistence_readiness_requires_verified_coordinator(self):
        unauthorized = self.client.get("/api/coordinator/review/readiness")
        self.assertEqual(unauthorized.status_code, 401)

        authorized = self.client.get(
            "/api/coordinator/review/readiness",
            headers=self.auth_headers(),
        )
        self.assertEqual(authorized.status_code, 200)
        self.assertEqual(authorized.json(), {"available": True})

    @patch(
        "main.httpx.get",
        return_value=SimpleNamespace(
            status_code=200,
            json=lambda: {"id": OTHER_USER_ID, "email": "user@example.test"},
        ),
    )
    def test_authenticated_non_coordinator_cannot_decide(self, _auth_get):
        response = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            headers=self.auth_headers(),
            json={"decision": "approved"},
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.database.decisions, [])

    def test_valid_coordinator_approves_and_records_verified_identity(self):
        response = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            headers=self.auth_headers(),
            json={"decision": "approved", "coordinator_id": OTHER_USER_ID},
        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["status"], "approved")
        self.assertEqual(response.json()["coordinator_id"], COORDINATOR_ID)
        self.assertEqual(self.database.requests[0]["status"], "approved")
        self.assertEqual(len(self.database.decisions), 1)
        self.assertEqual(
            self.database.decisions[0]["coordinator_id"],
            COORDINATOR_ID,
        )

    def test_rejection_requires_nonempty_reason(self):
        response = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            headers=self.auth_headers(),
            json={"decision": "rejected", "reason": "  "},
        )
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.database.decisions, [])

    def test_valid_rejection_records_reason_and_history(self):
        response = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            headers=self.auth_headers(),
            json={"decision": "rejected", "reason": "Insufficient evidence"},
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["reason"], "Insufficient evidence")
        self.assertEqual(self.database.requests[0]["status"], "rejected")

        history = self.client.get(
            f"/api/coordinator/review/requests/{REQUEST_ID}/history",
            headers=self.auth_headers(),
        )
        self.assertEqual(history.status_code, 200, history.text)
        self.assertEqual(len(history.json()["items"]), 1)
        self.assertEqual(history.json()["items"][0]["decision"], "rejected")

    def test_repeated_or_conflicting_decision_is_rejected(self):
        first = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            headers=self.auth_headers(),
            json={"decision": "approved"},
        )
        second = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            headers=self.auth_headers(),
            json={"decision": "rejected", "reason": "Changed mind"},
        )
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(second.status_code, 409)
        self.assertEqual(len(self.database.decisions), 1)

    def test_non_pending_status_cannot_be_changed(self):
        self.database.requests[0]["status"] = "fulfilled"
        response = self.client.post(
            f"/api/coordinator/review/requests/{REQUEST_ID}/decision",
            headers=self.auth_headers(),
            json={"decision": "approved"},
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.database.requests[0]["status"], "fulfilled")
        self.assertEqual(self.database.decisions, [])

    def test_invalid_token_cannot_read_history(self):
        with patch(
            "main.httpx.get",
            return_value=SimpleNamespace(status_code=401, json=lambda: {}),
        ):
            response = self.client.get(
                f"/api/coordinator/review/requests/{REQUEST_ID}/history",
                headers=self.auth_headers(),
            )
        self.assertEqual(response.status_code, 401)


if __name__ == "__main__":
    unittest.main()
