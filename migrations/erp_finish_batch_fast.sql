-- ============================================================================
-- erp_finish_batch_fast — totalling an uploaded ERP file checks access once.
-- Written 2026-12-28. Applied on CRM TEST only; NOT APPLIED on the live database.
-- Needs erp_invoice_data and erp_fast_reads (both applied).
--
-- WHY: erp_finish_batch() ran as the signed-in person, so the row rule
-- erp_can_access() was evaluated for EVERY line. 38,000 lines took 6 s and
-- 45,295 lines (JASCO Steels 2016-2018) passed the 8 s limit.
--
-- WHAT: the same function, SECURITY DEFINER, with the same rule checked once for
-- the batch's company. Same totals, same errors, same people. Not for anon.
-- The view-only guard still applies (it looks at the signed-in person).
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.erp_finish_batch(p_batch uuid)
 RETURNS erp_import_batches
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  r public.erp_import_batches;
BEGIN
  IF NOT COALESCE(public.erp_can_access((SELECT b.company_id FROM public.erp_import_batches b WHERE b.id = p_batch)), false) THEN
    RAISE EXCEPTION 'Batch not found, not yours, or no longer pending.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('erp.internal', 'on', true);
  UPDATE public.erp_import_batches b
     SET row_count      = s.n,
         total_net      = s.net,
         total_internal = s.internal,
         period_from    = s.d0,
         period_to      = s.d1
    FROM (SELECT count(*)::int AS n,
                 COALESCE(sum(net_amount) FILTER (WHERE NOT is_internal), 0) AS net,
                 COALESCE(sum(net_amount) FILTER (WHERE is_internal), 0) AS internal,
                 min(invoice_date) AS d0, max(invoice_date) AS d1
            FROM public.erp_invoice_lines WHERE batch_id = p_batch) s
   WHERE b.id = p_batch AND b.status = 'pending'
  RETURNING b.* INTO r;
  PERFORM set_config('erp.internal', '', true);
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'Batch not found, not yours, or no longer pending.' USING ERRCODE = '42501';
  END IF;
  RETURN r;
END;
$function$;

REVOKE ALL ON FUNCTION public.erp_finish_batch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_finish_batch(uuid) TO authenticated;

COMMIT;

-- VERIFY (read-only): definer true, anon false, signed-in true.
-- SELECT prosecdef, has_function_privilege('anon', oid, 'EXECUTE'), has_function_privilege('authenticated', oid, 'EXECUTE')
--   FROM pg_proc WHERE oid = 'public.erp_finish_batch(uuid)'::regprocedure;

-- ROLLBACK: run the erp_finish_batch() block of erp_invoice_data.sql again, then
--   ALTER FUNCTION public.erp_finish_batch(uuid) SECURITY INVOKER;
