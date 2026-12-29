import React, { useMemo, useState } from "react";
import { Section, Table, Td, SAR, pctText, dayLabel, Btn } from "../../../settings/components/erp/ui";
import { changeLog } from "../../../../utils/forecastAdjust";

/**
 * CHANGE LOG (29 Dec 2026): under Month by month, every adjustment of this forecast in
 * the view, newest first, with its status. Read only; approving stays in Adjustments.
 * Not drawn while there is none.
 */
const TONE = { pending: "bg-amber-100 text-amber-800", approved: "bg-emerald-100 text-emerald-800", rejected: "bg-gray-200 text-gray-700" };
const FIRST = 10;

export default function ChangeLog({ adjustments, view, inView, userName, L }) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => changeLog((adjustments || []).filter((a) => inView(view, a))), [adjustments, view, inView]);
  if (!rows.length) return null;
  const STATUS = { pending: L("Waiting", "بانتظار"), approved: L("Approved", "معتمد"), rejected: L("Rejected", "مرفوض") };
  const count = (s) => rows.filter((a) => a.status === s).length;
  const signed = (v) => (Math.abs(v) < 0.5 ? "0" : `${v >= 0 ? "+" : "−"}${SAR(Math.abs(v), 0)}`);
  return (
    <Section title={L("Change log", "سجل التغييرات")} data-testid="erpfc-log"
      sub={L(`Adjustments to this forecast, newest first: ${count("approved")} approved, ${count("pending")} waiting, ${count("rejected")} rejected. Only approved ones count in the customer adjusted forecast.`,
        `تعديلات هذا التوقع، الأحدث أولاً: ${count("approved")} معتمد، ${count("pending")} بانتظار، ${count("rejected")} مرفوض. المعتمد فقط يُحتسب في توقع العملاء المعدّل.`)}>
      <Table testid="erpfc-log-table" head={[L("Date", "التاريخ"), L("Customer", "العميل"), L("Product group", "مجموعة المنتجات"),
        { label: L("Blind forecast, 12 months", "التوقع الآلي، 12 شهراً"), right: true }, { label: L("New figure, 12 months", "الرقم الجديد، 12 شهراً"), right: true },
        { label: L("Difference", "الفرق"), right: true }, L("Reason", "السبب"), L("Asked by", "طلبه"), L("Status", "الحالة")]}>
        {(all ? rows : rows.slice(0, FIRST)).map((a) => (
          <tr key={a.id} data-testid="erpfc-log-row" data-status={a.status}>
            <Td className="whitespace-nowrap">{dayLabel(a.proposed_at)}</Td>
            <Td className="font-medium">{a.customer_name}{a.kind === "new" && <span className="ms-1 text-xs px-1.5 rounded bg-blue-100 text-blue-800">{L("New business", "أعمال جديدة")}</span>}</Td>
            <Td>{a.product_group}</Td>
            <Td right className="text-gray-600">{a.kind === "new" ? "—" : SAR(a.model_value, 0)}</Td>
            <Td right className="font-medium">{SAR(a.new_value, 0)}</Td>
            <Td right className={Math.abs(a.diff) < 0.5 ? "text-gray-500" : a.diff > 0 ? "text-emerald-700" : "text-rose-700"}>{signed(a.diff)}{a.diffPct == null ? "" : ` (${a.diff >= 0 ? "+" : "−"}${pctText(Math.abs(a.diffPct), 0)})`}</Td>
            <Td className="text-xs text-gray-700 max-w-[18rem]">{a.reason}</Td>
            <Td className="text-xs">{userName(a.proposed_by)}</Td>
            <Td>
              <span className={`text-xs px-1.5 rounded ${TONE[a.status] || ""}`}>{STATUS[a.status] || a.status}</span>
              {a.decided_by && <div className="text-xs text-gray-500">{userName(a.decided_by)} · {dayLabel(a.decided_at)}</div>}
              {a.decision_note && <div className="text-xs text-gray-600">“{a.decision_note}”</div>}
            </Td>
          </tr>
        ))}
      </Table>
      {rows.length > FIRST && <Btn kind="link" onClick={() => setAll((x) => !x)} data-testid="erpfc-log-more">{all ? L("Show fewer", "عرض أقل") : L(`Show all (${rows.length})`, `عرض الكل (${rows.length})`)}</Btn>}
    </Section>
  );
}
