-- ============================================================================
-- APPLIED to production 2026-12-14 (by Claude, at the user's request), as two
-- migrations: forecast_phase1, then forecast_phase1_fast_reads (the three
-- forecast_source_* functions as they are below). Written 2026-12-14
-- (session 51 — Blind forecast, Phase 1, simple model). Re-running the APPLY
-- block on a database that has it fails at CREATE TABLE and changes nothing.
--
-- THE SIMPLE FORECAST'S STORAGE: a price list, forecast runs with their lines,
-- month factors and back-test, and the read functions the app computes from.
-- The model itself runs in the app (src/utils/forecastSimple.js) and saves a
-- run here; the database enforces who may write and that a LOCKED run never
-- changes.
--
-- WHAT IT DOES (additive only, one transaction)
--   (1) forecast_can_write(company) — erp_can_access(company) AND the caller is
--       admin, director or head. Reads use erp_can_access (admin, director,
--       head, manager), exactly as the ERP tables.
--   (2) price_list — company, material code, unit, unit price, valid from,
--       source ('sales_admin' | 'import'). The price for a month is the row
--       with the latest valid_from on or before it. created_by / created_at are
--       stamped by a trigger. Read: ERP readers. Write: forecast_can_write.
--   (3) contacts.forecast_lost_at / forecast_lost_by — a salesman's
--       confirmation that a customer is lost (status factor 0). Columns only
--       (the screen comes in session 52). A trigger stamps _by / _at from the
--       caller and allows setting or clearing them only to the customer's
--       owner or manager / supervisor / director / head / admin. The SQL
--       editor (auth.uid() NULL) passes. No other contacts column is looked at.
--   (4) forecast_runs — company, run_month, data_through, batch_ids used,
--       model 'simple_v1', status 'preview' | 'locked', summary (jsonb),
--       created_by / _at, locked_by / _at.
--       forecast_lines — one row per run × customer key × product group ×
--       target month: qty, value, value source, low / high, base, month factor,
--       trend, status, status factor, owner, division, matched or not.
--       forecast_month_factors — the month-factor table each run used.
--       forecast_backtest — WAPE / bias of the model and of "same month last
--       year", per level (company / division / salesman) and measure (qty /
--       value), with the 80th-percentile error that makes the likely range.
--   (5) THE LOCK, enforced in SQL by triggers (not only in the app):
--         * a run is always inserted as 'preview';
--         * it becomes 'locked' only through forecast_lock_run(), which
--           refuses unless every batch the run used is 'reconciled';
--         * a locked run can never be updated or deleted, and its lines,
--           factors and back-test can never be inserted, updated or deleted —
--           by anybody, the SQL editor included;
--         * one locked run per company per run_month (unique index).
--   (6) read functions for the app (SECURITY INVOKER — the caller's own RLS on
--       the ERP tables decides what they see):
--         forecast_source_months(company)  — monthly qty / net per customer
--           code × product group × material × unit, internal excluded,
--           invoices minus credit notes, batches that are NOT rejected;
--         forecast_source_orders(company)  — order days per customer code;
--         forecast_source_batches(company) — the batches used and their status;
--         forecast_customer_meta(company)  — every matched CRM customer: name,
--           current owner, whether the owner is active, division by
--           customer_division_for (session 51a), lost confirmation.
--   (7) forecast_simple_enabled() — the app shows the Forecast and Price list
--       tabs only when this exists. NOTIFY pgrst.
--
-- WHAT IT DOES NOT DO
--   No existing table, policy, trigger or function is changed or dropped.
--   No row anywhere is changed (contacts gets two empty columns). The pipeline
--   Forecast page and its tables are not touched.
--
-- NEEDS (checked in APPLY, stops if missing): erp_can_access (session 50),
--   current_user_role(), customer_division_for (session 51a), contacts,
--   sales_divisions.
--
-- ORDER: either order is safe.
--   * Merge first: the app finds no forecast_simple_enabled() and shows no
--     Forecast / Price list tab; nothing names the new objects.
--   * This file first: nothing reads or writes the new objects until the app
--     that asks for them is deployed.
--
-- RUN ORDER: PREVIEW (read-only) → APPLY on its own → VERIFY. ROLLBACK only if
-- needed. Tested on PostgreSQL 16 (PGlite) in the session-51 harness on a
-- schema shaped like production's; production is 17.
-- ============================================================================


-- ============================================================================
-- PREVIEW — read-only. Run each query and keep the output.
-- ============================================================================

-- P1. What this file needs exists (expect 5 values, none NULL).
SELECT to_regprocedure('public.erp_can_access(uuid)')                 AS erp_can_access,
       to_regprocedure('public.current_user_role()')                  AS current_user_role,
       to_regprocedure('public.customer_division_for(uuid,uuid)')     AS customer_division_for,
       to_regclass('public.erp_invoice_lines')                        AS erp_invoice_lines,
       to_regclass('public.sales_divisions')                          AS sales_divisions;

-- P2. Nothing of this file exists yet (expect 5 NULLs, then 0 rows).
SELECT to_regclass('public.price_list')             AS price_list,
       to_regclass('public.forecast_runs')          AS runs,
       to_regclass('public.forecast_lines')         AS lines,
       to_regclass('public.forecast_month_factors') AS factors,
       to_regclass('public.forecast_backtest')      AS backtest;
SELECT column_name FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'contacts' AND column_name IN ('forecast_lost_at', 'forecast_lost_by');

-- P3. The data the first run will read, per company (batches not rejected).
SELECT co.name, b.status, count(*) AS batches, sum(b.row_count) AS lines,
       min(b.period_from) AS first_day, max(b.period_to) AS last_day
  FROM public.erp_import_batches b JOIN public.companies co ON co.id = b.company_id
 GROUP BY co.name, b.status ORDER BY co.name, b.status;


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.erp_can_access(uuid)') IS NULL THEN
    RAISE EXCEPTION 'erp_can_access(uuid) was not found — apply migrations/erp_invoice_data.sql first. Stop.';
  END IF;
  IF to_regprocedure('public.current_user_role()') IS NULL THEN
    RAISE EXCEPTION 'current_user_role() was not found in schema public — stop.';
  END IF;
  IF to_regprocedure('public.customer_division_for(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'customer_division_for(uuid,uuid) was not found — apply migrations/customer_division.sql first. Stop.';
  END IF;
END $$;

-- (1) who may write ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.forecast_can_write(p_company uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.erp_can_access(p_company)
     AND COALESCE(public.current_user_role(), '') IN ('admin', 'director', 'head')
$$;
REVOKE ALL ON FUNCTION public.forecast_can_write(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_can_write(uuid) TO authenticated;

-- (2) price list ---------------------------------------------------------------
CREATE TABLE public.price_list (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  material_code  text NOT NULL CHECK (length(btrim(material_code)) > 0),
  unit           text,
  unit_price     numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  valid_from     date NOT NULL,
  source         text NOT NULL DEFAULT 'sales_admin' CHECK (source IN ('sales_admin', 'import')),
  created_by     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT price_list_once UNIQUE (company_id, material_code, unit, valid_from)
);
CREATE INDEX price_list_lookup_idx ON public.price_list (company_id, material_code, valid_from DESC);
COMMENT ON TABLE public.price_list IS
  'Session 51: list price per material and unit from a date. The price for a month is the latest valid_from on or before it.';

CREATE OR REPLACE FUNCTION public.price_list_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.material_code := btrim(NEW.material_code);
  NEW.unit := NULLIF(btrim(COALESCE(NEW.unit, '')), '');
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER price_list_stamp
  BEFORE INSERT OR UPDATE ON public.price_list
  FOR EACH ROW EXECUTE FUNCTION public.price_list_stamp();

-- (3) a salesman's "lost" confirmation on the CRM customer -----------------------
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS forecast_lost_at timestamptz,
  ADD COLUMN IF NOT EXISTS forecast_lost_by uuid;
COMMENT ON COLUMN public.contacts.forecast_lost_at IS
  'Session 51: set when the customer''s salesman (or a manager) confirms the customer is lost; the forecast then uses status factor 0. Screen in session 52.';

CREATE OR REPLACE FUNCTION public.guard_contacts_forecast_lost()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.forecast_lost_at IS NOT DISTINCT FROM OLD.forecast_lost_at
     AND NEW.forecast_lost_by IS NOT DISTINCT FROM OLD.forecast_lost_by THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.forecast_lost_at IS NULL AND NEW.forecast_lost_by IS NULL THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL THEN
    RETURN NEW;                                   -- SQL editor / service role
  END IF;
  IF NOT (NEW.owner_id = auth.uid()
          OR COALESCE(public.current_user_role(), '') IN ('manager', 'supervisor', 'director', 'head', 'admin')) THEN
    RAISE EXCEPTION 'Only the customer''s salesman or a manager can confirm a customer as lost.' USING ERRCODE = '42501';
  END IF;
  IF NEW.forecast_lost_at IS NULL THEN
    NEW.forecast_lost_by := NULL;
  ELSE
    NEW.forecast_lost_at := now();
    NEW.forecast_lost_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_contacts_forecast_lost
  BEFORE INSERT OR UPDATE OF forecast_lost_at, forecast_lost_by ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.guard_contacts_forecast_lost();

-- (4) runs and what they hold --------------------------------------------------
CREATE TABLE public.forecast_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  run_month     date NOT NULL CHECK (run_month = date_trunc('month', run_month)::date),
  data_through  date NOT NULL CHECK (data_through = date_trunc('month', data_through)::date),
  batch_ids     uuid[] NOT NULL DEFAULT '{}',
  model         text NOT NULL DEFAULT 'simple_v1' CHECK (model IN ('simple_v1')),
  status        text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'locked')),
  summary       jsonb,                          -- totals, fallback share, status counts, not matched, notes
  created_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  locked_by     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  locked_at     timestamptz
);
CREATE INDEX forecast_runs_company_idx ON public.forecast_runs (company_id, run_month DESC, created_at DESC);
CREATE UNIQUE INDEX forecast_runs_one_locked ON public.forecast_runs (company_id, run_month) WHERE status = 'locked';
COMMENT ON TABLE public.forecast_runs IS
  'Session 51: one forecast run. Inserted as preview; locked only by forecast_lock_run (every batch reconciled); a locked run never changes.';

CREATE TABLE public.forecast_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES public.forecast_runs(id) ON DELETE CASCADE,
  customer_key   text NOT NULL,                 -- ERP customer group code, else customer code
  customer_name  text,
  contact_id     uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  match_status   text NOT NULL CHECK (match_status IN ('matched', 'not_matched')),  -- ignored ERP codes are left out
  product_group  text NOT NULL,
  target_month   date NOT NULL CHECK (target_month = date_trunc('month', target_month)::date),
  qty            numeric(18,3) NOT NULL,
  value          numeric(18,2) NOT NULL,
  value_source   text NOT NULL CHECK (value_source IN ('list', 'erp_fallback', 'mixed', 'none')),
  fallback_value numeric(18,2) NOT NULL DEFAULT 0,
  low            numeric(18,2),
  high           numeric(18,2),
  base           numeric(18,3),
  month_factor   numeric(10,4),
  trend          numeric(10,4),
  status         text NOT NULL CHECK (status IN ('active', 'at_risk', 'lapsed', 'lost', 'sparse')),
  status_factor  numeric(6,3) NOT NULL,
  owner_id       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  owner_note     text CHECK (owner_note IN ('inactive_owner', 'not_matched', 'no_owner')),
  division_id    uuid REFERENCES public.sales_divisions(id) ON DELETE SET NULL
);
CREATE INDEX forecast_lines_run_idx ON public.forecast_lines (run_id, target_month);

CREATE TABLE public.forecast_month_factors (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES public.forecast_runs(id) ON DELETE CASCADE,
  product_group  text,                          -- NULL = the company factor
  month_no       smallint NOT NULL CHECK (month_no BETWEEN 1 AND 12),
  factor         numeric(10,4) NOT NULL,
  months_used    smallint NOT NULL DEFAULT 0
);
CREATE INDEX forecast_month_factors_run_idx ON public.forecast_month_factors (run_id);

CREATE TABLE public.forecast_backtest (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL REFERENCES public.forecast_runs(id) ON DELETE CASCADE,
  level          text NOT NULL CHECK (level IN ('company', 'division', 'salesman')),
  level_id       text,                          -- division / user id; NULL = company or Unassigned
  level_name     text NOT NULL,
  measure        text NOT NULL CHECK (measure IN ('qty', 'value')),
  model_wape     numeric(10,4),
  model_bias     numeric(10,4),
  bench_wape     numeric(10,4),
  bench_bias     numeric(10,4),
  p80_abs_error  numeric(10,4),                 -- the likely range: forecast × (1 ± this)
  actual_total   numeric(20,3),
  months         jsonb                          -- per month: actual, model, benchmark
);
CREATE INDEX forecast_backtest_run_idx ON public.forecast_backtest (run_id);

-- (5) the lock -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.forecast_runs_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'preview';
    NEW.locked_by := NULL; NEW.locked_at := NULL;
    IF auth.uid() IS NOT NULL THEN
      NEW.created_by := auth.uid();
      NEW.created_at := now();
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'locked' THEN
    RAISE EXCEPTION 'A locked forecast run can never be changed or deleted.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  -- UPDATE of a preview: only forecast_lock_run may lock it; nothing else moves.
  IF NEW.status = 'locked' AND COALESCE(current_setting('forecast.internal', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A run is locked only with forecast_lock_run().' USING ERRCODE = '42501';
  END IF;
  NEW.company_id := OLD.company_id; NEW.run_month := OLD.run_month; NEW.data_through := OLD.data_through;
  NEW.batch_ids := OLD.batch_ids; NEW.model := OLD.model;
  NEW.created_by := OLD.created_by; NEW.created_at := OLD.created_at;
  IF NEW.status = 'preview' THEN
    NEW.locked_by := NULL; NEW.locked_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER forecast_runs_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.forecast_runs
  FOR EACH ROW EXECUTE FUNCTION public.forecast_runs_guard();

-- A locked run's lines, factors and back-test never change either.
CREATE OR REPLACE FUNCTION public.forecast_children_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  st text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO st FROM public.forecast_runs WHERE id = OLD.run_id;
    IF st = 'locked' THEN
      RAISE EXCEPTION 'A locked forecast run can never be changed or deleted.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status INTO st FROM public.forecast_runs WHERE id = NEW.run_id;
    IF st = 'locked' THEN
      RAISE EXCEPTION 'A locked forecast run can never be changed or deleted.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER forecast_lines_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.forecast_lines
  FOR EACH ROW EXECUTE FUNCTION public.forecast_children_guard();
CREATE TRIGGER forecast_month_factors_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.forecast_month_factors
  FOR EACH ROW EXECUTE FUNCTION public.forecast_children_guard();
CREATE TRIGGER forecast_backtest_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.forecast_backtest
  FOR EACH ROW EXECUTE FUNCTION public.forecast_children_guard();

-- Lock: admin / director / head, the run is a preview, and EVERY batch it used
-- is reconciled (Finance sign-off). SECURITY INVOKER: the caller's RLS applies.
CREATE OR REPLACE FUNCTION public.forecast_lock_run(p_run uuid)
RETURNS public.forecast_runs
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  r public.forecast_runs;
  not_ok int;
BEGIN
  SELECT * INTO r FROM public.forecast_runs WHERE id = p_run;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'Forecast run not found or not yours.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.forecast_can_write(r.company_id) THEN
    RAISE EXCEPTION 'Only an admin, director or head can lock a forecast.' USING ERRCODE = '42501';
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
    RAISE EXCEPTION 'Not reconciled: % of the batches this run used are not signed off by Finance. Lock is allowed only when every batch is reconciled.', not_ok
      USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('forecast.internal', 'on', true);
  UPDATE public.forecast_runs SET status = 'locked', locked_by = auth.uid(), locked_at = now()
   WHERE id = p_run RETURNING * INTO r;
  PERFORM set_config('forecast.internal', '', true);
  RETURN r;
END;
$$;
GRANT EXECUTE ON FUNCTION public.forecast_lock_run(uuid) TO authenticated;

-- RLS ------------------------------------------------------------------------------
ALTER TABLE public.price_list             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forecast_runs          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forecast_lines         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forecast_month_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forecast_backtest      ENABLE ROW LEVEL SECURITY;

CREATE POLICY price_list_read ON public.price_list
  FOR SELECT TO authenticated USING (public.erp_can_access(company_id));
CREATE POLICY price_list_write ON public.price_list
  FOR ALL TO authenticated USING (public.forecast_can_write(company_id)) WITH CHECK (public.forecast_can_write(company_id));

CREATE POLICY forecast_runs_read ON public.forecast_runs
  FOR SELECT TO authenticated USING (public.erp_can_access(company_id));
CREATE POLICY forecast_runs_write ON public.forecast_runs
  FOR ALL TO authenticated USING (public.forecast_can_write(company_id)) WITH CHECK (public.forecast_can_write(company_id));

-- The children follow their run's company.
CREATE OR REPLACE FUNCTION public.forecast_run_company(p_run uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT company_id FROM public.forecast_runs WHERE id = p_run $$;
REVOKE ALL ON FUNCTION public.forecast_run_company(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_run_company(uuid) TO authenticated;

CREATE POLICY forecast_lines_read ON public.forecast_lines
  FOR SELECT TO authenticated USING (public.erp_can_access(public.forecast_run_company(run_id)));
CREATE POLICY forecast_lines_write ON public.forecast_lines
  FOR ALL TO authenticated USING (public.forecast_can_write(public.forecast_run_company(run_id)))
  WITH CHECK (public.forecast_can_write(public.forecast_run_company(run_id)));
CREATE POLICY forecast_month_factors_read ON public.forecast_month_factors
  FOR SELECT TO authenticated USING (public.erp_can_access(public.forecast_run_company(run_id)));
CREATE POLICY forecast_month_factors_write ON public.forecast_month_factors
  FOR ALL TO authenticated USING (public.forecast_can_write(public.forecast_run_company(run_id)))
  WITH CHECK (public.forecast_can_write(public.forecast_run_company(run_id)));
CREATE POLICY forecast_backtest_read ON public.forecast_backtest
  FOR SELECT TO authenticated USING (public.erp_can_access(public.forecast_run_company(run_id)));
CREATE POLICY forecast_backtest_write ON public.forecast_backtest
  FOR ALL TO authenticated USING (public.forecast_can_write(public.forecast_run_company(run_id)))
  WITH CHECK (public.forecast_can_write(public.forecast_run_company(run_id)));

REVOKE ALL ON public.price_list, public.forecast_runs, public.forecast_lines,
              public.forecast_month_factors, public.forecast_backtest FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.price_list, public.forecast_runs, public.forecast_lines,
      public.forecast_month_factors, public.forecast_backtest TO authenticated;

-- (6) what the model reads ---------------------------------------------------------
-- Monthly quantity and net amount per customer code × product group × material ×
-- unit: internal sales excluded, credit notes netted in their own month, from
-- every batch that is NOT rejected (a preview may use pending batches).
-- SECURITY DEFINER with ONE erp_can_access(p_company) check per call: the
-- per-row RLS check on erp_invoice_lines made these take 5+ s on production
-- (31k lines) and hit the 8 s API timeout; with one check they take < 0.3 s.
-- Same visibility: a caller who cannot read the company gets no rows.
CREATE OR REPLACE FUNCTION public.forecast_source_months(p_company uuid)
RETURNS TABLE (month date, customer_code text, customer_name text, customer_group_code text,
               contact_id uuid, ignored boolean, product_group text, material_code text, unit text,
               quantity numeric, net_amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT date_trunc('month', l.invoice_date)::date,
         l.customer_code, max(l.customer_name), max(l.customer_group_code),
         a.contact_id, COALESCE(a.ignored, false),
         COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit,
         sum(l.quantity), sum(l.net_amount)
    FROM public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
    LEFT JOIN public.erp_customer_aliases a ON a.company_id = l.company_id AND a.erp_code = l.customer_code
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company AND NOT l.is_internal
   GROUP BY 1, l.customer_code, a.contact_id, a.ignored,
            COALESCE(NULLIF(btrim(l.product_group), ''), '(none)'), l.material_code, l.unit
   ORDER BY 1, 2, 7, 8, 9
$$;
REVOKE ALL ON FUNCTION public.forecast_source_months(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_source_months(uuid) TO authenticated;

-- Order days per customer code (invoices only), for the ordering gap.
CREATE OR REPLACE FUNCTION public.forecast_source_orders(p_company uuid)
RETURNS TABLE (customer_code text, order_day date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT DISTINCT l.customer_code, l.invoice_date
    FROM public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.company_id = p_company AND b.status <> 'rejected'
   WHERE public.erp_can_access(p_company)
     AND l.company_id = p_company AND NOT l.is_internal AND l.doc_type = 'invoice' AND l.net_amount > 0
   ORDER BY 1, 2
$$;
REVOKE ALL ON FUNCTION public.forecast_source_orders(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_source_orders(uuid) TO authenticated;

-- The batches a run would use (not rejected) and whether each is reconciled.
CREATE OR REPLACE FUNCTION public.forecast_source_batches(p_company uuid)
RETURNS TABLE (id uuid, file_name text, status text, period_from date, period_to date, row_count integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT b.id, b.file_name, b.status, b.period_from, b.period_to, b.row_count
    FROM public.erp_import_batches b
   WHERE public.erp_can_access(p_company)
     AND b.company_id = p_company AND b.status <> 'rejected' AND b.row_count > 0
   ORDER BY b.period_from
$$;
REVOKE ALL ON FUNCTION public.forecast_source_batches(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_source_batches(uuid) TO authenticated;

-- Contacts RLS shows a manager his own customers only, so the names / owners /
-- divisions of the matched customers come from this SECURITY DEFINER helper —
-- and only for contacts that ARE matched to an ERP code of a company the caller
-- may read (erp_can_access), nothing else.
CREATE OR REPLACE FUNCTION public.forecast_contact_info(p_company uuid, p_contacts uuid[])
RETURNS TABLE (contact_id uuid, customer_name text, owner_id uuid, owner_name text, owner_active boolean,
               division_id uuid, lost_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT ct.id,
         COALESCE(NULLIF(btrim(ct.company_name), ''), btrim(concat_ws(' ', ct.first_name, ct.last_name))),
         ct.owner_id, u.full_name, COALESCE(u.is_active, false),
         public.customer_division_for(ct.id, p_company),
         ct.forecast_lost_at
    FROM public.contacts ct
    LEFT JOIN public.users u ON u.id = ct.owner_id
   WHERE public.erp_can_access(p_company)
     AND ct.id = ANY (p_contacts)
     AND EXISTS (SELECT 1 FROM public.erp_customer_aliases a
                  WHERE a.company_id = p_company AND a.contact_id = ct.id AND NOT a.ignored)
$$;
REVOKE ALL ON FUNCTION public.forecast_contact_info(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.forecast_contact_info(uuid, uuid[]) TO authenticated;
-- Every CRM customer an ERP code of this company is matched to: its name, its
-- CURRENT owner and whether that owner is active, its division by the session
-- 51a rule (customer_division_for: export → Export; else its own division), and
-- a lost confirmation. Only codes the caller can read (erp_customer_aliases RLS).
CREATE OR REPLACE FUNCTION public.forecast_customer_meta(p_company uuid)
RETURNS TABLE (contact_id uuid, customer_name text, owner_id uuid, owner_name text, owner_active boolean,
               division_id uuid, division_name text, lost_at timestamptz)
LANGUAGE sql STABLE SET search_path = public
AS $$
  WITH c AS (
    SELECT DISTINCT a.contact_id FROM public.erp_customer_aliases a
     WHERE a.company_id = p_company AND a.contact_id IS NOT NULL AND NOT a.ignored
  ), info AS (
    -- SECURITY DEFINER helper below: the names and owners of exactly these customers.
    SELECT * FROM public.forecast_contact_info(p_company, ARRAY(SELECT contact_id FROM c))
  )
  SELECT i.contact_id, i.customer_name, i.owner_id, i.owner_name, i.owner_active,
         i.division_id, d.name, i.lost_at
    FROM info i
    LEFT JOIN public.sales_divisions d ON d.id = i.division_id
$$;

GRANT EXECUTE ON FUNCTION public.forecast_customer_meta(uuid) TO authenticated;

-- (7) the app's switch --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.forecast_simple_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$ SELECT true $$;
GRANT EXECUTE ON FUNCTION public.forecast_simple_enabled() TO authenticated;
COMMENT ON FUNCTION public.forecast_simple_enabled() IS
  'Session 51 marker: price list, forecast runs and their read functions exist. The app shows the Forecast and Price list tabs only when this exists.';

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. The five tables exist.                                         → 5 names, none NULL
SELECT to_regclass('public.price_list')             AS price_list,
       to_regclass('public.forecast_runs')          AS runs,
       to_regclass('public.forecast_lines')         AS lines,
       to_regclass('public.forecast_month_factors') AS factors,
       to_regclass('public.forecast_backtest')      AS backtest;

-- V2. RLS is on for all five, two policies each.                     → 5 rows, t, 2
SELECT c.relname, c.relrowsecurity, count(p.policyname) AS policies
  FROM pg_class c LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
 WHERE c.oid IN ('public.price_list'::regclass, 'public.forecast_runs'::regclass, 'public.forecast_lines'::regclass,
                 'public.forecast_month_factors'::regclass, 'public.forecast_backtest'::regclass)
 GROUP BY c.relname, c.relrowsecurity ORDER BY c.relname;

-- V3. The lock triggers and the one-locked-run index.                → 6 rows, then 1 row
SELECT tgrelid::regclass AS on_table, tgname FROM pg_trigger
 WHERE tgname IN ('forecast_runs_guard', 'forecast_lines_guard', 'forecast_month_factors_guard',
                  'forecast_backtest_guard', 'price_list_stamp', 'guard_contacts_forecast_lost')
 ORDER BY 1, 2;
SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'forecast_runs_one_locked';

-- V4. The two new contacts columns are empty.                        → 0
SELECT count(*) FROM public.contacts WHERE forecast_lost_at IS NOT NULL OR forecast_lost_by IS NOT NULL;

-- V5. The source the first run will read, for JASCO PVC (read-only).  → months, customer codes, quantity, net
SELECT count(DISTINCT month) AS months, count(DISTINCT customer_code) AS customer_codes,
       round(sum(quantity)) AS quantity, round(sum(net_amount)) AS net
  FROM public.forecast_source_months((SELECT id FROM public.companies WHERE name = 'JASCO PVC'));

-- V6. The marker.                                                    → true
SELECT public.forecast_simple_enabled();


-- ============================================================================
-- ROLLBACK — only if needed. Removes everything above, including every run
-- (locked ones too — dropping the tables bypasses the row triggers) and every
-- price.
-- ============================================================================
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.forecast_simple_enabled();
-- DROP FUNCTION IF EXISTS public.forecast_customer_meta(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_contact_info(uuid, uuid[]);
-- DROP FUNCTION IF EXISTS public.forecast_source_batches(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_source_orders(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_source_months(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_lock_run(uuid);
-- DROP TABLE IF EXISTS public.forecast_backtest;
-- DROP TABLE IF EXISTS public.forecast_month_factors;
-- DROP TABLE IF EXISTS public.forecast_lines;
-- DROP TABLE IF EXISTS public.forecast_runs;
-- DROP FUNCTION IF EXISTS public.forecast_run_company(uuid);
-- DROP FUNCTION IF EXISTS public.forecast_children_guard();
-- DROP FUNCTION IF EXISTS public.forecast_runs_guard();
-- DROP TABLE IF EXISTS public.price_list;
-- DROP FUNCTION IF EXISTS public.price_list_stamp();
-- DROP TRIGGER IF EXISTS guard_contacts_forecast_lost ON public.contacts;
-- DROP FUNCTION IF EXISTS public.guard_contacts_forecast_lost();
-- ALTER TABLE public.contacts DROP COLUMN IF EXISTS forecast_lost_at, DROP COLUMN IF EXISTS forecast_lost_by;
-- DROP FUNCTION IF EXISTS public.forecast_can_write(uuid);
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
