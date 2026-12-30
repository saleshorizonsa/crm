-- ============================================================================
-- forecast_single_manager — JASCO PVC's only manager reads the whole company's
-- forecast, as the director does. Written 2026-12-30. APPLIED on CRM TEST and on the live
-- database (30 Dec 2026). Needs forecast_phase_b.sql and forecast_runs_read.sql.
--
-- WHY: Nader (whole company) and Mohamed Kamal (his team) saw different totals:
-- 25 ERP customers without a salesman and the new customers estimate belong to no team.
--
-- WHAT: forecast_whole_read() = forecast_full_read(), or the active manager of
-- JASCO PVC while no other active manager is in that company. It replaces
-- forecast_full_read() in the five READ policies of the forecast tables.
-- Not changed: who may propose, change, withdraw, approve, run or lock, and every
-- other person and company. A manager could already read his company's ERP sales.
-- Another company (IMDADAT also has one manager) is added only when asked for.
-- ORDER: either order is safe. Without this file the manager sees his team only.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.forecast_single_manager(p_company uuid)
 RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT p_company = 'adf8ee78-cf78-4f02-932c-989a214bdd78'::uuid   -- JASCO PVC
     AND EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = auth.uid() AND u.company_id = p_company AND u.role::text = 'manager' AND u.is_active)
     AND NOT EXISTS (SELECT 1 FROM public.users o
                      WHERE o.id <> auth.uid() AND o.company_id = p_company AND o.role::text = 'manager' AND o.is_active)
$function$;

CREATE OR REPLACE FUNCTION public.forecast_whole_read(p_company uuid)
 RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE(public.forecast_full_read(p_company), false) OR COALESCE(public.forecast_single_manager(p_company), false)
$function$;

REVOKE ALL ON FUNCTION public.forecast_single_manager(uuid), public.forecast_whole_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forecast_single_manager(uuid), public.forecast_whole_read(uuid) TO authenticated;

ALTER POLICY forecast_runs_read ON public.forecast_runs USING (public.forecast_whole_read(company_id));
ALTER POLICY forecast_month_factors_read ON public.forecast_month_factors
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_whole_read(r.company_id)));
ALTER POLICY forecast_lines_read ON public.forecast_lines
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_whole_read(r.company_id))
         OR (owner_id = ANY ((SELECT public.forecast_my_scope())::uuid[]) AND run_id IN (SELECT public.forecast_my_run_ids())));
ALTER POLICY forecast_backtest_read ON public.forecast_backtest
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_whole_read(r.company_id))
         OR (level = 'salesman' AND level_id = ANY ((SELECT public.forecast_my_scope())::text[]) AND run_id IN (SELECT public.forecast_my_run_ids())));
ALTER POLICY forecast_adjustments_read ON public.forecast_adjustments
  USING (public.forecast_whole_read(company_id)
         OR (company_id = (SELECT public.forecast_my_company())
             AND (owner_id = ANY ((SELECT public.forecast_my_scope())::uuid[]) OR proposed_by = auth.uid())));

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ROLLBACK: the same five ALTER POLICY statements with forecast_full_read in place of
--   forecast_whole_read, then DROP FUNCTION public.forecast_whole_read(uuid), public.forecast_single_manager(uuid);
