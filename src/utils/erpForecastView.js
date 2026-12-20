/**
 * FORECAST PAGE — the ERP forecast (session C, 20 Dec 2026). The forecast is
 * the ERP (SAP) monthly sales upload only; CRM deals are not added. Pure
 * helpers for the page's ERP view (pages/forecast/components/ErpForecastView).
 *
 * Which run: the latest LOCKED run is the official one. With none locked yet,
 * the latest preview is shown, marked as a preview.
 *
 * Actual: ERP net sales of the month (without VAT, internal sales left out) from
 * every batch that is not rejected (erp_batch_months). The forecast leaves out
 * the ignored ERP customer codes, so actual can run slightly above it; the run
 * records how much (summary.ignored_net_last12) and the page says so.
 */

const ym = (d) => (d ? String(d).slice(0, 7) : null);
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

/** Add `n` months to "yyyy-MM". */
export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** { run, newerPreview }: the latest locked run, else the latest preview. */
export function pickRun(runs) {
  const list = [...(runs || [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const locked = list.find((r) => r.status === 'locked') || null;
  if (!locked) return { run: list[0] || null, newerPreview: null };
  const newer = list.find((r) => r.status !== 'locked' && String(r.created_at) > String(locked.created_at)) || null;
  return { run: locked, newerPreview: newer };
}

/** Map "yyyy-MM" → net sales, from the month rows of every batch not rejected. */
export function actualByMonth(batchMonthLists) {
  const m = new Map();
  (batchMonthLists || []).forEach((rows) => (rows || []).forEach((r) => {
    const k = ym(r.month);
    if (k) m.set(k, (m.get(k) || 0) + num(r.export_net));
  }));
  return m;
}

/** Sum of actual for the `n` months ending at `through` ("yyyy-MM"), and how many of them have data. */
export function actualWindow(actual, through, n = 12) {
  let total = 0; let months = 0;
  for (let i = 0; i < n; i += 1) {
    const k = addMonths(through, -i);
    if (actual.has(k)) { total += actual.get(k); months += 1; }
  }
  return { total, months };
}

/**
 * One row per forecast month: forecast, likely range, same month last year,
 * and — once that month has been uploaded — actual and the difference.
 * A month counts as uploaded only when it is after the run's data and has ERP sales.
 */
export function monthRows(next12, actual, dataThrough) {
  const last = ym(dataThrough);
  return (next12 || []).map((m) => {
    const month = ym(m.month);
    const lastYear = actual.has(addMonths(month, -12)) ? actual.get(addMonths(month, -12)) : null;
    const has = month > last && actual.has(month);
    const act = has ? actual.get(month) : null;
    const value = num(m.value);
    return {
      month,
      value,
      low: Math.max(0, num(m.low)),
      high: num(m.high),
      lastYear,
      actual: act,
      diff: act == null ? null : act - value,
      diffPct: act == null || !value ? null : (act - value) / value,
      inRange: act == null ? null : act >= Math.max(0, num(m.low)) && act <= num(m.high),
    };
  });
}

/** Totals over the months that have an actual: forecast, actual, difference. null when none. */
export function soFar(rows) {
  const done = (rows || []).filter((r) => r.actual != null);
  if (!done.length) return null;
  const value = done.reduce((a, r) => a + r.value, 0);
  const act = done.reduce((a, r) => a + r.actual, 0);
  return { months: done.length, value, actual: act, diff: act - value, diffPct: value ? (act - value) / value : null };
}

/** Customers by next-12-months value, largest first: one row per customer (all product groups). */
export function customerRows(lines) {
  const m = new Map();
  (lines || []).forEach((l) => {
    const k = l.customer_key;
    let c = m.get(k);
    if (!c) {
      c = { key: k, name: l.customer_name, matched: l.match_status === 'matched', owner_id: l.owner_id || null,
        value: 0, qty: 0, groups: new Set(), statuses: new Map(), divisions: new Map() };
      m.set(k, c);
    }
    c.value += num(l.value); c.qty += num(l.qty); c.groups.add(l.product_group);
    // the customer's status: the one carrying most of its value
    c.statuses.set(l.status, (c.statuses.get(l.status) || 0) + num(l.value));
    // its division: the one carrying most of its value (division follows the product group)
    const d = l.division_id || null;
    c.divisions.set(d, (c.divisions.get(d) || 0) + num(l.value));
  });
  return [...m.values()].map((c) => {
    const status = [...c.statuses.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const divs = [...c.divisions.entries()].sort((a, b) => b[1] - a[1]);
    return { key: c.key, name: c.name, matched: c.matched, owner_id: c.owner_id, division_id: divs[0]?.[0] ?? null, otherDivisions: divs.length - 1,
      value: c.value, qty: c.qty, groups: [...c.groups].sort(), status };
  }).sort((a, b) => b.value - a.value);
}

/** The company back-test error on value (share, e.g. 0.18), or null. */
export function companyError(backtest) {
  const b = (backtest || []).find((x) => x.level === 'company' && x.measure === 'value');
  return b && b.model_wape != null ? Number(b.model_wape) : null;
}
