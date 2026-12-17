-- Private in-person sales: do not fabricate web orders, payment events or auth accounts.
BEGIN;
CREATE TABLE IF NOT EXISTS public.physical_sales (
    id uuid PRIMARY KEY,
    manual_customer_id uuid REFERENCES public.manual_customers(id),
    profile_id uuid REFERENCES public.profiles(id),
    customer_name text NOT NULL,
    payment_method text NOT NULL CHECK (payment_method IN ('pix','dinheiro','credito','debito')),
    subtotal_cents integer NOT NULL CHECK (subtotal_cents > 0),
    discount_cents integer NOT NULL CHECK (discount_cents >= 0),
    total_cents integer NOT NULL CHECK (total_cents > 0 AND total_cents = subtotal_cents - discount_cents),
    request_fingerprint text NOT NULL,
    created_by uuid NOT NULL REFERENCES public.profiles(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    cancelled_at timestamptz,
    cancelled_by uuid REFERENCES public.profiles(id),
    cancel_reason text,
    stock_restored boolean,
    CHECK (num_nonnulls(manual_customer_id, profile_id) = 1),
    CHECK ((cancelled_at IS NULL AND cancelled_by IS NULL AND cancel_reason IS NULL AND stock_restored IS NULL)
        OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL AND stock_restored IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS public.physical_sale_items (
    sale_id uuid NOT NULL REFERENCES public.physical_sales(id),
    product_id uuid NOT NULL REFERENCES public.products(id),
    color_id text NOT NULL,
    size text NOT NULL,
    product_name text NOT NULL,
    product_sku text,
    color_name text NOT NULL,
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
    unit_cents integer NOT NULL CHECK (unit_cents > 0),
    PRIMARY KEY (sale_id, product_id, color_id, size)
);
CREATE INDEX IF NOT EXISTS physical_sale_items_product_idx ON public.physical_sale_items(product_id);
CREATE INDEX IF NOT EXISTS physical_sales_manual_idx ON public.physical_sales(manual_customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS physical_sales_profile_idx ON public.physical_sales(profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS physical_sales_created_idx ON public.physical_sales(created_at DESC);
ALTER TABLE public.physical_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.physical_sale_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.physical_sales, public.physical_sale_items FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
    FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
    LOOP
        EXECUTE format('REVOKE ALL ON public.physical_sales, public.physical_sale_items FROM %I', role_name);
    END LOOP;
END $$;
COMMIT;
