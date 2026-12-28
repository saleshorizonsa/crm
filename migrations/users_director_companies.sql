-- ============================================================================
-- users_director_companies — a director sees the people of all their companies.
-- Written 2026-12-28. NOT APPLIED anywhere yet.
--
-- WHY: users_select_own_and_company shows a director only the people of their
-- main company (users.company_id). A director with more companies ticked in
-- director_companies gets an empty list there: the Forecast page shows "Salesman"
-- instead of names, and no teams.
-- WHAT: one more SELECT policy. Read only. Nobody else's access changes; the
-- view-only rule (ticked companies) still applies on top.
-- ============================================================================
BEGIN;
DROP POLICY IF EXISTS users_select_director_companies ON public.users;
CREATE POLICY users_select_director_companies ON public.users FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) = 'director'
     AND company_id = ANY (ARRAY(SELECT dc.company_id FROM public.director_companies dc
                                  WHERE dc.user_id = (SELECT auth.uid()))));
COMMIT;

-- VERIFY: one row.
SELECT policyname, cmd, qual FROM pg_policies WHERE tablename = 'users' AND policyname = 'users_select_director_companies';

-- ROLLBACK: DROP POLICY IF EXISTS users_select_director_companies ON public.users;
