import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "../../../i18n";
import { STATUS, levelTotals } from "../../../utils/forecastSimple";
import { listRuns, runForPage, divisionNames } from "../../../services/forecastSimpleService";
import { listBatches, batchMonths, companyUsers } from "../../../services/erpService";
import {
  pickRun, actualByMonth, actualWindow, monthRows, soFar, customerRows, companyError,
} from "../../../utils/erpForecastView";
import { Note, Section, Table, Td, SAR, pctText, monthLabel, dayLabel, Btn } from "../../settings/components/erp/ui";

/**
 * FORECAST PAGE → ERP FORECAST (20 Dec 2026). The company's official forecast:
 * the ERP forecast run made in Settings → ERP data → Forecast, read only here.
 * ERP sales only — CRM deals are not added (user's decision, 20 Dec 2026).
 * Admin, director, head and manager (the roles that can read ERP data).
 */
const STATUS_AR = { active: "نشط", at_risk: "معرّض للخطر", lapsed: "منقطع", lost: "مفقود", sparse: "متقطع" };
const n0 = (x) => SAR(x, 0);
const SHOW = 25;

export default function ErpForecastView({ companyId, canRun }) {
  const { language } = useLanguage();
  const L = (en, ar) => (language === "ar" ? ar : en);
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true });
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(SHOW);

  useEffect(() => {
    let alive = true;
    setState({ loading: true });
    (async () => {
      try {
        // Everything in parallel: the run, names and the monthly actuals do not wait for each other.
        const monthsP = listBatches(companyId)
          .then((batches) => Promise.all(batches.filter((b) => b.status !== "rejected").map((b) => batchMonths(b.id))));
        const namesP = Promise.all([divisionNames(companyId), companyUsers(companyId).catch(() => [])]);
        const runs = await listRuns(companyId);
        const { run, newerPreview } = pickRun(runs);
        if (!run) { if (alive) setState({ loading: false, run: null }); return; }
        const [detail, [divisions, users], months] = await Promise.all([runForPage(run.id), namesP, monthsP]);
        if (!alive) return;
        setState({
          loading: false, run, newerPreview, detail, divisions,
          users: Object.fromEntries((users || []).map((u) => [u.id, u.full_name || u.email])),
          actual: actualByMonth(months),
        });
      } catch (e) {
        if (alive) setState({ loading: false, error: e.message });
      }
    })();
    return () => { alive = false; };
  }, [companyId]);

  const { run, detail, actual } = state;
  const S = run?.summary || {};
  const rows = useMemo(() => (run && actual ? monthRows(S.next12, actual, run.data_through) : []), [run, actual]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = useMemo(() => soFar(rows), [rows]);
  const last12 = useMemo(() => (run && actual ? actualWindow(actual, String(run.data_through).slice(0, 7), 12) : null), [run, actual]);
  const levels = useMemo(() => (detail ? levelTotals(detail.lines, detail.backtest) : []), [detail]);
  const customers = useMemo(() => (detail ? customerRows(detail.lines) : []), [detail]);
  const err = useMemo(() => (detail ? companyError(detail.backtest) : null), [detail]);

  const divName = (id) => (id ? (state.divisions?.[id] || L("Division", "قسم")) : L("Unassigned", "غير مُسنَد"));
  const ownerName = (id) => (id ? (state.users?.[id] || L("Salesman", "مندوب")) : L("Unassigned", "غير مُسنَد"));
  const statusText = (s) => (language === "ar" ? STATUS_AR[s] : STATUS[s]?.label) || "—";
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return customers;
    return customers.filter((c) => [c.name, c.key, ...c.groups, state.users?.[c.owner_id], state.divisions?.[c.division_id]]
      .some((x) => String(x || "").toLowerCase().includes(s)));
  }, [customers, q, state.users, state.divisions]);

  if (state.loading) return <p className="text-sm text-gray-500" data-testid="erpfc-loading">{L("Loading the ERP forecast…", "جارٍ تحميل توقع ERP…")}</p>;
  if (state.error) return <Note tone="error" data-testid="erpfc-error">{state.error}</Note>;
  if (!run) {
    return (
      <Note tone="info" data-testid="erpfc-none">
        {L("No ERP forecast yet. It is made in Settings → ERP data → Forecast → Run forecast.", "لا يوجد توقع ERP بعد. يُنشأ من الإعدادات ← بيانات ERP ← التوقع ← تشغيل التوقع.")}
      </Note>
    );
  }

  const total = Number(S.total_value) || 0;
  const low = (S.next12 || []).reduce((a, m) => a + Math.max(0, Number(m.low) || 0), 0);
  const high = (S.next12 || []).reduce((a, m) => a + (Number(m.high) || 0), 0);
  const change = last12 && last12.months === 12 && last12.total ? (total - last12.total) / last12.total : null;
  const divisions = levels.filter((e) => e.level === "division");
  const salesmen = levels.filter((e) => e.level === "salesman");
  const share = (v) => (total ? pctText(v / total, 0) : "—");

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
          <Btn kind="secondary" onClick={() => navigate("/settings")} data-testid="erpfc-settings">
            {L("Run or lock: Settings → ERP data → Forecast", "تشغيل أو قفل: الإعدادات ← بيانات ERP ← التوقع")}
          </Btn>
        )}
      </div>
      {run.status !== "locked" && (
        <Note tone="warn" data-testid="erpfc-preview-note">
          {L("This is a preview. The figures can still change until the forecast is locked.", "هذه معاينة. قد تتغير الأرقام حتى يُقفل التوقع.")}
        </Note>
      )}
      {state.newerPreview && (
        <Note tone="info" data-testid="erpfc-newer">
          {L(`A newer preview (made ${dayLabel(state.newerPreview.created_at)}) is not locked yet; this page shows the locked forecast.`,
            `توجد معاينة أحدث (أُنشئت ${dayLabel(state.newerPreview.created_at)}) غير مقفلة؛ تعرض هذه الصفحة التوقع المقفل.`)}
        </Note>
      )}

      {/* Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-testid="erpfc-tiles">
        {[
          ["next12", L("Next 12 months, SAR", "الأشهر الـ12 القادمة، ريال"), n0(total), `${L("Likely", "المرجّح")} ${n0(low)} – ${n0(high)}`],
          ["last12", L("Last 12 months, actual SAR", "آخر 12 شهراً، الفعلي ريال"), last12 ? n0(last12.total) : "—",
            last12 && last12.months < 12 ? L(`${last12.months} of 12 months loaded`, `${last12.months} من 12 شهراً محمّلة`) : L("ERP sales, without VAT", "مبيعات ERP بدون ضريبة")],
          ["change", L("Change", "التغير"), change == null ? "—" : `${change >= 0 ? "+" : "−"}${pctText(Math.abs(change))}`, L("Next 12 vs last 12 months", "القادمة 12 مقابل الماضية 12")],
          ["error", L("Typical monthly error", "الخطأ الشهري المعتاد"), err == null ? "—" : `± ${pctText(err, 0)}`, L("Tested on the last 12 months", "مُختبر على آخر 12 شهراً")],
        ].map(([id, k, v, sub]) => (
          <div key={id} className="border border-gray-200 rounded-md p-3 bg-white" data-testid={`erpfc-tile-${id}`}>
            <div className="text-xs text-gray-500">{k}</div>
            <div className="text-lg font-semibold tabular-nums text-gray-900">{v}</div>
            <div className="text-xs text-gray-500">{sub}</div>
          </div>
        ))}
      </div>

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
        <Table testid="erpfc-months" head={[L("Month", "الشهر"), { label: L("Forecast", "التوقع"), right: true },
          { label: L("Likely range", "النطاق المرجّح"), right: true }, { label: L("Same month last year", "نفس الشهر العام الماضي"), right: true },
          { label: L("Actual", "الفعلي"), right: true }, { label: L("Actual vs forecast", "الفعلي مقابل التوقع"), right: true }]}>
          {rows.map((r) => (
            <tr key={r.month} data-testid="erpfc-month-row">
              <Td>{monthLabel(r.month)}</Td>
              <Td right className="font-medium">{n0(r.value)}</Td>
              <Td right className="text-gray-500">{n0(r.low)} – {n0(r.high)}</Td>
              <Td right className="text-gray-600">{r.lastYear == null ? "—" : n0(r.lastYear)}</Td>
              <Td right data-testid="erpfc-actual">{r.actual == null ? <span className="text-gray-400">{L("not uploaded", "لم يُرفع")}</span> : n0(r.actual)}</Td>
              <Td right className={r.diff == null ? "" : r.inRange ? "text-emerald-700" : "text-amber-700"}>
                {r.diff == null ? "—" : `${r.diff >= 0 ? "+" : "−"}${n0(Math.abs(r.diff))}${r.diffPct != null ? ` (${r.diff >= 0 ? "+" : "−"}${pctText(Math.abs(r.diffPct))})` : ""}`}
              </Td>
            </tr>
          ))}
          <tr className="bg-gray-50 font-semibold" data-testid="erpfc-month-total">
            <Td>{L("Total", "الإجمالي")}</Td>
            <Td right>{n0(total)}</Td>
            <Td right className="text-gray-500 font-normal">{n0(low)} – {n0(high)}</Td>
            <Td right className="font-normal">{n0(rows.reduce((a, r) => a + (r.lastYear || 0), 0))}</Td>
            <Td right>{done ? n0(done.actual) : "—"}</Td>
            <Td right>{done ? `${done.diff >= 0 ? "+" : "−"}${n0(Math.abs(done.diff))}` : "—"}</Td>
          </tr>
        </Table>
        {S.ignored_codes ? (
          <p className="text-xs text-gray-500" data-testid="erpfc-ignored">
            {L(`Actual is all ERP sales. The forecast leaves out ${S.ignored_codes} ignored ERP customer codes (${n0(S.ignored_net_last12)} SAR in the last 12 months), so actual can be a little higher.`,
              `الفعلي هو كل مبيعات ERP. التوقع يستبعد ${S.ignored_codes} رمز عميل مُتجاهَل (${n0(S.ignored_net_last12)} ريال في آخر 12 شهراً)، لذا قد يكون الفعلي أعلى قليلاً.`)}
          </p>
        ) : null}
      </Section>

      {/* Divisions and salesmen */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Section title={L("By division", "حسب القسم")} sub={L("Next 12 months.", "الأشهر الـ12 القادمة.")}>
          <Table testid="erpfc-divisions" head={[L("Division", "القسم"), { label: L("SAR", "ريال"), right: true }, { label: L("Share", "الحصة"), right: true }, { label: L("Likely range", "النطاق المرجّح"), right: true }]}>
            {divisions.map((e) => (
              <tr key={e.id || "none"} data-testid="erpfc-division-row">
                <Td>{divName(e.id)}</Td><Td right>{n0(e.value)}</Td><Td right>{share(e.value)}</Td>
                <Td right className="text-gray-500">{e.low == null ? "—" : `${n0(e.low)} – ${n0(e.high)}`}</Td>
              </tr>
            ))}
          </Table>
        </Section>
        <Section title={L("By salesman", "حسب المندوب")} sub={L("Next 12 months. Owner = the customer's CRM owner.", "الأشهر الـ12 القادمة. المالك = مالك العميل في النظام.")}>
          <Table testid="erpfc-salesmen" head={[L("Salesman", "المندوب"), { label: L("SAR", "ريال"), right: true }, { label: L("Share", "الحصة"), right: true }, { label: L("Likely range", "النطاق المرجّح"), right: true }]}>
            {salesmen.map((e) => (
              <tr key={e.id || "none"} data-testid="erpfc-salesman-row">
                <Td>{ownerName(e.id)}</Td><Td right>{n0(e.value)}</Td><Td right>{share(e.value)}</Td>
                <Td right className="text-gray-500">{e.low == null ? "—" : `${n0(e.low)} – ${n0(e.high)}`}</Td>
              </tr>
            ))}
          </Table>
        </Section>
      </div>

      {/* Customers */}
      <Section title={L("Customers", "العملاء")} sub={L(`${customers.length} customers with a forecast, largest first.`, `${customers.length} عميلاً لهم توقع، الأكبر أولاً.`)}
        right={<input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(SHOW); }}
          placeholder={L("Search customer, group, salesman, division", "ابحث عن عميل أو مجموعة أو مندوب أو قسم")}
          className="px-2 py-1 text-sm border border-gray-300 rounded-md min-w-[16rem]" data-testid="erpfc-search" />}>
        <Table testid="erpfc-customers" head={[L("Customer", "العميل"), L("Product groups", "مجموعات المنتجات"), L("Status", "الحالة"),
          L("Salesman", "المندوب"), L("Division", "القسم"), { label: L("Next 12 months, SAR", "الأشهر الـ12 القادمة، ريال"), right: true }, { label: L("Share", "الحصة"), right: true }]}>
          {shown.slice(0, limit).map((c) => (
            <tr key={c.key} data-testid="erpfc-customer-row">
              <Td>
                <div className="font-medium text-gray-900">{c.name}</div>
                {!c.matched && <span className="text-xs px-1.5 rounded bg-amber-100 text-amber-800">{L("Not matched", "غير مطابق")}</span>}
              </Td>
              <Td className="text-xs text-gray-600">{c.groups.join(", ")}</Td>
              <Td>{statusText(c.status)}</Td>
              <Td>{ownerName(c.owner_id)}</Td>
              <Td>{divName(c.division_id)}{c.otherDivisions > 0 && <span className="text-xs text-gray-500"> +{c.otherDivisions}</span>}</Td>
              <Td right>{n0(c.value)}</Td>
              <Td right className="text-gray-500">{share(c.value)}</Td>
            </tr>
          ))}
        </Table>
        {shown.length > limit && <Btn kind="link" onClick={() => setLimit((n) => n + SHOW)} data-testid="erpfc-more">{L(`Show more (${shown.length - limit})`, `عرض المزيد (${shown.length - limit})`)}</Btn>}
      </Section>
    </div>
  );
}
