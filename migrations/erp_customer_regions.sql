-- ============================================================================
-- erp_customer_regions — each customer's sales region, for the Forecast page's
-- region view. Written 2026-12-30. Applied on CRM TEST only; NOT APPLIED on the
-- live database. Needs erp_month_totals.sql.
--
-- WHAT: erp_batch_regions holds, per uploaded file, each customer's region on its
-- latest invoice of that file (customer key = the ERP group code, else the code, as
-- in the forecast). It is filled with the file's monthly totals and follows the same
-- mark: a file without it is read from its lines. erp_customer_regions() gives the
-- latest region of each customer over all files that are not rejected.
-- Nobody reads the table directly: only the function, which checks access.
-- ORDER: either order is safe. Without this file the app shows no region view.
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.erp_batch_regions (
  batch_id     uuid NOT NULL REFERENCES public.erp_import_batches(id) ON DELETE CASCADE,
  company_id   uuid NOT NULL,
  customer_key text NOT NULL,
  region       text NOT NULL,
  last_date    date NOT NULL,
  PRIMARY KEY (batch_id, customer_key)
);
ALTER TABLE public.erp_batch_regions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_batch_regions FROM PUBLIC, anon, authenticated;
ALTER TABLE public.erp_month_totals_built ADD COLUMN IF NOT EXISTS regions boolean NOT NULL DEFAULT false;

-- One file's regions, from its lines. Internal: no access check, not callable by users.
CREATE OR REPLACE FUNCTION public.erp_regions_of(p_batch uuid)
 RETURNS TABLE(customer_key text, region text, last_date date)
 LANGUAGE sql STABLE SET search_path TO 'public' SET work_mem TO '16MB'
AS $function$
  SELECT DISTINCT ON (1) COALESCE(NULLIF(btrim(l.customer_group_code), ''), l.customer_code), btrim(l.region), l.invoice_date
    FROM public.erp_invoice_lines l
   WHERE l.batch_id = p_batch AND NOT l.is_internal AND btrim(COALESCE(l.region, '')) <> ''
   ORDER BY 1, l.invoice_date DESC, l.invoice_no DESC, l.net_amount DESC, 2
$function$;

-- As in erp_month_totals.sql, plus the regions.
CREATE OR REPLACE FUNCTION public.erp_build_month_totals(p_batch uuid)
 RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE c uuid;
BEGIN
  -- FOR UPDATE: two builds of one file wait for each other.
  SELECT b.company_id INTO c FROM public.erp_import_batches b WHERE b.id = p_batch FOR UPDATE;
  IF c IS NULL OR (auth.uid() IS NOT NULL AND NOT COALESCE(public.erp_can_access(c), false)) THEN RETURN false; END IF;
  DELETE FROM public.erp_month_totals WHERE batch_id = p_batch;
  DELETE FROM public.erp_month_totals_built WHERE batch_id = p_batch;
  INSERT INTO public.erp_month_totals
  SELECT p_batch, c, t.* FROM public.erp_month_totals_of(p_batch, '-infinity', 'infinity') t;
  DELETE FROM public.erp_batch_regions WHERE batch_id = p_batch;
  INSERT INTO public.erp_batch_regions SELECT p_batch, c, x.* FROM public.erp_regions_of(p_batch) x;
  INSERT INTO public.erp_month_totals_built (batch_id, company_id, regions, months)
  SELECT p_batch, c, true, COALESCE(array_agg(DISTINCT date_trunc('month', l.invoice_date)::date), '{}') FROM public.erp_invoice_lines l WHERE l.batch_id = p_batch;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.erp_month_totals_stale()
 RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    DELETE FROM public.erp_month_totals_built t WHERE t.batch_id IN (SELECT n.batch_id FROM new_rows n);
  ELSIF TG_OP = 'DELETE' THEN
    DELETE FROM public.erp_month_totals_built t WHERE t.batch_id IN (SELECT o.batch_id FROM old_rows o);
  ELSE
    DELETE FROM public.erp_month_totals_built t WHERE t.batch_id IN (
      SELECT unnest(ARRAY[o.batch_id, n.batch_id]) FROM old_rows o JOIN new_rows n ON n.id = o.id
       WHERE (o.batch_id, o.invoice_date, o.customer_code, o.customer_name, o.customer_group_code, o.material_code, o.product_group, o.unit, o.quantity, o.net_amount, o.is_internal, o.region)
         IS DISTINCT FROM (n.batch_id, n.invoice_date, n.customer_code, n.customer_name, n.customer_group_code, n.material_code, n.product_group, n.unit, n.quantity, n.net_amount, n.is_internal, n.region));
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.erp_customer_regions(p_company uuid)
 RETURNS json
 LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  IF NOT COALESCE(public.erp_can_access(p_company), false) THEN RETURN '{}'::json; END IF;
  RETURN (
    WITH files AS MATERIALIZED (
      SELECT b.id, EXISTS (SELECT 1 FROM public.erp_month_totals_built t WHERE t.batch_id = b.id AND t.regions) AS built
        FROM public.erp_import_batches b WHERE b.company_id = p_company AND b.status <> 'rejected'
    ), part AS (
      SELECT r.customer_key, r.region, r.last_date FROM files f JOIN public.erp_batch_regions r ON r.batch_id = f.id WHERE f.built
      UNION ALL
      SELECT r.* FROM files f CROSS JOIN LATERAL public.erp_regions_of(f.id) r WHERE NOT f.built
    ), latest AS (
      SELECT DISTINCT ON (customer_key) customer_key, region FROM part ORDER BY customer_key, last_date DESC, region
    )
    SELECT COALESCE(json_object_agg(customer_key, region), '{}'::json) FROM latest);
END;
$function$;

REVOKE ALL ON FUNCTION public.erp_regions_of(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_customer_regions(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_customer_regions(uuid) TO authenticated;
SELECT public.view_only_protect_tables();
NOTIFY pgrst, 'reload schema';

COMMIT;

-- THEN, once per file already uploaded:  SELECT public.erp_build_month_totals('<batch id>');

-- ROLLBACK: run erp_build_month_totals() and erp_month_totals_stale() of erp_month_totals.sql
--   again, then drop erp_customer_regions(), erp_regions_of(), the table erp_batch_regions
--   and the column erp_month_totals_built.regions.
