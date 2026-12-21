import React, { useCallback, useEffect, useState } from "react";
import { listBatches, batchMonths, reconcileBatch, deleteBatch, setBatchStatus } from "../../../../services/erpService";
import { Btn, Note, Section, Table, Td, SAR, monthLabel, dayLabel } from "./ui";

/** The reconciliation rule, shown live; the database applies the same rule and decides. */
export const TOLERANCE_PCT = 0.5;
export function monthVerdict(exportNet, tb, note) {
  if (tb === "" || tb == null || Number.isNaN(Number(tb))) return { ok: false, diff: null, pct: null, why: "enter the month's total" };
  const t = Number(tb);
  const diff = exportNet - t;
  const pct = t === 0 ? (exportNet === 0 ? 0 : null) : (Math.abs(diff) / Math.abs(t)) * 100;
  const within = pct != null && pct <= TOLERANCE_PCT;
  const explained = String(note || "").trim().length > 0;
  return { ok: within || explained, diff, pct, why: within ? "within 0.5%" : explained ? "explained by the note" : "over 0.5% — add a note or correct" };
}

const STATUS = {
  pending: "bg-amber-50 text-amber-800 border-amber-200",
  reconciled: "bg-emerald-50 text-emerald-800 border-emerald-200",
  rejected: "bg-gray-100 text-gray-600 border-gray-200",
};
const statusLabel = { pending: "Pending", reconciled: "Reconciled", rejected: "Rejected" };

function ReconcileForm({ batch, onDone, onCancel }) {
  const [months, setMonths] = useState(null);
  const [tb, setTb] = useState({});
  const [notes, setNotes] = useState({});
  const [signer, setSigner] = useState("");
  const [batchNote, setBatchNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState(null);

  useEffect(() => {
    let alive = true;
    batchMonths(batch.id).then((m) => { if (alive) setMonths(m); }).catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [batch.id]);

  if (!months) return <p className="text-sm text-gray-500">{error || "Loading months…"}</p>;
  const verdicts = months.map((m) => monthVerdict(m.export_net, tb[m.month], notes[m.month]));
  const allOk = verdicts.every((v) => v.ok);
  const canSubmit = allOk && signer.trim().length > 0 && !busy;

  const submit = async () => {
    setBusy(true); setError(""); setAnswer(null);
    try {
      const r = await reconcileBatch(batch.id, months.map((m) => ({ month: m.month, tb: tb[m.month], note: notes[m.month] })), signer.trim(), batchNote);
      setAnswer(r);
      if (r?.reconciled) onDone();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-blue-200 rounded-md p-4 space-y-3 bg-blue-50/30" data-testid="erp-reconcile">
      <p className="text-sm text-gray-700">
        <b>{batch.file_name}</b> — enter each month's sales total from the report the file came from (net, internal sales excluded).
        A month passes when the uploaded lines are within {TOLERANCE_PCT}% of that total, or a note explains the difference. The batch is
        Reconciled only when every month passes; only then does it feed the forecast.
      </p>
      <Table head={["Month", { label: "Export, internal excluded (SAR)", right: true }, { label: "Report total (SAR)", right: true }, { label: "Difference", right: true }, { label: "%", right: true }, "Note", "Check"]}>
        {months.map((m, i) => {
          const v = verdicts[i];
          return (
            <tr key={m.month} data-testid="erp-rec-month" data-month={m.month}>
              <Td>{monthLabel(m.month)}</Td>
              <Td right>{SAR(m.export_net, 2)}</Td>
              <Td right>
                <input type="number" step="0.01" inputMode="decimal" value={tb[m.month] ?? ""} data-testid={`erp-tb-${m.month}`}
                  onChange={(e) => setTb((x) => ({ ...x, [m.month]: e.target.value }))}
                  className="w-36 px-2 py-1 border border-gray-300 rounded-md text-right" />
              </Td>
              <Td right>{v.diff == null ? "—" : SAR(v.diff, 2)}</Td>
              <Td right>{v.pct == null ? "—" : `${v.pct.toFixed(2)}%`}</Td>
              <Td>
                <input type="text" value={notes[m.month] ?? ""} data-testid={`erp-note-${m.month}`} placeholder="Why it differs"
                  onChange={(e) => setNotes((x) => ({ ...x, [m.month]: e.target.value }))}
                  className="w-48 px-2 py-1 border border-gray-300 rounded-md" />
              </Td>
              <Td className={v.ok ? "text-emerald-700" : "text-red-700"} data-testid={`erp-check-${m.month}`}>{v.ok ? "✓ " : "✗ "}{v.why}</Td>
            </tr>
          );
        })}
      </Table>
      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-sm">
          <span className="block text-gray-600 text-xs mb-0.5">Checked by</span>
          <input type="text" value={signer} onChange={(e) => setSigner(e.target.value)} data-testid="erp-signer"
            className="w-64 px-2 py-1 border border-gray-300 rounded-md" />
        </label>
        <label className="text-sm flex-1 min-w-[14rem]">
          <span className="block text-gray-600 text-xs mb-0.5">Batch note (optional)</span>
          <input type="text" value={batchNote} onChange={(e) => setBatchNote(e.target.value)} data-testid="erp-batch-note"
            className="w-full px-2 py-1 border border-gray-300 rounded-md" />
        </label>
        <Btn onClick={submit} disabled={!canSubmit} data-testid="erp-reconcile-submit">Mark reconciled</Btn>
        <Btn kind="secondary" onClick={onCancel}>Cancel</Btn>
      </div>
      {error && <Note tone="error">{error}</Note>}
      {answer && !answer.reconciled && (
        <Note tone="error" data-testid="erp-reconcile-refused">
          Not reconciled: {answer.reason === "signer" ? "the signer's name is missing" : answer.reason === "missing_months" ? "a month has no total" : "a month is over 0.5% without a note"}.
        </Note>
      )}
    </div>
  );
}

export default function ErpBatches({ companyId, refresh, onChanged }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);

  const load = useCallback(() => {
    setError("");
    listBatches(companyId).then(setRows).catch((e) => setError(e.message));
  }, [companyId]);
  useEffect(() => { load(); }, [load, refresh]);

  const act = async (fn) => {
    setError("");
    try { await fn(); load(); onChanged?.(); } catch (e) { setError(e.message); }
  };

  return (
    <Section title="Batches" sub="One batch per uploaded file. Only reconciled batches feed the forecast views." >
      {error && <Note tone="error">{error}</Note>}
      {!rows ? <p className="text-sm text-gray-500">Loading…</p> : rows.length === 0 ? (
        <Note tone="info">No batch yet. Upload the ERP export first.</Note>
      ) : (
        <Table testid="erp-batches" head={["File", "Period", { label: "Lines", right: true }, { label: "Total net (SAR)", right: true }, { label: "Internal (SAR)", right: true }, "Status", "Signed off", ""]}>
          {rows.map((b) => (
            <React.Fragment key={b.id}>
              <tr data-testid="erp-batch-row" data-status={b.status}>
                <Td>{b.file_name}<div className="text-[11px] text-gray-400">uploaded {dayLabel(b.uploaded_at)}</div></Td>
                <Td className="whitespace-nowrap">{dayLabel(b.period_from)} – {dayLabel(b.period_to)}</Td>
                <Td right>{Number(b.row_count).toLocaleString()}</Td>
                <Td right>{SAR(b.total_net, 2)}</Td>
                <Td right>{SAR(b.total_internal, 2)}</Td>
                <Td><span className={`text-xs border rounded px-1.5 py-0.5 ${STATUS[b.status]}`} data-testid="erp-batch-status">{statusLabel[b.status]}</span></Td>
                <Td className="text-xs text-gray-600">{b.reconciled_by ? <>{b.reconciled_by}<div className="text-gray-400">{dayLabel(b.reconciled_at)} · TB {SAR(b.tb_total, 2)} · diff {SAR(b.difference, 2)}</div></> : "—"}</Td>
                <Td className="whitespace-nowrap space-x-2">
                  {b.status === "pending" && <Btn kind="link" onClick={() => setOpen(open === b.id ? null : b.id)} data-testid="erp-open-reconcile">Reconcile</Btn>}
                  {b.status === "pending" && <Btn kind="link" onClick={() => act(() => setBatchStatus(b.id, "rejected"))}>Reject</Btn>}
                  {b.status === "rejected" && <Btn kind="link" onClick={() => act(() => setBatchStatus(b.id, "pending"))}>Reopen</Btn>}
                  {b.status !== "reconciled" && (
                    <Btn kind="link" className="text-red-700" data-testid="erp-delete-batch"
                      onClick={() => { if (window.confirm(`Delete the batch "${b.file_name}" and its ${b.row_count} lines?`)) act(() => deleteBatch(b.id)); }}>Delete</Btn>
                  )}
                </Td>
              </tr>
              {open === b.id && (
                <tr><td colSpan={8} className="p-3">
                  <ReconcileForm batch={b} onCancel={() => setOpen(null)} onDone={() => { setOpen(null); load(); onChanged?.(); }} />
                </td></tr>
              )}
            </React.Fragment>
          ))}
        </Table>
      )}
    </Section>
  );
}
