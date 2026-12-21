-- ============================================================================
-- APPLIED to production 2026-12-21 (by Claude, at the user's request), as migration
-- forecast_history_fast. Written 2026-12-21. Needs migrations/forecast_phase_b.sql (applied).
--
-- "ERP history could not be read: canceling statement due to statement timeout"
-- on the Forecast page for managers, supervisors and salesmen.
--
-- forecast_history_for_me() puts the caller's access (forecast_full_read, and the
-- team scope) in a one-row CTE. PostgreSQL inlines a CTE used once, so both were
-- evaluated for EVERY invoice line (8,098 lines → ~7 s a call), and the page reads
-- the history in ~7 parallel pages, each a full call, against the 8 s limit.
-- MATERIALIZED makes the CTE run once per call. Nothing else changes: same
-- signature, same rows.
--
-- Measured on production in a rolled-back transaction (21 Dec 2026, from 2024-12):
--   before: 6,985 ms a call; Nader 6,599 rows, 34,729,409 SAR
--   after : 3 calls in 896 ms; Nader 6,599 rows, 34,729,409 SAR; Amer 4,316 rows
--
-- RUN ORDER: APPLY on its own → VERIFY. ROLLBACK only if needed.
-- ============================================================================


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.forecast_history_for_me(p_company uuid, p_from date)
 RETURNS TABLE(month date, customer_code text, customer_name text, customer_group_code text, contact_id uuid, ignored boolean, product_group text, material_code text, unit text, quantity numeric, net_amount numeric, owner_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  WITH me AS MATERIALIZED (SELECT public.forecast_full_read(p_company) AS f,
                     CASE WHEN p_company = public.forecast_my_company() THEN public.forecast_my_scope() ELSE ARRAY[]::uuid[] END AS s)
  SELECT date_trunc('month', l.invoice_date)::date,
         l.customer_code, max(l.customer_name), max(l.customer_group_code),
         a.contact_id, COALESCE(a.ignored, false),
         COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit,
         sum(l.quantity), sum(l.net_amount), ct.owner_id
    FROM me, public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
    LEFT JOIN public.erp_customer_aliases a ON a.company_id = l.company_id AND a.erp_code = l.customer_code
    LEFT JOIN public.contacts ct ON ct.id = a.contact_id
   WHERE l.company_id = p_company AND NOT l.is_internal AND l.invoice_date >= p_from
     AND (me.f OR (NOT COALESCE(a.ignored, false) AND ct.owner_id = ANY (me.s)))
   GROUP BY 1, l.customer_code, a.contact_id, a.ignored,
            COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit, ct.owner_id
   ORDER BY 1, 2, 7, 8, 9
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. The function has the MATERIALIZED CTE, is still SECURITY DEFINER, anon cannot run it. → t, t, f
SELECT pg_get_functiondef('public.forecast_history_for_me(uuid,date)'::regprocedure) LIKE '%AS MATERIALIZED%' AS materialized,
       (SELECT prosecdef FROM pg_proc WHERE oid = 'public.forecast_history_for_me(uuid,date)'::regprocedure) AS definer,
       has_function_privilege('anon', 'public.forecast_history_for_me(uuid,date)', 'EXECUTE') AS anon_exec;


-- ============================================================================
-- ROLLBACK — only if needed: the same function without MATERIALIZED (forecast_phase_b.sql).
-- ============================================================================
-- Re-run the forecast_history_for_me block of migrations/forecast_phase_b.sql.
