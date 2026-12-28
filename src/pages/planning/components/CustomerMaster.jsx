import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { emitNextStep } from "utils/nextStepBus";
import { supabase } from 'lib/supabase';
import { useAuth } from 'contexts/AuthContext';
import useIdleRefresh from 'hooks/useIdleRefresh';
import Icon from 'components/AppIcon';
import CustomerDetailDrawer from './CustomerDetailDrawer';
import AddCustomerModal from './AddCustomerModal';
import SalesmanSelector from 'components/ui/SalesmanSelector';
import { fetchTeamHierarchy } from 'utils/teamHierarchy';
import { fetchAllRows } from 'utils/fetchAllRows';
import { addRecordOwners, withRecordOwners } from 'utils/recordOwners';
// monthKeyOf / monthBoundsOf build yyyy-MM-dd from LOCAL date parts. Everything
// here used `new Date(y, m, 1).toISOString().split('T')[0]`, which converts a
// local midnight to UTC first: in Riyadh (UTC+3) that is 21:00 the day BEFORE,
// so the "first of this month" came out as the last day of the PREVIOUS one.
import { monthKeyOf, monthBoundsOf } from 'utils/planMonths';
import { fetchPlannedByOthers, isPlanBlocked } from 'utils/plannedMarker';
import { useDuplicateGuard } from 'components/planDuplicates/DuplicateGuard';
import { withDuplicateReason } from 'utils/planDuplicates';
import { useCustomerForecast, forecastMissingReasons } from 'services/forecastSimpleService';

// Forecast beside the plan (21 Dec 2026): this month's figure of the official ERP
// forecast (latest locked run, else the latest preview, with its approved
// adjustments) and its 12-month total. Shown once forecast Phase B is on; each
// user sees the customers the forecast rules let him read.
const sar0 = (x) => Math.round(Number(x) || 0).toLocaleString('en-US');
const monthLabel = (d) => (d ? new Date(`${String(d).slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '');
// Why there is no forecast (22 Dec 2026): a short line instead of a bare dash.
function whyNoForecast(w) {
  if (!w) return null;
  switch (w.reason) {
    case 'no_sales': return { text: 'No ERP sales yet', title: 'This customer has no sales in the ERP data, so the forecast has nothing to work from. Plan it yourself.' };
    case 'lapsed': return { text: `No sales since ${monthLabel(w.lastMonth)}`, title: 'No ERP sales in the 24 months the forecast uses.' };
    case 'ignored': return { text: 'Ignored in ERP matching', title: 'Its ERP sales are set to ignore in Settings → ERP data → Match customers.' };
    case 'excluded': return { text: 'Left out of the forecast', title: 'It has recent ERP sales but no forecast line, for example marked lost on the Forecast page.' };
    case 'elsewhere': return {
      text: `Forecast is on "${w.otherName}"${w.otherOwner ? ` (${w.otherOwner})` : ''}`,
      title: 'This customer has no ERP sales, and a customer with the same name has the forecast: most likely a duplicate. Merge or remove one of them.',
    };
    default: return null;
  }
}
function ForecastCell({ fc, month, why }) {
  if (!fc) {
    const w = whyNoForecast(why);
    if (!w) return <span className="text-xs text-muted-foreground">—</span>;
    return (
      <span className={`block text-[11px] leading-tight max-w-[11rem] ml-auto ${why.reason === 'elsewhere' ? 'text-amber-700' : 'text-muted-foreground'}`}
        title={w.title} data-testid="plan-forecast-why" data-reason={why.reason}>{w.text}</span>
    );
  }
  const m = fc.months.get(month);
  return (
    <div className="leading-tight" data-testid="plan-forecast">
      <div className="text-sm tabular-nums font-medium">{m ? sar0(m.value) : '0'}</div>
      <div className="text-[11px] text-muted-foreground tabular-nums whitespace-nowrap">12 m: {sar0(fc.total)}</div>
    </div>
  );
}

function StatusBadge({ type }) {
  const map = {
    active:   ['Active',   'bg-emerald-100 text-emerald-700'],
    inactive: ['Inactive', 'bg-red-100 text-red-600'],
    dormant:  ['Dormant',  'bg-amber-100 text-amber-700'],
    prospect: ['Prospect', 'bg-blue-100 text-blue-700'],
    blocked:  ['Blocked',  'bg-gray-100 text-gray-600'],
  };
  const [label, cls] = map[type] || map['active'];
  return (
    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${cls}`}>
      {label}
    </span>
  );
}

// Market (contacts.market): Domestic / Export. A classification tag only — it
// drives no Target, Achieved or Coverage figure; achievement follows deal
// ownership. Not the same thing as customer_type, which is the customer's status.
const MARKET_LABEL = { domestic: 'Domestic', export: 'Export' };

function MarketBadge({ market }) {
  const isExport = market === 'export';
  return (
    <span
      className={`text-xs font-medium px-2 py-0.5 rounded-full ${
        isExport ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-600'
      }`}
    >
      {isExport ? MARKET_LABEL.export : MARKET_LABEL.domestic}
    </span>
  );
}

export default function CustomerMaster({
  adminCompany,
  onGoToOpportunities,
  // Called after a row is added to the Current Sales Plan from here. The page
  // owns what reads the plan — the summary tiles and the submit gate's own
  // figures — and this screen used to add a plan row and tell it nothing.
  onPlanChange,
  // The salesman filter is owned by the Planning page: this is the tab the page
  // OPENS on, so its selector is the first one a user meets, and the summary
  // cards above have to follow it. While each tab kept its own copy, filtering
  // here changed this list and left the cards on the full team scope.
  filterOwner = 'all',
  onFilterOwnerChange,
}) {
  const { user, userProfile } = useAuth();
  const role = userProfile?.role;
  const canAssign = ['manager', 'supervisor', 'admin', 'director'].includes(role) && !userProfile?.is_read_only;
  const { data: forecast } = useCustomerForecast(adminCompany?.id);
  const forecastMonth = monthKeyOf(new Date()).slice(0, 7);
  const showForecast = !!forecast && forecast.byContact.size > 0;
  // Reasons for the customers on this list that have no forecast line.
  const [forecastWhy, setForecastWhy] = useState(() => new Map());
  // Who may drill into another salesman's book. A plain salesman never sees the
  // selector (only their own data).
  const canDrillDown = ['director', 'admin', 'manager', 'supervisor', 'head'].includes(role);

  const [customers, setCustomers] = useState([]);
  useEffect(() => {
    if (!showForecast) { setForecastWhy(new Map()); return undefined; }
    const ids = customers.map((c) => c.id).filter((id) => id && !forecast.byContact.has(id));
    let alive = true;
    forecastMissingReasons(forecast.runId, ids).then((m) => { if (alive) setForecastWhy(m); }).catch(() => {});
    return () => { alive = false; };
  }, [showForecast, forecast, customers]);
  const [allCustomers, setAllCustomers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selected, setSelected] = useState(new Set());
  const [bulkOwner, setBulkOwner] = useState('');
  // Market filter + bulk "Set Market". marketAvailable stays false until
  // contacts.market exists (migrations/add_contacts_market.sql), so the page
  // never selects or filters on a missing column.
  const [marketAvailable, setMarketAvailable] = useState(false);
  const [marketFilter, setMarketFilter] = useState('all');
  const [bulkMarket, setBulkMarket] = useState('');
  const [applyingMarket, setApplyingMarket] = useState(false);
  const [marketResult, setMarketResult] = useState(null); // { tone: 'ok'|'warn'|'error', text }
  const [salesmen, setSalesmen] = useState([]);
  const [showAdd, setShowAdd] = useState(false);
  const [activeCustomer, setActiveCustomer] = useState(null);
  // Drill-down selector: null = "All Salesmen" (in scope); otherwise a user id.
  // Controlled by the page. Kept as null-or-id here because that is what this
  // file's queries and SalesmanSelector already expect; the page stores 'all'.
  const selectedSalesman = filterOwner === 'all' ? null : filterOwner;
  const setSelectedSalesman = (id) => onFilterOwnerChange?.(id || 'all');
  const [teamMembers, setTeamMembers] = useState([]);
  // Owners of customers loaded under "All" — selector only (utils/recordOwners).
  const [recordOwners, setRecordOwners] = useState([]);
  // "New This Month" = customers created in the current calendar month, scoped
  // by role. Clicking the stat card opens a modal listing them. Resets on its
  // own each month because the query window is derived from today's date.
  const [newThisMonth, setNewThisMonth] = useState([]);
  const [showNewModal, setShowNewModal] = useState(false);

  // ── Inline "plan an opportunity" state (replaces the old bulk modal) ────────
  const [activeRow, setActiveRow] = useState(null);      // contact id whose SAR input is open
  const [inlineAmount, setInlineAmount] = useState('');  // amount typed for the active row
  const [addedIds, setAddedIds] = useState(new Set());   // added this session
  const [existingOppIds, setExistingOppIds] = useState(new Set()); // already have an open opp this month
  // The same, minus the viewer's OWN items (session 25); null until the
  // owner-aware function is applied, which keeps today's rule.
  const [plannedByOthers, setPlannedByOthers] = useState(null);
  const [savingId, setSavingId] = useState(null);        // row currently saving
  // Session 52a: the owner already has this customer open/converted this month → ask.
  const duplicateGuard = useDuplicateGuard();
  const inlineInputRef = useRef(null);

  // The role-scoped list the selector may offer: director/admin/head see every
  // salesman/supervisor/manager in the company; manager/supervisor see their
  // FULL downline (direct reports plus everyone recursively beneath them).
  const fetchTeamMembers = useCallback(async () => {
    if (!adminCompany?.id || !canDrillDown) {
      setTeamMembers([]);
      return;
    }
    const team = await fetchTeamHierarchy({
      companyId: adminCompany.id,
      userId: user?.id,
      role,
    });
    setTeamMembers(team);
  }, [adminCompany?.id, canDrillDown, role, user?.id]);

  useEffect(() => { fetchTeamMembers(); }, [fetchTeamMembers]);

  // Reset the inline-planning state when switching company so stale ids / green
  // badges can't leak across companies.
  //
  // The salesman drill-down is NOT reset here any more: it belongs to the page
  // now, and this effect also runs on mount, so re-entering this tab would have
  // silently cleared a selection made on another tab. The page clears it when
  // the company actually changes.
  //
  // The company is chosen at page level (Planning's selector), so the list
  // filters reset here when it changes rather than in the selector's handler.
  useEffect(() => {
    setRecordOwners([]);
    setActiveRow(null);
    setInlineAmount('');
    setAddedIds(new Set());
    setStatusFilter('all');
    setSearch('');
    setSelected(new Set());
  }, [adminCompany?.id]);

  // Which customers are already planned for the current month, so the list can
  // flag them and block two salesmen planning the same customer.
  //
  // THIS HAS TO SEE THE WHOLE COMPANY while telling the reader nothing about
  // it. The marker exists to stop a collision, so it is worthless if it only
  // looks at the viewer's own plan items — and migrations/insights_rls.sql
  // scopes opportunities to own/subordinates for a salesman and a supervisor,
  // which would blind exactly the two roles the marker protects.
  //
  // So it goes through planned_contacts_this_month(), a SECURITY DEFINER
  // function returning ONLY a set of contact ids: enough to grey out a row,
  // and nothing about whose plan it is, what it is worth, or what month beyond
  // the one asked for.
  //
  // DEGRADES TO TODAY'S QUERY if the function is not there yet (the lesson of
  // 1897c1a — nothing may require something production does not have). Before
  // the SQL is applied, opportunities is still company-wide, so the fallback
  // returns the same answer it does today for every role.
  const fetchExistingOpps = useCallback(async () => {
    if (!adminCompany?.id) { setExistingOppIds(new Set()); return; }
    // The same month the insert below plans into, read the same way. Both ends
    // used to shift back a day in Riyadh, so this asked about the previous
    // month's last day through to this month's second-to-last — it flagged the
    // wrong customers as "already planned" and missed the real ones.
    const { start: monthStart, end: monthEnd } = monthBoundsOf(monthKeyOf(new Date()));
    // Who planned it, in parallel; a failure leaves it null (today's rule).
    fetchPlannedByOthers({ companyId: adminCompany.id, monthStart, userId: user?.id })
      .then(setPlannedByOthers)
      .catch(() => setPlannedByOthers(null));

    // try/catch as well as the error object: a missing function comes back as
    // an error, but a network failure throws, and either must land on the
    // fallback rather than leave the marker empty.
    try {
      const { data: rpcIds, error: rpcErr } = await supabase
        .rpc('planned_contacts_this_month', {
          p_company: adminCompany.id,
          p_month: monthStart,
        });
      if (!rpcErr && Array.isArray(rpcIds)) {
        // SETOF uuid comes back as either bare values or one-key rows
        // depending on the client version, so both shapes are read.
        setExistingOppIds(new Set(
          rpcIds
            .map((r) => (typeof r === 'string' ? r : r?.planned_contacts_this_month ?? r?.contact_id))
            .filter(Boolean),
        ));
        return;
      }
    } catch (e) {
      console.warn('CustomerMaster: planned_contacts_this_month unavailable:', e?.message);
    }

    const { data } = await supabase
      .from('opportunities')
      .select('contact_id')
      .eq('company_id', adminCompany.id)
      .eq('status', 'open')
      .gte('expected_month', monthStart)
      .lte('expected_month', monthEnd);
    setExistingOppIds(new Set((data || []).map((o) => o.contact_id).filter(Boolean)));
  }, [adminCompany?.id, user?.id]);

  useEffect(() => { fetchExistingOpps(); }, [fetchExistingOpps]);

  // Blocked = planned this month by SOMEONE ELSE. The same owner may add
  // another item for a customer he already has (the balance of a deal invoiced
  // for less, for instance); another person's open or converted item still
  // blocks, and so does any item when the new one would belong to someone other
  // than the viewer.
  const isBlocked = (customer) => isPlanBlocked({
    customerId: customer.id,
    plannedIds: existingOppIds,
    plannedByOthers,
    newItemOwnerId: customer.owner_id || user?.id,
    viewerId: user?.id,
  });

  // Close the "New This Month" modal on Escape.
  useEffect(() => {
    if (!showNewModal) return;
    const onKey = (e) => { if (e.key === 'Escape') setShowNewModal(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showNewModal]);

  // A contact belongs to a company through its OWNER (contacts.company_id is not
  // reliably populated in this DB), so "all customers of company X" means "owned
  // by a user of company X". Unassigned customers have no owner, so they are
  // scoped by contacts.company_id (which imports stamp).
  const getCompanyUserIds = useCallback(async (cid) => {
    const { data } = await supabase.from('users').select('id').eq('company_id', cid);
    return (data || []).map((u) => u.id);
  }, []);

  // Customers created in the CURRENT calendar month, role-scoped:
  //   salesman            → own customers
  //   manager/supervisor  → full downline (self + team)
  //   director/admin/head → whole company (owner-scoped + unassigned imports)
  // Scoped by OWNER (contacts.company_id is null for owned rows), so the company
  // view mirrors fetchStats rather than a naive contacts.company_id filter.
  // NOTE: declared AFTER getCompanyUserIds — it references that callback in its
  // dependency array, which is evaluated during render (a TDZ crash otherwise).
  const fetchNewThisMonth = useCallback(async () => {
    if (!adminCompany?.id) { setNewThisMonth([]); return; }
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59).toISOString();
    const COLS =
      'id,first_name,last_name,company_name,phone,city,customer_type,created_at,owner_id,owner:users!owner_id(id,full_name)';
    const base = () =>
      supabase
        .from('contacts')
        .select(COLS, { count: 'exact' })
        .gte('created_at', monthStart)
        .lte('created_at', monthEnd)
        .order('created_at', { ascending: false });
    // An import can add more than one page (1,000) of customers in a month.
    const all = async (narrow) => (await fetchAllRows(() => narrow(base()))).data || [];

    let rows = [];
    if (role === 'salesman') {
      rows = await all((q) => q.eq('owner_id', user.id));
    } else if (['manager', 'supervisor'].includes(role)) {
      const teamIds = [user.id, ...teamMembers.map((m) => m.id)].filter(Boolean);
      rows = teamIds.length ? await all((q) => q.in('owner_id', teamIds)) : [];
    } else {
      // director / admin / head → company's assigned (owner in company) + unassigned
      const ownerIds = await getCompanyUserIds(adminCompany.id);
      const owned = ownerIds.length ? await all((q) => q.in('owner_id', ownerIds)) : [];
      const orphan = await all((q) => q.is('owner_id', null).eq('company_id', adminCompany.id));
      const merged = new Map();
      [...owned, ...orphan].forEach((r) => merged.set(r.id, r));
      rows = [...merged.values()].sort(
        (a, b) => new Date(b.created_at) - new Date(a.created_at)
      );
    }
    setNewThisMonth(rows);
  }, [adminCompany?.id, role, user?.id, teamMembers, getCompanyUserIds]);

  useEffect(() => { fetchNewThisMonth(); }, [fetchNewThisMonth]);

  // Does contacts.market exist yet? One tiny probe; any error means "not yet".
  useEffect(() => {
    let cancelled = false;
    supabase
      .from('contacts')
      .select('market')
      .limit(1)
      .then(({ error }) => {
        if (!cancelled) setMarketAvailable(!error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const SELECT_COLS =
    'id,company_name,first_name,last_name,phone,mobile,email,city,region,country,customer_type,last_order_date,notes,source,assigned_at,owner_id,created_at,company_id,owner:users!owner_id(id,full_name,email)';

  const fetchCustomers = useCallback(async () => {
    if (!adminCompany?.id) {
      setCustomers([]);
      return;
    }
    setLoading(true);
    try {
      // Salesmen only ever see customers assigned to them, so there is no
      // "unassigned" bucket for them — short-circuit to an empty list.
      if (statusFilter === 'unassigned' && role === 'salesman') {
        setCustomers([]);
        return;
      }

      // Owner ids are resolved once; the query itself is rebuilt for each page.
      const ownerIds = !selectedSalesman && statusFilter !== 'unassigned'
        && !['salesman', 'manager', 'supervisor'].includes(role)
        ? await getCompanyUserIds(adminCompany.id)
        : null;
      const makeQuery = () => {
      let query = supabase
        .from('contacts')
        .select(marketAvailable ? `${SELECT_COLS},market` : SELECT_COLS, { count: 'exact' })
        .order('company_name', { ascending: true });

      if (statusFilter === 'unassigned') {
        // Unassigned = no owner, scoped to the company via company_id.
        query = query.is('owner_id', null).eq('company_id', adminCompany.id);
      } else if (selectedSalesman) {
        // Drilled into one salesman (the selector only offers in-scope members).
        query = query.eq('owner_id', selectedSalesman);
        if (statusFilter !== 'all') query = query.eq('customer_type', statusFilter);
      } else if (role === 'salesman') {
        query = query.eq('owner_id', user.id);
        if (statusFilter !== 'all') query = query.eq('customer_type', statusFilter);
      } else if (['manager', 'supervisor'].includes(role)) {
        // Team lead "All" → the full downline (self + every member below them).
        const teamIds = [user.id, ...teamMembers.map((m) => m.id)].filter(Boolean);
        query = query.in('owner_id', teamIds.length ? teamIds : ['00000000-0000-0000-0000-000000000000']);
        if (statusFilter !== 'all') query = query.eq('customer_type', statusFilter);
      } else {
        // admin / director / head → all of the company's assigned customers,
        // scoped by the owner's company.
        query = query.in('owner_id', ownerIds.length ? ownerIds : ['00000000-0000-0000-0000-000000000000']);
        if (statusFilter !== 'all') query = query.eq('customer_type', statusFilter);
      }

      // Market narrows whichever list the branches above built, alongside the
      // status cards rather than instead of them.
      if (marketAvailable && marketFilter !== 'all') query = query.eq('market', marketFilter);
      return query;
      };

      // Paged: one request stops at 1,000 rows (IMDADAT has 1,713 unassigned).
      const { data, error } = await fetchAllRows(makeQuery);
      if (error) console.error('fetchCustomers error:', error);
      setCustomers(data || []);
    } finally {
      setLoading(false);
    }
  }, [adminCompany?.id, statusFilter, role, user?.id, getCompanyUserIds, selectedSalesman, teamMembers, marketAvailable, marketFilter]);

  // Stats are computed from the full list of customers the user can access,
  // independent of the active status filter — so the numbers stay stable when
  // the user clicks between tabs (Total does not shrink to the filtered view).
  const fetchStats = useCallback(async () => {
    if (!adminCompany?.id) {
      setAllCustomers([]);
      return;
    }
    const COLS = 'id,owner_id,customer_type,owner:users!owner_id(id,full_name,role,is_active)';
    // Every read is paged, so the cards count every customer, not the first
    // 1,000 a single request returns.
    const all = async (narrow) =>
      (await fetchAllRows(() => narrow(supabase.from('contacts').select(COLS, { count: 'exact' })))).data || [];
    const unassigned = () => all((q) => q.is('owner_id', null).eq('company_id', adminCompany.id));

    let rows = [];
    if (selectedSalesman) {
      // Drilled into one salesman → their assigned book only (no unassigned).
      rows = await all((q) => q.eq('owner_id', selectedSalesman));
    } else if (role === 'salesman') {
      rows = await all((q) => q.eq('owner_id', user.id));
    } else if (['manager', 'supervisor'].includes(role)) {
      // Team lead → full downline (self + everyone below) plus unassigned.
      const scopeIds = [user.id, ...teamMembers.map((m) => m.id)].filter(Boolean);
      const owned = scopeIds.length ? await all((q) => q.in('owner_id', scopeIds)) : [];
      rows = [...owned, ...(await unassigned())];
    } else {
      // admin / director / head → company's assigned (owner in company) + unassigned
      const ownerIds = await getCompanyUserIds(adminCompany.id);
      const owned = ownerIds.length ? await all((q) => q.in('owner_id', ownerIds)) : [];
      rows = [...owned, ...(await unassigned())];
    }
    setAllCustomers(rows);
    // The "All" load is status-independent, so it is the full set of owners in scope.
    if (!selectedSalesman) setRecordOwners((prev) => addRecordOwners(prev, rows));
  }, [adminCompany?.id, role, user?.id, getCompanyUserIds, selectedSalesman, teamMembers]);

  // The drill-down list: team plus owners of customers in scope. Scope queries
  // above keep using teamMembers.
  const selectorMembers = useMemo(
    () => withRecordOwners(teamMembers, recordOwners),
    [teamMembers, recordOwners],
  );

  const fetchSalesmen = useCallback(async () => {
    if (!adminCompany?.id || !canAssign) return;
    const { data } = await supabase
      .from('users')
      .select('id,full_name,email,role')
      .eq('company_id', adminCompany.id)
      .eq('is_active', true)
      .in('role', ['salesman', 'supervisor'])
      .order('full_name', { ascending: true });
    setSalesmen(data || []);
  }, [adminCompany?.id, canAssign]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);
  // Not while customers are ticked for a bulk assignment.
  useIdleRefresh(() => { if (selected.size === 0) { fetchCustomers(); fetchStats(); } });

  useEffect(() => {
    if (canAssign) fetchSalesmen();
  }, [fetchSalesmen, canAssign]);

  // Client-side search filter
  const filtered = customers.filter(
    (c) =>
      !search ||
      c.company_name?.toLowerCase().includes(search.toLowerCase()) ||
      c.phone?.includes(search) ||
      c.first_name?.toLowerCase().includes(search.toLowerCase()) ||
      c.owner?.full_name?.toLowerCase().includes(search.toLowerCase())
  );

  // Stats from the full accessible list (unaffected by the active filter)
  const stats = {
    total: allCustomers.length,
    unassigned: allCustomers.filter((c) => !c.owner_id).length,
    active: allCustomers.filter((c) => c.customer_type === 'active').length,
    inactive: allCustomers.filter((c) => c.customer_type === 'inactive').length,
    dormant: allCustomers.filter((c) => c.customer_type === 'dormant').length,
    prospect: allCustomers.filter((c) => c.customer_type === 'prospect').length,
  };

  // Bulk updates go in batches: with lists past 1,000 rows a "select all" puts
  // every id in the request URL, and ~1,700 uuids are far beyond what a URL
  // can carry. Returns the ids the database actually changed.
  const updateContactsInBatches = async (ids, patch, size = 200) => {
    const changed = new Set();
    let firstError = null;
    for (let i = 0; i < ids.length; i += size) {
      const { data, error } = await supabase
        .from('contacts')
        .update(patch)
        .in('id', ids.slice(i, i + size))
        .select('id');
      if (error) firstError = firstError || error;
      else (data || []).forEach((r) => changed.add(r.id));
    }
    return { changed, error: firstError };
  };

  const handleBulkAssign = async () => {
    if (!bulkOwner || selected.size === 0) return;
    const ids = [...selected];
    const now = new Date().toISOString();
    const { changed, error } = await updateContactsInBatches(ids, {
      owner_id: bulkOwner,
      assigned_by: user.id,
      assigned_at: now,
      updated_at: now,
    });
    const failedIds = ids.filter((id) => !changed.has(id));
    if (failedIds.length) {
      console.error('handleBulkAssign:', error || `${failedIds.length} rows not updated`, failedIds);
      alert(`${changed.size} assigned · ${failedIds.length} couldn't be assigned${error ? ` (${error.message})` : ' (no permission to edit them)'}. They stay selected.`);
    }
    setSelected(new Set(failedIds));
    setBulkOwner('');
    fetchCustomers();
    fetchStats();
  };

  // Bulk "Set Market". Unlike the assign action above, this counts what the
  // database actually changed: an UPDATE that RLS refuses returns no error, the
  // row is just not updated. So the ids come back (.select('id')) and anything
  // missing is reported, and stays selected so it can be seen and retried.
  const handleBulkSetMarket = async () => {
    if (!bulkMarket || selected.size === 0) return;
    const ids = [...selected];
    const label = MARKET_LABEL[bulkMarket];
    setApplyingMarket(true);
    setMarketResult(null);
    const { changed: changedIds, error } = await updateContactsInBatches(
      ids, { market: bulkMarket, updated_at: new Date().toISOString() });
    setApplyingMarket(false);

    const failedIds = ids.filter((id) => !changedIds.has(id));
    const changed = changedIds.size;
    const plural = (n) => `${n} customer${n === 1 ? '' : 's'}`;
    let text = `${plural(changed)} set to ${label}`;
    if (failedIds.length) {
      text += ` · ${failedIds.length} couldn't be changed`;
      text += error ? ` (${error.message})` : ' (no permission to edit them)';
      console.error('handleBulkSetMarket:', error || `${failedIds.length} rows not updated`, failedIds);
    }
    setMarketResult({ tone: failedIds.length ? (changed ? 'warn' : 'error') : 'ok', text });
    setSelected(new Set(failedIds));
    setBulkMarket('');
    fetchCustomers();
  };

  const handleSelectAll = (checked) => {
    if (checked) {
      setSelected(new Set(filtered.map((c) => c.id)));
    } else {
      setSelected(new Set());
    }
  };

  const handleToggleSelect = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // ── Inline plan-an-opportunity ─────────────────────────────────────────────
  // Open the SAR input on a row. Rows already added this session or already in
  // Opportunities this month are inert. Clicking the open row again closes it.
  const handlePlanClick = (customer) => {
    if (addedIds.has(customer.id) || isBlocked(customer)) return;
    if (activeRow === customer.id) {
      setActiveRow(null);
      setInlineAmount('');
      return;
    }
    setActiveRow(customer.id);
    setInlineAmount('');
    setTimeout(() => inlineInputRef.current?.focus(), 50);
  };

  // Save the typed amount as a single Opportunity for this customer.
  const handleInlineSave = async (customer) => {
    const amount = parseFloat(inlineAmount);
    if (!amount || amount <= 0) {
      inlineInputRef.current?.focus();
      return;
    }
    // NOT lock-gated, deliberately. This is the other way to ADD to a plan, and
    // an approved plan never stops the owner adding new work to the month — the
    // same rule the Current Sales Plan tab's Add follows. An approved plan freezes
    // the rows it was approved with; it does not close the month.
    setSavingId(customer.id);
    try {
      // The first of the month this customer is being planned into, from LOCAL
      // date parts. Built through toISOString(), a local midnight becomes 21:00
      // the previous day in Riyadh, so every row added here was stamped with the
      // PREVIOUS month's last day — 1 October saved 2026-09-30. Every October
      // screen then missed it: the plan total, the submit gate, Planned Gap and
      // the KPI strip's Planned all window on the month's own first-to-last day.
      const expectedMonth = monthKeyOf(new Date());
      const customerName =
        customer.company_name ||
        `${customer.first_name || ''} ${customer.last_name || ''}`.trim() ||
        'Unnamed customer';
      const ownerId = customer.owner_id || user?.id;
      // Session 52a: the same owner may still add a second item (a deal's
      // balance, for instance) — but is asked first, and says why.
      const g = await duplicateGuard.askPlanItem({
        companyId: adminCompany?.id, ownerId, contactId: customer.id, customerName, month: expectedMonth,
      });
      if (g.action === 'cancel') return;
      const { error } = await supabase.from('opportunities').insert({
        company_id:     adminCompany?.id,
        // Opportunity belongs to the customer's assigned salesman (falls back to
        // the acting user for unassigned customers).
        owner_id:       ownerId,
        created_by:     user?.id,
        contact_id:     customer.id,
        customer_name:  customerName,
        customer_type:  'existing',
        planned_amount: amount,
        expected_month: expectedMonth,
        status:         'open',
        ...(g.reason ? { notes: withDuplicateReason(null, g.reason) } : {}),
      });
      if (error) throw error;

      setAddedIds((prev) => new Set([...prev, customer.id]));
      setExistingOppIds((prev) => new Set([...prev, customer.id]));
      setActiveRow(null);
      setInlineAmount('');
      onPlanChange?.();
      emitNextStep({ kind: 'planItemAdded', month: expectedMonth });
    } catch (err) {
      console.error('Save opp:', err);
      alert(`Could not create sales plan item: ${err.message || err}`);
    } finally {
      setSavingId(null);
    }
  };

  const statCards = [
    { key: 'all',        label: 'Total',      value: stats.total,      color: 'text-gray-700',    ring: 'ring-gray-300' },
    { key: 'unassigned', label: 'Unassigned',  value: stats.unassigned, color: 'text-red-700',     ring: 'ring-red-300' },
    { key: 'active',     label: 'Active',      value: stats.active,     color: 'text-emerald-700', ring: 'ring-emerald-300' },
    { key: 'inactive',   label: 'Inactive',    value: stats.inactive,   color: 'text-gray-500',    ring: 'ring-gray-300' },
    { key: 'dormant',    label: 'Dormant',     value: stats.dormant,    color: 'text-amber-700',   ring: 'ring-amber-300' },
    { key: 'prospect',   label: 'Prospect',    value: stats.prospect,   color: 'text-blue-700',    ring: 'ring-blue-300' },
  ];

  const emptyMessage = () => {
    if (search) return `No customers match "${search}"`;
    if (statusFilter === 'unassigned') return 'No unassigned customers';
    if (statusFilter !== 'all') return `No ${statusFilter} customers`;
    if (marketFilter !== 'all') return `No ${MARKET_LABEL[marketFilter]} customers`;
    return 'No customers yet. Add your first customer.';
  };

  return (
    <div className="space-y-4">
      {!adminCompany ? (
        <div className="flex flex-col items-center justify-center py-24 text-muted-foreground gap-3">
          <Icon name="Building2" size={40} className="opacity-30" />
          <p className="text-sm">Select a company above to manage customers</p>
        </div>
      ) : (
        <>
          {/* Action bar */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative flex-1 min-w-48">
              <Icon
                name="Search"
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
              />
              <input
                type="text"
                placeholder="Search company, phone, name, salesman…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full text-sm pl-9 pr-3 py-2 border border-border rounded-xl bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>

            {canDrillDown && selectorMembers.length > 0 && (
              <SalesmanSelector
                value={selectedSalesman}
                onChange={(id) => { setSelectedSalesman(id); setSelected(new Set()); }}
                teamMembers={selectorMembers}
              />
            )}

            {marketAvailable && (
              <select
                value={marketFilter}
                onChange={(e) => { setMarketFilter(e.target.value); setSelected(new Set()); }}
                aria-label="Market"
                className="text-sm border border-border rounded-xl px-3 py-2 bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="all">All Markets</option>
                <option value="domestic">Domestic</option>
                <option value="export">Export</option>
              </select>
            )}

            <button
              data-edit onClick={() => setShowAdd(true)}
              className="flex items-center gap-1.5 px-3 py-2 text-sm bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 transition-colors whitespace-nowrap"
            >
              <Icon name="Plus" size={14} />
              Add Customer
            </button>
          </div>

          {/* Stats row */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {statCards.map(({ key, label, value, color, ring }) => {
              const isActive = statusFilter === key;
              // Unassigned customers need attention — flag the card red when any exist
              const unassignedAlert = key === 'unassigned' && value > 0 && !isActive;
              return (
                <button
                  key={key}
                  onClick={() => { setStatusFilter(key); setSelected(new Set()); }}
                  className={`rounded-xl border p-3 text-center transition-all ${
                    isActive
                      ? `bg-primary text-primary-foreground ring-2 ${ring}`
                      : unassignedAlert
                        ? 'bg-red-50 border-red-200 hover:border-red-300'
                        : 'bg-card hover:bg-accent/40 border-border'
                  }`}
                >
                  <p className={`text-xl font-bold ${
                    isActive ? 'text-primary-foreground' : unassignedAlert ? 'text-red-600' : color
                  }`}>
                    {value}
                  </p>
                  <p className={`text-xs mt-0.5 ${
                    isActive ? 'text-primary-foreground/80' : unassignedAlert ? 'text-red-500' : 'text-muted-foreground'
                  }`}>
                    {label}
                  </p>
                </button>
              );
            })}

            {/* New This Month — opens a modal instead of filtering the table */}
            <button
              data-edit onClick={() => setShowNewModal(true)}
              className={`rounded-xl border p-3 text-center transition-all ${
                newThisMonth.length > 0
                  ? 'bg-emerald-50 border-emerald-200 hover:border-emerald-300'
                  : 'bg-card hover:bg-accent/40 border-border'
              }`}
            >
              <p className={`text-xl font-bold ${
                newThisMonth.length > 0 ? 'text-emerald-600' : 'text-gray-400'
              }`}>
                {newThisMonth.length}
              </p>
              <p className={`text-xs mt-0.5 ${
                newThisMonth.length > 0 ? 'text-emerald-600' : 'text-muted-foreground'
              }`}>
                New This Month
              </p>
              {newThisMonth.length > 0 && (
                <p className="text-[10px] mt-0.5 text-emerald-500">
                  {new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
                </p>
              )}
            </button>
          </div>

          {/* Session summary — opportunities planned inline in this session */}
          {addedIds.size > 0 && (
            <div className="flex items-center gap-2 px-4 py-2.5 bg-emerald-50 border border-emerald-100 rounded-xl">
              <Icon name="CheckCircle2" size={15} className="text-emerald-600 flex-shrink-0" />
              <p className="text-sm text-emerald-700">
                <strong>{addedIds.size}</strong>{' '}
                sales plan item{addedIds.size > 1 ? 's' : ''} added to Planning this session
              </p>
              {onGoToOpportunities && (
                <button
                  onClick={onGoToOpportunities}
                  className="ml-auto text-xs text-emerald-600 font-medium hover:text-emerald-800 flex items-center gap-1"
                >
                  View in Current Sales Plan
                  <Icon name="ArrowRight" size={12} />
                </button>
              )}
            </div>
          )}

          {/* Bulk assign bar (assign-to-salesman only) */}
          {selected.size > 0 && canAssign && (
            <div className="flex items-center gap-3 bg-primary/5 border border-primary/20 rounded-xl px-4 py-2.5 flex-wrap">
              <span className="text-sm font-medium text-primary">
                {selected.size} selected
              </span>
              <select
                value={bulkOwner}
                onChange={(e) => setBulkOwner(e.target.value)}
                className="flex-1 min-w-40 text-sm border border-border rounded-lg px-2 py-1.5 bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="">— Assign to salesman —</option>
                {salesmen.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.email})
                  </option>
                ))}
              </select>
              <button
                data-edit onClick={handleBulkAssign}
                disabled={!bulkOwner}
                className="px-4 py-1.5 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Assign
              </button>
              {marketAvailable && (
                <div className="flex items-center gap-2 flex-wrap sm:border-l sm:border-primary/20 sm:pl-3">
                  <select
                    value={bulkMarket}
                    onChange={(e) => setBulkMarket(e.target.value)}
                    aria-label="Set market"
                    className="text-sm border border-border rounded-lg px-2 py-1.5 bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
                  >
                    <option value="">— Set market —</option>
                    <option value="domestic">Domestic</option>
                    <option value="export">Export</option>
                  </select>
                  <button
                    data-edit onClick={handleBulkSetMarket}
                    disabled={!bulkMarket || applyingMarket}
                    className="px-4 py-1.5 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {applyingMarket ? 'Setting…' : 'Set Market'}
                  </button>
                </div>
              )}
              <button
                onClick={() => { setSelected(new Set()); setBulkOwner(''); }}
                className="text-sm text-muted-foreground hover:text-foreground transition-colors ml-auto"
              >
                Clear
              </button>
            </div>
          )}

          {/* Set Market result */}
          {marketResult && (
            <div
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border ${
                marketResult.tone === 'ok'
                  ? 'bg-emerald-50 border-emerald-100 text-emerald-700'
                  : marketResult.tone === 'warn'
                    ? 'bg-amber-50 border-amber-200 text-amber-800'
                    : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              <Icon
                name={marketResult.tone === 'ok' ? 'CheckCircle2' : 'AlertTriangle'}
                size={15}
                className="flex-shrink-0"
              />
              <p className="text-sm">{marketResult.text}</p>
              <button
                onClick={() => setMarketResult(null)}
                aria-label="Dismiss"
                className="ml-auto opacity-60 hover:opacity-100"
              >
                <Icon name="X" size={14} />
              </button>
            </div>
          )}

          {/* Table */}
          <div className="bg-card rounded-xl border border-border overflow-hidden relative">
            {loading && (
              <div className="absolute inset-0 bg-background/60 flex items-center justify-center z-10 rounded-xl">
                <Icon name="Loader2" size={28} className="text-primary animate-spin" />
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    {canAssign && (
                      <th className="px-4 py-3 w-10">
                        <input
                          type="checkbox"
                          checked={filtered.length > 0 && filtered.every((c) => selected.has(c.id))}
                          onChange={(e) => handleSelectAll(e.target.checked)}
                          className="rounded border-border"
                        />
                      </th>
                    )}
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Company</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Contact</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Phone</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">City</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Status</th>
                    {marketAvailable && (
                      <th className="px-4 py-3 text-left font-medium text-muted-foreground">Market</th>
                    )}
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Assigned To</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Last Order</th>
                    {showForecast && (
                      <th className="px-4 py-3 text-right font-medium text-muted-foreground whitespace-nowrap"
                        title={`ERP forecast for this month, SAR (${forecast.locked ? 'locked' : 'preview'} forecast of ${forecast.runMonth}, with approved adjustments). Below: the next 12 months.`}
                        data-testid="plan-forecast-head">
                        Forecast
                      </th>
                    )}
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Plan</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.length === 0 ? (
                    <tr>
                      <td
                        colSpan={(canAssign ? 9 : 8) + (marketAvailable ? 1 : 0) + (showForecast ? 1 : 0)}
                        className="px-4 py-16 text-center text-muted-foreground text-sm"
                      >
                        <div className="flex flex-col items-center gap-2">
                          <Icon name="Users" size={32} className="opacity-25" />
                          <span>{emptyMessage()}</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filtered.map((c) => {
                      const isRowActive = activeRow === c.id;
                      const isAdded = addedIds.has(c.id);
                      const isExisting = isBlocked(c) && !isAdded;
                      // Already in his own plan this month, and still his to add to.
                      const isOwnPlanned = !isExisting && !isAdded && existingOppIds.has(c.id);
                      const isSaving = savingId === c.id;
                      return (
                      <tr
                        key={c.id}
                        onClick={() => setActiveCustomer(c)}
                        className={`border-t border-border cursor-pointer transition-colors ${
                          isRowActive
                            ? 'bg-primary/5'
                            : isAdded
                              ? 'bg-emerald-50'
                              : isExisting
                                ? 'bg-muted/40'
                                : 'hover:bg-accent/30'
                        }`}
                      >
                        {canAssign && (
                          <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={selected.has(c.id)}
                              onChange={() => handleToggleSelect(c.id)}
                              className="rounded border-border"
                            />
                          </td>
                        )}
                        <td className="px-4 py-3 font-medium max-w-[180px]">
                          <span className="truncate block">{c.company_name}</span>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {[c.first_name, c.last_name].filter(Boolean).join(' ') || '—'}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{c.phone || c.mobile || '—'}</td>
                        <td className="px-4 py-3 text-muted-foreground">{c.city || '—'}</td>
                        <td className="px-4 py-3">
                          <StatusBadge type={c.customer_type} />
                        </td>
                        {marketAvailable && (
                          <td className="px-4 py-3">
                            <MarketBadge market={c.market} />
                          </td>
                        )}
                        <td className="px-4 py-3">
                          {c.owner ? (
                            <div className="flex items-center gap-2">
                              <div className="w-6 h-6 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-semibold shrink-0">
                                {c.owner.full_name?.charAt(0)?.toUpperCase() || '?'}
                              </div>
                              <span className="text-sm truncate max-w-[120px]">{c.owner.full_name}</span>
                            </div>
                          ) : (
                            <span className="text-xs text-red-500 font-medium">Unassigned</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">
                          {c.last_order_date
                            ? new Date(c.last_order_date).toLocaleDateString('en-GB', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                              })
                            : '—'}
                        </td>

                        {showForecast && (
                          <td className="px-4 py-3 text-right">
                            <ForecastCell fc={forecast.byContact.get(c.id)} month={forecastMonth} why={forecastWhy.get(c.id)} />
                          </td>
                        )}

                        {/* Plan → inline opportunity */}
                        <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                          {isRowActive ? (
                            <div className="flex items-center justify-end gap-1.5">
                              <div className="relative flex items-center">
                                <span className="absolute left-2.5 text-xs text-muted-foreground font-medium pointer-events-none">
                                  SAR
                                </span>
                                <input
                                  ref={inlineInputRef}
                                  type="number"
                                  min="0"
                                  inputMode="decimal"
                                  value={inlineAmount}
                                  onChange={(e) => setInlineAmount(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleInlineSave(c);
                                    if (e.key === 'Escape') { setActiveRow(null); setInlineAmount(''); }
                                  }}
                                  placeholder={showForecast && forecast.byContact.get(c.id)?.months.get(forecastMonth)?.value > 0
                                    ? sar0(forecast.byContact.get(c.id).months.get(forecastMonth).value).replace(/,/g, '')
                                    : '0'}
                                  className="w-28 pl-10 pr-2 py-1.5 border-2 border-primary/50 rounded-xl text-sm tabular-nums text-right bg-background focus:outline-none focus:ring-2 focus:ring-primary/30"
                                />
                              </div>
                              <button
                                data-edit onClick={() => handleInlineSave(c)}
                                disabled={!inlineAmount || isSaving}
                                className="flex items-center gap-1 px-3 py-1.5 bg-primary text-primary-foreground text-xs font-semibold rounded-xl hover:bg-primary/90 transition-colors disabled:opacity-50 whitespace-nowrap"
                              >
                                {isSaving ? (
                                  <Icon name="Loader2" size={12} className="animate-spin" />
                                ) : (
                                  <Icon name="Plus" size={12} />
                                )}
                                Add
                              </button>
                              <button
                                onClick={() => { setActiveRow(null); setInlineAmount(''); }}
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                              >
                                <Icon name="X" size={13} />
                              </button>
                            </div>
                          ) : isAdded ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600">
                              <Icon name="CheckCircle2" size={13} />
                              Added ✓
                            </span>
                          ) : isExisting ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600">
                              <Icon name="AlertTriangle" size={12} />
                              In Current Sales Plan
                            </span>
                          ) : (
                            <button
                              data-edit onClick={() => handlePlanClick(c)}
                              data-testid={isOwnPlanned ? 'plan-again' : undefined}
                              title={isOwnPlanned ? 'Already in your Current Sales Plan this month — this adds another item' : undefined}
                              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary transition-colors"
                            >
                              {isOwnPlanned ? 'In your plan · add another' : 'Click to plan'}
                              <Icon name="ArrowRight" size={12} />
                            </button>
                          )}
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Modals */}
      <AddCustomerModal
        isOpen={showAdd}
        onClose={() => setShowAdd(false)}
        onSuccess={() => { setShowAdd(false); fetchCustomers(); fetchStats(); fetchNewThisMonth(); }}
        adminCompany={adminCompany}
        canAssign={canAssign}
      />

      <CustomerDetailDrawer
        customer={activeCustomer}
        isOpen={!!activeCustomer}
        onClose={() => setActiveCustomer(null)}
        onUpdated={() => { setActiveCustomer(null); fetchCustomers(); fetchStats(); fetchNewThisMonth(); }}
        canAssign={canAssign}
        companyId={adminCompany?.id}
      />

      {/* New Customers This Month modal */}
      {showNewModal && (
        <>
          <div
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm"
            onClick={() => setShowNewModal(false)}
          />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="bg-card rounded-2xl shadow-2xl w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden border border-border">
              {/* Header */}
              <div className="px-6 py-4 border-b border-border flex items-center justify-between flex-shrink-0 bg-emerald-50">
                <div>
                  <h2 className="text-base font-semibold text-emerald-800">
                    New Customers This Month
                  </h2>
                  <p className="text-xs text-emerald-600 mt-0.5">
                    {new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
                    {' · '}
                    {newThisMonth.length} customer{newThisMonth.length !== 1 ? 's' : ''}
                  </p>
                </div>
                <button
                  onClick={() => setShowNewModal(false)}
                  className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-emerald-100 transition-colors"
                >
                  <Icon name="X" size={16} className="text-emerald-700" />
                </button>
              </div>

              {/* Body */}
              <div className="flex-1 overflow-y-auto">
                {newThisMonth.length === 0 ? (
                  <div className="text-center py-12">
                    <Icon name="UserPlus" size={30} className="opacity-25 mx-auto mb-2" />
                    <p className="text-sm text-muted-foreground">
                      No new customers added this month
                    </p>
                  </div>
                ) : (
                  <div>
                    <div className="grid grid-cols-[1fr_1fr_90px_70px] gap-3 px-5 py-2.5 bg-muted/40 border-b border-border text-xs font-medium text-muted-foreground uppercase tracking-wide sticky top-0">
                      <span>Customer</span>
                      <span>Assigned To</span>
                      <span>City</span>
                      <span>Added</span>
                    </div>
                    {newThisMonth.map((customer, i) => (
                      <div
                        key={customer.id}
                        className={`grid grid-cols-[1fr_1fr_90px_70px] gap-3 px-5 py-3.5 border-b border-border last:border-0 items-center ${
                          i % 2 === 0 ? 'bg-card' : 'bg-muted/20'
                        }`}
                      >
                        {/* Customer */}
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-foreground truncate">
                            {customer.company_name ||
                              `${customer.first_name || ''} ${customer.last_name || ''}`.trim() ||
                              '—'}
                          </p>
                          {customer.phone && (
                            <p className="text-xs text-muted-foreground mt-0.5 truncate">
                              {customer.phone}
                            </p>
                          )}
                        </div>

                        {/* Assigned to */}
                        <div className="flex items-center gap-2 min-w-0">
                          {customer.owner ? (
                            <>
                              <div className="w-6 h-6 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold flex-shrink-0">
                                {customer.owner.full_name?.charAt(0)?.toUpperCase() || '?'}
                              </div>
                              <span className="text-xs text-muted-foreground truncate">
                                {customer.owner.full_name}
                              </span>
                            </>
                          ) : (
                            <span className="text-xs text-red-500 font-medium">Unassigned</span>
                          )}
                        </div>

                        {/* City */}
                        <p className="text-xs text-muted-foreground truncate">
                          {customer.city || '—'}
                        </p>

                        {/* Added */}
                        <p className="text-xs text-muted-foreground whitespace-nowrap">
                          {new Date(customer.created_at).toLocaleDateString('en-GB', {
                            day: 'numeric',
                            month: 'short',
                          })}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="px-6 py-4 border-t border-border flex-shrink-0 flex justify-end">
                <button
                  onClick={() => setShowNewModal(false)}
                  className="px-4 py-2 text-sm border border-border rounded-xl text-muted-foreground hover:bg-accent transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </>
      )}
      {duplicateGuard.dialog}
    </div>
  );
}
