import React, { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { companyUsers, companyContacts, customerCodes, lastPurchases } from "../../../../services/erpService";
import { ACTIVITY, activityClass, contactName } from "../../../../utils/erpMatching";
import { riyadhToday } from "../../../../utils/visits";
import { Btn, Note, Section, Table, Td, dayLabel } from "./ui";

/**
 * CUSTOMER ACTIVITY — every CRM customer of the company classed from the
 * reconciled ERP invoices (internal sales excluded), so customers are assigned
 * only where there is business: Active · Dormant · No purchase in 36 months ·
 * Never in ERP. Months are counted in Riyadh calendar months.
 */
export function buildActivity({ contacts, users, codes, purchases, today }) {
  const owner = new Map((users || []).map((u) => [u.id, u.full_name]));
  const paired = new Set((codes || []).filter((k) => k.contact_id).map((k) => k.contact_id));
  const last = new Map((purchases || []).map((p) => [p.contact_id, p]));
  return (contacts || []).map((c) => {
    const p = last.get(c.id);
    const lastPurchase = p?.last_purchase ? String(p.last_purchase).slice(0, 10) : null;
    return {
      id: c.id, name: contactName(c), owner: owner.get(c.owner_id) || "", lastPurchase,
      invoices: Number(p?.invoices) || 0,
      cls: activityClass({ lastPurchase, inErp: paired.has(c.id) }, today),
    };
  }).sort((a, b) => (b.lastPurchase || "").localeCompare(a.lastPurchase || "") || a.name.localeCompare(b.name));
}

export default function ErpCustomerActivity({ companyId, companyName, refresh }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const today = riyadhToday();

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const users = await companyUsers(companyId);
        const [contacts, codes, purchases] = await Promise.all([companyContacts(companyId, users), customerCodes(companyId), lastPurchases(companyId)]);
        if (alive) setRows(buildActivity({ contacts, users, codes, purchases, today }));
      } catch (e) { if (alive) setError(e.message); }
    })();
    return () => { alive = false; };
  }, [companyId, refresh, today]);

  const counts = useMemo(() => Object.fromEntries(ACTIVITY.map((a) => [a.key, (rows || []).filter((r) => r.cls === a.key).length])), [rows]);
  const shown = (rows || []).filter((r) => !filter || r.cls === filter);
  const label = (k) => ACTIVITY.find((a) => a.key === k)?.label || k;

  const exportXlsx = () => {
    const data = [["Customer", "Owner", "Class", "Last purchase", "Invoices (36 months)"],
      ...(rows || []).map((r) => [r.name, r.owner, label(r.cls), r.lastPurchase || "", r.invoices])];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), "Customer activity");
    XLSX.writeFile(wb, `Customer_activity_${String(companyName || "company").replace(/[^\w؀-ۿ]+/g, "_")}_${today}.xlsx`);
  };

  return (
    <Section title="Customer activity"
      sub={`From reconciled ERP invoices, internal sales excluded, as of ${today} (Riyadh). Active = bought in the last 12 months; Dormant = last bought 13–36 months ago.`}
      right={<Btn kind="secondary" onClick={exportXlsx} disabled={!rows} data-testid="erp-activity-export">Export Excel</Btn>}>
      {error && <Note tone="error">{error}</Note>}
      {!rows ? <p className="text-sm text-gray-500">{error ? "" : "Loading…"}</p> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3" data-testid="erp-activity-counts">
            {ACTIVITY.map((a) => (
              <button key={a.key} type="button" onClick={() => setFilter(filter === a.key ? "" : a.key)} data-testid={`erp-activity-${a.key}`}
                className={`text-left border rounded-md p-3 ${filter === a.key ? "border-blue-500 ring-1 ring-blue-200" : "border-gray-200"}`}>
                <div className="text-xs text-gray-500">{a.label}</div>
                <div className="text-lg font-semibold" data-testid={`erp-activity-count-${a.key}`}>{counts[a.key].toLocaleString()}</div>
                <div className="text-[11px] text-gray-400">{a.hint}</div>
              </button>
            ))}
          </div>
          <Table testid="erp-activity" head={["Customer", "Owner", "Class", "Last purchase", { label: "Invoices", right: true }]}>
            {shown.slice(0, 500).map((r) => (
              <tr key={r.id} data-testid="erp-activity-row" data-class={r.cls}>
                <Td>{r.name}</Td><Td>{r.owner}</Td><Td>{label(r.cls)}</Td><Td>{dayLabel(r.lastPurchase)}</Td><Td right>{r.invoices}</Td>
              </tr>
            ))}
          </Table>
          {shown.length > 500 && <p className="text-xs text-gray-500">Showing 500 of {shown.length.toLocaleString()} — the export has every customer.</p>}
        </>
      )}
    </Section>
  );
}
