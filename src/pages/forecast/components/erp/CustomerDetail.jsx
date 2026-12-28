import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import useDiscardGuard from "../../../../hooks/useDiscardGuard";
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from "recharts";
import ForecastChart, { AveragePicker, averageLines, monthTickInterval, FromYearPicker, historyYears, fromYear } from "./ForecastChart";
import { customerDetail, chartPoints, addMonths, modelChoices, modelPlan, modelChartPoints, withFlatAverages, LINE_MODEL_KEYS } from "../../../../utils/erpForecastView";
import { LINE_MODEL_LABELS, PATTERN_LABELS } from "../../../../utils/forecastSimple";
import { LostAction, ForecastStatusBadge } from "../../../../components/forecastLost/ForecastLost";
import { Table, Td, SAR, pctText, monthLabel, Btn, Note } from "../../../settings/components/erp/ui";
import { modelMonths, planChange } from "../../../../utils/forecastAdjust";

/**
 * FORECAST PAGE (Phase A, 21 Dec 2026): one customer opened from the customer
 * table — its last 60 months of ERP sales (24 until the older years are read) and its 12-month forecast, by product
 * group, in SAR and tons, and (admin, director, head) Confirm lost / Undo.
 */
const n0 = (x) => SAR(x, 0);
const t1 = (x) => SAR(x, 1);

export default function CustomerDetail({ customer, lines, hist, dataThrough, L, statusText, canRun, lost, onLostChanged, adjust, back = 24 }) {
  const [unit, setUnit] = useState("value");
  const [editing, setEditing] = useState(null);
  const d = useMemo(() => customerDetail(customer.key, lines, hist || [], dataThrough, back), [customer.key, lines, hist, dataThrough, back]);
  const points = useMemo(() => chartPoints(d.actual, d.forecast, dataThrough, back), [d, dataThrough, back]);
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
                  <Btn kind="link" data-edit onClick={() => setEditing(g.group)} data-testid="erpfc-cust-adjust">{L("Adjust", "تعديل")}</Btn>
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
      <ModelPanel customer={customer} groups={d.groups} lines={lines} months={months} dataThrough={dataThrough} L={L} adjust={adjust} back={back} />
      {adjust && editing && (
        <AdjustForm key={editing} group={editing} customerName={customer.name} model={modelMonths(lines, customer.key, editing, months)} L={L}
          direct={!!adjust.direct && !!modelChoices(lines, customer.key, editing, months)}
          onCancel={() => setEditing(null)}
          onSave={async (plan, reason) => { await adjust.onPropose(customer, editing, plan, reason); setEditing(null); }} />
      )}
      <MonthGrid groups={d.groups} months={months} pick={pick} L={L} unit={unit} />
    </div>
  );
}

/** Phase B: a new 12-month figure for one customer x product group, with a reason (a pop-up since 24 Dec 2026). */
function AdjustForm({ group, customerName, model, L, onSave, onCancel, direct = false }) {
  const [unit, setUnit] = useState("qty");
  const [amount, setAmount] = useState("");
  const [other, setOther] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const guard = useDiscardGuard({ values: { unit, amount, other, reason }, onClose: onCancel, disabled: busy });
  // 24 Dec 2026: drag the window by its title to see the page behind it.
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const startDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX - pos.x; const sy = e.clientY - pos.y;
    const lim = (v, m) => Math.max(-m, Math.min(m, v));
    const move = (ev) => setPos({ x: lim(ev.clientX - sx, window.innerWidth / 2), y: lim(ev.clientY - sy, window.innerHeight / 2 - 40) });
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const mq = model.reduce((a, x) => a + x.qty, 0);
  const mv = model.reduce((a, x) => a + x.value, 0);
  const plan = amount === "" ? null : planChange(model, unit, amount, other === "" ? null : other);
  const needOther = plan?.error === "no_price";
  const save = async () => {
    setErr("");
    if (!plan || plan.error) {
      setErr(needOther ? L("This group has no model figure to price from: enter both tons and SAR.", "لا يوجد رقم للنموذج للتسعير: أدخل الأطنان والريال معاً.")
        : plan?.error === "pct" ? L("A change below −100% is not possible.", "لا يمكن تغيير أقل من −100%.")
        : plan?.error === "no_model" ? L("This group has no forecast to change by a percentage: enter tons or SAR.", "لا يوجد توقع لهذه المجموعة لتغييره بنسبة: أدخل الأطنان أو الريال.")
        : unit === "pct" ? L("Enter the change in percent, e.g. 10 or −20.", "أدخل نسبة التغيير، مثلاً 10 أو −20.")
        : L("Enter the new 12-month figure.", "أدخل رقم الأشهر الـ12 الجديد."));
      return;
    }
    if (reason.trim().length < 5) { setErr(L("Give a reason (at least 5 characters).", "اذكر السبب (5 أحرف على الأقل).")); return; }
    setBusy(true);
    try { await onSave(plan, reason.trim()); } catch (e) { setErr(e.message); setBusy(false); }
  };
  const field = "px-2 py-1 text-sm border border-gray-300 rounded-md";
  return createPortal(
    <div className="fixed inset-0 z-[800] flex items-center justify-center p-4" data-testid="erpfc-adjust-dialog" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/20" data-testid="modal-backdrop" />
    <div className="relative bg-white rounded-xl shadow-xl w-full max-w-lg p-5 space-y-3 max-h-[90vh] overflow-y-auto" data-testid="erpfc-adjust-form" role="dialog" aria-modal="true" {...guard.armProps}
      style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}>
      <div className="cursor-move select-none -mx-5 -mt-5 px-5 pt-5 pb-1" onPointerDown={startDrag} data-testid="erpfc-adjust-drag"
        title={L("Drag to move", "اسحب للتحريك")}>
        <h3 className="text-base font-semibold text-gray-900">{L("Adjust", "تعديل")} · {customerName} · {group}</h3>
        <p className="text-sm text-gray-600">{L("Model, next 12 months", "النموذج، الأشهر الـ12 القادمة")}: {t1(mq)} {L("tons", "طن")} / {n0(mv)} {L("SAR", "ريال")}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs" role="group">
          {[["qty", L("Tons", "طن")], ["value", L("SAR", "ريال")], ["pct", "%"]].map(([k, label]) => (
            <button key={k} type="button" onClick={() => { setUnit(k); setOther(""); }} data-testid={`erpfc-adjust-unit-${k}`}
              className={`px-2 py-1 ${unit === k ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>{label}</button>
          ))}
        </div>
        <label className="text-xs text-gray-600 flex flex-col gap-1">{unit === "pct" ? L("Change, % (e.g. 10 or −20)", "التغيير، % (مثلاً 10 أو −20)") : unit === "qty" ? L("New 12-month total, tons", "الإجمالي الجديد لـ12 شهراً، طن") : L("New 12-month total, SAR", "الإجمالي الجديد لـ12 شهراً، ريال")}
          <input type="number" min={unit === "pct" ? "-100" : "0"} step="any" className={field} value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="erpfc-adjust-amount" /></label>
        {unit !== "pct" && (needOther || other !== "") && (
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
      <p className="text-xs text-gray-500">{direct
        ? L("Spread over the months like the model's own forecast. As a manager, your change applies at once.", "يُوزَّع على الأشهر بنفس شكل توقع النموذج. بصفتك مديراً، يُطبَّق تعديلك فوراً.")
        : L("Spread over the months like the model's own forecast. Your approver is told.", "يُوزَّع على الأشهر بنفس شكل توقع النموذج. يُبلَّغ من يعتمد.")}</p>
      {err && <Note tone="error" data-testid="erpfc-adjust-error">{err}</Note>}
      <div className="flex justify-end gap-2">
        <Btn kind="secondary" onClick={guard.requestClose} data-testid="erpfc-adjust-cancel">{L("Cancel", "إلغاء")}</Btn>
        <Btn data-edit onClick={save} disabled={busy} data-testid="erpfc-adjust-save">{busy ? L("Saving…", "جارٍ الحفظ…") : direct ? L("Apply", "تطبيق") : L("Propose", "اقتراح")}</Btn>
      </div>
    </div>
      {guard.dialog}
    </div>,
    document.body,
  );
}

/**
 * PHASE C (22 Dec 2026): each product group of the customer with its buying pattern, every
 * model's next 12 months and error (on 3-month totals, last 12 months), the suggested one marked,
 * a chart of the last 60 months and the models, and "Use this model". A salesman's choice waits
 * for his manager; a manager's (or higher) applies at once. Shown only for runs with Phase C data.
 */
const MODEL_COLOURS = { current: "#2563eb", runrate: "#16a34a", croston: "#d97706", lastyear: "#9333ea" };
const ml = (k, L) => L(LINE_MODEL_LABELS[k].en, LINE_MODEL_LABELS[k].ar);

function ModelPanel({ customer, groups, lines, months, dataThrough, L, adjust, back = 24 }) {
  const choices = useMemo(() => groups.map((g) => ({ group: g, choice: modelChoices(lines, customer.key, g.group, months) })).filter((x) => x.choice),
    [groups, lines, customer.key, months]);
  const [open, setOpen] = useState(choices[0]?.group.group || null);
  if (!choices.length) return null;
  const cur = choices.find((x) => x.group.group === open) || choices[0];
  return (
    <div className="border border-gray-200 bg-white rounded-md p-3 space-y-3" data-testid="erpfc-models">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-gray-900">{L("Forecast models", "نماذج التوقع")}</span>
        <div className="inline-flex flex-wrap rounded-md border border-gray-300 overflow-hidden text-xs" role="group">
          {choices.map(({ group: g, choice }) => (
            <button key={g.group} type="button" onClick={() => setOpen(g.group)} data-testid="erpfc-models-group"
              className={`px-2 py-1 ${cur.group.group === g.group ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>
              {g.group} · {choice.pattern ? L(PATTERN_LABELS[choice.pattern].en, PATTERN_LABELS[choice.pattern].ar) : "—"}
            </button>
          ))}
        </div>
      </div>
      <ModelGroup key={cur.group.group} customer={customer} g={cur.group} choice={cur.choice} dataThrough={dataThrough} L={L} adjust={adjust} back={back} />
    </div>
  );
}

function ModelGroup({ customer, g, choice: runChoice, dataThrough, L, adjust, back = 24 }) {
  const open = adjust?.byGroup?.get(g.group);
  // 23 Dec 2026: an approved "Use this model" change is what the forecast uses now, so the chart,
  // the solid line and "(in the forecast now)" follow it, not the run's own pick.
  const approvedModel = open?.status === "approved" && open.chosen_model && runChoice.models[open.chosen_model] ? open.chosen_model : null;
  const choice = useMemo(() => (approvedModel ? { ...runChoice, used: approvedModel } : runChoice), [runChoice, approvedModel]);
  const [pick, setPick] = useState(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const actual = useMemo(() => new Map([...g.past.entries()].map(([m, v]) => [m, v.value])), [g]);
  const [period, setPeriod] = useState("year");
  const [from, setFrom] = useState(null);
  const allPts = useMemo(() => modelChartPoints(actual, choice, dataThrough, back), [actual, choice, dataThrough, back]);
  const years = useMemo(() => historyYears(allPts), [allPts]);
  const avg = useMemo(() => withFlatAverages(fromYear(allPts, from), period), [allPts, from, period]);
  const points = avg.points;
  const canUse = adjust && !adjust.locked && !open && g.status;
  const errText = (e) => (e == null ? "—" : `± ${pctText(e, 0)}`);
  const choose = (k) => {
    setPick(k); setErr("");
    const e = choice.errors || {};
    const u = choice.used || "current";
    setReason(L(`Model: ${LINE_MODEL_LABELS[k].en}${k === choice.suggested ? " (suggested)" : ""}. Error ${errText(e[k])} against ${errText(e[u])} for ${LINE_MODEL_LABELS[u].en}.`,
      `النموذج: ${LINE_MODEL_LABELS[k].ar}. الخطأ ${errText(e[k])} مقابل ${errText(e[u])} لـ${LINE_MODEL_LABELS[u].ar}.`));
  };
  const save = async () => {
    if (reason.trim().length < 5) { setErr(L("Give a reason (at least 5 characters).", "اذكر السبب (5 أحرف على الأقل).")); return; }
    setBusy(true); setErr("");
    try { await adjust.onPropose(customer, g.group, modelPlan(choice, pick), reason.trim(), pick); setPick(null); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <div className="space-y-3" data-testid="erpfc-models-detail">
      <p className="text-xs text-gray-600" data-testid="erpfc-models-pattern">
        {L("Pattern", "النمط")}: <b>{choice.pattern ? L(PATTERN_LABELS[choice.pattern].en, PATTERN_LABELS[choice.pattern].ar) : "—"}</b>
        {" · "}{L("Suggested", "المقترح")}: <b>{ml(choice.suggested, L)}</b>
        {" · "}{L("Error is measured on 3-month totals over the last 12 months, one month ahead.", "يُقاس الخطأ على مجاميع 3 أشهر خلال آخر 12 شهراً، شهراً واحداً مقدماً.")}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <FromYearPicker years={years} value={from} onChange={setFrom} L={L} testid="erpfc-models-from" />
        <AveragePicker avg={avg} period={period} onPeriod={setPeriod} L={L} testid="erpfc-models-avg" />
      </div>
      <div style={{ width: "100%", height: 220 }} data-testid="erpfc-models-chart">
        <ResponsiveContainer>
          <LineChart data={points} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis dataKey="month" tickFormatter={(m) => monthLabel(m)} tick={{ fontSize: 11 }} interval={monthTickInterval(points.length)} />
            <YAxis tickFormatter={(v) => (Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}K` : String(Math.round(v)))} tick={{ fontSize: 11 }} width={48} />
            <Tooltip labelFormatter={(m) => monthLabel(m)} formatter={(v, name) => [SAR(v, 0), name]} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Line type="monotone" dataKey="actual" name={L("Actual, SAR", "الفعلي، ريال")} stroke="#0f172a" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
            {LINE_MODEL_KEYS.map((k) => (
              <Line key={k} type="monotone" dataKey={k} name={ml(k, L)} stroke={MODEL_COLOURS[k]} strokeWidth={k === choice.suggested ? 3 : 1.5}
                strokeDasharray={k === (choice.used || "current") ? undefined : "6 4"} dot={false} connectNulls={false} isAnimationActive={false} />
            ))}
            {averageLines(L, false, avg.mode)}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <Table testid="erpfc-models-table" head={[L("Model", "النموذج"), { label: L("Next 12 months, tons", "الـ12 القادمة، طن"), right: true },
        { label: L("Next 12 months, SAR", "الـ12 القادمة، ريال"), right: true }, { label: L("Error", "الخطأ"), right: true }, ""]}>
        {LINE_MODEL_KEYS.map((k) => (
          <tr key={k} data-testid="erpfc-models-row" className={k === choice.suggested ? "bg-emerald-50" : ""}>
            <Td className="whitespace-nowrap">
              <span className="inline-block w-2.5 h-2.5 rounded-full me-1.5 align-middle" style={{ background: MODEL_COLOURS[k] }} />
              {ml(k, L)}
              {k === (choice.used || "current") && <span className="ms-1 text-xs text-gray-500" data-testid="erpfc-models-used">{L("(in the forecast now)", "(في التوقع الآن)")}</span>}
              {k === choice.suggested && <span className="ms-1 text-xs px-1.5 rounded bg-emerald-100 text-emerald-800" data-testid="erpfc-models-suggested">{L("Suggested", "مقترح")}</span>}
            </Td>
            <Td right>{t1(choice.models[k].qty)}</Td>
            <Td right className="font-medium">{n0(choice.models[k].value)}</Td>
            <Td right>{errText(choice.errors?.[k])}</Td>
            <Td>{canUse && k !== (choice.used || "current") && (
              <Btn kind="link" data-edit onClick={() => choose(k)} data-testid="erpfc-models-use">{L("Use this model", "استخدم هذا النموذج")}</Btn>
            )}</Td>
          </tr>
        ))}
      </Table>
      {open && (
        <p className="text-xs text-gray-600" data-testid="erpfc-models-open">
          {L("This product group already has a change", "لهذه المجموعة تعديل بالفعل")} ({open.status === "approved" ? L("applied", "مطبّق") : L("waiting", "بانتظار")}: {n0(open.new_value)}).
          {L(" Withdraw it in Adjustments to choose again.", " اسحبه من التعديلات لتختار من جديد.")}
        </p>
      )}
      {pick && (
        <div className="border border-blue-200 rounded-md p-3 space-y-2" data-testid="erpfc-models-form">
          <div className="text-sm">{L("Use", "استخدام")} <b>{ml(pick, L)}</b> {L("for", "لـ")} {g.group}: {t1(choice.models[pick].qty)} {L("tons", "طن")} / {n0(choice.models[pick].value)} {L("SAR", "ريال")}
            <span className="text-gray-600"> ({L("now", "الآن")} {n0(choice.models[choice.used || "current"].value)})</span></div>
          <label className="text-xs text-gray-600 flex flex-col gap-1">{L("Reason", "السبب")}
            <input className="px-2 py-1 text-sm border border-gray-300 rounded-md" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="erpfc-models-reason" /></label>
          <p className="text-xs text-gray-500">{adjust.direct ? L("As a manager, this applies at once.", "بصفتك مديراً، يُطبَّق هذا فوراً.") : L("Your manager approves it.", "يعتمده مديرك.")}</p>
          {err && <Note tone="error" data-testid="erpfc-models-error">{err}</Note>}
          <div className="flex gap-2">
            <Btn data-edit onClick={save} disabled={busy} data-testid="erpfc-models-save">{busy ? L("Saving…", "جارٍ الحفظ…") : adjust.direct ? L("Apply", "تطبيق") : L("Propose", "اقتراح")}</Btn>
            <Btn kind="secondary" onClick={() => setPick(null)}>{L("Cancel", "إلغاء")}</Btn>
          </div>
        </div>
      )}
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
