-- ============================================================================
-- forecast_source_windows — the forecast reads the ERP lines one year at a time.
-- Applied on CRM TEST only; NOT APPLIED on the live database. Written 2026-12-28. Needs forecast_phase1, forecast_phase_b and
-- forecast_history_fast (all applied).
--
-- WHY: every page of 1,000 rows of forecast_source_months() totals ALL the
-- company's lines again. JASCO PVC (31,555 lines) takes 1.3 s a page. JASCO Steels
-- from 2006 is 207,071 lines and 118,202 rows: about 119 pages of 4-9 s each,
-- against the 8 s limit, and the Forecast page asks for them in parallel.
--
-- WHAT: four new read functions. The three *_between functions are the existing
-- ones with a date range (p_from included, p_to excluded), so each call totals one
-- year only, through the (company_id, invoice_date) index. Same rows, same access
-- rules. forecast_source_span() gives the first and last month loaded.
-- No table, row, policy or existing function is changed.
--
-- ORDER: either order is safe. Without this file the app reads as before.
-- RUN ORDER: APPLY on its own → VERIFY. ROLLBACK only if needed.
-- ============================================================================


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

-- The period loaded (batches not rejected): the caller's own company, or one whose ERP data he may read.
CREATE OR REPLACE FUNCTION public.forecast_source_span(p_company uuid)
 RETURNS TABLE(first_month date, last_month date)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT date_trunc('month', min(b.period_from))::date, date_trunc('month', max(b.period_to))::date
    FROM public.erp_import_batches b
   WHERE (public.erp_can_access(p_company) OR p_company = public.forecast_my_company())
     AND b.company_id = p_company AND b.status <> 'rejected' AND b.row_count > 0
$function$;

CREATE OR REPLACE FUNCTION public.forecast_source_months_between(p_company uuid, p_from date, p_to date)
 RETURNS TABLE(month date, customer_code text, customer_name text, customer_group_code text, contact_id uuid, ignored boolean, product_group text, material_code text, unit text, quantity numeric, net_amount numeric)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT date_trunc('month', l.invoice_date)::date,
         l.customer_code, max(l.customer_name), max(l.customer_group_code),
         a.contact_id, COALESCE(a.ignored, false),
         COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit,
         sum(l.quantity), sum(l.net_amount)
    FROM public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
    LEFT JOIN public.erp_customer_aliases a ON a.company_id = l.company_id AND a.erp_code = l.customer_code
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company AND NOT l.is_internal
     AND l.invoice_date >= p_from AND l.invoice_date < p_to
   GROUP BY 1, l.customer_code, a.contact_id, a.ignored,
            COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit
   ORDER BY 1, 2, 7, 8, 9
$function$;

CREATE OR REPLACE FUNCTION public.forecast_source_orders_between(p_company uuid, p_from date, p_to date)
 RETURNS TABLE(customer_code text, order_day date)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT DISTINCT l.customer_code, l.invoice_date
    FROM public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company AND NOT l.is_internal AND l.doc_type = 'invoice' AND l.net_amount > 0
     AND l.invoice_date >= p_from AND l.invoice_date < p_to
   ORDER BY 1, 2
$function$;

CREATE OR REPLACE FUNCTION public.forecast_history_for_me_between(p_company uuid, p_from date, p_to date)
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
   WHERE l.company_id = p_company AND NOT l.is_internal AND l.invoice_date >= p_from AND l.invoice_date < p_to
     AND (me.f OR (NOT COALESCE(a.ignored, false) AND ct.owner_id = ANY (me.s)))
   GROUP BY 1, l.customer_code, a.contact_id, a.ignored,
            COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit, ct.owner_id
   ORDER BY 1, 2, 7, 8, 9
$function$;

REVOKE ALL ON FUNCTION public.forecast_source_span(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.forecast_source_months_between(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.forecast_source_orders_between(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.forecast_history_for_me_between(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forecast_source_span(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.forecast_source_months_between(uuid, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.forecast_source_orders_between(uuid, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.forecast_history_for_me_between(uuid, date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only. Four rows: definer true, anon false, signed-in true.
-- ============================================================================
SELECT proname, prosecdef AS definer, has_function_privilege('anon', oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', oid, 'EXECUTE') AS signed_in_exec
  FROM pg_proc
 WHERE pronamespace = 'public'::regnamespace
   AND proname IN ('forecast_source_span', 'forecast_source_months_between', 'forecast_source_orders_between', 'forecast_history_for_me_between')
 ORDER BY 1;


-- ============================================================================
-- ROLLBACK — only if needed. The app then reads as before.
-- ============================================================================
-- DROP FUNCTION IF EXISTS public.forecast_source_span(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_source_months_between(uuid, date, date);
-- DROP FUNCTION IF EXISTS public.forecast_source_orders_between(uuid, date, date);
-- DROP FUNCTION IF EXISTS public.forecast_history_for_me_between(uuid, date, date);
-- NOTIFY pgrst, 'reload schema';
