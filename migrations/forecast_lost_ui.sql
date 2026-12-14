-- ============================================================================
-- APPLIED to production 2026-12-14 (by Claude, at the user's request), as migration
-- forecast_lost_ui. Written 2026-12-14 (session 52 — "Lost" confirmation screen).
-- Needs migrations/forecast_phase1.sql (applied 2026-12-14).
--
-- ONE READ FUNCTION, additive only: forecast_customer_status(p_contacts uuid[])
-- tells a user what the latest forecast run thinks of the CRM customers they
-- may see — status (Active / At risk / Lapsed / Sparse), the status factor,
-- and the date of the customer's last ERP invoice. No forecast value is
-- returned. Salesmen cannot read ERP data or forecast lines, so this is
-- SECURITY DEFINER and returns only:
--   * customers the caller owns, or whose owner is in the caller's hierarchy
--     (the same test as the contacts SELECT policy: can_manage_user_contacts), or
--   * any customer of a company whose ERP data the caller may read
--     (erp_can_access — admin, director, head, manager).
-- "Latest run" per company: the newest run month; within it a locked run
-- before a preview; then the newest.
--
-- Either order with the app is safe: the badge and the filter in Customers
-- appear only when this function exists. The "Lost" button needs nothing
-- here (contacts.forecast_lost_at is from forecast_phase1.sql).
--
-- RUN ORDER: PREVIEW (read-only) → APPLY on its own → VERIFY. ROLLBACK only if
-- needed.
-- ============================================================================


-- ============================================================================
-- PREVIEW — read-only.
-- ============================================================================

-- P1. What this file needs exists (expect 4 values, none NULL).
SELECT to_regclass('public.forecast_lines')                              AS forecast_lines,
       to_regprocedure('public.erp_can_access(uuid)')                    AS erp_can_access,
       to_regprocedure('public.can_manage_user_contacts(uuid,uuid)')     AS can_manage_user_contacts,
       to_regprocedure('public.forecast_simple_enabled()')               AS forecast_simple_enabled;

-- P2. Not there yet (expect NULL).
SELECT to_regprocedure('public.forecast_customer_status(uuid[])') AS forecast_customer_status;


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.forecast_lines') IS NULL THEN
    RAISE EXCEPTION 'forecast_lines was not found — apply migrations/forecast_phase1.sql first. Stop.';
  END IF;
  IF to_regprocedure('public.can_manage_user_contacts(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'can_manage_user_contacts(uuid,uuid) was not found — stop.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.forecast_customer_status(p_contacts uuid[] DEFAULT NULL)
RETURNS TABLE (contact_id uuid, company_id uuid, run_id uuid, run_month date, data_through date,
               run_status text, status text, status_factor numeric, last_order date)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH latest AS (
    SELECT DISTINCT ON (r.company_id) r.id, r.company_id, r.run_month, r.data_through, r.status
      FROM public.forecast_runs r
     ORDER BY r.company_id, r.run_month DESC, (r.status = 'locked') DESC, r.created_at DESC
  ), per AS (
    SELECT l.contact_id, lt.company_id, lt.id AS run_id, lt.run_month, lt.data_through, lt.status AS run_status,
           -- one CRM customer may hold several ERP keys: the most active one speaks for it
           (array_agg(l.status ORDER BY l.status_factor DESC, l.status))[1] AS status,
           max(l.status_factor) AS status_factor
      FROM latest lt
      JOIN public.forecast_lines l ON l.run_id = lt.id
     WHERE l.contact_id IS NOT NULL
       AND (p_contacts IS NULL OR l.contact_id = ANY (p_contacts))
     GROUP BY l.contact_id, lt.company_id, lt.id, lt.run_month, lt.data_through, lt.status
  )
  SELECT p.contact_id, p.company_id, p.run_id, p.run_month, p.data_through, p.run_status,
         p.status, p.status_factor,
         (SELECT max(il.invoice_date)
            FROM public.erp_customer_aliases a
            JOIN public.erp_invoice_lines il ON il.company_id = a.company_id AND il.customer_code = a.erp_code
            JOIN public.erp_import_batches b ON b.id = il.batch_id AND b.status <> 'rejected'
           WHERE a.company_id = p.company_id AND a.contact_id = p.contact_id AND NOT a.ignored
             AND NOT il.is_internal AND il.doc_type = 'invoice' AND il.net_amount > 0)
    FROM per p
    JOIN public.contacts ct ON ct.id = p.contact_id
   WHERE auth.uid() IS NOT NULL
     AND (ct.owner_id = auth.uid()
          OR public.can_manage_user_contacts(auth.uid(), ct.owner_id)
          OR public.erp_can_access(p.company_id))
$$;
REVOKE ALL ON FUNCTION public.forecast_customer_status(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.forecast_customer_status(uuid[]) FROM anon;   -- Supabase grants anon by default
GRANT EXECUTE ON FUNCTION public.forecast_customer_status(uuid[]) TO authenticated;
COMMENT ON FUNCTION public.forecast_customer_status(uuid[]) IS
  'Session 52: the latest forecast run''s status and last ERP invoice date for the CRM customers the caller may see. No values.';

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. The function exists, is SECURITY DEFINER, and anon cannot run it. → t, t, f
SELECT p.prosecdef AS security_definer,
       has_function_privilege('authenticated', 'public.forecast_customer_status(uuid[])', 'EXECUTE') AS authenticated_can,
       has_function_privilege('anon', 'public.forecast_customer_status(uuid[])', 'EXECUTE') AS anon_can
  FROM pg_proc p WHERE p.oid = 'public.forecast_customer_status(uuid[])'::regprocedure;

-- V2. From the SQL editor (no signed-in user) it returns nothing. → 0
SELECT count(*) FROM public.forecast_customer_status();


-- ============================================================================
-- ROLLBACK — only if needed.
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.forecast_customer_status(uuid[]);
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
