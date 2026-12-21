-- plan_records_team_rls.sql — APPLIED to production 21 Dec 2026 (user approved; checked live after)
--
-- opportunities and future_orders: create / edit / delete / reassign only for
-- your own records, your reporting line's, or as a director / head / admin.
--
-- Before: SELECT was scoped to the team, but INSERT, UPDATE and DELETE only
-- checked the company. So, through the API (the screens already limit this):
--   * anyone could create a plan item or future order owned by anyone in the
--     company, or hand their own record to anyone (WITH CHECK = company only);
--   * a manager, who reads the whole company, could edit or delete another
--     manager's team's records (JASCO Steels has three managers).
--
-- After: the same company check as before, AND one of
--   * the record is the caller's own (owner_id = auth.uid());
--   * the owner is anywhere below the caller in the supervisor_id line,
--     ACTIVE OR NOT — a manager must still be able to reassign the records of
--     someone who has left (24 opportunities and 5 future orders today belong
--     to inactive users);
--   * the caller is a director, head or admin.
-- UPDATE checks both the old row and the new one, so a record can only be
-- reassigned to someone the caller could have created it for.
--
-- Matches deals ("... in hierarchy" policies, can_manage_user_contacts), with
-- two differences: any depth of the reporting line (not two levels), and
-- 'head' counts as a director, as the SELECT policies here already treat it.
-- SELECT policies are unchanged.

CREATE OR REPLACE FUNCTION public.can_write_owned_record(p_company uuid, p_owner uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_company IN (
      SELECT u.company_id FROM public.users u WHERE u.id = auth.uid()
      UNION
      SELECT dc.company_id FROM public.director_companies dc WHERE dc.user_id = auth.uid()
    )
    AND (
      p_owner = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.users me
        WHERE me.id = auth.uid() AND me.role::text IN ('director', 'head', 'admin')
      )
      OR EXISTS (
        WITH RECURSIVE down AS (
          SELECT u.id, 1 AS lvl FROM public.users u WHERE u.supervisor_id = auth.uid()
          UNION
          SELECT u.id, d.lvl + 1 FROM public.users u JOIN down d ON u.supervisor_id = d.id
          WHERE d.lvl < 10
        )
        SELECT 1 FROM down WHERE down.id = p_owner
      )
    );
$$;

REVOKE ALL ON FUNCTION public.can_write_owned_record(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_write_owned_record(uuid, uuid) TO authenticated;

-- opportunities
DROP POLICY IF EXISTS opportunities_insert_company ON public.opportunities;
DROP POLICY IF EXISTS opportunities_update_company ON public.opportunities;
DROP POLICY IF EXISTS opportunities_delete_company ON public.opportunities;
CREATE POLICY opportunities_insert_team ON public.opportunities FOR INSERT
  WITH CHECK (public.can_write_owned_record(company_id, owner_id));
CREATE POLICY opportunities_update_team ON public.opportunities FOR UPDATE
  USING (public.can_write_owned_record(company_id, owner_id))
  WITH CHECK (public.can_write_owned_record(company_id, owner_id));
CREATE POLICY opportunities_delete_team ON public.opportunities FOR DELETE
  USING (public.can_write_owned_record(company_id, owner_id));

-- future_orders
DROP POLICY IF EXISTS future_orders_insert_company ON public.future_orders;
DROP POLICY IF EXISTS future_orders_update_company ON public.future_orders;
DROP POLICY IF EXISTS future_orders_delete_company ON public.future_orders;
CREATE POLICY future_orders_insert_team ON public.future_orders FOR INSERT
  WITH CHECK (public.can_write_owned_record(company_id, owner_id));
CREATE POLICY future_orders_update_team ON public.future_orders FOR UPDATE
  USING (public.can_write_owned_record(company_id, owner_id))
  WITH CHECK (public.can_write_owned_record(company_id, owner_id));
CREATE POLICY future_orders_delete_team ON public.future_orders FOR DELETE
  USING (public.can_write_owned_record(company_id, owner_id));

-- Rollback (restores the company-only write policies):
-- DROP POLICY opportunities_insert_team ON public.opportunities;
-- DROP POLICY opportunities_update_team ON public.opportunities;
-- DROP POLICY opportunities_delete_team ON public.opportunities;
-- DROP POLICY future_orders_insert_team ON public.future_orders;
-- DROP POLICY future_orders_update_team ON public.future_orders;
-- DROP POLICY future_orders_delete_team ON public.future_orders;
-- then re-create *_insert_company / *_update_company / *_delete_company with
--   company_id IN (SELECT u.company_id FROM users u WHERE u.id = auth.uid()
--                  UNION SELECT dc.company_id FROM director_companies dc WHERE dc.user_id = auth.uid())
-- (WITH CHECK for insert, USING + WITH CHECK for update, USING for delete).
