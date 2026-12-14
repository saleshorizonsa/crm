import { useEffect, useState } from 'react';
import { supabase } from 'lib/supabase';
import { chunk } from 'utils/erpImport';
import { listSupplyFlags } from 'services/erpService';
import { MODEL, runRows } from 'utils/forecastSimple';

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

// ── what the model reads ────────────────────────────────────────────────────
export async function loadForecastInputs(companyId) {
  const [rows, orders, flags, prices, meta, batches] = await Promise.all([
    all(() => supabase.rpc('forecast_source_months', { p_company: companyId })),
    all(() => supabase.rpc('forecast_source_orders', { p_company: companyId })),
    listSupplyFlags(companyId),
    listPrices(companyId),
    all(() => supabase.rpc('forecast_customer_meta', { p_company: companyId })),
    all(() => supabase.rpc('forecast_source_batches', { p_company: companyId })),
  ]);
  return { rows, orders, flags, prices, meta, batches };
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
 * Save a computed run as a PREVIEW, then remove the company's older PREVIEW
 * runs of the same run month (a re-run replaces them; locked runs stay). If a
 * part fails the half-saved run is deleted again.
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
    const { lines, factors, backtest: bt } = runRows(run.id, result);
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
  await supabase.from('forecast_runs').delete()
    .eq('company_id', companyId).eq('run_month', runMonth).eq('status', 'preview').neq('id', run.id);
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
