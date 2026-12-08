
"""
Anchora allocation service.

Responsibilities:
- Reconcile eligible campaign payments.
- Validate recorded currency conversions.
- Calculate USD funding gaps.
- Generate proportional and priority-first allocation previews.
- Keep preview calculations separate from approval/persistence.

This module does not approve or persist allocation plans.
"""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_DOWN, ROUND_HALF_UP
from typing import Any, Iterable
from uuid import UUID


CENT = Decimal("0.01")
ZERO = Decimal("0.00")
USD = "USD"
INR = "INR"


class AllocationServiceError(Exception):
    """Raised when allocation inputs or funding records are invalid."""


def money(value: Any) -> Decimal:
    """Convert a value to a finite Decimal rounded to two places."""
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise AllocationServiceError("Invalid monetary value.") from None

    if not result.is_finite():
        raise AllocationServiceError("Monetary value must be finite.")

    return result.quantize(CENT, rounding=ROUND_HALF_UP)


def positive_rate(value: Any) -> Decimal:
    """Validate an FX conversion rate."""
    try:
        rate = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise AllocationServiceError("Invalid currency conversion rate.") from None

    if not rate.is_finite() or rate <= 0:
        raise AllocationServiceError(
            "Currency conversion rate must be greater than zero."
        )

    return rate


def convert_to_usd(
    amount: Any,
    rate_to_usd: Any,
) -> Decimal:
    """
    Convert a source-currency amount into USD.

    rate_to_usd means:
        1 unit of source currency = rate_to_usd USD
    """
    source_amount = money(amount)
    rate = positive_rate(rate_to_usd)

    if source_amount < ZERO:
        raise AllocationServiceError("Amount cannot be negative.")

    return money(source_amount * rate)


def remaining_funding_gap(
    requested_amount_usd: Any,
    verified_existing_funding_usd: Any = ZERO,
) -> Decimal:
    """Return the outstanding USD requirement, never below zero."""
    requested = money(requested_amount_usd)
    funded = money(verified_existing_funding_usd)

    if requested < ZERO or funded < ZERO:
        raise AllocationServiceError("Funding values cannot be negative.")

    return max(ZERO, money(requested - funded))


def calculation_timestamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def _response_rows(result: Any) -> list[dict[str, Any]]:
    rows = getattr(result, "data", None)
    if rows is None:
        return []
    if not isinstance(rows, list):
        raise AllocationServiceError("Unexpected Supabase response.")
    return rows


def fetch_all_rows(
    supabase: Any,
    table_name: str,
    columns: str = "*",
    page_size: int = 500,
) -> list[dict[str, Any]]:
    """
    Fetch rows in pages to avoid silently relying on the API's default
    response limit.
    """
    all_rows: list[dict[str, Any]] = []
    offset = 0

    while True:
        result = (
            supabase.table(table_name)
            .select(columns)
            .range(offset, offset + page_size - 1)
            .execute()
        )

        page = _response_rows(result)
        all_rows.extend(page)

        if len(page) < page_size:
            break

        offset += page_size

    return all_rows


def _valid_timestamp(value: Any) -> bool:
    if not value or not isinstance(value, str):
        return False

    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.tzinfo is not None
    except (TypeError, ValueError):
        return False


def _eligible_payment_amount_usd(
    payment: dict[str, Any],
) -> tuple[Decimal | None, str | None]:
    """
    Return an eligible payment's USD value and explanation.

    Rules:
    - Only completed, captured PayPal Sandbox payments are considered.
    - USD payments can use their original amount as USD.
    - Non-USD payments require a recorded converted USD amount,
      conversion rate, source and timestamp.
    """
    if payment.get("status") != "completed":
        return None, "Payment is not completed."

    if payment.get("is_sandbox") is not True:
        return None, "Payment is not a verified Sandbox payment."

    if not payment.get("captured_at"):
        return None, "Payment has no capture timestamp."

    currency = str(payment.get("currency") or "").upper()

    try:
        original_amount = money(payment.get("amount"))
    except AllocationServiceError:
        return None, "Payment has an invalid original amount."

    if original_amount <= ZERO:
        return None, "Payment amount is not positive."

    if currency == USD:
        # USD is already the canonical allocation currency.
        return original_amount, None

    converted_amount = payment.get("converted_amount_usd")
    rate = payment.get("conversion_rate_to_usd")
    source = payment.get("conversion_rate_source")
    converted_at = payment.get("converted_at")

    if (
        converted_amount is None
        or rate is None
        or not source
        or not _valid_timestamp(converted_at)
    ):
        return None, "Non-USD payment has no complete recorded conversion."

    try:
        rate_decimal = positive_rate(rate)
        expected_usd = convert_to_usd(original_amount, rate_decimal)
        recorded_usd = money(converted_amount)
    except AllocationServiceError:
        return None, "Payment conversion data is invalid."

    if recorded_usd <= ZERO:
        return None, "Converted payment amount is not positive."

    # Prevent inconsistent converted amounts from entering the preview.
    if abs(recorded_usd - expected_usd) > CENT:
        return None, "Recorded USD amount does not match its FX rate."

    return recorded_usd, None


def reconcile_campaign_funding(
    supabase: Any,
    campaign_id: UUID | str,
) -> dict[str, Any]:
    """
    Reconcile campaign donations.

    Unlinked donations are excluded because they cannot be safely
    attributed to a particular campaign.
    """
    result = (
        supabase.table("payments")
        .select(
            "id,campaign_id,amount,currency,status,is_sandbox,"
            "captured_at,converted_amount_usd,conversion_rate_to_usd,"
            "conversion_rate_source,converted_at"
        )
        .eq("campaign_id", str(campaign_id))
        .execute()
    )

    payments = _response_rows(result)

    eligible_total = ZERO
    included_payment_ids: list[str] = []
    excluded_payments: list[dict[str, str]] = []

    for payment in payments:
        payment_id = str(payment.get("id", "unknown"))
        amount_usd, reason = _eligible_payment_amount_usd(payment)

        if amount_usd is None:
            excluded_payments.append(
                {"payment_id": payment_id, "reason": reason or "Not eligible."}
            )
            continue

        eligible_total = money(eligible_total + amount_usd)
        included_payment_ids.append(payment_id)

    return {
        "campaign_id": str(campaign_id),
        "currency": USD,
        "eligible_funding_usd": money(eligible_total),
        "included_payment_count": len(included_payment_ids),
        "included_payment_ids": included_payment_ids,
        "excluded_payment_count": len(excluded_payments),
        "excluded_payments": excluded_payments,
        "sandbox_payments_included": True,
        "calculation_timestamp": calculation_timestamp(),
    }


def _largest_remainder_distribution(
    gaps: dict[str, Decimal],
    budget: Decimal,
    weights: dict[str, Decimal],
) -> dict[str, Decimal]:
    """
    Distribute a budget proportionally, capped at each request's gap.

    Uses floor-to-cent followed by deterministic largest-remainder
    allocation to avoid rounding above the available budget.
    """
    budget = max(ZERO, money(budget))
    normalized_gaps = {
        request_id: max(ZERO, money(gap))
        for request_id, gap in gaps.items()
    }

    allocations = {request_id: ZERO for request_id in normalized_gaps}
    total_gap = money(sum(normalized_gaps.values(), ZERO))
    distributable = min(budget, total_gap)

    if distributable <= ZERO or total_gap <= ZERO:
        return allocations

    active = {
        request_id: gap
        for request_id, gap in normalized_gaps.items()
        if gap > ZERO and weights.get(request_id, ZERO) > ZERO
    }

    remaining_budget = distributable

    # Iteratively cap requests whose calculated share exceeds their gap.
    while active and remaining_budget > ZERO:
        total_weight = sum(
            (weights[request_id] for request_id in active),
            ZERO,
        )

        if total_weight <= ZERO:
            break

        capped = []
        for request_id, gap in active.items():
            ideal_share = remaining_budget * weights[request_id] / total_weight
            remaining_gap = money(gap - allocations[request_id])

            if ideal_share >= remaining_gap:
                capped.append(request_id)

        if not capped:
            break

        for request_id in capped:
            remaining_gap = money(
                normalized_gaps[request_id] - allocations[request_id]
            )
            allocations[request_id] = money(
                allocations[request_id] + remaining_gap
            )
            remaining_budget = money(remaining_budget - remaining_gap)
            active.pop(request_id, None)

    if not active or remaining_budget <= ZERO:
        return allocations

    total_weight = sum(
        (weights[request_id] for request_id in active),
        ZERO,
    )

    if total_weight <= ZERO:
        return allocations

    fractional_remainders: list[tuple[Decimal, str]] = []

    for request_id, gap in active.items():
        ideal_share = remaining_budget * weights[request_id] / total_weight
        remaining_gap = money(gap - allocations[request_id])
        raw_share = min(ideal_share, remaining_gap)

        floored = raw_share.quantize(CENT, rounding=ROUND_DOWN)
        allocations[request_id] = money(allocations[request_id] + floored)

        fractional_remainders.append(
            (raw_share - floored, request_id)
        )

    used = money(sum(allocations.values(), ZERO))
    cents_left = int((distributable - used) / CENT)

    # Largest fractional remainder first; request ID is deterministic tie-break.
    fractional_remainders.sort(key=lambda item: (-item[0], item[1]))

    while cents_left > 0:
        changed = False

        for _, request_id in fractional_remainders:
            if cents_left <= 0:
                break

            if allocations[request_id] + CENT <= normalized_gaps[request_id]:
                allocations[request_id] = money(
                    allocations[request_id] + CENT
                )
                cents_left -= 1
                changed = True

        if not changed:
            break

    return allocations


def proportional_plan(
    gaps: dict[str, Decimal],
    budget_usd: Any,
) -> dict[str, Decimal]:
    """Allocate proportionally to each request's outstanding gap."""
    normalized = {
        request_id: max(ZERO, money(gap))
        for request_id, gap in gaps.items()
    }

    return _largest_remainder_distribution(
        normalized,
        money(budget_usd),
        normalized,
    )


def priority_first_plan(
    gaps: dict[str, Decimal],
    priority_scores: dict[str, Any],
    budget_usd: Any,
) -> dict[str, Decimal]:
    """
    Allocate to the highest-scoring requests first.

    This is a true priority-first strategy, not score-weighted
    proportional allocation. Ties are broken by request ID.
    """
    remaining_budget = max(ZERO, money(budget_usd))
    allocations = {request_id: ZERO for request_id in gaps}

    ordered_ids = sorted(
        gaps.keys(),
        key=lambda request_id: (
            -Decimal(str(priority_scores.get(request_id) or 0)),
            request_id,
        ),
    )

    for request_id in ordered_ids:
        if remaining_budget <= ZERO:
            break

        gap = max(ZERO, money(gaps[request_id]))
        allocated = min(gap, remaining_budget)

        allocations[request_id] = money(allocated)
        remaining_budget = money(remaining_budget - allocated)

    return allocations


def build_funding_gaps(
    requests: Iterable[dict[str, Any]],
) -> dict[str, Any]:
    """
    Build gaps only for approved requests with confirmed INR source
    amounts and a complete recorded USD conversion.

    Legacy/unverified requests are excluded.
    """
    eligible: list[dict[str, Any]] = []
    excluded: list[dict[str, str]] = []
    gaps: dict[str, Decimal] = {}
    scores: dict[str, Decimal] = {}

    for request in requests:
        request_id = str(request.get("id", "unknown"))

        if request.get("status") != "approved":
            excluded.append(
                {"request_id": request_id, "reason": "Request is not approved."}
            )
            continue

        if request.get("currency_status") != "confirmed":
            excluded.append(
                {"request_id": request_id, "reason": "Request currency is unverified."}
            )
            continue

        if str(request.get("currency_code") or "").upper() != INR:
            excluded.append(
                {"request_id": request_id, "reason": "Request input currency is not INR."}
            )
            continue

        if (
            request.get("estimated_cost_usd") is None
            or request.get("conversion_rate_to_usd") is None
            or not request.get("conversion_rate_source")
            or not _valid_timestamp(request.get("converted_at"))
        ):
            excluded.append(
                {"request_id": request_id, "reason": "Request has no complete USD conversion."}
            )
            continue

        try:
            original_inr = money(request.get("estimated_cost"))
            rate = positive_rate(request.get("conversion_rate_to_usd"))
            expected_usd = convert_to_usd(original_inr, rate)
            requested_usd = money(request.get("estimated_cost_usd"))
        except AllocationServiceError:
            excluded.append(
                {"request_id": request_id, "reason": "Request conversion data is invalid."}
            )
            continue

        if original_inr <= ZERO or requested_usd <= ZERO:
            excluded.append(
                {"request_id": request_id, "reason": "Request amount must be positive."}
            )
            continue

        if abs(requested_usd - expected_usd) > CENT:
            excluded.append(
                {"request_id": request_id, "reason": "USD amount does not match recorded FX rate."}
            )
            continue

        request_copy = dict(request)
        eligible.append(request_copy)

        # Verified funding is zero until donations are explicitly linked
        # to individual requests through a traceable funding-allocation model.
        gaps[request_id] = remaining_funding_gap(requested_usd, ZERO)

        try:
            score = Decimal(str(request.get("priority_score") or 0))
            if not score.is_finite():
                score = ZERO
        except (InvalidOperation, TypeError, ValueError):
            score = ZERO

        scores[request_id] = score

    return {
        "eligible_requests": eligible,
        "excluded_requests": excluded,
        "funding_gaps_usd": gaps,
        "priority_scores": scores,
        "total_outstanding_gap_usd": money(sum(gaps.values(), ZERO)),
    }


def build_allocation_preview(
    requests: Iterable[dict[str, Any]],
    budget_usd: Any,
    campaign_funding: dict[str, Any],
) -> dict[str, Any]:
    """
    Build both allocation strategies using the supplied USD budget.

    The caller should pass a budget no greater than the reconciled
    eligible campaign funding.
    """
    budget = money(budget_usd)

    if budget < ZERO:
        raise AllocationServiceError("Allocation budget cannot be negative.")

    available_funding = money(
        campaign_funding.get("eligible_funding_usd", ZERO)
    )

    if budget > available_funding:
        raise AllocationServiceError(
            "Allocation budget exceeds eligible campaign funding."
        )

    gap_data = build_funding_gaps(requests)
    gaps = gap_data["funding_gaps_usd"]
    scores = gap_data["priority_scores"]

    proportional = proportional_plan(gaps, budget)
    priority = priority_first_plan(gaps, scores, budget)

    def summarize(
        allocations: dict[str, Decimal],
    ) -> dict[str, Any]:
        allocated_total = money(sum(allocations.values(), ZERO))
        unmet = {
            request_id: money(gaps[request_id] - allocations[request_id])
            for request_id in gaps
        }

        return {
            "allocations": [
                {
                    "relief_request_id": request_id,
                    "funding_gap_usd": gaps[request_id],
                    "proposed_allocation_usd": allocations[request_id],
                    "unmet_need_usd": unmet[request_id],
                    "priority_score": scores.get(request_id, ZERO),
                }
                for request_id in sorted(gaps)
                if allocations[request_id] > ZERO
            ],
            "allocated_total_usd": allocated_total,
            "unallocated_budget_usd": money(budget - allocated_total),
            "remaining_need_usd": money(sum(unmet.values(), ZERO)),
        }

    return {
        "currency": USD,
        "budget_usd": budget,
        "eligible_campaign_funding_usd": available_funding,
        "total_outstanding_gap_usd": gap_data["total_outstanding_gap_usd"],
        "eligible_request_count": len(gap_data["eligible_requests"]),
        "excluded_request_count": len(gap_data["excluded_requests"]),
        "excluded_requests": gap_data["excluded_requests"],
        "proportional_plan": summarize(proportional),
        "priority_first_plan": summarize(priority),
        "calculation_timestamp": calculation_timestamp(),
        "approval_mode": "preview_only",
    }
