-- ============================================================================
-- view_only_users.sql  (28 Dec 2026)
--
-- A "View only" user: sees what a director sees, in the companies an
-- administrator ticks, and can change nothing.
--
-- HOW: users.role stays 'director' (so every page opens), users.is_read_only is
-- true, and director_companies holds the ticked companies.
--
--   1. No writing. A statement trigger on every public table refuses INSERT,
--      UPDATE and DELETE from a view-only session, including writes made
--      inside SECURITY DEFINER functions. Allowed: mark own notifications read,
--      save own display settings. Company logos (storage) are refused too.
--   2. Only the ticked companies. RESTRICTIVE read rules on every table with a
--      company_id. They do nothing for everyone else.
--   3. All of the ticked companies. Read rules written for one "own" company
--      are widened for view-only users only.
--   4. Nobody waits for them: they are left out of plan approval, forecast
--      approval and lock reminders.
--   5. Only an administrator can make a view-only user or change the companies.
--
-- Everybody else: no change.
--
-- NEW TABLES: end their migration with  SELECT public.view_only_protect_tables();
--
-- Safe to run twice. Rollback at the end of the file.
-- ============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';   -- give up rather than hold everyone up

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_read_only boolean NOT NULL DEFAULT false;

-- ---- who is asking ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_view_only()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE((SELECT u.is_read_only FROM public.users u WHERE u.id = auth.uid()), false)
$function$;

-- The companies a view-only user may see. NULL for everybody else.
CREATE OR REPLACE FUNCTION public.view_only_companies()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT CASE WHEN public.is_view_only() THEN ARRAY(
    SELECT dc.company_id FROM public.director_companies dc
      JOIN public.users u ON u.id = dc.user_id AND u.is_active
     WHERE dc.user_id = auth.uid() AND dc.company_id IS NOT NULL) END
$function$;

REVOKE ALL ON FUNCTION public.is_view_only(), public.view_only_companies() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_view_only(), public.view_only_companies() TO authenticated, service_role;

-- ---- 1. no writing ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.view_only_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND public.is_view_only()
     AND NOT (TG_TABLE_NAME = 'notifications' AND TG_OP = 'UPDATE')
     AND NOT (TG_TABLE_NAME = 'user_settings' AND TG_OP IN ('INSERT', 'UPDATE')) THEN
    RAISE EXCEPTION 'Your account is view only. Nothing was changed.' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;   -- ignored for a statement trigger
END;
$function$;

-- ---- 2. only the ticked companies ------------------------------------------
-- Puts the guard and the company rule on every public table that lacks them.
CREATE OR REPLACE FUNCTION public.view_only_protect_tables()
RETURNS integer LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE r record; n integer := 0; rule text;
BEGIN
  FOR r IN
    SELECT c.relname AS t, c.relrowsecurity AS rls,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped) AS has_company
      FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
     WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = format('public.%I', r.t)::regclass AND g.tgname = 'aa_view_only_guard') THEN
      EXECUTE format('CREATE TRIGGER aa_view_only_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.view_only_guard()', r.t);
      n := n + 1;
    END IF;
    -- The person's own rows (notifications, settings, page access, own links) stay as they are.
    CONTINUE WHEN NOT r.rls OR NOT (r.has_company OR r.t = 'companies')
      OR r.t IN ('notifications', 'user_settings', 'user_page_permissions', 'director_companies');
    rule := CASE r.t
      WHEN 'companies' THEN 'id = ANY ((SELECT public.view_only_companies())::uuid[])'
      WHEN 'users' THEN 'id = auth.uid() OR company_id = ANY ((SELECT public.view_only_companies())::uuid[])'
      -- Invitations carry a sign-up token.
      WHEN 'user_invitations' THEN 'false'
      -- Older customers have no company of their own: their salesman''s counts.
      WHEN 'contacts' THEN 'company_id = ANY ((SELECT public.view_only_companies())::uuid[])
        OR (company_id IS NULL AND EXISTS (SELECT 1 FROM public.users o WHERE o.id = contacts.owner_id
              AND o.company_id = ANY ((SELECT public.view_only_companies())::uuid[])))'
      ELSE 'company_id = ANY ((SELECT public.view_only_companies())::uuid[])' END;
    EXECUTE format('DROP POLICY IF EXISTS view_only_ticked_companies ON public.%I', r.t);
    EXECUTE format('CREATE POLICY view_only_ticked_companies ON public.%I AS RESTRICTIVE FOR SELECT TO authenticated USING ((SELECT NOT public.is_view_only()) OR %s)', r.t, rule);
  END LOOP;
  RETURN n;
END;
$function$;
REVOKE ALL ON FUNCTION public.view_only_guard(), public.view_only_protect_tables() FROM PUBLIC, anon, authenticated;

SELECT public.view_only_protect_tables();

-- ---- 3. all of the ticked companies ----------------------------------------
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','deals','leads','lead_history','meetings','contact_reports','plan_submissions',
    'sales_divisions','user_sales_divisions','deal_returns','deal_stage_history','deal_amount_changes','deal_close_date_changes',
    'salesman_flags','forecast_flags','bounce_back_logs','reassignment_logs','escalation_logs','sales_targets','opportunities',
    'future_orders','activities','tasks','contacts','company_win_rates','stage_probabilities','material_groups','material_sub_groups',
    'lost_reason_options','customer_strategy_history','customer_division_history','products','price_list','forecast_supply_flags','competitors']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS view_only_read ON public.%I', t);
    EXECUTE format('CREATE POLICY view_only_read ON public.%I FOR SELECT TO authenticated USING (company_id = ANY ((SELECT public.view_only_companies())::uuid[]))', t);
  END LOOP;
END $do$;

DROP POLICY IF EXISTS view_only_read ON public.deal_products;
CREATE POLICY view_only_read ON public.deal_products FOR SELECT TO authenticated
  USING ((SELECT public.is_view_only()) AND EXISTS (SELECT 1 FROM public.deals d WHERE d.id = deal_products.deal_id));

-- ---- company logos ---------------------------------------------------------
DROP POLICY IF EXISTS view_only_no_upload ON storage.objects;
CREATE POLICY view_only_no_upload ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (NOT public.is_view_only());
DROP POLICY IF EXISTS view_only_no_change ON storage.objects;
CREATE POLICY view_only_no_change ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT public.is_view_only());
DROP POLICY IF EXISTS view_only_no_delete ON storage.objects;
CREATE POLICY view_only_no_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated USING (NOT public.is_view_only());

-- ---- 5. only an administrator ----------------------------------------------
CREATE OR REPLACE FUNCTION public.view_only_flag_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF (CASE WHEN TG_OP = 'INSERT' THEN NEW.is_read_only ELSE NEW.is_read_only IS DISTINCT FROM OLD.is_read_only END)
     AND COALESCE(public.current_user_role(), '') <> 'admin' THEN
    RAISE EXCEPTION 'Only an administrator can change view-only access.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.view_only_flag_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS users_view_only_flag_guard ON public.users;
CREATE TRIGGER users_view_only_flag_guard BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.view_only_flag_guard();

-- Turn a Funnel Viewer into a view-only user, or change a view-only user's companies.
CREATE OR REPLACE FUNCTION public.set_view_only(p_user uuid, p_companies uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE u public.users; want uuid[];
BEGIN
  IF COALESCE(public.current_user_role(), '') <> 'admin' THEN
    RAISE EXCEPTION 'Only an administrator can change view-only access.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO u FROM public.users WHERE id = p_user FOR UPDATE;
  IF u.id IS NULL THEN RAISE EXCEPTION 'User not found.' USING ERRCODE = '22023'; END IF;
  IF NOT u.is_read_only AND u.role::text <> 'viewer' THEN
    RAISE EXCEPTION 'Only a Funnel Viewer can be changed to View only. Create a new user instead.' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(c.id ORDER BY c.name) INTO want FROM public.companies c WHERE c.id = ANY (p_companies) AND c.is_active;
  IF want IS NULL THEN RAISE EXCEPTION 'Select at least one company.' USING ERRCODE = '22023'; END IF;

  DELETE FROM public.director_companies WHERE user_id = p_user;
  INSERT INTO public.director_companies (user_id, company_id) SELECT p_user, x FROM unnest(want) x;
  UPDATE public.users
     SET is_read_only = true, role = 'director', supervisor_id = NULL, updated_at = now(),
         company_id = CASE WHEN company_id = ANY (want) THEN company_id ELSE want[1] END
   WHERE id = p_user;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_view_only(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_view_only(uuid, uuid[]) TO authenticated;

-- ---- 4. nobody waits for a view-only user ----------------------------------
-- One condition is added to each of these three functions; nothing else differs.
DO $do$
DECLARE d text; x text;
BEGIN
  d := replace(pg_get_functiondef('public.enforce_plan_approver()'::regprocedure), E'\r', '');
  IF position('is_read_only' IN d) = 0 THEN
    x := regexp_replace(d, '(WHERE\s+u\.company_id = NEW\.company_id\n)', E'\\1    AND    NOT u.is_read_only\n');
    IF x = d THEN RAISE EXCEPTION 'enforce_plan_approver has changed; review this migration'; END IF;
    EXECUTE x;
  END IF;
  d := pg_get_functiondef('public.forecast_lock_reminder()'::regprocedure);
  IF position('is_read_only' IN d) = 0 THEN
    x := replace(d, 'WHERE d.is_active AND d.role::text = ''director''', 'WHERE d.is_active AND NOT d.is_read_only AND d.role::text = ''director''');
    IF x = d THEN RAISE EXCEPTION 'forecast_lock_reminder has changed; review this migration'; END IF;
    EXECUTE x;
  END IF;
  d := pg_get_functiondef('public.forecast_adjustments_notify()'::regprocedure);
  IF position('is_read_only' IN d) = 0 THEN
    x := replace(d, 'WHERE d.is_active AND d.role::text = ''director''', 'WHERE d.is_active AND NOT d.is_read_only AND d.role::text = ''director''');
    IF x = d THEN RAISE EXCEPTION 'forecast_adjustments_notify has changed; review this migration'; END IF;
    EXECUTE x;
  END IF;
END $do$;

COMMIT;

-- ============================================================================
-- Rollback. FIRST deactivate every view-only user: without the guard they are
-- ordinary directors who can change things.
--   BEGIN;
--   UPDATE public.users SET is_active = false WHERE is_read_only;
--   DO $$ DECLARE r record; BEGIN
--     FOR r IN SELECT tgrelid::regclass AS t FROM pg_trigger WHERE tgname = 'aa_view_only_guard' LOOP
--       EXECUTE format('DROP TRIGGER aa_view_only_guard ON %s', r.t); END LOOP;
--     FOR r IN SELECT schemaname, tablename, policyname FROM pg_policies
--              WHERE policyname IN ('view_only_ticked_companies','view_only_read','view_only_no_upload','view_only_no_change','view_only_no_delete') LOOP
--       EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename); END LOOP;
--   END $$;
--   DROP TRIGGER users_view_only_flag_guard ON public.users;
--   DROP FUNCTION public.set_view_only(uuid, uuid[]), public.view_only_flag_guard(), public.view_only_guard(), public.view_only_protect_tables();
--   -- Keep users.is_read_only: the three functions in part 4 read it.
--   COMMIT;
-- ============================================================================
