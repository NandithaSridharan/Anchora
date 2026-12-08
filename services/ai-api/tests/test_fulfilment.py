import sys
import threading
import unittest
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


COORDINATOR_ID = "10000000-0000-4000-8000-000000000001"
OTHER_USER_ID = "10000000-0000-4000-8000-000000000002"
CAMPAIGN_ID = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e"
APPROVED_REQUEST_ID = "80000000-0000-4000-8000-000000000001"
PENDING_REQUEST_ID = "80000000-0000-4000-8000-000000000002"
CREATED_AT = "2026-11-03T10:00:00+00:00"


def new_id():
    return str(uuid4())


class AuthResponse:
    status_code = 200

    @staticmethod
    def json():
        return {"id": COORDINATOR_ID, "email": "coordinator@example.test"}


class FakeStorageBucket:
    def __init__(self, database):
        self.database = database

    def upload(self, **kwargs):
        self.database.storage_uploads.append(kwargs)
        return {"Key": kwargs["path"]}


class FakeStorage:
    def __init__(self, database):
        self.database = database

    def from_(self, bucket_name):
        self.database.storage_bucket_names.append(bucket_name)
        return FakeStorageBucket(self.database)


class FakeSupabase:
    def __init__(self):
        self.lock = threading.Lock()
        self.requests = [
            {
                "id": APPROVED_REQUEST_ID,
                "campaign_id": CAMPAIGN_ID,
                "title": "Approved water request",
                "description": "Potable water",
                "location": "Chennai",
                "urgency": "high",
                "people_affected": 20,
                "estimated_cost": "5000.00",
                "status": "approved",
                "created_at": CREATED_AT,
            },
            {
                "id": PENDING_REQUEST_ID,
                "campaign_id": CAMPAIGN_ID,
                "title": "Pending food request",
                "description": "Food assistance",
                "location": "Chennai",
                "urgency": "medium",
                "people_affected": 10,
                "estimated_cost": "2000.00",
                "status": "pending",
                "created_at": CREATED_AT,
            },
        ]
        self.campaigns = [{"id": CAMPAIGN_ID, "title": "Flood Relief"}]
        self.fulfilments = []
        self.deliveries = []
        self.verifications = []
        self.fulfilment_ready = True
        self.rpc_calls = []
        self.table_calls = []
        self.delivery_counter = 0
        self.storage_uploads = []
        self.storage_bucket_names = []
        self.storage = FakeStorage(self)

    def table(self, name):
        self.table_calls.append(name)
        return FakeQuery(self, name)

    def rpc(self, name, params=None):
        self.rpc_calls.append((name, params or {}))
        return FakeRpc(self, name, params or {})


class FakeQuery:
    def __init__(self, database, table_name):
        self.database = database
        self.table_name = table_name
        self.filters = {}
        self.limit_count = None

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column, value):
        self.filters[column] = value
        return self

    def in_(self, column, values):
        self.filters[column] = set(values)
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, count):
        self.limit_count = count
        return self

    def execute(self):
        tables = {
            "relief_requests": self.database.requests,
            "campaigns": self.database.campaigns,
            "fulfillment_records": self.database.fulfilments,
            "fulfillment_deliveries": self.database.deliveries,
            "fulfillment_delivery_verifications": self.database.verifications,
        }
        rows = [
            row for row in tables[self.table_name]
            if all(
                row.get(key) in value if isinstance(value, set)
                else row.get(key) == value
                for key, value in self.filters.items()
            )
        ]
        if self.limit_count is not None:
            rows = rows[:self.limit_count]
        return SimpleNamespace(data=rows)


class FakeRpc:
    def __init__(self, database, name, params):
        self.database = database
        self.name = name
        self.params = params

    def execute(self):
        if self.name == "coordinator_fulfilment_ready":
            return SimpleNamespace(data=self.database.fulfilment_ready)
        if self.name == "coordinator_create_fulfilment":
            return SimpleNamespace(data=self.create_fulfilment())
        if self.name == "coordinator_record_fulfilment_delivery":
            with self.database.lock:
                return SimpleNamespace(data=self.record_delivery())
        if self.name == "coordinator_verify_fulfilment_delivery":
            with self.database.lock:
                return SimpleNamespace(data=self.verify_delivery())
        raise AssertionError(f"Unexpected RPC: {self.name}")

    def create_fulfilment(self):
        request = next(
            (row for row in self.database.requests
             if row["id"] == self.params["p_request_id"]),
            None,
        )
        if request is None:
            raise FakeDatabaseError("P0002")
        if request["status"] != "approved":
            raise FakeDatabaseError("P0001")
        if any(row["relief_request_id"] == request["id"] for row in self.database.fulfilments):
            raise FakeDatabaseError("P0003")
        row = {
            "id": new_id(),
            "relief_request_id": request["id"],
            "description": self.params["p_description"],
            "evidence_url": None,
            "verified": False,
            "created_by": self.params["p_created_by"],
            "planned_assistance": self.params["p_planned_assistance"],
            "planned_quantity": str(self.params["p_planned_quantity"]),
            "unit": self.params["p_unit"],
            "estimated_cost_inr": self.params["p_estimated_cost_inr"],
            "fulfilment_status": "planned",
            "created_at": CREATED_AT,
            "updated_at": CREATED_AT,
        }
        self.database.fulfilments.append(row)
        return {
            "id": row["id"],
            "request_id": row["relief_request_id"],
            "campaign_id": request["campaign_id"],
            "created_by": row["created_by"],
            "description": row["description"],
            "planned_assistance": row["planned_assistance"],
            "planned_quantity": row["planned_quantity"],
            "unit": row["unit"],
            "estimated_cost_inr": row["estimated_cost_inr"],
            "status": row["fulfilment_status"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def record_delivery(self):
        fulfilment = next(
            (row for row in self.database.fulfilments
             if row["id"] == self.params["p_fulfilment_id"]),
            None,
        )
        if fulfilment is None:
            raise FakeDatabaseError("P0002")
        if fulfilment["fulfilment_status"] == "legacy_unmapped":
            raise FakeDatabaseError("P0003")
        if fulfilment["fulfilment_status"] == "completed":
            raise FakeDatabaseError("P0001")
        if self.params["p_unit"].lower() != fulfilment["unit"].lower():
            raise FakeDatabaseError("22023")
        parent_id = self.params["p_supersedes_delivery_id"]
        if parent_id:
            parent = next((row for row in self.database.deliveries if row["id"] == parent_id), None)
            latest_disputed = max(
                (
                    row for row in self.database.deliveries
                    if row["fulfillment_record_id"] == fulfilment["id"]
                    and row["status"] == "disputed"
                    and row["supersedes_delivery_id"] is None
                    and not any(
                        child["supersedes_delivery_id"] == row["id"]
                        for child in self.database.deliveries
                    )
                ),
                key=lambda row: (row["created_at"], row["id"]),
                default=None,
            )
            if (
                parent is None
                or parent["fulfillment_record_id"] != fulfilment["id"]
                or parent["status"] != "disputed"
                or parent["supersedes_delivery_id"] is not None
                or parent is not latest_disputed
                or any(row["supersedes_delivery_id"] == parent_id for row in self.database.deliveries)
            ):
                raise FakeDatabaseError("P0001")
        current = [
            row for row in self.database.deliveries
            if row["fulfillment_record_id"] == fulfilment["id"]
            and row["status"] in ("pending_verification", "verified")
            and not any(child["supersedes_delivery_id"] == row["id"] for child in self.database.deliveries)
        ]
        used = sum((Decimal(row["quantity"]) for row in current), Decimal("0"))
        quantity = Decimal(self.params["p_quantity"])
        if used + quantity > Decimal(fulfilment["planned_quantity"]):
            raise FakeDatabaseError("22023")
        self.database.delivery_counter += 1
        row = {
            "id": new_id(),
            "fulfillment_record_id": fulfilment["id"],
            "supersedes_delivery_id": parent_id,
            "assistance_delivered": self.params["p_assistance_delivered"],
            "quantity": str(quantity),
            "unit": fulfilment["unit"],
            "delivered_at": self.params["p_delivered_at"],
            "actual_cost_inr": self.params["p_actual_cost_inr"],
            "notes": self.params["p_notes"],
            "evidence_reference": self.params["p_evidence_reference"],
            "recorded_by": self.params["p_recorded_by"],
            "status": "pending_verification",
            "created_at": f"2026-11-03T10:00:00.{self.database.delivery_counter:06d}+00:00",
        }
        self.database.deliveries.append(row)
        if any(item["status"] == "verified" for item in current):
            fulfilment["fulfilment_status"] = "partially_delivered"
        else:
            fulfilment["fulfilment_status"] = "in_progress"
        return {**row, "fulfilment_id": row["fulfillment_record_id"]}

    def verify_delivery(self):
        delivery = next(
            (row for row in self.database.deliveries
             if row["id"] == self.params["p_delivery_id"]),
            None,
        )
        if delivery is None:
            raise FakeDatabaseError("P0002")
        if delivery["status"] != "pending_verification":
            raise FakeDatabaseError("P0001")
        decision = self.params["p_decision"]
        verification = {
            "id": new_id(),
            "delivery_id": delivery["id"],
            "decision": decision,
            "verifier_id": self.params["p_verifier_id"],
            "notes": self.params["p_notes"],
            "evidence_reviewed": self.params["p_evidence_reviewed"],
            "decided_at": CREATED_AT,
        }
        self.database.verifications.append(verification)
        delivery["status"] = decision
        fulfilment = next(
            row for row in self.database.fulfilments
            if row["id"] == delivery["fulfillment_record_id"]
        )
        leaves = [
            row for row in self.database.deliveries
            if row["fulfillment_record_id"] == fulfilment["id"]
            and not any(child["supersedes_delivery_id"] == row["id"] for child in self.database.deliveries)
        ]
        verified = sum(
            (Decimal(row["quantity"]) for row in leaves if row["status"] == "verified"),
            Decimal("0"),
        )
        blocked = any(row["status"] in ("pending_verification", "disputed") for row in leaves)
        if verified >= Decimal(fulfilment["planned_quantity"]) and not blocked:
            fulfilment["fulfilment_status"] = "completed"
        elif verified > 0:
            fulfilment["fulfilment_status"] = "partially_delivered"
        else:
            fulfilment["fulfilment_status"] = "in_progress"
        return {
            "delivery_id": delivery["id"],
            "verification_id": verification["id"],
            "fulfilment_id": fulfilment["id"],
            "decision": decision,
            "verifier_id": verification["verifier_id"],
            "decided_at": CREATED_AT,
            "fulfilment_status": fulfilment["fulfilment_status"],
        }


class FakeDatabaseError(Exception):
    def __init__(self, code):
        self.code = code


class FulfilmentTests(unittest.TestCase):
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
        self.auth_patch = patch("main.httpx.get", return_value=AuthResponse())
        self.auth_patch.start()
        self.client = TestClient(main.app)

    def tearDown(self):
        self.auth_patch.stop()
        main.supabase = self.originals["supabase"]
        main.SUPABASE_URL = self.originals["url"]
        main.SUPABASE_SERVICE_ROLE_KEY = self.originals["key"]
        main.COORDINATOR_USER_IDS = self.originals["coordinators"]

    def headers(self):
        return {"Authorization": "Bearer verified-test-token"}

    def create_plan(self, request_id=APPROVED_REQUEST_ID, quantity="10"):
        return self.client.post(
            "/api/coordinator/fulfilments",
            headers=self.headers(),
            json={
                "request_id": request_id,
                "planned_assistance": "Clean water kits",
                "description": "Potable water assistance plan",
                "planned_quantity": quantity,
                "unit": "kits",
                "estimated_cost_inr": "1000.00",
                "created_by": OTHER_USER_ID,
            },
        )

    def record(self, fulfilment_id, quantity, **extra):
        return self.client.post(
            f"/api/coordinator/fulfilments/{fulfilment_id}/deliveries",
            headers=self.headers(),
            json={
                "assistance_delivered": "Water kits",
                "quantity": quantity,
                "unit": "kits",
                "delivered_at": "2026-11-03T10:00:00+05:30",
                "actual_cost_inr": "200.00",
                "evidence_reference": "storage://evidence/receipt-1",
                **extra,
            },
        )

    def verify(self, delivery_id, decision="verified", **extra):
        return self.client.post(
            f"/api/coordinator/deliveries/{delivery_id}/verification",
            headers=self.headers(),
            json={"decision": decision, **extra},
        )

    def upload_evidence(self, fulfilment_id, content=b"%PDF-1.7\nsample", content_type="application/pdf"):
        return self.client.post(
            f"/api/coordinator/fulfilments/{fulfilment_id}/evidence",
            headers=self.headers(),
            files={"file": ("receipt.pdf", content, content_type)},
        )

    def test_only_approved_requests_can_be_fulfilled(self):
        pending = self.create_plan(PENDING_REQUEST_ID)
        self.assertEqual(pending.status_code, 409)
        self.assertEqual(self.database.fulfilments, [])
        approved = self.create_plan()
        self.assertEqual(approved.status_code, 201, approved.text)

    def test_fulfilment_mutations_require_coordinator_auth(self):
        response = self.client.post(
            "/api/coordinator/fulfilments",
            json={
                "request_id": APPROVED_REQUEST_ID,
                "planned_assistance": "Water",
                "planned_quantity": "1",
                "unit": "kit",
            },
        )
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.database.fulfilments, [])

    def test_workflow_stays_unavailable_until_migration_readiness(self):
        self.database.fulfilment_ready = False
        response = self.client.get(
            "/api/coordinator/fulfilments",
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.database.fulfilments, [])

    @patch(
        "main.httpx.get",
        return_value=SimpleNamespace(
            status_code=200,
            json=lambda: {"id": OTHER_USER_ID, "email": "user@example.test"},
        ),
    )
    def test_non_coordinator_cannot_create_fulfilment(self, _auth_get):
        response = self.create_plan()
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.database.fulfilments, [])

    def test_invalid_request_reference_and_duplicate_plan_are_rejected(self):
        missing = self.create_plan("80000000-0000-4000-8000-000000000099")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(self.create_plan().status_code, 201)
        duplicate = self.create_plan()
        self.assertEqual(duplicate.status_code, 409)
        self.assertIn("Explicit adoption is not implemented", duplicate.json()["detail"])
        self.assertEqual(len(self.database.fulfilments), 1)

    def test_existing_legacy_record_is_preserved_and_not_adopted(self):
        legacy = {
            "id": new_id(),
            "relief_request_id": APPROVED_REQUEST_ID,
            "description": "Historical fulfilment description",
            "evidence_url": "https://example.test/legacy-evidence",
            "verified": True,
            "created_at": CREATED_AT,
            "planned_assistance": None,
            "planned_quantity": None,
            "unit": None,
            "estimated_cost_inr": None,
            "fulfilment_status": "legacy_unmapped",
            "created_by": None,
            "updated_at": CREATED_AT,
        }
        self.database.fulfilments.append(legacy)

        listing = self.client.get(
            "/api/coordinator/fulfilments",
            headers=self.headers(),
        )
        self.assertEqual(listing.status_code, 200, listing.text)
        legacy_item = listing.json()["items"][0]
        self.assertEqual(legacy_item["status"], "legacy_unmapped")
        self.assertEqual(legacy_item["legacy_description"], legacy["description"])
        self.assertEqual(legacy_item["legacy_evidence_url"], legacy["evidence_url"])
        self.assertTrue(legacy_item["legacy_verified"])

        duplicate = self.create_plan()
        self.assertEqual(duplicate.status_code, 409)
        self.assertIn("Explicit adoption is not implemented", duplicate.json()["detail"])

        delivery = self.record(legacy["id"], "1")
        self.assertEqual(delivery.status_code, 409)
        self.assertEqual(legacy["description"], "Historical fulfilment description")
        self.assertEqual(legacy["evidence_url"], "https://example.test/legacy-evidence")
        self.assertTrue(legacy["verified"])
        self.assertEqual(self.database.deliveries, [])
        self.assertEqual(self.database.verifications, [])

    def test_details_map_to_canonical_parent_without_overwriting_legacy_fields(self):
        plan = self.create_plan()
        self.assertEqual(plan.status_code, 201, plan.text)
        self.assertEqual(plan.json()["status"], "planned")
        details = self.client.get(
            f"/api/coordinator/fulfilments/{plan.json()['id']}",
            headers=self.headers(),
        )
        self.assertEqual(details.status_code, 200, details.text)
        self.assertEqual(details.json()["request_id"], APPROVED_REQUEST_ID)
        self.assertEqual(details.json()["campaign_id"], CAMPAIGN_ID)
        self.assertEqual(details.json()["description"], "Potable water")
        self.assertIsNone(details.json()["legacy_description"])
        self.assertEqual(
            self.database.fulfilments[0]["description"],
            "Potable water assistance plan",
        )
        self.assertIsNone(self.database.fulfilments[0]["evidence_url"])
        self.assertFalse(self.database.fulfilments[0]["verified"])
        self.assertIn("fulfillment_records", self.database.table_calls)
        self.assertNotIn("relief_fulfilments", self.database.table_calls)

    def test_evidence_upload_stores_private_random_path_and_returns_no_public_url(self):
        plan = self.create_plan()
        response = self.upload_evidence(plan.json()["id"])

        self.assertEqual(response.status_code, 201, response.text)
        result = response.json()
        self.assertEqual(
            set(result),
            {"evidence_reference", "filename", "content_type", "size"},
        )
        self.assertEqual(result["filename"], "receipt.pdf")
        self.assertEqual(result["content_type"], "application/pdf")
        self.assertEqual(result["size"], len(b"%PDF-1.7\nsample"))
        self.assertNotIn("url", result)
        self.assertNotIn("public_url", result)
        self.assertEqual(self.database.storage_bucket_names, ["fulfilment-evidence"])
        upload = self.database.storage_uploads[0]
        self.assertEqual(upload["file"], b"%PDF-1.7\nsample")
        self.assertEqual(upload["file_options"]["content-type"], "application/pdf")
        self.assertEqual(upload["file_options"]["upsert"], "false")
        self.assertRegex(
            upload["path"],
            rf"^{COORDINATOR_ID}/{plan.json()['id']}/[0-9a-f-]+\.pdf$",
        )

    def test_evidence_upload_validates_type_signature_size_and_parent_state(self):
        plan = self.create_plan()
        fulfilment_id = plan.json()["id"]

        bad_type = self.upload_evidence(
            fulfilment_id,
            content=b"%PDF-1.7\nsample",
            content_type="text/plain",
        )
        bad_signature = self.upload_evidence(
            fulfilment_id,
            content=b"not a pdf",
            content_type="application/pdf",
        )
        oversized = self.upload_evidence(
            fulfilment_id,
            content=b"%PDF-" + b"x" * main.MAX_EVIDENCE_SIZE,
        )
        missing_parent = self.upload_evidence(new_id())

        self.assertEqual(bad_type.status_code, 400)
        self.assertEqual(bad_signature.status_code, 400)
        self.assertEqual(oversized.status_code, 413)
        self.assertEqual(missing_parent.status_code, 404)
        self.assertEqual(self.database.storage_uploads, [])

    def test_evidence_upload_rejects_legacy_and_requires_coordinator_auth(self):
        legacy = {
            "id": new_id(),
            "relief_request_id": APPROVED_REQUEST_ID,
            "description": "Historical",
            "evidence_url": "https://example.test/legacy",
            "verified": True,
            "created_at": CREATED_AT,
            "planned_assistance": None,
            "planned_quantity": None,
            "unit": None,
            "estimated_cost_inr": None,
            "fulfilment_status": "legacy_unmapped",
            "created_by": None,
            "updated_at": CREATED_AT,
        }
        self.database.fulfilments.append(legacy)
        rejected = self.upload_evidence(legacy["id"])
        unauthenticated = self.client.post(
            f"/api/coordinator/fulfilments/{legacy['id']}/evidence",
            files={"file": ("receipt.pdf", b"%PDF-1.7\nsample", "application/pdf")},
        )

        self.assertEqual(rejected.status_code, 409)
        self.assertEqual(unauthenticated.status_code, 401)
        self.assertEqual(self.database.storage_uploads, [])

    def test_migration_defines_canonical_schema_and_fails_readiness_on_incomplete_contract(self):
        migration_path = (
            Path(__file__).resolve().parents[1]
            / "migrations"
            / "202611030003_canonical_fulfilment_workflow.sql"
        )
        migration = migration_path.read_text(encoding="utf-8")
        self.assertIn("public.fulfillment_records", migration)
        self.assertIn("public.fulfillment_deliveries", migration)
        self.assertIn("public.fulfillment_delivery_verifications", migration)
        self.assertNotIn("CREATE TABLE public.relief_fulfilments", migration)
        self.assertIn("Competing public.relief_fulfilments schema detected", migration)
        self.assertIn("fulfillment_records_one_per_request", migration)
        self.assertIn("fulfillment_deliveries_supersedes_parent_fk", migration)
        self.assertIn("search_path = ''", migration)
        self.assertIn("public.coordinator_fulfilment_ready() IS DISTINCT FROM true", migration)
        self.assertIn("fulfilment_status = 'legacy_unmapped'", migration)
        self.assertNotIn("SET verified", migration)
        self.assertNotIn("SET evidence_url", migration)

        active_migrations = list(
            (migration_path.parent).glob("*.sql")
        )
        active_names = {path.name for path in active_migrations}
        self.assertIn(migration_path.name, active_names)
        self.assertFalse(any(name.startswith("202611030002") for name in active_names))

    def test_rpc_call_contracts_and_json_shapes(self):
        readiness = self.client.get(
            "/api/coordinator/fulfilment/readiness",
            headers=self.headers(),
        )
        self.assertEqual(readiness.json(), {"available": True})
        ready_calls = [
            call for call in self.database.rpc_calls
            if call[0] == "coordinator_fulfilment_ready"
        ]
        self.assertEqual(ready_calls[-1][1], {})

        plan = self.create_plan()
        self.assertEqual(plan.status_code, 201, plan.text)
        self.assertEqual(
            set(plan.json()),
            {
                "id", "request_id", "campaign_id", "created_by",
                "description", "planned_assistance", "planned_quantity", "unit",
                "estimated_cost_inr", "status", "created_at", "updated_at",
            },
        )
        create_call = next(
            call for call in reversed(self.database.rpc_calls)
            if call[0] == "coordinator_create_fulfilment"
        )
        self.assertEqual(
            set(create_call[1]),
            {
                "p_request_id", "p_created_by", "p_planned_assistance",
                "p_description", "p_planned_quantity", "p_unit",
                "p_estimated_cost_inr",
            },
        )
        self.assertEqual(create_call[1]["p_created_by"], COORDINATOR_ID)

        delivery = self.record(plan.json()["id"], "2")
        self.assertEqual(delivery.status_code, 201, delivery.text)
        self.assertEqual(delivery.json()["fulfilment_id"], plan.json()["id"])
        self.assertEqual(delivery.json()["status"], "pending_verification")
        delivery_call = next(
            call for call in reversed(self.database.rpc_calls)
            if call[0] == "coordinator_record_fulfilment_delivery"
        )
        self.assertEqual(
            set(delivery_call[1]),
            {
                "p_fulfilment_id", "p_recorded_by", "p_assistance_delivered",
                "p_quantity", "p_unit", "p_delivered_at", "p_actual_cost_inr",
                "p_notes", "p_evidence_reference", "p_supersedes_delivery_id",
            },
        )
        self.assertEqual(delivery_call[1]["p_recorded_by"], COORDINATOR_ID)

        verification = self.verify(delivery.json()["id"])
        self.assertEqual(verification.status_code, 200, verification.text)
        self.assertEqual(
            set(verification.json()),
            {
                "delivery_id", "verification_id", "fulfilment_id", "decision",
                "verifier_id", "decided_at", "fulfilment_status",
            },
        )
        verify_call = next(
            call for call in reversed(self.database.rpc_calls)
            if call[0] == "coordinator_verify_fulfilment_delivery"
        )
        self.assertEqual(
            set(verify_call[1]),
            {
                "p_delivery_id", "p_verifier_id", "p_decision",
                "p_notes", "p_evidence_reviewed",
            },
        )
        self.assertEqual(verify_call[1]["p_verifier_id"], COORDINATOR_ID)

    def test_awaiting_fulfilment_filter_returns_approved_requests_not_activity_rows(self):
        response = self.client.get(
            "/api/coordinator/fulfilments?status=awaiting_fulfilment&page_size=1",
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["total"], 1)
        self.assertEqual(response.json()["items"], [])
        self.assertEqual(len(response.json()["awaiting_fulfilment"]), 1)
        self.assertEqual(
            response.json()["awaiting_fulfilment"][0]["status"],
            "awaiting_fulfilment",
        )

    def test_partial_delivery_and_actual_cost_are_separate(self):
        plan = self.create_plan()
        fulfilment_id = plan.json()["id"]
        delivery = self.record(fulfilment_id, "4")
        self.assertEqual(delivery.status_code, 201, delivery.text)
        self.assertEqual(delivery.json()["status"], "pending_verification")
        self.assertEqual(delivery.json()["actual_cost_inr"], "200.00")
        self.assertEqual(self.database.fulfilments[0]["estimated_cost_inr"], "1000.00")
        self.assertEqual(self.database.fulfilments[0]["created_by"], COORDINATOR_ID)
        self.assertEqual(self.database.fulfilments[0]["fulfilment_status"], "in_progress")
        listing = self.client.get(
            "/api/coordinator/fulfilments?campaign_id=" + CAMPAIGN_ID,
            headers=self.headers(),
        )
        row = listing.json()["items"][0]
        self.assertEqual(row["submitted_delivery_quantity"], "4")
        self.assertEqual(row["remaining_quantity"], "6")
        self.assertEqual(row["actual_cost_inr"], "200.00")

    def test_delivery_quantity_cannot_exceed_planned_cap(self):
        plan = self.create_plan(quantity="5")
        fulfilment_id = plan.json()["id"]
        allowed = self.record(fulfilment_id, "4")
        too_much = self.record(fulfilment_id, "2")
        self.assertEqual(allowed.status_code, 201)
        self.assertEqual(too_much.status_code, 422)

    def test_delivery_is_not_verified_until_explicit_authorized_decision(self):
        plan = self.create_plan(quantity="2")
        delivery = self.record(plan.json()["id"], "2")
        self.assertEqual(delivery.json()["status"], "pending_verification")
        unauthorized = self.client.post(
            f"/api/coordinator/deliveries/{delivery.json()['id']}/verification",
            json={"decision": "verified"},
        )
        self.assertEqual(unauthorized.status_code, 401)
        self.assertEqual(self.database.deliveries[0]["status"], "pending_verification")
        verified = self.verify(delivery.json()["id"])
        self.assertEqual(verified.status_code, 200, verified.text)
        self.assertEqual(verified.json()["fulfilment_status"], "completed")
        self.assertEqual(self.database.requests[0]["status"], "approved")
        repeated = self.verify(delivery.json()["id"])
        self.assertEqual(repeated.status_code, 409)
        self.assertEqual(len(self.database.verifications), 1)

    def test_verification_uses_authenticated_actor_not_client_identity(self):
        plan = self.create_plan(quantity="1")
        delivery = self.record(plan.json()["id"], "1")
        response = self.client.post(
            f"/api/coordinator/deliveries/{delivery.json()['id']}/verification",
            headers=self.headers(),
            json={"decision": "verified", "verifier_id": OTHER_USER_ID},
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["verifier_id"], COORDINATOR_ID)
        self.assertEqual(self.database.verifications[0]["verifier_id"], COORDINATOR_ID)

    def test_delivery_unit_must_match_plan_and_actor_is_server_derived(self):
        plan = self.create_plan()
        mismatched = self.record(
            plan.json()["id"],
            "1",
            unit="litres",
            recorded_by=OTHER_USER_ID,
        )
        self.assertEqual(mismatched.status_code, 422)
        self.assertEqual(self.database.deliveries, [])
        accepted = self.record(
            plan.json()["id"],
            "1",
            recorded_by=OTHER_USER_ID,
        )
        self.assertEqual(accepted.status_code, 201, accepted.text)
        record_call = next(
            call for call in reversed(self.database.rpc_calls)
            if call[0] == "coordinator_record_fulfilment_delivery"
        )
        self.assertEqual(record_call[1]["p_recorded_by"], COORDINATOR_ID)

    def test_dispute_requires_reason_and_correction_preserves_history(self):
        plan = self.create_plan(quantity="5")
        delivery = self.record(plan.json()["id"], "5")
        missing_reason = self.verify(delivery.json()["id"], "disputed", notes=" ")
        self.assertEqual(missing_reason.status_code, 422)
        disputed = self.verify(
            delivery.json()["id"],
            "disputed",
            notes="Quantity mismatch",
            evidence_reviewed="photo-1",
        )
        self.assertEqual(disputed.status_code, 200)
        correction = self.record(
            plan.json()["id"],
            "5",
            supersedes_delivery_id=delivery.json()["id"],
            evidence_reference="storage://evidence/corrected",
        )
        self.assertEqual(correction.status_code, 201, correction.text)
        self.assertEqual(len(self.database.verifications), 1)
        self.assertEqual(self.database.verifications[0]["notes"], "Quantity mismatch")
        detail = self.client.get(
            f"/api/coordinator/fulfilments/{plan.json()['id']}",
            headers=self.headers(),
        )
        history = {
            row["id"]: row
            for row in detail.json()["deliveries"]
        }
        self.assertEqual(
            history[delivery.json()["id"]]["verification_history"][0]["decision"],
            "disputed",
        )
        self.assertEqual(
            history[correction.json()["id"]]["status"],
            "pending_verification",
        )

    def test_disputed_delivery_cannot_be_corrected_under_another_parent_or_twice(self):
        other_request_id = "80000000-0000-4000-8000-000000000003"
        self.database.requests.append({
            "id": other_request_id,
            "campaign_id": CAMPAIGN_ID,
            "title": "Second approved request",
            "description": "Second request",
            "location": "Chennai",
            "urgency": "medium",
            "people_affected": 5,
            "estimated_cost": "1000.00",
            "status": "approved",
            "created_at": CREATED_AT,
        })
        first_plan = self.create_plan(quantity="5")
        second_plan = self.create_plan(other_request_id, quantity="5")
        first_delivery = self.record(first_plan.json()["id"], "5")
        self.verify(
            first_delivery.json()["id"],
            "disputed",
            notes="Incorrect quantity",
        )

        cross_parent = self.record(
            second_plan.json()["id"],
            "5",
            supersedes_delivery_id=first_delivery.json()["id"],
        )
        self.assertEqual(cross_parent.status_code, 409)
        self.assertEqual(len(self.database.deliveries), 1)

        corrected = self.record(
            first_plan.json()["id"],
            "5",
            supersedes_delivery_id=first_delivery.json()["id"],
        )
        self.assertEqual(corrected.status_code, 201, corrected.text)
        duplicate_correction = self.record(
            first_plan.json()["id"],
            "5",
            supersedes_delivery_id=first_delivery.json()["id"],
        )
        self.assertEqual(duplicate_correction.status_code, 409)
        self.assertEqual(len(self.database.deliveries), 2)

    def test_only_latest_disputed_original_delivery_can_be_corrected_once(self):
        plan = self.create_plan(quantity="10")
        earlier = self.record(plan.json()["id"], "2")
        latest = self.record(plan.json()["id"], "2")
        self.verify(earlier.json()["id"], "disputed", notes="First discrepancy")
        self.verify(latest.json()["id"], "disputed", notes="Second discrepancy")

        old_correction = self.record(
            plan.json()["id"],
            "2",
            supersedes_delivery_id=earlier.json()["id"],
        )
        self.assertEqual(old_correction.status_code, 409)

        correction = self.record(
            plan.json()["id"],
            "2",
            supersedes_delivery_id=latest.json()["id"],
        )
        self.assertEqual(correction.status_code, 201, correction.text)
        self.verify(correction.json()["id"], "disputed", notes="Correction still disputed")
        correction_of_correction = self.record(
            plan.json()["id"],
            "2",
            supersedes_delivery_id=correction.json()["id"],
        )
        self.assertEqual(correction_of_correction.status_code, 409)

    def test_completion_waits_for_all_submitted_deliveries_to_be_verified(self):
        plan = self.create_plan(quantity="10")
        first = self.record(plan.json()["id"], "5")
        second = self.record(plan.json()["id"], "5")
        self.assertEqual(self.verify(first.json()["id"]).json()["fulfilment_status"], "partially_delivered")
        self.assertEqual(self.database.fulfilments[0]["fulfilment_status"], "partially_delivered")
        complete = self.verify(second.json()["id"])
        self.assertEqual(complete.json()["fulfilment_status"], "completed")
        self.assertEqual(self.database.fulfilments[0]["fulfilment_status"], "completed")

    def test_concurrent_delivery_submissions_are_capped_by_locked_plan(self):
        plan = self.create_plan(quantity="5")
        fulfilment_id = plan.json()["id"]
        statuses = []
        barrier = threading.Barrier(2)

        def submit():
            barrier.wait()
            statuses.append(self.record(fulfilment_id, "3").status_code)

        workers = [threading.Thread(target=submit) for _ in range(2)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join()
        self.assertCountEqual(statuses, [201, 422])
        self.assertEqual(
            sum(Decimal(row["quantity"]) for row in self.database.deliveries),
            Decimal("3"),
        )

    def test_fulfilment_storage_error_mapping_fails_closed(self):
        expected = {
            "P0002": 404,
            "P0001": 409,
            "23505": 409,
            "P0003": 409,
            "22023": 422,
            "42703": 503,
            "42804": 503,
            "42883": 503,
            "42P01": 503,
            "PGRST202": 503,
            "PGRST204": 503,
            "PGRST205": 503,
            "XX000": 502,
        }
        for code, status_code in expected.items():
            with self.subTest(code=code):
                self.assertEqual(
                    main.fulfilment_storage_error(FakeDatabaseError(code)).status_code,
                    status_code,
                )


if __name__ == "__main__":
    unittest.main()
