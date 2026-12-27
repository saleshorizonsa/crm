import React, { useState } from "react";
import { createPortal } from "react-dom";
import useDiscardGuard from "../../../../hooks/useDiscardGuard";
import { SAR, monthLabel, Btn, Note } from "../../../settings/components/erp/ui";
import { splitMonths } from "../../../../utils/forecastAdjust";

/**
 * SPLIT BY MONTH (27 Dec 2026): an adjustment's 12-month total stays as entered; the user
 * types the months he knows, in tons or SAR, and the months he leaves empty share what is
 * left. Used by Adjust, by Add new business, and on an adjustment already in the list.
 */
const n0 = (x) => SAR(x, 0);
const t1 = (x) => SAR(x, 1);

/** Drag a pop-up by its title. */
export function useDrag() {
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const start = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX - pos.x; const sy = e.clientY - pos.y;
    const lim = (v, m) => Math.max(-m, Math.min(m, v));
    const move = (ev) => setPos({ x: lim(ev.clientX - sx, window.innerWidth / 2), y: lim(ev.clientY - sy, window.innerHeight / 2 - 40) });
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return { start, style: { transform: `translate(${pos.x}px, ${pos.y}px)` } };
}

/** Why a split cannot be saved, in words (null when it can). */
export function splitError(split, L) {
  if (!split?.error) return null;
  if (split.error === "bad") return L("Month figures must be numbers, 0 or more.", "أرقام الأشهر يجب أن تكون أرقاماً، 0 أو أكثر.");
  const q = t1(Math.abs(split.left_qty)); const v = n0(Math.abs(split.left_value));
  return split.error === "over"
    ? L(`The months are over the total by ${q} tons / ${v} SAR. Lower a month.`, `الأشهر تتجاوز الإجمالي بمقدار ${q} طن / ${v} ريال. خفّض أحد الأشهر.`)
    : L(`The months are below the total by ${q} tons / ${v} SAR. Raise a month, or clear one to take the rest.`, `الأشهر أقل من الإجمالي بمقدار ${q} طن / ${v} ريال. ارفع أحد الأشهر، أو امسح شهراً ليأخذ الباقي.`);
}

/** The month table. plan: { new_qty, new_value, months }; typed: { [month]: { unit, v } }. */
export function MonthTable({ plan, typed, onTyped, L, readOnly = false }) {
  const split = splitMonths(plan, typed);
  const shown = new Map((split.months || plan.months).map((m) => [m.month, m]));
  const set = (month, unit, v) => {
    const next = { ...typed };
    if (v === "") delete next[month]; else next[month] = { unit, v };
    onTyped(next);
  };
  const cell = (m, unit) => {
    const t = typed[m.month];
    const x = shown.get(m.month) || m;
    const auto = unit === "qty" ? t1(x.qty) : n0(x.value);
    if (readOnly) return auto;
    return (
      <input type="number" min="0" step="any" value={t?.unit === unit ? t.v : ""} placeholder={split.error ? "" : auto}
        onChange={(e) => set(m.month, unit, e.target.value)} aria-label={`${monthLabel(m.month)} ${unit === "qty" ? L("tons", "طن") : L("SAR", "ريال")}`}
        data-testid={`erpfc-split-${unit}`} data-month={m.month}
        className={`w-28 px-1.5 py-0.5 text-sm text-right tabular-nums border rounded ${t?.unit === unit ? "border-blue-500 bg-blue-50" : "border-gray-300"}`} />
    );
  };
  const err = splitError(split, L);
  const any = Object.keys(typed).length > 0;
  return (
    <div className="space-y-1" data-testid="erpfc-split">
      <table className="text-sm">
        <thead><tr className="text-xs text-gray-500">
          <th className="text-start font-medium pe-4 py-1">{L("Month", "الشهر")}</th>
          <th className="text-end font-medium px-2">{L("Tons", "طن")}</th><th className="text-end font-medium px-2">{L("SAR", "ريال")}</th>
        </tr></thead>
        <tbody>
          {plan.months.map((m) => (
            <tr key={m.month} data-testid="erpfc-split-row"><td className="pe-4 py-0.5 whitespace-nowrap text-gray-700">{monthLabel(m.month)}</td>
              <td className="px-2 text-end tabular-nums">{cell(m, "qty")}</td><td className="px-2 text-end tabular-nums">{cell(m, "value")}</td></tr>
          ))}
          <tr className="font-semibold border-t border-gray-200"><td className="pe-4 py-1">{L("Total (fixed)", "الإجمالي (ثابت)")}</td>
            <td className="px-2 text-end tabular-nums">{t1(plan.new_qty)}</td><td className="px-2 text-end tabular-nums">{n0(plan.new_value)}</td></tr>
        </tbody>
      </table>
      {!readOnly && err && <p className="text-xs text-red-700" data-testid="erpfc-split-error">{err}</p>}
      {!readOnly && !err && (
        <p className="text-xs text-gray-500">{L("Type tons or SAR for the months you know. Empty months share what is left, so the total stays the same.",
          "أدخل الأطنان أو الريال للأشهر التي تعرفها. الأشهر الفارغة تتقاسم الباقي، فيبقى الإجمالي كما هو.")}</p>
      )}
      {!readOnly && any && <Btn kind="link" onClick={() => onTyped({})} data-testid="erpfc-split-clear">{L("Clear the months", "مسح الأشهر")}</Btn>}
    </div>
  );
}

/** "Split by month" inside a form: closed until asked for. */
export function MonthSplit({ plan, typed, onTyped, L }) {
  const [open, setOpen] = useState(false);
  if (!plan || plan.error || !(plan.new_qty > 0 || plan.new_value > 0)) return null;
  return (
    <div>
      <Btn kind="link" onClick={() => setOpen((o) => !o)} data-testid="erpfc-split-toggle">{open ? L("Hide the months", "إخفاء الأشهر") : L("Split by month", "التوزيع حسب الشهر")}</Btn>
      {open && <MonthTable plan={plan} typed={typed} onTyped={onTyped} L={L} />}
    </div>
  );
}

/** The months of an adjustment already in the list: read, or change with the total kept. */
export function MonthsDialog({ adj, canEdit, onSave, onClose, L }) {
  const [typed, setTyped] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const drag = useDrag();
  const guard = useDiscardGuard({ values: { typed }, onClose, disabled: busy });
  const plan = { new_qty: Number(adj.new_qty) || 0, new_value: Number(adj.new_value) || 0,
    months: (adj.months || []).map((m) => ({ month: String(m.month).slice(0, 7), qty: Number(m.qty) || 0, value: Number(m.value) || 0 })) };
  const save = async () => {
    const s = splitMonths(plan, typed);
    if (s.error) { setErr(splitError(s, L)); return; }
    setBusy(true); setErr("");
    try { await onSave(s.months); } catch (e) { setErr(e.message); setBusy(false); }
  };
  return createPortal(
    <div className="fixed inset-0 z-[800] flex items-center justify-center p-4" data-testid="erpfc-months-dialog">
      <div className="absolute inset-0 bg-black/20" data-testid="modal-backdrop" />
      <div className="relative bg-white rounded-xl shadow-xl w-full max-w-lg p-5 space-y-3 max-h-[90vh] overflow-y-auto" role="dialog" aria-modal="true" {...guard.armProps} style={drag.style}>
        <div className="cursor-move select-none -mx-5 -mt-5 px-5 pt-5 pb-1" onPointerDown={drag.start} title={L("Drag to move", "اسحب للتحريك")}>
          <h3 className="text-base font-semibold text-gray-900">{L("Months", "الأشهر")} · {adj.customer_name} · {adj.product_group}</h3>
        </div>
        <MonthTable plan={plan} typed={typed} onTyped={setTyped} L={L} readOnly={!canEdit} />
        {err && <Note tone="error" data-testid="erpfc-months-error">{err}</Note>}
        <div className="flex justify-end gap-2">
          <Btn kind="secondary" onClick={guard.requestClose} data-testid="erpfc-months-close">{canEdit ? L("Cancel", "إلغاء") : L("Close", "إغلاق")}</Btn>
          {canEdit && <Btn onClick={save} disabled={busy || !Object.keys(typed).length} data-testid="erpfc-months-save">{busy ? L("Saving…", "جارٍ الحفظ…") : L("Save the months", "حفظ الأشهر")}</Btn>}
        </div>
      </div>
      {guard.dialog}
    </div>,
    document.body,
  );
}
