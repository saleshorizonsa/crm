-- APPLIED to production 23 Dec 2026 (on the user's "Yes, apply it").
-- Customers: JASCO's share with a customer and its competitors (23 Dec 2026).
-- Additive only: two new tables, one new list table, three functions. No
-- existing table, column, policy or trigger is changed.
--
--   competitors                  the company-wide list of competitor names
--   customer_market              per customer: what it buys a year from everyone, SAR
--   customer_competitors         per customer: each competitor and its % share
--
-- JASCO's share = our ERP sales of the last 12 months (net, the ERP months on
-- file, linked through Match customers, ignored codes left out) ÷ that total.
--
-- WHO: the customer's owner, anyone whose team holds the owner
-- (can_manage_user_contacts, the rule the contacts policies use), and
-- head / director / admin of the owner's company. contacts.company_id is not
-- filled in, so the owner's company decides. The tables have RLS on and NO
-- policies for the app except reading the competitor list: every read and
-- write goes through the functions below, which check that rule.

CREATE TABLE IF NOT EXISTS public.competitors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (btrim(name) <> ''),
  is_active   boolean NOT NULL DEFAULT true,
  created_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS competitors_company_name_key ON public.competitors (company_id, lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.customer_market (
  contact_id       uuid PRIMARY KEY REFERENCES public.contacts(id) ON DELETE CASCADE,
  total_purchases  numeric(16, 2) CHECK (total_purchases IS NULL OR total_purchases >= 0),
  note             text,
  set_by           uuid REFERENCES public.users(id) ON DELETE SET NULL,
  set_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.customer_competitors (
  contact_id     uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  competitor_id  uuid NOT NULL REFERENCES public.competitors(id) ON DELETE CASCADE,
  share_pct      numeric(5, 2) NOT NULL CHECK (share_pct >= 0 AND share_pct <= 100),
  PRIMARY KEY (contact_id, competitor_id)
);
CREATE INDEX IF NOT EXISTS customer_competitors_competitor_idx ON public.customer_competitors (competitor_id);

ALTER TABLE public.competitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_market ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_competitors ENABLE ROW LEVEL SECURITY;

-- The list is readable by anyone active in its company (for the picker).
DROP POLICY IF EXISTS competitors_read ON public.competitors;
CREATE POLICY competitors_read ON public.competitors FOR SELECT TO authenticated
  USING (company_id IN (SELECT u.company_id FROM public.users u WHERE u.id = auth.uid() AND u.is_active
                        UNION SELECT dc.company_id FROM public.director_companies dc WHERE dc.user_id = auth.uid()));

-- No direct table rights at all (Supabase's default grants include TRUNCATE,
-- which skips RLS): everything goes through the functions below.
REVOKE ALL ON public.competitors, public.customer_market, public.customer_competitors FROM authenticated, anon;

-- May the caller see and set this customer's market figures?
CREATE OR REPLACE FUNCTION public.customer_market_can(p_contact uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.contacts c
      JOIN public.users me ON me.id = auth.uid() AND me.is_active
      LEFT JOIN public.users o ON o.id = c.owner_id
     WHERE c.id = p_contact
       AND (c.owner_id = auth.uid()
            OR public.can_manage_user_contacts(auth.uid(), c.owner_id)
            OR (public.current_user_role() = 'admin')
            OR (public.current_user_role() IN ('director', 'head')
                AND o.company_id IN (SELECT me.company_id
                                     UNION SELECT dc.company_id FROM public.director_companies dc WHERE dc.user_id = auth.uid())))
  )
$$;

-- Read: for the asked customers the caller may see.
CREATE OR REPLACE FUNCTION public.customer_market_for(p_contacts uuid[])
RETURNS TABLE(contact_id uuid, total_purchases numeric, our_12m numeric, through_month date,
              competitors jsonb, note text, set_by_name text, set_at timestamptz)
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
  ), ours AS (
    SELECT a.contact_id, sum(l.net_amount) AS v
      FROM asked k
      JOIN thru t ON t.company_id = k.company_id
      JOIN public.erp_customer_aliases a ON a.company_id = k.company_id AND a.contact_id = k.id AND NOT COALESCE(a.ignored, false)
      JOIN public.erp_invoice_lines l ON l.company_id = a.company_id AND l.customer_code = a.erp_code AND NOT l.is_internal
           AND l.invoice_date >= (t.m - interval '11 months') AND l.invoice_date < (t.m + interval '1 month')
      JOIN public.erp_import_batches b ON b.id = l.batch_id AND b.status <> 'rejected'
     GROUP BY a.contact_id
  )
  SELECT k.id, m.total_purchases, COALESCE(o.v, 0), t.m,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id', cp.id, 'name', cp.name, 'share', cc.share_pct) ORDER BY cc.share_pct DESC, cp.name)
                     FROM public.customer_competitors cc JOIN public.competitors cp ON cp.id = cc.competitor_id
                    WHERE cc.contact_id = k.id), '[]'::jsonb),
         m.note, u.full_name, m.set_at
    FROM asked k
    LEFT JOIN thru t ON t.company_id = k.company_id
    LEFT JOIN ours o ON o.contact_id = k.id
    LEFT JOIN public.customer_market m ON m.contact_id = k.id
    LEFT JOIN public.users u ON u.id = m.set_by
$$;

-- Write: the yearly total and the whole competitor list of one customer.
-- p_competitors: [{"id": uuid} or {"name": text}, "share": number], a name is
-- matched to the list case-insensitively and added when new.
CREATE OR REPLACE FUNCTION public.set_customer_market(p_contact uuid, p_total numeric, p_competitors jsonb, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_company uuid; r jsonb; v_id uuid; v_name text; v_share numeric; v_sum numeric := 0;
BEGIN
  IF NOT public.customer_market_can(p_contact) THEN
    RAISE EXCEPTION 'You cannot change this customer''s market share.' USING ERRCODE = '42501';
  END IF;
  IF p_total IS NOT NULL AND p_total < 0 THEN RAISE EXCEPTION 'The yearly total cannot be negative.'; END IF;
  SELECT o.company_id INTO v_company FROM public.contacts c JOIN public.users o ON o.id = c.owner_id WHERE c.id = p_contact;
  IF v_company IS NULL THEN RAISE EXCEPTION 'This customer has no owner company.'; END IF;

  INSERT INTO public.customer_market (contact_id, total_purchases, note, set_by, set_at)
  VALUES (p_contact, p_total, NULLIF(btrim(p_note), ''), auth.uid(), now())
  ON CONFLICT (contact_id) DO UPDATE SET total_purchases = EXCLUDED.total_purchases, note = EXCLUDED.note,
                                         set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;

  DELETE FROM public.customer_competitors WHERE contact_id = p_contact;
  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p_competitors, '[]'::jsonb)) LOOP
    v_share := (r->>'share')::numeric;
    IF v_share IS NULL OR v_share < 0 OR v_share > 100 THEN RAISE EXCEPTION 'A competitor share must be between 0 and 100.'; END IF;
    v_sum := v_sum + v_share;
    v_id := NULLIF(r->>'id', '')::uuid;
    IF v_id IS NOT NULL THEN
      PERFORM 1 FROM public.competitors WHERE id = v_id AND company_id = v_company;
      IF NOT FOUND THEN RAISE EXCEPTION 'Unknown competitor.'; END IF;
    ELSE
      v_name := btrim(r->>'name');
      IF v_name IS NULL OR v_name = '' THEN RAISE EXCEPTION 'A competitor needs a name.'; END IF;
      SELECT id INTO v_id FROM public.competitors WHERE company_id = v_company AND lower(btrim(name)) = lower(v_name);
      IF v_id IS NULL THEN
        INSERT INTO public.competitors (company_id, name, created_by) VALUES (v_company, v_name, auth.uid()) RETURNING id INTO v_id;
      END IF;
    END IF;
    INSERT INTO public.customer_competitors (contact_id, competitor_id, share_pct) VALUES (p_contact, v_id, v_share)
    ON CONFLICT (contact_id, competitor_id) DO UPDATE SET share_pct = EXCLUDED.share_pct;
  END LOOP;
  IF v_sum > 100 THEN RAISE EXCEPTION 'Competitor shares add up to more than 100%%.'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.customer_market_can(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.customer_market_for(uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_customer_market(uuid, numeric, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.customer_market_can(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.customer_market_for(uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_customer_market(uuid, numeric, jsonb, text) TO authenticated;
GRANT SELECT ON public.competitors TO authenticated;

NOTIFY pgrst, 'reload schema';
