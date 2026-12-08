import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


COORDINATOR_ID = "10000000-0000-4000-8000-000000000001"
DONOR_ID = "10000000-0000-4000-8000-000000000002"
OTHER_DONOR_ID = "10000000-0000-4000-8000-000000000003"
CAMPAIGN_ID = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e"


class AuthResponse:
    def __init__(self, status_code, user=None):
        self.status_code = status_code
        self.user = user

    def json(self):
        return self.user


class FakeSupabase:
    def __init__(self):
        self.campaigns = [
            {
                "id": CAMPAIGN_ID,
                "title": "Flood Relief",
                "disaster_type": "Flood",
                "location": "Chennai",
                "description": "Support flood recovery.",
                "target_amount": "100000",
                "status": "active",
            },
            {
                "id": "cb7aac04-4ef6-40f0-8eed-6d25d739fb8f",
                "title": "Closed campaign",
                "disaster_type": "Cyclone",
                "location": "Coast",
                "description": "Closed",
                "target_amount": "50000",
                "status": "closed",
            },
        ]
        self.profiles = [
            {"id": DONOR_ID, "full_name": "Asha Donor", "role": "donor"},
            {"id": OTHER_DONOR_ID, "full_name": "Other Donor", "role": "donor"},
            {"id": COORDINATOR_ID, "full_name": "Coordinator", "role": "coordinator"},
        ]
        self.payments = [
            {
                "paypal_order_id": "DONOR-ORDER",
                "campaign_id": CAMPAIGN_ID,
                "amount": "10.00",
                "currency": "USD",
                "status": "completed",
                "is_sandbox": True,
                "captured_at": "2026-11-01T10:00:00+00:00",
                "donor_user_id": DONOR_ID,
                "donor_email": "asha@example.test",
            },
            {
                "paypal_order_id": "GUEST-ORDER",
                "campaign_id": CAMPAIGN_ID,
                "amount": "10.00",
                "currency": "USD",
                "status": "completed",
                "is_sandbox": True,
                "captured_at": "2026-11-02T10:00:00+00:00",
                "donor_user_id": None,
                "donor_email": "guest@example.test",
            },
            {
                "paypal_order_id": "OTHER-ORDER",
                "campaign_id": CAMPAIGN_ID,
                "amount": "10.00",
                "currency": "USD",
                "status": "completed",
                "is_sandbox": True,
                "captured_at": "2026-11-03T10:00:00+00:00",
                "donor_user_id": OTHER_DONOR_ID,
                "donor_email": "other@example.test",
            },
        ]
        self.upserts = []

    def table(self, name):
        return FakeQuery(self, name)


class FakeQuery:
    def __init__(self, database, table_name):
        self.database = database
        self.table_name = table_name
        self.filters = {}
        self.limit_count = None
        self.upsert_value = None

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column, value):
        self.filters[column] = value
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, count):
        self.limit_count = count
        return self

    def upsert(self, value, **_kwargs):
        self.upsert_value = dict(value)
        return self

    def execute(self):
        sources = {
            "campaigns": self.database.campaigns,
            "profiles": self.database.profiles,
            "payments": self.database.payments,
        }
        source = sources[self.table_name]
        rows = [
            row
            for row in source
            if all(row.get(key) == value for key, value in self.filters.items())
        ]
        if self.limit_count is not None:
            rows = rows[: self.limit_count]
        if self.upsert_value is not None:
            self.database.upserts.append(self.upsert_value)
            self.database.payments = [
                payment
                for payment in self.database.payments
                if payment.get("paypal_order_id")
                != self.upsert_value["paypal_order_id"]
            ]
            self.database.payments.append(self.upsert_value)
            rows = [self.upsert_value]
        return SimpleNamespace(data=rows, count=len(rows))


class FakePaypalResponse:
    is_error = False

    @staticmethod
    def json():
        return {"id": "NEW-ORDER"}


class FakePaypalClient:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    async def post(self, *_args, **_kwargs):
        return FakePaypalResponse()


class UnifiedAuthAndDonationsTests(unittest.TestCase):
    def setUp(self):
        self.originals = {
            "supabase": main.supabase,
            "url": main.SUPABASE_URL,
            "key": main.SUPABASE_SERVICE_ROLE_KEY,
            "coordinators": main.COORDINATOR_USER_IDS,
        }
        self.database = FakeSupabase()
        main.supabase = self.database
        main.SUPABASE_URL = "https://anchora-test.supabase.co"
        main.SUPABASE_SERVICE_ROLE_KEY = "server-only-test-key"
        main.COORDINATOR_USER_IDS = COORDINATOR_ID
        self.client = TestClient(main.app)
        self.auth_patch = patch("main.httpx.get", side_effect=self.authenticate)
        self.auth_patch.start()

    def tearDown(self):
        self.auth_patch.stop()
        main.supabase = self.originals["supabase"]
        main.SUPABASE_URL = self.originals["url"]
        main.SUPABASE_SERVICE_ROLE_KEY = self.originals["key"]
        main.COORDINATOR_USER_IDS = self.originals["coordinators"]

    @staticmethod
    def authenticate(*_args, **kwargs):
        token = kwargs["headers"]["Authorization"].removeprefix("Bearer ")
        users = {
            "donor-token": {
                "id": DONOR_ID,
                "email": "asha@example.test",
            },
            "other-donor-token": {
                "id": OTHER_DONOR_ID,
                "email": "other@example.test",
            },
            "coordinator-token": {
                "id": COORDINATOR_ID,
                "email": "coordinator@example.test",
            },
        }
        user = users.get(token)
        return AuthResponse(200, user) if user else AuthResponse(401)

    @staticmethod
    def auth_headers(token="donor-token"):
        return {"Authorization": f"Bearer {token}"}

    def test_donor_identity_is_loaded_from_database_profile(self):
        response = self.client.get(
            "/api/auth/me", headers=self.auth_headers()
        )

    def test_client_supplied_role_and_user_id_do_not_change_identity(self):
        response = self.client.get(
            f"/api/auth/me?role=coordinator&user_id={COORDINATOR_ID}",
            headers=self.auth_headers(),
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user_id"], DONOR_ID)
        self.assertEqual(response.json()["role"], "donor")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "user_id": DONOR_ID,
                "email": "asha@example.test",
                "role": "donor",
                "full_name": "Asha Donor",
            },
        )

    def test_coordinator_identity_uses_existing_server_allowlist(self):
        response = self.client.get(
            "/api/auth/me", headers=self.auth_headers("coordinator-token")
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["role"], "coordinator")
        self.assertEqual(response.json()["user_id"], COORDINATOR_ID)

    def test_missing_invalid_and_unregistered_user_tokens_fail_closed(self):
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
        self.assertEqual(
            self.client.get(
                "/api/auth/me",
                headers={"Authorization": "Bearer invalid-token"},
            ).status_code,
            401,
        )
        main.COORDINATOR_USER_IDS = ""
        missing_profile = self.client.get(
            "/api/auth/me", headers=self.auth_headers("coordinator-token")
        )
        self.assertEqual(missing_profile.status_code, 403)

    def test_coordinator_cannot_access_donor_history(self):
        response = self.client.get(
            "/api/donations/me",
            headers=self.auth_headers("coordinator-token"),
        )

        self.assertEqual(response.status_code, 403)

    def test_donation_history_is_scoped_to_verified_donor_id(self):
        response = self.client.get(
            "/api/donations/me", headers=self.auth_headers()
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            [item["paypal_order_id"] for item in response.json()["items"]],
            ["DONOR-ORDER"],
        )

    def test_campaign_listing_contains_only_active_campaigns(self):
        response = self.client.get("/api/campaigns")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            [item["id"] for item in response.json()["items"]],
            [CAMPAIGN_ID],
        )

    @patch("main.get_access_token", new_callable=AsyncMock, return_value="paypal-token")
    @patch("main.httpx.AsyncClient", return_value=FakePaypalClient())
    def test_guest_order_requires_email_and_saves_guest_attribution(
        self, _paypal_client, _access_token
    ):
        missing_email = self.client.post(
            "/api/paypal/create-order",
            json={"campaignID": CAMPAIGN_ID},
        )
        self.assertEqual(missing_email.status_code, 400)

        response = self.client.post(
            "/api/paypal/create-order",
            json={
                "campaignID": CAMPAIGN_ID,
                "donor_email": "  Guest@Example.test ",
            },
        )

        self.assertEqual(response.status_code, 200)
        payment = next(
            row for row in self.database.payments
            if row["paypal_order_id"] == "NEW-ORDER"
        )
        self.assertIsNone(payment["donor_user_id"])
        self.assertEqual(payment["donor_email"], "guest@example.test")

    @patch("main.get_access_token", new_callable=AsyncMock, return_value="paypal-token")
    @patch("main.httpx.AsyncClient", return_value=FakePaypalClient())
    def test_authenticated_checkout_uses_verified_identity_not_body_email(
        self, _paypal_client, _access_token
    ):
        response = self.client.post(
            "/api/paypal/create-order",
            headers=self.auth_headers(),
            json={
                "campaignID": CAMPAIGN_ID,
                "donor_email": "attacker@example.test",
            },
        )

        self.assertEqual(response.status_code, 200)
        payment = next(
            row for row in self.database.payments
            if row["paypal_order_id"] == "NEW-ORDER"
        )
        self.assertEqual(payment["donor_user_id"], DONOR_ID)
        self.assertEqual(payment["donor_email"], "asha@example.test")

    def test_capture_retry_preserves_existing_donor_attribution(self):
        main.save_payment("DONOR-ORDER", "completed")

        saved = self.database.upserts[-1]
        self.assertEqual(saved["donor_user_id"], DONOR_ID)
        self.assertEqual(saved["donor_email"], "asha@example.test")
        self.assertEqual(saved["campaign_id"], CAMPAIGN_ID)

    def test_guest_order_rejects_malformed_authorization_instead_of_downgrading(self):
        response = self.client.post(
            "/api/paypal/create-order",
            headers={"Authorization": "Basic not-a-token"},
            json={
                "campaignID": CAMPAIGN_ID,
                "donor_email": "guest@example.test",
            },
        )

        self.assertEqual(response.status_code, 401)

    def test_profile_migration_is_donor_only_and_preserves_own_row_rls(self):
        migration = (
            Path(__file__).resolve().parents[1]
            / "migrations"
            / "202611100001_unified_auth_and_donor_payments.sql"
        ).read_text(encoding="utf-8")
        normalized = " ".join(migration.split()).lower()

        self.assertIn("role text not null default 'donor'", normalized)
        self.assertIn("values ( new.id, display_name, 'donor' )", normalized)
        self.assertIn("on conflict (id) do nothing", normalized)
        self.assertIn("using ( id = (select auth.uid()) and role = 'donor' )", normalized)
        self.assertNotIn("raw_user_meta_data ->> 'role'", normalized)


if __name__ == "__main__":
    unittest.main()
