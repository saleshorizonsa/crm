import React, { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import {
  ERP_FIELDS, PREVIEW_ROWS, CHUNK_SIZE, RULE, detectMapping, mappingToHeaders, missingRequired, parseRows, templateSheets, requiredLabel,
  summarise, loadedMonths, newMonthsOnly,
} from "../../../../utils/erpImport";
import { sampleCodes, companyVerdict } from "../../../../utils/erpCompanyCheck";
import { importFile, lastHeaderMap, productGroups, listBatches, companiesKnowing } from "../../../../services/erpService";
import { Btn, Note, Section, Table, Td, SAR, monthLabel } from "./ui";

/** Read a workbook from an uploaded file (Excel or CSV) into rows of cells. */
async function readRows(file) {
  const buf = file.arrayBuffer
    ? await file.arrayBuffer()
    : await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsArrayBuffer(file); });
  // Dates stay serial numbers (Excel) or text (CSV) and are read by parseDate,
  // day first: SheetJS would read "05/10/2026" in a CSV as 10 May, and a Date
  // object would carry the device's time zone.
  const isCsv = /\.csv$/i.test(file.name || "");
  const wb = XLSX.read(buf, { type: "array", cellDates: false, codepage: 65001, dense: true, ...(isCsv ? { raw: true } : {}) });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true, blankrows: false });
  return rows;
}

export function downloadTemplate() {
  const wb = XLSX.utils.book_new();
  for (const s of templateSheets()) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.data), s.name);
  XLSX.writeFile(wb, "ERP_invoice_lines_template.xlsx");
}

/** What the wrong-company check found; a "confirm" result asks for a tick. */
export function CompanyCheck({ check, companyName, ticked, onTick }) {
  if (!check) return <Note tone="info" data-testid="erp-company-checking">Checking that this is a {companyName} file…</Note>;
  const of = `${check.known.toLocaleString()} of the ${check.checked.toLocaleString()} customers checked`;
  if (check.level === "ok") return <Note tone="ok" data-testid="erp-company-ok">This looks like a {companyName} file: {of} are already in {companyName}.</Note>;
  if (check.level === "wrong") {
    return (
      <Note tone="error" data-testid="erp-company-wrong">
        <p className="font-medium">Stopped: this looks like a {check.other.name} file, but you are in {companyName}.</p>
        <p className="mt-1">{check.other.known.toLocaleString()} of the {check.checked.toLocaleString()} customers checked belong to {check.other.name}, and {check.known.toLocaleString()} to {companyName}. Choose {check.other.name} at the top of the page, then upload the file there.</p>
        <p className="mt-1 text-xs">If the file really is {companyName}'s, it may have been uploaded to {check.other.name} by mistake before: delete that batch there first.</p>
      </Note>
    );
  }
  const why = {
    mixed: `Some of these customers belong to ${check.other?.name} (${check.other?.known} of the ${check.checked} checked).`,
    first: `${companyName} has no ERP data yet, so the file cannot be compared with earlier uploads.`,
    unknown: `Only ${of} are already in ${companyName}. It may be another company's file.`,
    unchecked: "The CRM could not check whose file this is.",
  }[check.reason];
  return (
    <Note tone="warn" data-testid="erp-company-confirm">
      <p>{why}</p>
      <label className="mt-1 flex items-center gap-2 font-medium">
        <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} data-testid="erp-company-tick" />
        I have checked: this is a {companyName} file
      </label>
    </Note>
  );
}

export default function ErpUpload({ companyId, companyName = "this company", onImported, onOpenBatches }) {
  const [file, setFile] = useState(null);
  const [rows, setRows] = useState(null);         // header row first
  const [map, setMap] = useState({});
  const [saved, setSaved] = useState(null);
  const [readError, setReadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [importError, setImportError] = useState("");
  const [knownGroups, setKnownGroups] = useState([]);
  const [loaded, setLoaded] = useState(new Set());     // months the company's batches already cover
  const [onlyNew, setOnlyNew] = useState(true);
  const loadLoaded = () => listBatches(companyId).then((b) => setLoaded(loadedMonths(b))).catch(() => {});

  useEffect(() => {
    let alive = true;
    lastHeaderMap(companyId).then((m) => { if (alive) setSaved(m); }).catch(() => {});
    // The company's product groups, so "SANITARY" in a new file is stored as the "Sanitary" already there.
    productGroups(companyId).then((g) => { if (alive) setKnownGroups((g || []).filter(Boolean)); }).catch(() => {});
    listBatches(companyId).then((b) => { if (alive) setLoaded(loadedMonths(b)); }).catch(() => {});
    return () => { alive = false; };
  }, [companyId]);

  const onFile = async (e) => {
    const f = e.target.files?.[0];
    setResult(null); setImportError(""); setReadError(""); setRows(null); setProgress(null); setOnlyNew(true);
    if (!f) return;
    setFile(f);
    try {
      const r = await readRows(f);
      if (!r.length) { setReadError("The file has no rows."); return; }
      setRows(r);
      setMap(detectMapping(r[0], saved));
    } catch (err) {
      setReadError(`The file could not be read: ${err.message || err}`);
    }
  };

  const headers = rows?.[0] || [];
  const missing = rows ? missingRequired(map) : [];
  const parsed = useMemo(() => (rows && !missing.length ? parseRows(rows.slice(1), map, { knownGroups }) : null), [rows, map, missing.length, knownGroups]);
  // Finance's report is cumulative: by default only the months not loaded yet are imported.
  const split = useMemo(() => (parsed ? newMonthsOnly(parsed.lines, loaded) : null), [parsed, loaded]);
  const overlap = !!split && split.skipped.length > 0;
  const toImport = parsed ? (overlap && onlyNew ? split.fresh : parsed.lines) : [];
  const summary = useMemo(() => summarise(toImport), [toImport]);
  const skippedRange = overlap ? `${split.skipped.reduce((a, l) => (l.invoice_date < a ? l.invoice_date : a), split.skipped[0].invoice_date).slice(0, 7)} – ${split.skipped.reduce((a, l) => (l.invoice_date > a ? l.invoice_date : a), split.skipped[0].invoice_date).slice(0, 7)}` : "";

  // Whose file is it? Asked again for every file and every change of the customer column.
  const codes = useMemo(() => sampleCodes(parsed?.lines), [parsed]);
  const codesKey = codes.join("|");
  const [check, setCheck] = useState(null);
  const [ticked, setTicked] = useState(false);
  useEffect(() => {
    let alive = true;
    setCheck(null); setTicked(false);
    if (!codes.length) return undefined;
    companiesKnowing(companyId, codes)
      .then((companies) => companyVerdict({ companyId, checked: codes.length, companies }))
      .catch(() => ({ level: "confirm", reason: "unchecked", known: 0, checked: codes.length, other: null }))
      .then((v) => { if (alive) setCheck({ ...v, key: codesKey }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, file, codesKey]);
  const current = check?.key === codesKey ? check : null;
  const companyOk = current?.level === "ok" || (current?.level === "confirm" && ticked);

  const doImport = async () => {
    if (!toImport.length || !companyOk) return;
    setBusy(true); setImportError(""); setResult(null);
    try {
      const r = await importFile({
        companyId, fileName: file?.name || "upload", lines: toImport,
        headerMap: mappingToHeaders(map, headers), onProgress: setProgress,
      });
      setResult(r);
      setSaved(mappingToHeaders(map, headers));
      loadLoaded();
      onImported?.(r);
    } catch (err) {
      setImportError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="erp-upload">
      <Section title="Upload an ERP export"
        sub="Excel or CSV, one row per invoice or credit-note line: the template, or Finance's monthly sales report as it is. Arabic or English headers. Uploading the same lines again adds nothing."
        right={<Btn kind="secondary" onClick={downloadTemplate} data-testid="erp-template">Download template</Btn>}>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={onFile} data-testid="erp-file" disabled={busy}
          className="block text-sm text-gray-700 file:mr-3 file:px-3 file:py-1.5 file:rounded-md file:border file:border-gray-300 file:bg-white file:text-sm" />
        {readError && <Note tone="error">{readError}</Note>}
      </Section>

      {rows && (
        <Section title="Columns" sub={saved ? "Started from this company's last upload; check and change if needed." : "Matched from the file's headers; check and change if needed."}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2" data-testid="erp-mapping">
            {ERP_FIELDS.map((f) => (
              <label key={f.key} className="flex items-center justify-between gap-3 text-sm">
                <span className={missing.includes(f.key) ? "text-red-700 font-medium" : "text-gray-700"}>
                  {f.label} <span className="text-gray-400">· {f.ar}</span>
                  {!f.required && <span className="text-[11px] text-gray-400"> (recommended)</span>}
                </span>
                <select value={map[f.key] ?? -1} data-testid={`erp-map-${f.key}`}
                  onChange={(e) => setMap((m) => ({ ...m, [f.key]: Number(e.target.value) }))}
                  className="w-56 px-2 py-1 border border-gray-300 rounded-md bg-white text-sm">
                  <option value={-1}>— not in the file —</option>
                  {f.rule && <option value={RULE}>{f.rule}</option>}
                  {headers.map((h, i) => <option key={i} value={i}>{String(h) || `(column ${i + 1})`}</option>)}
                </select>
              </label>
            ))}
          </div>
          {missing.length > 0 && (
            <Note tone="error" data-testid="erp-missing">
              Required column{missing.length === 1 ? "" : "s"} missing: {missing.map(requiredLabel).join(", ")}. The file cannot be imported until each is matched.
            </Note>
          )}
        </Section>
      )}

      {parsed && (
        <>
          {codes.length > 0 && !result && <CompanyCheck check={current} companyName={companyName} ticked={ticked} onTick={setTicked} />}
          {overlap && (
            <Note tone="info" data-testid="erp-overlap">
              <p>This file also has {split.skipped.length.toLocaleString()} line{split.skipped.length === 1 ? "" : "s"} in months already loaded ({skippedRange}).</p>
              <label className="mt-1 flex items-center gap-2">
                <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} data-testid="erp-only-new" />
                Import only the months not loaded yet ({split.fresh.length.toLocaleString()} line{split.fresh.length === 1 ? "" : "s"}) — recommended
              </label>
            </Note>
          )}
          <Section title={`Preview — first ${Math.min(PREVIEW_ROWS, toImport.length)} lines to import`}>
            <Table testid="erp-preview" head={["Row", "Invoice", "Date", "Type", "Customer", "Material", "Group", { label: "Qty", right: true }, { label: "Net (SAR)", right: true }, "Internal", "Salesman"]}>
              {toImport.slice(0, PREVIEW_ROWS).map((l) => (
                <tr key={`${l.raw.row}`}>
                  <Td>{l.raw.row}</Td><Td>{l.invoice_no}</Td><Td>{l.invoice_date}</Td>
                  <Td>{l.doc_type === "credit_note" ? "Credit note" : "Invoice"}</Td>
                  <Td>{l.customer_code} · {l.customer_name}</Td><Td>{l.material_code}</Td><Td>{l.product_group}</Td>
                  <Td right>{l.quantity}</Td><Td right>{SAR(l.net_amount, 2)}</Td><Td>{l.is_internal ? "Yes" : "No"}</Td><Td>{l.salesman_raw}</Td>
                </tr>
              ))}
            </Table>
          </Section>

          <Section title="Check">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm" data-testid="erp-summary">
              <div className="border rounded-md p-3"><div className="text-gray-500 text-xs">Lines to import</div><div className="font-semibold" data-testid="erp-sum-lines">{summary.lines.toLocaleString()}</div></div>
              <div className="border rounded-md p-3"><div className="text-gray-500 text-xs">Net, internal excluded (SAR)</div><div className="font-semibold" data-testid="erp-sum-net">{SAR(summary.net, 2)}</div></div>
              <div className="border rounded-md p-3"><div className="text-gray-500 text-xs">Internal / related party (SAR)</div><div className="font-semibold" data-testid="erp-sum-internal">{SAR(summary.internal, 2)}</div></div>
              <div className="border rounded-md p-3"><div className="text-gray-500 text-xs">Period</div><div className="font-semibold" data-testid="erp-sum-period">{summary.from || "—"} – {summary.to || "—"}</div></div>
            </div>
            {parsed.errors.length > 0 && (
              <Note tone="warn" data-testid="erp-errors">
                <p className="font-medium">{parsed.errors.length.toLocaleString()} row{parsed.errors.length === 1 ? "" : "s"} will not be imported:</p>
                <ul className="mt-1 space-y-0.5 max-h-48 overflow-y-auto">
                  {parsed.errors.slice(0, 200).map((e) => <li key={e.row} data-testid="erp-error-row">Row {e.row}: {e.reasons.join("; ")}</li>)}
                </ul>
                {parsed.errors.length > 200 && <p className="mt-1 text-xs">…and {(parsed.errors.length - 200).toLocaleString()} more.</p>}
              </Note>
            )}
            <div className="flex items-center gap-3">
              <Btn onClick={doImport} disabled={busy || !toImport.length || !companyOk} data-testid="erp-import">
                Import {toImport.length.toLocaleString()} line{toImport.length === 1 ? "" : "s"}
              </Btn>
              {overlap && onlyNew && !toImport.length && <span className="text-xs text-gray-600" data-testid="erp-nothing-new">Every month in this file is already loaded.</span>}
              {busy && progress && (
                <span className="text-xs text-gray-600" data-testid="erp-progress">
                  {progress.stage === "totals" ? "Totalling…" : `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} (chunks of ${CHUNK_SIZE})`}
                </span>
              )}
            </div>
            {busy && progress && progress.total > 0 && (
              <div className="h-2 bg-gray-100 rounded"><div className="h-2 bg-blue-600 rounded" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></div>
            )}
          </Section>
        </>
      )}

      {importError && <Note tone="error" data-testid="erp-import-error">Import failed, nothing was kept: {importError}</Note>}
      {result && (result.batch ? (
        <Note tone="ok" data-testid="erp-import-result">
          Imported {result.inserted.toLocaleString()} new line{result.inserted === 1 ? "" : "s"}
          {result.duplicates > 0 && <> · {result.duplicates.toLocaleString()} already imported, skipped</>}.
          Net {SAR(result.batch.total_net, 2)} SAR, {monthLabel(result.batch.period_from)} – {monthLabel(result.batch.period_to)}.
          The batch is <b>pending</b> until it is checked and marked Reconciled. <Btn kind="link" onClick={onOpenBatches}>Open batches</Btn>
        </Note>
      ) : (
        <Note tone="info" data-testid="erp-import-result">
          Every one of the {result.duplicates.toLocaleString()} lines was already imported — nothing was added.
        </Note>
      ))}
    </div>
  );
}
