"""Deterministic, explainable prototype scoring for relief requests."""

from __future__ import annotations

import math
import os
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from typing import Any, Mapping


ALGORITHM_VERSION = "anchora-deterministic-v1"
URGENCY_SCORES = {"critical": 100.0, "high": 75.0, "medium": 50.0, "low": 25.0}
FACTOR_NAMES = ("urgency", "impact", "vulnerability", "waiting_time", "evidence")


@dataclass(frozen=True)
class ScoringConfig:
    weights: Mapping[str, float] = field(
        default_factory=lambda: {
            "urgency": 0.35,
            "impact": 0.25,
            "vulnerability": 0.15,
            "waiting_time": 0.15,
            "evidence": 0.10,
        }
    )
    priority_thresholds: Mapping[str, float] = field(
        default_factory=lambda: {
            "critical": 80.0,
            "high": 60.0,
            "medium": 35.0,
        }
    )
    impact_reference_people: int = 10_000
    waiting_reference_days: int = 30
    duplicate_threshold: float = 0.84
    duplicate_candidate_limit: int = 200
    duplicate_result_limit: int = 5
    algorithm_version: str = ALGORITHM_VERSION

    def __post_init__(self) -> None:
        if any(weight < 0 for weight in self.weights.values()):
            raise ValueError("Scoring weights cannot be negative.")
        if sum(self.weights.values()) <= 0:
            raise ValueError("At least one scoring weight must be positive.")
        thresholds = self.priority_thresholds
        if not (
            0 <= thresholds["medium"] <= thresholds["high"]
            <= thresholds["critical"] <= 100
        ):
            raise ValueError("Priority thresholds must be ordered between zero and 100.")
        if self.impact_reference_people < 1 or self.waiting_reference_days < 1:
            raise ValueError("Scoring reference values must be positive.")
        if not 0 <= self.duplicate_threshold <= 1:
            raise ValueError("Duplicate threshold must be between zero and one.")
        if self.duplicate_candidate_limit < 1 or self.duplicate_result_limit < 1:
            raise ValueError("Duplicate comparison limits must be positive.")


def scoring_config_from_environment() -> ScoringConfig:
    defaults = ScoringConfig()
    weights = {
        name: float(os.getenv(f"PRIORITY_WEIGHT_{name.upper()}", default))
        for name, default in defaults.weights.items()
    }
    return ScoringConfig(
        weights=weights,
        priority_thresholds={
            "critical": float(os.getenv("PRIORITY_THRESHOLD_CRITICAL", "80")),
            "high": float(os.getenv("PRIORITY_THRESHOLD_HIGH", "60")),
            "medium": float(os.getenv("PRIORITY_THRESHOLD_MEDIUM", "35")),
        },
        impact_reference_people=int(
            os.getenv("PRIORITY_IMPACT_REFERENCE_PEOPLE", "10000")
        ),
        waiting_reference_days=int(
            os.getenv("PRIORITY_WAITING_REFERENCE_DAYS", "30")
        ),
        duplicate_threshold=float(
            os.getenv("PRIORITY_DUPLICATE_THRESHOLD", "0.84")
        ),
        duplicate_candidate_limit=int(
            os.getenv("PRIORITY_DUPLICATE_CANDIDATE_LIMIT", "200")
        ),
        duplicate_result_limit=int(
            os.getenv("PRIORITY_DUPLICATE_RESULT_LIMIT", "5")
        ),
    )


def urgency_score(value: Any) -> float | None:
    if not isinstance(value, str):
        return None
    return URGENCY_SCORES.get(value.strip().lower())


def impact_score(people_affected: Any, reference_people: int = 10_000) -> float | None:
    if isinstance(people_affected, bool) or not isinstance(people_affected, (int, float)):
        return None
    if not math.isfinite(float(people_affected)) or people_affected <= 0:
        return None
    capped_people = min(float(people_affected), float(reference_people))
    return 100 * math.log1p(capped_people) / math.log1p(reference_people)


def waiting_time_score(
    created_at: Any,
    now: datetime | None = None,
    reference_days: int = 30,
) -> tuple[float | None, float | None]:
    created = parse_datetime(created_at)
    if created is None:
        return None, None
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    elapsed_days = max(0.0, (current - created).total_seconds() / 86400)
    return min(100.0, 100 * elapsed_days / reference_days), elapsed_days


def parse_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def priority_band(score: float, config: ScoringConfig | None = None) -> str:
    settings = config or ScoringConfig()
    if score >= settings.priority_thresholds["critical"]:
        return "critical"
    if score >= settings.priority_thresholds["high"]:
        return "high"
    if score >= settings.priority_thresholds["medium"]:
        return "medium"
    return "low"


def assess_request(
    request: Mapping[str, Any],
    *,
    config: ScoringConfig | None = None,
    now: datetime | None = None,
    duplicate_warnings: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    settings = config or ScoringConfig()
    score_urgency = urgency_score(request.get("urgency"))
    score_impact = impact_score(
        request.get("people_affected"), settings.impact_reference_people
    )
    score_wait, elapsed_days = waiting_time_score(
        request.get("created_at"), now, settings.waiting_reference_days
    )

    raw_factors: dict[str, tuple[float | None, str]] = {
        "urgency": (
            score_urgency,
            (
                f"The stored urgency is {request['urgency'].strip().lower()} ({score_urgency:.0f}/100)."
                if score_urgency is not None
                else "Urgency is missing or is not one of the recognized values."
            ),
        ),
        "impact": (
            score_impact,
            (
                f"The request reports {int(request['people_affected']):,} people affected; the logarithmic impact scale reaches 100 at {settings.impact_reference_people:,} people."
                if score_impact is not None
                else "A valid positive affected-person count is not recorded."
            ),
        ),
        "vulnerability": (
            None,
            "No dedicated vulnerability field exists in the current request schema; no personal attributes are inferred.",
        ),
        "waiting_time": (
            score_wait,
            (
                f"The request has waited {elapsed_days:.1f} days since creation; this factor caps at {settings.waiting_reference_days} days."
                if score_wait is not None and elapsed_days is not None
                else "A valid creation timestamp is not recorded."
            ),
        ),
        "evidence": (
            None,
            "The current request schema has no evidence, source, or attachment field; a description is not treated as evidence.",
        ),
    }

    available_weight = sum(
        settings.weights.get(name, 0.0)
        for name, (value, _) in raw_factors.items()
        if value is not None and settings.weights.get(name, 0.0) > 0
    )
    total_weight = sum(settings.weights.values())
    factor_results: dict[str, dict[str, Any]] = {}
    missing_information: list[str] = []
    weighted_sum = 0.0

    for name in FACTOR_NAMES:
        value, explanation = raw_factors[name]
        configured_weight = float(settings.weights.get(name, 0.0))
        available = value is not None
        contributes = available and configured_weight > 0
        normalized_weight = configured_weight / available_weight if contributes and available_weight else None
        contribution = value * normalized_weight if value is not None and normalized_weight is not None else None
        if contribution is not None:
            weighted_sum += contribution
        elif not available:
            missing_information.append(explanation)
        factor_results[name] = {
            "score": round(value, 2) if value is not None else None,
            "configured_weight": configured_weight,
            "normalized_weight": round(normalized_weight, 6) if normalized_weight is not None else None,
            "weighted_contribution": round(contribution, 2) if contribution is not None else None,
            "available": available,
            "explanation": explanation,
        }

    completeness = 100 * available_weight / total_weight if total_weight else 0.0
    score = round(min(100.0, max(0.0, weighted_sum)), 2) if available_weight else None
    band = priority_band(score, settings) if score is not None else None
    band_label = band.capitalize() if band else "Unscored"
    included_factors = []
    if score_urgency is not None:
        included_factors.append(f"urgency is marked {request['urgency'].strip().lower()}")
    if score_impact is not None:
        included_factors.append(f"{int(request['people_affected']):,} people are reported as affected")
    if score_wait is not None and elapsed_days is not None:
        included_factors.append(f"the request has waited {elapsed_days:.1f} days")
    explanation = (
        f"{band_label} priority: " + "; ".join(included_factors) + "."
        if included_factors and score is not None
        else "Priority could not be calculated from the available request fields."
    )
    if missing_information:
        explanation += " Assessment is provisional because some scoring inputs are unavailable."

    people = request.get("people_affected")
    cost = request.get("estimated_cost")
    cost_per_person = None
    try:
        numeric_cost = float(cost)
        if (
            not isinstance(people, bool)
            and isinstance(people, (int, float))
            and people > 0
            and math.isfinite(numeric_cost)
            and numeric_cost >= 0
        ):
            cost_per_person = round(numeric_cost / people, 2)
    except (TypeError, ValueError, OverflowError):
        pass

    assessed_at = (now or datetime.now(timezone.utc))
    if assessed_at.tzinfo is None:
        assessed_at = assessed_at.replace(tzinfo=timezone.utc)
    else:
        assessed_at = assessed_at.astimezone(timezone.utc)

    return {
        "request_id": request.get("id"),
        "campaign_id": request.get("campaign_id"),
        "overall_score": score,
        "priority_band": band,
        "algorithm_version": settings.algorithm_version,
        "assessed_at": assessed_at.isoformat(),
        "factors": factor_results,
        "configured_weights": dict(settings.weights),
        "overall_explanation": explanation,
        "data_completeness_percentage": round(completeness, 2),
        "missing_information": missing_information,
        "cost_per_affected_person": cost_per_person,
        "duplicate_warnings": duplicate_warnings or [],
    }


def _normalized_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(re.findall(r"[a-z0-9]+", value.lower())[:100])


def find_duplicate_warnings(
    request: Mapping[str, Any],
    candidates: list[Mapping[str, Any]],
    *,
    config: ScoringConfig | None = None,
) -> list[dict[str, Any]]:
    settings = config or ScoringConfig()
    if not request.get("campaign_id"):
        return []

    field_weights = {"title": 0.55, "description": 0.25, "location": 0.20}
    matches: list[dict[str, Any]] = []
    request_campaign = str(request.get("campaign_id"))

    for candidate in candidates[: settings.duplicate_candidate_limit]:
        if candidate.get("id") == request.get("id"):
            continue
        if str(candidate.get("campaign_id")) != request_campaign:
            continue
        similarities: dict[str, float] = {}
        for field_name in field_weights:
            left = _normalized_text(request.get(field_name))
            right = _normalized_text(candidate.get(field_name))
            if left and right:
                similarities[field_name] = SequenceMatcher(
                    None, left[:500], right[:500], autojunk=False
                ).ratio()
        denominator = sum(field_weights[name] for name in similarities)
        if denominator == 0:
            continue
        similarity = sum(
            similarities[name] * field_weights[name] for name in similarities
        ) / denominator
        if similarity < settings.duplicate_threshold:
            continue
        matching_fields = [
            name for name, value in similarities.items() if value >= 0.70
        ]
        if len(matching_fields) < 2:
            continue
        matches.append(
            {
                "candidate_request_id": candidate.get("id"),
                "similarity_score": round(similarity * 100, 2),
                "matching_fields": matching_fields,
                "explanation": (
                    "Similar normalized text in "
                    + ", ".join(matching_fields)
                    + "; verify manually. This warning does not change the score or request status."
                ),
            }
        )

    matches.sort(
        key=lambda item: (-item["similarity_score"], str(item["candidate_request_id"]))
    )
    return matches[: settings.duplicate_result_limit]