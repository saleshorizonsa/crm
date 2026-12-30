import { useEffect, useState } from 'react';
import { supabase } from 'lib/supabase';
import { chunk } from 'utils/erpImport';
import { listSupplyFlags } from 'services/erpService';
import { MODEL, MODEL_REV, runRows } from 'utils/forecastSimple';
import { pickRun } from 'utils/erpForecastView';
import { applyAdjustments } from 'utils/forecastAdjust';

/**
 * BLIND FORECAST, PHASE 1 — the database side (session 51). Every read and
 * write of migrations/forecast_phase1.sql goes through here.
 *
 * SWITCH: nothing here is requested until forecast_simple_enabled() exists.
 * Before that migration the ERP data screen is exactly as it was.
 */
export const FORECAST_WRITE_ROLES = ['admin', 'director', 'head'];
export const canRunForecast = (role) => FORECAST_WRITE_ROLES.includes(role);

// ── the switch ───────────────────────────────────────────────────────────────
let probe = null;
export function probeForecast() {
  if (!probe) {
    probe = Promise.resolve(supabase.rpc('forecast_simple_enabled'))
      .then(({ data, error }) => {
        if (!error) return data === true;
        if (!(error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || ''))) probe = null;
        return false;
      })
      .catch(() => { probe = null; return false; });
  }
  return probe;
}
export const resetForecastProbe = () => { probe = null; };
/** Is the simple forecast on? false until the probe says yes; never probes when `active` is false. */
export function useForecastEnabled(active = true) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!active) { setOn(false); return undefined; }
    let alive = true;
    probeForecast().then((v) => { if (alive) setOn(v); });
    return () => { alive = false; };
  }, [active]);
  return on;
}

// ── Phase C switch (migrations/forecast_phase_c.sql): are the model columns there? ──
let phaseCProbe = null;
export const PHASE_C_LINE_COLS = ['pattern', 'suggested_model', 'model_errors', 'alt'];
export function probePhaseC() {
  if (!phaseCProbe) {
    phaseCProbe = Promise.resolve(supabase.from('forecast_lines').select('pattern, suggested_model, model_errors, alt').limit(1))
      .then(({ error }) => {
        if (!error) return true;
        if (!(error.code === '42703' || error.code === 'PGRST204' || /column .* does not exist|could not find/i.test(error.message || ''))) phaseCProbe = null;
        return false;
      })
      .catch(() => { phaseCProbe = null; return false; });
  }
  return phaseCProbe;
}
const stripPhaseC = (row) => { const o = { ...row }; PHASE_C_LINE_COLS.forEach((k) => delete o[k]); return o; };

const fail = (error) => { const e = new Error(error?.message || String(error)); e.code = error?.code; throw e; };
const PAGE = 1000;
async function all(make) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await make().range(from, from + PAGE - 1);
    if (error) fail(error);
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

// ── ERP lines one year at a time (migrations/forecast_source_windows.sql) ─────
// Every page of the all-years functions totals the whole history again: fine for
// PVC, over the 8 s limit for JASCO Steels (207,000 lines from 2006). Before the
// migration, readWindows() returns null and the callers read as they always did.
const missingFn = (e) => e.code === 'PGRST202' || e.code === '42883' || /could not find the function/i.test(e.message || '');
const WINDOWS_AT_ONCE = 2;
// One call per year (migrations/forecast_source_pack.sql): a page of 1,000 rows
// totals its year again, so a year of 9 pages cost 9 totals. Page by page before it.
const PACK_KIND = { forecast_source_months_between: 'months', forecast_source_orders_between: 'orders', forecast_history_for_me_between: 'mine' };
async function readYear(fn, companyId, order, from, to, state) {
  if (state.pack) {
    const { data, error } = await supabase.rpc('forecast_source_pack', { p_kind: PACK_KIND[fn], p_company: companyId, p_from: from, p_to: to });
    if (!error) return data || [];
    if (!missingFn(error)) fail(error);
    state.pack = false;
  }
  return all(() => order.reduce((q, c) => q.order(c), supabase.rpc(fn, { p_company: companyId, p_from: from, p_to: to })));
}
/** Calendar-year windows [from, to) covering first..last month ("yyyy-MM-01"), both included. */
export function yearWindows(firstMonth, lastMonth) {
  const out = [];
  const [ly, lm] = lastMonth.split('-').map(Number);
  const end = lm === 12 ? `${ly + 1}-01-01` : `${ly}-${String(lm + 1).padStart(2, '0')}-01`;
  for (let from = firstMonth; from < end;) {
    const next = `${Number(from.slice(0, 4)) + 1}-01-01`;
    const to = next < end ? next : end;
    out.push([from, to]);
    from = to;
  }
  return out;
}
/** Rows of fn(p_company, p_from, p_to) from `fromMonth` to before `beforeMonth`, oldest year first; null before the migration. */
async function readWindows(fn, companyId, order, fromMonth = null, beforeMonth = null) {
  const wins = await historyWindows(companyId, fromMonth, beforeMonth);
  if (!wins) return null;
  const parts = new Array(wins.length);
  const state = { pack: true };
  let next = 0;
  const worker = async () => {
    while (next < wins.length) {
      const i = next; next += 1;
      // eslint-disable-next-line no-await-in-loop
      parts[i] = await readYear(fn, companyId, order, wins[i][0], wins[i][1], state);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WINDOWS_AT_ONCE, wins.length) }, worker));
  return parts.flat();
}
/** The company's year windows between the two months; [] with no ERP data, null before the migration. */
async function historyWindows(companyId, fromMonth = null, beforeMonth = null) {
  const { data, error } = await supabase.rpc('forecast_source_span', { p_company: companyId });
  if (error) { if (missingFn(error)) return null; fail(error); }
  const span = data?.[0];
  if (!span?.first_month) return [];
  const first = fromMonth && fromMonth > span.first_month ? fromMonth : span.first_month;
  return yearWindows(first, span.last_month)
    .filter(([a]) => !beforeMonth || a < beforeMonth)
    .map(([a, b]) => [a, beforeMonth && beforeMonth < b ? beforeMonth : b]);
}
// ── the page's history, light (migrations/forecast_light_reads.sql) ──────────
// Month × customer code × product group, all a chart or list shows: 40,000 short
// rows for 20 years of JASCO Steels instead of 118,000 per material and unit.
const LIGHT_YEARS = 5;
/** Year windows joined into windows of at most `n` calendar years. */
export function joinWindows(wins, n = LIGHT_YEARS) {
  const out = [];
  wins.forEach(([a, b], i) => { if (i % n === 0) out.push([a, b]); else out[out.length - 1][1] = b; });
  return out;
}
/** Rows as historyRows() reads them. A code's name (and the net it was picked by) is on its first row. */
export function lightRows(pack) {
  const info = new Map((pack?.c || []).map((c) => [c[0], c]));
  const named = new Set();
  return (pack?.r || []).map(([month, code, group, qty, net]) => {
    const [, name, nameNet, groupCode, contactId, ignored, ownerId] = info.get(code) || [];
    const first = !named.has(code);
    named.add(code);
    const row = {
      month, customer_code: code, customer_name: first ? name || null : null, name_net: nameNet ?? 0, customer_group_code: groupCode || null,
      contact_id: contactId || null, ignored: !!ignored, product_group: group, quantity: qty, net_amount: net,
    };
    if (ownerId) row.owner_id = ownerId;
    return row;
  });
}
/**
 * The light history, oldest first; null before the migration. One window at a time: three
 * at once made each other pass the 8 s limit on a small database (29 Dec 2026). A window
 * that still passes it is read again year by year.
 */
async function readLight(companyId, fromMonth, beforeMonth, mine) {
  const wins = await historyWindows(companyId, fromMonth, beforeMonth);
  if (!wins) return null;
  const read = ([from, to]) => supabase.rpc('forecast_history_light', { p_company: companyId, p_from: from, p_to: to, p_mine: mine });
  const rows = [];
  const queue = joinWindows(wins).map((w) => [w, false]);
  while (queue.length) {
    const [win, single] = queue.shift();
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await read(win);
    if (!error) rows.push(lightRows(data));
    else if (missingFn(error)) return null;
    else if (error.code === '57014' && !single) queue.unshift(...wins.filter(([x]) => x >= win[0] && x < win[1]).map((w) => [w, true]));
    else fail(error);
  }
  return rows.flat();
}
const MONTH_ORDER = ['month', 'customer_code', 'product_group', 'material_code', 'unit'];

// ── price list ───────────────────────────────────────────────────────────────
export const listPrices = (companyId) => all(() => supabase.from('price_list')
  .select('id, material_code, unit, unit_price, valid_from, source, created_by, created_at')
  .eq('company_id', companyId).order('valid_from', { ascending: false }).order('material_code').order('id'));

export async function importPrices(companyId, items, onProgress = () => {}) {
  let done = 0;
  for (const part of chunk(items, 500)) {
    // eslint-disable-next-line no-await-in-loop
    const { error } = await supabase.from('price_list').insert(part.map((p) => ({ ...p, company_id: companyId, source: 'import' })));
    if (error) fail(error);
    done += part.length;
    onProgress(done);
  }
  return done;
}

// ── product group → division (session 51b, migrations/forecast_group_divisions.sql) ──
// Until that file is applied the table is missing: { on: false } and the forecast
// uses the customer's and the owner's division only.
const missingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST202' || e.code === '42883'
  || /does not exist|could not find the (table|function)/i.test(e.message || ''));
export async function listGroupDivisions(companyId) {
  const { data, error } = await supabase.from('forecast_group_divisions')
    .select('id, product_group, division_id, set_by, set_at').eq('company_id', companyId).order('product_group');
  if (error) { if (missingTable(error)) return { on: false, rows: [] }; fail(error); }
  return { on: true, rows: data || [] };
}
/** Set (divisionId) or clear (null) a product group's division. */
export async function saveGroupDivision(companyId, productGroup, divisionId) {
  if (!divisionId) {
    const { error } = await supabase.from('forecast_group_divisions').delete().eq('company_id', companyId).eq('product_group', productGroup);
    if (error) fail(error);
    return null;
  }
  const { data, error } = await supabase.from('forecast_group_divisions')
    .upsert({ company_id: companyId, product_group: productGroup, division_id: divisionId }, { onConflict: 'company_id,product_group' })
    .select('id, product_group, division_id, set_by, set_at');
  if (error) fail(error);
  return (data || [])[0] || null;
}
/** Suggested division per product group (where most invoiced CRM deal value sits). [] when unavailable. */
export async function groupDivisionSuggestions(companyId) {
  const { data, error } = await supabase.rpc('forecast_group_division_suggestions', { p_company: companyId });
  if (error) return [];
  return data || [];
}
/** owner_id → { id, name }: each user's primary division (users.sales_division_id), this company's divisions only. */
export async function ownerDivisionMap(companyId, divisions) {
  const { data, error } = await supabase.from('users').select('id, sales_division_id').eq('company_id', companyId);
  if (error) return new Map();
  return new Map((data || []).filter((u) => u.sales_division_id && divisions[u.sales_division_id])
    .map((u) => [u.id, { id: u.sales_division_id, name: divisions[u.sales_division_id] }]));
}

// ── what the model reads ────────────────────────────────────────────────────
export async function loadForecastInputs(companyId) {
  const divisions = await divisionNames(companyId);
  const [groupList, ownerDivisions] = await Promise.all([listGroupDivisions(companyId), ownerDivisionMap(companyId, divisions)]);
  const groupDivisions = new Map(groupList.rows.filter((g) => divisions[g.division_id])
    .map((g) => [String(g.product_group).trim(), { id: g.division_id, name: divisions[g.division_id] }]));
  const [rows, orders, flags, prices, meta, batches] = await Promise.all([
    readWindows('forecast_source_months_between', companyId, MONTH_ORDER)
      .then((r) => r || all(() => supabase.rpc('forecast_source_months', { p_company: companyId }))),
    readWindows('forecast_source_orders_between', companyId, ['customer_code', 'order_day'])
      .then((r) => r || all(() => supabase.rpc('forecast_source_orders', { p_company: companyId }))),
    listSupplyFlags(companyId),
    listPrices(companyId),
    all(() => supabase.rpc('forecast_customer_meta', { p_company: companyId })),
    all(() => supabase.rpc('forecast_source_batches', { p_company: companyId })),
  ]);
  return { rows, orders, flags, prices, meta, batches, groupDivisions, ownerDivisions };
}

// ── runs ────────────────────────────────────────────────────────────────────
const RUN_COLS = 'id, company_id, run_month, data_through, batch_ids, model, status, summary, created_by, created_at, locked_by, locked_at';
export async function listRuns(companyId) {
  const { data, error } = await supabase.from('forecast_runs').select(RUN_COLS)
    .eq('company_id', companyId).order('created_at', { ascending: false });
  if (error) fail(error);
  return data || [];
}

export async function runDetail(runId) {
  const [lines, factors, backtest] = await Promise.all([
    all(() => supabase.from('forecast_lines').select('*').eq('run_id', runId).order('customer_key').order('product_group').order('target_month').order('id')),
    all(() => supabase.from('forecast_month_factors').select('product_group, month_no, factor, months_used').eq('run_id', runId).order('product_group', { nullsFirst: true }).order('month_no').order('id')),
    all(() => supabase.from('forecast_backtest').select('*').eq('run_id', runId).order('level').order('level_name').order('measure').order('id')),
  ]);
  return { lines, factors, backtest };
}

/**
 * What the Forecast page's ERP view needs of a run (read only): the lines with
 * only the columns it shows, and the value back-test. Pages of lines are read
 * in parallel once the first page gives the count.
 */
const readBacktest = (runId) => supabase.from('forecast_backtest')
  .select('level, level_id, level_name, measure, model_wape, model_bias, bench_wape, p80_abs_error, months').eq('run_id', runId).eq('measure', 'value');
const PAGE_LINE_COLS = 'customer_key, customer_name, contact_id, product_group, target_month, qty, value, status, division_id, owner_id, match_status';
export async function runForPage(runId) {
  // Every line in one call (migrations/forecast_light_reads.sql); page by page before it.
  const [packed, test] = await Promise.all([supabase.rpc('forecast_run_lines', { p_run: runId }), readBacktest(runId)]);
  if (!packed.error) {
    if (test.error) fail(test.error);
    return { lines: packed.data || [], backtest: test.data || [] };
  }
  if (!missingFn(packed.error)) fail(packed.error);
  const cols = (await probePhaseC()) ? `${PAGE_LINE_COLS}, ${PHASE_C_LINE_COLS.join(', ')}` : PAGE_LINE_COLS;
  const page = (from) => supabase.from('forecast_lines').select(cols, from === 0 ? { count: 'exact' } : undefined)
    .eq('run_id', runId).order('id').range(from, from + PAGE - 1);
  const [first, bt] = await Promise.all([
    page(0),
    Promise.resolve(test),
  ]);
  if (first.error) fail(first.error);
  if (bt.error) fail(bt.error);
  const total = first.count ?? (first.data || []).length;
  const rest = [];
  for (let from = PAGE; from < total; from += PAGE) rest.push(page(from));
  const more = await Promise.all(rest);
  more.forEach((r) => { if (r.error) fail(r.error); });
  return { lines: [...(first.data || []), ...more.flatMap((r) => r.data || [])], backtest: bt.data || [] };
}

/**
 * Forecast page, Phase A: ERP monthly sales per customer code × product group from
 * `fromMonth` ("yyyy-MM-01") on — forecast_source_months, the run's own source —
 * read in parallel pages once the first page gives the count.
 */
export async function historyForPage(companyId, fromMonth, beforeMonth = null) {
  const light = await readLight(companyId, fromMonth, beforeMonth, false);
  if (light) return light;
  const byYear = await readWindows('forecast_source_months_between', companyId, MONTH_ORDER, fromMonth, beforeMonth);
  if (byYear) return byYear;
  const call = (from, count) => {
    let q = supabase.rpc('forecast_source_months', { p_company: companyId }, count ? { count: 'exact' } : undefined).gte('month', fromMonth);
    if (beforeMonth) q = q.lt('month', beforeMonth);
    return q.order('month').order('customer_code').order('product_group').order('material_code').order('unit')
    .range(from, from + PAGE - 1);
  };
  const first = await call(0, true);
  if (first.error) fail(first.error);
  const total = first.count ?? (first.data || []).length;
  const rest = [];
  for (let from = PAGE; from < total; from += PAGE) rest.push(call(from, false));
  const more = await Promise.all(rest);
  more.forEach((r) => { if (r.error) fail(r.error); });
  return [...(first.data || []), ...more.flatMap((r) => r.data || [])];
}

/**
 * What the page needs to put a history row under a division and a salesman by the
 * model's rule: matched customers' meta, the product group list, owners' divisions.
 */
export async function attributionForPage(companyId) {
  const divisions = await divisionNames(companyId);
  const [meta, groupList, ownerDivisions] = await Promise.all([
    all(() => supabase.rpc('forecast_customer_meta', { p_company: companyId })).catch(() => []),
    listGroupDivisions(companyId).catch(() => ({ rows: [] })),
    ownerDivisionMap(companyId, divisions),
  ]);
  const groupDivisions = new Map((groupList.rows || []).filter((g) => divisions[g.division_id])
    .map((g) => [String(g.product_group).trim(), { id: g.division_id, name: divisions[g.division_id] }]));
  return { meta, groupDivisions, ownerDivisions };
}

/**
 * Save a computed run as a PREVIEW, then remove the company's older PREVIEW
 * runs of the same run month AND the same model revision (a re-run replaces
 * them; locked runs stay; a preview made before a revision — e.g. before the
 * session-51b fixes — stays for comparison). If a part fails the half-saved run
 * is deleted again.
 */
export async function saveRun({ companyId, runMonth, batches, result, onProgress = () => {} }) {
  const { data: run, error } = await supabase.from('forecast_runs').insert({
    company_id: companyId,
    run_month: runMonth,
    data_through: result.dataThrough,
    batch_ids: batches.map((b) => b.id),
    model: MODEL,
    summary: { ...result.summary, batches: batches.map((b) => ({ id: b.id, file_name: b.file_name, status: b.status, period_from: b.period_from, period_to: b.period_to })) },
  }).select(RUN_COLS).single();
  if (error) fail(error);
  try {
    const rows = runRows(run.id, result);
    const lines = (await probePhaseC()) ? rows.lines : rows.lines.map(stripPhaseC);
    const { factors, backtest: bt } = rows;
    let done = 0;
    for (const part of chunk(lines, 500)) {
      // eslint-disable-next-line no-await-in-loop
      const { error: e } = await supabase.from('forecast_lines').insert(part);
      if (e) fail(e);
      done += part.length;
      onProgress(done, lines.length);
    }
    const { error: e1 } = await supabase.from('forecast_month_factors').insert(factors);
    if (e1) fail(e1);
    for (const part of chunk(bt, 500)) {
      // eslint-disable-next-line no-await-in-loop
      const { error: e2 } = await supabase.from('forecast_backtest').insert(part);
      if (e2) fail(e2);
    }
  } catch (e) {
    await supabase.from('forecast_runs').delete().eq('id', run.id);
    throw e;
  }
  const { data: same } = await supabase.from('forecast_runs').select('id, summary')
    .eq('company_id', companyId).eq('run_month', runMonth).eq('status', 'preview').neq('id', run.id);
  const replace = (same || []).filter((r) => (r.summary?.model_rev || null) === MODEL_REV).map((r) => r.id);
  if (replace.length) await supabase.from('forecast_runs').delete().in('id', replace).eq('status', 'preview');
  return run;
}

export async function lockRun(runId) {
  const { data, error } = await supabase.rpc('forecast_lock_run', { p_run: runId });
  if (error) fail(error);
  return data;
}

export async function deleteRun(runId) {
  const { error } = await supabase.from('forecast_runs').delete().eq('id', runId).eq('status', 'preview');
  if (error) fail(error);
}

export async function divisionNames(companyId) {
  const { data, error } = await supabase.from('sales_divisions').select('id, name').eq('company_id', companyId);
  if (error) return {};
  return Object.fromEntries((data || []).map((d) => [d.id, d.name]));
}

// ── Phase B (21 Dec 2026, migrations/forecast_phase_b.sql) ────────────────────
// Who sees what, adjustments, director-only lock. Nothing here is requested until
// forecast_phase_b_enabled() exists; before that the page reads exactly as in Phase A.
export const FORECAST_LOCK_ROLES = ['admin', 'director'];
export const canLockForecast = (role) => FORECAST_LOCK_ROLES.includes(role);
/** Roles that see only their own and their team's customers once Phase B is on. */
export const FORECAST_SCOPED_ROLES = ['manager', 'supervisor', 'salesman'];

let probeB = null;
export function probePhaseB() {
  if (!probeB) {
    probeB = Promise.resolve(supabase.rpc('forecast_phase_b_enabled'))
      .then(({ data, error }) => {
        if (!error) return data === true;
        if (!(error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || ''))) probeB = null;
        return false;
      })
      .catch(() => { probeB = null; return false; });
  }
  return probeB;
}
/** Is Phase B on? `null` while the probe runs, then true / false; never probes when `active` is false. */
export function usePhaseBEnabled(active = true) {
  const [on, setOn] = useState(null);
  useEffect(() => {
    if (!active) { setOn(null); return undefined; }
    let alive = true;
    probePhaseB().then((v) => { if (alive) setOn(v); });
    return () => { alive = false; };
  }, [active]);
  // Never "false" for a moment while the answer is on its way: the page then read everything twice.
  return active ? on : false;
}

/**
 * Does this manager read the whole company's forecast, as its only manager
 * (migrations/forecast_single_manager.sql)? null while asking; false for everyone
 * else, before that file and when the question fails (he then sees his team).
 */
export function useSingleManager(companyId, active = true) {
  const [ans, setAns] = useState({ companyId: null, on: null });
  useEffect(() => {
    if (!active || !companyId) return undefined;
    let alive = true;
    Promise.resolve(supabase.rpc('forecast_single_manager', { p_company: companyId }))
      .then(({ data, error }) => { if (alive) setAns({ companyId, on: !error && data === true }); })
      .catch(() => { if (alive) setAns({ companyId, on: false }); });
    return () => { alive = false; };
  }, [companyId, active]);
  if (!active) return false;
  return ans.companyId === companyId ? ans.on : null;
}

/** The company's runs the caller may read (no company totals for scoped users). */
export async function runsForMe(companyId) {
  const { data, error } = await supabase.rpc('forecast_runs_for_me', { p_company: companyId });
  if (error) fail(error);
  return data || [];
}

/** ERP history of the caller's customers (all for admin / director / head), like historyForPage, with owner_id. */
export async function historyForMe(companyId, fromMonth, beforeMonth = null) {
  const light = await readLight(companyId, fromMonth, beforeMonth, true);
  if (light) return light;
  const byYear = await readWindows('forecast_history_for_me_between', companyId, MONTH_ORDER, fromMonth, beforeMonth);
  if (byYear) return byYear;
  const call = (from, count) => {
    let q = supabase.rpc('forecast_history_for_me', { p_company: companyId, p_from: fromMonth }, count ? { count: 'exact' } : undefined);
    if (beforeMonth) q = q.lt('month', beforeMonth);
    return q.order('month').order('customer_code').order('product_group').order('material_code').order('unit')
    .range(from, from + PAGE - 1);
  };
  const first = await call(0, true);
  if (first.error) fail(first.error);
  const total = first.count ?? (first.data || []).length;
  const rest = [];
  for (let from = PAGE; from < total; from += PAGE) rest.push(call(from, false));
  const more = await Promise.all(rest);
  more.forEach((r) => { if (r.error) fail(r.error); });
  return [...(first.data || []), ...more.flatMap((r) => r.data || [])];
}

/** Everyone of the company with their supervisor (for "who may approve"); [] when not readable. */
export async function orgUsers(companyId) {
  const { data, error } = await supabase.from('users').select('id, full_name, email, role, supervisor_id, is_active, sales_division_id').eq('company_id', companyId);
  if (error) return [];
  return data || [];
}

const ADJ_COLS = 'id, company_id, run_month, kind, customer_key, customer_name, contact_id, product_group, owner_id, division_id, model_qty, model_value, new_qty, new_value, months, reason, status, proposed_by, proposed_at, decided_by, decided_at, decision_note, locked_run_id, chosen_model';
export const listAdjustments = (companyId, runMonth) => all(() => supabase.from('forecast_adjustments').select(ADJ_COLS)
  .eq('company_id', companyId).eq('run_month', runMonth).order('proposed_at', { ascending: false }).order('id'));

export async function proposeAdjustment(row) {
  const ok = await probePhaseC();
  const { chosen_model: cm, ...rest } = row;
  const { data, error } = await supabase.from('forecast_adjustments').insert(ok && cm ? { ...rest, chosen_model: cm } : rest).select(ADJ_COLS).single();
  if (error) fail(error);
  return data;
}

export async function withdrawAdjustment(id) {
  const { error } = await supabase.from('forecast_adjustments').delete().eq('id', id);
  if (error) fail(error);
}

/** Approved → waiting again, by its approver or a director, until the month is locked (migrations/forecast_undo_approval.sql). */
export async function undoApproval(id) {
  const { error } = await supabase.rpc('forecast_undo_approval', { p_id: id });
  if (error) fail(error);
}

export async function decideAdjustment(id, approve, note) {
  const { data, error } = await supabase.rpc('forecast_decide_adjustment', { p_id: id, p_approve: approve, p_note: note || null });
  if (error) fail(error);
  return data;
}

/** Approved adjustments locked with a run (for "locked forecasts against actual"): Map run id → rows. */
export async function lockedAdjustments(companyId) {
  const rows = await all(() => supabase.from('forecast_adjustments').select(ADJ_COLS)
    .eq('company_id', companyId).eq('status', 'approved').not('locked_run_id', 'is', null).order('id'));
  const m = new Map();
  rows.forEach((a) => { if (!m.has(a.locked_run_id)) m.set(a.locked_run_id, []); m.get(a.locked_run_id).push(a); });
  return m;
}

/**
 * Planning → Customer Master (21 Dec 2026): the official forecast per CRM customer,
 * beside the plan. The official run (latest locked, else latest preview) with its
 * month's approved adjustments; lines the caller may read only (Phase B rules), so a
 * salesman gets his own customers. Map contact_id → { months: Map "yyyy-MM" → { value, qty },
 * total, qty, locked, runMonth, dataThrough }. null when Phase B is not on or there is no run.
 */
export async function customerForecast(companyId) {
  const { run } = pickRun(await runsForMe(companyId));
  if (!run) return null;
  const [lines, adj] = await Promise.all([
    all(() => supabase.from('forecast_lines').select('customer_key, contact_id, product_group, target_month, qty, value, status, owner_id, division_id, match_status')
      .eq('run_id', run.id).not('contact_id', 'is', null).order('id')),
    listAdjustments(companyId, String(run.run_month).slice(0, 10)).catch(() => []),
  ]);
  const out = new Map();
  applyAdjustments(lines, adj).forEach((l) => {
    if (!l.contact_id) return;
    let e = out.get(l.contact_id);
    if (!e) { e = { months: new Map(), total: 0, qty: 0 }; out.set(l.contact_id, e); }
    const m = String(l.target_month).slice(0, 7);
    const cur = e.months.get(m) || { value: 0, qty: 0 };
    cur.value += Number(l.value) || 0; cur.qty += Number(l.qty) || 0;
    e.months.set(m, cur);
    e.total += Number(l.value) || 0; e.qty += Number(l.qty) || 0;
  });
  return { runId: run.id, byContact: out, locked: run.status === 'locked', runMonth: String(run.run_month).slice(0, 7), dataThrough: String(run.data_through).slice(0, 7) };
}

/**
 * Why these customers have no line in the run (migrations/forecast_missing_reasons.sql):
 * Map contact_id → { reason, lastMonth, otherName, otherOwner }. Degrades to an empty
 * map when the function is not there yet, so Planning shows "—" as before.
 */
export async function forecastMissingReasons(runId, contactIds) {
  const out = new Map();
  if (!runId || !contactIds?.length) return out;
  for (let i = 0; i < contactIds.length; i += 300) {
    const { data, error } = await supabase.rpc('forecast_missing_reasons', { p_run: runId, p_contacts: contactIds.slice(i, i + 300) });
    if (error) return out;
    (data || []).forEach((r) => out.set(r.contact_id, { reason: r.reason, lastMonth: r.last_month, otherName: r.other_name, otherOwner: r.other_owner }));
  }
  return out;
}

/** Hook: customerForecast once Phase B is on; { loading, data } (data null = none). */
export function useCustomerForecast(companyId) {
  const enabled = usePhaseBEnabled(!!companyId);
  const [state, setState] = useState({ loading: true, data: null });
  useEffect(() => {
    if (!companyId || enabled === false) { setState({ loading: false, data: null }); return undefined; }
    if (enabled === null) return undefined;
    let alive = true;
    setState({ loading: true, data: null });
    customerForecast(companyId)
      .then((data) => { if (alive) setState({ loading: false, data }); })
      .catch(() => { if (alive) setState({ loading: false, data: null }); });
    return () => { alive = false; };
  }, [companyId, enabled]);
  return state;
}

// ── Target draft from the locked forecast (21 Dec 2026, utils/targetDraft.js) ──
// No DB change: targets are written to sales_targets under its own rules
// (director → managers; manager → himself and his team, within what he holds).

/** The latest LOCKED run the caller can see, its lines (Phase B read rules) with its locked adjustments. null if none is locked. */
export async function lockedForecastLines(companyId) {
  const runs = await runsForMe(companyId);
  const run = (runs || []).filter((r) => r.status === 'locked')
    .sort((a, b) => String(b.run_month).localeCompare(String(a.run_month)) || String(b.locked_at || '').localeCompare(String(a.locked_at || '')))[0];
  if (!run) return null;
  const [lines, adj] = await Promise.all([
    all(() => supabase.from('forecast_lines').select('customer_key, contact_id, product_group, target_month, qty, value, status, owner_id, division_id, match_status')
      .eq('run_id', run.id).order('id')),
    lockedAdjustments(companyId).then((m) => m.get(run.id) || []).catch(() => []),
  ]);
  return { run, lines: applyAdjustments(lines, adj) };
}

/** Every target of the year the caller may read. */
export const targetsOfYear = (companyId, year) => all(() => supabase.from('sales_targets')
  .select('id, assigned_to, assigned_by, company_id, division_id, period_type, period_start, period_end, target_amount, status, target_type, notes')
  .eq('company_id', companyId).gte('period_start', `${year}-01-01`).lte('period_start', `${year}-12-31`).order('id'));

/** Insert targets in one request: the database checks every row and writes all or none. */
export async function createTargets(rows) {
  if (!rows.length) return [];
  const { data, error } = await supabase.from('sales_targets').insert(rows).select('id');
  if (error) fail(error);
  return data || [];
}

/**
 * Forecast page → "New customers, no sales yet" (27 Dec 2026): what
 * utils/forecastNewCustomers:newCustomerRows needs. Row-level security decides whose
 * customers and deals come back; forecast_missing_reasons says which have no ERP sales.
 */
export async function newCustomerSource(companyId, runId, ownerIds) {
  const contactsOf = (ids) => all(() => supabase.from('contacts')
    .select('id, company_name, first_name, last_name, owner_id, division_id, created_at, forecast_lost_at').in('owner_id', ids).order('id'));
  const [parts, deals] = await Promise.all([
    Promise.all(chunk(ownerIds, 100).map(contactsOf)),
    all(() => supabase.from('deals').select('id, contact_id, stage, amount, is_invoiced, invoiced_at, is_imported, invoice_date, closed_at, created_at')
      .eq('company_id', companyId).not('contact_id', 'is', null).order('id')),
  ]);
  const contacts = parts.flat();
  const answers = await Promise.all(chunk(contacts.map((c) => c.id), 300)
    .map((ids) => supabase.rpc('forecast_missing_reasons', { p_run: runId, p_contacts: ids })));
  const reasons = new Map();
  answers.forEach(({ data, error }) => {
    if (error) fail(error);
    (data || []).forEach((r) => reasons.set(r.contact_id, { reason: r.reason, lastMonth: r.last_month, otherName: r.other_name, otherOwner: r.other_owner }));
  });
  return { contacts, deals, reasons };
}
