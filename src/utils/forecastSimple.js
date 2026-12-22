/**
 * BLIND FORECAST, PHASE 1 — THE SIMPLE MODEL ('simple_v1', session 51).
 *
 * Pure functions: no database, no React. services/forecastSimpleService.js
 * reads the inputs (migrations/forecast_phase1.sql read functions), calls
 * runSimpleForecast and saves what it returns.
 *
 * Per company, per CUSTOMER × PRODUCT GROUP, quantity first:
 *   Expected qty (month m) = Base level × Month factor(m) × Trend × Status factor
 *   Expected value         = Expected qty × price
 *
 * CUSTOMER = the ERP customer group code when the line has one, else the ERP
 * customer code (codes of one group are merged). Codes marked IGNORED on the
 * Match customers screen are left out entirely. Unmatched codes are forecast
 * too, under their ERP code and name, marked match_status 'not_matched'.
 *
 * Every rule below is the session-51 brief, in the order it gives them. Where
 * the brief leaves a detail open, the choice is written next to the code and
 * listed in METHOD_NOTES (shown on the screen and stored with the run).
 */

export const MODEL = 'simple_v1';
// Revision inside simple_v1, kept in the run's summary (the model column only allows 'simple_v1').
// Session 51b: ranges floored at 0; division by customer → product group → owner → Unassigned.
export const MODEL_REV = '51b';
export const ONE_OFF_CAP = 3;            // a month above 3× the average order month counts at 3×
export const FACTOR_MONTHS = 36;         // month factors from up to 36 months
export const GROUP_FACTOR_MIN_MONTHS = 24;
export const TREND_MIN = 0.7;
export const TREND_MAX = 1.3;
export const STATUS = {
  active: { factor: 1, label: 'Active' },
  at_risk: { factor: 0.5, label: 'At risk' },
  lapsed: { factor: 0.1, label: 'Lapsed' },
  lost: { factor: 0, label: 'Lost' },
  sparse: { factor: 1, label: 'Sparse' },
};
export const STATUS_RECENT_MIN_GAPS = 2; // the usual gap uses the last 12 months' gaps when there are at least 2
export const STATUS_AT_RISK_MIN_DAYS = 60;  // never At risk within 60 days of the last order
export const STATUS_LAPSED_MIN_DAYS = 120;  // never Lapsed within 120 days of the last order
export const HORIZON = 12;
export const BACKTEST_MONTHS = 12;
export const RANGE_PERCENTILE = 0.8;
export const NEW_CUSTOMER_YEARS = 3;     // the new customers line: average of the last 3 years

export const METHOD_NOTES = [
  'Quantities of different units inside one product group are added as they are (quantity first, as the brief says).',
  'Month factors are worked out on capped quantities, leaving out supply-flagged months (company-wide flags for the company factor; company-wide and that group\'s flags for a group factor).',
  'Base level counts every month of the last 12 as a month, with no order = 0, except supply-flagged months, which are left out.',
  'Trend compares the season-adjusted sum of the last 6 months with the same 6 months a year earlier; a month flagged in either half drops out of both.',
  'Status uses distinct invoice days (invoices only) across all of the customer\'s product groups; the gap is measured to the end of the last month with data.',
  'The usual ordering gap is the median of the gaps ending in the last 12 months (how the customer buys now); with fewer than 2 such gaps, the median of every gap in the history.',
  'Minimum days: a customer is never At risk within 60 days of its last order, nor Lapsed within 120 days, whatever its usual gap (for customers who buy in bursts).',
  'A price list unit that is blank matches any unit of that material.',
  'A product group\'s price for a customer uses its own material mix of the last 12 months; with no purchase in 12 months, its whole history; with none, the company mix of that group.',
  'ERP fallback price = net amount ÷ quantity of the material over its last 3 months with invoices (credit notes included in those months).',
  'Back-test WAPE and bias are measured on each level\'s monthly totals (company, each division, each salesman), one month ahead, over the last 12 complete months.',
  'The likely range of a customer line uses its salesman\'s value error (Unassigned when it has none); company, division and salesman totals use their own error applied to their own total, never a sum of line ranges.',
  'A likely range never goes below 0: low = the larger of 0 and value × (1 − error).',
  'Customer × product groups with nothing forecast in any of the 12 months are not stored.',
  'Division of a customer × product group: the customer\'s division (an export customer → Export); else the product group\'s division from the company\'s list; else the owner\'s primary division; else Unassigned. The back-test uses the same rule.',
  'The ERP tables hold no customer master salesman: unmatched customers are "Unassigned" as salesman.',
  'New customers line: customers whose first ERP sale falls inside a 12-month window, and what they bought in that window, for each of the last 3 windows ending at the last month with data (a window needs 12 months of history before it). The line is their average, spread over the months as it fell in those windows, and split by division the same way; its range is the lowest to the highest of those years.',
];

// ── months as integers ─────────────────────────────────────────────────────────
export const monthIdx = (d) => {
  const s = String(d || '');
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  return y * 12 + (m - 1);
};
export const idxToMonth = (i) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`;
export const calMonth = (i) => (i % 12) + 1;
const dayNumber = (d) => Math.floor(Date.UTC(Number(String(d).slice(0, 4)), Number(String(d).slice(5, 7)) - 1, Number(String(d).slice(8, 10))) / 86400000);
const firstDayOf = (i) => dayNumber(idxToMonth(i));

const num = (x) => (x == null || x === '' ? 0 : Number(x) || 0);
const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
/** Percentile with linear interpolation between closest ranks (p in 0..1). */
export const percentile = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const r = (s.length - 1) * p;
  const lo = Math.floor(r);
  const hi = Math.ceil(r);
  return s[lo] + (s[hi] - s[lo]) * (r - lo);
};
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Likely range of a value with a relative error r: { low ≥ 0, high }. No error → null range. */
export const rangeOf = (value, r) => (r == null || !Number.isFinite(Number(r))
  ? { low: null, high: null }
  : { low: Math.max(0, value * (1 - r)), high: value * (1 + r) });

/**
 * Division of one customer × product group (session 51b), in this order:
 *   1. the customer's division (customer_division_for: export → Export, else its own)
 *   2. the product group's division from the company's list
 *   3. the owner's primary division
 *   4. Unassigned (null)
 * groupDivisions: Map product_group → { id, name }; ownerDivisions: Map owner_id → { id, name }.
 */
export function divisionFor(k, group, groupDivisions, ownerDivisions) {
  if (k.divisionId) return { id: k.divisionId, name: k.divisionName || null, source: 'customer' };
  const g = groupDivisions && groupDivisions.get(String(group || '').trim());
  if (g && g.id) return { id: g.id, name: g.name || null, source: 'group' };
  const ownerId = k.ownerId || k.inactiveOwnerId || null;
  const o = ownerId && ownerDivisions ? ownerDivisions.get(ownerId) : null;
  if (o && o.id) return { id: o.id, name: o.name || null, source: 'owner' };
  return { id: null, name: null, source: 'none' };
}

const toMap = (x) => (x instanceof Map ? x : new Map(Object.entries(x || {})));

/**
 * Totals of a run's lines by division and by salesman, each with the likely
 * range of ITS OWN back-test error applied to ITS OWN total (never a sum of the
 * lines' ranges). backtest: rows with level, level_id, measure, p80_abs_error.
 */
export function levelTotals(lines, backtest) {
  const p80 = new Map((backtest || []).filter((b) => b.measure === 'value').map((b) => [`${b.level}|${b.level_id || ''}`, b.p80_abs_error]));
  const agg = new Map();
  (lines || []).forEach((l) => {
    [['division', l.division_id], ['salesman', l.owner_id]].forEach(([lv, id]) => {
      const k = `${lv}|${id || ''}`;
      const e = agg.get(k) || { level: lv, id: id || null, qty: 0, value: 0 };
      e.qty += Number(l.qty) || 0; e.value += Number(l.value) || 0; agg.set(k, e);
    });
  });
  return [...agg.entries()].map(([k, e]) => {
    const r = p80.has(k) && p80.get(k) != null ? Number(p80.get(k)) : null;
    return { ...e, r, ...rangeOf(e.value, r) };
  }).sort((a, b) => (a.level === b.level ? b.value - a.value : a.level === 'division' ? -1 : 1));
}

/**
 * NEW CUSTOMERS LINE (22 Dec 2026). The model forecasts only customers who have
 * bought before; this estimates what customers who have not bought yet will bring.
 * For each of the last `years` 12-month windows ending at D (newest first; a window
 * counts only with 12 months of history before it): the customers whose first sale
 * is inside the window, and their net sales inside it. The estimate is the average
 * of those windows, by month of the window (month 1 = first month after the data),
 * and by division (the model's own division rule). Range: lowest to highest window.
 * kg: indexHistory().kg; levelOf(k, group) → { division }; c = first forecast month.
 * → null, or { method, years: [...], value, low, high, next12: [{ month, value, low, high }],
 *              by_division: [{ division_id, value, share }] }
 */
export function newCustomersEstimate({ kg, keys, levelOf, D, minIdx, years = NEW_CUSTOMER_YEARS }) {
  const first = new Map();
  kg.forEach((s) => s.months.forEach((v, i) => {
    if ((num(v.qty) || num(v.net)) && (!first.has(s.key) || i < first.get(s.key))) first.set(s.key, i);
  }));
  const wins = [];
  for (let y = 1; y <= years; y += 1) {
    const from = D - 12 * y + 1;
    if (from - minIdx < 12) break;
    wins.push({ from, to: from + 11, months: Array(12).fill(0), value: 0, div: new Map(), keys: new Set() });
  }
  if (!wins.length) return null;
  kg.forEach((s) => {
    const f = first.get(s.key);
    if (f == null) return;
    const w = wins.find((x) => f >= x.from && f <= x.to);
    if (!w) return;
    const div = levelOf(keys.get(s.key), s.group).division || null;
    s.months.forEach((v, i) => {
      if (i < w.from || i > w.to) return;
      const n = num(v.net);
      w.months[i - w.from] += n; w.value += n;
      w.div.set(div, (w.div.get(div) || 0) + n);
      w.keys.add(s.key);
    });
  });
  const value = wins.reduce((a, w) => a + w.value, 0) / wins.length;
  if (!(value > 0)) return null;
  const lowY = Math.max(0, Math.min(...wins.map((w) => w.value)));
  const highY = Math.max(...wins.map((w) => w.value));
  const r0 = (x) => Math.round(x);
  const next12 = Array.from({ length: 12 }, (_, o) => {
    const v = Math.max(0, wins.reduce((a, w) => a + w.months[o], 0) / wins.length);
    return { month: idxToMonth(D + 1 + o).slice(0, 7), value: r0(v), low: r0(v * (lowY / value)), high: r0(v * (highY / value)) };
  });
  const divAll = new Map();
  wins.forEach((w) => w.div.forEach((n, d) => divAll.set(d, (divAll.get(d) || 0) + n)));
  const divSum = [...divAll.values()].reduce((a, n) => a + Math.max(0, n), 0);
  const by_division = [...divAll.entries()].filter(([, n]) => n > 0)
    .map(([d, n]) => ({ division_id: d, share: Math.round((n / divSum) * 10000) / 10000, value: r0(value * (n / divSum)) }))
    .sort((a, b) => b.value - a.value);
  return {
    method: `avg_${wins.length}y`,
    years: wins.map((w) => ({ from: idxToMonth(w.from).slice(0, 7), to: idxToMonth(w.to).slice(0, 7), value: r0(w.value), customers: w.keys.size })),
    value: r0(value),
    low: r0(lowY),
    high: r0(highY),
    next12,
    by_division,
  };
}

// ── 1. customers: codes → customer keys ─────────────────────────────────────────
function buildCustomers(rows, meta) {
  const byCode = new Map();
  rows.forEach((r) => {
    const code = String(r.customer_code);
    let c = byCode.get(code);
    if (!c) { c = { code, name: null, group: null, contact: null, net: 0 }; byCode.set(code, c); }
    if (r.customer_name) c.name = r.customer_name;
    if (r.customer_group_code && String(r.customer_group_code).trim()) c.group = String(r.customer_group_code).trim();
    if (r.contact_id) c.contact = r.contact_id;
    c.net += num(r.net_amount);
  });
  const metaById = new Map((meta || []).map((m) => [m.contact_id, m]));
  const keys = new Map();
  byCode.forEach((c) => {
    const key = c.group || c.code;
    let k = keys.get(key);
    if (!k) { k = { key, codes: [], name: null, nameNet: -Infinity, contact: null, contactNet: -Infinity, anyMatched: false }; keys.set(key, k); }
    k.codes.push(c.code);
    if (c.net > k.nameNet && c.name) { k.name = c.name; k.nameNet = c.net; }
    if (c.contact && c.net > k.contactNet) { k.contact = c.contact; k.contactNet = c.net; }
    if (c.contact) k.anyMatched = true;
  });
  const codeToKey = new Map();
  keys.forEach((k) => {
    k.codes.forEach((code) => codeToKey.set(code, k.key));
    k.matchStatus = k.anyMatched ? 'matched' : 'not_matched';
    const m = k.contact ? metaById.get(k.contact) : null;
    if (m?.customer_name) k.crmName = m.customer_name;
    // OWNER: the CRM customer's CURRENT owner when matched and active — never the
    // salesman on old invoice lines.
    if (k.matchStatus !== 'matched') { k.ownerId = null; k.ownerNote = 'not_matched'; }
    else if (!m || !m.owner_id) { k.ownerId = null; k.ownerNote = 'no_owner'; }
    else if (!m.owner_active) { k.ownerId = null; k.ownerNote = 'inactive_owner'; k.inactiveOwnerId = m.owner_id; }
    else { k.ownerId = m.owner_id; k.ownerNote = null; k.ownerName = m.owner_name; }
    // DIVISION: customer_division_for (export → Export; else the customer's own).
    k.divisionId = (k.matchStatus === 'matched' && m?.division_id) || null;
    k.divisionName = (k.divisionId && m?.division_name) || null;
    k.lostAt = (k.matchStatus === 'matched' && m?.lost_at) || null;
  });
  return { keys, codeToKey };
}

// ── 2. the history, indexed ─────────────────────────────────────────────────────
function indexHistory(rows, codeToKey) {
  const kg = new Map();          // key|group → { key, group, months: Map(idx → {qty, net}), mats: Map(mat|unit → Map(idx → qty)) }
  const matHist = new Map();     // mat|unit → Map(idx → {qty, net})
  const groupMix = new Map();    // group → Map(mat|unit → Map(idx → qty))
  let minIdx = Infinity;
  let maxIdx = -Infinity;
  rows.forEach((r) => {
    const i = monthIdx(r.month);
    minIdx = Math.min(minIdx, i); maxIdx = Math.max(maxIdx, i);
    const key = codeToKey.get(String(r.customer_code));
    const group = r.product_group || '(none)';
    const id = `${key}\u0001${group}`;
    let s = kg.get(id);
    if (!s) { s = { id, key, group, months: new Map(), mats: new Map() }; kg.set(id, s); }
    const q = num(r.quantity);
    const n = num(r.net_amount);
    const cur = s.months.get(i) || { qty: 0, net: 0 };
    cur.qty += q; cur.net += n; s.months.set(i, cur);
    const mk = `${r.material_code}\u0001${r.unit || ''}`;
    if (!s.mats.has(mk)) s.mats.set(mk, new Map());
    s.mats.get(mk).set(i, (s.mats.get(mk).get(i) || 0) + q);
    if (!matHist.has(mk)) matHist.set(mk, new Map());
    const mh = matHist.get(mk).get(i) || { qty: 0, net: 0 };
    mh.qty += q; mh.net += n; matHist.get(mk).set(i, mh);
    if (!groupMix.has(group)) groupMix.set(group, new Map());
    const gm = groupMix.get(group);
    if (!gm.has(mk)) gm.set(mk, new Map());
    gm.get(mk).set(i, (gm.get(mk).get(i) || 0) + q);
  });
  return { kg, matHist, groupMix, minIdx, maxIdx };
}

function flagIndex(flags) {
  const company = new Set();
  const byGroup = new Map();
  (flags || []).forEach((f) => {
    const i = monthIdx(f.month);
    const g = f.product_group && String(f.product_group).trim();
    if (!g) company.add(i);
    else { if (!byGroup.has(g)) byGroup.set(g, new Set()); byGroup.get(g).add(i); }
  });
  return {
    company: (i) => company.has(i),
    group: (g, i) => company.has(i) || !!byGroup.get(g)?.has(i),
  };
}

// ── prices ───────────────────────────────────────────────────────────────────────
function priceIndex(prices) {
  const m = new Map();         // material → [{unit, price, from}] newest first
  (prices || []).forEach((p) => {
    const mat = String(p.material_code).trim();
    if (!m.has(mat)) m.set(mat, []);
    m.get(mat).push({ unit: p.unit ? String(p.unit).trim() : '', price: num(p.unit_price), from: dayNumber(p.valid_from) });
  });
  m.forEach((arr) => arr.sort((a, b) => b.from - a.from));
  /** List price of a material / unit for the month starting at idx, or null. */
  return (mat, unit, idx) => {
    const arr = m.get(mat);
    if (!arr) return null;
    const day = firstDayOf(idx);
    const hit = arr.find((p) => p.from <= day && (p.unit === '' || p.unit === (unit || '')));
    return hit ? hit.price : null;
  };
}

// ── the model at one cut-off ──────────────────────────────────────────────────────
/**
 * The model as it stands at cut-off month `c` (uses only months < c).
 * Returns per key|group: { base, trend, factorOf(idx), capped } plus statuses,
 * the factor tables and a price function.
 */
function modelAt(c, ctx) {
  const { hist, flags, ordersByKey, keys, listPrice } = ctx;
  const winStart = Math.max(c - FACTOR_MONTHS, hist.minIdx);

  // One-off cap per customer × group, over its whole history before c.
  const capped = new Map();
  hist.kg.forEach((s) => {
    const vals = [];
    s.months.forEach((v, i) => { if (i < c && v.qty > 0) vals.push(v.qty); });
    const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    const cap = avg * ONE_OFF_CAP;
    const m = new Map();
    s.months.forEach((v, i) => { if (i < c) m.set(i, avg > 0 && v.qty > cap ? cap : v.qty); });
    capped.set(s.id, m);
  });

  // Month factors.
  const groupTotals = new Map();
  const companyTotals = new Map();
  hist.kg.forEach((s) => {
    const cm = capped.get(s.id);
    if (!groupTotals.has(s.group)) groupTotals.set(s.group, new Map());
    const gt = groupTotals.get(s.group);
    cm.forEach((q, i) => {
      if (i < winStart) return;
      gt.set(i, (gt.get(i) || 0) + q);
      companyTotals.set(i, (companyTotals.get(i) || 0) + q);
    });
  });
  const factorTable = (totals, isFlagged) => {
    const sums = Array(13).fill(0);
    const counts = Array(13).fill(0);
    for (let i = winStart; i < c; i += 1) {
      if (!isFlagged(i)) { sums[calMonth(i)] += totals.get(i) || 0; counts[calMonth(i)] += 1; }
    }
    const avgs = [];
    for (let k = 1; k <= 12; k += 1) avgs[k] = counts[k] ? sums[k] / counts[k] : null;
    const have = avgs.filter((a) => a != null);
    const overall = have.length ? have.reduce((a, b) => a + b, 0) / have.length : 0;
    const out = {};
    for (let k = 1; k <= 12; k += 1) out[k] = { factor: overall > 0 && avgs[k] != null ? avgs[k] / overall : 1, months: counts[k] };
    return out;
  };
  const companyFactor = factorTable(companyTotals, (i) => flags.company(i));
  const groupFactors = new Map();
  groupTotals.forEach((gt, g) => {
    let withSales = 0;
    for (let i = winStart; i < c; i += 1) if ((gt.get(i) || 0) > 0) withSales += 1;
    if (withSales >= GROUP_FACTOR_MIN_MONTHS) groupFactors.set(g, factorTable(gt, (i) => flags.group(g, i)));
  });
  const factorFor = (g, i) => (groupFactors.get(g) || companyFactor)[calMonth(i)].factor;

  // Status per customer key.
  const asOf = firstDayOf(c); // end of the last month with data
  const statuses = new Map();
  keys.forEach((k) => {
    const days = (ordersByKey.get(k.key) || []).filter((d) => d < asOf);
    let status;
    let gap = null;
    let since = null;
    if (k.lostAt && dayNumber(String(k.lostAt).slice(0, 10)) < asOf) status = 'lost';
    else if (days.length < 3) {
      status = 'sparse';
    } else {
      // Usual gap = median of the gaps that END in the last 12 months (how the
      // customer buys now); with fewer than 2 such gaps, every gap in the history.
      const gaps = [];
      const recentGaps = [];
      const recentFrom = firstDayOf(c - 12);
      for (let j = 1; j < days.length; j += 1) {
        gaps.push(days[j] - days[j - 1]);
        if (days[j] >= recentFrom) recentGaps.push(days[j] - days[j - 1]);
      }
      gap = median(recentGaps.length >= STATUS_RECENT_MIN_GAPS ? recentGaps : gaps);
      since = asOf - days[days.length - 1];
      const ratio = gap > 0 ? since / gap : Infinity;
      // Minimum days: a customer who buys in bursts (median gap a few days,
      // pauses of weeks) is never At risk before 60 days or Lapsed before 120.
      if (ratio <= 1.5 || since <= STATUS_AT_RISK_MIN_DAYS) status = 'active';
      else if (ratio <= 3 || since <= STATUS_LAPSED_MIN_DAYS) status = 'at_risk';
      else status = 'lapsed';
    }
    let factor = STATUS[status].factor;
    if (status === 'sparse') {
      const boughtLast12 = days.some((d) => d >= firstDayOf(c - 12));
      factor = boughtLast12 ? 1 : 0.1;
    }
    statuses.set(k.key, { status, factor, gap, since, orders: days.length, last: days.length ? days[days.length - 1] : null });
  });

  // Base and trend per customer × group.
  const per = new Map();
  hist.kg.forEach((s) => {
    const cm = capped.get(s.id);
    let first = Infinity;
    cm.forEach((q, i) => { if (q !== 0 && i < first) first = i; });
    if (first === Infinity) return;
    const adj = (i) => { const f = factorFor(s.group, i); const q = cm.get(i) || 0; return f > 0 ? q / f : 0; };
    let sum = 0;
    let n = 0;
    for (let i = c - 12; i < c; i += 1) { if (!flags.group(s.group, i)) { sum += adj(i); n += 1; } }
    const base = n ? sum / n : 0;
    let trend = 1;
    const st = statuses.get(s.key);
    if (st?.status !== 'sparse' && c - first >= 12) {
      let recent = 0;
      let earlier = 0;
      for (let i = c - 6; i < c; i += 1) {
        if (!flags.group(s.group, i) && !flags.group(s.group, i - 12)) { recent += adj(i); earlier += adj(i - 12); }
      }
      trend = earlier > 0 ? clamp(recent / earlier, TREND_MIN, TREND_MAX) : 1;
    }
    per.set(s.id, { base, trend, first });
  });

  // Price per unit of a customer × group in month t (as of cut-off c).
  const fallbackCache = new Map();
  const fallbackPrice = (mk) => {
    if (fallbackCache.has(mk)) return fallbackCache.get(mk);
    const mh = hist.matHist.get(mk);
    let res = null;
    if (mh) {
      const months = [...mh.keys()].filter((i) => i < c && mh.get(i).qty > 0).sort((a, b) => b - a).slice(0, 3);
      let q = 0;
      let n = 0;
      months.forEach((i) => { q += mh.get(i).qty; n += mh.get(i).net; });
      res = q > 0 && n > 0 ? n / q : null;
    }
    fallbackCache.set(mk, res);
    return res;
  };
  const mixOf = (matsMap, from) => {
    const mix = new Map();
    matsMap.forEach((byMonth, mk) => {
      let q = 0;
      byMonth.forEach((v, i) => { if (i >= from && i < c) q += v; });
      if (q > 0) mix.set(mk, q);
    });
    return mix;
  };
  const mixCache = new Map();
  const mixFor = (s) => {
    if (mixCache.has(s.id)) return mixCache.get(s.id);
    let mix = mixOf(s.mats, c - 12);
    if (!mix.size) mix = mixOf(s.mats, -Infinity);
    if (!mix.size) mix = mixOf(hist.groupMix.get(s.group) || new Map(), c - 12);
    mixCache.set(s.id, mix);
    return mix;
  };
  /** { perUnit, fallbackShare, source } for customer × group s in month t. */
  const priceFor = (s, t) => {
    const mix = mixFor(s);
    let w = 0;
    let total = 0;
    let fb = 0;
    let listUsed = false;
    let fbUsed = false;
    mix.forEach((q, mk) => {
      const [mat, unit] = mk.split('\u0001');
      let p = listPrice(mat, unit, t);
      let isFb = false;
      if (p == null) { p = fallbackPrice(mk); isFb = p != null; }
      if (p == null) return;
      w += q; total += q * p;
      if (isFb) { fb += q * p; fbUsed = true; } else listUsed = true;
    });
    if (!w) return { perUnit: 0, fallbackShare: 0, source: 'none' };
    return { perUnit: total / w, fallbackShare: total > 0 ? fb / total : 0, source: listUsed && fbUsed ? 'mixed' : listUsed ? 'list' : 'erp_fallback' };
  };

  const forecastQty = (s, t) => {
    const p = per.get(s.id);
    if (!p) return 0;
    const st = statuses.get(s.key);
    return p.base * factorFor(s.group, t) * p.trend * (st ? st.factor : 1);
  };

  return { per, statuses, factorFor, companyFactor, groupFactors, priceFor, forecastQty };
}

// ── back-test helpers ─────────────────────────────────────────────────────────────
function errorStats(months) {
  // months: [{ actual, model, bench }]
  let a = 0; let f = 0; let b = 0; let ef = 0; let eb = 0;
  const pct = [];
  months.forEach((m) => {
    a += m.actual; f += m.model; b += m.bench;
    ef += Math.abs(m.actual - m.model); eb += Math.abs(m.actual - m.bench);
    if (m.actual !== 0) pct.push(Math.abs(m.actual - m.model) / Math.abs(m.actual));
  });
  const den = Math.abs(a);
  return {
    model_wape: den ? ef / den : null,
    model_bias: a ? (a - f) / a : null,
    bench_wape: den ? eb / den : null,
    bench_bias: a ? (a - b) / a : null,
    p80_abs_error: percentile(pct, RANGE_PERCENTILE),
    actual_total: a,
  };
}

/**
 * Run the simple model.
 * @param {object} input
 *   rows    forecast_source_months rows
 *   orders  forecast_source_orders rows { customer_code, order_day }
 *   flags   forecast_supply_flags rows { month, product_group }
 *   prices  price_list rows { material_code, unit, unit_price, valid_from }
 *   meta    forecast_customer_meta rows
 *   dataThrough optional 'YYYY-MM-01' (default: the last month with data)
 * @returns {{ dataThrough, horizon, lines, monthFactors, backtest, summary }}
 */
export function runSimpleForecast({ rows: allRows = [], orders: allOrders = [], flags = [], prices = [], meta = [], dataThrough = null,
  groupDivisions = null, ownerDivisions = null } = {}) {
  const gDiv = toMap(groupDivisions);
  const oDiv = toMap(ownerDivisions);
  // Ignored codes are left out entirely (history, factors, back-test, forecast).
  const ignoredCodes = new Set(allRows.filter((r) => r.ignored).map((r) => String(r.customer_code)));
  const rows = allRows.filter((r) => !r.ignored);
  const orders = allOrders.filter((o) => !ignoredCodes.has(String(o.customer_code)));
  if (!rows.length) throw new Error('There are no ERP lines to forecast from.');
  const { keys, codeToKey } = buildCustomers(rows, meta);
  const hist = indexHistory(rows, codeToKey);
  const D = dataThrough ? monthIdx(dataThrough) : hist.maxIdx;
  const ordersByKey = new Map();
  orders.forEach((o) => {
    const key = codeToKey.get(String(o.customer_code));
    if (!key) return;
    if (!ordersByKey.has(key)) ordersByKey.set(key, new Set());
    ordersByKey.get(key).add(dayNumber(o.order_day));
  });
  ordersByKey.forEach((set, k) => ordersByKey.set(k, [...set].sort((a, b) => a - b)));
  const ctx = { hist, flags: flagIndex(flags), ordersByKey, keys, listPrice: priceIndex(prices) };

  const levelOf = (k, group) => {
    const d = divisionFor(k, group, gDiv, oDiv);
    return {
    company: 'company',
    division: d.id,
    divisionName: d.id ? (d.name || 'Division') : 'Unassigned',
    divisionSource: d.source,
    salesman: k.ownerId || null,
    salesmanName: k.ownerId ? (k.ownerName || 'Salesman') : 'Unassigned',
    };
  };

  // ── back-test: each of the last 12 complete months, one month ahead ──
  const btAgg = new Map(); // level|id|measure → { level, id, name, measure, months: Map(idx → {actual, model, bench}) }
  const addBt = (level, id, name, measure, i, actual, model, bench) => {
    const k = `${level}|${id || ''}|${measure}`;
    if (!btAgg.has(k)) btAgg.set(k, { level, level_id: id, level_name: name, measure, months: new Map() });
    const e = btAgg.get(k);
    const cur = e.months.get(i) || { actual: 0, model: 0, bench: 0 };
    cur.actual += actual; cur.model += model; cur.bench += bench;
    e.months.set(i, cur);
  };
  const btFrom = Math.max(D - BACKTEST_MONTHS + 1, hist.minIdx + 13);
  for (let M = btFrom; M <= D; M += 1) {
    const m = modelAt(M, ctx);
    hist.kg.forEach((s) => {
      const k = keys.get(s.key);
      const act = s.months.get(M) || { qty: 0, net: 0 };
      const ly = s.months.get(M - 12) || { qty: 0, net: 0 };
      const fq = m.forecastQty(s, M);
      const fv = fq ? fq * m.priceFor(s, M).perUnit : 0;
      if (!act.qty && !act.net && !fq && !ly.qty && !ly.net) return;
      const L = levelOf(k, s.group);
      [['company', null, 'Company'], ['division', L.division, L.divisionName], ['salesman', L.salesman, L.salesmanName]].forEach(([lv, id, name]) => {
        addBt(lv, id, name, 'qty', M, act.qty, fq, ly.qty);
        addBt(lv, id, name, 'value', M, act.net, fv, ly.net);
      });
    });
  }
  const backtest = [...btAgg.values()].map((e) => {
    const months = [...e.months.entries()].sort((a, b) => a[0] - b[0]).map(([i, v]) => ({ month: idxToMonth(i).slice(0, 7), ...v }));
    return { level: e.level, level_id: e.level_id, level_name: e.level_name, measure: e.measure, ...errorStats(months), months };
  }).sort((a, b) => ['company', 'division', 'salesman'].indexOf(a.level) - ['company', 'division', 'salesman'].indexOf(b.level)
    || (b.actual_total || 0) - (a.actual_total || 0));
  const p80 = (level, id, measure) => backtest.find((b) => b.level === level && (b.level_id || null) === (id || null) && b.measure === measure)?.p80_abs_error ?? null;
  const companyP80 = { qty: p80('company', null, 'qty'), value: p80('company', null, 'value') };

  // ── the forecast: 12 months after the last month with data ──
  const c = D + 1;
  const m = modelAt(c, ctx);
  const lines = [];
  hist.kg.forEach((s) => {
    const p = m.per.get(s.id);
    if (!p) return;
    const k = keys.get(s.key);
    const st = m.statuses.get(s.key);
    const months = [];
    for (let t = c; t < c + HORIZON; t += 1) {
      const qty = m.forecastQty(s, t);
      const pr = qty ? m.priceFor(s, t) : { perUnit: 0, fallbackShare: 0, source: 'none' };
      months.push({ t, qty, value: qty * pr.perUnit, fallback: qty * pr.perUnit * pr.fallbackShare, source: qty ? pr.source : 'none', mf: m.factorFor(s.group, t) });
    }
    if (!months.some((x) => x.qty > 0)) return;
    const r = p80('salesman', k.ownerId, 'value') ?? p80('salesman', null, 'value') ?? companyP80.value ?? 0;
    const L = levelOf(k, s.group);
    months.forEach((x) => {
      const rg = rangeOf(x.value, r);
      lines.push({
        customer_key: s.key,
        customer_name: k.crmName || k.name || s.key,
        erp_name: k.name || s.key,
        contact_id: k.matchStatus === 'matched' ? k.contact : null,
        match_status: k.matchStatus,
        product_group: s.group,
        target_month: idxToMonth(x.t),
        qty: x.qty,
        value: x.value,
        value_source: x.source,
        fallback_value: x.fallback,
        low: rg.low,
        high: rg.high,
        base: p.base,
        month_factor: x.mf,
        trend: p.trend,
        status: st.status,
        status_factor: st.factor,
        owner_id: k.ownerId,
        owner_name: k.ownerId ? k.ownerName : null,
        owner_note: k.ownerNote,
        division_id: L.division,
        division_name: L.division ? L.divisionName : null,
        division_source: L.divisionSource,
      });
    });
  });

  // ── month factors used by this run ──
  const monthFactors = [];
  for (let n = 1; n <= 12; n += 1) monthFactors.push({ product_group: null, month_no: n, factor: m.companyFactor[n].factor, months_used: m.companyFactor[n].months });
  m.groupFactors.forEach((tab, g) => {
    for (let n = 1; n <= 12; n += 1) monthFactors.push({ product_group: g, month_no: n, factor: tab[n].factor, months_used: tab[n].months });
  });

  // ── summary ──
  const byMonth = new Map();
  lines.forEach((l) => {
    const e = byMonth.get(l.target_month) || { month: l.target_month.slice(0, 7), qty: 0, value: 0 };
    e.qty += l.qty; e.value += l.value; byMonth.set(l.target_month, e);
  });
  const next12 = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)).map((e) => {
    const q = rangeOf(e.qty, companyP80.qty ?? 0);
    const v = rangeOf(e.value, companyP80.value ?? 0);
    return { ...e, qty_low: q.low, qty_high: q.high, low: v.low, high: v.high };
  });
  const divisionSources = { customer: 0, group: 0, owner: 0, none: 0 };
  lines.forEach((l) => { divisionSources[l.division_source] += l.value; });
  const totalValue = lines.reduce((a, l) => a + l.value, 0);
  const totalFallback = lines.reduce((a, l) => a + l.fallback_value, 0);
  const statusCounts = { active: 0, at_risk: 0, lapsed: 0, lost: 0, sparse: 0 };
  const forecastKeys = new Set(lines.map((l) => l.customer_key));
  forecastKeys.forEach((key) => { statusCounts[m.statuses.get(key).status] += 1; });
  const allStatusCounts = { active: 0, at_risk: 0, lapsed: 0, lost: 0, sparse: 0 };
  m.statuses.forEach((st) => { allStatusCounts[st.status] += 1; });
  const groupBy = (status) => {
    const ks = [...forecastKeys].filter((key) => keys.get(key).matchStatus === status);
    return { customers: ks.length, value: lines.filter((l) => l.match_status === status).reduce((a, l) => a + l.value, 0) };
  };
  const inactiveOwners = new Set();
  let inactiveCustomers = 0;
  forecastKeys.forEach((key) => { const k = keys.get(key); if (k.ownerNote === 'inactive_owner') { inactiveCustomers += 1; inactiveOwners.add(k.inactiveOwnerId); } });
  const summary = {
    model: MODEL,
    model_rev: MODEL_REV,
    division_value_by_source: divisionSources,
    group_divisions_used: gDiv.size,
    data_through: idxToMonth(D),
    first_month: idxToMonth(hist.minIdx),
    horizon_from: idxToMonth(c),
    horizon_to: idxToMonth(c + HORIZON - 1),
    next12,
    total_qty: lines.reduce((a, l) => a + l.qty, 0),
    total_value: totalValue,
    fallback_value: totalFallback,
    fallback_share: totalValue > 0 ? totalFallback / totalValue : 0,
    status_counts: statusCounts,
    status_counts_all_customers: allStatusCounts,
    customers_forecast: forecastKeys.size,
    customers_in_history: keys.size,
    not_matched: groupBy('not_matched'),
    ignored_codes: ignoredCodes.size,
    ignored_net_last12: allRows.filter((r) => r.ignored && monthIdx(r.month) > D - 12 && monthIdx(r.month) <= D).reduce((a, r) => a + num(r.net_amount), 0),
    matched: groupBy('matched'),
    inactive_owner_customers: inactiveCustomers,
    inactive_owners: inactiveOwners.size,
    range: companyP80,
    backtest_months: D - btFrom + 1,
    new_customers: newCustomersEstimate({ kg: hist.kg, keys, levelOf, D, minIdx: hist.minIdx }),
    notes: METHOD_NOTES,
  };
  return { dataThrough: idxToMonth(D), lines, monthFactors, backtest, summary };
}

// ── rows as the database stores them (services/forecastSimpleService.js:saveRun) ──
const r2 = (x) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 100) / 100);
const r3 = (x) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 1000) / 1000);
const r4 = (x) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10000) / 10000);
/** forecast_lines / forecast_month_factors / forecast_backtest rows of a run. */
export function runRows(runId, result) {
  const lines = result.lines.map((l) => ({
    run_id: runId,
    customer_key: l.customer_key,
    customer_name: l.customer_name,
    contact_id: l.contact_id,
    match_status: l.match_status,
    product_group: l.product_group,
    target_month: l.target_month,
    qty: r3(l.qty),
    value: r2(l.value),
    value_source: l.value_source,
    fallback_value: r2(l.fallback_value) || 0,
    low: r2(l.low),
    high: r2(l.high),
    base: r3(l.base),
    month_factor: r4(l.month_factor),
    trend: r4(l.trend),
    status: l.status,
    status_factor: l.status_factor,
    owner_id: l.owner_id,
    owner_note: l.owner_note,
    division_id: l.division_id,
  }));
  const factors = result.monthFactors.map((f) => ({ run_id: runId, product_group: f.product_group, month_no: f.month_no, factor: r4(f.factor), months_used: f.months_used }));
  const backtest = result.backtest.map((b) => ({
    run_id: runId, level: b.level, level_id: b.level_id, level_name: b.level_name, measure: b.measure,
    model_wape: r4(b.model_wape), model_bias: r4(b.model_bias), bench_wape: r4(b.bench_wape), bench_bias: r4(b.bench_bias),
    p80_abs_error: r4(b.p80_abs_error), actual_total: r3(b.actual_total), months: b.months,
  }));
  return { lines, factors, backtest };
}
