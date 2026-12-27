import React, { useEffect, useMemo, useRef, useState } from "react";
import { Note, Section, Table, Td, SAR, monthLabel, dayLabel, Btn } from "../../../settings/components/erp/ui";
import { canDecide, canEditMonths, canUndoApproval, planNew, splitMonths } from "../../../../utils/forecastAdjust";
import { MonthSplit, MonthsDialog, splitError } from "./MonthSplit";
import { proposeAdjustment, withdrawAdjustment, decideAdjustment, undoApproval, setAdjustmentMonths } from "../../../../services/forecastSimpleService";
import NewCustomersList from "./NewCustomersList";

/**
 * FORECAST PAGE, PHASE B (21 Dec 2026): the month's adjustments — a salesman
 * proposes a new 12-month figure (from a customer's drill-down) or new business
 * (here), with a reason; anyone above him in the reporting line, or a director,
 * approves or rejects; the director locks. Once the month is locked nothing changes.
 */
const n0 = (x) => SAR(x, 0);
const t1 = (x) => SAR(x, 1);
const STATUS_TONE = { pending: "bg-amber-100 text-amber-800", approved: "bg-emerald-100 text-emerald-800", rejected: "bg-gray-200 text-gray-700" };

export default function AdjustmentsPanel({ companyId, run, adjustments, me, users, userName, ownerDivision, owners, groups, months, locked, L, onChanged, view, inView }) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState({});
  // false, true (blank form) or a row of the new-customers list (form filled from it)
  const [adding, setAdding] = useState(false);
  const [monthsOf, setMonthsOf] = useState(null); // the adjustment whose months are open
  const STATUS = { pending: L("Waiting for approval", "بانتظار الموافقة"), approved: L("Approved", "معتمد"), rejected: L("Rejected", "مرفوض") };

  const shown = useMemo(() => (adjustments || []).filter((a) => inView(view, a)), [adjustments, view, inView]);
  const count = (s) => shown.filter((a) => a.status === s).length;

  const act = async (id, fn) => {
    setBusy(id); setErr("");
    try { await fn(); await onChanged(); } catch (e) { setErr(e.message); } finally { setBusy(""); }
  };

  return (
    <Section title={L("Adjustments", "التعديلات")} data-testid="erpfc-adjustments"
      sub={L(`Proposed changes to this forecast (${monthLabel(run.run_month)}). A salesman proposes with a reason; anyone above him approves; the director locks.`,
        `التعديلات المقترحة على هذا التوقع (${monthLabel(run.run_month)}). يقترح المندوب مع السبب؛ يعتمد من هو أعلى منه؛ ويُقفل المدير.`)}
      right={!locked && <Btn kind="secondary" onClick={() => setAdding((x) => !x)} data-testid="erpfc-adj-new">{adding ? L("Close", "إغلاق") : L("Add new business", "إضافة أعمال جديدة")}</Btn>}>
      {locked && <Note tone="info" data-testid="erpfc-adj-locked">{L("This month's forecast is locked: its adjustments can no longer change.", "توقع هذا الشهر مقفل: لا يمكن تغيير تعديلاته.")}</Note>}
      {err && <Note tone="error" data-testid="erpfc-adj-error">{err}</Note>}
      {adding && !locked && (
        <NewBusinessForm key={adding.id || "blank"} customer={adding.id ? adding : null} companyId={companyId} run={run} me={me} owners={owners} groups={groups} months={months} ownerDivision={ownerDivision} userName={userName} L={L}
          onDone={async () => { setAdding(false); await onChanged(); }} />
      )}
      <NewCustomersList companyId={companyId} runId={run.id} dataThrough={run.data_through} users={users} adjustments={adjustments} view={view} inView={inView}
        userName={userName} ownerDivision={ownerDivision} locked={locked} onAdd={setAdding} L={L} />
      {monthsOf && (
        <MonthsDialog key={monthsOf.id} adj={monthsOf} canEdit={!locked && canEditMonths(monthsOf, me, users)} L={L} onClose={() => setMonthsOf(null)}
          onSave={async (m) => { await setAdjustmentMonths(monthsOf.id, m); setMonthsOf(null); await onChanged(); }} />
      )}
      <div className="text-xs text-gray-600" data-testid="erpfc-adj-counts">
        {L(`${count("pending")} waiting · ${count("approved")} approved · ${count("rejected")} rejected`, `${count("pending")} بانتظار · ${count("approved")} معتمد · ${count("rejected")} مرفوض`)}
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-gray-500" data-testid="erpfc-adj-none">
          {L("No adjustments yet. Open a customer below and use Adjust, or add new business.", "لا توجد تعديلات بعد. افتح عميلاً أدناه واستخدم تعديل، أو أضف أعمالاً جديدة.")}
        </p>
      ) : (
        <Table testid="erpfc-adj-table" head={[L("Customer", "العميل"), L("Product group", "مجموعة المنتجات"), L("Salesman", "المندوب"),
          { label: L("Model, 12 months", "النموذج، 12 شهراً"), right: true }, { label: L("Proposed, 12 months", "المقترح، 12 شهراً"), right: true },
          L("Reason", "السبب"), L("Status", "الحالة"), ""]}>
          {shown.map((a) => {
            const decide = canDecide(a, me, users) && !locked;
            const mine = a.proposed_by === me?.id;
            return (
              <tr key={a.id} data-testid="erpfc-adj-row" data-status={a.status}>
                <Td>
                  <div className="font-medium">{a.customer_name}</div>
                  {a.kind === "new" && <span className="text-xs px-1.5 rounded bg-blue-100 text-blue-800">{L("New business", "أعمال جديدة")}</span>}
                </Td>
                <Td>{a.product_group}</Td>
                <Td>{userName(a.owner_id)}</Td>
                <Td right className="text-gray-600">{a.kind === "new" ? "—" : <>{n0(a.model_value)}<div className="text-xs">{t1(a.model_qty)} {L("t", "طن")}</div></>}</Td>
                <Td right className="font-medium">{n0(a.new_value)}<div className="text-xs font-normal text-gray-600">{t1(a.new_qty)} {L("t", "طن")}</div>
                  {(a.months || []).length > 0 && (
                    <Btn kind="link" onClick={() => setMonthsOf(a)} data-testid="erpfc-adj-months">{!locked && canEditMonths(a, me, users) ? L("Change months", "تغيير الأشهر") : L("See months", "عرض الأشهر")}</Btn>
                  )}</Td>
                <Td className="text-xs text-gray-700 max-w-[18rem]">
                  {a.reason}
                  <div className="text-gray-500">{L("by", "بواسطة")} {userName(a.proposed_by)} · {dayLabel(a.proposed_at)}</div>
                </Td>
                <Td>
                  <span className={`text-xs px-1.5 rounded ${STATUS_TONE[a.status] || ""}`}>{STATUS[a.status] || a.status}</span>
                  {a.decided_by && <div className="text-xs text-gray-500">{userName(a.decided_by)} · {dayLabel(a.decided_at)}</div>}
                  {a.decision_note && <div className="text-xs text-gray-600">“{a.decision_note}”</div>}
                </Td>
                <Td className="whitespace-nowrap">
                  {decide && (
                    <div className="flex flex-col gap-1">
                      <input value={note[a.id] || ""} onChange={(e) => setNote((m) => ({ ...m, [a.id]: e.target.value }))}
                        placeholder={L("Note (optional)", "ملاحظة (اختياري)")} className="px-1.5 py-0.5 text-xs border border-gray-300 rounded" data-testid="erpfc-adj-note" />
                      <div className="flex gap-1">
                        <Btn disabled={!!busy} onClick={() => act(a.id, () => decideAdjustment(a.id, true, note[a.id]))} data-testid="erpfc-adj-approve">{L("Approve", "اعتماد")}</Btn>
                        <Btn kind="secondary" disabled={!!busy} onClick={() => act(a.id, () => decideAdjustment(a.id, false, note[a.id]))} data-testid="erpfc-adj-reject">{L("Reject", "رفض")}</Btn>
                      </div>
                    </div>
                  )}
                  {canUndoApproval(a, me) && !locked && (
                    <Btn kind="link" className="text-red-700" disabled={!!busy} onClick={() => act(a.id, () => undoApproval(a.id))} data-testid="erpfc-adj-undo"
                      title={L("Puts it back to waiting: it stops counting until it is approved again. To correct a figure, reject it (or the salesman withdraws it), then enter it again.",
                        "يعيده إلى الانتظار: لا يُحتسب حتى يُعتمد مجدداً. لتصحيح الرقم، ارفضه (أو يسحبه المندوب) ثم أدخله من جديد.")}>{L("Undo approval", "التراجع عن الاعتماد")}</Btn>
                  )}
                  {/* a waiting change, or a manager's own change that applied at once (Phase C rule in forecast_adjustments_guard) */}
                  {mine && !locked && (a.status === "pending" || (a.status === "approved" && a.decided_by && a.decided_by === a.proposed_by)) && (
                    <Btn kind="link" className="text-red-700" disabled={!!busy} onClick={() => act(a.id, () => withdrawAdjustment(a.id))} data-testid="erpfc-adj-withdraw">{L("Withdraw", "سحب")}</Btn>
                  )}
                </Td>
              </tr>
            );
          })}
        </Table>
      )}
    </Section>
  );
}

function NewBusinessForm({ customer, companyId, run, me, owners, groups, months, ownerDivision, userName, L, onDone }) {
  const [f, setF] = useState({ name: customer?.name || "", group: groups.length === 1 ? groups[0] : "", owner: customer?.owner_id || (owners.includes(me?.id) ? me.id : (owners[0] || "")), start: months[0] || "", qty: "", value: "", reason: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [typed, setTyped] = useState({});
  const plan = Number(f.qty) > 0 && Number(f.value) > 0 ? planNew(months, f.start, f.qty, f.value) : null;
  const box = useRef(null);
  useEffect(() => { if (customer) box.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [customer]);
  const ownerList = f.owner && !owners.includes(f.owner) ? [f.owner, ...owners] : owners;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = async () => {
    setErr("");
    if (!f.name.trim()) { setErr(L("Enter the customer or project.", "أدخل العميل أو المشروع.")); return; }
    if (!f.group.trim()) { setErr(L("Choose the product group.", "اختر مجموعة المنتجات.")); return; }
    if (!(Number(f.qty) > 0) || !(Number(f.value) > 0)) { setErr(L("Enter tons and SAR for the 12 months (both above 0).", "أدخل الأطنان والريال للأشهر الـ12 (كلاهما أكبر من 0).")); return; }
    if (f.reason.trim().length < 5) { setErr(L("Give a reason (at least 5 characters).", "اذكر السبب (5 أحرف على الأقل).")); return; }
    const p = planNew(months, f.start, f.qty, f.value);
    if (p.error) { setErr(L("Choose a start month inside the forecast.", "اختر شهر بداية داخل التوقع.")); return; }
    const split = splitMonths(p, typed);
    if (split.error) { setErr(splitError(split, L)); return; }
    setBusy(true);
    try {
      await proposeAdjustment({
        company_id: companyId, run_month: String(run.run_month).slice(0, 10), kind: "new", customer_key: null,
        customer_name: f.name.trim(), contact_id: customer?.id || null, product_group: f.group.trim(), owner_id: f.owner || null, division_id: customer?.division_id || (ownerDivision && ownerDivision(f.owner)) || null,
        new_qty: p.new_qty, new_value: p.new_value, months: split.months, reason: f.reason.trim(),
      });
      await onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const field = "px-2 py-1 text-sm border border-gray-300 rounded-md";
  return (
    <div className="border border-blue-200 bg-blue-50/40 rounded-md p-3 space-y-2" data-testid="erpfc-adj-new-form" ref={box}>
      <div className="text-sm font-medium">{L("New business: a customer or project the forecast does not know", "أعمال جديدة: عميل أو مشروع لا يعرفه التوقع")}</div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        <label className="text-xs text-gray-600 flex flex-col gap-1">{L("Customer or project", "العميل أو المشروع")}
          <input className={field} value={f.name} onChange={set("name")} readOnly={!!customer} data-testid="erpfc-adj-new-name" /></label>
        <label className="text-xs text-gray-600 flex flex-col gap-1">{L("Product group", "مجموعة المنتجات")}
          <select className={field} value={f.group} onChange={set("group")} data-testid="erpfc-adj-new-group">
            {groups.length !== 1 && <option value="">{L("Choose…", "اختر…")}</option>}
            {groups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select></label>
        <label className="text-xs text-gray-600 flex flex-col gap-1">{L("Salesman", "المندوب")}
          <select className={field} value={f.owner} onChange={set("owner")} data-testid="erpfc-adj-new-owner">
            {ownerList.map((o) => <option key={o} value={o}>{userName(o)}</option>)}
          </select></label>
        <label className="text-xs text-gray-600 flex flex-col gap-1">{L("First month of sales", "أول شهر مبيعات")}
          <select className={field} value={f.start} onChange={set("start")} data-testid="erpfc-adj-new-start">
            {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select></label>
        <label className="text-xs text-gray-600 flex flex-col gap-1">{L("Tons, to the end of the 12 months", "الأطنان حتى نهاية الأشهر الـ12")}
          <input type="number" min="0" step="any" className={field} value={f.qty} onChange={set("qty")} data-testid="erpfc-adj-new-qty" /></label>
        <label className="text-xs text-gray-600 flex flex-col gap-1">{L("SAR, to the end of the 12 months", "الريال حتى نهاية الأشهر الـ12")}
          <input type="number" min="0" step="any" className={field} value={f.value} onChange={set("value")} data-testid="erpfc-adj-new-value" /></label>
      </div>
      <MonthSplit plan={plan} typed={typed} onTyped={setTyped} L={L} />
      <label className="text-xs text-gray-600 flex flex-col gap-1">{L("Reason", "السبب")}
        <input className={field} value={f.reason} onChange={set("reason")} placeholder={L("e.g. signed supply contract, tender won", "مثال: عقد توريد موقّع، مناقصة مكسوبة")} data-testid="erpfc-adj-new-reason" /></label>
      <p className="text-xs text-gray-500">{L("Unless you split it, it is spread evenly from the first month to the end of the forecast. Your approver is told.", "ما لم توزّعه بنفسك، يُوزَّع بالتساوي من أول شهر حتى نهاية التوقع. يُبلَّغ من يعتمد.")}</p>
      {err && <Note tone="error" data-testid="erpfc-adj-new-error">{err}</Note>}
      <Btn onClick={save} disabled={busy} data-testid="erpfc-adj-new-save">{busy ? L("Saving…", "جارٍ الحفظ…") : L("Propose", "اقتراح")}</Btn>
    </div>
  );
}
