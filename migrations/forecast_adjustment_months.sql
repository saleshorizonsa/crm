-- SPLIT BY MONTH (27 Dec 2026): change the months of a forecast adjustment while its
-- approved 12-month total (tons and SAR) stays exactly the same.
-- Who: while it waits, its proposer or anyone who can approve it; once approved, the
-- person who approved it, or a director / admin. Never once the month is locked.
-- The status does not change. Adds one function; no table or data change.
-- Rollback: DROP FUNCTION IF EXISTS public.forecast_set_adjustment_months(uuid, jsonb);
BEGIN;

CREATE OR REPLACE FUNCTION public.forecast_set_adjustment_months(p_id uuid, p_months jsonb)
RETURNS public.forecast_adjustments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  a     public.forecast_adjustments;
  who   text;
  clean jsonb;
  n     int;
  sq    numeric;
  sv    numeric;
  lo    numeric;
  prev  text := COALESCE(current_setting('forecast.internal', true), '');
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.is_active) THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.forecast_adjustments WHERE id = p_id FOR UPDATE;
  IF a.id IS NULL OR NOT (
       (COALESCE(public.current_user_role(), '') IN ('admin', 'director') AND public.erp_can_access(a.company_id))
       OR (a.company_id = public.forecast_my_company() AND (
            (a.status = 'approved' AND a.decided_by IS NOT NULL AND a.decided_by = auth.uid())
            OR (a.status = 'pending' AND a.proposed_by IS NOT NULL AND (a.proposed_by = auth.uid()
                 OR EXISTS (SELECT 1 FROM public.get_user_subordinates(auth.uid()) s WHERE s.subordinate_id = a.proposed_by)))))) THEN
    RAISE EXCEPTION 'Only the person who approved it (or, while it waits, who proposed it or can approve it), or a director, can change these months.' USING ERRCODE = '42501';
  END IF;
  IF a.locked_run_id IS NOT NULL OR public.forecast_month_locked(a.company_id, a.run_month) THEN
    RAISE EXCEPTION 'This month''s forecast is locked.' USING ERRCODE = '42501';
  END IF;
  IF a.status NOT IN ('pending', 'approved') THEN
    RAISE EXCEPTION 'This adjustment is %; its months cannot change.', a.status USING ERRCODE = '22023';
  END IF;

  IF p_months IS NULL OR jsonb_typeof(p_months) <> 'array' THEN
    RAISE EXCEPTION 'The months are missing.' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('month', x.m, 'qty', x.q, 'value', x.v) ORDER BY x.m), count(*), sum(x.q), sum(x.v), min(LEAST(x.q, x.v))
    INTO clean, n, sq, sv, lo
    FROM (SELECT e->>'month' AS m, round((e->>'qty')::numeric, 3) AS q, round((e->>'value')::numeric, 2) AS v
            FROM jsonb_array_elements(p_months) e) x;
  IF n IS DISTINCT FROM jsonb_array_length(a.months)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.months) o
                 WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(clean) c WHERE c->>'month' = left(o->>'month', 7))) THEN
    RAISE EXCEPTION 'The months must be the same months as before.' USING ERRCODE = '22023';
  END IF;
  -- NULL (a missing figure) and NaN fail here too.
  IF NOT COALESCE(lo >= 0 AND lo <> 'NaN'::numeric AND abs(sq - a.new_qty) <= 0.01 AND abs(sv - a.new_value) <= 0.05
                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(clean) c WHERE c->>'qty' IS NULL OR c->>'value' IS NULL), false) THEN
    RAISE EXCEPTION 'The months must be 0 or more and add up to the approved total (% tons, % SAR).', a.new_qty, a.new_value USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), 'a user') INTO who FROM public.users u WHERE u.id = auth.uid();
  PERFORM set_config('forecast.internal', 'on', true);
  UPDATE public.forecast_adjustments
     SET months = clean,
         decision_note = concat_ws('; ', NULLIF(regexp_replace(COALESCE(decision_note, ''), '(; )?Months changed by .*$', ''), ''),
                                   format('Months changed by %s, %s', who, to_char(now() AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD')))
   WHERE id = p_id RETURNING * INTO a;
  PERFORM set_config('forecast.internal', prev, true);

  IF a.proposed_by IS NOT NULL AND a.proposed_by <> auth.uid() THEN
    INSERT INTO public.notifications (user_id, company_id, type, title, message, metadata, is_read)
    VALUES (a.proposed_by, a.company_id, 'forecast_adjustment', 'Forecast adjustment: months changed',
            format('%s (%s): %s changed the monthly split. The 12-month total is the same.', a.customer_name, a.product_group, who),
            jsonb_build_object('adjustment_id', a.id, 'run_month', a.run_month, 'link', '/forecast'), false);
  END IF;
  RETURN a;
END;
$function$;

REVOKE ALL ON FUNCTION public.forecast_set_adjustment_months(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forecast_set_adjustment_months(uuid, jsonb) TO authenticated;

COMMIT;
