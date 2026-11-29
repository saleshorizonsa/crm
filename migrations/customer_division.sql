-- ============================================================================
-- NOT APPLIED. Written 2026-11-29 (session 51a). Claude Code never runs SQL: a
-- person runs this, block by block, in the Supabase SQL editor.
--
-- A CUSTOMER CAN BELONG TO A DIVISION; ITS RECORDS FOLLOW IT.
--
-- WHY. Al Saggaf Co (owner Mohamed Kamal; Kamal = PVC Compound primary +
-- Export) is a Pipes & Fittings customer. Kamal's December plan item for it
-- (7,230,000) landed in PVC Compound, because plan items, deals and targets
-- take their division from the salesman, and Kamal cannot even pick Pipes &
-- Fittings. Export customers were already solved this way (session 22:
-- contacts.is_export → export_division_for in the division triggers). This
-- generalises it.
--
-- THE RULE, in this order, for deals, plan items (opportunities) and future
-- orders (by-customer targets: the app locks them; (5) below moves existing
-- ones):
--   1. export customer (contacts.is_export)   → the company's Export division
--   2. the customer has a division (NEW)      → that division, whatever the
--                                               form sent and whoever the owner is
--   3. otherwise                              → today's rule (picked on the
--                                               form, else the owner's primary)
--
-- WHAT IT DOES (additive; one transaction)
--   (1) contacts.division_id uuid NULL REFERENCES sales_divisions(id)
--       ON DELETE SET NULL, division_set_by uuid, division_set_at timestamptz.
--   (2) customer_division_for(contact, company): Export's id if the customer is
--       export, else contacts.division_id when that division belongs to
--       `company`, else NULL. export_division_for() is KEPT (not dropped) —
--       nothing calls it after this file, but removing it buys nothing.
--   (3) the INSERT and UPDATE division triggers on deals, opportunities and
--       future_orders call customer_division_for instead of
--       export_division_for. The bodies below are the LIVE ones as written by
--       migrations/export_customers.sql with exactly that one change —
--       compare them with PREVIEW P1 first.
--   (4) contacts_division_guard — BEFORE INSERT OR UPDATE on contacts: setting,
--       changing or clearing division_id needs manager, supervisor, director,
--       head or admin ("Only a manager can change a customer's division.");
--       the division must belong to the customer's company —
--       COALESCE(contacts.company_id, the owner's users.company_id), because
--       371 JASCO PVC customers have company_id NULL; an export customer's
--       division is cleared (Export wins); division_set_by / _at are stamped
--       and cannot be forged. The SQL editor / service role (auth.uid() NULL)
--       passes. No other column is looked at: a salesman edits his customers
--       exactly as today.
--   (5) contacts_division_moves — AFTER UPDATE on contacts: when a customer's
--       division is SET or CHANGED, that customer's records move to it:
--         deals            ALL stages, invoiced history included
--         plan items       all statuses
--         future orders    pending
--         by-customer targets whose customers ALL now resolve to that division
--       Row by row, each in its own sub-transaction: a row some other
--       trigger refuses stays where it is and is LISTED as not moved; it never
--       stops the other rows or blocks setting the division. CLEARING a division moves nothing back.
--       The counts are written to customer_division_history (one row per
--       change, trigger-written only, readable exactly when the customer is)
--       and raised as a NOTICE.
--   (6) customer_division_enabled() — the app shows the new parts only when it
--       exists. NOTIFY pgrst.
--
-- WHAT IT DOES NOT DO
--   No row changes when this is applied: every customer starts with no
--   division. No existing policy or trigger is dropped; the three division
--   functions get new bodies (P1 → V3). The sales_targets division functions
--   are not touched.
--
-- KNOWN SIDE EFFECT OF A MOVE: each moved row's updated_at is bumped by its
-- own updated_at trigger (a trigger cannot switch other triggers off). The
-- history row is the record of what moved and when.
--
-- ORDER: either order is safe.
--   * Merge first: the app finds no customer_division_enabled() and is
--     identical to today; no request names contacts.division_id.
--   * This file first: nothing sets contacts.division_id until the app that
--     sends it is deployed, so every customer resolves exactly as today.
--
-- RUN ORDER: PREVIEW (read-only) → compare P1 with APPLY's bodies → APPLY on
-- its own → VERIFY. ROLLBACK only if needed. Tested on PostgreSQL 16 (PGlite)
-- in the session-51a harness; production is 17.
-- ============================================================================


-- ============================================================================
-- PREVIEW — read-only. Run each query and keep the output.
-- ============================================================================

-- P1. The LIVE definitions of the functions APPLY replaces (expected: 3 rows,
--     set_division_from_owner and set_division_from_owner_on_update each
--     calling export_division_for, as in migrations/export_customers.sql). If
--     they differ from APPLY's bodies in anything except
--     export_division_for → customer_division_for, STOP and send me P1.
SELECT p.proname, pg_get_functiondef(p.oid) AS definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('set_division_from_owner', 'set_division_from_owner_on_update', 'export_division_for')
 ORDER BY p.proname;

-- P2. Every trigger on the five tables this file touches, as they are. A move
--     (5) fires each table's own UPDATE triggers; anything here besides the
--     division and updated_at triggers is worth a look.
SELECT c.relname AS table_name, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) AS definition
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relname IN ('contacts', 'deals', 'opportunities', 'future_orders', 'sales_targets')
   AND NOT t.tgisinternal
 ORDER BY c.relname, t.tgname;

-- P3. The contacts UPDATE policies: they decide WHICH customers a manager can
--     set a division on (the guard decides the role).
SELECT policyname, cmd, roles, qual, with_check FROM pg_policies
 WHERE schemaname = 'public' AND tablename = 'contacts' ORDER BY cmd, policyname;

-- P4. Nothing of this file exists yet.          → 0 rows, NULL, 0 rows
SELECT column_name FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'contacts'
   AND column_name IN ('division_id', 'division_set_by', 'division_set_at');
SELECT to_regclass('public.customer_division_history') AS history_table;
SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND proname IN ('customer_division_for', 'guard_contacts_division', 'move_customer_division_records', 'customer_division_enabled');

-- P5. The role helper the guard uses.            → one row, not NULL
SELECT to_regprocedure('public.current_user_role()') AS current_user_role_fn;

-- P6. The divisions per company (the names the app will offer).
SELECT co.name AS company, d.id, d.name, d.sort_order
  FROM public.sales_divisions d LEFT JOIN public.companies co ON co.id = d.company_id
 ORDER BY co.name, d.sort_order, d.name;

-- P7. Al Saggaf: every name match (the app sets the division by id, so if
--     there is more than one record, decide which is the customer).
SELECT c.id, c.company_name, c.owner_id, u.full_name AS owner, c.company_id,
       COALESCE(c.company_id, u.company_id) AS resolved_company, c.is_export
  FROM public.contacts c LEFT JOIN public.users u ON u.id = c.owner_id
 WHERE c.company_name ILIKE '%saggaf%' OR c.company_name ILIKE '%سقاف%'
 ORDER BY c.company_name;

-- P8. What WOULD move if Al Saggaf were set to Pipes & Fittings (read-only;
--     nothing is set here). Expected to include the 7,230,000 December 2026
--     plan item, now in PVC Compound.
WITH c AS (
  SELECT id FROM public.contacts
   WHERE company_name ILIKE '%saggaf%' OR company_name ILIKE '%سقاف%'
), pf AS (
  SELECT id, company_id FROM public.sales_divisions WHERE lower(trim(name)) = 'pipes & fittings'
)
SELECT 'deal' AS kind, d.id, d.title AS what, d.stage AS status, d.amount, d.division_id AS from_division,
       (SELECT name FROM public.sales_divisions WHERE id = d.division_id) AS from_name
  FROM public.deals d JOIN c ON c.id = d.contact_id JOIN pf ON pf.company_id = d.company_id
 WHERE d.division_id IS DISTINCT FROM pf.id
UNION ALL
SELECT 'plan item', o.id, o.customer_name || ' ' || to_char(o.expected_month, 'Mon YYYY'), o.status, o.planned_amount, o.division_id,
       (SELECT name FROM public.sales_divisions WHERE id = o.division_id)
  FROM public.opportunities o JOIN c ON c.id = o.contact_id JOIN pf ON pf.company_id = o.company_id
 WHERE o.division_id IS DISTINCT FROM pf.id
UNION ALL
SELECT 'future order', f.id, f.customer_name, f.status, f.planned_amount, f.division_id,
       (SELECT name FROM public.sales_divisions WHERE id = f.division_id)
  FROM public.future_orders f JOIN c ON c.id = f.contact_id JOIN pf ON pf.company_id = f.company_id
 WHERE f.status = 'pending' AND f.division_id IS DISTINCT FROM pf.id
ORDER BY 1, 3;

-- P9. Customers whose company comes from their owner (company_id NULL).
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
    RAISE EXCEPTION 'current_user_role() was not found in schema public; the division guard depends on it.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'contacts' AND column_name = 'is_export') THEN
    RAISE EXCEPTION 'contacts.is_export is missing: apply migrations/export_customers.sql first.';
  END IF;
END $$;

-- (1) the columns
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS division_id     uuid REFERENCES public.sales_divisions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS division_set_by uuid,
  ADD COLUMN IF NOT EXISTS division_set_at timestamptz;
CREATE INDEX IF NOT EXISTS contacts_division_id_idx ON public.contacts (division_id) WHERE division_id IS NOT NULL;
COMMENT ON COLUMN public.contacts.division_id IS
  'Session 51a: the division this customer belongs to. Its deals, plan items, future orders and by-customer targets follow it (customer_division_for). Ignored for export customers. Set by manager and above (guard_contacts_division).';

-- (2) the rule, in one place
CREATE OR REPLACE FUNCTION public.customer_division_for(p_contact uuid, p_company uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    -- 1. export customer → the company's Export division
    (SELECT d.id
       FROM public.contacts c
       JOIN public.sales_divisions d
         ON d.company_id = p_company AND lower(trim(d.name)) = 'export'
      WHERE c.id = p_contact AND c.is_export
      LIMIT 1),
    -- 2. the customer's own division, when it is one of this company's
    (SELECT d.id
       FROM public.contacts c
       JOIN public.sales_divisions d ON d.id = c.division_id AND d.company_id = p_company
      WHERE c.id = p_contact AND NOT c.is_export
      LIMIT 1)
  );
$$;
REVOKE ALL ON FUNCTION public.customer_division_for(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.customer_division_for(uuid, uuid) TO authenticated, service_role;

-- (3a) INSERT: deals, opportunities, future_orders. The live body
--      (migrations/export_customers.sql) with export_division_for →
--      customer_division_for.
CREATE OR REPLACE FUNCTION public.set_division_from_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_export uuid;
BEGIN
  -- CUSTOMER'S DIVISION: Export for an export customer (session 22), else the
  -- customer's own division (session 51a), whatever the form sent.
  IF NEW.contact_id IS NOT NULL THEN
    v_export := public.customer_division_for(NEW.contact_id, NEW.company_id);
    IF v_export IS NOT NULL THEN
      NEW.division_id := v_export;
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.division_id IS NULL AND NEW.owner_id IS NOT NULL THEN
    SELECT u.sales_division_id INTO NEW.division_id
      FROM public.users u WHERE u.id = NEW.owner_id;
  END IF;
  RETURN NEW;
END;
$$;

-- (3b) UPDATE: same three tables, same one change. Because the customer branch
--      comes first, an owner change cannot take a record out of its
--      customer's division.
CREATE OR REPLACE FUNCTION public.set_division_from_owner_on_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v_primary uuid;
  v_belongs boolean;
  v_export  uuid;
BEGIN
  -- CUSTOMER'S DIVISION: Export for an export customer (session 22), else the
  -- customer's own division (session 51a), whatever the form sent.
  IF NEW.contact_id IS NOT NULL THEN
    v_export := public.customer_division_for(NEW.contact_id, NEW.company_id);
    IF v_export IS NOT NULL THEN
      NEW.division_id := v_export;
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.owner_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- (a) No division: take the owner's primary. This also catches an UPDATE
  --     that writes NULL over a division the row already had.
  IF NEW.division_id IS NULL THEN
    SELECT u.sales_division_id INTO NEW.division_id
      FROM public.users u WHERE u.id = NEW.owner_id;
    RETURN NEW;
  END IF;

  -- (b) The owner changed. The row keeps its division only if the new owner
  --     belongs to it — primary or additional membership.
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    SELECT EXISTS (
      SELECT 1 FROM public.users u
       WHERE u.id = NEW.owner_id
         AND u.sales_division_id = NEW.division_id
      UNION ALL
      SELECT 1 FROM public.user_sales_divisions usd
       WHERE usd.user_id = NEW.owner_id
         AND usd.division_id = NEW.division_id
    ) INTO v_belongs;

    IF NOT v_belongs THEN
      SELECT u.sales_division_id INTO v_primary
        FROM public.users u WHERE u.id = NEW.owner_id;
      IF v_primary IS NOT NULL THEN
        NEW.division_id := v_primary;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
-- The six triggers (set_*_division, set_*_division_on_update) already point
-- at these two functions; replacing the bodies is enough.

-- (4) the guard
CREATE OR REPLACE FUNCTION public.guard_contacts_division()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_company uuid;
BEGIN
  -- Export wins: an export customer has no division of its own.
  IF NEW.is_export AND NEW.division_id IS NOT NULL THEN
    NEW.division_id := NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.division_id IS NOT DISTINCT FROM OLD.division_id THEN
    -- Any other edit: the stamps stay as they were.
    NEW.division_set_by := OLD.division_set_by;
    NEW.division_set_at := OLD.division_set_at;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.division_id IS NULL THEN
    NEW.division_set_by := NULL;
    NEW.division_set_at := NULL;
    RETURN NEW;
  END IF;

  -- The division changed. A change that only follows from is_export being
  -- set (cleared above) is the export guard's business, not a division edit.
  IF NOT (TG_OP = 'UPDATE' AND NEW.is_export AND NOT OLD.is_export AND NEW.division_id IS NULL) THEN
    -- auth.uid() is NULL for the SQL editor and the service role.
    IF auth.uid() IS NOT NULL
       AND COALESCE(public.current_user_role(), '') NOT IN ('manager', 'supervisor', 'director', 'head', 'admin') THEN
      RAISE EXCEPTION 'Only a manager can change a customer''s division.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.division_id IS NOT NULL THEN
    v_company := COALESCE(NEW.company_id, (SELECT u.company_id FROM public.users u WHERE u.id = NEW.owner_id));
    IF NOT EXISTS (SELECT 1 FROM public.sales_divisions d WHERE d.id = NEW.division_id AND d.company_id = v_company) THEN
      RAISE EXCEPTION 'That division does not belong to this customer''s company.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  NEW.division_set_by := auth.uid();
  NEW.division_set_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS contacts_division_guard ON public.contacts;
CREATE TRIGGER contacts_division_guard
  BEFORE INSERT OR UPDATE ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.guard_contacts_division();

-- (5) the history, and the move
CREATE TABLE IF NOT EXISTS public.customer_division_history (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id       uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  company_id       uuid,
  old_division_id  uuid,
  new_division_id  uuid,
  changed_by       uuid,
  changed_at       timestamptz NOT NULL DEFAULT now(),
  -- { "deals": n, "plan_items": n, "future_orders": n, "targets": n,
  --   "not_moved": { table: [ { id, error } ] } }
  moved            jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS customer_division_history_contact_idx ON public.customer_division_history (contact_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS customer_division_history_company_idx ON public.customer_division_history (company_id, changed_at DESC);
ALTER TABLE public.customer_division_history ENABLE ROW LEVEL SECURITY;
-- Visible exactly when the customer is: the subquery runs under the reader's
-- own contacts SELECT policies.
CREATE POLICY customer_division_history_select ON public.customer_division_history
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = customer_division_history.contact_id));
REVOKE ALL ON public.customer_division_history FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.customer_division_history FROM authenticated;
GRANT SELECT ON public.customer_division_history TO authenticated;

CREATE OR REPLACE FUNCTION public.move_customer_division_records()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company   uuid;
  v_moved     jsonb := jsonb_build_object('deals', 0, 'plan_items', 0, 'future_orders', 0, 'targets', 0);
  v_failed    jsonb := '{}'::jsonb;
  v_key       text;
  v_rec       record;
BEGIN
  IF NEW.division_id IS NOT DISTINCT FROM OLD.division_id THEN
    RETURN NULL;
  END IF;
  v_company := COALESCE(NEW.company_id, (SELECT u.company_id FROM public.users u WHERE u.id = NEW.owner_id));

  -- Cleared: nothing moves back. Recorded all the same.
  IF NEW.division_id IS NOT NULL AND NOT NEW.is_export THEN
    -- ROW BY ROW, each in its own sub-transaction: a row some other trigger
    -- refuses (a locked plan, a validator) stays where it is and is COUNTED
    -- under not_moved — it never stops the other rows, and never undoes
    -- setting the division. Each record's own division trigger resolves to
    -- NEW.division_id (customer_division_for), so what is written is kept.
    FOR v_rec IN
      SELECT 'deals' AS k, d.id FROM public.deals d
       WHERE d.contact_id = NEW.id AND d.division_id IS DISTINCT FROM NEW.division_id
         AND public.customer_division_for(d.contact_id, d.company_id) = NEW.division_id
      UNION ALL
      SELECT 'plan_items', o.id FROM public.opportunities o
       WHERE o.contact_id = NEW.id AND o.division_id IS DISTINCT FROM NEW.division_id
         AND public.customer_division_for(o.contact_id, o.company_id) = NEW.division_id
      UNION ALL
      SELECT 'future_orders', f.id FROM public.future_orders f
       WHERE f.contact_id = NEW.id AND f.status = 'pending' AND f.division_id IS DISTINCT FROM NEW.division_id
         AND public.customer_division_for(f.contact_id, f.company_id) = NEW.division_id
      UNION ALL
      -- By-customer targets naming this customer whose customers ALL now
      -- resolve to the new division.
      SELECT 'targets', st.id FROM public.sales_targets st
       WHERE st.target_type = 'by_clients'
         AND st.division_id IS DISTINCT FROM NEW.division_id
         AND EXISTS (SELECT 1 FROM public.client_targets ct WHERE ct.sales_target_id = st.id AND ct.contact_id = NEW.id)
         AND NOT EXISTS (
           SELECT 1 FROM public.client_targets ct
            WHERE ct.sales_target_id = st.id
              AND public.customer_division_for(ct.contact_id, st.company_id) IS DISTINCT FROM NEW.division_id)
    LOOP
      v_key := v_rec.k;
      BEGIN
        IF v_key = 'deals' THEN
          UPDATE public.deals SET division_id = NEW.division_id WHERE id = v_rec.id;
        ELSIF v_key = 'plan_items' THEN
          UPDATE public.opportunities SET division_id = NEW.division_id WHERE id = v_rec.id;
        ELSIF v_key = 'future_orders' THEN
          UPDATE public.future_orders SET division_id = NEW.division_id WHERE id = v_rec.id;
        ELSE
          UPDATE public.sales_targets SET division_id = NEW.division_id WHERE id = v_rec.id;
        END IF;
        v_moved := jsonb_set(v_moved, ARRAY[v_key], to_jsonb((v_moved->>v_key)::int + 1));
      EXCEPTION WHEN OTHERS THEN
        v_failed := jsonb_set(v_failed, ARRAY[v_key],
          COALESCE(v_failed->v_key, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('id', v_rec.id, 'error', SQLERRM)));
      END;
    END LOOP;
  END IF;

  INSERT INTO public.customer_division_history
    (contact_id, company_id, old_division_id, new_division_id, changed_by, changed_at, moved)
  VALUES (NEW.id, v_company, OLD.division_id, NEW.division_id, auth.uid(), now(),
          v_moved || jsonb_build_object('not_moved', v_failed));
  RAISE NOTICE 'customer % division % → %: moved % %',
    NEW.id, OLD.division_id, NEW.division_id, v_moved::text,
    CASE WHEN v_failed = '{}'::jsonb THEN '' ELSE '; NOT MOVED: ' || v_failed::text END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.move_customer_division_records() FROM PUBLIC;
DROP TRIGGER IF EXISTS contacts_division_moves ON public.contacts;
CREATE TRIGGER contacts_division_moves
  AFTER UPDATE OF division_id ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.move_customer_division_records();

-- (6) the app's switch
CREATE OR REPLACE FUNCTION public.customer_division_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$ SELECT true $$;
GRANT EXECUTE ON FUNCTION public.customer_division_enabled() TO authenticated;
COMMENT ON FUNCTION public.customer_division_enabled() IS
  'Session 51a marker: contacts.division_id, its guard, the moves and the history exist. The app shows customer divisions only when this exists.';

NOTIFY pgrst, 'reload schema';

COMMIT;


-- ============================================================================
-- VERIFY — read-only (V6 changes nothing: it is rolled back).
-- ============================================================================

-- V1. The three columns.                                             → 3 rows
SELECT column_name, data_type, is_nullable FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'contacts'
   AND column_name IN ('division_id', 'division_set_by', 'division_set_at')
 ORDER BY column_name;

-- V2. Triggers: P2's rows unchanged, PLUS contacts_division_guard and
--     contacts_division_moves on contacts.                             → P2 + 2
SELECT c.relname AS table_name, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) AS definition
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relname IN ('contacts', 'deals', 'opportunities', 'future_orders', 'sales_targets')
   AND NOT t.tgisinternal
 ORDER BY c.relname, t.tgname;

-- V3. Both division functions call customer_division_for, neither calls
--     export_division_for any more.                                    → 2, 0
SELECT count(*) AS with_customer_rule FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN ('set_division_from_owner', 'set_division_from_owner_on_update')
   AND pg_get_functiondef(p.oid) LIKE '%customer_division_for%';
SELECT count(*) AS still_export_only FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN ('set_division_from_owner', 'set_division_from_owner_on_update')
   AND pg_get_functiondef(p.oid) LIKE '%export_division_for%';

-- V4. Nobody has a division yet; no history.                           → 0, 0
SELECT count(*) AS customers_with_division FROM public.contacts WHERE division_id IS NOT NULL;
SELECT count(*) AS history_rows FROM public.customer_division_history;

-- V5. The marker.                                                       → true
SELECT public.customer_division_enabled();

-- V6. Optional: what setting Al Saggaf → Pipes & Fittings WILL do, rolled
--     back. Expect a NOTICE "moved … plan items …" naming P8's rows, and the
--     history row it would write. Replace <al saggaf id> with P7's id.
-- BEGIN;
--   UPDATE public.contacts
--      SET division_id = (SELECT id FROM public.sales_divisions
--                          WHERE lower(trim(name)) = 'pipes & fittings'
--                            AND company_id = COALESCE(contacts.company_id,
--                                (SELECT company_id FROM public.users WHERE id = contacts.owner_id)))
--    WHERE id = '<al saggaf id>';
--   SELECT moved FROM public.customer_division_history WHERE contact_id = '<al saggaf id>' ORDER BY changed_at DESC LIMIT 1;
-- ROLLBACK;


-- ============================================================================
-- ROLLBACK — only if needed. Puts the two division functions back exactly as
-- migrations/export_customers.sql wrote them, and removes everything above.
-- Records already MOVED STAY where they were moved: customer_division_history
-- lists every change and its counts — read it BEFORE dropping it if any move
-- has to be put back by hand.
-- ============================================================================
-- BEGIN;
-- CREATE OR REPLACE FUNCTION public.set_division_from_owner()
-- RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
-- DECLARE
--   v_export uuid;
-- BEGIN
--   IF NEW.contact_id IS NOT NULL THEN
--     v_export := public.export_division_for(NEW.contact_id, NEW.company_id);
--     IF v_export IS NOT NULL THEN
--       NEW.division_id := v_export;
--       RETURN NEW;
--     END IF;
--   END IF;
--   IF NEW.division_id IS NULL AND NEW.owner_id IS NOT NULL THEN
--     SELECT u.sales_division_id INTO NEW.division_id FROM public.users u WHERE u.id = NEW.owner_id;
--   END IF;
--   RETURN NEW;
-- END;
-- $$;
-- CREATE OR REPLACE FUNCTION public.set_division_from_owner_on_update()
-- RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
-- DECLARE
--   v_primary uuid;
--   v_belongs boolean;
--   v_export  uuid;
-- BEGIN
--   IF NEW.contact_id IS NOT NULL THEN
--     v_export := public.export_division_for(NEW.contact_id, NEW.company_id);
--     IF v_export IS NOT NULL THEN
--       NEW.division_id := v_export;
--       RETURN NEW;
--     END IF;
--   END IF;
--   IF NEW.owner_id IS NULL THEN
--     RETURN NEW;
--   END IF;
--   IF NEW.division_id IS NULL THEN
--     SELECT u.sales_division_id INTO NEW.division_id FROM public.users u WHERE u.id = NEW.owner_id;
--     RETURN NEW;
--   END IF;
--   IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
--     SELECT EXISTS (
--       SELECT 1 FROM public.users u WHERE u.id = NEW.owner_id AND u.sales_division_id = NEW.division_id
--       UNION ALL
--       SELECT 1 FROM public.user_sales_divisions usd WHERE usd.user_id = NEW.owner_id AND usd.division_id = NEW.division_id
--     ) INTO v_belongs;
--     IF NOT v_belongs THEN
--       SELECT u.sales_division_id INTO v_primary FROM public.users u WHERE u.id = NEW.owner_id;
--       IF v_primary IS NOT NULL THEN
--         NEW.division_id := v_primary;
--       END IF;
--     END IF;
--   END IF;
--   RETURN NEW;
-- END;
-- $function$;
-- DROP TRIGGER IF EXISTS contacts_division_moves ON public.contacts;
-- DROP TRIGGER IF EXISTS contacts_division_guard ON public.contacts;
-- DROP FUNCTION IF EXISTS public.move_customer_division_records();
-- DROP FUNCTION IF EXISTS public.guard_contacts_division();
-- DROP FUNCTION IF EXISTS public.customer_division_enabled();
-- DROP FUNCTION IF EXISTS public.customer_division_for(uuid, uuid);
-- DROP TABLE IF EXISTS public.customer_division_history;
-- DROP INDEX IF EXISTS public.contacts_division_id_idx;
-- ALTER TABLE public.contacts
--   DROP COLUMN IF EXISTS division_set_at,
--   DROP COLUMN IF EXISTS division_set_by,
--   DROP COLUMN IF EXISTS division_id;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
