import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


CAMPAIGN_ID = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e"
REQUEST_ID = "80000000-0000-4000-8000-000000000001"
TEST_CREATED_AT = datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def make_request(request_id, title, location, urgency="high", status="pending"):
    return {
        "id": request_id,
        "campaign_id": CAMPAIGN_ID,
        "title": title,
        "description": f"Details for {title}",
        "location": location,
        "people_affected": 12,
        "urgency": urgency,
        "estimated_cost": 2500,
        "status": status,
        "created_at": TEST_CREATED_AT,
    }


class FakeSupabase:
    def __init__(self):
        self.campaigns = [{"id": CAMPAIGN_ID, "status": "active", "title": "Flood Relief — Demo Campaign"}]
        self.requests = [
            make_request(REQUEST_ID, "Water for families", "Chennai", "high"),
            make_request("80000000-0000-4000-8000-000000000002", "Food kits", "Tambaram", "medium"),
            make_request("80000000-0000-4000-8000-000000000003", "Road access", "Chennai", "high", "approved"),
        ]
        self.fail_reads = False
        self.inserted = None

    def table(self, name):
        return FakeQuery(self, name)


class FakeQuery:
    def __init__(self, database, table):
        self.database = database
        self.table_name = table
        self.filters = []
        self.search = None
        self.start = None
        self.end = None
        self.limit_count = None
        self.is_insert = False
        self.insert_value = None

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, field, value):
        self.filters.append((field, value))
        return self

    def or_(self, expression):
        self.search = expression.split('.ilike."%', 1)[1].split('%"', 1)[0]
        return self

    def order(self, *_args, **_kwargs):
        return self

    def range(self, start, end):
        self.start = start
        self.end = end
        return self

    def limit(self, limit):
        self.limit_count = limit
        return self

    def insert(self, value):
        self.is_insert = True
        self.insert_value = value
        return self

    def execute(self):
        if self.database.fail_reads:
            raise RuntimeError("private database failure detail")
        if self.is_insert:
            self.database.inserted = dict(self.insert_value)
            self.database.inserted.update(
                id=REQUEST_ID,
                created_at="2026-10-29T10:00:00+00:00",
            )
            self.database.requests.append(self.database.inserted)
            return SimpleNamespace(data=[self.database.inserted], count=1)

        source = (
            self.database.requests
            if self.table_name == "relief_requests"
            else self.database.campaigns
        )
        rows = list(source)
        for field, value in self.filters:
            rows = [row for row in rows if str(row.get(field)) == str(value)]
        if self.search:
            term = self.search.lower()
            rows = [
                row for row in rows
                if any(term in str(row.get(field, "")).lower() for field in ("title", "description", "location"))
            ]
        count = len(rows)
        if self.limit_count is not None:
            rows = rows[:self.limit_count]
        if self.start is not None:
            rows = rows[self.start:self.end + 1]
        return SimpleNamespace(data=rows, count=count)


class ReliefRequestTests(unittest.TestCase):
    def setUp(self):
        self.database = FakeSupabase()
        self.original_supabase = main.supabase
        self.original_dependency_overrides = main.app.dependency_overrides.copy()
        main.supabase = self.database
        main.app.dependency_overrides[main.require_coordinator] = lambda: {
            "user_id": "10000000-0000-4000-8000-000000000001",
            "role": "coordinator",
        }
        self.client = TestClient(main.app)

    def tearDown(self):
        main.supabase = self.original_supabase
        main.app.dependency_overrides.clear()
        main.app.dependency_overrides.update(self.original_dependency_overrides)

    def valid_body(self):
        return {
            "campaign_id": CAMPAIGN_ID,
            "title": "Emergency drinking water",
            "description": "Provide safe drinking water to displaced households.",
            "location": "Chennai",
            "people_affected": 45,
            "urgency": "critical",
            "estimated_cost": 12500,
        }

    def test_create_request_sets_pending_even_if_client_sends_status(self):
        response = self.client.post(
            "/api/requests", json={**self.valid_body(), "status": "approved"}
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["status"], "pending")
        self.assertEqual(self.database.inserted["status"], "pending")

    def test_invalid_campaign_uuid_is_rejected(self):
        response = self.client.post(
            "/api/requests", json={**self.valid_body(), "campaign_id": "invalid"}
        )

        self.assertEqual(response.status_code, 422)

    def test_missing_and_inactive_campaigns_are_rejected(self):
        missing = self.client.post(
            "/api/requests",
            json={**self.valid_body(), "campaign_id": "90000000-0000-4000-8000-000000000000"},
        )
        self.assertEqual(missing.status_code, 404)

        self.database.campaigns[0]["status"] = "paused"
        inactive = self.client.post("/api/requests", json=self.valid_body())
        self.assertEqual(inactive.status_code, 409)

    def test_blank_text_is_rejected(self):
        for field in ("title", "description", "location"):
            with self.subTest(field=field):
                response = self.client.post(
                    "/api/requests", json={**self.valid_body(), field: "   "}
                )
                self.assertEqual(response.status_code, 422)

    def test_invalid_urgency_is_rejected(self):
        response = self.client.post(
            "/api/requests", json={**self.valid_body(), "urgency": "urgent"}
        )

        self.assertEqual(response.status_code, 422)

    def test_invalid_people_counts_are_rejected(self):
        for count in (0, -1, True, "12"):
            with self.subTest(count=count):
                response = self.client.post(
                    "/api/requests",
                    json={**self.valid_body(), "people_affected": count},
                )
                self.assertEqual(response.status_code, 422)

    def test_invalid_costs_are_rejected(self):
        for cost in (0, -1, 10000001, "not-a-number"):
            with self.subTest(cost=cost):
                response = self.client.post(
                    "/api/requests", json={**self.valid_body(), "estimated_cost": cost}
                )
                self.assertEqual(response.status_code, 422)

    def test_request_not_found(self):
        response = self.client.get(
            "/api/requests/90000000-0000-4000-8000-000000000000"
        )

        self.assertEqual(response.status_code, 404)

    def test_search_filters_and_pagination(self):
        filtered = self.client.get(
            f"/api/requests?campaign_id={CAMPAIGN_ID}&status=pending&urgency=high&search=Chennai"
        )
        self.assertEqual(filtered.status_code, 200)
        self.assertEqual([row["title"] for row in filtered.json()["items"]], ["Water for families"])

        second_page = self.client.get("/api/requests?page=2&page_size=1")
        self.assertEqual(second_page.status_code, 200)
        self.assertEqual(second_page.json()["total"], 3)
        self.assertEqual(second_page.json()["page"], 2)
        self.assertEqual(len(second_page.json()["items"]), 1)

    def test_database_errors_are_sanitized(self):
        self.database.fail_reads = True
        response = self.client.get("/api/requests")

        self.assertEqual(response.status_code, 502)
        self.assertNotIn("private database failure detail", response.text)

    def test_prioritization_handles_an_empty_request_table(self):
        self.database.requests = []

        response = self.client.get("/api/prioritization/requests")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["items"], [])
        self.assertEqual(response.json()["total"], 0)

    def test_prioritization_filters_by_campaign_status_and_band(self):
        response = self.client.get(
            f"/api/prioritization/requests?campaign_id={CAMPAIGN_ID}&status=approved"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["items"]), 1)
        self.assertEqual(response.json()["items"][0]["id"], self.database.requests[2]["id"])

        medium = self.client.get("/api/prioritization/requests?priority_band=medium")
        self.assertEqual(medium.status_code, 200)
        self.assertEqual(
            len(medium.json()["items"]),
            2,
        )
        self.assertTrue(
            all(row["assessment"]["priority_band"] == "medium" for row in medium.json()["items"])
        )

    def test_prioritization_filters_by_urgency_and_sorts_by_submission_date(self):
        self.database.requests[0]["created_at"] = "2026-10-29T10:00:00+00:00"
        self.database.requests[1]["created_at"] = "2026-10-30T10:00:00+00:00"
        self.database.requests[2]["created_at"] = "2026-10-31T10:00:00+00:00"

        urgent = self.client.get(
            "/api/prioritization/requests?urgency=medium&sort_by=created_at"
        )

        self.assertEqual(urgent.status_code, 200)
        self.assertEqual(len(urgent.json()["items"]), 1)
        self.assertEqual(urgent.json()["items"][0]["urgency"], "medium")

        newest = self.client.get(
            "/api/prioritization/requests?sort_by=created_at&page_size=3"
        )
        self.assertEqual(newest.status_code, 200)
        self.assertEqual(
            [row["created_at"] for row in newest.json()["items"]],
            [
                "2026-10-31T10:00:00+00:00",
                "2026-10-30T10:00:00+00:00",
                "2026-10-29T10:00:00+00:00",
            ],
        )

    def test_prioritization_sorts_score_descending_and_breaks_ties_by_id(self):
        response = self.client.get("/api/prioritization/requests?page=1&page_size=3")

        self.assertEqual(response.status_code, 200)
        rows = response.json()["items"]
        self.assertGreaterEqual(
            rows[0]["assessment"]["overall_score"],
            rows[1]["assessment"]["overall_score"],
        )
        same_score_ids = [row["id"] for row in rows if row["urgency"] == "high"]
        self.assertEqual(same_score_ids, sorted(same_score_ids))
        self.assertEqual(response.json()["total"], 3)

    def test_prioritization_detail_and_reassessment_are_on_demand(self):
        detail = self.client.get(f"/api/prioritization/requests/{REQUEST_ID}")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["request"]["id"], REQUEST_ID)
        self.assertEqual(detail.json()["request"]["campaign_title"], "Flood Relief — Demo Campaign")

        refreshed = self.client.post(
            f"/api/prioritization/requests/{REQUEST_ID}/assess"
        )
        self.assertEqual(refreshed.status_code, 200)
        self.assertEqual(
            refreshed.json()["assessment"]["overall_score"],
            detail.json()["assessment"]["overall_score"],
        )
        self.assertIsNone(self.database.inserted)

    def test_prioritization_not_found_and_database_errors(self):
        missing = self.client.get(
            "/api/prioritization/requests/90000000-0000-4000-8000-000000000000"
        )
        self.assertEqual(missing.status_code, 404)

        self.database.fail_reads = True
        failed = self.client.get("/api/prioritization/requests")
        self.assertEqual(failed.status_code, 502)
        self.assertNotIn("private database failure detail", failed.text)


if __name__ == "__main__":
    unittest.main()