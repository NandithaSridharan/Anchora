"""Deterministic, preview-only relief allocation calculations."""

from __future__ import annotations

import math
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_DOWN, ROUND_HALF_UP
from typing import Any, Literal, Mapping, Sequence
from uuid import UUID

from pydantic import BaseModel, Field

CENT = Decimal("0.01")


class AllocationSimulationInput(BaseModel):
    campaign_id: UUID
    budget: Decimal = Field(ge=0, max_digits=14, decimal_places=2)


class ExcludedRequest(BaseModel):
    request_id: str
    title: str
    reason: str
    possible_duplicate_ids: list[str] = Field(default_factory=list)


class AllocationLine(BaseModel):
    request_id: str
    title: str
    description: str
    location: str | None
    urgency: str | None
    priority_score: float | None
    priority_band: str | None
    requested_amount: Decimal
    verified_existing_funding: Decimal
    remaining_funding_gap: Decimal
    proposed_allocation: Decimal
    unmet_need: Decimal
    explanation: str


class AllocationPlan(BaseModel):
    strategy: Literal["proportional", "priority_weighted"]
    total_allocated: Decimal
    remaining_budget: Decimal
    remaining_funding_gap: Decimal
    allocations: list[AllocationLine]


class AllocationSimulationResponse(BaseModel):
    campaign_id: str
    campaign_title: str | None
    currency: Literal["INR"] = "INR"
    budget: Decimal
    eligible_request_count: int
    total_outstanding_funding_gap: Decimal
    excluded_counts: dict[str, int]
    excluded_requests: list[ExcludedRequest]
    proportional_plan: AllocationPlan
    priority_plan: AllocationPlan
    calculation_timestamp: datetime
    approval_mode: Literal["preview_only"] = "preview_only"


def _money(value: Any) -> Decimal:
    try:
        amount = Decimal(str(value))
        if not amount.is_finite():
            raise ValueError("Amounts must be finite.")
        return amount.quantize(CENT, rounding=ROUND_HALF_UP)
    except (InvalidOperation, TypeError, ValueError) as error:
        raise ValueError("Amounts must be valid finite decimal values.") from error


def remaining_funding_gap(
    requested_amount: Any, verified_existing_funding: Any = Decimal("0")
) -> Decimal:
    requested = _money(requested_amount)
    funded = _money(verified_existing_funding)
    if requested < 0 or funded < 0:
        raise ValueError("Requested and verified funded amounts cannot be negative.")
    return max(Decimal("0.00"), requested - funded)


def _cents(value: Decimal) -> int:
    return int((value / CENT).to_integral_value(rounding=ROUND_DOWN))


def _decimal(cents: int) -> Decimal:
    return (Decimal(cents) * CENT).quantize(CENT)


def _distribute(
    gaps: Mapping[str, Decimal],
    budget: Decimal,
    weights: Mapping[str, Decimal],
) -> dict[str, Decimal]:
    allocations = {request_id: 0 for request_id in gaps}
    remaining = min(_cents(budget), sum(_cents(gap) for gap in gaps.values()))
    active = {
        request_id: _cents(gap)
        for request_id, gap in gaps.items()
        if _cents(gap) > 0
    }

    while remaining > 0 and active:
        active_weights = {
            request_id: max(Decimal("0"), weights.get(request_id, Decimal("0")))
            for request_id in active
        }
        weight_total = sum(active_weights.values(), Decimal("0"))
        if weight_total == 0:
            active_weights = {
                request_id: Decimal(gap_cents)
                for request_id, gap_cents in active.items()
            }
            weight_total = sum(active_weights.values(), Decimal("0"))

        shares = {
            request_id: Decimal(remaining) * weight / weight_total
            for request_id, weight in active_weights.items()
        }
        capped = [
            request_id
            for request_id in active
            if shares[request_id] >= active[request_id]
        ]
        if capped:
            for request_id in sorted(capped):
                amount = active.pop(request_id)
                allocations[request_id] += amount
                remaining -= amount
            continue

        floors = {
            request_id: int(share.to_integral_value(rounding=ROUND_DOWN))
            for request_id, share in shares.items()
        }
        for request_id, amount in floors.items():
            allocations[request_id] += amount
        remaining -= sum(floors.values())

        remainders = sorted(
            active,
            key=lambda request_id: (
                -(shares[request_id] - floors[request_id]),
                request_id,
            ),
        )
        for request_id in remainders:
            if remaining == 0:
                break
            if allocations[request_id] < _cents(gaps[request_id]):
                allocations[request_id] += 1
                remaining -= 1
        break

    return {request_id: _decimal(amount) for request_id, amount in allocations.items()}


def proportional_allocations(
    gaps: Mapping[str, Decimal], budget: Decimal
) -> dict[str, Decimal]:
    normalized_gaps = {key: _money(value) for key, value in gaps.items()}
    normalized_budget = _money(budget)
    if normalized_budget < 0 or any(gap < 0 for gap in normalized_gaps.values()):
        raise ValueError("Budget and funding gaps cannot be negative.")
    return _distribute(
        normalized_gaps,
        normalized_budget,
        normalized_gaps,
    )


def priority_weighted_allocations(
    gaps: Mapping[str, Decimal],
    scores: Mapping[str, float | int | None],
    budget: Decimal,
) -> dict[str, Decimal]:
    normalized_gaps = {key: _money(value) for key, value in gaps.items()}
    normalized_budget = _money(budget)
    if normalized_budget < 0 or any(gap < 0 for gap in normalized_gaps.values()):
        raise ValueError("Budget and funding gaps cannot be negative.")

    weights: dict[str, Decimal] = {}
    for request_id in normalized_gaps:
        score = scores.get(request_id)
        if (
            isinstance(score, bool)
            or not isinstance(score, (int, float))
            or not math.isfinite(float(score))
            or not 0 <= score <= 100
        ):
            weights[request_id] = Decimal("0")
        else:
            weights[request_id] = Decimal(str(score))
    return _distribute(normalized_gaps, normalized_budget, weights)


def build_allocation_plan(
    requests: Sequence[Mapping[str, Any]],
    allocations: Mapping[str, Decimal],
    budget: Decimal,
    strategy: Literal["proportional", "priority_weighted"],
) -> AllocationPlan:
    lines: list[AllocationLine] = []
    total_gap = Decimal("0.00")
    total_allocated = Decimal("0.00")

    for row in requests:
        request = row["request"]
        assessment = row["assessment"]
        request_id = str(request["id"])
        requested = _money(request["estimated_cost"])
        funded = _money(row.get("verified_existing_funding", 0))
        gap = remaining_funding_gap(requested, funded)
        proposed = min(_money(allocations[request_id]), gap)
        unmet = gap - proposed
        score = assessment.get("overall_score")
        band = assessment.get("priority_band")

        if strategy == "proportional":
            explanation = (
                "Allocated in proportion to this request's share of the total "
                "eligible funding gap."
            )
        elif (
            isinstance(score, bool)
            or not isinstance(score, (int, float))
            or not math.isfinite(float(score))
            or score <= 0
        ):
            explanation = (
                "No positive valid priority score is available for this request. "
                "It receives funds after positive-scored requests are capped; "
                "if no active request has a positive score, the remaining "
                "budget is shared proportionally to remaining gaps."
            )
        else:
            explanation = (
                f"The existing {band or 'unbanded'} priority score of "
                f"{score:.2f} sets this request's relative weight; allocation "
                "is capped at its remaining funding gap."
            )

        lines.append(
            AllocationLine(
                request_id=request_id,
                title=str(request.get("title") or "Untitled request"),
                description=str(request.get("description") or ""),
                location=request.get("location"),
                urgency=request.get("urgency"),
                priority_score=score,
                priority_band=band,
                requested_amount=requested,
                verified_existing_funding=funded,
                remaining_funding_gap=gap,
                proposed_allocation=proposed,
                unmet_need=unmet,
                explanation=explanation,
            )
        )
        total_gap += gap
        total_allocated += proposed

    normalized_budget = _money(budget)
    return AllocationPlan(
        strategy=strategy,
        total_allocated=total_allocated,
        remaining_budget=max(Decimal("0.00"), normalized_budget - total_allocated),
        remaining_funding_gap=total_gap - total_allocated,
        allocations=lines,
    )


def calculation_timestamp() -> datetime:
    return datetime.now(timezone.utc)