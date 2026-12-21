-- ============================================================================
-- APPLIED to production 2026-12-21 (by Claude, at the user's request), as migration
-- forecast_runs_read. Written 2026-12-21 (Forecast page, Phase B follow-up).
-- Needs migrations/forecast_phase_b.sql (applied 2026-12-21).
--
-- Closes a gap Phase B left: forecast_runs and forecast_month_factors were still
-- readable by every role that may read ERP data (erp_can_access: admin, director,
-- head, manager). A run's summary holds the company totals (next 12 months, range),
-- so a manager could read the company forecast from the database although the
-- page shows him only his team.
--
-- After this file only admin, director and head (forecast_full_read) read the two
-- tables directly. A manager, supervisor or salesman reads his runs through
-- forecast_runs_for_me(), which leaves the summary out; his lines and back-test
-- rows are unchanged (forecast_phase_b.sql). The month factors are read only by
-- Settings → ERP data → Forecast (admin, director, head).
--
-- Either order with the app is safe: the app on master (c7e9efd) already reads
-- runs through forecast_runs_for_me for every scoped role.
--
-- RUN ORDER: PREVIEW (read-only) → APPLY on its own → VERIFY. ROLLBACK only if needed.
-- ============================================================================


-- ============================================================================
-- PREVIEW — read-only.
-- ============================================================================

-- P1. What this file needs exists (expect no NULL).
SELECT to_regprocedure('public.forecast_full_read(uuid)')          AS forecast_full_read,
       to_regprocedure('public.forecast_runs_for_me(uuid)')        AS forecast_runs_for_me;

-- P2. The two read policies as they are now (expect erp_can_access in both).
SELECT tablename, policyname, qual FROM pg_policies
 WHERE schemaname = 'public' AND tablename IN ('forecast_runs', 'forecast_month_factors') AND cmd = 'SELECT'
 ORDER BY 1;


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

DROP POLICY IF EXISTS forecast_runs_read ON public.forecast_runs;
CREATE POLICY forecast_runs_read ON public.forecast_runs
  FOR SELECT TO authenticated
  USING (public.forecast_full_read(company_id));

DROP POLICY IF EXISTS forecast_month_factors_read ON public.forecast_month_factors;
CREATE POLICY forecast_month_factors_read ON public.forecast_month_factors
  FOR SELECT TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_full_read(r.company_id)));

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. Both read policies use forecast_full_read. → 2 rows, t
SELECT tablename, qual LIKE '%forecast_full_read%' AS full_only FROM pg_policies
 WHERE schemaname = 'public' AND tablename IN ('forecast_runs', 'forecast_month_factors') AND cmd = 'SELECT'
 ORDER BY 1;

-- V2. Nothing else changed. → same counts as before
SELECT (SELECT count(*) FROM public.forecast_runs) AS runs, (SELECT count(*) FROM public.forecast_month_factors) AS factors;


-- ============================================================================
-- ROLLBACK — only if needed: the policies as forecast_fast_reads.sql / forecast_phase1.sql made them.
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS forecast_runs_read ON public.forecast_runs;
-- CREATE POLICY forecast_runs_read ON public.forecast_runs FOR SELECT TO authenticated USING (public.erp_can_access(company_id));
-- DROP POLICY IF EXISTS forecast_month_factors_read ON public.forecast_month_factors;
-- CREATE POLICY forecast_month_factors_read ON public.forecast_month_factors FOR SELECT TO authenticated USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.erp_can_access(r.company_id)));
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
