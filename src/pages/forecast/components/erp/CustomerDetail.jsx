import React, { useMemo, useState } from "react";
import ForecastChart from "./ForecastChart";
import { customerDetail, chartPoints, addMonths } from "../../../../utils/erpForecastView";
import { LostAction, ForecastStatusBadge } from "../../../../components/forecastLost/ForecastLost";
import { Table, Td, SAR, pctText, monthLabel, Btn } from "../../../settings/components/erp/ui";

/**
 * FORECAST PAGE (Phase A, 21 Dec 2026): one customer opened from the customer
 * table — its last 24 months of ERP sales and its 12-month forecast, by product
 * group, in SAR and tons, and (admin, director, head) Confirm lost / Undo.
 */
const n0 = (x) => SAR(x, 0);
const t1 = (x) => SAR(x, 1);

export default function CustomerDetail({ customer, lines, hist, dataThrough, L, statusText, canRun, lost, onLostChanged }) {
  const [unit, setUnit] = useState("value");
  const d = useMemo(() => customerDetail(customer.key, lines, hist || [], dataThrough), [customer.key, lines, hist, dataThrough]);
  const points = useMemo(() => chartPoints(d.actual, d.forecast, dataThrough, 24), [d, dataThrough]);
  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => addMonths(String(dataThrough).slice(0, 7), i + 1)), [dataThrough]);
  const pick = (x) => (unit === "value" ? n0(x?.value || 0) : t1(x?.qty || 0));
  const tot = d.groups.reduce((a, g) => ({ value: a.value + g.value, qty: a.qty + g.qty, lastValue: a.lastValue + g.lastValue, lastQty: a.lastQty + g.lastQty }), { value: 0, qty: 0, lastValue: 0, lastQty: 0 });
  const change = (now, before) => (before ? `${now >= before ? "+" : "−"}${pctText(Math.abs(now - before) / before, 0)}` : "—");

  return (
    <div className="space-y-4 p-3 bg-gray-50 border border-gray-200 rounded-md" data-testid="erpfc-customer-detail">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-gray-700">
          <span className="font-semibold text-gray-900">{customer.name}</span>
          <span className="text-xs text-gray-500"> · {customer.key}</span>
          {lost && <span className="ms-2"><ForecastStatusBadge statusKey="lost" testid="erpfc-lost-badge" /></span>}
        </div>
        <div className="flex items-center gap-3">
          {canRun && customer.contact_id && (
            <LostAction compact contactId={customer.contact_id} lost={lost} onChanged={(v) => onLostChanged(customer.contact_id, v)} />
          )}
          <div className="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs" role="group">
            {[["value", L("SAR", "ريال")], ["qty", L("Tons", "طن")]].map(([k, label]) => (
              <button key={k} type="button" onClick={() => setUnit(k)} data-testid={`erpfc-cust-unit-${k}`}
                className={`px-2 py-1 ${unit === k ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>{label}</button>
            ))}
          </div>
        </div>
      </div>
      {!hist ? <p className="text-xs text-gray-500">{L("Loading ERP history…", "جارٍ تحميل سجل ERP…")}</p> : (
        <ForecastChart points={points} L={L} height={200} testid="erpfc-customer-chart" />
      )}
      <Table testid="erpfc-customer-groups" head={[L("Product group", "مجموعة المنتجات"), L("Status", "الحالة"),
        { label: L("Last 12 months, tons", "آخر 12 شهراً، طن"), right: true }, { label: L("Last 12 months, SAR", "آخر 12 شهراً، ريال"), right: true },
        { label: L("Next 12 months, tons", "الـ12 القادمة، طن"), right: true }, { label: L("Next 12 months, SAR", "الـ12 القادمة، ريال"), right: true },
        { label: L("Change", "التغير"), right: true }]}>
        {d.groups.map((g) => (
          <tr key={g.group} data-testid="erpfc-customer-group-row">
            <Td>{g.group}</Td><Td>{g.status ? statusText(g.status) : <span className="text-gray-400">{L("No forecast", "لا توقع")}</span>}</Td>
            <Td right>{t1(g.lastQty)}</Td><Td right>{n0(g.lastValue)}</Td><Td right>{t1(g.qty)}</Td><Td right className="font-medium">{n0(g.value)}</Td>
            <Td right>{change(g.value, g.lastValue)}</Td>
          </tr>
        ))}
        <tr className="bg-gray-50 font-semibold">
          <Td>{L("Total", "الإجمالي")}</Td><Td />
          <Td right>{t1(tot.lastQty)}</Td><Td right>{n0(tot.lastValue)}</Td><Td right>{t1(tot.qty)}</Td><Td right>{n0(tot.value)}</Td>
          <Td right>{change(tot.value, tot.lastValue)}</Td>
        </tr>
      </Table>
      <MonthGrid groups={d.groups} months={months} pick={pick} L={L} unit={unit} />
    </div>
  );
}

function MonthGrid({ groups, months, pick, L, unit }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Btn kind="link" onClick={() => setOpen((o) => !o)} data-testid="erpfc-customer-months-toggle">
        {open ? L("Hide the 12 months", "إخفاء الأشهر الـ12") : L(`Forecast month by month (${unit === "value" ? "SAR" : "tons"})`, `التوقع شهراً بشهر (${unit === "value" ? "ريال" : "طن"})`)}
      </Btn>
      {open && (
        <div className="mt-2">
          <Table testid="erpfc-customer-months" head={[L("Product group", "مجموعة المنتجات"), ...months.map((m) => ({ label: monthLabel(m), right: true }))]}>
            {groups.map((g) => (
              <tr key={g.group}><Td>{g.group}</Td>{months.map((m) => <Td key={m} right>{pick(g.next.get(m))}</Td>)}</tr>
            ))}
          </Table>
        </div>
      )}
    </div>
  );
}
