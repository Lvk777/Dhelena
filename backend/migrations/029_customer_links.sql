-- Administrative associations only: never change Auth identities, online orders or sales.
BEGIN;
ALTER TABLE public.manual_customers
    ADD COLUMN IF NOT EXISTS linked_profile_id uuid REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS linked_at timestamptz,
    ADD COLUMN IF NOT EXISTS linked_by uuid REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS archived_at timestamptz,
    ADD COLUMN IF NOT EXISTS archived_by uuid REFERENCES public.profiles(id);
CREATE UNIQUE INDEX IF NOT EXISTS manual_customers_linked_profile_unique_idx
    ON public.manual_customers(linked_profile_id) WHERE linked_profile_id IS NOT NULL;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.manual_customers'::regclass AND conname='manual_customers_association_shape') THEN
        ALTER TABLE public.manual_customers ADD CONSTRAINT manual_customers_association_shape CHECK (
            (num_nonnulls(linked_profile_id, linked_at, linked_by)=0 OR num_nonnulls(linked_profile_id, linked_at, linked_by)=3)
            AND (num_nonnulls(archived_at, archived_by)=0 OR num_nonnulls(archived_at, archived_by)=2)
            AND (archived_at IS NULL OR linked_profile_id IS NULL)
        );
    END IF;
END $$;
COMMIT;
