import { supabase } from 'lib/supabase';
import {
  fetchAchieved,
  fetchMonthlyTargets,
  targetPerPerson,
  computeAnnualTarget,
  computeAnnualAllocation,
  computeAchieved,
  computeCoverage,
  achieverIdsFrom,
  isAchievedDeal,
  achievedAmount,
  contributorIdsFrom,
  wonNotInvoicedList,
  summarizeWonNotInvoiced,
} from 'utils/planningCalculations';
import { fetchOpenFunnel } from 'utils/openFunnel';
import { fetchWinRate3m } from 'utils/winRate3m';
import { computeKpiStripData } from 'utils/kpiStripData';
import { computePlanningPageSummary, openPlanTotal, fetchSubmissionPlanned } from 'utils/planningPageSummary';
import {
  getMonthlyTarget,
  getScopeMonthlyTotals,
  forecastService,
} from 'services/supabaseService';
import {
  achievedForRows,
  withTargetRowProgress,
  distinctPeopleScope,
} from 'utils/targetProgress';
import { achievedForBuckets, monthBuckets, rangeYear } from 'utils/achievedSeries';
import { performanceBars, performanceTotals } from 'utils/performanceBarData';
import { calcCoverageMetrics } from 'utils/coverageConsoleMetrics';
import {
  calcDivisionMetrics, groupByDivision, divisionRowOwners, scopeUserIds,
} from 'utils/salesDivisionMetrics';
import { fetchAdditionalDivisions } from 'utils/divisionMembership';
import { subtreeIdsOf } from 'utils/teamHierarchy';
import { activeIdsFrom } from 'utils/achieverScope';
// wonNotInvoicedList and summarizeWonNotInvoiced are already imported above,
// from the same module.
import { buildCoverageDrill, RAIL_SEGMENTS } from 'utils/coverageDrill';
import { buildPlanningDrill, customerKey, isConvertedWithDeal } from 'utils/planningDrill';
import { computeGapCloser } from 'utils/gapCloser';
import { buildTeamPlanBoard, PLAN_STATUS } from 'utils/teamPlanBoard';
import { computePlanAccuracy, monthRange } from 'utils/planAccuracy';
import {
  computeSlippingDeals, fetchCompletedMonths, computePlanRealism, realismSentence,
  computeUnplannedBuyers, PUSH_STATUSES,
} from 'utils/planInsights';
import { fetchVisits, summariseVisits } from 'utils/visits';
import { buildPacingDrill, DEPARTED_ROW_ID } from 'utils/pacingDrill';
import { fetchPlanContacts, summarisePlanContacts } from 'utils/planContacts';
import { computeWeeklyPacing } from 'utils/weeklyPacing';
import { wholePeriodOf, isCurrentMonthRange } from 'utils/dashboardDateUtils';
import { buildForecast } from 'utils/forecastEngine';
import { loadSalesMonitor } from 'utils/salesMonitorData';
// Session 41: the Funnel group's independent recomputation.
import { partitionOpenFunnel as partitionOpenFunnelS41 } from 'utils/openFunnel';
import { THRESHOLDS as MONITOR_THRESHOLDS } from 'utils/salesMonitorThresholds';
import { riyadhDate as riyadhDateS41 } from 'utils/visits';
// Session 40: the purpose split and the Collection count, recounted.
import { PURPOSES as PURPOSES_S40 } from 'utils/visitPurpose';
import { computeSalesMonitor, OUTCOME_ORDER, DEPARTED_ID, NO_TARGET_ID } from 'utils/salesMonitor';
// Session 43: one plan per division for a person in more than one division.
import {
  fetchPlanDivisions, fetchDivisionNames, planUnitsFor, planTitle, probePlanDivisionColumn, perDivisionStatusText,
} from 'utils/planDivisions';
// Session 44: approved by its own owner reads "self-approved".
import { isSelfApproved, SELF_APPROVED } from 'utils/planSelfApproval';
import {
  reportService,
  reportWonTotal,
  getReportAchieved,
  reportAchievedTotals,
} from 'services/reportService';
import { fetchExportFlags, fetchExportDivision } from 'utils/exportCustomers';
import { classifyTargetCustomers, BY_CUSTOMERS } from 'utils/targetExportDivision';
import { probeCustomerDivision } from 'utils/customerDivision';
import { fetchAllRows } from 'utils/fetchAllRows';
import {
  PLANNED_STATUSES as DUP_PLANNED_STATUSES, groupDuplicates, duplicateExportRows,
  fetchContactNames as fetchDuplicateContactNames,
} from 'utils/planDuplicates';

// THE NUMBERS CHECK — every figure the app shows for one scope, beside ONE
// reference figure.
//
// Why it exists: the same month's revenue used to read one number on the KPI
// strip, another on the Director card, another on Planning and another on the
// Coverage Console, and the only way to find out was to open four pages and
// squint. Several sessions of work have put each of those figures on a shared
// rule; this page is how anyone can CHECK that, in one click, rather than
// trusting a changelog.
//
// TWO RULES THIS FILE OBEYS, and they are the whole point:
//
//  1. The reference is computed ONCE, straight from the shared rules.
//  2. Every other row calls THE SAME FUNCTION THE SCREEN CALLS, with the
//     arguments that screen would pass. No row re-implements a figure — a second
//     implementation that agrees proves nothing about the screen, and one that
//     disagrees cannot be told apart from a real bug.
//
// Where a screen computed a figure inline inside its component, that
// computation was lifted into a pure exported function and the screen now calls
// it too: utils/coverageConsoleMetrics.js (calcCoverageMetrics),
// utils/performanceBarData.js (performanceBars/performanceTotals), openPlanTotal
// in utils/planningPageSummary.js and reportWonTotal in
// services/reportService.js. Nothing about the arithmetic changed.
//
// TWO WINDOWS, BOTH LEGITIMATE. A figure is only comparable to a reference over
// the same window, and the app deliberately uses two:
//   • the SELECTED period — Achieved, Target, Planning's funnel, the Coverage
//     Console's and Insights' funnel;
//   • the CURRENT calendar month — the KPI strip's Funnel card and
//     Won-not-invoiced, which are live operational figures and do not move when
//     somebody looks at a past month.
// So the reference carries BOTH funnels, each from fetchOpenFunnel, and every
// row is compared against the one its screen uses. Collapsing them into one
// would have failed every past-month check for no reason at all.
//
// READ-ONLY. Nothing in this file writes, and nothing calls an RPC.

/**
 * Who may open the page.
 *
 * Lives here rather than in the page so the route guard (Routes.jsx) and the nav
 * entry (Header.jsx) read the same list: a hidden link is not a permission, and
 * two copies of a role list are how one of them ends up stale.
 */
export const NUMBERS_CHECK_ROLES = ['admin', 'director'];

/** Money rows agree to 1 SAR; percentage rows to 0.1 of a point. */
export const MONEY_TOLERANCE = 1;
export const PCT_TOLERANCE = 0.1;

const sum = (obj) => Object.values(obj || {}).reduce((s, v) => s + (Number(v) || 0), 0);
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * The month AFTER `end`'s month, as yyyy-MM-dd — the Coverage Console's
 * carry-in window.
 *
 * Built from the STRING's year and month, then formatted from local date parts.
 * Never toISOString(): users are in Asia/Riyadh (UTC+3), where that turns the
 * 1st of a month into the last day of the previous one.
 */
function nextMonthBounds(end) {
  const y = Number(String(end).slice(0, 4));
  const m = Number(String(end).slice(5, 7)) - 1; // 0-based
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { start: ymd(new Date(y, m + 1, 1)), end: ymd(new Date(y, m + 2, 0)) };
}

/**
 * One comparison.
 *
 * `expected: null` marks a figure with nothing to compare against — the
 * reference rows themselves, and counts shown only for context. Those report as
 * "info" and are never counted as a pass or a failure.
 */
function row({ label, value, expected = null, kind = 'money', note = null, knownToDiffer = false }) {
  // kind 'count' compares EXACTLY. A row count has no rounding to forgive, and
  // the money tolerance of 1 would report "0 expected, 1 found" as agreement —
  // which is exactly the size of defect the division-attribution rows look for.
  const tolerance = kind === 'pct' ? PCT_TOLERANCE : (kind === 'count' ? 0 : MONEY_TOLERANCE);
  const has = expected !== null && expected !== undefined && Number.isFinite(Number(value));
  const diff = has ? n(value) - n(expected) : null;
  let status = 'info';
  if (has) status = Math.abs(diff) <= tolerance ? 'ok' : 'bad';
  return {
    label, value: n(value), expected: has ? n(expected) : null, diff,
    kind, status, note, knownToDiffer,
  };
}

/**
 * Who counts, for a scope choice.
 *
 *   company → every achiever in the company (the screens pass ownerIds = null)
 *   team    → one manager/supervisor and his active subtree
 *   person  → one person
 *
 * THREE id sets come back, because the app deliberately measures different
 * things over different people and conflating them is exactly how figures drift:
 *   ownerIds       the raw scope a screen is handed (null = whole company)
 *   achieverIds    whose revenue and monthly target count — contributors plus
 *                  anyone individually flagged users.is_contributor
 *   contributorIds contributor roles only. Kept because Planned and Carry-In
 *                  are still measured over it — a flagged manager carries no
 *                  monthly plan. CONVERSION no longer uses it: it moved to the
 *                  achiever scope on 2026-10-05 (decision D4), so Achieved,
 *                  Target and Conversion are now one scope.
 */
export function resolveScope({ users, scope }) {
  const all = users || [];
  if (!scope || scope.kind === 'company' || !scope.userId) {
    // COMPANY: everyone, active or not, for the HISTORICAL figures.
    //
    // contributorIds stays ACTIVE-ONLY even here, because it is what the
    // Planned and Carry-In rows are measured over and those are
    // forward-looking (CEO decision 2026-10-07). achieverIds carries the
    // company rule for Target and Achieved. The two halves of the decision,
    // one line apart.
    return {
      ownerIds: null,
      achieverIds: achieverIdsFrom(all, { includeInactive: true }),
      contributorIds: contributorIdsFrom(all),
      label: 'Whole company',
      person: null,
    };
  }
  const person = all.find((u) => u.id === scope.userId) || null;
  if (scope.kind === 'team') {
    // TEAM stays ACTIVE-ONLY (the rule's other half), and subtreeIdsOf's
    // default already enforces it — it is stated here because the bundle's user
    // rows are no longer pre-filtered, so the active-only behaviour of these
    // two branches now depends on these functions rather than on the query.
    const below = subtreeIdsOf({ users: all, rootId: scope.userId });
    const ids = [scope.userId, ...below];
    const members = ids.map((id) => all.find((u) => u.id === id)).filter(Boolean);
    return {
      ownerIds: ids,
      achieverIds: achieverIdsFrom(members),
      contributorIds: contributorIdsFrom(members),
      label: `${person?.full_name || 'team'} + team (${below.length} below)`,
      person,
    };
  }
  const members = person ? [person] : [];
  return {
    ownerIds: [scope.userId],
    achieverIds: achieverIdsFrom(members),
    contributorIds: contributorIdsFrom(members),
    label: person?.full_name || scope.userId,
    person,
  };
}

/**
 * ONE read of everything the screens would fetch, so a check does not issue four
 * copies of the same query.
 *
 * The shape is deliberately the Coverage Console's `data` bundle, because
 * calcCoverageMetrics and calcDivisionMetrics both take exactly that — and each
 * query here is the SAME query that screen issues: same columns, same filters,
 * same window. A bundle that quietly differed would make those two screens' rows
 * measure something the screens never show, which is worse than not checking
 * them at all.
 */
async function loadBundle({ companyId, start, end, year }) {
  const now = new Date();
  const w3Start = new Date(now.getFullYear(), now.getMonth() - 3, 1).toISOString();
  const w3End = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59).toISOString();
  const next = nextMonthBounds(end);

  const results = await Promise.all([
    // The Coverage Console's deal read, column for column — paged like it (G6).
    fetchAllRows(() => supabase.from('deals')
      .select('id, title, stage, amount, final_amount, is_invoiced, invoice_date, expected_close_date, owner_id, division_id, forecast_amount, forecast_probability, contact_id, stage_changed_at, closed_at, created_at, invoice_number', { count: 'exact' })
      .eq('company_id', companyId).not('stage', 'eq', 'lost')),
    // EVERY user, not just the active ones (CEO decision 2026-10-07): the
    // bundle feeds the company-level Coverage Console and Insights figures,
    // which are company totals and now include people who have left. Screens
    // that list PEOPLE still filter is_active themselves — widening the bundle
    // changes which figures are summed, not who is offered in a picker.
    supabase.from('users')
      .select('id, full_name, role, supervisor_id, is_active, is_contributor, sales_division_id')
      .eq('company_id', companyId),
    // Monthly target rows overlapping the SELECTED period. status = 'active'
    // matters: draft and superseded rows count nowhere else.
    supabase.from('sales_targets')
      .select('assigned_to, target_amount, period_type, target_type, period_start, period_end, product_group, client_targets(target_amount)')
      .eq('company_id', companyId).eq('status', 'active').eq('period_type', 'monthly')
      .lte('period_start', end).gte('period_end', start),
    // The 3 completed months, for every conversion rate computed in memory.
    // invoice_number travels with the rows because isImportedDeal needs it —
    // without it every loaded-in invoice looks worked and the rate inflates.
    supabase.from('deals')
      .select('id, stage, owner_id, division_id, created_at, closed_at, invoice_number')
      .eq('company_id', companyId).gte('created_at', w3Start).lte('created_at', w3End),
    // EVERY status, so the Current Sales Plan row can be checked against the
    // open-only rule instead of against a pre-filtered set that would make
    // openPlanTotal agree with itself by construction.
    supabase.from('opportunities')
      .select('id, owner_id, planned_amount, status, expected_month')
      .eq('company_id', companyId).gte('expected_month', start).lte('expected_month', end),
    // Carry-in: NEXT month's committed orders, pending only — the console's rule.
    supabase.from('future_orders')
      .select('id, owner_id, planned_amount, expected_month, status')
      .eq('company_id', companyId).eq('status', 'pending')
      .gte('expected_month', next.start).lte('expected_month', next.end),
    // Every credit note of the year. Wider than the console's windowed read
    // because the Performance Summary nets twelve separate months; computeAchieved
    // windows them by return_date itself, so the wider set changes no figure.
    supabase.from('deal_returns')
      .select('id, deal_id, return_date, return_amount, deals!inner(owner_id, division_id)')
      .eq('company_id', companyId)
      .gte('return_date', `${year}-01-01`).lte('return_date', `${year}-12-31`),
    // The whole year's monthly rows, for the Performance Summary's twelve bars.
    supabase.from('sales_targets')
      .select('assigned_to, target_amount, period_type, target_type, period_start, period_end, status, product_group, client_targets(target_amount)')
      .eq('company_id', companyId).eq('status', 'active').eq('period_type', 'monthly')
      .gte('period_start', `${year}-01-01`).lte('period_start', `${year}-12-31`),
  ]);

  const [deals, users, targets, deals3m, oppsAll, futureOrders, returns, yearTargets] = results;
  const firstError = results.find((r) => r.error);
  const oppRows = oppsAll.data || [];

  return {
    deals: deals.data || [],
    users: users.data || [],
    targets: targets.data || [],
    deals3m: deals3m.data || [],
    // The console fetches OPEN opportunities only; oppsAll keeps the rest for
    // the Current Sales Plan row.
    opps: oppRows.filter((o) => (o.status || 'open') === 'open'),
    oppsAll: oppRows,
    futureOrders: futureOrders.data || [],
    // fetchReturns flattens owner_id and the DEAL's division onto the row; the
    // console's bundle expects the same shape.
    returns: (returns.data || []).map((r) => ({
      ...r, owner_id: r.deals?.owner_id ?? null, division_id: r.deals?.division_id ?? null,
    })),
    yearTargets: yearTargets.data || [],
    monthStart: start,
    monthEnd: end,
    now,
    error: firstError?.error || null,
  };
}

/**
 * THE INVARIANT THIS SECTION EXISTS FOR: the divisions sum to the company.
 *
 * Deals were always attributed by deals.division_id, but target rows, plan
 * items and future orders were attributed per PERSON — so a person in two
 * divisions had their whole target and whole plan counted in BOTH. Mohamed
 * Kamal is in Export and PVC Compound, and the October panel read 5.75M of
 * target against a company target of 3.70M, visibly wrong to anyone who added
 * the column up but checked by nothing. These rows add it up.
 *
 * Deliberately re-reads targets, plan items and future orders WITH division_id
 * rather than reusing loadBundle's rows: those three columns arrive with
 * migrations/division_attribution.sql, and selecting a column PostgREST does
 * not know about fails the whole request. Keeping them in their own reads means
 * that, until the migration is applied, this section says so in one row instead
 * of taking the rest of the page down with it.
 */
async function buildDivisionGroups({
  companyId, consoleData, reference, planning, start, end, users,
}) {
  const next = nextMonthBounds(end);
  const [divRes, additionalByUser, tRes, oRes, fRes] = await Promise.all([
    supabase.from('sales_divisions')
      .select('id, name, sort_order').eq('company_id', companyId).order('sort_order'),
    fetchAdditionalDivisions({ companyId, userIds: (users || []).map((u) => u.id) }),
    supabase.from('sales_targets')
      .select('assigned_to, target_amount, period_type, target_type, period_start, period_end, product_group, division_id, client_targets(target_amount)')
      .eq('company_id', companyId).eq('status', 'active').eq('period_type', 'monthly')
      .lte('period_start', end).gte('period_end', start),
    supabase.from('opportunities')
      .select('id, owner_id, planned_amount, status, expected_month, division_id')
      .eq('company_id', companyId).eq('status', 'open')
      .gte('expected_month', start).lte('expected_month', end),
    supabase.from('future_orders')
      .select('id, owner_id, planned_amount, expected_month, status, division_id')
      .eq('company_id', companyId).eq('status', 'pending')
      .gte('expected_month', next.start).lte('expected_month', next.end),
  ]);

  const blocked = [tRes, oRes, fRes].find((r) => r?.error);
  if (blocked) {
    return [{
      screen: 'Divisions sum = company',
      fn: 'calcDivisionMetrics',
      rows: [row({
        label: 'Not checkable yet',
        value: 0,
        note: 'migrations/division_attribution.sql has not been applied, so one of'
          + ' sales_targets / opportunities / future_orders has no division_id'
          + ` column yet: "${blocked.error.message}". Until it is, a plan item or`
          + ' future order has no division of its own and the panel falls back to'
          + " its owner's primary — correct for everyone in one division, and"
          + ' double-counting for anyone in two.',
      })],
    }];
  }

  const divisions = divRes.data || [];
  // The same bundle the panel builds, with the division-aware rows swapped in.
  const divData = {
    ...consoleData,
    targets: tRes.data || [],
    opps: oRes.data || [],
    futureOrders: fRes.data || [],
  };
  // role 'director' with no viewer id is the panel's own company-level scope:
  // everyone, which is what summing to the company requires.
  const scopeIds = scopeUserIds({ users, viewerId: null, role: 'director' });
  const perDivision = groupByDivision({
    users, divisions, scopeIds, additionalByUser,
    // The same rule as the page: rows in their own division (session 23).
    rowOwners: divisionRowOwners({
      users, deals: divData.deals || [], returns: divData.returns || [], opps: divData.opps || [],
      futureOrders: divData.futureOrders || [], targets: divData.targets || [],
    }),
  }).map((g) => ({
    g, m: calcDivisionMetrics(g.userIds, { ...divData, divisionId: g.id, divisionRow: true }) || {},
  }));

  const total = (pick) => perDivision.reduce((s, { m }) => s + n(pick(m)), 0);
  const sumRows = [
    row({
      label: `Divisions sum = company — Target (${perDivision.length} divisions)`,
      value: total((m) => m.target),
      expected: reference.target,
      note: 'the row this session exists for. Before the fix the panel summed to'
        + ' 5.75M against a company target of 3.70M, because a target row was'
        + " counted in every division its holder belonged to.",
    }),
    row({
      label: 'Divisions sum = company — Achieved',
      value: total((m) => m.achieved),
      expected: reference.achieved,
      note: 'deals are attributed STRICTLY by deals.division_id, with no owner'
        + ' fallback — so a deal whose division is null belongs to no division'
        + ' and this row reads short until the backfill is applied. A ✗ here'
        + ' names new NULL-division deals: only DealModal sets the column, and'
        + ' the BEFORE INSERT trigger in the migration is what closes the hole.',
    }),
    row({
      label: 'Divisions sum = company — Planned (open plan)',
      value: total((m) => m.planned),
      expected: planning.plannedOpen,
    }),
    row({
      label: 'Divisions sum = company — Funnel dated into this period',
      value: total((m) => m.monthFunnel),
      expected: reference.funnelWindow,
    }),
  ];

  // ── per division: the panel's planned gap against Planning's ─────────────
  //
  // Only where the division has exactly ONE supervisor, because that is the
  // only case where a Planning screen covers the same people: Planning scopes
  // by HIERARCHY (a supervisor and his subtree) and the panel scopes by
  // DIVISION, and the two coincide only when the division is that subtree.
  // Where they do not, the row would be comparing two different populations
  // and a ✗ would mean nothing.
  const gapRows = [];
  for (const { g, m } of perDivision) {
    const members = g.userIds.map((id) => users.find((u) => u.id === id)).filter(Boolean);
    const sups = members.filter((u) => u.role === 'supervisor' && u.is_active !== false);
    if (sups.length !== 1) {
      gapRows.push(row({
        label: `${g.name} — planned gap (no single supervisor, info only)`,
        value: n(m.plannedGap),
        note: `${sups.length} supervisors in this division, so there is no one`
          + ' Planning screen covering the same people to compare against.',
      }));
      continue;
    }
    const sup = sups[0];
    const sc = resolveScope({ users, scope: { kind: 'team', userId: sup.id } });
    // eslint-disable-next-line no-await-in-loop
    const sp = await computePlanningPageSummary({
      companyId, ownerIds: sc.ownerIds, start, end,
    });
    // The division scope includes everyone (it has to sum to a company total
    // that does), and a supervisor's subtree is active-only — the two halves of
    // the CEO's rule of 2026-10-07. So the two figures are the same arithmetic
    // over genuinely different populations whenever a division has ever had a
    // member who left.
    //
    // It is an EQUALITY only while the populations coincide, and an INFO row
    // with both figures when they do not. Asserting equality across two
    // deliberately different scopes is how a check starts crying wolf, and a
    // check nobody believes catches nothing. What is lost is real and worth
    // stating: this row caught the NULL-division deal in September (39,423
    // against 0), and for a division with a departed member it would now report
    // rather than fail.
    const divAchievers = achieverIdsFrom(members, { includeInactive: true });
    const samePeople = divAchievers.length === sc.achieverIds.length
      && divAchievers.every((id) => sc.achieverIds.includes(id));
    gapRows.push(row({
      label: samePeople
        ? `${g.name} — planned gap vs Planning for ${sup.full_name || sup.id}`
        : `${g.name} — planned gap ${Math.round(n(m.plannedGap)).toLocaleString('en-US')}`
          + ` vs Planning ${Math.round(n(sp.plannedGap)).toLocaleString('en-US')} (info only)`,
      value: n(m.plannedGap),
      expected: samePeople ? n(sp.plannedGap) : null,
      note: samePeople
        ? 'the division and this supervisor\'s subtree are the same people, so'
          + ' the two screens must agree'
        : `DIFFERENT POPULATIONS BY RULE: ${divAchievers.length} in the division`
          + ` (everyone, active or not — a division total has to sum to a company`
          + ` total) against ${sc.achieverIds.length} in ${sup.full_name || 'the'}`
          + " subtree (active only — a team figure). Not comparable, so it is"
          + ' reported rather than asserted.',
    }));
  }

  // ── The rail drill's "By division" view (session 23) ─────────────────────
  // Every ROW under its own division: each division's segment totals must add
  // to the rail's segment total (Shortfall excepted — a company gap is not the
  // sum of its parts). The won-not-invoiced split is reported by division.
  const companyMetrics = calcDivisionMetrics(scopeIds, { ...divData, divisionId: null }) || {};
  const byDiv = buildCoverageDrill({
    metrics: companyMetrics, users, divisions, byDivision: true, monthEnd: end,
  });
  const drillRows = [];
  RAIL_SEGMENTS.filter((seg) => seg.key !== 'shortfall').forEach((seg) => {
    const segOut = byDiv.segments[seg.key] || { total: 0, divisions: [] };
    const parts = segOut.divisions || [];
    drillRows.push(row({
      label: `Rail drill by division — ${seg.label}: divisions add to the rail`,
      value: parts.reduce((s, d) => s + n(d.total), 0),
      expected: segOut.total,
      note: parts.map((d) => `${d.name} ${Math.round(n(d.total)).toLocaleString('en-US')}`).join('; ') || 'nothing in this segment',
    }));
  });
  const sf = byDiv.segments.shortfall || { divisions: [] };
  drillRows.push(row({
    label: 'Rail drill by division — Shortfall: per-division personal gaps (info only)',
    value: (sf.divisions || []).reduce((s, d) => s + n(d.total), 0),
    expected: null,
    note: (sf.divisions || []).map((d) => `${d.name}: ${d.people.map((p) => `${p.name} ${Math.round(n(p.rows[0]?.target)).toLocaleString('en-US')} target`).join(', ')}`).join(' | '),
  }));

  return [
    { screen: 'Rail drill by division', fn: 'buildCoverageDrill (byDivision)', rows: drillRows },
    { screen: 'Divisions sum = company', fn: 'calcDivisionMetrics', rows: sumRows },
    { screen: 'Division planned gap vs Planning', fn: 'computePlanningPageSummary', rows: gapRows },
  ];
}

/**
 * THE PLAN ACCOUNTED FOR ALL OF IT, OR SAID WHERE THE REST CAME FROM.
 *
 * Session 13 part B looks back at a completed month and splits its revenue by
 * where it came from: invoiced deals that began as a plan item, and invoiced
 * deals that did not. The two halves have to add to that month's Achieved —
 * if they do not, one of them is counting something twice or dropping it, and
 * a "plan hit rate" built on either is fiction.
 *
 * Asserted gross, and the net is checked against fetchAchieved separately:
 * a credit note reduces Achieved without belonging to either half.
 *
 * WEEKLY PACING is checked where it must agree with the month: the last week
 * that has happened carries the month's cumulative Achieved so far, which is
 * the same figure the Achieved card shows. A separate bucketing of the same
 * invoices is exactly the sort of thing that quietly loses one.
 */
/**
 * THE THREE LOOKS BACK RECONCILE TO THE SHARED RULES.
 *
 * Plan realism's invoiced is the month's Achieved, and it splits into from a
 * plan + unplanned — per person and for the team, against fetchAchieved read
 * on its own. The named people plus the unnamed departed figure make the team.
 * Unplanned buyers' invoiced is exactly the active people's "Unplanned".
 * Slipping deals counts every future_orders row it was given, against a
 * separate count of the table.
 */
async function buildPlanInsightsRows({ companyId, bundle, start }) {
  const users = bundle.users || [];
  const everyone = users.map((u) => u.id);
  const active = users.filter((u) => u.is_active !== false).map((u) => u.id);
  if (!active.length) return [];
  const monthKey = String(start).slice(0, 7);
  const label = monthRange(monthKey).start.slice(0, 7);
  const rows = [];
  const money = (v) => Math.round(n(v)).toLocaleString('en-US');

  const monthsData = await fetchCompletedMonths({ companyId, ownerIds: everyone, users, months: [monthKey] });
  const realism = computePlanRealism({ monthsData, activeIds: active });
  const team = realism.team.months[monthKey];

  const teamAch = await fetchAchieved({ companyId, contributorIds: everyone, start: monthsData[0].start, end: monthsData[0].end });
  rows.push(row({
    label: `Plan realism — team ${label}: from a plan + unplanned = invoiced`,
    value: n(team.fromPlan) + n(team.unplanned),
    expected: team.invoiced,
    note: `${realismSentence(team)}; from a plan ${money(team.fromPlan)}, unplanned ${money(team.unplanned)}`,
  }));
  rows.push(row({
    label: `Plan realism — team ${label}: invoiced = Achieved gross (fetchAchieved)`,
    value: team.invoiced,
    expected: teamAch.grossTotal,
  }));
  const named = realism.people.reduce((s, p) => s + n(p.months[monthKey]?.invoiced), 0);
  rows.push(row({
    label: `Plan realism — team ${label}: named people + people no longer active = team invoiced`,
    value: named + n(realism.team.departed[monthKey]?.invoiced),
    expected: team.invoiced,
    note: `named ${money(named)}, not active ${money(realism.team.departed[monthKey]?.invoiced)} (never shown by name)`,
  }));

  for (const p of realism.people) {
    const c = p.months[monthKey];
    if (!c) continue;
    // eslint-disable-next-line no-await-in-loop
    const ach = await fetchAchieved({ companyId, contributorIds: [p.id], start: monthsData[0].start, end: monthsData[0].end });
    rows.push(row({
      label: `Plan realism — ${p.name} ${label}: from a plan + unplanned = invoiced = Achieved gross`,
      value: n(c.fromPlan) + n(c.unplanned),
      expected: ach.grossTotal,
      note: `${realismSentence(c)}; from a plan ${money(c.fromPlan)}, unplanned ${money(c.unplanned)}, from this month's own plan ${money(c.ownPlan)}`,
    }));
  }

  const buyers = await computeUnplannedBuyers({ companyId, monthsData, activeIds: active, users, thisMonth: null });
  const activeUnplanned = (monthsData[0].people || [])
    .filter((p) => active.includes(p.id))
    .reduce((s, p) => s + n(p.achievedUnplanned), 0);
  rows.push(row({
    label: `Unplanned buyers ${label}: the customers' invoiced = Unplanned for the active people`,
    value: buyers.total,
    expected: activeUnplanned,
    note: `${buyers.rows.length} customer/owner pairs; ${buyers.rows.filter((r) => !r.contactId).length} have no contact on the invoice (Add to plan opens with the amount, the customer still to be picked)`,
  }));

  const slip = await computeSlippingDeals({ companyId, ownerIds: active, users });
  const { count: foCount, error: foErr } = await supabase.from('future_orders')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', companyId)
    .in('owner_id', active)
    .in('status', PUSH_STATUSES);
  rows.push(row({
    label: 'Slipping deals: pushes counted = future_orders rows (moved + pending), active owners',
    value: slip.failed || foErr ? null : slip.all.reduce((s, g) => s + g.times, 0),
    expected: slip.failed || foErr ? null : foCount,
    kind: 'count',
    note: slip.failed || foErr
      ? 'future_orders could not be read'
      : `${slip.rows.length} customers pushed 2+ times (${slip.listedPushes} pushes), worth ${money(slip.value)}`,
  }));
  return rows;
}

async function buildPlanAccuracyRows({ companyId, bundle, start, end, reference }) {
  const users = bundle.users || [];
  const active = users.filter((u) => u.is_active !== false).map((u) => u.id);
  if (!active.length) return [];

  const monthKey = String(start).slice(0, 7);
  const rows = [];

  const acc = await computePlanAccuracy({
    companyId, ownerIds: active, monthKey, users,
  });
  if (acc.failed) {
    rows.push(row({
      label: 'Plan accuracy: could not be read',
      value: 0, expected: 1,
    }));
    return rows;
  }

  const t = acc.totals;
  rows.push(row({
    label: 'Plan accuracy — company: from the plan + unplanned = Achieved (gross)',
    value: n(t.achievedFromPlan) + n(t.achievedUnplanned),
    expected: t.achievedGross,
    note: `from the plan ${Math.round(n(t.achievedFromPlan)).toLocaleString('en-US')}, unplanned ${Math.round(n(t.achievedUnplanned)).toLocaleString('en-US')} across ${t.unplannedInvoices} invoices`,
  }));
  rows.push(row({
    label: 'Plan accuracy — company: Achieved net of credit notes = the shared rule',
    value: t.achievedNet,
    expected: reference.achieved,
  }));
  rows.push(row({
    label: 'Plan accuracy — company: planned value',
    value: t.plannedValue,
    expected: null,
    note: `${t.plannedItems} items planned, ${t.convertedItems} became deals, ${t.invoicedItems} invoiced — a hit rate of ${t.hitRate == null ? 'n/a' : `${t.hitRate.toFixed(1)}%`}`,
  }));

  // THE FUNNEL ONLY NARROWS. Each stage is a subset of the one above it, so
  // its value can never exceed it. Asserted because the Won bar was drawn with
  // the invoiced value for a while and nothing noticed: every won deal in this
  // company happened to be invoiced, so the two were equal.
  rows.push(row({
    label: 'Plan accuracy — company: the funnel only narrows (won ≥ invoiced)',
    value: n(t.wonValue) >= n(t.invoicedValue) ? 1 : 0,
    expected: 1,
    kind: 'count',
    note: `won ${Math.round(n(t.wonValue)).toLocaleString('en-US')} over ${t.wonItems} items, invoiced ${Math.round(n(t.invoicedValue)).toLocaleString('en-US')} over ${t.invoicedItems}`,
  }));

  /**
   * ONE DEFINITION OF CONVERTED, asserted across two modules.
   *
   * The board counted status='converted' and Plan accuracy followed the deal
   * link, so Alseyed's October read 1,310,047 in one place and 968,400 in the
   * other — the same word, two numbers, because a deleted or merged deal sets
   * opportunities.deal_id to NULL and leaves the status behind.
   *
   * The board's Converted column must equal Plan accuracy's converted items
   * for the same scope and month, and the items whose deal has gone must be
   * accounted for separately rather than silently dropped by either.
   */
  // Only over one calendar month: the board counts by expected_month in the
  // range, Plan accuracy by expected_month in the month, and over any other
  // range the two are answering different questions and a mismatch would mean
  // nothing.
  const wholeMonth = String(start).endsWith('-01')
    && String(start).slice(0, 7) === String(end).slice(0, 7)
    && monthRange(String(start).slice(0, 7)).end === String(end);
  const boardMonthKey = `${String(start).slice(0, 7)}-01`;
  const board = wholeMonth
    ? await buildTeamPlanBoard({
      companyId,
      people: users.filter((u) => u.is_active !== false),
      start,
      end,
      monthKey: boardMonthKey,
      flagCtx: { now: bundle.now || new Date(), monthEnd: end },
    })
    : { rows: [] };
  const boardRows = board.rows || [];
  if (boardRows.length) {
    /**
     * THE BOARD'S PLAN STATUS = plan_submissions, read here directly.
     *
     * The Planning page passed plan_month '2026-10-01-01' to the board — the
     * month key with "-01" appended twice — so the query matched nothing and
     * every person read "not submitted" while four October plans were
     * approved. Nothing errored. This re-reads the table with its own query
     * and requires every person's status to match it.
     */
    // Session 43: with division plans, a person in several divisions reads
    // each division's status on one line; recounted from the rows here.
    const boardDiv = await probePlanDivisionColumn();
    const { data: subs, error: subsErr } = await supabase
      .from('plan_submissions')
      .select(boardDiv ? 'owner_id, is_submitted, approval_status, approved_by, division_id' : 'owner_id, is_submitted, approval_status, approved_by')
      .eq('company_id', companyId)
      .in('owner_id', boardRows.map((r) => r.id))
      .eq('plan_month', boardMonthKey);
    let boardPlanDivs = {};
    let boardDivNames = {};
    if (boardDiv && !subsErr) {
      boardPlanDivs = (await fetchPlanDivisions({ companyId, users: users.filter((u) => boardRows.some((r) => r.id === u.id)) })).byUser;
      boardDivNames = await fetchDivisionNames(Object.values(boardPlanDivs).flat());
    }
    if (subsErr) {
      rows.push(row({
        label: 'Team plan board: plan status = plan_submissions',
        value: null,
        expected: null,
        note: `plan_submissions could not be read: ${subsErr.message}`,
      }));
    } else {
      const rowsOf = new Map();
      (subs || []).forEach((s) => rowsOf.set(s.owner_id, [...(rowsOf.get(s.owner_id) || []), s]));
      const statusOf = (s) => {
        if (!s || !s.is_submitted) return PLAN_STATUS.none;
        if (isSelfApproved(s)) return SELF_APPROVED;
        return PLAN_STATUS[s.approval_status] || PLAN_STATUS.pending;
      };
      const wantOf = (id) => {
        const units = planUnitsFor(boardPlanDivs[id] || null, rowsOf.get(id));
        if (units.length === 1) return statusOf(units[0].row);
        return perDivisionStatusText(units.map((u) => ({ division: boardDivNames[u.divisionId] || 'division', status: statusOf(u.row) })));
      };
      const matching = boardRows.filter((r) => r.planStatus === wantOf(r.id));
      const byStatus = {};
      boardRows.forEach((r) => {
        const want = wantOf(r.id);
        (byStatus[want] = byStatus[want] || []).push(
          r.planStatus === want ? r.name : `${r.name} (board: ${r.planStatus})`,
        );
      });
      rows.push(row({
        label: 'Team plan board: plan status = plan_submissions, person by person',
        value: matching.length,
        expected: boardRows.length,
        kind: 'count',
        note: Object.entries(byStatus)
          .map(([k, names]) => `${k} ${names.length}: ${names.join(', ')}`)
          .join(' | '),
      }));
    }

    /**
     * THE SUBMISSION GATE'S PLANNED = the board's Planned + Converted.
     *
     * The gate (and total_planned) count open items plus the ones already
     * converted into a live deal; the board shows the same two figures in two
     * columns. Per person, they must add up exactly.
     */
    const gate = await Promise.all(boardRows.map((r) => fetchSubmissionPlanned({
      companyId, ownerIds: [r.id], start, end,
    })));
    const gateFailed = gate.some((g) => g.failed);
    const off = boardRows.filter((r, i) => Math.abs(
      n(gate[i].total) - (n(r.planned) + n(r.convertedValue)),
    ) > MONEY_TOLERANCE);
    const withConverted = boardRows
      .map((r, i) => ({ r, g: gate[i] }))
      .filter(({ g }) => n(g.converted) > 0)
      .map(({ r, g }) => `${r.name} ${Math.round(n(g.total)).toLocaleString('en-US')} incl. ${Math.round(n(g.converted)).toLocaleString('en-US')} converted`);
    rows.push(row({
      label: 'Submission gate: planned (open + converted) = the board\'s Planned + Converted, per person',
      value: gateFailed ? null : boardRows.length - off.length,
      expected: gateFailed ? null : boardRows.length,
      kind: 'count',
      note: gateFailed
        ? 'a submission-planned read failed — not compared'
        : `${off.length ? `OFF: ${off.map((r) => r.name).join(', ')}. ` : ''}${withConverted.join('; ') || 'nobody has converted plan items this month'}`,
    }));


    const boardConverted = boardRows.reduce((s, r) => s + n(r.convertedCount), 0);
    const boardMissing = boardRows.reduce((s, r) => s + n(r.dealMissingCount), 0);
    const accMissing = n(t.dealMissingItems);
    rows.push(row({
      label: 'Converted: the board\'s count = Plan accuracy\'s converted items',
      value: boardConverted,
      expected: t.convertedItems,
      kind: 'count',
      note: 'both count status=converted AND a deal still linked (isConvertedWithDeal)',
    }));
    rows.push(row({
      label: 'Converted: items whose deal is gone are counted, not dropped',
      value: boardMissing,
      expected: accMissing,
      kind: 'count',
      note: `${accMissing} item(s) worth ${Math.round(n(t.dealMissingValue)).toLocaleString('en-US')} marked converted with no deal — shown as DEAL MISSING on both screens`,
    }));
  }

  // Per person, which is where a mis-attribution actually shows up.
  acc.people.forEach((person) => {
    rows.push(row({
      label: `Plan accuracy — ${person.name}: from the plan + unplanned = Achieved (gross)`,
      value: n(person.achievedFromPlan) + n(person.achievedUnplanned),
      expected: person.achievedGross,
    }));
  });

  // Weekly pacing: the last week that has happened must carry the month's own
  // Achieved. Outside a month in progress every week has happened, so the last
  // bucket is the whole month.
  const wp = await computeWeeklyPacing({
    companyId, ownerIds: active, start, end, users, now: bundle.now || new Date(),
  });
  const past = (wp.totals?.series || []).filter((x) => x.inPast);
  const last = past[past.length - 1];
  if (last) {
    rows.push(row({
      label: 'Weekly pacing — company: the last elapsed week carries the month\'s Achieved (gross)',
      value: last.achieved,
      expected: t.achievedGross,
      note: `${past.length} of ${wp.weeks.length} weeks elapsed; verdict ${wp.totals.verdict || 'none (not the current month)'}`,
    }));
  }

  return rows;
}
/**
 * THE PLANNING CARDS OPEN ONTO THEIR OWN FIGURES.
 *
 * Four of the five cards can be clicked (session 13), and each opens a panel
 * whose header is supposed to be the card's own number. buildPlanningDrill
 * GROUPS the rows computePlanningPageSummary already read rather than
 * recomputing them, so the equality should hold by construction — which is
 * exactly why it is asserted. Two rows per openable card:
 *
 *   panel total = card            the header matches the tile
 *   rows add to the panel total   the breakdown matches the header
 *
 * Required plan has no rows to add up (it shows the arithmetic in words), so
 * only its header is compared.
 *
 * THE TEAM BOARD. Its totals row is the viewer's own cards, NOT a sum of the
 * per-person rows, and the difference is real: a team's Required Plan is its
 * own remaining target ÷ its own conversion, which is not the sum of its
 * members'. What DOES add up is Target, so that is asserted and Required Plan
 * is reported beside it.
 *
 * THE GAP CLOSER answers the Planned gap card, so the gap it ranks candidates
 * against must be the gap the card shows.
 */
async function buildPlanningDrillRows({ companyId, bundle, start, end }) {
  const users = bundle.users || [];
  const subjects = [
    { id: null, name: 'company', role: 'director' },
    ...users
      .filter((u) => u.is_active !== false
        && ['manager', 'supervisor', 'salesman'].includes(u.role))
      .map((u) => ({ id: u.id, name: u.full_name || u.id, role: u.role })),
  ];

  const rows = [];
  for (const subj of subjects) {
    const scope = subj.id ? scopeUserIds({ users, viewerId: subj.id, role: subj.role }) : null;
    // eslint-disable-next-line no-await-in-loop
    const sum = await computePlanningPageSummary({
      companyId, ownerIds: scope, start, end, productGroup: null,
    });
    if (!sum.drill) {
      rows.push(row({
        label: `Planning cards — ${subj.name}: the summary carries no rows`,
        value: 0, expected: 1,
        note: 'computePlanningPageSummary returned no drill payload, so the cards'
          + ' would open onto nothing',
      }));
      // eslint-disable-next-line no-continue
      continue;
    }

    const cards = buildPlanningDrill(sum, { users });
    // INFORMATIONAL BRANCHES ARE SKIPPED. The coverage card lists converted
    // plan items beside the open ones so a worked plan is visible, but they
    // are deals now and are counted in the funnel — adding them here would
    // make the panel's rows exceed its own header by the amount of work the
    // team actually did, which is the opposite of what this row checks.
    const sumRows = (node) => {
      if (node.informational) return 0;
      return node.children
        ? node.children.reduce((t, c) => t + sumRows(c), 0)
        : (node.rows || []).reduce((t, r) => t + n(r.value), 0);
    };

    const pairs = [
      ['Achieved', cards.achieved, sum.achieved, true],
      ['Planning coverage', cards.coverage, n(sum.plannedOpen) + n(sum.openFunnel), true],
      ['Required plan', cards.required, sum.requiredPlan, false],
      ['Planned gap', cards.gap, sum.plannedGap, false],
    ];
    pairs.forEach(([label, node, expected, hasRows]) => {
      rows.push(row({
        label: `Planning card — ${subj.name} — ${label}: panel total = card`,
        value: node.total,
        expected,
      }));
      if (hasRows) {
        rows.push(row({
          label: `Planning card — ${subj.name} — ${label}: rows add to the panel total`,
          value: sumRows(node),
          expected: node.total,
        }));
      }
    });

    // The gap closer ranks against the card's own gap.
    if (scope && scope.length) {
      // eslint-disable-next-line no-await-in-loop
      const gc = await computeGapCloser({
        companyId, ownerIds: scope, monthStart: start, monthEnd: end,
        gap: sum.plannedGap, users,
      });
      rows.push(row({
        label: `Gap closer — ${subj.name}: the gap it ranks against = the Planned gap card`,
        value: gc.gap,
        expected: sum.plannedGap,
        note: `${gc.rows.length} candidates; ${gc.closesAt ? `the first ${gc.closesAt} would close it` : 'none close it'}`,
      }));
    }

    // The team board, for the people who get one.
    if (subj.id && ['manager', 'supervisor'].includes(subj.role) && scope.length > 1) {
      const people = users.filter((u) => scope.includes(u.id) && u.is_active !== false);
      // eslint-disable-next-line no-await-in-loop
      const board = await buildTeamPlanBoard({
        companyId, people, start, end,
        monthKey: `${String(start).slice(0, 7)}-01`,
        flagCtx: { now: bundle.now || new Date(), monthEnd: end, viewerRole: subj.role },
      });
      const perPersonTarget = board.rows.reduce((t, r) => t + n(r.target), 0);
      rows.push(row({
        label: `Team plan board — ${subj.name}: the people\'s targets add to the totals row`,
        value: perPersonTarget,
        expected: sum.target,
        note: `${board.rows.length} people`,
      }));
      rows.push(row({
        label: `Team plan board — ${subj.name}: the people\'s required plans add to`,
        value: board.rows.reduce((t, r) => t + n(r.requiredPlan), 0),
        expected: null,
        note: `the totals row shows ${Math.round(n(sum.requiredPlan)).toLocaleString('en-US')}, which is the TEAM\'s remaining target ÷ the TEAM\'s conversion — not the sum of the members\'. Reported, not asserted.`,
      }));
    }
  }
  return rows;
}
/**
 * EVERY ROW IS ATTRIBUTED, OR ITS OWNER HAS NOWHERE TO PUT IT.
 *
 * The division figures only sum to the company while every row carries a
 * division. A row whose division_id is NULL falls back to its owner's PRIMARY
 * division on the way into Insights — so a NULL row with an owner who HAS a
 * primary is counted at company level and in no division, and the two stop
 * agreeing.
 *
 * That is not hypothetical. SAUDI CARBOTAE CO. LTD (18,315) was created with
 * its division by the BEFORE INSERT trigger at 16:08 on 2026-10-07 and edited
 * to NULL two minutes later, because DealModal sent
 * `division_id: formData.division_id || null` on the edit path. October's
 * divisions-sum row then failed by exactly 18,315 — which is how it was found.
 * The app now omits the key instead of nulling it, and
 * migrations/division_on_update.sql adds the BEFORE UPDATE guard; this group is
 * what notices if either one is ever undone.
 *
 * Rows whose owner has NO primary division (Osman, Mueataz — both departed)
 * are REPORTED, not asserted: there is nothing to attribute them to, and the
 * company-level fallback is NULL for them too, so they cost no division
 * anything. Asserting zero there would fail forever for a condition nobody
 * can fix.
 */
async function buildDivisionAttributionRows({ companyId, bundle }) {
  const users = bundle.users || [];
  const primaryOf = new Map(users.map((u) => [u.id, u.sales_division_id || null]));
  const nameOf = new Map(users.map((u) => [u.id, u.full_name || u.id]));

  const TABLES = [
    { table: 'deals', ownerKey: 'owner_id', labelKey: 'title' },
    { table: 'opportunities', ownerKey: 'owner_id', labelKey: 'customer_name' },
    { table: 'future_orders', ownerKey: 'owner_id', labelKey: 'customer_name' },
    { table: 'sales_targets', ownerKey: 'assigned_to', labelKey: 'target_type' },
  ];

  const rows = [];
  let orphans = 0;

  for (const t of TABLES) {
    // division_id arrives with migrations/division_attribution.sql. Selecting a
    // column PostgREST does not know about fails the whole request, so a
    // missing column degrades to one info row instead of taking the page down
    // (lesson from 1897c1a).
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase
      .from(t.table)
      .select(`id, ${t.ownerKey}, ${t.labelKey}`)
      .eq('company_id', companyId)
      .is('division_id', null);

    if (error) {
      rows.push(row({
        label: `${t.table} — rows with no division: not readable`,
        value: 0,
        expected: null,
        note: `${t.table}.division_id could not be read (${error.message}).`
          + ' If migrations/division_attribution.sql is not applied here, that'
          + ' is expected and this row is the degraded answer.',
      }));
      // eslint-disable-next-line no-continue
      continue;
    }

    const nulls = data || [];
    const repairable = nulls.filter((r) => primaryOf.get(r[t.ownerKey]));
    orphans += nulls.length - repairable.length;

    const who = [...new Set(repairable.map((r) => nameOf.get(r[t.ownerKey])))];
    const what = repairable.slice(0, 3).map((r) => r[t.labelKey] || r.id).join(', ');

    rows.push(row({
      label: `${t.table} — rows with no division whose owner HAS a primary`,
      value: repairable.length,
      expected: 0,
      kind: 'count',
      note: repairable.length
        ? `${what}${repairable.length > 3 ? ' …' : ''} — ${who.join(', ')}.`
          + ' Each is counted at company level and in no division.'
          + ' migrations/division_on_update.sql repairs these and stops them recurring.'
        : 'every row carries a division, or its owner has none to give it',
    }));
  }

  if (rows.length) {
    rows.push(row({
      label: 'rows left unattributed because the owner has no primary division',
      value: orphans,
      expected: null,
      kind: 'count',
      note: 'reported, not asserted: there is nothing to attribute them to, and'
        + ' the company-level fallback is NULL for these owners too, so no'
        + ' division is short because of them',
    }));
  }
  return rows;
}
/**
 * EXPORT CUSTOMERS' TARGETS ARE IN EXPORT (session 50a).
 *
 * A by-customer target whose customers are ALL export belongs to the Export
 * division, the way the customers' plan items, deals and future orders do. The
 * target forms lock it since session 50a; this lists the rows saved before
 * that, or by any path that does not go through a form — e.g. Mohamed Kamal's
 * December 2026 target for Al BADAH, saved on 3 Nov under PVC Compound.
 *
 * All periods, like the attribution rows above: a wrong row is wrong whenever
 * it was for. Targets with export AND local customers are reported, not
 * asserted — the forms refuse them now, and which division each half belongs
 * to is for a person to decide.
 */
/**
 * RECORDS FOLLOW THEIR CUSTOMER'S DIVISION (session 51a).
 *
 * A customer resolves to Export when export, else to its own division
 * (contacts.division_id, when it is this company's) — customer_division_for in
 * migrations/customer_division.sql. Its records must be there:
 *   deals          every stage, invoiced history included
 *   plan items     every status
 *   future orders  pending
 *   by-customer targets whose customers all resolve to one division
 * Each must be 0. All periods, like the attribution rows. Nothing at all until
 * customer_division_enabled() exists (one info row says so).
 */
/**
 * DUPLICATE PLAN ITEMS AND PENDING FUTURE ORDERS (session 52a).
 *
 * The rule is utils/planDuplicates.js, the same one the create paths ask
 * with and the Sales Monitor's "Duplicate plan item" exception lists:
 *   plan items     same salesman, same customer, same month, open or converted;
 *                  the check's period (expected_month in start..end)
 *   future orders  same salesman, same customer, same month, pending; every
 *                  month (pending is a status, not windowed)
 * Each must be 0. The row carries `exportRows` — every copy, one line each —
 * which the page offers as an .xlsx. Nothing is changed or deleted.
 */
async function buildDuplicateRows({ companyId, start, end, ownerIds, users }) {
  const inScope = Array.isArray(ownerIds) && ownerIds.length ? new Set(ownerIds) : null;
  const nameById = new Map((users || []).map((u) => [u.id, u.full_name || u.email || u.id]));
  const nameOf = (id) => nameById.get(id) || '?';
  const [items, orders] = await Promise.all([
    fetchAllRows(() => supabase.from('opportunities')
      .select('id, owner_id, contact_id, customer_name, planned_amount, status, expected_month, deal_id, replaces_deal_id, is_replacement, notes, created_at', { count: 'exact' })
      .eq('company_id', companyId)
      .in('status', DUP_PLANNED_STATUSES)
      .gte('expected_month', start)
      .lte('expected_month', end)),
    fetchAllRows(() => supabase.from('future_orders')
      .select('id, owner_id, contact_id, customer_name, planned_amount, status, expected_month, reason, created_at', { count: 'exact' })
      .eq('company_id', companyId)
      .eq('status', 'pending')),
  ]);
  const out = [];
  const keep = (r) => !inScope || inScope.has(r.owner_id);
  const itemRows = (items.data || []).filter(keep);
  const orderRows = (orders.data || []).filter(keep);
  const { names: contactName } = await fetchDuplicateContactNames([...itemRows, ...orderRows].map((r) => r.contact_id));

  const summarise = (groups) => {
    if (!groups.length) return null;
    const per = new Map();
    groups.forEach((g) => {
      const p = per.get(g.ownerId) || { groups: 0, copies: 0, extra: 0 };
      p.groups += 1; p.copies += g.copies; p.extra += g.extra;
      per.set(g.ownerId, p);
    });
    return [...per.entries()].sort((a, b) => b[1].extra - a[1].extra)
      .map(([id, p]) => `${nameOf(id)}: ${p.copies} extra cop${p.copies === 1 ? 'y' : 'ies'} in ${p.groups} group${p.groups === 1 ? '' : 's'}, ${Math.round(p.extra).toLocaleString('en-US')} above one copy`)
      .join('; ');
  };
  const detail = (groups) => groups.slice(0, 5)
    .map((g) => `${g.customer} ${String(g.month).slice(0, 7)} (${nameOf(g.ownerId)}) ×${g.count}: ${g.rows.map((r) => Math.round(Number(r.planned_amount) || 0).toLocaleString('en-US')).join(' + ')}`)
    .join('; ') + (groups.length > 5 ? ` … and ${groups.length - 5} more` : '');

  const specs = [
    { label: 'Duplicate plan items (same salesman, customer, month)', read: items, rows: itemRows, kind: 'plan item', empty: `${itemRows.length} open/converted plan items in ${start} .. ${end} checked` },
    { label: 'Duplicate pending future orders (same salesman, customer, month)', read: orders, rows: orderRows, kind: 'future order', empty: `${orderRows.length} pending future orders checked (every month)` },
  ];
  specs.forEach((s) => {
    if (s.read.error) {
      out.push(row({ label: `${s.label}: not readable`, value: 0, expected: null, kind: 'count', note: s.read.error.message }));
      return;
    }
    const groups = groupDuplicates(s.rows, { contactName });
    const extra = groups.reduce((t, g) => t + g.copies, 0);
    out.push({
      ...row({
        label: s.label,
        value: extra,
        expected: 0,
        kind: 'count',
        note: groups.length ? `${summarise(groups)}. ${detail(groups)}` : s.empty,
      }),
      exportRows: duplicateExportRows(groups, { nameOf, kind: s.kind }),
      exportName: s.kind === 'plan item' ? 'Duplicate plan items' : 'Duplicate future orders',
    });
  });
  return out;
}

async function buildCustomerDivisionRows({ companyId, bundle }) {
  const label = "Records not in their customer's division";
  const on = await probeCustomerDivision();
  if (!on) {
    return [row({
      label: `${label}: not on yet`, value: 0, expected: null, kind: 'count',
      note: 'customer_division_enabled() was not found; migrations/customer_division.sql is not applied here.',
    })];
  }
  const nameOf = new Map((bundle.users || []).map((u) => [u.id, u.full_name || u.email || u.id]));
  const [{ data: divs, error: divErr }, own, exp] = await Promise.all([
    supabase.from('sales_divisions').select('id, name').eq('company_id', companyId),
    fetchAllRows(() => supabase.from('contacts').select('id, division_id, company_name', { count: 'exact' }).not('division_id', 'is', null)),
    fetchAllRows(() => supabase.from('contacts').select('id, company_name', { count: 'exact' }).eq('is_export', true)),
  ]);
  const failed = divErr || own.error || exp.error;
  if (failed) {
    return [row({ label: `${label}: not readable`, value: 0, expected: null, kind: 'count', note: failed.message })];
  }
  const divName = new Map((divs || []).map((d) => [d.id, d.name]));
  const exportDiv = (divs || []).find((d) => String(d.name).trim().toLowerCase() === 'export') || null;
  const want = new Map(); // contactId -> the division its records belong in
  (own.data || []).forEach((c) => { if (divName.has(c.division_id)) want.set(c.id, c.division_id); });
  if (exportDiv) (exp.data || []).forEach((c) => { want.set(c.id, exportDiv.id); });
  const ids = [...want.keys()];

  const TABLES = [
    { what: 'deals', table: 'deals', cols: 'id, contact_id, division_id, owner_id, title, stage', text: (r) => r.title, extra: (q) => q },
    {
      what: 'plan items', table: 'opportunities', cols: 'id, contact_id, division_id, owner_id, customer_name, expected_month, status',
      text: (r) => `${r.customer_name} ${String(r.expected_month || '').slice(0, 7)}`, extra: (q) => q,
    },
    {
      what: 'future orders (pending)', table: 'future_orders', cols: 'id, contact_id, division_id, owner_id, customer_name, status',
      text: (r) => r.customer_name, extra: (q) => q.eq('status', 'pending'),
    },
  ];
  const out = [];
  for (const t of TABLES) {
    const wrong = [];
    let readError = null;
    for (let i = 0; i < ids.length && !readError; i += 200) {
      // eslint-disable-next-line no-await-in-loop
      const { data, error } = await t.extra(supabase.from(t.table).select(t.cols)
        .eq('company_id', companyId).in('contact_id', ids.slice(i, i + 200)));
      if (error) { readError = error; break; }
      (data || []).forEach((r) => { if (r.division_id !== want.get(r.contact_id)) wrong.push(r); });
    }
    if (readError) {
      out.push(row({ label: `${label} — ${t.what}: not readable`, value: 0, expected: null, kind: 'count', note: readError.message }));
      // eslint-disable-next-line no-continue
      continue;
    }
    out.push(row({
      label: `${label} — ${t.what}`,
      value: wrong.length,
      expected: 0,
      kind: 'count',
      note: wrong.length
        ? wrong.slice(0, 5).map((r) => `${t.text(r)} (${nameOf.get(r.owner_id) || '?'}): in ${divName.get(r.division_id) || 'no division'}, belongs in ${divName.get(want.get(r.contact_id))}`).join('; ')
          + (wrong.length > 5 ? ` … and ${wrong.length - 5} more` : '')
        : `${ids.length} customer${ids.length === 1 ? '' : 's'} with a division (incl. export) checked`,
    }));
  }

  // By-customer targets whose customers all resolve to ONE division.
  const { data: targets, error: tErr } = await supabase.from('sales_targets')
    .select('id, assigned_to, period_start, division_id').eq('company_id', companyId).eq('target_type', BY_CUSTOMERS);
  if (tErr) {
    out.push(row({ label: `${label} — by-customer targets: not readable`, value: 0, expected: null, kind: 'count', note: tErr.message }));
    return out;
  }
  const lines = new Map((targets || []).map((x) => [x.id, []]));
  const tids = [...lines.keys()];
  for (let i = 0; i < tids.length; i += 200) {
    // eslint-disable-next-line no-await-in-loop
    const { data } = await supabase.from('client_targets').select('sales_target_id, contact_id').in('sales_target_id', tids.slice(i, i + 200));
    (data || []).forEach((l) => lines.get(l.sales_target_id)?.push(l.contact_id));
  }
  const wrongT = [];
  (targets || []).forEach((x) => {
    const cs = lines.get(x.id) || [];
    if (!cs.length) return;
    const resolved = [...new Set(cs.map((c) => want.get(c) || null))];
    if (resolved.length === 1 && resolved[0] && x.division_id !== resolved[0]) wrongT.push({ ...x, should: resolved[0] });
  });
  out.push(row({
    label: `${label} — by-customer targets`,
    value: wrongT.length,
    expected: 0,
    kind: 'count',
    note: wrongT.length
      ? wrongT.slice(0, 5).map((x) => `${nameOf.get(x.assigned_to) || '?'} ${String(x.period_start || '').slice(0, 7)}: in ${divName.get(x.division_id) || 'no division'}, belongs in ${divName.get(x.should)}`).join('; ')
        + (wrongT.length > 5 ? ` … and ${wrongT.length - 5} more` : '')
      : 'every by-customer target whose customers share a division is in it',
  }));
  return out;
}

async function buildExportTargetRows({ companyId, bundle }) {
  const label = 'By-customer targets whose customers are all export but the target is not in Export';
  const nameOf = new Map((bundle.users || []).map((u) => [u.id, u.full_name || u.email || u.id]));

  const { data: targets, error } = await supabase
    .from('sales_targets')
    .select('id, assigned_to, period_start, target_amount, division_id, status')
    .eq('company_id', companyId)
    .eq('target_type', BY_CUSTOMERS);
  if (error) {
    return [row({ label: `${label}: not readable`, value: 0, expected: null, kind: 'count', note: error.message })];
  }
  const list = targets || [];

  const customersOf = new Map(list.map((t) => [t.id, []]));
  const ids = list.map((t) => t.id);
  for (let i = 0; i < ids.length; i += 200) {
    // eslint-disable-next-line no-await-in-loop
    const { data: lines, error: lineError } = await supabase
      .from('client_targets')
      .select('sales_target_id, contact_id')
      .in('sales_target_id', ids.slice(i, i + 200));
    if (lineError) {
      return [row({ label: `${label}: not readable`, value: 0, expected: null, kind: 'count', note: `client_targets: ${lineError.message}` })];
    }
    (lines || []).forEach((l) => customersOf.get(l.sales_target_id)?.push(l.contact_id));
  }

  const allContacts = [...new Set([...customersOf.values()].flat().filter(Boolean))];
  const [{ ids: exportIds, available }, exportDivision] = await Promise.all([
    fetchExportFlags(allContacts),
    fetchExportDivision(companyId),
  ]);
  if (!available) {
    return [row({
      label: `${label}: not readable`, value: 0, expected: null, kind: 'count',
      note: 'contacts.is_export could not be read; if migrations/export_customers.sql is not applied here, that is expected.',
    })];
  }
  if (!exportDivision) {
    return [row({
      label, value: 0, expected: null, kind: 'count',
      note: 'this company has no division named Export, so no customer is treated as export',
    })];
  }

  const wrong = [];
  let mixed = 0;
  list.forEach((t) => {
    const { kind } = classifyTargetCustomers(customersOf.get(t.id), exportIds);
    if (kind === 'export' && t.division_id !== exportDivision.id) wrong.push(t);
    if (kind === 'mixed') mixed += 1;
  });

  const divisionName = new Map();
  const customerName = new Map();
  if (wrong.length) {
    const wantContacts = [...new Set(wrong.flatMap((t) => customersOf.get(t.id)))];
    const [{ data: divs }, { data: contacts }] = await Promise.all([
      supabase.from('sales_divisions').select('id, name').eq('company_id', companyId),
      supabase.from('contacts').select('id, company_name, first_name, last_name').in('id', wantContacts.slice(0, 200)),
    ]);
    (divs || []).forEach((d) => divisionName.set(d.id, d.name));
    (contacts || []).forEach((c) => customerName.set(
      c.id, c.company_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.id,
    ));
  }
  wrong.sort((a, b) => String(a.period_start).localeCompare(String(b.period_start))
    || String(nameOf.get(a.assigned_to)).localeCompare(String(nameOf.get(b.assigned_to))));

  const out = [row({
    label,
    value: wrong.length,
    expected: 0,
    kind: 'count',
    note: wrong.length
      ? 'listed below; each counts in the wrong division. Re-file them under Export (or ask for a repair script).'
      : `${list.length} by-customer target${list.length === 1 ? '' : 's'} checked`,
  })];
  wrong.forEach((t) => {
    const who = nameOf.get(t.assigned_to) || t.assigned_to;
    const month = String(t.period_start || '').slice(0, 7);
    const filed = t.division_id ? (divisionName.get(t.division_id) || t.division_id) : 'no division';
    const customers = (customersOf.get(t.id) || []).map((id) => customerName.get(id) || id).join(', ');
    out.push(row({
      label: `  ${who}, ${month}, in ${filed}`,
      value: t.target_amount,
      expected: null,
      kind: 'money',
      note: `target ${t.id}${t.status && t.status !== 'active' ? ` (${t.status})` : ''}: ${customers}`,
    }));
  });
  out.push(row({
    label: 'By-customer targets mixing export and local customers',
    value: mixed,
    expected: null,
    kind: 'count',
    note: 'reported, not asserted: the forms refuse these now; which division each half belongs to is for a person to decide',
  }));
  return out;
}

/**
 * THE COVERAGE RAIL'S DRILL-DOWN ADDS UP.
 *
 * The rail says "funnel 1.4M" and the panel that opens behind it has to say
 * the same 1.4M, then break it into people who also add to 1.4M. Two
 * assertions per segment, per scope:
 *
 *   panel L1 total = rail value       the header matches the bar
 *   sum of person totals = L1 total   the breakdown matches the header
 *
 * buildCoverageDrill GROUPS the row sets the metrics carry rather than
 * recomputing them, so both should hold by construction. That is exactly why
 * they are asserted: "by construction" is a claim, and the construction is
 * two files apart from the figures it claims to preserve.
 *
 * SHORTFALL IS DIFFERENT, and the second assertion is deliberately not made
 * for it. A scope's gap is its own target less its own coverage; the sum of
 * personal gaps is a different quantity, because one person's overshoot does
 * not fill another's hole. Where they differ the row REPORTS both instead of
 * failing, and the panel tells the reader the same thing.
 */
/**
 * VISITS, AND THE PACING RAIL'S DRILL (session 17).
 *
 * Visits per person for the month = contact_reports visits + activities
 * visits, counted here WITHOUT utils/visits.js: contact reports by a head
 * count, activities dated by their own rule (completed, else due, else
 * created) shifted to Riyadh by a fixed +3h rather than Intl. All-time, the
 * helper's rows = the two tables' visit counts.
 *
 * The pacing drill, for the company and every active lead and salesman: its
 * rows' Target and Achieved add up to the rail's own figures.
 *
 * Departed people are one unnamed row.
 */
async function buildPacingVisitsRows({ companyId, bundle, consoleData, start, end }) {
  const users = bundle.users || [];
  const everyone = users.map((u) => u.id);
  const monthKey = String(start).slice(0, 7);
  const rows = [];

  const all = await fetchVisits({ companyId, ownerIds: everyone });
  if (all.failed) {
    rows.push(row({ label: 'Visits: could not be read', value: 0, expected: 1 }));
    return rows;
  }

  const [crAll, acAll] = await Promise.all([
    supabase.from('contact_reports').select('id, owner_id, contact_date')
      .eq('company_id', companyId).eq('contact_type', 'visit'),
    supabase.from('activities').select('id, owner_id, user_id, completed_at, due_date, created_at')
      .eq('company_id', companyId).eq('type', 'visit'),
  ]);
  const plus3 = (v) => {
    if (!v) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return String(v);
    return new Date(new Date(v).getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
  };
  const indep = new Map();
  (crAll.data || []).forEach((r) => {
    if (String(r.contact_date).slice(0, 7) !== monthKey) return;
    indep.set(r.owner_id, (indep.get(r.owner_id) || 0) + 1);
  });
  (acAll.data || []).forEach((a) => {
    const d = plus3(a.completed_at || a.due_date || a.created_at);
    if (String(d).slice(0, 7) !== monthKey) return;
    const who = everyone.includes(a.owner_id) ? a.owner_id : a.user_id;
    indep.set(who, (indep.get(who) || 0) + 1);
  });
  rows.push(row({
    label: 'Visits — all time: helper rows = contact_reports visits + activities visits',
    value: all.rows.length,
    expected: (crAll.data || []).length + (acAll.data || []).length,
    kind: 'count',
    note: `${(crAll.data || []).length} contact reports, ${(acAll.data || []).length} activities`,
  }));

  const summary = summariseVisits(all.rows, everyone, monthKey);
  const isActive = (id) => users.find((u) => u.id === id)?.is_active !== false;
  let departedHelper = 0;
  let departedIndep = 0;
  users.forEach((u) => {
    const h = summary.get(u.id)?.thisMonth || 0;
    const x = indep.get(u.id) || 0;
    if (!isActive(u.id)) { departedHelper += h; departedIndep += x; return; }
    if (!['manager', 'supervisor', 'salesman'].includes(u.role) && h === 0 && x === 0) return;
    rows.push(row({
      label: `Visits — ${u.full_name} ${monthKey}: helper = contact_reports + activities`,
      value: h,
      expected: x,
      kind: 'count',
    }));
  });
  rows.push(row({
    label: `Visits — people no longer active ${monthKey}: helper = contact_reports + activities`,
    value: departedHelper,
    expected: departedIndep,
    kind: 'count',
    note: 'one unnamed row, as the drill shows them',
  }));
  const monthTotal = [...summary.values()].reduce((s, v) => s + v.thisMonth, 0);
  rows.push(row({
    label: `Visits — company ${monthKey}: total`,
    value: monthTotal,
    expected: [...indep.values()].reduce((s, v) => s + v, 0),
    kind: 'count',
    note: monthTotal === 0 ? '0 visits logged this month — shown as such, not as an error' : null,
  }));

  const subjects = [
    { id: null, name: 'company', role: 'director' },
    ...users.filter((u) => u.is_active !== false && ['manager', 'supervisor', 'salesman'].includes(u.role))
      .map((u) => ({ id: u.id, name: u.full_name || u.id, role: u.role })),
  ];
  for (const subj of subjects) {
    const scope = scopeUserIds({ users, viewerId: subj.id, role: subj.role });
    if (!scope.length) continue;
    const metrics = calcDivisionMetrics(scope, { ...consoleData, divisionId: null }) || {};
    const built = buildPacingDrill({
      metrics, scopeIds: scope, users, visitSummary: summariseVisits(all.rows, scope, monthKey),
    });
    rows.push(row({
      label: `Pacing drill — ${subj.name}: people's targets add to the rail's Target`,
      value: built.sumTarget,
      expected: metrics.target,
      note: `${built.rows.length} rows${built.rows.some((r) => r.id === DEPARTED_ROW_ID) ? ', one of them people no longer active (unnamed)' : ''}`,
    }));
    rows.push(row({
      label: `Pacing drill — ${subj.name}: people's achieved adds to the rail's Achieved`,
      value: built.sumAchieved,
      expected: metrics.achieved,
    }));
  }
  return rows;
}

/**
 * PLAN CUSTOMERS: CONTACTED / PENDING (session 20).
 *
 * Per person, the helper's plan customers = the distinct customers (owner +
 * customerKey) in a SEPARATE read of the month's open and converted plan
 * items, and contacted + pending = plan customers.
 *
 * ACTIVE OWNERS ONLY (CEO, 2026-10-11): forward-looking work, so a departed
 * person's items are not counted. What was left out is stated in one
 * information row, unnamed, so the exclusion is visible rather than silent.
 */
async function buildPlanContactRows({ companyId, bundle, start, end }) {
  const users = bundle.users || [];
  const active = new Set(users.filter((u) => u.is_active !== false).map((u) => u.id));
  const ids = [...active];
  const rows = [];
  const res = await fetchPlanContacts({ companyId, ownerIds: ids, start, end });
  if (res.failed) {
    rows.push(row({ label: 'Plan customers: could not be read', value: 0, expected: 1 }));
    return rows;
  }
  const { data: allItems } = await supabase.from('opportunities')
    .select('owner_id, contact_id, customer_name, planned_amount')
    .eq('company_id', companyId)
    .in('status', ['open', 'converted'])
    .gte('expected_month', start)
    .lte('expected_month', end);
  const items = (allItems || []).filter((o) => active.has(o.owner_id));
  const leftOut = (allItems || []).filter((o) => !active.has(o.owner_id));
  const cids = [...new Set(items.map((o) => o.contact_id).filter(Boolean))];
  const names = new Map();
  for (let i = 0; i < cids.length; i += 200) {
    // eslint-disable-next-line no-await-in-loop
    const { data } = await supabase.from('contacts').select('id, company_name, first_name, last_name').in('id', cids.slice(i, i + 200));
    (data || []).forEach((c) => {
      const nm = c.company_name || [c.first_name, c.last_name].filter(Boolean).join(' ');
      if (nm) names.set(c.id, nm);
    });
  }
  const distinct = new Map();
  items.forEach((o) => {
    if (!distinct.has(o.owner_id)) distinct.set(o.owner_id, new Set());
    distinct.get(o.owner_id).add(customerKey(o, names));
  });
  const per = summarisePlanContacts(res.rows);
  const owners = [...new Set([...per.keys(), ...distinct.keys()])];
  const sums = { helper: 0, contacted: 0, pending: 0 };
  owners.forEach((id) => {
    const p = per.get(id) || { customers: 0, contacted: 0, pending: 0 };
    const x = distinct.get(id)?.size || 0;
    sums.helper += p.customers; sums.contacted += p.contacted; sums.pending += p.pending;
    const nm = users.find((u) => u.id === id)?.full_name || id;
    rows.push(row({
      label: `Plan customers — ${nm}: helper = distinct customers in open + converted plan items`,
      value: p.customers, expected: x, kind: 'count',
      note: `contacted ${p.contacted}, pending ${p.pending}`,
    }));
    rows.push(row({
      label: `Plan customers — ${nm}: contacted + pending = plan customers`,
      value: p.contacted + p.pending, expected: p.customers, kind: 'count',
    }));
  });
  rows.push(row({
    label: 'Plan customers — company: contacted + pending = plan customers (active owners)',
    value: sums.contacted + sums.pending, expected: sums.helper, kind: 'count',
    note: `Contacted ${sums.contacted} of ${sums.helper} planned customers`,
  }));
  rows.push(row({
    label: 'Plan customers — items of people no longer active, left out until reassigned (info only)',
    value: leftOut.length,
    expected: null,
    kind: 'count',
    note: leftOut.length
      ? `${leftOut.length} item(s) worth ${Math.round(leftOut.reduce((s, o) => s + (Number(o.planned_amount) || 0), 0)).toLocaleString('en-US')} — not named`
      : 'none',
  }));
  return rows;
}

async function buildRailDrillRows({ companyId, bundle, consoleData, start, end }) {
  const users = bundle.users || [];
  const subjects = [
    { id: null, name: 'company', role: 'director' },
    ...users
      .filter((u) => u.is_active !== false
        && ['manager', 'supervisor', 'salesman'].includes(u.role))
      .map((u) => ({ id: u.id, name: u.full_name || u.id, role: u.role })),
  ];

  const rows = [];
  for (const subj of subjects) {
    const scope = scopeUserIds({ users, viewerId: subj.id, role: subj.role });
    if (!scope.length) continue;

    const metrics = calcDivisionMetrics(scope, { ...consoleData, divisionId: null }) || {};
    if (!metrics.drill) {
      rows.push(row({
        label: `Coverage rail drill-down — ${subj.name}: metrics carry no rows`,
        value: 0,
        expected: 1,
        note: 'calcDivisionMetrics returned no drill payload, so the panel would'
          + ' have nothing to show behind the rail',
      }));
      continue;
    }

    const built = buildCoverageDrill({ metrics, users, monthEnd: end });

    // The rail's own figures, read off the metrics the rail is given.
    const coverage = n(metrics.coverage);
    const railValue = {
      invoiced: n(metrics.achieved),
      funnel: n(metrics.weightedFunnel),
      planning: n(metrics.weightedPlanning),
      shortfall: Math.max(0, n(metrics.target) - coverage),
      // Independently: the shared rule over the same scope, so this one is a
      // real second opinion rather than the same number twice.
      wonNotInvoiced: summarizeWonNotInvoiced(wonNotInvoicedList({
        deals: consoleData.deals || [],
        ownerIds: metrics.drill.forwardIds || [],
        now: consoleData.now,
      })).total,
    };

    RAIL_SEGMENTS.forEach((seg) => {
      const got = built.segments[seg.key] || { total: 0, peopleTotal: 0, people: [] };
      rows.push(row({
        label: `Coverage rail — ${subj.name} — ${seg.label}: panel L1 total = rail value`,
        value: got.total,
        expected: railValue[seg.key],
        note: seg.inCoverage ? null : 'drawn on the rail but NOT counted in coverage'
          + ' or Expected % of target (decision 2026-10-07)',
      }));

      if (seg.key === 'shortfall') {
        const same = Math.abs(got.peopleTotal - got.total) <= 1;
        rows.push(row({
          label: `Coverage rail — ${subj.name} — Shortfall: personal gaps add to`,
          value: got.peopleTotal,
          expected: same ? got.total : null,
          note: same
            ? 'equal here: nobody in this scope is over their target'
            : `the scope is short ${Math.round(got.total).toLocaleString('en-US')} while personal gaps add to ${Math.round(got.peopleTotal).toLocaleString('en-US')} — someone is over, and an overshoot does not fill another person\'s gap. Reported, not asserted.`,
        }));
        return;
      }

      rows.push(row({
        label: `Coverage rail — ${subj.name} — ${seg.label}: sum of person totals = L1 total`,
        value: got.peopleTotal,
        expected: got.total,
        note: `${got.people.length} ${got.people.length === 1 ? 'person' : 'people'}`,
      }));
    });
  }
  return rows;
}
/**
 * FORWARD-LOOKING FIGURES EXCLUDE INACTIVE OWNERS — at every scope.
 *
 * CEO decision 2026-10-07. Planned, the open funnel and carry-in count active
 * owners only: a departed person's open plan will not convert, and counting it
 * overstates coverage and understates the pipeline still needed. Target and
 * Achieved go the OTHER way at company scope — they are history and include
 * whoever was there.
 *
 * Two halves of one decision pulling opposite ways through the same bundle is
 * exactly what gets half-applied, and it was: this group is what caught the
 * Coverage Console and the Current Sales Plan tab still counting 19,500 of a
 * departed salesman's plan after Planning had stopped.
 */
function buildForwardScopeRows({ bundle, planning, reference }) {
  const users = bundle.users || [];
  const active = users.filter((u) => u.is_active !== false);
  const inactive = users.filter((u) => u.is_active === false);

  // Who may carry a plan: contributor roles plus a flagged manager. Written
  // out here rather than taken from resolveScope, which is under test.
  const canPlan = (u) => ['salesman', 'supervisor'].includes(u.role) || u.is_contributor === true;
  const activePlanners = new Set(active.filter(canPlan).map((u) => u.id));
  const departedPlanners = inactive.filter(canPlan);
  const departedIds = new Set(departedPlanners.map((u) => u.id));

  const open = bundle.opps || [];
  const sumFor = (ids) => open
    .filter((o) => ids.has(o.owner_id))
    .reduce((t, o) => t + (parseFloat(o.planned_amount) || 0), 0);

  const expectedPlanned = sumFor(activePlanners);
  const excluded = sumFor(departedIds);
  const names = departedPlanners
    .filter((u) => open.some((o) => o.owner_id === u.id))
    .map((u) => u.full_name || u.id);
  const strayFunnel = (reference.funnelWindowRows || [])
    .filter((d) => !activePlanners.has(d.owner_id)
      && !active.some((u) => u.id === d.owner_id));

  return [
    row({
      label: 'Planned / Funnel exclude inactive owners — Planned',
      value: planning.plannedOpen,
      expected: expectedPlanned,
      note: excluded > 0
        ? `${Math.round(excluded).toLocaleString('en-US')} of open plan belongs to ${names.join(', ') || 'departed owners'} and is deliberately NOT counted.`
          + ' Target and Achieved still include them: history, not forecast.'
        : 'no departed owner holds an open plan item in this window, so the'
          + ' rule changes nothing today; the row still guards it',
    }),
    row({
      label: 'Planned / Funnel exclude inactive owners — open plan left out',
      value: excluded,
      note: names.length ? `held by ${names.join(', ')}` : 'nothing to leave out in this window',
    }),
    row({
      label: 'Planned / Funnel exclude inactive owners — funnel owners all active',
      value: strayFunnel.length,
      expected: 0,
      note: 'a count of open deals in the reference funnel whose owner is not'
        + ' an active user. Non-zero means a departed owner\'s funnel is'
        + ' still being counted toward coverage.',
    }),
  ];
}
/**
 * ANNUAL ALLOCATION — the helper against a recomputation that shares no code
 * with it.
 *
 * CEO decision 2026-10-07: a manager's monthly rows, his team's and his own,
 * must add up to the yearly target the director gave him. computeAnnualAllocation
 * reports how far through that he is, and the target-assignment banner reads it,
 * so a wrong figure here tells a manager the wrong amount to hand out.
 *
 * NOTE these rows measure the EVERYONE scope (departed people's rows included,
 * decision 2026-10-07). The "Annual view — Not yet assigned" row in the
 * Planning group above measures the same subtraction over the viewer's ACTIVE
 * achievers and reads 12,559,543 higher for 2026. Both are correct against
 * their own scope and both pass; the divergence is recorded in
 * planningPageSummary.js and awaits a separate decision.
 *
 * THE INDEPENDENT SIDE walks the hierarchy from its own user read, sums the
 * bundle's own monthly rows, and takes the max of the yearly rows itself. It
 * reads users SEPARATELY from the bundle because the bundle's user rows are the
 * ACTIVE ones and this figure includes everyone (CEO decision 2026-10-07) —
 * reusing them would have quietly checked the active-only sum and passed. It shares targetPerPerson with the helper deliberately — that IS the
 * rule under test everywhere else in this file, and re-implementing a row's
 * value here would check this page against itself rather than the app. What it
 * does not share is the SCOPE resolution and the subtraction, which is what
 * this helper newly added.
 *
 * One row per person holding a yearly row: self-configuring, so it covers
 * Mohamed Kamal today and whoever else is given one later without an edit here.
 */
async function buildAnnualAllocationRows({ companyId, bundle, year, planning = null }) {
  const { data: yearly, error } = await supabase
    .from('sales_targets')
    .select('assigned_to, target_amount, target_type, period_start, period_end')
    .eq('company_id', companyId)
    .eq('period_type', 'yearly')
    .eq('status', 'active')
    .eq('target_type', 'total_value')
    .gte('period_start', `${year}-01-01`)
    .lte('period_end', `${year}-12-31`);
  if (error) {
    return [row({
      label: 'Annual allocation remaining — could not read the yearly rows',
      value: 0,
      note: error.message,
    })];
  }

  // The bundle's users are the ACTIVE ones; the scope walk needs all of them.
  const { data: everyone, error: everyoneErr } = await supabase
    .from('users')
    .select('id, full_name, supervisor_id, is_active')
    .eq('company_id', companyId);
  if (everyoneErr) {
    return [row({
      label: 'Annual allocation remaining — could not read the users',
      value: 0,
      note: everyoneErr.message,
    })];
  }
  const allUsers = everyone || [];
  const users = bundle.users || [];
  // A yearly row held by someone inactive is skipped: an allocation nobody is
  // carrying has no manager to report it to. (The ROWS of departed people are
  // counted; a departed person's own yearly allocation is not reported as his.)
  const holders = [...new Set((yearly || []).map((t) => t.assigned_to))]
    .filter((id) => users.some((u) => u.id === id));
  if (!holders.length) {
    return [row({
      label: `Annual allocation remaining — nobody holds a ${year} yearly row`,
      value: 0,
      note: 'nothing to check: the rule applies to a manager who has been given'
        + ' a yearly target, and no active user has one for this year',
    })];
  }

  const out = [];
  for (const id of holders) {
    const person = users.find((u) => u.id === id);
    const name = person?.full_name || id;

    // eslint-disable-next-line no-await-in-loop
    const alloc = await computeAnnualAllocation({ companyId, managerId: id, year });

    // ── independent ────────────────────────────────────────────────────────
    // includeInactive, and over allUsers rather than the bundle's active-only
    // rows: an allocation given to someone who has left was still given, and
    // the month it sat in cannot be assigned again. Mueataz Mohammed Ahmed's
    // 510,000 hangs off Shaikh Osman Shoukat, himself inactive, so the walk has
    // to pass THROUGH the departed as well as include them.
    const scope = [id, ...subtreeIdsOf({ users: allUsers, rootId: id, includeInactive: true })];
    const mine = (bundle.yearTargets || []).filter((t) => scope.includes(t.assigned_to));
    const expAssigned = Object.values(targetPerPerson(mine)).reduce((s, v) => s + v, 0);
    // Max per person, not sum: a revised annual target replaces the old one.
    const expAnnual = (yearly || [])
      .filter((t) => t.assigned_to === id)
      .reduce((mx, t) => Math.max(mx, parseFloat(t.target_amount) || 0), 0);
    const expRemaining = expAnnual - expAssigned;

    out.push(row({
      label: `Annual allocation remaining — ${name} ${year}`,
      value: alloc.remaining,
      expected: expRemaining,
      note: `allocation ${Math.round(expAnnual).toLocaleString('en-US')}`
        + ` less ${Math.round(expAssigned).toLocaleString('en-US')} of monthly rows`
        + ` across ${scope.length} people, active or not (him and everyone who`
        + ' has reported under him) — CEO decision 2026-10-07',
    }));
    out.push(row({
      label: `Annual allocation assigned — ${name} ${year}`,
      value: alloc.assigned,
      expected: expAssigned,
    }));
    out.push(row({
      label: `Annual allocation — ${name} ${year}: byMonth sums to assigned`,
      value: (alloc.byMonth || []).reduce((s, v) => s + v, 0),
      expected: alloc.assigned,
      note: 'the 12-month strip on the target-assignment banner is the same'
        + ' figure broken up, so it has to add back to it',
    }));
    // ── THE CROSS-SCREEN ROW ───────────────────────────────────────────────
    // Planning's "Not yet assigned" against the BANNER's "remaining", compared
    // to EACH OTHER rather than each to its own reference.
    //
    // WHY THIS ROW EXISTS. For a few hours on 2026-10-07 those two figures read
    // 27,852,189 and 15,292,646 — the same subtraction over two different
    // populations — and every row on this page passed, because each was checked
    // against a reference built on its own scope. A per-screen reference cannot
    // catch two screens disagreeing with each other; only a row that puts them
    // side by side can. Same shape as the division sum that stayed correct
    // while the split was wrong.
    //
    // Only on an ANNUAL range, where Planning computes the figure at all, and
    // only for the holder whose scope Planning's covers — at company scope that
    // is whoever holds the yearly row.
    if (planning && planning.annualTarget !== null && planning.annualTarget !== undefined) {
      out.push(row({
        label: `Annual allocation — ${name} ${year}: Planning "Not yet assigned" = the banner's "remaining"`,
        value: n(planning.unassignedAnnual),
        expected: Math.max(0, alloc.remaining),
        note: 'the two screens compared to EACH OTHER, not to a reference each.'
          + ' Planning scopes by viewer and the banner by the yearly-row holder,'
          + ' so they agree only while both obey the company rule (everyone,'
          + ' active or not). Clamped at zero on both sides, which is how'
          + ' Planning has always shown it.',
      }));
      out.push(row({
        label: `Annual allocation — ${name} ${year}: Planning "assigned" = the banner's`,
        value: n(planning.annualAssigned),
        expected: alloc.assigned,
      }));
    }

    out.push(row({
      label: `Annual allocation — ${name} ${year}: months left to assign`,
      value: alloc.monthsLeft,
      note: alloc.monthsLeft > 0
        ? `months with no rows yet, from this month on`
          + ` → ${Math.round(alloc.perMonthNeeded || 0).toLocaleString('en-US')} per month`
        : 'every remaining month of the year already carries rows',
    }));
  }
  return out;
}

/**
 * INSIGHTS AS A PERSON = PLANNING AS THE SAME PERSON.
 *
 * Insights opened to supervisors and salesmen on 2026-10-07. A supervisor now
 * has two screens showing him the same five figures over the same people, and
 * a salesman has two showing him his own — so the only question that matters
 * is whether they agree. These rows ask it directly, screen against screen,
 * rather than each against a reference of its own (the lesson of the annual
 * allocation, where both sides passed while disagreeing by 12.5M).
 *
 * The Insights side runs the REAL calcDivisionMetrics over the REAL scope that
 * scopeUserIds hands the page for that person's role. The Planning side runs
 * the real computePlanningPageSummary over the same ids. If the page's scope
 * rule and Planning's disagree for a role, these rows say so.
 *
 * Everyone with a contributor role is covered, so a new supervisor or salesman
 * is checked the day they are created without editing this file.
 */
async function buildInsightsVsPlanningRows({
  companyId, bundle, consoleData, start, end,
}) {
  const users = bundle.users || [];
  const subjects = users.filter(
    (u) => u.is_active !== false && ['supervisor', 'salesman'].includes(u.role),
  );
  if (!subjects.length) return [];

  const rows = [];
  for (const person of subjects) {
    const name = person.full_name || person.id;
    // The page's own scope for this person, from the one shared rule.
    const scope = scopeUserIds({ users, viewerId: person.id, role: person.role });
    if (!scope.length) continue;

    // INSIGHTS: the figures the page computes for its whole scope, which is
    // what its totals row shows. divisionId is null — the person's page is
    // scoped by WHO, not by division, and the division breakdown underneath
    // sums to this.
    const ins = calcDivisionMetrics(scope, { ...consoleData, divisionId: null }) || {};

    // PLANNING: the same people, the same period, the other screen.
    // eslint-disable-next-line no-await-in-loop
    const plan = await computePlanningPageSummary({
      companyId, ownerIds: scope, start, end,
    });

    const label = (what) => `Insights as ${name} = Planning as ${name} — ${what}`;
    rows.push(row({ label: label('target'), value: ins.target, expected: plan.target }));
    rows.push(row({ label: label('achieved'), value: ins.achieved, expected: plan.achieved }));
    rows.push(row({
      label: label('planned'), value: ins.planned, expected: plan.plannedOpen,
    }));
    rows.push(row({
      label: label('funnel'), value: ins.monthFunnel, expected: plan.openFunnel,
      note: 'Planning windows the funnel to the selected period on its "In Funnel"'
        + ' line, which is the same partition Insights shows',
    }));
    rows.push(row({
      label: label('planned gap'), value: ins.plannedGap, expected: plan.plannedGap,
      note: `over ${scope.length} ${person.role === 'salesman' ? 'person (himself)' : 'people (him and his team)'}`,
    }));
  }
  return rows;
}

/**
 * Run the check.
 *
 * @param {object} p
 * @param {string} p.companyId
 * @param {string} p.start  yyyy-MM-dd
 * @param {string} p.end    yyyy-MM-dd
 * @param {object} p.scope  { kind: 'company'|'team'|'person', userId? }
 * @param {object} p.viewer { id, role } — the signed-in admin/director, for the
 *                          two screens that scope themselves from the VIEWER
 *                          rather than from an id they are passed (Reports and
 *                          Forecast both do)
 * @returns {{ reference, groups, meta }}
 */
/**
 * SALES MONITOR (session 34) — cards 1–6, per salesman and for the company.
 *
 * The figures are the SCREEN's: loadSalesMonitor + computeSalesMonitor, the two
 * functions /sales-monitor calls, at company scope. Each is held against a
 * figure rebuilt here from rows read separately — targets, deals and returns
 * from the bundle, plan items and plan submissions in their own reads —
 * through the shared rules (targetPerPerson, computeAchieved, isAchievedDeal,
 * isConvertedWithDeal), never through the Monitor's own code.
 *
 * Whole months only: the page is a monthly page.
 */
/**
 * SALES MONITOR — ④ VISITS BY PURPOSE (session 40). The split adds up to the
 * month's contacts, and the Collection count equals a recount from the
 * database's own rows (no amount since session 40a) (contact reports by contact_date; activities by
 * completed_at, else due_date, else created_at — the Monitor's date rule).
 */
async function buildVisitPurposeRows({ companyId, model }) {
  const v = model.cards.visits.mtd;
  const kinds = ['visit', 'call', 'whatsapp'];
  const owners = new Set(model.mtdContacts.map((c) => c.ownerId));
  const inWindow = (d) => d && d >= model.monthStart && d <= model.cutoff;
  const [reps, acts] = await Promise.all([
    supabase.from('contact_reports').select('owner_id, contact_type, contact_date, visit_purpose')
      .eq('company_id', companyId).in('contact_type', kinds).gte('contact_date', model.monthStart).lte('contact_date', model.cutoff),
    supabase.from('activities').select('owner_id, user_id, type, completed_at, due_date, created_at, visit_purpose')
      .eq('company_id', companyId).in('type', kinds),
  ]);
  const rows = [];
  const total = PURPOSES_S40.reduce((x, p) => x + (v.byPurpose[p.id] || 0), 0);
  rows.push(row({ label: 'Sales Monitor — 4 Visits: contacts by purpose add up to the month\'s contacts', value: total, expected: v.count, kind: 'count' }));
  PURPOSES_S40.forEach((p) => rows.push(row({ label: `Sales Monitor — 4 Visits: ${p.label}`, value: v.byPurpose[p.id] || 0, kind: 'count' })));
  if (reps.error || acts.error) {
    rows.push(row({ label: 'Sales Monitor — 4 Visits: collection contacts (could not recount)', value: v.byPurpose.collection || 0, kind: 'count', note: (reps.error || acts.error).message }));
    return rows;
  }
  const isCollection = (r) => r.visit_purpose === 'collection';
  const fromReports = (reps.data || []).filter((r) => isCollection(r) && owners.has(r.owner_id) && inWindow(riyadhDateS41(r.contact_date))).length;
  const fromActs = (acts.data || []).filter((a) => isCollection(a) && (owners.has(a.owner_id) || owners.has(a.user_id))
    && inWindow(riyadhDateS41(a.completed_at || a.due_date || a.created_at))).length;
  rows.push(row({
    label: 'Sales Monitor — 4 Visits: Collection tab = collection contacts recounted', value: v.byPurpose.collection || 0, expected: fromReports + fromActs, kind: 'count',
    note: 'contacts of people with a contact in the month',
  }));
  return rows;
}

/**
 * SALES MONITOR — ③ FUNNEL (session 41). The page's Funnel figures against an
 * independent recomputation from the bundle's own deal read: the open funnel
 * through partitionOpenFunnel over active achievers' open deals, the stuck and
 * overdue counts from the deals' own dates, and every list adding up to its
 * card.
 */
function buildSalesMonitorFunnelRows({ bundle, model, start, end }) {
  const F = model.funnel;
  const users = bundle.users || [];
  const forward = new Set(activeIdsFrom(achieverIdsFrom(users, { includeInactive: true }), users));
  const open = (bundle.deals || []).filter((d) => forward.has(d.owner_id) && !['won', 'lost'].includes(d.stage));
  const split = partitionOpenFunnelS41({ rows: open, start, end });
  const today = model.today;
  const days = (d) => {
    const a = riyadhDateS41(d.stage_changed_at || d.created_at);
    if (!a) return null;
    return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
  };
  const stuck = open.filter((d) => days(d) !== null && days(d) >= MONITOR_THRESHOLDS.stuckDays);
  const overdue = open.filter((d) => d.expected_close_date && String(d.expected_close_date).slice(0, 10) < today);
  const c = F.cards;
  const partKeys = ['open', 'won', 'lost', 'gone', 'notStarted', 'moved', 'other'];
  const moveKinds = ['forward', 'back', 'won', 'lost', 'new', 'unrecorded', 'same'];
  return [
    row({ label: 'Sales Monitor — 3 Funnel: deals by stage = open funnel (active achievers, due in the month or undated, raw amount)', value: c.stages.total, expected: split.total }),
    row({ label: 'Sales Monitor — 3 Funnel: deals by stage, count', value: c.stages.count, expected: split.dealCount, kind: 'count' }),
    row({ label: 'Sales Monitor — 3 Funnel: deals by stage = Insights Open funnel (calcDivisionMetrics.monthFunnel)', value: c.stages.total, expected: model.metrics.monthFunnel }),
    row({ label: 'Sales Monitor — 3 Funnel: the stages add up to the total', value: c.stages.byStage.reduce((x, y) => x + y.value, 0), expected: c.stages.total }),
    row({ label: 'Sales Monitor — 3 Funnel: stage counts add up', value: c.stages.byStage.reduce((x, y) => x + y.count, 0), expected: c.stages.count, kind: 'count' }),
    row({ label: 'Sales Monitor — 3 Funnel: all dates = every open deal of active achievers', value: c.stages.allDates.total, expected: open.reduce((x, d) => x + n(d.amount), 0) }),
    row({ label: 'Sales Monitor — 3 Funnel: Plan → deal parts add up to the plan items', value: partKeys.reduce((x, k) => x + c.plan[k].count, 0), expected: c.plan.total.count, kind: 'count' }),
    row({ label: 'Sales Monitor — 3 Funnel: Plan → deal parts add up in value', value: partKeys.reduce((x, k) => x + c.plan[k].value, 0), expected: c.plan.total.value }),
    row({ label: 'Sales Monitor — 3 Funnel: plan items = Plan outcomes items', value: c.plan.total.count, expected: model.cards.outcomes.total.count, kind: 'count' }),
    row({ label: 'Sales Monitor — 3 Funnel: movement, 7 days, kinds add up', value: moveKinds.reduce((x, k) => x + c.movement.week[k], 0), expected: c.movement.week.total, kind: 'count' }),
    row({ label: 'Sales Monitor — 3 Funnel: movement, month to date, kinds add up', value: moveKinds.reduce((x, k) => x + c.movement.mtd[k], 0), expected: c.movement.mtd.total, kind: 'count' }),
    row({ label: `Sales Monitor — 3 Funnel: stuck ${MONITOR_THRESHOLDS.stuckDays}+ days (as of today)`, value: c.stuck.stuck.count, expected: stuck.length, kind: 'count' }),
    row({ label: 'Sales Monitor — 3 Funnel: past close date (as of today)', value: c.stuck.overdue.count, expected: overdue.length, kind: 'count' }),
    row({ label: 'Sales Monitor — 3 Funnel: leads moved to Future Orders by the 3-day rule this month', value: c.stuck.autoMoved.count, kind: 'count', note: c.stuck.autoMoved.loaded ? 'future_orders.reason = SLA_REASON, moved_at in the month' : 'not read' }),
  ];
}

async function buildSalesMonitorRows({ companyId, bundle, start, end, reference, viewer, out = null }) {
  const rows = [];
  const users = bundle.users || [];
  let model;
  try {
    const raw = await loadSalesMonitor({
      companyId, viewerId: viewer?.id || null, role: 'director', monthKey: String(start).slice(0, 7), now: bundle.now,
    });
    model = computeSalesMonitor(raw);
    if (out) out.model = model;
  } catch (e) {
    rows.push(row({ label: `Sales Monitor: could not load (${e?.message || e})`, value: 0, expected: 1 }));
    return rows;
  }
  const c = model.cards;
  const achievers = achieverIdsFrom(users, { includeInactive: true });
  const forward = activeIdsFrom(achievers, users);
  // The page's plan-holders, rebuilt here: active salesmen and supervisors,
  // plus any other active achiever carrying a target for the month.
  const roleHolders = contributorIdsFrom(users);
  const tgtBy = targetPerPerson((bundle.targets || []).filter((t) => forward.includes(t.assigned_to)));
  const contributors = forward.filter((id) => roleHolders.includes(id) || n(tgtBy[id]) > 0);
  const noTarget = forward.filter((id) => !contributors.includes(id));
  const outcomeOwners = [...contributors, ...achievers.filter((id) => !forward.includes(id))];

  // Separate reads: every plan item of the month, and the month's submissions.
  const [{ data: items }, { data: subs, error: subErr }] = await Promise.all([
    supabase.from('opportunities')
      .select('id, owner_id, planned_amount, status, deal_id, expected_month')
      .eq('company_id', companyId).gte('expected_month', start).lte('expected_month', end),
    supabase.from('plan_submissions')
      .select(model.planDivisionColumn
        ? 'owner_id, is_submitted, is_late, approval_status, approved_by, required_plan, division_id'
        : 'owner_id, is_submitted, is_late, approval_status, approved_by, required_plan')
      .eq('company_id', companyId).eq('plan_month', start),
  ]);
  const monthItems = items || [];
  const plannedOf = (ids) => monthItems
    .filter((o) => ids.includes(o.owner_id) && (o.status === 'open' || isConvertedWithDeal(o)))
    .reduce((s, o) => s + n(o.planned_amount), 0);
  const planDealIds = new Set(monthItems.map((o) => o.deal_id).filter(Boolean));
  const invoicedOf = (ids) => (bundle.deals || [])
    .filter((d) => ids.includes(d.owner_id) && isAchievedDeal(d, { start, end }));
  const fromPlanOf = (ids) => invoicedOf(ids).filter((d) => planDealIds.has(d.id))
    .reduce((s, d) => s + achievedAmount(d), 0);
  const outsideOf = (ids) => invoicedOf(ids).filter((d) => !planDealIds.has(d.id))
    .reduce((s, d) => s + achievedAmount(d), 0);
  const subBy = new Map((subs || []).filter((s) => !s.division_id).map((s) => [s.owner_id, s]));
  // PLANS, rebuilt here (session 43): one per person, one per division for a
  // person in more than one division once plan_submissions has division_id.
  // For everybody else a person's plan is the row above, as before.
  const subRowsBy = new Map();
  (subs || []).forEach((s) => subRowsBy.set(s.owner_id, [...(subRowsBy.get(s.owner_id) || []), s]));
  let planDivs = {};
  let planDivNames = {};
  if (model.planDivisionColumn) {
    planDivs = (await fetchPlanDivisions({ companyId, users: users.filter((u) => contributors.includes(u.id)) })).byUser;
    planDivNames = await fetchDivisionNames(Object.values(planDivs).flat());
  }
  const plansOfRef = (id) => planUnitsFor(planDivs[id] || null, subRowsBy.get(id));
  const contributorPlans = contributors.flatMap((id) => plansOfRef(id).map((u) => ({ ...u, ownerId: id })));
  const statusCounts = (ids) => {
    const out = { onTime: 0, late: 0, missing: 0, approved: 0, rejected: 0 };
    ids.flatMap((id) => plansOfRef(id).map((u) => u.row)).forEach((s) => {
      // rejectPlan sets is_submitted false: rejected AND not submitted (session 36).
      if (s && !s.is_submitted && s.approval_status === 'rejected') { out.missing += 1; out.rejected += 1; return; }
      if (!s || !s.is_submitted) { out.missing += 1; return; }
      if (s.is_late) out.late += 1; else out.onTime += 1;
      if (s.approval_status === 'approved') out.approved += 1;
      if (s.approval_status === 'rejected') out.rejected += 1;
    });
    return out;
  };

  // ── company ──
  rows.push(
    row({ label: 'Sales Monitor — 1 Target (company)', value: c.target.total, expected: reference.target }),
    row({ label: 'Sales Monitor — 4 Achieved (company)', value: c.achieved.total, expected: reference.achieved }),
    row({
      label: 'Sales Monitor — Won not invoiced (company, active owners)',
      value: c.wonNotInvoiced.total,
      expected: summarizeWonNotInvoiced(wonNotInvoicedList({ deals: bundle.deals, ownerIds: forward })).total,
    }),
    row({ label: 'Sales Monitor — 2 Plan now (company): open + converted with a deal', value: c.planned.total, expected: plannedOf(contributors) }),
    row({
      label: 'Sales Monitor — 2 Plan now, open part + open plan of no-target sellers = Insights Planned',
      value: c.planned.open + c.planned.openLeftOut,
      expected: model.metrics.planned,
      note: `no-target sellers' open plan ${Math.round(c.planned.openLeftOut).toLocaleString('en-US')} is in Insights' Planned, not here`,
    }),
    ...(subErr ? [] : (() => {
      const filed = contributorPlans.filter((u) => u.row?.is_submitted);
      const notFiled = contributorPlans.filter((u) => !u.row?.is_submitted);
      const r = c.planned.required;
      return [
        row({
          label: 'Sales Monitor — 2 Required, from submitted plans = their required_plan',
          value: r.submitted.required,
          expected: filed.reduce((t, u) => t + n(u.row.required_plan), 0),
          note: `${filed.length} plan(s)`,
        }),
        row({ label: 'Sales Monitor — 2 Required, estimated: people with no submitted plan', value: r.estimated.count, expected: notFiled.length, kind: 'count', note: r.estimated.people.join(', ') || 'none' }),
        row({
          label: 'Sales Monitor — 2 Required, estimated = sum of those people’s own estimates',
          value: r.estimated.required,
          expected: model.people.flatMap((x) => (x.planUnits
            ? x.planUnits.filter((u) => u.source === 'estimated').map((u) => u.required)
            : x.requiredSource === 'estimated' ? [x.requiredPlan] : [])).reduce((t, v) => t + n(v), 0),
        }),
        row({
          label: 'Sales Monitor — Insights company required funnel (context only, not on the card)',
          value: c.planned.companyRequired.value,
          note: `= (target ${Math.round(c.planned.companyRequired.target).toLocaleString('en-US')} − achieved ${Math.round(c.planned.companyRequired.achieved).toLocaleString('en-US')}) ÷ ${n(c.planned.companyRequired.winRatePct).toFixed(1)}% conversion (${c.planned.companyRequired.winRateSource})`,
        }),
      ];
    })()),
    ...(subErr ? [] : [row({
      label: 'Sales Monitor — 2 Submitted (company): total_planned of the filed plans',
      value: c.planned.submitted,
      expected: contributorPlans.map((u) => u.row).filter((x) => x?.is_submitted).reduce((t, x) => t + n(x.total_planned), 0),
    })]),
    row({ label: 'Sales Monitor — 5 From this month\'s plan (company)', value: c.fromPlan.fromPlan, expected: fromPlanOf(achievers) }),
    row({ label: 'Sales Monitor — 5 Outside plan (company)', value: c.fromPlan.outsidePlan, expected: outsideOf(achievers) }),
    row({
      label: 'Sales Monitor — 5 From + outside − returns = Achieved',
      value: c.fromPlan.fromPlan + c.fromPlan.outsidePlan - c.fromPlan.returns,
      expected: reference.achieved,
    }),
    row({
      label: 'Sales Monitor — 6 Outcome items = achievers\' plan items of the month (+ moved out)',
      value: c.outcomes.total.count,
      expected: monthItems.filter((o) => outcomeOwners.includes(o.owner_id)).length + model.itemRows.filter((r) => r.movedOutOfMonth).length,
      kind: 'count',
    }),
    row({
      label: 'Sales Monitor — 6 A + B + F + P = all items',
      value: OUTCOME_ORDER.reduce((s, l) => s + c.outcomes[l].count, 0),
      expected: c.outcomes.total.count,
      kind: 'count',
    }),
    row({
      label: 'Sales Monitor — 6 Achieved items invoiced in the month = From plan',
      value: model.itemRows.filter((r) => r.invoicedInMonth && achievers.includes(r.ownerId))
        .reduce((s, r) => s + r.invoiced, 0),
      expected: c.fromPlan.fromPlan,
    }),
  );
  if (subErr) {
    rows.push(row({ label: 'Sales Monitor — 3 Plan submissions could not be read', value: 0, expected: 1 }));
  } else {
    const sc = statusCounts(contributors);
    [['onTime', 'on time'], ['late', 'late'], ['missing', 'not submitted'], ['approved', 'approved'], ['rejected', 'rejected']]
      .forEach(([k, label]) => rows.push(row({
        label: `Sales Monitor — 3 Plans ${label} (company)`, value: c.planStatus[k], expected: sc[k], kind: 'count',
      })));
    // Session 44: only when some plan was approved by its own owner.
    const selfRows = contributorPlans.filter((u) => isSelfApproved(u.row));
    if (selfRows.length || c.planStatus.selfApproved) {
      rows.push(row({
        label: 'Sales Monitor — 3 Plans self-approved (company): approved_by = owner_id',
        value: c.planStatus.selfApproved || 0, expected: selfRows.length, kind: 'count',
        note: selfRows.map((u) => users.find((x) => x.id === u.ownerId)?.full_name || u.ownerId).join(', '),
      }));
    }
  }

  // ── PLANS PER DIVISION (session 43) ── only when someone files them.
  const multiPlans = contributorPlans.filter((u) => u.divisionId);
  if (!subErr && multiPlans.length) {
    const multiIds = [...new Set(multiPlans.map((u) => u.ownerId))];
    const { data: divTargets } = await supabase.from('sales_targets')
      .select('assigned_to, target_amount, target_type, period_start, division_id, client_targets(target_amount)')
      .eq('company_id', companyId).eq('status', 'active').eq('period_type', 'monthly')
      .in('assigned_to', multiIds).lte('period_start', end).gte('period_end', start);
    const primaryOf = new Map(users.map((u) => [u.id, u.sales_division_id || null]));
    const word = (s) => (!s || !s.is_submitted
      ? (s?.approval_status === 'rejected' ? 'rejected' : 'not submitted')
      : s.approval_status === 'approved' ? (isSelfApproved(s) ? SELF_APPROVED : 'approved') : s.approval_status === 'rejected' ? 'rejected' : 'submitted');
    rows.push(row({
      label: 'Sales Monitor — 2 Plans per division: plans on the Plan submission card (one per person, one per division of a person in several)',
      value: c.planStatus.people, expected: contributorPlans.length, kind: 'count',
      note: multiIds.map((id) => `${users.find((u) => u.id === id)?.full_name || id}: ${plansOfRef(id).length} plans`).join(' · '),
    }));
    multiPlans.forEach((u) => {
      const name = planTitle(users.find((x) => x.id === u.ownerId)?.full_name || u.ownerId, planDivNames[u.divisionId] || 'division');
      const shown = (model.planStatusRows || []).find((r) => r.personId === u.ownerId && r.divisionId === u.divisionId);
      const tgt = sum(targetPerPerson((divTargets || []).filter((t) => t.assigned_to === u.ownerId
        && (t.division_id || primaryOf.get(u.ownerId)) === u.divisionId)));
      rows.push(
        row({
          label: `Sales Monitor — 2 Plan per division: ${name} — submitted`,
          value: shown ? (shown.isSubmitted ? 1 : 0) : null, expected: u.row?.is_submitted ? 1 : 0, kind: 'count',
          note: word(u.row),
        }),
        row({ label: `Sales Monitor — 2 Plan per division: ${name} — target`, value: shown ? shown.target : null, expected: tgt }),
      );
    });
  }

  // ── per salesman ──
  let sumTarget = 0;
  let sumAchieved = 0;
  model.people.forEach((p) => {
    const ids = p.id === DEPARTED_ID ? achievers.filter((id) => !forward.includes(id))
      : p.id === NO_TARGET_ID ? noTarget : [p.id];
    const label = (what) => `Sales Monitor — ${p.name}: ${what}`;
    const tgt = sum(targetPerPerson((bundle.targets || []).filter((t) => ids.includes(t.assigned_to))));
    const ach = computeAchieved({ deals: bundle.deals, contributorIds: ids, start, end, returns: bundle.returns }).total;
    sumTarget += n(p.target);
    sumAchieved += n(p.achieved);
    rows.push(
      row({ label: label('1 Target'), value: p.target, expected: tgt }),
      row({ label: label('4 Achieved'), value: p.achieved, expected: ach }),
      row({ label: label('2 Plan now'), value: p.planned, expected: plannedOf(ids.filter((id) => contributors.includes(id))) }),
      row({ label: label('5 From plan'), value: p.fromPlan, expected: fromPlanOf(ids) }),
      row({ label: label('5 Outside plan'), value: p.outsidePlan, expected: outsideOf(ids) }),
      row({
        label: label('6 Outcome items'),
        value: p.outcomes.total.count,
        expected: model.itemRows.filter((r) => ids.includes(r.ownerId)).length,
        kind: 'count',
        note: OUTCOME_ORDER.map((l) => `${l[0]} ${p.outcomes[l].count}`).join(' · '),
      }),
    );
    if (p.submittedPlanned !== null && p.submittedPlanned !== undefined) {
      rows.push(row({
        label: label('2 Submitted'),
        value: p.submittedPlanned,
        expected: p.planUnits
          ? plansOfRef(p.id).filter((u) => u.row?.is_submitted && u.divisionId).reduce((t, u) => t + n(u.row.total_planned), 0)
          : n(subBy.get(p.id)?.total_planned),
      }));
    }
    if (p.planStatus?.perDivision && !subErr) {
      // A person with division plans: each division's status, recounted.
      const want = plansOfRef(p.id).filter((u) => u.divisionId).map((u) => `${planDivNames[u.divisionId] || 'division'} ${(!u.row || !u.row.is_submitted)
        ? (u.row?.approval_status === 'rejected' ? 'rejected' : 'not submitted')
        : u.row.approval_status === 'approved' ? (isSelfApproved(u.row) ? SELF_APPROVED : 'approved') : u.row.approval_status === 'rejected' ? 'rejected' : 'submitted'}`).join(' · ');
      rows.push(row({
        label: label('3 Plan status per division matches the submissions'),
        value: p.planStatus.label === want ? 1 : 0, expected: 1, kind: 'count', note: p.planStatus.label,
      }));
    } else if (p.planStatus && !subErr) {
      const sc = statusCounts([p.id]);
      const expected = sc.missing ? 'not submitted' : (sc.late ? 'submitted late' : 'submitted on time');
      rows.push(row({
        label: label(`3 Plan status "${p.planStatus.timing}" matches the submission`),
        value: p.planStatus.timing === expected ? 1 : 0,
        expected: 1,
        kind: 'count',
        note: p.planStatus.label,
      }));
    }
  });
  rows.push(
    row({ label: 'Sales Monitor — people\'s targets add to the company Target', value: sumTarget, expected: c.target.total }),
    row({ label: 'Sales Monitor — people\'s achieved adds to the company Achieved', value: sumAchieved, expected: c.achieved.total }),
  );
  return rows;
}

export async function runNumbersCheck({ companyId, start, end, scope, viewer = null }) {
  if (!companyId || !start || !end) throw new Error('company, start and end are required');

  const whole = wholePeriodOf(start, end);
  const isAnnual = whole?.kind === 'year';
  const isWholeMonth = whole?.kind === 'month';
  const year = rangeYear(start);

  const bundle = await loadBundle({ companyId, start, end, year });
  const { users } = bundle;
  const {
    ownerIds, achieverIds, contributorIds, label: scopeLabel, person,
  } = resolveScope({ users, scope });

  // ── THE REFERENCE, computed once from the shared rules ───────────────────
  // FORWARD-LOOKING FIGURES ARE ACTIVE-ONLY at every scope, so the reference
  // funnel is measured over the ACTIVE achievers even at company scope, where
  // achieverIds itself includes the departed for Target and Achieved. Getting
  // this the wrong way round would make the reference disagree with every
  // screen and blame the screens.
  const forwardIds = activeIdsFrom(achieverIds, users);
  const [refAchieved, refTargetRows, refFunnelNow, refFunnelWindow, refRate] = await Promise.all([
    fetchAchieved({ companyId, contributorIds: achieverIds, start, end }),
    fetchMonthlyTargets({ companyId, contributorIds: achieverIds, start, end }),
    // No window — which is how every screen calls it, meaning the CURRENT month
    // plus the undated deals (INCLUDE_UNDATED).
    fetchOpenFunnel({ companyId, scopeIds: forwardIds }),
    // The same function over the SELECTED period, for the screens that window it.
    fetchOpenFunnel({ companyId, scopeIds: forwardIds, start, end }),
    // The ACHIEVER scope (decision D4): the same people as Achieved and Target.
    // fetchWinRate3m narrows to it internally now, so passing ownerIds would give
    // the same answer — the achievers are passed explicitly so this row states
    // the scope it is asserting rather than relying on the helper to pick it.
    fetchWinRate3m({ companyId, scopeIds: achieverIds }),
  ]);

  const refTarget = sum(targetPerPerson(refTargetRows));
  const refAnnualTarget = isAnnual
    ? await computeAnnualTarget({
      companyId, ownerIds: achieverIds, monthlyTotal: 0, year: whole.year,
    })
    : null;
  // Won-not-invoiced is a STATUS, not a monthly figure, so it is deliberately
  // not windowed — exactly as the KPI strip treats it.
  const wni = summarizeWonNotInvoiced(
    wonNotInvoicedList({ deals: bundle.deals, ownerIds: achieverIds }),
  );

  const reference = {
    achieved: refAchieved.total,
    achievedGross: refAchieved.grossTotal,
    returns: refAchieved.returnsTotal,
    dealCount: refAchieved.count,
    target: refTarget,
    gap: Math.max(0, refTarget - refAchieved.total),
    funnelNow: refFunnelNow.total,
    funnelNowUndated: refFunnelNow.undated?.total || 0,
    funnelWindow: refFunnelWindow.total,
    // The ROWS, not just the total, so the forward-scope check can look at who
    // owns them instead of trusting a sum.
    funnelWindowRows: refFunnelWindow.rows || [],
    funnelWindowUndated: refFunnelWindow.undated?.total || 0,
    conversion3m: refRate.winRate3m,
    conversionWon3m: refRate.won3m,
    conversionTotal3m: refRate.total3m,
    pipelineConversion3m: refRate.pipelineConversion3m,
    importedExcluded: refRate.importedExcluded,
    wniTotal: wni.total,
    wniCount: wni.count,
    annualTarget: refAnnualTarget,
    unassignedAnnual: refAnnualTarget === null
      ? null
      : Math.max(0, refAnnualTarget - refTarget),
  };

  const groups = [];

  // ── KPI strip ────────────────────────────────────────────────────────────
  const { totals: strip } = await computeKpiStripData({
    companyId, ownerIds, range: { start, end, isAnnual },
  });
  groups.push({
    screen: 'KPI strip (every dashboard)',
    fn: 'computeKpiStripData',
    rows: [
      row({
        label: 'Target',
        value: strip.target,
        expected: isAnnual ? reference.annualTarget : reference.target,
        note: isAnnual
          ? 'the annual view prefers the YEARLY allocation over the monthly sum (decision D3)'
          : null,
      }),
      row({ label: 'Achieved (invoiced, net of returns)', value: strip.achieved, expected: reference.achieved }),
      row({
        label: 'Gap to target',
        value: strip.deficit,
        expected: isAnnual
          ? Math.max(0, n(reference.annualTarget) - reference.achieved)
          : reference.gap,
      }),
      row({ label: 'Conversion (3m)', value: strip.winRate3m, expected: reference.conversion3m, kind: 'pct',
        note: 'measured over the ACHIEVERS since 2026-10-05 — the same people as'
          + ' Achieved and Target (decision D4)' }),
      row({ label: 'Funnel conversion (info only)', value: strip.pipelineConversion3m, expected: reference.pipelineConversion3m, kind: 'pct' }),
      row({
        label: 'Funnel card',
        value: strip.funnelValue,
        expected: reference.funnelNow,
        note: 'a live figure: the CURRENT month plus undated, whatever period is selected',
      }),
      row({
        label: 'Funnel dated into the selected period',
        value: strip.monthFunnel,
        expected: reference.funnelWindow,
      }),
      row({ label: 'Won, not yet invoiced', value: strip.wonNotInvoiced?.total, expected: reference.wniTotal }),
      row({
        label: 'Planned (open plan)',
        value: strip.planned,
        note: 'like the Funnel card, a live figure: the strip reads the CURRENT'
          + " month's open plan whatever period is selected. Planning's Plan row"
          + ' below reads the SELECTED period, so the two differ by design'
          + ' whenever a past month is on screen.',
      }),
    ],
  });

  // ── Monthly target cards and tiles ───────────────────────────────────────
  const monthlyRows = [];
  if (person && scope?.kind === 'person') {
    const card = await getMonthlyTarget({
      userId: scope.userId, companyId, dateFrom: start, dateTo: end,
    });
    monthlyRows.push(
      row({
        label: 'Monthly Target card (own) — Target',
        value: card?.amount ?? 0,
        expected: reference.target,
        note: card ? null : 'no card is drawn: this person holds no target row and invoiced nothing',
      }),
      row({ label: 'Monthly Target card (own) — Achieved', value: card?.achieved ?? 0, expected: reference.achieved }),
      row({ label: 'Monthly Target card (own) — Won, not invoiced', value: card?.wonNotInvoiced?.total ?? 0, expected: reference.wniTotal }),
    );
  }
  const scopeTotals = await getScopeMonthlyTotals({ companyId, ownerIds, start, end });
  const tileName = (!scope || scope.kind === 'company' || !scope.userId)
    ? 'Director Company Monthly tile'
    : 'Manager Team Monthly tile';
  monthlyRows.push(
    row({ label: `${tileName} — Target`, value: scopeTotals.target, expected: reference.target }),
    row({ label: `${tileName} — Achieved`, value: scopeTotals.achieved, expected: reference.achieved }),
  );
  // The manager's own card plus the tile for everyone BELOW him must add up to
  // the strip for the whole team — the double-counting test the brief asks for.
  if (scope?.kind === 'team') {
    const below = subtreeIdsOf({ users, rootId: scope.userId });
    const [own, teamOnly] = await Promise.all([
      getScopeMonthlyTotals({ companyId, ownerIds: [scope.userId], start, end }),
      below.length
        ? getScopeMonthlyTotals({ companyId, ownerIds: below, start, end })
        : Promise.resolve({ target: 0, achieved: 0 }),
    ]);
    monthlyRows.push(
      row({
        label: 'Own card + team-below tile = strip (Achieved)',
        value: own.achieved + teamOnly.achieved,
        expected: reference.achieved,
        note: 'the two tiles must add up without counting the manager twice',
      }),
      row({
        label: 'Own card + team-below tile = strip (Target)',
        value: own.target + teamOnly.target,
        expected: reference.target,
      }),
    );
  }
  groups.push({
    screen: 'Monthly target cards and tiles',
    fn: 'getMonthlyTarget / getScopeMonthlyTotals',
    rows: monthlyRows,
  });

  // ── Target table ─────────────────────────────────────────────────────────
  // The rows a dashboard's target table lists for this scope: active monthly
  // rows overlapping the window, held by somebody whose revenue counts.
  const tableRows = (bundle.targets || []).filter((t) => achieverIds.includes(t.assigned_to));
  const progressCtx = { deals: bundle.deals, returns: bundle.returns, users };
  const withProgress = withTargetRowProgress(tableRows, progressCtx);
  const holderIds = [...new Set(tableRows.map((t) => t.assigned_to))];
  // WHO THE ROWS COVER is not the same as who HOLDS them, and this row was
  // wrong about that until 2026-10-06.
  //
  // targetRowScope treats a row assigned TO a manager BY someone else as a
  // TEAM ALLOCATION: its progress is the whole subtree's revenue, because that
  // is what the allocation is for. So one row held by one manager can cover
  // every achiever beneath him. This check compared the table total against
  // Achieved for the ROW HOLDERS alone, which agreed only for as long as no
  // manager had a monthly row — and the moment Mohamed Kamal was given an
  // October target it reported a 38,528 discrepancy against an app that was
  // behaving exactly as designed.
  //
  // The reference is now Achieved over the people the rows COVER, resolved by
  // the same shared helper the table uses (distinctPeopleScope). What that
  // still tests, and it is the thing worth testing: that the total is taken
  // over PEOPLE and not over rows, and that it is windowed and netted like
  // every other Achieved. What it no longer pretends to test is the scope
  // rule itself, which has nothing independent to be checked against.
  const coveredIds = distinctPeopleScope(tableRows, { users });
  const distinctPeople = coveredIds.length;
  const coveredAchieved = computeAchieved({
    deals: bundle.deals, contributorIds: coveredIds, start, end, returns: bundle.returns,
  }).total;
  groups.push({
    screen: 'Target table (all dashboards)',
    fn: 'achievedForRows / withTargetRowProgress',
    rows: [
      row({
        label: `Table Achieved total — ${tableRows.length} row(s) held by ${holderIds.length},`
          + ` covering ${distinctPeople} ${distinctPeople === 1 ? 'person' : 'people'}`,
        value: achievedForRows(tableRows, { ...progressCtx, start, end }),
        expected: coveredAchieved,
        note: 'summed over PEOPLE, not over rows — one person holding three rows'
          + ' counts once. "Covering" exceeds "held by" when a manager holds a'
          + ' team allocation, because that row\'s progress is his subtree\'s'
          + ' revenue, not his own.',
      }),
      row({
        label: `Achieved by the ${Math.max(0, achieverIds.length - distinctPeople)} achiever(s) NO row covers (info only)`,
        value: reference.achieved - coveredAchieved,
        note: distinctPeople < achieverIds.length
          ? 'this is why the table total above is below the scope Achieved — it is'
            + ' revenue that no target row covers, not missing revenue'
          : 'every achiever in this scope is covered by some row in the table',
      }),
      row({
        label: 'Sum of row targets (targetPerPerson)',
        value: sum(targetPerPerson(tableRows)),
        expected: reference.target,
      }),
      row({
        label: `Sum of the ${withProgress.length} rows' progress (info only)`,
        value: withProgress.reduce((s, r) => s + n(r.calculated_progress), 0),
        note: "each row shows its holder's Achieved for the ROW's own period, so this"
          + ' over-totals whenever one person holds several rows. That is why the total'
          + ' above is taken over people — this is not a second opinion about Achieved.',
      }),
    ],
  });

  // ── Director dashboard ───────────────────────────────────────────────────
  const companyCard = computeAchieved({
    deals: bundle.deals, contributorIds: achieverIds, start, end, returns: bundle.returns,
  });
  const bars = performanceBars({
    allDeals: bundle.deals, contributorIds: achieverIds, returns: bundle.returns,
    targetsData: bundle.yearTargets, timePeriod: 'month', year,
  });
  const barTotals = performanceTotals(bars.rows);
  const monthIndex = Number(String(start).slice(5, 7)) - 1;
  const trend = achievedForBuckets({
    deals: bundle.deals, contributorIds: achieverIds,
    buckets: monthBuckets(year), returns: bundle.returns,
  });
  const yearAchieved = trend.reduce((s, b) => s + n(b.revenue), 0);
  groups.push({
    screen: `Director dashboard (${year})`,
    fn: 'computeAchieved / performanceBars / achievedForBuckets',
    rows: [
      row({ label: 'Company card — Achieved', value: companyCard.total, expected: reference.achieved }),
      row({
        label: 'Company card — performance %',
        value: reference.target > 0 ? (companyCard.total / reference.target) * 100 : 0,
        expected: reference.target > 0 ? (reference.achieved / reference.target) * 100 : 0,
        kind: 'pct',
        note: reference.target > 0 ? null : 'no target rows in this period — the card shows "No target set"',
      }),
      row({
        label: 'Leaderboard total (sum of its per-person rows)',
        value: sum(companyCard.perPerson),
        expected: reference.achieved,
      }),
      row({
        label: `Monthly trend bucket — ${trend[monthIndex]?.label || '—'}`,
        value: trend[monthIndex]?.revenue,
        expected: isWholeMonth ? reference.achieved : null,
        note: isWholeMonth ? null : 'compared only when the selected period is one whole month',
      }),
      row({
        label: `Performance Summary — Total Revenue (the 12 bars of ${year})`,
        value: barTotals.totalRevenue,
        expected: yearAchieved,
        note: 'against the same twelve months through achievedForBuckets, so the card'
          + ' and the trend chart are checked against each other even when the'
          + ' selected period is a single month',
      }),
      row({
        label: "Performance Summary — Total Revenue vs the year's Achieved",
        value: barTotals.totalRevenue,
        expected: isAnnual ? reference.achieved : null,
        note: isAnnual ? null : 'compared to the reference only in the annual view',
      }),
      row({
        label: `Performance Summary — Total Target (the 12 bars of ${year})`,
        value: barTotals.totalTarget,
        expected: isAnnual ? reference.target : null,
        note: isAnnual
          ? 'the sum of the MONTHLY rows assigned, not the yearly allocation'
          : 'whole-year sum; compared to the reference only in the annual view',
      }),
    ],
  });

  // ── Planning ─────────────────────────────────────────────────────────────
  const planning = await computePlanningPageSummary({ companyId, ownerIds, start, end });
  const planningRows = [
    row({ label: 'Target', value: planning.target, expected: reference.target }),
    row({ label: 'Achieved', value: planning.achieved, expected: reference.achieved }),
    row({
      label: 'Conversion (3m)',
      value: planning.winRatePct,
      expected: reference.conversion3m,
      kind: 'pct',
      note: planning.winRateIsDefault
        ? 'BORROWED: this scope closed nothing in the 3-month window, so Planning walks'
          + ' its documented fallback chain while the reference reports the measured'
          + ' figure. A difference in policy, deliberate, not a difference in the rule.'
        : null,
    }),
    row({ label: 'In Funnel (this period)', value: planning.openFunnel, expected: reference.funnelWindow }),
    row({ label: 'Plan (open opportunities)', value: planning.plannedOpen }),
    row({
      label: 'Required Plan',
      value: planning.requiredPlan,
      note: 'remaining target ÷ conversion — no reference figure of its own; it is right'
        + ' exactly when the two rows it divides are',
    }),
  ];
  if (isAnnual) {
    planningRows.push(
      row({ label: 'Annual view — Annual allocation', value: planning.annualTarget, expected: reference.annualTarget }),
      row({ label: 'Annual view — Monthly targets assigned', value: planning.target, expected: reference.target }),
      row({ label: 'Annual view — Not yet assigned', value: planning.unassignedAnnual, expected: reference.unassignedAnnual }),
      row({ label: 'Annual view — Achieved', value: planning.achieved, expected: reference.achieved }),
    );
  }
  groups.push({ screen: 'Planning summary', fn: 'computePlanningPageSummary', rows: planningRows });

  // ── Current Sales Plan tab ───────────────────────────────────────────────
  // The plan is FORWARD-LOOKING, so this tab counts active owners only (CEO
  // decision 2026-10-07) — the same scope Planning's own Planned uses.
  const planScopeIds = ownerIds || forwardIds;
  const tabRows = (bundle.oppsAll || []).filter((o) => planScopeIds.includes(o.owner_id));
  const tabOpen = openPlanTotal(tabRows);
  groups.push({
    screen: 'Current Sales Plan tab',
    fn: 'openPlanTotal',
    rows: [
      row({ label: 'Total Planned (open rows only)', value: tabOpen.total, expected: planning.plannedOpen }),
      row({
        label: `Rows set aside: ${tabRows.length - tabOpen.count} of ${tabRows.length} (info only)`,
        value: tabRows.length - tabOpen.count,
        note: 'converted rows — already in the funnel as the deal they became — and'
          + ' moved-to-future rows, which belong to a later month',
      }),
    ],
  });

  // ── Coverage Console and Insights ────────────────────────────────────────
  //
  // Both take the bundle above, which is the bundle their own pages build. The
  // window flags come from the shared helpers, not from a guess about the dates.
  const consoleData = {
    ...bundle,
    isCurrentMonth: isCurrentMonthRange(start, end),
    isAllTime: false,
  };
  const cc = calcCoverageMetrics(achieverIds, consoleData) || {};
  const ins = calcDivisionMetrics(achieverIds, consoleData) || {};
  // The reference coverage: the shared rule over the reference's OWN inputs —
  // Achieved, this period's funnel, the open plan and the reference conversion.
  // A ✗ here is explained by whichever of those four rows is itself ✗, which is
  // why they all appear above it.
  const refCoverage = computeCoverage({
    invoiced: reference.achieved,
    openDeals: refFunnelWindow.rows,
    planned: planning.plannedOpen,
    winRatePct: reference.conversion3m,
  });
  groups.push({
    screen: 'Coverage Console',
    fn: 'calcCoverageMetrics',
    rows: [
      row({ label: 'Achieved', value: cc.invoiced, expected: reference.achieved }),
      row({ label: 'Achieved, gross of returns', value: cc.invoicedGross, expected: reference.achievedGross }),
      row({ label: 'Target', value: cc.target, expected: reference.target }),
      row({ label: 'Funnel dated into this period', value: cc.monthFunnel, expected: reference.funnelWindow }),
      row({
        label: 'Conversion (3m)',
        value: n(cc.winRate) * 100,
        expected: reference.conversion3m,
        kind: 'pct',
        note: 'this screen computes every node of the tree from one read'
          + ' (winRateFromDeals) — the same window, formula, scope and'
          + ' imported-history exclusion as fetchWinRate3m',
      }),
      row({ label: 'Planned (open plan)', value: cc.planning, expected: planning.plannedOpen }),
      row({ label: 'Coverage (computeCoverage)', value: cc.coverage, expected: refCoverage.coverage }),
    ],
  });
  groups.push({
    screen: 'Insights (divisions, company level)',
    fn: 'calcDivisionMetrics',
    rows: [
      row({ label: 'Achieved', value: ins.achieved, expected: reference.achieved }),
      row({ label: 'Achieved, gross of returns', value: ins.achievedGross, expected: reference.achievedGross }),
      row({ label: 'Target', value: ins.target, expected: reference.target }),
      row({ label: 'Funnel dated into this period', value: ins.monthFunnel, expected: reference.funnelWindow }),
      row({ label: 'Conversion (3m)', value: ins.winRatePct, expected: reference.conversion3m, kind: 'pct' }),
      row({ label: 'Planned (open plan)', value: ins.planned, expected: planning.plannedOpen }),
      row({
        label: 'Coverage (computeCoverage)',
        value: ins.coverage,
        expected: refCoverage.coverage,
        note: 'this page found this row disagreeing on 2026-10-05 —'
          + ' calcDivisionMetrics weighted EVERY open deal while the Coverage'
          + ' Console and the KPI strip weighted only the funnel dated INTO the'
          + ' period, reading 2,812,660 against 1,548,955 for JASCO PVC in'
          + ' September on the same people. Fixed the same day: all three now'
          + ' weight funnelSplit.rows.',
      }),
      row({
        label: 'Whole open funnel, any date (info only)',
        value: ins.pipeline,
        note: 'every open deal regardless of date. This feeds the coverage RAIL,'
          + ' which is about the whole book; it is deliberately NOT what the'
          + ' Coverage row above weights.',
      }),
    ],
  });

  // ── Divisions sum to the company ─────────────────────────────────────────
  const divisionGroups = await buildDivisionGroups({
    companyId, consoleData, reference, planning, start, end, users,
  });
  divisionGroups.forEach((grp) => { if (grp.rows.length) groups.push(grp); });

  // ── Plan accuracy and weekly pacing (2026-10-08, part B) ─────────────────
  const accuracyRows = await buildPlanAccuracyRows({ companyId, bundle, start, end, reference });
  if (accuracyRows.length) {
    groups.push({
      screen: 'Plan accuracy',
      fn: 'computePlanAccuracy',
      rows: accuracyRows,
    });
  }

  // ── Slipping deals, plan realism, unplanned buyers (session 16) ──────────
  const insightRows = await buildPlanInsightsRows({ companyId, bundle, start });
  if (insightRows.length) {
    groups.push({
      screen: 'Plan insights',
      fn: 'planInsights',
      rows: insightRows,
    });
  }

  // ── The Planning cards' panels (2026-10-08) ──────────────────────────────
  const planRows = await buildPlanningDrillRows({ companyId, bundle, start, end });
  if (planRows.length) {
    groups.push({
      screen: 'Planning cards drill-down',
      fn: 'buildPlanningDrill',
      rows: planRows,
    });
  }

  // ── Division attribution survives an UPDATE (2026-10-07) ────────────────
  const attribRows = await buildDivisionAttributionRows({ companyId, bundle });
  if (attribRows.length) {
    groups.push({
      screen: 'Division attribution',
      fn: 'division_on_update.sql',
      rows: attribRows,
    });
  }

  // ── Export customers' targets are in Export (session 50a) ───────────────
  const exportTargetRows = await buildExportTargetRows({ companyId, bundle });
  if (exportTargetRows.length) {
    groups.push({
      screen: "Export customers' targets",
      fn: 'classifyTargetCustomers',
      rows: exportTargetRows,
    });
  }

  // ── Records follow their customer's division (session 51a) ──────────────
  const customerDivisionRows = await buildCustomerDivisionRows({ companyId, bundle });
  if (customerDivisionRows.length) {
    groups.push({ screen: "Customer's division", fn: 'customer_division_for', rows: customerDivisionRows });
  }

  // ── Duplicate plan items and future orders (session 52a) ────────────────
  const duplicateRows = await buildDuplicateRows({ companyId, start, end, ownerIds, users });
  groups.push({ screen: 'Duplicates', fn: 'planDuplicates.groupDuplicates', rows: duplicateRows });

  // ── The coverage rail's drill-down (2026-10-07) ──────────────────────────
  const railRows = await buildRailDrillRows({
    companyId, bundle, consoleData, start, end,
  });
  if (railRows.length) {
    groups.push({
      screen: 'Coverage rail drill-down',
      fn: 'buildCoverageDrill',
      rows: railRows,
    });
  }

  // ── Visits and the pacing rail's drill (session 17) ────────────────────
  const pacingRows = await buildPacingVisitsRows({ companyId, bundle, consoleData, start, end });
  if (pacingRows.length) {
    groups.push({ screen: 'Visits and pacing drill', fn: 'fetchVisits / buildPacingDrill', rows: pacingRows });
  }

  // ── Plan customers: contacted / pending (session 20) ─────────────────────
  const planContactRows = await buildPlanContactRows({ companyId, bundle, start, end });
  if (planContactRows.length) {
    groups.push({ screen: 'Plan customers contacted', fn: 'fetchPlanContacts', rows: planContactRows });
  }

  // ── Forward-looking scope (CEO decision 2026-10-07) ──────────────────────
  groups.push({
    screen: 'Forward-looking figures exclude inactive owners',
    fn: 'activeIdsFrom',
    rows: buildForwardScopeRows({ bundle, planning, reference }),
  });

  // ── Insights for supervisors and salesmen (CEO decision 2026-10-07) ──────
  const insightsRows = await buildInsightsVsPlanningRows({
    companyId, bundle, consoleData, start, end,
  });
  if (insightsRows.length) {
    groups.push({
      screen: 'Insights vs Planning, per person',
      fn: 'calcDivisionMetrics vs computePlanningPageSummary',
      rows: insightsRows,
    });
  }

  // ── Annual allocation (CEO decision 2026-10-07) ──────────────────────────
  const annualAllocRows = await buildAnnualAllocationRows({
    companyId, bundle, year, planning,
  });
  if (annualAllocRows.length) {
    groups.push({
      screen: 'Annual allocation (target assignment banner)',
      fn: 'computeAnnualAllocation',
      rows: annualAllocRows,
    });
  }

  // ── Known to differ — not yet unified ────────────────────────────────────
  //
  // These two screens answer a different question on purpose, so a ✗ here is
  // EXPECTED and is labelled as such. Unifying them is a business decision
  // nobody has taken; what matters is that the difference is visible and
  // explained rather than discovered by someone comparing two tabs.
  const knownRows = [];
  // Rows that USED to be in the known-to-differ group and now agree. Kept in
  // groups of their own so the history is visible: each note says what the
  // figure was before it was unified, which is the only way a reader can tell a
  // row that has always agreed from one that was fixed.
  const forecastRows = [];
  const reportRows = [];
  const viewerId = viewer?.id || null;
  const viewerRole = viewer?.role || 'admin';
  if (viewerId) {
    // Forecast: the page's own service, then the same engine call it makes.
    const fcOwnerId = scope?.kind === 'person' ? scope.userId : null;
    const fcIdentity = scope?.kind === 'team'
      ? { userId: scope.userId, role: person?.role || viewerRole }
      : { userId: viewerId, role: viewerRole };
    const fc = await forecastService.getForecastData({
      companyId,
      userId: fcIdentity.userId,
      role: fcIdentity.role,
      periodStart: start,
      periodEnd: end,
      ownerId: fcOwnerId,
    });
    // The page passes the shared Achieved and won-not-invoiced in as the 5th
      // argument; so does this row, with the service's own figures.
    const forecast = buildForecast(
      fc?.deals || [], fc?.target?.target_amount ?? 0, null, null,
      { achieved: fc?.achieved, wonNotInvoiced: fc?.wonNotInvoiced?.total || 0 },
    );
    forecastRows.push(
      row({
        label: 'Forecast page — Committed',
        value: forecast?.committed,
        expected: reference.achieved,
        note: 'the shared Achieved since 2026-10-05. It was won deals at `amount`'
          + ' with no invoice test, no final_amount and no returns — 802,823 for'
          + ' a month whose Achieved was 0.',
      }),
      row({
        label: 'Forecast page — Target',
        value: fc?.target?.target_amount ?? 0,
        expected: reference.target,
        note: 'the shared per-person rule since 2026-10-05, monthly rows only'
          + ' (the annual allocation on an annual view). It was a MAX over the'
          + ' rows of every assignee, of any period_type — 43,861,779 for'
          + ' October, because a manager yearly roll-up was summed into a month.',
      }),
      row({
        label: 'Forecast page — Won, not yet invoiced',
        value: forecast?.wonNotInvoiced,
        expected: reference.wniTotal,
        note: 'carried as its own term: counted in Weighted and Best Case,'
          + ' never inside Committed',
      }),
    );

    // Reports: the page's own fetches, then the figures its screens show.
    // A person-scope check narrows the fetch to the one person by asking for a
    // salesman scope, which is exactly what getTeamUserIds does for a salesman.
    const rptIdentity = (!scope || scope.kind === 'company' || !scope.userId)
      ? { userId: viewerId, role: viewerRole }
      : {
        userId: scope.userId,
        role: scope.kind === 'person' ? 'salesman' : (person?.role || viewerRole),
      };

    // THE REVENUE FIGURES USERS ACTUALLY SEE.
    //
    // Every label below is the wording ON THE SCREEN, so a reader can hold the
    // two side by side and match them one to one. That is the whole point of
    // this page, and it is what the old Reports row failed at: it measured
    // reportWonTotal over getReportDeals — ReportKPIBar's formula — and
    // ReportKPIBar IS NOT MOUNTED ANYWHERE, so the check faithfully verified a
    // figure no user could reach while the By Value tile they do see went
    // unchecked. Do not add a row for ReportKPIBar unless somebody mounts it.
    const rptAchieved = await getReportAchieved({
      companyId, userId: rptIdentity.userId, role: rptIdentity.role,
      dateFrom: start, dateTo: end,
    });
    const rptTotals = reportAchievedTotals({ ...rptAchieved, start, end });
    const tileLabel = rptTotals.returns > 0
      ? 'Revenue (net of returns)'
      : 'Revenue (invoiced)';
    reportRows.push(
      row({
        // The tile wording is conditional on there being any returns, so this
        // follows it rather than hard-coding one of the two.
        label: `Reports → By Value, "${tileLabel}" tile`,
        value: rptTotals.net,
        expected: reference.achieved,
        note: 'the shared Achieved since 2026-10-05: won AND invoiced, by'
          + ' invoice_date, final_amount ?? amount, over the achievers, net of'
          + ' credit notes raised in the period. THIS is the figure on the screen.',
      }),
      row({
        label: 'Reports → By Value, "Invoiced (before returns)" line',
        value: rptTotals.invoiced,
        expected: reference.achievedGross,
      }),
      row({
        label: 'Reports → By Value, "Returns" line',
        value: rptTotals.returns,
        expected: reference.returns,
        note: 'ALL FIVE credit notes in production are unmatched (deal_id IS NULL),'
          + ' so they reduce nobody and this reads 0.00 — which is why the tile'
          + ' above says "Revenue (invoiced)" and the breakdown lines are hidden.'
          + ' An unmatched return has no owner to charge;'
          + ' migrations/relink_returns_on_invoice_correction.sql (NOT APPLIED)'
          + ' is what links them.',
      }),
      row({
        label: `Reports → By Salesman, "Revenue" column over `
          + `${Object.keys(rptTotals.perPerson).length} `
          + `${Object.keys(rptTotals.perPerson).length === 1 ? 'person' : 'people'}`,
        value: Object.values(rptTotals.perPerson).reduce((s, v) => s + v, 0),
        expected: reference.achieved,
        note: 'the Total row under that column, summed from the same per-person'
          + ' split the column itself renders',
      }),
    );

    // The PIPELINE figure the stage, velocity and win/loss tables are built on.
    //
    // INFO, not a comparison. It has no reference to be measured against: it
    // answers "what did we close this period", where Achieved answers "what did
    // we bill". Giving it `expected: reference.achieved` and labelling the
    // result "known to differ" was the wrong shape — a row that can never agree
    // is not a failing check, it is a different measurement.
    //
    // It is NOT a ReportKPIBar row. That component is unmounted; this is the row
    // set the eight deal-based tabs render, summed by the one formula that
    // describes them, so the number is here for context when someone asks why
    // the revenue tile and the stage tables do not add up.
    const { data: reportDeals } = await reportService.getReportDeals(
      companyId, rptIdentity.userId, rptIdentity.role,
      `${start}T00:00:00`, `${end}T23:59:59`,
    );
    reportRows.push(row({
      label: `Reports — value of deals WON in the period (${(reportDeals || []).length} deals, context only)`,
      value: reportWonTotal(reportDeals || []),
      note: 'every won deal at `amount`, dated by CLOSED_AT, invoiced or not —'
        + ' what the stage and velocity tables describe, and what the By Value'
        + ' tile deliberately is NOT. A deal closed in September and invoiced in'
        + ' October is September funnel and October revenue, and both'
        + ' statements are true. No screen shows this total on its own.',
    }));
  } else {
    knownRows.push(row({
      label: 'Forecast and Reports',
      value: 0,
      note: 'not checked: both scope themselves from the signed-in user, and no viewer was passed',
    }));
  }
  if (forecastRows.length) {
    groups.push({
      screen: 'Forecast page (unified 2026-10-05)',
      fn: 'forecastService.getForecastData + buildForecast',
      rows: forecastRows,
    });
  }
  if (reportRows.length) {
    groups.push({
      screen: 'Reports (unified 2026-10-05)',
      fn: 'reportService.getReportAchieved + reportAchievedTotals',
      rows: reportRows,
    });
  }
  // The known-to-differ group is now EMPTY in the ordinary case, which is the
  // point of this session: every figure either agrees with the reference or is
  // an info row with no reference to agree with. The group is still pushed when
  // something lands in it — the "no viewer was passed" case above — because an
  // empty list must mean "nothing differs", never "nothing was looked at".
  if (knownRows.length) {
    groups.push({
      screen: 'Known to differ — not yet unified',
      fn: 'forecastService.getForecastData / reportService.getReportDeals',
      knownToDiffer: true,
      rows: knownRows,
    });
  }

  // Sales Monitor (session 34) — appended LAST so every group above reads
  // exactly as it did before it existed.
  if (isWholeMonth) {
    const monitorOut = {};
    const monitorRows = await buildSalesMonitorRows({ companyId, bundle, start, end, reference, viewer, out: monitorOut });
    groups.push({ screen: 'Sales Monitor (session 34)', fn: 'loadSalesMonitor + computeSalesMonitor', rows: monitorRows });
    // Session 41 — appended after it, so every group above reads as before.
    if (monitorOut.model) {
      groups.push({ screen: 'Sales Monitor — 3 Funnel (session 41)', fn: 'computeSalesMonitor → computeFunnel', rows: buildSalesMonitorFunnelRows({ bundle, model: monitorOut.model, start, end }) });
      // Session 40 — only once migrations/visit_purpose_collection.sql is
      // applied; until then nothing here changes.
      if (monitorOut.model.purposeColumns) {
        groups.push({ screen: 'Sales Monitor — 4 Visits by purpose (session 40)', fn: 'computeSalesMonitor (visits by purpose)', rows: await buildVisitPurposeRows({ companyId, model: monitorOut.model }) });
      }
    }
  }

  const allRows = groups.flatMap((g) => g.rows);
  return {
    reference,
    groups,
    meta: {
      companyId, start, end, isAnnual, isWholeMonth, year,
      periodKind: whole?.kind || 'custom',
      scopeLabel,
      scopeKind: scope?.kind || 'company',
      ownerIdCount: ownerIds ? ownerIds.length : null,
      achieverCount: achieverIds.length,
      contributorCount: contributorIds.length,
      dealsRead: bundle.deals.length,
      loadError: bundle.error ? (bundle.error.message || String(bundle.error)) : null,
      checked: allRows.filter((r) => r.expected !== null).length,
      ok: allRows.filter((r) => r.status === 'ok').length,
      bad: allRows.filter((r) => r.status === 'bad' && !r.knownToDiffer).length,
      badKnown: allRows.filter((r) => r.status === 'bad' && r.knownToDiffer).length,
      ranAt: new Date().toISOString(),
    },
  };
}

/** The whole result as plain text, for pasting into a chat. */
export function formatCheckAsText(result) {
  if (!result) return '';
  const { reference, groups, meta } = result;
  const money = (v) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
    .format(Math.round(n(v)));
  const pct = (v) => `${n(v).toFixed(1)}%`;
  const fmt = (r) => (r.kind === 'pct' ? pct(r.value) : money(r.value));
  const fmtExp = (r) => (r.kind === 'pct' ? pct(r.expected) : money(r.expected));

  const lines = [
    `NUMBERS CHECK  ${meta.start} .. ${meta.end}  (${meta.periodKind})  —  ${meta.scopeLabel}`,
    `${meta.ok}/${meta.checked} unified rows agree`
    + (meta.bad ? `  ·  ${meta.bad} DISAGREE` : '')
    + (meta.badKnown ? `  ·  ${meta.badKnown} known to differ (expected)` : ''),
    '',
    'REFERENCE — the shared rules, computed once',
    `  Achieved             ${money(reference.achieved)}`
    + `   (gross ${money(reference.achievedGross)} − returns ${money(reference.returns)},`
    + ` ${reference.dealCount} invoices)`,
    `  Target               ${money(reference.target)}`,
    `  Gap to target        ${money(reference.gap)}`,
    `  Funnel, this month   ${money(reference.funnelNow)}   (undated ${money(reference.funnelNowUndated)})`,
    `  Funnel, this period  ${money(reference.funnelWindow)}   (undated ${money(reference.funnelWindowUndated)})`,
    `  Conversion (3m)      ${pct(reference.conversion3m)}`
    + `   (${reference.conversionWon3m}/${reference.conversionTotal3m} created,`
    + ` ${reference.importedExcluded} imported excluded)`,
    `  Funnel conv. (3m)    ${pct(reference.pipelineConversion3m)}   information only`,
    `  Won, not invoiced    ${money(reference.wniTotal)}   (${reference.wniCount} deals)`,
  ];
  if (reference.annualTarget !== null && reference.annualTarget !== undefined) {
    lines.push(
      `  Annual allocation    ${money(reference.annualTarget)}`,
      `  Monthly assigned     ${money(reference.target)}`,
      `  Not yet assigned     ${money(reference.unassignedAnnual)}`,
    );
  }
  lines.push('');

  groups.forEach((g) => {
    lines.push(`${g.screen}   [${g.fn}]`);
    g.rows.forEach((r) => {
      let mark = '--';
      if (r.status === 'ok') mark = 'OK';
      else if (r.status === 'bad') mark = r.knownToDiffer ? 'X*' : 'XX';
      let line = `  ${mark}  ${r.label.padEnd(54).slice(0, 54)} ${fmt(r).padStart(14)}`;
      if (r.expected !== null) {
        line += `   ref ${fmtExp(r).padStart(14)}`;
        if (r.status === 'bad') {
          line += `   diff ${r.kind === 'pct' ? `${n(r.diff).toFixed(1)}pp` : money(r.diff)}`;
        }
      }
      lines.push(line);
      if (r.note) lines.push(`         note: ${r.note}`);
    });
    lines.push('');
  });

  lines.push(
    `Scope: ${meta.achieverCount} achievers, ${meta.contributorCount} contributors`
    + `${meta.ownerIdCount === null ? '' : `, ${meta.ownerIdCount} people in scope`}`
    + `  ·  ${meta.dealsRead} deals read  ·  run ${meta.ranAt}`,
  );
  if (meta.loadError) lines.push(`LOAD ERROR: ${meta.loadError}`);
  lines.push(
    'OK = agrees to 1 SAR / 0.1pp.   XX = disagrees.   X* = known to differ, not yet unified.',
    '-- = nothing to compare it against: a reference figure, or a count shown for context.',
  );
  return lines.join('\n');
}

