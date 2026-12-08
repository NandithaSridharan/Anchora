
import os
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from datetime import datetime, timezone
from typing import Any, Literal
from uuid import UUID, uuid4
from supabase import create_client
import httpx
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, field_validator, model_validator
from allocation import (
    AllocationSimulationInput,
    AllocationSimulationResponse,
    build_allocation_plan,
    calculation_timestamp,
    priority_weighted_allocations,
    proportional_allocations,
    remaining_funding_gap,
)
from allocation_service import (
    AllocationServiceError,
    build_allocation_preview,
    calculation_timestamp as allocation_timestamp,
    money as allocation_money,
    reconcile_campaign_funding,
)
from prioritization import (
    ScoringConfig,
    assess_request,
    find_duplicate_warnings,
    parse_datetime,
    priority_band,
    scoring_config_from_environment,
)

load_dotenv(Path(__file__).with_name(".env"))

PAYPAL_CLIENT_ID = os.getenv("PAYPAL_CLIENT_ID", "")
PAYPAL_CLIENT_SECRET = os.getenv("PAYPAL_CLIENT_SECRET", "")
PAYPAL_BASE_URL = os.getenv(
    "PAYPAL_BASE_URL",
    "https://api-m.sandbox.paypal.com",
).rstrip("/")
FRONTEND_URL = os.getenv(
    "FRONTEND_URL",
    "http://localhost:3000",
)
SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv(
    "SUPABASE_SERVICE_ROLE_KEY", ""
)
COORDINATOR_USER_IDS = os.getenv("COORDINATOR_USER_IDS", "")

supabase = (
    create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    if SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
    else None
)

DEMO_AMOUNT = Decimal("10.00")
DEMO_CURRENCY = "USD"
FULFILMENT_EVIDENCE_BUCKET = "fulfilment-evidence"
MAX_EVIDENCE_SIZE = 10 * 1024 * 1024
ALLOWED_EVIDENCE_TYPES = {
    "application/pdf": (".pdf", b"%PDF-"),
    "image/jpeg": (".jpg", b"\xff\xd8\xff"),
    "image/png": (".png", b"\x89PNG\r\n\x1a\n"),
}
MAX_REQUEST_ESTIMATED_COST_INR = Decimal(
    os.getenv("MAX_REQUEST_ESTIMATED_COST_INR", "10000000")
)
REQUEST_URGENCIES = ("low", "medium", "high", "critical")
REQUEST_STATUSES = ("pending", "approved", "rejected", "fulfilled")
PRIORITY_CONFIG = scoring_config_from_environment()
PRIORITIZATION_MAX_REQUESTS = min(
    max(int(os.getenv("PRIORITIZATION_MAX_REQUESTS", "1000")), 1), 5000
)


app = FastAPI(title="Anchora API", version="0.1.0")
bearer_scheme = HTTPBearer(auto_error=False)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_URL],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


def ensure_supabase():
    if supabase is None:
        raise HTTPException(
            status_code=500,
            detail="Supabase credentials are missing from backend .env.",
        )


def configured_coordinator_ids() -> set[str]:
    raw_ids = COORDINATOR_USER_IDS.split(",")
    if not any(value.strip() for value in raw_ids):
        raise HTTPException(
            status_code=503,
            detail="Coordinator access is not configured on the backend.",
        )
    try:
        return {str(UUID(value.strip())) for value in raw_ids if value.strip()}
    except ValueError:
        raise HTTPException(
            status_code=503,
            detail="Coordinator access configuration is invalid.",
        ) from None


def verify_supabase_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> dict:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=401,
            detail="A valid Supabase access token is required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        raise HTTPException(
            status_code=503,
            detail="Supabase authentication is not configured on the backend.",
        )

    try:
        response = httpx.get(
            f"{SUPABASE_URL.rstrip('/')}/auth/v1/user",
            headers={
                "apikey": SUPABASE_SERVICE_ROLE_KEY,
                "Authorization": f"Bearer {credentials.credentials}",
            },
            timeout=10,
        )
    except httpx.RequestError:
        raise HTTPException(
            status_code=503,
            detail="Coordinator authentication is temporarily unavailable.",
        ) from None

    if response.status_code in (401, 403):
        raise HTTPException(
            status_code=401,
            detail="The Supabase access token is invalid or expired.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if response.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail="Could not verify the Supabase access token.",
        )

    try:
        user = response.json()
        user_id = str(UUID(str(user["id"])))
    except (KeyError, TypeError, ValueError):
        raise HTTPException(
            status_code=502,
            detail="Supabase returned an invalid authenticated user.",
        ) from None

    return {
        "user_id": user_id,
        "email": user.get("email") if isinstance(user.get("email"), str) else None,
    }


def require_coordinator(
    user: dict = Depends(verify_supabase_user),
) -> dict:
    coordinator_ids = configured_coordinator_ids()
    user_id = user["user_id"]
    if user_id not in coordinator_ids:
        raise HTTPException(
            status_code=403,
            detail="This authenticated user is not an authorized coordinator.",
        )

    return {**user, "role": "coordinator"}


class CaptureRequest(BaseModel):
    orderID: str


class CreateOrderRequest(BaseModel):
    campaignID: str
    amount: Decimal = Field(
        gt=0,
        le=Decimal("10000.00"),
        max_digits=7,
        decimal_places=2,
    )
    donor_email: str | None = Field(default=None, max_length=320)

    @field_validator("donor_email")
    @classmethod
    def normalize_donor_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("Enter a valid donor email address.")
        return normalized


class CreateReliefRequest(BaseModel):
    campaign_id: UUID
    title: str = Field(min_length=1, max_length=160)
    description: str = Field(min_length=1, max_length=5000)
    currency_code: Literal["INR"] = "INR"
    location: str = Field(min_length=1, max_length=200)
    people_affected: int = Field(strict=True, gt=0)
    urgency: Literal["low", "medium", "high", "critical"]
    estimated_cost: Decimal = Field(
        gt=0,
        le=MAX_REQUEST_ESTIMATED_COST_INR,
        max_digits=12,
        decimal_places=2,
    )

    @field_validator("title", "description", "location")
    @classmethod
    def reject_blank_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field cannot be blank.")
        return value


class RequestReviewDecisionInput(BaseModel):
    decision: Literal["approved", "rejected"]
    reason: str | None = Field(default=None, max_length=2000)

    @field_validator("reason")
    @classmethod
    def normalize_reason(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None

    @model_validator(mode="after")
    def require_rejection_reason(self) -> "RequestReviewDecisionInput":
        if self.decision == "rejected" and not self.reason:
            raise ValueError("A nonempty reason is required to reject a request.")
        return self


class RequestReviewDecisionResponse(BaseModel):
    decision_id: UUID
    request_id: UUID
    previous_status: Literal["pending"]
    status: Literal["approved", "rejected"]
    decision: Literal["approved", "rejected"]
    reason: str | None
    coordinator_id: UUID
    decided_at: datetime


class CreateFulfilmentInput(BaseModel):
    request_id: UUID
    planned_assistance: str = Field(min_length=1, max_length=2000)
    description: str = Field(min_length=1, max_length=5000)
    planned_quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    unit: str = Field(min_length=1, max_length=80)
    estimated_cost_inr: Decimal | None = Field(
        default=None, ge=0, max_digits=14, decimal_places=2
    )

    @field_validator("planned_assistance", "description", "unit")
    @classmethod
    def reject_blank_fulfilment_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("This field cannot be blank.")
        return normalized


class CreateFulfilmentDeliveryInput(BaseModel):
    assistance_delivered: str = Field(min_length=1, max_length=2000)
    quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    unit: str = Field(min_length=1, max_length=80)
    delivered_at: datetime
    actual_cost_inr: Decimal | None = Field(
        default=None, ge=0, max_digits=14, decimal_places=2
    )
    notes: str | None = Field(default=None, max_length=4000)
    evidence_reference: str | None = Field(default=None, max_length=2000)
    supersedes_delivery_id: UUID | None = None

    @field_validator("assistance_delivered", "unit")
    @classmethod
    def reject_blank_delivery_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("This field cannot be blank.")
        return normalized

    @field_validator("delivered_at")
    @classmethod
    def require_delivery_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Delivery date and time must include a timezone.")
        return value

    @field_validator("notes", "evidence_reference")
    @classmethod
    def normalize_optional_delivery_text(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None

class RecordRequestConversionInput(BaseModel):
    rate_to_usd: Decimal = Field(gt=0, max_digits=18, decimal_places=10)
    source: str = Field(min_length=3, max_length=200)

    @field_validator("source")
    @classmethod
    def clean_source(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Conversion source is required.")
        return value


class RecordPaymentConversionInput(BaseModel):
    rate_to_usd: Decimal = Field(gt=0, max_digits=18, decimal_places=10)
    source: str = Field(min_length=3, max_length=200)

    @field_validator("source")
    @classmethod
    def clean_source(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Conversion source is required.")
        return value


class AllocationPreviewInput(BaseModel):
    campaign_id: UUID
    budget_usd: Decimal = Field(
        gt=0,
        max_digits=14,
        decimal_places=2,
    )

    @model_validator(mode="before")
    @classmethod
    def accept_legacy_budget_field(cls, data: Any) -> Any:
        if isinstance(data, dict) and "budget_usd" not in data and "budget" in data:
            data = {**data, "budget_usd": data["budget"]}
        return data


class AllocationApprovalInput(BaseModel):
    campaign_id: UUID
    strategy: Literal["proportional", "priority_first"]
    budget_usd: Decimal = Field(
        gt=0,
        max_digits=14,
        decimal_places=2,
    )
    entries: list[dict[str, Any]] = Field(min_length=1, max_length=1000)

    @model_validator(mode="before")
    @classmethod
    def accept_legacy_budget_field(cls, data: Any) -> Any:
        if isinstance(data, dict) and "budget_usd" not in data and "budget" in data:
            data = {**data, "budget_usd": data["budget"]}
        return data

@app.post("/api/coordinator/requests/{request_id}/conversion")
def record_request_conversion(
    request_id: UUID,
    body: RecordRequestConversionInput,
    coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()

    try:
        result = (
            supabase.table("relief_requests")
            .select(
                "id,status,currency_code,currency_status,estimated_cost"
            )
            .eq("id", str(request_id))
            .limit(1)
            .execute()
        )

        if not result.data:
            raise HTTPException(status_code=404, detail="Request not found.")

        request = result.data[0]

        if request.get("currency_code") != "INR":
            raise HTTPException(
                status_code=409,
                detail="Only INR requests can use this conversion endpoint.",
            )

        if request.get("currency_status") != "confirmed":
            raise HTTPException(
                status_code=409,
                detail="Request currency must be confirmed first.",
            )

        rate = body.rate_to_usd
        original_amount = allocation_money(request["estimated_cost"])
        converted_amount = allocation_money(original_amount * rate)

        if converted_amount <= 0:
            raise HTTPException(
                status_code=422,
                detail="Converted USD amount must be positive.",
            )

        updated = (
            supabase.table("relief_requests")
            .update({
                "estimated_cost_usd": str(converted_amount),
                "conversion_rate_to_usd": str(rate),
                "conversion_rate_source": body.source,
                "converted_at": allocation_timestamp(),
            })
            .eq("id", str(request_id))
            .execute()
        )

        if not updated.data:
            raise HTTPException(
                status_code=502,
                detail="Could not save request conversion.",
            )

        return {
            "request_id": str(request_id),
            "original_amount_inr": str(original_amount),
            "converted_amount_usd": str(converted_amount),
            "rate_to_usd": str(rate),
            "source": body.source,
            "converted_at": updated.data[0].get("converted_at"),
        }

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not record request currency conversion.",
        ) from None


@app.post("/api/coordinator/payments/{payment_id}/conversion")
def record_payment_conversion(
    payment_id: UUID,
    body: RecordPaymentConversionInput,
    coordinator: dict = Depends(require_coordinator),
):
    ensure_supabase()

    try:
        result = (
            supabase.table("payments")
            .select("id,currency,amount,is_sandbox,status")
            .eq("id", str(payment_id))
            .limit(1)
            .execute()
        )

        if not result.data:
            raise HTTPException(status_code=404, detail="Payment not found.")

        payment = result.data[0]

        if payment.get("is_sandbox") is not False:
            raise HTTPException(
                status_code=409,
                detail="Sandbox payments cannot be converted for allocation.",
            )

        if payment.get("status") != "completed":
            raise HTTPException(
                status_code=409,
                detail="Only completed payments can be converted.",
            )

        if str(payment.get("currency") or "").upper() == "USD":
            raise HTTPException(
                status_code=409,
                detail="USD payments do not need an FX conversion.",
            )

        original_amount = allocation_money(payment["amount"])
        rate = body.rate_to_usd
        converted_amount = allocation_money(original_amount * rate)

        if converted_amount <= 0:
            raise HTTPException(
                status_code=422,
                detail="Converted USD amount must be positive.",
            )

        updated = (
            supabase.table("payments")
            .update({
                "converted_amount_usd": str(converted_amount),
                "conversion_rate_to_usd": str(rate),
                "conversion_rate_source": body.source,
                "converted_at": allocation_timestamp(),
            })
            .eq("id", str(payment_id))
            .execute()
        )

        if not updated.data:
            raise HTTPException(
                status_code=502,
                detail="Could not save payment conversion.",
            )

        return {
            "payment_id": str(payment_id),
            "original_amount": str(original_amount),
            "original_currency": payment.get("currency"),
            "converted_amount_usd": str(converted_amount),
            "rate_to_usd": str(rate),
            "source": body.source,
            "converted_at": updated.data[0].get("converted_at"),
        }

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not record payment currency conversion.",
        ) from None


class VerifyFulfilmentDeliveryInput(BaseModel):
    decision: Literal["verified", "disputed"]
    notes: str | None = Field(default=None, max_length=4000)
    evidence_reviewed: str | None = Field(default=None, max_length=2000)

    @field_validator("notes", "evidence_reviewed")
    @classmethod
    def normalize_verification_text(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None

    @model_validator(mode="after")
    def require_dispute_notes(self) -> "VerifyFulfilmentDeliveryInput":
        if self.decision == "disputed" and not self.notes:
            raise ValueError("Notes are required when disputing a delivery.")
        return self


def ensure_credentials():
    if not PAYPAL_CLIENT_ID or not PAYPAL_CLIENT_SECRET:
        raise HTTPException(
            status_code=500,
            detail="PayPal Sandbox credentials are missing from the backend .env.",
        )


async def get_access_token(client: httpx.AsyncClient) -> str:
    ensure_credentials()

    response = await client.post(
        f"{PAYPAL_BASE_URL}/v1/oauth2/token",
        auth=(PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET),
        data={"grant_type": "client_credentials"},
    )

    if response.is_error:
        raise HTTPException(
            status_code=502,
            detail="PayPal authentication failed. Check Sandbox credentials.",
        )

    return response.json()["access_token"]


def paypal_headers(token: str) -> dict:
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }

def amount_matches(value: str, expected_amount: Decimal) -> bool:
    try:
        return Decimal(value) == expected_amount
    except (InvalidOperation, TypeError, ValueError):
        return False


def verify_order_details(
    order: dict,
    expected_amount: Decimal,
) -> bool:
    units = order.get("purchase_units", [])

    if order.get("intent") != "CAPTURE" or len(units) != 1:
        return False

    amount = units[0].get("amount", {})

    return (
        amount.get("currency_code") == DEMO_CURRENCY
        and amount_matches(
            amount.get("value", ""),
            expected_amount,
        )
    )

def has_verified_capture(
    order: dict,
    expected_amount: Decimal,
) -> bool:
    if order.get("status") != "COMPLETED":
        return False

    captures = []

    for unit in order.get("purchase_units", []):
        captures.extend(
            unit.get("payments", {}).get("captures", [])
        )

    return any(
        capture.get("status") == "COMPLETED"
        and capture.get("amount", {}).get("currency_code")
            == DEMO_CURRENCY
        and amount_matches(
            capture.get("amount", {}).get("value", ""),
            expected_amount,
        )
        for capture in captures
    )
def current_role_for_user(user: dict) -> dict:
    raw_coordinator_ids = COORDINATOR_USER_IDS.strip()
    coordinator_ids = (
        configured_coordinator_ids() if raw_coordinator_ids else set()
    )
    if user["user_id"] in coordinator_ids:
        return {**user, "role": "coordinator", "full_name": None}

    ensure_supabase()
    try:
        result = (
            supabase.table("profiles")
            .select("id, full_name, role")
            .eq("id", user["user_id"])
            .limit(1)
            .execute()
        )
    except Exception:
        raise HTTPException(
            status_code=503,
            detail="The user profile could not be verified. Apply the authentication migration and retry.",
        ) from None

    profile = (result.data or [None])[0]
    if not profile:
        raise HTTPException(
            status_code=403,
            detail="No donor profile is available for this account.",
        )
    if profile.get("role") != "donor":
        raise HTTPException(
            status_code=403,
            detail="This account is not authorized for the donor portal.",
        )
    return {
        **user,
        "role": "donor",
        "full_name": profile.get("full_name"),
    }


def require_donor(user: dict = Depends(verify_supabase_user)) -> dict:
    identity = current_role_for_user(user)
    if identity["role"] != "donor":
        raise HTTPException(
            status_code=403,
            detail="This account is not authorized for the donor portal.",
        )
    return identity


def optional_supabase_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> dict | None:
    authorization = request.headers.get("authorization")
    if not authorization:
        return None
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=401,
            detail="A valid Supabase access token is required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return verify_supabase_user(credentials)


def save_payment(
    order_id: str,
    status: str,
    campaign_id: str | None = None,
    donor_user_id: str | None = None,
    donor_email: str | None = None,
    amount: Decimal | None = None,
):
    ensure_supabase()

    try:
        # Preserve the campaign linked to an existing order on retries.
        existing_payment = None
        existing = (
            supabase.table("payments")
            .select(
                "campaign_id, donor_user_id, donor_email, amount"
            )
            .eq("paypal_order_id", order_id)
            .limit(1)
            .execute()
        )

        if existing.data:
            existing_payment = existing.data[0]
            if campaign_id is None:
                campaign_id = existing_payment.get("campaign_id")
            if donor_user_id is None:
                donor_user_id = existing_payment.get("donor_user_id")
            if donor_email is None:
                donor_email = existing_payment.get("donor_email")

        payment_amount = amount
        if payment_amount is None:
            payment_amount = (
                Decimal(str(existing_payment["amount"]))
                if existing_payment is not None
                and existing_payment.get("amount") is not None
                else DEMO_AMOUNT
            )

        payment_data = {
            "paypal_order_id": order_id,
            "amount": str(payment_amount),
            "currency": DEMO_CURRENCY,
            "status": status,
            "is_sandbox": True,
            "campaign_id": campaign_id,
            "donor_user_id": donor_user_id,
            "donor_email": donor_email,
        }

        if status == "completed":
            payment_data["captured_at"] = datetime.now(timezone.utc).isoformat()

        supabase.table("payments").upsert(
            payment_data,
            on_conflict="paypal_order_id",
        ).execute()

    except Exception:
        print(f"Failed to save payment record for order {order_id}")
        raise HTTPException(
            status_code=502,
            detail="Could not save the payment record to Supabase.",
        )

@app.get("/health")
def health():
    return {"status": "ok", "service": "anchora-api", "supabase_configured": supabase is not None,}


@app.post("/api/paypal/create-order")
async def create_order(
    body: CreateOrderRequest,
    donor: dict | None = Depends(optional_supabase_user),
):
    ensure_supabase()

    campaign_id = body.campaignID.strip()

    if not campaign_id:
        raise HTTPException(
            status_code=400,
            detail="Campaign ID is required.",
        )

    # Verify that the selected campaign exists and is active.
    result = (
        supabase.table("campaigns")
        .select("id, status")
        .eq("id", campaign_id)
        .limit(1)
        .execute()
    )

    if not result.data or result.data[0]["status"] != "active":
        raise HTTPException(
            status_code=404,
            detail="Active campaign not found.",
        )

    donor_user_id = donor["user_id"] if donor else None
    donor_email = donor.get("email") if donor else body.donor_email
    if not donor_email:
        raise HTTPException(
            status_code=400,
            detail="Enter an email address to continue as a guest donor.",
        )

    async with httpx.AsyncClient(timeout=30) as client:
        token = await get_access_token(client)

        response = await client.post(
            f"{PAYPAL_BASE_URL}/v2/checkout/orders",
            headers=paypal_headers(token),
            json={
                "intent": "CAPTURE",
                "purchase_units": [
                    {
                        "custom_id": campaign_id,
                        "description": "Anchora Sandbox Demo Contribution",
                        "amount": {
                            "currency_code": DEMO_CURRENCY,
                            "value": str(body.amount),
                        },
                    }
                ],
            },
        )

        if response.is_error:
            raise HTTPException(
                status_code=502,
                detail="PayPal could not create the order.",
            )

        order = response.json()

        if not order.get("id"):
            raise HTTPException(
                status_code=502,
                detail="PayPal returned no order ID.",
            )

        save_payment(
    order["id"],
    "pending",
    campaign_id=campaign_id,
    donor_user_id=donor_user_id,
    donor_email=donor_email,
    amount=body.amount,
)

        return {"id": order["id"]}
@app.post("/api/paypal/capture-order")
async def capture_order(body: CaptureRequest):
    order_id = body.orderID.strip()

    if not order_id or len(order_id) > 128:
        raise HTTPException(
            status_code=400,
            detail="Invalid PayPal order ID.",
        )

    ensure_supabase()

    # Retrieve the original payment record from Supabase.
    # The expected amount must come from the server-side record,
    # not from the browser.
    payment_result = (
        supabase.table("payments")
        .select("amount, currency, campaign_id, status")
        .eq("paypal_order_id", order_id)
        .limit(1)
        .execute()
    )

    if not payment_result.data:
        raise HTTPException(
            status_code=404,
            detail="Payment record not found for this PayPal order.",
        )

    payment_record = payment_result.data[0]
    if payment_record.get("status") not in ("pending", "completed"):
           raise HTTPException(
               status_code=409,
               detail="This payment is not eligible for capture.",
    )
    

    try:
        expected_amount = Decimal(str(payment_record["amount"]))
    except (InvalidOperation, TypeError, ValueError, KeyError):
        raise HTTPException(
            status_code=400,
            detail="Stored payment amount is invalid.",
        )
    
    

    if (
        not expected_amount.is_finite()
        or expected_amount <= Decimal("0")
        or expected_amount > Decimal("10000.00")
        or expected_amount.as_tuple().exponent < -2
    ):
        raise HTTPException(
            status_code=400,
            detail="Stored payment amount is outside the allowed range.",
        )

    if payment_record.get("currency") != DEMO_CURRENCY:
        raise HTTPException(
            status_code=400,
            detail="Payment currency does not match the expected currency.",
        )
    

    async with httpx.AsyncClient(timeout=30) as client:
        token = await get_access_token(client)
        headers = paypal_headers(token)

        # Fetch the order from PayPal; do not trust browser claims.
        check = await client.get(
            f"{PAYPAL_BASE_URL}/v2/checkout/orders/{order_id}",
            headers=headers,
        )

        if check.is_error:
            raise HTTPException(
                status_code=400,
                detail="Unable to retrieve this PayPal order.",
            )

        order = check.json()
        units = order.get("purchase_units", [])

        if (
            len(units) != 1
            or units[0].get("custom_id") != payment_record.get("campaign_id")
        ):
            raise HTTPException(
                status_code=400,
                detail="PayPal order campaign does not match the payment record.",
            )

        # Make retries after a completed capture safe.
        if order.get("status") == "COMPLETED":
            if (
                verify_order_details(order, expected_amount)
                and has_verified_capture(order, expected_amount)
            ):
                save_payment(order_id, "completed")

                return {
                    "status": "COMPLETED",
                    "orderID": order_id,
                    "message": "Payment verified and recorded in Supabase.",
                }

            raise HTTPException(
                status_code=400,
                detail="The completed order did not match the expected payment.",
            )

        if order.get("status") != "APPROVED":
            raise HTTPException(
                status_code=400,
                detail="The buyer has not approved this order.",
            )

        # Verify the order amount against the amount stored in Supabase.
        if not verify_order_details(order, expected_amount):
            raise HTTPException(
                status_code=400,
                detail="Order amount or currency did not match the expected payment.",
            )

        response = await client.post(
            f"{PAYPAL_BASE_URL}/v2/checkout/orders/{order_id}/capture",
            headers=headers,
            json={},
        )

        if response.is_error:
            raise HTTPException(
                status_code=502,
                detail="Capture response failed. Check the order status before retrying.",
            )

        captured = response.json()

        # Verify the actual captured amount as well.
        if not has_verified_capture(captured, expected_amount):
            raise HTTPException(
                status_code=402,
                detail="PayPal did not return a verified completed capture.",
            )

        # save_payment preserves the original amount from the existing
        # Supabase payment record when amount is not supplied.
        save_payment(order_id, "completed")

        return {
            "status": "COMPLETED",
            "orderID": order_id,
            "message": "Sandbox payment captured, verified and recorded.",
        }


@app.get("/api/auth/me")
def authenticated_identity(user: dict = Depends(verify_supabase_user)):
    return current_role_for_user(user)


@app.get("/api/campaigns")
def list_active_campaigns():
    ensure_supabase()
    try:
        result = (
            supabase.table("campaigns")
            .select(
    "id, title, disaster_type, location, description, "
    "target_amount, currency_code, currency_status, status"
)
            .eq("status", "active")
            .order("title")
            .execute()
        )
        return {"items": result.data or []}
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not load active campaigns from Supabase.",
        ) from None


@app.get("/api/donations/me")
def list_my_donations(donor: dict = Depends(require_donor)):
    ensure_supabase()
    try:
        result = (
            supabase.table("payments")
            .select(
                "paypal_order_id, campaign_id, amount, currency, status, "
                "is_sandbox, captured_at"
            )
            .eq("donor_user_id", donor["user_id"])
            .eq("status", "completed")
            .order("captured_at", desc=True)
            .execute()
        )
        return {"items": result.data or []}
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not load this donor's payment history.",
        ) from None


@app.get("/api/dashboard/summary")
def dashboard_summary(campaign_id: str):
    ensure_supabase()

    try:
        # Get campaign details.
        campaign_result = (
            supabase.table("campaigns")
           .select(
    "id, title, disaster_type, location, "
    "description, target_amount, currency_code, "
    "currency_status, status"
)
            .eq("id", campaign_id)
            .limit(1)
            .execute()
        )

        if not campaign_result.data:
            raise HTTPException(
                status_code=404,
                detail="Campaign not found.",
            )

        campaign = campaign_result.data[0]

        # Only count completed Sandbox payments for this campaign.
        payment_result = (
            supabase.table("payments")
            .select("paypal_order_id, amount, currency, captured_at")
            .eq("campaign_id", campaign_id)
            .eq("status", "completed")
            .eq("is_sandbox", True)
            .execute()
        )

        payments = payment_result.data or []

        # Do not combine amounts from different currencies.
        usd_payments = [
            payment for payment in payments
            if payment.get("currency") == "USD"
        ]

        total_usd = sum(
            (
                Decimal(str(payment.get("amount", "0")))
                for payment in usd_payments
            ),
            Decimal("0"),
        )

        recent_payments = sorted(
            usd_payments,
            key=lambda payment: payment.get("captured_at") or "",
            reverse=True,
        )[:10]

        return {
            "campaign": campaign,
            "sandbox": True,
            "completed_payment_count": len(usd_payments),
            "total_contributions_usd": str(total_usd),
            "recent_payments": recent_payments,
        }

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not load the dashboard from Supabase.",
        )


def ensure_request_storage():
    if supabase is None:
        raise HTTPException(
            status_code=503,
            detail="Relief request storage is not configured.",
        )


def request_search_filter(search: str) -> str:
    escaped = (
        search.strip()
        .replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("%", "\\%")
        .replace("_", "\\_")
    )
    pattern = f'"%{escaped}%"'
    return ",".join(
        f"{column}.ilike.{pattern}"
        for column in ("title", "description", "location")
    )


@app.get("/api/requests")
def list_relief_requests(
    campaign_id: UUID | None = None,
    status: Literal["pending", "approved", "rejected", "fulfilled"] | None = None,
    urgency: Literal["low", "medium", "high", "critical"] | None = None,
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    ensure_request_storage()

    try:
        query = (
            supabase.table("relief_requests")
            .select("*", count="exact")
        )
        if campaign_id is not None:
            query = query.eq("campaign_id", str(campaign_id))
        if status is not None:
            query = query.eq("status", status)
        if urgency is not None:
            query = query.eq("urgency", urgency)
        if search and search.strip():
            query = query.or_(request_search_filter(search))

        start = (page - 1) * page_size
        result = (
            query.order("created_at", desc=True)
            .range(start, start + page_size - 1)
            .execute()
        )
        return {
            "items": result.data or [],
            "page": page,
            "page_size": page_size,
            "total": result.count or 0,
        }
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not load relief requests from Supabase.",
        ) from None


@app.get("/api/requests/{request_id}")
def get_relief_request(request_id: UUID):
    ensure_request_storage()

    try:
        result = (
            supabase.table("relief_requests")
            .select("*")
            .eq("id", str(request_id))
            .limit(1)
            .execute()
        )
        if not result.data:
            raise HTTPException(
                status_code=404,
                detail="Relief request not found.",
            )

        request = result.data[0]
        campaign_result = (
            supabase.table("campaigns")
            .select("title")
            .eq("id", request["campaign_id"])
            .limit(1)
            .execute()
        )
        request["campaign_title"] = (
            campaign_result.data[0]["title"]
            if campaign_result.data
            else None
        )
        return request
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not load the relief request from Supabase.",
        ) from None


@app.post("/api/requests", status_code=201)
def create_relief_request(body: CreateReliefRequest):
    ensure_request_storage()

    try:
        campaign_result = (
            supabase.table("campaigns")
            .select("id, status")
            .eq("id", str(body.campaign_id))
            .limit(1)
            .execute()
        )
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not verify the selected campaign.",
        ) from None

    if not campaign_result.data:
        raise HTTPException(status_code=404, detail="Campaign not found.")
    if campaign_result.data[0].get("status") != "active":
        raise HTTPException(
            status_code=409,
            detail="Requests can only be submitted to an active campaign.",
        )

    request_data = body.model_dump(mode="json")
    request_data["status"] = "pending"

    try:
        result = (
            supabase.table("relief_requests")
            .insert(request_data)
            .execute()
        )
        if not result.data:
            raise HTTPException(
                status_code=502,
                detail="Supabase did not return the created relief request.",
            )
        return result.data[0]
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not save the relief request to Supabase.",
        ) from None


def load_campaign_requests(campaign_id: str | None = None):
    query = supabase.table("relief_requests").select("*", count="exact")
    if campaign_id:
        query = query.eq("campaign_id", campaign_id)
    result = (
        query.order("created_at", desc=True)
        .limit(PRIORITIZATION_MAX_REQUESTS + 1)
        .execute()
    )
    if (
        (result.count or 0) > PRIORITIZATION_MAX_REQUESTS
        or len(result.data or []) > PRIORITIZATION_MAX_REQUESTS
    ):
        raise HTTPException(
            status_code=413,
            detail=(
                "Too many requests to assess in one result set. Filter by campaign "
                "or ask an administrator to raise PRIORITIZATION_MAX_REQUESTS."
            ),
        )
    return result.data or []


def assessment_for_request(request: dict, candidates: list[dict]):
    warnings = find_duplicate_warnings(
        request,
        candidates,
        config=PRIORITY_CONFIG,
    )
    return assess_request(
        request,
        config=PRIORITY_CONFIG,
        duplicate_warnings=warnings,
    )


@app.get("/api/prioritization/requests")
def list_prioritized_requests(
    campaign_id: UUID | None = None,
    status: Literal["pending", "approved", "rejected", "fulfilled"] | None = None,
    urgency: Literal["low", "medium", "high", "critical"] | None = None,
    priority_band_filter: Literal["critical", "high", "medium", "low"] | None = Query(
        default=None,
        alias="priority_band",
    ),
    sort_by: Literal["priority", "created_at"] = Query(default="priority"),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()

    try:
        requests = load_campaign_requests(
            str(campaign_id) if campaign_id is not None else None
        )
        duplicate_candidates = requests
        candidates_by_campaign: dict[str, list[dict]] = {}
        for candidate in duplicate_candidates:
            key = str(candidate.get("campaign_id") or "")
            candidates_by_campaign.setdefault(key, []).append(candidate)
        if status is not None:
            requests = [item for item in requests if item.get("status") == status]
        if urgency is not None:
            requests = [item for item in requests if item.get("urgency") == urgency]
        if search and search.strip():
            term = search.strip().casefold()
            requests = [
                item for item in requests
                if any(
                    term in str(item.get(field) or "").casefold()
                    for field in ("title", "description", "location")
                )
            ]

        assessed = []
        for request in requests:
            assessment = assess_request(
                request,
                config=PRIORITY_CONFIG,
            )
            if (
                priority_band_filter is None
                or assessment["priority_band"] == priority_band_filter
            ):
                assessed.append({**request, "assessment": assessment})

        if sort_by == "created_at":
            def submission_sort_key(row: dict) -> tuple[bool, float, str]:
                created_at = parse_datetime(row.get("created_at"))
                return (
                    created_at is None,
                    -created_at.timestamp() if created_at else 0,
                    str(row.get("id") or ""),
                )

            assessed.sort(
                key=submission_sort_key
            )
        else:
            assessed.sort(
                key=lambda row: (
                    row["assessment"]["overall_score"] is None,
                    -(row["assessment"]["overall_score"] or 0),
                    str(row.get("id") or ""),
                )
            )
        total = len(assessed)
        start = (page - 1) * page_size
        page_items = assessed[start : start + page_size]
        for item in page_items:
            candidate_subset = candidates_by_campaign.get(
                str(item.get("campaign_id") or ""), []
            )[: PRIORITY_CONFIG.duplicate_candidate_limit]
            item["assessment"]["duplicate_warnings"] = find_duplicate_warnings(
                item,
                candidate_subset,
                config=PRIORITY_CONFIG,
            )
        return {
            "items": page_items,
            "page": page,
            "page_size": page_size,
            "total": total,
        }
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not assess relief requests from Supabase.",
        ) from None


def fetch_request_or_404(request_id: UUID) -> dict:
    result = (
        supabase.table("relief_requests")
        .select("*")
        .eq("id", str(request_id))
        .limit(1)
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Relief request not found.")
    return result.data[0]


def request_assessment_detail(request_id: UUID):
    request = fetch_request_or_404(request_id)
    campaign_id = request.get("campaign_id")
    campaign_rows = (
        load_campaign_requests(str(campaign_id)) if campaign_id else []
    )
    campaign_result = None
    if campaign_id:
        campaign_result = (
            supabase.table("campaigns")
            .select("title")
            .eq("id", campaign_id)
            .limit(1)
            .execute()
        )
    request["campaign_title"] = (
        campaign_result.data[0].get("title")
        if campaign_result and campaign_result.data
        else None
    )
    return {
        "request": request,
        "assessment": assessment_for_request(request, campaign_rows),
    }


@app.get("/api/prioritization/requests/{request_id}")
def get_prioritized_request(
    request_id: UUID,
    coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()
    try:
        return request_assessment_detail(request_id)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not assess the relief request from Supabase.",
        ) from None


@app.post("/api/prioritization/requests/{request_id}/assess")
def reassess_request(
    request_id: UUID,
    coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()
    try:
        return request_assessment_detail(request_id)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not reassess the relief request from Supabase.",
        ) from None


@app.get("/api/coordinator/me")
def coordinator_identity(
    coordinator: dict = Depends(require_coordinator),
):
    return coordinator


@app.get("/api/coordinator/review/requests")
def coordinator_review_requests(
    campaign_id: UUID | None = None,
    status: Literal["pending", "approved", "rejected", "fulfilled"] | None = None,
    urgency: Literal["low", "medium", "high", "critical"] | None = None,
    priority_band_filter: Literal["critical", "high", "medium", "low"] | None = Query(
        default=None,
        alias="priority_band",
    ),
    sort_by: Literal["priority", "created_at"] = Query(default="priority"),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=15, ge=1, le=100),
    _coordinator: dict = Depends(require_coordinator),
):
    return list_prioritized_requests(
        campaign_id=campaign_id,
        status=status,
        urgency=urgency,
        priority_band_filter=priority_band_filter,
        sort_by=sort_by,
        search=search,
        page=page,
        page_size=page_size,
    )


@app.get("/api/coordinator/review/readiness")
def coordinator_review_readiness(
    _coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()
    try:
        result = supabase.rpc("coordinator_request_review_ready").execute()
        if result.data is not True:
            raise HTTPException(
                status_code=503,
                detail="Atomic request review persistence is not ready.",
            )
        return {"available": True}
    except HTTPException:
        raise
    except Exception as error:
        raise review_rpc_http_error(error) from None


def review_rpc_http_error(error: Exception) -> HTTPException:
    code = getattr(error, "code", None)
    if code == "P0002":
        return HTTPException(status_code=404, detail="Relief request not found.")
    if code in ("P0001", "23505"):
        return HTTPException(
            status_code=409,
            detail="This request is no longer pending or already has a review decision.",
        )
    if code == "22023":
        return HTTPException(
            status_code=422,
            detail="The review decision or rejection reason is invalid.",
        )
    if code in ("42883", "42P01", "PGRST202", "PGRST205"):
        return HTTPException(
            status_code=503,
            detail=(
                "Request review persistence is not installed. Apply the coordinator "
                "review migration before enabling request decisions."
            ),
        )
    return HTTPException(
        status_code=502,
        detail="Could not persist the request review decision.",
    )


@app.post(
    "/api/coordinator/review/requests/{request_id}/decision",
    response_model=RequestReviewDecisionResponse,
)
def decide_relief_request(
    request_id: UUID,
    body: RequestReviewDecisionInput,
    coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()
    try:
        result = supabase.rpc(
            "coordinator_decide_relief_request",
            {
                "p_request_id": str(request_id),
                "p_decision": body.decision,
                "p_reason": body.reason,
                "p_coordinator_id": coordinator["user_id"],
            },
        ).execute()
        if not isinstance(result.data, dict):
            raise HTTPException(
                status_code=502,
                detail="Review persistence returned an invalid response.",
            )
        return RequestReviewDecisionResponse.model_validate(result.data)
    except HTTPException:
        raise
    except Exception as error:
        raise review_rpc_http_error(error) from None


@app.get("/api/coordinator/review/requests/{request_id}/history")
def relief_request_review_history(
    request_id: UUID,
    _coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()
    try:
        fetch_request_or_404(request_id)
        result = (
            supabase.table("relief_request_review_decisions")
            .select(
                "id, request_id, decision, reason, coordinator_id, decided_at"
            )
            .eq("request_id", str(request_id))
            .order("decided_at", desc=True)
            .execute()
        )
        return {"items": result.data or []}
    except HTTPException:
        raise
    except Exception as error:
        raise review_rpc_http_error(error) from None


FULFILMENT_SNAPSHOT_LIMIT = 5000


def fulfilment_storage_error(error: Exception) -> HTTPException:
    code = getattr(error, "code", None)
    if code == "P0003":
        return HTTPException(
            status_code=409,
            detail=(
                "A legacy fulfilment record already exists for this request. "
                "Explicit adoption is not implemented."
            ),
        )
    if code == "P0002":
        return HTTPException(status_code=404, detail="Fulfilment record not found.")
    if code in ("P0001", "23505"):
        return HTTPException(
            status_code=409,
            detail=(
                "The request or delivery is no longer eligible for this operation. "
                "Refresh the fulfilment record and try again."
            ),
        )
    if code == "22023":
        return HTTPException(
            status_code=422,
            detail=(
                "The fulfilment input violates a quantity, unit, or "
                "required-field constraint."
            ),
        )
    if code in (
        "42703",
        "42804",
        "42830",
        "42883",
        "42P01",
        "PGRST202",
        "PGRST204",
        "PGRST205",
    ):
        return HTTPException(
            status_code=503,
            detail=(
                "Relief fulfilment persistence is not installed. Apply the "
                "versioned fulfilment migration before using this workflow."
            ),
        )
    return HTTPException(
        status_code=502,
        detail="Could not complete the fulfilment operation in Supabase",
    )


def require_fulfilment_ready() -> None:
    ensure_request_storage()
    try:
        result = supabase.rpc("coordinator_fulfilment_ready").execute()
    except Exception as error:
        raise fulfilment_storage_error(error) from None
    if result.data is not True:
        raise HTTPException(
            status_code=503,
            detail="Relief fulfilment persistence is not ready.",
        )


def _fulfilment_rows(table_name: str, *, ids: list[str] | None = None) -> list[dict]:
    if ids is not None and not ids:
        return []
    id_column = {
        "relief_requests": "id",
        "fulfillment_records": "id",
        "fulfillment_deliveries": "fulfillment_record_id",
    }.get(table_name)
    if id_column is None:
        raise HTTPException(
            status_code=500,
            detail="Unknown fulfilment table requested by the API.",
        )
    query = supabase.table(table_name).select("*")
    if ids is not None:
        query = query.in_(id_column, ids)
    if table_name == "fulfillment_records":
        query = query.order("created_at", desc=True)
    elif table_name == "fulfillment_deliveries":
        query = query.order("delivered_at", desc=True)
    result = query.limit(FULFILMENT_SNAPSHOT_LIMIT + 1).execute()
    rows = result.data or []
    if len(rows) > FULFILMENT_SNAPSHOT_LIMIT:
        raise HTTPException(
            status_code=503,
            detail=(
                "The fulfilment snapshot exceeds the safe listing limit. "
                "Narrow the campaign or search filter."
            ),
        )
    return rows


def _load_fulfilment_snapshot() -> dict:
    canonical_fulfilments = _fulfilment_rows("fulfillment_records")
    requests_result = (
        supabase.table("relief_requests")
        .select("*")
        .eq("status", "approved")
        .limit(FULFILMENT_SNAPSHOT_LIMIT + 1)
        .execute()
    )
    approved_requests = requests_result.data or []
    if len(approved_requests) > FULFILMENT_SNAPSHOT_LIMIT:
        raise HTTPException(
            status_code=503,
            detail="Too many approved requests to build a fulfilment view safely.",
        )

    all_request_ids = {
        str(row.get("relief_request_id"))
        for row in canonical_fulfilments
        if row.get("relief_request_id")
    } | {
        str(row.get("id"))
        for row in approved_requests
        if row.get("id")
    }
    request_result = (
        supabase.table("relief_requests")
        .select("*")
        .in_("id", list(all_request_ids))
        .execute()
        if all_request_ids
        else None
    )
    request_rows = request_result.data or [] if request_result else []
    request_by_id = {str(row.get("id")): row for row in request_rows}
    fulfilments = []
    for row in canonical_fulfilments:
        request = request_by_id.get(str(row.get("relief_request_id")), {})
        has_plan = all(
            row.get(field) not in (None, "")
            for field in ("planned_assistance", "planned_quantity", "unit")
        )
        fulfilments.append({
            **row,
            "request_id": row.get("relief_request_id"),
            "campaign_id": request.get("campaign_id"),
            "status": (
                row.get("fulfilment_status")
                if has_plan and row.get("fulfilment_status") != "legacy_unmapped"
                else "legacy_unmapped"
            ),
        })
    campaign_ids = {
        str(request.get("campaign_id"))
        for request in request_rows
        if request.get("campaign_id")
    }
    campaign_result = (
        supabase.table("campaigns")
        .select("id, title")
        .in_("id", list(campaign_ids))
        .execute()
        if campaign_ids
        else None
    )
    campaign_by_id = {
        str(row.get("id")): row for row in (campaign_result.data or [])
    } if campaign_result else {}
    fulfilment_ids = [str(row["id"]) for row in fulfilments]
    canonical_deliveries = _fulfilment_rows(
        "fulfillment_deliveries",
        ids=fulfilment_ids,
    )
    deliveries = [
        {
            **row,
            "fulfilment_id": row.get("fulfillment_record_id"),
        }
        for row in canonical_deliveries
    ]
    deliveries_by_fulfilment: dict[str, list[dict]] = {}
    for delivery in deliveries:
        deliveries_by_fulfilment.setdefault(
            str(delivery.get("fulfilment_id")), []
        ).append(delivery)

    return {
        "fulfilments": fulfilments,
        "approved_requests": approved_requests,
        "request_by_id": request_by_id,
        "campaign_by_id": campaign_by_id,
        "deliveries": deliveries,
        "deliveries_by_fulfilment": deliveries_by_fulfilment,
    }


def _fulfilment_list_item(
    row: dict,
    snapshot: dict,
    *,
    include_superseded_deliveries: bool = False,
) -> dict:
    request = snapshot["request_by_id"].get(str(row.get("request_id")), {})
    campaign = snapshot["campaign_by_id"].get(str(row.get("campaign_id")), {})
    deliveries = snapshot["deliveries_by_fulfilment"].get(str(row.get("id")), [])
    superseded_ids = {
        str(delivery["supersedes_delivery_id"])
        for delivery in deliveries
        if delivery.get("supersedes_delivery_id")
    }
    current_deliveries = [
        delivery
        for delivery in deliveries
        if str(delivery.get("id")) not in superseded_ids
    ]
    verified_quantity = sum(
        (Decimal(str(delivery.get("quantity", 0)))
         for delivery in current_deliveries
         if delivery.get("status") == "verified"),
        Decimal("0"),
    )
    delivered_quantity = sum(
        (Decimal(str(delivery.get("quantity", 0)))
         for delivery in current_deliveries
         if delivery.get("status") in ("verified", "pending_verification")),
        Decimal("0"),
    )
    recorded_costs = [
        Decimal(str(delivery["actual_cost_inr"]))
        for delivery in current_deliveries
        if delivery.get("actual_cost_inr") is not None
    ]
    actual_cost = sum(recorded_costs, Decimal("0"))
    planned_quantity = Decimal(str(row.get("planned_quantity") or 0))
    return {
        **row,
        "request_title": request.get("title"),
        "description": request.get("description"),
        "legacy_description": (
            row.get("description") if row.get("status") == "legacy_unmapped" else None
        ),
        "legacy_evidence_url": (
            row.get("evidence_url") if row.get("status") == "legacy_unmapped" else None
        ),
        "legacy_verified": (
            row.get("verified") if row.get("status") == "legacy_unmapped" else None
        ),
        "location": request.get("location"),
        "urgency": request.get("urgency"),
        "people_affected": request.get("people_affected"),
        "campaign_title": campaign.get("title"),
        "verified_delivered_quantity": str(verified_quantity),
        "submitted_delivery_quantity": str(delivered_quantity),
        "remaining_quantity": str(
            max(planned_quantity - delivered_quantity, Decimal("0"))
        ),
        "actual_cost_inr": str(actual_cost) if recorded_costs else None,
        "awaiting_verification_count": sum(
            1 for delivery in current_deliveries
            if delivery.get("status") == "pending_verification"
        ),
        "deliveries": (
            deliveries if include_superseded_deliveries else current_deliveries
        ),
    }


@app.get("/api/coordinator/fulfilment/readiness")
def coordinator_fulfilment_readiness(
    _coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()
    return {"available": True}


@app.get("/api/coordinator/fulfilments")
def list_coordinator_fulfilments(
    campaign_id: UUID | None = None,
    status: Literal[
        "awaiting_fulfilment",
        "legacy_unmapped",
        "planned",
        "in_progress",
        "partially_delivered",
        "completed",
    ] | None = None,
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()
    try:
        snapshot = _load_fulfilment_snapshot()
        items = [
            _fulfilment_list_item(row, snapshot)
            for row in snapshot["fulfilments"]
        ]
        awaiting = []
        fulfilled_request_ids = {
            str(row.get("request_id")) for row in snapshot["fulfilments"]
        }
        for request in snapshot["approved_requests"]:
            if str(request.get("id")) in fulfilled_request_ids:
                continue
            campaign = snapshot["campaign_by_id"].get(
                str(request.get("campaign_id")), {}
            )
            awaiting.append({
                **request,
                "campaign_title": campaign.get("title"),
                "status": "awaiting_fulfilment",
            })

        search_value = (search or "").strip().casefold()
        if campaign_id is not None:
            campaign_text = str(campaign_id)
            items = [row for row in items if str(row.get("campaign_id")) == campaign_text]
            awaiting = [
                row for row in awaiting
                if str(row.get("campaign_id")) == campaign_text
            ]
        status_items = [
            row for row in items
            if status is None or (
                status != "awaiting_fulfilment" and row.get("status") == status
            )
        ]
        if search_value:
            status_items = [
                row for row in status_items
                if search_value in " ".join(
                    str(row.get(field) or "")
                    for field in ("id", "request_id", "request_title", "title",
                                  "description", "location", "campaign_title")
                ).casefold()
            ]
            awaiting = [
                row for row in awaiting
                if search_value in " ".join(
                    str(row.get(field) or "")
                    for field in ("id", "title", "description", "location", "campaign_title")
                ).casefold()
            ]

        summary_items = items
        if campaign_id is not None:
            summary_items = [
                row for row in items if str(row.get("campaign_id")) == str(campaign_id)
            ]
        delivery_count = sum(
            int(row.get("awaiting_verification_count", 0))
            for row in summary_items
        )
        awaiting_count = len(awaiting)
        total = awaiting_count if status == "awaiting_fulfilment" else len(status_items)
        page_items = status_items[(page - 1) * page_size : page * page_size]
        page_awaiting = (
            awaiting[(page - 1) * page_size : page * page_size]
            if status == "awaiting_fulfilment"
            else awaiting
        )
        return {
            "items": page_items,
            "awaiting_fulfilment": page_awaiting,
            "page": page,
            "page_size": page_size,
            "total": total,
            "summary": {
                "approved_awaiting_fulfilment": awaiting_count,
                "in_progress": sum(row.get("status") == "in_progress" for row in summary_items),
                "partially_delivered": sum(
                    row.get("status") == "partially_delivered" for row in summary_items
                ),
                "awaiting_verification": delivery_count,
                "verified_deliveries": sum(
                    sum(
                        delivery.get("status") == "verified"
                        for delivery in row.get("deliveries", [])
                    )
                    for row in summary_items
                ),
                "completed": sum(row.get("status") == "completed" for row in summary_items),
            },
        }
    except HTTPException:
        raise
    except Exception as error:
        raise fulfilment_storage_error(error) from None


@app.post("/api/coordinator/fulfilments", status_code=201)
def create_coordinator_fulfilment(
    body: CreateFulfilmentInput,
    coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()
    try:
        result = supabase.rpc(
            "coordinator_create_fulfilment",
            {
                "p_request_id": str(body.request_id),
                "p_created_by": coordinator["user_id"],
                "p_planned_assistance": body.planned_assistance,
                "p_description": body.description,
                "p_planned_quantity": str(body.planned_quantity),
                "p_unit": body.unit,
                "p_estimated_cost_inr": (
                    str(body.estimated_cost_inr)
                    if body.estimated_cost_inr is not None
                    else None
                ),
            },
        ).execute()
        if not isinstance(result.data, dict):
            raise HTTPException(status_code=502, detail="Invalid fulfilment response.")
        return result.data
    except HTTPException:
        raise
    except Exception as error:
        import logging
        logging.exception("Supabase fulfilment creation failed")
        raise fulfilment_storage_error(error) from None


@app.get("/api/coordinator/fulfilments/{fulfilment_id}")
def get_coordinator_fulfilment(
    fulfilment_id: UUID,
    _coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()
    try:
        result = (
            supabase.table("fulfillment_records")
            .select("*")
            .eq("id", str(fulfilment_id))
            .limit(1)
            .execute()
        )
        if not result.data:
            raise HTTPException(status_code=404, detail="Fulfilment record not found.")
        canonical_fulfilment = result.data[0]
        request = fetch_request_or_404(
            UUID(str(canonical_fulfilment["relief_request_id"]))
        )
        fulfilment = {
            **canonical_fulfilment,
            "request_id": canonical_fulfilment["relief_request_id"],
            "campaign_id": request.get("campaign_id"),
            "status": (
                canonical_fulfilment.get("fulfilment_status")
                if all(
                    canonical_fulfilment.get(field) not in (None, "")
                    for field in ("planned_assistance", "planned_quantity", "unit")
                ) and canonical_fulfilment.get("fulfilment_status")
                else "legacy_unmapped"
            ),
        }
        campaign_result = (
            supabase.table("campaigns")
            .select("id, title")
            .eq("id", str(fulfilment["campaign_id"]))
            .limit(1)
            .execute()
        )
        delivery_result = (
            supabase.table("fulfillment_deliveries")
            .select("*")
            .eq("fulfillment_record_id", str(fulfilment_id))
            .order("delivered_at", desc=True)
            .execute()
        )
        deliveries = delivery_result.data or []
        deliveries = [
            {
                **row,
                "fulfilment_id": row.get("fulfillment_record_id"),
            }
            for row in deliveries
        ]
        verification_result = (
            supabase.table("fulfillment_delivery_verifications")
            .select("*")
            .in_("delivery_id", [str(row["id"]) for row in deliveries])
            .order("decided_at", desc=True)
            .execute()
            if deliveries
            else None
        )
        verifications_by_delivery: dict[str, list[dict]] = {}
        for verification in (verification_result.data or []) if verification_result else []:
            verifications_by_delivery.setdefault(
                str(verification.get("delivery_id")), []
            ).append(verification)
        for delivery in deliveries:
            delivery["verification_history"] = verifications_by_delivery.get(
                str(delivery["id"]), []
            )
        snapshot = {
            "request_by_id": {str(request["id"]): request},
            "campaign_by_id": {
                str(fulfilment["campaign_id"]):
                    (campaign_result.data or [{}])[0]
            },
            "deliveries_by_fulfilment": {str(fulfilment_id): deliveries},
        }
        return _fulfilment_list_item(
            fulfilment,
            snapshot,
            include_superseded_deliveries=True,
        )
    except HTTPException:
        raise
    except Exception as error:
        raise fulfilment_storage_error(error) from None


@app.post(
    "/api/coordinator/fulfilments/{fulfilment_id}/evidence",
    status_code=201,
)
async def upload_coordinator_fulfilment_evidence(
    fulfilment_id: UUID,
    file: UploadFile = File(...),
    coordinator: dict = Depends(require_coordinator),
):
    try:
        require_fulfilment_ready()
        if file.content_type not in ALLOWED_EVIDENCE_TYPES:
            raise HTTPException(
                status_code=400,
                detail="Only PDF, JPEG, and PNG files are allowed.",
            )

        parent_result = (
            supabase.table("fulfillment_records")
            .select("id, fulfilment_status")
            .eq("id", str(fulfilment_id))
            .limit(1)
            .execute()
        )
        if not parent_result.data:
            raise HTTPException(status_code=404, detail="Fulfilment record not found.")
        if parent_result.data[0].get("fulfilment_status") in (
            None,
            "legacy_unmapped",
            "completed",
        ):
            raise HTTPException(
                status_code=409,
                detail="Evidence can only be uploaded for an active planned fulfilment.",
            )

        contents = await file.read(MAX_EVIDENCE_SIZE + 1)
        if not contents:
            raise HTTPException(status_code=400, detail="The uploaded file is empty.")
        if len(contents) > MAX_EVIDENCE_SIZE:
            raise HTTPException(
                status_code=413,
                detail="File size must not exceed 10 MB.",
            )

        extension, signature = ALLOWED_EVIDENCE_TYPES[file.content_type]
        if not contents.startswith(signature):
            raise HTTPException(
                status_code=400,
                detail="The file content does not match its declared PDF, JPEG, or PNG type.",
            )

        object_path = (
            f"{coordinator['user_id']}/{fulfilment_id}/"
            f"{uuid4()}{extension}"
        )
        supabase.storage.from_(FULFILMENT_EVIDENCE_BUCKET).upload(
            path=object_path,
            file=contents,
            file_options={
                "content-type": file.content_type,
                "upsert": "false",
            },
        )
        return {
            "evidence_reference": object_path,
            "filename": file.filename,
            "content_type": file.content_type,
            "size": len(contents),
        }
    except HTTPException:
        raise
    except Exception as error:
        raise fulfilment_storage_error(error) from None
    finally:
        await file.close()

@app.get("/api/coordinator/deliveries/{delivery_id}/evidence")
def get_coordinator_delivery_evidence(
    delivery_id: UUID,
    coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()

    try:
        result = (
            supabase.table("fulfillment_deliveries")
            .select("id, evidence_reference")
            .eq("id", str(delivery_id))
            .limit(1)
            .execute()
        )

        rows = result.data or []

        if not rows:
            raise HTTPException(
                status_code=404,
                detail="Delivery not found.",
            )

        evidence_reference = rows[0].get("evidence_reference")

        if not evidence_reference:
            raise HTTPException(
                status_code=404,
                detail="No evidence uploaded for this delivery.",
            )

        signed_result = (
            supabase.storage
            .from_("fulfilment-evidence")
            .create_signed_url(evidence_reference, 300)
        )

        signed_url = (
            signed_result.get("signedURL")
            or signed_result.get("signedUrl")
        )

        if not signed_url:
            raise HTTPException(
                status_code=502,
                detail="Could not generate evidence viewing link.",
            )

        return {"signed_url": signed_url}

    except HTTPException:
        raise
    except Exception as error:
        raise fulfilment_storage_error(error) from None
@app.post("/api/coordinator/fulfilments/{fulfilment_id}/deliveries", status_code=201)
def record_coordinator_delivery(
    fulfilment_id: UUID,
    body: CreateFulfilmentDeliveryInput,
    coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()
    try:
        result = supabase.rpc(
            "coordinator_record_fulfilment_delivery",
            {
                "p_fulfilment_id": str(fulfilment_id),
                "p_recorded_by": coordinator["user_id"],
                "p_assistance_delivered": body.assistance_delivered,
                "p_quantity": str(body.quantity),
                "p_unit": body.unit,
                "p_delivered_at": body.delivered_at.isoformat(),
                "p_actual_cost_inr": (
                    str(body.actual_cost_inr)
                    if body.actual_cost_inr is not None
                    else None
                ),
                "p_notes": body.notes,
                "p_evidence_reference": body.evidence_reference,
                "p_supersedes_delivery_id": (
                    str(body.supersedes_delivery_id)
                    if body.supersedes_delivery_id
                    else None
                ),
            },
        ).execute()
        if not isinstance(result.data, dict):
            raise HTTPException(status_code=502, detail="Invalid delivery response.")
        return result.data
    except HTTPException:
        raise
    except Exception as error:
        raise fulfilment_storage_error(error) from None


@app.get("/api/coordinator/deliveries/pending-verification")
def list_deliveries_pending_verification(
    campaign_id: UUID | None = None,
    _coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()
    try:
        snapshot = _load_fulfilment_snapshot()
        fulfilments_by_id = {
            str(row["id"]): _fulfilment_list_item(row, snapshot)
            for row in snapshot["fulfilments"]
        }
        deliveries = [
            row for row in snapshot["deliveries"]
            if row.get("status") == "pending_verification"
        ]
        items = []
        for delivery in deliveries:
            fulfilment = fulfilments_by_id.get(str(delivery.get("fulfilment_id")))
            if not fulfilment or (
                campaign_id is not None
                and str(fulfilment.get("campaign_id")) != str(campaign_id)
            ):
                continue
            items.append({
                **delivery,
                "request_id": fulfilment.get("request_id"),
                "request_title": fulfilment.get("request_title"),
                "campaign_title": fulfilment.get("campaign_title"),
                "location": fulfilment.get("location"),
                "fulfilment_status": fulfilment.get("status"),
            })
        return {"items": items, "total": len(items)}
    except HTTPException:
        raise
    except Exception as error:
        raise fulfilment_storage_error(error) from None


@app.post("/api/coordinator/deliveries/{delivery_id}/verification")
def verify_coordinator_delivery(
    delivery_id: UUID,
    body: VerifyFulfilmentDeliveryInput,
    coordinator: dict = Depends(require_coordinator),
):
    require_fulfilment_ready()
    try:
        result = supabase.rpc(
            "coordinator_verify_fulfilment_delivery",
            {
                "p_delivery_id": str(delivery_id),
                "p_verifier_id": coordinator["user_id"],
                "p_decision": body.decision,
                "p_notes": body.notes,
                "p_evidence_reviewed": body.evidence_reviewed,
            },
        ).execute()
        if not isinstance(result.data, dict):
            raise HTTPException(status_code=502, detail="Invalid verification response.")
        return result.data
    except HTTPException:
        raise
    except Exception as error:
        raise fulfilment_storage_error(error) from None



@app.post("/api/allocation/simulate")
def simulate_allocation(
    body: AllocationPreviewInput,
    coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()

    campaign_id = str(body.campaign_id)

    try:
        campaign_result = (
            supabase.table("campaigns")
            .select("id,title,status,currency_code,currency_status")
            .eq("id", campaign_id)
            .limit(1)
            .execute()
        )

        if not campaign_result.data:
            raise HTTPException(status_code=404, detail="Campaign not found.")

        campaign = campaign_result.data[0]

        if campaign.get("status") != "active":
            raise HTTPException(
                status_code=409,
                detail="Campaign is not active.",
            )

        if (
            campaign.get("currency_code") != "USD"
            or campaign.get("currency_status") != "confirmed"
        ):
            raise HTTPException(
                status_code=409,
                detail="Campaign USD accounting currency is not confirmed.",
            )

        requests = load_campaign_requests(campaign_id)

        funding = reconcile_campaign_funding(
            supabase,
            campaign_id,
        )

        # Remove requests that have potential duplicate warnings.
        filtered_requests = []
        duplicate_exclusions = []

        for request in requests:
            if request.get("status") != "approved":
                continue

            warnings = find_duplicate_warnings(
                request,
                requests,
                config=PRIORITY_CONFIG,
            )

            if warnings:
                duplicate_exclusions.append({
                    "request_id": str(request.get("id")),
                    "reason": "Possible duplicate requires human review.",
                    "possible_duplicate_ids": [
                        str(warning["candidate_request_id"])
                        for warning in warnings
                        if warning.get("candidate_request_id")
                    ],
                })
                continue

            assessment = assess_request(
                request,
                config=PRIORITY_CONFIG,
            )

            filtered_requests.append({
                **request,
                "priority_score": assessment.get("overall_score", 0),
            })

        # Do not allow the preview to use money already committed
        # by previous approved plans.
        previous_result = (
            supabase.table("allocation_plans")
            .select("allocated_total")
            .eq("campaign_id", campaign_id)
            .eq("status", "approved")
            .execute()
        )

        previously_allocated = allocation_money(
            sum(
                (
                    Decimal(str(row.get("allocated_total") or 0))
                    for row in (previous_result.data or [])
                ),
                Decimal("0"),
            )
        )

        available_usd = max(
            Decimal("0.00"),
            allocation_money(
                funding["eligible_funding_usd"] - previously_allocated
            ),
        )

        if body.budget_usd > available_usd:
            raise HTTPException(
                status_code=422,
                detail=(
                    "Requested budget exceeds available PayPal Sandbox campaign funding. "
                    f"Available: USD {available_usd}"
                ),
            )

        preview = build_allocation_preview(
            filtered_requests,
            body.budget_usd,
            {
                **funding,
                "eligible_funding_usd": available_usd,
            },
        )

        preview["campaign"] = {
            "id": campaign_id,
            "title": campaign.get("title"),
        }
        preview["previously_allocated_usd"] = previously_allocated
        preview["funding_exclusions"] = funding["excluded_payments"]
        preview["duplicate_exclusions"] = duplicate_exclusions

        return preview

    except HTTPException:
        raise
    except AllocationServiceError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not simulate allocation.",
        ) from None

@app.post("/api/allocation/approve")
def approve_allocation(
    body: AllocationApprovalInput,
    coordinator: dict = Depends(require_coordinator),
):
    ensure_request_storage()

    try:
        normalized_entries = []

        for entry in body.entries:
            request_id = str(UUID(str(entry.get("relief_request_id"))))
            amount = allocation_money(entry.get("proposed_allocation_usd"))

            if amount <= 0:
                raise HTTPException(
                    status_code=422,
                    detail="Every submitted allocation must be positive.",
                )

            score_value = entry.get("priority_score")
            score = (
                Decimal(str(score_value))
                if score_value is not None
                else None
            )

            if score is not None and not Decimal("0") <= score <= Decimal("100"):
                raise HTTPException(
                    status_code=422,
                    detail="Priority score must be between 0 and 100.",
                )

            normalized_entries.append({
                "relief_request_id": request_id,
                "allocated_amount": str(amount),
                "priority_score": str(score) if score is not None else None,
                "explanation": str(
                    entry.get("explanation") or "Coordinator-approved allocation."
                )[:2000],
            })

        if len({
            entry["relief_request_id"] for entry in normalized_entries
        }) != len(normalized_entries):
            raise HTTPException(
                status_code=422,
                detail="Duplicate relief requests are not allowed in one plan.",
            )

        total = allocation_money(
            sum(
                (
                    Decimal(entry["allocated_amount"])
                    for entry in normalized_entries
                ),
                Decimal("0"),
            )
        )

        if total > body.budget_usd:
            raise HTTPException(
                status_code=422,
                detail="Allocation total cannot exceed the submitted budget.",
            )

        result = supabase.rpc(
            "coordinator_approve_allocation_plan",
            {
                "p_campaign_id": str(body.campaign_id),
                "p_coordinator_id": coordinator["user_id"],
                "p_strategy": body.strategy,
                "p_budget_amount": str(body.budget_usd),
                "p_entries": normalized_entries,
            },
        ).execute()

        if not isinstance(result.data, dict):
            raise HTTPException(
                status_code=502,
                detail="Invalid allocation approval response.",
            )

        return result.data

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=409,
            detail=(
                "Allocation approval failed. Funding or request eligibility "
                "may have changed. Generate a fresh preview and try again."
            ),
        ) from None

# ============================================================
# ANCHORA INTELLIGENCE STUDIO — READ-ONLY ANALYTICS API
# ============================================================

ANALYTICS_SNAPSHOT_LIMIT = 5000


def _analytics_read(
    table_name: str,
    columns: str,
    order_column: str | None = None,
) -> list[dict]:
    """
    Read a bounded analytics snapshot from an approved table.
    Table names and columns are supplied only by this endpoint.
    """

    query = supabase.table(table_name).select(columns)

    if order_column:
        query = query.order(order_column, desc=True)

    result = query.limit(ANALYTICS_SNAPSHOT_LIMIT + 1).execute()
    rows = result.data or []

    if len(rows) > ANALYTICS_SNAPSHOT_LIMIT:
        raise HTTPException(
            status_code=503,
            detail=(
                f"The {table_name} dataset exceeds the analytics "
                "snapshot limit."
            ),
        )

    return rows


@app.get("/api/coordinator/analytics/datasets")
def coordinator_analytics_datasets(
    coordinator: dict = Depends(require_coordinator),
):
    """
    Read-only datasets for Anchora Intelligence Studio.
    Coordinator authentication is mandatory.
    """

    ensure_supabase()

    try:
        campaigns = _analytics_read(
            "campaigns",
            (
                "id,title,disaster_type,location,description,"
                "target_amount,currency_code,currency_status,"
                "status,created_at"
            ),
            "created_at",
        )

        payments = _analytics_read(
            "payments",
            (
                "id,campaign_id,amount,currency,status,is_sandbox,"
                "created_at,captured_at,converted_amount_usd,"
                "conversion_rate_to_usd,converted_at"
            ),
            "created_at",
        )

        relief_requests = _analytics_read(
            "relief_requests",
            (
                "id,campaign_id,title,description,location,"
                "people_affected,urgency,estimated_cost,status,"
                "created_at,currency_code,currency_status,"
                "estimated_cost_usd,conversion_rate_to_usd,"
                "converted_at"
            ),
            "created_at",
        )

        allocation_plans = _analytics_read(
            "allocation_plans",
            (
                "id,campaign_id,currency_code,strategy,status,"
                "budget_amount,allocated_total,unallocated_amount,"
                "created_by,approved_by,created_at,approved_at"
            ),
            "created_at",
        )

        allocation_entries = _analytics_read(
            "allocation_entries",
            (
                "id,plan_id,relief_request_id,currency_code,"
                "funding_gap_at_allocation,allocated_amount,"
                "priority_score,explanation,created_at"
            ),
            "created_at",
        )

        fulfillment_records = _analytics_read(
            "fulfillment_records",
            (
                "id,relief_request_id,description,"
                "planned_assistance,planned_quantity,unit,"
                "estimated_cost_inr,fulfilment_status,"
                "verified,created_at,updated_at"
            ),
            "created_at",
        )

        fulfillment_deliveries = _analytics_read(
            "fulfillment_deliveries",
            (
                "id,fulfillment_record_id,supersedes_delivery_id,"
                "assistance_delivered,quantity,unit,delivered_at,"
                "actual_cost_inr,status,recorded_by,created_at"
            ),
            "delivered_at",
        )

        return {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "read_only": True,
            "access_role": coordinator["role"],
            "datasets": {
                "campaigns": campaigns,
                "payments": payments,
                "relief_requests": relief_requests,
                "allocation_plans": allocation_plans,
                "allocation_entries": allocation_entries,
                "fulfillment_records": fulfillment_records,
                "fulfillment_deliveries": fulfillment_deliveries,
            },
            "counts": {
                "campaigns": len(campaigns),
                "payments": len(payments),
                "relief_requests": len(relief_requests),
                "allocation_plans": len(allocation_plans),
                "allocation_entries": len(allocation_entries),
                "fulfillment_records": len(fulfillment_records),
                "fulfillment_deliveries": len(fulfillment_deliveries),
            },
        }

    except HTTPException:
        raise

    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not load Anchora analytics datasets.",
        ) from None
