-- ============================================================================
-- APPLIED 2026-12-15 to the live database (Supabase migration forecast_group_divisions),
-- on the user's request. VERIFY: RLS on, 2 policies, 1 trigger; definer, authenticated yes,
-- anon no; SQL editor 0 rows. Role test (rolled back): director 6 suggestions in 1.4 s, can
-- save (stamped); manager reads, cannot save.
-- Written 2026-12-15 (session 51b — forecast fixes before the
-- director's review). Needs migrations/forecast_phase1.sql (applied 2026-12-14).
--
-- WHY: in the forecast most ERP lines have no division. Only Export customers
-- (and customers given a division) resolve; every other line is "Unassigned".
-- This file adds a company's own PRODUCT GROUP → DIVISION list, which the
-- forecast uses after the customer's division:
--     1. customer_division_for (Export customer → Export; else the customer's division)
--     2. this list: the line's ERP product group → division
--     3. the owner's primary division (users.sales_division_id)
--     4. Unassigned
-- (the order is applied in the app: src/utils/forecastSimple.js:divisionFor).
--
-- WHAT IT ADDS (additive only; nothing existing changes):
--   (1) forecast_group_divisions — company, ERP product group, division, who
--       and when (stamped by a trigger). Read: ERP readers (erp_can_access).
--       Write: admin / director / head of the company (forecast_can_write).
--       The division must be one of the company's own.
--   (2) forecast_group_division_suggestions(company) — for each ERP product
--       group, the division where most of its INVOICED CRM deal value sits.
--       A deal line counts for a group when its product's material code is one
--       of the group's material codes in the ERP lines (leading zeros and
--       spaces ignored). Only a suggestion: the admin confirms it on the screen.
--       ERP readers only; returns nothing to anyone else.
--
-- Either order with the app is safe: until this file is applied the Forecast
-- tab shows no list and the forecast uses rules 1, 3, 4.
--
-- RUN ORDER: PREVIEW (read-only) → APPLY on its own → VERIFY. ROLLBACK only if
-- needed.
-- ============================================================================


-- ============================================================================
-- PREVIEW — read-only.
-- ============================================================================

-- P1. What this file needs exists (expect no NULL).
SELECT to_regprocedure('public.erp_can_access(uuid)')       AS erp_can_access,
       to_regprocedure('public.forecast_can_write(uuid)')   AS forecast_can_write,
       to_regclass('public.erp_invoice_lines')              AS erp_invoice_lines,
       to_regclass('public.sales_divisions')                AS sales_divisions,
       to_regclass('public.deal_products')                  AS deal_products,
       to_regclass('public.products')                       AS products;

-- P2. The columns the suggestion reads (expect 9 rows).
SELECT table_name, column_name FROM information_schema.columns
 WHERE table_schema = 'public'
   AND (table_name, column_name) IN (('deals', 'company_id'), ('deals', 'division_id'), ('deals', 'is_invoiced'),
                                     ('deals', 'invoice_date'), ('deal_products', 'deal_id'), ('deal_products', 'product_id'),
                                     ('deal_products', 'line_total'), ('products', 'material'), ('users', 'sales_division_id'))
 ORDER BY 1, 2;

-- P3. Not there yet (expect NULL, NULL).
SELECT to_regclass('public.forecast_group_divisions')                            AS forecast_group_divisions,
       to_regprocedure('public.forecast_group_division_suggestions(uuid)')       AS suggestions;


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.forecast_can_write(uuid)') IS NULL THEN
    RAISE EXCEPTION 'forecast_can_write(uuid) was not found — apply migrations/forecast_phase1.sql first. Stop.';
  END IF;
END $$;

-- (1) the list ---------------------------------------------------------------------
CREATE TABLE public.forecast_group_divisions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  product_group  text NOT NULL CHECK (length(btrim(product_group)) > 0),
  division_id    uuid NOT NULL REFERENCES public.sales_divisions(id) ON DELETE CASCADE,
  set_by         uuid REFERENCES public.users(id) ON DELETE SET NULL,
  set_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT forecast_group_divisions_once UNIQUE (company_id, product_group)
);
COMMENT ON TABLE public.forecast_group_divisions IS
  'Session 51b: the division a company''s ERP product group belongs to, for the forecast (after the customer''s own division).';

CREATE OR REPLACE FUNCTION public.forecast_group_divisions_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.product_group := btrim(NEW.product_group);
  IF TG_OP = 'UPDATE' THEN NEW.company_id := OLD.company_id; END IF;   -- a row never moves company
  IF NOT EXISTS (SELECT 1 FROM public.sales_divisions d WHERE d.id = NEW.division_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'The division is not one of this company''s divisions.' USING ERRCODE = '23514';
  END IF;
  NEW.set_by := auth.uid();
  NEW.set_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER forecast_group_divisions_stamp
  BEFORE INSERT OR UPDATE ON public.forecast_group_divisions
  FOR EACH ROW EXECUTE FUNCTION public.forecast_group_divisions_stamp();

ALTER TABLE public.forecast_group_divisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY forecast_group_divisions_read ON public.forecast_group_divisions
  FOR SELECT TO authenticated USING (public.erp_can_access(company_id));
CREATE POLICY forecast_group_divisions_write ON public.forecast_group_divisions
  FOR ALL TO authenticated USING (public.forecast_can_write(company_id)) WITH CHECK (public.forecast_can_write(company_id));
REVOKE ALL ON public.forecast_group_divisions FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.forecast_group_divisions TO authenticated;

-- (2) the suggestions ----------------------------------------------------------------
-- One access check, then the work without row security (the session-51 fast-reads pattern).
CREATE OR REPLACE FUNCTION public.forecast_group_division_suggestions(p_company uuid)
RETURNS TABLE (product_group text, division_id uuid, division_name text, division_value numeric, group_value numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH mats AS (
    SELECT DISTINCT l.product_group, NULLIF(ltrim(btrim(l.material_code), '0'), '') AS mat
      FROM public.erp_invoice_lines l
     WHERE l.company_id = p_company AND l.product_group IS NOT NULL AND btrim(l.product_group) <> ''
  ), dl AS (
    SELECT NULLIF(ltrim(btrim(p.material), '0'), '') AS mat, d.division_id, coalesce(dp.line_total, 0) AS v
      FROM public.deals d
      JOIN public.deal_products dp ON dp.deal_id = d.id
      JOIN public.products p ON p.id = dp.product_id
     WHERE d.company_id = p_company AND d.division_id IS NOT NULL
       AND (d.is_invoiced OR d.invoice_date IS NOT NULL)
  ), per AS (
    SELECT m.product_group, dl.division_id, sum(dl.v) AS v
      FROM mats m JOIN dl ON dl.mat = m.mat
     WHERE m.mat IS NOT NULL
     GROUP BY 1, 2
  ), ranked AS (
    SELECT per.*, sum(per.v) OVER (PARTITION BY per.product_group) AS gv,
           row_number() OVER (PARTITION BY per.product_group ORDER BY per.v DESC, per.division_id) AS rk
      FROM per
  )
  SELECT r.product_group, r.division_id, sd.name, r.v, r.gv
    FROM ranked r
    JOIN public.sales_divisions sd ON sd.id = r.division_id AND sd.company_id = p_company
   WHERE r.rk = 1 AND r.v > 0 AND public.erp_can_access(p_company)
   ORDER BY r.product_group
$$;
REVOKE ALL ON FUNCTION public.forecast_group_division_suggestions(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.forecast_group_division_suggestions(uuid) FROM anon;   -- Supabase grants anon by default
GRANT EXECUTE ON FUNCTION public.forecast_group_division_suggestions(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. Table, RLS on, 2 policies, the trigger. → t, 2, 1
SELECT c.relrowsecurity AS rls_on,
       (SELECT count(*) FROM pg_policies WHERE tablename = 'forecast_group_divisions') AS policies,
       (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.forecast_group_divisions'::regclass AND NOT tgisinternal) AS triggers
  FROM pg_class c WHERE c.oid = 'public.forecast_group_divisions'::regclass;

-- V2. The suggestion function: definer, authenticated yes, anon no. → t, t, f
SELECT p.prosecdef AS security_definer,
       has_function_privilege('authenticated', 'public.forecast_group_division_suggestions(uuid)', 'EXECUTE') AS authenticated_can,
       has_function_privilege('anon', 'public.forecast_group_division_suggestions(uuid)', 'EXECUTE') AS anon_can
  FROM pg_proc p WHERE p.oid = 'public.forecast_group_division_suggestions(uuid)'::regprocedure;

-- V3. Nobody signed in (the SQL editor) gets no suggestion. → 0
SELECT count(*) FROM public.forecast_group_division_suggestions((SELECT id FROM public.companies ORDER BY name LIMIT 1));


-- ============================================================================
-- ROLLBACK — only if needed.
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.forecast_group_division_suggestions(uuid);
-- DROP TABLE IF EXISTS public.forecast_group_divisions;
-- DROP FUNCTION IF EXISTS public.forecast_group_divisions_stamp();
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
