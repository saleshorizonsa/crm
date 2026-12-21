-- drop_deals_invoice_update.sql — APPLIED to production 21 Dec 2026 (user approved; checked live after)
--
-- deals had a second UPDATE policy, deals_invoice_update, created by hand
-- (it is in no migration file and not in the migration history):
--   USING / WITH CHECK  company_id IN (the caller's company)
-- Policies of one command are OR-ed, so it widened the hierarchy rule
-- ("Users can update deals in hierarchy": own deal, or
-- can_manage_user_contacts) to: edit any deal you can SEE. Only the read-only
-- viewer can see deals she cannot manage (Malki: 712 visible, 0 manageable),
-- so in practice it let the viewer edit won deals through the API.
-- (Handing a deal to someone outside your line was already refused by a
-- separate check, before and after this change — tested.)
--
-- Checked 21 Dec 2026 for every active user: apart from the viewer, every
-- deal each person can see is already editable under the hierarchy rule
-- (e.g. Kamal 922/922, Amer 647/647, Mohamed Hussein 140/140), so no screen
-- loses an edit it makes today. The viewer's page (/pipeline-view) never
-- writes.
--
-- Tested 21 Dec 2026 in a rolled-back transaction: viewer edit ok -> 0 rows;
-- own deal, supervisor moving a deal between his salesmen, manager setting an
-- invoice on a team deal, director: ok before and after; salesman editing a
-- colleague's deal: 0 rows before and after.

DROP POLICY IF EXISTS deals_invoice_update ON public.deals;

-- Rollback:
-- CREATE POLICY deals_invoice_update ON public.deals FOR UPDATE
--   USING (company_id IN (SELECT users.company_id FROM users WHERE users.id = auth.uid()))
--   WITH CHECK (company_id IN (SELECT users.company_id FROM users WHERE users.id = auth.uid()));
