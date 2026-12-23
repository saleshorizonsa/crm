-- APPLIED to production 23 Dec 2026 (on the user's "Yes, apply it"). Customers table, 23 Dec 2026: "share of its best year".
--
-- customer_market_for() also returns best_12m / best_12m_end: the customer's
-- best 12 months in a row of our ERP sales (net, same rules as our_12m: linked
-- through Match customers, ignored codes and internal lines left out), over
-- all ERP history up to the last month on file, and the month it ended. The
-- app shows our last 12 months as a % of it. The return type changes, so the
-- function is dropped and made again (same rights). Nothing else changes; the
-- app works on either version (it ignores fields that are not there).

BEGIN;
DROP FUNCTION IF EXISTS public.customer_market_for(uuid[]);

CREATE FUNCTION public.customer_market_for(p_contacts uuid[])
RETURNS TABLE(contact_id uuid, total_purchases numeric, our_12m numeric, through_month date,
              competitors jsonb, note text, set_by_name text, set_at timestamptz,
              best_12m numeric, best_12m_end date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH asked AS MATERIALIZED (
    SELECT c.id, o.company_id
      FROM public.contacts c LEFT JOIN public.users o ON o.id = c.owner_id
     WHERE c.id = ANY (p_contacts) AND public.customer_market_can(c.id)
  ), thru AS MATERIALIZED (
    SELECT co.company_id, max(date_trunc('month', l.invoice_date))::date AS m
      FROM (SELECT DISTINCT company_id FROM asked) co
      JOIN public.erp_invoice_lines l ON l.company_id = co.company_id
      JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status <> 'rejected'
     GROUP BY co.company_id
  ), mon AS MATERIALIZED (
    -- every month of our ERP sales to the customer, up to the last month on file
    SELECT a.contact_id, date_trunc('month', l.invoice_date)::date AS m, sum(l.net_amount) AS v
      FROM asked k
      JOIN thru t ON t.company_id = k.company_id
      JOIN public.erp_customer_aliases a ON a.company_id = k.company_id AND a.contact_id = k.id AND NOT COALESCE(a.ignored, false)
      JOIN public.erp_invoice_lines l ON l.company_id = a.company_id AND l.customer_code = a.erp_code AND NOT l.is_internal
           AND l.invoice_date < (t.m + interval '1 month')
      JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status <> 'rejected'
     GROUP BY 1, 2
  ), ours AS (
    SELECT mo.contact_id, sum(mo.v) AS v
      FROM mon mo JOIN asked k ON k.id = mo.contact_id JOIN thru t ON t.company_id = k.company_id
     WHERE mo.m >= (t.m - interval '11 months')
     GROUP BY mo.contact_id
  ), best AS (
    -- the best 12 months in a row: a running 12-month total on every month
    SELECT DISTINCT ON (r.contact_id) r.contact_id, r.m, r.s
      FROM (SELECT mo.contact_id, mo.m,
                   sum(mo.v) OVER (PARTITION BY mo.contact_id ORDER BY mo.m RANGE BETWEEN interval '11 months' PRECEDING AND CURRENT ROW) AS s
              FROM mon mo) r
     ORDER BY r.contact_id, r.s DESC, r.m DESC
  )
  SELECT k.id, m.total_purchases, COALESCE(o.v, 0), t.m,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id', cp.id, 'name', cp.name, 'share', cc.share_pct) ORDER BY cc.share_pct DESC, cp.name)
                     FROM public.customer_competitors cc JOIN public.competitors cp ON cp.id = cc.competitor_id
                    WHERE cc.contact_id = k.id), '[]'::jsonb),
         m.note, u.full_name, m.set_at, bs.s, bs.m
    FROM asked k
    LEFT JOIN thru t ON t.company_id = k.company_id
    LEFT JOIN ours o ON o.contact_id = k.id
    LEFT JOIN public.customer_market m ON m.contact_id = k.id
    LEFT JOIN public.users u ON u.id = m.set_by
    LEFT JOIN best bs ON bs.contact_id = k.id
$$;

REVOKE ALL ON FUNCTION public.customer_market_for(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.customer_market_for(uuid[]) TO authenticated;
COMMIT;
NOTIFY pgrst, 'reload schema';
