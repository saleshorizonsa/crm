-- ============================================================================
-- forecast_link_sync.sql  (31 Dec 2026)
-- Applied on CRM TEST only; NOT APPLIED on the live database yet. Needs forecast_owner_sync.sql.
--
-- An unlocked forecast follows the ERP customer's LINK (Settings > ERP data >
-- Match customers). Until now a customer linked after Run forecast stayed under
-- "Unassigned" until the next run.
--
-- When an ERP code is linked, linked to another CRM customer, or unlinked:
--   1. the lines of PREVIEW runs get the CRM customer (name, salesman, division, range)
--   2. so do the change adjustments of months that are NOT locked
-- Salesman, division and range come from forecast_sync_contact (forecast_owner_sync.sql).
-- Unlinked = Unassigned, in its product group's division, as in a run.
-- Quantities, values, reasons and approvals are never touched, nor anything locked.
--
-- Still only from the next run: a code marked Ignored leaves the forecast (until
-- then it shows as Unassigned), a CRM customer marked lost, and a customer that the
-- ERP file keeps under a customer GROUP code (no file has any today).
--
-- Safe to run twice. Rollback at the end of the file.
-- ============================================================================
BEGIN;

CREATE INDEX IF NOT EXISTS forecast_lines_run_key_idx ON public.forecast_lines (run_id, customer_key);

CREATE OR REPLACE FUNCTION public.forecast_sync_code(p_company uuid, p_code text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  ct    uuid;      -- the CRM customer the code is linked to now, if any
  nm    text;
  r     record;
  err   numeric;
  n     integer := 0;
  k     integer;
  prev  text := COALESCE(current_setting('forecast.internal', true), '');
BEGIN
  SELECT a.contact_id INTO ct FROM public.erp_customer_aliases a
   WHERE a.company_id = p_company AND a.erp_code = p_code AND NOT COALESCE(a.ignored, false);
  IF ct IS NOT NULL THEN
    SELECT COALESCE(NULLIF(btrim(c.company_name), ''), NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), ''))
      INTO nm FROM public.contacts c WHERE c.id = ct;
  ELSE
    SELECT i.customer_name INTO nm FROM public.erp_invoice_lines i
     WHERE i.company_id = p_company AND i.customer_code = p_code AND i.customer_name IS NOT NULL
     ORDER BY i.invoice_date DESC LIMIT 1;
  END IF;

  -- 1. lines of preview runs (a run being locked at this moment is waited for, then skipped).
  FOR r IN
    SELECT fr.id FROM public.forecast_runs fr
     WHERE fr.company_id = p_company AND fr.status = 'preview'
       AND EXISTS (SELECT 1 FROM public.forecast_lines l
                    WHERE l.run_id = fr.id AND l.customer_key = p_code AND l.contact_id IS DISTINCT FROM ct)
     ORDER BY fr.id
       FOR UPDATE OF fr
  LOOP
    IF ct IS NOT NULL THEN
      UPDATE public.forecast_lines l
         SET contact_id = ct, match_status = 'matched', customer_name = COALESCE(nm, l.customer_name)
       WHERE l.run_id = r.id AND l.customer_key = p_code;
    ELSE
      err := COALESCE(
        (SELECT b.p80_abs_error FROM public.forecast_backtest b
          WHERE b.run_id = r.id AND b.level = 'salesman' AND b.measure = 'value' AND NULLIF(b.level_id, '') IS NULL LIMIT 1),
        (SELECT b.p80_abs_error FROM public.forecast_backtest b
          WHERE b.run_id = r.id AND b.level = 'company' AND b.measure = 'value' LIMIT 1),
        0);
      UPDATE public.forecast_lines l
         SET contact_id = NULL, match_status = 'not_matched', customer_name = COALESCE(nm, l.customer_name),
             owner_id = NULL, owner_note = 'not_matched',
             division_id = (SELECT g.division_id FROM public.forecast_group_divisions g
                             WHERE g.company_id = p_company AND btrim(g.product_group) = btrim(l.product_group) LIMIT 1),
             low  = CASE WHEN l.owner_id IS NOT NULL THEN round(GREATEST(0, l.value * (1 - err)), 2) ELSE l.low END,
             high = CASE WHEN l.owner_id IS NOT NULL THEN round(l.value * (1 + err), 2) ELSE l.high END
       WHERE l.run_id = r.id AND l.customer_key = p_code;
    END IF;
    GET DIAGNOSTICS k = ROW_COUNT;
    n := n + k;
  END LOOP;

  -- 2. change adjustments of months not locked.
  PERFORM set_config('forecast.internal', 'on', true);
  UPDATE public.forecast_adjustments a
     SET contact_id = ct,
         owner_id = CASE WHEN ct IS NULL THEN NULL ELSE a.owner_id END,
         division_id = CASE WHEN ct IS NULL THEN
             (SELECT g.division_id FROM public.forecast_group_divisions g
               WHERE g.company_id = p_company AND btrim(g.product_group) = btrim(a.product_group) LIMIT 1)
           ELSE a.division_id END
   WHERE a.company_id = p_company AND a.kind = 'change' AND a.customer_key = p_code
     AND a.contact_id IS DISTINCT FROM ct AND a.locked_run_id IS NULL
     AND NOT public.forecast_month_locked(a.company_id, a.run_month);
  GET DIAGNOSTICS k = ROW_COUNT;
  PERFORM set_config('forecast.internal', prev, true);
  n := n + k;

  -- 3. salesman, division and range of the CRM customer.
  IF ct IS NOT NULL AND n > 0 THEN PERFORM public.forecast_sync_contact(ct); END IF;
  RETURN n;
END;
$function$;

CREATE OR REPLACE FUNCTION public.erp_customer_aliases_forecast()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND (OLD.erp_code, OLD.company_id) IS DISTINCT FROM (NEW.erp_code, NEW.company_id)) THEN
    PERFORM public.forecast_sync_code(OLD.company_id, OLD.erp_code);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM public.forecast_sync_code(NEW.company_id, NEW.erp_code);
  END IF;
  RETURN NULL;
END;
$function$;

-- Only the trigger calls these; nobody calls them over the API.
REVOKE ALL ON FUNCTION public.forecast_sync_code(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_customer_aliases_forecast() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS erp_customer_aliases_forecast ON public.erp_customer_aliases;
CREATE TRIGGER erp_customer_aliases_forecast
  AFTER INSERT OR UPDATE OR DELETE ON public.erp_customer_aliases
  FOR EACH ROW EXECUTE FUNCTION public.erp_customer_aliases_forecast();

-- One time: codes linked or unlinked since the last run.
SELECT count(*) AS customers_moved, sum(public.forecast_sync_code(x.company_id, x.customer_key)) AS rows_updated
  FROM (SELECT DISTINCT r.company_id, l.customer_key
          FROM public.forecast_lines l
          JOIN public.forecast_runs r ON r.id = l.run_id AND r.status = 'preview'
          LEFT JOIN public.erp_customer_aliases a
            ON a.company_id = r.company_id AND a.erp_code = l.customer_key AND NOT COALESCE(a.ignored, false)
         WHERE l.contact_id IS DISTINCT FROM a.contact_id) x;

COMMIT;

-- Rollback (a newly linked customer then waits for the next run):
--   DROP TRIGGER IF EXISTS erp_customer_aliases_forecast ON public.erp_customer_aliases;
--   DROP FUNCTION IF EXISTS public.erp_customer_aliases_forecast();
--   DROP FUNCTION IF EXISTS public.forecast_sync_code(uuid, text);
--   DROP INDEX IF EXISTS public.forecast_lines_run_key_idx;
