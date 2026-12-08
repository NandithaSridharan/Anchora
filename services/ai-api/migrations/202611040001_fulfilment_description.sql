
BEGIN;

-- Replace the old six-argument RPC with a seven-argument version.
DROP FUNCTION public.coordinator_create_fulfilment(
    uuid, uuid, text, numeric, text, numeric
);

CREATE FUNCTION public.coordinator_create_fulfilment(
    p_request_id uuid,
    p_created_by uuid,
    p_planned_assistance text,
    p_description text,
    p_planned_quantity numeric,
    p_unit text,
    p_estimated_cost_inr numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    request_row record;
    record_row public.fulfillment_records%ROWTYPE;
BEGIN
    IF p_request_id IS NULL
       OR p_created_by IS NULL
       OR nullif(btrim(p_planned_assistance), '') IS NULL
       OR nullif(btrim(p_description), '') IS NULL
       OR p_planned_quantity IS NULL
       OR p_planned_quantity <= 0
       OR nullif(btrim(p_unit), '') IS NULL
       OR (
           p_estimated_cost_inr IS NOT NULL
           AND p_estimated_cost_inr < 0
       )
    THEN
        RAISE EXCEPTION USING
            ERRCODE = '22023',
            MESSAGE = 'Valid fulfilment details, description, and coordinator identity are required.';
    END IF;

    SELECT r.id, r.campaign_id, r.status
    INTO request_row
    FROM public.relief_requests AS r
    WHERE r.id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING
            ERRCODE = 'P0002',
            MESSAGE = 'Relief request not found.';
    END IF;

    IF request_row.status IS DISTINCT FROM 'approved' THEN
        RAISE EXCEPTION USING
            ERRCODE = 'P0001',
            MESSAGE = 'Only approved requests can enter fulfilment.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.fulfillment_records AS existing
        WHERE existing.relief_request_id = p_request_id
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'P0003',
            MESSAGE = 'A legacy fulfilment record already exists; explicit adoption is not implemented.';
    END IF;

    INSERT INTO public.fulfillment_records (
        relief_request_id,
        description,
        planned_assistance,
        planned_quantity,
        unit,
        estimated_cost_inr,
        fulfilment_status,
        created_by,
        updated_at
    )
    VALUES (
        p_request_id,
        btrim(p_description),
        btrim(p_planned_assistance),
        p_planned_quantity,
        btrim(p_unit),
        p_estimated_cost_inr,
        'planned',
        p_created_by,
        now()
    )
    RETURNING * INTO record_row;

    RETURN jsonb_build_object(
        'id', record_row.id,
        'request_id', record_row.relief_request_id,
        'campaign_id', request_row.campaign_id,
        'created_by', record_row.created_by,
        'description', record_row.description,
        'planned_assistance', record_row.planned_assistance,
        'planned_quantity', record_row.planned_quantity,
        'unit', record_row.unit,
        'estimated_cost_inr', record_row.estimated_cost_inr,
        'status', record_row.fulfilment_status,
        'created_at', record_row.created_at,
        'updated_at', record_row.updated_at
    );
END;
$function$;

-- Restrict direct RPC execution to the backend service role.
REVOKE ALL ON FUNCTION public.coordinator_create_fulfilment(
    uuid, uuid, text, text, numeric, text, numeric
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.coordinator_create_fulfilment(
    uuid, uuid, text, text, numeric, text, numeric
) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
