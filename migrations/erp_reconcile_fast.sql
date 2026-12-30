-- ============================================================================
-- erp_reconcile_fast — reconciling a large ERP file checks access once.
-- Written 2026-12-29. Applied on CRM TEST only; NOT APPLIED on the live database.
-- Needs erp_invoice_data (applied).
--
-- WHY: erp_reconcile_batch() ran as the signed-in person, so the row rule
-- erp_can_access() was evaluated for EVERY line of the file: 46,402 lines
-- (JASCO Steels 2022-2026) pass the 8 s limit.
--
-- WHAT: the same function, SECURITY DEFINER, with the same rule checked once for
-- the batch's company. Same verdicts, same errors, same people. Not for anon.
-- The view-only guard still applies (it looks at the signed-in person).
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.erp_reconcile_batch(p_batch uuid, p_months jsonb, p_signer text, p_notes text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  b public.erp_import_batches;
  detail jsonb;
  all_ok boolean;
  missing int;
  tb_sum numeric;
  ex_sum numeric;
BEGIN
  SELECT * INTO b FROM public.erp_import_batches WHERE id = p_batch FOR UPDATE;
  -- auth.uid() NULL = the SQL editor, as before.
  IF b.id IS NULL OR (auth.uid() IS NOT NULL AND NOT COALESCE(public.erp_can_access(b.company_id), false)) THEN
    RAISE EXCEPTION 'Batch not found or not yours.' USING ERRCODE = '42501';
  END IF;
  IF b.status <> 'pending' THEN
    RAISE EXCEPTION 'Only a pending batch can be reconciled (this one is %).', b.status USING ERRCODE = '42501';
  END IF;

  WITH ex AS (
    SELECT date_trunc('month', invoice_date)::date AS month, sum(net_amount) AS export_net
      FROM public.erp_invoice_lines
     WHERE batch_id = p_batch AND NOT is_internal
     GROUP BY 1
  ), tb AS (
    SELECT date_trunc('month', (m->>'month')::date)::date AS month,
           NULLIF(m->>'tb', '')::numeric AS tb,
           NULLIF(btrim(COALESCE(m->>'note', '')), '') AS note
      FROM jsonb_array_elements(COALESCE(p_months, '[]'::jsonb)) m
  ), j AS (
    SELECT ex.month, ex.export_net, tb.tb, tb.note,
           ex.export_net - tb.tb AS diff,
           CASE WHEN tb.tb IS NULL THEN NULL
                WHEN tb.tb = 0 THEN CASE WHEN ex.export_net = 0 THEN 0 ELSE NULL END
                ELSE round(abs(ex.export_net - tb.tb) / abs(tb.tb) * 100, 4) END AS diff_pct
      FROM ex LEFT JOIN tb ON tb.month = ex.month
  )
  SELECT jsonb_agg(jsonb_build_object(
           'month', to_char(month, 'YYYY-MM'), 'export', export_net, 'tb', tb, 'difference', diff,
           'difference_pct', diff_pct, 'note', note,
           'ok', tb IS NOT NULL AND ((diff_pct IS NOT NULL AND diff_pct <= 0.5) OR note IS NOT NULL))
         ORDER BY month),
         bool_and(tb IS NOT NULL AND ((diff_pct IS NOT NULL AND diff_pct <= 0.5) OR note IS NOT NULL)),
         count(*) FILTER (WHERE tb IS NULL),
         sum(tb), sum(export_net)
    INTO detail, all_ok, missing, tb_sum, ex_sum
    FROM j;

  IF detail IS NULL THEN
    RAISE EXCEPTION 'The batch has no lines to reconcile.' USING ERRCODE = '22023';
  END IF;
  IF length(btrim(COALESCE(p_signer, ''))) = 0 THEN
    RETURN jsonb_build_object('reconciled', false, 'reason', 'signer', 'months', detail);
  END IF;
  IF missing > 0 THEN
    RETURN jsonb_build_object('reconciled', false, 'reason', 'missing_months', 'months', detail);
  END IF;
  IF NOT all_ok THEN
    RETURN jsonb_build_object('reconciled', false, 'reason', 'difference', 'months', detail);
  END IF;

  PERFORM set_config('erp.internal', 'on', true);
  UPDATE public.erp_import_batches
     SET status = 'reconciled', tb_total = tb_sum, difference = ex_sum - tb_sum,
         reconciliation = detail, reconciled_by = btrim(p_signer), reconciled_by_user = auth.uid(),
         reconciled_at = now(), notes = NULLIF(btrim(COALESCE(p_notes, '')), '')
   WHERE id = p_batch;
  PERFORM set_config('erp.internal', '', true);
  RETURN jsonb_build_object('reconciled', true, 'months', detail);
END;
$$;

REVOKE ALL ON FUNCTION public.erp_reconcile_batch(uuid, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_reconcile_batch(uuid, jsonb, text, text) TO authenticated;

COMMIT;

-- VERIFY (read-only): definer true, anon false, signed-in true.
-- SELECT prosecdef, has_function_privilege('anon', oid, 'EXECUTE'), has_function_privilege('authenticated', oid, 'EXECUTE')
--   FROM pg_proc WHERE oid = 'public.erp_reconcile_batch(uuid,jsonb,text,text)'::regprocedure;

-- ROLLBACK: run the erp_reconcile_batch() block of erp_invoice_data.sql again, then
--   ALTER FUNCTION public.erp_reconcile_batch(uuid, jsonb, text, text) SECURITY INVOKER;
