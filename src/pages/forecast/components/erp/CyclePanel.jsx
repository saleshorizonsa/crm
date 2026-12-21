import React from "react";
import { Note, Section, Table, Td, SAR, pctText, monthLabel, dayLabel } from "../../../settings/components/erp/ui";

/**
 * FORECAST PAGE, PHASE B (21 Dec 2026): the monthly cycle.
 *  - what changed since the last locked forecast (same view, the months both cover);
 *  - every locked forecast against the actual uploaded since (whole company).
 * The lock reminder is a banner at the top of the page (ErpForecastView).
 */
const n0 = (x) => SAR(x, 0);
const signed = (x) => `${x >= 0 ? "+" : "−"}${n0(Math.abs(x))}`;

export default function CyclePanel({ prev, changes, loadingPrev, history, showHistory, L }) {
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      <Section title={L("Changes since the last locked forecast", "التغييرات منذ آخر توقع مقفل")} data-testid="erpfc-changes"
        sub={prev ? L(`Against the forecast locked ${dayLabel(prev.locked_at)} (data through ${monthLabel(prev.data_through)}), over the months both cover.`,
          `مقابل التوقع المقفل في ${dayLabel(prev.locked_at)} (البيانات حتى ${monthLabel(prev.data_through)})، للأشهر المشتركة.`) : null}>
        {!prev ? (
          <p className="text-sm text-gray-500" data-testid="erpfc-changes-none">{L("No earlier locked forecast yet. After the first lock, each new forecast is compared with the last locked one here.", "لا يوجد توقع مقفل سابق بعد. بعد أول قفل، يُقارن كل توقع جديد بآخر توقع مقفل هنا.")}</p>
        ) : loadingPrev || !changes ? (
          <p className="text-sm text-gray-500">{L("Loading the last locked forecast…", "جارٍ تحميل آخر توقع مقفل…")}</p>
        ) : changes.months.length === 0 ? (
          <p className="text-sm text-gray-500">{L("The two forecasts cover no common month.", "لا يوجد شهر مشترك بين التوقعين.")}</p>
        ) : (
          <div className="space-y-3">
            <Note tone={Math.abs(changes.diff) < 0.5 ? "info" : changes.diff > 0 ? "ok" : "warn"} data-testid="erpfc-changes-total">
              {L(`${monthLabel(changes.months[0])} – ${monthLabel(changes.months[changes.months.length - 1])}: was ${n0(changes.prevTotal)}, now ${n0(changes.curTotal)} (${signed(changes.diff)}${changes.prevTotal ? `, ${changes.diff >= 0 ? "+" : "−"}${pctText(Math.abs(changes.diff) / changes.prevTotal)}` : ""}). ${changes.added} customers added, ${changes.dropped} dropped.`,
                `${monthLabel(changes.months[0])} – ${monthLabel(changes.months[changes.months.length - 1])}: كان ${n0(changes.prevTotal)}، الآن ${n0(changes.curTotal)} (${signed(changes.diff)}). أُضيف ${changes.added} عميلاً، وأُسقط ${changes.dropped}.`)}
            </Note>
            {changes.movers.length > 0 && (
              <Table testid="erpfc-changes-movers" head={[L("Customer", "العميل"), { label: L("Was", "كان"), right: true }, { label: L("Now", "الآن"), right: true }, { label: L("Change", "التغير"), right: true }]}>
                {changes.movers.map((m) => (
                  <tr key={m.key} data-testid="erpfc-changes-row">
                    <Td>{m.name}</Td><Td right className="text-gray-600">{n0(m.prev)}</Td><Td right>{n0(m.cur)}</Td>
                    <Td right className={m.diff >= 0 ? "text-emerald-700" : "text-amber-700"}>{signed(m.diff)}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </div>
        )}
      </Section>

      <Section title={L("Locked forecasts against actual", "التوقعات المقفلة مقابل الفعلي")} data-testid="erpfc-locked-history"
        sub={L("Each locked forecast, for the months whose ERP sales are now uploaded.", "كل توقع مقفل، للأشهر التي رُفعت مبيعاتها في ERP.")}>
        {!showHistory ? (
          <p className="text-sm text-gray-500" data-testid="erpfc-locked-history-company">{L("Shown on the whole-company view.", "يظهر في عرض الشركة كاملة.")}</p>
        ) : history.length === 0 ? (
          <p className="text-sm text-gray-500" data-testid="erpfc-locked-history-none">{L("No forecast has been locked yet. Once the director locks one, its months are compared with actual here as they are uploaded.", "لم يُقفل أي توقع بعد. بعد أن يُقفل المدير توقعاً، تُقارن أشهره بالفعلي هنا عند رفعها.")}</p>
        ) : (
          <Table testid="erpfc-locked-history-table" head={[L("Forecast of", "توقع شهر"), L("Locked", "قُفل"), { label: L("First month: forecast", "الشهر الأول: التوقع"), right: true }, { label: L("Actual", "الفعلي"), right: true },
            { label: L("Months with actual", "أشهر لها فعلي"), right: true }, { label: L("Forecast", "التوقع"), right: true }, { label: L("Actual", "الفعلي"), right: true }, { label: L("Actual vs forecast", "الفعلي مقابل التوقع"), right: true }]}>
            {history.map((h) => (
              <tr key={h.id} data-testid="erpfc-locked-history-row">
                <Td>{monthLabel(h.run_month)}</Td><Td className="text-gray-600">{dayLabel(h.locked_at)}</Td>
                <Td right>{h.firstForecast == null ? "—" : n0(h.firstForecast)}</Td><Td right>{h.firstActual == null ? <span className="text-gray-400">{L("not uploaded", "لم يُرفع")}</span> : n0(h.firstActual)}</Td>
                <Td right>{h.months}</Td><Td right>{h.months ? n0(h.forecast) : "—"}</Td><Td right>{h.months ? n0(h.actual) : "—"}</Td>
                <Td right>{h.diffPct == null ? "—" : `${h.diffPct >= 0 ? "+" : "−"}${pctText(Math.abs(h.diffPct))}`}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Section>
    </div>
  );
}
