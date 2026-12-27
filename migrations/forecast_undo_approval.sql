-- ============================================================================
-- forecast_undo_approval.sql  (27 Dec 2026)
--
-- An approved forecast adjustment can be put back to "waiting for approval" by
-- the person who approved it, or by a director / admin, until the month is
-- locked. It then stops counting, and is approved again, rejected, or withdrawn
-- by its proposer as usual. The proposer is told. Nothing else changes.
--
-- Rollback: DROP FUNCTION IF EXISTS public.forecast_undo_approval(uuid);
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.forecast_undo_approval(p_id uuid)
RETURNS public.forecast_adjustments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  a    public.forecast_adjustments;
  who  text;
  prev text := COALESCE(current_setting('forecast.internal', true), '');
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.is_active) THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.forecast_adjustments WHERE id = p_id FOR UPDATE;
  IF a.id IS NULL
     OR NOT ((COALESCE(public.current_user_role(), '') IN ('admin', 'director') AND public.erp_can_access(a.company_id))
             OR (a.decided_by = auth.uid() AND a.company_id = public.forecast_my_company())) THEN
    RAISE EXCEPTION 'Only the person who approved it, or a director, can undo this approval.' USING ERRCODE = '42501';
  END IF;
  IF a.locked_run_id IS NOT NULL OR public.forecast_month_locked(a.company_id, a.run_month) THEN
    RAISE EXCEPTION 'This month''s forecast is locked.' USING ERRCODE = '42501';
  END IF;
  IF a.status <> 'approved' THEN
    RAISE EXCEPTION 'This adjustment is not approved; it is %.', a.status USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), 'a manager') INTO who FROM public.users u WHERE u.id = auth.uid();

  PERFORM set_config('forecast.internal', 'on', true);
  UPDATE public.forecast_adjustments
     SET status = 'pending', decided_by = NULL, decided_at = NULL,
         decision_note = format('Approval undone by %s, %s', who, to_char(now() AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD'))
   WHERE id = p_id RETURNING * INTO a;
  PERFORM set_config('forecast.internal', prev, true);

  IF a.proposed_by IS NOT NULL AND a.proposed_by <> auth.uid() THEN
    INSERT INTO public.notifications (user_id, company_id, type, title, message, metadata, is_read)
    VALUES (a.proposed_by, a.company_id, 'forecast_adjustment', 'Forecast adjustment approval undone',
            format('%s (%s): %s undid the approval; it is waiting again. To correct it, withdraw it and enter it again.', a.customer_name, a.product_group, who),
            jsonb_build_object('adjustment_id', a.id, 'run_month', a.run_month, 'link', '/forecast'), false);
  END IF;
  RETURN a;
END;
$function$;

REVOKE ALL ON FUNCTION public.forecast_undo_approval(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forecast_undo_approval(uuid) TO authenticated;

COMMIT;
