import { useEffect, useState } from 'react';
import { supabase } from 'lib/supabase';
import { useExportCustomer, EXPORT_LABEL } from 'utils/exportCustomers';

/**
 * A CUSTOMER CAN BELONG TO A DIVISION; ITS RECORDS FOLLOW IT (session 51a).
 *
 * Al Saggaf Co is a Pipes & Fittings customer, but its owner (Mohamed Kamal)
 * is PVC Compound + Export, so his December plan item for it landed in PVC
 * Compound. The rule, in this order, for deals, plan items, future orders and
 * by-customer targets:
 *   1. export customer (contacts.is_export)  → Export          (session 22)
 *   2. the customer has a division           → that division   (this file)
 *   3. otherwise                             → today's rule (the form's pick, else the owner's primary)
 *
 * The database enforces 1 and 2 (migrations/customer_division.sql:
 * customer_division_for in the division triggers) and moves a customer's
 * records when its division is set or changed. This file is what the APP
 * shows: the Division column and controls on the Customers page, and the
 * division locked on the forms.
 *
 * SWITCH: nothing of this shows until customer_division_enabled() exists
 * (probeCustomerDivision). Before the migration every page is exactly as
 * today, and no request names contacts.division_id — every read here is its
 * own small request, never added to an existing select.
 */
export const SET_DIVISION_ROLES = ['manager', 'supervisor', 'director', 'head', 'admin'];
export const canSetCustomerDivision = (role) => SET_DIVISION_ROLES.includes(role);
/** "Pipes & Fittings (customer's division)" — the read-only text on a form. */
export const customerDivisionLabel = (name) => `${name || 'Division'} (customer's division)`;
export const NO_DIVISION = 'none';
export const EXPORT_KEY = 'export';

// ── the switch ───────────────────────────────────────────────────────────────
let probe = null;
let enabledNow = false;
const listeners = new Set();
const emit = () => listeners.forEach((f) => f());
export function probeCustomerDivision() {
  if (!probe) {
    probe = Promise.resolve(supabase.rpc('customer_division_enabled'))
      .then(({ data, error }) => {
        if (!error) return data === true ? 'yes' : 'no';
        if (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || '')) return 'no';
        return 'unknown';
      })
      .catch(() => 'unknown')
      .then((a) => {
        if (a === 'unknown') probe = null;
        const on = a === 'yes';
        if (on !== enabledNow) { enabledNow = on; emit(); }
        return on;
      });
  }
  return probe;
}
/** For tests, and after the schema is known to have changed. */
export const resetCustomerDivisionProbe = () => {
  probe = null; enabledNow = false; known.clear(); companyDivs.clear(); emit();
};

/** Is the feature on? false until the probe says yes. */
export function useCustomerDivisionEnabled() {
  const [on, setOn] = useState(enabledNow);
  useEffect(() => {
    let alive = true;
    const f = () => { if (alive) setOn(enabledNow); };
    listeners.add(f);
    probeCustomerDivision().then((v) => { if (alive) setOn(v); });
    return () => { alive = false; listeners.delete(f); };
  }, []);
  return on;
}

// ── a company's divisions (names for the column, the filter, the dialog) ─────
const companyDivs = new Map(); // companyId -> Promise<[{id, name}]>
export function fetchCompanyDivisions(companyId) {
  if (!companyId) return Promise.resolve([]);
  if (!companyDivs.has(companyId)) {
    companyDivs.set(companyId, Promise.resolve(
      supabase.from('sales_divisions').select('id, name, sort_order').eq('company_id', companyId).order('sort_order'),
    ).then(({ data, error }) => {
      if (error) { companyDivs.delete(companyId); return []; }
      return (data || []).map((d) => ({ id: d.id, name: d.name }));
    }).catch(() => { companyDivs.delete(companyId); return []; }));
  }
  return companyDivs.get(companyId);
}
/** { list, loaded } — loaded is about THIS company. */
export function useCompanyDivisionsState(companyId) {
  const [state, setState] = useState({ companyId: null, list: [] });
  useEffect(() => {
    let alive = true;
    if (!companyId) { setState({ companyId: null, list: [] }); return undefined; }
    fetchCompanyDivisions(companyId).then((l) => { if (alive) setState({ companyId, list: l }); });
    return () => { alive = false; };
  }, [companyId]);
  const loaded = !!companyId && state.companyId === companyId;
  return { list: loaded ? state.list : [], loaded };
}
export const useCompanyDivisions = (companyId) => useCompanyDivisionsState(companyId).list;
/** The company's Export division (by name, as the database matches it). */
export const exportDivisionOf = (list) => (list || []).find((d) => String(d.name).trim().toLowerCase() === 'export') || null;

// ── customers' divisions, batched and kept for the session ──────────────────
const COLS = 'id, division_id, division_set_by, division_set_at';
const known = new Map(); // contactId -> { divisionId, setBy, setAt } | null (not visible)
const toInfo = (r) => ({ divisionId: r.division_id || null, setBy: r.division_set_by || null, setAt: r.division_set_at || null });

/** Read these customers' divisions (only when the feature is on). Map(id -> info|null). */
export async function fetchCustomerDivisions(contactIds) {
  const ids = [...new Set((contactIds || []).filter(Boolean))];
  if (!ids.length || !(await probeCustomerDivision())) return new Map();
  const out = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase.from('contacts').select(COLS).in('id', ids.slice(i, i + 200));
    if (error) return out;
    (data || []).forEach((r) => { const v = toInfo(r); known.set(r.id, v); out.set(r.id, v); });
  }
  ids.forEach((id) => { if (!out.has(id)) { out.set(id, null); known.set(id, null); } });
  return out;
}

let queue = new Set();
let waiters = [];
let timer = null;
function lookup(id) {
  if (known.has(id)) return Promise.resolve(known.get(id));
  queue.add(id);
  return new Promise((resolve) => {
    waiters.push({ id, resolve });
    if (!timer) {
      timer = setTimeout(async () => {
        const ids = [...queue]; const ws = waiters;
        queue = new Set(); waiters = []; timer = null;
        const got = await fetchCustomerDivisions(ids);
        ws.forEach((w) => w.resolve(got.get(w.id) || null));
      }, 0);
    }
  });
}

/** Many customers at once: { enabled, map: Map(contactId -> info|null), version }. */
export function useCustomerDivisions(contactIds) {
  const enabled = useCustomerDivisionEnabled();
  const key = [...new Set((contactIds || []).filter(Boolean))].sort().join(',');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    const f = () => { if (alive) setVersion((n) => n + 1); };
    listeners.add(f);
    if (enabled && key) {
      const missing = key.split(',').filter((id) => !known.has(id));
      if (missing.length) fetchCustomerDivisions(missing).then(f);
    }
    return () => { alive = false; listeners.delete(f); };
  }, [enabled, key]);
  const map = new Map();
  if (enabled && key) key.split(',').forEach((id) => map.set(id, known.get(id) || null));
  return { enabled, map, version };
}

/** One customer: { enabled, info, divisionId, loading } — only ever about THIS customer. */
export function useCustomerDivisionInfo(contactId) {
  const enabled = useCustomerDivisionEnabled();
  const [, bump] = useState(0);
  useEffect(() => {
    let alive = true;
    const f = () => { if (alive) bump((n) => n + 1); };
    listeners.add(f);
    if (enabled && contactId && !known.has(contactId)) lookup(contactId).then(f);
    return () => { alive = false; listeners.delete(f); };
  }, [enabled, contactId]);
  if (!enabled || !contactId) return { enabled, info: null, divisionId: null, loading: false };
  if (!known.has(contactId)) return { enabled, info: null, divisionId: null, loading: true };
  const info = known.get(contactId);
  return { enabled, info, divisionId: info?.divisionId || null, loading: false };
}

/** The customer's division id for a contact id from a map (null when none / off). */
export const customerDivisionOfId = (map, id) => map?.get(id)?.divisionId || null;

// ── the form lock ────────────────────────────────────────────────────────────
/**
 * For a form with one customer (plan item, deal): which division the record
 * WILL be in because of its customer — or nothing, and the form's own picker
 * decides. Priority: export → Export; else the customer's division (when it is
 * one of this company's). Like useExportCustomer, an answer is only ever about
 * the CURRENT customer: until both lookups for it have finished it reports
 * { locked: null, loading: true }.
 *
 * @returns {{ locked: {id, label}|null, kind: 'export'|'customer'|null, loading: boolean, contactId: string|null }}
 */
export function useCustomerDivisionLock({ contactId, companyId }) {
  const exp = useExportCustomer({ contactId, companyId });
  const cd = useCustomerDivisionInfo(contactId || null);
  const divs = useCompanyDivisionsState(cd.enabled ? companyId : null);
  const id = contactId || null;
  if (!id) return { locked: null, kind: null, loading: false, contactId: null };
  if (exp.loading || exp.contactId !== id) return { locked: null, kind: null, loading: true, contactId: id };
  if (exp.isExport && exp.division?.id) {
    return { locked: { id: exp.division.id, label: EXPORT_LABEL }, kind: 'export', loading: false, contactId: id };
  }
  if (cd.loading) return { locked: null, kind: null, loading: true, contactId: id };
  if (cd.divisionId) {
    if (!divs.loaded) return { locked: null, kind: null, loading: true, contactId: id };
    const d = divs.list.find((x) => x.id === cd.divisionId);
    // A division of another company: the database ignores it too.
    if (d) return { locked: { id: d.id, label: customerDivisionLabel(d.name) }, kind: 'customer', loading: false, contactId: id };
  }
  return { locked: null, kind: null, loading: false, contactId: id };
}

// ── changing it ──────────────────────────────────────────────────────────────
/**
 * Set (or clear, divisionId = null) the division of these customers. The
 * database decides who may (role), on which rows (the contacts UPDATE
 * policies) and moves each customer's records; a row the policies do not let
 * this user update comes back unchanged without an error, so it is listed
 * under `notChanged`. `moved` adds up what the database recorded moving.
 * -> { changed, notChanged, error, moved: { deals, plan_items, future_orders, targets, not_moved } }
 */
export async function setCustomerDivision(contactIds, divisionId) {
  const ids = [...new Set((contactIds || []).filter(Boolean))];
  const moved = { deals: 0, plan_items: 0, future_orders: 0, targets: 0, not_moved: 0 };
  if (!ids.length) return { changed: [], notChanged: [], error: null, moved };
  const startedAt = new Date(Date.now() - 5000).toISOString();
  const changed = [];
  for (let i = 0; i < ids.length; i += 200) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase.from('contacts')
      .update({ division_id: divisionId || null })
      .in('id', ids.slice(i, i + 200))
      .select(COLS);
    if (error) {
      emit();
      return { changed, notChanged: ids.filter((x) => !changed.includes(x)), error: error.message || String(error), moved };
    }
    (data || []).forEach((r) => { known.set(r.id, toInfo(r)); changed.push(r.id); });
  }
  // What moved, as the database recorded it (best effort: a failed read only
  // means the counts are not shown).
  if (changed.length && divisionId) {
    for (let i = 0; i < changed.length; i += 200) {
      // eslint-disable-next-line no-await-in-loop
      const { data } = await supabase.from('customer_division_history')
        .select('contact_id, moved, changed_at')
        .in('contact_id', changed.slice(i, i + 200))
        .gte('changed_at', startedAt)
        .order('changed_at', { ascending: false });
      const latest = new Map();
      (data || []).forEach((h) => { if (!latest.has(h.contact_id)) latest.set(h.contact_id, h.moved || {}); });
      latest.forEach((m) => {
        ['deals', 'plan_items', 'future_orders', 'targets'].forEach((k) => { moved[k] += Number(m[k]) || 0; });
        Object.values(m.not_moved || {}).forEach((rows) => { moved.not_moved += Array.isArray(rows) ? rows.length : 1; });
      });
    }
  }
  emit();
  return { changed, notChanged: ids.filter((x) => !changed.includes(x)), error: null, moved };
}

/** After a change elsewhere (e.g. the export flag), read this customer again. */
export const forgetCustomerDivision = (contactId) => { known.delete(contactId); emit(); };
