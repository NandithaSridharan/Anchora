
BEGIN;

-- =====================================================
-- 1. PRE-FLIGHT VALIDATION
-- =====================================================

DO $$
DECLARE
    auth_user_id_type text;
    payment_table regclass;
    missing_payment_columns text[];
    coordinator_exists boolean;
    coordinator_id uuid :=
        '8c4af7c9-fc15-470f-9ea1-ae6b2b9d8fc6';
BEGIN

    SELECT data_type
    INTO auth_user_id_type
    FROM information_schema.columns
    WHERE table_schema = 'auth'
      AND table_name = 'users'
      AND column_name = 'id';

    IF auth_user_id_type IS DISTINCT FROM 'uuid' THEN
        RAISE EXCEPTION
            'Expected auth.users.id to be UUID.';
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM auth.users
        WHERE id = coordinator_id
    )
    INTO coordinator_exists;

    IF NOT coordinator_exists THEN
        RAISE EXCEPTION
            'Configured coordinator account does not exist.';
    END IF;

    payment_table := to_regclass('public.payments');

    IF payment_table IS NULL THEN
        RAISE EXCEPTION
            'public.payments table does not exist.';
    END IF;

    SELECT array_agg(required.column_name ORDER BY required.column_name)
    INTO missing_payment_columns
    FROM unnest(ARRAY[
        'paypal_order_id',
        'campaign_id',
        'amount',
        'currency',
        'status',
        'is_sandbox',
        'captured_at'
    ]) AS required(column_name)
    WHERE NOT EXISTS (
        SELECT 1
        FROM information_schema.columns AS actual
        WHERE actual.table_schema = 'public'
          AND actual.table_name = 'payments'
          AND actual.column_name = required.column_name
    );

    IF missing_payment_columns IS NOT NULL THEN
        RAISE EXCEPTION
            'Missing payment columns: %',
            array_to_string(missing_payment_columns, ', ');
    END IF;

    IF to_regclass('public.profiles') IS NOT NULL THEN
        IF obj_description(
            to_regclass('public.profiles'),
            'pg_class'
        ) IS DISTINCT FROM 'Anchora donor profile schema v1' THEN
            RAISE EXCEPTION
                'Existing profiles table requires manual inspection.';
        END IF;
    END IF;

END;
$$;


-- =====================================================
-- 2. CREATE PROFILES TABLE
-- =====================================================

CREATE TABLE IF NOT EXISTS public.profiles (
    id uuid PRIMARY KEY
        REFERENCES auth.users(id) ON DELETE CASCADE,

    full_name text NOT NULL
        CHECK (length(btrim(full_name)) > 0),

    role text NOT NULL DEFAULT 'donor'
        CHECK (role IN ('donor', 'coordinator')),

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.profiles IS
    'Anchora donor profile schema v1';


-- =====================================================
-- 3. CREATE PROFILES FOR EXISTING AUTH USERS
-- =====================================================

INSERT INTO public.profiles (
    id,
    full_name,
    role
)
SELECT
    u.id,

    coalesce(
        nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
        nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
        'Donor'
    ),

    CASE
        WHEN u.id =
            '8c4af7c9-fc15-470f-9ea1-ae6b2b9d8fc6'::uuid
        THEN 'coordinator'
        ELSE 'donor'
    END

FROM auth.users AS u
ON CONFLICT (id) DO NOTHING;


-- Explicitly preserve the existing coordinator role.

UPDATE public.profiles
SET role = 'coordinator'
WHERE id =
    '8c4af7c9-fc15-470f-9ea1-ae6b2b9d8fc6'::uuid;


-- =====================================================
-- 4. ADD DONOR ATTRIBUTION TO PAYMENTS
-- =====================================================

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS donor_user_id uuid,
    ADD COLUMN IF NOT EXISTS donor_email text;


-- =====================================================
-- 5. ADD PAYMENT FOREIGN KEY
-- =====================================================

DO $$
BEGIN

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.payments'::regclass
          AND conname = 'payments_donor_user_id_fkey'
    ) THEN

        ALTER TABLE public.payments
            ADD CONSTRAINT payments_donor_user_id_fkey
            FOREIGN KEY (donor_user_id)
            REFERENCES auth.users(id)
            ON DELETE SET NULL;

    END IF;

END;
$$;


-- =====================================================
-- 6. PAYMENT INDEX
-- =====================================================

CREATE INDEX IF NOT EXISTS payments_donor_user_completed_idx
ON public.payments (
    donor_user_id,
    captured_at DESC
)
WHERE donor_user_id IS NOT NULL
  AND status = 'completed';


-- =====================================================
-- 7. ENABLE PROFILE ROW LEVEL SECURITY
-- =====================================================

ALTER TABLE public.profiles
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.profiles
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE
ON TABLE public.profiles
TO service_role;

GRANT SELECT
ON TABLE public.profiles
TO authenticated;

GRANT UPDATE (full_name)
ON TABLE public.profiles
TO authenticated;


-- =====================================================
-- 8. PROFILE READ POLICY
-- =====================================================

DROP POLICY IF EXISTS profiles_read_own
ON public.profiles;

CREATE POLICY profiles_read_own
ON public.profiles
FOR SELECT
TO authenticated
USING (
    id = (SELECT auth.uid())
);


-- =====================================================
-- 9. PROFILE UPDATE POLICY
-- =====================================================

DROP POLICY IF EXISTS profiles_update_own
ON public.profiles;

CREATE POLICY profiles_update_own
ON public.profiles
FOR UPDATE
TO authenticated
USING (
    id = (SELECT auth.uid())
    AND role = 'donor'
)
WITH CHECK (
    id = (SELECT auth.uid())
    AND role = 'donor'
);


-- =====================================================
-- 10. UPDATED_AT TRIGGER FUNCTION
-- =====================================================

CREATE OR REPLACE FUNCTION public.set_profile_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN

    NEW.updated_at := now();

    RETURN NEW;

END;
$$;

REVOKE ALL ON FUNCTION public.set_profile_updated_at()
FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS set_profile_updated_at
ON public.profiles;

CREATE TRIGGER set_profile_updated_at
BEFORE UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.set_profile_updated_at();


-- =====================================================
-- 11. AUTOMATIC DONOR PROFILE CREATION
-- =====================================================

CREATE OR REPLACE FUNCTION public.create_donor_profile_for_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    display_name text;
BEGIN

    display_name :=
        nullif(btrim(NEW.raw_user_meta_data ->> 'full_name'), '');

    IF display_name IS NULL THEN
        display_name :=
            nullif(split_part(coalesce(NEW.email, ''), '@', 1), '');
    END IF;

    IF display_name IS NULL THEN
        display_name := 'Donor';
    END IF;

    INSERT INTO public.profiles (
        id,
        full_name,
        role
    )
    VALUES (
        NEW.id,
        display_name,
        'donor'
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;

END;
$$;

REVOKE ALL ON FUNCTION public.create_donor_profile_for_auth_user()
FROM PUBLIC, anon, authenticated, service_role;


-- =====================================================
-- 12. AUTH SIGNUP TRIGGER
-- =====================================================

DROP TRIGGER IF EXISTS create_donor_profile_after_auth_signup
ON auth.users;

CREATE TRIGGER create_donor_profile_after_auth_signup
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.create_donor_profile_for_auth_user();


-- =====================================================
-- 13. COMMIT
-- =====================================================

COMMIT;
