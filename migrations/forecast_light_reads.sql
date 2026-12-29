-- ============================================================================
-- forecast_light_reads — the Forecast page's reads, each in one call and only
-- with what the page shows. Written 2026-12-29. Applied on CRM TEST only;
-- NOT APPLIED on the live database.
--
-- WHY: JASCO Steels has 207,000 ERP lines from 2006. The page read them per
-- material and unit (118,000 rows, 21 calls), the month totals file by file, and
-- the saved forecast lines 1,000 at a time. Charts and lists only need month,
-- customer and product group.
--
-- WHAT: three read functions. No table, row, policy or existing function changes.
--   forecast_history_light  same rules as forecast_source_months_between
--                           (p_mine false) and forecast_history_for_me_between
--                           (p_mine true); per month, customer code and group.
--   erp_company_months      net per month of all batches that are not rejected.
--   forecast_run_lines      a run's lines, read AS THE CALLER (row rules apply).
-- ORDER: either order is safe. Without this file the app reads as before.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.forecast_history_light(p_company uuid, p_from date, p_to date, p_mine boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan' SET work_mem TO '16MB'
AS $function$
DECLARE
  v_full boolean;
  v_scope uuid[] := ARRAY[]::uuid[];
  r json;
BEGIN
  IF p_mine THEN
    v_full := COALESCE(public.forecast_full_read(p_company), false);
    IF p_company = public.forecast_my_company() THEN v_scope := COALESCE(public.forecast_my_scope(), ARRAY[]::uuid[]); END IF;
  ELSE
    v_full := COALESCE(public.erp_can_access(p_company), false);
  END IF;
  IF NOT v_full AND cardinality(v_scope) = 0 THEN RETURN json_build_object('c', '[]'::json, 'r', '[]'::json); END IF;

  WITH who AS MATERIALIZED (   -- the customer codes the caller may see
    SELECT x.customer_code AS code, a.contact_id, COALESCE(a.ignored, false) AS ignored, ct.owner_id
      FROM (SELECT DISTINCT l.customer_code FROM public.erp_invoice_lines l
             WHERE l.company_id = p_company AND NOT l.is_internal AND l.invoice_date >= p_from AND l.invoice_date < p_to) x
      LEFT JOIN public.erp_customer_aliases a ON a.company_id = p_company AND a.erp_code = x.customer_code
      LEFT JOIN public.contacts ct ON ct.id = a.contact_id
     WHERE v_full OR (NOT COALESCE(a.ignored, false) AND ct.owner_id = ANY (v_scope))
  ), names AS MATERIALIZED (   -- over the whole history: the page puts several windows together
    SELECT l.customer_code AS code, min(l.customer_name) AS n1, max(l.customer_name) AS n2,
           bool_or(btrim(COALESCE(l.customer_group_code, '')) <> '') AS grouped
      FROM public.erp_invoice_lines l
      JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
     WHERE l.company_id = p_company AND NOT l.is_internal
       AND l.customer_code IN (SELECT code FROM who)
     GROUP BY 1
  ), fine AS (   -- a code with several names or a group code: the page picks the name of its largest row
    SELECT date_trunc('month', l.invoice_date)::date AS m, l.customer_code AS code,
           COALESCE(NULLIF(btrim(l.product_group), ''), '(none)') AS g, l.material_code AS mat, l.unit AS u,
           max(l.customer_name) AS name, max(l.customer_group_code) AS gcode, sum(l.net_amount) AS net
      FROM public.erp_invoice_lines l
      JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
     WHERE l.company_id = p_company AND NOT l.is_internal AND l.invoice_date >= p_from AND l.invoice_date < p_to
       AND l.customer_code IN (SELECT code FROM names WHERE grouped OR n1 IS DISTINCT FROM n2)
     GROUP BY 1, 2, 3, 4, 5
  ), top AS (
    SELECT DISTINCT ON (code) code, name, net FROM fine WHERE COALESCE(name, '') <> '' ORDER BY code, net DESC, m, g, mat, u
  ), grp AS (
    SELECT DISTINCT ON (code) code, btrim(gcode) AS gcode FROM fine WHERE btrim(COALESCE(gcode, '')) <> '' ORDER BY code, m DESC, g DESC, mat DESC, u DESC
  ), light AS (
    SELECT date_trunc('month', l.invoice_date)::date AS m, l.customer_code AS code,
           COALESCE(NULLIF(btrim(l.product_group), ''), '(none)') AS g, sum(l.quantity) AS qty, sum(l.net_amount) AS net
      FROM public.erp_invoice_lines l
      JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
     WHERE l.company_id = p_company AND NOT l.is_internal AND l.invoice_date >= p_from AND l.invoice_date < p_to
       AND l.customer_code IN (SELECT code FROM who)
     GROUP BY 1, 2, 3
  )
  SELECT json_build_object(
    'c', (SELECT COALESCE(json_agg(json_build_array(n.code, COALESCE(t.name, n.n2), t.net, grp.gcode, w.contact_id, w.ignored, CASE WHEN p_mine THEN w.owner_id END)), '[]'::json)
            FROM names n JOIN who w ON w.code = n.code LEFT JOIN top t ON t.code = n.code LEFT JOIN grp ON grp.code = n.code),
    'r', (SELECT COALESCE(json_agg(json_build_array(to_char(m, 'YYYY-MM-DD'), code, g, qty, net) ORDER BY m, code, g), '[]'::json) FROM light)
  ) INTO r;
  RETURN r;
END;
$function$;

CREATE OR REPLACE FUNCTION public.erp_company_months(p_company uuid)
 RETURNS TABLE(month date, export_net numeric)
 LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  IF NOT COALESCE(public.erp_can_access(p_company), false) THEN RETURN; END IF;
  RETURN QUERY
  SELECT date_trunc('month', l.invoice_date)::date, COALESCE(sum(l.net_amount) FILTER (WHERE NOT l.is_internal), 0)
    FROM public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
   WHERE l.company_id = p_company
   GROUP BY 1 ORDER BY 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.forecast_run_lines(p_run uuid)
 RETURNS json
 LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT COALESCE(json_agg(json_build_object(
           'customer_key', f.customer_key, 'customer_name', f.customer_name, 'contact_id', f.contact_id, 'product_group', f.product_group,
           'target_month', f.target_month, 'qty', f.qty, 'value', f.value, 'status', f.status, 'division_id', f.division_id,
           'owner_id', f.owner_id, 'match_status', f.match_status, 'pattern', f.pattern, 'suggested_model', f.suggested_model,
           'model_errors', f.model_errors, 'alt', f.alt) ORDER BY f.id), '[]'::json)
    FROM public.forecast_lines f WHERE f.run_id = p_run
$function$;

REVOKE ALL ON FUNCTION public.forecast_history_light(uuid, date, date, boolean), public.erp_company_months(uuid), public.forecast_run_lines(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forecast_history_light(uuid, date, date, boolean), public.erp_company_months(uuid), public.forecast_run_lines(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;

-- VERIFY: anon false, signed-in true for all three; definer false for forecast_run_lines only.
SELECT proname, prosecdef AS definer, has_function_privilege('anon', oid, 'EXECUTE') AS anon_exec, has_function_privilege('authenticated', oid, 'EXECUTE') AS signed_in_exec
  FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('forecast_history_light', 'erp_company_months', 'forecast_run_lines');

-- ROLLBACK (only if needed; the app then reads as before):
-- DROP FUNCTION IF EXISTS public.forecast_history_light(uuid, date, date, boolean), public.erp_company_months(uuid), public.forecast_run_lines(uuid);
-- NOTIFY pgrst, 'reload schema';
