import React, { useEffect, useState } from "react";
import { useLanguage } from "../../i18n";
import useDiscardGuard from "../../hooks/useDiscardGuard";
import {
  ourSharePct, competitorsOf, otherPct, checkMarketForm, listCompetitors, saveCustomerMarket, bestYearPct,
} from "../../services/customerMarketService";

/**
 * CUSTOMERS TABLE (23 Dec 2026): "JASCO share" and "Competitors" columns, and
 * the window that sets them. See services/customerMarketService.js.
 */

const useL = () => { const { language } = useLanguage(); return (en, ar) => (language === "ar" ? ar : en); };
const pct = (v) => `${Math.round(v)}%`;
const money = (n) => (Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
const monthName = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString("en-GB", { month: "short", year: "numeric" }) : "");

function shareColour(v) {
  if (v >= 50) return "bg-emerald-100 text-emerald-800";
  if (v >= 20) return "bg-amber-100 text-amber-800";
  return "bg-rose-100 text-rose-800";
}

/** The "JASCO share" cell. row undefined = not allowed to see it. */
export function OurShareCell({ row, onOpen }) {
  const L = useL();
  if (!row) return <span className="text-xs text-muted-foreground">—</span>;
  const v = ourSharePct(row);
  const tip = row.total_purchases == null
    ? L("Yearly purchases not entered yet. Click to enter them.", "لم تُدخل المشتريات السنوية بعد. اضغط لإدخالها.")
    : L(`Our ERP sales, 12 months to ${monthName(row.through_month)}: ${money(row.our_12m)} SAR ÷ yearly purchases from everyone ${money(row.total_purchases)} SAR`,
        `مبيعاتنا في ERP، 12 شهراً حتى ${monthName(row.through_month)}: ${money(row.our_12m)} ريال ÷ مشترياته السنوية من الجميع ${money(row.total_purchases)} ريال`);
  const b = bestYearPct(row);
  return (
    <div className="flex flex-col items-start gap-0.5">
      <button type="button" onClick={onOpen} title={tip} data-edit={v == null ? true : undefined} data-testid="market-share-cell"
        className={v == null ? "text-xs text-blue-600 hover:underline" : `inline-flex px-2 py-0.5 rounded-full text-xs font-semibold ${shareColour(v)}`}>
        {v == null ? L("Set", "إدخال") : pct(v)}
      </button>
      {b != null && (
        <span className="text-[11px] text-muted-foreground whitespace-nowrap" data-testid="best-year-cell"
          title={L(`Automatic, from ERP: our last 12 months ${money(row.our_12m)} SAR ÷ our best 12 months with this customer ${money(row.best_12m)} SAR (12 months to ${monthName(row.best_12m_end)})`,
                   `تلقائي من ERP: آخر 12 شهراً ${money(row.our_12m)} ريال ÷ أفضل 12 شهراً مع هذا العميل ${money(row.best_12m)} ريال (12 شهراً حتى ${monthName(row.best_12m_end)})`)}>
          <span className={b < 50 ? "text-rose-600 font-medium" : ""}>{pct(b)}</span> {L("of best year", "من أفضل سنة")}
        </span>
      )}
      {b == null && "best_12m" in row && (
        <span className="text-[11px] text-gray-400 whitespace-nowrap" data-testid="not-in-erp-cell"
          title={L("No ERP sales are linked to this customer: it has never bought from us, or its ERP code is not matched yet (Settings → ERP data → Match customers).",
                   "لا توجد مبيعات ERP مرتبطة بهذا العميل: لم يشترِ منا، أو لم يُطابق رمزه في ERP بعد (الإعدادات ← بيانات ERP ← مطابقة العملاء).")}>
          {L("Not in ERP", "غير موجود في ERP")}
        </span>
      )}
    </div>
  );
}

/** The "Competitors" cell: the biggest one; hover for the full list. */
export function CompetitorsCell({ row, onOpen }) {
  const L = useL();
  const [hover, setHover] = useState(null); // the cell's place on screen while hovered
  if (!row) return <span className="text-xs text-muted-foreground">—</span>;
  const list = competitorsOf(row);
  if (!list.length) {
    return <button type="button" data-edit onClick={onOpen} className="text-xs text-blue-600 hover:underline" data-testid="competitors-cell">{L("Add", "إضافة")}</button>;
  }
  const ours = ourSharePct(row);
  const other = otherPct(row);
  return (
    <div className="relative inline-block" onMouseEnter={(e) => setHover(e.currentTarget.getBoundingClientRect())} onMouseLeave={() => setHover(null)}>
      <button type="button" onClick={onOpen} data-testid="competitors-cell" className="text-sm text-card-foreground text-left whitespace-nowrap max-w-[14rem] truncate">
        <span className="font-medium">{list[0].name}</span> <span className="text-muted-foreground">{pct(list[0].share)}</span>
        {list.length > 1 && <span className="ml-1 text-xs text-blue-600">+{list.length - 1}</span>}
      </button>
      {hover && (
        // fixed, so the table's scroll box does not cut it off; above the cell when near the bottom
        <div style={{ position: "fixed", left: Math.max(8, Math.min(hover.left, window.innerWidth - 264)), ...(hover.bottom > window.innerHeight - 220 ? { bottom: window.innerHeight - hover.top + 4 } : { top: hover.bottom + 4 }) }}
          className="z-[700] w-64 bg-white border border-gray-200 rounded-lg shadow-lg p-3 text-xs" data-testid="competitors-popover">
          <p className="font-semibold text-gray-900 mb-1.5">{L("Who this customer buys from", "من يشتري منهم هذا العميل")}</p>
          <table className="w-full">
            <tbody>
              <tr className="text-emerald-700"><td className="py-0.5">JASCO</td><td className="text-right">{ours == null ? "—" : pct(ours)}</td></tr>
              {list.map((c) => (<tr key={c.id}><td className="py-0.5 text-gray-800">{c.name}</td><td className="text-right text-gray-800">{pct(c.share)}</td></tr>))}
              {other != null && Math.round(other) !== 0 && (
                <tr className={other < 0 ? "text-rose-600" : "text-gray-500"}>
                  <td className="py-0.5">{other < 0 ? L("Over 100% — check the figures", "أكثر من 100% — راجع الأرقام") : L("Others / not named", "آخرون / غير مسمّين")}</td>
                  <td className="text-right">{pct(other)}</td>
                </tr>
              )}
            </tbody>
          </table>
          {row.set_by_name && <p className="mt-1.5 text-[11px] text-gray-500">{L("Set by", "أدخلها")} {row.set_by_name}, {String(row.set_at || "").slice(0, 10)}</p>}
        </div>
      )}
    </div>
  );
}

const ERRORS = {
  total: ["Yearly purchases must be a number, 0 or more.", "المشتريات السنوية يجب أن تكون رقماً، 0 أو أكثر."],
  name: ["Each share needs a competitor name.", "كل نسبة تحتاج اسم منافس."],
  share: ["Each share must be between 0 and 100.", "كل نسبة يجب أن تكون بين 0 و100."],
  twice: ["The same competitor is listed twice.", "المنافس نفسه مذكور مرتين."],
  sum: ["Competitor shares add up to more than 100%.", "مجموع نسب المنافسين أكثر من 100%."],
};

/** The window that sets the yearly purchases and competitors of one customer. */
export function CustomerMarketDialog({ contact, row, onClose }) {
  const L = useL();
  const [total, setTotal] = useState(row?.total_purchases == null ? "" : String(Math.round(Number(row.total_purchases))));
  const [rows, setRows] = useState(() => {
    const r = competitorsOf(row).map((c) => ({ name: c.name, share: String(Number(c.share)) }));
    return r.length ? r : [{ name: "", share: "" }];
  });
  const [note, setNote] = useState(row?.note || "");
  const [list, setList] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const guard = useDiscardGuard({ values: { total, rows, note }, onClose, disabled: busy });
  useEffect(() => { listCompetitors().then(setList).catch(() => setList([])); }, []);

  const totalNum = Number(String(total).replace(/[,\s]/g, ""));
  const ours = total !== "" && totalNum > 0 ? Math.min(100, ((Number(row?.our_12m) || 0) / totalNum) * 100) : null;
  const named = rows.reduce((a, r) => a + (Number(r.share) || 0), 0);
  const name = contact.company_name || `${contact.first_name || ""} ${contact.last_name || ""}`.trim();

  const save = async () => {
    const c = checkMarketForm(total, rows, list);
    if (c.error) { setErr(L(...ERRORS[c.error])); return; }
    setBusy(true); setErr("");
    try { await saveCustomerMarket(contact.id, c.total, c.competitors, note.trim()); onClose(); }
    catch (e) { setErr(e.message); setBusy(false); }
  };
  const setRow = (i, k, v) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  return (
    <div className="fixed inset-0 z-[800] flex items-center justify-center p-4" data-testid="customer-market-dialog" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/40" data-testid="modal-backdrop" />
      <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md p-5 space-y-3 max-h-[90vh] overflow-y-auto" {...guard.armProps}>
        <h3 className="text-base font-semibold text-gray-900">{L("Market share", "الحصة السوقية")} · {name}</h3>
        <label className="block text-sm">
          <span className="text-gray-700">{L("What this customer buys in a year from everyone, SAR", "ما يشتريه هذا العميل في السنة من الجميع، ريال")}</span>
          <input type="text" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} data-testid="market-total"
            className="mt-1 w-full border border-gray-300 rounded-md px-2 py-1.5 text-sm" placeholder="e.g. 2,000,000" />
        </label>
        <p className="text-xs text-gray-600" data-testid="market-ours">
          {L("Our ERP sales, last 12 months", "مبيعاتنا في ERP، آخر 12 شهراً")}: <b>{money(row?.our_12m)}</b> {L("SAR", "ريال")}
          {" · "}{L("JASCO share", "حصة جاسكو")}: <b>{ours == null ? "—" : pct(ours)}</b>
          {bestYearPct(row) != null && (
            <span className="block text-gray-500" data-testid="market-best">
              {L("Our best 12 months with this customer", "أفضل 12 شهراً لنا مع هذا العميل")}: <b>{money(row.best_12m)}</b> {L("SAR", "ريال")} ({L("to", "حتى")} {monthName(row.best_12m_end)})
              {" · "}{L("now", "الآن")} <b>{pct(bestYearPct(row))}</b> {L("of it", "منها")}
            </span>
          )}
          {total !== "" && totalNum > 0 && (Number(row?.our_12m) || 0) > totalNum && (
            <span className="block text-rose-600">{L("Our sales are more than this total. The total is probably too low.", "مبيعاتنا أكثر من هذا المجموع. غالباً المجموع منخفض.")}</span>
          )}
        </p>
        <div>
          <p className="text-sm text-gray-700 mb-1">{L("Competitors and their share of this customer, %", "المنافسون وحصتهم لدى هذا العميل، %")}</p>
          <datalist id="competitor-names">{list.map((c) => <option key={c.id} value={c.name} />)}</datalist>
          <div className="space-y-1.5">
            {rows.map((r, i) => (
              <div key={i} className="flex gap-2 items-center" data-testid="market-competitor-row">
                <input type="text" list="competitor-names" value={r.name} onChange={(e) => setRow(i, "name", e.target.value)}
                  placeholder={L("Competitor (pick or type a new one)", "المنافس (اختر أو اكتب جديداً)")} className="flex-1 border border-gray-300 rounded-md px-2 py-1.5 text-sm" />
                <input type="text" inputMode="decimal" value={r.share} onChange={(e) => setRow(i, "share", e.target.value)} placeholder="%"
                  className="w-16 border border-gray-300 rounded-md px-2 py-1.5 text-sm text-right" />
                <button type="button" data-edit onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : [{ name: "", share: "" }]))}
                  className="text-gray-400 hover:text-rose-600 text-sm px-1" aria-label={L("Remove", "حذف")}>✕</button>
              </div>
            ))}
          </div>
          <button type="button" data-edit onClick={() => setRows((rs) => [...rs, { name: "", share: "" }])} className="mt-1.5 text-xs text-blue-600 hover:underline" data-testid="market-add-competitor">
            + {L("Add a competitor", "إضافة منافس")}
          </button>
          <p className={`mt-1 text-[11px] ${ours != null && ours + named > 100.5 ? "text-rose-600" : "text-gray-500"}`}>
            {L("JASCO", "جاسكو")} {ours == null ? "—" : pct(ours)} + {L("competitors", "المنافسون")} {pct(named)}
            {ours != null && ` = ${pct(ours + named)}`}
            {ours != null && ours + named > 100.5 && ` — ${L("more than 100%, check the figures", "أكثر من 100%، راجع الأرقام")}`}
          </p>
        </div>
        <label className="block text-sm">
          <span className="text-gray-700">{L("Note (optional)", "ملاحظة (اختياري)")}</span>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full border border-gray-300 rounded-md px-2 py-1.5 text-sm" />
        </label>
        {err && <p className="text-xs text-red-600" data-testid="market-error">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={guard.requestClose} className="px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700">{L("Cancel", "إلغاء")}</button>
          <button type="button" data-edit onClick={save} disabled={busy} data-testid="market-save" className="px-3 py-1.5 text-sm rounded-md bg-blue-600 text-white disabled:opacity-50">{L("Save", "حفظ")}</button>
        </div>
      </div>
      {guard.dialog}
    </div>
  );
}
