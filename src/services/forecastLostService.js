import { useCallback, useEffect, useState } from 'react';
import { supabase } from 'lib/supabase';

/**
 * SESSION 52 — the "Lost" confirmation and the forecast status of a customer.
 *
 * - Lost: contacts.forecast_lost_at / forecast_lost_by (migrations/forecast_phase1.sql,
 *   applied). The database stamps the time and the user and refuses anyone but
 *   the customer's salesman or a manager-level user. The forecast reads it at
 *   the NEXT run (status Lost, × 0).
 * - Status: forecast_customer_status() (migrations/forecast_lost_ui.sql). Until
 *   that function exists nothing here asks for it and the badge / filter stay hidden.
 */

// Who the database lets confirm Lost (guard_contacts_forecast_lost): the owner, or these roles.
export const LOST_ROLES = ['manager', 'supervisor', 'director', 'head', 'admin'];
export const canConfirmLost = (role, ownerId, userId) => !!userId && (ownerId === userId || LOST_ROLES.includes(role));

const fail = (error) => { const e = new Error(error?.message || String(error)); e.code = error?.code; throw e; };
const missingFn = (error) => error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || ''));

// ── Lost ─────────────────────────────────────────────────────────────────────
export async function getLost(contactId) {
  const { data, error } = await supabase.from('contacts').select('id, forecast_lost_at, forecast_lost_by').eq('id', contactId).maybeSingle();
  if (error) fail(error);
  if (!data?.forecast_lost_by) return { lostAt: data?.forecast_lost_at || null, lostBy: null, lostByName: '' };
  const { data: u } = await supabase.from('users').select('id, full_name, email').eq('id', data.forecast_lost_by).maybeSingle();
  return { lostAt: data.forecast_lost_at, lostBy: data.forecast_lost_by, lostByName: u?.full_name || u?.email || '' };
}

/** Mark (lost = true) or clear the Lost confirmation. Throws when the database refuses. */
export async function setLost(contactId, lost) {
  const patch = lost ? { forecast_lost_at: new Date().toISOString() } : { forecast_lost_at: null, forecast_lost_by: null };
  const { data, error } = await supabase.from('contacts').update(patch).eq('id', contactId).select('id, forecast_lost_at, forecast_lost_by');
  if (error) fail(error);
  if (!data || !data.length) {
    const e = new Error('not_allowed'); e.code = 'not_allowed'; throw e;
  }
  notify();
  return data[0];
}

/** contact_id → lost_at for every CRM customer matched to the company's ERP codes (admin / director / head / manager). */
export async function lostMapForCompany(companyId) {
  const { data, error } = await supabase.rpc('forecast_customer_meta', { p_company: companyId });
  if (error) fail(error);
  return new Map((data || []).filter((m) => m.lost_at).map((m) => [m.contact_id, m.lost_at]));
}

// ── forecast status (C) ──────────────────────────────────────────────────────
let cache = null;        // Promise<{ on, rows: Map }>
const listeners = new Set();
function notify() { cache = null; listeners.forEach((f) => f()); }
export const resetForecastStatus = () => { cache = null; };

function loadStatuses() {
  if (!cache) {
    cache = Promise.resolve(supabase.rpc('forecast_customer_status', {}))
      .then(({ data, error }) => {
        if (error) {
          if (!missingFn(error)) cache = null;   // a passing failure: ask again next time
          return { on: false, rows: new Map() };
        }
        return { on: true, rows: new Map((data || []).map((r) => [r.contact_id, r])) };
      })
      .catch(() => { cache = null; return { on: false, rows: new Map() }; });
  }
  return cache;
}

/** { on, rows: Map(contact_id → { status, status_factor, last_order, run_month, run_status }), reload }. */
export function useForecastStatuses(active = true) {
  const [state, setState] = useState({ on: false, rows: new Map() });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const f = () => setTick((n) => n + 1);
    listeners.add(f);
    return () => { listeners.delete(f); };
  }, []);
  useEffect(() => {
    if (!active) { setState({ on: false, rows: new Map() }); return undefined; }
    let alive = true;
    loadStatuses().then((s) => { if (alive) setState(s); });
    return () => { alive = false; };
  }, [active, tick]);
  const reload = useCallback(() => notify(), []);
  return { ...state, reload };
}
