import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from prioritization import (
    ScoringConfig,
    assess_request,
    find_duplicate_warnings,
    impact_score,
    priority_band,
    urgency_score,
)


CAMPAIGN_ID = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e"
NOW = datetime(2026, 10, 29, tzinfo=timezone.utc)


def sample_request(**overrides):
    request = {
        "id": "80000000-0000-4000-8000-000000000001",
        "campaign_id": CAMPAIGN_ID,
        "title": "Emergency drinking water",
        "description": "Provide safe water to affected households.",
        "location": "Chennai",
        "people_affected": 1000,
        "urgency": "critical",
        "estimated_cost": 100000,
        "status": "pending",
        "created_at": (NOW - timedelta(days=30)).isoformat(),
    }
    request.update(overrides)
    return request


class PrioritizationUnitTests(unittest.TestCase):
    def test_urgency_normalization_and_invalid_values(self):
        self.assertEqual(urgency_score("critical"), 100)
        self.assertEqual(urgency_score(" HIGH "), 75)
        self.assertEqual(urgency_score("medium"), 50)
        self.assertEqual(urgency_score("low"), 25)
        self.assertIsNone(urgency_score("urgent"))
        self.assertIsNone(urgency_score(None))

    def test_logarithmic_impact_is_bounded_and_caps_at_reference(self):
        self.assertGreater(impact_score(100), impact_score(10))
        self.assertEqual(impact_score(10_000), 100)
        self.assertEqual(impact_score(100_000), 100)
        self.assertIsNone(impact_score(0))
        self.assertIsNone(impact_score(True))

    def test_weighted_score_and_factor_contributions(self):
        assessment = assess_request(sample_request(), now=NOW)
        factors = assessment["factors"]

        self.assertEqual(assessment["overall_score"], 91.67)
        self.assertEqual(factors["urgency"]["weighted_contribution"], 46.67)
        self.assertEqual(factors["impact"]["weighted_contribution"], 25.0)
        self.assertEqual(factors["waiting_time"]["weighted_contribution"], 20)
        self.assertEqual(assessment["data_completeness_percentage"], 75)
        self.assertIsNone(factors["vulnerability"]["score"])
        self.assertIsNone(factors["evidence"]["score"])

    def test_unavailable_factors_are_excluded_and_remaining_weights_renormalize(self):
        assessment = assess_request(
            sample_request(urgency="unknown", created_at=None), now=NOW
        )

        self.assertEqual(assessment["overall_score"], round(impact_score(1000), 2))
        self.assertEqual(assessment["data_completeness_percentage"], 25)
        self.assertIsNone(assessment["factors"]["urgency"]["normalized_weight"])
        self.assertAlmostEqual(
            assessment["factors"]["impact"]["normalized_weight"], 1.0
        )
        self.assertEqual(len(assessment["missing_information"]), 4)

    def test_priority_band_boundaries(self):
        self.assertEqual(priority_band(80), "critical")
        self.assertEqual(priority_band(79.99), "high")
        self.assertEqual(priority_band(60), "high")
        self.assertEqual(priority_band(59.99), "medium")
        self.assertEqual(priority_band(35), "medium")
        self.assertEqual(priority_band(34.99), "low")
        self.assertEqual(priority_band(0), "low")

        custom = ScoringConfig(
            priority_thresholds={"critical": 90, "high": 70, "medium": 40}
        )
        self.assertEqual(priority_band(80, custom), "high")
        with self.assertRaises(ValueError):
            ScoringConfig(
                priority_thresholds={"critical": 30, "high": 60, "medium": 35}
            )

    def test_assessment_is_deterministic_for_same_inputs_and_time(self):
        request = sample_request()
        self.assertEqual(
            assess_request(request, now=NOW),
            assess_request(request, now=NOW),
        )

    def test_cost_per_affected_person_is_descriptive(self):
        assessment = assess_request(sample_request(), now=NOW)
        self.assertEqual(assessment["cost_per_affected_person"], 100)
        missing_people = assess_request(
            sample_request(people_affected=None), now=NOW
        )
        self.assertIsNone(missing_people["cost_per_affected_person"])

    def test_sparse_request_fields_are_reported_without_invented_scores(self):
        assessment = assess_request({}, now=NOW)
        self.assertIsNone(assessment["overall_score"])
        self.assertIsNone(assessment["priority_band"])
        self.assertEqual(assessment["data_completeness_percentage"], 0)
        self.assertEqual(len(assessment["missing_information"]), 5)

    def test_duplicate_warnings_are_campaign_scoped_and_explain_matching(self):
        request = sample_request()
        candidates = [
            sample_request(
                id="80000000-0000-4000-8000-000000000002",
                title="Emergency drinking water",
                description="Provide safe water to affected households.",
                location="Chennai",
            ),
            sample_request(
                id="80000000-0000-4000-8000-000000000003",
                campaign_id="90000000-0000-4000-8000-000000000000",
            ),
            sample_request(
                id="80000000-0000-4000-8000-000000000004",
                title="Unrelated transport request",
                description="Arrange buses in a remote district.",
                location="Madurai",
            ),
            sample_request(
                id="80000000-0000-4000-8000-000000000005",
                title="Emergency drinking water",
                description="Different need and circumstances.",
                location="Coimbatore",
            ),
        ]

        warnings = find_duplicate_warnings(request, candidates)
        self.assertEqual(len(warnings), 1)
        self.assertEqual(
            warnings[0]["candidate_request_id"],
            "80000000-0000-4000-8000-000000000002",
        )
        self.assertIn("title", warnings[0]["matching_fields"])
        self.assertIn("verify manually", warnings[0]["explanation"])


if __name__ == "__main__":
    unittest.main()