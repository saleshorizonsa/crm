// ─────────────────────────────────────────────────────────────────────────────
// PLANNING PAGE ONLY — the Sales Manager's summary formulas.
//
// This file exists BESIDE utils/planningCalculations.js and deliberately does
// NOT change it. The shared file defines Required Plan as raw Target ÷ win rate,
// netted against next month's Future Orders carry-in, and the Coverage Console,
// the dashboards and the KPI strip all depend on that definition. The Planning
// page now wants a different chain:
//
//   Remaining Target            = Target − Achieved (this period), floor 0
//   Required Plan               = Remaining Target ÷ 3-month win rate
//                                (NO carry-in netting — deliberate difference)
//   Available Planning Coverage = untransferred plan value + open funnel value,
//                                both RAW and UNWEIGHTED (deliberately NOT
//                                computeCoverage(), which weights by win rate)
//   Planned Gap                 = max(0, Required Plan − Available Coverage)
//   Planning Coverage %         = Available Coverage ÷ Required Plan × 100
//
// Every primitive underneath is imported from the shared file, so Achieved, the
// win rate and the target-row reading stay one definition app-wide. Only the
// arithmetic on top is local.
// ─────────────────────────────────────────────────────────────────────────────
import { supabase } from 'lib/supabase';
import { fetchAllRows } from 'utils/fetchAllRows';
import {
  fetchContributors,
  fetchMonthlyTargets,
  targetPerPerson,
  computeWinRate,
  computeRequiredRaw,
  fetchAchieved,
  fetchAchievedOnlyUsers,
  computeAnnualTarget,
  computeAnnualAllocation,
} from './planningCalculations';
// The active/inactive rule for TOTALS — company includes everyone, a narrowed
// scope is active-only (CEO decision 2026-10-07).
import { totalsScopeOpts, activeIdsFrom } from './achieverScope';
// THE funnel — one definition, undated open deals included.
import { fetchOpenFunnel } from './openFunnel';
// "Is the selected range a whole calendar year?" — the same detector the
// dashboards compare periods with.
import { wholePeriodOf } from './dashboardDateUtils';
// "Converted" means status converted AND the deal still there — one rule.
import { isConvertedWithDeal } from './planningDrill';
// A plan of one division (session 43): the shared target/plan-item rule.
import { rowInDivision } from './divisionMembership';

/**
 * Product groups are free text typed into the opportunity form, so the same
 * group arrives as "PVC PIPE AND FITTING", "pvc pipe and fitting" and
 * "PVC pipe and Fitting". Collapsing case and runs of whitespace merges those
 * into one bucket.
 *
 * It does NOT map synonyms: "PVC PIPE" and "PVC PIPE AND FITTING" stay separate,
 * and the typo "PVC PIPE AND FITTINF" stays its own bucket rather than being
 * guessed into the right one. Inventing that mapping would quietly move money
 * between groups; the typos belong in a data clean-up instead.
 *
 * NOTE on the source: products.material_group was the intended canonical list,
 * but it holds ERP SKU codes (USHT, SPIP, UPFT, PVC COMPO) and ZERO of them
 * match anything typed on an opportunity — verified against live data. So the
 * options come from the opportunities in scope, normalised as above.
 */
export const normalizeGroup = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

/** True when a row's free-text group belongs to the selected bucket. */
export const matchesGroup = (rowGroup, selected) =>
  !selected || normalizeGroup(rowGroup) === normalizeGroup(selected);

/**
 * The Product Group options for the filter, newest spelling wins as the label.
 *
 * @returns {Promise<Array<{value:string,label:string,count:number,variants:string[]}>>}
 *          value is the normalised key to filter by; label is a real spelling
 *          from the data so the dropdown reads the way the team writes it.
 */
export async function fetchProductGroups({ companyId, ownerIds = null }) {
  if (!companyId) return [];
  // Paged (G6): every plan item with a group, past the 1,000 rows one request returns.
  const { data, error } = await fetchAllRows(() => {
    let q = supabase
      .from('opportunities')
      .select('material_group, owner_id', { count: 'exact' })
      .eq('company_id', companyId)
      .not('material_group', 'is', null);
    if (Array.isArray(ownerIds) && ownerIds.length) q = q.in('owner_id', ownerIds);
    return q;
  });
  if (error) { console.error('fetchProductGroups:', error); return []; }

  const buckets = new Map();
  (data || []).forEach((row) => {
    const key = normalizeGroup(row.material_group);
    if (!key) return;
    if (!buckets.has(key)) buckets.set(key, { value: key, label: String(row.material_group).trim(), count: 0, variants: [] });
    const b = buckets.get(key);
    b.count += 1;
    const raw = String(row.material_group).trim();
    if (!b.variants.includes(raw)) b.variants.push(raw);
  });

  return [...buckets.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * Untransferred plan value: OPEN opportunities whose expected_month falls in the
 * selected period. "Untransferred" is what status='open' already means — once an
 * opportunity becomes a deal it is 'converted', and once it is pushed out it is
 * 'moved_to_future'.
 *
 * Exported because it is the OPEN half of plan_submissions.total_planned: that
 * column is fetchSubmissionPlanned below — this plus the items already converted
 * into a live deal (submission gate only, CEO 2026-10-11). Anything that rewrites
 * the column calls that function rather than re-deriving the rule (status, month
 * bounds, the free-text group match) and drifting.
 */
/**
 * The Current Sales Plan tab's "Total Planned", from rows already in hand.
 *
 * OPEN rows only, which is what the rest of the app means by "planned":
 * fetchPlannedOpen below and the KPI strip's Planned filter status = 'open'.
 * (The submission gate and total_planned also count converted-with-deal items;
 * see fetchSubmissionPlanned — that is the one exception.) A converted
 * opportunity is already in the funnel as the deal it became, and a
 * moved_to_future row belongs to a later month.
 *
 * Exported so the tab and the numbers-check page agree by construction.
 */
export function openPlanTotal(rows) {
  const open = (rows || []).filter((o) => (o?.status || 'open') === 'open');
  return {
    total: open.reduce((s, o) => s + (parseFloat(o.planned_amount) || 0), 0),
    count: open.length,
    rows: open,
  };
}

// divisionId (session 43): only plan items of that division (their own
// division_id). Omitted, the read is exactly as before.
export async function fetchPlannedOpen({ companyId, ownerIds, start, end, productGroup, divisionId = null }) {
  if (!companyId || !ownerIds?.length) return { total: 0, untagged: 0, rows: [] };
  let qOpen = supabase
    .from('opportunities')
    // The columns the figure needs, plus the ones the row needs to be WORTH
    // opening: which customer, which month, and the deal it became. Session 13
    // opens these cards, and a total with no rows behind it cannot be checked
    // against anything.
    .select('id, owner_id, planned_amount, material_group, customer_name, contact_id, status, expected_month, deal_id, created_at')
    .eq('company_id', companyId)
    .eq('status', 'open')
    .in('owner_id', ownerIds)
    .gte('expected_month', start)
    .lte('expected_month', end);
  if (divisionId) qOpen = qOpen.eq('division_id', divisionId);
  const { data, error } = await qOpen;
  // `failed` matters as much as the zero. A swallowed error here returns a
  // total of 0, which is indistinguishable from "nothing planned" — that is how
  // a plan came to be filed with total_planned 0.00 against a real pipeline.
  if (error) { console.error('fetchPlannedOpen:', error); return { total: 0, untagged: 0, rows: [], failed: true }; }

  let total = 0;
  let untagged = 0;
  const counted = [];
  (data || []).forEach((row) => {
    const amt = parseFloat(row.planned_amount) || 0;
    if (!row.material_group) untagged += amt;
    if (matchesGroup(row.material_group, productGroup)) { total += amt; counted.push(row); }
  });
  // `rows` is exactly what `total` is the sum of — the same filter, not a
  // second one — so a panel built from them cannot disagree with the card.
  return { total, untagged, rows: counted };
}

/**
 * WHAT A PLAN SUBMISSION COUNTS AS PLANNED — open items PLUS the ones already
 * converted into a live deal, for one owner's month.
 *
 * FOR THE SUBMISSION GATE ONLY (CEO, 2026-10-11): the gate, the submit bar's
 * shortfall, the pre-submit re-check, plan_submissions.total_planned and its
 * resync. Planned, Planning coverage, Required plan and Planned gap stay on
 * fetchPlannedOpen and are NOT this.
 *
 * Open-only made the gate unreachable for anyone who worked his plan before
 * filing it: every item converted came off "planned". Mohamed Kamal's October
 * read "Add 963,000 more (target 2,050,000, planned 1,087,000)" while 3 of his
 * October items, 643,650, were already live deals — 319,350 short, not 963,000.
 *
 * Converted is isConvertedWithDeal, the board's and Plan accuracy's rule: an
 * item whose deal has gone (DEAL MISSING) does not count toward the gate.
 * No product group: a submission is the whole month's plan.
 */
// divisionId (session 43): the plan of one division — its items only.
export async function fetchSubmissionPlanned({ companyId, ownerIds, start, end, divisionId = null }) {
  const empty = { total: 0, open: 0, converted: 0, convertedCount: 0 };
  if (!companyId || !ownerIds?.length) return empty;
  let qConv = supabase
    .from('opportunities')
    .select('planned_amount, status, deal_id')
    .eq('company_id', companyId)
    .eq('status', 'converted')
    .in('owner_id', ownerIds)
    .gte('expected_month', start)
    .lte('expected_month', end);
  if (divisionId) qConv = qConv.eq('division_id', divisionId);
  const [open, conv] = await Promise.all([
    divisionId
      ? fetchPlannedOpen({ companyId, ownerIds, start, end, productGroup: null, divisionId })
      : fetchPlannedOpen({ companyId, ownerIds, start, end, productGroup: null }),
    qConv,
  ]);
  // Either read failing makes the whole figure unknown, never a smaller one.
  if (open.failed || conv.error) {
    if (conv.error) console.error('fetchSubmissionPlanned:', conv.error);
    return { ...empty, failed: true };
  }
  const withDeal = (conv.data || []).filter(isConvertedWithDeal);
  const converted = withDeal.reduce((s, o) => s + (parseFloat(o.planned_amount) || 0), 0);
  return {
    total: open.total + converted,
    open: open.total,
    converted,
    convertedCount: withDeal.length,
  };
}

/**
 * ONE DIVISION'S PLAN FIGURES for one person's month (session 43) — the gate
 * and the row of a person who files one plan per division.
 *
 *   target    that division's monthly target rows: a row's own division_id,
 *             else its assignee's primary division (rowInDivision, the rule
 *             Insights attributes targets by). No target = 0 = no minimum.
 *   planned   fetchSubmissionPlanned over that division's plan items.
 *   required  (target − that division's Achieved) ÷ the person's own
 *             conversion rate — computePlanningPageSummary's Required Plan,
 *             over one division. Achieved by the deals' and returns' own
 *             division_id; the rate is the person's (the same rate his whole
 *             plan uses).
 */
export async function computeDivisionPlanFigures({
  companyId, ownerId, primaryDivisionId = null, divisionId, start, end,
}) {
  const ids = [ownerId];
  const [targetRows, achievedRes, planned, rate] = await Promise.all([
    fetchMonthlyTargets({ companyId, contributorIds: ids, start, end, withDivision: true }),
    fetchAchieved({ companyId, contributorIds: ids, start, end, divisionId }),
    fetchSubmissionPlanned({ companyId, ownerIds: ids, start, end, divisionId }),
    computeWinRate({ companyId, ownerIds: ids, withFallback: true, contributorIds: ids }),
  ]);
  const inDivision = rowInDivision(divisionId, {
    primaryByUser: { [ownerId]: primaryDivisionId }, ownerKey: 'assigned_to', ownerFallback: true,
  });
  const target = Object.values(targetPerPerson((targetRows || []).filter(inDivision))).reduce((s, v) => s + v, 0);
  const achieved = achievedRes.total || 0;
  const remainingTarget = Math.max(0, target - achieved);
  const winRatePct = rate.winRatePct;
  return {
    target,
    achieved,
    winRatePct,
    requiredPlan: remainingTarget > 0 ? computeRequiredRaw({ target: remainingTarget, winRatePct }) : 0,
    planned: planned.total,
    plannedConverted: planned.converted,
    loaded: true,
    failed: !!planned.failed,
  };
}

/**
 * PLAN ITEMS THAT HAVE BEEN WORKED — converted to a deal, or moved to a later
 * month.
 *
 * FOR DISPLAY ONLY, and deliberately not part of any figure this file
 * returns. A converted item IS a deal: it is already counted in the open
 * funnel beside it and in Achieved once invoiced, so adding it to "planned"
 * would count the same work twice. "Planned = open items only" stays exactly
 * as it was.
 *
 * It is read because the absence of it was misleading. Mohamed Hussein's
 * October showed Planned 0 against a Required Plan of 693,096 — reading as a
 * man who never planned — while 29 of his plan items, worth 299,155, had
 * already become deals and 8 more had been moved to a later month. The board
 * and the coverage panel now say so.
 */
async function fetchPlanWorked({ companyId, ownerIds, start, end }) {
  if (!companyId || !ownerIds?.length) return [];
  const { data, error } = await supabase
    .from('opportunities')
    .select('id, owner_id, planned_amount, material_group, customer_name, contact_id, status, expected_month, deal_id')
    .eq('company_id', companyId)
    .in('owner_id', ownerIds)
    .in('status', ['converted', 'moved_to_future'])
    .gte('expected_month', start)
    .lte('expected_month', end);
  if (error) {
    console.error('fetchPlanWorked:', error);
    return [];
  }
  return data || [];
}

/**
 * Open funnel value for the selected period — THE shared definition.
 *
 * This file used to carry its own copy, and the copy bounded the query by
 * expected_close_date, which silently dropped every open deal that has no
 * expected close date: 13 deals worth 123,540.34 for JASCO PVC, about 6% of
 * the funnel. utils/openFunnel.js counts those (INCLUDE_UNDATED) and reports
 * them separately, and the KPI strip, the Coverage Console and Insights all
 * read it — so Planning's funnel disagreed with every other screen's for the
 * same person and the same month. The rule now lives in exactly one file.
 *
 * Product group: a deal carries no group of its own (there is no such column
 * on deals, and deal_products points at products.material_group, a disjoint
 * SKU-code vocabulary). The only group a deal can honestly be attributed to is
 * the one on the opportunity it came from. Deals with no such link are
 * UNTAGGED: counted when no group is selected, excluded when one is, and
 * their value is returned separately so the screen can say what it left out.
 */
async function fetchFunnelForPeriod({ companyId, scopeIds, start, end, productGroup }) {
  if (!companyId || !scopeIds?.length) return { total: 0, untagged: 0 };

  const funnel = await fetchOpenFunnel({ companyId, scopeIds, start, end });
  const rows = funnel.rows || [];
  const amountOf = (d) => parseFloat(d.amount) || 0;

  // No group selected: the shared total already is the answer.
  if (!productGroup) {
    return {
      total: funnel.total, untagged: 0, failed: funnel.failed,
      undated: funnel.undated, dealCount: funnel.dealCount, rows,
    };
  }

  const ids = rows.map((d) => d.id);
  const groupByDeal = new Map();
  if (ids.length) {
    const { data: opps } = await supabase
      .from('opportunities')
      .select('deal_id, material_group')
      .eq('company_id', companyId)
      .in('deal_id', ids)
      .not('material_group', 'is', null);
    (opps || []).forEach((o) => { if (o.deal_id) groupByDeal.set(o.deal_id, o.material_group); });
  }

  let total = 0;
  let untagged = 0;
  const counted = [];
  rows.forEach((d) => {
    const g = groupByDeal.get(d.id);
    if (!g) { untagged += amountOf(d); return; }
    if (matchesGroup(g, productGroup)) { total += amountOf(d); counted.push(d); }
  });
  return {
    total, untagged, failed: funnel.failed,
    undated: funnel.undated, dealCount: counted.length, rows: counted,
  };
}

/**
 * The Planning page's five summary cards, for one period + one owner scope +
 * one optional product group.
 *
 * Owner scope is resolved to the people whose numbers may be counted, the same
 * way the rest of the app resolves it: contributors (active salesmen and
 * supervisors) PLUS any active user flagged users.is_contributor — a manager who
 * sells himself. Without the flagged half, filtering to such a manager would
 * show Target 0 and every card would read zero for someone who genuinely holds a
 * target. When exactly one person is selected and the narrowing would leave
 * nobody, that person is used: choosing a single name means that person, not
 * "nobody".
 *
 * Win rate stays contributor-only, matching the shared primitive everywhere else.
 *
 * @param {object}   p
 * @param {string}   p.companyId
 * @param {string[]|null} p.ownerIds  null = whole company
 * @param {string}   p.start  yyyy-MM-dd, first day of the selected period
 * @param {string}   p.end    yyyy-MM-dd, last day of the selected period
 * @param {string|null} p.productGroup  normalised group key, or null for all
 */
export async function computePlanningPageSummary({
  companyId, ownerIds = null, start, end, productGroup = null,
}) {
  const empty = {
    target: 0, achieved: 0, remainingTarget: 0,
    attainmentPct: null,
    winRatePct: 0, winRateIsDefault: true,
    requiredPlan: 0,
    plannedOpen: 0, openFunnel: 0, availableCoverage: 0,
    plannedGap: 0, coveragePct: null,
    hasTargetRows: false, untaggedPlanned: 0, untaggedFunnel: 0,
    annualTarget: null, unassignedAnnual: 0, annualYear: null,
    annualAssigned: 0, annualMonthsLeft: 0, annualPerMonthNeeded: null,
    pipelineConversion3m: null, pipelineTotal3m: 0, importedExcluded: 0,
    scopeIds: [], contributorIds: [],
  };
  if (!companyId || !start || !end) return empty;

  // COMPANY scope includes everyone, a narrowed scope is active-only — the one
  // rule, from utils/achieverScope.js, applied to BOTH reads so Achieved and
  // Target can never be measured over different people. September 2026 read
  // 103% attainment when only the targets of departed staff were dropped.
  const totalsOpts = totalsScopeOpts(ownerIds);
  const [contributors, flagged] = await Promise.all([
    fetchContributors({ companyId, ownerIds, ...totalsOpts }),
    fetchAchievedOnlyUsers({ companyId, ownerIds, ...totalsOpts }),
  ]);
  const contributorIds = contributors.map((c) => c.id);
  let scopeIds = [...new Set([...contributorIds, ...flagged.map((u) => u.id)])];
  // FORWARD-LOOKING FIGURES ARE ACTIVE-ONLY at every scope (CEO decision
  // 2026-10-07): Planned and the open funnel below use this, Target and
  // Achieved above use the full scope. See utils/achieverScope.js.
  const forwardScopeIds = activeIdsFrom(scopeIds, [...contributors, ...flagged]);
  if (!scopeIds.length) {
    if (Array.isArray(ownerIds) && ownerIds.length === 1) scopeIds = [...ownerIds];
    else return empty;
  }

  // ── Target: ACTIVE MONTHLY rows overlapping the period, per the shared rule.
  // fetchMonthlyTargets filters period_type='monthly', which is what keeps a
  // manager's YEARLY roll-up row (Kamal's 40,660,779) out of a monthly sum.
  const targetRows = await fetchMonthlyTargets({
    companyId, contributorIds: scopeIds, start, end,
  });
  const target = Object.values(targetPerPerson(targetRows)).reduce((s, v) => s + v, 0);

  // ── Achieved: the one strict definition — won AND invoiced, by invoice_date.
  // The whole result, not just the total: `deals` is the invoices behind
  // Achieved and `returnRows` the credit notes netted off it, which is what
  // the Target/Achieved card opens onto.
  const achievedRes = await fetchAchieved({
    companyId, contributorIds: scopeIds, start, end,
  });
  const achieved = achievedRes.total;

  // Every contributor-flagged person in scope counts here in full, including a
  // manager whose only target row is yearly. His invoiced revenue lands in
  // Achieved while his yearly allocation is never spread into the monthly
  // Target, so attainment can read above 100% — an accepted consequence of
  // measuring him like any other flagged manager (business decision, 2026-09-28).
  const remainingTarget = Math.max(0, target - achieved);

  const {
    winRatePct, isDefault, source: winRateSource = 'own', sourceNote: winRateNote = '',
    pipelineConversion3m = null, pipelineTotal3m = 0, importedExcluded = 0,
  } = await computeWinRate({
    companyId, ownerIds, withFallback: true,
    // scopeIds, always: it is contributors PLUS flagged users, which is exactly
    // the achiever scope conversion is now measured over (decision D4, 2026-10-05 — see utils/winRate3m.js). The old
    // `contributorIds.length ? contributorIds : scopeIds` meant a flagged
    // manager viewed on his own got the achiever scope (92.3%) while the same
    // man inside a team got a rate his deals were excluded from.
    contributorIds: scopeIds,
  });

  // ── ANNUAL VIEW (CEO decision D3, 2026-10-05) ────────────────────────────
  // A whole year gets THREE target figures side by side instead of one:
  //   annualTarget      what management set for the year (the yearly rows)
  //   target            the sum of the MONTHLY rows actually assigned
  //   unassignedAnnual  the difference — allocation nobody is carrying yet
  // Showing only the monthly sum hid 27.8M of unassigned allocation; showing
  // only the annual figure measured people against a number they were never
  // given. Required Plan stays on the MONTHLY basis (it is what the team is
  // accountable for), and the screen labels it so.
  const whole = wholePeriodOf(start, end);
  // ONE function for the annual allocation — computeAnnualAllocation in
  // planningCalculations.js — shared with the target-assignment banner, so the
  // subtraction "annual − assigned" exists once instead of twice.
  //
  // THE SCOPE IS NOT SHARED, AND THE TWO FIGURES CURRENTLY DIFFER.
  // This page passes its own scopeIds: the viewer's ACTIVE achievers. The
  // banner resolves a manager's whole subtree INCLUDING people who have left
  // (CEO decision 2026-10-07, which applies to annual figures). On JASCO PVC
  // 2026 that is:
  //
  //   this page, "Not yet assigned"      27,852,189   (assigned 12,808,590)
  //   the banner, "remaining"            15,292,646   (assigned 25,368,133)
  //
  // a difference of 12,559,543 — the monthly rows of Shaikh Osman Shoukat and
  // Mueataz Mohammed Ahmed. BOTH PASS /numbers-check, because each is compared
  // against a reference built on its own scope, which is precisely why this is
  // written down here rather than left to be discovered.
  //
  // Bringing this page onto the everyone scope is part of the general rule the
  // CEO asked to approve separately (company and annual figures include
  // everyone; person and team figures stay active-only). It is deliberately NOT
  // done here: it would also move Achieved and the conversion rate on this
  // page, which is a wider change than one subtraction.
  const alloc = whole?.kind === 'year'
    ? await computeAnnualAllocation({
      companyId, ownerIds: scopeIds, year: whole.year,
    })
    : null;
  const annualTarget = alloc && alloc.annual > 0 ? alloc.annual : null;
  // Clamped at zero, as this screen has always shown it: "not yet assigned"
  // cannot be negative, and over-allocation is reported by the banner on the
  // screen that causes it, not here.
  const unassignedAnnual = annualTarget ? Math.max(0, alloc.remaining) : 0;

  // Required Plan over what is STILL missing, not over the whole target, and
  // with no Future Orders netting — both deliberate departures from the shared
  // computePlanningSummary(), which other screens keep using unchanged.
  const requiredPlan = remainingTarget > 0
    ? computeRequiredRaw({ target: remainingTarget, winRatePct })
    : 0;

  const [planned, funnel, planWorked] = await Promise.all([
    fetchPlannedOpen({ companyId, ownerIds: forwardScopeIds, start, end, productGroup }),
    fetchFunnelForPeriod({ companyId, scopeIds: forwardScopeIds, start, end, productGroup }),
    // Display only. Enters no figure below — see fetchPlanWorked.
    fetchPlanWorked({ companyId, ownerIds: forwardScopeIds, start, end }),
  ]);

  const availableCoverage = planned.total + funnel.total;
  const plannedGap = Math.max(0, requiredPlan - availableCoverage);

  // Required Plan 0 means nothing is being asked for, so coverage is not a
  // ratio — null, rendered as "Fully covered"/"—" rather than Infinity or NaN.
  const coveragePct = requiredPlan > 0 ? (availableCoverage / requiredPlan) * 100 : null;

  return {
    /**
     * THE ROWS BEHIND THE CARDS (Session 13).
     *
     * Every one of these was already read to produce a figure above; none is
     * fetched again and none is recomputed. A card that can be opened has to
     * show the same rows its own total was summed from, or the panel and the
     * card are two different measurements with one name.
     */
    drill: {
      invoicedRows: achievedRes.deals || [],
      invoicedPerPerson: achievedRes.perPerson || {},
      returnRows: achievedRes.returnRows || [],
      planRows: planned.rows || [],
      // Converted and moved-on items. In the panel, in no total.
      planRowsWorked: planWorked,
      funnelRows: funnel.rows || [],
      scopeIds,
      forwardScopeIds,
      winRatePct,
      requiredPlan,
      targetRows,
    },
    target,
    achieved,
    attainmentPct: target > 0 ? (achieved / target) * 100 : null,
    remainingTarget,
    winRatePct, winRateIsDefault: isDefault,
    // Which rate it is when not his own (session 24): division, company or
    // assumed 50% — shown beside the figure, never silently.
    winRateSource, winRateNote,
    requiredPlan,
    plannedOpen: planned.total,
    openFunnel: funnel.total,
    availableCoverage,
    plannedGap,
    coveragePct,
    hasTargetRows: targetRows.length > 0,
    untaggedPlanned: planned.untagged,
    untaggedFunnel: funnel.untagged,
    // Annual view (null outside it), so the screen can show the allocation,
    // what is assigned and what is not, side by side.
    annualTarget,
    unassignedAnnual,
    annualYear: whole?.kind === 'year' ? whole.year : null,
    // From the same helper, so the annual view can say what is left AND how
    // many months are left to put it in — the question a director asks
    // immediately after seeing 27.8M unassigned.
    annualAssigned: alloc ? alloc.assigned : 0,
    annualMonthsLeft: alloc ? alloc.monthsLeft : 0,
    annualPerMonthNeeded: alloc ? alloc.perMonthNeeded : null,
    // Information only — never used in a calculation here or anywhere.
    pipelineConversion3m,
    pipelineTotal3m,
    importedExcluded,
    // True when any underlying read failed. The figures are still returned, so
    // the screen can show what it has, but a caller about to WRITE them — the
    // plan submission — must refuse: a partial failure looks exactly like an
    // empty plan, and "0 planned" is not a safe thing to record by accident.
    partialFailure: !!(planned.failed || funnel.failed),
    scopeIds, contributorIds,
  };
}
