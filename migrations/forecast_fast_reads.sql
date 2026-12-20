-- ============================================================================
-- forecast_fast_reads — a forecast run's lines, back-test and month factors read
-- with ONE access check per run instead of one per row.
-- APPLIED 2026-12-20 to the live database (Supabase migration forecast_fast_reads), on the
-- user's request. Before/after fingerprints (count + md5 of lines, back-test, factors) identical
-- for admin, director, head, manager and salesman users across 3 companies; reads 1.3 s -> 3-10 ms.
-- VERIFY: 6 policies per run. Write check (rolled back): director can insert a line, manager refused.
-- Forecast page ERP view on Preview: 1.9 s (was 8.6-10.7 s).
-- Written 2026-12-20. Needs migrations/forecast_phase1.sql (applied).
--
-- WHY: the read and write policies on forecast_lines, forecast_month_factors and
-- forecast_backtest call erp_can_access(forecast_run_company(run_id)) for every
-- row. Measured on the live data, 20 Dec, run ef6a33a5 (1,800 lines), as Nader:
--   sum(value) of the run's lines        30 ms as owner, 1,430 ms through RLS
--   the policy's own predicate           339 ms per-row  vs  1.3 ms per-run
-- In the browser one page of forecast_lines took 3.5–8 s: the Forecast page's
-- ERP view needed 8–11 s to open, and Settings → ERP data → Forecast → View is
-- slow for the same reason. It grows with every run kept.
--
-- WHAT: the same six policies, same names, roles and commands, with the same
-- rule written so Postgres checks it once per run:
--   run_id IN (SELECT r.id FROM forecast_runs r WHERE <rule>(r.company_id))
-- Same visibility: forecast_runs' own read policy is erp_can_access(company_id),
-- and a run's company never changes (forecast_runs_guard), so the runs this
-- subquery sees are exactly the runs forecast_run_company() would accept. The
-- write rule (forecast_can_write) already implies the read rule.
-- Not changed: forecast_runs' policies (one row per run, already cheap), the
-- locked-run guard triggers, functions, grants and data.
-- ============================================================================

-- ============================================================================
-- PREVIEW — read-only. The six policies as they are now.
-- ============================================================================
SELECT tablename, policyname, cmd, qual, with_check
  FROM pg_policies
 WHERE schemaname = 'public'
   AND tablename IN ('forecast_lines', 'forecast_month_factors', 'forecast_backtest')
 ORDER BY 1, 2;

-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

DROP POLICY IF EXISTS forecast_lines_read ON public.forecast_lines;
DROP POLICY IF EXISTS forecast_lines_write ON public.forecast_lines;
CREATE POLICY forecast_lines_read ON public.forecast_lines
  FOR SELECT TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.erp_can_access(r.company_id)));
CREATE POLICY forecast_lines_write ON public.forecast_lines
  FOR ALL TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_can_write(r.company_id)))
  WITH CHECK (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_can_write(r.company_id)));

DROP POLICY IF EXISTS forecast_month_factors_read ON public.forecast_month_factors;
DROP POLICY IF EXISTS forecast_month_factors_write ON public.forecast_month_factors;
CREATE POLICY forecast_month_factors_read ON public.forecast_month_factors
  FOR SELECT TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.erp_can_access(r.company_id)));
CREATE POLICY forecast_month_factors_write ON public.forecast_month_factors
  FOR ALL TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_can_write(r.company_id)))
  WITH CHECK (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_can_write(r.company_id)));

DROP POLICY IF EXISTS forecast_backtest_read ON public.forecast_backtest;
DROP POLICY IF EXISTS forecast_backtest_write ON public.forecast_backtest;
CREATE POLICY forecast_backtest_read ON public.forecast_backtest
  FOR SELECT TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.erp_can_access(r.company_id)));
CREATE POLICY forecast_backtest_write ON public.forecast_backtest
  FOR ALL TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_can_write(r.company_id)))
  WITH CHECK (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_can_write(r.company_id)));

COMMIT;

-- ============================================================================
-- VERIFY — read-only. Six policies, every one reading forecast_runs once.
-- ============================================================================
SELECT tablename, policyname, cmd,
       qual LIKE '%forecast_runs%' AS per_run_using,
       (with_check IS NULL OR with_check LIKE '%forecast_runs%') AS per_run_check
  FROM pg_policies
 WHERE schemaname = 'public'
   AND tablename IN ('forecast_lines', 'forecast_month_factors', 'forecast_backtest')
 ORDER BY 1, 2;

-- ============================================================================
-- ROLLBACK — only if needed: the policies as forecast_phase1.sql made them.
-- ============================================================================
-- BEGIN;
-- DROP POLICY forecast_lines_read ON public.forecast_lines;
-- DROP POLICY forecast_lines_write ON public.forecast_lines;
-- DROP POLICY forecast_month_factors_read ON public.forecast_month_factors;
-- DROP POLICY forecast_month_factors_write ON public.forecast_month_factors;
-- DROP POLICY forecast_backtest_read ON public.forecast_backtest;
-- DROP POLICY forecast_backtest_write ON public.forecast_backtest;
-- CREATE POLICY forecast_lines_read ON public.forecast_lines
--   FOR SELECT TO authenticated USING (public.erp_can_access(public.forecast_run_company(run_id)));
-- CREATE POLICY forecast_lines_write ON public.forecast_lines
--   FOR ALL TO authenticated USING (public.forecast_can_write(public.forecast_run_company(run_id)))
--   WITH CHECK (public.forecast_can_write(public.forecast_run_company(run_id)));
-- CREATE POLICY forecast_month_factors_read ON public.forecast_month_factors
--   FOR SELECT TO authenticated USING (public.erp_can_access(public.forecast_run_company(run_id)));
-- CREATE POLICY forecast_month_factors_write ON public.forecast_month_factors
--   FOR ALL TO authenticated USING (public.forecast_can_write(public.forecast_run_company(run_id)))
--   WITH CHECK (public.forecast_can_write(public.forecast_run_company(run_id)));
-- CREATE POLICY forecast_backtest_read ON public.forecast_backtest
--   FOR SELECT TO authenticated USING (public.erp_can_access(public.forecast_run_company(run_id)));
-- CREATE POLICY forecast_backtest_write ON public.forecast_backtest
--   FOR ALL TO authenticated USING (public.forecast_can_write(public.forecast_run_company(run_id)))
--   WITH CHECK (public.forecast_can_write(public.forecast_run_company(run_id)));
-- COMMIT;
