-- ============================================================================
-- forecast_owner_sync.sql  (27 Dec 2026)
--
-- An unlocked forecast follows the customer's CURRENT salesman.
--
-- Until now forecast_lines.owner_id was written once, by Run forecast. After a
-- customer was reassigned the forecast stayed under the old salesman until the
-- next run, and an adjustment kept its old salesman even after that.
--
-- When a contact's salesman, division or export mark changes, this updates:
--   1. the lines of PREVIEW runs   (salesman, division, likely range)
--   2. the adjustments of months that are NOT locked (salesman, division)
-- Quantities, values, reasons and approvals are never touched. LOCKED forecasts
-- and their adjustments are never touched.
--
-- The rules are the run's own (utils/forecastSimple.js):
--   salesman = the contact's owner; an inactive owner -> Unassigned
--   division = customer_division_for -> product group's division -> owner's
--              primary division -> Unassigned
--   range    = value x (1 -/+ the salesman's saved error, else Unassigned's,
--              else the company's)
--
-- Safe to run twice. Rollback at the end of the file.
-- ============================================================================
BEGIN;

CREATE INDEX IF NOT EXISTS forecast_lines_contact_idx ON public.forecast_lines (contact_id);

-- p_old_owner: the salesman before the change (NULL from the one-time sync below).
CREATE OR REPLACE FUNCTION public.forecast_sync_contact(p_contact uuid, p_old_owner uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  own      uuid;      -- the contact's owner, active or not
  eff      uuid;      -- the owner the forecast shows (NULL when inactive)
  note     text;
  r        record;
  err      numeric;
  cust_div uuid;
  own_div  uuid;
  n        integer := 0;
  k        integer;
  prev     text := COALESCE(current_setting('forecast.internal', true), '');
BEGIN
  SELECT c.owner_id INTO own FROM public.contacts c WHERE c.id = p_contact;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT u.id INTO eff FROM public.users u WHERE u.id = own AND COALESCE(u.is_active, false);
  note := CASE WHEN own IS NULL THEN 'no_owner' WHEN eff IS NULL THEN 'inactive_owner' END;

  -- 1. lines of preview runs. FOR UPDATE: a run being locked at this moment is
  --    waited for, then skipped, so reassigning a customer never fails on it.
  FOR r IN
    SELECT fr.id, fr.company_id FROM public.forecast_runs fr
     WHERE fr.status = 'preview'
       AND EXISTS (SELECT 1 FROM public.forecast_lines l WHERE l.run_id = fr.id AND l.contact_id = p_contact)
     ORDER BY fr.id
       FOR UPDATE OF fr
  LOOP
    cust_div := public.customer_division_for(p_contact, r.company_id);
    SELECT d.id INTO own_div FROM public.users u
      JOIN public.sales_divisions d ON d.id = u.sales_division_id AND d.company_id = r.company_id
     WHERE u.id = own;
    err := COALESCE(
      (SELECT b.p80_abs_error FROM public.forecast_backtest b
        WHERE b.run_id = r.id AND b.level = 'salesman' AND b.measure = 'value' AND b.level_id = eff::text LIMIT 1),
      (SELECT b.p80_abs_error FROM public.forecast_backtest b
        WHERE b.run_id = r.id AND b.level = 'salesman' AND b.measure = 'value' AND NULLIF(b.level_id, '') IS NULL LIMIT 1),
      (SELECT b.p80_abs_error FROM public.forecast_backtest b
        WHERE b.run_id = r.id AND b.level = 'company' AND b.measure = 'value' LIMIT 1),
      0);

    WITH want AS (
      SELECT l.id,
             COALESCE(cust_div,
                      (SELECT g.division_id FROM public.forecast_group_divisions g
                        WHERE g.company_id = r.company_id AND btrim(g.product_group) = btrim(l.product_group) LIMIT 1),
                      own_div) AS div
        FROM public.forecast_lines l
       WHERE l.run_id = r.id AND l.contact_id = p_contact
    )
    UPDATE public.forecast_lines l
       SET owner_id = eff, owner_note = note, division_id = w.div,
           low  = CASE WHEN l.owner_id IS DISTINCT FROM eff THEN round(GREATEST(0, l.value * (1 - err)), 2) ELSE l.low END,
           high = CASE WHEN l.owner_id IS DISTINCT FROM eff THEN round(l.value * (1 + err), 2) ELSE l.high END
      FROM want w
     WHERE w.id = l.id
       AND (l.owner_id IS DISTINCT FROM eff OR l.owner_note IS DISTINCT FROM note OR l.division_id IS DISTINCT FROM w.div);
    GET DIAGNOSTICS k = ROW_COUNT;
    n := n + k;
  END LOOP;

  -- 2. adjustments of months not locked. "New business" was given its salesman by
  --    hand, so it moves only when it was with the customer's old salesman.
  PERFORM set_config('forecast.internal', 'on', true);
  WITH want AS (
    SELECT a.id,
           CASE WHEN a.kind = 'change' OR (p_old_owner IS NOT NULL AND a.owner_id = p_old_owner) THEN eff ELSE a.owner_id END AS own,
           COALESCE(public.customer_division_for(p_contact, a.company_id),
                    CASE WHEN a.kind = 'change' THEN
                      COALESCE((SELECT g.division_id FROM public.forecast_group_divisions g
                                 WHERE g.company_id = a.company_id AND btrim(g.product_group) = btrim(a.product_group) LIMIT 1),
                               (SELECT d.id FROM public.users u
                                  JOIN public.sales_divisions d ON d.id = u.sales_division_id AND d.company_id = a.company_id
                                 WHERE u.id = own))
                    ELSE a.division_id END) AS div
      FROM public.forecast_adjustments a
     WHERE a.contact_id = p_contact AND a.locked_run_id IS NULL
       AND NOT public.forecast_month_locked(a.company_id, a.run_month)
  )
  UPDATE public.forecast_adjustments a
     SET owner_id = w.own, division_id = w.div
    FROM want w
   WHERE w.id = a.id AND (a.owner_id IS DISTINCT FROM w.own OR a.division_id IS DISTINCT FROM w.div);
  GET DIAGNOSTICS k = ROW_COUNT;
  PERFORM set_config('forecast.internal', prev, true);
  RETURN n + k;
END;
$function$;

CREATE OR REPLACE FUNCTION public.contacts_forecast_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.forecast_sync_contact(NEW.id, OLD.owner_id);
  RETURN NULL;
END;
$function$;

-- Only the trigger calls these; nobody calls them over the API.
REVOKE ALL ON FUNCTION public.forecast_sync_contact(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contacts_forecast_sync() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS contacts_forecast_sync ON public.contacts;
CREATE TRIGGER contacts_forecast_sync
  AFTER UPDATE ON public.contacts
  FOR EACH ROW
  WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id
     OR OLD.division_id IS DISTINCT FROM NEW.division_id
     OR OLD.is_export IS DISTINCT FROM NEW.is_export)
  EXECUTE FUNCTION public.contacts_forecast_sync();

-- One time: customers already reassigned since the last run.
SELECT count(*) AS customers_checked, sum(public.forecast_sync_contact(x.contact_id)) AS rows_updated
  FROM (SELECT DISTINCT l.contact_id FROM public.forecast_lines l
          JOIN public.forecast_runs r ON r.id = l.run_id AND r.status = 'preview'
         WHERE l.contact_id IS NOT NULL
        UNION
        SELECT a.contact_id FROM public.forecast_adjustments a
         WHERE a.contact_id IS NOT NULL AND a.locked_run_id IS NULL) x;

COMMIT;

-- Rollback (the forecast then follows reassignments only at the next run):
--   DROP TRIGGER IF EXISTS contacts_forecast_sync ON public.contacts;
--   DROP FUNCTION IF EXISTS public.contacts_forecast_sync();
--   DROP FUNCTION IF EXISTS public.forecast_sync_contact(uuid, uuid);
--   DROP INDEX IF EXISTS public.forecast_lines_contact_idx;
