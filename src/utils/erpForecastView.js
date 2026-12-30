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

/**
 * How many months of history a chart shows (23 Dec 2026: "from 2021, all the
 * ERP data uploaded"): from the first month with sales in `actual` (Map
 * month → number) to data_through, at least `min`.
 */
export function historyBack(actual, dataThrough, min = 24) {
  const last = ym(dataThrough);
  let first = null;
  (actual ? [...actual.entries()] : []).forEach(([k, v]) => { if (num(v) !== 0 && k <= last && (!first || k < first)) first = k; });
  if (!first || !last) return min;
  const [fy, fm] = first.split('-').map(Number);
  const [ly, lm] = last.split('-').map(Number);
  return Math.max(min, (ly - fy) * 12 + (lm - fm) + 1);
}

/**
 * Sum of actual for the `n` months ending at `through` ("yyyy-MM"), and how many of them are loaded.
 * `isLoaded(month)`: is that ERP month uploaded? A loaded month with no sales counts, as 0 (a salesman
 * or division does not sell every month). Without it, only months with an entry count.
 */
export function actualWindow(actual, through, n = 12, isLoaded = null) {
  let total = 0; let months = 0;
  for (let i = 0; i < n; i += 1) {
    const k = addMonths(through, -i);
    if (actual.has(k)) { total += actual.get(k); months += 1; } else if (isLoaded && isLoaded(k)) months += 1;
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
    // A view with no back-test has no range: keep it null ("—"), never 0 – 0.
    const ranged = m.low != null && m.high != null;
    return {
      month,
      value,
      low: ranged ? Math.max(0, num(m.low)) : null,
      high: ranged ? num(m.high) : null,
      lastYear,
      actual: act,
      diff: act == null ? null : act - value,
      diffPct: act == null || !value ? null : (act - value) / value,
      inRange: act == null || !ranged ? null : act >= Math.max(0, num(m.low)) && act <= num(m.high),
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
      c = { key: k, name: l.customer_name, matched: l.match_status === 'matched', owner_id: l.owner_id || null, contact_id: l.contact_id || null,
        value: 0, qty: 0, groups: new Set(), statuses: new Map(), divisions: new Map() };
      m.set(k, c);
    }
    c.value += num(l.value); c.qty += num(l.qty); c.groups.add(l.product_group);
    if (!c.contact_id && l.contact_id) c.contact_id = l.contact_id;
    // the customer's status: the one carrying most of its value
    c.statuses.set(l.status, (c.statuses.get(l.status) || 0) + num(l.value));
    // its division: the one carrying most of its value (division follows the product group)
    const d = l.division_id || null;
    c.divisions.set(d, (c.divisions.get(d) || 0) + num(l.value));
  });
  return [...m.values()].map((c) => {
    const status = [...c.statuses.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const divs = [...c.divisions.entries()].sort((a, b) => b[1] - a[1]);
    return { key: c.key, name: c.name, matched: c.matched, owner_id: c.owner_id, contact_id: c.contact_id, division_id: divs[0]?.[0] ?? null, otherDivisions: divs.length - 1,
      value: c.value, qty: c.qty, groups: [...c.groups].sort(), status };
  }).sort((a, b) => b.value - a.value);
}

/** The company back-test error on value (share, e.g. 0.18), or null. */
export function companyError(backtest) {
  const b = (backtest || []).find((x) => x.level === 'company' && x.measure === 'value');
  return b && b.model_wape != null ? Number(b.model_wape) : null;
}

/* ── Phase A (21 Dec 2026): view filter, product groups and tons, history, chart, accuracy ── */

/**
 * The page's view: the whole company, one division, one manager's team or one salesman.
 * { level: 'company' } | { level: 'division', id } | { level: 'team', id } | { level: 'salesman', id }; id null = Unassigned.
 * Encoded in the selector as "company", "division:<id|none>", "team:<id|none>", "salesman:<id|none>".
 * A team view also needs teamOf (teamsOf below), added by the page. A region view (30 Dec 2026),
 * "region:<id|none>", needs regionOf (utils/erpRegions:regionsOf): customer key → region.
 */
export function parseView(v) {
  const s = String(v || 'company');
  if (s === 'company') return { level: 'company', id: null };
  const [level, raw] = s.split(':');
  if (level !== 'division' && level !== 'team' && level !== 'region' && level !== 'salesman') return { level: 'company', id: null };
  return { level, id: !raw || raw === 'none' ? null : raw };
}
export const viewKey = (view) => (view.level === 'company' ? 'company' : `${view.level}:${view.id || 'none'}`);

/** Does a row (with division_id / owner_id) belong to the view? */
export function inView(view, row) {
  if (!view || view.level === 'company') return true;
  const id = view.level === 'division' ? row.division_id
    : view.level === 'team' ? view.teamOf?.get(row.owner_id)
    : view.level === 'region' ? view.regionOf?.get(row.customer_key) : row.owner_id;
  return (id || null) === (view.id || null);
}

/**
 * Teams (28 Dec 2026, for JASCO Steels, which has no divisions): user id → the
 * manager whose team they are in (a manager is in their own team). People with no
 * manager above them are left out, so their customers show as Unassigned.
 */
export function teamsOf(users) {
  const byId = new Map((users || []).map((u) => [u.id, u]));
  const out = new Map();
  byId.forEach((u) => {
    let cur = u;
    for (let i = 0; cur && i < 12; i += 1) {
      if (cur.role === 'manager') { out.set(u.id, cur.id); return; }
      cur = byId.get(cur.supervisor_id);
    }
  });
  return out;
}

/**
 * Forecast by team: [{ id, value, qty }], largest first; Unassigned last. Empty when the
 * forecast sits under fewer than two managers (nothing to split). SAR of existing customers.
 */
export const teamTotals = (lines, teamOf) => totalsBy(lines, (l) => teamOf?.get(l.owner_id));
/** Forecast by region, in the same shape; empty when the company has no region view. */
export const regionTotals = (lines, regionOf) => (regionOf ? totalsBy(lines, (l) => regionOf.get(l.customer_key)) : []);
function totalsBy(lines, idOf) {
  const m = new Map();
  (lines || []).forEach((l) => {
    const id = idOf(l) || null;
    const e = m.get(id) || { id, value: 0, qty: 0 };
    e.value += num(l.value); e.qty += num(l.qty); m.set(id, e);
  });
  if ([...m.keys()].filter(Boolean).length < 2) return [];
  return [...m.values()].sort((a, b) => (!a.id) - (!b.id) || b.value - a.value);
}

/** The back-test row (value) of the view's level, or null. */
export function backtestFor(backtest, view) {
  return (backtest || []).find((b) => b.measure === 'value' && b.level === view.level
    && (view.level === 'company' || (b.level_id || null) === (view.id || null))) || null;
}

/** Forecast by month of some lines: [{ month, value, qty }] for the run's 12 months, in order. */
export function forecastByMonth(lines, next12) {
  const m = new Map((next12 || []).map((x) => [ym(x.month), { month: ym(x.month), value: 0, qty: 0 }]));
  (lines || []).forEach((l) => {
    const k = ym(l.target_month);
    if (!m.has(k)) m.set(k, { month: k, value: 0, qty: 0 });
    const e = m.get(k); e.value += num(l.value); e.qty += num(l.qty);
  });
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Range of a value with relative error r (never below 0); r null → no range. */
export const rangeWith = (value, r) => (r == null || !Number.isFinite(Number(r))
  ? { low: null, high: null } : { low: Math.max(0, value * (1 - Number(r))), high: value * (1 + Number(r)) });

/**
 * ERP history rows (forecast_source_months) → one row per month × customer × product group,
 * with the customer key the model uses (customer group code when a code has one, else the code)
 * and the division and salesman of the view rules:
 *   1. the run's own line for that customer × group (what the forecast used);
 *   2. else the customer's run lines for any group (salesman), division by the model's rule;
 *   3. else meta (the CRM customer's current owner / division) by the model's rule;
 *   4. else Unassigned.
 * attribute(key, group, contactId) is passed in so the page can use the model's divisionFor.
 */
export function historyRows(rows, attribute) {
  const groupOf = new Map();
  (rows || []).forEach((r) => {
    const g = r.customer_group_code && String(r.customer_group_code).trim();
    if (g) groupOf.set(String(r.customer_code), g);
  });
  const nameNet = new Map();
  const out = new Map();
  (rows || []).forEach((r) => {
    const code = String(r.customer_code);
    const key = groupOf.get(code) || code;
    const group = r.product_group || '(none)';
    const month = ym(r.month);
    const id = `${month}\u0001${key}\u0001${group}`;
    let e = out.get(id);
    if (!e) {
      e = { month, customer_key: key, product_group: group, qty: 0, net: 0, contact_id: null, owner_hint: null };
      out.set(id, e);
    }
    e.qty += num(r.quantity); e.net += num(r.net_amount);
    if (r.contact_id && !r.ignored) e.contact_id = r.contact_id;
    if (r.owner_id && !e.owner_hint) e.owner_hint = r.owner_id; // forecast_history_for_me (Phase B) gives the owner
    const n = nameNet.get(key) || { name: null, net: -Infinity };
    const by = num(r.name_net ?? r.net_amount); // name_net: the light history (one name per code)
    if (r.customer_name && by > n.net) nameNet.set(key, { name: r.customer_name, net: by });
  });
  return [...out.values()].map((e) => {
    const { owner_hint: hint, ...rest } = e;
    const a = attribute ? attribute(e.customer_key, e.product_group, e.contact_id, hint) : {};
    return { ...rest, customer_name: nameNet.get(e.customer_key)?.name || e.customer_key, division_id: a.division_id || null, owner_id: a.owner_id || null };
  });
}

/** Map "yyyy-MM" → { net, qty } of some history rows. */
export function historyByMonth(hist) {
  const m = new Map();
  (hist || []).forEach((h) => {
    const e = m.get(h.month) || { net: 0, qty: 0 };
    e.net += num(h.net); e.qty += num(h.qty); m.set(h.month, e);
  });
  return m;
}

/**
 * FLAT AVERAGES (23 Dec 2026, replacing the 12-month moving average the same
 * day): two flat lines, the monthly average of actual over the last `period`
 * months of history, drawn across those months, and the monthly average of
 * the forecast over the next `period` forecast months (as many as there are,
 * at most 12), drawn across those. The step between them is the forecast's
 * growth. Points carry `hist` (history month) and `fcValue` (the forecast
 * the average uses: the forecast, or on the model chart the model in use).
 * A history month with no actual yet (history still loading) gives no line.
 */
export const AVERAGE_PERIODS = ['year', 3, 6, 12, 24];
export function withFlatAverages(pts, period = 12) {
  if (period === 'year') return withYearlyAverages(pts);
  const hist = pts.filter((p) => p.hist);
  const fut = pts.filter((p) => !p.hist);
  const a = hist.slice(-period);
  const f = fut.slice(0, period);
  const mean = (xs) => (xs.length && xs.every((v) => v != null && Number.isFinite(Number(v))) ? xs.reduce((s, v) => s + Number(v), 0) / xs.length : null);
  const actualAvg = mean(a.map((p) => p.actual));
  const forecastAvg = mean(f.map((p) => p.fcValue));
  // 24 Dec 2026: steps every N months across the whole chart, not only the last N. History
  // blocks count back from data_through (the last block is the last N months, so the
  // summary figures are unchanged); forecast blocks count forward from its first month.
  const avgOf = new Map();
  for (let end = hist.length; end > 0; end -= period) {
    const blk = hist.slice(Math.max(0, end - period), end);
    const v = mean(blk.map((p) => p.actual));
    blk.forEach((p) => avgOf.set(`a${p.month}`, v));
  }
  for (let s = 0; s < fut.length; s += period) {
    const blk = fut.slice(s, s + period);
    const v = mean(blk.map((p) => p.fcValue));
    blk.forEach((p) => avgOf.set(`f${p.month}`, v));
  }
  return {
    mode: 'steps',
    points: pts.map((p) => ({ ...p, avgActual: p.hist ? (avgOf.get(`a${p.month}`) ?? null) : null,
      avgForecast: !p.hist ? (avgOf.get(`f${p.month}`) ?? null) : null })),
    actualAvg, forecastAvg, actualMonths: a.length, forecastMonths: f.length,
    change: actualAvg && forecastAvg != null ? forecastAvg / actualAvg - 1 : null,
  };
}

/**
 * PER-YEAR AVERAGES (23 Dec 2026, now the default): over the history, one flat
 * step per calendar year at that year's monthly average of actual (a year with
 * fewer months on file averages the months it has); over the forecast, one
 * flat line at the forecast's monthly average. change = forecast average
 * against the last 12 months of actual (the same comparison as the page's
 * Change card).
 */
export function withYearlyAverages(pts) {
  const hist = pts.filter((p) => p.hist);
  const fut = pts.filter((p) => !p.hist);
  const ok = (v) => v != null && Number.isFinite(Number(v));
  const byYear = new Map();
  hist.forEach((p) => { const y = String(p.month).slice(0, 4); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(p.actual); });
  const years = [...byYear.entries()].map(([year, vs]) => ({
    year, months: vs.length, avg: vs.length && vs.every(ok) ? vs.reduce((s, v) => s + Number(v), 0) / vs.length : null,
  }));
  const yAvg = new Map(years.map((y) => [y.year, y.avg]));
  const fv = fut.map((p) => p.fcValue);
  const forecastAvg = fv.length && fv.every(ok) ? fv.reduce((s, v) => s + Number(v), 0) / fv.length : null;
  const l12 = hist.slice(-12).map((p) => p.actual);
  const last12Avg = l12.length && l12.every(ok) ? l12.reduce((s, v) => s + Number(v), 0) / l12.length : null;
  return {
    mode: 'year',
    points: pts.map((p) => ({ ...p,
      avgActual: p.hist ? (yAvg.get(String(p.month).slice(0, 4)) ?? null) : null,
      avgForecast: !p.hist && forecastAvg != null ? forecastAvg : null })),
    years, forecastAvg, forecastMonths: fut.length, actualAvg: last12Avg, actualMonths: l12.length,
    change: last12Avg && forecastAvg != null ? forecastAvg / last12Avg - 1 : null,
  };
}

/**
 * Chart points: `back` months of actual ending at data_through, then the forecast months with range.
 * actual: Map month → number. forecast: [{ month, value, low, high }].
 */
export function chartPoints(actual, forecast, dataThrough, back = 24) {
  const last = ym(dataThrough);
  const pts = [];
  for (let i = back - 1; i >= 0; i -= 1) {
    const k = addMonths(last, -i);
    // a month with no sales up to the data end is 0, not a gap (22 Dec 2026); nothing at all while history loads
    pts.push({ month: k, hist: true, actual: actual.has(k) ? actual.get(k) : (actual.size ? 0 : null), forecast: null, range: null });
  }
  // join the two lines at the last actual month
  if (pts.length && pts[pts.length - 1].actual != null) pts[pts.length - 1].forecast = pts[pts.length - 1].actual;
  (forecast || []).forEach((f) => {
    const lo = f.low == null ? null : Math.max(0, num(f.low));
    pts.push({ month: ym(f.month), hist: false, actual: actual.has(ym(f.month)) ? actual.get(ym(f.month)) : null, forecast: num(f.value),
      fcValue: num(f.value), range: lo == null || f.high == null ? null : [lo, num(f.high)] });
  });
  return pts;
}

/**
 * Product groups of some lines, with last-12-month actual from history: SAR and tons.
 * [{ group, value, qty, lastValue, lastQty, months: Map month → {value, qty} }], largest first.
 */
export function groupRows(lines, hist, dataThrough) {
  const last = ym(dataThrough);
  const from = addMonths(last, -11);
  const m = new Map();
  const get = (g) => {
    if (!m.has(g)) m.set(g, { group: g, value: 0, qty: 0, lastValue: 0, lastQty: 0, months: new Map() });
    return m.get(g);
  };
  (lines || []).forEach((l) => {
    const e = get(l.product_group || '(none)');
    e.value += num(l.value); e.qty += num(l.qty);
    const k = ym(l.target_month);
    const mm = e.months.get(k) || { value: 0, qty: 0 };
    mm.value += num(l.value); mm.qty += num(l.qty); e.months.set(k, mm);
  });
  (hist || []).forEach((h) => {
    if (h.month < from || h.month > last) return;
    const e = get(h.product_group || '(none)');
    e.lastValue += num(h.net); e.lastQty += num(h.qty);
  });
  return [...m.values()].filter((e) => e.value || e.qty || e.lastValue || e.lastQty).sort((a, b) => b.value - a.value || b.lastValue - a.lastValue);
}

/**
 * Accuracy of a back-test row (stored months: [{ month, actual, model, bench }]):
 * monthly error (stored WAPE), error by 3-month block (ending at the last back-test month),
 * error on the whole 12-month total, and bias. Errors are shares of actual.
 */
export function accuracyOf(bt) {
  if (!bt) return null;
  const months = (Array.isArray(bt.months) ? bt.months : []).map((x) => ({ month: ym(x.month), actual: num(x.actual), model: num(x.model), bench: num(x.bench) }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const quarters = [];
  for (let end = months.length; end >= 3; end -= 3) {
    const part = months.slice(end - 3, end);
    const a = part.reduce((s, x) => s + x.actual, 0);
    const f = part.reduce((s, x) => s + x.model, 0);
    const b = part.reduce((s, x) => s + x.bench, 0);
    quarters.unshift({ from: part[0].month, to: part[2].month, actual: a, model: f, bench: b, error: a ? Math.abs(a - f) / a : null, benchError: a ? Math.abs(a - b) / a : null });
  }
  const qa = quarters.reduce((s, q) => s + q.actual, 0);
  const quarterWape = qa ? quarters.reduce((s, q) => s + Math.abs(q.actual - q.model), 0) / qa : null;
  const quarterBench = qa ? quarters.reduce((s, q) => s + Math.abs(q.actual - q.bench), 0) / qa : null;
  const A = months.reduce((s, x) => s + x.actual, 0);
  const F = months.reduce((s, x) => s + x.model, 0);
  return {
    monthly: bt.model_wape == null ? null : num(bt.model_wape),
    monthlyBench: bt.bench_wape == null ? null : num(bt.bench_wape),
    quarterly: quarterWape,
    quarterlyBench: quarterBench,
    year: A ? Math.abs(A - F) / A : null,
    bias: bt.model_bias == null ? (A ? (A - F) / A : null) : num(bt.model_bias),
    months,
    quarters,
  };
}

/** One customer: its forecast by product group and month, and its history by group and month. */
export function customerDetail(key, lines, hist, dataThrough, back = 24) {
  const last = ym(dataThrough);
  const from = addMonths(last, -(back - 1));
  const own = (lines || []).filter((l) => l.customer_key === key);
  const past = (hist || []).filter((h) => h.customer_key === key && h.month >= from && h.month <= last);
  const groups = new Map();
  const g = (name) => {
    if (!groups.has(name)) groups.set(name, { group: name, next: new Map(), past: new Map(), value: 0, qty: 0, lastValue: 0, lastQty: 0, status: null });
    return groups.get(name);
  };
  own.forEach((l) => {
    const e = g(l.product_group || '(none)');
    e.next.set(ym(l.target_month), { value: num(l.value), qty: num(l.qty) });
    e.value += num(l.value); e.qty += num(l.qty); e.status = l.status;
  });
  const from12 = addMonths(last, -11);
  past.forEach((h) => {
    const e = g(h.product_group || '(none)');
    const cur = e.past.get(h.month) || { value: 0, qty: 0 };
    cur.value += num(h.net); cur.qty += num(h.qty); e.past.set(h.month, cur);
    if (h.month >= from12) { e.lastValue += num(h.net); e.lastQty += num(h.qty); }
  });
  const actual = new Map();
  past.forEach((h) => actual.set(h.month, (actual.get(h.month) || 0) + num(h.net)));
  const fc = forecastByMonth(own, []);
  return { groups: [...groups.values()].sort((a, b) => b.value - a.value || b.lastValue - a.lastValue), actual, forecast: fc };
}

/** Tons by product group by month (for production): rows per month, one column per group. */
export function tonsByGroupMonth(lines) {
  const groups = [...new Set((lines || []).map((l) => l.product_group || '(none)'))].sort();
  const m = new Map();
  (lines || []).forEach((l) => {
    const k = ym(l.target_month);
    if (!m.has(k)) m.set(k, Object.fromEntries(groups.map((g) => [g, 0])));
    m.get(k)[l.product_group || '(none)'] += num(l.qty);
  });
  return { groups, rows: [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, v]) => ({ month, ...v })) };
}

/* ── New customers line (22 Dec 2026) ── */

/**
 * The run's new customers estimate (summary.new_customers, see utils/forecastSimple:newCustomersEstimate)
 * for a view, by month, less the new business the salesmen have named in the lines shown
 * (approved "New business" adjustments, match_status 'new'), so a named new customer is
 * never counted twice. The company view takes all of it, a division its share; a salesman
 * view, or a scoped user, none (new customers have no owner yet). null = nothing to show.
 * → { months: [{ month, estimate, named, value, low, high }], estimate, named, value, low, high }
 */
export function newCustomersFor(nc, view, lines, scoped = false) {
  if (!nc || !Array.isArray(nc.next12) || scoped || !view || ['salesman', 'team', 'region'].includes(view.level)) return null;
  const share = view.level === 'company' ? 1
    : num((nc.by_division || []).find((d) => (d.division_id || null) === (view.id || null))?.share);
  if (!(share > 0)) return null;
  const named = new Map();
  (lines || []).forEach((l) => {
    if (l.match_status !== 'new') return;
    const k = ym(l.target_month);
    named.set(k, (named.get(k) || 0) + num(l.value));
  });
  const months = nc.next12.map((m) => {
    const month = ym(m.month);
    const estimate = num(m.value) * share;
    const nm = named.get(month) || 0;
    const value = Math.max(0, estimate - nm);
    const k = estimate > 0 ? value / estimate : 0;
    return { month, estimate, named: nm, value, low: num(m.low) * share * k, high: num(m.high) * share * k };
  });
  const sum = (f) => months.reduce((a, m) => a + m[f], 0);
  return { months, estimate: sum('estimate'), named: sum('named'), value: sum('value'), low: sum('low'), high: sum('high') };
}

/** Forecast months [{ month, value, low, high, qty }] with the new customers line added (value and range). */
export function withNewCustomers(fcMonths, ncv) {
  if (!ncv) return fcMonths;
  const by = new Map(ncv.months.map((m) => [m.month, m]));
  return (fcMonths || []).map((m) => {
    const n = by.get(m.month);
    if (!n) return { ...m, existing: m.value, newCustomers: 0 };
    return {
      ...m,
      existing: m.value,
      newCustomers: n.value,
      value: num(m.value) + n.value,
      low: m.low == null ? null : num(m.low) + n.low,
      high: m.high == null ? null : num(m.high) + n.high,
    };
  });
}

/* ── Phase C (22 Dec 2026): a model per customer × product group ── */

export const LINE_MODEL_KEYS = ['current', 'runrate', 'croston', 'lastyear'];

/**
 * The model choice of one customer × product group, from the run's lines (Phase C columns):
 * its pattern, suggested model, each model's error and each model's 12 months.
 * null when the run has no Phase C data (made before it, or the columns are not there).
 * → { pattern, suggested, errors, models: { [model]: { months: [{ month, qty, value }], qty, value } } }
 */
export function modelChoices(lines, key, group, months) {
  const own = (lines || []).filter((l) => l.customer_key === key && (l.product_group || '(none)') === group);
  const withC = own.find((l) => l.pattern || l.alt);
  if (!withC) return null;
  const by = new Map(own.map((l) => [ym(l.target_month), l]));
  const models = {};
  LINE_MODEL_KEYS.forEach((k) => {
    const ms = (months || []).map((m) => {
      const l = by.get(m);
      if (!l) return { month: m, qty: 0, value: 0 };
      // Runs from 22 Dec 2026 keep every model in alt (the line itself is its suggested model);
      // older Phase C runs keep the simple model in qty/value and only the others in alt.
      if (k === 'current' && !(l.alt && l.alt.current)) return { month: m, qty: num(l.qty), value: num(l.value) };
      const a = l.alt && l.alt[k];
      return { month: m, qty: num(a?.qty), value: num(a?.value) };
    });
    models[k] = { months: ms, qty: ms.reduce((s, x) => s + x.qty, 0), value: ms.reduce((s, x) => s + x.value, 0) };
  });
  const suggested = withC.suggested_model || 'current';
  const used = withC.alt && withC.alt.current ? suggested : 'current';
  return { pattern: withC.pattern || null, suggested, used, errors: withC.model_errors || {}, models };
}

/**
 * A 'change' adjustment's figures for switching a line to another model:
 * { model_qty, model_value, new_qty, new_value, months } — the same shape forecastAdjust.planChange gives.
 */
export function modelPlan(choice, model) {
  if (!choice || !choice.models[model]) return null;
  const cur = choice.models[choice.used || 'current'];
  const m = choice.models[model];
  return {
    model_qty: cur.qty, model_value: cur.value,
    new_qty: Math.max(0, m.qty), new_value: Math.max(0, m.value),
    months: m.months.map((x) => ({ month: x.month, qty: Math.round(Math.max(0, x.qty) * 1000) / 1000, value: Math.round(Math.max(0, x.value) * 100) / 100 })),
  };
}

/** Chart points for one line: `back` months of actual (Map month → value), then each model's forecast. */
export function modelChartPoints(actual, choice, dataThrough, back = 24) {
  const last = ym(dataThrough);
  const pts = [];
  for (let i = back - 1; i >= 0; i -= 1) {
    const k = addMonths(last, -i);
    pts.push({ month: k, hist: true, actual: actual.has(k) ? actual.get(k) : 0 });
  }
  if (!choice) return pts;
  const n = choice.models.current.months.length;
  for (let j = 0; j < n; j += 1) {
    const p = { month: choice.models.current.months[j].month, hist: false, actual: null };
    LINE_MODEL_KEYS.forEach((k) => { p[k] = choice.models[k].months[j].value; });
    pts.push(p);
  }
  // join each model line to the last actual month
  if (back > 0) LINE_MODEL_KEYS.forEach((k) => { pts[back - 1][k] = pts[back - 1].actual; });
  // the forecast average follows the model in the forecast now
  const used = choice.used || 'current';
  pts.forEach((p) => { if (!p.hist) p.fcValue = p[used]; });
  return pts;
}
