import { supabase } from '../lib/supabase';
import { makeSupervisorResolver } from './alertRecipient';
import {
  probePlanDivisionColumn, fetchPlanDivisions, planUnitsFor, fetchDivisionNames, upsertPlanSubmission,
} from './planDivisions';

// Plan-submission deadline = the 25th of each month. After the 25th, any active
// salesman/supervisor who hasn't submitted their plan is flagged, and both they
// and their direct manager are notified. Idempotent and safe to run on every
// login: it skips anyone already submitted or already flagged.
//
// `companyId` scopes the sweep; the actor id/role are accepted for symmetry with
// the caller but aren't needed (the sweep covers the whole company's contributors).
export async function checkPlanDeadlines(companyId, _actorId, _role) {
  if (!companyId) return;

  const now = new Date();
  if (now.getDate() <= 25) return; // nothing to flag before the deadline passes

  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const planMonth = `${y}-${m}-01`;
  const deadlineDate = `${y}-${m}-25`;
  const monthLabel = now.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  try {
    // Session 43: once plan_submissions has division_id, a person in more
    // than one division has one plan per division, and each is flagged on its
    // own. Without the column, every read and write below is today's.
    const hasDivision = await probePlanDivisionColumn();
    const { data: contributors } = await supabase
      .from('users')
      // supervisor_id, not reports_to: it is the only hierarchy column the app
      // writes, so reports_to routes a missed-plan alert to whoever was the
      // manager at backfill time — or, when it is null, to nobody at all.
      // See utils/teamHierarchy.js for the full reasoning.
      .select(hasDivision ? 'id, full_name, role, supervisor_id, sales_division_id' : 'id, full_name, role, supervisor_id')
      .eq('company_id', companyId)
      .eq('is_active', true)
      .in('role', ['salesman', 'supervisor']);
    if (!contributors?.length) return;

    // One read for the whole month, then only touch the ones still missing.
    const { data: subs } = await supabase
      .from('plan_submissions')
      .select(hasDivision ? 'owner_id, is_submitted, flagged, division_id' : 'owner_id, is_submitted, flagged')
      .eq('company_id', companyId)
      .eq('plan_month', planMonth);
    const subsOf = {};
    (subs || []).forEach((s) => { (subsOf[s.owner_id] = subsOf[s.owner_id] || []).push(s); });
    const { byUser: planDivs } = hasDivision
      ? await fetchPlanDivisions({ companyId, users: contributors })
      : { byUser: {} };
    const divName = hasDivision ? await fetchDivisionNames(Object.values(planDivs).flat()) : {};
    // Never a deactivated supervisor: see utils/alertRecipient.js.
    const alertTo = makeSupervisorResolver({ companyId });

    for (const person of contributors) {
     for (const unit of planUnitsFor(planDivs[person.id] || null, subsOf[person.id])) {
      const sub = unit.row;
      if (sub?.is_submitted || sub?.flagged) continue; // already fine or already flagged
      const division = unit.divisionId ? divName[unit.divisionId] || 'division' : null;
      const which = division ? ` ${division}` : '';

      const { error: upErr } = await upsertPlanSubmission(
        {
          company_id: companyId,
          owner_id: person.id,
          plan_month: planMonth,
          is_submitted: false,
          is_late: true,
          deadline_date: deadlineDate,
          flagged: true,
          flagged_at: now.toISOString(),
          updated_at: now.toISOString(),
        },
        { hasColumn: hasDivision, divisionId: unit.divisionId, select: null },
      );
      if (upErr) { console.error('flag plan:', upErr); continue; }

      // Notify the direct manager (if any) and the salesman. Best-effort.
      const notes = [];
      const managerId = await alertTo(person.supervisor_id, person.id);
      if (managerId) {
        notes.push({
          user_id: managerId,
          company_id: companyId,
          type: 'plan_deadline_missed',
          title: '🚩 Plan Not Submitted',
          message: `${person.full_name} has not submitted their ${monthLabel}${which} sales plan. The deadline was the 25th. Please interview before the month starts.`,
          is_read: false,
          metadata: { owner_id: person.id, plan_month: planMonth, ...(unit.divisionId ? { division_id: unit.divisionId } : {}) },
        });
      }
      notes.push({
        user_id: person.id,
        company_id: companyId,
        type: 'plan_overdue',
        title: '🚨 Your Sales Plan is Overdue',
        message: `Your ${monthLabel}${which} sales plan was due on the 25th and has not been submitted. Please submit immediately and contact your manager.`,
        is_read: false,
        metadata: { plan_month: planMonth, ...(unit.divisionId ? { division_id: unit.divisionId } : {}) },
      });
      try {
        await supabase.from('notifications').insert(notes);
      } catch (_) { /* notifications are best-effort */ }
     }
    }
  } catch (err) {
    console.error('checkPlanDeadlines:', err);
  }
}
