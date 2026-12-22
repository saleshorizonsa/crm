import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useLanguage } from "../../../../i18n";
import Term from "../../../../components/dictionary/Term";
import { runSimpleForecast, STATUS, METHOD_NOTES, MODEL_REV, levelTotals, PATTERN_LABELS, LINE_MODEL_LABELS } from "../../../../utils/forecastSimple";
import ErpGroupDivisions from "./ErpGroupDivisions";
import { exportToExcel } from "../../../../utils/exportUtils";
import { companyUsers } from "../../../../services/erpService";
import {
  loadForecastInputs, listRuns, runDetail, saveRun, lockRun, deleteRun, divisionNames,
  usePhaseBEnabled, listAdjustments,
} from "../../../../services/forecastSimpleService";
import { Btn, Note, Section, Table, Td, SAR, pctText, monthLabel, dayLabel } from "./ui";
import { lostMapForCompany } from "../../../../services/forecastLostService";
import { LostAction, ForecastStatusBadge } from "../../../../components/forecastLost/ForecastLost";

/**
 * SETTINGS → ERP DATA → FORECAST (session 51 — Blind forecast, phase 1, the
 * simple model). Admin, director and head.
 *
 * Run forecast computes the model in the browser (utils/forecastSimple.js) from
 * the company's ERP lines (every batch not rejected) and saves it as a PREVIEW
 * run; a re-run replaces the month's preview of the same model revision (a run
 * made before the session-51b fixes stays, marked, for comparison). Lock is allowed only when every
 * batch the run used is reconciled; the database refuses anything else and a
 * locked run never changes (migrations/forecast_phase1.sql).
 */
const STATUS_AR = { active: "نشط", at_risk: "معرّض للخطر", lapsed: "منقطع", lost: "مفقود", sparse: "متقطع" };
const SOURCE_LABEL = {
  list: ["List", "القائمة"], erp_fallback: ["ERP fallback", "سعر ERP بديل"], mixed: ["List + ERP fallback", "القائمة + ERP بديل"], none: ["—", "—"],
};
const LEVEL_LABEL = { company: ["Company", "الشركة"], division: ["Division", "القسم"], salesman: ["Salesman", "المندوب"] };
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`; };
const n0 = (x) => SAR(x, 0);
const n2 = (x) => (x == null ? "—" : Number(x).toFixed(2));
const pctOrDash = (x) => (x == null ? "—" : pctText(x));
const SHOW = 100;
// Never show a negative low (runs made before session 51b stored some).
const floor0 = (x) => (x == null ? x : Math.max(0, Number(x)));
/** Back-test bias in words. bias = (actual − forecast) ÷ actual: above 0 → the forecast was too low. */
export const biasText = (x, language) => {
  if (x == null || !Number.isFinite(Number(x))) return "—";
  const v = Number(x);
  const p = `${(Math.abs(v) * 100).toFixed(1)}%`;
  if (Math.abs(v) < 0.0005) return language === "ar" ? "مطابق تقريباً" : "About right";
  if (language === "ar") return v > 0 ? `التوقع أقل من الفعلي بـ ${p}` : `التوقع أعلى من الفعلي بـ ${p}`;
  return v > 0 ? `Forecast too low by ${p}` : `Forecast too high by ${p}`;
};

export default function ErpForecast({ companyId, companyName, canRun, canLock = canRun }) {
  const { language } = useLanguage();
  const L = (en, ar) => (language === "ar" ? ar : en);
  const [runs, setRuns] = useState(null);
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [names, setNames] = useState({ users: {}, divisions: {} });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(SHOW);
  // Session 52: customers confirmed Lost (contact_id → lost_at). Changes count from the next run.
  const [lost, setLostMap] = useState(new Map());
  const [lostNote, setLostNote] = useState(false);

  const loadRuns = useCallback(async (pick) => {
    setError("");
    try {
      const r = await listRuns(companyId);
      setRuns(r);
      setSelected((cur) => pick || (cur && r.find((x) => x.id === cur) ? cur : r[0]?.id || null));
    } catch (e) { setError(e.message); setRuns([]); }
  }, [companyId]);
  useEffect(() => { loadRuns(); }, [loadRuns]);
  useEffect(() => {
    companyUsers(companyId).then((u) => setNames((n) => ({ ...n, users: Object.fromEntries(u.map((x) => [x.id, x.full_name || x.email])) }))).catch(() => {});
    divisionNames(companyId).then((d) => setNames((n) => ({ ...n, divisions: d }))).catch(() => {});
    lostMapForCompany(companyId).then(setLostMap).catch(() => setLostMap(new Map()));
  }, [companyId]);
  const onLostChanged = (contactId, v) => {
    setLostMap((m) => { const n = new Map(m); if (v) n.set(contactId, new Date().toISOString()); else n.delete(contactId); return n; });
    setLostNote(true);
  };
  useEffect(() => {
    setDetail(null); setLimit(SHOW);
    if (!selected) return;
    let alive = true;
    runDetail(selected).then((d) => { if (alive) setDetail(d); }).catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [selected]);

  const run = runs?.find((r) => r.id === selected) || null;
  const S = run?.summary || {};
  const notReconciled = (S.batches || []).some((b) => b.status !== "reconciled");
  // Forecast Phase B: only a director (or admin) locks, and not while adjustments of the month wait.
  const phaseB = usePhaseBEnabled(true);
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    setWaiting(0);
    if (!phaseB || !run || run.status !== "preview") return undefined;
    let alive = true;
    listAdjustments(companyId, String(run.run_month).slice(0, 10))
      .then((rows) => { if (alive) setWaiting(rows.filter((a) => a.status === "pending").length); })
      .catch(() => {});
    return () => { alive = false; };
  }, [phaseB, run, companyId]);

  const doRun = async () => {
    setBusy(L("Reading ERP lines…", "قراءة بنود ERP…")); setError("");
    try {
      const inputs = await loadForecastInputs(companyId);
      if (!inputs.rows.length) throw new Error(L("There are no ERP lines for this company.", "لا توجد بنود ERP لهذه الشركة."));
      setBusy(L("Computing the forecast and the back-test…", "حساب التوقع والاختبار الرجعي…"));
      await new Promise((r) => setTimeout(r, 20));
      const result = runSimpleForecast(inputs);
      setBusy(L("Saving the run…", "حفظ التشغيل…"));
      const saved = await saveRun({ companyId, runMonth: thisMonth(), batches: inputs.batches, result,
        onProgress: (d, t) => setBusy(L(`Saving the run… ${d} / ${t}`, `حفظ التشغيل… ${d} / ${t}`)) });
      await loadRuns(saved.id);
    } catch (e) { setError(e.message); } finally { setBusy(""); }
  };
  const doLock = async () => {
    setBusy(L("Locking…", "جارٍ القفل…")); setError("");
    try { await lockRun(run.id); await loadRuns(run.id); } catch (e) { setError(e.message); } finally { setBusy(""); }
  };
  const doDelete = async (id) => {
    setBusy(L("Deleting…", "جارٍ الحذف…")); setError("");
    try { await deleteRun(id); await loadRuns(); } catch (e) { setError(e.message); } finally { setBusy(""); }
  };

  // Customer × product group rows of the selected run.
  const ownerName = useCallback((l) => (l.owner_id ? (names.users[l.owner_id] || L("Salesman", "مندوب")) : L("Unassigned", "غير مُسنَد")), [names, language]); // eslint-disable-line react-hooks/exhaustive-deps
  const divName = useCallback((id) => (id ? (names.divisions[id] || L("Division", "قسم")) : L("Unassigned", "غير مُسنَد")), [names, language]); // eslint-disable-line react-hooks/exhaustive-deps
  const combos = useMemo(() => {
    if (!detail) return [];
    const m = new Map();
    detail.lines.forEach((l) => {
      const k = `${l.customer_key}\u0001${l.product_group}`;
      if (!m.has(k)) m.set(k, { ...l, months: [] });
      m.get(k).months.push(l);
    });
    return [...m.values()].map((c) => {
      c.months.sort((a, b) => String(a.target_month).localeCompare(String(b.target_month)));
      const first3 = c.months.slice(0, 3);
      const sources = new Set(c.months.map((x) => x.value_source).filter((s) => s !== "none"));
      return {
        ...c,
        next3qty: first3.reduce((a, x) => a + Number(x.qty), 0),
        next3value: first3.reduce((a, x) => a + Number(x.value), 0),
        year: c.months.reduce((a, x) => a + Number(x.value), 0),
        source: sources.size > 1 ? "mixed" : [...sources][0] || "none",
      };
    }).sort((a, b) => b.year - a.year);
  }, [detail]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return combos;
    return combos.filter((c) => [c.customer_name, c.customer_key, c.product_group, ownerName(c), STATUS[c.status]?.label, STATUS_AR[c.status]]
      .some((x) => String(x || "").toLowerCase().includes(s)));
  }, [combos, q, ownerName]);

  // Totals by division and salesman, each with its OWN back-test error on its OWN total (never 0 or below).
  const byLevel = useMemo(() => (detail ? levelTotals(detail.lines, detail.backtest) : []), [detail]);

  const exportRun = () => {
    if (!detail || !run) return;
    const st = (s) => STATUS[s]?.label || s;
    exportToExcel([
      { name: "Summary", data: [
        { Item: "Company", Value: companyName },
        { Item: "Run month", Value: String(run.run_month).slice(0, 7) },
        { Item: "Data through", Value: String(run.data_through).slice(0, 7) },
        { Item: "Status", Value: run.status === "locked" ? "Locked" : (notReconciled ? "Preview — not reconciled" : "Preview") },
        { Item: "Model", Value: run.summary?.model_rev ? `${run.model} rev ${run.summary.model_rev}` : `${run.model} (before the 51b fixes)` },
        { Item: "Next 12 months quantity", Value: Math.round(S.total_qty || 0) },
        { Item: "Next 12 months value (SAR)", Value: Math.round(S.total_value || 0) },
        ...(S.new_customers ? [
          { Item: "New customers estimate (SAR)", Value: Math.round(S.new_customers.value || 0) },
          { Item: "Next 12 months with new customers (SAR)", Value: Math.round((S.total_value || 0) + (S.new_customers.value || 0)) },
        ] : []),
        { Item: "Share of value from ERP fallback prices", Value: pctText(S.fallback_share) },
        ...Object.entries(S.status_counts || {}).map(([k, v]) => ({ Item: `Customers ${st(k)}`, Value: v })),
        { Item: "Not matched customers", Value: S.not_matched?.customers ?? 0 },
        { Item: "Not matched value (SAR)", Value: Math.round(S.not_matched?.value || 0) },
        { Item: "Customers whose owner is inactive (in Unassigned)", Value: S.inactive_owner_customers ?? 0 },
        { Item: "Ignored ERP codes left out", Value: S.ignored_codes ?? 0 },
        { Item: "Ignored codes' net sales, last 12 months (SAR, left out)", Value: Math.round(S.ignored_net_last12 || 0) },
        ...(S.batches || []).map((b) => ({ Item: `Batch ${b.file_name}`, Value: `${b.status} (${dayLabel(b.period_from)} – ${dayLabel(b.period_to)})` })),
        ...METHOD_NOTES.map((t, i) => ({ Item: `Method note ${i + 1}`, Value: t })),
      ] },
      { name: "Next 12 months", data: (S.next12 || []).map((m) => ({
        Month: m.month, Quantity: Math.round(m.qty), "Qty low": Math.round(floor0(m.qty_low)), "Qty high": Math.round(m.qty_high),
        "Value SAR": Math.round(m.value), "Value low": Math.round(floor0(m.low)), "Value high": Math.round(m.high),
      })) },
      { name: "Back-test", data: detail.backtest.map((b) => ({
        Level: b.level, Name: b.level_name, Measure: b.measure, "Model WAPE": b.model_wape, "Model bias": b.model_bias,
        "Same month last year WAPE": b.bench_wape, "Same month last year bias": b.bench_bias, "P80 abs error": b.p80_abs_error, "Actual total": b.actual_total,
      })) },
      { name: "By level", data: byLevel.map((e) => ({
        Level: e.level, Name: e.level === "division" ? divName(e.id) : (e.id ? (names.users[e.id] || e.id) : "Unassigned"),
        Quantity: Math.round(e.qty), "Value SAR": Math.round(e.value), Low: e.low == null ? "" : Math.round(e.low), High: e.high == null ? "" : Math.round(e.high),
      })) },
      { name: "Customer x group", data: detail.lines.map((l) => ({
        Customer: l.customer_name, "ERP key": l.customer_key, Matched: l.match_status === "matched" ? "Yes" : "Not matched",
        "Product group": l.product_group, Month: String(l.target_month).slice(0, 7), Quantity: Number(l.qty), "Value SAR": Number(l.value),
        Low: floor0(l.low), High: Number(l.high), "Value source": SOURCE_LABEL[l.value_source]?.[0] || l.value_source,
        Base: Number(l.base), "Month factor": Number(l.month_factor), Trend: Number(l.trend), Status: st(l.status), "Status factor": Number(l.status_factor),
        Owner: l.owner_id ? (names.users[l.owner_id] || l.owner_id) : "Unassigned", "Owner note": l.owner_note || "", Division: divName(l.division_id),
      })) },
      { name: "Month factors", data: detail.factors.map((f) => ({ "Product group": f.product_group || "(company)", Month: f.month_no, Factor: Number(f.factor), "Months used": f.months_used })) },
    ], `Forecast_${(companyName || "company").replace(/\W+/g, "_")}_${String(run.run_month).slice(0, 7)}`);
  };

  const bt = (detail?.backtest || []);
  return (
    <div className="space-y-6" data-testid="erp-forecast">
      <Section title={L("Forecast — simple model", "التوقع — النموذج البسيط")}
        sub={L("Per customer and product group: Base level × Month factor × Trend × Status, quantity first, valued at the price list. 12 months ahead from the last month of ERP data.",
          "لكل عميل ومجموعة منتجات: المستوى الأساسي × عامل الشهر × الاتجاه × الحالة، الكمية أولاً، مقيّمة بقائمة الأسعار. 12 شهراً بعد آخر شهر من بيانات ERP.")}
        right={canRun && <Btn onClick={doRun} disabled={!!busy} data-testid="fc-run">{L("Run forecast", "تشغيل التوقع")}</Btn>}>
        {busy && <Note tone="info" data-testid="fc-busy">{busy}</Note>}
        {error && <Note tone="error" data-testid="fc-error">{error}</Note>}
        {!runs ? <p className="text-sm text-gray-500">{L("Loading…", "جارٍ التحميل…")}</p> : runs.length === 0 ? (
          <Note tone="info" data-testid="fc-none">{L("No forecast run yet. Run forecast makes a preview from the ERP batches that are not rejected.", "لا يوجد تشغيل بعد. زر تشغيل التوقع يُنشئ معاينة من دفعات ERP غير المرفوضة.")}</Note>
        ) : (
          <Table testid="fc-runs" head={[L("Run month", "شهر التشغيل"), L("Data through", "البيانات حتى"), L("Status", "الحالة"), { label: L("Next 12 months, SAR", "الأشهر الـ12 القادمة، ريال"), right: true }, L("Made", "أُنشئ"), ""]}>
            {runs.map((r) => {
              const pending = (r.summary?.batches || []).filter((b) => b.status !== "reconciled").length;
              return (
                <tr key={r.id} data-testid="fc-run-row" className={r.id === selected ? "bg-blue-50" : ""}>
                  <Td>{monthLabel(r.run_month)}</Td>
                  <Td>{monthLabel(r.data_through)}</Td>
                  <Td>{r.status === "locked"
                    ? <span className="text-emerald-700 font-medium">{L("Locked", "مقفل")} · {dayLabel(r.locked_at)}</span>
                    : <span className="text-amber-700">{L("Preview", "معاينة")}{pending ? L(` · ${pending} batch(es) not reconciled`, ` · ${pending} دفعة غير مسوّاة`) : ""}</span>}
                    {r.summary?.model_rev !== MODEL_REV && <div className="text-xs text-gray-500" data-testid="fc-run-old">{L("Made before the 51b fixes (ranges, divisions)", "أُنشئ قبل إصلاحات 51b (النطاقات، الأقسام)")}</div>}</Td>
                  <Td right>{n0(r.summary?.total_value)}</Td>
                  <Td className="text-xs text-gray-500">{dayLabel(r.created_at)}</Td>
                  <Td>
                    <div className="flex gap-3">
                      <Btn kind="link" onClick={() => setSelected(r.id)} data-testid="fc-view">{L("View", "عرض")}</Btn>
                      {canRun && r.status === "preview" && <Btn kind="link" className="text-red-700" disabled={!!busy} onClick={() => doDelete(r.id)} data-testid="fc-delete">{L("Delete", "حذف")}</Btn>}
                    </div>
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Section>

      <ErpGroupDivisions companyId={companyId} canEdit={canRun} divisions={names.divisions}
        userName={(id) => (id ? (names.users[id] || L("a user", "مستخدم")) : "—")} />

      {run && (
        <div className="space-y-6" data-testid="fc-detail">
          {run.status === "preview" && notReconciled && (
            <Note tone="warn" data-testid="fc-banner"><span className="font-semibold">{L("Not reconciled — preview only.", "غير مسوّاة — معاينة فقط.")}</span>{" "}
              {L("This run uses ERP batches that are still Pending. Reconcile each batch on the Batches tab, then run the forecast again; a run can be locked only when every batch it used is reconciled.",
                "يستخدم هذا التشغيل دفعات ERP ما زالت معلّقة. سوِّ كل دفعة من تبويب الدفعات ثم شغّل التوقع من جديد؛ لا يُقفل التشغيل إلا عندما تكون كل دفعاته مسوّاة.")}</Note>
          )}
          {phaseB && run.status === "preview" && waiting > 0 && (
            <Note tone="warn" data-testid="fc-waiting">
              {L(`${waiting} forecast adjustment(s) of this month wait for approval. Approve or reject them on the Forecast page before locking.`,
                `${waiting} تعديل(ات) على توقع هذا الشهر بانتظار الموافقة. اعتمدها أو ارفضها في صفحة التوقع قبل القفل.`)}
            </Note>
          )}
          {run.status === "preview" && canRun && !canLock && (
            <p className="text-xs text-gray-500" data-testid="fc-lock-director">{L("Only a director locks the forecast.", "المدير فقط يُقفل التوقع.")}</p>
          )}
          {run.status === "locked" && <Note tone="ok" data-testid="fc-locked">{L("Locked: this run can never be changed or deleted.", "مقفل: لا يمكن تعديل هذا التشغيل أو حذفه أبداً.")}</Note>}
          <div className="flex flex-wrap gap-2">
            {canLock && run.status === "preview" && (
              <Btn onClick={doLock} disabled={!!busy || notReconciled || waiting > 0} data-testid="fc-lock"
                title={notReconciled ? L("Every batch must be reconciled first", "يجب تسوية جميع الدفعات أولاً") : waiting > 0 ? L("Adjustments wait for approval", "تعديلات بانتظار الموافقة") : ""}>{L("Lock this run", "قفل هذا التشغيل")}</Btn>
            )}
            <Btn kind="secondary" onClick={exportRun} disabled={!detail} data-testid="fc-export">{L("Export to Excel", "تصدير إلى Excel")}</Btn>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-testid="fc-tiles">
            {[
              [L("Next 12 months, quantity", "الأشهر الـ12 القادمة، الكمية"), n0(S.total_qty)],
              [L("Next 12 months, SAR (existing customers)", "الأشهر الـ12 القادمة، ريال (العملاء الحاليون)"), n0(S.total_value)],
              ...(S.new_customers ? [
                [L("New customers (estimate, 3-year average)", "عملاء جدد (تقدير، متوسط 3 سنوات)"), `${n0(S.new_customers.value)}`],
                [L("Next 12 months, SAR, with new customers", "الأشهر الـ12 القادمة، ريال، مع العملاء الجدد"), n0((Number(S.total_value) || 0) + (Number(S.new_customers.value) || 0))],
              ] : []),
              [L("Value from ERP fallback prices", "القيمة من أسعار ERP البديلة"), pctText(S.fallback_share)],
              [L("Not matched", "غير مطابق"), `${S.not_matched?.customers ?? 0} · ${n0(S.not_matched?.value)}`],
            ].map(([k, v]) => (
              <div key={k} className="border border-gray-200 rounded-md p-3">
                <div className="text-xs text-gray-500">{k}</div>
                <div className="text-lg font-semibold tabular-nums text-gray-900">{v}</div>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-600" data-testid="fc-status-counts">
            <Term id="fc_status">{L("Status", "الحالة")}</Term>{": "}
            {Object.entries(S.status_counts || {}).map(([k, v]) => `${language === "ar" ? STATUS_AR[k] : STATUS[k]?.label} ${v}`).join(" · ")}
            {S.inactive_owner_customers ? L(` · ${S.inactive_owner_customers} customers of ${S.inactive_owners} inactive owner(s) are under Unassigned`, ` · ${S.inactive_owner_customers} عميلاً لـ ${S.inactive_owners} مالك(ين) غير نشط ضمن غير مُسنَد`) : ""}
          </p>

          {(S.patterns || S.model_compare) && (
            <div className="text-xs text-gray-600 space-y-1 border border-gray-200 rounded-md p-3" data-testid="fc-models-summary">
              {S.patterns && (
                <p data-testid="fc-patterns">{L("Buying patterns (customer × product group)", "أنماط الشراء (عميل × مجموعة منتجات)")}: {Object.entries(S.patterns)
                  .map(([k, v]) => `${PATTERN_LABELS[k] ? L(PATTERN_LABELS[k].en, PATTERN_LABELS[k].ar) : k} ${v.lines} (${n0(v.value)})`).join(" · ")}</p>
              )}
              {S.suggested_models && (
                <p data-testid="fc-suggested-models">{L("Suggested model", "النموذج المقترح")}: {Object.entries(S.suggested_models)
                  .map(([k, v]) => `${LINE_MODEL_LABELS[k] ? L(LINE_MODEL_LABELS[k].en, LINE_MODEL_LABELS[k].ar) : k} ${v}`).join(" · ")}</p>
              )}
              {S.model_compare && (
                <p data-testid="fc-model-compare">
                  {L(`Test, ${S.model_compare.eval_from} to ${S.model_compare.eval_to} (each line's model chosen on the ${S.model_compare.select_months} months before): company error by month ${pctText(S.model_compare.current_wape)} with every line on the current model, ${pctText(S.model_compare.suggested_wape)} with each line on its suggested model; by 3 months ${pctText(S.model_compare.current_wape_3m)} against ${pctText(S.model_compare.suggested_wape_3m)}. Actual ${n0(S.model_compare.actual_total)}, current ${n0(S.model_compare.current_total)}, suggested ${n0(S.model_compare.suggested_total)}.`,
                    `اختبار من ${S.model_compare.eval_from} إلى ${S.model_compare.eval_to}: خطأ الشركة الشهري ${pctText(S.model_compare.current_wape)} بالنموذج الحالي، ${pctText(S.model_compare.suggested_wape)} بالنموذج المقترح لكل سطر؛ لكل 3 أشهر ${pctText(S.model_compare.current_wape_3m)} مقابل ${pctText(S.model_compare.suggested_wape_3m)}.`)}
                </p>
              )}
            </div>
          )}

          <Section title={L("Back-test", "الاختبار الرجعي")}
            sub={L(`Each of the last ${S.backtest_months || 12} complete months forecast again from the data before it, against what was invoiced. Benchmark: same month last year.`,
              `كل شهر من آخر ${S.backtest_months || 12} شهراً مكتملاً يُتوقع من جديد من البيانات السابقة له، مقارنة بما فوتر. المعيار: نفس الشهر من العام الماضي.`)}>
            {!detail ? <p className="text-sm text-gray-500">{L("Loading…", "جارٍ التحميل…")}</p> : (
              <Table testid="fc-backtest" head={[L("Level", "المستوى"), L("Name", "الاسم"), L("Measure", "المقياس"),
                { label: <><Term id="fc_wape">WAPE</Term> {L("model", "النموذج")}</>, right: true },
                { label: <><Term id="fc_bias">{L("Bias", "الانحياز")}</Term> {L("model", "النموذج")}</>, right: true },
                { label: L("WAPE same month LY", "WAPE نفس الشهر العام الماضي"), right: true },
                { label: L("Bias same month LY", "الانحياز نفس الشهر العام الماضي"), right: true },
                { label: <Term id="fc_likely_range">{L("Range ±", "النطاق ±")}</Term>, right: true }]}>
                {bt.map((b) => (
                  <tr key={b.id} data-testid="fc-bt-row">
                    <Td>{L(...LEVEL_LABEL[b.level])}</Td>
                    <Td>{b.level === "company" ? companyName : b.level === "division" ? divName(b.level_id) : (b.level_id ? (names.users[b.level_id] || b.level_name) : L("Unassigned", "غير مُسنَد"))}</Td>
                    <Td>{b.measure === "qty" ? L("Quantity", "الكمية") : L("Value", "القيمة")}</Td>
                    <Td right className={b.model_wape != null && b.bench_wape != null && Number(b.model_wape) <= Number(b.bench_wape) ? "text-emerald-700" : ""}>{pctOrDash(b.model_wape)}</Td>
                    <Td right data-testid="fc-bias">{biasText(b.model_bias, language)}</Td>
                    <Td right>{pctOrDash(b.bench_wape)}</Td>
                    <Td right>{biasText(b.bench_bias, language)}</Td>
                    <Td right>{pctOrDash(b.p80_abs_error)}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Section>

          <Section title={L("Next 12 months", "الأشهر الـ12 القادمة")} sub={L("Company total by month with its likely range.", "إجمالي الشركة بالشهر مع النطاق المرجّح.")}>
            <Table testid="fc-next12" head={[L("Month", "الشهر"), { label: L("Quantity", "الكمية"), right: true }, { label: L("SAR", "ريال"), right: true },
              { label: <Term id="fc_likely_range">{L("Likely range, SAR", "النطاق المرجّح، ريال")}</Term>, right: true }]}>
              {(S.next12 || []).map((m) => (
                <tr key={m.month} data-testid="fc-next12-row">
                  <Td>{monthLabel(m.month)}</Td><Td right>{n0(m.qty)}</Td><Td right>{n0(m.value)}</Td><Td right>{n0(floor0(m.low))} – {n0(m.high)}</Td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section title={L("By division and salesman", "حسب القسم والمندوب")} sub={L("Next 12 months. Owner = the customer's current CRM owner; inactive owners and unmatched customers are Unassigned. Each range uses that division's or salesman's own back-test error on its own total.", "الأشهر الـ12 القادمة. المالك = مالك العميل الحالي في النظام؛ الملاك غير النشطين والعملاء غير المطابقين ضمن غير مُسنَد. كل نطاق يستخدم خطأ الاختبار الرجعي الخاص بذلك القسم أو المندوب على إجماليه.")}>
            {S.division_value_by_source && (
              <p className="text-xs text-gray-600 mb-2" data-testid="fc-division-sources">
                {L("Division found by", "القسم محدد من")}: {[["customer", "the customer", "العميل"], ["group", "product group list", "قائمة مجموعات المنتجات"], ["owner", "owner's division", "قسم المالك"], ["none", "Unassigned", "غير مُسنَد"]]
                  .map(([k, en, ar]) => `${L(en, ar)} ${n0(S.division_value_by_source[k])}`).join(" · ")} {L("SAR", "ريال")}
              </p>
            )}
            <Table testid="fc-levels" head={[L("Level", "المستوى"), L("Name", "الاسم"), { label: L("Quantity", "الكمية"), right: true }, { label: L("SAR", "ريال"), right: true },
              { label: <Term id="fc_likely_range">{L("Likely range, SAR", "النطاق المرجّح، ريال")}</Term>, right: true }]}>
              {byLevel.map((e) => (
                <tr key={`${e.level}${e.id}`} data-testid="fc-level-row">
                  <Td>{L(...LEVEL_LABEL[e.level])}</Td>
                  <Td>{e.level === "division" ? divName(e.id) : ownerName({ owner_id: e.id })}</Td>
                  <Td right>{n0(e.qty)}</Td><Td right>{n0(e.value)}</Td>
                  <Td right>{e.low == null ? "—" : `${n0(e.low)} – ${n0(e.high)}`}</Td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section title={L("Customer × product group", "العميل × مجموعة المنتجات")}
            sub={L(`${combos.length} rows, largest first.`, `${combos.length} صفاً، الأكبر أولاً.`)}
            right={<input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(SHOW); }} placeholder={L("Search customer, group, owner, status", "ابحث عن عميل أو مجموعة أو مالك أو حالة")}
              className="px-2 py-1 text-sm border border-gray-300 rounded-md min-w-[16rem]" data-testid="fc-search" />}>
            <Table testid="fc-lines" head={[L("Customer", "العميل"), L("Product group", "مجموعة المنتجات"),
              <Term id="fc_status" key="s">{L("Status", "الحالة")}</Term>,
              { label: <Term id="fc_base_level">{L("Base level", "المستوى الأساسي")}</Term>, right: true },
              { label: <Term id="fc_trend">{L("Trend", "الاتجاه")}</Term>, right: true },
              { label: L("Next 3 months, qty", "الأشهر الـ3 القادمة، كمية"), right: true },
              { label: L("Next 3 months, SAR", "الأشهر الـ3 القادمة، ريال"), right: true },
              L("Value source", "مصدر القيمة"), L("Owner", "المالك")]}>
              {shown.slice(0, limit).map((c) => (
                <tr key={`${c.customer_key}|${c.product_group}`} data-testid="fc-line-row">
                  <Td>
                    <div className="font-medium text-gray-900">{c.customer_name}</div>
                    <div className="text-xs text-gray-500">{c.customer_key}
                      {c.match_status !== "matched" && <span className="ms-2 px-1.5 rounded bg-amber-100 text-amber-800" data-testid="fc-not-matched">
                        {L("Not matched", "غير مطابق")}</span>}
                    </div>
                    {c.match_status === "matched" && c.contact_id && (
                      <div className="mt-1 flex flex-wrap items-center gap-2" data-testid="fc-lost-cell">
                        {lost.has(c.contact_id) && <ForecastStatusBadge statusKey="lost" testid="fc-lost-badge"
                          title={L(`Confirmed ${dayLabel(lost.get(c.contact_id))}`, `أُكد ${dayLabel(lost.get(c.contact_id))}`)} />}
                        {canRun && <LostAction compact contactId={c.contact_id} lost={lost.has(c.contact_id)} onChanged={(v) => onLostChanged(c.contact_id, v)} />}
                      </div>
                    )}
                  </Td>
                  <Td>{c.product_group}</Td>
                  <Td>{language === "ar" ? STATUS_AR[c.status] : STATUS[c.status]?.label}<span className="text-xs text-gray-500"> ×{Number(c.status_factor)}</span></Td>
                  <Td right>{n2(c.base)}</Td>
                  <Td right>{n2(c.trend)}</Td>
                  <Td right>{n0(c.next3qty)}</Td>
                  <Td right>{n0(c.next3value)}</Td>
                  <Td>{L(...(SOURCE_LABEL[c.source] || ["—", "—"]))}</Td>
                  <Td>{ownerName(c)}{c.owner_note === "inactive_owner" && <span className="text-xs text-gray-500">{L(" (owner inactive)", " (المالك غير نشط)")}</span>}</Td>
                </tr>
              ))}
            </Table>
            {lostNote && <Note data-testid="fc-lost-next-run">{L("Lost changes count from the next Run forecast. This run does not change.", "تغييرات الفقد تُحسب من التشغيل القادم. هذا التشغيل لا يتغير.")}</Note>}
            {shown.length > limit && <Btn kind="link" onClick={() => setLimit((n) => n + SHOW)}>{L(`Show more (${shown.length - limit})`, `عرض المزيد (${shown.length - limit})`)}</Btn>}
          </Section>

          <details className="text-xs text-gray-600" data-testid="fc-notes">
            <summary className="cursor-pointer">{L("How this run was made", "كيف أُنشئ هذا التشغيل")} — <Term id="fc_month_factor">{L("Month factor", "عامل الشهر")}</Term></summary>
            <ul className="list-disc ps-5 mt-2 space-y-1">{(S.notes || METHOD_NOTES).map((t) => <li key={t}>{t}</li>)}</ul>
            {detail && (
              <div className="mt-3 overflow-x-auto">
                <table className="text-xs min-w-[640px]" data-testid="fc-factors">
                  <thead><tr><th className="text-left pe-3">{L("Group", "المجموعة")}</th>{Array.from({ length: 12 }, (_, i) => <th key={i} className="px-1 text-right">{i + 1}</th>)}</tr></thead>
                  <tbody>
                    {[...new Set(detail.factors.map((f) => f.product_group || ""))].map((g) => (
                      <tr key={g}><td className="pe-3">{g || L("(company)", "(الشركة)")}</td>
                        {detail.factors.filter((f) => (f.product_group || "") === g).map((f) => <td key={f.month_no} className="px-1 text-right tabular-nums">{n2(f.factor)}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </details>
        </div>
      )}
    </div>
  );
}
