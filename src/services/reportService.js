import { supabase } from '../lib/supabase';
// THE revenue rule. Reports does not get its own.
import {
  computeAchieved,
  fetchReturns,
} from '../utils/planningCalculations';
import { fetchAchieverIds } from '../utils/achieverScope';
import { fetchAllRows } from '../utils/fetchAllRows';

const DEAL_SELECT = `
  id, title, amount, final_amount, is_invoiced, invoice_date, stage_changed_at,
  stage,
  created_at, closed_at, lost_at,
  expected_close_date,
  contact:contacts!contact_id(
    id, first_name, last_name, company_name
  ),
  owner:users!owner_id(id, full_name, is_active),
  deal_products(
    id, line_total, uom_value, unit_price,
    quantity, cost_price, line_cost,
    product:products(
      id, material, description, material_group
    )
  )
`;
// `quantity, cost_price, line_cost` are here for the Margin report, which had no
// cost column to read at all: it fell back to 0 and every deal came out at 100%
// margin. cost_price is PER UNIT (dealProductService.addProductToDeal stores it
// alongside line_cost = effectiveQty × cost_price), so a line's cost is
// line_cost, or quantity × cost_price when the line_cost was never written.
// `quantity` comes along because that multiplication needs it.

// Reports is a HISTORICAL view, so this scope deliberately differs from the
// "current" team scopes in teamHierarchy.js / Coverage Console in two ways:
//
//   1. NO is_active filter. A deactivated former team member's deals are still
//      part of what this manager's team actually did, so they must keep showing
//      in their Reports page and in the By Salesman dropdown. Filtering here was
//      also what made a deactivated user's whole subtree unreachable: with the
//      middle node missing from the result set there was no edge left to walk
//      through, so their reports vanished too even while active. Only "current
//      period" screens (Coverage Console, Planning, Forecast, owner pickers)
//      exclude inactive users.
//
//   2. It RECURSES. This was a single query for direct reports only, so a
//      manager saw himself plus his supervisors and nothing beneath them —
//      Mohamed Kamal's Reports covered 2 people out of an actual team of 7.
//      Same downward walk as fetchTeamHierarchy() and the Coverage Console's
//      subtreeOf(), and the same shape as the database's own recursive
//      get_user_subordinates().
//
// Hierarchy is read from `supervisor_id`, NOT `reports_to`. That is deliberate:
// every SECURITY DEFINER function behind RLS (can_user_access_data,
// can_assign_target_to_user, can_manage_user_contacts, get_user_subordinates)
// resolves the tree through supervisor_id, so reading anything else here would
// let this scope disagree with what the database will actually return.
async function getTeamUserIds(userId, role, companyId) {
  // head = company-wide access (scoped to their own company via companyId).
  if (['director', 'admin', 'ceo', 'head'].includes(role)) return null;
  if (role === 'salesman') return [userId];

  // supervisor / manager / sales_manager → own team + self, all levels down.
  // One fetch of the company then an in-memory walk, rather than a query per
  // level: cheaper, and it keeps the traversal identical to the other two.
  const { data: allUsers } = await supabase
    .from('users')
    .select('id, supervisor_id')
    .eq('company_id', companyId);

  const childrenOf = new Map();
  (allUsers || []).forEach((u) => {
    if (!u.supervisor_id) return;
    if (!childrenOf.has(u.supervisor_id)) childrenOf.set(u.supervisor_id, []);
    childrenOf.get(u.supervisor_id).push(u.id);
  });

  const team = [userId];
  const seen = new Set([userId]); // guards against a cyclic supervisor_id chain
  const queue = [userId];
  while (queue.length) {
    for (const childId of childrenOf.get(queue.shift()) || []) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      team.push(childId);
      queue.push(childId);
    }
  }

  return team;
}

export function computeDateRange(period) {
  const now = new Date();
  const y   = now.getFullYear();
  const m   = now.getMonth();

  switch (period) {
    case 'this_month':
      return { from: new Date(y, m, 1).toISOString(),     to: new Date(y, m + 1, 0, 23, 59, 59).toISOString() };
    case 'last_month':
      return { from: new Date(y, m - 1, 1).toISOString(), to: new Date(y, m, 0, 23, 59, 59).toISOString() };
    case 'this_quarter': {
      const q = Math.floor(m / 3);
      return { from: new Date(y, q * 3, 1).toISOString(), to: new Date(y, q * 3 + 3, 0, 23, 59, 59).toISOString() };
    }
    case 'last_quarter': {
      let q = Math.floor(m / 3) - 1, qy = y;
      if (q < 0) { q = 3; qy = y - 1; }
      return { from: new Date(qy, q * 3, 1).toISOString(), to: new Date(qy, q * 3 + 3, 0, 23, 59, 59).toISOString() };
    }
    case 'this_year':
      return { from: new Date(y, 0, 1).toISOString(),     to: new Date(y, 11, 31, 23, 59, 59).toISOString() };
    case 'last_year':
      return { from: new Date(y - 1, 0, 1).toISOString(), to: new Date(y - 1, 11, 31, 23, 59, 59).toISOString() };
    default:
      return { from: null, to: null };
  }
}

/**
 * Won deals at their entered `amount`, over whatever rows are passed.
 *
 * NOT Achieved, and no longer used for any revenue figure — see
 * getReportAchieved below, which is. This stays for the ONE thing it is
 * right for: describing the deals the pipeline tables are listing, which are
 * dated by closed_at and include deals not yet invoiced.
 */
export function reportWonTotal(deals = []) {
  return (deals || [])
    .filter((d) => d?.stage === 'won')
    .reduce((s, d) => s + (d.amount || 0), 0);
}

/**
 * ACHIEVED for the Reports page: the shared rule, nothing local.
 *
 * WHY THIS IS A SECOND FETCH rather than a filter over getReportDeals.
 * Those two select DIFFERENT ROWS on purpose and neither is wrong:
 *
 *   getReportDeals   a historical PIPELINE view. A won deal belongs to the
 *                    period it was CLOSED in (closed_at), because that is
 *                    when the selling happened.
 *   this             a revenue LEDGER. A won deal belongs to the period it
 *                    was INVOICED in (invoice_date), because that is when the
 *                    money was billed — and a deal closed in September and
 *                    invoiced in October is September pipeline and October
 *                    revenue.
 *
 * Making one array serve both would have meant dating one of them wrongly, so
 * the page now carries both and every REVENUE figure reads this one while
 * every count, stage and velocity figure keeps reading the other.
 *
 * Scope is the report team scope (getTeamUserIds, which deliberately includes
 * INACTIVE former team members — see its comment) INTERSECTED with the
 * achievers, because Achieved is only ever measured over achievers.
 *
 * @returns {{ deals: object[], returns: object[], achieverIds: string[],
 *             error: Error|null }} the invoiced rows and the credit notes, for
 *   the caller to put through computeAchieved once its own filters are applied
 *   — so the figure on screen always describes the rows on screen.
 */
export async function getReportAchieved({ companyId, userId, role, dateFrom, dateTo }) {
  const empty = { deals: [], returns: [], achieverIds: [], error: null };
  if (!companyId || !dateFrom || !dateTo) return empty;

  const teamIds = await getTeamUserIds(userId, role, companyId);
  const achievers = await fetchAchieverIds({ companyId, ownerIds: teamIds });
  if (!achievers.length) return empty;

  // Windowed in the QUERY, not client-side: invoice_date is a plain date
  // column, so there is no timezone question to get wrong and no reason to
  // pull the whole history back to filter it here.
  const [dealsRes, returns] = await Promise.all([
    supabase
      .from('deals')
      // `owner_id` EXPLICITLY, as well as the embedded owner. DEAL_SELECT carries
      // only `owner:users!owner_id(...)`, and computeAchieved scopes on the raw
      // `d.owner_id` column — so without this every row read `undefined` for its
      // owner, matched nobody in the achiever set, and the whole report returned
      // 0.00. /numbers-check caught it on the first September run.
      .select(`owner_id, ${DEAL_SELECT}`)
      .eq('company_id', companyId)
      .in('owner_id', achievers)
      .eq('stage', 'won')
      .eq('is_invoiced', true)
      .gte('invoice_date', dateFrom)
      .lte('invoice_date', dateTo)
      .order('invoice_date', { ascending: false }),
    fetchReturns({ companyId, ownerIds: achievers, start: dateFrom, end: dateTo }),
  ]);

  if (dealsRes.error) return { ...empty, error: dealsRes.error };
  return {
    deals: dealsRes.data || [],
    returns: returns || [],
    achieverIds: achievers,
    error: null,
  };
}

/**
 * The three figures every revenue surface on Reports shows, from rows the
 * caller has already filtered. computeAchieved is the shared rule; this only
 * names its outputs the way the screen labels them.
 *
 * NOTE ON RETURNS, as of 2026-10-05: all five credit notes in production are
 * UNMATCHED (deal_id IS NULL), so they reduce nobody's Achieved and `returns`
 * reads 0.00 with `net` equal to `invoiced`. That is correct, not a bug — an
 * unmatched return has no owner to charge. migrations/
 * relink_returns_on_invoice_correction.sql (NOT APPLIED) is what links them.
 */
export function reportAchievedTotals({ deals = [], returns = [], achieverIds = [], start, end }) {
  const split = computeAchieved({
    deals, contributorIds: achieverIds, start, end, returns,
  });
  return {
    invoiced: split.grossTotal,   // before returns
    returns: split.returnsTotal,
    net: split.total,             // what every dashboard calls Achieved
    invoiceCount: split.count,
    returnsCount: split.returnsCount,
    perPerson: split.perPerson,
    returnsPerPerson: split.returnsPerPerson,
    deals: split.deals,
  };
}

export const reportService = {
  async getReportDeals(companyId, userId, role, dateFrom, dateTo) {
    const teamIds = await getTeamUserIds(userId, role, companyId);

    // Fetch without date filter first — filter client-side because different
    // stages use different date fields:
    //   won deals  → closed_at
    //   lost deals → closed_at or lost_at
    //   open deals → created_at
    // Paged (G6): this is every deal in scope, past the 1,000 rows one
    // request returns; unpaged, the OLDEST deals fell off first.
    const { data: allData, error } = await fetchAllRows(() => {
      let query = supabase
        .from('deals')
        .select(DEAL_SELECT, { count: 'exact' })
        .eq('company_id', companyId);
      if (teamIds) query = query.in('owner_id', teamIds);
      return query.order('created_at', { ascending: false });
    });

    if (error) return { data: [], error };

    const filtered = (allData || []).filter(deal => {
      if (!dateFrom && !dateTo) return true;

      let dateToCheck;
      if (deal.stage === 'won') {
        dateToCheck = deal.closed_at || deal.expected_close_date || deal.created_at;
      } else if (deal.stage === 'lost') {
        dateToCheck = deal.closed_at || deal.lost_at || deal.created_at;
      } else {
        dateToCheck = deal.created_at;
      }

      if (!dateToCheck) return false;
      const d = new Date(dateToCheck);
      if (dateFrom && d < new Date(dateFrom)) return false;
      if (dateTo   && d > new Date(dateTo))   return false;
      return true;
    });

    return { data: filtered, error: null };
  },
};
