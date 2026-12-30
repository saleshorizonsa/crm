-- ============================================================================
-- forecast_source_pack — one read per year of ERP history instead of one per
-- 1,000 rows. Written 2026-12-28. Applied on CRM TEST only; NOT APPLIED on the
-- live database. Needs forecast_source_windows.
--
-- WHY: the API returns at most 1,000 rows a call, and every page of a year totals
-- that year again. JASCO Steels from 2006 needed about 130 calls, which used up
-- the database's processor and pushed other reads over the 8 s limit.
--
-- WHAT: one read function that returns a year's rows as a single JSON list.
-- It only calls the *_between functions, as the signed-in person, so the rows
-- and the access rules are theirs. No table, row, policy or function is changed.
-- ORDER: either order is safe. Without this file the app reads page by page.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.forecast_source_pack(p_kind text, p_company uuid, p_from date, p_to date)
 RETURNS json
 LANGUAGE plpgsql STABLE SET search_path TO 'public'
AS $function$
DECLARE r json;
BEGIN
  IF p_kind = 'months' THEN
    SELECT json_agg(t ORDER BY t.month, t.customer_code, t.product_group, t.material_code, t.unit) INTO r
      FROM public.forecast_source_months_between(p_company, p_from, p_to) t;
  ELSIF p_kind = 'orders' THEN
    SELECT json_agg(t ORDER BY t.customer_code, t.order_day) INTO r
      FROM public.forecast_source_orders_between(p_company, p_from, p_to) t;
  ELSIF p_kind = 'mine' THEN
    SELECT json_agg(t ORDER BY t.month, t.customer_code, t.product_group, t.material_code, t.unit) INTO r
      FROM public.forecast_history_for_me_between(p_company, p_from, p_to) t;
  ELSE
    RAISE EXCEPTION 'Unknown kind %', p_kind USING ERRCODE = '22023';
  END IF;
  RETURN COALESCE(r, '[]'::json);
END;
$function$;

REVOKE ALL ON FUNCTION public.forecast_source_pack(text, uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forecast_source_pack(text, uuid, date, date) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;

-- VERIFY: definer false, anon false, signed-in true.
SELECT prosecdef AS definer, has_function_privilege('anon', oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', oid, 'EXECUTE') AS signed_in_exec
  FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'forecast_source_pack';

-- ROLLBACK (only if needed; the app then reads page by page):
-- DROP FUNCTION IF EXISTS public.forecast_source_pack(text, uuid, date, date);
-- NOTIFY pgrst, 'reload schema';
