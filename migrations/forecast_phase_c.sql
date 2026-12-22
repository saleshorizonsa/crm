-- FORECAST PHASE C — a model per customer × product group (22 Dec 2026).
-- APPLIED 22 Dec 2026 (user: "Yes, apply it"); checked live: 5 columns, guard and notify replaced.
--
-- 1. forecast_lines: four nullable columns filled by every run made after this:
--      pattern          'fixed' | 'regular' | 'intermittent' | 'lumpy' | 'new' | 'none'
--      suggested_model  'current' | 'runrate' | 'croston' | 'lastyear'
--      model_errors     { model: share or null } — each model's error on this line, back-test
--      alt              { model: { qty, value } } — this month under each other model
--    Runs made before keep NULL there; the page then offers no model choice for them.
-- 2. forecast_adjustments.chosen_model: the model a change was made from (NULL = typed figures).
-- 3. A change by a manager, head, director or admin applies at once (status 'approved',
--    decided_by = himself, note 'Applied directly'): user decision, 22 Dec 2026. A salesman's
--    or supervisor's change still waits for someone above him. The proposer may withdraw his
--    own directly-applied change while the month is not locked. No approval notification
--    is sent for a change that is already applied.
--
-- Rollback (lossless for runs made before; the new columns only hold Phase C data):
--   ALTER TABLE public.forecast_lines DROP COLUMN pattern, DROP COLUMN suggested_model,
--     DROP COLUMN model_errors, DROP COLUMN alt;
--   ALTER TABLE public.forecast_adjustments DROP COLUMN chosen_model;
--   and re-create forecast_adjustments_guard / forecast_adjustments_notify from
--   migrations/forecast_phase_b.sql.

BEGIN;

ALTER TABLE public.forecast_lines
  ADD COLUMN IF NOT EXISTS pattern text
    CHECK (pattern IS NULL OR pattern IN ('fixed', 'regular', 'intermittent', 'lumpy', 'new', 'none')),
  ADD COLUMN IF NOT EXISTS suggested_model text
    CHECK (suggested_model IS NULL OR suggested_model IN ('current', 'runrate', 'croston', 'lastyear')),
  ADD COLUMN IF NOT EXISTS model_errors jsonb
    CHECK (model_errors IS NULL OR jsonb_typeof(model_errors) = 'object'),
  ADD COLUMN IF NOT EXISTS alt jsonb
    CHECK (alt IS NULL OR jsonb_typeof(alt) = 'object');

ALTER TABLE public.forecast_adjustments
  ADD COLUMN IF NOT EXISTS chosen_model text
    CHECK (chosen_model IS NULL OR chosen_model IN ('current', 'runrate', 'croston', 'lastyear'));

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
      -- Phase C: a manager's (or higher) own change applies at once.
      IF COALESCE(public.current_user_role(), '') IN ('manager', 'head', 'director', 'admin') THEN
        NEW.status := 'approved'; NEW.decided_by := auth.uid(); NEW.decided_at := now();
        NEW.decision_note := 'Applied directly';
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
       AND NOT (OLD.proposed_by = auth.uid() AND (OLD.status <> 'approved' OR OLD.decided_by = OLD.proposed_by))
       AND NOT COALESCE(public.current_user_role(), '') IN ('admin', 'director') THEN
      RAISE EXCEPTION 'Only the person who proposed it can withdraw an adjustment that is not approved.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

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

CREATE OR REPLACE FUNCTION public.forecast_adjustments_notify()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  who text;
BEGIN
  -- Phase C: nothing to approve when the change already applies.
  IF NEW.status <> 'pending' OR NEW.proposed_by IS NULL
     OR COALESCE((SELECT u.role::text FROM public.users u WHERE u.id = NEW.proposed_by), '') IN ('admin', 'director') THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(u.full_name, u.email, 'A salesman') INTO who FROM public.users u WHERE u.id = NEW.proposed_by;
  INSERT INTO public.notifications (user_id, company_id, type, title, message, metadata, is_read)
  SELECT x.id, NEW.company_id, 'forecast_adjustment',
         'Forecast adjustment to approve',
         format('%s proposes %s for %s (%s): %s', who,
                CASE WHEN NEW.kind = 'new' THEN 'new business'
                     WHEN NEW.chosen_model IS NOT NULL THEN 'another forecast model'
                     ELSE 'a new 12-month figure' END,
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

COMMIT;
