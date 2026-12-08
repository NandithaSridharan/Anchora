BEGIN;

DO $$
DECLARE
    duplicate_requests text;
    orphan_requests text;
    existing_request_fk boolean;
    request_id_type text;
    request_campaign_id_type text;
    fulfillment_request_id_type text;
    record_id_type text;
    request_status_type text;
    user_id_type text;
BEGIN
    IF to_regclass('public.fulfillment_records') IS NULL
       OR to_regclass('public.relief_requests') IS NULL THEN
        RAISE EXCEPTION
            'Canonical fulfilment migration requires public.fulfillment_records and public.relief_requests. No changes applied.';
    END IF;
    IF to_regclass('public.relief_fulfilments') IS NOT NULL THEN
        RAISE EXCEPTION
            'Competing public.relief_fulfilments schema detected. No changes applied; inspect its migration history and data before proceeding. Do not drop or merge it automatically.';
    END IF;

    SELECT data_type INTO record_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'fulfillment_records'
      AND column_name = 'id';
    SELECT data_type INTO request_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'relief_requests'
      AND column_name = 'id';
    SELECT data_type INTO request_status_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'relief_requests'
      AND column_name = 'status';
    SELECT data_type INTO request_campaign_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'relief_requests'
      AND column_name = 'campaign_id';
    SELECT data_type INTO fulfillment_request_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'fulfillment_records'
      AND column_name = 'relief_request_id';
    SELECT data_type INTO user_id_type
    FROM information_schema.columns
    WHERE table_schema = 'auth'
      AND table_name = 'users'
      AND column_name = 'id';

    IF record_id_type IS DISTINCT FROM 'uuid'
       OR request_id_type IS DISTINCT FROM 'uuid'
       OR fulfillment_request_id_type IS DISTINCT FROM 'uuid'
       OR request_campaign_id_type IS DISTINCT FROM 'uuid'
       OR request_status_type IS NULL
       OR request_status_type NOT IN ('text', 'character varying')
       OR user_id_type IS DISTINCT FROM 'uuid' THEN
        RAISE EXCEPTION
            'Expected UUID fulfilment/request/campaign/Auth IDs and textual relief_requests.status. No changes applied.';
    END IF;

    SELECT string_agg(relief_request_id::text, ', ' ORDER BY relief_request_id::text)
    INTO duplicate_requests
    FROM (
        SELECT relief_request_id
        FROM public.fulfillment_records
        WHERE relief_request_id IS NOT NULL
        GROUP BY relief_request_id
        HAVING count(*) > 1
    ) AS duplicates;

    IF duplicate_requests IS NOT NULL THEN
        RAISE EXCEPTION
            'Duplicate fulfillment_records exist for relief_request_id(s): %. No rows were changed. Resolve duplicates through an explicit reviewed data plan, then rerun this migration.',
            duplicate_requests;
    END IF;

    SELECT string_agg(fr.id::text, ', ' ORDER BY fr.id::text)
    INTO orphan_requests
    FROM public.fulfillment_records AS fr
    LEFT JOIN public.relief_requests AS rr
      ON rr.id = fr.relief_request_id
    WHERE fr.relief_request_id IS NOT NULL
      AND rr.id IS NULL;

    IF orphan_requests IS NOT NULL THEN
        RAISE EXCEPTION
            'fulfillment_records contain orphan request references for record ID(s): %. No rows were changed.',
            orphan_requests;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS a
          ON a.attrelid = c.conrelid
         AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.contype = 'f'
          AND a.attname = 'relief_request_id'
          AND c.confrelid = 'public.relief_requests'::regclass
    ) INTO existing_request_fk;

    IF NOT existing_request_fk AND EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS a
          ON a.attrelid = c.conrelid
         AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.contype = 'f'
          AND a.attname = 'relief_request_id'
    ) THEN
        RAISE EXCEPTION
            'fulfillment_records.relief_request_id has a foreign key to an unexpected target. Review it before applying this migration.';
    END IF;
END;
$$;

ALTER TABLE public.fulfillment_records
    ADD COLUMN IF NOT EXISTS planned_assistance text,
    ADD COLUMN IF NOT EXISTS planned_quantity numeric(14, 3),
    ADD COLUMN IF NOT EXISTS unit text,
    ADD COLUMN IF NOT EXISTS estimated_cost_inr numeric(14, 2),
    ADD COLUMN IF NOT EXISTS fulfilment_status text NOT NULL DEFAULT 'legacy_unmapped',
    ADD COLUMN IF NOT EXISTS created_by uuid,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.fulfillment_records
    ALTER COLUMN fulfilment_status SET DEFAULT 'legacy_unmapped',
    ALTER COLUMN fulfilment_status SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS a
          ON a.attrelid = c.conrelid
         AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.contype = 'f'
          AND a.attname = 'relief_request_id'
          AND c.confrelid = 'public.relief_requests'::regclass
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_request_fk
            FOREIGN KEY (relief_request_id)
            REFERENCES public.relief_requests(id)
            ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_created_by_fk'
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_created_by_fk
            FOREIGN KEY (created_by)
            REFERENCES auth.users(id)
            ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_planned_assistance_check'
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_planned_assistance_check
            CHECK (planned_assistance IS NULL OR length(btrim(planned_assistance)) > 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_planned_quantity_check'
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_planned_quantity_check
            CHECK (planned_quantity IS NULL OR planned_quantity > 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_unit_check'
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_unit_check
            CHECK (unit IS NULL OR length(btrim(unit)) > 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_estimated_cost_check'
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_estimated_cost_check
            CHECK (estimated_cost_inr IS NULL OR estimated_cost_inr >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_status_check'
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_status_check
            CHECK (fulfilment_status IN (
                'legacy_unmapped', 'planned', 'in_progress',
                'partially_delivered', 'completed'
            ));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_plan_status_check'
    ) THEN
        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_plan_status_check
            CHECK (
                fulfilment_status = 'legacy_unmapped'
                OR (
                    planned_assistance IS NOT NULL
                    AND planned_quantity IS NOT NULL
                    AND unit IS NOT NULL
                )
            );
    END IF;
END;
$$;

UPDATE public.fulfillment_records
SET fulfilment_status = 'legacy_unmapped'
WHERE created_by IS NULL
   OR planned_assistance IS NULL
   OR planned_quantity IS NULL
   OR unit IS NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_records'::regclass
          AND conname = 'fulfillment_records_one_per_request'
          AND contype = 'u'
          AND convalidated
    ) THEN
        IF to_regclass('public.fulfillment_records_one_per_request_idx') IS NOT NULL THEN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_index AS i
                JOIN pg_class AS idx ON idx.oid = i.indexrelid
                WHERE i.indrelid = 'public.fulfillment_records'::regclass
                  AND idx.relname = 'fulfillment_records_one_per_request_idx'
                  AND i.indisunique
                  AND i.indisvalid
                  AND i.indnkeyatts = 1
                  AND pg_get_indexdef(i.indexrelid, 1, true) = 'relief_request_id'
            ) THEN
                RAISE EXCEPTION
                    'Index fulfillment_records_one_per_request_idx exists with an unexpected definition; review it before continuing.';
            END IF;
            DROP INDEX public.fulfillment_records_one_per_request_idx;
        END IF;

        ALTER TABLE public.fulfillment_records
            ADD CONSTRAINT fulfillment_records_one_per_request
            UNIQUE (relief_request_id);
    END IF;
END;
$$;
CREATE INDEX IF NOT EXISTS fulfillment_records_status_created_idx
    ON public.fulfillment_records (fulfilment_status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.fulfillment_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    fulfillment_record_id uuid NOT NULL
        REFERENCES public.fulfillment_records(id) ON DELETE RESTRICT,
    supersedes_delivery_id uuid
        REFERENCES public.fulfillment_deliveries(id) ON DELETE RESTRICT,
    assistance_delivered text NOT NULL
        CHECK (length(btrim(assistance_delivered)) > 0),
    quantity numeric(14, 3) NOT NULL CHECK (quantity > 0),
    unit text NOT NULL CHECK (length(btrim(unit)) > 0),
    delivered_at timestamptz NOT NULL,
    actual_cost_inr numeric(14, 2)
        CHECK (actual_cost_inr IS NULL OR actual_cost_inr >= 0),
    notes text,
    evidence_reference text,
    recorded_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    status text NOT NULL DEFAULT 'pending_verification'
        CHECK (status IN ('pending_verification', 'verified', 'disputed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fulfillment_delivery_one_correction
        UNIQUE (supersedes_delivery_id)
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_deliveries'::regclass
          AND conname = 'fulfillment_deliveries_id_parent_key'
          AND contype = 'u'
    ) THEN
        ALTER TABLE public.fulfillment_deliveries
            ADD CONSTRAINT fulfillment_deliveries_id_parent_key
            UNIQUE (id, fulfillment_record_id);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.fulfillment_deliveries'::regclass
          AND conname = 'fulfillment_deliveries_supersedes_parent_fk'
          AND contype = 'f'
    ) THEN
        ALTER TABLE public.fulfillment_deliveries
            ADD CONSTRAINT fulfillment_deliveries_supersedes_parent_fk
            FOREIGN KEY (supersedes_delivery_id, fulfillment_record_id)
            REFERENCES public.fulfillment_deliveries (id, fulfillment_record_id)
            ON DELETE RESTRICT;
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS fulfillment_deliveries_record_status_idx
    ON public.fulfillment_deliveries
       (fulfillment_record_id, status, delivered_at DESC);

CREATE TABLE IF NOT EXISTS public.fulfillment_delivery_verifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    delivery_id uuid NOT NULL
        REFERENCES public.fulfillment_deliveries(id) ON DELETE RESTRICT,
    decision text NOT NULL CHECK (decision IN ('verified', 'disputed')),
    verifier_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    notes text,
    evidence_reviewed text,
    decided_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fulfillment_verification_dispute_reason_check
        CHECK (
            decision <> 'disputed'
            OR (notes IS NOT NULL AND length(btrim(notes)) > 0)
        ),
    CONSTRAINT fulfillment_one_initial_verification UNIQUE (delivery_id)
);

CREATE INDEX IF NOT EXISTS fulfillment_verifications_decided_at_idx
    ON public.fulfillment_delivery_verifications (decided_at DESC);

ALTER TABLE public.fulfillment_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_delivery_verifications ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
    ON TABLE public.fulfillment_records FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.fulfillment_deliveries,
    public.fulfillment_delivery_verifications
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.fulfillment_records,
    public.fulfillment_deliveries,
    public.fulfillment_delivery_verifications TO service_role;

CREATE OR REPLACE FUNCTION public.coordinator_create_fulfilment(
    p_request_id uuid,
    p_created_by uuid,
    p_planned_assistance text,
    p_planned_quantity numeric,
    p_unit text,
    p_estimated_cost_inr numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    request_row record;
    record_row public.fulfillment_records%ROWTYPE;
BEGIN
    IF p_request_id IS NULL OR p_created_by IS NULL
       OR nullif(btrim(p_planned_assistance), '') IS NULL
       OR p_planned_quantity IS NULL OR p_planned_quantity <= 0
       OR nullif(btrim(p_unit), '') IS NULL
       OR (p_estimated_cost_inr IS NOT NULL AND p_estimated_cost_inr < 0) THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'Valid fulfilment details and coordinator identity are required.';
    END IF;

    SELECT r.id, r.campaign_id, r.status
    INTO request_row
    FROM public.relief_requests AS r
    WHERE r.id = p_request_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'Relief request not found.';
    END IF;
    IF request_row.status IS DISTINCT FROM 'approved' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001',
            MESSAGE = 'Only approved requests can enter fulfilment.';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.fulfillment_records AS existing
        WHERE existing.relief_request_id = p_request_id
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0003',
            MESSAGE = 'A legacy fulfilment record already exists; explicit adoption is not implemented.';
    END IF;

    INSERT INTO public.fulfillment_records (
        relief_request_id, planned_assistance, planned_quantity,
        unit, estimated_cost_inr, fulfilment_status, created_by, updated_at
    )
    VALUES (
        p_request_id, btrim(p_planned_assistance),
        p_planned_quantity, btrim(p_unit), p_estimated_cost_inr, 'planned',
        p_created_by, now()
    )
    RETURNING * INTO record_row;

    RETURN jsonb_build_object(
        'id', record_row.id,
        'request_id', record_row.relief_request_id,
        'campaign_id', request_row.campaign_id,
        'created_by', record_row.created_by,
        'planned_assistance', record_row.planned_assistance,
        'planned_quantity', record_row.planned_quantity,
        'unit', record_row.unit,
        'estimated_cost_inr', record_row.estimated_cost_inr,
        'status', record_row.fulfilment_status,
        'created_at', record_row.created_at,
        'updated_at', record_row.updated_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.coordinator_record_fulfilment_delivery(
    p_fulfilment_id uuid,
    p_recorded_by uuid,
    p_assistance_delivered text,
    p_quantity numeric,
    p_unit text,
    p_delivered_at timestamptz,
    p_actual_cost_inr numeric,
    p_notes text,
    p_evidence_reference text,
    p_supersedes_delivery_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    record_row public.fulfillment_records%ROWTYPE;
    previous_row public.fulfillment_deliveries%ROWTYPE;
    delivery_row public.fulfillment_deliveries%ROWTYPE;
    used_quantity numeric(14, 3);
    verified_quantity numeric(14, 3);
BEGIN
    IF p_fulfilment_id IS NULL OR p_recorded_by IS NULL
       OR nullif(btrim(p_assistance_delivered), '') IS NULL
       OR p_quantity IS NULL OR p_quantity <= 0
       OR nullif(btrim(p_unit), '') IS NULL
       OR p_delivered_at IS NULL
       OR (p_actual_cost_inr IS NOT NULL AND p_actual_cost_inr < 0) THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'Valid delivery details and coordinator identity are required.';
    END IF;

    SELECT * INTO record_row
    FROM public.fulfillment_records
    WHERE id = p_fulfilment_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'Fulfilment record not found.';
    END IF;
    IF record_row.fulfilment_status = 'legacy_unmapped'
       OR record_row.planned_assistance IS NULL
       OR record_row.planned_quantity IS NULL
       OR record_row.unit IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0003',
            MESSAGE = 'Legacy fulfilment has no explicit plan; adoption is not implemented.';
    END IF;
    IF record_row.fulfilment_status = 'completed' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001',
            MESSAGE = 'Completed fulfilments cannot accept deliveries.';
    END IF;
    IF lower(btrim(p_unit)) <> lower(record_row.unit) THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'Delivery unit must match the planned fulfilment unit.';
    END IF;

    IF p_supersedes_delivery_id IS NOT NULL THEN
        SELECT * INTO previous_row
        FROM public.fulfillment_deliveries
        WHERE id = p_supersedes_delivery_id
        FOR UPDATE;
        IF NOT FOUND
           OR previous_row.fulfillment_record_id <> p_fulfilment_id
           OR previous_row.status <> 'disputed'
           OR previous_row.supersedes_delivery_id IS NOT NULL
           OR EXISTS (
               SELECT 1
               FROM public.fulfillment_deliveries AS child
               WHERE child.supersedes_delivery_id = p_supersedes_delivery_id
           )
           OR p_supersedes_delivery_id IS DISTINCT FROM (
               SELECT disputed.id
               FROM public.fulfillment_deliveries AS disputed
               WHERE disputed.fulfillment_record_id = p_fulfilment_id
                 AND disputed.status = 'disputed'
                 AND disputed.supersedes_delivery_id IS NULL
                 AND NOT EXISTS (
                     SELECT 1
                     FROM public.fulfillment_deliveries AS child
                     WHERE child.supersedes_delivery_id = disputed.id
                 )
               ORDER BY disputed.created_at DESC, disputed.id DESC
               LIMIT 1
           ) THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001',
                MESSAGE = 'Only the latest disputed original delivery for this fulfilment can be corrected once.';
        END IF;
    END IF;

    SELECT coalesce(sum(d.quantity), 0)
    INTO used_quantity
    FROM public.fulfillment_deliveries AS d
    WHERE d.fulfillment_record_id = p_fulfilment_id
      AND d.status IN ('pending_verification', 'verified')
      AND NOT EXISTS (
          SELECT 1
          FROM public.fulfillment_deliveries AS child
          WHERE child.supersedes_delivery_id = d.id
      );
    IF used_quantity + p_quantity > record_row.planned_quantity THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'Delivery quantity exceeds the remaining planned quantity.';
    END IF;

    INSERT INTO public.fulfillment_deliveries (
        fulfillment_record_id, supersedes_delivery_id, assistance_delivered,
        quantity, unit, delivered_at, actual_cost_inr, notes,
        evidence_reference, recorded_by
    )
    VALUES (
        p_fulfilment_id, p_supersedes_delivery_id,
        btrim(p_assistance_delivered), p_quantity, record_row.unit,
        p_delivered_at, p_actual_cost_inr, nullif(btrim(p_notes), ''),
        nullif(btrim(p_evidence_reference), ''), p_recorded_by
    )
    RETURNING * INTO delivery_row;

    SELECT coalesce(sum(d.quantity), 0)
    INTO verified_quantity
    FROM public.fulfillment_deliveries AS d
    WHERE d.fulfillment_record_id = p_fulfilment_id
      AND d.status = 'verified'
      AND NOT EXISTS (
          SELECT 1
          FROM public.fulfillment_deliveries AS child
          WHERE child.supersedes_delivery_id = d.id
      );
    UPDATE public.fulfillment_records
    SET fulfilment_status = CASE
            WHEN verified_quantity > 0 THEN 'partially_delivered'
            ELSE 'in_progress'
        END,
        updated_at = now()
    WHERE id = p_fulfilment_id;

    RETURN jsonb_build_object(
        'id', delivery_row.id,
        'fulfilment_id', delivery_row.fulfillment_record_id,
        'supersedes_delivery_id', delivery_row.supersedes_delivery_id,
        'assistance_delivered', delivery_row.assistance_delivered,
        'quantity', delivery_row.quantity,
        'unit', delivery_row.unit,
        'delivered_at', delivery_row.delivered_at,
        'actual_cost_inr', delivery_row.actual_cost_inr,
        'notes', delivery_row.notes,
        'evidence_reference', delivery_row.evidence_reference,
        'recorded_by', delivery_row.recorded_by,
        'status', delivery_row.status,
        'created_at', delivery_row.created_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.coordinator_verify_fulfilment_delivery(
    p_delivery_id uuid,
    p_verifier_id uuid,
    p_decision text,
    p_notes text,
    p_evidence_reviewed text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    record_row public.fulfillment_records%ROWTYPE;
    delivery_row public.fulfillment_deliveries%ROWTYPE;
    verified_quantity numeric(14, 3);
    pending_or_disputed boolean;
    verification_id uuid;
    decision_time timestamptz;
BEGIN
    IF p_verifier_id IS NULL
       OR p_decision IS NULL OR p_decision NOT IN ('verified', 'disputed')
       OR (p_decision = 'disputed' AND nullif(btrim(p_notes), '') IS NULL) THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'A valid verification decision is required; disputes need notes.';
    END IF;

    SELECT fulfillment_record_id INTO delivery_row.fulfillment_record_id
    FROM public.fulfillment_deliveries
    WHERE id = p_delivery_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'Delivery record not found.';
    END IF;

    SELECT * INTO record_row
    FROM public.fulfillment_records
    WHERE id = delivery_row.fulfillment_record_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'Fulfilment record not found.';
    END IF;
    IF record_row.fulfilment_status = 'legacy_unmapped'
       OR record_row.planned_quantity IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0003',
            MESSAGE = 'Legacy fulfilment has no explicit plan and cannot be verified.';
    END IF;
    IF record_row.fulfilment_status = 'completed' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001',
            MESSAGE = 'Completed fulfilments cannot accept verification decisions.';
    END IF;

    SELECT * INTO delivery_row
    FROM public.fulfillment_deliveries
    WHERE id = p_delivery_id
    FOR UPDATE;
    IF delivery_row.status <> 'pending_verification' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001',
            MESSAGE = 'Only pending delivery submissions can be verified.';
    END IF;

    INSERT INTO public.fulfillment_delivery_verifications (
        delivery_id, decision, verifier_id, notes, evidence_reviewed
    )
    VALUES (
        p_delivery_id, p_decision, p_verifier_id,
        nullif(btrim(p_notes), ''), nullif(btrim(p_evidence_reviewed), '')
    )
    RETURNING id, decided_at INTO verification_id, decision_time;

    UPDATE public.fulfillment_deliveries
    SET status = p_decision
    WHERE id = p_delivery_id;

    SELECT coalesce(sum(d.quantity), 0)
    INTO verified_quantity
    FROM public.fulfillment_deliveries AS d
    WHERE d.fulfillment_record_id = record_row.id
      AND d.status = 'verified'
      AND NOT EXISTS (
          SELECT 1 FROM public.fulfillment_deliveries AS child
          WHERE child.supersedes_delivery_id = d.id
      );

    SELECT EXISTS (
        SELECT 1
        FROM public.fulfillment_deliveries AS d
        WHERE d.fulfillment_record_id = record_row.id
          AND d.status IN ('pending_verification', 'disputed')
          AND NOT EXISTS (
              SELECT 1 FROM public.fulfillment_deliveries AS child
              WHERE child.supersedes_delivery_id = d.id
          )
    ) INTO pending_or_disputed;

    UPDATE public.fulfillment_records
    SET fulfilment_status = CASE
            WHEN verified_quantity >= record_row.planned_quantity
                 AND NOT pending_or_disputed THEN 'completed'
            WHEN verified_quantity > 0 THEN 'partially_delivered'
            ELSE 'in_progress'
        END,
        updated_at = now()
    WHERE id = record_row.id;

    RETURN jsonb_build_object(
        'delivery_id', p_delivery_id,
        'verification_id', verification_id,
        'fulfilment_id', record_row.id,
        'decision', p_decision,
        'verifier_id', p_verifier_id,
        'decided_at', decision_time,
        'fulfilment_status', (
            SELECT f.fulfilment_status
            FROM public.fulfillment_records AS f
            WHERE f.id = record_row.id
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.coordinator_fulfilment_ready()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    ready_function oid;
    create_function oid;
    delivery_function oid;
    verify_function oid;
BEGIN
    IF to_regclass('public.fulfillment_records') IS NULL
       OR to_regclass('public.fulfillment_deliveries') IS NULL
       OR to_regclass('public.fulfillment_delivery_verifications') IS NULL
       OR to_regclass('public.relief_requests') IS NULL
       OR to_regclass('public.campaigns') IS NULL
       OR to_regclass('auth.users') IS NULL THEN
        RETURN false;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM (VALUES
            ('relief_requests', 'id', 'uuid'),
            ('relief_requests', 'campaign_id', 'uuid'),
            ('campaigns', 'id', 'uuid'),
            ('fulfillment_records', 'id', 'uuid'),
            ('fulfillment_records', 'relief_request_id', 'uuid'),
            ('fulfillment_records', 'description', 'text'),
            ('fulfillment_records', 'evidence_url', 'text'),
            ('fulfillment_records', 'verified', 'boolean'),
            ('fulfillment_records', 'planned_assistance', 'text'),
            ('fulfillment_records', 'planned_quantity', 'numeric'),
            ('fulfillment_records', 'unit', 'text'),
            ('fulfillment_records', 'estimated_cost_inr', 'numeric'),
            ('fulfillment_records', 'fulfilment_status', 'text'),
            ('fulfillment_records', 'created_by', 'uuid'),
            ('fulfillment_records', 'updated_at', 'timestamp with time zone'),
            ('fulfillment_records', 'created_at', 'timestamp with time zone'),
            ('fulfillment_deliveries', 'id', 'uuid'),
            ('fulfillment_deliveries', 'fulfillment_record_id', 'uuid'),
            ('fulfillment_deliveries', 'supersedes_delivery_id', 'uuid'),
            ('fulfillment_deliveries', 'assistance_delivered', 'text'),
            ('fulfillment_deliveries', 'quantity', 'numeric'),
            ('fulfillment_deliveries', 'unit', 'text'),
            ('fulfillment_deliveries', 'delivered_at', 'timestamp with time zone'),
            ('fulfillment_deliveries', 'actual_cost_inr', 'numeric'),
            ('fulfillment_deliveries', 'notes', 'text'),
            ('fulfillment_deliveries', 'evidence_reference', 'text'),
            ('fulfillment_deliveries', 'status', 'text'),
            ('fulfillment_deliveries', 'recorded_by', 'uuid'),
            ('fulfillment_deliveries', 'created_at', 'timestamp with time zone'),
            ('fulfillment_delivery_verifications', 'id', 'uuid'),
            ('fulfillment_delivery_verifications', 'delivery_id', 'uuid'),
            ('fulfillment_delivery_verifications', 'decision', 'text'),
            ('fulfillment_delivery_verifications', 'verifier_id', 'uuid'),
            ('fulfillment_delivery_verifications', 'notes', 'text'),
            ('fulfillment_delivery_verifications', 'evidence_reviewed', 'text'),
            ('fulfillment_delivery_verifications', 'decided_at', 'timestamp with time zone')
        ) AS required(table_name, column_name, data_type)
        WHERE NOT EXISTS (
            SELECT 1
            FROM information_schema.columns AS actual
            WHERE actual.table_schema = 'public'
              AND actual.table_name = required.table_name
              AND actual.column_name = required.column_name
              AND actual.data_type = required.data_type
        )
    ) THEN
        RETURN false;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM (VALUES
            ('fulfillment_records', 'fulfilment_status'),
            ('fulfillment_records', 'updated_at'),
            ('fulfillment_deliveries', 'id'),
            ('fulfillment_deliveries', 'fulfillment_record_id'),
            ('fulfillment_deliveries', 'assistance_delivered'),
            ('fulfillment_deliveries', 'quantity'),
            ('fulfillment_deliveries', 'unit'),
            ('fulfillment_deliveries', 'delivered_at'),
            ('fulfillment_deliveries', 'recorded_by'),
            ('fulfillment_deliveries', 'status'),
            ('fulfillment_deliveries', 'created_at'),
            ('fulfillment_delivery_verifications', 'id'),
            ('fulfillment_delivery_verifications', 'delivery_id'),
            ('fulfillment_delivery_verifications', 'decision'),
            ('fulfillment_delivery_verifications', 'verifier_id'),
            ('fulfillment_delivery_verifications', 'decided_at')
        ) AS required(table_name, column_name)
        WHERE NOT EXISTS (
            SELECT 1
            FROM information_schema.columns AS actual
            WHERE actual.table_schema = 'public'
              AND actual.table_name = required.table_name
              AND actual.column_name = required.column_name
              AND actual.is_nullable = 'NO'
        )
    ) THEN
        RETURN false;
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns AS c
        WHERE c.table_schema = 'public'
          AND c.table_name = 'relief_requests'
          AND c.column_name = 'status'
          AND c.data_type IN ('text', 'character varying')
    ) OR NOT EXISTS (
        SELECT 1
        FROM information_schema.columns AS c
        WHERE c.table_schema = 'public'
          AND c.table_name = 'campaigns'
          AND c.column_name = 'title'
          AND c.data_type IN ('text', 'character varying')
    ) OR EXISTS (
        SELECT 1
        FROM (VALUES
            ('fulfillment_records', 'planned_quantity', 14, 3),
            ('fulfillment_records', 'estimated_cost_inr', 14, 2),
            ('fulfillment_deliveries', 'quantity', 14, 3),
            ('fulfillment_deliveries', 'actual_cost_inr', 14, 2)
        ) AS required(table_name, column_name, precision_value, scale_value)
        WHERE NOT EXISTS (
            SELECT 1
            FROM information_schema.columns AS actual
            WHERE actual.table_schema = 'public'
              AND actual.table_name = required.table_name
              AND actual.column_name = required.column_name
              AND actual.data_type = 'numeric'
              AND actual.numeric_precision = required.precision_value
              AND actual.numeric_scale = required.scale_value
        )
    ) THEN
        RETURN false;
    END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies AS policy
    WHERE policy.schemaname = 'public'
      AND policy.tablename = 'fulfillment_records'
      AND policy.cmd = 'SELECT'
      AND (
          'public' = ANY(policy.roles)
          OR (
              'anon' = ANY(policy.roles)
              AND 'authenticated' = ANY(policy.roles)
          )
      )
      AND policy.qual ILIKE '%verified%'
      AND policy.qual ILIKE '%true%'
) THEN
    RETURN false;
END IF;

    IF EXISTS (
        SELECT 1
        FROM (VALUES
            ('fulfillment_records', 'fulfillment_records_created_by_fk', 'f'),
            ('fulfillment_records', 'fulfillment_records_planned_assistance_check', 'c'),
            ('fulfillment_records', 'fulfillment_records_planned_quantity_check', 'c'),
            ('fulfillment_records', 'fulfillment_records_unit_check', 'c'),
            ('fulfillment_records', 'fulfillment_records_estimated_cost_check', 'c'),
            ('fulfillment_records', 'fulfillment_records_status_check', 'c'),
            ('fulfillment_records', 'fulfillment_records_plan_status_check', 'c'),
            ('fulfillment_records', 'fulfillment_records_one_per_request', 'u'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_assistance_delivered_check', 'c'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_quantity_check', 'c'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_unit_check', 'c'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_actual_cost_inr_check', 'c'),
            ('fulfillment_deliveries', 'fulfillment_delivery_one_correction', 'u'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_id_parent_key', 'u'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_fulfillment_record_id_fkey', 'f'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_supersedes_delivery_id_fkey', 'f'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_supersedes_parent_fk', 'f'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_recorded_by_fkey', 'f'),
            ('fulfillment_deliveries', 'fulfillment_deliveries_status_check', 'c'),
            ('fulfillment_delivery_verifications', 'fulfillment_delivery_verifications_decision_check', 'c'),
            ('fulfillment_delivery_verifications', 'fulfillment_verification_dispute_reason_check', 'c'),
            ('fulfillment_delivery_verifications', 'fulfillment_one_initial_verification', 'u'),
            ('fulfillment_delivery_verifications', 'fulfillment_delivery_verifications_delivery_id_fkey', 'f'),
            ('fulfillment_delivery_verifications', 'fulfillment_delivery_verifications_verifier_id_fkey', 'f')
        ) AS required(table_name, constraint_name, constraint_type)
        WHERE NOT EXISTS (
            SELECT 1
            FROM pg_constraint AS actual
            WHERE actual.conrelid = to_regclass('public.' || required.table_name)
              AND actual.conname = required.constraint_name
              AND actual.contype = required.constraint_type
              AND actual.convalidated
        )
    ) THEN
        RETURN false;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.conname = 'fulfillment_records_status_check'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%legacy_unmapped%'
          AND pg_get_constraintdef(c.oid) ILIKE '%planned%'
          AND pg_get_constraintdef(c.oid) ILIKE '%in_progress%'
          AND pg_get_constraintdef(c.oid) ILIKE '%partially_delivered%'
          AND pg_get_constraintdef(c.oid) ILIKE '%completed%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.conname = 'fulfillment_records_plan_status_check'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%legacy_unmapped%'
          AND pg_get_constraintdef(c.oid) ILIKE '%planned_assistance%'
          AND pg_get_constraintdef(c.oid) ILIKE '%planned_quantity%'
          AND pg_get_constraintdef(c.oid) ILIKE '%unit%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_status_check'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%pending_verification%'
          AND pg_get_constraintdef(c.oid) ILIKE '%verified%'
          AND pg_get_constraintdef(c.oid) ILIKE '%disputed%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_delivery_verifications'::regclass
          AND c.conname = 'fulfillment_delivery_verifications_decision_check'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%verified%'
          AND pg_get_constraintdef(c.oid) ILIKE '%disputed%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.conname = 'fulfillment_records_planned_assistance_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%planned_assistance IS NULL%'
          AND pg_get_constraintdef(c.oid) ILIKE '%length(btrim(planned_assistance)) > 0%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.conname = 'fulfillment_records_planned_quantity_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%planned_quantity IS NULL%'
          AND pg_get_constraintdef(c.oid) ILIKE '%planned_quantity > 0%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.conname = 'fulfillment_records_unit_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%unit IS NULL%'
          AND pg_get_constraintdef(c.oid) ILIKE '%length(btrim(unit)) > 0%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.conname = 'fulfillment_records_estimated_cost_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%estimated_cost_inr IS NULL%'
          AND pg_get_constraintdef(c.oid) ILIKE '%estimated_cost_inr >= 0%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.conname = 'fulfillment_records_one_per_request'
          AND c.contype = 'u'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%UNIQUE (relief_request_id)%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_assistance_delivered_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%length(btrim(assistance_delivered)) > 0%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_quantity_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ~* 'quantity[[:space:]]*>[[:space:]]*\(?0\)?(::numeric)?'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_unit_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%length(btrim(unit)) > 0%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_actual_cost_inr_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%actual_cost_inr IS NULL%'
          AND pg_get_constraintdef(c.oid) ~* 'actual_cost_inr[[:space:]]*>=[[:space:]]*\(?0\)?(::numeric)?'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_delivery_one_correction'
          AND c.contype = 'u'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%UNIQUE (supersedes_delivery_id)%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_id_parent_key'
          AND c.contype = 'u'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%UNIQUE (id, fulfillment_record_id)%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_delivery_verifications'::regclass
          AND c.conname = 'fulfillment_verification_dispute_reason_check'
          AND c.contype = 'c'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%decision <> ''disputed''%'
          AND pg_get_constraintdef(c.oid) ILIKE '%notes IS NOT NULL%'
          AND pg_get_constraintdef(c.oid) ILIKE '%length(btrim(notes)) > 0%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_delivery_verifications'::regclass
          AND c.conname = 'fulfillment_one_initial_verification'
          AND c.contype = 'u'
          AND c.convalidated
          AND pg_get_constraintdef(c.oid) ILIKE '%UNIQUE (delivery_id)%'
    ) THEN
        RETURN false;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS a
          ON a.attrelid = c.conrelid
         AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.contype = 'f'
          AND c.convalidated
          AND a.attname = 'relief_request_id'
          AND c.confrelid = 'public.relief_requests'::regclass
          AND cardinality(c.conkey) = 1
          AND cardinality(c.confkey) = 1
          AND EXISTS (
              SELECT 1
              FROM pg_attribute AS referenced
              WHERE referenced.attrelid = c.confrelid
                AND referenced.attnum = c.confkey[1]
                AND referenced.attname = 'id'
          )
    ) THEN
        RETURN false;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS a
          ON a.attrelid = c.conrelid
         AND a.attnum = ANY(c.conkey)
        JOIN pg_attribute AS referenced
          ON referenced.attrelid = c.confrelid
         AND referenced.attnum = ANY(c.confkey)
        WHERE c.conrelid = 'public.fulfillment_records'::regclass
          AND c.contype = 'f'
          AND c.convalidated
          AND c.confrelid = 'auth.users'::regclass
          AND cardinality(c.conkey) = 1
          AND cardinality(c.confkey) = 1
          AND a.attname = 'created_by'
          AND referenced.attname = 'id'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_supersedes_parent_fk'
          AND c.contype = 'f'
          AND c.convalidated
          AND c.confrelid = 'public.fulfillment_deliveries'::regclass
          AND cardinality(c.conkey) = 2
          AND cardinality(c.confkey) = 2
          AND pg_get_constraintdef(c.oid) ILIKE '%(supersedes_delivery_id, fulfillment_record_id)%'
          AND pg_get_constraintdef(c.oid) ILIKE '%REFERENCES %fulfillment_deliveries(id, fulfillment_record_id)%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_fulfillment_record_id_fkey'
          AND c.contype = 'f'
          AND c.convalidated
          AND c.confrelid = 'public.fulfillment_records'::regclass
          AND pg_get_constraintdef(c.oid) ILIKE
              '%FOREIGN KEY (fulfillment_record_id) REFERENCES %fulfillment_records(id)%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS referenced
          ON referenced.attrelid = c.confrelid
         AND referenced.attnum = ANY(c.confkey)
        WHERE c.conrelid = 'public.fulfillment_deliveries'::regclass
          AND c.conname = 'fulfillment_deliveries_recorded_by_fkey'
          AND c.contype = 'f'
          AND c.convalidated
          AND c.confrelid = 'auth.users'::regclass
          AND cardinality(c.conkey) = 1
          AND cardinality(c.confkey) = 1
          AND referenced.attname = 'id'
          AND pg_get_constraintdef(c.oid) ILIKE
              '%FOREIGN KEY (recorded_by) REFERENCES %users(id)%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS referenced
          ON referenced.attrelid = c.confrelid
         AND referenced.attnum = ANY(c.confkey)
        WHERE c.conrelid = 'public.fulfillment_delivery_verifications'::regclass
          AND c.conname = 'fulfillment_delivery_verifications_delivery_id_fkey'
          AND c.contype = 'f'
          AND c.convalidated
          AND c.confrelid = 'public.fulfillment_deliveries'::regclass
          AND cardinality(c.conkey) = 1
          AND cardinality(c.confkey) = 1
          AND referenced.attname = 'id'
          AND pg_get_constraintdef(c.oid) ILIKE
              '%FOREIGN KEY (delivery_id) REFERENCES %fulfillment_deliveries(id)%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_constraint AS c
        JOIN pg_attribute AS referenced
          ON referenced.attrelid = c.confrelid
         AND referenced.attnum = ANY(c.confkey)
        WHERE c.conrelid = 'public.fulfillment_delivery_verifications'::regclass
          AND c.conname = 'fulfillment_delivery_verifications_verifier_id_fkey'
          AND c.contype = 'f'
          AND c.convalidated
          AND c.confrelid = 'auth.users'::regclass
          AND cardinality(c.conkey) = 1
          AND cardinality(c.confkey) = 1
          AND referenced.attname = 'id'
          AND pg_get_constraintdef(c.oid) ILIKE
              '%FOREIGN KEY (verifier_id) REFERENCES %users(id)%'
    ) THEN
        RETURN false;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_index AS i
        JOIN pg_class AS idx ON idx.oid = i.indexrelid
        WHERE i.indrelid = 'public.fulfillment_records'::regclass
          AND idx.relname = 'fulfillment_records_one_per_request'
          AND i.indisunique AND i.indisvalid AND i.indisready
          AND i.indnkeyatts = 1
          AND pg_get_indexdef(i.indexrelid, 1, true) = 'relief_request_id'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_index AS i
        JOIN pg_class AS idx ON idx.oid = i.indexrelid
        WHERE i.indrelid = 'public.fulfillment_deliveries'::regclass
          AND idx.relname = 'fulfillment_deliveries_record_status_idx'
          AND i.indisvalid AND i.indisready
          AND i.indnkeyatts = 3
          AND pg_get_indexdef(i.indexrelid, 1, true) = 'fulfillment_record_id'
          AND pg_get_indexdef(i.indexrelid, 2, true) = 'status'
          AND pg_get_indexdef(i.indexrelid, 3, true) ILIKE 'delivered_at%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_index AS i
        JOIN pg_class AS idx ON idx.oid = i.indexrelid
        WHERE i.indrelid = 'public.fulfillment_delivery_verifications'::regclass
          AND idx.relname = 'fulfillment_verifications_decided_at_idx'
          AND i.indisvalid AND i.indisready
          AND i.indnkeyatts = 1
          AND pg_get_indexdef(i.indexrelid, 1, true) ILIKE 'decided_at%'
          AND pg_get_indexdef(i.indexrelid) ILIKE '%decided_at%'
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_index AS i
        JOIN pg_class AS idx ON idx.oid = i.indexrelid
        WHERE i.indrelid = 'public.fulfillment_records'::regclass
          AND idx.relname = 'fulfillment_records_status_created_idx'
          AND i.indisvalid AND i.indisready
          AND i.indnkeyatts = 2
          AND pg_get_indexdef(i.indexrelid, 1, true) = 'fulfilment_status'
          AND pg_get_indexdef(i.indexrelid, 2, true) ILIKE 'created_at%'
    ) THEN
        RETURN false;
    END IF;

    IF NOT (
        SELECT relrowsecurity FROM pg_class
        WHERE oid = 'public.fulfillment_records'::regclass
    ) OR NOT (
        SELECT relrowsecurity FROM pg_class
        WHERE oid = 'public.fulfillment_deliveries'::regclass
    ) OR NOT (
        SELECT relrowsecurity FROM pg_class
        WHERE oid = 'public.fulfillment_delivery_verifications'::regclass
    ) THEN
        RETURN false;
    END IF;

    create_function := to_regprocedure(
        'public.coordinator_create_fulfilment(uuid,uuid,text,text,numeric,text,numeric)'
    );
    delivery_function := to_regprocedure(
        'public.coordinator_record_fulfilment_delivery(uuid,uuid,text,numeric,text,timestamp with time zone,numeric,text,text,uuid)'
    );
    verify_function := to_regprocedure(
        'public.coordinator_verify_fulfilment_delivery(uuid,uuid,text,text,text)'
    );
    ready_function := to_regprocedure('public.coordinator_fulfilment_ready()');
    IF ready_function IS NULL
       OR create_function IS NULL
       OR delivery_function IS NULL
       OR verify_function IS NULL THEN
        RETURN false;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM pg_proc AS p
        JOIN pg_language AS l ON l.oid = p.prolang
        WHERE p.oid IN (create_function, delivery_function, verify_function)
          AND (
              p.prorettype <> 'jsonb'::regtype
              OR NOT p.prosecdef
              OR l.lanname <> 'plpgsql'
              OR NOT (coalesce(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']::text[])
              OR p.proowner IN (
                  SELECT oid FROM pg_roles
                  WHERE rolname IN ('anon', 'authenticated', 'service_role')
              )
          )
    ) OR EXISTS (
        SELECT 1
        FROM pg_proc AS p
        WHERE p.oid = ready_function
          AND (
              p.prorettype <> 'boolean'::regtype
              OR NOT p.prosecdef
              OR NOT (coalesce(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']::text[])
              OR p.proowner IN (
                  SELECT oid FROM pg_roles
                  WHERE rolname IN ('anon', 'authenticated', 'service_role')
              )
          )
    ) THEN
        RETURN false;
    END IF;
    IF (SELECT proargnames[1:pronargs] FROM pg_proc WHERE oid = create_function)
           IS DISTINCT FROM ARRAY[
    'p_request_id', 'p_created_by', 'p_planned_assistance',
    'p_description', 'p_planned_quantity', 'p_unit',
    'p_estimated_cost_inr'
]::text[]
       OR (SELECT proargnames[1:pronargs] FROM pg_proc WHERE oid = delivery_function)
           IS DISTINCT FROM ARRAY[
               'p_fulfilment_id', 'p_recorded_by', 'p_assistance_delivered',
               'p_quantity', 'p_unit', 'p_delivered_at', 'p_actual_cost_inr',
               'p_notes', 'p_evidence_reference', 'p_supersedes_delivery_id'
           ]::text[]
       OR (SELECT proargnames[1:pronargs] FROM pg_proc WHERE oid = verify_function)
           IS DISTINCT FROM ARRAY[
               'p_delivery_id', 'p_verifier_id', 'p_decision', 'p_notes',
               'p_evidence_reviewed'
           ]::text[] THEN
        RETURN false;
    END IF;

    IF NOT has_table_privilege('service_role', 'public.fulfillment_records', 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.fulfillment_deliveries', 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.fulfillment_delivery_verifications', 'SELECT')
       OR has_table_privilege('anon', 'public.fulfillment_records', 'INSERT')
       OR has_table_privilege('anon', 'public.fulfillment_records', 'UPDATE')
       OR has_table_privilege('anon', 'public.fulfillment_records', 'DELETE')
       OR has_table_privilege('authenticated', 'public.fulfillment_records', 'INSERT')
       OR has_table_privilege('authenticated', 'public.fulfillment_records', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.fulfillment_records', 'DELETE')
       OR has_table_privilege('anon', 'public.fulfillment_deliveries', 'INSERT')
       OR has_table_privilege('anon', 'public.fulfillment_deliveries', 'UPDATE')
       OR has_table_privilege('anon', 'public.fulfillment_deliveries', 'DELETE')
       OR has_table_privilege('authenticated', 'public.fulfillment_deliveries', 'INSERT')
       OR has_table_privilege('authenticated', 'public.fulfillment_deliveries', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.fulfillment_deliveries', 'DELETE')
       OR has_table_privilege('anon', 'public.fulfillment_delivery_verifications', 'INSERT')
       OR has_table_privilege('anon', 'public.fulfillment_delivery_verifications', 'UPDATE')
       OR has_table_privilege('anon', 'public.fulfillment_delivery_verifications', 'DELETE')
       OR has_table_privilege('authenticated', 'public.fulfillment_delivery_verifications', 'INSERT')
       OR has_table_privilege('authenticated', 'public.fulfillment_delivery_verifications', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.fulfillment_delivery_verifications', 'DELETE')
       OR has_table_privilege('service_role', 'public.fulfillment_records', 'INSERT')
       OR has_table_privilege('service_role', 'public.fulfillment_records', 'UPDATE')
       OR has_table_privilege('service_role', 'public.fulfillment_records', 'DELETE')
       OR has_table_privilege('service_role', 'public.fulfillment_deliveries', 'INSERT')
       OR has_table_privilege('service_role', 'public.fulfillment_deliveries', 'UPDATE')
       OR has_table_privilege('service_role', 'public.fulfillment_deliveries', 'DELETE')
       OR has_table_privilege('service_role', 'public.fulfillment_delivery_verifications', 'INSERT')
       OR has_table_privilege('service_role', 'public.fulfillment_delivery_verifications', 'UPDATE')
       OR has_table_privilege('service_role', 'public.fulfillment_delivery_verifications', 'DELETE') THEN
        RETURN false;
    END IF;
    IF has_table_privilege('anon', 'public.fulfillment_deliveries', 'SELECT')
       OR has_table_privilege('authenticated', 'public.fulfillment_deliveries', 'SELECT')
       OR has_table_privilege('anon', 'public.fulfillment_delivery_verifications', 'SELECT')
       OR has_table_privilege('authenticated', 'public.fulfillment_delivery_verifications', 'SELECT')
       OR has_table_privilege('anon', 'public.fulfillment_records', 'TRUNCATE')
       OR has_table_privilege('anon', 'public.fulfillment_records', 'REFERENCES')
       OR has_table_privilege('anon', 'public.fulfillment_records', 'TRIGGER')
       OR has_table_privilege('authenticated', 'public.fulfillment_records', 'TRUNCATE')
       OR has_table_privilege('authenticated', 'public.fulfillment_records', 'REFERENCES')
       OR has_table_privilege('authenticated', 'public.fulfillment_records', 'TRIGGER')
       OR has_table_privilege('anon', 'public.fulfillment_deliveries', 'TRUNCATE')
       OR has_table_privilege('anon', 'public.fulfillment_deliveries', 'REFERENCES')
       OR has_table_privilege('anon', 'public.fulfillment_deliveries', 'TRIGGER')
       OR has_table_privilege('authenticated', 'public.fulfillment_deliveries', 'TRUNCATE')
       OR has_table_privilege('authenticated', 'public.fulfillment_deliveries', 'REFERENCES')
       OR has_table_privilege('authenticated', 'public.fulfillment_deliveries', 'TRIGGER')
       OR has_table_privilege('anon', 'public.fulfillment_delivery_verifications', 'TRUNCATE')
       OR has_table_privilege('anon', 'public.fulfillment_delivery_verifications', 'REFERENCES')
       OR has_table_privilege('anon', 'public.fulfillment_delivery_verifications', 'TRIGGER')
       OR has_table_privilege('authenticated', 'public.fulfillment_delivery_verifications', 'TRUNCATE')
       OR has_table_privilege('authenticated', 'public.fulfillment_delivery_verifications', 'REFERENCES')
       OR has_table_privilege('authenticated', 'public.fulfillment_delivery_verifications', 'TRIGGER')
       OR has_table_privilege('service_role', 'public.fulfillment_records', 'TRUNCATE')
       OR has_table_privilege('service_role', 'public.fulfillment_records', 'REFERENCES')
       OR has_table_privilege('service_role', 'public.fulfillment_records', 'TRIGGER')
       OR has_table_privilege('service_role', 'public.fulfillment_deliveries', 'TRUNCATE')
       OR has_table_privilege('service_role', 'public.fulfillment_deliveries', 'REFERENCES')
       OR has_table_privilege('service_role', 'public.fulfillment_deliveries', 'TRIGGER')
       OR has_table_privilege('service_role', 'public.fulfillment_delivery_verifications', 'TRUNCATE')
       OR has_table_privilege('service_role', 'public.fulfillment_delivery_verifications', 'REFERENCES')
       OR has_table_privilege('service_role', 'public.fulfillment_delivery_verifications', 'TRIGGER') THEN
        RETURN false;
    END IF;

    IF NOT has_function_privilege('service_role', create_function, 'EXECUTE')
       OR NOT has_function_privilege('service_role', delivery_function, 'EXECUTE')
       OR NOT has_function_privilege('service_role', verify_function, 'EXECUTE')
       OR has_function_privilege('anon', create_function, 'EXECUTE')
       OR has_function_privilege('authenticated', create_function, 'EXECUTE')
       OR has_function_privilege('anon', delivery_function, 'EXECUTE')
       OR has_function_privilege('authenticated', delivery_function, 'EXECUTE')
       OR has_function_privilege('anon', verify_function, 'EXECUTE')
       OR has_function_privilege('authenticated', verify_function, 'EXECUTE') THEN
        RETURN false;
    END IF;

    IF has_function_privilege(
           'anon', 'public.coordinator_fulfilment_ready()', 'EXECUTE'
       )
       OR has_function_privilege(
           'authenticated', 'public.coordinator_fulfilment_ready()', 'EXECUTE'
       )
       OR NOT has_function_privilege(
           'service_role', 'public.coordinator_fulfilment_ready()', 'EXECUTE'
       ) THEN
        RETURN false;
    END IF;

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.coordinator_fulfilment_ready() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.coordinator_create_fulfilment(uuid, uuid, text, numeric, text, numeric)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.coordinator_record_fulfilment_delivery(uuid, uuid, text, numeric, text, timestamptz, numeric, text, text, uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.coordinator_verify_fulfilment_delivery(uuid, uuid, text, text, text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.coordinator_fulfilment_ready() TO service_role;
GRANT EXECUTE ON FUNCTION public.coordinator_create_fulfilment(uuid, uuid, text, numeric, text, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.coordinator_record_fulfilment_delivery(uuid, uuid, text, numeric, text, timestamptz, numeric, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.coordinator_verify_fulfilment_delivery(uuid, uuid, text, text, text) TO service_role;

DO $$
BEGIN
    IF public.coordinator_fulfilment_ready() IS DISTINCT FROM true THEN
        RAISE EXCEPTION
            'Canonical fulfilment migration did not satisfy its readiness checks. No changes were committed.';
    END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
