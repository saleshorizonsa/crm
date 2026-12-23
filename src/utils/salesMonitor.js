import {
  calcDivisionMetrics,
  groupByDivision,
  divisionRowOwners,
  COMPANY_SCOPE_ROLES,
  UNASSIGNED,
  PACING_TOLERANCE,
} from 'utils/salesDivisionMetrics';
import {
  isAchievedDeal,
  achievedAmount,
  targetRowValue,
  wonNotInvoicedExceptions,
  returnAmount,
} from 'utils/planningCalculations';
import {
  contributorIdsFrom,
  achieverIdsFrom,
} from 'utils/achieverScope';
import { rowInDivision, dealInDivision, primaryDivisionByUser } from 'utils/divisionMembership';
import { stageLabel } from 'utils/stageLabels';
import { isConvertedWithDeal, isConvertedDealMissing, customerKey } from 'utils/planningDrill';
import { deadlineFor } from 'utils/planMonths';
import { planDivisionsOf, planUnitsFor, planTitle, perDivisionStatusText } from 'utils/planDivisions';
import { isSelfApproved, SELF_APPROVED } from 'utils/planSelfApproval';
import { riyadhDate, riyadhToday } from 'utils/visits';
import { parseInvoiceNumbers } from 'utils/invoiceNumber';
import {
  PLANNED_STATUSES as PLANNED_DUP_STATUSES, duplicateReasonOf, businessKeys, balanceSourceOf,
} from 'utils/planDuplicates';
import {
  THRESHOLDS, RULE_SEVERITY, RULE_GROUP, SEVERITY_ORDER,
} from 'utils/salesMonitorThresholds';
// Session 41: stage ③ Funnel, computed apart (it adds to the model, changes nothing in it).
import { computeFunnel } from 'utils/salesMonitorFunnel';
// Session 40: what a contact was for, and what a collection brought in.
import {
  purposeOf, PURPOSES, PURPOSE_LABEL,
} from 'utils/visitPurpose';

/**
 * SALES MONITOR (session 34; CEO / Director Nader, 2026-11-10).
 *
 * One page to monitor sales and take decisions: target → plan → visits →
 * result, plus an exception feed. Every card opens a DrillSheet:
 * card → division → salesman → customer → the record.
 *
 * NOTHING HERE RE-DEFINES A SHARED FIGURE.
 *   Target, Achieved (net of returns), Won not invoiced, Planned (open),
 *   Required plan and the month's funnel are calcDivisionMetrics' — the
 *   Insights function, called with Insights' rows (utils/salesMonitorData.js),
 *   so the company totals here ARE the Insights totals.
 *   Achieved is isAchievedDeal / achievedAmount; converted is
 *   isConvertedWithDeal; the plan deadline is deadlineFor; a customer is
 *   customerKey; a Riyadh date is riyadhDate; an invoice number is
 *   parseInvoiceNumbers; won-not-invoiced staleness is
 *   wonNotInvoicedExceptions.
 *
 * WHAT IS NEW, defined once, here:
 *   PLANNED (card 2)   open + converted-with-deal plan value — the submission
 *                      gate's definition (fetchSubmissionPlanned), active
 *                      owners only (forward-looking).
 *   PLAN STATUS        per person, from plan_submissions (classifyPlanStatus).
 *   FROM PLAN          the month's invoiced deals (exactly the rows Achieved
 *                      summed) whose plan item belongs to THIS month's plan;
 *                      outside plan = the rest. from + outside − returns =
 *                      Achieved. (Planning's Plan accuracy "from plan" asks a
 *                      different question — linked to ANY month's plan — and
 *                      is untouched.)
 *   PLAN OUTCOMES      Achieved / Bounced / Failed / Pending (planOutcome).
 *   VISITS             visits, calls and WhatsApps (contact reports and
 *                      activities), each with its customer and an in-plan tag.
 *   EXCEPTIONS         the rules in buildExceptions, thresholds in
 *                      utils/salesMonitorThresholds.js.
 */

/** Who may open the page. Salesmen do not (CEO, 2026-11-10). */
export const SALES_MONITOR_ROLES = ['director', 'head', 'admin', 'manager', 'supervisor'];
/** Who gets the division picker (the whole company is in their scope). */
export const MONITOR_PICKER_ROLES = COMPANY_SCOPE_ROLES;

/** What counts as a contact with a customer on this page. */
export const CONTACT_KINDS = ['visit', 'call', 'whatsapp'];
export const ACTIVITY_CONTACT_KINDS = CONTACT_KINDS;
export const CONTACT_KIND_LABEL = { visit: 'Visit', call: 'Call', whatsapp: 'WhatsApp' };
/** What came of a contact, in the month-to-date grid (23 Dec 2026). */
export const GRID_RESULTS = ['invoiced', 'deal', 'none'];
export const GRID_RESULT_LABEL = { invoiced: 'Invoiced after', deal: 'Deal in progress', none: 'No result yet' };
export const GRID_RESULT_HELP = {
  invoiced: 'A deal of this salesman for this customer was invoiced this month, on or after the contact day.',
  deal: 'No invoice yet, but this salesman has an open or won-not-invoiced deal with this customer.',
  none: 'No deal of this salesman with this customer yet (or the contact has no customer).',
};

/**
 * An activity's outcome on the contact-report scale. Contact reports already
 * say positive / neutral / negative; activities have four outcomes of their
 * own, and "needs follow-up" is neither good nor bad news.
 */
export const ACTIVITY_RESPONSE = {
  positive: 'positive', neutral: 'neutral', followup: 'neutral', not_interested: 'negative',
};

export const OUTCOME = {
  achieved: 'Achieved', bounced: 'Bounced', failed: 'Failed', pending: 'Pending',
};
export const OUTCOME_ORDER = [OUTCOME.achieved, OUTCOME.bounced, OUTCOME.failed, OUTCOME.pending];
/** One line per label, for the tooltips (CEO wording, 2026-11-10). */
export const OUTCOME_HELP = {
  [OUTCOME.achieved]: 'Invoiced in the plan month',
  [OUTCOME.bounced]: 'Moved to or closed in a later month',
  [OUTCOME.failed]: 'Lost, or never converted by month end',
  [OUTCOME.pending]: 'Month not over, not yet resolved',
};
/** The labels a month shows: Pending only while the month is not over. */
export const outcomeLabelsFor = (closed) => OUTCOME_ORDER.filter((l) => !closed || l !== OUTCOME.pending);

export const PLAN_STATUS = {
  onTime: 'submitted on time',
  late: 'submitted late',
  missing: 'not submitted',
  approved: 'approved',
  rejected: 'rejected',
  pending: 'awaiting approval',
};

export const DEPARTED_ID = '__departed__';
const DEPARTED_NAME = 'People no longer active';
/** Selling managers with no target this month: one row, so Achieved still adds up. */
export const NO_TARGET_ID = '__no_target__';
const NO_TARGET_NAME = 'Selling without a target this month';
export const NO_CUSTOMER = 'customer not recorded';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const sumBy = (rows, f) => (rows || []).reduce((s, r) => s + num(f(r)), 0);
const pct = (a, b) => (num(b) > 0 ? (num(a) / num(b)) * 100 : null);
const dayLabel = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : '—';
};
const monthLabel = (d) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(d || ''));
  return m ? MONTHS[Number(m[2]) - 1] : '—';
};
const parts = (s) => String(s).slice(0, 10).split('-').map(Number);
export function addDays(ymd, n) {
  const [y, m, d] = parts(ymd);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function daysBetween(a, b) {
  const [y1, m1, d1] = parts(a);
  const [y2, m2, d2] = parts(b);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
const weekday = (ymd) => { const [y, m, d] = parts(ymd); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
/** True on the Saudi weekend (THRESHOLDS.daysOff). */
export const isDayOff = (ymd) => THRESHOLDS.daysOff.includes(weekday(ymd));
/** The last working day on or before `ymd` (yyyy-MM-dd). */
export function lastWorkingDayOn(ymd) {
  let d = String(ymd).slice(0, 10);
  for (let i = 0; i < 7 && isDayOff(d); i += 1) d = addDays(d, -1);
  return d;
}
const RIYADH_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit', hour12: false,
});
const riyadhTime = (v) => {
  if (!v || /^\d{4}-\d{2}-\d{2}$/.test(String(v))) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : RIYADH_TIME.format(d);
};
export const riyadhHour = (now) => Number(RIYADH_TIME.format(now).slice(0, 2));
const wonDateOf = (d) => d?.closed_at || d?.stage_changed_at || null;

/* ── plan status ─────────────────────────────────────────────────────────── */

/**
 * One person's plan status for the month, from their plan_submissions row.
 *
 *   submitted   is_submitted, on time unless is_late
 *   missing     no row, or a row the deadline checker wrote (is_submitted false)
 *   approval    approved / rejected / awaiting approval — the approval queue's
 *               own column; a resubmission after a rejection resets it to
 *               pending, so "rejected" means rejected and not resubmitted.
 */
export function classifyPlanStatus(sub) {
  // REJECTED, NOT RESUBMITTED (session 36 fix). rejectPlan (utils/planApproval.js)
  // writes approval_status 'rejected' AND is_submitted false, so the plan is back
  // with its owner. It counts as not submitted AND as rejected — the earlier
  // version tested is_submitted first and so never reported a rejection at all.
  // A resubmission sets approval_status back to 'pending', is_submitted true.
  if (sub && !sub.is_submitted && sub.approval_status === 'rejected') {
    return { submitted: false, timing: PLAN_STATUS.missing, approval: PLAN_STATUS.rejected, label: 'rejected, not resubmitted' };
  }
  if (!sub || !sub.is_submitted) {
    return { submitted: false, timing: PLAN_STATUS.missing, approval: null, label: PLAN_STATUS.missing };
  }
  const timing = sub.is_late ? PLAN_STATUS.late : PLAN_STATUS.onTime;
  const approval = sub.approval_status === 'approved'
    ? PLAN_STATUS.approved
    : sub.approval_status === 'rejected' ? PLAN_STATUS.rejected : PLAN_STATUS.pending;
  // Session 44: approved by its own owner (approved_by = owner_id) reads
  // "self-approved"; it is still an approved plan in every count.
  if (isSelfApproved(sub)) return { submitted: true, timing, approval, selfApproved: true, label: `${timing} · ${SELF_APPROVED}` };
  return { submitted: true, timing, approval, label: `${timing} · ${approval}` };
}

/* ── plan outcomes ───────────────────────────────────────────────────────── */

/**
 * WHAT BECAME OF ONE PLAN ITEM — the CEO-approved labels.
 *
 *   Achieved  its deal was invoiced with invoice_date in the plan month (an
 *             invoice dated BEFORE the month also counts, and says so).
 *   Bounced   moved to a later month (status moved_to_future, or logged as a
 *             bounce in the month and now dated later), or its deal was won /
 *             invoiced only after the month ended, or is still open after it.
 *             `detail` says where it went: "→ Dec", "invoiced 1 Nov".
 *   Failed    its deal was lost, or the month ended with the item never
 *             converted (including a conversion whose deal no longer exists).
 *   Pending   the month is not over and none of the above has happened yet.
 *
 * Decided in that order: the deal first (it is the strongest evidence), then
 * the move, then the item's own status.
 *
 * @param {object}  o          an opportunities row
 * @param {object}  ctx
 * @param {object}  ctx.deal   the deal it became, or null
 * @param {boolean} ctx.closed true once the plan month has ended (Riyadh)
 * @param {string}  ctx.monthStart / ctx.monthEnd  yyyy-MM-dd
 * @param {string}  [ctx.destination]  yyyy-MM-dd of the month the work moved to
 */
export function planOutcome(o, {
  deal = null, closed = false, monthStart, monthEnd, destination = null,
}) {
  if (deal) {
    if (isAchievedDeal(deal, { start: monthStart, end: monthEnd })) {
      return { label: OUTCOME.achieved, detail: `invoiced ${dayLabel(deal.invoice_date)}`, invoicedInMonth: true };
    }
    if (isAchievedDeal(deal, {})) {
      const day = String(deal.invoice_date).slice(0, 10);
      if (day > monthEnd) return { label: OUTCOME.bounced, detail: `invoiced ${dayLabel(day)}` };
      return { label: OUTCOME.achieved, detail: `invoiced ${dayLabel(day)}, before the plan month`, invoicedInMonth: false };
    }
    if (deal.stage === 'won') {
      const won = dayLabel(riyadhDate(wonDateOf(deal)));
      return closed
        ? { label: OUTCOME.bounced, detail: `won ${won}, not invoiced yet` }
        : { label: OUTCOME.pending, detail: `won ${won}, awaiting invoice` };
    }
    if (deal.stage === 'lost') {
      const why = deal.lost_reason || deal.lost_reason_code || null;
      return { label: OUTCOME.failed, detail: why ? `lost: ${why}` : 'lost' };
    }
    return closed
      ? { label: OUTCOME.bounced, detail: `deal still open${deal.expected_close_date ? `, due ${dayLabel(deal.expected_close_date)}` : ''}` }
      : { label: OUTCOME.pending, detail: `deal open (${stageLabel(deal.stage)})` };
  }
  if (o.movedOutOfMonth || o.status === 'moved_to_future') {
    const to = destination || (o.movedOutOfMonth ? o.expected_month : null);
    return { label: OUTCOME.bounced, detail: to ? `→ ${monthLabel(to)}` : '→ a later month' };
  }
  if (isConvertedDealMissing(o)) {
    return closed
      ? { label: OUTCOME.failed, detail: 'converted, deal no longer exists' }
      : { label: OUTCOME.pending, detail: 'converted, deal no longer exists' };
  }
  return closed
    ? { label: OUTCOME.failed, detail: 'never converted' }
    : { label: OUTCOME.pending, detail: 'open, not yet converted' };
}

/* ── the model ───────────────────────────────────────────────────────────── */

/**
 * Every figure on the page, from the rows loadSalesMonitor returned.
 *
 * @param {object} raw            loadSalesMonitor()'s result
 * @param {object} opts
 * @param {string} [opts.divisionId]  the division picker; null = everything in scope
 * @param {string} [opts.visitDay]    yyyy-MM-dd; default today, or the month's last day
 */
// namedSellers (session 45, stage pages only): with a division picked, a
// selling manager who carries no target in THAT division (Mohamed Kamal in
// Export) gets his own row instead of the combined "no target" row, so the
// stage page can show him under the division with that division's figures.
// The figures are dataFor([id]) like everyone's; the rows still add up to the
// same total. Omitted, the model is exactly as before.
export function computeSalesMonitor(raw, { divisionId = null, visitDay = null, namedSellers = false } = {}) {
  const now = raw.now || new Date();
  const today = riyadhToday(now);
  const { monthStart, monthEnd } = raw;
  const closed = monthEnd < today;
  const isCurrent = monthStart <= today && today <= monthEnd;
  const cutoff = closed ? monthEnd : (isCurrent ? today : monthStart);
  const day = visitDay && visitDay >= monthStart && visitDay <= monthEnd
    ? visitDay
    : (isCurrent ? today : monthEnd);

  const users = raw.users || [];
  const userById = new Map(users.map((u) => [u.id, u]));
  const nameOf = (id) => (id === DEPARTED_ID ? DEPARTED_NAME : id === NO_TARGET_ID ? NO_TARGET_NAME : userById.get(id)?.full_name || 'Unknown');
  const isActive = (id) => userById.get(id)?.is_active !== false;
  const contactName = new Map((raw.contacts || []).map((c) => [
    c.id, c.company_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || null,
  ]).filter(([, nm]) => nm));
  const allDeals = raw.allDeals || raw.deals || [];
  const dealById = new Map([...allDeals, ...(raw.lookupDeals || [])].map((d) => [d.id, d]));
  const divisions = raw.divisions || [];
  const divName = (id) => (id === UNASSIGNED || !id ? 'Unassigned' : divisions.find((d) => d.id === id)?.name || 'Unassigned');
  const primaryByUser = primaryDivisionByUser(users);
  const knownDivision = (id) => (id && divisions.some((d) => d.id === id) ? id : UNASSIGNED);

  // ── groups, exactly as Insights forms them ──
  const allGroups = groupByDivision({
    users, divisions, scopeIds: raw.scopeIds || [],
    additionalByUser: raw.additionalByUser || {},
    rowOwners: divisionRowOwners({
      users, deals: raw.deals, returns: raw.returns, opps: raw.opps,
      futureOrders: raw.futureOrders, targets: raw.targets,
    }),
  });
  const touched = allGroups.filter((g) => (g.userIds || []).length > 0);
  const groups = touched.length ? touched : allGroups;
  const picked = divisionId ? groups.find((g) => g.id === divisionId) || null : null;
  const viewIds = picked ? picked.userIds : (raw.scopeIds || []);
  const viewSet = new Set(viewIds);
  const dataFor = (ids, extra = {}) => calcDivisionMetrics(ids, { ...raw, divisionId: picked ? picked.id : null, ...extra });

  // THE PAGE TOTAL: Insights' company figure, or its division figure.
  const metrics = picked
    ? calcDivisionMetrics(picked.userIds, { ...raw, divisionId: picked.id, divisionRow: true })
    : calcDivisionMetrics(viewIds, { ...raw, divisionId: null });

  const planInView = rowInDivision(picked?.id || null, { primaryByUser });
  const dealInView = dealInDivision(picked?.id || null);

  // ── people ──
  const viewUsers = users.filter((u) => viewSet.has(u.id));
  const activeAchievers = achieverIdsFrom(viewUsers);              // active only
  const allAchievers = achieverIdsFrom(viewUsers, { includeInactive: true });
  const contributorRoles = new Set(contributorIdsFrom(viewUsers)); // active salesmen + supervisors
  const departedAchievers = allAchievers.filter((id) => !isActive(id));
  // WHO IS A SALESMAN ON THIS PAGE (follow-up, 2026-11-10): every active
  // salesman and supervisor, plus anyone else whose target counts (a manager
  // flagged as selling, e.g. Mohamed Kamal) WHEN HE CARRIES A TARGET FOR THE
  // MONTH. Their plan items count in Planned, the outcomes and from-plan,
  // their plan status comes from plan_submissions, and they get a row.
  // The target is Insights' own per-person figure for the month.
  const targetPer = metrics.drill.targetPerPerson || {};
  // Session 43: a person who plans PER DIVISION carries a plan in each of
  // their divisions once they hold a target for the month in any of them —
  // Mohamed Kamal's Export plan exists although Export has no target. Without
  // the column, or for anyone in one division, exactly the rule above.
  const filesPerDivision = (id) => !!planDivisionsOf(userById.get(id), raw.additionalByUser || {}, raw.planDivisionColumn === true);
  const carriesTarget = (id) => num(targetPer[id]) > 0
    || (!!picked && filesPerDivision(id) && num(calcDivisionMetrics([id], { ...raw, divisionId: null }).target) > 0);
  const planPeople = activeAchievers.filter((id) => contributorRoles.has(id) || carriesTarget(id));
  const contributors = new Set(planPeople);                         // the plan-holders
  // A selling manager with NO target this month stays off the plan side. His
  // invoices still count in Achieved (Insights' rule), so they get one
  // combined row rather than vanishing from the scoreboard's sum.
  const noTargetSellers = activeAchievers.filter((id) => !contributors.has(id));
  const personIds = planPeople
    .slice()
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));

  // ── plan items of the month ──
  // Over the plan-holders, departed included — the people the scoreboard
  // lists by name — so the outcome rows add up to the card. A manager with no
  // target (selling or not) belongs to nobody on the board and is left out.
  const achieverSet = new Set([...planPeople, ...departedAchievers]);
  const planItems = (raw.planItems || [])
    .filter((o) => viewSet.has(o.owner_id) && achieverSet.has(o.owner_id))
    .filter(planInView);
  // Open plan of active people left out above — the whole of the difference
  // between this page's open Planned and Insights' (which counts every
  // active achiever's open items).
  const openLeftOut = sumBy((raw.planItems || []).filter((o) => !o.movedOutOfMonth
    && noTargetSellers.includes(o.owner_id) && (o.status || 'open') === 'open').filter(planInView), (o) => o.planned_amount);
  const inMonthItems = planItems.filter((o) => !o.movedOutOfMonth);
  const keyOf = (ownerId, row) => `${ownerId}|${customerKey(row, contactName)}`;
  const customerOf = (row) => (row?.contact_id && contactName.get(row.contact_id)) || row?.customer_name || row?.title || '—';
  const futurePushes = raw.futurePushes || [];
  const destinationOf = (o) => {
    const linked = futurePushes.filter((f) => f.opportunity_id === o.id);
    const pool = linked.length ? linked : futurePushes.filter((f) => f.owner_id === o.owner_id
      && keyOf(f.owner_id, f) === keyOf(o.owner_id, o));
    if (!pool.length) return null;
    return pool.map((f) => f.expected_month).sort()[0];
  };

  const itemRows = planItems.map((o) => {
    const deal = o.deal_id ? dealById.get(o.deal_id) || null : null;
    const out = planOutcome(o, {
      deal, closed, monthStart, monthEnd, destination: o.status === 'moved_to_future' || o.movedOutOfMonth ? destinationOf(o) : null,
    });
    const invoiced = out.label === OUTCOME.achieved && deal ? achievedAmount(deal) : 0;
    return {
      oppId: o.id,
      dealId: deal?.id || null,
      ownerId: o.owner_id,
      person: nameOf(o.owner_id),
      divisionId: knownDivision(o.division_id),
      customer: customerOf(o),
      customerKey: keyOf(o.owner_id, o),
      planned: num(o.planned_amount),
      status: o.status || 'open',
      outcome: out.label,
      detail: out.detail,
      invoiced,
      invoicedInMonth: !!out.invoicedInMonth,
      bounces: num(o.bounce_count),
      expectedMonth: o.expected_month,
      movedOutOfMonth: !!o.movedOutOfMonth,
      deal,
      item: o,
    };
  });
  const outcomeOfItem = new Map(itemRows.map((r) => [r.oppId, r]));

  // CARD 2 rows ("Plan now"): open + converted-with-deal, in the month, over
  // the ACTIVE plan-holders. Insights' Planned counts open items of every
  // active achiever; the two differ by converted-with-deal items and by
  // `openLeftOut` (selling managers with no target this month).
  const forwardSet = new Set(planPeople);
  const plannedRows = itemRows.filter((r) => !r.movedOutOfMonth && forwardSet.has(r.ownerId)
    && (r.status === 'open' || isConvertedWithDeal(r.item)));

  // Plan customers (open or converted this month), for the in-plan tag.
  const planCustomers = new Map();
  itemRows.filter((r) => !r.movedOutOfMonth && (r.status === 'open' || r.status === 'converted'))
    .forEach((r) => {
      if (!planCustomers.has(r.customerKey)) {
        planCustomers.set(r.customerKey, {
          key: r.customerKey, ownerId: r.ownerId, customer: r.customer, planned: 0, items: [], firstPlanned: null,
        });
      }
      const g = planCustomers.get(r.customerKey);
      g.planned += r.planned;
      g.items.push(r);
      const created = riyadhDate(r.item.created_at) || monthStart;
      if (!g.firstPlanned || created < g.firstPlanned) g.firstPlanned = created;
    });

  // ── contacts: visits, calls, WhatsApps ──
  const contactRows = [
    ...(raw.contactReports || []).map((r) => {
      const deal = r.deal_id ? dealById.get(r.deal_id) || null : null;
      const customerId = r.contact_id || deal?.contact_id || null;
      return {
        id: `cr:${r.id}`, source: 'contact report', kind: r.contact_type, ownerId: r.owner_id,
        date: riyadhDate(r.contact_date),
        time: riyadhDate(r.created_at) === riyadhDate(r.contact_date) ? riyadhTime(r.created_at) : null,
        customerId, dealId: deal?.id || r.deal_id || null, dealTitle: deal?.title || null,
        response: r.customer_response || null,
        nextAction: r.next_action || null,
        notes: r.notes || null,
        viaReportContact: !!r.contact_id,
        // For the read-only Visit sheet.
        durationMinutes: r.duration_minutes ?? null,
        followUp: r.follow_up_date || null,
        rawOutcome: null,
        audited: r.is_audited === true,
        auditedBy: r.audited_by || null,
        auditedAt: r.audited_at || null,
        auditNotes: r.audit_notes || null,
        purpose: purposeOf(r),
        deal,
      };
    }),
    ...(raw.activities || []).map((a) => {
      const deal = a.deal_id ? dealById.get(a.deal_id) || null : null;
      const ownerId = viewSet.has(a.owner_id) || (raw.scopeIds || []).includes(a.owner_id) ? a.owner_id : a.user_id;
      const when = a.completed_at || a.due_date || a.created_at;
      return {
        id: `ac:${a.id}`, source: 'activity', kind: a.type, ownerId,
        date: riyadhDate(when), time: riyadhTime(when),
        customerId: a.contact_id || deal?.contact_id || null,
        dealId: deal?.id || a.deal_id || null, dealTitle: deal?.title || null,
        response: ACTIVITY_RESPONSE[a.outcome] || null,
        nextAction: a.next_action || null,
        notes: a.description || null,
        viaReportContact: false,
        durationMinutes: a.duration_minutes ?? null,
        followUp: a.next_action_date || null,
        // The activity's own outcome, shown beside the mapped response.
        rawOutcome: a.outcome || null,
        // Activities have no audit; null, not false, so the sheet can say so.
        audited: null,
        auditedBy: null,
        auditedAt: null,
        auditNotes: null,
        purpose: purposeOf(a),
        deal,
      };
    }),
  ].filter((c) => c.date && viewSet.has(c.ownerId) && c.date <= monthEnd)
    .map((c) => {
      const known = !!(c.customerId || c.dealTitle);
      const customer = (c.customerId && contactName.get(c.customerId)) || c.dealTitle || NO_CUSTOMER;
      const key = known ? keyOf(c.ownerId, { contact_id: c.customerId, title: c.dealTitle }) : null;
      const plan = key ? planCustomers.get(key) || null : null;
      return {
        ...c,
        person: nameOf(c.ownerId),
        customer,
        customerKnown: known,
        customerKey: key,
        inPlan: !!plan,
        planValue: plan ? plan.planned : 0,
        planOutcome: plan ? [...new Set(plan.items.map((i) => i.outcome))].join(' / ') : null,
        kindLabel: CONTACT_KIND_LABEL[c.kind] || c.kind,
      };
    })
    .sort((a, b) => (b.date.localeCompare(a.date)) || String(b.time || '').localeCompare(String(a.time || '')));

  const inMonth = (c) => c.date >= monthStart && c.date <= cutoff;
  const mtdContacts = contactRows.filter(inMonth);
  const dayContacts = contactRows.filter((c) => c.date === day);
  const visitPeople = personIds.filter((id) => contributors.has(id));
  const lastContactOf = new Map();
  contactRows.forEach((c) => {
    if (!lastContactOf.has(c.ownerId) || c.date > lastContactOf.get(c.ownerId)) lastContactOf.set(c.ownerId, c.date);
  });
  const responses = (rows) => ({
    positive: rows.filter((c) => c.response === 'positive').length,
    neutral: rows.filter((c) => c.response === 'neutral').length,
    negative: rows.filter((c) => c.response === 'negative').length,
    none: rows.filter((c) => !c.response).length,
  });
  const visitSummary = (rows) => ({
    count: rows.length,
    inPlan: rows.filter((c) => c.inPlan).length,
    inPlanPct: pct(rows.filter((c) => c.inPlan).length, rows.length),
    responses: responses(rows),
    noCustomer: rows.filter((c) => !c.customerKnown).length,
    // Session 40: by purpose (an old contact, with none, is Sales). Read only
    // when the column exists (purposeColumns). No amount (session 40a).
    byPurpose: Object.fromEntries(PURPOSES.map((p) => [p.id, rows.filter((c) => c.purpose === p.id).length])),
  });

  // Planned customers contacted (MTD) vs not.
  const planCustomerRows = [...planCustomers.values()]
    .filter((g) => isActive(g.ownerId))
    .map((g) => {
      const touches = contactRows.filter((c) => c.customerKey === g.key && c.date <= cutoff);
      const inMonthTouches = touches.filter(inMonth);
      const last = touches.length ? touches.map((c) => c.date).sort().pop() : null;
      return {
        ...g,
        person: nameOf(g.ownerId),
        visited: inMonthTouches.length > 0,
        contactsMtd: inMonthTouches.length,
        lastContact: last,
        outcome: [...new Set(g.items.map((i) => i.outcome))].join(' / '),
      };
    });

  // MTD grid: contacts per person per day, 1st → cutoff.
  const gridDays = [];
  for (let d = monthStart; d <= cutoff && gridDays.length < 31; d = addDays(d, 1)) gridDays.push(d);
  const grid = visitPeople.map((id) => ({
    id,
    name: nameOf(id),
    days: gridDays.map((d) => mtdContacts.filter((c) => c.ownerId === id && c.date === d).length),
    total: mtdContacts.filter((c) => c.ownerId === id).length,
  }));

  // ── per person ──
  const subs = raw.submissions;
  // ── ONE PLAN PER DIVISION (session 43) ──
  // A person in more than one division files one plan per division once
  // plan_submissions has division_id (raw.planDivisionColumn). plansOf(id) is
  // that person's plans for the month, each with its row: ONE plan, keyed by
  // the person alone, for everybody else — and for everybody before the
  // migration — so their figures cannot move. The division picker shows only
  // that division's plan.
  const subsOf = new Map();
  (subs || []).forEach((s) => subsOf.set(s.owner_id, [...(subsOf.get(s.owner_id) || []), s]));
  const subByOwner = new Map((subs || []).filter((s) => !s.division_id).map((s) => [s.owner_id, s]));
  const divMetricsCache = new Map();
  const divMetrics = (id, d) => {
    const k = `${id}|${d}`;
    if (!divMetricsCache.has(k)) divMetricsCache.set(k, calcDivisionMetrics([id], { ...raw, divisionId: d }));
    return divMetricsCache.get(k);
  };
  const plansOf = (id) => {
    const all = planUnitsFor(planDivisionsOf(userById.get(id), raw.additionalByUser || {}, raw.planDivisionColumn === true), subsOf.get(id));
    const multi = all.some((u) => u.divisionId);
    const shown = multi && picked ? all.filter((u) => u.divisionId === picked.id) : all;
    return shown.map((u) => ({
      ...u,
      ownerId: id,
      multi,
      divisionName: u.divisionId ? divName(u.divisionId) : null,
      // A division plan's own target (Insights' division rule); null = the person's.
      target: u.divisionId ? num(divMetrics(id, u.divisionId).target) : null,
    }));
  };
  // One word per plan, for "PVC Compound submitted · Export not submitted".
  const planWord = (st) => (st.submitted
    ? (st.approval === PLAN_STATUS.approved ? (st.selfApproved ? SELF_APPROVED : 'approved') : st.approval === PLAN_STATUS.rejected ? 'rejected' : 'submitted')
    : st.approval === PLAN_STATUS.rejected ? 'rejected' : 'not submitted');
  const fromPlanDealIds = new Set(inMonthItems.map((o) => o.deal_id).filter(Boolean));
  const splitInvoiced = (rows) => {
    const from = rows.filter((d) => fromPlanDealIds.has(d.id));
    const outside = rows.filter((d) => !fromPlanDealIds.has(d.id));
    return {
      fromRows: from, outsideRows: outside,
      fromPlan: sumBy(from, achievedAmount), outsidePlan: sumBy(outside, achievedAmount),
    };
  };
  const outcomeCounts = (rows) => {
    const out = {};
    OUTCOME_ORDER.forEach((l) => {
      const mine = rows.filter((r) => r.outcome === l);
      out[l] = { count: mine.length, value: sumBy(mine, (r) => r.planned), invoiced: sumBy(mine, (r) => r.invoiced) };
    });
    const plannedValue = sumBy(rows, (r) => r.planned);
    out.total = { count: rows.length, value: plannedValue };
    out.achievedFromPlanPct = pct(out[OUTCOME.achieved].invoiced, plannedValue);
    return out;
  };

  const personFigures = (id, m) => {
    const isDeparted = id === DEPARTED_ID || id === NO_TARGET_ID;
    const owners = id === DEPARTED_ID ? new Set(departedAchievers)
      : id === NO_TARGET_ID ? new Set(noTargetSellers) : new Set([id]);
    const myPlanned = plannedRows.filter((r) => owners.has(r.ownerId));
    const myItems = itemRows.filter((r) => owners.has(r.ownerId));
    const plannedTotal = sumBy(myPlanned, (r) => r.planned);
    const split = splitInvoiced(m.drill.invoicedRows || []);
    const sub = isDeparted ? null : subByOwner.get(id) || null;
    let planStatus = !isDeparted && contributors.has(id) && subs ? classifyPlanStatus(sub) : null;
    let requiredOf = isDeparted || !contributors.has(id) || !subs
      ? { value: null, source: null }
      : sub?.is_submitted
        ? { value: num(sub.required_plan), source: 'submitted' }
        : { value: num(m.requiredRaw), source: 'estimated' };
    // Session 43: a person with division plans — status, required and
    // "submitted" per division plan, summed on their one row.
    const myPlans = !isDeparted && contributors.has(id) && subs ? plansOf(id) : null;
    let planUnits = null;
    let submittedPlanned = sub?.is_submitted ? num(sub.total_planned) : null;
    if (myPlans && myPlans[0]?.multi) {
      planUnits = myPlans.map((u) => {
        const st = classifyPlanStatus(u.row);
        const req = u.row?.is_submitted
          ? { value: num(u.row.required_plan), source: 'submitted' }
          : { value: num(divMetrics(id, u.divisionId).requiredRaw), source: 'estimated' };
        return {
          ...u, status: st, word: planWord(st), required: req.value, source: req.source,
          planNow: sumBy(myPlanned.filter((r) => r.divisionId === u.divisionId), (r) => r.planned),
        };
      });
      const same = (f) => (planUnits.every((u) => f(u) === f(planUnits[0])) ? f(planUnits[0]) : 'mixed');
      planStatus = {
        submitted: planUnits.every((u) => u.status.submitted),
        timing: same((u) => u.status.timing),
        approval: same((u) => u.status.approval),
        label: perDivisionStatusText(planUnits.map((u) => ({ division: u.divisionName, status: u.word }))),
        perDivision: planUnits.map((u) => ({ divisionId: u.divisionId, division: u.divisionName, status: u.word })),
      };
      requiredOf = { value: sumBy(planUnits, (u) => u.required), source: same((u) => u.source) };
      const filed = planUnits.filter((u) => u.row?.is_submitted);
      submittedPlanned = filed.length ? sumBy(filed, (u) => num(u.row.total_planned)) : null;
    }
    const wni = (m.drill.wonNotInvoicedRows || []);
    const myContacts = mtdContacts.filter((c) => owners.has(c.ownerId));
    const openPlan = num(m.planned);
    const funnel = num(m.monthFunnel);
    const gap = Math.max(0, num(m.target) - num(m.achieved));
    return {
      id,
      name: nameOf(id),
      role: isDeparted ? null : userById.get(id)?.role,
      divisionId: isDeparted ? null : knownDivision(primaryByUser[id]),
      division: isDeparted ? '—' : divName(knownDivision(primaryByUser[id])),
      target: m.target,
      achieved: m.achieved,
      achievedPct: pct(m.achieved, m.target),
      // REQUIRED, per person, from ONE source each (never mixed):
      //   submitted  the plan's own required_plan, frozen when it was filed
      //   estimated  no submitted plan: today's gap to target ÷ the person's
      //              conversion rate — Planning's rule (computeRequiredRaw over
      //              calcDivisionMetrics' deficit and pickConversion rate)
      requiredPlan: requiredOf.value,
      requiredSource: requiredOf.source,
      planned: plannedTotal,
      // "Submitted": what the plan said when it was filed (its own total_planned);
      // null when nothing was submitted. "Plan now" is `planned` above.
      submittedPlanned,
      plannedOpen: openPlan,
      plannedPctOfTarget: pct(plannedTotal, m.target),
      plannedPctOfRequired: pct(plannedTotal, requiredOf.value),
      planStatus,
      // Only for a person with division plans (session 43).
      ...(planUnits ? { planUnits } : {}),
      submission: sub,
      fromPlan: split.fromPlan,
      outsidePlan: split.outsidePlan,
      returns: m.returnsTotal,
      outcomes: outcomeCounts(myItems),
      wonNotInvoiced: sumBy(wni, achievedAmount),
      wonNotInvoicedCount: wni.length,
      visitsMtd: myContacts.length,
      visitsMtdInPlanPct: pct(myContacts.filter((c) => c.inPlan).length, myContacts.length),
      lastVisit: isDeparted ? null : lastContactOf.get(id) || null,
      // (open deals due in the month + open plan) ÷ what is still missing.
      coverageRatio: gap > 0 ? (funnel + openPlan) / gap : null,
      coverageMet: gap <= 0 && num(m.target) > 0,
      metrics: m,
    };
  };

  const people = personIds.map((id) => personFigures(id, dataFor([id])));
  // The departed, as ONE unnamed-by-default row, so the rows still add to the
  // company total (their Target and Achieved are history and count).
  if (departedAchievers.length) {
    const dm = dataFor(departedAchievers);
    const hasAny = num(dm.target) || num(dm.achieved) || itemRows.some((r) => departedAchievers.includes(r.ownerId));
    if (hasAny) people.push(personFigures(DEPARTED_ID, dm));
  }
  if (namedSellers && picked && noTargetSellers.length) {
    noTargetSellers.forEach((id) => {
      const nm1 = dataFor([id]);
      const wni1 = sumBy(nm1.drill.wonNotInvoicedRows || [], achievedAmount);
      if (num(nm1.achieved) || num(nm1.target) || wni1 || itemRows.some((r) => r.ownerId === id)) people.push(personFigures(id, nm1));
    });
  } else if (noTargetSellers.length) {
    const nm = dataFor(noTargetSellers);
    const wniNt = sumBy(nm.drill.wonNotInvoicedRows || [], achievedAmount);
    if (num(nm.achieved) || num(nm.target) || wniNt) people.push(personFigures(NO_TARGET_ID, nm));
  }

  // ── the cards ──
  const split = splitInvoiced(metrics.drill.invoicedRows || []);
  const plannedTotal = sumBy(plannedRows, (r) => r.planned);
  const planHolders = personIds.filter((id) => contributors.has(id));
  // Every plan of the month: one per person, one per division for a person
  // with division plans (session 43). The plan cards count PLANS.
  const allPlans = subs ? planHolders.flatMap(plansOf) : [];
  const planStatusRows = subs ? allPlans.map((u) => {
    const id = u.ownerId;
    const s = u.row || null;
    const st = classifyPlanStatus(s);
    const divId = u.multi ? u.divisionId : knownDivision(primaryByUser[id]);
    return {
      personId: id,
      person: u.multi ? planTitle(nameOf(id), u.divisionName) : nameOf(id),
      divisionId: divId,
      status: st.label,
      timing: st.timing,
      approval: st.selfApproved ? SELF_APPROVED : st.approval || '—',
      submittedAt: s?.submitted_at || null,
      deadline: s?.deadline_date || deadlineFor(monthStart),
      totalPlanned: s?.is_submitted ? num(s.total_planned) : null,
      requiredAtSubmit: s?.is_submitted ? num(s.required_plan) : null,
      rejection: s?.rejection_reason || null,
      // For the Plan submission sheet's tabs (session 36).
      division: divName(divId),
      target: u.multi ? u.target : num(targetPer[id]),
      isSubmitted: st.submitted,
      isLate: st.submitted && !!s?.is_late,
      isPending: st.submitted && st.approval === PLAN_STATUS.pending,
      isRejected: st.approval === PLAN_STATUS.rejected && !st.submitted,
      when: st.submitted ? riyadhDate(s?.submitted_at) : (s?.deadline_date || deadlineFor(monthStart)),
      whenIs: st.submitted ? 'submitted' : 'deadline',
      // Who decides it: the approver who approved it, else the one assigned
      // (resolveApproverMap — the approval queue's own rule).
      approver: (s?.approval_status === 'approved' && s?.approved_by
        ? raw.approverNames?.[s.approved_by]
        : raw.approverNames?.[raw.approvers?.[id]]) || '—',
    };
  }) : [];
  const countStatus = (f) => planStatusRows.filter(f).length;

  const exceptions = buildExceptions({
    raw, now, today, monthStart, monthEnd, closed, isCurrent, cutoff,
    viewSet, isActive, nameOf, contributors: visitPeople, people, itemRows, planCustomerRows,
    contactRows, mtdContacts, subByOwner, subsLoaded: !!subs, planHolders, allPlans, dealInView,
    divName, knownDivision, primaryByUser, userById,
  });
  const excByOwner = new Map();
  exceptions.forEach((e) => { if (e.ownerId) excByOwner.set(e.ownerId, (excByOwner.get(e.ownerId) || 0) + 1); });
  people.forEach((p) => {
    const group = p.id === DEPARTED_ID ? departedAchievers : p.id === NO_TARGET_ID ? noTargetSellers : [p.id];
    p.exceptions = group.reduce((s, id) => s + (excByOwner.get(id) || 0), 0);
  });

  const holderRows = people.filter((p) => p.requiredSource);
  // Required, per PLAN: a person's one plan, or each of their division plans
  // (session 43) — so a division plan counts under its own source.
  const requiredUnits = holderRows.flatMap((p) => (p.planUnits
    ? p.planUnits.map((u) => ({ name: planTitle(p.name, u.divisionName), source: u.source, required: u.required, planNow: u.planNow }))
    : [{ name: p.name, source: p.requiredSource, required: p.requiredPlan, planNow: p.planned }]));
  const lineFor = (source) => {
    const rows = requiredUnits.filter((p) => p.source === source);
    const required = sumBy(rows, (p) => p.required);
    const planNow = sumBy(rows, (p) => p.planNow);
    return { count: rows.length, people: rows.map((p) => p.name), required, planNow, pct: pct(planNow, required) };
  };
  const requiredLines = subs ? { submitted: lineFor('submitted'), estimated: lineFor('estimated') } : null;

  const cards = {
    target: { total: metrics.target, span: metrics.targetSpan },
    planned: {
      total: plannedTotal,
      open: sumBy(plannedRows.filter((r) => r.status === 'open'), (r) => r.planned),
      converted: sumBy(plannedRows.filter((r) => r.status !== 'open'), (r) => r.planned),
      pctOfTarget: pct(plannedTotal, metrics.target),
      // Required, in two lines that are never added into one figure:
      required: requiredLines,
      // Insights' company "Required pipeline", for reconciliation only: the
      // company gap today ÷ the company conversion rate, in one step over
      // everyone whose target counts (departed included). It is not the sum
      // of anybody's plan, and the card no longer divides by it.
      companyRequired: {
        value: metrics.requiredRaw, target: metrics.target, achieved: metrics.achieved,
        gap: metrics.deficit, winRatePct: metrics.winRatePct, winRateSource: metrics.winRateSource,
      },
      // "Submitted": the plan-holders' filed total_planned, summed over those
      // who submitted. It does not follow the division picker below the
      // person: a submission is one person's whole month.
      // Per PLAN (session 43): a division plan is a plan of its own.
      submitted: subs ? sumBy(allPlans.map((u) => u.row).filter((x) => x?.is_submitted), (x) => x.total_planned) : null,
      submittedPeople: subs ? allPlans.filter((u) => u.row?.is_submitted).length : 0,
      planHolders: subs ? allPlans.length : planHolders.length,
      // Open plan of selling managers with no target this month: counted by
      // Insights' Planned, not here.
      openLeftOut,
    },
    planStatus: {
      loaded: !!subs,
      people: planStatusRows.length,
      onTime: countStatus((r) => r.timing === PLAN_STATUS.onTime),
      late: countStatus((r) => r.timing === PLAN_STATUS.late),
      missing: countStatus((r) => r.timing === PLAN_STATUS.missing),
      approved: countStatus((r) => r.approval === PLAN_STATUS.approved || r.approval === SELF_APPROVED),
      // Session 44: of which approved by their own owner — only when any are.
      ...(countStatus((r) => r.approval === SELF_APPROVED) ? { selfApproved: countStatus((r) => r.approval === SELF_APPROVED) } : {}),
      rejected: countStatus((r) => r.approval === PLAN_STATUS.rejected),
      pending: countStatus((r) => r.approval === PLAN_STATUS.pending),
    },
    achieved: {
      total: metrics.achieved,
      gross: metrics.achievedGross,
      returns: metrics.returnsTotal,
      pctOfTarget: pct(metrics.achieved, metrics.target),
      isCurrent,
      elapsedPct: isCurrent ? num(metrics.elapsed) * 100 : null,
      pacingOk: isCurrent ? metrics.pacingOk : null,
    },
    fromPlan: {
      fromPlan: split.fromPlan,
      outsidePlan: split.outsidePlan,
      returns: metrics.returnsTotal,
      achieved: metrics.achieved,
      fromPlanPct: pct(split.fromPlan, metrics.achievedGross),
    },
    outcomes: outcomeCounts(itemRows),
    visits: {
      day,
      today: visitSummary(dayContacts),
      mtd: visitSummary(mtdContacts),
      noVisit: visitPeople.filter((id) => !dayContacts.some((c) => c.ownerId === id)),
      plannedCustomers: planCustomerRows.length,
      plannedVisited: planCustomerRows.filter((g) => g.visited).length,
    },
    exceptions: {
      total: exceptions.length,
      high: exceptions.filter((e) => e.severity === 'high').length,
      medium: exceptions.filter((e) => e.severity === 'medium').length,
      low: exceptions.filter((e) => e.severity === 'low').length,
    },
    wonNotInvoiced: {
      total: sumBy(metrics.drill.wonNotInvoicedRows || [], achievedAmount),
      count: (metrics.drill.wonNotInvoicedRows || []).length,
    },
  };

  // A deal's customer: its contact by id first (the reads above already hold
  // every contact a deal points at), then the embedded contact, then its title.
  const customerOfDeal = (d) => (d?.contact_id && contactName.get(d.contact_id))
    || (d?.contacts && (d.contacts.company_name || [d.contacts.first_name, d.contacts.last_name].filter(Boolean).join(' ')))
    || d?.title || '—';

  // ── MTD GRID: RESULTS, INVOICED, AVERAGE (23 Dec 2026) ──
  // Beside each salesman's daily contacts: the responses he recorded, what
  // came of each contact, the month's invoiced (the Insights figure: won and
  // invoiced by invoice date, net of returns) and invoiced ÷ contacts.
  //   Result of a contact, from the deals of the same salesman and customer:
  //     invoiced  a deal invoiced this month on or after the contact day
  //     deal      otherwise an open or won-not-invoiced deal
  //     none      nothing yet (also a contact with no customer)
  const monthInvoiced = metrics.drill.invoicedRows || [];
  const invoicedPer = metrics.drill.invoicedPerPerson || {};
  const resultOf = (c) => {
    if (!c.customerId) return 'none';
    const mine = (d) => d.owner_id === c.ownerId && d.contact_id === c.customerId;
    if (monthInvoiced.some((d) => mine(d) && String(d.invoice_date).slice(0, 10) >= c.date)) return 'invoiced';
    if (allDeals.some((d) => mine(d) && d.stage !== 'lost' && !(d.stage === 'won' && d.is_invoiced === true))) return 'deal';
    return 'none';
  };
  const gridContactRow = (c, result) => ({
    dealId: c.dealId, personId: c.ownerId, customer: c.customer, date: c.date, time: c.time || null,
    kindLabel: c.kindLabel, purpose: PURPOSE_LABEL[c.purpose] || '—', response: c.response || '—',
    result: GRID_RESULT_LABEL[result], nextAction: c.nextAction || '—', notes: c.notes || '—',
  });
  const gridInvoiceRows = (id) => [
    ...monthInvoiced.filter((d) => d.owner_id === id).map((d) => ({
      dealId: d.id, personId: id, customer: customerOfDeal(d), title: d.title || '—',
      invoiceDate: d.invoice_date, value: achievedAmount(d),
    })),
    ...(metrics.drill.returnRows || []).filter((r) => r.owner_id === id).map((r) => ({
      dealId: r.deal_id, personId: id, customer: 'Sales return', title: 'credit note',
      invoiceDate: r.return_date, value: -returnAmount(r),
    })),
  ];
  const gridRows = grid.map((g) => {
    const mineC = mtdContacts.filter((c) => c.ownerId === g.id);
    const withResult = mineC.map((c) => ({ c, result: resultOf(c) }));
    const invoiced = num(invoicedPer[g.id]);
    return {
      ...g,
      responses: responses(mineC),
      results: Object.fromEntries(GRID_RESULTS.map((k) => [k, withResult.filter((x) => x.result === k).length])),
      invoiced,
      avgPerContact: g.total ? invoiced / g.total : null,
      contacts: withResult.map(({ c, result }) => gridContactRow(c, result)),
      invoiceRows: gridInvoiceRows(g.id),
    };
  });
  const gridTotals = (() => {
    const t = {
      days: gridDays.map((_, i) => sumBy(gridRows, (r) => r.days[i])),
      total: sumBy(gridRows, (r) => r.total),
      responses: Object.fromEntries(['positive', 'neutral', 'negative', 'none'].map((k) => [k, sumBy(gridRows, (r) => r.responses[k])])),
      results: Object.fromEntries(GRID_RESULTS.map((k) => [k, sumBy(gridRows, (r) => r.results[k])])),
      invoiced: sumBy(gridRows, (r) => r.invoiced),
      contacts: gridRows.flatMap((r) => r.contacts),
      invoiceRows: gridRows.flatMap((r) => r.invoiceRows),
    };
    t.avgPerContact = t.total ? t.invoiced / t.total : null;
    return t;
  })();

  const ctx = {
    closed, isCurrent,
    customerOfDeal, raw, metrics, groups, picked, nameOf, divName, knownDivision, primaryByUser,
    itemRows, plannedRows, planStatusRows, split, contactRows, dayContacts, mtdContacts,
    exceptions, people, planCustomerRows,
  };

  const funnel = computeFunnel({
    raw, metrics, itemRows, people, nameOf, knownDivision, primaryByUser, dealInView, viewSet,
    today, day, monthStart, monthEnd, now, contactRows, customerOfDeal,
    departedIds: departedAchievers, noTargetIds: noTargetSellers, pickedId: picked?.id || null,
  });

  return {
    monthStart, monthEnd, today, closed, isCurrent, cutoff, day,
    funnel,
    groups: groups.map((g) => ({ id: g.id, name: g.name })),
    division: picked ? { id: picked.id, name: picked.name } : null,
    metrics,
    cards,
    people,
    itemRows,
    plannedRows,
    planStatusRows,
    contactRows,
    dayContacts,
    mtdContacts,
    planCustomerRows,
    grid: { days: gridDays, rows: gridRows, totals: gridTotals },
    noVisitPeople: cards.visits.noVisit.map((id) => ({ id, name: nameOf(id), lastVisit: lastContactOf.get(id) || null })),
    // Everyone the visit lists hold to account, for a From–To range (visitRange).
    visitPeople: visitPeople.map((id) => ({ id, name: nameOf(id), lastVisit: lastContactOf.get(id) || null })),
    exceptions,
    outcomeOfItem,
    customerOfDeal,
    // Names of people in scope, for the Visit sheet's "audited by".
    userName: (id) => (id && userById.get(id)?.full_name) || null,
    departedIds: departedAchievers,
    noTargetIds: noTargetSellers,
    contactIdColumn: raw.contactIdColumn !== false,
    // Session 40: whether visit_purpose exists yet. Until it does, no page
    // shows a purpose at all.
    purposeColumns: raw.purposeColumns === true,
    // Session 43: whether plans can be per division.
    planDivisionColumn: raw.planDivisionColumn === true,
    notes: raw.notes || [],
    drills: buildDrills(ctx),
  };
}

/* ── exceptions ──────────────────────────────────────────────────────────── */

/**
 * The exception feed. Every item: { id, rule, group, severity, title, detail,
 * ownerId, owner, date, record }, where `record` says what clicking opens:
 * { kind: 'deal', dealId } | { kind: 'plan', oppId } | { kind: 'person', personId }.
 * Newest first within severity high → medium → low.
 */
/**
 * VISITS OVER A FROM–TO RANGE (the Sales Monitor's visits section, 21 Dec 2026).
 *
 * The page already holds every contact up to the end of the month it shows
 * (contactRows; "last visit" needs the history), so a range is a filter, not a
 * new read. `to` is capped at that month's end — on the current month, today.
 * "In plan" is about THE PAGE'S MONTH's plan: a contact dated outside that
 * month gets inPlan null (shown "—"), never another month's tag by mistake.
 *
 * noContact: the people the day list holds to account with nothing logged in
 * the whole range. allDaysOff: every day of the range is a weekend day, so
 * they are listed but not flagged (as for a single day off).
 */
export function visitRange(model, from, to) {
  if (!model) return null;
  const last = model.isCurrent ? model.today : model.monthEnd;
  let a = String(from || model.day).slice(0, 10);
  let b = String(to || from || model.day).slice(0, 10);
  if (b > last) b = last;
  if (a > b) a = b;
  const inMonth = (d) => d >= model.monthStart && d <= model.monthEnd;
  const rows = (model.contactRows || [])
    .filter((c) => c.date >= a && c.date <= b)
    .map((c) => (inMonth(c.date) ? c : { ...c, inPlan: null, planValue: null, planOutcome: null }));
  const seen = new Set(rows.map((c) => c.ownerId));
  const span = daysBetween(a, b) + 1;
  let allDaysOff = true;
  for (let i = 0; i < span; i += 1) {
    if (!isDayOff(addDays(a, i))) { allDaysOff = false; break; }
  }
  return {
    from: a,
    to: b,
    single: a === b,
    days: span,
    rows,
    noContact: (model.visitPeople || []).filter((p) => !seen.has(p.id)),
    allDaysOff,
  };
}

export function buildExceptions(c) {
  const T = THRESHOLDS;
  const out = [];
  const add = (rule, key, e) => out.push({
    id: `${rule}:${key}`,
    rule,
    group: RULE_GROUP[rule],
    severity: RULE_SEVERITY[rule],
    owner: e.ownerId ? c.nameOf(e.ownerId) : '—',
    ...e,
  });
  const deals = (c.raw.allDeals || c.raw.deals || []).filter((d) => c.viewSet.has(d.owner_id)).filter(c.dealInView);
  const dealLabel = (d) => d?.title || 'Deal';

  // ── Plan ──
  if (c.subsLoaded) {
    const deadline = deadlineFor(c.monthStart);
    // Per PLAN (session 43): a division plan is checked on its own; its key
    // and detail name the division. A one-plan person's are as before.
    c.allPlans.forEach((u) => {
      const id = u.ownerId;
      const key = u.multi ? `${id}:${u.divisionId}` : id;
      const pre = u.multi ? `${u.divisionName} · ` : '';
      const s = u.row || null;
      const st = classifyPlanStatus(s);
      const due = s?.deadline_date || deadline;
      if (!st.submitted && c.today > due) {
        add('plan_not_submitted', key, {
          title: 'Plan not submitted by the deadline', detail: `${pre}deadline ${dayLabel(due)}`,
          ownerId: id, date: due, record: { kind: 'person', personId: id },
        });
      }
      if (st.submitted && num(s.required_plan) > 0 && num(s.total_planned) < num(s.required_plan)) {
        add('plan_below_required', key, {
          title: 'Plan below required',
          detail: `${pre}planned ${Math.round(num(s.total_planned)).toLocaleString('en-US')} of ${Math.round(num(s.required_plan)).toLocaleString('en-US')} required`,
          ownerId: id, date: riyadhDate(s.submitted_at) || due, record: { kind: 'person', personId: id },
        });
      }
      if (st.submitted && st.approval === PLAN_STATUS.pending && s.submitted_at) {
        const waited = daysBetween(riyadhDate(s.submitted_at), c.today);
        if (waited > T.approvalPendingDays) {
          add('plan_awaiting_approval', key, {
            title: `Plan awaiting approval ${waited} days`, detail: `${pre}submitted ${dayLabel(riyadhDate(s.submitted_at))}`,
            ownerId: id, date: riyadhDate(s.submitted_at), record: { kind: 'person', personId: id },
          });
        }
      }
      if (st.approval === PLAN_STATUS.rejected) {
        add('plan_rejected', key, {
          title: 'Plan rejected, not resubmitted', detail: `${pre}${s.rejection_reason || 'no reason recorded'}`,
          ownerId: id, date: riyadhDate(s.updated_at) || riyadhDate(s.submitted_at) || due,
          record: { kind: 'person', personId: id },
        });
      }
    });
  }

  // ── Visits ──
  if (c.isCurrent) {
    const weekFrom = addDays(c.today, -(T.noVisitWeekDays - 1));
    const workday = !T.daysOff.includes(weekday(c.today));
    const afterHour = riyadhHour(c.now) >= T.noVisitTodayAfterHour;
    c.contributors.forEach((id) => {
      const mine = c.contactRows.filter((r) => r.ownerId === id);
      const week = mine.some((r) => r.date >= weekFrom && r.date <= c.today);
      if (!week) {
        add('no_visit_week', id, {
          title: `No visit, call or WhatsApp in ${T.noVisitWeekDays} days`,
          detail: (() => { const last = mine.map((r) => r.date).sort().pop(); return last ? `last ${dayLabel(last)}` : 'none logged'; })(),
          ownerId: id, date: c.today, record: { kind: 'person', personId: id },
        });
      } else if (workday && afterHour && !mine.some((r) => r.date === c.today)) {
        add('no_visit_today', id, {
          title: 'No visit logged today', detail: `after ${T.noVisitTodayAfterHour}:00 Riyadh`,
          ownerId: id, date: c.today, record: { kind: 'person', personId: id },
        });
      }
    });
    c.planCustomerRows
      .filter((g) => g.items.some((i) => i.outcome === OUTCOME.pending))
      .forEach((g) => {
        const since = g.lastContact || g.firstPlanned || c.monthStart;
        const silent = daysBetween(since, c.today);
        if (silent >= T.plannedCustomerSilentDays) {
          add('planned_customer_silent', g.key, {
            title: `Planned customer not contacted in ${silent} days`,
            detail: `${g.customer}${g.lastContact ? `, last ${dayLabel(g.lastContact)}` : ', never contacted'}`,
            ownerId: g.ownerId, date: since, record: { kind: 'plan', oppId: g.items[0]?.oppId || null },
          });
        }
      });
  }
  // VISIT REPORTS NOT AUDITED (session 40): contact reports of the month,
  // dated more than THRESHOLDS.auditOverdueDays days ago and still not
  // audited — one line per reviewing supervisor or manager (the owner's
  // supervisor_id), so each reviewer sees his own backlog.
  {
    const due = addDays(c.today, -T.auditOverdueDays);
    const byReviewer = new Map();
    (c.raw.contactReports || [])
      .filter((r) => c.viewSet.has(r.owner_id) && !r.is_audited)
      .filter((r) => {
        const d = riyadhDate(r.contact_date);
        return d && d >= c.monthStart && d <= c.monthEnd && d < due;
      })
      .forEach((r) => {
        const reviewer = c.userById?.get(r.owner_id)?.supervisor_id || null;
        const k = reviewer || '__none__';
        if (!byReviewer.has(k)) byReviewer.set(k, []);
        byReviewer.get(k).push(r);
      });
    byReviewer.forEach((list, k) => {
      const reviewer = k === '__none__' ? null : k;
      const oldest = list.map((r) => riyadhDate(r.contact_date)).sort()[0];
      const name = reviewer ? (c.raw.approverNames?.[reviewer] || c.nameOf(reviewer)) : 'no reviewer set';
      add('reports_not_audited', k, {
        title: `${list.length} visit report${list.length === 1 ? '' : 's'} not audited`,
        detail: `for ${name} · oldest ${dayLabel(oldest)} · over ${T.auditOverdueDays} days`,
        ownerId: reviewer, owner: name, date: oldest,
        record: reviewer ? { kind: 'person', personId: reviewer } : { kind: 'person', personId: list[0].owner_id },
        reportIds: list.map((r) => r.id),
      });
    });
  }
  c.mtdContacts
    .filter((r) => r.response === 'negative' && !String(r.nextAction || '').trim())
    .forEach((r) => add('negative_no_next_action', r.id, {
      title: 'Negative response, no next action', detail: `${r.customer} · ${dayLabel(r.date)}`,
      ownerId: r.ownerId, date: r.date, record: r.dealId ? { kind: 'deal', dealId: r.dealId } : { kind: 'person', personId: r.ownerId },
    }));

  // ── Deals ──
  const open = deals.filter((d) => !['won', 'lost'].includes(d.stage));
  open.filter((d) => d.expected_close_date && String(d.expected_close_date).slice(0, 10) < c.today)
    .forEach((d) => add('deal_past_close', d.id, {
      title: 'Open deal past its close date',
      detail: `${dealLabel(d)} · due ${dayLabel(d.expected_close_date)} · ${Math.round(num(d.amount)).toLocaleString('en-US')}`,
      ownerId: d.owner_id, date: String(d.expected_close_date).slice(0, 10), record: { kind: 'deal', dealId: d.id },
    }));
  wonNotInvoicedExceptions({ deals, ownerIds: [...c.viewSet], now: c.now, thresholdDays: T.wonNotInvoicedDays })
    .forEach((e) => {
      const d = deals.find((x) => x.id === e.dealId);
      add('won_not_invoiced', e.dealId, {
        title: `Won ${e.daysSinceWon} days, not invoiced`,
        detail: `${dealLabel(d)} · ${Math.round(num(e.amount)).toLocaleString('en-US')}`,
        ownerId: e.ownerId, date: riyadhDate(e.createdAt), record: { kind: 'deal', dealId: e.dealId },
      });
    });
  const targetOf = new Map(c.people.map((p) => [p.id, num(p.target)]));
  open.forEach((d) => {
    const amt = num(d.amount);
    const t = targetOf.get(d.owner_id) || 0;
    const big = amt > T.largeDealAmount;
    const share = t > 0 && amt > T.largeDealShareOfTarget * t;
    if (big || share) {
      add('large_deal', d.id, {
        title: 'Very large deal',
        detail: `${dealLabel(d)} · ${Math.round(amt).toLocaleString('en-US')}${share ? ` · ${Math.round((amt / t) * 100)}% of monthly target` : ''}`,
        ownerId: d.owner_id, date: riyadhDate(d.created_at), record: { kind: 'deal', dealId: d.id },
      });
    }
  });
  c.itemRows.filter((r) => r.bounces >= T.bouncedTimes)
    .forEach((r) => add('plan_bounced_twice', r.oppId, {
      title: `Plan item bounced ${r.bounces} times`, detail: `${r.customer} · ${r.detail}`,
      ownerId: r.ownerId, date: riyadhDate(r.item.last_bounced_at) || c.monthStart, record: { kind: 'plan', oppId: r.oppId },
    }));
  // DUPLICATE PLAN ITEM (session 52a): the same salesman has the same customer
  // open or converted in this month two or more times — utils/planDuplicates.js,
  // the rule the create paths ask with and the numbers-check counts. One line
  // per customer, listing every copy (and any reason recorded for adding it).
  {
    const byKey = new Map();
    c.itemRows.filter((r) => !r.movedOutOfMonth && PLANNED_DUP_STATUSES.includes(r.status))
      .forEach((r) => {
        if (!byKey.has(r.customerKey)) byKey.set(r.customerKey, []);
        byKey.get(r.customerKey).push(r);
      });
    byKey.forEach((list, k) => {
      if (list.length < 2) return;
      // An invoice-balance item and its source deal's converted item are ONE
      // piece of business, not two (businessKeys).
      const keys = businessKeys(list.map((r) => r.item));
      const pieces = new Set(list.map((r) => keys.get(r.item.id))).size;
      if (pieces < 2) return;
      const copies = list.slice().sort((a, b) => String(a.item.created_at || '').localeCompare(String(b.item.created_at || '')));
      const newest = copies[copies.length - 1];
      const reasons = copies.map((r) => duplicateReasonOf(r.item)).filter(Boolean);
      // The name of a copy linked to the customer record, when one is.
      const named = copies.find((r) => r.item.contact_id) || newest;
      add('duplicate_plan_item', k, {
        title: `Duplicate plan item: ${named.customer} ×${pieces}`,
        detail: copies.map((r) => `${Math.round(r.planned).toLocaleString('en-US')} (${r.status}${balanceSourceOf(r.item) ? ', balance of its deal' : ''}, added ${dayLabel(riyadhDate(r.item.created_at)) || '?'})`).join(' + ')
          + (reasons.length ? ` · reason: ${reasons.join('; ')}` : ''),
        ownerId: newest.ownerId, date: riyadhDate(newest.item.created_at) || c.monthStart,
        record: { kind: 'plan', oppId: newest.oppId },
        oppIds: copies.map((r) => r.oppId),
      });
    });
  }
  c.itemRows.filter((r) => r.deal && r.deal.stage === 'lost')
    .forEach((r) => add('planned_deal_lost', r.oppId, {
      title: 'Deal lost after being planned this month', detail: `${r.customer} · ${r.detail}`,
      ownerId: r.ownerId, date: riyadhDate(r.deal.closed_at || r.deal.stage_changed_at) || c.monthStart,
      record: { kind: 'deal', dealId: r.dealId },
    }));

  // ── Data ──
  const byNumber = new Map();
  deals.filter((d) => d.invoice_number).forEach((d) => {
    parseInvoiceNumbers(d.invoice_number).forEach((n) => {
      if (!byNumber.has(n)) byNumber.set(n, []);
      byNumber.get(n).push(d);
    });
  });
  byNumber.forEach((list, n) => {
    const distinct = [...new Map(list.map((d) => [d.id, d])).values()];
    if (distinct.length < 2) return;
    const newest = distinct.slice().sort((a, b) => String(b.invoice_date || b.created_at).localeCompare(String(a.invoice_date || a.created_at)))[0];
    add('duplicate_invoice', n, {
      title: `Invoice number ${n.replace(/^0+/, '')} on ${distinct.length} deals`,
      detail: distinct.map((d) => `${dealLabel(d)} (${c.nameOf(d.owner_id)})`).join(' · '),
      ownerId: newest.owner_id, date: String(newest.invoice_date || riyadhDate(newest.created_at) || ''),
      record: { kind: 'deal', dealId: newest.id },
    });
  });
  deals.filter((d) => !d.division_id && (!['won', 'lost'].includes(d.stage)
    || isAchievedDeal(d, { start: c.monthStart, end: c.monthEnd })))
    .forEach((d) => add('deal_no_division', d.id, {
      title: 'Deal without a division', detail: dealLabel(d),
      ownerId: d.owner_id, date: riyadhDate(d.created_at), record: { kind: 'deal', dealId: d.id },
    }));
  const departed = [...c.viewSet].filter((id) => !c.isActive(id));
  departed.forEach((id) => {
    const od = open.filter((d) => d.owner_id === id);
    const op = (c.raw.departedOpenPlan || []).filter((o) => o.owner_id === id);
    if (!od.length && !op.length) return;
    add('departed_open_work', id, {
      title: 'Open work owned by a departed salesman',
      detail: `${od.length} open deal${od.length === 1 ? '' : 's'} (${Math.round(sumBy(od, (d) => d.amount)).toLocaleString('en-US')}), ${op.length} open plan item${op.length === 1 ? '' : 's'} (${Math.round(sumBy(op, (o) => o.planned_amount)).toLocaleString('en-US')})`,
      ownerId: id, date: c.today, record: { kind: 'person', personId: id },
    });
  });
  // A required plan that cannot be right: more than N times the month's target.
  if (c.subsLoaded) {
    const targetOfPerson = new Map(c.people.map((p) => [p.id, num(p.target)]));
    c.allPlans.forEach((u) => {
      const id = u.ownerId;
      const s = u.row;
      const req = num(s?.required_plan);
      const tgt = (u.multi ? u.target : targetOfPerson.get(id)) || 0;
      if (req > 0 && req > T.requiredPlanTargetMultiple * tgt) {
        add('required_plan_wrong', u.multi ? `${id}:${u.divisionId}` : id, {
          title: 'Required plan looks wrong',
          detail: `${u.multi ? `${u.divisionName} · ` : ''}required ${Math.round(req).toLocaleString('en-US')} against a target of ${Math.round(tgt).toLocaleString('en-US')}${tgt > 0 ? ` (${(req / tgt).toFixed(1)}×)` : ''}`,
          ownerId: id, date: riyadhDate(s.submitted_at) || riyadhDate(s.updated_at) || c.monthStart,
          record: { kind: 'person', personId: id },
        });
      }
    });
  }
  c.mtdContacts.filter((r) => !r.customerKnown && r.source === 'contact report')
    .forEach((r) => add('report_no_customer', r.id, {
      title: 'Contact report without a customer', detail: `${r.kindLabel} · ${dayLabel(r.date)}`,
      ownerId: r.ownerId, date: r.date, record: { kind: 'person', personId: r.ownerId },
    }));

  return out.sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    || String(b.date || '').localeCompare(String(a.date || '')));
}

/* ── drill trees ─────────────────────────────────────────────────────────── */

/**
 * card → division → salesman → customer → rows, for DrillSheet.
 *
 * Every node's total is the sum of the rows under it, and the rows are the
 * ones the card summed — so the sheet cannot disagree with the card. Levels
 * with nothing to choose between are kept (a division of one still opens), so
 * the path is the same on every card.
 *
 * @param {object[]} rows
 * @param {object}   o
 * @param {function} o.value        row → number
 * @param {function} o.divisionOf   row → division id
 * @param {function} o.personOf     row → user id
 * @param {function} [o.customerOf] row → customer label; omitted = no customer level
 */
export function drillTree(rows, {
  value, divisionOf, personOf, customerOf = null, nameOf, divName,
}) {
  const total = (rs) => rs.reduce((s, r) => s + num(value(r)), 0);
  const by = (rs, f) => {
    const m = new Map();
    rs.forEach((r) => { const k = f(r) || '—'; if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
    return [...m.entries()];
  };
  const leaf = (rs) => rs.map((r) => ({ ...r, _value: value(r) }));
  return by(rows, divisionOf)
    .map(([did, drs]) => ({
      id: `d:${did}`,
      name: divName(did),
      total: total(drs),
      children: by(drs, personOf).map(([pid, prs]) => ({
        id: `p:${pid}`,
        name: nameOf(pid),
        total: total(prs),
        ...(customerOf
          ? {
            children: by(prs, customerOf).map(([cust, crs]) => ({
              id: `c:${cust}`, name: cust, total: total(crs), rows: leaf(crs),
            })).sort((a, b) => b.total - a.total),
          }
          : { rows: leaf(prs) }),
      })).sort((a, b) => b.total - a.total),
    }))
    .sort((a, b) => b.total - a.total);
}

export const DRILL_COLUMNS = {
  target: [
    { key: 'person', label: 'Salesman' },
    { key: 'targetType', label: 'Type' },
    { key: 'period', label: 'Month', type: 'month' },
    { key: 'value', label: 'Target', type: 'money' },
  ],
  planned: [
    { key: 'customer', label: 'Customer' },
    { key: 'status', label: 'Status' },
    { key: 'expectedMonth', label: 'Month', type: 'month' },
    { key: 'outcome', label: 'Outcome' },
    { key: 'planned', label: 'Planned', type: 'money' },
  ],
  planStatus: [
    { key: 'person', label: 'Salesman' },
    { key: 'status', label: 'Status' },
    { key: 'deadline', label: 'Deadline', type: 'date' },
    { key: 'submittedAt', label: 'Submitted', type: 'date' },
    { key: 'totalPlanned', label: 'Planned at submit', type: 'money' },
    { key: 'requiredAtSubmit', label: 'Required at submit', type: 'money' },
  ],
  achieved: [
    { key: 'customer', label: 'Customer' },
    { key: 'title', label: 'Deal' },
    { key: 'invoiceDate', label: 'Invoice date', type: 'date' },
    { key: 'plan', label: 'Plan' },
    { key: 'value', label: 'Amount', type: 'money' },
  ],
  outcomes: [
    { key: 'customer', label: 'Customer' },
    { key: 'outcome', label: 'Outcome' },
    { key: 'detail', label: 'What happened' },
    { key: 'planned', label: 'Planned', type: 'money' },
    { key: 'invoiced', label: 'Invoiced', type: 'money' },
  ],
  visits: [
    { key: 'customer', label: 'Customer' },
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'kindLabel', label: 'Type' },
    { key: 'response', label: 'Response' },
    { key: 'planTag', label: 'Plan' },
    { key: 'nextAction', label: 'Next action' },
  ],
  exceptions: [
    { key: 'title', label: 'Exception' },
    { key: 'severity', label: 'Severity' },
    { key: 'detail', label: 'Detail' },
    { key: 'date', label: 'Date', type: 'date' },
  ],
};

function buildDrills(ctx) {
  const {
    customerOfDeal, metrics, nameOf, divName, knownDivision, primaryByUser, itemRows, plannedRows,
    planStatusRows, split, mtdContacts, exceptions,
  } = ctx;
  const base = { nameOf, divName };
  const personDivision = (id) => knownDivision(primaryByUser[id]);

  const targetRows = (metrics.drill.targetRows || []).map((t) => ({
    person: nameOf(t.assigned_to),
    personId: t.assigned_to,
    divisionId: knownDivision(t.effective_division_id),
    targetType: String(t.target_type || '').replace(/_/g, ' '),
    period: t.period_start,
    value: targetRowValue(t),
  }));

  const invoiced = [
    ...split.fromRows.map((d) => ({ d, plan: 'from this month\'s plan', sign: 1 })),
    ...split.outsideRows.map((d) => ({ d, plan: 'outside the plan', sign: 1 })),
  ].map(({ d, plan, sign }) => ({
    dealId: d.id, personId: d.owner_id, divisionId: knownDivision(d.division_id),
    customer: customerOfDeal(d), title: d.title || '—', invoiceDate: d.invoice_date,
    plan, value: sign * achievedAmount(d),
  }));
  const returnRows = (metrics.drill.returnRows || []).map((r) => ({
    dealId: r.deal_id, personId: r.owner_id, divisionId: knownDivision(r.division_id),
    customer: 'Sales return', title: 'credit note', invoiceDate: r.return_date,
    plan: 'return', value: -returnAmount(r),
  }));

  const outcomeRows = itemRows.map((r) => ({
    oppId: r.oppId, dealId: r.dealId, personId: r.ownerId, divisionId: r.divisionId,
    customer: r.customer, outcome: r.outcome, detail: r.detail, planned: r.planned, invoiced: r.invoiced,
    status: r.status, expectedMonth: r.expectedMonth,
  }));

  const visitRows = mtdContacts.map((c) => ({
    dealId: c.dealId, personId: c.ownerId, divisionId: personDivision(c.ownerId),
    customer: c.customer, date: c.date, kindLabel: c.kindLabel, response: c.response || '—',
    planTag: c.inPlan ? `In plan · ${Math.round(c.planValue).toLocaleString('en-US')} · ${c.planOutcome}` : '—',
    nextAction: c.nextAction || '—', one: 1,
    // Session 40.
    purposeId: c.purpose, purpose: PURPOSE_LABEL[c.purpose],
  }));

  const tabs = buildTabs(ctx, {
    targetRows, outcomeRows, visitRows, contactRows: mtdContacts,
  });
  const out = {
    target: {
      label: 'Target',
      explain: 'The month\'s target: every active monthly target row of the people who count, each in its own division — the Insights figure.',
      total: metrics.target,
      columns: DRILL_COLUMNS.target,
      groupLabels: ['By division', 'By salesman'],
      children: drillTree(targetRows, { ...base, value: (r) => r.value, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId }),
    },
    planned: {
      label: 'Plan now',
      explain: 'Plan now: the month\'s plan items today that are still open or became a live deal, for everyone who carries a target. (Submitted, on the card, is the total on each plan when it was filed.)',
      total: sumBy(plannedRows, (r) => r.planned),
      columns: DRILL_COLUMNS.planned,
      groupLabels: ['By division', 'By salesman', 'By customer'],
      children: drillTree(plannedRows.map((r) => ({
        oppId: r.oppId, dealId: r.dealId, personId: r.ownerId, divisionId: r.divisionId, customer: r.customer,
        status: r.status === 'open' ? 'open' : 'became a deal', expectedMonth: r.expectedMonth, outcome: r.outcome, planned: r.planned,
      })), { ...base, value: (r) => r.planned, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId, customerOf: (r) => r.customer }),
    },
    planStatus: {
      label: 'Plan submission',
      unit: 'people',
      explain: 'Who planned and who did not: each salesman and supervisor\'s plan for the month, from plan submissions.',
      total: planStatusRows.length,
      columns: DRILL_COLUMNS.planStatus,
      groupLabels: ['By division', 'By salesman'],
      children: drillTree(planStatusRows, { ...base, value: () => 1, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId }),
    },
    achieved: {
      label: 'Achieved',
      explain: 'Invoiced in the month (won and invoiced, by invoice date, final amount), net of sales returns — the Insights figure.',
      total: metrics.achieved,
      columns: DRILL_COLUMNS.achieved,
      groupLabels: ['By division', 'By salesman', 'By customer'],
      children: drillTree([...invoiced, ...returnRows], { ...base, value: (r) => r.value, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId, customerOf: (r) => r.customer }),
    },
    fromPlan: {
      label: 'From plan vs outside plan',
      explain: 'The month\'s invoices split by whether their plan item is in this month\'s plan. From plan + outside plan − returns = Achieved.',
      total: metrics.achieved,
      columns: DRILL_COLUMNS.achieved,
      groupLabels: ['By division', 'By salesman', 'By customer'],
      children: drillTree([...invoiced, ...returnRows], { ...base, value: (r) => r.value, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId, customerOf: (r) => r.plan }),
    },
    outcomes: {
      label: 'Plan outcomes',
      explain: 'Every plan item of the month and what became of it: Achieved, Bounced, Failed or Pending. Values are planned amounts.',
      total: sumBy(outcomeRows, (r) => r.planned),
      columns: DRILL_COLUMNS.outcomes,
      groupLabels: ['By division', 'By salesman', 'By outcome'],
      children: drillTree(outcomeRows, { ...base, value: (r) => r.planned, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId, customerOf: (r) => r.outcome }),
    },
    visits: {
      label: 'Visits, calls and WhatsApps',
      unit: 'contacts',
      explain: 'Every visit, call and WhatsApp this month to date, with its customer and whether that customer is in the month\'s plan.',
      total: visitRows.length,
      columns: DRILL_COLUMNS.visits,
      groupLabels: ['By division', 'By salesman', 'By customer'],
      children: drillTree(visitRows, { ...base, value: () => 1, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId, customerOf: (r) => r.customer }),
    },
    exceptions: {
      label: 'Exceptions',
      unit: 'exceptions',
      explain: 'Everything that needs a decision, by rule. Thresholds are in one place (utils/salesMonitorThresholds.js).',
      total: exceptions.length,
      columns: DRILL_COLUMNS.exceptions,
      groupLabels: ['By division', 'By salesman'],
      children: drillTree(exceptions.map((e) => ({
        ...e, personId: e.ownerId, divisionId: personDivision(e.ownerId),
        dealId: e.record?.dealId || null, oppId: e.record?.oppId || null,
      })), { ...base, value: () => 1, divisionOf: (r) => r.divisionId, personOf: (r) => r.personId }),
    },
  };
  Object.keys(tabs).forEach((k) => { if (out[k]) out[k].tabs = tabs[k]; });
  return out;
}

/* ── tabs inside each card's sheet (session 36, CEO 2026-11-12) ─────────── */

/**
 * Tab columns that are new to session 36. The rest are DRILL_COLUMNS.
 */
export const TAB_COLUMNS = {
  target: [
    { key: 'person', label: 'Salesman' },
    { key: 'targetType', label: 'Type' },
    { key: 'value', label: 'Target', type: 'money' },
    { key: 'achieved', label: 'Achieved', type: 'money' },
    { key: 'pacePct', label: '% of target', type: 'pct' },
  ],
  submitted: [
    { key: 'person', label: 'Salesman' },
    { key: 'submittedAt', label: 'Submitted', type: 'date' },
    { key: 'submitted', label: 'Submitted plan', type: 'money' },
    { key: 'required', label: 'Required at submit', type: 'money' },
    { key: 'planNow', label: 'Plan now', type: 'money' },
  ],
  below: [
    { key: 'person', label: 'Salesman' },
    { key: 'planNow', label: 'Plan now', type: 'money' },
    { key: 'required', label: 'Required', type: 'money' },
    { key: 'source', label: 'Required from' },
    { key: 'gap', label: 'Missing', type: 'money' },
  ],
  noPlan: [
    { key: 'person', label: 'Salesman' },
    { key: 'status', label: 'Plan status' },
    { key: 'required', label: 'Required', type: 'money' },
  ],
  planStatus: [
    { key: 'person', label: 'Salesman' },
    { key: 'division', label: 'Division' },
    { key: 'target', label: 'Target', type: 'money' },
    { key: 'when', label: 'Submitted / deadline', type: 'date' },
    { key: 'status', label: 'Status' },
    { key: 'approver', label: 'Approver' },
  ],
  invoices: [
    { key: 'invoiceNumber', label: 'Invoice no.' },
    { key: 'invoiceDate', label: 'Date', type: 'date' },
    { key: 'customer', label: 'Customer' },
    { key: 'person', label: 'Salesman' },
    { key: 'value', label: 'Value', type: 'money' },
    { key: 'returns', label: 'Returns', type: 'money' },
    { key: 'net', label: 'Net', type: 'money' },
  ],
  achieved: [
    { key: 'customer', label: 'Customer' },
    { key: 'invoiceNumber', label: 'Invoice no.' },
    { key: 'title', label: 'Deal' },
    { key: 'invoiceDate', label: 'Date', type: 'date' },
    { key: 'value', label: 'Amount', type: 'money' },
  ],
  notVisited: [
    { key: 'customer', label: 'Customer' },
    { key: 'person', label: 'Salesman' },
    { key: 'planned', label: 'Planned', type: 'money' },
    { key: 'lastContact', label: 'Last contact', type: 'date' },
    { key: 'outcome', label: 'Outcome' },
  ],
};

/** One level of groups (e.g. By customer) whose rows are the leaves. */
function groupRows(rows, keyOf, value, idPrefix) {
  const m = new Map();
  rows.forEach((r) => { const k = keyOf(r) || '—'; if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
  return [...m.entries()].map(([k, rs]) => ({
    id: `${idPrefix}:${k}`, name: k, total: rs.reduce((s, x) => s + num(value(x)), 0),
    rows: rs.map((x) => ({ ...x, _value: value(x) })),
  })).sort((a, b) => b.total - a.total);
}

/**
 * The tabs of every card — FILTERS over the rows the card already has, so a
 * tab's count is the rows it lists and its total is the card's own value
 * function over them. See utils/drillTabs.js for how the sheet uses them.
 */
function buildTabs(ctx, r) {
  const {
    metrics, nameOf, divName, knownDivision, primaryByUser, plannedRows, planStatusRows,
    exceptions, people, planCustomerRows, closed, isCurrent, split, customerOfDeal, raw,
  } = ctx;
  const base = { nameOf, divName };
  const personDivision = (id) => knownDivision(primaryByUser[id]);
  const tree = (value, customerOf = null) => (rows) => drillTree(rows, {
    ...base, value, divisionOf: (x) => x.divisionId, personOf: (x) => x.personId, ...(customerOf ? { customerOf } : {}),
  });
  const sum = (value) => (rows) => sumBy(rows, value);
  const count = (rows) => rows.length;
  const L2 = ['By division', 'By salesman'];
  const L3 = ['By division', 'By salesman', 'By customer'];

  // ── Target: On pace / Behind pace — the card's own rule, per person ──
  const elapsed = isCurrent ? num(metrics.elapsed) : (closed ? 1 : 0);
  const tgtPer = metrics.drill.targetPerPerson || {};
  const achPer = metrics.drill.invoicedPerPerson || {};
  const paceOf = (id) => (num(tgtPer[id]) > 0 ? num(achPer[id]) / num(tgtPer[id]) : null);
  const onPace = (id) => { const pc = paceOf(id); return pc === null || pc >= elapsed - PACING_TOLERANCE; };
  const tRows = r.targetRows.map((x) => ({
    ...x, achieved: num(achPer[x.personId]),
    pacePct: paceOf(x.personId) === null ? null : paceOf(x.personId) * 100,
    onPace: onPace(x.personId),
  }));
  const paceHint = `Pace = achieved as a share of target against the share of the month gone (${Math.round(elapsed * 100)}%); on pace within ${Math.round(PACING_TOLERANCE * 100)} points, the card's rule.`;

  // ── Planned ──
  const holders = people.filter((p) => p.planStatus);
  // A person with division plans (session 43) has a row per division plan.
  const subRows = holders.filter((p) => p.submittedPlanned !== null && p.submittedPlanned !== undefined).flatMap((p) => (p.planUnits
    ? p.planUnits.filter((u) => u.row?.is_submitted).map((u) => ({
      personId: p.id, person: planTitle(p.name, u.divisionName), divisionId: u.divisionId, submitted: num(u.row.total_planned),
      required: num(u.row.required_plan), submittedAt: riyadhDate(u.row.submitted_at), planNow: u.planNow,
    }))
    : [{
      personId: p.id, person: p.name, divisionId: p.divisionId, submitted: p.submittedPlanned,
      required: num(p.submission?.required_plan), submittedAt: riyadhDate(p.submission?.submitted_at), planNow: p.planned,
    }]));
  const nowRows = plannedRows.map((x) => ({
    oppId: x.oppId, dealId: x.dealId, personId: x.ownerId, person: nameOf(x.ownerId), divisionId: x.divisionId,
    customer: x.customer, status: x.status === 'open' ? 'open' : 'became a deal', expectedMonth: x.expectedMonth, outcome: x.outcome, planned: x.planned,
  }));
  const belowRows = people.filter((p) => p.requiredSource).flatMap((p) => (p.planUnits
    ? p.planUnits.filter((u) => num(u.planNow) < num(u.required)).map((u) => ({
      personId: p.id, person: planTitle(p.name, u.divisionName), divisionId: u.divisionId, planNow: u.planNow, required: u.required,
      source: u.source === 'submitted' ? 'submitted plan' : 'estimate', gap: num(u.required) - num(u.planNow),
    }))
    : num(p.planned) < num(p.requiredPlan) ? [{
      personId: p.id, person: p.name, divisionId: p.divisionId, planNow: p.planned, required: p.requiredPlan,
      source: p.requiredSource === 'submitted' ? 'submitted plan' : 'estimate', gap: num(p.requiredPlan) - num(p.planned),
    }] : []));
  const noPlanRows = holders.flatMap((p) => (p.planUnits
    ? p.planUnits.filter((u) => num(u.planNow) === 0).map((u) => ({
      personId: p.id, person: planTitle(p.name, u.divisionName), divisionId: u.divisionId, status: u.word, required: u.required,
    }))
    : num(p.planned) === 0 ? [{
      personId: p.id, person: p.name, divisionId: p.divisionId, status: p.planStatus.label, required: p.requiredPlan,
    }] : []));

  // ── Achieved / From plan ──
  const dealById = new Map((raw.allDeals || raw.deals || []).map((d) => [d.id, d]));
  const invRows = [
    ...split.fromRows.map((d) => [d, 'from this month\'s plan']),
    ...split.outsideRows.map((d) => [d, 'outside the plan']),
  ].map(([d, plan]) => ({
    dealId: d.id, personId: d.owner_id, person: nameOf(d.owner_id), divisionId: knownDivision(d.division_id),
    customer: customerOfDeal(d), title: d.title || '—', invoiceNumber: d.invoice_number || '—',
    invoiceDate: d.invoice_date, plan, value: achievedAmount(d),
  }));
  const retRows = (metrics.drill.returnRows || []).map((x) => {
    const d = dealById.get(x.deal_id);
    return {
      dealId: x.deal_id, personId: x.owner_id, person: nameOf(x.owner_id), divisionId: knownDivision(x.division_id),
      customer: d ? customerOfDeal(d) : 'Sales return', title: 'credit note', invoiceNumber: d?.invoice_number || '—',
      invoiceDate: x.return_date, plan: 'return', value: -returnAmount(x),
    };
  });
  const retByDeal = new Map();
  retRows.forEach((x) => retByDeal.set(x.dealId, (retByDeal.get(x.dealId) || 0) - x.value));
  const invoiceRows = [
    ...invRows.map((x) => ({ ...x, returns: retByDeal.get(x.dealId) || 0, net: x.value - (retByDeal.get(x.dealId) || 0) })),
    // Credit notes against invoices of other months: their own lines.
    ...retRows.filter((x) => !invRows.some((i) => i.dealId === x.dealId))
      .map((x) => ({ ...x, value: 0, returns: -x.value, net: x.value })),
  ];

  // ── Outcomes ──
  const outRows = r.outcomeRows.map((x) => ({ ...x, person: nameOf(x.personId) }));

  // ── Visits ──
  const visRows = r.visitRows.map((x, i) => ({ ...x, person: nameOf(x.personId), responseRaw: r.contactRows[i]?.response || null }));
  const notVisited = planCustomerRows.filter((g) => !g.visited).map((g) => ({
    personId: g.ownerId, person: nameOf(g.ownerId), divisionId: personDivision(g.ownerId),
    customer: g.customer, planned: g.planned, lastContact: g.lastContact, outcome: g.outcome,
  }));

  // ── Exceptions ──
  const excRows = exceptions.map((e) => ({
    ...e, personId: e.ownerId, person: e.owner, divisionId: personDivision(e.ownerId),
    dealId: e.record?.dealId || null, oppId: e.record?.oppId || null,
  }));
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  return {
    target: {
      base: { rows: tRows, build: tree((x) => x.value), total: sum((x) => x.value), columns: TAB_COLUMNS.target, groupLabels: L2, searchKeys: ['person'] },
      sets: [{ id: 'pace', options: [
        { id: 'all', label: 'All' },
        { id: 'on', label: 'On pace', filter: (x) => x.onPace, hint: paceHint },
        { id: 'behind', label: 'Behind pace', filter: (x) => !x.onPace, hint: paceHint },
      ] }],
    },
    planned: {
      base: { rows: [], searchKeys: ['person', 'customer'] },
      sets: [{ id: 'plan', options: [
        { id: 'submitted', label: 'Submitted', rows: subRows, build: tree((x) => x.submitted), total: sum((x) => x.submitted), columns: TAB_COLUMNS.submitted, groupLabels: L2, unit: 'SAR',
          explain: 'Each submitted plan\'s own total, as filed.' },
        { id: 'now', label: 'Plan now', rows: nowRows, build: tree((x) => x.planned, (x) => x.customer), total: sum((x) => x.planned), columns: DRILL_COLUMNS.planned, groupLabels: L3, unit: 'SAR',
          explain: 'The month\'s plan items today that are still open or became a live deal.' },
        { id: 'below', label: 'Below required', rows: belowRows, build: tree((x) => x.gap), total: sum((x) => x.gap), columns: TAB_COLUMNS.below, groupLabels: L2, unit: 'SAR',
          explain: 'People whose plan now is under their required plan (from their submitted plan, or estimated where none was submitted). The total is the plan still missing.' },
        { id: 'none', label: 'No plan', rows: noPlanRows, build: tree(() => 1), total: count, columns: TAB_COLUMNS.noPlan, groupLabels: L2, unit: 'people',
          explain: 'People who carry a target and have no plan item open or converted this month.' },
      ] }],
    },
    planStatus: {
      base: { rows: planStatusRows, build: tree(() => 1), total: count, columns: TAB_COLUMNS.planStatus, groupLabels: L2, unit: 'people', searchKeys: ['person', 'division', 'approver'] },
      sets: [{ id: 'status', options: [
        { id: 'all', label: 'All' },
        { id: 'submitted', label: 'Submitted', filter: (x) => x.isSubmitted, hint: 'Submitted counts on-time and late plans together; Late is part of it.' },
        { id: 'missing', label: 'Not submitted', filter: (x) => !x.isSubmitted, hint: 'No plan in hand, including a rejected plan not yet resubmitted.' },
        { id: 'late', label: 'Late', filter: (x) => x.isLate, hint: 'Part of Submitted: filed after the deadline.' },
        { id: 'pending', label: 'Awaiting approval', filter: (x) => x.isPending, hint: 'Part of Submitted: not approved or rejected yet.' },
        { id: 'rejected', label: 'Rejected', filter: (x) => x.isRejected, hint: 'Rejected and not resubmitted (also in Not submitted). A resubmitted plan is Awaiting approval.' },
      ] }],
    },
    achieved: {
      base: { rows: [...invRows, ...retRows], searchKeys: ['person', 'customer', 'invoiceNumber', 'title'] },
      sets: [{ id: 'view', options: [
        { id: 'salesman', label: 'By salesman', build: tree((x) => x.value, (x) => x.customer), total: sum((x) => x.value), columns: TAB_COLUMNS.achieved, groupLabels: L3 },
        { id: 'customer', label: 'By customer', build: (rows) => groupRows(rows, (x) => x.customer, (x) => x.value, 'c'), total: sum((x) => x.value), columns: TAB_COLUMNS.achieved, groupLabels: ['By customer'] },
        { id: 'invoices', label: 'Invoices', rows: invoiceRows, build: null, total: sum((x) => x.net), columns: TAB_COLUMNS.invoices,
          hint: 'One line per invoice, its returns beside it; credit notes against other months\' invoices have their own line. Net adds up to Achieved.' },
      ] }],
    },
    fromPlan: {
      base: { rows: invRows, build: tree((x) => x.value, (x) => x.customer), total: sum((x) => x.value), columns: TAB_COLUMNS.achieved, groupLabels: L3, searchKeys: ['person', 'customer', 'invoiceNumber', 'title'] },
      sets: [{ id: 'plan', options: [
        { id: 'from', label: 'From plan', filter: (x) => x.plan !== 'outside the plan', hint: 'Invoices whose plan item is in this month\'s plan. Returns are subtracted from Achieved separately.' },
        { id: 'outside', label: 'Outside plan', filter: (x) => x.plan === 'outside the plan', hint: 'Every other invoice of the month. Returns are subtracted from Achieved separately.' },
      ] }],
    },
    outcomes: {
      base: { rows: outRows, build: tree((x) => x.planned, (x) => x.customer), total: sum((x) => x.planned), columns: DRILL_COLUMNS.outcomes, groupLabels: L3, searchKeys: ['person', 'customer'] },
      sets: [{ id: 'outcome', options: outcomeLabelsFor(closed).map((l) => ({ id: l.toLowerCase(), label: l, filter: (x) => x.outcome === l, hint: OUTCOME_HELP[l] })) }],
    },
    visits: {
      base: { rows: visRows, build: tree(() => 1, (x) => x.customer), total: count, columns: DRILL_COLUMNS.visits, groupLabels: L3, unit: 'contacts', searchKeys: ['person', 'customer'] },
      sets: [{ id: 'visits', options: [
        { id: 'visited', label: 'Visited' },
        { id: 'notVisited', label: 'Planned not visited', rows: notVisited, build: tree(() => 1, (x) => x.customer), total: count, columns: TAB_COLUMNS.notVisited, unit: 'customers',
          explain: 'Planned customers of this month with no visit, call or WhatsApp from their salesman yet.' },
        { id: 'positive', label: 'Positive', filter: (x) => x.responseRaw === 'positive', hint: 'Part of Visited.' },
        { id: 'negative', label: 'Negative', filter: (x) => x.responseRaw === 'negative', hint: 'Part of Visited.' },
        // Session 40: collection visits (only once the purpose column exists).
        // Counted like Visited, with no amount (session 40a).
        ...(raw.purposeColumns ? [{
          id: 'collection', label: 'Collection', filter: (x) => x.purposeId === 'collection',
          hint: 'Part of Visited: contacts made to collect payment.',
          explain: 'Collection visits, calls and WhatsApps this month to date.',
        }] : []),
      ] }],
    },
    exceptions: {
      base: { rows: excRows, build: tree(() => 1), total: count, columns: DRILL_COLUMNS.exceptions, groupLabels: L2, unit: 'exceptions', searchKeys: ['person', 'title', 'detail'] },
      sets: [
        { id: 'severity', options: [{ id: 'all', label: 'All', isAll: true }, ...['high', 'medium', 'low'].map((s) => ({ id: s, label: cap(s), filter: (x) => x.severity === s }))] },
        { id: 'group', options: [{ id: 'all', label: 'All groups', isAll: true }, ...['Plan', 'Visits', 'Deals', 'Data'].map((g) => ({ id: g.toLowerCase(), label: g, filter: (x) => x.group === g }))] },
      ],
    },
  };
}


/**
 * One salesman's own sheet, for a scoreboard row: plan items, invoices,
 * contacts and exceptions, each its own branch with its own columns.
 */
export function personDrill(model, personId) {
  const p = model.people.find((x) => x.id === personId);
  if (!p) return null;
  const mine = (id) => (personId === DEPARTED_ID ? model.departedIds.includes(id)
    : personId === NO_TARGET_ID ? model.noTargetIds.includes(id) : id === personId);
  const items = model.itemRows.filter((r) => mine(r.ownerId));
  const contacts = model.mtdContacts.filter((c) => mine(c.ownerId));
  const exc = model.exceptions.filter((e) => mine(e.ownerId));
  const inv = (p.metrics.drill.invoicedRows || []);
  const fromIds = new Set(model.itemRows.filter((r) => !r.movedOutOfMonth).map((r) => r.dealId).filter(Boolean));
  return {
    label: p.name,
    explain: `${p.name}: target ${Math.round(num(p.target)).toLocaleString('en-US')}, achieved ${Math.round(num(p.achieved)).toLocaleString('en-US')}.`,
    total: p.achieved,
    children: [
      {
        id: 'items', name: `Plan items (${items.length})`, total: sumBy(items, (r) => r.planned), columns: DRILL_COLUMNS.outcomes,
        rows: items.map((r) => ({ oppId: r.oppId, dealId: r.dealId, customer: r.customer, outcome: r.outcome, detail: r.detail, planned: r.planned, invoiced: r.invoiced })),
      },
      {
        id: 'invoices', name: `Invoices (${inv.length})`, total: sumBy(inv, achievedAmount), columns: DRILL_COLUMNS.achieved,
        rows: inv.map((d) => ({ dealId: d.id, customer: model.customerOfDeal(d), title: d.title || '—', invoiceDate: d.invoice_date, plan: fromIds.has(d.id) ? 'from this month\'s plan' : 'outside the plan', value: achievedAmount(d) })),
      },
      {
        id: 'contacts', name: `Visits, calls, WhatsApps (${contacts.length})`, total: contacts.length, columns: DRILL_COLUMNS.visits,
        rows: contacts.map((c) => ({ dealId: c.dealId, customer: c.customer, date: c.date, kindLabel: c.kindLabel, response: c.response || '—', planTag: c.inPlan ? `In plan · ${c.planOutcome}` : '—', nextAction: c.nextAction || '—' })),
      },
      {
        id: 'exceptions', name: `Exceptions (${exc.length})`, total: exc.length, columns: DRILL_COLUMNS.exceptions,
        rows: exc.map((e) => ({ ...e, dealId: e.record?.dealId || null, oppId: e.record?.oppId || null })),
      },
    ],
  };
}
