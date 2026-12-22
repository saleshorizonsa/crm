import React, { useState } from "react";
import Term from "../../../../components/dictionary/Term";
import { biasText } from "../../../settings/components/erp/ErpForecast";
import { Section, Table, Td, SAR, pctText, monthLabel, Btn } from "../../../settings/components/erp/ui";

/**
 * FORECAST PAGE (Phase A, 21 Dec 2026): how accurate the model was for the
 * page's view (company, division or salesman) — each of the last 12 complete
 * months forecast again from the data before it (the run's back-test).
 * acc from utils/erpForecastView:accuracyOf.
 */
const n0 = (x) => SAR(x, 0);
const pct = (x) => (x == null ? "—" : `± ${pctText(x, 0)}`);

export default function AccuracyPanel({ acc, L, language, viewName, compare = null }) {
  const [open, setOpen] = useState(false);
  if (!acc) {
    return (
      <Section title={L("Accuracy", "الدقة")} data-testid="erpfc-accuracy">
        <p className="text-sm text-gray-500" data-testid="erpfc-accuracy-none">{L("No back-test for this view.", "لا يوجد اختبار رجعي لهذا العرض.")}</p>
      </Section>
    );
  }
  const tiles = [
    ["month", L("Typical monthly error", "الخطأ الشهري المعتاد"), pct(acc.monthly), acc.monthlyBench == null ? "" : L(`Same month last year: ${pct(acc.monthlyBench)}`, `نفس الشهر العام الماضي: ${pct(acc.monthlyBench)}`)],
    ["quarter", L("Typical 3-month error", "الخطأ المعتاد لكل 3 أشهر"), pct(acc.quarterly), acc.quarterlyBench == null ? "" : L(`Same months last year: ${pct(acc.quarterlyBench)}`, `نفس الأشهر العام الماضي: ${pct(acc.quarterlyBench)}`)],
    ["year", L("Error on the 12-month total", "الخطأ في إجمالي 12 شهراً"), pct(acc.year), L("Forecast total vs actual total", "إجمالي التوقع مقابل الإجمالي الفعلي")],
    ["bias", <Term id="fc_bias" key="b">{L("Bias", "الانحياز")}</Term>, biasText(acc.bias, language), L("Over the 12 test months", "على أشهر الاختبار الـ12")],
  ];
  return (
    <Section title={L("Accuracy", "الدقة")}
      sub={L(`${viewName}: each of the last ${acc.months.length} complete months forecast again from the data before it, against what was invoiced.`,
        `${viewName}: كل شهر من آخر ${acc.months.length} شهراً مكتملاً يُتوقع من جديد من البيانات السابقة له، مقارنة بما فوتر.`)}
      right={<Btn kind="link" onClick={() => setOpen((o) => !o)} data-testid="erpfc-accuracy-toggle">{open ? L("Hide months", "إخفاء الأشهر") : L("Show months", "عرض الأشهر")}</Btn>}
      data-testid="erpfc-accuracy">
      {compare && (
        <p className="text-xs text-gray-600 border border-emerald-200 bg-emerald-50 rounded-md p-2" data-testid="erpfc-acc-suggested">
          {L(`These figures test the simple model. The forecast now uses each customer × product group's suggested model. Tested on the whole company, ${monthLabel(compare.eval_from)} – ${monthLabel(compare.eval_to)} (models chosen on the months before): error on 3-month totals ${pct(compare.suggested_wape_3m)} with the suggested models against ${pct(compare.current_wape_3m)} with the simple model; total ${n0(compare.suggested_total)} and ${n0(compare.current_total)} against actual ${n0(compare.actual_total)}.`,
            `هذه الأرقام تختبر النموذج البسيط. التوقع يستخدم الآن النموذج المقترح لكل عميل × مجموعة منتجات. اختبار على الشركة كلها، ${monthLabel(compare.eval_from)} – ${monthLabel(compare.eval_to)}: الخطأ على مجاميع 3 أشهر ${pct(compare.suggested_wape_3m)} بالنماذج المقترحة مقابل ${pct(compare.current_wape_3m)} بالنموذج البسيط؛ الإجمالي ${n0(compare.suggested_total)} و${n0(compare.current_total)} مقابل الفعلي ${n0(compare.actual_total)}.`)}
        </p>
      )}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map(([id, k, v, sub]) => (
          <div key={id} className="border border-gray-200 rounded-md p-3 bg-white" data-testid={`erpfc-acc-${id}`}>
            <div className="text-xs text-gray-500">{k}</div>
            <div className="text-lg font-semibold tabular-nums text-gray-900">{v}</div>
            <div className="text-xs text-gray-500">{sub}</div>
          </div>
        ))}
      </div>
      {open && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Table testid="erpfc-acc-months" head={[L("Month", "الشهر"), { label: L("Actual", "الفعلي"), right: true }, { label: L("Model", "النموذج"), right: true }, { label: L("Error", "الخطأ"), right: true }]}>
            {acc.months.map((m) => (
              <tr key={m.month}>
                <Td>{monthLabel(m.month)}</Td><Td right>{n0(m.actual)}</Td><Td right>{n0(m.model)}</Td>
                <Td right>{m.actual ? `${m.model >= m.actual ? "+" : "−"}${pctText(Math.abs(m.model - m.actual) / m.actual, 0)}` : "—"}</Td>
              </tr>
            ))}
          </Table>
          <Table testid="erpfc-acc-quarters" head={[L("3 months", "3 أشهر"), { label: L("Actual", "الفعلي"), right: true }, { label: L("Model", "النموذج"), right: true }, { label: L("Error", "الخطأ"), right: true }]}>
            {acc.quarters.map((q) => (
              <tr key={q.from}>
                <Td>{monthLabel(q.from)} – {monthLabel(q.to)}</Td><Td right>{n0(q.actual)}</Td><Td right>{n0(q.model)}</Td>
                <Td right>{q.error == null ? "—" : `${q.model >= q.actual ? "+" : "−"}${pctText(q.error, 0)}`}</Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </Section>
  );
}
