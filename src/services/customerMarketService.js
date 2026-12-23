import { useEffect, useState } from 'react';
import { supabase } from 'lib/supabase';

/**
 * CUSTOMER MARKET SHARE (23 Dec 2026, migrations/customer_market_share.sql).
 *
 * Per customer: what it buys in a year from everyone (SAR, entered by its
 * salesman or his managers) and its competitors with their % share (from a
 * company-wide list). JASCO's share = our ERP sales of the last 12 months ÷
 * that yearly total.
 *
 * customer_market_for() returns a row only for customers the caller may see
 * AND change (owner, his managers, head / director / admin), so a row means
 * "may edit". Until the migration is applied the call fails and the columns
 * stay hidden (on = false).
 */

const missingFn = (error) => error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || ''));

/** JASCO's share in %, or null when the yearly total is not known. Capped at 100. */
export function ourSharePct(row) {
  const total = Number(row?.total_purchases);
  if (!row || row.total_purchases == null || !(total > 0)) return null;
  return Math.min(100, (Math.max(0, Number(row.our_12m) || 0) / total) * 100);
}

/**
 * Share of its best year (23 Dec 2026, migrations/customer_market_best.sql):
 * our last 12 months ÷ our best 12 months in a row with this customer, in %.
 * Automatic, from ERP only. null when it never bought from us (or the
 * database does not send best_12m yet).
 */
export function bestYearPct(row) {
  const best = Number(row?.best_12m);
  if (!row || row.best_12m == null || !(best > 0)) return null;
  return Math.min(100, (Math.max(0, Number(row.our_12m) || 0) / best) * 100);
}

/** Competitors, largest first: [{ id, name, share }]. */
export const competitorsOf = (row) => [...(row?.competitors || [])]
  .map((c) => ({ ...c, share: Number(c.share) || 0 }))
  .sort((a, b) => b.share - a.share || String(a.name).localeCompare(String(b.name)));

/** What is left for nobody named: 100 − ours − competitors (null when ours is unknown). */
export function otherPct(row) {
  const ours = ourSharePct(row);
  if (ours == null) return null;
  return 100 - ours - competitorsOf(row).reduce((a, c) => a + c.share, 0);
}

/**
 * Check a form before saving. total: text; rows: [{ name, share }] (share text).
 * Returns { error } or { total, competitors: [{ id?, name, share }] }.
 */
export function checkMarketForm(totalText, rows, list = []) {
  const clean = (s) => String(s ?? '').replace(/[,\s]/g, '');
  const t = clean(totalText);
  let total = null;
  if (t !== '') {
    total = Number(t);
    if (!Number.isFinite(total) || total < 0) return { error: 'total' };
  }
  const seen = new Set();
  const out = [];
  let sum = 0;
  for (const r of rows) {
    const name = String(r.name ?? '').trim();
    const s = clean(String(r.share ?? '').replace('%', ''));
    if (!name && s === '') continue;
    if (!name) return { error: 'name' };
    const share = Number(s);
    if (s === '' || !Number.isFinite(share) || share < 0 || share > 100) return { error: 'share' };
    const key = name.toLowerCase();
    if (seen.has(key)) return { error: 'twice' };
    seen.add(key);
    sum += share;
    const hit = list.find((c) => String(c.name).trim().toLowerCase() === key);
    out.push(hit ? { id: hit.id, share } : { name, share });
  }
  if (sum > 100) return { error: 'sum' };
  return { total, competitors: out };
}

let version = 0;
const listeners = new Set();
const bump = () => { version += 1; listeners.forEach((f) => f()); };

/** contact ids → { on, rows: Map contact_id → row }. */
export function useCustomerMarket(contactIds) {
  const [state, setState] = useState({ on: false, rows: new Map() });
  const [v, setV] = useState(version);
  useEffect(() => { const f = () => setV(version); listeners.add(f); return () => listeners.delete(f); }, []);
  const key = (contactIds || []).slice().sort().join(',');
  useEffect(() => {
    let live = true;
    const ids = key ? key.split(',') : [];
    if (!ids.length) { setState((s) => ({ on: s.on, rows: new Map() })); return undefined; }
    (async () => {
      const rows = new Map();
      for (let i = 0; i < ids.length; i += 300) {
        const { data, error } = await supabase.rpc('customer_market_for', { p_contacts: ids.slice(i, i + 300) });
        if (error) {
          if (!missingFn(error)) console.warn('customer_market_for:', error.message);
          if (live) setState({ on: false, rows: new Map() });
          return;
        }
        (data || []).forEach((r) => rows.set(r.contact_id, r));
      }
      if (live) setState({ on: true, rows });
    })();
    return () => { live = false; };
  }, [key, v]);
  return state;
}

/** The company's competitor list, for the picker. */
export async function listCompetitors() {
  const { data, error } = await supabase.from('competitors').select('id, name, is_active').eq('is_active', true).order('name');
  if (error) throw new Error(error.message);
  return data || [];
}

export async function saveCustomerMarket(contactId, total, competitors, note) {
  const { error } = await supabase.rpc('set_customer_market', { p_contact: contactId, p_total: total, p_competitors: competitors, p_note: note || null });
  if (error) throw new Error(error.message);
  bump();
}
