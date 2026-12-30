-- ============================================================================
-- erp_month_totals — each ERP file added up once, not on every page view.
-- Written 2026-12-29. Applied on CRM TEST only; NOT APPLIED on the live database.
-- Needs forecast_light_reads.sql.
--
-- WHY: the Forecast page added up all 207,000 JASCO Steels lines at every visit.
-- When the database had to read them from disk this passed the 8 s limit, and the
-- charts lost their older years.
--
-- WHAT: erp_month_totals holds a file's totals per month, customer code and
-- product group (without internal lines). erp_month_totals_built says which files
-- have them. Any change to a file's lines (other than re-matching) removes its
-- mark, and the two reads below then add up that file's lines as before: a missing
-- or old total is never shown. The app calls erp_build_month_totals() after an upload.
-- Nobody reads the two tables directly: only the functions, which check access.
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.erp_month_totals (
  batch_id      uuid NOT NULL REFERENCES public.erp_import_batches(id) ON DELETE CASCADE,
  company_id    uuid NOT NULL,
  month         date NOT NULL,
  customer_code text NOT NULL,
  product_group text NOT NULL,
  quantity      numeric,
  net_amount    numeric,
  name          text,      -- of the largest material line, and that line's net
  name_net      numeric,
  group_code    text,
  PRIMARY KEY (batch_id, month, customer_code, product_group)
);
CREATE TABLE IF NOT EXISTS public.erp_month_totals_built (
  batch_id   uuid PRIMARY KEY REFERENCES public.erp_import_batches(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  months     date[] NOT NULL,   -- every month with a line, internal ones too
  built_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.erp_month_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erp_month_totals_built ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_month_totals, public.erp_month_totals_built FROM PUBLIC, anon, authenticated;

-- One file's totals, from its lines. Internal: no access check, not callable by users.
CREATE OR REPLACE FUNCTION public.erp_month_totals_of(p_batch uuid, p_from date, p_to date)
 RETURNS TABLE(month date, customer_code text, product_group text, quantity numeric, net_amount numeric, name text, name_net numeric, group_code text)
 LANGUAGE sql STABLE SET search_path TO 'public' SET work_mem TO '16MB'
AS $function$
  WITH fine AS (
    SELECT date_trunc('month', l.invoice_date)::date AS m, l.customer_code AS code,
           COALESCE(NULLIF(btrim(l.product_group), ''), '(none)') AS g, l.material_code AS mat, l.unit AS u,
           max(l.customer_name) AS nm, max(l.customer_group_code) AS gc, sum(l.quantity) AS q, sum(l.net_amount) AS n
      FROM public.erp_invoice_lines l
     WHERE l.batch_id = p_batch AND NOT l.is_internal AND l.invoice_date >= p_from AND l.invoice_date < p_to
     GROUP BY 1, 2, 3, 4, 5
  )
  SELECT m, code, g, sum(q), sum(n),
         (array_agg(nm ORDER BY n DESC, mat, u) FILTER (WHERE COALESCE(nm, '') <> ''))[1],
         (array_agg(n ORDER BY n DESC, mat, u) FILTER (WHERE COALESCE(nm, '') <> ''))[1],
         (array_agg(btrim(gc) ORDER BY mat DESC, u DESC) FILTER (WHERE btrim(COALESCE(gc, '')) <> ''))[1]
    FROM fine GROUP BY m, code, g
$function$;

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
  INSERT INTO public.erp_month_totals_built (batch_id, company_id, months)
  SELECT p_batch, c, COALESCE(array_agg(DISTINCT date_trunc('month', l.invoice_date)::date), '{}') FROM public.erp_invoice_lines l WHERE l.batch_id = p_batch;
  RETURN true;
END;
$function$;

-- A change to a file's lines removes its mark. Matching a customer or salesman does not count.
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
       WHERE (o.batch_id, o.invoice_date, o.customer_code, o.customer_name, o.customer_group_code, o.material_code, o.product_group, o.unit, o.quantity, o.net_amount, o.is_internal)
         IS DISTINCT FROM (n.batch_id, n.invoice_date, n.customer_code, n.customer_name, n.customer_group_code, n.material_code, n.product_group, n.unit, n.quantity, n.net_amount, n.is_internal));
  END IF;
  RETURN NULL;
END;
$function$;
DROP TRIGGER IF EXISTS erp_month_totals_stale_i ON public.erp_invoice_lines;
DROP TRIGGER IF EXISTS erp_month_totals_stale_u ON public.erp_invoice_lines;
DROP TRIGGER IF EXISTS erp_month_totals_stale_d ON public.erp_invoice_lines;
CREATE TRIGGER erp_month_totals_stale_i AFTER INSERT ON public.erp_invoice_lines REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.erp_month_totals_stale();
CREATE TRIGGER erp_month_totals_stale_u AFTER UPDATE ON public.erp_invoice_lines REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.erp_month_totals_stale();
CREATE TRIGGER erp_month_totals_stale_d AFTER DELETE ON public.erp_invoice_lines REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.erp_month_totals_stale();

-- The two reads of forecast_light_reads.sql, from the totals. Same rules, same answers.
CREATE OR REPLACE FUNCTION public.forecast_history_light(p_company uuid, p_from date, p_to date, p_mine boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan' SET work_mem TO '16MB'
AS $function$
DECLARE
  v_full boolean;
  v_scope uuid[] := ARRAY[]::uuid[];
  r json;
BEGIN
  IF p_mine THEN
    v_full := COALESCE(public.forecast_full_read(p_company), false);
    IF p_company = public.forecast_my_company() THEN v_scope := COALESCE(public.forecast_my_scope(), ARRAY[]::uuid[]); END IF;
  ELSE
    v_full := COALESCE(public.erp_can_access(p_company), false);
  END IF;
  IF NOT v_full AND cardinality(v_scope) = 0 THEN RETURN json_build_object('c', '[]'::json, 'r', '[]'::json); END IF;

  WITH files AS MATERIALIZED (
    SELECT b.id, EXISTS (SELECT 1 FROM public.erp_month_totals_built t WHERE t.batch_id = b.id) AS built
      FROM public.erp_import_batches b WHERE b.company_id = p_company AND b.status <> 'rejected'
  ), part AS MATERIALIZED (
    SELECT t.month AS m, t.customer_code AS code, t.product_group AS g, t.quantity AS qty, t.net_amount AS net, t.name, t.name_net, t.group_code
      FROM files f JOIN public.erp_month_totals t ON t.batch_id = f.id AND t.month >= p_from AND t.month < p_to WHERE f.built
    UNION ALL
    SELECT t.* FROM files f CROSS JOIN LATERAL public.erp_month_totals_of(f.id, p_from, p_to) t WHERE NOT f.built
  ), who AS MATERIALIZED (   -- the customer codes the caller may see
    SELECT x.code, a.contact_id, COALESCE(a.ignored, false) AS ignored, ct.owner_id
      FROM (SELECT DISTINCT code FROM part) x
      LEFT JOIN public.erp_customer_aliases a ON a.company_id = p_company AND a.erp_code = x.code
      LEFT JOIN public.contacts ct ON ct.id = a.contact_id
     WHERE v_full OR (NOT COALESCE(a.ignored, false) AND ct.owner_id = ANY (v_scope))
  ), top AS (   -- the page shows the name of the code's largest row
    SELECT DISTINCT ON (code) code, name, name_net FROM part WHERE name IS NOT NULL ORDER BY code, name_net DESC, m, g
  ), grp AS (
    SELECT DISTINCT ON (code) code, group_code FROM part WHERE group_code IS NOT NULL ORDER BY code, m DESC, g DESC
  ), light AS (
    SELECT m, code, g, sum(qty) AS qty, sum(net) AS net FROM part WHERE code IN (SELECT code FROM who) GROUP BY 1, 2, 3
  )
  SELECT json_build_object(
    'c', (SELECT COALESCE(json_agg(json_build_array(w.code, t.name, t.name_net, grp.group_code, w.contact_id, w.ignored, CASE WHEN p_mine THEN w.owner_id END)), '[]'::json)
            FROM who w LEFT JOIN top t ON t.code = w.code LEFT JOIN grp ON grp.code = w.code),
    'r', (SELECT COALESCE(json_agg(json_build_array(to_char(m, 'YYYY-MM-DD'), code, g, qty, net) ORDER BY m, code, g), '[]'::json) FROM light)
  ) INTO r;
  RETURN r;
END;
$function$;

CREATE OR REPLACE FUNCTION public.erp_company_months(p_company uuid)
 RETURNS TABLE(month date, export_net numeric)
 LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public' SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  IF NOT COALESCE(public.erp_can_access(p_company), false) THEN RETURN; END IF;
  RETURN QUERY
  WITH files AS (
    SELECT b.id, t.months FROM public.erp_import_batches b LEFT JOIN public.erp_month_totals_built t ON t.batch_id = b.id
     WHERE b.company_id = p_company AND b.status <> 'rejected'
  ), x AS (
    SELECT t.month AS m, t.net_amount AS n FROM files f JOIN public.erp_month_totals t ON t.batch_id = f.id WHERE f.months IS NOT NULL
    UNION ALL
    SELECT unnest(f.months), 0 FROM files f   -- a month with internal lines only counts as uploaded, at 0
    UNION ALL
    SELECT date_trunc('month', l.invoice_date)::date, CASE WHEN l.is_internal THEN 0 ELSE l.net_amount END
      FROM files f JOIN public.erp_invoice_lines l ON l.batch_id = f.id WHERE f.months IS NULL
  )
  SELECT x.m, COALESCE(sum(x.n), 0) FROM x GROUP BY 1 ORDER BY 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.erp_month_totals_of(uuid, date, date), public.erp_month_totals_stale() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_build_month_totals(uuid), public.forecast_history_light(uuid, date, date, boolean), public.erp_company_months(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_build_month_totals(uuid), public.forecast_history_light(uuid, date, date, boolean), public.erp_company_months(uuid) TO authenticated;
-- Not needed any more: the month totals no longer read the lines.
DROP INDEX IF EXISTS public.erp_invoice_lines_month_net_idx;
SELECT public.view_only_protect_tables();
NOTIFY pgrst, 'reload schema';

COMMIT;

-- THEN, once per file already uploaded (one statement each: a large file takes some seconds):
--   SELECT public.erp_build_month_totals('<batch id>');

-- VERIFY (read-only): every file built, and the totals equal the lines (0 rows).
-- SELECT b.id FROM erp_import_batches b LEFT JOIN erp_month_totals_built t ON t.batch_id = b.id WHERE t.batch_id IS NULL;
-- SELECT b.id FROM erp_import_batches b
--  WHERE COALESCE((SELECT sum(net_amount) FROM erp_invoice_lines l WHERE l.batch_id = b.id AND NOT is_internal), 0)
--     <> COALESCE((SELECT sum(net_amount) FROM erp_month_totals t WHERE t.batch_id = b.id), 0);

-- ROLLBACK: run forecast_history_light(), erp_company_months() and the index of
--   forecast_light_reads.sql again, then drop the 3 erp_month_totals_stale_* triggers,
--   the 3 erp_month_totals_* / erp_build_month_totals functions and the 2 tables.
