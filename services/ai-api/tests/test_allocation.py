import sys
import unittest
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
from allocation import (
    build_allocation_plan,
    priority_weighted_allocations,
    proportional_allocations,
    remaining_funding_gap,
)


CAMPAIGN_ID = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e"


def money_map(values):
    return {key: Decimal(value) for key, value in values.items()}


class AllocationCalculationTests(unittest.TestCase):
    def test_proportional_allocation_uses_remaining_gap_shares(self):
        allocations = proportional_allocations(
            money_map({"a": "100", "b": "300"}), Decimal("100")
        )

        self.assertEqual(allocations, money_map({"a": "25", "b": "75"}))

    def test_priority_weighted_allocation_gives_higher_score_greater_share(self):
        allocations = priority_weighted_allocations(
            money_map({"a": "100", "b": "100"}),
            {"a": 80, "b": 40},
            Decimal("60"),
        )

        self.assertEqual(allocations, money_map({"a": "40", "b": "20"}))

    def test_budget_smaller_than_total_need_never_exceeds_budget(self):
        allocations = proportional_allocations(
            money_map({"a": "100", "b": "100"}), Decimal("50")
        )

        self.assertEqual(sum(allocations.values()), Decimal("50.00"))

    def test_budget_equal_to_total_need_funds_every_request(self):
        gaps = money_map({"a": "10.25", "b": "20.75"})

        allocations = proportional_allocations(gaps, Decimal("31"))

        self.assertEqual(allocations, gaps)

    def test_budget_above_total_need_is_capped_at_need(self):
        allocations = proportional_allocations(
            money_map({"a": "10", "b": "20"}), Decimal("100")
        )

        self.assertEqual(allocations, money_map({"a": "10", "b": "20"}))

    def test_zero_budget_allocates_nothing(self):
        allocations = priority_weighted_allocations(
            money_map({"a": "10", "b": "20"}),
            {"a": 90, "b": 20},
            Decimal("0"),
        )

        self.assertEqual(allocations, money_map({"a": "0", "b": "0"}))

    def test_no_eligible_requests_returns_empty_allocations(self):
        self.assertEqual(proportional_allocations({}, Decimal("100")), {})
        self.assertEqual(
            priority_weighted_allocations({}, {}, Decimal("100")), {}
        )

    def test_zero_funding_gaps_are_not_allocated(self):
        allocations = proportional_allocations(
            money_map({"funded": "0", "open": "50"}), Decimal("20")
        )

        self.assertEqual(allocations, money_map({"funded": "0", "open": "20"}))

    def test_priority_allocation_respects_each_request_cap(self):
        allocations = priority_weighted_allocations(
            money_map({"small": "10", "large": "100"}),
            {"small": 90, "large": 10},
            Decimal("50"),
        )

        self.assertEqual(allocations, money_map({"small": "10", "large": "40"}))

    def test_missing_and_invalid_scores_fall_back_safely(self):
        allocations = priority_weighted_allocations(
            money_map({"scored": "10", "missing": "10", "invalid": "10"}),
            {"scored": 100, "missing": None, "invalid": float("nan")},
            Decimal("20"),
        )

        self.assertEqual(
            allocations,
            money_map({"scored": "10", "missing": "5", "invalid": "5"}),
        )

    def test_verified_funding_is_subtracted_before_allocating(self):
        gap = remaining_funding_gap("100", "30")
        allocations = proportional_allocations({"request": gap}, Decimal("100"))
        row = {
            "request": {"id": "request", "estimated_cost": "100"},
            "assessment": {"overall_score": 80, "priority_band": "critical"},
            "verified_existing_funding": Decimal("30"),
        }

        plan = build_allocation_plan([row], allocations, Decimal("100"), "proportional")

        self.assertEqual(gap, Decimal("70.00"))
        self.assertEqual(plan.allocations[0].verified_existing_funding, Decimal("30.00"))
        self.assertEqual(plan.allocations[0].proposed_allocation, Decimal("70.00"))
        self.assertEqual(plan.allocations[0].unmet_need, Decimal("0.00"))

    def test_largest_remainder_rounding_is_exact_and_deterministic(self):
        gaps = money_map({"b": "1", "a": "1", "c": "1"})

        first = proportional_allocations(gaps, Decimal("0.02"))
        second = proportional_allocations(gaps, Decimal("0.02"))

        self.assertEqual(first, second)
        self.assertEqual(sum(first.values()), Decimal("0.02"))
        self.assertEqual(first["a"], Decimal("0.01"))


def request_row(request_id, title, status, cost):
    usd_value = Decimal(str(cost)) / Decimal("100") if cost else Decimal("0.00")
    return {
        "id": request_id,
        "campaign_id": CAMPAIGN_ID,
        "title": title,
        "description": f"Unique details for {title}",
        "location": f"Location {request_id[-1]}",
        "people_affected": 10,
        "urgency": "high",
        "currency_code": "INR",
        "currency_status": "confirmed",
        "estimated_cost": cost,
        "estimated_cost_usd": str(usd_value),
        "conversion_rate_to_usd": "0.01",
        "conversion_rate_source": "fixture-test",
        "converted_at": "2026-10-29T10:00:00+00:00",
        "status": status,
        "created_at": "2026-10-29T10:00:00+00:00",
    }


class FakeSupabase:
    def __init__(self):
        self.campaigns = [{
            "id": CAMPAIGN_ID,
            "title": "Flood Relief",
            "status": "active",
            "currency_code": "USD",
            "currency_status": "confirmed",
        }]
        self.payments = [{
            "id": "PAYMENT-1",
            "campaign_id": CAMPAIGN_ID,
            "amount": "100.00",
            "currency": "USD",
            "status": "completed",
            "is_sandbox": True,
            "captured_at": "2026-10-29T10:00:00+00:00",
        }]
        self.requests = [
            request_row("80000000-0000-4000-8000-000000000001", "Approved need", "approved", 100),
            request_row("80000000-0000-4000-8000-000000000002", "Pending need", "pending", 200),
        ]
        self.fail_reads = False

    def table(self, name):
        return FakeQuery(self, name)


class FakeQuery:
    def __init__(self, database, table_name):
        self.database = database
        self.table_name = table_name
        self.filters = []
        self.limit_count = None

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, field, value):
        self.filters.append((field, value))
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, count):
        self.limit_count = count
        return self

    def execute(self):
        if self.database.fail_reads:
            raise RuntimeError("private database failure detail")
        if self.table_name == "relief_requests":
            rows = list(self.database.requests)
        elif self.table_name == "payments":
            rows = list(self.database.payments)
        elif self.table_name == "allocation_plans":
            rows = []
        else:
            rows = list(self.database.campaigns)
        for field, value in self.filters:
            rows = [row for row in rows if str(row.get(field)) == str(value)]
        count = len(rows)
        if self.limit_count is not None:
            rows = rows[: self.limit_count]
        return SimpleNamespace(data=rows, count=count)


class AllocationEndpointTests(unittest.TestCase):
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

    def test_simulation_uses_approved_requests_and_does_not_persist(self):
        response = self.client.post(
            "/api/allocation/simulate",
            json={"campaign_id": CAMPAIGN_ID, "budget": "50.00"},
        )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["eligible_request_count"], 1)
        self.assertEqual(result["currency"], "USD")
        self.assertEqual(result["approval_mode"], "preview_only")
        self.assertEqual(result["proportional_plan"]["allocated_total_usd"], 1.0)
        self.assertEqual(result["proportional_plan"]["allocations"][0]["proposed_allocation_usd"], 1.0)
        self.assertEqual(len(self.database.requests), 2)

    def test_simulation_excludes_possible_duplicates_for_human_verification(self):
        first = self.database.requests[0]
        duplicate = dict(first)
        duplicate["id"] = "80000000-0000-4000-8000-000000000003"
        self.database.requests.append(duplicate)

        response = self.client.post(
            "/api/allocation/simulate",
            json={"campaign_id": CAMPAIGN_ID, "budget": "50"},
        )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["eligible_request_count"], 0)
        self.assertEqual(len(result["duplicate_exclusions"]), 2)
        self.assertEqual(
            {item["request_id"] for item in result["duplicate_exclusions"]},
            {
                "80000000-0000-4000-8000-000000000001",
                "80000000-0000-4000-8000-000000000003",
            },
        )

    def test_simulation_returns_empty_plans_when_no_requests_are_eligible(self):
        self.database.requests = [
            request_row(
                "80000000-0000-4000-8000-000000000001",
                "Pending need",
                "pending",
                100,
            )
        ]

        response = self.client.post(
            "/api/allocation/simulate",
            json={"campaign_id": CAMPAIGN_ID, "budget": "50"},
        )

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["eligible_request_count"], 0)
        self.assertEqual(result["total_outstanding_gap_usd"], 0.0)
        self.assertEqual(result["proportional_plan"]["allocations"], [])
        self.assertEqual(result["priority_first_plan"]["allocations"], [])

    def test_simulation_validates_budget_and_campaign_id(self):
        negative_budget = self.client.post(
            "/api/allocation/simulate",
            json={"campaign_id": CAMPAIGN_ID, "budget": "-1"},
        )
        invalid_campaign = self.client.post(
            "/api/allocation/simulate",
            json={"campaign_id": "not-a-uuid", "budget": "1"},
        )

        self.assertEqual(negative_budget.status_code, 422)
        self.assertEqual(invalid_campaign.status_code, 422)

    def test_simulation_sanitizes_database_failures(self):
        self.database.fail_reads = True

        response = self.client.post(
            "/api/allocation/simulate",
            json={"campaign_id": CAMPAIGN_ID, "budget": "1"},
        )

        self.assertEqual(response.status_code, 502)
        self.assertNotIn("private database failure detail", response.text)


if __name__ == "__main__":
    unittest.main()
