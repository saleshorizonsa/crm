import { supabase } from '../lib/supabase';
import { viewOnlyUserIds } from './viewOnly';

// WHO A TEAM ALERT ABOUT SOMEONE REACHES — never a deactivated user.
//
// Missed-plan alerts, bounce-back escalations and deal-change alerts go to the
// person's supervisor_id. Deactivating a supervisor left that id in place, so
// every alert about his team went to an account nobody signs into, and nobody
// active ever heard. Plan approval already avoids this (utils/planApproval.js);
// this is the same rule for notifications.
//
// The supervisor while he is active. Otherwise the first ACTIVE person further
// up the supervisor_id chain. Otherwise the company's lead, chosen like the
// plan-approval fallback: an active manager, then supervisor, director, head,
// admin, by id — never the person the alert is about.
//
// Passed over ONLY when the row is seen and is_active is false. A supervisor
// can sit in another company (Nader is group director over three), and a
// salesman cannot read users outside his own company: an unreadable row is
// kept, exactly as the alert was routed before.

const LEAD_ROLES = ['manager', 'supervisor', 'director', 'head', 'admin'];
const MAX_HOPS = 10;

async function companyLead(companyId, aboutId, client) {
  if (!companyId) return null;
  const { data } = await client
    .from('users')
    .select('id, role')
    .eq('company_id', companyId)
    .eq('is_active', true)
    .in('role', LEAD_ROLES);
  const viewOnly = await viewOnlyUserIds(client, companyId);
  const leads = (data || [])
    .filter((u) => u.id !== aboutId && !viewOnly.has(u.id))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  for (const role of LEAD_ROLES) {
    const hit = leads.find((u) => u.role === role);
    if (hit) return hit.id;
  }
  return null;
}

/**
 * @param {string|null} supervisorId the person's supervisor_id (null → null: no change for people with none)
 * @param {{companyId?: string, aboutId?: string, client?: object}} [opts]
 * @returns {Promise<string|null>} the user id to notify, or null for nobody
 */
export async function activeSupervisorOf(supervisorId, { companyId = null, aboutId = null, client = supabase } = {}) {
  if (!supervisorId) return null;
  const seen = new Set();
  let id = supervisorId;
  for (let hop = 0; id && hop < MAX_HOPS && !seen.has(id); hop += 1) {
    seen.add(id);
    const { data: u, error } = await client
      .from('users')
      .select('id, is_active, supervisor_id')
      .eq('id', id)
      .maybeSingle();
    if (error || !u) return id === aboutId ? null : id; // not visible to this reader: keep it
    if (u.is_active !== false && u.id !== aboutId) return u.id;
    id = u.supervisor_id;
  }
  return companyLead(companyId, aboutId, client);
}

/** The same, for many supervisor ids at once (one walk per distinct id). */
export function makeSupervisorResolver(opts = {}) {
  const cache = new Map();
  return (supervisorId, aboutId) => {
    const key = `${supervisorId}|${aboutId}`;
    if (!cache.has(key)) cache.set(key, activeSupervisorOf(supervisorId, { ...opts, aboutId }));
    return cache.get(key);
  };
}
