import { isAbove } from './forecastAdjust';
import { CLOSED_STAGES } from './openFunnel';

/**
 * Forecast page → "New customers, no sales yet" (27 Dec 2026). The forecast is
 * built from ERP invoices, so a CRM customer never invoiced has no line. These are
 * listed with an Add button that fills the "Add new business" form; the forecast
 * still counts only what someone adds. CRM deals are shown, never counted.
 */

/** ERP product groups offered to a salesman/supervisor/manager, whose own customers may cover few groups or none. */
export const ERP_GROUPS = ['Pipes', 'Fittings', 'Corrugated Sheet', 'Compound', 'Resin', 'Scrap'];
export const groupChoices = (own, scoped) => [...new Set([...(own || []), ...(scoped ? ERP_GROUPS : [])])].filter((g) => g !== '(none)' || !scoped).sort();

const SELLS = ['salesman', 'supervisor', 'manager'];
/** Who new business can be put under: people with a forecast, plus active sales people with none yet (a scoped user: himself and his team). */
export function ownerChoices(withForecast, users, me, scoped) {
  const ids = new Set(withForecast || []);
  (users || []).forEach((u) => {
    if (u.is_active === false || !SELLS.includes(u.role)) return;
    if (!scoped || u.id === me?.id || isAbove(me?.id, u.id, users)) ids.add(u.id);
  });
  if (me?.id && (scoped || SELLS.includes(me.role))) ids.add(me.id);
  return [...ids];
}

export const contactName = (c) => String(c.company_name || '').trim() || `${c.first_name || ''} ${c.last_name || ''}`.trim();

/**
 * contacts: CRM customers; deals: [{ contact_id, stage, amount, is_invoiced, invoiced_at }];
 * reasons: Map contact_id → { reason, otherName, otherOwner } (forecast_missing_reasons:
 * no entry = the customer has a forecast line or is out of scope).
 * → rows, largest open deals first, then newest:
 *   openDeals/openValue, wonDeals, hasDeal (open or won), invoiced (in the CRM only),
 *   same ({ name, owner } when a forecast customer has the same name), added (its adjustments).
 */
export function newCustomerRows({ contacts, deals, reasons, adjustments }) {
  const by = new Map();
  (deals || []).forEach((d) => {
    const e = by.get(d.contact_id) || { open: 0, value: 0, won: 0, invoiced: false };
    if (!CLOSED_STAGES.includes(d.stage)) { e.open += 1; e.value += Number(d.amount) || 0; }
    if (d.stage === 'won') e.won += 1;
    if (d.is_invoiced || d.invoiced_at) e.invoiced = true;
    by.set(d.contact_id, e);
  });
  const added = new Map();
  (adjustments || []).filter((a) => a.kind === 'new' && a.contact_id && a.status !== 'rejected')
    .forEach((a) => added.set(a.contact_id, [...(added.get(a.contact_id) || []), a]));
  return (contacts || []).flatMap((c) => {
    const r = reasons.get(c.id);
    const name = contactName(c);
    if (!name || c.forecast_lost_at || !r || !['no_sales', 'elsewhere'].includes(r.reason)) return [];
    const d = by.get(c.id) || { open: 0, value: 0, won: 0, invoiced: false };
    return [{
      id: c.id, name, owner_id: c.owner_id, division_id: c.division_id || null, created: String(c.created_at || '').slice(0, 10),
      openDeals: d.open, openValue: d.value, wonDeals: d.won, hasDeal: d.open + d.won > 0, invoiced: d.invoiced,
      same: r.reason === 'elsewhere' ? { name: r.otherName, owner: r.otherOwner } : null,
      added: added.get(c.id) || [],
    }];
  }).sort((a, b) => b.openValue - a.openValue || b.created.localeCompare(a.created) || a.name.localeCompare(b.name));
}
