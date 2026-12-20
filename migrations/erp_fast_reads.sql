-- ============================================================================
-- erp_fast_reads — the ERP data screens' read helpers with ONE access check.
-- APPLIED 2026-12-20 to the live database (Supabase migration erp_fast_reads), on the
-- user's request. Before/after fingerprints of all five reads identical for Nader, Mohamed
-- Kamal and a salesman; VERIFY: 5 definer, authenticated yes, anon no; SQL editor 0 rows.
-- Match customers loads in ~2 s as Nader (was a timeout).
-- Written 2026-12-20. Needs migrations/erp_invoice_data.sql (applied).
--
-- WHY: on 20 Dec 2026 Settings → ERP data → Match customers showed "canceling
-- statement due to statement timeout" on production. The screen's helpers are
-- SECURITY INVOKER, so the RLS policy on erp_invoice_lines runs
-- erp_can_access(company_id) once per line: with 31,555 JASCO PVC lines each call
-- takes seconds (measured as Nader, 20 Dec):
--   erp_customer_codes    6.1 s   Match customers, Customer activity
--   erp_salesmen          5.4 s   Match customers → Salesmen
--   erp_product_groups    5.2 s   Supply flags, product group → division list
--   erp_batch_months      3.7 s   Batches → a batch's months (2021–2023 batch)
--   erp_customer_last_purchase    Customer activity (9 ms today: no batch is
--                                 reconciled yet; it reads every reconciled line)
-- The API stops a statement at 8 s, and two of these run at once on one screen.
-- The same queries with one check, on the live data (read-only, 20 Dec, as
-- Mohamed Kamal): 0.82 s, 0.55 s, 0.05 s, 0.04 s, 0.05 s.
-- Tested on a copy (PGlite): erp-fast-reads-harness/test_erp_fast_reads.cjs, 40/40:
-- identical rows for 7 roles x 12 calls before, after and after rollback; one
-- erp_can_access call per call; anon refused; no policy, grant or data change.
--
-- WHAT: the same five functions, same names, arguments, columns and rows, made
-- SECURITY DEFINER with the access rule checked ONCE per call — the pattern
-- forecast_source_months has used since 14 Dec (forecast_phase1 fast reads).
-- Same visibility: a caller erp_can_access refuses gets no rows; anon cannot
-- call them at all (today anon can call them and RLS returns nothing).
-- The app code does not change. No table, policy or data changes.
--
-- Not changed: erp_reconcile_batch (2.3–2.7 s; it writes, and stays under the
-- caller's RLS) and the upload (writes through RLS too).
-- ============================================================================

-- ============================================================================
-- PREVIEW — read-only.
-- ============================================================================

-- P1. What this file needs exists (expect no NULL).
SELECT to_regprocedure('public.erp_can_access(uuid)')              AS erp_can_access,
       to_regclass('public.erp_invoice_lines')                     AS erp_invoice_lines,
       to_regclass('public.erp_import_batches')                    AS erp_import_batches,
       to_regclass('public.erp_customer_aliases')                  AS erp_customer_aliases,
       to_regclass('public.erp_salesman_aliases')                  AS erp_salesman_aliases;

-- P2. The five functions as they are now (expect 5 rows, definer false).
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef AS definer,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_call
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('erp_customer_codes', 'erp_salesmen', 'erp_product_groups',
                     'erp_batch_months', 'erp_customer_last_purchase')
 ORDER BY 1;

-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

-- Every ERP customer code of the company with its pair (contact_id / ignored).
CREATE OR REPLACE FUNCTION public.erp_customer_codes(p_company uuid)
RETURNS TABLE (customer_code text, customer_name text, customer_group_code text, lines bigint,
               net_amount numeric, contact_id uuid, ignored boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT l.customer_code, max(l.customer_name), max(l.customer_group_code), count(*),
         sum(l.net_amount) FILTER (WHERE NOT l.is_internal), a.contact_id, COALESCE(a.ignored, false)
    FROM public.erp_invoice_lines l
    LEFT JOIN public.erp_customer_aliases a ON a.company_id = l.company_id AND a.erp_code = l.customer_code
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company
   GROUP BY l.customer_code, a.contact_id, a.ignored
   ORDER BY 1
$$;
REVOKE ALL ON FUNCTION public.erp_customer_codes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_customer_codes(uuid) TO authenticated;

-- ERP salesmen of a company, paired or not.
CREATE OR REPLACE FUNCTION public.erp_salesmen(p_company uuid)
RETURNS TABLE (erp_salesman text, lines bigint, net_amount numeric, user_id uuid, ignored boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT l.salesman_raw, count(*), sum(l.net_amount) FILTER (WHERE NOT l.is_internal),
         s.user_id, COALESCE(s.ignored, false)
    FROM public.erp_invoice_lines l
    LEFT JOIN public.erp_salesman_aliases s ON s.company_id = l.company_id AND s.erp_salesman = l.salesman_raw
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company AND l.salesman_raw IS NOT NULL
   GROUP BY l.salesman_raw, s.user_id, s.ignored
   ORDER BY 3 DESC NULLS LAST, 1
$$;
REVOKE ALL ON FUNCTION public.erp_salesmen(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_salesmen(uuid) TO authenticated;

-- Last purchase per CRM customer, from reconciled, non-internal invoices.
CREATE OR REPLACE FUNCTION public.erp_customer_last_purchase(p_company uuid)
RETURNS TABLE (contact_id uuid, last_purchase date, invoices bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT l.contact_id, max(l.invoice_date), count(DISTINCT l.invoice_no)
    FROM public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status = 'reconciled'
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company AND l.contact_id IS NOT NULL
     AND NOT l.is_internal AND l.doc_type = 'invoice' AND l.net_amount > 0
   GROUP BY l.contact_id
$$;
REVOKE ALL ON FUNCTION public.erp_customer_last_purchase(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_customer_last_purchase(uuid) TO authenticated;

-- The product groups seen in the company's lines (any batch).
CREATE OR REPLACE FUNCTION public.erp_product_groups(p_company uuid)
RETURNS TABLE (product_group text, lines bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT l.product_group, count(*) FROM public.erp_invoice_lines l
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company AND l.product_group IS NOT NULL
   GROUP BY 1 ORDER BY 1
$$;
REVOKE ALL ON FUNCTION public.erp_product_groups(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_product_groups(uuid) TO authenticated;

-- A batch's months: what the ERP lines say, for reconciliation. The batch's
-- company is read once and checked once.
CREATE OR REPLACE FUNCTION public.erp_batch_months(p_batch uuid)
RETURNS TABLE (month date, export_net numeric, internal_net numeric, lines bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT date_trunc('month', l.invoice_date)::date,
         COALESCE(sum(l.net_amount) FILTER (WHERE NOT l.is_internal), 0),
         COALESCE(sum(l.net_amount) FILTER (WHERE l.is_internal), 0),
         count(*)
    FROM public.erp_invoice_lines l
   WHERE public.erp_can_access((SELECT b.company_id FROM public.erp_import_batches b WHERE b.id = p_batch))
     AND l.batch_id = p_batch
   GROUP BY 1 ORDER BY 1
$$;
REVOKE ALL ON FUNCTION public.erp_batch_months(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_batch_months(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. The five functions now (expect 5 rows: definer true, authenticated true, anon false).
SELECT p.proname, p.prosecdef AS definer,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_call,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_call
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('erp_customer_codes', 'erp_salesmen', 'erp_product_groups',
                     'erp_batch_months', 'erp_customer_last_purchase')
 ORDER BY 1;

-- V2. From the SQL editor (no signed-in user) every helper returns nothing
-- (expect 0 for each: erp_can_access refuses a caller with no role).
SELECT (SELECT count(*) FROM public.erp_customer_codes(c.id))         AS customer_codes,
       (SELECT count(*) FROM public.erp_salesmen(c.id))               AS salesmen,
       (SELECT count(*) FROM public.erp_product_groups(c.id))         AS product_groups,
       (SELECT count(*) FROM public.erp_customer_last_purchase(c.id)) AS last_purchase
  FROM (SELECT DISTINCT company_id AS id FROM public.erp_import_batches LIMIT 1) c;

-- ============================================================================
-- ROLLBACK — only if needed.
-- ============================================================================
-- Rollback = run the five CREATE OR REPLACE FUNCTION blocks for these names from
-- migrations/erp_invoice_data.sql again (SECURITY INVOKER), then:
-- GRANT EXECUTE ON FUNCTION public.erp_customer_codes(uuid), public.erp_salesmen(uuid),
--   public.erp_product_groups(uuid), public.erp_batch_months(uuid),
--   public.erp_customer_last_purchase(uuid) TO PUBLIC;
-- NOTIFY pgrst, 'reload schema';
