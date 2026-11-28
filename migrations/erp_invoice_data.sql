-- ============================================================================
-- NOT APPLIED. Written 2026-11-27 (session 50 — Blind forecast, step 1).
-- Claude Code never runs SQL: a person runs this, block by block, in the
-- Supabase SQL editor.
--
-- ERP INVOICE DATA — invoice lines exported from the ERP (36 months, then one
-- file a month), reconciled against the trial balance before anything reads
-- them, plus the customer / salesman pairs that tie ERP codes to CRM records
-- and the months Operations flags as supply-constrained.
--
-- WHAT IT DOES (additive only, one transaction)
--   (1) erp_can_access(company) — the one access rule, SECURITY DEFINER:
--         admin                any company;
--         director             his own company and the companies he directs
--                              (director_companies);
--         head, manager        their own company (users.company_id);
--         anybody else         nothing (salesmen get aggregates in session 51).
--   (2) erp_import_batches — one row per uploaded file. Totals, period and
--       reconciliation fields are written ONLY by erp_finish_batch /
--       erp_reconcile_batch (a guard trigger keeps them; the app cannot set
--       "reconciled" by itself). A reconciled batch cannot be deleted.
--   (3) erp_invoice_lines — one row per invoice / credit-note line. Credit
--       notes are stored negative (amount and quantity). UNIQUE (company_id,
--       invoice_no, material_code, doc_type, line_hash): re-uploading the same
--       lines adds nothing (the app inserts with ON CONFLICT DO NOTHING).
--       Lines can be added or removed only while their batch is pending; the
--       matched customer / salesman (contact_id, owner_id) can be set at any
--       time. A new line takes its contact_id / owner_id from a confirmed pair.
--   (4) erp_customer_aliases (company, ERP code → CRM customer, or ignored) and
--       erp_salesman_aliases (company, ERP salesman → CRM user). Confirming or
--       changing a pair re-stamps every line of that code, past and future.
--   (5) forecast_supply_flags — company, month, product group (NULL = all),
--       reason, note.
--   (6) views erp_monthly_customer_group and erp_daily_totals
--       (security_invoker = true: the reader's own RLS applies) —
--       RECONCILED batches only, internal sales excluded, credit notes netted
--       in their own month.
--   (7) erp_invoice_data_enabled() — returns true. The app shows the ERP
--       screens ONLY when this exists. NOTIFY pgrst.
--
-- WHAT IT DOES NOT DO
--   public.sales_history (Planning → Historical import) is not touched. No
--   existing table, policy or trigger is changed. No row anywhere is changed.
--
-- A CUSTOMER'S COMPANY = COALESCE(contacts.company_id, owner's users.company_id)
--   (371 JASCO PVC customers have contacts.company_id NULL). A pair may only
--   point at a customer of the pair's own company, by that rule.
--
-- ORDER: either order is safe.
--   * Merge first: the deployed app finds no erp_invoice_data_enabled() and
--     shows no ERP screen (identical to today). Applying this file turns the
--     "ERP data" tab on at the next page load.
--   * This file first: nothing reads the new objects until the app that asks
--     for them is deployed.
--
-- RUN ORDER: PREVIEW (read-only) → APPLY on its own → VERIFY. ROLLBACK only if
-- needed. Tested on PostgreSQL 16 (PGlite) in the session-50 harness;
-- production is 17.
-- ============================================================================


-- ============================================================================
-- PREVIEW — read-only. Run each query and keep the output.
-- ============================================================================

-- P1. The helpers this file relies on exist (expect 2 rows, both not NULL).
SELECT to_regprocedure('public.current_user_role()') AS current_user_role_fn,
       to_regclass('public.director_companies')      AS director_companies_table;

-- P2. Nothing of this file exists yet (expect 6 NULLs, then 0 rows).
SELECT to_regclass('public.erp_import_batches')         AS batches,
       to_regclass('public.erp_invoice_lines')          AS lines,
       to_regclass('public.erp_customer_aliases')       AS customer_aliases,
       to_regclass('public.erp_salesman_aliases')       AS salesman_aliases,
       to_regclass('public.forecast_supply_flags')      AS supply_flags,
       to_regclass('public.erp_monthly_customer_group') AS monthly_view;
SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND proname IN ('erp_invoice_data_enabled', 'erp_can_access', 'erp_finish_batch', 'erp_reconcile_batch');

-- P3. The companies that will load history (expect JASCO PVC, IMDADAT, JASCO Steels).
SELECT id, name FROM public.companies ORDER BY name;

-- P4. Who will reach the ERP screens, by company (admin: every company).
SELECT u.role, u.full_name, co.name AS own_company,
       array_agg(DISTINCT dco.name) FILTER (WHERE dco.name IS NOT NULL) AS directs
  FROM public.users u
  LEFT JOIN public.companies co ON co.id = u.company_id
  LEFT JOIN public.director_companies dc ON dc.user_id = u.id
  LEFT JOIN public.companies dco ON dco.id = dc.company_id
 WHERE u.role IN ('admin', 'director', 'head', 'manager') AND u.is_active
 GROUP BY u.role, u.full_name, co.name
 ORDER BY u.role, u.full_name;

-- P5. Customers whose company comes from their owner (contacts.company_id NULL).
--     Expected: JASCO PVC 371.
SELECT COALESCE(co.name, '(owner has no company)') AS owner_company, count(*) AS customers_with_null_company_id
  FROM public.contacts c
  LEFT JOIN public.users u ON u.id = c.owner_id
  LEFT JOIN public.companies co ON co.id = u.company_id
 WHERE c.company_id IS NULL
 GROUP BY 1 ORDER BY 2 DESC;


-- ============================================================================
-- APPLY — run this block ON ITS OWN, from BEGIN to COMMIT.
-- ============================================================================
BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.current_user_role()') IS NULL THEN
    RAISE EXCEPTION 'current_user_role() was not found in schema public — stop.';
  END IF;
  IF to_regclass('public.director_companies') IS NULL THEN
    RAISE EXCEPTION 'director_companies was not found in schema public — stop.';
  END IF;
END $$;

-- (1) the access rule ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_can_access(p_company uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE public.current_user_role()
    WHEN 'admin' THEN p_company IS NOT NULL
    WHEN 'director' THEN p_company IN (
      SELECT u.company_id FROM public.users u WHERE u.id = auth.uid()
      UNION
      SELECT dc.company_id FROM public.director_companies dc WHERE dc.user_id = auth.uid())
    WHEN 'head' THEN p_company = (SELECT u.company_id FROM public.users u WHERE u.id = auth.uid())
    WHEN 'manager' THEN p_company = (SELECT u.company_id FROM public.users u WHERE u.id = auth.uid())
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION public.erp_can_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.erp_can_access(uuid) TO authenticated;

-- A customer's company: its own, else its owner's.
CREATE OR REPLACE FUNCTION public.erp_contact_company(p_contact uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(c.company_id, u.company_id)
    FROM public.contacts c LEFT JOIN public.users u ON u.id = c.owner_id
   WHERE c.id = p_contact
$$;
REVOKE ALL ON FUNCTION public.erp_contact_company(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.erp_contact_company(uuid) TO authenticated;

-- (2) batches -----------------------------------------------------------------
CREATE TABLE public.erp_import_batches (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  file_name          text NOT NULL,
  period_from        date,
  period_to          date,
  row_count          integer NOT NULL DEFAULT 0,
  total_net          numeric(18,2) NOT NULL DEFAULT 0,   -- invoices − credit notes, internal excluded
  total_internal     numeric(18,2) NOT NULL DEFAULT 0,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reconciled', 'rejected')),
  tb_total           numeric(18,2),                      -- trial-balance revenue entered by Finance
  difference         numeric(18,2),                      -- total_net − tb_total
  reconciliation     jsonb,                              -- per month: export, trial balance, difference, %, note
  reconciled_by      text,                               -- the signer's name, as typed
  reconciled_by_user uuid REFERENCES public.users(id) ON DELETE SET NULL,
  reconciled_at      timestamptz,
  notes              text,
  header_map         jsonb,                              -- the column mapping used; the next upload starts from it
  uploaded_by       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  uploaded_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX erp_import_batches_company_idx ON public.erp_import_batches (company_id, uploaded_at DESC);
COMMENT ON TABLE public.erp_import_batches IS
  'Session 50: one uploaded ERP file. Totals and reconciliation are written only by erp_finish_batch / erp_reconcile_batch.';

CREATE OR REPLACE FUNCTION public.erp_batches_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- The SQL editor / service role (auth.uid() NULL) and the two functions below pass.
  IF auth.uid() IS NULL OR COALESCE(current_setting('erp.internal', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.row_count := 0; NEW.total_net := 0; NEW.total_internal := 0;
    NEW.period_from := NULL; NEW.period_to := NULL;
    NEW.tb_total := NULL; NEW.difference := NULL; NEW.reconciliation := NULL;
    NEW.reconciled_by := NULL; NEW.reconciled_by_user := NULL; NEW.reconciled_at := NULL;
    NEW.uploaded_by := auth.uid(); NEW.uploaded_at := now();
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'reconciled' THEN
      RAISE EXCEPTION 'A reconciled batch cannot be deleted.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  -- UPDATE: computed and reconciliation fields keep their values.
  NEW.company_id := OLD.company_id;
  NEW.row_count := OLD.row_count; NEW.total_net := OLD.total_net; NEW.total_internal := OLD.total_internal;
  NEW.period_from := OLD.period_from; NEW.period_to := OLD.period_to;
  NEW.tb_total := OLD.tb_total; NEW.difference := OLD.difference; NEW.reconciliation := OLD.reconciliation;
  NEW.reconciled_by := OLD.reconciled_by; NEW.reconciled_by_user := OLD.reconciled_by_user;
  NEW.reconciled_at := OLD.reconciled_at;
  NEW.uploaded_by := OLD.uploaded_by; NEW.uploaded_at := OLD.uploaded_at;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'pending' AND NEW.status = 'rejected')
     AND NOT (OLD.status = 'rejected' AND NEW.status = 'pending') THEN
    RAISE EXCEPTION 'A batch becomes Reconciled only through the reconciliation form.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER erp_import_batches_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.erp_import_batches
  FOR EACH ROW EXECUTE FUNCTION public.erp_batches_guard();

-- (3) lines -------------------------------------------------------------------
CREATE TABLE public.erp_invoice_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  batch_id            uuid NOT NULL REFERENCES public.erp_import_batches(id) ON DELETE CASCADE,
  invoice_no          text NOT NULL,
  invoice_date        date NOT NULL,
  order_date          date,
  customer_code       text NOT NULL,
  customer_name       text,
  customer_group_code text,
  contact_id          uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  material_code       text NOT NULL,
  product_group       text,
  quantity            numeric(18,3) NOT NULL DEFAULT 0,   -- negative for credit notes
  unit                text,
  net_amount          numeric(18,2) NOT NULL,             -- SAR without VAT; negative for credit notes
  doc_type            text NOT NULL CHECK (doc_type IN ('invoice', 'credit_note')),
  is_internal         boolean NOT NULL DEFAULT false,
  salesman_raw        text,
  owner_id            uuid REFERENCES public.users(id) ON DELETE SET NULL,
  region              text,
  line_hash           text NOT NULL,
  raw                 jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erp_invoice_lines_sign CHECK (
    (doc_type = 'invoice' AND net_amount >= 0) OR (doc_type = 'credit_note' AND net_amount <= 0)),
  CONSTRAINT erp_invoice_lines_once UNIQUE (company_id, invoice_no, material_code, doc_type, line_hash)
);
CREATE INDEX erp_invoice_lines_company_date_idx    ON public.erp_invoice_lines (company_id, invoice_date);
CREATE INDEX erp_invoice_lines_company_contact_idx ON public.erp_invoice_lines (company_id, contact_id);
CREATE INDEX erp_invoice_lines_company_group_idx   ON public.erp_invoice_lines (company_id, product_group);
CREATE INDEX erp_invoice_lines_company_code_idx    ON public.erp_invoice_lines (company_id, customer_code);
CREATE INDEX erp_invoice_lines_batch_idx           ON public.erp_invoice_lines (batch_id);
COMMENT ON TABLE public.erp_invoice_lines IS
  'Session 50: ERP invoice / credit-note lines. Read through erp_monthly_customer_group / erp_daily_totals (reconciled batches only).';

-- (4) the pairs ---------------------------------------------------------------
CREATE TABLE public.erp_customer_aliases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  erp_code     text NOT NULL,
  erp_name     text,
  contact_id   uuid REFERENCES public.contacts(id) ON DELETE CASCADE,
  ignored      boolean NOT NULL DEFAULT false,
  confirmed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erp_customer_aliases_once UNIQUE (company_id, erp_code),
  CONSTRAINT erp_customer_aliases_target CHECK ((contact_id IS NOT NULL) <> ignored)
);
CREATE TABLE public.erp_salesman_aliases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  erp_salesman text NOT NULL,
  user_id      uuid REFERENCES public.users(id) ON DELETE CASCADE,
  ignored      boolean NOT NULL DEFAULT false,
  confirmed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erp_salesman_aliases_once UNIQUE (company_id, erp_salesman),
  CONSTRAINT erp_salesman_aliases_target CHECK ((user_id IS NOT NULL) <> ignored)
);

-- (5) supply flags ------------------------------------------------------------
CREATE TABLE public.forecast_supply_flags (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  month         date NOT NULL CHECK (month = date_trunc('month', month)::date),
  product_group text,                                   -- NULL = every product group
  reason        text NOT NULL CHECK (reason IN ('stock_shortage', 'plant_stoppage', 'credit_block', 'other')),
  note          text,
  flagged_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  flagged_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT forecast_supply_flags_other_note CHECK (reason <> 'other' OR length(btrim(COALESCE(note, ''))) > 0)
);
CREATE INDEX forecast_supply_flags_company_idx ON public.forecast_supply_flags (company_id, month);

-- line, pair and flag guards --------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_lines_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  b record;
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'contact_id' - 'owner_id') = (to_jsonb(OLD) - 'contact_id' - 'owner_id') THEN
    RETURN NEW;                                  -- re-matching only: allowed in any batch
  END IF;
  SELECT status, company_id INTO b FROM public.erp_import_batches
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.batch_id ELSE NEW.batch_id END;
  IF TG_OP = 'DELETE' THEN
    IF b.status = 'reconciled' AND auth.uid() IS NOT NULL THEN
      RAISE EXCEPTION 'Lines of a reconciled batch cannot be removed.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF b.company_id IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'A line must belong to its batch''s company.' USING ERRCODE = '23514';
  END IF;
  IF b.status <> 'pending' AND auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Lines can be added or changed only while their batch is pending.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- A confirmed pair applies to every new month without anyone matching again.
    IF NEW.contact_id IS NULL THEN
      SELECT a.contact_id INTO NEW.contact_id FROM public.erp_customer_aliases a
       WHERE a.company_id = NEW.company_id AND a.erp_code = NEW.customer_code AND NOT a.ignored;
    END IF;
    IF NEW.owner_id IS NULL AND NEW.salesman_raw IS NOT NULL THEN
      SELECT s.user_id INTO NEW.owner_id FROM public.erp_salesman_aliases s
       WHERE s.company_id = NEW.company_id AND s.erp_salesman = NEW.salesman_raw AND NOT s.ignored;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER erp_invoice_lines_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.erp_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION public.erp_lines_guard();

CREATE OR REPLACE FUNCTION public.erp_customer_aliases_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL
     AND public.erp_contact_company(NEW.contact_id) IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'That customer belongs to another company.' USING ERRCODE = '23514';
  END IF;
  IF auth.uid() IS NOT NULL THEN
    NEW.confirmed_by := auth.uid();
    NEW.confirmed_at := now();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER erp_customer_aliases_guard
  BEFORE INSERT OR UPDATE ON public.erp_customer_aliases
  FOR EACH ROW EXECUTE FUNCTION public.erp_customer_aliases_guard();

CREATE OR REPLACE FUNCTION public.erp_salesman_aliases_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.user_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.users u WHERE u.id = NEW.user_id AND u.company_id = NEW.company_id
       UNION ALL
       SELECT 1 FROM public.director_companies dc WHERE dc.user_id = NEW.user_id AND dc.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'That user does not belong to this company.' USING ERRCODE = '23514';
  END IF;
  IF auth.uid() IS NOT NULL THEN
    NEW.confirmed_by := auth.uid();
    NEW.confirmed_at := now();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER erp_salesman_aliases_guard
  BEFORE INSERT OR UPDATE ON public.erp_salesman_aliases
  FOR EACH ROW EXECUTE FUNCTION public.erp_salesman_aliases_guard();

-- A pair confirmed, changed or removed re-stamps the lines of that code (any batch).
CREATE OR REPLACE FUNCTION public.erp_customer_aliases_apply()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND (TG_OP = 'DELETE' OR OLD.erp_code <> NEW.erp_code) THEN
    UPDATE public.erp_invoice_lines SET contact_id = NULL
     WHERE company_id = OLD.company_id AND customer_code = OLD.erp_code AND contact_id IS NOT NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE public.erp_invoice_lines
       SET contact_id = CASE WHEN NEW.ignored THEN NULL ELSE NEW.contact_id END
     WHERE company_id = NEW.company_id AND customer_code = NEW.erp_code
       AND contact_id IS DISTINCT FROM (CASE WHEN NEW.ignored THEN NULL ELSE NEW.contact_id END);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER erp_customer_aliases_apply
  AFTER INSERT OR UPDATE OR DELETE ON public.erp_customer_aliases
  FOR EACH ROW EXECUTE FUNCTION public.erp_customer_aliases_apply();

CREATE OR REPLACE FUNCTION public.erp_salesman_aliases_apply()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND (TG_OP = 'DELETE' OR OLD.erp_salesman <> NEW.erp_salesman) THEN
    UPDATE public.erp_invoice_lines SET owner_id = NULL
     WHERE company_id = OLD.company_id AND salesman_raw = OLD.erp_salesman AND owner_id IS NOT NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE public.erp_invoice_lines
       SET owner_id = CASE WHEN NEW.ignored THEN NULL ELSE NEW.user_id END
     WHERE company_id = NEW.company_id AND salesman_raw = NEW.erp_salesman
       AND owner_id IS DISTINCT FROM (CASE WHEN NEW.ignored THEN NULL ELSE NEW.user_id END);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER erp_salesman_aliases_apply
  AFTER INSERT OR UPDATE OR DELETE ON public.erp_salesman_aliases
  FOR EACH ROW EXECUTE FUNCTION public.erp_salesman_aliases_apply();

CREATE OR REPLACE FUNCTION public.erp_supply_flags_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.flagged_by := auth.uid();
    NEW.flagged_at := now();
  END IF;
  NEW.product_group := NULLIF(btrim(NEW.product_group), '');
  RETURN NEW;
END;
$$;
CREATE TRIGGER forecast_supply_flags_stamp
  BEFORE INSERT OR UPDATE ON public.forecast_supply_flags
  FOR EACH ROW EXECUTE FUNCTION public.erp_supply_flags_stamp();

-- (2b) the two functions that write a batch's totals and its reconciliation ---
-- SECURITY INVOKER: they read and write through the caller's own RLS.
CREATE OR REPLACE FUNCTION public.erp_finish_batch(p_batch uuid)
RETURNS public.erp_import_batches
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  r public.erp_import_batches;
BEGIN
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
$$;
GRANT EXECUTE ON FUNCTION public.erp_finish_batch(uuid) TO authenticated;

-- p_months: [{"month": "2026-10-01", "tb": 1234567.89, "note": "..."}] — one per
-- month of the batch. A month passes when |export − trial balance| ≤ 0.5% of
-- the trial balance, or it carries a note. The batch is Reconciled only when
-- every month passes and a signer is named; otherwise nothing changes and the
-- result says which months fail.
CREATE OR REPLACE FUNCTION public.erp_reconcile_batch(p_batch uuid, p_months jsonb, p_signer text, p_notes text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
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
  IF b.id IS NULL THEN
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
GRANT EXECUTE ON FUNCTION public.erp_reconcile_batch(uuid, jsonb, text, text) TO authenticated;

-- Read helpers for the screens (SECURITY INVOKER: the caller's RLS decides
-- which lines they see). They aggregate in the database so a 200,000-line
-- history is never downloaded to the browser.
-- A batch's months: export net (internal excluded), internal, lines.
CREATE OR REPLACE FUNCTION public.erp_batch_months(p_batch uuid)
RETURNS TABLE (month date, export_net numeric, internal_net numeric, lines bigint)
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT date_trunc('month', invoice_date)::date,
         COALESCE(sum(net_amount) FILTER (WHERE NOT is_internal), 0),
         COALESCE(sum(net_amount) FILTER (WHERE is_internal), 0),
         count(*)
    FROM public.erp_invoice_lines WHERE batch_id = p_batch
   GROUP BY 1 ORDER BY 1
$$;
GRANT EXECUTE ON FUNCTION public.erp_batch_months(uuid) TO authenticated;

-- Every ERP customer code of a company with its group, paired or not (for the
-- match rate and for matching a whole customer group at once).
CREATE OR REPLACE FUNCTION public.erp_customer_codes(p_company uuid)
RETURNS TABLE (customer_code text, customer_name text, customer_group_code text, lines bigint,
               net_amount numeric, contact_id uuid, ignored boolean)
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT l.customer_code, max(l.customer_name), max(l.customer_group_code), count(*),
         sum(l.net_amount) FILTER (WHERE NOT l.is_internal), a.contact_id, COALESCE(a.ignored, false)
    FROM public.erp_invoice_lines l
    LEFT JOIN public.erp_customer_aliases a ON a.company_id = l.company_id AND a.erp_code = l.customer_code
   WHERE l.company_id = p_company
   GROUP BY l.customer_code, a.contact_id, a.ignored
   ORDER BY 1
$$;
GRANT EXECUTE ON FUNCTION public.erp_customer_codes(uuid) TO authenticated;

-- ERP salesmen of a company, paired or not.
CREATE OR REPLACE FUNCTION public.erp_salesmen(p_company uuid)
RETURNS TABLE (erp_salesman text, lines bigint, net_amount numeric, user_id uuid, ignored boolean)
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT l.salesman_raw, count(*), sum(l.net_amount) FILTER (WHERE NOT l.is_internal),
         s.user_id, COALESCE(s.ignored, false)
    FROM public.erp_invoice_lines l
    LEFT JOIN public.erp_salesman_aliases s ON s.company_id = l.company_id AND s.erp_salesman = l.salesman_raw
   WHERE l.company_id = p_company AND l.salesman_raw IS NOT NULL
   GROUP BY l.salesman_raw, s.user_id, s.ignored
   ORDER BY 3 DESC NULLS LAST, 1
$$;
GRANT EXECUTE ON FUNCTION public.erp_salesmen(uuid) TO authenticated;

-- Last purchase per CRM customer, from reconciled, non-internal invoices.
CREATE OR REPLACE FUNCTION public.erp_customer_last_purchase(p_company uuid)
RETURNS TABLE (contact_id uuid, last_purchase date, invoices bigint)
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT l.contact_id, max(l.invoice_date), count(DISTINCT l.invoice_no)
    FROM public.erp_invoice_lines l
    JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status = 'reconciled'
   WHERE l.company_id = p_company AND l.contact_id IS NOT NULL
     AND NOT l.is_internal AND l.doc_type = 'invoice' AND l.net_amount > 0
   GROUP BY l.contact_id
$$;
GRANT EXECUTE ON FUNCTION public.erp_customer_last_purchase(uuid) TO authenticated;

-- The product groups seen in the company's lines (any batch), for the supply-flag picker.
CREATE OR REPLACE FUNCTION public.erp_product_groups(p_company uuid)
RETURNS TABLE (product_group text, lines bigint)
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT product_group, count(*) FROM public.erp_invoice_lines
   WHERE company_id = p_company AND product_group IS NOT NULL
   GROUP BY 1 ORDER BY 1
$$;
GRANT EXECUTE ON FUNCTION public.erp_product_groups(uuid) TO authenticated;

-- RLS -------------------------------------------------------------------------
ALTER TABLE public.erp_import_batches    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erp_invoice_lines     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erp_customer_aliases  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erp_salesman_aliases  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forecast_supply_flags ENABLE ROW LEVEL SECURITY;

CREATE POLICY erp_import_batches_access ON public.erp_import_batches
  FOR ALL TO authenticated USING (public.erp_can_access(company_id)) WITH CHECK (public.erp_can_access(company_id));
CREATE POLICY erp_invoice_lines_access ON public.erp_invoice_lines
  FOR ALL TO authenticated USING (public.erp_can_access(company_id)) WITH CHECK (public.erp_can_access(company_id));
CREATE POLICY erp_customer_aliases_access ON public.erp_customer_aliases
  FOR ALL TO authenticated USING (public.erp_can_access(company_id)) WITH CHECK (public.erp_can_access(company_id));
CREATE POLICY erp_salesman_aliases_access ON public.erp_salesman_aliases
  FOR ALL TO authenticated USING (public.erp_can_access(company_id)) WITH CHECK (public.erp_can_access(company_id));
CREATE POLICY forecast_supply_flags_access ON public.forecast_supply_flags
  FOR ALL TO authenticated USING (public.erp_can_access(company_id)) WITH CHECK (public.erp_can_access(company_id));

REVOKE ALL ON public.erp_import_batches, public.erp_invoice_lines, public.erp_customer_aliases,
              public.erp_salesman_aliases, public.forecast_supply_flags FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.erp_import_batches, public.erp_invoice_lines,
      public.erp_customer_aliases, public.erp_salesman_aliases, public.forecast_supply_flags TO authenticated;

-- (6) the views ---------------------------------------------------------------
CREATE VIEW public.erp_monthly_customer_group WITH (security_invoker = true) AS
SELECT l.company_id,
       l.contact_id,
       l.customer_code,
       l.customer_group_code,
       l.product_group,
       date_trunc('month', l.invoice_date)::date AS month,
       sum(l.quantity)   AS quantity,
       sum(l.net_amount) AS net_amount,
       count(DISTINCT l.invoice_no) FILTER (WHERE l.doc_type = 'invoice') AS orders
  FROM public.erp_invoice_lines l
  JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status = 'reconciled'
 WHERE NOT l.is_internal
 GROUP BY l.company_id, l.contact_id, l.customer_code, l.customer_group_code, l.product_group,
          date_trunc('month', l.invoice_date);

CREATE VIEW public.erp_daily_totals WITH (security_invoker = true) AS
SELECT l.company_id,
       l.product_group,
       l.invoice_date AS day,
       sum(l.net_amount) AS net_amount,
       sum(l.quantity)   AS quantity
  FROM public.erp_invoice_lines l
  JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status = 'reconciled'
 WHERE NOT l.is_internal
 GROUP BY l.company_id, l.product_group, l.invoice_date;

REVOKE ALL ON public.erp_monthly_customer_group, public.erp_daily_totals FROM anon;
GRANT SELECT ON public.erp_monthly_customer_group, public.erp_daily_totals TO authenticated;

-- (7) the app's switch --------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_invoice_data_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$ SELECT true $$;
GRANT EXECUTE ON FUNCTION public.erp_invoice_data_enabled() TO authenticated;
COMMENT ON FUNCTION public.erp_invoice_data_enabled() IS
  'Session 50 marker: the ERP invoice tables, views and functions exist. The app shows the ERP data screens only when this exists.';

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only.
-- ============================================================================

-- V1. The five tables and two views exist.                           → 7 names, none NULL
SELECT to_regclass('public.erp_import_batches')         AS batches,
       to_regclass('public.erp_invoice_lines')          AS lines,
       to_regclass('public.erp_customer_aliases')       AS customer_aliases,
       to_regclass('public.erp_salesman_aliases')       AS salesman_aliases,
       to_regclass('public.forecast_supply_flags')      AS supply_flags,
       to_regclass('public.erp_monthly_customer_group') AS monthly_view,
       to_regclass('public.erp_daily_totals')           AS daily_view;

-- V2. RLS is on for all five tables, one policy each.                → 5 rows, t, 1
SELECT c.relname, c.relrowsecurity, count(p.policyname) AS policies
  FROM pg_class c LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
 WHERE c.oid IN ('public.erp_import_batches'::regclass, 'public.erp_invoice_lines'::regclass,
                 'public.erp_customer_aliases'::regclass, 'public.erp_salesman_aliases'::regclass,
                 'public.forecast_supply_flags'::regclass)
 GROUP BY c.relname, c.relrowsecurity ORDER BY c.relname;

-- V3. Both views run as the reader (security_invoker).               → 2 rows, {security_invoker=true}
SELECT relname, reloptions FROM pg_class
 WHERE oid IN ('public.erp_monthly_customer_group'::regclass, 'public.erp_daily_totals'::regclass) ORDER BY relname;

-- V4. The unique key that makes a re-upload add nothing.             → 1 row
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
 WHERE conrelid = 'public.erp_invoice_lines'::regclass AND conname = 'erp_invoice_lines_once';

-- V5. The triggers.                                                  → 7 rows
SELECT tgrelid::regclass AS on_table, tgname FROM pg_trigger
 WHERE tgname IN ('erp_import_batches_guard', 'erp_invoice_lines_guard', 'erp_customer_aliases_guard',
                  'erp_salesman_aliases_guard', 'erp_customer_aliases_apply', 'erp_salesman_aliases_apply',
                  'forecast_supply_flags_stamp')
 ORDER BY 1, 2;

-- V6. Nothing is loaded yet; the views are empty.                    → 0, 0, 0, 0
SELECT (SELECT count(*) FROM public.erp_import_batches) AS batches,
       (SELECT count(*) FROM public.erp_invoice_lines) AS lines,
       (SELECT count(*) FROM public.erp_monthly_customer_group) AS monthly_rows,
       (SELECT count(*) FROM public.erp_daily_totals) AS daily_rows;

-- V7. The marker.                                                    → true
SELECT public.erp_invoice_data_enabled();

-- V8. Optional, AS A SALESMAN, rolled back: he reads no line and no batch
--     (pick any active salesman's id).                               → 0, 0
-- BEGIN;
--   SELECT set_config('request.jwt.claims', json_build_object('sub', '<salesman uuid>', 'role', 'authenticated')::text, true);
--   SET LOCAL ROLE authenticated;
--   SELECT (SELECT count(*) FROM public.erp_import_batches) AS batches, (SELECT count(*) FROM public.erp_invoice_lines) AS lines;
-- ROLLBACK;


-- ============================================================================
-- ROLLBACK — only if needed. Removes everything above, including every
-- uploaded batch, line, pair and supply flag.
-- ============================================================================
-- BEGIN;
-- DROP VIEW IF EXISTS public.erp_daily_totals;
-- DROP VIEW IF EXISTS public.erp_monthly_customer_group;
-- DROP FUNCTION IF EXISTS public.erp_finish_batch(uuid);   -- returns a batch row, so before the table
-- DROP TABLE IF EXISTS public.forecast_supply_flags;
-- DROP TABLE IF EXISTS public.erp_invoice_lines;
-- DROP TABLE IF EXISTS public.erp_customer_aliases;
-- DROP TABLE IF EXISTS public.erp_salesman_aliases;
-- DROP TABLE IF EXISTS public.erp_import_batches;
-- DROP FUNCTION IF EXISTS public.erp_product_groups(uuid);
-- DROP FUNCTION IF EXISTS public.erp_customer_last_purchase(uuid);
-- DROP FUNCTION IF EXISTS public.erp_salesmen(uuid);
-- DROP FUNCTION IF EXISTS public.erp_customer_codes(uuid);
-- DROP FUNCTION IF EXISTS public.erp_batch_months(uuid);
-- DROP FUNCTION IF EXISTS public.erp_reconcile_batch(uuid, jsonb, text, text);
-- DROP FUNCTION IF EXISTS public.erp_supply_flags_stamp();
-- DROP FUNCTION IF EXISTS public.erp_salesman_aliases_apply();
-- DROP FUNCTION IF EXISTS public.erp_customer_aliases_apply();
-- DROP FUNCTION IF EXISTS public.erp_salesman_aliases_guard();
-- DROP FUNCTION IF EXISTS public.erp_customer_aliases_guard();
-- DROP FUNCTION IF EXISTS public.erp_lines_guard();
-- DROP FUNCTION IF EXISTS public.erp_batches_guard();
-- DROP FUNCTION IF EXISTS public.erp_contact_company(uuid);
-- DROP FUNCTION IF EXISTS public.erp_can_access(uuid);
-- DROP FUNCTION IF EXISTS public.erp_invoice_data_enabled();
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
