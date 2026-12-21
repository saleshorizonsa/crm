-- ============================================================================
-- APPLIED to production 2026-12-21 (by Claude, at the user's request), as migration
-- forecast_phase_b. Written 2026-12-21 (Forecast page, Phase B).
-- Needs migrations/forecast_phase1.sql and forecast_fast_reads.sql (both applied).
--
-- What it does (the user's decisions of 21 Dec 2026):
--  1. WHO SEES WHAT on the forecast. Admin, director and head read every forecast
--     line (they run forecasts). A manager, supervisor or salesman reads only the
--     lines of customers owned by himself or anyone under him (users.supervisor_id,
--     get_user_subordinates). Before this file a manager read everything and
--     supervisors and salesmen read nothing.
--       forecast_full_read(company), forecast_my_scope(), forecast_my_company(),
--       forecast_my_run_ids(); new read policies on forecast_lines and
--       forecast_backtest (salesman-level rows of the caller's scope only);
--       forecast_runs_for_me(company) (no company totals for scoped users);
--       forecast_history_for_me(company, from) (ERP sales of the caller's customers).
--  2. ADJUSTMENTS. forecast_adjustments: a proposed new 12-month figure for a
--     customer x product group ('change'), or new business ('new'), with a reason.
--     Anyone may propose for customers in his scope; anyone ABOVE the proposer in
--     the reporting line (or a director / admin) approves or rejects with
--     forecast_decide_adjustment(). Approvers and proposers are notified.
--     Adjustments belong to a run month; once that month is locked they never change.
--  3. LOCK. forecast_lock_run(): director and admin only (not head); refused while
--     adjustments of that month wait for approval; stamps the approved ones with
--     the locked run. The error no longer mentions Finance.
--  4. LOCK REMINDER. When an ERP batch becomes reconciled and no locked forecast
--     covers its last month, the company's directors get a notification.
--  5. forecast_phase_b_enabled() — the app's switch.
--
-- Either order with the app is safe: the app shows the Phase B parts only when
-- forecast_phase_b_enabled() exists, and reads as before otherwise.
--
-- RUN ORDER: PREVIEW (read-only) → APPLY on its own → VERIFY. ROLLBACK only if needed.
-- ============================================================================


-- ============================================================================
-- PREVIEW — read-only.
-- ============================================================================

-- P1. What this file needs exists (expect no NULL).
SELECT to_regclass('public.forecast_runs')                         AS forecast_runs,
       to_regclass('public.forecast_lines')                        AS forecast_lines,
       to_regclass('public.notifications')                         AS notifications,
       to_regprocedure('public.erp_can_access(uuid)')              AS erp_can_access,
       to_regprocedure('public.get_user_subordinates(uuid)')       AS get_user_subordinates,
       to_regprocedure('public.current_user_role()')               AS current_user_role,
       to_regprocedure('public.forecast_lock_run(uuid)')           AS forecast_lock_run;

-- P2. Not there yet (expect NULL, NULL).
SELECT to_regclass('public.forecast_adjustments')                  AS forecast_adjustments,
       to_regprocedure('public.forecast_phase_b_enabled()')        AS forecast_phase_b_enabled;

-- P3. The read policies this file replaces (expect forecast_backtest_read, forecast_lines_read).
SELECT tablename, policyname FROM pg_policies
 WHERE schemaname = 'public' AND tablename IN ('forecast_lines', 'forecast_backtest') AND cmd = 'SELECT'
 ORDER BY 1, 2;


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.forecast_phase_b_enabled()
RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
GRANT EXECUTE ON FUNCTION public.forecast_phase_b_enabled() TO authenticated;

-- Every forecast line of the company: admin, director, head (who run forecasts).
CREATE OR REPLACE FUNCTION public.forecast_full_read(p_company uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE(public.erp_can_access(p_company), false)
     AND COALESCE(public.current_user_role(), '') IN ('admin', 'director', 'head')
$$;

-- The caller and everyone under him (active), for manager / supervisor / salesman; else empty.
CREATE OR REPLACE FUNCTION public.forecast_my_scope()
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL
      OR COALESCE(public.current_user_role(), '') NOT IN ('manager', 'supervisor', 'salesman')
      OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.is_active)
    THEN ARRAY[]::uuid[]
    ELSE ARRAY(SELECT auth.uid() UNION SELECT s.subordinate_id FROM public.get_user_subordinates(auth.uid()) s)
  END
$$;

CREATE OR REPLACE FUNCTION public.forecast_my_company()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT u.company_id FROM public.users u WHERE u.id = auth.uid() $$;

-- Runs whose lines the caller may read in part or whole.
CREATE OR REPLACE FUNCTION public.forecast_my_run_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT r.id FROM public.forecast_runs r
   WHERE public.forecast_full_read(r.company_id)
      OR (r.company_id = public.forecast_my_company() AND cardinality(public.forecast_my_scope()) > 0)
$$;

REVOKE ALL ON FUNCTION public.forecast_full_read(uuid), public.forecast_my_scope(), public.forecast_my_company(),
  public.forecast_my_run_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_full_read(uuid), public.forecast_my_scope(), public.forecast_my_company(),
  public.forecast_my_run_ids() TO authenticated;

-- Lines: whole runs for full readers; the caller's scope otherwise.
DROP POLICY IF EXISTS forecast_lines_read ON public.forecast_lines;
CREATE POLICY forecast_lines_read ON public.forecast_lines
  FOR SELECT TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_full_read(r.company_id))
         OR (owner_id = ANY ((SELECT public.forecast_my_scope())::uuid[])
             AND run_id IN (SELECT public.forecast_my_run_ids())));

-- Back-test: all for full readers; the salesman rows of the caller's scope otherwise.
DROP POLICY IF EXISTS forecast_backtest_read ON public.forecast_backtest;
CREATE POLICY forecast_backtest_read ON public.forecast_backtest
  FOR SELECT TO authenticated
  USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.forecast_full_read(r.company_id))
         OR (level = 'salesman' AND level_id = ANY ((SELECT public.forecast_my_scope())::text[])
             AND run_id IN (SELECT public.forecast_my_run_ids())));

-- The company's runs for the Forecast page; company totals (summary) only for full readers.
CREATE OR REPLACE FUNCTION public.forecast_runs_for_me(p_company uuid)
RETURNS TABLE (id uuid, run_month date, data_through date, status text, created_at timestamptz,
               locked_at timestamptz, summary jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH me AS (SELECT public.forecast_full_read(p_company) AS f,
                     p_company = public.forecast_my_company() AND cardinality(public.forecast_my_scope()) > 0 AS s)
  SELECT r.id, r.run_month, r.data_through, r.status::text, r.created_at, r.locked_at,
         CASE WHEN me.f THEN r.summary ELSE NULL END
    FROM public.forecast_runs r, me
   WHERE r.company_id = p_company AND (me.f OR me.s)
   ORDER BY r.created_at DESC
$$;

-- ERP sales per month x code x product group from p_from on: all for full readers;
-- for a scoped user only codes matched to CRM customers owned in his scope (ignored codes left out).
-- owner_id = the matched CRM customer's current owner (NULL when not matched).
CREATE OR REPLACE FUNCTION public.forecast_history_for_me(p_company uuid, p_from date)
RETURNS TABLE (month date, customer_code text, customer_name text, customer_group_code text,
               contact_id uuid, ignored boolean, product_group text, material_code text, unit text,
               quantity numeric, net_amount numeric, owner_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH me AS (SELECT public.forecast_full_read(p_company) AS f,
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
   WHERE l.company_id = p_company AND NOT l.is_internal AND l.invoice_date >= p_from
     AND (me.f OR (NOT COALESCE(a.ignored, false) AND ct.owner_id = ANY (me.s)))
   GROUP BY 1, l.customer_code, a.contact_id, a.ignored,
            COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit, ct.owner_id
   ORDER BY 1, 2, 7, 8, 9
$$;
REVOKE ALL ON FUNCTION public.forecast_runs_for_me(uuid), public.forecast_history_for_me(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_runs_for_me(uuid), public.forecast_history_for_me(uuid, date) TO authenticated;

-- ── adjustments ──────────────────────────────────────────────────────────────
CREATE TABLE public.forecast_adjustments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  run_month       date NOT NULL CHECK (run_month = date_trunc('month', run_month)::date),
  kind            text NOT NULL CHECK (kind IN ('change', 'new')),
  customer_key    text,
  customer_name   text NOT NULL CHECK (length(btrim(customer_name)) > 0),
  contact_id      uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  product_group   text NOT NULL CHECK (length(btrim(product_group)) > 0),
  owner_id        uuid REFERENCES public.users(id) ON DELETE SET NULL,
  division_id     uuid REFERENCES public.sales_divisions(id) ON DELETE SET NULL,
  model_qty       numeric NOT NULL DEFAULT 0,
  model_value     numeric NOT NULL DEFAULT 0,
  new_qty         numeric NOT NULL CHECK (new_qty >= 0),
  new_value       numeric NOT NULL CHECK (new_value >= 0),
  months          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(months) = 'array'),
  reason          text NOT NULL CHECK (length(btrim(reason)) >= 5),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  proposed_by     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  proposed_at     timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at      timestamptz,
  decision_note   text,
  locked_run_id   uuid REFERENCES public.forecast_runs(id) ON DELETE RESTRICT,
  CHECK (kind = 'new' OR customer_key IS NOT NULL)
);
-- One open (pending or approved) adjustment per month x customer x group.
CREATE UNIQUE INDEX forecast_adjustments_open_once ON public.forecast_adjustments
  (company_id, run_month, kind, COALESCE(customer_key, lower(btrim(customer_name))), product_group)
  WHERE status IN ('pending', 'approved');
CREATE INDEX forecast_adjustments_month ON public.forecast_adjustments (company_id, run_month);

CREATE OR REPLACE FUNCTION public.forecast_month_locked(p_company uuid, p_month date)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.forecast_runs r WHERE r.company_id = p_company AND r.run_month = p_month AND r.status = 'locked') $$;
REVOKE ALL ON FUNCTION public.forecast_month_locked(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_month_locked(uuid, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.forecast_adjustments_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  internal boolean := COALESCE(current_setting('forecast.internal', true), '') = 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF public.forecast_month_locked(NEW.company_id, NEW.run_month) THEN
      RAISE EXCEPTION 'This month''s forecast is locked; adjustments can no longer be added.' USING ERRCODE = '42501';
    END IF;
    NEW.status := 'pending'; NEW.decided_by := NULL; NEW.decided_at := NULL; NEW.decision_note := NULL;
    NEW.locked_run_id := NULL;
    IF auth.uid() IS NOT NULL THEN
      NEW.proposed_by := auth.uid(); NEW.proposed_at := now();
      IF NOT (public.forecast_full_read(NEW.company_id)
              OR (NEW.company_id = public.forecast_my_company() AND NEW.owner_id = ANY (public.forecast_my_scope()))) THEN
        RAISE EXCEPTION 'You can adjust only the forecast of your own or your team''s customers.' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.kind = 'new' THEN NEW.model_qty := 0; NEW.model_value := 0; END IF;
    RETURN NEW;
  END IF;

  IF internal THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF OLD.locked_run_id IS NOT NULL OR public.forecast_month_locked(OLD.company_id, OLD.run_month) THEN
    RAISE EXCEPTION 'This adjustment is part of a locked forecast and can never change.' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF auth.uid() IS NOT NULL
       AND NOT (OLD.proposed_by = auth.uid() AND OLD.status <> 'approved')
       AND NOT COALESCE(public.current_user_role(), '') IN ('admin', 'director') THEN
      RAISE EXCEPTION 'Only the person who proposed it can withdraw an adjustment that is not approved.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE by the proposer, while pending: the figures, months, reason and name only.
  IF auth.uid() IS NOT NULL AND OLD.proposed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the person who proposed it can change an adjustment; approve or reject with forecast_decide_adjustment.' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'Only an adjustment waiting for approval can be changed.' USING ERRCODE = '42501';
  END IF;
  NEW.id := OLD.id; NEW.company_id := OLD.company_id; NEW.run_month := OLD.run_month; NEW.kind := OLD.kind;
  NEW.customer_key := OLD.customer_key; NEW.product_group := OLD.product_group; NEW.owner_id := OLD.owner_id;
  NEW.division_id := OLD.division_id; NEW.model_qty := OLD.model_qty; NEW.model_value := OLD.model_value;
  NEW.status := OLD.status; NEW.proposed_by := OLD.proposed_by; NEW.proposed_at := OLD.proposed_at;
  NEW.decided_by := OLD.decided_by; NEW.decided_at := OLD.decided_at; NEW.decision_note := OLD.decision_note;
  NEW.locked_run_id := OLD.locked_run_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER forecast_adjustments_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.forecast_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.forecast_adjustments_guard();

-- Tell the approver: the proposer's supervisor (active), else the company's directors.
CREATE OR REPLACE FUNCTION public.forecast_adjustments_notify()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  who text;
BEGIN
  IF NEW.proposed_by IS NULL OR COALESCE((SELECT u.role::text FROM public.users u WHERE u.id = NEW.proposed_by), '') IN ('admin', 'director') THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(u.full_name, u.email, 'A salesman') INTO who FROM public.users u WHERE u.id = NEW.proposed_by;
  INSERT INTO public.notifications (user_id, company_id, type, title, message, metadata, is_read)
  SELECT x.id, NEW.company_id, 'forecast_adjustment',
         'Forecast adjustment to approve',
         format('%s proposes %s for %s (%s): %s', who,
                CASE WHEN NEW.kind = 'new' THEN 'new business' ELSE 'a new 12-month figure' END,
                NEW.customer_name, NEW.product_group, left(NEW.reason, 200)),
         jsonb_build_object('adjustment_id', NEW.id, 'run_month', NEW.run_month, 'link', '/forecast'),
         false
    FROM (
      SELECT s.id FROM public.users p JOIN public.users s ON s.id = p.supervisor_id AND s.is_active
       WHERE p.id = NEW.proposed_by
      UNION
      SELECT d.id FROM public.users d
       WHERE d.is_active AND d.role::text = 'director' AND d.company_id = NEW.company_id
         AND NOT EXISTS (SELECT 1 FROM public.users p JOIN public.users s ON s.id = p.supervisor_id AND s.is_active WHERE p.id = NEW.proposed_by)
    ) x;
  RETURN NEW;
END;
$$;
CREATE TRIGGER forecast_adjustments_notify
  AFTER INSERT ON public.forecast_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.forecast_adjustments_notify();

ALTER TABLE public.forecast_adjustments ENABLE ROW LEVEL SECURITY;
CREATE POLICY forecast_adjustments_read ON public.forecast_adjustments
  FOR SELECT TO authenticated
  USING (public.forecast_full_read(company_id)
         OR (company_id = (SELECT public.forecast_my_company())
             AND (owner_id = ANY ((SELECT public.forecast_my_scope())::uuid[]) OR proposed_by = auth.uid())));
CREATE POLICY forecast_adjustments_insert ON public.forecast_adjustments
  FOR INSERT TO authenticated
  WITH CHECK (public.forecast_full_read(company_id)
              OR (company_id = (SELECT public.forecast_my_company()) AND owner_id = ANY ((SELECT public.forecast_my_scope())::uuid[])));
CREATE POLICY forecast_adjustments_update ON public.forecast_adjustments
  FOR UPDATE TO authenticated
  USING (public.forecast_full_read(company_id) OR proposed_by = auth.uid())
  WITH CHECK (public.forecast_full_read(company_id) OR proposed_by = auth.uid());
CREATE POLICY forecast_adjustments_delete ON public.forecast_adjustments
  FOR DELETE TO authenticated
  USING (public.forecast_full_read(company_id) OR proposed_by = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.forecast_adjustments TO authenticated;
REVOKE ALL ON public.forecast_adjustments FROM anon;

-- Approve or reject: a director / admin of the company, or anyone above the proposer.
CREATE OR REPLACE FUNCTION public.forecast_decide_adjustment(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS public.forecast_adjustments
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a public.forecast_adjustments;
  ok boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.forecast_adjustments WHERE id = p_id FOR UPDATE;
  IF a.id IS NULL THEN
    RAISE EXCEPTION 'Adjustment not found.' USING ERRCODE = '42501';
  END IF;
  ok := (COALESCE(public.current_user_role(), '') IN ('admin', 'director') AND public.erp_can_access(a.company_id))
        OR (a.proposed_by IS NOT NULL AND a.proposed_by <> auth.uid()
            AND EXISTS (SELECT 1 FROM public.get_user_subordinates(auth.uid()) s WHERE s.subordinate_id = a.proposed_by)
            AND a.company_id = public.forecast_my_company());
  IF NOT ok THEN
    RAISE EXCEPTION 'Only someone above the proposer in the reporting line, or a director, can approve or reject this adjustment.' USING ERRCODE = '42501';
  END IF;
  IF a.status <> 'pending' THEN
    RAISE EXCEPTION 'This adjustment is already %.', a.status USING ERRCODE = '22023';
  END IF;
  IF public.forecast_month_locked(a.company_id, a.run_month) THEN
    RAISE EXCEPTION 'This month''s forecast is locked.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('forecast.internal', 'on', true);
  UPDATE public.forecast_adjustments
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
         decided_by = auth.uid(), decided_at = now(), decision_note = NULLIF(btrim(COALESCE(p_note, '')), '')
   WHERE id = p_id RETURNING * INTO a;
  PERFORM set_config('forecast.internal', '', true);
  IF a.proposed_by IS NOT NULL AND a.proposed_by <> auth.uid() THEN
    INSERT INTO public.notifications (user_id, company_id, type, title, message, metadata, is_read)
    VALUES (a.proposed_by, a.company_id, 'forecast_adjustment',
            CASE WHEN p_approve THEN 'Forecast adjustment approved' ELSE 'Forecast adjustment rejected' END,
            format('%s (%s)%s', a.customer_name, a.product_group, COALESCE(': ' || a.decision_note, '')),
            jsonb_build_object('adjustment_id', a.id, 'run_month', a.run_month, 'link', '/forecast'), false);
  END IF;
  RETURN a;
END;
$$;
REVOKE ALL ON FUNCTION public.forecast_decide_adjustment(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_decide_adjustment(uuid, boolean, text) TO authenticated;

-- ── lock: director and admin only; no pending adjustments; approved ones stamped ──
CREATE OR REPLACE FUNCTION public.forecast_lock_run(p_run uuid)
RETURNS public.forecast_runs
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  r public.forecast_runs;
  not_ok int;
  waiting int;
BEGIN
  SELECT * INTO r FROM public.forecast_runs WHERE id = p_run;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'Forecast run not found or not yours.' USING ERRCODE = '42501';
  END IF;
  IF NOT (public.erp_can_access(r.company_id) AND COALESCE(public.current_user_role(), '') IN ('admin', 'director')) THEN
    RAISE EXCEPTION 'Only a director (or admin) can lock a forecast.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO r FROM public.forecast_runs WHERE id = p_run FOR UPDATE;
  IF r.status <> 'preview' THEN
    RAISE EXCEPTION 'This run is already locked.' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(array_length(r.batch_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'This run used no batch; it cannot be locked.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO not_ok
    FROM unnest(r.batch_ids) AS u(batch_id)
    LEFT JOIN public.erp_import_batches b ON b.id = u.batch_id
   WHERE b.id IS NULL OR b.status <> 'reconciled';
  IF not_ok > 0 THEN
    RAISE EXCEPTION 'Not reconciled: % of the ERP batches this run used are still pending. Lock is allowed only when every batch is reconciled.', not_ok
      USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO waiting FROM public.forecast_adjustments a
   WHERE a.company_id = r.company_id AND a.run_month = r.run_month AND a.status = 'pending';
  IF waiting > 0 THEN
    RAISE EXCEPTION '% forecast adjustment(s) of this month are waiting for approval. Approve or reject them first.', waiting
      USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('forecast.internal', 'on', true);
  UPDATE public.forecast_runs SET status = 'locked', locked_by = auth.uid(), locked_at = now()
   WHERE id = p_run RETURNING * INTO r;
  UPDATE public.forecast_adjustments SET locked_run_id = r.id
   WHERE company_id = r.company_id AND run_month = r.run_month AND status = 'approved' AND locked_run_id IS NULL;
  PERFORM set_config('forecast.internal', '', true);
  RETURN r;
END;
$$;

-- ── lock reminder ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.forecast_lock_reminder()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'reconciled' AND OLD.status IS DISTINCT FROM 'reconciled' AND NEW.period_to IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.forecast_runs r
                      WHERE r.company_id = NEW.company_id AND r.status = 'locked'
                        AND r.data_through >= date_trunc('month', NEW.period_to)::date) THEN
    INSERT INTO public.notifications (user_id, company_id, type, title, message, metadata, is_read)
    SELECT d.id, NEW.company_id, 'forecast_lock_due', 'Forecast not locked yet',
           format('ERP sales through %s are reconciled. Run the forecast and lock it: Settings > ERP data > Forecast.',
                  to_char(NEW.period_to, 'Mon YYYY')),
           jsonb_build_object('batch_id', NEW.id, 'link', '/settings'), false
      FROM public.users d
     WHERE d.is_active AND d.role::text = 'director'
       AND (d.company_id = NEW.company_id
            OR EXISTS (SELECT 1 FROM public.director_companies dc WHERE dc.user_id = d.id AND dc.company_id = NEW.company_id));
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER forecast_lock_reminder
  AFTER UPDATE OF status ON public.erp_import_batches
  FOR EACH ROW EXECUTE FUNCTION public.forecast_lock_reminder();

REVOKE ALL ON FUNCTION public.forecast_adjustments_notify(), public.forecast_lock_reminder() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. The new functions exist; definer where expected; anon cannot run them. → 7 rows, anon_can all f
SELECT p.proname, p.prosecdef AS security_definer,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
 WHERE p.proname IN ('forecast_full_read', 'forecast_my_scope', 'forecast_my_company', 'forecast_my_run_ids',
                     'forecast_runs_for_me', 'forecast_history_for_me', 'forecast_decide_adjustment')
 ORDER BY 1;

-- V2. The table, its policies and triggers. → 4 policies, 2 triggers
SELECT (SELECT count(*) FROM pg_policies WHERE tablename = 'forecast_adjustments') AS policies,
       (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.forecast_adjustments'::regclass AND NOT tgisinternal) AS triggers,
       (SELECT count(*) FROM pg_trigger WHERE tgname = 'forecast_lock_reminder') AS reminder_trigger;

-- V3. The new read policies use the scope. → 2 rows, t
SELECT tablename, policyname, qual LIKE '%forecast_my_scope%' AS scoped
  FROM pg_policies WHERE tablename IN ('forecast_lines', 'forecast_backtest') AND cmd = 'SELECT' ORDER BY 1;

-- V4. From the SQL editor (no signed-in user) the scope is empty. → 0
SELECT cardinality(public.forecast_my_scope()) AS scope_size;

-- V5. Nothing else changed: runs and lines are all still there. → same counts as before
SELECT (SELECT count(*) FROM public.forecast_runs) AS runs, (SELECT count(*) FROM public.forecast_lines) AS lines;


-- ============================================================================
-- ROLLBACK — only if needed. Restores the policies and forecast_lock_run of
-- forecast_fast_reads.sql / forecast_phase1.sql. Adjustments are lost.
-- ============================================================================
-- BEGIN;
-- DROP TRIGGER IF EXISTS forecast_lock_reminder ON public.erp_import_batches;
-- DROP FUNCTION IF EXISTS public.forecast_lock_reminder();
-- DROP FUNCTION IF EXISTS public.forecast_decide_adjustment(uuid, boolean, text);
-- DROP TABLE IF EXISTS public.forecast_adjustments;
-- DROP FUNCTION IF EXISTS public.forecast_adjustments_guard();
-- DROP FUNCTION IF EXISTS public.forecast_adjustments_notify();
-- DROP FUNCTION IF EXISTS public.forecast_month_locked(uuid, date);
-- DROP FUNCTION IF EXISTS public.forecast_runs_for_me(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_history_for_me(uuid, date);
-- DROP POLICY IF EXISTS forecast_lines_read ON public.forecast_lines;
-- CREATE POLICY forecast_lines_read ON public.forecast_lines FOR SELECT TO authenticated USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.erp_can_access(r.company_id)));
-- DROP POLICY IF EXISTS forecast_backtest_read ON public.forecast_backtest;
-- CREATE POLICY forecast_backtest_read ON public.forecast_backtest FOR SELECT TO authenticated USING (run_id IN (SELECT r.id FROM public.forecast_runs r WHERE public.erp_can_access(r.company_id)));
-- DROP FUNCTION IF EXISTS public.forecast_my_run_ids();
-- DROP FUNCTION IF EXISTS public.forecast_my_company();
-- DROP FUNCTION IF EXISTS public.forecast_my_scope();
-- DROP FUNCTION IF EXISTS public.forecast_full_read(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_phase_b_enabled();
-- CREATE OR REPLACE FUNCTION public.forecast_lock_run(p_run uuid) RETURNS public.forecast_runs LANGUAGE plpgsql SET search_path = public AS $f$ DECLARE r public.forecast_runs; not_ok int; BEGIN SELECT * INTO r FROM public.forecast_runs WHERE id = p_run; IF r.id IS NULL THEN RAISE EXCEPTION 'Forecast run not found or not yours.' USING ERRCODE = '42501'; END IF; IF NOT public.forecast_can_write(r.company_id) THEN RAISE EXCEPTION 'Only an admin, director or head can lock a forecast.' USING ERRCODE = '42501'; END IF; SELECT * INTO r FROM public.forecast_runs WHERE id = p_run FOR UPDATE; IF r.status <> 'preview' THEN RAISE EXCEPTION 'This run is already locked.' USING ERRCODE = '42501'; END IF; IF COALESCE(array_length(r.batch_ids, 1), 0) = 0 THEN RAISE EXCEPTION 'This run used no batch; it cannot be locked.' USING ERRCODE = '22023'; END IF; SELECT count(*) INTO not_ok FROM unnest(r.batch_ids) AS u(batch_id) LEFT JOIN public.erp_import_batches b ON b.id = u.batch_id WHERE b.id IS NULL OR b.status <> 'reconciled'; IF not_ok > 0 THEN RAISE EXCEPTION 'Not reconciled: % of the batches this run used are not signed off by Finance. Lock is allowed only when every batch is reconciled.', not_ok USING ERRCODE = '42501'; END IF; PERFORM set_config('forecast.internal', 'on', true); UPDATE public.forecast_runs SET status = 'locked', locked_by = auth.uid(), locked_at = now() WHERE id = p_run RETURNING * INTO r; PERFORM set_config('forecast.internal', '', true); RETURN r; END; $f$;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
