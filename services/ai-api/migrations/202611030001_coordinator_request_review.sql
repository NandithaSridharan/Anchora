BEGIN;

DO $$
DECLARE
    request_id_type text;
    request_status_type text;
    user_id_type text;
BEGIN
    SELECT data_type
    INTO request_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'relief_requests'
      AND column_name = 'id';

    SELECT data_type
    INTO request_status_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'relief_requests'
      AND column_name = 'status';

    SELECT data_type
    INTO user_id_type
    FROM information_schema.columns
    WHERE table_schema = 'auth'
      AND table_name = 'users'
      AND column_name = 'id';

    IF request_id_type IS DISTINCT FROM 'uuid'
       OR request_status_type IS NULL
       OR request_status_type NOT IN ('text', 'character varying')
       OR user_id_type IS DISTINCT FROM 'uuid' THEN
        RAISE EXCEPTION
            'Coordinator review migration requires public.relief_requests(id uuid, textual status) and auth.users(id uuid). No changes applied.';
    END IF;
END;
$$;

CREATE TABLE public.relief_request_review_decisions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id uuid NOT NULL UNIQUE
        REFERENCES public.relief_requests(id) ON DELETE RESTRICT,
    decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
    reason text,
    coordinator_id uuid NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,
    decided_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT relief_request_review_reason_check CHECK (
        (decision = 'rejected' AND reason IS NOT NULL AND length(btrim(reason)) > 0)
        OR (decision = 'approved' AND reason IS NULL)
    )
);

CREATE INDEX relief_request_review_decisions_decided_at_idx
    ON public.relief_request_review_decisions (decided_at DESC);

ALTER TABLE public.relief_request_review_decisions
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.relief_request_review_decisions
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.relief_request_review_decisions TO service_role;

CREATE OR REPLACE FUNCTION public.coordinator_request_review_ready()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT true
$$;

REVOKE ALL ON FUNCTION public.coordinator_request_review_ready()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.coordinator_request_review_ready()
    TO service_role;

CREATE OR REPLACE FUNCTION public.coordinator_decide_relief_request(
    p_request_id uuid,
    p_decision text,
    p_reason text,
    p_coordinator_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    current_status text;
    normalized_reason text;
    decision_id uuid;
    decision_time timestamptz;
BEGIN
    IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION USING
            ERRCODE = '22023',
            MESSAGE = 'Decision must be approved or rejected.';
    END IF;

    normalized_reason := nullif(btrim(p_reason), '');
    IF p_decision = 'rejected' AND normalized_reason IS NULL THEN
        RAISE EXCEPTION USING
            ERRCODE = '22023',
            MESSAGE = 'A nonempty rejection reason is required.';
    END IF;
    IF p_decision = 'approved' AND normalized_reason IS NOT NULL THEN
        RAISE EXCEPTION USING
            ERRCODE = '22023',
            MESSAGE = 'An approval reason is not supported.';
    END IF;
    IF p_coordinator_id IS NULL THEN
        RAISE EXCEPTION USING
            ERRCODE = '22023',
            MESSAGE = 'A verified coordinator identity is required.';
    END IF;

    SELECT r.status
    INTO current_status
    FROM public.relief_requests AS r
    WHERE r.id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING
            ERRCODE = 'P0002',
            MESSAGE = 'Relief request not found.';
    END IF;
    IF current_status IS DISTINCT FROM 'pending' THEN
        RAISE EXCEPTION USING
            ERRCODE = 'P0001',
            MESSAGE = 'Only pending requests can receive a review decision.';
    END IF;

    INSERT INTO public.relief_request_review_decisions (
        request_id,
        decision,
        reason,
        coordinator_id
    )
    VALUES (
        p_request_id,
        p_decision,
        CASE WHEN p_decision = 'rejected' THEN normalized_reason ELSE NULL END,
        p_coordinator_id
    )
    RETURNING id, decided_at
    INTO decision_id, decision_time;

    UPDATE public.relief_requests
    SET status = p_decision
    WHERE id = p_request_id
      AND status = 'pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION USING
            ERRCODE = 'P0001',
            MESSAGE = 'Request status changed during review.';
    END IF;

    RETURN jsonb_build_object(
        'request_id', p_request_id,
        'previous_status', current_status,
        'status', p_decision,
        'decision', p_decision,
        'reason', CASE WHEN p_decision = 'rejected' THEN normalized_reason ELSE NULL END,
        'coordinator_id', p_coordinator_id,
        'decided_at', decision_time,
        'decision_id', decision_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.coordinator_decide_relief_request(uuid, text, text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.coordinator_decide_relief_request(uuid, text, text, uuid)
    TO service_role;

COMMIT;
