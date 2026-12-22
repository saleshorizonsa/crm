/**
 * TARGET DRAFT FROM THE FORECAST (21 Dec 2026).
 *
 * The next year's targets drafted from the latest LOCKED ERP forecast, with its
 * approved adjustments, in two steps that follow the target rules in the database
 * (can_assign_target_to_user: a director assigns to managers only; a manager to
 * himself and the people below him, within what he was given):
 *
 *  1. Director: a growth % per division. Each manager gets one YEARLY target per
 *     division = his team's forecast for that division in the year × (1 + growth).
 *  2. Manager: MONTHLY targets (total value) for himself and every person below him,
 *     per division = that person's forecast for the month × (the manager's yearly
 *     amount for the division ÷ his team's forecast for it). Rounded down to whole
 *     SAR, so the month never exceeds what he was given.
 *
 * A forecast covers the 12 months after its data; a year month it does not cover
 * (e.g. Dec 2027 in a forecast run in Dec 2026) takes the forecast for the same
 * calendar month in the window, which is the model's month shape for that month.
 * Customers with no owner, or no division, are not anyone's target: they are listed
 * as "to assign".
 *
 * Pure functions only; no data access.
 */

const num = (x) => Number(x) || 0;
const ym = (d) => String(d || '').slice(0, 7);
const pad = (n) => String(n).padStart(2, '0');

/** "2027" → ["2027-01", …, "2027-12"]. */
export const yearMonths = (year) => Array.from({ length: 12 }, (_, i) => `${year}-${pad(i + 1)}`);

/** First and last day of a "yyyy-MM" month, as yyyy-MM-dd. */
export function monthBounds(m) {
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { start: `${m}-01`, end: `${m}-${pad(last)}` };
}

/** The year a draft is for: the year after the forecast's data month, e.g. data through Nov 2026 → 2027. */
export const draftYearOf = (run) => (run?.data_through ? Number(String(run.data_through).slice(0, 4)) + 1 : null);

/**
 * Which window month stands for each month of the year: itself when the forecast
 * covers it, else the window month with the same calendar month. null = none.
 */
export function monthSources(windowMonths, year) {
  const have = new Set(windowMonths);
  const byCal = new Map();
  [...windowMonths].sort().forEach((m) => { const c = m.slice(5, 7); if (!byCal.has(c)) byCal.set(c, m); });
  return yearMonths(year).map((m) => ({ month: m, from: have.has(m) ? m : (byCal.get(m.slice(5, 7)) || null) }));
}

/** The nearest manager at or above a user (supervisor_id chain). users: [{ id, role, supervisor_id }]. */
export function managerOf(userId, users) {
  const byId = new Map((users || []).map((u) => [u.id, u]));
  let cur = byId.get(userId);
  for (let i = 0; cur && i < 12; i += 1) {
    if (cur.role === 'manager') return cur.id;
    cur = cur.supervisor_id ? byId.get(cur.supervisor_id) : null;
  }
  return null;
}

/**
 * The forecast of the year per person × division.
 * lines: forecast lines (adjustments already applied) with owner_id, division_id, target_month, value.
 * → { year, sources, people: [{ owner_id, division_id, manager_id, months: { m: value }, total }],
 *     toAssign: [{ reason: 'no_owner'|'no_division'|'no_manager', owner_id, division_id, total }] }
 */
export function forecastByPerson(lines, users, year) {
  const window = [...new Set((lines || []).map((l) => ym(l.target_month)))].sort();
  const sources = monthSources(window, year);
  const acc = new Map();
  (lines || []).forEach((l) => {
    const k = `${l.owner_id || ''}\u0001${l.division_id || ''}`;
    if (!acc.has(k)) acc.set(k, { owner_id: l.owner_id || null, division_id: l.division_id || null, byWindow: new Map() });
    const e = acc.get(k);
    const m = ym(l.target_month);
    e.byWindow.set(m, (e.byWindow.get(m) || 0) + num(l.value));
  });
  const people = [];
  const toAssign = [];
  acc.forEach((e) => {
    const months = {};
    let total = 0;
    sources.forEach(({ month, from }) => { const v = from ? (e.byWindow.get(from) || 0) : 0; months[month] = v; total += v; });
    const manager_id = e.owner_id ? managerOf(e.owner_id, users) : null;
    const reason = !e.owner_id ? 'no_owner' : !e.division_id ? 'no_division' : !manager_id ? 'no_manager' : null;
    if (reason) toAssign.push({ reason, owner_id: e.owner_id, division_id: e.division_id, total });
    else people.push({ owner_id: e.owner_id, division_id: e.division_id, manager_id, months, total });
  });
  people.sort((a, b) => b.total - a.total);
  toAssign.sort((a, b) => b.total - a.total);
  return { year, sources, people, toAssign };
}

/**
 * New customers line of the locked run, per division, for the year (22 Dec 2026):
 * the division's share of summary.new_customers.value, less the new business already
 * named in the lines for that division (approved "New business" adjustments,
 * match_status 'new'), never below 0. → { [division_id or '']: amount }
 */
export function newCustomersByDivision(nc, lines) {
  const out = {};
  if (!nc || !(num(nc.value) > 0)) return out;
  const named = {};
  (lines || []).forEach((l) => {
    if (l.match_status !== 'new') return;
    const d = l.division_id || '';
    named[d] = (named[d] || 0) + num(l.value);
  });
  (nc.by_division || []).forEach((d) => {
    const k = d.division_id || '';
    const v = Math.max(0, num(nc.value) * num(d.share) - (named[k] || 0));
    if (v > 0) out[k] = v;
  });
  return out;
}

/**
 * Step 1: one yearly amount per manager × division. growth: { [division_id]: percent }.
 * newByDivision (optional, newCustomersByDivision): the division's new customers amount,
 * shared among its managers by their team's forecast in it; the growth applies to the
 * forecast and the new customers together. A division with new customers but no manager
 * (or Unassigned) is returned in `unplaced` on the array.
 */
export function managerAllocations(people, growth = {}, newByDivision = {}) {
  const acc = new Map();
  const divForecast = new Map();
  (people || []).forEach((p) => {
    const k = `${p.manager_id}\u0001${p.division_id}`;
    if (!acc.has(k)) acc.set(k, { manager_id: p.manager_id, division_id: p.division_id, forecast: 0 });
    acc.get(k).forecast += p.total;
    divForecast.set(p.division_id, (divForecast.get(p.division_id) || 0) + p.total);
  });
  const out = [...acc.values()].map((a) => {
    const g = num(growth[a.division_id]);
    const df = divForecast.get(a.division_id) || 0;
    const nc = df > 0 ? num(newByDivision[a.division_id || '']) * (a.forecast / df) : 0;
    return { ...a, newCustomers: Math.round(nc), growth: g, amount: Math.round((a.forecast + nc) * (1 + g / 100)) };
  }).filter((a) => a.amount > 0).sort((a, b) => b.amount - a.amount);
  out.unplaced = Object.entries(newByDivision || {})
    .filter(([d, v]) => num(v) > 0.5 && (!d || !(divForecast.get(d) > 0)))
    .map(([d, v]) => ({ division_id: d || null, amount: Math.round(num(v)) }));
  return out;
}

/**
 * Step 2: a manager's monthly targets. people: his team's rows (manager_id = him);
 * given: { [division_id]: yearly amount he holds for the year }.
 * → { rows: [{ owner_id, division_id, month, amount }], factor: { [division_id]: x }, missing: [division_id] }
 * Each amount is rounded DOWN, so a division's months never add up to more than he holds.
 */
export function teamTargets(people, given = {}) {
  const fc = new Map();
  (people || []).forEach((p) => fc.set(p.division_id, (fc.get(p.division_id) || 0) + p.total));
  const factor = {};
  const missing = [];
  fc.forEach((f, d) => {
    if (num(given[d]) > 0 && f > 0) factor[d] = num(given[d]) / f;
    else if (f > 0) missing.push(d);
  });
  const rows = [];
  (people || []).forEach((p) => {
    const x = factor[p.division_id];
    if (x == null) return;
    Object.entries(p.months).forEach(([month, v]) => {
      const amount = Math.floor(v * x);
      if (amount > 0) rows.push({ owner_id: p.owner_id, division_id: p.division_id, month, amount });
    });
  });
  return { rows, factor, missing };
}

/** Rows that already have a target, by key (yearly: assigned_to+division; monthly: assigned_to+division+month). */
export function existingKeys(targets, year) {
  const yearly = new Set();
  const monthly = new Set();
  (targets || []).forEach((t) => {
    if (t.status && t.status !== 'active') return;
    if (String(t.period_start || '').slice(0, 4) !== String(year)) return;
    if (t.period_type === 'yearly') yearly.add(`${t.assigned_to}\u0001${t.division_id || ''}`);
    else monthly.add(`${t.assigned_to}\u0001${t.division_id || ''}\u0001${ym(t.period_start)}`);
  });
  return { yearly, monthly };
}

/** What a manager holds for the year, per division, from his yearly targets. */
export function heldByManager(targets, managerId, year) {
  const out = {};
  (targets || []).forEach((t) => {
    if (t.assigned_to !== managerId || t.period_type !== 'yearly' || (t.status && t.status !== 'active')) return;
    if (String(t.period_start || '').slice(0, 4) !== String(year) || !t.division_id) return;
    out[t.division_id] = (out[t.division_id] || 0) + num(t.target_amount);
  });
  return out;
}
