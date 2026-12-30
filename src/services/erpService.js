import { useEffect, useState } from 'react';
import { supabase } from 'lib/supabase';
import { CHUNK_SIZE, chunk } from 'utils/erpImport';

/**
 * ERP INVOICE DATA — the database side (session 50). Every read and write of
 * migrations/erp_invoice_data.sql goes through here.
 *
 * SWITCH: nothing of this is requested until erp_invoice_data_enabled() exists
 * (probeErp). Before the migration the Settings page is exactly as today and
 * no request names the new tables.
 */
export const ERP_ROLES = ['admin', 'director', 'head', 'manager'];
export const canUseErp = (role) => ERP_ROLES.includes(role);

// ── the switch ───────────────────────────────────────────────────────────────
let probe = null;
let enabledNow = false;
const listeners = new Set();
export function probeErp() {
  if (!probe) {
    probe = Promise.resolve(supabase.rpc('erp_invoice_data_enabled'))
      .then(({ data, error }) => {
        if (!error) return data === true ? 'yes' : 'no';
        if (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || '')) return 'no';
        return 'unknown';
      })
      .catch(() => 'unknown')
      .then((a) => {
        if (a === 'unknown') probe = null;
        const on = a === 'yes';
        if (on !== enabledNow) { enabledNow = on; listeners.forEach((f) => f()); }
        return on;
      });
  }
  return probe;
}
export const resetErpProbe = () => { probe = null; enabledNow = false; listeners.forEach((f) => f()); };
/** Is the ERP data feature on? false until the probe says yes; never probes when `active` is false. */
export function useErpEnabled(active = true) {
  const [on, setOn] = useState(active && enabledNow);
  useEffect(() => {
    if (!active) { setOn(false); return undefined; }
    let alive = true;
    const f = () => { if (alive) setOn(enabledNow); };
    listeners.add(f);
    probeErp().then((v) => { if (alive) setOn(v); });
    return () => { alive = false; listeners.delete(f); };
  }, [active]);
  return on;
}

const fail = (error) => { const e = new Error(error?.message || String(error)); e.code = error?.code; throw e; };
const PAGE = 1000;
/** Every row of a query, 1,000 at a time (the API returns at most 1,000 per request). */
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

// ── batches ──────────────────────────────────────────────────────────────────
const BATCH_COLS = 'id, company_id, file_name, period_from, period_to, row_count, total_net, total_internal, status, tb_total, difference, reconciliation, reconciled_by, reconciled_at, notes, header_map, uploaded_by, uploaded_at';
export async function listBatches(companyId) {
  const { data, error } = await supabase.from('erp_import_batches').select(BATCH_COLS)
    .eq('company_id', companyId).order('uploaded_at', { ascending: false });
  if (error) fail(error);
  return data || [];
}
/** The header mapping of the company's latest upload ({ field: header }), or null. */
export async function lastHeaderMap(companyId) {
  const { data, error } = await supabase.from('erp_import_batches').select('header_map, uploaded_at')
    .eq('company_id', companyId).not('header_map', 'is', null).order('uploaded_at', { ascending: false }).limit(1);
  if (error) fail(error);
  return data?.[0]?.header_map || null;
}

/**
 * Import one file: a new batch, its lines in chunks of 500 (a line already
 * imported — same company, invoice, material, document type and hash — is
 * skipped by the database), then the batch's totals. A file whose every line
 * was already there leaves no batch behind.
 * onProgress({ done, total, stage }).
 * Returns { batch, inserted, duplicates } — batch null when nothing was new.
 */
export async function importFile({ companyId, fileName, lines, headerMap, onProgress = () => {} }) {
  const { data: batch, error } = await supabase.from('erp_import_batches')
    .insert({ company_id: companyId, file_name: fileName, header_map: headerMap || null })
    .select(BATCH_COLS).single();
  if (error) fail(error);
  const parts = chunk(lines, CHUNK_SIZE);
  let done = 0;
  onProgress({ done, total: lines.length, stage: 'lines' });
  try {
    for (const part of parts) {
      const rows = part.map((l) => ({ ...l, company_id: companyId, batch_id: batch.id }));
      // eslint-disable-next-line no-await-in-loop
      const { error: e } = await supabase.from('erp_invoice_lines')
        .upsert(rows, { onConflict: 'company_id,invoice_no,material_code,doc_type,line_hash', ignoreDuplicates: true });
      if (e) fail(e);
      done += part.length;
      onProgress({ done, total: lines.length, stage: 'lines' });
    }
  } catch (e) {
    // Leave nothing half-imported: the batch is still pending, so it can go.
    await supabase.from('erp_import_batches').delete().eq('id', batch.id);
    throw e;
  }
  onProgress({ done, total: lines.length, stage: 'totals' });
  const { data: fin, error: fe } = await supabase.rpc('erp_finish_batch', { p_batch: batch.id });
  if (fe) {
    // The lines are in but the batch has no totals: take it out, so "nothing was kept" is true.
    await supabase.from('erp_import_batches').delete().eq('id', batch.id);
    fail(fe);
  }
  const finished = Array.isArray(fin) ? fin[0] : fin;
  const inserted = finished?.row_count || 0;
  if (inserted === 0) {
    await supabase.from('erp_import_batches').delete().eq('id', batch.id);
    return { batch: null, inserted: 0, duplicates: lines.length };
  }
  // The file's monthly totals, for the Forecast page. If this fails (or the database has no such
  // function yet) nothing is wrong: the page then adds up the lines itself.
  await supabase.rpc('erp_build_month_totals', { p_batch: finished.id }).then(() => {}, () => {});
  return { batch: finished, inserted, duplicates: lines.length - inserted };
}
export async function deleteBatch(id) {
  const { error } = await supabase.from('erp_import_batches').delete().eq('id', id);
  if (error) fail(error);
}
export async function setBatchStatus(id, status) {
  const { error } = await supabase.from('erp_import_batches').update({ status }).eq('id', id);
  if (error) fail(error);
}
/** A batch's months: [{ month: 'yyyy-MM', export_net, internal_net, lines }]. */
// Large files (JASCO Steels: five of 40,000 lines) take a moment each: two at a time,
// and a page that asks again while a read is running shares it.
const monthsRunning = new Map();
let monthsActive = 0;
const monthsQueue = [];
export function batchMonths(id) {
  if (monthsRunning.has(id)) return monthsRunning.get(id);
  const p = (async () => {
    if (monthsActive >= 2) await new Promise((go) => { monthsQueue.push(go); });
    else monthsActive += 1;
    try { return await readBatchMonths(id); } finally {
      const go = monthsQueue.shift();
      if (go) go(); else monthsActive -= 1;
    }
  })().finally(() => { monthsRunning.delete(id); });
  monthsRunning.set(id, p);
  return p;
}
/**
 * Net sales per month of all batches not rejected (migrations/forecast_light_reads.sql),
 * in the shape of batchMonths(); null before the migration.
 */
export async function companyMonths(companyId) {
  const ask = () => supabase.rpc('erp_company_months', { p_company: companyId });
  let { data, error } = await ask();
  if (error?.code === '57014') ({ data, error } = await ask()); // too slow once: the second try finds the data in memory
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || '')) return null;
    fail(error);
  }
  return (data || []).map((r) => ({ month: String(r.month).slice(0, 7), export_net: Number(r.export_net) || 0 }));
}
/**
 * Each customer's region on its latest ERP invoice: { customer key: region } (migrations/
 * erp_customer_regions.sql). Null before the migration or when it cannot be read: no region view then.
 */
export async function customerRegions(companyId) {
  const { data, error } = await supabase.rpc('erp_customer_regions', { p_company: companyId });
  return error ? null : data;
}
async function readBatchMonths(id) {
  const { data, error } = await supabase.rpc('erp_batch_months', { p_batch: id });
  if (error) fail(error);
  return (data || []).map((r) => ({ month: String(r.month).slice(0, 7), export_net: Number(r.export_net) || 0, internal_net: Number(r.internal_net) || 0, lines: Number(r.lines) || 0 }));
}
/** months: [{ month: 'yyyy-MM', tb, note }]. Returns the database's verdict (reconciled true/false, per month). */
export async function reconcileBatch(id, months, signer, notes) {
  const { data, error } = await supabase.rpc('erp_reconcile_batch', {
    p_batch: id,
    p_months: months.map((m) => ({ month: `${m.month}-01`, tb: m.tb === '' || m.tb == null ? null : Number(m.tb), note: m.note || null })),
    p_signer: signer,
    p_notes: notes || null,
  });
  if (error) fail(error);
  return data;
}

// ── customers and salesmen ───────────────────────────────────────────────────
/** Every ERP customer code of the company with its pair (contact_id / ignored). */
export const customerCodes = (companyId) => all(() => supabase.rpc('erp_customer_codes', { p_company: companyId }));
export const erpSalesmen = (companyId) => all(() => supabase.rpc('erp_salesmen', { p_company: companyId }));
export const lastPurchases = (companyId) => all(() => supabase.rpc('erp_customer_last_purchase', { p_company: companyId }));

/**
 * Whose customers are these codes? For the selected company and every other
 * company with ERP data this user may read: how many of the codes it knows.
 * (A manager or head reads only their own company.)
 */
export async function companiesKnowing(companyId, codes) {
  const batches = await all(() => supabase.from('erp_import_batches').select('id, company_id, company:companies(name)').neq('status', 'rejected').order('id'));
  const names = new Map(batches.map((b) => [b.company_id, b.company?.name || 'another company']));
  const ids = [...new Set([companyId, ...names.keys()])];
  return Promise.all(ids.map(async (id) => {
    if (!names.has(id) || !codes.length) return { id, name: names.get(id) || null, hasData: names.has(id), known: 0 };
    const { data, error } = await supabase.rpc('erp_customer_codes', { p_company: id }).select('customer_code').in('customer_code', codes);
    if (error) fail(error);
    return { id, name: names.get(id), hasData: true, known: new Set((data || []).map((r) => r.customer_code)).size };
  }));
}

/** The company's users (for salesman pairs and for resolving a customer's company through its owner). */
export const companyUsers = (companyId) => all(() => supabase.from('users')
  .select('id, full_name, email, role, company_id, is_active').eq('company_id', companyId).order('full_name'));

/**
 * The company's CRM customers: company_id = the company, or company_id NULL and
 * an owner of the company (a customer's company is its own, else its owner's).
 */
export async function companyContacts(companyId, users) {
  const mine = new Set((users || []).map((u) => u.id));
  const rows = await all(() => supabase.from('contacts')
    .select('id, company_name, first_name, last_name, company_id, owner_id')
    .or(`company_id.eq.${companyId},company_id.is.null`).order('id'));
  return rows.filter((c) => c.company_id === companyId || (c.company_id == null && mine.has(c.owner_id)));
}

/** Pair ERP codes with one CRM customer (or ignore them: contactId null). */
export async function pairCustomers(companyId, items, contactId) {
  const rows = items.map((x) => ({
    company_id: companyId, erp_code: x.customer_code, erp_name: x.customer_name || null,
    contact_id: contactId || null, ignored: !contactId,
  }));
  for (const part of chunk(rows, CHUNK_SIZE)) {
    // eslint-disable-next-line no-await-in-loop
    const { error } = await supabase.from('erp_customer_aliases').upsert(part, { onConflict: 'company_id,erp_code' });
    if (error) fail(error);
  }
}
export async function unpairCustomer(companyId, code) {
  const { error } = await supabase.from('erp_customer_aliases').delete().eq('company_id', companyId).eq('erp_code', code);
  if (error) fail(error);
}
/** A new CRM customer from an ERP customer, in the ERP data's company, owned by the person creating it. */
export async function createCustomer(companyId, name, ownerId) {
  const { data, error } = await supabase.from('contacts')
    // first_name and last_name may not be null in the database; an ERP customer has no contact person yet.
    .insert({ company_name: name, first_name: '', last_name: '', company_id: companyId, owner_id: ownerId })
    .select('id, company_name, first_name, last_name, company_id, owner_id').single();
  if (error) fail(error);
  return data;
}
export async function pairSalesman(companyId, erpSalesman, userId) {
  const { error } = await supabase.from('erp_salesman_aliases').upsert({
    company_id: companyId, erp_salesman: erpSalesman, user_id: userId || null, ignored: !userId,
  }, { onConflict: 'company_id,erp_salesman' });
  if (error) fail(error);
}
export async function unpairSalesman(companyId, erpSalesman) {
  const { error } = await supabase.from('erp_salesman_aliases').delete().eq('company_id', companyId).eq('erp_salesman', erpSalesman);
  if (error) fail(error);
}

// ── supply flags ─────────────────────────────────────────────────────────────
export const SUPPLY_REASONS = [
  { key: 'stock_shortage', label: 'Stock shortage' },
  { key: 'plant_stoppage', label: 'Plant stoppage' },
  { key: 'credit_block', label: 'Credit block' },
  { key: 'other', label: 'Other' },
];
export async function listSupplyFlags(companyId) {
  const { data, error } = await supabase.from('forecast_supply_flags')
    .select('id, company_id, month, product_group, reason, note, flagged_by, flagged_at')
    .eq('company_id', companyId).order('month', { ascending: false });
  if (error) fail(error);
  return data || [];
}
export async function addSupplyFlag(companyId, { month, productGroup, reason, note }) {
  const { error } = await supabase.from('forecast_supply_flags').insert({
    company_id: companyId, month: `${month}-01`, product_group: productGroup || null, reason, note: note || null,
  });
  if (error) fail(error);
}
export async function removeSupplyFlag(id) {
  const { error } = await supabase.from('forecast_supply_flags').delete().eq('id', id);
  if (error) fail(error);
}
/** The product groups seen in the company's ERP lines (for the supply-flag picker). */
export async function productGroups(companyId) {
  const rows = await all(() => supabase.rpc('erp_product_groups', { p_company: companyId }));
  return rows.map((r) => r.product_group).filter(Boolean);
}
