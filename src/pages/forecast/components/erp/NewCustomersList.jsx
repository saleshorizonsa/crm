import React, { useEffect, useState } from "react";
import { Note, Table, Td, SAR, dayLabel, monthLabel, Btn } from "../../../settings/components/erp/ui";
import { newCustomerRows } from "../../../../utils/forecastNewCustomers";
import { newCustomerSource } from "../../../../services/forecastSimpleService";

/** CRM customers with no forecast line, new or returning, each with an Add button (27 Dec 2026, utils/forecastNewCustomers.js). */
const SHOW = 10;

export default function NewCustomersList({ companyId, runId, dataThrough, users, adjustments, view, inView, userName, ownerDivision, locked, onAdd, L }) {
  const [src, setSrc] = useState({ loading: true });
  const [noDeal, setNoDeal] = useState(false);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(SHOW);
  const ownerKey = (users || []).map((u) => u.id).sort().join(",");
  useEffect(() => {
    if (!runId || !ownerKey) return undefined;
    let alive = true;
    setSrc({ loading: true });
    newCustomerSource(companyId, runId, ownerKey.split(","))
      .then((data) => { if (alive) setSrc({ data }); })
      .catch((e) => { if (alive) setSrc({ error: e.message }); });
    return () => { alive = false; };
  }, [companyId, runId, ownerKey]);

  // Most CRM customers have no division of their own: the salesman's division places them.
  const all = !src.data ? [] : newCustomerRows({ ...src.data, adjustments, dataThrough })
    .filter((r) => inView(view, { ...r, division_id: r.division_id || ownerDivision?.(r.owner_id) || null }));
  const withDeal = all.filter((r) => r.hasDeal).length;
  const word = q.trim().toLowerCase();
  const rows = all.filter((r) => (noDeal || r.hasDeal || r.added.length > 0) && (!word || `${r.name} ${userName(r.owner_id)}`.toLowerCase().includes(word)));

  return (
    <div className="border border-gray-200 rounded-md p-3 space-y-2" data-testid="erpfc-newcust">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">{L("New and returning customers", "عملاء جدد وعائدون")}</div>
          <p className="text-xs text-gray-600">{L("CRM customers with no ERP invoice, or buying again after a year or more, so the forecast has no line for them. Their deals are not counted; Add puts your own figure in the forecast.",
            "عملاء في النظام بلا فاتورة ERP، أو عادوا للشراء بعد سنة أو أكثر، لذلك لا يظهرون في التوقع. لا تُحسب صفقاتهم؛ زر إضافة يضع رقمك في التوقع.")}</p>
        </div>
        <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(SHOW); }} placeholder={L("Search customer or salesman", "ابحث عن عميل أو مندوب")}
          className="px-2 py-1 text-sm border border-gray-300 rounded-md" data-testid="erpfc-newcust-search" />
      </div>
      {src.loading && <p className="text-sm text-gray-500">{L("Loading…", "جارٍ التحميل…")}</p>}
      {src.error && <Note tone="error" data-testid="erpfc-newcust-error">{L("The list of new customers could not be read: ", "تعذّرت قراءة قائمة العملاء الجدد: ")}{src.error}</Note>}
      {src.data && (
        <>
          <label className="flex items-center gap-2 text-xs text-gray-700">
            <input type="checkbox" checked={noDeal} onChange={(e) => { setNoDeal(e.target.checked); setLimit(SHOW); }} data-testid="erpfc-newcust-nodeal" />
            {L(`Also show the ${all.length - withDeal} without an open or won deal`, `أظهر أيضاً ${all.length - withDeal} بلا صفقة مفتوحة أو مكسوبة`)}
          </label>
          {rows.length === 0 ? <p className="text-sm text-gray-500" data-testid="erpfc-newcust-none">{L("None.", "لا يوجد.")}</p> : (
            <Table testid="erpfc-newcust-table" head={[L("Customer", "العميل"), L("Salesman", "المندوب"), L("Added to the CRM", "أُضيف للنظام"),
              { label: L("Open deals", "صفقات مفتوحة"), right: true }, { label: L("Open deals, SAR", "صفقات مفتوحة، ريال"), right: true }, ""]}>
              {rows.slice(0, limit).map((r) => (
                <tr key={r.id} data-testid="erpfc-newcust-row">
                  <Td>
                    <div className="font-medium">{r.name}</div>
                    {r.same && <div className="text-xs text-amber-800" data-testid="erpfc-newcust-same">{L(`Same name as ${r.same.name}${r.same.owner ? ` (${r.same.owner})` : ""}, already in the forecast.`, `نفس اسم ${r.same.name}${r.same.owner ? ` (${r.same.owner})` : ""}، موجود في التوقع.`)}</div>}
                    {r.returning && <div className="text-xs text-blue-800" data-testid="erpfc-newcust-returning">{L(`Returning customer: last ERP sale ${monthLabel(r.returning.last)}.`, `عميل عائد: آخر بيع في ERP ${monthLabel(r.returning.last)}.`)}</div>}
                    {r.returning?.elsewhere && <div className="text-xs text-amber-800" data-testid="erpfc-newcust-elsewhere">{L(`Its CRM invoice of ${monthLabel(r.returning.elsewhere)} is not under this customer in the ERP. It may be under another ERP customer, already in the forecast: check before adding.`, `فاتورته في النظام لشهر ${monthLabel(r.returning.elsewhere)} ليست تحت هذا العميل في ERP. قد تكون تحت عميل ERP آخر موجود في التوقع: تحقق قبل الإضافة.`)}</div>}
                    {r.invoiced && !r.same && !r.returning?.elsewhere && <div className="text-xs text-gray-600">{L("Invoiced in the CRM: it joins the forecast once its ERP invoice is uploaded and matched.", "مفوتر في النظام: يدخل التوقع بعد رفع فاتورة ERP ومطابقتها.")}</div>}
                    {r.added.map((a) => (
                      <div key={a.id} className="text-xs text-emerald-800" data-testid="erpfc-newcust-added">
                        {a.product_group}: {SAR(a.new_value, 0)} {L("SAR", "ريال")} · {a.status === "approved" ? L("in the forecast", "في التوقع") : L("waiting for approval", "بانتظار الموافقة")}
                      </div>
                    ))}
                  </Td>
                  <Td>{userName(r.owner_id)}</Td>
                  <Td>{r.created ? dayLabel(r.created) : "—"}</Td>
                  <Td right>{r.openDeals || "—"}</Td>
                  <Td right>{r.openDeals ? SAR(r.openValue, 0) : "—"}</Td>
                  <Td>{!locked && !r.same && !r.returning?.elsewhere && <Btn kind="secondary" data-edit onClick={() => onAdd(r)} data-testid="erpfc-newcust-add">{r.added.length ? L("Add another group", "إضافة مجموعة أخرى") : L("Add", "إضافة")}</Btn>}</Td>
                </tr>
              ))}
            </Table>
          )}
          {rows.length > limit && <Btn kind="link" onClick={() => setLimit((n) => n + 25)} data-testid="erpfc-newcust-more">{L(`Show more (${rows.length - limit})`, `عرض المزيد (${rows.length - limit})`)}</Btn>}
        </>
      )}
    </div>
  );
}
