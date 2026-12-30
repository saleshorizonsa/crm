import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "../../../i18n";
import { STATUS, levelTotals, divisionFor } from "../../../utils/forecastSimple";
import {
  listRuns, runForPage, divisionNames, historyForPage, attributionForPage,
  runsForMe, historyForMe, orgUsers, listAdjustments, proposeAdjustment, lockedAdjustments,
} from "../../../services/forecastSimpleService";
import {
  next12Months, applyAdjustments, changesSince, previousLocked, lockDue, lockedHistory,
} from "../../../utils/forecastAdjust";
import { groupChoices, ownerChoices } from "../../../utils/forecastNewCustomers";
import { listBatches, batchMonths, companyMonths, companyUsers, customerRegions } from "../../../services/erpService";
import {
  pickRun, actualByMonth, actualWindow, historyBack, monthRows, soFar, customerRows, companyError, addMonths,
  parseView, viewKey, inView, backtestFor, forecastByMonth, rangeWith, historyRows, historyByMonth,
  chartPoints, groupRows, accuracyOf, tonsByGroupMonth, newCustomersFor, withNewCustomers, teamsOf, teamTotals, regionTotals,
} from "../../../utils/erpForecastView";
import { regionsOf, regionName } from "../../../utils/erpRegions";
import { exportView, exportTons, boardPdf } from "../../../utils/erpForecastExport";
import { Note, Section, Table, Td, SAR, pctText, monthLabel, dayLabel, Btn } from "../../settings/components/erp/ui";
import ForecastChart from "./erp/ForecastChart";
import AccuracyPanel from "./erp/AccuracyPanel";
import CustomerDetail from "./erp/CustomerDetail";
import AdjustmentsPanel from "./erp/AdjustmentsPanel";
import ChangeLog from "./erp/ChangeLog";
import CyclePanel from "./erp/CyclePanel";
import TargetDraftPanel from "./erp/TargetDraftPanel";
import { viewOnlyActive } from "utils/viewOnly";

// The two forecasts' blocks in the month table.
const BLIND_BG = "bg-slate-100/70";
const ADJUSTED_BG = "bg-blue-50/80";

/**
 * FORECAST PAGE → ERP FORECAST (20 Dec 2026; Phase A 21 Dec 2026). The company's
 * official forecast: the ERP forecast run made in Settings → ERP data → Forecast,
 * read only here. ERP sales only — CRM deals are not added (user's decision, 20 Dec 2026).
 * Admin, director, head and manager (the roles that can read ERP data).
 *
 * Phase A: a view selector (company / one division / one salesman) that every part
 * follows; product groups in SAR and tons; a chart of 24 months actual + 12 months
 * forecast with its range; accuracy by month, 3 months and year; a customer drill-down;
 * exports (Excel of the view, tons for production, one-page PDF for the board).
 * The company view keeps its actual from the batches' month totals (all ERP sales, as
 * before); a division or salesman view takes actual from the ERP lines put under
 * divisions and salesmen by the model's own rule.
 *
 * Phase B (21 Dec 2026, migrations/forecast_phase_b.sql; on only once that file is
 * applied — phaseB): a manager, supervisor or salesman ("scoped") sees only his own
 * and his team's customers — runs and ERP history through forecast_runs_for_me /
 * forecast_history_for_me, lines and back-test through row-level security; no
 * company totals. Adjustments (propose / approve / reject), the forecast with the
 * approved adjustments ("Adjusted") beside the model, the draft (newer preview)
 * beside the official locked forecast, a lock reminder, the changes since the last
 * locked forecast and the locked forecasts against actual.
 */
const STATUS_AR = { active: "نشط", at_risk: "معرّض للخطر", lapsed: "منقطع", lost: "مفقود", sparse: "متقطع" };
const n0 = (x) => SAR(x, 0);
const t0 = (x) => SAR(x, 0);
const SHOW = 25;

export default function ErpForecastView({ companyId, companyName, canRun, scoped = false, ownTeam = false, phaseB = false, me = null, canLock = false }) {
  const { language } = useLanguage();
  const L = (en, ar) => (language === "ar" ? ar : en);
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true });
  const [hist, setHist] = useState({ loading: true, rows: null, error: null });
  const [attrib, setAttrib] = useState(null);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(SHOW);
  const [viewSel, setViewSel] = useState("company");
  const [chartUnit, setChartUnit] = useState("value");
  const [openKey, setOpenKey] = useState(null);
  // Customer charts show 60 months (22 Dec 2026, was 36): the 36 months before the page's 24 are read once, when a customer is first opened.
  const [older, setOlder] = useState({ runId: null, loading: false, rows: null, failed: false });
  const [lostChanged, setLostChanged] = useState(new Map());
  const [pdf, setPdf] = useState(false);
  const [which, setWhich] = useState("official");
  const [basis, setBasis] = useState("adjusted");
  const [adj, setAdj] = useState({ rows: [], error: null });
  const [prevData, setPrevData] = useState(null);
  const [lockedAdj, setLockedAdj] = useState(new Map());
  const [exportErr, setExportErr] = useState("");
  const boardRef = useRef(null);

  const [base, setBase] = useState({ loading: true });
  // All ERP sales per month: null until read. The page does not wait for it (29 Dec 2026).
  const [companyActual, setCompanyActual] = useState(null);
  const [regionOf, setRegionOf] = useState(null); // customer key → region; null = no region view
  useEffect(() => {
    let alive = true;
    setBase({ loading: true });
    setAttrib(null);
    setCompanyActual(null);
    setRegionOf(null);
    setViewSel("company"); // another company has other teams, regions and salesmen
    if (!scoped) customerRegions(companyId).then((x) => { if (alive) setRegionOf(regionsOf(x)); }).catch(() => {});
    (async () => {
      try {
        // Everything in parallel: runs, names, batches and the monthly actuals do not wait for each other.
        // A scoped user (Phase B) reads no batch, no company total and no customer meta.
        const batchesP = scoped ? Promise.resolve([]) : listBatches(companyId);
        const monthsP = scoped ? Promise.resolve([]) : companyMonths(companyId)
          .then((all) => (all ? [all] : batchesP.then((batches) => Promise.all(batches.filter((b) => b.status !== "rejected").map((b) => batchMonths(b.id))))));
        if (!scoped) {
          monthsP.then((months) => { if (alive) setCompanyActual(actualByMonth(months)); })
            .catch((e) => { if (alive) setBase({ loading: false, error: e.message }); });
        }
        const namesP = Promise.all([divisionNames(companyId), companyUsers(companyId).catch(() => [])]);
        const orgP = phaseB ? orgUsers(companyId) : Promise.resolve([]);
        const attribP = scoped ? Promise.resolve(null) : attributionForPage(companyId).catch(() => null);
        attribP.then((a) => { if (alive) setAttrib(a || { meta: [], groupDivisions: new Map(), ownerDivisions: new Map() }); });
        const runs = scoped ? await runsForMe(companyId) : await listRuns(companyId);
        const [[divisions, users], batches, org] = await Promise.all([namesP, batchesP, orgP]);
        if (!alive) return;
        setBase((b) => (b.error ? b : {
          loading: false, runs, batches, org, divisions,
          users: Object.fromEntries((users || []).concat(org || []).map((u) => [u.id, u.full_name || u.email])),
        }));
      } catch (e) {
        if (alive) setBase({ loading: false, error: e.message });
      }
    })();
    return () => { alive = false; };
  }, [companyId, scoped, phaseB]);

  // The run shown: the official (latest locked, else latest preview) or, in Phase B, the draft (the newer preview).
  const picked = useMemo(() => (base.runs ? pickRun(base.runs) : { run: null, newerPreview: null }), [base.runs]);
  const chosen = phaseB && which === "draft" && picked.newerPreview ? picked.newerPreview : picked.run;
  useEffect(() => {
    if (base.loading) return undefined;
    if (base.error) { setState({ loading: false, error: base.error }); return undefined; }
    let alive = true;
    const run = chosen;
    if (!run) { setState({ loading: false, run: null }); setHist({ loading: false, rows: [] }); return undefined; }
    setState({ loading: true });
    setHist({ loading: true, rows: null, error: null });
    // ERP history: the 24 months up to the run's data end, plus anything uploaded since (actual vs forecast).
    const from = `${addMonths(String(run.data_through).slice(0, 7), -23)}-01`;
    (scoped ? historyForMe : historyForPage)(companyId, from)
      .then((rows) => { if (alive) setHist({ loading: false, rows, error: null }); })
      .catch((e) => { if (alive) setHist({ loading: false, rows: null, error: e.message }); });
    runForPage(run.id)
      .then((detail) => {
        if (!alive) return;
        setState({
          loading: false, run, newerPreview: picked.run && picked.newerPreview && run.id === picked.run.id ? picked.newerPreview : null,
          detail, divisions: base.divisions, users: base.users,
        });
      })
      .catch((e) => { if (alive) setState({ loading: false, error: e.message }); });
    return () => { alive = false; };
  }, [base, chosen?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const { run, detail } = state;
  const months12 = useMemo(() => (run ? next12Months(run.data_through) : []), [run]);
  const monthLocked = !!run && (run.status === "locked" || (base.runs || []).some((r) => r.status === "locked" && String(r.run_month) === String(run.run_month)));

  // ── Phase B: adjustments of the run's month; the last locked forecast before it ──
  const loadAdj = useCallback(async () => {
    if (!phaseB || !run) { setAdj({ rows: [], error: null }); return; }
    try { setAdj({ rows: await listAdjustments(companyId, String(run.run_month).slice(0, 10)), error: null }); } catch (e) { setAdj({ rows: [], error: e.message }); }
  }, [phaseB, run, companyId]);
  useEffect(() => { loadAdj(); }, [loadAdj]);
  const prevRun = useMemo(() => (phaseB ? previousLocked(base.runs, run) : null), [phaseB, base.runs, run]);
  useEffect(() => {
    setPrevData(null);
    if (!prevRun) return undefined;
    let alive = true;
    Promise.all([runForPage(prevRun.id), listAdjustments(companyId, String(prevRun.run_month).slice(0, 10)).catch(() => [])])
      .then(([d, a]) => { if (alive) setPrevData({ lines: applyAdjustments(d.lines, a.filter((x) => x.locked_run_id === prevRun.id)) }); })
      .catch(() => { if (alive) setPrevData({ lines: [] }); });
    return () => { alive = false; };
  }, [prevRun?.id, companyId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!phaseB || scoped) return undefined;
    let alive = true;
    lockedAdjustments(companyId).then((m) => { if (alive) setLockedAdj(m); }).catch(() => {});
    return () => { alive = false; };
  }, [phaseB, scoped, companyId, base.runs]);
  const S = run?.summary || {};
  const through = run ? String(run.data_through).slice(0, 7) : null;
  // Teams come from the reporting line (users); a division company with one manager never shows them.
  const teamOf = useMemo(() => teamsOf(base.org), [base.org]);
  const view = useMemo(() => { const v = parseView(viewSel); return v.level === "team" ? { ...v, teamOf } : v.level === "region" ? { ...v, regionOf } : v; }, [viewSel, teamOf, regionOf]);

  const divName = (id) => (id ? (state.divisions?.[id] || L("Division", "قسم")) : L("Unassigned", "غير مُسنَد"));
  const ownerName = (id) => (id ? (state.users?.[id] || L("Salesman", "مندوب")) : L("Unassigned", "غير مُسنَد"));
  const statusText = (s) => (language === "ar" ? STATUS_AR[s] : STATUS[s]?.label) || "—";
  const wholeName = scoped ? (me?.role === "salesman" ? L("My customers", "عملائي") : L("My team", "فريقي")) : L("Whole company", "الشركة كاملة");
  const viewName = view.level === "company" ? wholeName
    : view.level === "division" ? `${L("Division", "القسم")}: ${divName(view.id)}`
    : ownTeam && view.level === "team" && view.id === me?.id ? L("My team", "فريقي")
    : view.level === "team" ? `${L("Team", "الفريق")}: ${ownerName(view.id)}`
    : view.level === "region" ? `${L("Region", "المنطقة")}: ${regionName(view.id, L)}` : `${L("Salesman", "المندوب")}: ${ownerName(view.id)}`;

  // Model lines, and the lines with the approved adjustments (Phase B "Adjusted").
  const approvedCount = adj.rows.filter((a) => a.status === "approved").length;
  const useAdjusted = phaseB && basis === "adjusted" && approvedCount > 0;
  const adjLines = useMemo(() => (detail ? (phaseB && approvedCount ? applyAdjustments(detail.lines, adj.rows) : detail.lines) : []), [detail, phaseB, approvedCount, adj.rows]);
  const lines = useMemo(() => (detail ? (useAdjusted ? adjLines : detail.lines) : []), [detail, useAdjusted, adjLines]);

  // Every division and salesman in the run, for the selector (largest first).
  const allLevels = useMemo(() => (detail ? levelTotals(lines, detail.backtest) : []), [detail, lines]);

  const allTeams = useMemo(() => (scoped ? [] : teamTotals(lines, teamOf)), [scoped, lines, teamOf]);
  const hasTeams = allTeams.length > 0;
  const allRegions = useMemo(() => (scoped ? [] : regionTotals(lines, regionOf)), [scoped, lines, regionOf]);
  // A company with teams and no divisions (JASCO Steels): the team takes the place of the division.
  const noDivisions = hasTeams && !allLevels.some((e) => e.level === "division" && e.id);

  // History rows under a division and a salesman, by the model's rule (see utils/erpForecastView:historyRows).
  const attribute = useMemo(() => {
    if (!detail || !attrib) return null;
    const byKG = new Map();
    const ownerOfKey = new Map();
    detail.lines.forEach((l) => {
      byKG.set(`${l.customer_key}\u0001${l.product_group}`, { division_id: l.division_id, owner_id: l.owner_id });
      if (!ownerOfKey.has(l.customer_key)) ownerOfKey.set(l.customer_key, l.owner_id || null);
    });
    const meta = new Map((attrib.meta || []).map((m) => [m.contact_id, m]));
    const attribute = (key, group, contactId, hint) => {
      const hit = byKG.get(`${key}\u0001${group}`);
      if (hit) return hit;
      const m = contactId ? meta.get(contactId) : null;
      // hint: the customer's owner from forecast_history_for_me (scoped users read no customer meta).
      const ownerId = ownerOfKey.has(key) ? ownerOfKey.get(key) : (m && m.owner_active ? m.owner_id : (hint || null));
      const k = { divisionId: m?.division_id || null, divisionName: m?.division_name || null, ownerId, inactiveOwnerId: m && !m.owner_active ? m.owner_id : null };
      return { division_id: divisionFor(k, group, attrib.groupDivisions, attrib.ownerDivisions).id, owner_id: ownerId };
    };
    return attribute;
  }, [detail, attrib]);
  const histRows = useMemo(() => (hist.rows && attribute ? historyRows(hist.rows, attribute) : null), [hist.rows, attribute]);
  useEffect(() => {
    const run = state.run;
    // Every older ERP month (23 Dec 2026: charts from 2021), read in the background
    // once the 24 months are in, for the main chart and the customer charts alike.
    if (!run || !hist.rows || older.runId === run.id) return;
    const last = String(run.data_through).slice(0, 7);
    setOlder({ runId: run.id, loading: true, rows: null });
    (scoped ? historyForMe : historyForPage)(companyId, "2000-01-01", `${addMonths(last, -23)}-01`)
      .then((rows) => setOlder((o) => (o.runId === run.id ? { runId: run.id, loading: false, rows } : o)))
      .catch(() => setOlder((o) => (o.runId === run.id ? { runId: run.id, loading: false, rows: null, failed: true } : o)));
  }, [state.run, hist.rows, older.runId, scoped, companyId]);
  const histRowsLong = useMemo(() => (older.rows && hist.rows && attribute && older.runId === state.run?.id
    ? historyRows([...older.rows, ...hist.rows], attribute) : null), [older, hist.rows, attribute, state.run]);
  const lostMap = useMemo(() => {
    const m = new Map((attrib?.meta || []).filter((x) => x.lost_at).map((x) => [x.contact_id, x.lost_at]));
    lostChanged.forEach((v, k) => { if (v) m.set(k, v); else m.delete(k); });
    return m;
  }, [attrib, lostChanged]);

  const vLines = useMemo(() => lines.filter((l) => inView(view, l)), [lines, view]);
  const vModelLines = useMemo(() => (detail ? detail.lines.filter((l) => inView(view, l)) : []), [detail, view]);
  const allHist = histRowsLong || histRows;
  // Customer charts go back as far as the ERP history does (Jan 2021 today), once the older years are in.
  const customerBack = useMemo(() => (histRowsLong && state.run
    ? historyBack(new Map([...historyByMonth(histRowsLong).entries()].map(([k, v]) => [k, v.net])), state.run.data_through) : 24),
  [histRowsLong, state.run]);
  const vHist = useMemo(() => (allHist ? allHist.filter((h) => inView(view, h)) : null), [allHist, view]);
  // A scoped user reads only the salesman rows of the back-test: his "My customers" view takes his own row.
  const bt = useMemo(() => {
    if (!detail) return null;
    if (scoped && view.level === "company") {
      const own = (detail.backtest || []).filter((b) => b.level === "salesman" && b.measure === "value");
      return own.length === 1 ? own[0] : null;
    }
    return backtestFor(detail.backtest, view);
  }, [detail, view, scoped]);
  const r = bt?.p80_abs_error == null ? null : Number(bt.p80_abs_error);

  // Forecast months of the view from the given lines, new customers line included. The range is
  // the view's own error around those lines; the page shows the blind forecast's (see fcMonths).
  const fcOf = useCallback((ls) => {
    if (!run) return [];
    const nc = newCustomersFor(S.new_customers, view, ls, scoped);
    if (view.level === "company" && !scoped && S.next12) {
      const by = forecastByMonth(ls, S.next12);
      const qty = new Map(by.map((m) => [m.month, m.qty]));
      // The model's month, moved by what the approved adjustments add.
      const now = new Map(by.map((m) => [m.month, m.value]));
      const was = new Map(forecastByMonth(vModelLines, S.next12).map((m) => [m.month, m.value]));
      return withNewCustomers(S.next12.map((m) => {
        const k = String(m.month).slice(0, 7);
        const d = ls === vModelLines ? 0 : (now.get(k) || 0) - (was.get(k) || 0);
        return { month: k, value: (Number(m.value) || 0) + d, low: Math.max(0, (Number(m.low) || 0) + d), high: Math.max(0, (Number(m.high) || 0) + d), qty: qty.get(k) || 0 };
      }), nc);
    }
    return withNewCustomers(forecastByMonth(ls, months12.map((m) => ({ month: m }))).map((m) => ({ ...m, ...rangeWith(m.value, r) })), nc);
  }, [run, view, vModelLines, S.next12, S.new_customers, r, scoped, months12]);
  // 29 Dec 2026: the blind forecast (model only) and the customer adjusted one, side by side
  // whatever the Figures button says. Min – Max is always the blind forecast's.
  const fcBlind = useMemo(() => fcOf(vModelLines), [fcOf, vModelLines]);
  const fcAdjusted = useMemo(() => (approvedCount && phaseB ? fcOf(adjLines.filter((l) => inView(view, l))) : fcBlind), [fcOf, adjLines, view, approvedCount, phaseB, fcBlind]);
  // New customers line (22 Dec 2026): the run's estimate for the view, less named new business; added to the forecast.
  const ncv = useMemo(() => newCustomersFor(S.new_customers, view, vLines, scoped), [S.new_customers, view, vLines, scoped]);
  const fcMonths = useMemo(() => {
    const blind = new Map(fcBlind.map((m) => [m.month, m]));
    const adjusted = new Map(fcAdjusted.map((m) => [m.month, m]));
    return (useAdjusted ? fcAdjusted : fcBlind).map((m) => {
      const b = blind.get(m.month);
      return { ...m, low: b?.low ?? null, high: b?.high ?? null, blind: b?.value ?? 0, adjusted: adjusted.get(m.month)?.value ?? 0,
        blindQty: b?.qty ?? 0, adjustedQty: adjusted.get(m.month)?.qty ?? 0 };
    });
  }, [fcBlind, fcAdjusted, useAdjusted]);

  // Actual by month: company = batch month totals (all ERP sales); a division / salesman = its ERP lines.
  const vHistMonths = useMemo(() => (vHist ? historyByMonth(vHist) : null), [vHist]);
  const actual = useMemo(() => {
    if (view.level === "company" && !scoped) return companyActual;
    if (!vHistMonths) return null;
    return new Map([...vHistMonths.entries()].map(([k, v]) => [k, v.net]));
  }, [view, scoped, companyActual, vHistMonths]);
  const actualTons = useMemo(() => (vHistMonths ? new Map([...vHistMonths.entries()].map(([k, v]) => [k, v.qty])) : null), [vHistMonths]);

  const rows = useMemo(() => {
    if (!run || !actual) return fcMonths.map((m) => ({ ...m, lastYear: null, actual: null, diff: null, diffPct: null, inRange: null }));
    const qty = new Map(fcMonths.map((m) => [m.month, m.qty]));
    const by = new Map(fcMonths.map((m) => [m.month, m]));
    return monthRows(fcMonths, actual, run.data_through).map((x) => {
      const f = by.get(x.month);
      return { ...x, qty: qty.get(x.month) || 0, newCustomers: f?.newCustomers, blind: f?.blind, adjusted: f?.adjusted, blindQty: f?.blindQty, adjustedQty: f?.adjustedQty };
    });
  }, [run, fcMonths, actual]);
  const done = useMemo(() => soFar(rows), [rows]);
  // Months loaded = the company's ERP months; a scoped user cannot read those, and the run already covers them.
  const last12 = useMemo(() => (run && actual ? actualWindow(actual, through, 12, (m) => scoped || !!companyActual?.has(m)) : null),
    [run, actual, through, scoped, companyActual]);
  const levels = useMemo(() => (detail ? levelTotals(vLines, detail.backtest) : []), [detail, vLines]);
  const customers = useMemo(() => customerRows(vLines), [vLines]);
  const err = useMemo(() => (bt ? (bt.model_wape == null ? null : Number(bt.model_wape)) : (detail && view.level === "company" && !scoped ? companyError(detail.backtest) : null)), [bt, detail, view, scoped]);
  const acc = useMemo(() => accuracyOf(bt), [bt]);
  const groups = useMemo(() => (run ? groupRows(vLines, vHist || [], run.data_through) : []), [run, vLines, vHist]);
  const tons = useMemo(() => tonsByGroupMonth(vLines), [vLines]);
  // How far back the chart goes: from the first ERP month with sales (Jan 2021 today).
  const chartBack = useMemo(() => (run ? historyBack(chartUnit === "qty" ? actualTons : actual, run.data_through) : 24),
    [run, chartUnit, actual, actualTons]);
  const chartFrom = run ? addMonths(String(run.data_through).slice(0, 7), -(chartBack - 1)) : null;
  // The model's own line beside the adjusted one, from the last actual month on.
  const withBlind = useCallback((pts) => {
    if (!useAdjusted) return pts;
    const b = new Map(fcMonths.map((m) => [m.month, m.blind]));
    return pts.map((p, i) => ({ ...p, blind: p.hist ? (pts[i + 1] && !pts[i + 1].hist ? p.actual : null) : (b.get(p.month) ?? null) }));
  }, [useAdjusted, fcMonths]);
  const points = useMemo(() => {
    if (!run) return [];
    if (chartUnit === "qty") {
      return chartPoints(actualTons || new Map(), fcMonths.map((m) => ({ month: m.month, value: m.qty, low: null, high: null })), run.data_through, chartBack);
    }
    return withBlind(chartPoints(actual || new Map(), fcMonths, run.data_through, chartBack));
  }, [run, chartUnit, actual, actualTons, fcMonths, chartBack, withBlind]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return customers;
    return customers.filter((c) => [c.name, c.key, ...c.groups, state.users?.[c.owner_id], state.divisions?.[c.division_id], noDivisions ? state.users?.[teamOf.get(c.owner_id)] : null, regionOf ? regionName(regionOf.get(c.key), L) : null]
      .some((x) => String(x || "").toLowerCase().includes(s)));
  }, [customers, q, state.users, state.divisions, noDivisions, teamOf, regionOf, language]);

  // Last 12 months of each team (ERP lines put under salesmen by the page's rule) and of each region.
  const lastBy = useCallback((idOf) => {
    if (!allHist || !run) return null;
    const last = String(run.data_through).slice(0, 7);
    const from = addMonths(last, -11);
    const m = new Map();
    allHist.forEach((h) => {
      const k = String(h.month).slice(0, 7);
      if (k < from || k > last) return;
      const id = idOf(h) || null;
      m.set(id, (m.get(id) || 0) + (Number(h.net) || 0));
    });
    return m;
  }, [allHist, run]);
  const teamLast = useMemo(() => (hasTeams ? lastBy((h) => teamOf.get(h.owner_id)) : null), [hasTeams, lastBy, teamOf]);
  const regionLast = useMemo(() => (regionOf ? lastBy((h) => regionOf.get(h.customer_key)) : null), [regionOf, lastBy]);

  const total = fcMonths.reduce((a, m) => a + (Number(m.value) || 0), 0);
  const totalTons = fcMonths.reduce((a, m) => a + (Number(m.qty) || 0), 0);
  const low = fcMonths.some((m) => m.low != null) ? fcMonths.reduce((a, m) => a + Math.max(0, Number(m.low) || 0), 0) : null;
  const high = fcMonths.some((m) => m.high != null) ? fcMonths.reduce((a, m) => a + (Number(m.high) || 0), 0) : null;
  const change = last12 && last12.months === 12 && last12.total ? (total - last12.total) / last12.total : null;
  // Min – Max of a division or salesman: the blind forecast's, like the months.
  const modelLevels = new Map(levelTotals(vModelLines, detail?.backtest).map((e) => [`${e.level}${e.id || ""}`, e]));
  const blindRange = (e) => { const m = modelLevels.get(`${e.level}${e.id || ""}`); return { ...e, low: m?.low ?? null, high: m?.high ?? null }; };
  const divisions = levels.filter((e) => e.level === "division").map(blindRange).map((e) => {
    const n = ["salesman", "team", "region"].includes(view.level) ? null
      : newCustomersFor(S.new_customers, { level: "division", id: e.id }, vLines.filter((l) => (l.division_id || null) === (e.id || null)), scoped);
    if (!n) return { ...e, newCustomers: 0 };
    const nm = newCustomersFor(S.new_customers, { level: "division", id: e.id }, vModelLines.filter((l) => (l.division_id || null) === (e.id || null)), scoped);
    return { ...e, newCustomers: n.value, value: e.value + n.value, low: e.low == null ? null : e.low + nm.low, high: e.high == null ? null : e.high + nm.high };
  });
  const divNc = divisions.some((e) => e.newCustomers > 0);
  const existingTotal = total - (ncv ? ncv.value : 0);
  const salesmen = levels.filter((e) => e.level === "salesman").map(blindRange);
  const teams = view.level === "company" ? allTeams : [];
  // Customers no team has: with the new customers estimate, the difference between a team and the whole company.
  const unowned = !scoped && view.level === "company" ? customers.filter((c) => !c.owner_id) : [];
  const regions = view.level === "company" ? allRegions : [];
  const share = (v) => (total ? pctText(v / total, 0) : "—");
  const histWait = !actual || (!scoped && !companyActual);
  const blindTotal = fcMonths.reduce((a, m) => a + (Number(m.blind) || 0), 0);
  const adjustedTotal = fcMonths.reduce((a, m) => a + (Number(m.adjusted) || 0), 0);
  const blindName = L("Blind forecast", "التوقع الآلي");
  const adjustedName = L("Customer Adjusted forecast", "توقع العملاء المعدّل");

  // Phase B: the cycle.
  const due = useMemo(() => (phaseB && !scoped && !ownTeam ? lockDue(base.batches, base.runs) : { due: false }), [phaseB, scoped, ownTeam, base.batches, base.runs]);
  const changes = useMemo(() => (prevData ? changesSince(vLines, prevData.lines.filter((l) => inView(view, l))) : null), [prevData, vLines, view]);
  const history = useMemo(() => (phaseB && !scoped ? lockedHistory(base.runs, companyActual || new Map(), lockedAdj) : []), [phaseB, scoped, base.runs, companyActual, lockedAdj]);
  const owners = useMemo(() => ownerChoices(allLevels.filter((e) => e.level === "salesman" && e.id).map((e) => e.id), base.org, me, scoped || ownTeam),
    [allLevels, base.org, me, scoped, ownTeam]);
  const groupNames = useMemo(() => groupChoices((detail?.lines || []).map((l) => l.product_group || "(none)"), scoped || ownTeam), [detail, scoped, ownTeam]);
  const openByKG = useMemo(() => {
    const m = new Map();
    adj.rows.filter((a) => a.kind === "change" && a.status !== "rejected").forEach((a) => m.set(`${a.customer_key}\u0001${a.product_group}`, a));
    return m;
  }, [adj.rows]);
  // A scoped user has no attribution map: the person's own division comes from the users list.
  const ownerDivision = (o) => {
    const own = (base.org || []).find((u) => u.id === o)?.sales_division_id;
    return attrib?.ownerDivisions?.get?.(o)?.id || (own && base.divisions?.[own] ? own : null);
  };
  const propose = async (customer, group, plan, reason, chosenModel = null) => {
    const base0 = (detail?.lines || []).find((l) => l.customer_key === customer.key && (l.product_group || "(none)") === group);
    await proposeAdjustment({
      company_id: companyId, run_month: String(run.run_month).slice(0, 10), kind: "change",
      customer_key: customer.key, customer_name: customer.name, contact_id: customer.contact_id || null, product_group: group,
      owner_id: base0?.owner_id ?? customer.owner_id ?? null, division_id: base0?.division_id ?? customer.division_id ?? null,
      model_qty: plan.model_qty, model_value: plan.model_value, new_qty: plan.new_qty, new_value: plan.new_value,
      months: plan.months, reason, chosen_model: chosenModel,
    });
    await loadAdj();
  };

  // ── exports ──
  const exportBase = `${companyName || "company"}_${viewName}_${through || ""}`;
  const names = { div: divName, user: ownerName };
  const doExcel = () => {
    setExportErr("");
    try {
      exportView({
        companyName, viewName, run, names,
        tiles: { next12: total, low, high, tons: totalTons, last12: last12?.months === 12 ? last12.total : null, change, error: err,
          existing: ncv ? existingTotal : null, newCustomers: ncv ? ncv.value : null },
        months: rows, groups, divisions: noDivisions ? [] : divisions, teams, teamName: noDivisions ? (c) => ownerName(teamOf.get(c.owner_id)) : null, salesmen, accuracy: acc,
        regions: regions.map((e) => ({ ...e, name: regionName(e.id) })), regionName: allRegions.length ? (c) => regionName(regionOf.get(c.key)) : null,
        customers: customers.map((c) => ({ ...c, statusText: statusText(c.status) })),
      }, exportBase);
    } catch (e) { setExportErr(e.message); }
  };
  const doTons = () => {
    setExportErr("");
    try { exportTons({ tons, lines: vLines, viewName, names }, exportBase); } catch (e) { setExportErr(e.message); }
  };
  useEffect(() => {
    if (!pdf) return undefined;
    let alive = true;
    const t = setTimeout(async () => {
      try { if (boardRef.current) await boardPdf(boardRef.current, exportBase); } catch (e) { if (alive) setExportErr(e.message); }
      if (alive) setPdf(false);
    }, 400);
    return () => { alive = false; clearTimeout(t); };
  }, [pdf]); // eslint-disable-line react-hooks/exhaustive-deps

  if (base.loading || state.loading) return <p className="text-sm text-gray-500" data-testid="erpfc-loading">{L("Loading the ERP forecast…", "جارٍ تحميل توقع ERP…")}</p>;
  if (state.error) return <Note tone="error" data-testid="erpfc-error">{state.error}</Note>;
  if (!run) {
    return (
      <Note tone="info" data-testid="erpfc-none">
        {L("No ERP forecast yet. It is made in Settings → ERP data → Forecast → Run forecast.", "لا يوجد توقع ERP بعد. يُنشأ من الإعدادات ← بيانات ERP ← التوقع ← تشغيل التوقع.")}
      </Note>
    );
  }

  const tiles = [
    ["next12", useAdjusted ? L("Next 12 months, SAR (adjusted)", "الأشهر الـ12 القادمة، ريال (معدّل)") : L("Next 12 months, SAR", "الأشهر الـ12 القادمة، ريال"), n0(total),
      `${low == null ? L("No range for this view", "لا نطاق لهذا العرض") : `${L("Min – Max / Model", "الأدنى – الأعلى / النموذج")}: ${n0(low)} – ${n0(high)}`}${useAdjusted && Math.abs(total - blindTotal) >= 0.5 ? ` · ${blindName} ${n0(blindTotal)}` : ""}${ncv ? ` · ${L("existing customers", "العملاء الحاليون")} ${n0(existingTotal)} + ${L("new customers", "عملاء جدد")} ${n0(ncv.value)}` : ""}`],
    ["tons", L("Next 12 months, tons", "الأشهر الـ12 القادمة، طن"), t0(totalTons), ncv ? L("Existing customers, all product groups", "العملاء الحاليون، كل مجموعات المنتجات") : L("All product groups", "كل مجموعات المنتجات")],
    ["last12", L("Last 12 months, actual SAR", "آخر 12 شهراً، الفعلي ريال"), histWait ? "…" : last12 ? n0(last12.total) : "—",
      last12 && last12.months < 12 ? L(`${last12.months} of 12 months loaded`, `${last12.months} من 12 شهراً محمّلة`) : L("ERP sales, without VAT", "مبيعات ERP بدون ضريبة")],
    ["change", L("Change", "التغير"), change == null ? "—" : `${change >= 0 ? "+" : "−"}${pctText(Math.abs(change))}`, L("Next 12 vs last 12 months", "القادمة 12 مقابل الماضية 12")],
    ["error", L("Typical monthly error", "الخطأ الشهري المعتاد"), err == null ? "—" : `± ${pctText(err, 0)}`, L("Tested on the last 12 months", "مُختبر على آخر 12 شهراً")],
  ];

  return (
    <div className="space-y-6" data-testid="erpfc">
      {/* Which run */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-gray-700" data-testid="erpfc-run">
          {L("Official forecast from ERP sales", "التوقع الرسمي من مبيعات ERP")} ·{" "}
          {L("made", "أُنشئ")} {dayLabel(run.created_at)} · {L("data through", "البيانات حتى")} {monthLabel(run.data_through)} ·{" "}
          {run.status === "locked"
            ? <span className="text-emerald-700 font-medium" data-testid="erpfc-locked">{L("Locked", "مقفل")} {dayLabel(run.locked_at)}</span>
            : <span className="text-amber-700 font-medium" data-testid="erpfc-preview">{L("Preview — not locked yet", "معاينة — غير مقفل بعد")}</span>}
        </div>
        {canRun && (
          <Btn kind="secondary" data-edit onClick={() => navigate("/settings")} data-testid="erpfc-settings">
            {L("Run or lock: Settings → ERP data → Forecast", "تشغيل أو قفل: الإعدادات ← بيانات ERP ← التوقع")}
          </Btn>
        )}
      </div>
      {phaseB && due.due && (
        <Note tone="warn" data-testid="erpfc-lock-due">
          {L(`ERP sales through ${monthLabel(due.month)} are reconciled, but no locked forecast covers them yet${due.lockedThrough ? ` (the last locked one has data through ${monthLabel(due.lockedThrough)})` : ""}. `,
            `مبيعات ERP حتى ${monthLabel(due.month)} مُسوّاة، لكن لا يوجد توقع مقفل يغطيها بعد. `)}
          {canLock && !viewOnlyActive() ? L("Run the forecast, settle the adjustments, then lock it in Settings → ERP data → Forecast.", "شغّل التوقع، وابتّ في التعديلات، ثم اقفله من الإعدادات ← بيانات ERP ← التوقع.")
            : L("The director locks it once the adjustments are settled.", "يُقفله المدير بعد البتّ في التعديلات.")}
        </Note>
      )}
      {phaseB && picked.newerPreview && picked.run && picked.run.status === "locked" && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="erpfc-which">
          <span className="text-xs text-gray-500">{L("Forecast", "التوقع")}</span>
          <div className="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs" role="group">
            {[["official", L(`Official (locked, ${monthLabel(picked.run.run_month)})`, `الرسمي (مقفل، ${monthLabel(picked.run.run_month)})`)],
              ["draft", L(`Draft for ${monthLabel(picked.newerPreview.run_month)} (open for adjustments)`, `مسودة ${monthLabel(picked.newerPreview.run_month)} (مفتوحة للتعديلات)`)]].map(([k, label]) => (
              <button key={k} type="button" onClick={() => { setWhich(k); setOpenKey(null); }} data-testid={`erpfc-which-${k}`}
                className={`px-2 py-1 ${(chosen?.id === (k === "draft" ? picked.newerPreview.id : picked.run.id)) ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>{label}</button>
            ))}
          </div>
        </div>
      )}
      {run.status !== "locked" && (
        <Note tone="warn" data-testid="erpfc-preview-note">
          {L("This is a preview. The figures can still change until the forecast is locked.", "هذه معاينة. قد تتغير الأرقام حتى يُقفل التوقع.")}
        </Note>
      )}
      {state.newerPreview && !phaseB && (
        <Note tone="info" data-testid="erpfc-newer">
          {L(`A newer preview (made ${dayLabel(state.newerPreview.created_at)}) is not locked yet; this page shows the locked forecast.`,
            `توجد معاينة أحدث (أُنشئت ${dayLabel(state.newerPreview.created_at)}) غير مقفلة؛ تعرض هذه الصفحة التوقع المقفل.`)}
        </Note>
      )}

      {/* View + exports */}
      <div className="flex flex-wrap items-end justify-between gap-3 border border-gray-200 rounded-md p-3 bg-white">
        <label className="text-sm text-gray-700 flex flex-col gap-1">
          <span className="text-xs text-gray-500">{L("Show", "عرض")}</span>
          <select value={viewSel} onChange={(e) => { setViewSel(e.target.value); setOpenKey(null); setLimit(SHOW); }}
            className="px-2 py-1.5 text-sm border border-gray-300 rounded-md min-w-[16rem]" data-testid="erpfc-view">
            <option value="company">{wholeName}</option>
            {ownTeam && me?.id && <option value={viewKey({ level: "team", id: me.id })}>{L("My team", "فريقي")}</option>}
            {!noDivisions && <optgroup label={L("Division", "القسم")}>
              {allLevels.filter((e) => e.level === "division").map((e) => (
                <option key={`d${e.id}`} value={viewKey({ level: "division", id: e.id })}>{divName(e.id)}</option>
              ))}
            </optgroup>}
            {hasTeams && <optgroup label={L("Team", "الفريق")}>
              {allTeams.map((e) => (
                <option key={`t${e.id}`} value={viewKey({ level: "team", id: e.id })}>{ownerName(e.id)}</option>
              ))}
            </optgroup>}
            {allRegions.length > 0 && <optgroup label={L("Region", "المنطقة")}>
              {allRegions.map((e) => (
                <option key={`r${e.id}`} value={viewKey({ level: "region", id: e.id })}>{regionName(e.id, L)}</option>
              ))}
            </optgroup>}
            <optgroup label={L("Salesman", "المندوب")}>
              {allLevels.filter((e) => e.level === "salesman").map((e) => (
                <option key={`s${e.id}`} value={viewKey({ level: "salesman", id: e.id })}>{ownerName(e.id)}</option>
              ))}
            </optgroup>
          </select>
        </label>
        {phaseB && (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-gray-500">{L("Figures", "الأرقام")}</span>
            <div className="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs" role="group" data-testid="erpfc-basis">
              {[["model", blindName], ["adjusted", L(`Customer adjusted (${approvedCount} approved)`, `معدّل العملاء (${approvedCount} معتمد)`)]].map(([k, label]) => (
                <button key={k} type="button" onClick={() => setBasis(k)} data-testid={`erpfc-basis-${k}`}
                  className={`px-2 py-1.5 ${basis === k ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>{label}</button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Btn kind="secondary" onClick={doExcel} data-testid="erpfc-export-excel">{L("Excel (this view)", "Excel (هذا العرض)")}</Btn>
          <Btn kind="secondary" onClick={doTons} data-testid="erpfc-export-tons">{L("Tons for production", "الأطنان للإنتاج")}</Btn>
          <Btn kind="secondary" onClick={() => { setExportErr(""); setPdf(true); }} disabled={pdf || !vHist || histWait} data-testid="erpfc-export-pdf">
            {pdf ? L("Making the PDF…", "جارٍ إنشاء PDF…") : L("PDF for the board", "PDF لمجلس الإدارة")}
          </Btn>
        </div>
      </div>
      {exportErr && <Note tone="error" data-testid="erpfc-export-error">{exportErr}</Note>}
      {older.failed && (
        <Note tone="warn" data-testid="erpfc-older-error">
          {L("The older years could not be read, so some charts start later than they should.", "تعذّرت قراءة السنوات الأقدم، لذا تبدأ بعض الرسوم متأخرة.")}{" "}
          <Btn kind="link" onClick={() => setOlder({ runId: null, loading: false, rows: null, failed: false })} data-testid="erpfc-older-retry">{L("Try again", "حاول مرة أخرى")}</Btn>
        </Note>
      )}
      {hist.error && <Note tone="warn" data-testid="erpfc-hist-error">{L(`ERP history could not be read: ${hist.error}`, `تعذّرت قراءة سجل ERP: ${hist.error}`)}</Note>}

      {/* Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3" data-testid="erpfc-tiles">
        {tiles.map(([id, k, v, sub]) => (
          <div key={id} className="border border-gray-200 rounded-md p-3 bg-white" data-testid={`erpfc-tile-${id}`}>
            <div className="text-xs text-gray-500">{k}</div>
            <div className="text-lg font-semibold tabular-nums text-gray-900">{v}</div>
            <div className="text-xs text-gray-500">{sub}</div>
          </div>
        ))}
      </div>
      {unowned.length > 0 && (
        <p className="text-xs text-gray-500" data-testid="erpfc-unowned-note">
          {L(`Includes ${n0(unowned.reduce((a, c) => a + c.value, 0))} SAR from ${unowned.length} ERP customers without a salesman${ncv ? ` and ${n0(ncv.value)} SAR of new customers (estimate)` : ""}. A manager's team has neither, so its total is lower.`,
            `يشمل ${n0(unowned.reduce((a, c) => a + c.value, 0))} ريال من ${unowned.length} عميل ERP بلا مندوب${ncv ? ` و${n0(ncv.value)} ريال عملاء جدد (تقدير)` : ""}. فريق المدير لا يشمل أياً منهما، لذلك إجماليه أقل.`)}
        </p>
      )}
      {ownTeam && view.level === "team" && (
        <p className="text-xs text-gray-500" data-testid="erpfc-team-note">
          {L("Your team's customers only. Whole company also has the ERP customers without a salesman and the new customers estimate.",
            "عملاء فريقك فقط. تشمل الشركة كاملة أيضاً عملاء ERP بلا مندوب وتقدير العملاء الجدد.")}
        </p>
      )}

      {/* Chart */}
      <Section title={L("Actual and forecast", "الفعلي والتوقع")}
        sub={L(`ERP sales since ${chartFrom ? monthLabel(chartFrom) : "—"}, then the 12-month forecast with the model's Min – Max.`, `مبيعات ERP منذ ${chartFrom ? monthLabel(chartFrom) : "—"}، ثم توقع الأشهر الـ12 مع الأدنى والأعلى للنموذج.`)
          + (older.loading ? L(" Older years are loading…", " جارٍ تحميل السنوات الأقدم…") : "")}
        right={(
          <div className="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs" role="group">
            {[["value", L("SAR", "ريال")], ["qty", L("Tons", "طن")]].map(([k, label]) => (
              <button key={k} type="button" onClick={() => setChartUnit(k)} data-testid={`erpfc-chart-unit-${k}`}
                className={`px-2 py-1 ${chartUnit === k ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>{label}</button>
            ))}
          </div>
        )}>
        {(chartUnit === "qty" ? !actualTons : histWait)
          ? <p className="text-sm text-gray-500" data-testid="erpfc-chart-loading">{L("Loading ERP history…", "جارٍ تحميل سجل ERP…")}</p>
          : <ForecastChart points={points} L={L} unit={chartUnit === "qty" ? "tons" : "SAR"} height={460}
            title={`${L("Actual and forecast", "الفعلي والتوقع")} · ${viewName}`} forecastName={useAdjusted ? adjustedName : blindName} />}
      </Section>

      {/* Month by month: forecast vs actual */}
      <Section title={L("Month by month", "شهراً بشهر")}
        sub={L("Actual appears when that month's ERP sales are uploaded.", "يظهر الفعلي عند رفع مبيعات ERP لذلك الشهر.")}
        data-testid="erpfc-months-section">
        {done && (
          <Note tone={Math.abs(done.diffPct || 0) <= (err ?? 0.15) ? "ok" : "warn"} data-testid="erpfc-sofar">
            {L(`So far (${done.months} month${done.months === 1 ? "" : "s"}): forecast ${n0(done.value)}, actual ${n0(done.actual)}, `,
              `حتى الآن (${done.months} شهر): التوقع ${n0(done.value)}، الفعلي ${n0(done.actual)}، `)}
            {done.diff >= 0 ? L("above forecast by ", "أعلى من التوقع بـ ") : L("below forecast by ", "أقل من التوقع بـ ")}
            {n0(Math.abs(done.diff))}{done.diffPct != null ? ` (${pctText(Math.abs(done.diffPct))})` : ""}.
          </Note>
        )}
        <Table wrap testid="erpfc-months"
          groups={[{ label: "", span: 1 }, { label: blindName, span: 3, className: BLIND_BG }, ...(phaseB ? [{ label: adjustedName, span: 2, className: ADJUSTED_BG }] : []), { label: "", span: ncv ? 4 : 3 }]}
          head={[L("Month", "الشهر"),
            { label: L("SAR", "ريال"), right: true, className: BLIND_BG }, { label: L("Tons", "طن"), right: true, className: BLIND_BG },
            { label: L("Min – Max / Model", "الأدنى – الأعلى / النموذج"), right: true, className: BLIND_BG },
            ...(phaseB ? [{ label: L("SAR", "ريال"), right: true, className: ADJUSTED_BG }, { label: L("Tons", "طن"), right: true, className: ADJUSTED_BG }] : []),
            ...(ncv ? [{ label: L("of which new customers", "منها عملاء جدد"), right: true }] : []),
            { label: L("Same month last year", "نفس الشهر العام الماضي"), right: true }, { label: L("Actual", "الفعلي"), right: true },
            { label: useAdjusted ? L("Actual vs adjusted", "الفعلي مقابل المعدّل") : L("Actual vs blind", "الفعلي مقابل الآلي"), right: true }]}>
          {rows.map((x) => (
            <tr key={x.month} data-testid="erpfc-month-row">
              <Td className="whitespace-nowrap">{monthLabel(x.month)}</Td>
              <Td right className={`font-medium ${BLIND_BG}`} data-testid="erpfc-month-blind">{n0(x.blind)}</Td>
              <Td right className={BLIND_BG} data-testid="erpfc-month-blind-tons">{t0(x.blindQty)}</Td>
              <Td right className={`text-gray-500 ${BLIND_BG}`}>{x.low == null ? "—" : `${n0(x.low)} – ${n0(x.high)}`}</Td>
              {phaseB && <Td right className={`font-medium ${ADJUSTED_BG}`} data-testid="erpfc-month-adjusted">{n0(x.adjusted)}</Td>}
              {phaseB && <Td right className={ADJUSTED_BG} data-testid="erpfc-month-adjusted-tons">{t0(x.adjustedQty)}</Td>}
              {ncv && <Td right className="text-gray-600" data-testid="erpfc-month-new">{n0(x.newCustomers || 0)}</Td>}
              <Td right className="text-gray-600">{x.lastYear == null ? "—" : n0(x.lastYear)}</Td>
              <Td right data-testid="erpfc-actual">{x.actual == null ? <span className="text-gray-400">{histWait ? "…" : L("not uploaded", "لم يُرفع")}</span> : n0(x.actual)}</Td>
              <Td right className={x.diff == null || x.inRange == null ? "" : x.inRange ? "text-emerald-700" : "text-amber-700"}>
                {x.diff == null ? "—" : `${x.diff >= 0 ? "+" : "−"}${n0(Math.abs(x.diff))}${x.diffPct != null ? ` (${x.diff >= 0 ? "+" : "−"}${pctText(Math.abs(x.diffPct))})` : ""}`}
              </Td>
            </tr>
          ))}
          <tr className="bg-gray-50 font-semibold" data-testid="erpfc-month-total">
            <Td>{L("Total", "الإجمالي")}</Td>
            <Td right className={BLIND_BG} data-testid="erpfc-total-blind">{n0(blindTotal)}</Td>
            <Td right className={BLIND_BG} data-testid="erpfc-total-blind-tons">{t0(rows.reduce((a, x) => a + (x.blindQty || 0), 0))}</Td>
            <Td right className={`text-gray-500 font-normal ${BLIND_BG}`}>{low == null ? "—" : `${n0(low)} – ${n0(high)}`}</Td>
            {phaseB && <Td right className={ADJUSTED_BG} data-testid="erpfc-total-adjusted">{n0(adjustedTotal)}</Td>}
            {phaseB && <Td right className={ADJUSTED_BG} data-testid="erpfc-total-adjusted-tons">{t0(rows.reduce((a, x) => a + (x.adjustedQty || 0), 0))}</Td>}
            {ncv && <Td right className="font-normal" data-testid="erpfc-month-new-total">{n0(ncv.value)}</Td>}
            <Td right className="font-normal">{n0(rows.reduce((a, x) => a + (x.lastYear || 0), 0))}</Td>
            <Td right>{done ? n0(done.actual) : "—"}</Td>
            <Td right>{done ? `${done.diff >= 0 ? "+" : "−"}${n0(Math.abs(done.diff))}` : "—"}</Td>
          </tr>
        </Table>
        {ncv && (
          <p className="text-xs text-gray-500" data-testid="erpfc-new-note">
            {L(`New customers: an estimate of what customers who have not bought yet will bring, the average of the last ${(S.new_customers.years || []).length} years (${(S.new_customers.years || []).map((y) => `${monthLabel(y.from)} – ${monthLabel(y.to)}: ${n0(y.value)}, ${y.customers} customers`).join("; ")})${view.level === "division" ? ", this division's share" : ""}.${ncv.named > 0.5 ? ` ${n0(ncv.named)} of it is already named as new business by salesmen, so the estimate adds ${n0(ncv.value)}.` : ""} It has no product group or tons.`,
              `العملاء الجدد: تقدير لما سيجلبه عملاء لم يشتروا بعد، متوسط آخر ${(S.new_customers.years || []).length} سنوات${view.level === "division" ? "، حصة هذا القسم" : ""}.${ncv.named > 0.5 ? ` منها ${n0(ncv.named)} سمّاها المندوبون أعمالاً جديدة، فيضيف التقدير ${n0(ncv.value)}.` : ""} ليس له مجموعة منتجات ولا أطنان.`)}
          </p>
        )}
        {!ncv && !scoped && view.level === "company" && !S.new_customers && (
          <p className="text-xs text-gray-500" data-testid="erpfc-new-missing">
            {L("This run was made before the new customers line. Run the forecast again to add it.", "أُنشئ هذا التشغيل قبل سطر العملاء الجدد. شغّل التوقع من جديد لإضافته.")}
          </p>
        )}
        {view.level === "company" && !scoped && S.ignored_codes ? (
          <p className="text-xs text-gray-500" data-testid="erpfc-ignored">
            {L(`Actual is all ERP sales. The forecast leaves out ${S.ignored_codes} ignored ERP customer codes (${n0(S.ignored_net_last12)} SAR in the last 12 months), so actual can be a little higher.`,
              `الفعلي هو كل مبيعات ERP. التوقع يستبعد ${S.ignored_codes} رمز عميل مُتجاهَل (${n0(S.ignored_net_last12)} ريال في آخر 12 شهراً)، لذا قد يكون الفعلي أعلى قليلاً.`)}
          </p>
        ) : null}
        {(view.level !== "company" || scoped) && (
          <p className="text-xs text-gray-500" data-testid="erpfc-view-actual-note">
            {L("Actual of this view: ERP sales of its customers and product groups, put under divisions and salesmen by the forecast's own rule (customer's current owner).",
              "الفعلي لهذا العرض: مبيعات ERP لعملائه ومجموعات منتجاته، موزّعة على الأقسام والمندوبين بقاعدة التوقع نفسها (المالك الحالي للعميل).")}
          </p>
        )}
      </Section>

      {phaseB && <ChangeLog adjustments={adj.rows} view={view} inView={inView} userName={ownerName} L={L} />}

      {/* Product groups */}
      <Section title={L("By product group", "حسب مجموعة المنتجات")} sub={L("Next 12 months against the last 12 months, in SAR and tons.", "الأشهر الـ12 القادمة مقابل آخر 12 شهراً، بالريال والطن.")}>
        <Table testid="erpfc-groups" head={[L("Product group", "مجموعة المنتجات"),
          { label: L("Next 12 months, tons", "الـ12 القادمة، طن"), right: true }, { label: L("Next 12 months, SAR", "الـ12 القادمة، ريال"), right: true },
          { label: L("Share", "الحصة"), right: true },
          { label: L("Last 12 months, tons", "آخر 12 شهراً، طن"), right: true }, { label: L("Last 12 months, SAR", "آخر 12 شهراً، ريال"), right: true },
          { label: L("Change, tons", "التغير، طن"), right: true }]}>
          {groups.map((g) => (
            <tr key={g.group} data-testid="erpfc-group-row">
              <Td>{g.group}</Td>
              <Td right className="font-medium">{t0(g.qty)}</Td><Td right>{n0(g.value)}</Td><Td right className="text-gray-500">{share(g.value)}</Td>
              <Td right>{vHist ? t0(g.lastQty) : "…"}</Td><Td right>{vHist ? n0(g.lastValue) : "…"}</Td>
              <Td right>{vHist && g.lastQty ? `${g.qty >= g.lastQty ? "+" : "−"}${pctText(Math.abs(g.qty - g.lastQty) / g.lastQty, 0)}` : "—"}</Td>
            </tr>
          ))}
        </Table>
        <TonsGrid tons={tons} L={L} />
      </Section>

      {/* Accuracy */}
      <AccuracyPanel acc={acc} L={L} language={language} viewName={viewName} compare={S.used_model === "suggested" ? S.model_compare : null} />

      {/* Phase B: adjustments and the monthly cycle */}
      {phaseB && (
        <>
          {adj.error && <Note tone="error" data-testid="erpfc-adj-load-error">{adj.error}</Note>}
          <AdjustmentsPanel companyId={companyId} run={run} adjustments={adj.rows} me={me} users={base.org} userName={ownerName}
            ownerDivision={ownerDivision} owners={owners} groups={groupNames} months={months12} locked={monthLocked} L={L}
            onChanged={loadAdj} view={view} inView={inView} />
          <CyclePanel prev={prevRun} changes={changes} loadingPrev={!!prevRun && !prevData} history={history}
            showHistory={view.level === "company" && !scoped} L={L} />
          <TargetDraftPanel companyId={companyId} me={me} users={base.org} divName={divName} userName={ownerName} L={L} />
        </>
      )}

      {/* Divisions and salesmen */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {teams.length > 0 && (
          <Section title={L("By team", "حسب الفريق")} sub={L("Next 12 months against the last 12 months. Team = the manager above the customer's salesman.", "الأشهر الـ12 القادمة مقابل آخر 12 شهراً. الفريق = المدير المسؤول عن مندوب العميل.")}>
            <Table testid="erpfc-teams" head={[L("Team", "الفريق"), { label: L("SAR", "ريال"), right: true }, { label: L("Tons", "طن"), right: true }, { label: L("Share", "الحصة"), right: true }, { label: L("Last 12 months, SAR", "آخر 12 شهراً، ريال"), right: true }]}>
              {teams.map((e) => (
                <tr key={e.id || "none"} data-testid="erpfc-team-row">
                  <Td>{ownerName(e.id)}</Td><Td right>{n0(e.value)}</Td><Td right>{t0(e.qty)}</Td><Td right>{share(e.value)}</Td>
                  <Td right className="text-gray-500">{teamLast ? n0(teamLast.get(e.id || null) || 0) : "…"}</Td>
                </tr>
              ))}
              {ncv && (
                <tr data-testid="erpfc-team-new"><Td className="text-gray-600">{L("New customers (estimate, not split by team)", "عملاء جدد (تقدير، غير موزّع على الفرق)")}</Td>
                  <Td right>{n0(ncv.value)}</Td><Td right>—</Td><Td right>{share(ncv.value)}</Td><Td right>—</Td></tr>
              )}
            </Table>
          </Section>
        )}
        {regions.length > 0 && (
          <Section title={L("By region", "حسب المنطقة")} sub={L("Next 12 months against the last 12 months. Region = where the customer's latest ERP invoice was sold.", "الأشهر الـ12 القادمة مقابل آخر 12 شهراً. المنطقة = منطقة آخر فاتورة ERP للعميل.")}>
            <Table testid="erpfc-regions" head={[L("Region", "المنطقة"), { label: L("SAR", "ريال"), right: true }, { label: L("Tons", "طن"), right: true }, { label: L("Share", "الحصة"), right: true }, { label: L("Last 12 months, SAR", "آخر 12 شهراً، ريال"), right: true }]}>
              {regions.map((e) => (
                <tr key={e.id || "none"} data-testid="erpfc-region-row">
                  <Td>{regionName(e.id, L)}</Td><Td right>{n0(e.value)}</Td><Td right>{t0(e.qty)}</Td><Td right>{share(e.value)}</Td>
                  <Td right className="text-gray-500">{regionLast ? n0(regionLast.get(e.id || null) || 0) : "…"}</Td>
                </tr>
              ))}
              {ncv && (
                <tr data-testid="erpfc-region-new"><Td className="text-gray-600">{L("New customers (estimate, not split by region)", "عملاء جدد (تقدير، غير موزّع على المناطق)")}</Td>
                  <Td right>{n0(ncv.value)}</Td><Td right>—</Td><Td right>{share(ncv.value)}</Td><Td right>—</Td></tr>
              )}
            </Table>
          </Section>
        )}
        {!noDivisions && <Section title={L("By division", "حسب القسم")} sub={L("Next 12 months.", "الأشهر الـ12 القادمة.")}>
          <Table testid="erpfc-divisions" head={[L("Division", "القسم"), { label: L("SAR", "ريال"), right: true }, ...(divNc ? [{ label: L("of which new customers", "منها عملاء جدد"), right: true }] : []), { label: L("Tons", "طن"), right: true }, { label: L("Share", "الحصة"), right: true }, { label: L("Min – Max / Model", "الأدنى – الأعلى / النموذج"), right: true }]}>
            {divisions.map((e) => (
              <tr key={e.id || "none"} data-testid="erpfc-division-row">
                <Td>{divName(e.id)}</Td><Td right>{n0(e.value)}</Td>{divNc && <Td right className="text-gray-600" data-testid="erpfc-division-new">{n0(e.newCustomers)}</Td>}<Td right>{t0(e.qty)}</Td><Td right>{share(e.value)}</Td>
                <Td right className="text-gray-500">{e.low == null ? "—" : `${n0(e.low)} – ${n0(e.high)}`}</Td>
              </tr>
            ))}
          </Table>
        </Section>}
        <Section title={L("By salesman", "حسب المندوب")} sub={L("Next 12 months. Owner = the customer's CRM owner.", "الأشهر الـ12 القادمة. المالك = مالك العميل في النظام.")}>
          <Table testid="erpfc-salesmen" head={[L("Salesman", "المندوب"), { label: L("SAR", "ريال"), right: true }, { label: L("Tons", "طن"), right: true }, { label: L("Share", "الحصة"), right: true }, { label: L("Min – Max / Model", "الأدنى – الأعلى / النموذج"), right: true }]}>
            {salesmen.map((e) => (
              <tr key={e.id || "none"} data-testid="erpfc-salesman-row">
                <Td>{ownerName(e.id)}</Td><Td right>{n0(e.value)}</Td><Td right>{t0(e.qty)}</Td><Td right>{share(e.value)}</Td>
                <Td right className="text-gray-500">{e.low == null ? "—" : `${n0(e.low)} – ${n0(e.high)}`}</Td>
              </tr>
            ))}
          </Table>
        </Section>
      </div>

      {/* Customers */}
      <Section title={L("Customers", "العملاء")} sub={L(`${customers.length} customers with a forecast, largest first. Click a customer to open it.`, `${customers.length} عميلاً لهم توقع، الأكبر أولاً. انقر على عميل لفتحه.`)}
        right={<input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(SHOW); }}
          placeholder={L("Search customer, group, salesman, division", "ابحث عن عميل أو مجموعة أو مندوب أو قسم")}
          className="px-2 py-1 text-sm border border-gray-300 rounded-md min-w-[16rem]" data-testid="erpfc-search" />}>
        <Table testid="erpfc-customers" head={[L("Customer", "العميل"), L("Product groups", "مجموعات المنتجات"), L("Status", "الحالة"),
          L("Salesman", "المندوب"), noDivisions ? L("Team", "الفريق") : L("Division", "القسم"), { label: L("Next 12 months, tons", "الـ12 القادمة، طن"), right: true },
          { label: L("Next 12 months, SAR", "الأشهر الـ12 القادمة، ريال"), right: true }, { label: L("Share", "الحصة"), right: true }]}>
          {shown.slice(0, limit).map((c) => (
            <React.Fragment key={c.key}>
              <tr data-testid="erpfc-customer-row" className={`cursor-pointer hover:bg-blue-50/50 ${openKey === c.key ? "bg-blue-50" : ""}`}
                onClick={() => setOpenKey((k) => (k === c.key ? null : c.key))} aria-expanded={openKey === c.key}>
                <Td>
                  <div className="font-medium text-blue-800">{c.name}</div>
                  {!c.matched && <span className="text-xs px-1.5 rounded bg-amber-100 text-amber-800">{L("Not matched", "غير مطابق")}</span>}
                  {c.contact_id && lostMap.has(c.contact_id) && <span className="ms-1 text-xs px-1.5 rounded bg-red-100 text-red-800" data-testid="erpfc-lost">{L("Lost", "مفقود")}</span>}
                </Td>
                <Td className="text-xs text-gray-600">{c.groups.join(", ")}</Td>
                <Td>{statusText(c.status)}</Td>
                <Td>{ownerName(c.owner_id)}</Td>
                <Td>{noDivisions ? ownerName(teamOf.get(c.owner_id)) : divName(c.division_id)}{c.otherDivisions > 0 && <span className="text-xs text-gray-500"> +{c.otherDivisions}</span>}</Td>
                <Td right>{t0(c.qty)}</Td>
                <Td right>{n0(c.value)}</Td>
                <Td right className="text-gray-500">{share(c.value)}</Td>
              </tr>
              {openKey === c.key && (
                <tr data-testid="erpfc-customer-open">
                  <td colSpan={8} className="p-2">
                    <CustomerDetail customer={c} lines={detail.lines} hist={allHist} back={customerBack} dataThrough={run.data_through} L={L} statusText={statusText}
                      canRun={canRun} lost={!!(c.contact_id && lostMap.has(c.contact_id))}
                      adjust={phaseB && !String(c.key).startsWith("new:") && (!ownTeam || teamOf.get(c.owner_id) === me?.id) ? {
                        locked: monthLocked,
                        byGroup: new Map([...openByKG.values()].filter((a) => a.customer_key === c.key).map((a) => [a.product_group, a])),
                        onPropose: propose,
                        direct: ["manager", "head", "director", "admin"].includes(me?.role),
                      } : null}
                      onLostChanged={(id, v) => setLostChanged((m) => new Map(m).set(id, v ? new Date().toISOString() : null))} />
                    {lostChanged.size > 0 && (
                      <p className="text-xs text-gray-500 mt-1" data-testid="erpfc-lost-next-run">
                        {L("Lost changes count from the next Run forecast. This forecast does not change.", "تغييرات الفقد تُحسب من التشغيل القادم. هذا التوقع لا يتغير.")}
                      </p>
                    )}
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </Table>
        {shown.length > limit && <Btn kind="link" onClick={() => setLimit((n) => n + SHOW)} data-testid="erpfc-more">{L(`Show more (${shown.length - limit})`, `عرض المزيد (${shown.length - limit})`)}</Btn>}
      </Section>

      {/* One-page board summary, drawn off screen only while the PDF is made */}
      {pdf && (
        <div style={{ position: "fixed", left: -12000, top: 0, width: 1120 }} aria-hidden="true">
          <div ref={boardRef} className="bg-white p-6 space-y-4" style={{ width: 1120 }} data-testid="erpfc-board" dir={language === "ar" ? "rtl" : "ltr"}>
            <div className="flex items-end justify-between border-b-2 border-blue-700 pb-2">
              <div>
                <div className="text-xl font-bold text-gray-900">{L("Sales forecast — next 12 months", "توقع المبيعات — الأشهر الـ12 القادمة")}</div>
                <div className="text-sm text-gray-600">{companyName} · {viewName}</div>
              </div>
              <div className="text-xs text-gray-600 text-end">
                {L("ERP data through", "بيانات ERP حتى")} {monthLabel(run.data_through)} · {run.status === "locked" ? `${L("Locked", "مقفل")} ${dayLabel(run.locked_at)}` : L("Preview — not locked yet", "معاينة — غير مقفل بعد")}
                <br />{L("Printed", "طُبع")} {new Date().toLocaleDateString("en-CA")}
              </div>
            </div>
            <div className="grid grid-cols-5 gap-3">
              {tiles.map(([id, k, v, sub]) => (
                <div key={id} className="border border-gray-200 rounded-md p-2">
                  <div className="text-xs text-gray-500">{k}</div>
                  <div className="text-lg font-semibold text-gray-900">{v}</div>
                  <div className="text-[11px] text-gray-500">{sub}</div>
                </div>
              ))}
            </div>
            <ForecastChart points={withBlind(chartPoints(actual || new Map(), fcMonths, run.data_through, historyBack(actual, run.data_through)))} L={L} forecastName={useAdjusted ? adjustedName : blindName} width={1070} height={260} testid="erpfc-board-chart" />
            <div className="grid grid-cols-2 gap-4 text-xs">
              <table className="w-full">
                <thead><tr className="border-b text-gray-600"><th className="text-start py-1">{L("Product group", "مجموعة المنتجات")}</th><th className="text-end">{L("Tons", "طن")}</th><th className="text-end">{L("SAR", "ريال")}</th><th className="text-end">{L("Last 12m SAR", "آخر 12 شهراً ريال")}</th></tr></thead>
                <tbody>{groups.map((g) => <tr key={g.group} className="border-b border-gray-100"><td className="py-0.5">{g.group}</td><td className="text-end">{t0(g.qty)}</td><td className="text-end">{n0(g.value)}</td><td className="text-end">{n0(g.lastValue)}</td></tr>)}</tbody>
              </table>
              <table className="w-full">
                <thead><tr className="border-b text-gray-600"><th className="text-start py-1">{view.level !== "company" ? L("Salesman", "المندوب") : noDivisions ? L("Team", "الفريق") : L("Division", "القسم")}</th><th className="text-end">{L("SAR", "ريال")}</th><th className="text-end">{L("Share", "الحصة")}</th><th className="text-end">{L("Min – Max / Model", "الأدنى – الأعلى / النموذج")}</th></tr></thead>
                <tbody>{(view.level !== "company" ? salesmen : noDivisions ? teams : divisions).map((e) => (
                  <tr key={e.id || "none"} className="border-b border-gray-100"><td className="py-0.5">{view.level === "company" && !noDivisions ? divName(e.id) : ownerName(e.id)}</td><td className="text-end">{n0(e.value)}</td><td className="text-end">{share(e.value)}</td><td className="text-end">{e.low == null ? "—" : `${n0(e.low)} – ${n0(e.high)}`}</td></tr>
                ))}</tbody>
              </table>
            </div>
            {acc && (
              <div className="text-xs text-gray-600">
                {L(`Accuracy, tested on the last ${acc.months.length} months: typical monthly error ±${pctText(acc.monthly || 0, 0)}, 3-month ±${pctText(acc.quarterly || 0, 0)}, 12-month total ±${pctText(acc.year || 0, 0)}. ERP sales only, without VAT. The test covers existing customers; the new customers line is an estimate on top.`,
                  `الدقة، مُختبرة على آخر ${acc.months.length} شهراً: الخطأ الشهري المعتاد ±${pctText(acc.monthly || 0, 0)}، لكل 3 أشهر ±${pctText(acc.quarterly || 0, 0)}، إجمالي 12 شهراً ±${pctText(acc.year || 0, 0)}. مبيعات ERP فقط، بدون ضريبة. الاختبار يخص العملاء الحاليين؛ سطر العملاء الجدد تقدير يُضاف فوقه.`)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Tons by product group, month by month (for production), folded by default. */
function TonsGrid({ tons, L }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Btn kind="link" onClick={() => setOpen((o) => !o)} data-testid="erpfc-tons-toggle">
        {open ? L("Hide tons by month", "إخفاء الأطنان بالشهر") : L("Tons by product group, month by month", "الأطنان حسب مجموعة المنتجات، شهراً بشهر")}
      </Btn>
      {open && (
        <div className="mt-2">
          <Table testid="erpfc-tons" head={[L("Month", "الشهر"), ...tons.groups.map((g) => ({ label: g, right: true })), { label: L("Total", "الإجمالي"), right: true }]}>
            {tons.rows.map((x) => (
              <tr key={x.month}>
                <Td>{monthLabel(x.month)}</Td>
                {tons.groups.map((g) => <Td key={g} right>{t0(x[g])}</Td>)}
                <Td right className="font-medium">{t0(tons.groups.reduce((a, g) => a + (Number(x[g]) || 0), 0))}</Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </div>
  );
}
