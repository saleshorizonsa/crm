import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { emitNextStep } from "utils/nextStepBus";
import { supabase } from 'lib/supabase';
import { useAuth } from 'contexts/AuthContext';
import useIdleRefresh from 'hooks/useIdleRefresh';
import { useCurrency } from 'contexts/CurrencyContext';
import Icon from 'components/AppIcon';
import SalesmanSelector from 'components/ui/SalesmanSelector';
import { fetchTeamHierarchy } from 'utils/teamHierarchy';
import { addRecordOwners, withRecordOwners } from 'utils/recordOwners';
import { riyadhMonthKeyOf, monthNameOf } from 'utils/planMonths';
import { useDuplicateGuard } from 'components/planDuplicates/DuplicateGuard';
import { findPlannedItems, withDuplicateReason } from 'utils/planDuplicates';

// Session 52a: the default when the customer is already in this month's plan.
export const KEEP_EXISTING_LABEL = 'Keep the existing item (close this order)';

const DIRECTOR_ROLES = ['director', 'head', 'admin'];
const TEAM_ROLES     = ['manager', 'supervisor'];

const STATUS_FILTERS = [
  { id: 'pending', label: 'Pending' },
  { id: 'moved',   label: 'Moved to Current Sales Plan' },
  { id: 'all',     label: 'All' },
];

// First of the CURRENT month in Riyadh, yyyy-MM-01: the boundary a future order
// must reach to auto-move, AND the month every moved plan item lands in.
const currentMonthStart = () => riyadhMonthKeyOf();

// A pending future order that has sat this long with no progress is "parked".
const PARKED_THRESHOLD = 90; // days
const daysInFutureOrders = (order) =>
  Math.floor((Date.now() - new Date(order.created_at).getTime()) / 86400000);
const isParkedOrder = (order) =>
  order.status === 'pending' && daysInFutureOrders(order) >= PARKED_THRESHOLD;

export default function FutureOrdersModule({
  adminCompany,
  onGoToOpportunities,
  onOrderChange,
  // Owned by the Planning page, so the summary cards follow this selector too
  // instead of only the one on the Current Sales Plan tab.
  filterOwner = 'all',
  onFilterOwnerChange,
}) {
  const { user, company: authCompany, userProfile } = useAuth();
  const { formatCurrency } = useCurrency();

  const company = adminCompany || authCompany;
  const role    = userProfile?.role;
  const isDirector = DIRECTOR_ROLES.includes(role);
  const isTeamLead = TEAM_ROLES.includes(role);

  const [orders, setOrders]           = useState([]);
  const [loading, setLoading]         = useState(true);
  const [teamMembers, setTeamMembers] = useState([]);
  // Owners of orders loaded under "All" — selector only (utils/recordOwners).
  const [recordOwners, setRecordOwners] = useState([]);
  const [filterStatus, setFilterStatus] = useState('pending');
  const setFilterOwner = (id) => onFilterOwnerChange?.(id === 'all' ? 'all' : id);
  const [movingId, setMovingId]       = useState(null);
  // "Moved to October plan" after a manual move, so the user knows where it went.
  const [movedNotice, setMovedNotice] = useState(null);
  // Session 52a: the duplicate question on a manual move, and the orders the
  // auto-move left pending because the customer is already planned this month.
  const duplicateGuard = useDuplicateGuard();
  const [autoSkipped, setAutoSkipped] = useState([]);
  // One auto-move pass at a time. A ref, not state, because it must take effect
  // on the very next call rather than after a re-render.
  const autoMoveRunning = useRef(false);

  // ── Team members (feed the salesman drill-down) ─────────────────────────────
  const fetchTeam = useCallback(async () => {
    if (!company?.id || !(isDirector || isTeamLead)) { setTeamMembers([]); return; }
    const team = await fetchTeamHierarchy({ companyId: company.id, userId: user?.id, role });
    setTeamMembers(team);
  }, [company?.id, isDirector, isTeamLead, user?.id, role]);

  // ── Fetch future orders (role-scoped + status + drill-down) ─────────────────
  const fetchOrders = useCallback(async () => {
    if (!company?.id) return;
    setLoading(true);
    try {
      let query = supabase
        .from('future_orders')
        .select(`
          id, customer_name, planned_amount, expected_month, status,
          opportunity_id, moved_at, created_at, contact_id, owner_id, division_id,
          owner:users!owner_id(id, full_name, role, is_active)
        `)
        .eq('company_id', company.id)
        .order('expected_month', { ascending: true });

      if (!isDirector && !isTeamLead) {
        query = query.eq('owner_id', user?.id);        // salesman → own only
      } else if (filterOwner !== 'all') {
        query = query.eq('owner_id', filterOwner);      // drilled into one salesman
      } else if (isTeamLead) {
        const ids = [user?.id, ...teamMembers.map((m) => m.id)].filter(Boolean);
        query = query.in('owner_id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
      }
      // director/admin/head "All" → whole company (no owner filter)

      if (filterStatus !== 'all') query = query.eq('status', filterStatus);

      const { data, error } = await query;
      if (error) throw error;
      setOrders(data || []);
      if (filterOwner === 'all') setRecordOwners((prev) => addRecordOwners(prev, data));
    } catch (err) {
      console.error('fetchOrders:', err);
      setOrders([]);
    } finally {
      setLoading(false);
    }
  }, [company?.id, isDirector, isTeamLead, user?.id, filterOwner, filterStatus, teamMembers]);

  // Declared before the fetches so a company switch clears first, then refills.
  useEffect(() => { setRecordOwners([]); }, [company?.id, user?.id]);
  useEffect(() => { fetchTeam(); }, [fetchTeam]);
  useEffect(() => { fetchOrders(); }, [fetchOrders]);
  useIdleRefresh(fetchOrders);

  // The drill-down list: team plus owners of loaded orders. The scope query
  // above keeps using teamMembers.
  const selectorMembers = useMemo(
    () => withRecordOwners(teamMembers, recordOwners),
    [teamMembers, recordOwners],
  );

  // ── Move a future order into the Current Sales Plan (opportunities table) ────
  // Shared by the manual "Move" button and the auto-move on load.
  // CLAIM FIRST, then create. The order used to be inserted first and marked
  // moved afterwards, which left a window where a second pass still saw it as
  // 'pending' and created a second opportunity for it — on 1 October that
  // produced 9 duplicate pairs across two people.
  //
  // Flipping the row to 'moved' with `.eq('status', 'pending')` makes the claim
  // atomic: whoever's UPDATE matches the row wins, and anyone else matches zero
  // rows and stops. That holds across tabs and sessions, which an in-process
  // lock alone cannot.
  //
  // Returns null when the order was already claimed by someone else.
  //
  // THE PLAN ITEM GOES INTO THE CURRENT MONTH (CEO, 2026-10-11), whatever the
  // order's expected_month says. Copying expected_month put a November order
  // into NOVEMBER's plan, invisible in October's, when the user had just asked
  // for it in the current plan — and the auto-move, which picks up orders dated
  // up to this month, put a September order into SEPTEMBER's plan.
  //
  // THE DIVISION IS THE ORDER'S. The plan item takes order.division_id when it
  // has one; only an order with none is left for the BEFORE INSERT trigger to
  // fill from the owner's primary division. Leaving it out sent SAFA PIPES, a
  // PVC Compound order, into Export.
  //
  // Session 52a: `duplicateReason` — the person chose "Add anyway" over an
  // item already in the plan; it is recorded in the new item's notes.
  const createOppFromOrder = useCallback(async (order, duplicateReason = null) => {
    const now = new Date().toISOString();
    const planMonth = currentMonthStart();

    const { data: claimed, error: claimErr } = await supabase
      .from('future_orders')
      .update({ status: 'moved', moved_at: now, updated_at: now })
      .eq('id', order.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();
    if (claimErr) throw claimErr;
    if (!claimed) return null;          // another pass got there first

    const { data: opp, error } = await supabase
      .from('opportunities')
      .insert({
        company_id:     company?.id,
        owner_id:       order.owner_id || user?.id,
        created_by:     user?.id,
        contact_id:     order.contact_id || null,
        customer_name:  order.customer_name,
        customer_type:  'existing',
        planned_amount: order.planned_amount,
        expected_month: planMonth,
        status:         'open',
        ...(order.division_id ? { division_id: order.division_id } : {}),
        ...(duplicateReason ? { notes: withDuplicateReason(null, duplicateReason) } : {}),
      })
      .select()
      .single();
    if (error) {
      // Put the claim back, or the order would be marked moved with nothing to
      // show for it — worse than the duplicate this is guarding against.
      await supabase
        .from('future_orders')
        .update({ status: 'pending', moved_at: null, updated_at: now })
        .eq('id', order.id);
      throw error;
    }

    const { error: updErr } = await supabase
      .from('future_orders')
      .update({ opportunity_id: opp.id, updated_at: now })
      .eq('id', order.id);
    if (updErr) throw updErr;

    return opp;
  }, [company?.id, user?.id]);

  // CLOSE an order whose customer is already in this month's plan, keeping
  // the existing item (session 52a). Nothing is created: the order is marked
  // moved and linked to the item that already holds the business, so it reads
  // as "back in plan" (planInsights) and never moves again. Claimed with
  // .eq('status', 'pending') like a move, so two tabs cannot both act on it.
  const closeOrderKeepingItem = useCallback(async (order, item) => {
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from('future_orders')
      .update({ status: 'moved', moved_at: now, opportunity_id: item.id, updated_at: now })
      .eq('id', order.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();
    if (error) throw error;
    return !!data;
  }, []);

  // Manual move (button on a pending row).
  async function moveToCurrentPlan(order) {
    if (movingId) return;              // no double-click
    setMovingId(order.id);
    setMovedNotice(null);
    try {
      // Session 52a: the customer already has an open/converted item in THIS
      // month's plan for this owner → say so; keeping it is the default.
      const planMonth = currentMonthStart();
      const g = await duplicateGuard.askPlanItem({
        companyId: company?.id, ownerId: order.owner_id || user?.id, contactId: order.contact_id || null,
        customerName: order.customer_name, month: planMonth, keepLabel: KEEP_EXISTING_LABEL,
        title: `${order.customer_name} is already in the ${monthNameOf(planMonth)} plan`,
      });
      if (g.action === 'cancel') return;
      if (g.action === 'keep') {
        await closeOrderKeepingItem(order, g.items[0]);
        setMovedNotice({ customer: order.customer_name, month: monthNameOf(planMonth), kept: true });
        setAutoSkipped((prev) => prev.filter((o) => o.id !== order.id));
        fetchOrders();
        onOrderChange?.();
        return;
      }
      // null = the auto-move (or another tab) already moved it. Refresh so the
      // row stops offering a button for work that is already done.
      const opp = await createOppFromOrder(order, g.reason || null);
      if (!opp) { fetchOrders(); return; }
      setMovedNotice({ customer: order.customer_name, month: monthNameOf(opp.expected_month || currentMonthStart()) });
      emitNextStep({ kind: 'planItemAdded', month: opp.expected_month || currentMonthStart() });
      // Refreshes the page's plan figures and list, so the item is there the
      // moment the plan tab is opened.
      fetchOrders();
      onOrderChange?.();
    } catch (err) {
      console.error('moveToCurrentPlan:', err);
      alert(`Could not move to Current Sales Plan: ${err.message || err}`);
    } finally {
      setMovingId(null);
    }
  }

  // Best-effort notification when an order auto-moves (uses the real notifications
  // schema: is_read + metadata; never throws).
  async function notifyMoved(order) {
    if (!order.owner_id) return;
    try {
      await supabase.from('notifications').insert({
        user_id:    order.owner_id,
        company_id: company?.id,
        type:       'future_order_moved',
        title:      '📅 Future Order Moved to Current Sales Plan',
        // The month it actually landed in — the current one, not the order's.
        message: `"${order.customer_name}" reached its planned month and was moved to your ${monthNameOf(currentMonthStart())} sales plan.`,
        metadata:   { future_order_id: order.id },
        is_read:    false,
      });
    } catch (_) { /* notifications are best-effort */ }
  }

  // ── Auto-move on load: any of MY pending orders whose month has arrived ──────
  // Scoped to the acting user so that opening the tab as a manager/director never
  // mass-mutates other people's orders — each salesman's orders move when they
  // log in, which is the intended "auto-move on login" behaviour.
  const checkAutoMove = useCallback(async () => {
    if (!company?.id || !user?.id) return;
    // This effect re-fires whenever checkAutoMove's identity changes, and two of
    // its dependencies are unstable: fetchOrders is rebuilt when the teamMembers
    // ARRAY reloads, and onOrderChange is the page's fetchPlanningSummary, which
    // is rebuilt on any filter or period change. A second pass could therefore
    // start ~150ms into the first, read the same 'pending' rows, and move them
    // again. One run at a time.
    if (autoMoveRunning.current) return;
    autoMoveRunning.current = true;
    try {
      const { data: toMove } = await supabase
        .from('future_orders')
        .select('*')
        .eq('company_id', company.id)
        .eq('owner_id', user.id)
        .eq('status', 'pending')
        .lte('expected_month', currentMonthStart());

      if (!toMove?.length) return;
      let movedAny = false;
      const skipped = [];
      for (const order of toMove) {
        try {
          // Session 52a: never add a second item for a customer already in
          // this month's plan without asking. The order stays pending; its
          // row's Move button asks (keeping the existing item is the default).
          const { items } = await findPlannedItems({
            companyId: company.id, ownerId: order.owner_id || user.id, contactId: order.contact_id || null,
            customerName: order.customer_name, month: currentMonthStart(),
          });
          if (items.length) { skipped.push(order); continue; }
          // null = somebody else had already claimed it; nothing was created,
          // so there is nothing to announce either.
          const opp = await createOppFromOrder(order);
          if (opp) { movedAny = true; await notifyMoved(order); }
        } catch (err) {
          console.error('autoMove:', err);
        }
      }
      setAutoSkipped(skipped);
      if (movedAny) {
        fetchOrders();
        onOrderChange?.();
      }
    } finally {
      autoMoveRunning.current = false;
    }
  }, [company?.id, user?.id, createOppFromOrder, fetchOrders, onOrderChange]);

  useEffect(() => { checkAutoMove(); }, [checkAutoMove]);

  // Parked = pending orders sitting PARKED_THRESHOLD+ days (in the current view).
  const parkedCount = orders.filter(isParkedOrder).length;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-card rounded-2xl border border-border p-5">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-foreground">Future Orders</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Deals moved from the Funnel to a future month. When the expected month arrives they
            automatically move to Current Sales Plan.
          </p>
        </div>
        {movedNotice && (
          <div
            role="status"
            data-testid="future-order-moved-notice"
            className="mb-4 flex items-center justify-between gap-3 flex-wrap rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200"
          >
            <span>{movedNotice.kept
              ? <>Closed the order: &ldquo;{movedNotice.customer}&rdquo; stays in the {movedNotice.month} plan as it was.</>
              : <>Moved &ldquo;{movedNotice.customer}&rdquo; to {movedNotice.month} plan.</>}</span>
            <span className="flex items-center gap-2">
              {onGoToOpportunities && (
                <button type="button" onClick={onGoToOpportunities} className="underline font-medium">
                  Open the {movedNotice.month} plan
                </button>
              )}
              <button type="button" onClick={() => setMovedNotice(null)} aria-label="Dismiss" className="px-1">×</button>
            </span>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 flex-wrap">
          {/* Status filter tabs */}
          <div className="flex gap-2 flex-wrap">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                onClick={() => setFilterStatus(f.id)}
                className={`text-xs px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                  filterStatus === f.id
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'border-border text-muted-foreground hover:bg-muted'
                }`}
              >
                {f.label}
                <span className="ml-1.5 opacity-70">
                  {orders.filter((o) => (f.id === 'all' ? true : o.status === f.id)).length}
                </span>
              </button>
            ))}
          </div>

          {(isDirector || isTeamLead) && selectorMembers.length > 0 && (
            <SalesmanSelector
              value={filterOwner === 'all' ? null : filterOwner}
              onChange={(id) => setFilterOwner(id || 'all')}
              teamMembers={selectorMembers}
            />
          )}
        </div>
      </div>

      {autoSkipped.length > 0 && (
        <div role="status" data-testid="future-auto-skipped" className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
          <Icon name="Copy" size={16} className="text-amber-600 flex-shrink-0" />
          <span>
            {autoSkipped.length === 1 ? '1 order was' : `${autoSkipped.length} orders were`} not moved automatically: the customer is
            already in the {monthNameOf(currentMonthStart())} plan ({autoSkipped.map((o) => o.customer_name).join(', ')}). Use
            &ldquo;Move to Current Sales Plan&rdquo; on the row to keep the existing item or add this one anyway.
          </span>
        </div>
      )}

      {/* Parked-clients warning — pending orders sitting 90+ days with no progress */}
      {!loading && parkedCount > 0 && (
        <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 rounded-xl">
          <Icon name="AlertTriangle" size={16} className="text-red-500 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800">
              {parkedCount} Parked Customer{parkedCount > 1 ? 's' : ''}
            </p>
            <p className="text-xs text-red-600 mt-0.5">
              {parkedCount === 1 ? 'This customer has' : 'These customers have'} been in Future
              Orders for {PARKED_THRESHOLD}+ days with no progress. Review and take action.
            </p>
          </div>
        </div>
      )}

      {/* Orders list */}
      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 bg-muted rounded-2xl animate-pulse" />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <div className="text-center py-16 bg-card rounded-2xl border border-border">
          <div className="w-14 h-14 rounded-full bg-blue-50 flex items-center justify-center mx-auto mb-4">
            <Icon name="CalendarClock" size={24} className="text-blue-400" />
          </div>
          <h3 className="text-sm font-semibold text-foreground mb-2">No future orders yet</h3>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            Future orders appear here when a salesman moves a deal from the Funnel to a future
            month. To create a future order, open any deal in the Funnel and select
            “Move to Future Orders”.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((order) => {
            const isMoving = movingId === order.id;
            const isMoved  = order.status === 'moved';
            const parkedDays = daysInFutureOrders(order);
            const isParked = isParkedOrder(order);
            // expected_month is a full date ("2026-09-01"); parse day 02 so a
            // negative UTC offset can't roll it back into the previous month.
            const expectedDate = order.expected_month
              ? new Date(`${order.expected_month.substring(0, 7)}-02`)
              : new Date();
            const monthLabel = expectedDate.toLocaleDateString('en-GB', {
              month: 'long', year: 'numeric',
            });

            return (
              <div
                key={order.id}
                className={`bg-card rounded-2xl border border-border transition-all duration-150 ${
                  isMoved ? 'opacity-60' : 'hover:shadow-sm'
                }`}
              >
                <div className="p-4 flex items-center gap-4 flex-wrap">
                  {/* Month badge */}
                  <div className="w-14 h-14 rounded-xl bg-blue-50 border border-blue-100 flex flex-col items-center justify-center flex-shrink-0">
                    <span className="text-xs font-bold text-blue-600 uppercase">
                      {expectedDate.toLocaleDateString('en-GB', { month: 'short' })}
                    </span>
                    <span className="text-sm font-bold text-blue-800">
                      {expectedDate.getFullYear()}
                    </span>
                  </div>

                  {/* Details */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-foreground truncate">
                        {order.customer_name}
                      </h3>
                      {isMoved && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-medium flex items-center gap-1">
                          <Icon name="CheckCircle" size={10} />
                          Moved to Current Sales Plan
                        </span>
                      )}
                      {isParked && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 border border-red-200 text-red-700 font-medium flex items-center gap-1">
                          <Icon name="AlertTriangle" size={10} />
                          Parked · {parkedDays} days
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 mt-1 flex-wrap text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Icon name="Calendar" size={10} />
                        {monthLabel}
                      </span>
                      {order.owner && (isDirector || isTeamLead) && (
                        <span className="flex items-center gap-1">
                          <Icon name="User" size={10} />
                          {order.owner.full_name}
                        </span>
                      )}
                      {isMoved && order.moved_at && (
                        <span>
                          Moved {new Date(order.moved_at).toLocaleDateString('en-GB', {
                            day: 'numeric', month: 'short',
                          })}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Amount */}
                  <div className="text-right flex-shrink-0">
                    <p className="text-base font-bold tabular-nums text-foreground">
                      {formatCurrency(parseFloat(order.planned_amount) || 0)}
                    </p>
                  </div>

                  {/* Action */}
                  {!isMoved ? (
                    <button
                      data-edit onClick={() => moveToCurrentPlan(order)}
                      disabled={isMoving}
                      className="flex items-center gap-1.5 text-xs px-3 py-2 bg-blue-600 text-white font-medium rounded-xl hover:bg-blue-700 transition-colors disabled:opacity-50 flex-shrink-0"
                    >
                      {isMoving ? (
                        <Icon name="Loader2" size={13} className="animate-spin" />
                      ) : (
                        <Icon name="ArrowRight" size={13} />
                      )}
                      Move to Current Sales Plan
                    </button>
                  ) : onGoToOpportunities ? (
                    <button
                      onClick={onGoToOpportunities}
                      className="flex items-center gap-1.5 text-xs px-3 py-2 border border-border rounded-xl text-muted-foreground hover:bg-muted transition-colors flex-shrink-0"
                    >
                      View in Current Sales Plan
                      <Icon name="ArrowRight" size={12} />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {duplicateGuard.dialog}
    </div>
  );
}
