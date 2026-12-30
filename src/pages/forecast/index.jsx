import React, { useState, useEffect, useMemo } from "react";
import Icon from "../../components/AppIcon";
import Header from "../../components/ui/Header";
import NavigationBreadcrumbs from "../../components/ui/NavigationBreadcrumbs";
import { format, startOfMonth, endOfMonth, subMonths, startOfQuarter, endOfQuarter, startOfYear, endOfYear } from "date-fns";
import { useAuth } from "../../contexts/AuthContext";
import { useDateRange } from "../../contexts/DateRangeContext";
import { forecastService, userService } from "../../services/supabaseService";
import { computeKpiStripData } from "../../utils/kpiStripData";
import { computeWinRate } from "../../utils/planningCalculations";
import { isAnnualRange } from "../../utils/dashboardDateUtils";
import { buildForecast, DEFAULT_STAGE_WEIGHTS } from "../../utils/forecastEngine";
import { generateInsights, generatePrediction } from "../../utils/forecastInsights";
import ForecastKPIBar     from "./components/ForecastKPIBar";
import AIInsightsPanel    from "./components/AIInsightsPanel";
import AIPredictionCard   from "./components/AIPredictionCard";
import StageBreakdown     from "./components/StageBreakdown";
import ForecastDealTable  from "./components/ForecastDealTable";
import ForecastGroupBreakdown from "./components/ForecastGroupBreakdown";
import SalesmanContribution   from "./components/SalesmanContribution";
import ProjectionChart    from "../company-dashboard/components/forecast/ProjectionChart";
import ForecastAISummary  from "../company-dashboard/components/forecast/ForecastAISummary";
import { useCurrency }    from "../../contexts/CurrencyContext";
import { useLanguage }   from "../../i18n";
import ErpForecastView from "./components/ErpForecastView";
import { canUseErp, useErpEnabled } from "../../services/erpService";
import {
  canRunForecast, useForecastEnabled, usePhaseBEnabled, useSingleManager, canLockForecast, FORECAST_SCOPED_ROLES,
} from "../../services/forecastSimpleService";

// ── Period presets ──────────────────────────────────────────────────────────

const PERIOD_PRESETS = [
  { id: "this_month",   label: "This Month" },
  { id: "last_month",   label: "Last Month" },
  { id: "this_quarter", label: "This Quarter" },
  { id: "this_year",    label: "This Year" },
];

const ymd = (d) => format(d, "yyyy-MM-dd");

function getPeriodDates(period) {
  const now = new Date();
  switch (period) {
    case "last_month":   { const d = subMonths(now, 1); return { from: startOfMonth(d), to: endOfMonth(d) }; }
    case "this_quarter": return { from: startOfQuarter(now), to: endOfQuarter(now) };
    case "this_year":    return { from: startOfYear(now),    to: endOfYear(now) };
    case "this_month":
    default:             return { from: startOfMonth(now),   to: endOfMonth(now) };
  }
}

// Match the active date range back to a preset id (or "custom") for button highlight
function matchPeriod(dateRange) {
  if (!dateRange?.from || !dateRange?.to) return "custom";
  for (const p of PERIOD_PRESETS) {
    const { from, to } = getPeriodDates(p.id);
    if (ymd(from) === dateRange.from && ymd(to) === dateRange.to) return p.id;
  }
  return "custom";
}

// Roles that oversee multiple salesmen and can drill into one
const MULTI_REP_ROLES = ["director", "manager", "admin", "head"];

// ── Skeleton ──────────────────────────────────────────────────────────────────

const PageSkeleton = () => (
  <div className="animate-pulse space-y-6">
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
      {[...Array(5)].map((_, i) => (
        <div key={i} className="h-24 bg-muted rounded-lg" />
      ))}
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 h-64 bg-muted rounded-lg" />
      <div className="h-64 bg-muted rounded-lg" />
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 h-48 bg-muted rounded-lg" />
      <div className="h-48 bg-muted rounded-lg" />
    </div>
    <div className="h-64 bg-muted rounded-lg" />
  </div>
);

// ── Page ──────────────────────────────────────────────────────────────────────

const ForecastPage = () => {
  const { t, language } = useLanguage();
  const { user, userProfile, company } = useAuth();
  const { preferredCurrency } = useCurrency();

  const { dateRange, setRange } = useDateRange();
  // closedLost.count starts null — "not read yet", which the win rate reports as
  // no figure rather than as a 0 denominator.
  // Every key getForecastData returns, so a first render before the fetch
  // resolves reads a real value rather than undefined.
  const [rawData, setRawData] = useState({
    deals: [], target: null,
    achieved: 0, achievedGross: 0, returnsTotal: 0, invoiceCount: 0,
    wonNotInvoiced: { total: 0, count: 0 },
    closedLost: { count: null },
  });
  const [groupBreakdown, setGroupBreakdown] = useState([]);
  const [isLoading, setIsLoading]     = useState(false);
  const [fetchError, setFetchError]   = useState(null);

  const role = userProfile?.role;
  const canFilterSalesman = MULTI_REP_ROLES.includes(role);

  // The official forecast is the ERP forecast run (Settings → ERP data → Forecast),
  // ERP sales only (20 Dec 2026). It is the first tab for the roles that can read
  // ERP data; everyone else, and every company without an ERP forecast set up,
  // sees the CRM pipeline view exactly as before.
  //
  // Forecast Phase B (migrations/forecast_phase_b.sql, once applied): a manager,
  // supervisor or salesman sees the ERP tab too, with only his own and his team's
  // customers ("scoped"). Before that file the tab is exactly as in Phase A.
  const erpRole = canUseErp(role);
  const scopedRole = FORECAST_SCOPED_ROLES.includes(role);
  const erpOn = useErpEnabled(erpRole);
  const erpForecastOn = useForecastEnabled((erpRole && erpOn) || scopedRole);
  const phaseB = usePhaseBEnabled(erpForecastOn);
  // The only manager of a company (30 Dec 2026) sees the whole company, as the director does, and his team as a view.
  const singleManager = useSingleManager(company?.id, phaseB === true && role === "manager");
  const scoped = phaseB === true && scopedRole && !singleManager;
  const showErp = erpForecastOn && phaseB !== null && singleManager !== null && (scoped || (erpRole && erpOn));
  const [view, setView] = useState("erp");
  const activeView = showErp ? view : "crm";

  // Salesman filter (only meaningful for multi-rep roles)
  const [selectedSalesman, setSelectedSalesman] = useState("all");
  const [salesmen, setSalesmen] = useState([]);

  // Active period preset (drives button highlight); derived from the shared range
  const activePeriod = matchPeriod(dateRange);

  const applyPeriod = (periodId) => {
    const { from, to } = getPeriodDates(periodId);
    setRange({ from: ymd(from), to: ymd(to) });
  };

  // Load the company's active salesmen for the drill-down dropdown
  useEffect(() => {
    if (!company?.id || !canFilterSalesman) return;
    let cancelled = false;
    (async () => {
      const { data } = await userService.getCompanyUsers(company.id, {
        role: "salesman",
        status: "active",
      });
      if (!cancelled) setSalesmen(data || []);
    })();
    return () => { cancelled = true; };
  }, [company?.id, canFilterSalesman]);

  useEffect(() => {
    if (!user?.id) return;
    if (!dateRange.isAllTime && !dateRange.from) return;

    let cancelled = false;
    const ownerId = selectedSalesman !== "all" ? selectedSalesman : null;

    const load = async () => {
      setIsLoading(true);
      setFetchError(null);

      const [forecastResult, groupResult] = await Promise.all([
        forecastService.getForecastData({
          companyId:   company?.id,
          userId:      user.id,
          role,
          periodStart: dateRange.from || null,
          periodEnd:   dateRange.to   || null,
          ownerId,
        }),
        forecastService.getForecastGroupBreakdown({
          companyId: company?.id,
          userId:    user.id,
          role,
          ownerId,
        }),
      ]);

      if (cancelled) return;

      if (forecastResult.error) {
        setFetchError(forecastResult.error);
      } else {
        // closedLost is the win rate's denominator — the lost half of the same
        // scope and window. It is kept OUT of `deals` on purpose; see
        // forecastService.getForecastData section 2b.
        setRawData({
          deals: forecastResult.deals || [],
          target: forecastResult.target,
          // The shared Achieved and won-not-invoiced for this scope and period.
          achieved: forecastResult.achieved || 0,
          achievedGross: forecastResult.achievedGross || 0,
          returnsTotal: forecastResult.returnsTotal || 0,
          invoiceCount: forecastResult.invoiceCount || 0,
          wonNotInvoiced: forecastResult.wonNotInvoiced || { total: 0, count: 0 },
          closedLost: forecastResult.closedLost || { count: null },
        });
      }
      setGroupBreakdown(groupResult.groups || []);
      setIsLoading(false);
    };

    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company?.id, user?.id, role, dateRange.from, dateRange.to, dateRange.isAllTime, selectedSalesman]);

  // The REAL win rate driving the AI Prediction card's confidence, which used to
  // be a synthetic committed/target + deal-count score. THE ONE CONVERSION RULE
  // (computeWinRate → pickConversion, CEO 2026-10-13), the same as Planning:
  //   1. this scope's own 3 completed months (the drilled-into salesman, else
  //      the whole company)
  //   2. none: one salesman borrows his main division's rate (10+ deals)
  //   3. then the company's
  //   4. only with no company rate, an assumed 50%, labelled as such
  // The old all-history step is gone with it. A rep who created deals and won
  // none has a measured 0% rate, which is real data.
  const [winRate, setWinRate] = useState({ rate: null, basis: "none" });
  useEffect(() => {
    if (!company?.id) { setWinRate({ rate: null, basis: "none" }); return; }
    let cancelled = false;
    (async () => {
      const ownerIds = selectedSalesman !== "all" ? [selectedSalesman] : null;
      const r = await computeWinRate({ companyId: company.id, ownerIds });
      if (cancelled) return;
      setWinRate(r.source ? { rate: r.winRatePct, basis: r.source } : { rate: null, basis: "none" });
    })();
    return () => { cancelled = true; };
  }, [company?.id, selectedSalesman]);

  // The 5th argument is what stops this page having its own idea of revenue:
  // Committed becomes the shared Achieved and won-not-invoiced is carried as
  // its own term (utils/forecastEngine.js).
  const forecast   = useMemo(() => buildForecast(
    rawData.deals,
    rawData.target?.target_amount ?? 0,
    null,
    null,
    { achieved: rawData.achieved, wonNotInvoiced: rawData.wonNotInvoiced?.total || 0 },
  ), [rawData]);
  const insights   = useMemo(() => generateInsights(forecast, rawData.deals, rawData.target?.target_amount ?? 0, rawData.closedLost), [forecast, rawData]);
  const prediction = useMemo(
    () => generatePrediction(forecast, rawData.deals, rawData.target?.target_amount ?? 0, winRate),
    [forecast, rawData, winRate],
  );

  const targetAmount = rawData.target?.target_amount ?? 0;

  // Director view: the KPI bar mirrors the Director dashboard for the SELECTED
  // period by reusing the exact same computeKpiStripData function — Committed =
  // invoiced won by invoice_date (final value), Target/Attainment/Gap from the
  // same source. This windows by invoice_date (not closed_at), so deals invoiced
  // in a different year are never counted. Others keep the projection view.
  const isDirectorView = ["director", "head", "admin"].includes(role) && selectedSalesman === "all";
  const [kpiTotals, setKpiTotals] = useState(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!company?.id || !isDirectorView || !dateRange?.from || !dateRange?.to) { setKpiTotals(null); return; }
      const range = {
        start: dateRange.from,
        end: dateRange.to,
        isAnnual: isAnnualRange(dateRange.from, dateRange.to),
      };
      const { totals } = await computeKpiStripData({ companyId: company.id, ownerIds: null, range });
      if (!cancelled) setKpiTotals(totals);
    })();
    return () => { cancelled = true; };
  }, [company?.id, isDirectorView, dateRange?.from, dateRange?.to]);

  // One target for every role: the service's, which is now the shared rule.
  const kpiTarget = targetAmount;
  // A visible disagreement rather than a silent override. The two are computed
  // by the same shared helpers over the same scope and period, so they should
  // be equal; if they are not, the page says so instead of picking one.
  const targetDisagreement = (isDirectorView && kpiTotals
    && Math.abs((kpiTotals.target || 0) - targetAmount) > 1)
    ? { strip: kpiTotals.target, service: targetAmount }
    : null;
  // The director override that used to live here is GONE. It existed because
  // this page computed its own Committed, Target, Attainment and Gap and only
  // the director view was patched to the shared figures; every other role saw
  // the page's own. getForecastData now returns the shared Achieved and the
  // shared Target for EVERY role, so the override would be overwriting
  // correct numbers with the same correct numbers — and silently hiding any
  // future disagreement between the two.
  //
  // computeKpiStripData is still read (above) for one purpose: kpiTotals.target
  // is compared against the service's target below, and a mismatch is shown
  // rather than papered over.
  const kpiForecast = forecast;

  // Per-salesman share of the weighted OPEN pipeline. Derived from the deals
  // already loaded (they carry owner info), so no extra fetch is needed and the
  // weighting matches the forecast (DEFAULT_STAGE_WEIGHTS, same as buildForecast
  // is called here without historical rates). Only meaningful in the company-wide
  // "All Salesmen" view — hidden when a single salesman is selected.
  const salesmanContribution = useMemo(() => {
    if (selectedSalesman !== "all") return [];
    const openDeals = (rawData.deals || []).filter(
      (d) => !["won", "lost"].includes(d.stage) && d.owner_id,
    );
    const map = {};
    openDeals.forEach((d) => {
      const id = d.owner_id;
      const weight = DEFAULT_STAGE_WEIGHTS[d.stage] ?? 0.1;
      const value = parseFloat(d.amount) || 0;
      if (!map[id]) {
        map[id] = { id, name: d.owner?.full_name || "Unknown", dealCount: 0, totalValue: 0, weightedValue: 0 };
      }
      map[id].dealCount += 1;
      map[id].totalValue += value;
      map[id].weightedValue += value * weight;
    });
    const totalWeighted = Object.values(map).reduce((s, x) => s + x.weightedValue, 0);
    return Object.values(map)
      .map((s) => ({ ...s, pct: totalWeighted > 0 ? (s.weightedValue / totalWeighted) * 100 : 0 }))
      .sort((a, b) => b.weightedValue - a.weightedValue);
  }, [rawData.deals, selectedSalesman]);

  // Name of the drilled-into salesman ("" when viewing all) — labels the KPI cards
  const selectedSalesmanName =
    selectedSalesman !== "all"
      ? salesmen.find((s) => s.id === selectedSalesman)?.full_name || ""
      : "";

  const breadcrumbs = [
    { label: t("forecastPage.breadcrumbDashboard"), path: "/company-dashboard" },
    { label: t("forecastPage.breadcrumbForecast") },
  ];

  return (
    <div className="min-h-screen bg-background">
      <Header />

      <main className="max-w-screen-2xl mx-auto px-4 lg:px-8 py-6 space-y-6">
        {/* Page header */}
        <div>
          <NavigationBreadcrumbs items={breadcrumbs} />

          <div className="flex flex-wrap items-start justify-between gap-4 mt-3">
            <div>
              <h1 className="text-2xl font-bold text-foreground">{t("forecastPage.title")}</h1>
              <p className="text-sm text-muted-foreground mt-0.5">
                {t(activeView === "erp" ? "forecastPage.subtitleErp" : "forecastPage.subtitle")}
              </p>
            </div>

            <div className="flex items-center gap-3">
              {/* Target badge */}
              {targetAmount > 0 && (
                <div className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-50 border border-violet-200 text-xs font-medium text-violet-700">
                  <Icon name="Target" size={12} />
                  {t("forecastPage.targetActive")}
                </div>
              )}

            </div>
          </div>
        </div>

        {showErp && (
          <div className="flex flex-wrap gap-1 border-b border-border" role="tablist" data-testid="forecast-views">
            {[
              ["erp", language === "ar" ? "توقع ERP (الرسمي)" : "ERP forecast (official)"],
              ["crm", language === "ar" ? "خط الصفقات في النظام" : "CRM pipeline"],
            ].map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={activeView === id} data-testid={`forecast-view-${id}`}
                onClick={() => setView(id)}
                className={`px-3 py-2 text-sm -mb-px border-b-2 ${activeView === id ? "border-primary text-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                {label}
              </button>
            ))}
          </div>
        )}

        {activeView === "erp" && company?.id && (
          <ErpForecastView companyId={company.id} companyName={company.name} canRun={canRunForecast(role)}
            scoped={scoped} ownTeam={!!singleManager} phaseB={phaseB === true} me={{ id: user?.id, role }} canLock={canLockForecast(role)} />
        )}

        {activeView === "crm" && (<>
        {/* Filters: period presets + salesman drill-down */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">Period:</span>
          {PERIOD_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => applyPeriod(p.id)}
              className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors border ${
                activePeriod === p.id
                  ? "bg-primary text-primary-foreground border-primary"
                  : "border-border text-muted-foreground hover:bg-muted/60"
              }`}
            >
              {p.label}
            </button>
          ))}
          {activePeriod === "custom" && (
            <span className="text-xs px-3 py-1.5 rounded-lg font-medium border border-border bg-muted/40 text-muted-foreground">
              Custom
            </span>
          )}

          {canFilterSalesman && salesmen.length > 0 && (
            <div className="flex items-center gap-2 ml-auto">
              <Icon name="User" size={13} className="text-muted-foreground" />
              <select
                value={selectedSalesman}
                onChange={(e) => setSelectedSalesman(e.target.value)}
                className="text-xs px-3 py-1.5 border border-border rounded-lg bg-card text-card-foreground focus:outline-none focus:border-primary"
              >
                <option value="all">All Salesmen</option>
                {salesmen.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name || s.email}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* No period */}
        {!dateRange.from && !dateRange.isAllTime && !isLoading && (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <Icon name="Calendar" size={48} className="text-muted-foreground mb-3" />
            <p className="text-lg font-medium text-card-foreground mb-1">{t("forecastPage.selectPeriod")}</p>
            <p className="text-sm text-muted-foreground">
              {t("forecastPage.selectPeriodHint")}
            </p>
          </div>
        )}

        {/* Loading */}
        {isLoading && <PageSkeleton />}

        {/* Error */}
        {fetchError && !isLoading && (
          <div className="flex items-center gap-3 p-4 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive">
            <Icon name="AlertCircle" size={20} className="flex-shrink-0" />
            <div>
              <p className="font-medium">{t("forecastPage.loadFailed")}</p>
              <p className="text-sm opacity-80">
                {typeof fetchError === "string" ? fetchError : t("forecastPage.tryRefreshing")}
              </p>
            </div>
          </div>
        )}

        {/* Main content */}
        {!isLoading && !fetchError && (dateRange.from || dateRange.isAllTime) && rawData.deals.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <Icon name="TrendingUp" size={48} className="text-muted-foreground mb-3" />
            <p className="text-lg font-medium text-card-foreground mb-1">{t("forecastPage.noDeals")}</p>
            <p className="text-sm text-muted-foreground">{t("forecastPage.tryDifferentPeriod")}</p>
          </div>
        )}

        {!isLoading && !fetchError && (dateRange.from || dateRange.isAllTime) && rawData.deals.length > 0 && (
          <div className="space-y-6">
            {/* KPI Bar */}
            <ForecastKPIBar
              forecast={kpiForecast}
              targetAmount={kpiTarget}
              targetDisagreement={targetDisagreement}
              salesmanName={selectedSalesmanName}
              deals={rawData.deals}
              periodLabel={PERIOD_PRESETS.find((p) => p.id === activePeriod)?.label || "Custom range"}
            />

            {/* AI Forecast Summary */}
            <ForecastAISummary
              deals={rawData.deals}
              target={targetAmount}
              period={new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" })}
              companyName={company?.name}
              role={userProfile?.role}
              currency={preferredCurrency || "SAR"}
              companyId={company?.id}
            />

            {/* Row 1: Projection chart (+ salesman contribution below it) + AI Prediction */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 space-y-6">
                <ProjectionChart projection={forecast.projection} target={targetAmount} />
                {/* Fills the empty left-column space below the chart, above
                    Pipeline Insights (company-wide "All Salesmen" view only). */}
                {salesmanContribution.length > 0 && (
                  <SalesmanContribution contribution={salesmanContribution} />
                )}
              </div>
              <div>
                <AIPredictionCard prediction={prediction} />
              </div>
            </div>

            {/* Product Group breakdown — bar chart + table */}
            {groupBreakdown.length > 0 && (
              <ForecastGroupBreakdown groups={groupBreakdown} />
            )}

            {/* Row 2: AI Insights + Stage Breakdown */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2">
                <AIInsightsPanel insights={insights} />
              </div>
              <div>
                <StageBreakdown byStage={forecast.byStage} />
              </div>
            </div>

            {/* Row 3: Deal table (full width) */}
            <ForecastDealTable deals={rawData.deals} />
          </div>
        )}
        </>)}
      </main>
    </div>
  );
};

export default ForecastPage;
