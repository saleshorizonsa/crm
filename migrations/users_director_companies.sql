-- ============================================================================
-- users_director_companies — a director sees the people of all their companies.
-- Written 2026-12-28. Applied on CRM TEST only; NOT APPLIED on the live database.
--
-- WHY: users_select_own_and_company shows a director only the people of their
-- main company (users.company_id). A director with more companies ticked in
-- director_companies gets an empty list there: the Forecast page shows "Salesman"
-- instead of names, and no teams.
-- WHAT: one more SELECT policy. Read only. Nobody else's access changes; the
-- view-only rule (ticked companies) still applies on top.
-- ============================================================================
BEGIN;
-- Definer: director_companies' own rules read users, so a plain subquery here recurses.
CREATE OR REPLACE FUNCTION public.my_director_companies()
 RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $f$
  SELECT ARRAY(SELECT dc.company_id FROM public.director_companies dc
                 JOIN public.users u ON u.id = dc.user_id
                WHERE dc.user_id = auth.uid() AND u.role::text = 'director' AND u.is_active)
$f$;
REVOKE ALL ON FUNCTION public.my_director_companies() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_director_companies() TO authenticated;

DROP POLICY IF EXISTS users_select_director_companies ON public.users;
CREATE POLICY users_select_director_companies ON public.users FOR SELECT TO authenticated
  USING (company_id = ANY ((SELECT public.my_director_companies())::uuid[]));
COMMIT;

-- VERIFY: one row.
SELECT policyname, cmd, qual FROM pg_policies WHERE tablename = 'users' AND policyname = 'users_select_director_companies';

-- ROLLBACK: DROP POLICY IF EXISTS users_select_director_companies ON public.users;
--           DROP FUNCTION IF EXISTS public.my_director_companies();
