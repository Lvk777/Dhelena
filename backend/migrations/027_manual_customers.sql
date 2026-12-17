-- Standalone administrative contacts; never create an Auth identity or a profile.
BEGIN;
CREATE TABLE IF NOT EXISTS public.manual_customers (
    id UUID PRIMARY KEY,
    full_name TEXT NOT NULL CHECK (length(btrim(full_name)) BETWEEN 2 AND 200),
    email TEXT CHECK (email IS NULL OR (length(email) BETWEEN 3 AND 254 AND email = lower(btrim(email)))),
    phone TEXT CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{10,15}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS manual_customers_email_unique_idx
    ON public.manual_customers (email) WHERE email IS NOT NULL;
ALTER TABLE public.manual_customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manual_customers FROM PUBLIC;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON public.manual_customers FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON public.manual_customers FROM authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        REVOKE ALL ON public.manual_customers FROM service_role;
    END IF;
END $$;
COMMIT;
