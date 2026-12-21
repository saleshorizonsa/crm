import React, { useMemo, useState } from "react";
import ForecastChart from "./ForecastChart";
import { customerDetail, chartPoints, addMonths } from "../../../../utils/erpForecastView";
import { LostAction, ForecastStatusBadge } from "../../../../components/forecastLost/ForecastLost";
import { Table, Td, SAR, pctText, monthLabel, Btn, Note } from "../../../settings/components/erp/ui";
import { modelMonths, planChange } from "../../../../utils/forecastAdjust";

/**
 * FORECAST PAGE (Phase A, 21 Dec 2026): one customer opened from the customer
 * table — its last 24 months of ERP sales and its 12-month forecast, by product
 * group, in SAR and tons, and (admin, director, head) Confirm lost / Undo.
 */
const n0 = (x) => SAR(x, 0);
const t1 = (x) => SAR(x, 1);

export default function CustomerDetail({ customer, lines, hist, dataThrough, L, statusText, canRun, lost, onLostChanged, adjust }) {
  const [unit, setUnit] = useState("value");
  const [editing, setEditing] = useState(null);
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
        { label: L("Change", "التغير"), right: true }, ...(adjust ? [L("Adjustment", "التعديل")] : [])]}>
        {d.groups.map((g) => (
          <tr key={g.group} data-testid="erpfc-customer-group-row">
            <Td>{g.group}</Td><Td>{g.status ? statusText(g.status) : <span className="text-gray-400">{L("No forecast", "لا توقع")}</span>}</Td>
            <Td right>{t1(g.lastQty)}</Td><Td right>{n0(g.lastValue)}</Td><Td right>{t1(g.qty)}</Td><Td right className="font-medium">{n0(g.value)}</Td>
            <Td right>{change(g.value, g.lastValue)}</Td>
            {adjust && (
              <Td className="whitespace-nowrap">
                {adjust.byGroup.get(g.group) ? (
                  <span className={`text-xs px-1.5 rounded ${adjust.byGroup.get(g.group).status === "approved" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`} data-testid="erpfc-cust-adj-badge">
                    {adjust.byGroup.get(g.group).status === "approved" ? L("Approved", "معتمد") : L("Waiting", "بانتظار")}: {n0(adjust.byGroup.get(g.group).new_value)}
                  </span>
                ) : (!adjust.locked && g.status ? (
                  <Btn kind="link" onClick={() => setEditing((x) => (x === g.group ? null : g.group))} data-testid="erpfc-cust-adjust">{L("Adjust", "تعديل")}</Btn>
                ) : null)}
              </Td>
            )}
          </tr>
        ))}
        <tr className="bg-gray-50 font-semibold">
          <Td>{L("Total", "الإجمالي")}</Td><Td />
          <Td right>{t1(tot.lastQty)}</Td><Td right>{n0(tot.lastValue)}</Td><Td right>{t1(tot.qty)}</Td><Td right>{n0(tot.value)}</Td>
          <Td right>{change(tot.value, tot.lastValue)}</Td>
          {adjust && <Td />}
        </tr>
      </Table>
      {adjust && editing && (
        <AdjustForm key={editing} group={editing} model={modelMonths(lines, customer.key, editing, months)} L={L}
          onCancel={() => setEditing(null)}
          onSave={async (plan, reason) => { await adjust.onPropose(customer, editing, plan, reason); setEditing(null); }} />
      )}
      <MonthGrid groups={d.groups} months={months} pick={pick} L={L} unit={unit} />
    </div>
  );
}

/** Phase B: a new 12-month figure for one customer x product group, with a reason. */
function AdjustForm({ group, model, L, onSave, onCancel }) {
  const [unit, setUnit] = useState("qty");
  const [amount, setAmount] = useState("");
  const [other, setOther] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const mq = model.reduce((a, x) => a + x.qty, 0);
  const mv = model.reduce((a, x) => a + x.value, 0);
  const plan = amount === "" ? null : planChange(model, unit, amount, other === "" ? null : other);
  const needOther = plan?.error === "no_price";
  const save = async () => {
    setErr("");
    if (!plan || plan.error) {
      setErr(needOther ? L("This group has no model figure to price from: enter both tons and SAR.", "لا يوجد رقم للنموذج للتسعير: أدخل الأطنان والريال معاً.") : L("Enter the new 12-month figure.", "أدخل رقم الأشهر الـ12 الجديد."));
      return;
    }
    if (reason.trim().length < 5) { setErr(L("Give a reason (at least 5 characters).", "اذكر السبب (5 أحرف على الأقل).")); return; }
    setBusy(true);
    try { await onSave(plan, reason.trim()); } catch (e) { setErr(e.message); setBusy(false); }
  };
  const field = "px-2 py-1 text-sm border border-gray-300 rounded-md";
  return (
    <div className="border border-blue-200 bg-white rounded-md p-3 space-y-2" data-testid="erpfc-adjust-form">
      <div className="text-sm">
        <span className="font-medium">{L("Adjust", "تعديل")} {group}</span>
        <span className="text-gray-600"> · {L("model, next 12 months", "النموذج، الأشهر الـ12 القادمة")}: {t1(mq)} {L("tons", "طن")} / {n0(mv)} {L("SAR", "ريال")}</span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs" role="group">
          {[["qty", L("Tons", "طن")], ["value", L("SAR", "ريال")]].map(([k, label]) => (
            <button key={k} type="button" onClick={() => { setUnit(k); setOther(""); }} data-testid={`erpfc-adjust-unit-${k}`}
              className={`px-2 py-1 ${unit === k ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>{label}</button>
          ))}
        </div>
        <label className="text-xs text-gray-600 flex flex-col gap-1">{unit === "qty" ? L("New 12-month total, tons", "الإجمالي الجديد لـ12 شهراً، طن") : L("New 12-month total, SAR", "الإجمالي الجديد لـ12 شهراً، ريال")}
          <input type="number" min="0" step="any" className={field} value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="erpfc-adjust-amount" /></label>
        {(needOther || other !== "") && (
          <label className="text-xs text-gray-600 flex flex-col gap-1">{unit === "qty" ? L("And SAR", "والريال") : L("And tons", "والأطنان")}
            <input type="number" min="0" step="any" className={field} value={other} onChange={(e) => setOther(e.target.value)} data-testid="erpfc-adjust-other" /></label>
        )}
        {plan && !plan.error && (
          <span className="text-xs text-gray-600" data-testid="erpfc-adjust-preview">= {t1(plan.new_qty)} {L("tons", "طن")} / {n0(plan.new_value)} {L("SAR", "ريال")}
            {mv > 0 ? ` (${plan.new_value >= mv ? "+" : "−"}${pctText(Math.abs(plan.new_value - mv) / mv, 0)})` : ""}</span>
        )}
      </div>
      <label className="text-xs text-gray-600 flex flex-col gap-1">{L("Reason", "السبب")}
        <input className={field} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={L("e.g. customer confirmed a bigger project; plant shut for 3 months", "مثال: العميل أكد مشروعاً أكبر؛ توقف المصنع 3 أشهر")} data-testid="erpfc-adjust-reason" /></label>
      <p className="text-xs text-gray-500">{L("Spread over the months like the model's own forecast. Your approver is told.", "يُوزَّع على الأشهر بنفس شكل توقع النموذج. يُبلَّغ من يعتمد.")}</p>
      {err && <Note tone="error" data-testid="erpfc-adjust-error">{err}</Note>}
      <div className="flex gap-2">
        <Btn onClick={save} disabled={busy} data-testid="erpfc-adjust-save">{busy ? L("Saving…", "جارٍ الحفظ…") : L("Propose", "اقتراح")}</Btn>
        <Btn kind="secondary" onClick={onCancel}>{L("Cancel", "إلغاء")}</Btn>
      </div>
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
