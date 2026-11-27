import React, { useCallback, useEffect, useState } from "react";
import { listSupplyFlags, addSupplyFlag, removeSupplyFlag, productGroups, SUPPLY_REASONS } from "../../../../services/erpService";
import { Btn, Note, Section, Table, Td, monthLabel, dayLabel } from "./ui";

/**
 * Months when supply, not demand, held sales back — so the forecast does not
 * learn a shortage as a fall in demand. Operations adds them by product group
 * (or for every group).
 */
export default function ErpSupplyFlags({ companyId }) {
  const [rows, setRows] = useState(null);
  const [groups, setGroups] = useState([]);
  const [form, setForm] = useState({ month: "", productGroup: "", reason: "stock_shortage", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setError("");
    listSupplyFlags(companyId).then(setRows).catch((e) => setError(e.message));
    productGroups(companyId).then(setGroups).catch(() => setGroups([]));
  }, [companyId]);
  useEffect(() => { load(); }, [load]);

  const noteNeeded = form.reason === "other" && !form.note.trim();
  const add = async () => {
    setBusy(true); setError("");
    try {
      await addSupplyFlag(companyId, form);
      setForm((f) => ({ ...f, note: "" }));
      load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const remove = async (id) => {
    setBusy(true); setError("");
    try { await removeSupplyFlag(id); load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const reason = (k) => SUPPLY_REASONS.find((r) => r.key === k)?.label || k;

  return (
    <Section title="Supply flags" sub="Months when supply held sales back (stock, plant, credit). The forecast reads these so a shortage is not learned as lower demand.">
      <div className="flex flex-wrap items-end gap-3 border border-gray-200 rounded-md p-3" data-testid="erp-flag-form">
        <label className="text-sm"><span className="block text-xs text-gray-600 mb-0.5">Month</span>
          <input type="month" value={form.month} onChange={(e) => setForm({ ...form, month: e.target.value })} data-testid="erp-flag-month"
            className="px-2 py-1 border border-gray-300 rounded-md" /></label>
        <label className="text-sm"><span className="block text-xs text-gray-600 mb-0.5">Product group</span>
          <select value={form.productGroup} onChange={(e) => setForm({ ...form, productGroup: e.target.value })} data-testid="erp-flag-group"
            className="px-2 py-1 border border-gray-300 rounded-md bg-white">
            <option value="">All product groups</option>
            {groups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select></label>
        <label className="text-sm"><span className="block text-xs text-gray-600 mb-0.5">Reason</span>
          <select value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} data-testid="erp-flag-reason"
            className="px-2 py-1 border border-gray-300 rounded-md bg-white">
            {SUPPLY_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select></label>
        <label className="text-sm flex-1 min-w-[12rem]"><span className="block text-xs text-gray-600 mb-0.5">Note{form.reason === "other" ? " (required)" : ""}</span>
          <input type="text" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} data-testid="erp-flag-note"
            className="w-full px-2 py-1 border border-gray-300 rounded-md" /></label>
        <Btn onClick={add} disabled={busy || !form.month || noteNeeded} data-testid="erp-flag-add">Add</Btn>
      </div>
      {error && <Note tone="error">{error}</Note>}
      {!rows ? <p className="text-sm text-gray-500">Loading…</p> : rows.length === 0 ? <Note tone="info">No supply flag yet.</Note> : (
        <Table testid="erp-flags" head={["Month", "Product group", "Reason", "Note", "Added", ""]}>
          {rows.map((f) => (
            <tr key={f.id} data-testid="erp-flag-row">
              <Td>{monthLabel(f.month)}</Td><Td>{f.product_group || "All"}</Td><Td>{reason(f.reason)}</Td>
              <Td>{f.note || "—"}</Td><Td className="text-xs text-gray-500">{dayLabel(f.flagged_at)}</Td>
              <Td><Btn kind="link" className="text-red-700" disabled={busy} onClick={() => remove(f.id)} data-testid="erp-flag-remove">Remove</Btn></Td>
            </tr>
          ))}
        </Table>
      )}
    </Section>
  );
}
