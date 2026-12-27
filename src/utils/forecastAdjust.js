/**
 * FORECAST PAGE, PHASE B (21 Dec 2026) — pure helpers for adjustments and the
 * monthly cycle. The database side is migrations/forecast_phase_b.sql.
 *
 * ADJUSTMENT (user's decision): a new 12-month total per customer x product group,
 * entered in tons or SAR. The other unit follows the model's own price
 * (value / qty of the model's 12 months). The total is spread over the months by
 * the model's own month shape; with no model figure, evenly. "New business" is a
 * customer or project the model does not know: tons and SAR from a start month,
 * spread evenly over the months left.
 *
 * MODEL vs ADJUSTED: approved adjustments only. A 'change' replaces the model's
 * lines of that customer x group; a 'new' adds lines.
 */

const ym = (d) => (d ? String(d).slice(0, 7) : null);
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const round = (x, d) => { const f = 10 ** d; return Math.round(x * f) / f; };

/** The 12 forecast months ("yyyy-MM") after data_through. */
export function next12Months(dataThrough) {
  const m0 = ym(dataThrough);
  if (!m0) return [];
  const [y, m] = m0.split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => {
    const t = y * 12 + (m - 1) + i + 1;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  });
}

/** The model's months of one customer x group: [{ month, qty, value }] over `months`. */
export function modelMonths(lines, key, group, months) {
  const m = new Map(months.map((k) => [k, { month: k, qty: 0, value: 0 }]));
  (lines || []).forEach((l) => {
    if (l.customer_key !== key || (l.product_group || '(none)') !== group) return;
    const e = m.get(ym(l.target_month));
    if (e) { e.qty += num(l.qty); e.value += num(l.value); }
  });
  return [...m.values()];
}

/** Spread a total over weights (even when every weight is 0); the last month takes the rounding. */
function spread(total, weights, d) {
  const sum = weights.reduce((a, w) => a + Math.max(0, w), 0);
  const parts = weights.map((w) => (sum > 0 ? Math.max(0, w) / sum : 1 / weights.length));
  const out = parts.map((p) => round(total * p, d));
  if (out.length) out[out.length - 1] = round(total - out.slice(0, -1).reduce((a, x) => a + x, 0), d);
  const last = out[out.length - 1];
  if (last < 0) { // a last month of 0 cannot take a negative rounding: the largest month does
    out[out.length - 1] = 0;
    const at = out.indexOf(Math.max(...out));
    out[at] = round(out[at] + last, d);
  }
  return out;
}

/**
 * A 'change' adjustment from what the user typed: unit 'qty' (tons) or 'value' (SAR) and the new
 * 12-month total, or unit 'pct' and a change in percent (+10 / −20) applied to tons and SAR alike. Returns { new_qty, new_value, months, model_qty, model_value }
 * or { error } when the other unit cannot be priced (no model figure) and was not given.
 */
export function planChange(model, unit, amount, other = null) {
  const mq = model.reduce((a, x) => a + x.qty, 0);
  const mv = model.reduce((a, x) => a + x.value, 0);
  let q; let v;
  if (unit === 'pct') {
    const p = Number(String(amount ?? '').replace(/[−–]/g, '-').trim());
    if (String(amount ?? '').trim() === '' || !Number.isFinite(p) || p < -100) return { error: 'pct' };
    if (!(mq > 0 || mv > 0)) return { error: 'no_model' };
    q = Math.max(0, mq * (1 + p / 100));
    v = Math.max(0, mv * (1 + p / 100));
  } else if (unit === 'qty') {
    const a = Math.max(0, num(amount));
    q = a;
    v = other != null && other !== '' ? Math.max(0, num(other)) : (mq > 0 ? a * (mv / mq) : null);
  } else {
    const a = Math.max(0, num(amount));
    v = a;
    q = other != null && other !== '' ? Math.max(0, num(other)) : (mv > 0 ? a * (mq / mv) : null);
  }
  if (q == null || v == null) return { error: 'no_price' };
  const qs = spread(q, model.map((x) => x.qty), 3);
  const vs = spread(v, model.map((x) => (mv > 0 ? x.value : x.qty)), 2);
  return {
    model_qty: round(mq, 3), model_value: round(mv, 2), new_qty: round(q, 3), new_value: round(v, 2),
    months: model.map((x, i) => ({ month: x.month, qty: qs[i], value: vs[i] })),
  };
}

/** A 'new business' adjustment: tons and SAR spread evenly from startMonth to the last month. */
export function planNew(months, startMonth, qty, value) {
  const use = months.filter((m) => m >= startMonth);
  if (!use.length) return { error: 'start' };
  const q = Math.max(0, num(qty)); const v = Math.max(0, num(value));
  const qs = spread(q, use.map(() => 1), 3);
  const vs = spread(v, use.map(() => 1), 2);
  return { model_qty: 0, model_value: 0, new_qty: round(q, 3), new_value: round(v, 2), months: use.map((m, i) => ({ month: m, qty: qs[i], value: vs[i] })) };
}

/**
 * SPLIT BY MONTH (27 Dec 2026): a plan's months with some typed by the user. The totals
 * (new_qty, new_value) never change: a typed month is a share of the total, in tons or SAR,
 * the other unit following it; the months left empty share the rest, in their own shape
 * (evenly when they have none). typed: { [month]: { unit: 'qty'|'value', v } }.
 * → { months } or { error: 'bad'|'over'|'short', left_qty, left_value }.
 */
export function splitMonths(plan, typed = {}) {
  const base = plan?.months || [];
  const Q = num(plan?.new_qty); const V = num(plan?.new_value);
  const given = new Map();
  for (const m of base) {
    const t = typed[m.month];
    if (!t || String(t.v).trim() === '') continue;
    const x = Number(t.v);
    const of = t.unit === 'qty' ? Q : V;
    if (!Number.isFinite(x) || x < 0 || (x > 0 && !(of > 0))) return { error: 'bad', left_qty: 0, left_value: 0 };
    given.set(m.month, of > 0 ? x / of : 0);
  }
  if (!given.size) return { months: base };
  const left = 1 - [...given.values()].reduce((a, x) => a + x, 0);
  const free = base.filter((m) => !given.has(m.month));
  const small = Math.abs(left * Q) < 0.0005 && Math.abs(left * V) < 0.5;
  if (!small && left < 0) return { error: 'over', left_qty: left * Q, left_value: left * V };
  if (!small && !free.length) return { error: 'short', left_qty: left * Q, left_value: left * V };
  const rest = small ? 0 : left;
  const unit = (key, total, d) => {
    const w = free.reduce((a, m) => a + Math.max(0, num(m[key])), 0);
    const out = base.map((m) => round(total * (given.has(m.month) ? given.get(m.month)
      : rest * (w > 0 ? Math.max(0, num(m[key])) / w : 1 / free.length)), d));
    // the rounding goes on the largest month, an untyped one when it can
    const pool = base.map((m, i) => i).filter((i) => out[i] > 0);
    const own = pool.filter((i) => !given.has(base[i].month));
    const at = (own.length ? own : pool).reduce((b, i) => (b < 0 || out[i] > out[b] ? i : b), -1);
    if (at >= 0) out[at] = round(out[at] + total - out.reduce((a, x) => a + x, 0), d);
    return out;
  };
  const qs = unit('qty', Q, 3); const vs = unit('value', V, 2);
  return { months: base.map((m, i) => ({ month: m.month, qty: qs[i], value: vs[i] })) };
}

/**
 * May `me` change the months of this adjustment (the total stays)? Waiting: its proposer or
 * whoever can approve it. Approved: its approver, or a director / admin. The database decides
 * (forecast_set_adjustment_months).
 */
export function canEditMonths(adj, me, users) {
  if (!adj || !me?.id || adj.locked_run_id) return false;
  if (adj.status === 'pending') return adj.proposed_by === me.id || canDecide(adj, me, users);
  if (adj.status === 'approved') return ['admin', 'director'].includes(me.role) || adj.decided_by === me.id;
  return false;
}

/**
 * Lines with the approved adjustments applied (the "Adjusted" forecast).
 * New lines carry customer_key "new:<id>", status 'new', match_status 'new'.
 */
export function applyAdjustments(lines, adjustments) {
  const ok = (adjustments || []).filter((a) => a.status === 'approved');
  if (!ok.length) return lines || [];
  const replaced = new Set(ok.filter((a) => a.kind === 'change').map((a) => `${a.customer_key}\u0001${a.product_group}`));
  const kept = (lines || []).filter((l) => !replaced.has(`${l.customer_key}\u0001${l.product_group || '(none)'}`));
  const firstOf = new Map();
  (lines || []).forEach((l) => { const k = `${l.customer_key}\u0001${l.product_group || '(none)'}`; if (!firstOf.has(k)) firstOf.set(k, l); });
  const added = [];
  ok.forEach((a) => {
    const base = a.kind === 'change' ? firstOf.get(`${a.customer_key}\u0001${a.product_group}`) : null;
    (a.months || []).forEach((m) => {
      added.push({
        customer_key: a.kind === 'new' ? `new:${a.id}` : a.customer_key,
        customer_name: a.customer_name,
        contact_id: a.contact_id || base?.contact_id || null,
        product_group: a.product_group,
        target_month: `${ym(m.month)}-01`,
        qty: num(m.qty), value: num(m.value),
        status: a.kind === 'new' ? 'new' : (base?.status || 'active'),
        division_id: a.division_id ?? base?.division_id ?? null,
        owner_id: a.owner_id ?? base?.owner_id ?? null,
        match_status: a.kind === 'new' ? 'new' : (base?.match_status || 'matched'),
        adjusted: true,
      });
    });
  });
  return [...kept, ...added];
}

/** Is `boss` above `who` in the reporting line? users: [{ id, supervisor_id }]. */
export function isAbove(boss, who, users) {
  const sup = new Map((users || []).map((u) => [u.id, u.supervisor_id || null]));
  let cur = sup.get(who) || null;
  for (let i = 0; cur && i < 12; i += 1) {
    if (cur === boss) return true;
    cur = sup.get(cur) || null;
  }
  return false;
}

/** May `me` ({ id, role }) approve or reject this adjustment? (The database decides; this only shows the buttons.) */
export function canDecide(adj, me, users) {
  if (!adj || adj.status !== 'pending' || !me?.id) return false;
  if (['admin', 'director'].includes(me.role)) return true;
  return !!adj.proposed_by && adj.proposed_by !== me.id && isAbove(me.id, adj.proposed_by, users);
}

/**
 * May `me` put this approved adjustment back to waiting? Its approver, or a director / admin
 * (forecast_undo_approval decides). Not one's own change that applied at once: that has Withdraw.
 */
export function canUndoApproval(adj, me) {
  if (!adj || adj.status !== 'approved' || !me?.id) return false;
  if (adj.proposed_by === me.id && adj.decided_by === me.id) return false;
  return ['admin', 'director'].includes(me.role) || adj.decided_by === me.id;
}

/**
 * What changed between two forecasts (lines of the same view), over the target
 * months both cover: totals and the customers that moved most.
 */
export function changesSince(cur, prev, top = 10) {
  const mc = new Set((cur || []).map((l) => ym(l.target_month)));
  const mp = new Set((prev || []).map((l) => ym(l.target_month)));
  const months = [...mc].filter((m) => mp.has(m)).sort();
  const inM = new Set(months);
  const by = new Map();
  const add = (l, side) => {
    if (!inM.has(ym(l.target_month))) return;
    let e = by.get(l.customer_key);
    if (!e) { e = { key: l.customer_key, name: l.customer_name || l.customer_key, cur: 0, prev: 0, curQty: 0, prevQty: 0 }; by.set(l.customer_key, e); }
    if (side === 'cur') { e.cur += num(l.value); e.curQty += num(l.qty); e.name = l.customer_name || e.name; } else { e.prev += num(l.value); e.prevQty += num(l.qty); }
  };
  (cur || []).forEach((l) => add(l, 'cur'));
  (prev || []).forEach((l) => add(l, 'prev'));
  const rows = [...by.values()].map((e) => ({ ...e, diff: e.cur - e.prev }));
  const curTotal = rows.reduce((a, e) => a + e.cur, 0);
  const prevTotal = rows.reduce((a, e) => a + e.prev, 0);
  return {
    months, curTotal, prevTotal, diff: curTotal - prevTotal,
    curQty: rows.reduce((a, e) => a + e.curQty, 0), prevQty: rows.reduce((a, e) => a + e.prevQty, 0),
    added: rows.filter((e) => e.prev === 0 && e.cur !== 0).length,
    dropped: rows.filter((e) => e.cur === 0 && e.prev !== 0).length,
    movers: rows.filter((e) => Math.abs(e.diff) >= 0.5).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, top),
  };
}

/** The locked run before `run` (by creation time), or null. */
export function previousLocked(runs, run) {
  if (!run) return null;
  return [...(runs || [])].filter((r) => r.status === 'locked' && r.id !== run.id && String(r.created_at) < String(run.created_at))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
}

/**
 * Lock reminder: the newest month of reconciled ERP data, and whether a locked run
 * covers it (data_through >= that month). { due, month, lockedThrough }.
 */
export function lockDue(batches, runs) {
  const rec = (batches || []).filter((b) => b.status === 'reconciled' && b.period_to).map((b) => ym(b.period_to)).sort();
  const month = rec[rec.length - 1] || null;
  const locked = (runs || []).filter((r) => r.status === 'locked').map((r) => ym(r.data_through)).sort();
  const lockedThrough = locked[locked.length - 1] || null;
  return { due: !!month && (!lockedThrough || lockedThrough < month), month, lockedThrough };
}

/**
 * Locked forecasts against actual (whole company): for every locked run, its
 * months that now have actual — forecast (summary.next12 plus the adjustments
 * locked with it, adjByRun: Map run id → adjustments) vs actual, the first
 * month and the months so far. actual: Map "yyyy-MM" → net.
 */
export function lockedHistory(runs, actual, adjByRun = new Map()) {
  return [...(runs || [])].filter((r) => r.status === 'locked')
    .sort((a, b) => String(b.run_month).localeCompare(String(a.run_month)))
    .map((r) => {
      const delta = adjustmentDelta(adjByRun.get(r.id) || []);
      // New customers line (22 Dec 2026): the estimate, less the new business named in approved adjustments.
      const named = new Map();
      (adjByRun.get(r.id) || []).filter((a) => a.status === 'approved' && a.kind === 'new')
        .forEach((a) => (a.months || []).forEach((x) => named.set(ym(x.month), (named.get(ym(x.month)) || 0) + num(x.value))));
      const nc = new Map((r.summary?.new_customers?.next12 || []).map((x) => [ym(x.month), Math.max(0, num(x.value) - (named.get(ym(x.month)) || 0))]));
      const months = (r.summary?.next12 || []).map((x) => ({ month: ym(x.month), value: num(x.value) + (delta.get(ym(x.month)) || 0) + (nc.get(ym(x.month)) || 0) }))
        .filter((x) => actual && actual.has(x.month));
      const fc = months.reduce((a, x) => a + x.value, 0);
      const ac = months.reduce((a, x) => a + num(actual.get(x.month)), 0);
      const first = months[0] || null;
      return {
        id: r.id, run_month: ym(r.run_month), data_through: ym(r.data_through), locked_at: r.locked_at,
        months: months.length,
        firstMonth: first ? first.month : null, firstForecast: first ? first.value : null, firstActual: first ? num(actual.get(first.month)) : null,
        forecast: fc, actual: ac, diffPct: months.length && fc ? (ac - fc) / fc : null,
      };
    });
}

/**
 * What approved adjustments add to the model, by month (Map "yyyy-MM" → SAR).
 * A 'change' was spread in the model's own shape, so its model month is
 * new month × model_value / new_value; with no new value the model figure is
 * taken off evenly over the adjustment's months.
 */
export function adjustmentDelta(adjustments) {
  const d = new Map();
  const add = (m, v) => d.set(m, (d.get(m) || 0) + v);
  (adjustments || []).filter((a) => a.status === 'approved').forEach((a) => {
    const ms = (a.months || []).map((x) => ({ month: ym(x.month), value: num(x.value) }));
    const nv = num(a.new_value); const mv = a.kind === 'new' ? 0 : num(a.model_value);
    ms.forEach((x) => add(x.month, x.value - (nv > 0 ? x.value * (mv / nv) : (ms.length ? mv / ms.length : 0))));
  });
  return d;
}
