-- Planning → Customer Master: why a customer has no forecast (22 Dec 2026).
-- READ ONLY. Two functions; no table, column or policy changes.
--
-- A salesman cannot read the ERP tables, so Planning could only show "—" for a
-- customer the forecast does not cover. forecast_missing_reasons returns the
-- reason, only for the asked customers the caller may already see under the
-- forecast read rules (forecast_full_read, else forecast_my_scope on the owner):
--   no_sales   no ERP sales linked to this customer
--   lapsed     ERP sales, none in the 24 months the forecast uses (last_month = last sale)
--   ignored    every ERP code linked to it is set to ignore in Match customers
--   excluded   ERP sales in the window but no forecast line (e.g. marked lost)
--   elsewhere  no ERP sales here, and a forecast customer has the same name
--              (other_name, other_owner): most likely a duplicate contact
-- Same names = same set of words after removing generic ones (Al, Co, Est,
-- Trading, For …), so "Al Badah" = "Al BADAH", "Imdad fo Safety" = "IMDAD FOR
-- SAFETY EST.", but "Imdadat Al Jazera" ≠ "Imdadat Altawrid".

CREATE OR REPLACE FUNCTION public.forecast_name_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT string_agg(w, ' ' ORDER BY w) FROM (
    SELECT DISTINCT w
      FROM regexp_split_to_table(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9\u0600-\u06ff]+', ' ', 'g'), ' ') AS w
     WHERE w <> '' AND w NOT IN ('al', 'el', 'co', 'company', 'est', 'establishment', 'trading', 'for', 'fo', 'of',
                                 'the', 'and', 'ltd', 'llc', 'wll', 'w', 'l', 'limited', 'corp', 'inc')
  ) x
$$;

CREATE OR REPLACE FUNCTION public.forecast_missing_reasons(p_run uuid, p_contacts uuid[])
RETURNS TABLE(contact_id uuid, reason text, last_month date, other_name text, other_owner text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH run AS MATERIALIZED (
    SELECT r.id, r.company_id, r.data_through FROM public.forecast_runs r
     WHERE r.id = p_run AND r.id IN (SELECT public.forecast_my_run_ids())
  ), me AS MATERIALIZED (
    SELECT public.forecast_full_read(run.company_id) AS f,
           CASE WHEN run.company_id = public.forecast_my_company() THEN public.forecast_my_scope() ELSE ARRAY[]::uuid[] END AS s
      FROM run
  ), asked AS MATERIALIZED (
    SELECT c.id, public.forecast_name_key(COALESCE(NULLIF(btrim(c.company_name), ''), btrim(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')))) AS k
      FROM run, me, public.contacts c
     WHERE c.id = ANY (p_contacts)
       -- contacts.company_id is not filled in: the owner's company decides
       AND (c.owner_id = ANY (me.s)
            OR (me.f AND EXISTS (SELECT 1 FROM public.users ou WHERE ou.id = c.owner_id AND ou.company_id = run.company_id)))
       AND NOT EXISTS (SELECT 1 FROM public.forecast_lines fl WHERE fl.run_id = run.id AND fl.contact_id = c.id)
  ), sales AS (
    SELECT a.contact_id, bool_or(NOT COALESCE(a.ignored, false)) AS live, max(l.invoice_date)::date AS last_day
      FROM run
      JOIN public.erp_customer_aliases a ON a.company_id = run.company_id AND a.contact_id IN (SELECT id FROM asked)
      JOIN public.erp_invoice_lines l ON l.company_id = a.company_id AND l.customer_code = a.erp_code AND NOT l.is_internal
      JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status <> 'rejected'
     GROUP BY a.contact_id
  ), fc AS (
    SELECT DISTINCT fl.contact_id, fl.owner_id, COALESCE(NULLIF(btrim(c2.company_name), ''), fl.customer_name) AS nm,
           public.forecast_name_key(fl.customer_name) AS k1, public.forecast_name_key(c2.company_name) AS k2
      FROM run JOIN public.forecast_lines fl ON fl.run_id = run.id AND fl.contact_id IS NOT NULL
      LEFT JOIN public.contacts c2 ON c2.id = fl.contact_id
  ), dup AS (
    SELECT DISTINCT ON (k.id) k.id, fc.nm, u.full_name
      FROM asked k JOIN fc ON k.k IS NOT NULL AND fc.contact_id <> k.id AND (fc.k1 = k.k OR fc.k2 = k.k)
      LEFT JOIN public.users u ON u.id = fc.owner_id
     ORDER BY k.id, fc.nm
  )
  SELECT k.id,
         CASE WHEN s.contact_id IS NOT NULL AND NOT s.live THEN 'ignored'
              WHEN s.contact_id IS NOT NULL AND s.last_day < (date_trunc('month', run.data_through) - interval '23 months')::date THEN 'lapsed'
              WHEN s.contact_id IS NOT NULL THEN 'excluded'
              WHEN d.id IS NOT NULL THEN 'elsewhere'
              ELSE 'no_sales' END,
         date_trunc('month', s.last_day)::date,
         CASE WHEN s.contact_id IS NULL THEN d.nm END,
         CASE WHEN s.contact_id IS NULL THEN d.full_name END
    FROM run, asked k
    LEFT JOIN sales s ON s.contact_id = k.id
    LEFT JOIN dup d ON d.id = k.id
$$;

REVOKE ALL ON FUNCTION public.forecast_missing_reasons(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forecast_missing_reasons(uuid, uuid[]) TO authenticated;
